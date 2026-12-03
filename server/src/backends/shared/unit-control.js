/**
 * Starting, reloading and checking a backend daemon. Native installs run it
 * as its own systemd unit; the privileged helper restarts, reloads and stops
 * it (utils/privileged.js, with polkit's grant in 49-cidrella.rules), and the
 * reads (installed, running) need no right. Docker has no systemctl: s6
 * supervises the daemon, and the web app asks s6 to signal it (s6-svc). The
 * daemon runs as an account of its own (SEC-070-10), which the web app could
 * not signal itself; each run script lets group cidrella control its service
 * (s6-svperms).
 *
 * A restart or reload that fails both ways leaves a marker, so the next boot
 * (and the helper's next hello) restarts even when change detection sees
 * nothing new: the files on disk may be ahead of what the running daemon
 * loaded.
 */
import fs from 'fs';
import path from 'path';
import { runCommand } from '../../utils/run-command.js';
import { resultError, unitCommand } from '../../utils/privileged.js';
import { isPreflightBoot } from '../../utils/preflight.js';
import { emitUnitEvent } from './unit-events.js';

const stderrOf = (err) => err?.stderr?.toString?.().trim();

// A command that hangs past this is a failure, never a wait. The changes
// (systemctl restart, reload, stop) carry their own timeouts in
// helper/commands.js.
const COMMAND_TIMEOUT_MS = 15_000;
const run = (cmd, args) => runCommand(cmd, args, { timeout: COMMAND_TIMEOUT_MS });

// Where s6-overlay keeps the live service directories.
const S6_SERVICE_DIR = process.env.S6_SERVICE_DIR || '/run/service';

// systemctl `verb` on `unit` through the privileged helper; throws as
// runCommand would, with `code` 'ENOENT' where there is no systemctl.
async function systemctl(verb, unit) {
  const result = await unitCommand(verb, unit);
  if (!result.ok) throw resultError(result, `systemctl ${verb} ${unit}`);
}

/**
 * `unit` is the systemd unit, `processName` the executable (what `pidof`
 * looks for under s6), and `s6Service` the s6 service that runs it.
 *
 * `enableFile` (optional) is for a daemon s6 keeps down until it is wanted
 * (Kea, which runs only while it serves DHCP): its run script waits for the
 * file. `disableFile` (optional) is the reverse, for a daemon that runs
 * unless told not to (dnsmasq): its s6 run script waits while the file
 * exists, and its systemd unit carries `ConditionPathExists=!` on it, so it
 * is cleared before systemctl is asked (a start the condition skips still
 * returns success) and set by stop() under either supervisor.
 */
