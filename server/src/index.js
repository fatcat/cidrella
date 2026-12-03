import express from 'express';
import fs from 'fs';
import path from 'path';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

import morgan from 'morgan';
import { skipAccessLog } from './utils/access-log.js';
import { fileURLToPath } from 'url';

// v0.4.15: backstop for any async handler that throws without a try/catch.
// The primary fix for the v0.4.14 bcrypt crash is in-handler type guards +
// try/catch; this is insurance so a *different* unprotected async handler
// can't kill the process if one slips through.
process.on('unhandledRejection', (reason, _promise) => {
  console.error('Unhandled promise rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
  // Do not exit, the server is expected to stay up. If the error indicates
  // corrupted state (e.g. DB closed), the operator still has cidrella-update
  // and cidrella-rollback as escape hatches.
});

import { grantProxyDbRead } from './utils/proxy-db-access.js';
import { initDb, getDb, getSetting } from './db/init.js';
import * as Range from './models/range.js';
import { reconcileManagedReverseDns } from './models/dns-record.js';
import * as AuditLog from './models/audit-log.js';
import * as Session from './models/session.js';
import { DATA_DIR, AUDIT_PRUNE_INTERVAL_MS } from './config/defaults.js';
import { startHttpsServer, applyHttpRedirectConfig, getHttpsPort } from './utils/http-server.js';
import { sanitizeForLog } from './utils/validation.js';
import { authMiddleware } from './auth/middleware.js';
import { actorMiddleware } from './utils/request-actor.js';
import {
  afterCommitMiddleware,
  holdHooks,
  queueRegen,
  registerHookHandlers,
  resumePendingRegeneration,
} from './utils/after-commit.js';
import authRoutes from './auth/routes.js';
import healthRoutes from './routes/health.js';
import featuresRoutes from './routes/features.js';
import instanceRoutes from './routes/instances.js';
import backendStackRoutes from './routes/backend-stack.js';
import { BackendFeatureError } from './utils/backend-features.js';
import subnetRoutes from './routes/subnets.js';
import rangeTypeRoutes from './routes/range-types.js';
import rangeRoutes from './routes/ranges.js';
import settingsRoutes from './routes/settings.js';
import dnsRoutes from './routes/dns.js';
import dhcpRoutes from './routes/dhcp.js';
import workspaceRoutes from './routes/workspace.js';
import scanRoutes from './routes/scans.js';
import auditRoutes from './routes/audit.js';
import blocklistRoutes from './routes/blocklists.js';
import operationsRoutes from './routes/operations.js';
import setupRoutes from './routes/setup.js';
import geoipRoutes from './routes/geoip.js';
import folderRoutes from './routes/folders.js';
import vlanRoutes from './routes/vlans.js';
import userRoutes from './routes/users.js';
import logRoutes from './routes/logs.js';
import piholeRoutes from './routes/pihole.js';
import interfaceRoutes from './routes/interfaces.js';
import versionRoutes, { reapStaleUpdateStatusOnBoot } from './routes/version.js';
import { ensureCerts, renewCertIfDue, setHttpsServer } from './utils/cert.js';
import { startLeaseSync } from './services/dhcp-lease-sync.js';
import { startDhcpNameSync } from './services/dhcp-lease-ingest.js';
import { startDhcpFollow } from './services/dhcp-follow.js';
import { pruneTombstones } from './sync/log.js';
import { memberSink, setFactsSink } from './sync/facts.js';
import { ensureSyncIdentity, syncSecureContext } from './sync/identity.js';
import { startCollectedUpload } from './sync/collected-upload.js';
import { startMemberSync } from './sync/member.js';
import { isFenced, isMember } from './sync/mode.js';
import { takeOwnOutbox } from './sync/outbox-intake.js';
import { startTakeoverNotices, takeOverIfNamed } from './services/controller-promotion.js';
import { memberWriteGate } from './sync/write-gate.js';
import { followMemberContact } from './services/instance-services.js';
import {
  CURRENT_MS,
  ensureOwnInstance,
  lowestMemberCursor,
  ownInstanceId,
  ownInstanceName,
  setOwnDnsAddresses,
} from './models/sync-instance.js';
import { syncServerDnsDefault } from './models/dhcp-option.js';
import { migrateLegacyScopeOptions, cleanupRedundantGatewayOptions } from './models/dhcp-option.js';
import { canonicalizeExisting as canonicalizeGeoipAllowlist } from './models/geoip-ip-allowlist.js';
import { startBlocklistScheduler } from './utils/blocklist.js';
import {
  startBackupScheduler,
  sweepStaleRestoreArtifacts,
  applyRestoreCarryover,
} from './utils/backup.js';
import {
  refuseAfterFailedCarryover,
  restoreCarryoverFailed,
  setCarryoverFailed,
} from './sync/restore.js';
import { clearBypassAtBoot, listenAddresses, startProxyIfEnabled } from './utils/dns-proxy.js';
import { startGeoipScheduler } from './services/geoip-update.js';
import { startRogueDhcpScheduler } from './utils/rogue-detection.js';
import { startScanScheduler } from './utils/scan-scheduler.js';
import { allBackends, uniqueServices } from './backends/index.js';
import { selectStackAtBoot } from './services/stack-switch.js';
import { startSystemAudit, systemAuditBooted } from './services/system-audit.js';
import { recordAudit } from './services/audit.js';
import { recordVersionChange } from './services/version-audit.js';
import { APP_VERSION } from './utils/version.js';
import { activatePendingBackends, applyAtBoot, HOOK_HANDLERS } from './services/backend-apply.js';
import { ensureNtpEnabled, armDnssecTimecheckWhenSynced } from './utils/timesync.js';
import { resumeInterruptedScans } from './utils/scanner.js';
import { startVendorScheduler } from './utils/mac-vendor.js';
import { startUpdateScheduler } from './utils/update-checker.js';
import { startPassiveLivenessWatcher, startStaleAddressSweep } from './utils/passive-liveness.js';
import { startDhcpFingerprintWatcher } from './utils/dhcp-fingerprint.js';
import { startMetricsAggregator } from './utils/metrics-aggregator.js';
import metricsRoutes from './routes/metrics.js';
import analyticsRoutes from './routes/analytics.js';
import anomalyRoutes from './routes/anomalies.js';
import rogueDhcpRoutes from './routes/rogue-dhcp.js';
import deviceRoutes from './routes/devices.js';
import { initAnalyticsDb } from './db/duckdb.js';
import * as Privileged from './utils/privileged.js';
import { captureBootServiceHealth } from './utils/service-health.js';
import { markBackendReady } from './utils/startup-status.js';
import { isPreflightBoot } from './utils/preflight.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TOMBSTONE_PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const OWN_ADDRESS_REFRESH_MS = 60 * 1000;
const MEMBER_CONTACT_CHECK_MS = 15 * 1000;

// ─── Work on the data of record ───────────────────────────────────
// The two functions below change the data of record on their own initiative:
// repairs at boot, and jobs on a timer. They are kept apart from the rest of
// boot because only the instance that owns that data may run them
// (docs/REDUNDANCY-PLAN.md, section 3). Every install owns its data today.

function repairEstateAtBoot(db) {
  // Migrate legacy DHCP scope columns to scope_options table
  migrateLegacyScopeOptions(db);

  // Remove redundant gateway options that should be inherited from subnet
  cleanupRedundantGatewayOptions(db);

  // Reverse zones are a complete projection of usable managed addresses. Fill
  // gaps left by older releases and replace empty/bare-IP placeholders with a
  // canonical DNS or DHCP hostname when one exists.
  try {
    const ptrRepair = reconcileManagedReverseDns(db);
    if (ptrRepair.inserted > 0 || ptrRepair.updated > 0) {
      console.log(
        `Reconciled reverse DNS: ${ptrRepair.inserted} PTR row(s) inserted, ` +
          `${ptrRepair.updated} updated`,
      );
    }
    for (const skipped of ptrRepair.skipped_subnets) {
      console.warn(
        `Reverse DNS placeholder reconciliation skipped ${skipped.cidr}: ` +
          `${skipped.addresses} usable addresses exceeds the 65536-address safety limit`,
      );
    }
  } catch (err) {
    console.warn('Reverse DNS placeholder reconciliation skipped:', err?.message || err);
  }

  // Rewrite GeoIP allowlist entries to canonical CIDR form and collapse
  // same-network duplicates (idempotent; runs before the proxy loads them).
  // Never let a surprising data shape in this table take the whole
  // appliance down: worst case the allowlist stays un-canonicalized and
  // the proxy still loads whatever is stored.
  try {
    canonicalizeGeoipAllowlist(db);
  } catch (err) {
    console.error(
      'GeoIP allowlist canonicalization failed (continuing with stored values):',
      err.message,
    );
  }

  // Repair stale system "Gateway" range rows whose start_ip doesn't match
  // the subnet's own `gateway_address`. An earlier version of
  // migrateConfigToChild passed the PARENT's gateway IP to createSystemRanges
  // for every child, so /22 → 4x/24 divides left all four children pointing
  // at the parent's gateway IP, which falls outside the child's CIDR and
  // breaks the Grid View's gateway coloring. New divides use the child's
  // gateway; this heal fixes the ones that already landed.
  try {
    const repaired = Range.repairStaleGatewayRanges(db);
    if (repaired.changes > 0)
      console.log(`Repaired ${repaired.changes} stale Gateway range row(s)`);
  } catch (err) {
    console.warn('Gateway range repair skipped:', err?.message || err);
  }

  // Sync server IP into DNS Servers default
  syncServerDnsDefault(db);

  // What this box queued for its controller while it was a member, when it
  // has since taken over as the controller itself: nobody else will ask for
  // it (services/controller-promotion.js takes it in at the takeover; this
  // is for a box that died in between).
  try {
    const taken = takeOwnOutbox(db, { name: ownInstanceName(db), instanceId: ownInstanceId(db) });
    if (taken > 0) console.log(`Took in ${taken} row(s) queued before this box was the controller`);
  } catch (err) {
    console.warn('Outbox intake skipped:', err?.message || err);
  }
}

function pruneAuditLog() {
  try {
    const days = getSetting('audit_log_retention_days');
    const result = AuditLog.pruneAuditLog(getDb(), days);
    if (result.changes > 0) {
      console.log(`Audit log pruned: ${result.changes} entries older than ${days} days removed`);
      recordAudit({
        action: 'audit_log_pruned',
        entityType: 'audit_log',
        source: 'retention',
        details: { removed: result.changes, retention_days: Number(days) },
      });
    }
  } catch (err) {
    console.error('Audit log prune error:', err.message);
  }
}

function startControllerJobs(db) {
  startBackupScheduler();
  startRogueDhcpScheduler();

  // Resume any scans interrupted by server restart, then start scheduler
  resumeInterruptedScans(db);
  startScanScheduler();

  // Mark addresses stale, prune address history, retire long-offline hosts
  startStaleAddressSweep(db);

  pruneAuditLog();
  setInterval(pruneAuditLog, AUDIT_PRUNE_INTERVAL_MS);

  // Deletes every member has taken leave the change log: all of them when
  // there are no members.
  setInterval(() => {
    try {
      pruneTombstones(db, lowestMemberCursor(db) ?? undefined);
    } catch (err) {
      console.error('Change log prune error:', err.message);
    }
  }, TOMBSTONE_PRUNE_INTERVAL_MS).unref();

  // Where this box answers DNS can change under it (an interface edit, a new
  // address from the network): keep the list DHCP clients are given current.
  setInterval(() => {
    try {
      if (setOwnDnsAddresses(db, listenAddresses())) queueRegen('regenerate_dhcp');
    } catch (err) {
      console.error('DNS address refresh error:', err.message);
    }
  }, OWN_ADDRESS_REFRESH_MS).unref();

  // A member out of contact is not given to DHCP clients as a DNS server.
  // Not in the first contact window after a start: a box that was down, or
  // a member just promoted (which restarts), has not heard from the members
  // lately, and they call within seconds.
  const startedAt = Date.now();
  setInterval(() => {
    if (Date.now() - startedAt < CURRENT_MS) return;
    try {
      followMemberContact(db);
    } catch (err) {
      console.error('Member contact check error:', err.message);
    }
  }, MEMBER_CONTACT_CHECK_MS).unref();
}

async function main() {
  // Capture the previous process' systemd/journal crash context before the
  // normal boot path writes enough logs to bury the useful failure lines.
  captureBootServiceHealth();

  // The privileged helper runs the scans' probes and the daemon control
  // (utils/privileged.js). Connect first: boot restarts daemons.
  Privileged.startPrivileged();

  // Ensure data directories exist
  const dataDirs = ['certs', 'backups', 'blocklists', 'geoip'];
  for (const dir of dataDirs) {
    fs.mkdirSync(path.join(DATA_DIR, dir), { recursive: true });
  }
  // What each after-commit hook runs. Registered before anything can queue
  // one (the pending-work resume below, request handlers, the lease watcher).
  registerHookHandlers(HOOK_HANDLERS);
  startDhcpNameSync();

  // Initialize database
  await initDb(DATA_DIR);
  // The DNS proxy's account reads it by an ACL (SEC-070-06). Not waited on:
  // the proxy keeps serving from its last reads until it can open it again.
  void grantProxyDbRead(getDb().name);

  // A restore parks what the backup must not replace (the operator's
  // two-factor enrolment; this box's instances, epoch and DHCP assignment,
  // sync/restore.js) in the restored database; apply it now that the schema
  // is current, before anything asks which instance this is. No-op on every
  // boot that did not follow a restore.
  // If it fails, the instance list and the epoch are the backup's: a lower
  // epoch would let any member fence this box. This boot then talks to no
  // other instance and runs no controller jobs, Settings > Instances says so,
  // and the next boot tries again (the parked carry-over stays).
  try {
    applyRestoreCarryover(getDb());
  } catch (err) {
    setCarryoverFailed(true);
    console.error(
      'Restore carry-over failed; no sync and no controller jobs until a restart:',
      err.message,
    );
  }
  console.log('Database initialized');
  // An update or rollback run from the shell leaves its only trace here.
  if (!isPreflightBoot()) {
    try {
      recordVersionChange(getDb(), { version: APP_VERSION, dataDir: DATA_DIR });
    } catch (err) {
      console.warn('Could not record the version change:', err.message);
    }
  }
  // From here a daemon starting or stopping leaves an audit row.
  startSystemAudit({ boot: true });

  // Which stack serves DNS and DHCP comes from the database, so the services
  // are prepared once it is open and before any hook renders their config.
  // A switch a crash interrupted is undone: the files go back to the stack
  // the setting names.
  const { recovered } = await selectStackAtBoot(getDb());
  for (const service of uniqueServices()) service.prepare();
  if (recovered && !recovered.finished) queueRegen('regenerate_dhcp');

  resumePendingRegeneration();
  // Render the zones once per boot, so a release that changes what the
  // generator writes (0.5.0 local zones, 0.5.1 qualifying SRV names) reaches
  // existing installs without waiting for a DNS edit. Unchanged files are not
  // rewritten and nothing is signaled.
  queueRegen('regenerate_dns');

  // A member holds a copy of the data of record: its controller repairs it,
  // and what this box observes is sent to it, not written here.
  const member = isMember();
  const syncIdentity = ensureSyncIdentity(DATA_DIR);
  if (member) {
    setFactsSink(memberSink);
  } else {
    repairEstateAtBoot(getDb());
    ensureOwnInstance(getDb(), {
      fingerprint: syncIdentity.fingerprint,
      port: getHttpsPort(),
      version: APP_VERSION,
      dnsAddresses: listenAddresses(),
    });
  }

  // Sweep abandoned restore-staging files from a prior crashed restore.
  // A SIGKILL/OOM between upload-start and cleanup strands multi-GB files
  // under DATA_DIR, which then silently consume the very disk headroom
  // the preflight size check is measuring.
  try {
    const swept = sweepStaleRestoreArtifacts();
    if (swept > 0) console.log(`Swept ${swept} stale restore-staging artifact(s)`);
  } catch (err) {
    console.warn('Restore-staging sweep skipped:', err?.message || err);
  }

  // Without the privileged helper (development) this process runs the probes
  // itself; the helper logs its own warning when it says hello.
  if (!Privileged.usesHelper()) {
    try {
      const warning = Privileged.capabilityWarning();
      if (warning) {
        console.warn(
          `[capabilities] ${warning} Active ARP/ICMP liveness scans may report all hosts offline.`,
        );
      }
    } catch (err) {
      console.warn(`[capabilities] Unable to inspect process capabilities: ${err?.message || err}`);
    }
  }

  // Start DHCP lease file watcher
  startLeaseSync(getDb());

  // Start passive liveness watcher (DNS query log → is_online)
  startPassiveLivenessWatcher(getDb());

  // Passive device/OS fingerprinting from dnsmasq log-dhcp output
  startDhcpFingerprintWatcher(getDb());

  // 1. Configure dnsmasq for port 5353 + DHCP interfaces. Both writers skip
  // the write and return false when the composed config matches what's on
  // disk, so a clean reboot no longer blips DNS with a needless restart.
  // We still restart when dnsmasq isn't running at all, the boot path
  // doubles as "make sure DNS is up" and change-detection must not lose that.
  // (The blocklist scheduler's one-time legacy blocklist.conf blanking ~10s
  // in has its own restart guard and stays separate on purpose.)
  // A proxy bypass from before the restart would put the DNS backend on the
  // LAN port and keep the proxy out; the proxy is always tried first.
  clearBypassAtBoot(getDb());
  await applyAtBoot(getDb());
  // A reload or restart that failed while the helper was away (an update
  // restarting it, a crash) is done once it answers again. Once now as well,
  // not awaited: the helper may have come back during the boot apply, before
  // this could listen.
  if (Privileged.usesHelper() && !isPreflightBoot()) {
    Privileged.onHelperHello(() => void activatePendingBackends());
    void activatePendingBackends();
  }

  // Which instance serves DHCP may have changed while this one was down, or
  // a move may have been cut short: this box's server is made to agree, and
  // follows the settings from here on (services/dhcp-follow.js).
  if (!isPreflightBoot()) startDhcpFollow(getDb());

  // DNSSEC: dnsmasq starts lenient on signature timestamps (dnssec-no-timecheck).
  // Make sure NTP is running and arm a one-shot SIGHUP for once the clock syncs,
  // so it switches to enforcing. No-op unless dnssec_enabled.
  if (getSetting('dnssec_enabled') === 'true') {
    await ensureNtpEnabled();
    armDnssecTimecheckWhenSynced();
  }

  // 2. Initialize DuckDB analytics
  await initAnalyticsDb(DATA_DIR);

  // 3. Load blocklist + GeoIP data, then start proxy on port 53 (LAN IPs)
  await startProxyIfEnabled();

  // 3. Start schedulers
  startBlocklistScheduler();
  startGeoipScheduler();
  // update.sh's probe runs on a scratch data directory, which makes it a new
  // single box with nobody to talk to. Should it ever be pointed at a copy
  // of real data, it still speaks to no other instance: no sync, no upload,
  // no takeover, no notice (DHCP following is held back above).
  const speaks = !isPreflightBoot();
  if (member) {
    // A controller that was replaced follows nobody until it is joined to
    // the new one: it has no controller to ask and nothing to send.
    if (speaks && !isFenced(getDb())) {
      // A member the controller names for a handover takes over once it has
      // everything (services/controller-promotion.js).
      startMemberSync(getDb(), { onCurrent: takeOverIfNamed });
      startCollectedUpload(getDb());
    }
  } else if (!restoreCarryoverFailed()) {
    startControllerJobs(getDb());
    // A box that took over as the controller tells the one it replaced.
    if (speaks) startTakeoverNotices(getDb());
  }

  // Start MAC vendor database auto-refresh (every 24h)
  startVendorScheduler();

  // Reap any update-status record left behind by a worker that died before
  // reporting progress (e.g. the v0.4.8/v0.4.9 sudo-NoNewPrivileges trap).
  // Runs before the update checker so the UI never sees a stuck "starting"
  // state on a fresh boot.
  reapStaleUpdateStatusOnBoot();

  // Start update checker (checks GitHub releases periodically)
  startUpdateScheduler();

  // Start metrics aggregator (collects stats every 60s for dashboard)
  startMetricsAggregator(getDb());

  // What this box keeps for as long as the audit log: a backend's own audit
  // log (Kea's legal log) and ended sign-in sessions.
  function pruneHostLogs() {
    try {
      const days = getSetting('audit_log_retention_days');
      for (const backend of allBackends()) {
        const files = backend.pruneLogs?.(Number(days)) || 0;
        if (files > 0)
          console.log(
            `${backend.name} audit log: ${files} file(s) older than ${days} days removed`,
          );
      }
      const sessions = Session.pruneSessions(getDb(), days);
      if (sessions.changes > 0) {
        console.log(`Sessions pruned: ${sessions.changes} older than ${days} days removed`);
      }
    } catch (err) {
      console.error('Log prune error:', err.message);
    }
  }
  pruneHostLogs();
  setInterval(pruneHostLogs, AUDIT_PRUNE_INTERVAL_MS);

  // Generate or load TLS certs
  const { keyPath, certPath } = ensureCerts(DATA_DIR);

  // ensureCerts renews a generated certificate that is near its end at boot;
  // this covers an appliance that stays up past that day. The new certificate
  // is served at once.
  setInterval(
    () => {
      try {
        const renewed = renewCertIfDue();
        if (!renewed) return;
        recordAudit({
          action: 'tls_certificate_updated',
          entityType: 'tls_certificate',
          source: 'renewal',
          before: { certificate: renewed.before },
          after: { certificate: renewed.after },
          details: { source: 'self_signed' },
        });
      } catch (err) {
        console.error('TLS certificate renewal failed:', err.message);
      }
    },
    24 * 60 * 60 * 1000,
  ).unref();

  // Create Express app
  const app = express();
  // Case-sensitive + strict routing. Without these, Express matches
  // '/API/auth/login' to the '/api/auth' mount, but auth middleware
  // compares `req.path.startsWith('/api/')` with a case-sensitive JS
  // string, so uppercased paths skip auth entirely. The trio pentest
  // (2026-04-24) found this pivot let unauthenticated callers burn the
  // change-password rate limiter and produce unguarded 500s on
  // `/API/auth/me`. Turning on case-sensitive routing forces the router
  // to agree with the middleware.
  app.set('case sensitive routing', true);
  app.set('strict routing', true);

  // Middleware
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"], // Vue/PrimeVue injects inline styles
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      // No HSTS. The certificate is self-signed until someone uploads one, and
      // HSTS on a self-signed host makes the browser's certificate warning
      // impossible to click past, locking the user out by name for a year.
      // max-age=0 clears an entry an older release left, on a visit where the
      // browser trusts the certificate (it ignores the header otherwise).
      strictTransportSecurity: { maxAge: 0, includeSubDomains: false },
    }),
  );
  app.use((req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    next();
  });
  app.use(morgan('short', { skip: skipAccessLog }));
  // gzip everything compressible above the default 1 KB. A full-network
  // address read (4,096 rows for a /20 in the grid view) is 4 MB of JSON
  // that shrinks about ten to one. The log stream is left alone: an event
  // stream has to leave as it is written, and gzip would hold it.
  app.use(
    compression({
      filter: (req, res) =>
        !String(res.getHeader('Content-Type') || '').startsWith('text/event-stream') &&
        compression.filter(req, res),
    }),
  );
  app.use(express.json());

  // Attach req.afterCommit(hookName) for routes to queue dedup'd regen.
  // Hooks fire on res.on('finish') so regen never blocks the HTTP response.
  app.use(afterCommitMiddleware);

  // API browser, developer tool only. Mounts /api-browser which enumerates
  // every registered route and offers an interactive client. In a release
  // audit the validator flagged that it was (a) pre-auth, (b) exposed a
  // full route inventory to unauthenticated callers, and (c) relaxed CSP
  // with `unsafe-inline`. Gate it to non-production explicitly so it never
  // mounts in a real deployment. The systemd unit sets NODE_ENV=production.
  if (process.env.NODE_ENV !== 'production') {
    const { default: apiBrowserRoutes } = await import('./routes/api-browser.js');
    app.use('/api-browser', apiBrowserRoutes);
  }

  // Internal API for anomaly detection sidecar (pre-auth, localhost-only)
  const { default: internalAnalyticsRoutes } = await import('./routes/internal-analytics.js');
  app.use('/api/internal/analytics', internalAnalyticsRoutes);

  // What instances say to each other, by a member's credential or a join
  // token rather than a user's session. Refused whole on a boot whose restore
  // carry-over failed.
  const { default: syncRoutes, syncAddressLimiter } = await import('./routes/sync.js');
  app.use('/api/sync', syncAddressLimiter, refuseAfterFailedCarryover);
  const { default: collectedRoutes } = await import('./routes/sync-collected.js');
  app.use('/api/sync/collected', collectedRoutes);
  app.use('/api/sync', syncRoutes);

  // Auth middleware for API routes
  app.use(authMiddleware);
  // Names the signed-in user on the records written for this request.
  app.use(actorMiddleware);
  // A member changes nothing in the data of record: the controller does.
  app.use(memberWriteGate);

  // v0.4.15: authenticated write rate-limiter. v0.4.14 had only the login
  // limiter, so a compromised/bought token could fill the DB, thrash dnsmasq
  // regen, or spam audit_log at unlimited rates. This caps POST/PUT/PATCH/
  // DELETE per user (fallback to IP for anon/unauthed preflight). Reads are
  // intentionally unlimited, the calculate endpoint has its own cap, and
  // the rest are cheap.
  //
  // MUST be mounted AFTER authMiddleware, otherwise req.user is undefined
  // and every request keys off the same IP-fallback bucket, silently
  // short-circuiting the limiter (the v0.4.15 API agent caught this
  // exact bug in the initial commit; the first post-release patch moved
  // this mount below the auth middleware).
  const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300, // 5/sec sustained per user, plenty for a human, too slow to brick the server
    message: { error: 'Too many write requests. Slow down or retry later.' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req, res) => {
      if (req.user?.id) return `u:${req.user.id}`;
      // express-rate-limit v8+ insists on ipKeyGenerator for IPv6 safety.
      return ipKeyGenerator(req, res);
    },
    skip: (req) => {
      if (!req.path.startsWith('/api/')) return true;
      if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
      // The login/change-password limiters cover their own paths at a
      // stricter cadence; don't double-charge.
      if (req.path.startsWith('/api/auth/login')) return true;
      if (req.path.startsWith('/api/auth/change-password')) return true;
      return false;
    },
  });
  app.use(writeLimiter);

  // Dev-only tracking endpoint (set DEV_TRACKING=1 to enable)
  if (process.env.DEV_TRACKING === '1') {
    const { default: trackingRoutes } = await import('./routes/tracking.js');
    app.use('/api/dev/tracking', trackingRoutes);
    console.log('Dev interaction tracking enabled');
  }

  // API routes
  app.use('/api/auth', authRoutes);
  // First-run step markers; the API is never gated on them.
  app.use('/api/setup', setupRoutes);
  app.use('/api/health', healthRoutes);
  app.use('/api/features', featuresRoutes);
  app.use('/api/instances', instanceRoutes);
  app.use('/api/subnets', subnetRoutes);
  app.use('/api/range-types', rangeTypeRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/dns', dnsRoutes);
  app.use('/api/dhcp/rogue', rogueDhcpRoutes);
  app.use('/api/backend-stack', backendStackRoutes);
  app.use('/api/devices', deviceRoutes);
  app.use('/api/dhcp', dhcpRoutes);
  app.use('/api/workspace', workspaceRoutes);
  app.use('/api/scans', scanRoutes);
  app.use('/api/audit', auditRoutes);
  app.use('/api/blocklists', blocklistRoutes);
  app.use('/api/operations', operationsRoutes);
  app.use('/api/geoip', geoipRoutes);
  app.use('/api/folders', folderRoutes);
  app.use('/api/vlans', vlanRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/logs', logRoutes);
  app.use('/api/pihole', piholeRoutes);
  app.use('/api/interfaces', interfaceRoutes);
  app.use('/api/metrics', metricsRoutes);
  app.use('/api/analytics', analyticsRoutes);
  app.use('/api/anomalies', anomalyRoutes);
  app.use('/api/version', versionRoutes);
  app.use('/api/subnets/:subnetId/ranges', rangeRoutes);

  // JSON 404 for unknown /api paths. v0.4.14 fell through to the HTML SPA
  // fallback, breaking any API client parsing JSON. Mount AFTER all route
  // registrations so real handlers still win, but BEFORE the SPA fallback.
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Block page for filtered domains
  app.get('/blocked', (req, res) => {
    const rawDomain = req.query.domain || req.hostname;
    const domain = String(rawDomain)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
    res.status(200).send(`<!DOCTYPE html>
<html><head><title>Blocked</title>
<style>body{font-family:system-ui,sans-serif;display:flex;justify-content:center;align-items:center;height:100vh;margin:0;background:#f5f5f5}
.card{background:white;padding:2rem;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,.1);text-align:center;max-width:400px}
h1{color:#e74c3c;margin:0 0 1rem}p{color:#666}</style>
</head><body><div class="card">
<h1>Blocked</h1>
<p>Access to <strong>${domain}</strong> has been blocked by your network administrator.</p>
</div></body></html>`);
  });

  // Global API error handler.
  // v0.4.15: generic response body for 5xx so raw err.message, which in
  // v0.4.14 leaked SQLite bind errors, `.toLowerCase is not a function`, and
  // JSON parser text, no longer reaches the client. Full detail stays in
  // the server log. Explicit 4xx errors (thrown with err.status set) are
  // passed through because routes use that path to surface validation
  // messages to clients.
  app.use('/api', (err, req, res, _next) => {
    const msg = err.message || 'Internal server error';

    // Detect missing table errors from SQLite, this one IS useful to the
    // operator (tells them to restart so migrations apply) and doesn't leak
    // anything attacker-controlled.
    if (msg.includes('no such table')) {
      const match = msg.match(/no such table:\s*(\S+)/);
      const table = match ? match[1] : 'unknown';
      console.error(`Missing table "${table}". Database migrations may not have been applied`);
      return res.status(500).json({
        error: `Missing database table "${table}". Please restart the server to apply pending migrations.`,
      });
    }

    const status = err.status || 500;
    if (status >= 500) {
      console.error('API 5xx [%s]:', sanitizeForLog(`${req.method} ${req.originalUrl}`), msg);
      return res.status(status).json({ error: 'Internal server error' });
    }
    // Body-parse errors from express.json() leak parser detail ("Expected
    // ',' or '}' after ..."). Collapse those to a generic message.
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && 'body' in err)) {
      return res.status(400).json({ error: 'Invalid JSON body' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request body too large' });
    }
    // 4xx errors, route code already wrote a clean message; trust it.
    if (err instanceof BackendFeatureError) {
      return res.status(status).json({ error: msg, code: err.code, feature: err.feature });
    }
    res.status(status).json({ error: msg });
  });

  // Serve Vue frontend (built files)
  const clientDist = path.join(__dirname, '..', '..', 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    // A built asset that is not there is a 404, never the SPA page: a tab
    // from before a deploy asks for chunks the new build removed, and
    // index.html in their place is refused as a script with no clear cause.
    // The 404 lets the client's stale-chunk reload take over.
    app.use('/assets', (req, res) => {
      res.status(404).json({ error: 'Not found' });
    });
    // SPA fallback, serve index.html for all non-API routes
    app.get(/^(?!\/api).*/, (req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  } else {
    app.get('/', (req, res) => {
      res.json({ message: 'CIDRella API running. Client not built yet.' });
    });
  }

  // HTTPS server, utils/http-server.js owns the listen + live-swap. It
  // reads the effective port from DB setting `https_port` first, falling
  // through to process.env.HTTPS_PORT and finally 8443. A UI edit to
  // `https_port` triggers a live port change via applyHttpsPortChange()
  // without a service restart.
  await startHttpsServer({
    app,
    keyPath,
    certPath,
    setHttpsServer,
    syncContext: () => syncSecureContext(DATA_DIR),
    onReady: () => {
      try {
        markBackendReady();
      } catch (err) {
        console.warn(`Unable to clear startup status: ${err?.message || err}`);
      }
      // Boot is over once the hooks it queued have run: daemon events after
      // that are recorded in full.
      holdHooks()
        .then((release) => {
          systemAuditBooted();
          release();
        })
        .catch(() => systemAuditBooted());
    },
  });

  // HTTP redirect, same lifecycle pattern. v0.4.15 adds a UI toggle to
  // disable it entirely (when TLS is fronted by nginx/traefik) and a UI
  // editable port setting.
  await applyHttpRedirectConfig();
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
