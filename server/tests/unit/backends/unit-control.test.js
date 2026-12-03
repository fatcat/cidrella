/**
 * createUnitControl without systemctl (Docker): s6 supervises the daemon,
 * the web app asks s6 to signal it (s6-svc: the daemon runs as an account of
 * its own, SEC-070-10), and a daemon kept down until wanted (Kea) waits on
 * its enable file.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));
vi.mock('../../../src/utils/run-command.js', async () =>
  (await import('../../helpers/fake-run-command.js')).fakeRunCommandModule(execFileSync),
);
// The helper, for the case where the privileged helper runs the changes.
const { helperRun } = vi.hoisted(() => ({ helperRun: vi.fn() }));
vi.mock('../../../src/utils/helper-client.js', () => ({
  helperRun,
  helperPeer: () => null,
  helperConnected: () => false,
  startHelperClient: vi.fn(),
}));

const { createUnitControl } = await import('../../../src/backends/shared/unit-control.js');
const { unitEvents } = await import('../../../src/backends/shared/unit-events.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-control-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const enableFile = path.join(dir, 'runtime', 'kea-dhcp4.enabled');
const restartPendingFile = path.join(dir, 'runtime', 'restart-pending');

const noSystemctl = Object.assign(new Error('spawn systemctl ENOENT'), { code: 'ENOENT' });
const noS6 = Object.assign(new Error('spawn s6-svc ENOENT'), { code: 'ENOENT' });
const notRunning = Object.assign(new Error('pidof: no process'), { status: 1 });

// No systemctl. Under s6 (Docker) s6-svc is there; on a native install whose
// helper is away there is neither. pidof finds the daemon or not.
function host({ running, s6 = true }) {
  execFileSync.mockImplementation((cmd) => {
    if (cmd === 'systemctl') throw noSystemctl;
    if (cmd === 's6-svc' && !s6) throw noS6;
    if (cmd === 'pidof' && !running) throw notRunning;
  });
}
const s6svc = (flag, service) => [
  's6-svc',
  [flag, path.join('/run/service', service)],
  expect.any(Object),
];
const signals = () => execFileSync.mock.calls.filter(([cmd]) => ['pkill', 'kill'].includes(cmd));

beforeEach(() => {
  execFileSync.mockReset();
  fs.rmSync(path.join(dir, 'runtime'), { recursive: true, force: true });
});

describe('createUnitControl under s6', () => {
  const control = () =>
    createUnitControl({
      unit: 'cidrella-kea@dhcp4',
      processName: 'kea-dhcp4',
      s6Service: 'kea-dhcp4',
      restartPendingFile,
      enableFile,
    });

  it('enables a daemon that is waiting, with no restart left pending', async () => {
    host({ running: false });
    const unit = control();
    await unit.restart();
    expect(fs.existsSync(enableFile)).toBe(true);
    expect(unit.restartPending()).toBe(false);
  });

  it('restarts a running daemon by a TERM s6 sends, and keeps it enabled', async () => {
    host({ running: true });
    await control().restart();
    expect(execFileSync).toHaveBeenCalledWith(...s6svc('-t', 'kea-dhcp4'));
    expect(signals()).toEqual([]);
    expect(fs.existsSync(enableFile)).toBe(true);
  });

  it('reloads by a HUP s6 sends, never a signal of its own', async () => {
    host({ running: true });
    const unit = control();
    await unit.reload();
    expect(execFileSync).toHaveBeenCalledWith(...s6svc('-h', 'kea-dhcp4'));
    expect(signals()).toEqual([]);
    expect(unit.restartPending()).toBe(false);
  });

  it('stops by removing the file first, so s6 does not start it again', async () => {
    host({ running: true });
    const unit = control();
    await unit.restart();
    await unit.stop();
    expect(fs.existsSync(enableFile)).toBe(false);
    expect(execFileSync).toHaveBeenLastCalledWith(...s6svc('-t', 'kea-dhcp4'));
  });

  it('marks a restart pending where neither systemctl nor s6 answers', async () => {
    host({ running: false, s6: false });
    const unit = createUnitControl({
      unit: 'cidrella-dnsmasq',
      processName: 'dnsmasq',
      s6Service: 'dnsmasq',
      restartPendingFile,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await unit.restart();
    warn.mockRestore();
    expect(unit.restartPending()).toBe(true);
  });

  it('touches no file under systemd', async () => {
    execFileSync.mockImplementation(() => {});
    await control().restart();
    expect(fs.existsSync(enableFile)).toBe(false);
  });
});

describe('createUnitControl with a disable flag (dnsmasq)', () => {
  const disableFile = path.join(dir, 'runtime', 'dnsmasq.disabled');
  const control = () =>
    createUnitControl({
      unit: 'cidrella-dnsmasq',
      processName: 'dnsmasq',
      s6Service: 'dnsmasq',
      restartPendingFile,
      disableFile,
    });

  it('stop sets the flag under systemd too, so the unit stays down at boot', async () => {
    execFileSync.mockImplementation(() => {});
    await control().stop();
    expect(fs.existsSync(disableFile)).toBe(true);
    expect(execFileSync).toHaveBeenCalledWith(
      'systemctl',
      ['stop', 'cidrella-dnsmasq'],
      expect.any(Object),
    );
  });

  it('restart clears the flag before asking systemctl, whose start condition reads it', async () => {
    let flagAtRestart;
    execFileSync.mockImplementation((cmd, args) => {
      if (cmd === 'systemctl' && args[0] === 'restart') flagAtRestart = fs.existsSync(disableFile);
    });
    const unit = control();
    await unit.stop();
    await unit.restart();
    expect(flagAtRestart).toBe(false);
    expect(unit.restartPending()).toBe(false);
  });

  it('under s6 a stopped daemon waits, with no restart left pending', async () => {
    host({ running: false });
    const unit = control();
    await unit.stop();
    await unit.restart();
    expect(fs.existsSync(disableFile)).toBe(false);
    expect(unit.restartPending()).toBe(false);
  });
});

describe('awaitStopped', () => {
  const unit = () =>
    createUnitControl({
      unit: 'cidrella-dnsmasq',
      processName: 'dnsmasq',
      s6Service: 'dnsmasq',
      restartPendingFile,
    });

  it('returns once the daemon has exited', async () => {
    let checks = 0;
    execFileSync.mockImplementation((cmd) => {
      if (cmd === 'systemctl') throw noSystemctl;
      if (cmd === 'pidof' && ++checks >= 3) throw notRunning;
    });
    await unit().awaitStopped({ timeoutMs: 2000, intervalMs: 1 });
    expect(checks).toBe(3);
  });

  it('names the daemon when it outlives the timeout', async () => {
    host({ running: true });
    await expect(unit().awaitStopped({ timeoutMs: 20, intervalMs: 5 })).rejects.toThrow(
      /dnsmasq is still running/,
    );
  });
});

describe('createUnitControl under systemd', () => {
  const control = () =>
    createUnitControl({
      unit: 'cidrella-dnsmasq',
      processName: 'dnsmasq',
      s6Service: 'dnsmasq',
      restartPendingFile,
    });

  it('never sends a TERM by name when systemctl refuses a stop', async () => {
    execFileSync.mockImplementation((cmd) => {
      if (cmd === 'systemctl') {
        throw Object.assign(new Error('Unit cidrella-dnsmasq.service not loaded.'), {
          status: 5,
          stderr: Buffer.from('Unit cidrella-dnsmasq.service not loaded.'),
        });
      }
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await control().stop();
    warn.mockRestore();
    expect(execFileSync.mock.calls.map(([cmd]) => cmd)).toEqual(['systemctl']);
  });

  it('says whether the unit is installed here', async () => {
    execFileSync.mockReturnValueOnce(Buffer.from('loaded\n'));
    expect(await control().installed()).toBe(true);
    expect(execFileSync).toHaveBeenCalledWith(
      'systemctl',
      ['show', '-p', 'LoadState', '--value', 'cidrella-dnsmasq'],
      expect.anything(),
    );
    execFileSync.mockReturnValueOnce(Buffer.from('not-found\n'));
    expect(await control().installed()).toBe(false);
  });

  it('counts the daemon as installed where s6 runs it', async () => {
    host({ running: false });
    expect(await control().installed()).toBe(true);
  });
});

describe('the events a daemon change emits', () => {
  const control = () =>
    createUnitControl({
      unit: 'cidrella-dnsmasq',
      processName: 'dnsmasq',
      s6Service: 'dnsmasq',
      restartPendingFile,
    });
  let seen;
  const listen = (event) => seen.push(event.action);
  beforeEach(() => {
    seen = [];
    unitEvents.on('unit', listen);
  });
  afterEach(() => unitEvents.off('unit', listen));

  it('says restarted after systemctl restarts it, and stopped after it stops', async () => {
    execFileSync.mockImplementation(() => Buffer.from(''));
    await control().restart();
    await control().stop();
    expect(seen).toEqual(['restarted', 'stopped']);
  });

  it('says restart_failed when neither systemctl nor s6 can restart it', async () => {
    host({ running: false, s6: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await control().restart();
    warn.mockRestore();
    expect(seen).toEqual(['restart_failed']);
  });

  it('says nothing for a reload', async () => {
    execFileSync.mockImplementation(() => Buffer.from(''));
    await control().reload();
    expect(seen).toEqual([]);
  });
});

describe('a hung systemctl', () => {
  it('counts as a failed restart once it times out, never a wait forever', async () => {
    execFileSync.mockImplementation((cmd, args, options) => {
      if (cmd === 'systemctl' && args[0] === 'restart') {
        expect(options.timeout).toBeGreaterThan(0);
        throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT', killed: true });
      }
      if (cmd === 's6-svc') throw noS6;
    });
    const unit = createUnitControl({
      unit: 'cidrella-dnsmasq',
      processName: 'dnsmasq',
      s6Service: 'dnsmasq',
      restartPendingFile,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await unit.restart();
    warn.mockRestore();
    expect(unit.restartPending()).toBe(true);
  });
});

describe('createUnitControl in a preflight boot', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('changes nothing on the host, and may still look', async () => {
    vi.stubEnv('CIDRELLA_PREFLIGHT', '1');
    const control = createUnitControl({
      unit: 'cidrella-kea@dhcp4',
      processName: 'kea-dhcp4',
      s6Service: 'kea-dhcp4',
      restartPendingFile,
      enableFile,
    });
    await control.restart();
    await control.reload();
    await control.stop();
    expect(execFileSync).not.toHaveBeenCalled();
    expect(fs.existsSync(enableFile)).toBe(false);

    await control.isRunning();
    expect(execFileSync).toHaveBeenCalledWith(
      'systemctl',
      ['is-active', '--quiet', 'cidrella-kea@dhcp4'],
      expect.anything(),
    );
  });
});

describe('createUnitControl with the privileged helper', () => {
  afterEach(() => vi.unstubAllEnvs());
  const control = () =>
    createUnitControl({
      unit: 'cidrella-dnsmasq',
      processName: 'dnsmasq',
      s6Service: 'dnsmasq',
      restartPendingFile,
    });

  it('has the helper restart, reload and stop it, and reads the state itself', async () => {
    vi.stubEnv('CIDRELLA_HELPER_SOCKET', '/run/cidrella-helper/helper.sock');
    helperRun.mockReset().mockResolvedValue({ ok: true, code: 0, stdout: '', stderr: '' });
    const unit = control();
    await unit.restart();
    await unit.reload();
    await unit.stop();
    expect(helperRun.mock.calls.map(([op, args]) => [op, args.verb, args.unit])).toEqual([
      ['unit', 'restart', 'cidrella-dnsmasq'],
      ['unit', 'reload', 'cidrella-dnsmasq'],
      ['unit', 'stop', 'cidrella-dnsmasq'],
    ]);
    expect(execFileSync.mock.calls.filter(([cmd]) => cmd === 'systemctl')).toEqual([]);
    expect(unit.restartPending()).toBe(false);

    await unit.isRunning();
    expect(execFileSync).toHaveBeenCalledWith(
      'systemctl',
      ['is-active', '--quiet', 'cidrella-dnsmasq'],
      expect.anything(),
    );
  });

  it('marks a restart pending when the helper is not answering', async () => {
    vi.stubEnv('CIDRELLA_HELPER_SOCKET', '/run/cidrella-helper/helper.sock');
    helperRun.mockReset().mockResolvedValue(null);
    execFileSync.mockImplementation((cmd) => {
      if (cmd === 's6-svc') throw noS6;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unit = control();
    await unit.restart();
    warn.mockRestore();
    expect(unit.restartPending()).toBe(true);
  });

  it('marks a restart pending when a reload reaches the daemon neither way', async () => {
    vi.stubEnv('CIDRELLA_HELPER_SOCKET', '/run/cidrella-helper/helper.sock');
    helperRun.mockReset().mockResolvedValue(null);
    // No s6 on a native install: the web app's account cannot signal a
    // daemon that runs as another (SEC-070-10).
    execFileSync.mockImplementation((cmd) => {
      if (cmd === 's6-svc') throw noS6;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unit = control();
    await unit.reload();
    expect(unit.restartPending()).toBe(true);

    // A reload that works later leaves it: what failed may have been a restart.
    helperRun.mockResolvedValue({ ok: true, code: 0, stdout: '', stderr: '' });
    await unit.reload();
    warn.mockRestore();
    expect(unit.restartPending()).toBe(true);
  });

  it('leaves nothing pending when s6 delivers the reload', async () => {
    host({ running: true });
    const unit = control();
    await unit.reload();
    expect(execFileSync).toHaveBeenCalledWith(...s6svc('-h', 'dnsmasq'));
    expect(unit.restartPending()).toBe(false);
  });
});