export function createUnitControl({
  unit,
  processName,
  s6Service,
  restartPendingFile,
  enableFile = null,
  disableFile = null,
}) {
  function writeFlag(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  }

  function setEnabled(enabled) {
    if (enableFile) {
      if (enabled) writeFlag(enableFile);
      else fs.rmSync(enableFile, { force: true });
    }
    if (disableFile) {
      if (enabled) fs.rmSync(disableFile, { force: true });
      else writeFlag(disableFile);
    }
  }

  const tell = (action, error = null) => emitUnitEvent(action, { unit, processName, error });

  // s6: -h sends SIGHUP, -t SIGTERM, to the process the run script became.
  // A service waiting on its flag is the run script itself, which a signal
  // ends and s6 starts again, to wait once more. Throws, `code` 'ENOENT',
  // where there is no s6 (a native install whose helper is away).
  const s6svc = (flag) => run('s6-svc', [flag, path.join(S6_SERVICE_DIR, s6Service)]);

  function setRestartPending(pending) {
    try {
      if (pending) {
        fs.mkdirSync(path.dirname(restartPendingFile), { recursive: true });
        fs.writeFileSync(restartPendingFile, new Date().toISOString());
      } else {
        fs.rmSync(restartPendingFile, { force: true });
      }
    } catch {
      /* marker is best-effort */
    }
  }

  // Is the unit installed here? An install that left dnsmasq to the host
  // (install.sh's include or skip mode) has no cidrella-dnsmasq.service, and
  // CIDRella cannot stop a daemon it does not run. Without systemctl, s6
  // runs every daemon in the container.
  async function installed() {
    try {
      const { stdout } = await run('systemctl', ['show', '-p', 'LoadState', '--value', unit]);
      return stdout.trim() === 'loaded';
    } catch (err) {
      return err?.code === 'ENOENT';
    }
  }

  // Under systemd, ask about the exact unit: another process of the same
  // name on the host (libvirt's dnsmasq, a distribution Kea) must not count.
  // Without systemctl the only one in the container is ours.
  async function isRunning() {
    try {
      await run('systemctl', ['is-active', '--quiet', unit]);
      return true;
    } catch (err) {
      if (err?.code !== 'ENOENT') return false;
    }
    try {
      await run('pidof', [processName]);
      return true;
    } catch {
      return false;
    }
  }

  const restartPending = () => fs.existsSync(restartPendingFile);

  async function reload() {
    try {
      await systemctl('reload', unit);
      return;
    } catch (err) {
      const stderr = stderrOf(err);
      if (stderr) console.warn(`systemctl reload ${unit} failed:`, stderr);
    }
    try {
      await s6svc('-h');
    } catch {
      // The files on disk are ahead of what the daemon loaded. A restart
      // loads them too: the next boot does it, and so does the helper's next
      // hello when the helper was why (services/backend-apply.js
      // activatePendingBackends). A later reload that works leaves the marker:
      // what failed before may have been a restart a reload cannot stand in for.
      console.warn(`Could not send SIGHUP to ${processName} (may not be running)`);
      setRestartPending(true);
    }
  }

  async function restart() {
    try {
      // Before systemctl: the unit's start condition reads it.
      if (disableFile) fs.rmSync(disableFile, { force: true });
    } catch (err) {
      console.warn(`Could not enable ${processName}:`, err.message);
      setRestartPending(true);
      tell('restart_failed', err.message);
      return;
    }
    try {
      await systemctl('restart', unit);
      console.log(`${processName} restarted via systemctl`);
      setRestartPending(false);
      tell('restarted');
      return;
    } catch (err) {
      const stderr = stderrOf(err);
      if (stderr) console.warn(`systemctl restart ${unit} failed:`, stderr);
    }
    // Terminate and let the supervisor start it again.
    try {
      setEnabled(true);
    } catch (err) {
      console.warn(`Could not enable ${processName}:`, err.message);
      setRestartPending(true);
      tell('restart_failed', err.message);
      return;
    }
    try {
      await s6svc('-t');
      console.log(`${processName} terminated (supervisor will restart)`);
      setRestartPending(false);
      tell('restarted');
    } catch (err) {
      console.warn(`Could not restart ${processName}:`, stderrOf(err) || err.message);
      setRestartPending(true);
      tell('restart_failed', 'neither systemctl nor s6 could restart it');
    }
  }

  // Stop the daemon: a backend that no longer fills any role. Without
  // systemctl a TERM stops it until the supervisor starts it again, which
  // s6 does unless the service waits on its flag. Resolves once asked, not
  // once stopped: awaitStopped() waits for that.
  async function stop() {
    try {
      setEnabled(false);
    } catch {
      /* gone already */
    }
    try {
      await systemctl('stop', unit);
      tell('stopped');
      return;
    } catch (err) {
      // Under systemd a TERM would only see the unit restarted, and could
      // reach a daemon of the same name that is not ours (libvirt's dnsmasq).
      if (err?.code !== 'ENOENT') {
        const stderr = stderrOf(err);
        if (stderr) console.warn(`systemctl stop ${unit} failed:`, stderr);
        return;
      }
    }
    try {
      await s6svc('-t');
      tell('stopped');
    } catch {
      /* no s6 either */
    }
  }

  // Wait until the daemon has exited, so another one can take its ports.
  async function awaitStopped({ timeoutMs = 10000, intervalMs = 200 } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (await isRunning()) {
      if (Date.now() >= deadline) {
        throw new Error(
          `${processName} is still running ${timeoutMs / 1000} s after it was stopped`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }

  // One change to the daemon at a time, in the order asked: a reload sent
  // while a restart is under way would reach systemd as a second job on the
  // same unit. Two apply hooks can each ask for one back to back. A preflight
  // boot changes nothing: the units on the host belong to the running release.
  let queue = Promise.resolve();
  const inTurn =
    (fn) =>
    (...args) => {
      if (isPreflightBoot()) return Promise.resolve();
      const turn = queue.then(() => fn(...args));
      queue = turn.catch(() => {});
      return turn;
    };

  return {
    isRunning,
    installed,
    restartPending,
    reload: inTurn(reload),
    restart: inTurn(restart),
    stop: inTurn(stop),
    awaitStopped,
  };
}
