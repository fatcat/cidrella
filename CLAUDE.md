# CIDRella

IP Address Management (IPAM) appliance with DNS and DHCP via dnsmasq. Single-box deployment:
Node.js 24 + Express 5 + better-sqlite3 on the backend, Vue 3 + PrimeVue v4 + Pinia + Vite on
the frontend, dnsmasq managed alongside. Ships as a signed release tarball installed natively
(systemd, A/B slots) or via Docker.

The agent instructions every coding agent shares (the canonical IP model gate, IPv4 and IPv6,
repository workflow) live in AGENTS.md, imported here so Claude Code loads them every session:

@AGENTS.md

## Layout

- `server/`: Express API, SQLite models, the DNS/DHCP backend layer (`src/backends/`: registry,
  contract, and the dnsmasq adapter in `backends/dnsmasq/`), DNS proxy. Entry:
  `server/src/index.js` (prod boots via `server/src/launcher.js`).
- `client/`: Vue 3 SPA. Built output is served by the server.
- `scripts/`: install/update/rollback, release build (`build-release.sh`), systemd units,
  integration test harness (`test-harness/`).
- `docs/`: architecture and feature docs. `docs/SESSION-STATUS.md` is the canonical
  project-status document; `PLAN.md` tracks phases; `RELEASE-NOTES.md` per release.

## Testing

Run from the repo root (the scripts handle the `cd` into each package):

```bash
npm test               # full suite: server then client
npm run test:server    # server unit + integration (vitest)
npm run test:client    # client unit (vitest)
npm run test:sidecar   # anomaly sidecar rules (python3 unittest, stdlib only, no venv needed)
npm run lint           # ESLint (flat config, correctness-focused) + import guards, must exit 0
npm run build:client   # production client build, a build failure is a test failure
npm run check:reuse    # duplicate helpers, duplicate scoped CSS, hand-built confirm dialogs (baselined)
npm run hunt:workspace # 300 seeded random walks through the Networks workspace (model test)
```

The Networks workspace has a model-based test (`client/tests/unit/views/networks-workspace/model/`,
read its `README.md`). Seeded random walks click through a fake estate and check the screen against
invariants after every step; a failure shrinks to a `walk([...])` for `regressions.test.js`. When
the workspace gains a control or a display rule, add it to `driver.js` or `violations` there.
Components carry `data-row-id`, `data-zone-id`, `data-scope-id`, `data-network-id` and
`data-folder-id` for it; keep them when refactoring, like `data-track`.

A migration test builds its database with `databaseThrough(n)` in `tests/helpers/migrations.js`
(every migration up to n, then `migrate(n + 1)`, or `migrateThrough()` for the rest; pass
`{ tmpDirs }` to have its directory cleaned up with the test's own). The backup round-trip test
builds its schema-54 database at the live data path and keeps its own.

Backups have a round-trip test (`server/tests/integration/backup-round-trip.test.js`): export,
change everything, restore, restart, and every table and carried file must match, but for what a
restore promises to change. A new table is covered automatically; a new file or directory under
`DATA_DIR` that backups carry goes in its `CARRIED` list. Server code that reads `DATA_DIR` when it
loads (`config/defaults.js`, so `utils/backup.js`) needs `tests/helpers/isolated-data-dir.js`
imported first in its test file; `setupTestDb` sets `DATA_DIR` too late for it.

The Kea adapter has a live check against a real Kea 3 install (`kea-dhcp4 -t` on what CIDRella
renders, every catalog option included). It is skipped unless `KEA_LIVE=1`:
`cd server && KEA_LIVE=1 npx vitest run tests/integration/backends/kea/live.test.js`. Run it on a
host or container with ISC's `isc-kea-dhcp4`, `isc-kea-dhcp6` and `isc-kea-hooks` packages
(`scripts/lib/kea-install.sh` installs them in a `node:22-trixie` container). It also starts each
daemon, which needs `CAP_NET_RAW` for the ping check: root, or `setpriv` with ambient caps.

The PowerDNS adapter has a live check too, skipped unless `PDNS_LIVE=1`:
`cd server && PDNS_LIVE=1 npx vitest run tests/integration/backends/pdns/live.test.js`. It starts
Authoritative and Recursor on what CIDRella renders and queries every record type, an edit, and
DNSSEC through CIDRella's forwarder. Run it as root or `cidrella` on a host with PowerDNS's
`pdns-server`, `pdns-backend-sqlite3` and `pdns-recursor` (`scripts/lib/pdns-install.sh` adds the
repository), ports 5300, 5353, 5356 and 8053 free on loopback, and outbound DNS to
`PDNS_LIVE_UPSTREAM` (9.9.9.9 by default).

CI (`.github/workflows/ci.yml`) runs lint + the format check + both test suites + the client build + the
release-version guard on every push to main; CodeQL runs taint-flow security analysis.
SonarQube Cloud (project `fatcat_cidrella`, configured in `sonar-project.properties`) runs in
its own workflow, `.github/workflows/sonar.yml`: on a pull request to main and on demand (Run
workflow, any branch), never on a plain push. It runs the suites with `--coverage` (lcov into
`server/coverage/` and `client/coverage/`; `npm test` does not) and then the scan. It is not a
required check, and it is skipped where the `SONAR_TOKEN` secret is absent (Dependabot and fork
pull requests).
Dependabot delivers grouped weekly dependency PRs. Prefer merging those over manual
lockfile bumps.

End-to-end install/upgrade behavior is covered by the integration harness at
`scripts/test-harness/`. Read `manifest.json` first (agent-facing catalog of scenarios),
run via `scripts/test-harness/run.sh`. It wipes the target host between scenarios: only ever
point it at the designated throwaway test host, NEVER production.

## Development

```bash
npm run dev:server     # backend on local data dir
npm run dev:client     # vite dev server (hot reload)
```

Iterate locally; the test LXC is for release-upgrade validation, not day-to-day development.

## Conventions

- **Canonical IP model gate**: before changing IP allocation, address
  classification, hostname selection, reverse DNS, DHCP/DNS synchronization,
  topology projection, migration reconciliation, or related UI display logic,
  follow the mandatory contract and validation rules in `AGENTS.md`. The
  canonical semantics live in `docs/ARCHITECTURE.md`, `docs/API_MODEL.md`,
  `docs/IP-LIFECYCLE-GOVERNANCE-PLAN.md`, and the IP ADRs. Do not introduce a
  second precedence tree outside the lifecycle service and read model.
- **Migrations** (`server/src/db/migrations/`) are numbered and append-only. Number 048 is
  intentionally skipped (burned by an orphan-migration incident). Never reuse it. New
  migrations take the next free number.
- **Data paths** come from the `DATA_DIR` env var (`/data` in Docker, `/var/lib/cidrella`
  native, `server/data/` in dev). Never hardcode them.
- **Architecture**: releases are **linux-x64 only**, arm64 was discontinued after v0.4.15
  (no field hardware to validate bundled native modules on). `build-release.sh` refuses
  other arches; `install.sh`/`update.sh` refuse on arm64 hosts.
- **Versioning**: only the ROOT `package.json` version is release-tracked, and it must match
  the newest `## vX.Y.Z` heading in `RELEASE-NOTES.md` (enforced at build time by
  `scripts/check-release-version.js`). The `server/` and `client/` package.json versions are
  intentionally stale and unread, don't bump them.
- **Release packaging**: `.buildignore` controls tarball contents (rsync exclude rules,
  anchor dev-only patterns with a leading `/`). `scripts/check-staging-imports.js` (import
  completeness) and `scripts/check-release-version.js` (version == release-notes heading) run
  during the build and fail it on violation. Releases are built and signed by the maintainer
  (`scripts/build-release.sh`); signing requires an interactive TTY.
- **Review findings** live in `REVIEW.md` (tracked) until they are fixed; the rules are in
  `AGENTS.md` (Review findings). A fixed finding is deleted in the commit that fixes it, which
  names its ID.
- **Work tracking is split by how far along the work is, and the split is deliberate.**
  `TODO.md` is for things that have NOT begun: an idea, no context yet. `BACKLOG.md` is for
  work IN FLIGHT: started, deferred, or blocked, where thought or code has already been spent
  and there is a blocker, a measurement, or a rejected approach worth keeping. An item
  graduates from TODO to BACKLOG when it acquires that context. `BACKLOG.md` is the ONLY
  backlog: it was consolidated from four scattered locations on 2026-08-19, and `REVIEW.md`,
  `PLAN.md` and `docs/SESSION-STATUS.md` now point at it rather than carrying their own lists.
  Do not start a fifth. `REVIEW.md` lists known issues, not work: a finding moves to
  `BACKLOG.md` only once work on it has started and stalled.
- **Screenshots and throwaway prototypes** go in `screenshots/` (gitignored), never the repo
  root.
- **Shared things exist, use them.** Before writing a component, style rule or helper, check
  this list and grep for the name. Client: every vendor component is imported through
  `client/src/ui/*.js`, never from the package; `EmptyState`, `StatusDot`, `StatusBadge`,
  `AddressTypePill`, `ConfirmDialog` (every danger or warn confirmation, with
  `type-to-confirm` for the typed gates), `ScanToggle` (`inherits-from` names the parent),
  `DiscardPrompt` + `useDiscardGuard`, `AllowlistDialog`, `dns/ResolverPicker` (a resolver choice: preset, custom or none; `utils/resolvers.js`
  describes selections) and `dns/ResolverTestDialog`, `dhcp/DhcpOptionTable` (the DHCP option editor
  table: Settings defaults and Bulk Change; `composables/useDhcpOptionCatalog.js` loads its
  catalog and builds the request body), `networks-workspace/dialogs/RangeTypeDialog`
  + `RangeTypeFields` (the one Network Range Type editor: Settings uses the dialog, RangeEditor
  the fields inline; type writes go through the subnet store so its type cache drops), `WorkspaceHead` (title, lede, Refresh and the range select of a
  reworked Analytics section), `SeriesChart` (every area chart of minute rows, with per-series
  `aggregate` and `summary`; legend chips toggle series), `StackedBar` (a split as one bar with
  a toggling legend; `dashboard/AllocationBar` wraps it), `TopList` (a ranked list with bars,
  every top-10), `dashboard/FigureCard`; `utils/format.js` (`apiError`,
  `formatNumber`, `displayOnlineStatus`, `EMPTY_CELL`), `utils/chart-config.js` (colors,
  `RANGE_OPTIONS`, `rangeLabel`, line and doughnut options), `utils/dateFormat.js` (`hasTZ`: does a timestamp already end in a timezone), `utils/keyboard.js` (`MOD_LABEL`, `isModShortcut`: Ctrl, or Command on a Mac, for every shortcut and its hint),
  `utils/proxy-perf.js` (the resolution and process figures from the proxy-perf rows),
  `utils/service-chips.js` (the backend, proxy and forwarder chips), `utils/backend-status.js`
  (`backendUnits`: the DNS/DHCP backends from a health payload, one unit per daemon named by
  its server label, an idle one (radvd with nothing to advertise) counted as running, with the
  pre-0.5.1 dnsmasq flag as fallback; a unit whose roles are all switched off is `off`;
  `unitState` is the one wording and tone for a unit; every chip or row naming a backend reads
  it), `utils/ipTableDisplay.js`
  (`ipSourceLabel`, the one label for a DNS, DHCP or detection source), and in
  `views/networks-workspace-data.js` the `ipRowFields` adapter that fills every shared IP
  column for the workspace tables (both the Addresses and DHCP adapters spread it; add a
  column there, never in one adapter), and `dnsRecordSummary` (the one wording for the DNS
  records behind an address, disabled ones named). The Addresses, DNS and DHCP tables are ONE
  table model: `networks-workspace/workspace-columns.js` holds the one catalog every one of
  them offers, and `LOCKED` the columns each cannot hide (they reorder); the server attaches
  what the other tables know with `models/ip-row-facts.js` (`dns_record`, `dhcp`). Filtering,
  counting and sorting any column is `utils/ip-columns.js` (one getter per column key; its test
  checks the keys against the client catalog), and the client control is
  `components/table/FilterMenu.vue`; never build filter choices from the rows on screen. Shared styles: `assets/utilities.css` (global, loaded by
  `main.js`: `muted`, `text-sm`, `w-full`, `mono`, `sr-only`, `action-buttons`,
  `dialog-actions`, `card-header`, `status-line`, `field-error`, `field-help`, `input-with-action` (a field's
  input with a small action beside it, as Suggest), `fill-panel`: the root of a
  Settings `fill` section or full page, whose inner table or log scrolls instead of the page; a
  `scrollHeight="flex"` DataTable directly inside it takes the height left under its siblings), `assets/analytics-workspace.css` for the
  reworked Analytics sections (head, rail, chip, panel, `.board` with `--board-columns` and
  the `split`/`three` modifiers, `.figures` with `--figures`, `.lists` with `--lists`), `assets/panel-chrome.css` for the
  DNS/DHCP panel info bar and sidebar search, `networks-workspace/dialogs/range-dialogs.css`
  for the range dialogs' form grammar, `assets/analytics-layout.css` for
  the sections not yet reworked, `ui/tokens.css` for `--cid-*`. Server: `utils/validation.js`,
  `utils/ip.js` and `utils/cidr.js` (`parseAddressQuery`: what a search box holds, one
  address, a CIDR or text; `sortKeyRange`: a network's span of `address_sort_key` for SQL;
  with `expandIpv6` in `utils/address.js`, the one IPv6-aware search rule, client through
  `@shared`), `utils/special-ranges.js` (the one table of special-purpose
  blocks, both families: which ones scans treat as private, which an outbound fetch refuses, and
  the named reserved ranges a supernet must stay inside), `trimTrailingSlashes` in
  `utils/validation.js` (never `replace(/\/+$/, '')`, which is quadratic on a run of slashes), `utils/dns-names.js` (`fqdnForRecordName`,
  `normalizeRecordNameForZone`, `normalizeDnsName`: the zone-file rule for record names, a
  trailing dot is absolute and anything else is under the zone; SQL that builds an FQDN must
  agree with it), `utils/reverse-zones.js` (`generateReverseName(s)`,
  `reverseNameOf` for one address, `reverseZoneNetwork`: the in-addr.arpa and ip6.arpa names for a CIDR and back),
  `utils/config-value-validation.js` (`validateConfigSafeValue` and the record-name and TXT
  checks: what a DNS or DHCP value may contain before any backend writes it),
  `services/ip-lifecycle-service.js` for every lifecycle
  write, `models/ip-events.js` for address history (`ip_events` and `ip_range_events`; history
  is keyed by address, never by row, so it outlives the row), `utils/executable.js` (`findExecutable`: where a
  command would run from, searched on PATH as a shell does), `runCommand` in
  `utils/run-command.js` (every command the server runs after boot: async, with a timeout; tests
  mock it with `fakeRunCommandModule` in `tests/helpers/fake-run-command.js`), `utils/privileged.js`
  (every arping, ping, `systemctl` start/stop/restart/reload, update start and `set-ntp`: the
  privileged helper runs it where `CIDRELLA_HELPER_SOCKET` is set, the web app itself where not;
  resolves `{ok, code, stdout, stderr}`, `helperDown` when the helper is away; never run these
  through `runCommand`; `onHelperHello` for work to redo once the helper answers again (`helperMisses` tells code whose failures are swallowed that it was away), as
  `activatePendingBackends` in `services/backend-apply.js` restarts what a failed reload missed), the privileged helper process in `helper/` (`main.js` the entry,
  `commands.js` the closed list of operations and `MANAGED_UNITS`, which the polkit rule must
  match, `run.js`, `protocol.js`; leaf imports only, which
  `tests/unit/helper/closure-guard.test.js` enforces) and `utils/helper-client.js` (its socket
  client, used by `privileged.js` alone), `createLog` in `ipc/log.js` (a process's log lines),
  `grantProxyDbRead` in `utils/proxy-db-access.js` (the DNS proxy's account reads the
  database by an ACL; `prepare_dns_proxy_access` in `scripts/lib/data-dir.sh` is the install and
  update side), `ensure_service_user` in `scripts/lib/systemd-install.sh` (a system account for a unit;
  `prepare_daemon_access` and `restart_backends_on_boot` in `scripts/lib/data-dir.sh` give a
  DNS or DHCP daemon's account its group-shared directory and restart it once the web app has
  the group, and `restrict_data_dir` there keeps the data directory 0750 with search by ACL
  for the accounts outside group cidrella that pass through it, nothing in it world-readable,
  and `grant_data_read` gives one of them a directory it reads (with a default ACL);
  `install_polkit_rule` beside it swaps a polkit rule in whole, since polkit reloads on the first
  write), `as_service_user`, `write_data_file` and `append_data_file` in
  `scripts/lib/data-dir.sh` (every step a root script takes in `/var/lib/cidrella`: it runs as
  the service user, whose directory it is, so a link planted there is never followed as root;
  `rollback.sh` keeps its own copy because it must stay standalone), `runDbTask` in
  `utils/db-worker/index.js` (slow SQL in a worker thread with its own connection; a task is a
  function in `db-worker/tasks.js`), `recountBlocklistDomains` and `storedBlocklistDomainCount`
  in `utils/blocklist.js` (the enabled-domain count, recounted in the worker and stored; the
  query is `countEnabledBlocklistDomains` in `models/blocklist-store.js`), `utils/request-actor.js`
  (`currentActor`, the signed-in user a write deep in a model should name;
  `currentRequestContext` for the whole request: user, origin, client address),
  `recordAudit` in `services/audit.js` (every audit row: `before`/`after` keep only changed
  fields and skip a no-op, secrets masked, `sample()` for a bulk list, `settingsSnapshot` for a
  settings write, `source` for the system's own rows; a new write route records or is listed in
  `tests/unit/services/audit-coverage.test.js`), `onUnitEvent` in `backends/index.js` (a daemon
  restarted, stopped or failing; `services/system-audit.js` writes its rows), `models/ip-view.js` for every server-owned display field (status, type, and
  `dhcp_lease_state` from the newest lease; any read that shows an address feeds it
  `in_dynamic_pool` and `dhcp_expires_at` rather than computing its own; a count of rogue
  hosts runs rows through it too), `macIsAuthoritative` in `models/ip-lifecycle.js` (whether DHCP sets an address's stored MAC; anything comparing an observed MAC with the stored one asks it), `isAddressPoolScope` / `addressPoolScopeSql` in `models/dhcp-scope.js` (whether a scope's
  pools hand out addresses: every DHCPv4 scope and a stateful DHCPv6 one, never a SLAAC or
  stateless one; anything treating a scope as a dynamic pool asks it), `backends/index.js` (the DNS/DHCP backend registry: `getDnsBackend`,
  `getDhcpBackend`, `getRaBackend`, `getService`, `backendStatuses` for what the health
  endpoints report (each status carries a display `label`), `STACKS`, `stackName`,
  `stackServices` and `selectStack` for which stack serves (dnsmasq, or PowerDNS + Kea + radvd;
  only `services/stack-switch.js` (`switchStack`, `switchPreflight`, `selectStackAtBoot`) and
  boot move it, and `utils/switch-state.js` says whether a switch runs), `onBackendChanged` for
  anything bound to a backend (a watcher, a log tail) to follow the role,
  `getDnsBackend().servedTtl(record)` for the TTL a record is answered with: every record read
  carries it as `served_ttl`, and a TTL display shows that, never the stored `ttl`; only `backends/**` imports an adapter, and an adapter never
  writes the database), `services/backend-apply.js` (`applyDns`, `applyDhcp`, `applyResolver`:
  what the after-commit hooks run; `applyAtBoot` and `applyListenNow` for the paths that cannot
  wait for a hook; route and service tests stub them with `stubBackendApply`, or swap the
  registry with `fakeBackendsModule`, both in `tests/helpers/fake-backends.js`; Kea's control
  API is `startFakeKea` in `tests/helpers/fake-kea.js` and PowerDNS Authoritative's is
  `startFakePdns` in `tests/helpers/fake-pdns.js`; `applyZones` may return a Promise, which the
  after-commit runner waits for; a new adapter
  passes `tests/contract/backend-contract.js`, and its golden seeds `seedBackendEstate` from
  `tests/helpers/backend-estate.js`; anything reading the backend's log asks
  `getService(role).logSource()` and follows it with `createLogFollower` in
  `utils/log-reader.js`; `/api/logs/sources` tells the client which role has a log),
  `sync/registry.js` (the data class of every table and settings key: estate, host or
  collected; a new table or key is classified there in the change that adds it, and
  `tests/unit/sync/registry.test.js` fails until it is), `facts()` in `sync/facts.js` (where
  anything observed from a daemon or the proxy goes: `leases`, `clientSeen`, `fingerprint`;
  the code that sees it never writes it, `sync/local-sink.js` does), `sync/log.js` (the change log of the data of record:
  `ensureSyncLog` at boot generates the `sync_log` triggers from the registry and starts a new
  dataset when the log cannot vouch for the database, `syncStatus`, `pruneTombstones`,
  `estateTables` for the estate columns and rows of every estate table; never
  `INSERT OR REPLACE` into an estate table, `check-db-ownership` refuses it) and
  `sync/changes.js` (`exportChanges`, `parseChanges`, `applyChanges`: a copy made from the
  log, delta or snapshot; the loopback test is `tests/integration/sync-loopback.test.js`, and
  a new kind of write to the data of record gets a case in its `randomWrite`),
  `sync/mode.js` (`isMember`, `instanceMode`, `controllerOf`, `memberRefusal`: is this box a
  member, and of what; `storedMode(db)` in `sync/log.js` for code that has a handle and must
  not import the database module), `sync/identity.js` (the sync identity certificate and its
  fingerprint; `writeSelfSignedCert` in `utils/cert.js` makes it), `syncRequest` in
  `utils/sync-client.js` (the only call from one instance to another: pinned to that
  certificate, never the system trust store), `sync/member.js` (`joinController`,
  `startMemberSync`, `syncOnce`, `sendOutbox`; a table the DNS proxy caches gets an entry in
  its `RELOADS`), `models/sync-instance.js` (instances, join tokens, credentials, `dnsInstances`),
  `instanceDnsServers` in `utils/instance-dns.js` (CIDRella's entry in a DNS server list served
  as every instance; `resolveEffectiveScopeOptions` applies it, nothing else builds that list;
  `dnsInstances` leaves out a member out of contact, which `followMemberContact` and
  `memberHeardFrom` in `services/instance-services.js` mark and clear),
  `memberWriteGate` and `MEMBER_ALLOWED` in `sync/write-gate.js` (a write route a member may
  serve is listed there with its reason; unlisted is refused), `insertAuditRow` in
  `models/audit-log.js` (on a member the row waits in `sync_outbox`), `memberSink` in
  `sync/facts.js` (the remote sink, `sync/remote-sink.js`; the controller applies what it sends
  with `applyMemberFact` in `sync/member-facts.js`, and a new kind of fact gets a kind in both),
  `controllerOnly` and `requireMember` in `sync/require-member.js` (every route a member calls),
  `sync/collected-streams.js` (the metrics and query rows a member uploads: a new collected table
  gets a stream there), `readInstanceFilter` in `sync/instance-filter.js` (every analytics read's
  `?instance=`; own rows are `instance_id IS NULL`), client `useInstanceFilter`, `sqlTime` and
  `sqlTimeMs` (back to milliseconds; a time without a zone is UTC) in `utils/sql-time.js`,
  `hourlyBudget` in `sync/hourly-budget.js` (an allowance per member per hour for what it sends
  that becomes rows: new addresses, audit rows, full copies), `claimTotpStep` in
  `auth/totp-step.js` (every two-factor sign-in takes its step through it; on a member the
  controller claims it), `endedForUser` in `models/session.js` (a member ends a session the
  controller ended for its user), tests' `makeMember` in `tests/helpers/member-mode.js` (a member's guards
  refuse `INSERT OR IGNORE` and upserts on the data of record too, whatever the values:
  `tests/integration/member-tripwire.test.js` runs a member's own work against them, and work
  a member starts by itself gets a line there), `servesDhcpHere`, `holdsDhcp` and `dhcpState` in `sync/dhcp-active.js` (which instance serves
  DHCP: the one rule behind `roleSwitchedOff('dhcp')`), `moveDhcp` and `forceDhcpStart` in
  `services/dhcp-move.js`, `followDhcp` in `services/dhcp-follow.js` (a box starting or stopping
  DHCP as the instance changes), `releaseLeaseAnywhere` in `services/dhcp-release.js` (every
  release the controller decides on: never `getDhcpBackend().releaseLease` for one, the server
  may be on a member), `activeBackendLeases` in `models/dhcp-lease.js`, `readCredential` in
  `sync/credential.js`, `instanceAddressSet` in `models/sync-instance.js` (every address an
  instance is known by), client `utils/instances.js` (the one wording
  for sync state, which instance serves DHCP, the header chip, how far behind, and the wording
  of a handover, a restart and a replaced controller), `useFeatures().instance`/`isMember`/`frozen`
  (`frozen`: a controller that is replaced or handing over; `usePermissions` treats it as
  read-only), `components/instances/FencedPanel.vue`, client `utils/member-ui.js` (what a member shows: `allowedOnMember`/`pageManagedElsewhere` for routes, `headerShows` for the header, and `visibleSections`/`visibleAreas`/`matchingAreas`/`areaBlurb`, which every settings list uses; a settings section carries `member`, `memberOnly` and `when` flags in `config/settingsAreas.js`), `config/analyticsSections.js` (the Analytics sections), `components/instances/MemberLeases.vue` (a member's read-only lease list), `components/instances/RejoinForm.vue`
  (joining a controller from a box that is already set up: the replaced controller and a member
  that lost its controller), `composables/useJoinTarget.js` with
  `components/instances/JoinTargetFields.vue` (the controller a box joins: first run and
  rejoin), `composables/useSignInAgain.js` (leave for sign-in after the box changed what it
  is), `utils/restart-wait.js` (`waitForRestart`: until the service has gone and answers again,
  before a restore or a join sends anyone to sign in), `saveBlob` in `utils/download.js` (every file the browser saves from a Blob), the
  `ownSessionEnd` request option in `api/client.js` (a poll that expects its session to end),
  server `services/controller-promotion.js` (every step of a change of controller: `promoteSelf`,
  `startHandover`, `cancelHandover`, `receiveFence`, `receiveHandoverDone`, `fenceSelf`,
  `promotionView`; nothing else writes the epoch or the mode of a running estate),
  `sync/promotion-state.js` (`fencedState`, `handoverFreeze`, the takeover notice,
  `contestedState` and `handedOverTo`: a live controller fences only for the member it handed
  over to, any other claim leaves it contested until an admin steps it down or removes the
  claimant), `checkBack` in `sync/find-controller.js` (a member that followed an unproven claim
  goes back to the controller it left), `removeInstance` in `routes/instances.js` (every removal
  of an instance from the list),
  `askEveryone` and `hello` in `sync/find-controller.js` (ask every listed instance what it is:
  every promotion does first), `sync/identity-proof.js` (a box with no credential proving which
  instance it is, for hello only), `backupRefusal` in `sync/mode.js` (may this box take or
  restore a backup: only a controller that is not frozen), `sync/restore.js` (what a restore
  keeps of the running estate: the instance list, the epoch, the DHCP assignment;
  `exportInstances`/`replaceInstances` in `models/sync-instance.js`), tests'
  `tests/helpers/instance-estate.js` (a controller and joined members for a test),
  `callController`/`callInstance` in `sync/controller-call.js` (every request from one instance
  to another after the join: they carry the epoch, so never call `syncRequest` directly for
  one; `callMemberAsController` for a controller reading from a member, which holds no credential
  for it: it adds a call proof, `callProof`/`provenCall` in `sync/identity-proof.js`, time and
  purpose bound, checked by `fromOwnController(purpose)` in `sync/require-member.js`), `reachableMembers` in `models/sync-instance.js` (every member with the address it is called at), `utils/log-source.js` (every daemon-log read for a viewer, here or for the controller: `logFor`, `logSources`, `readBacklog`, `readSince`, `LOG_PURPOSE`), `findController` in `sync/find-controller.js` (and `confirmsTakeover` there: a controller
  steps down only when the instance named answers as the controller at the newer epoch), `isFenced` and `handoverTarget` in
  `sync/mode.js`, `followingRefusal` in `models/sync-instance.js` (is a member following closely
  enough to be given DHCP or the controller role), `takeOutboxRows` in `sync/outbox-intake.js`,
  tests' `tests/helpers/instances.js` (several instances serving routes in one process),
  `readOnly` in the auth store and `usePermissions` (`can()` refuses every `:write` on a
  member),
  `onDhcpRendered` in
  `services/backend-apply.js` (work to do in a DHCP apply once the config is written; an apply
  itself writes nothing to the database), `repairEstateAtBoot` and `startControllerJobs` in
  `src/index.js` (boot repairs and timed jobs that change the data of record go in these, and
  nowhere else in boot; ADR 006),
  `holdHooks` in `utils/after-commit.js` (wait for the running after-commit hooks and defer new
  ones until released), `backendDnsPort` in `config/defaults.js` (the port the DNS backend
  answers on: internal behind the proxy, the LAN port in bypass), `backends/features.js` (the catalog of backend-dependent
  features; an adapter's `capabilities()` is `declareSupport(roles, [...ids])`; ask
  `supports(id)` from the registry, gate a write with `refuseUnlessSupported(res, id)` or
  `assertSupported(id)` in `utils/backend-features.js`, and in the client
  `useFeatures().supports(id)`/`reason(id)`), `backends/shared/` (what more than one adapter
  needs: `loadDhcpScopes` and `loadDhcpReservations` in `dhcp-scope-model.js` for what every
  DHCP adapter serves, options merged and resolved; `loadDnsZones` in `dns-zone-model.js` for
  the zones and records every DNS adapter serves, with `LOCAL_RECORD_TTL` for a record without
  its own TTL, and `servedHostsByAddress` (the one name each address answers a reverse lookup
  with); `reserved-zones.js` for the reserved and site-local names a resolver keeps local; `ensureSecret` and `readSecret` in `secret.js` for a 0600 key file; `removeLogFiles` in `log-files.js` for a retired backend's logs (an adapter's `clearLogs`, run for every backend outside the stack after a switch and at boot); `poolSegments` for a pool minus its
  reserved addresses; `atomicWrite` and `createValidatedFiles` for a rendered config written as
  one checked transaction; `createUnitControl` for starting, stopping, reloading and checking
  a daemon (`installed`, `awaitStopped`; `s6Service` names its s6 service, which Docker
  signals through `s6-svc` since the daemon runs as its own account), `ensureSharedDir` in
  `daemon-dir.js` for a daemon's directory (setgid, shared with the daemon's account through
  its group, SEC-070-10), with `enableFile` for one s6 keeps down until wanted
  and `disableFile` for one that runs unless told not to, dnsmasq),
  `utils/preflight.js` (`isPreflightBoot`: update.sh's probe, which must not touch a host service),
  `utils/ntp-status.js` (`getNtpStatus`: is the clock synchronized),
  `generateSelfSignedCert` and `renewCertIfDue` in `utils/cert.js` (the one place a self-signed
  certificate is made, and its renewal 30 days before it ends),
  `utils/backup-name.js` (backup file name templates: the variables, validation and rendering,
  client through `@shared`; `chooseBackupName` in `utils/backup.js` adds the counter, and
  `readLeadingManifest` there is how an archive is recognized as a backup, never by its name),
  `utils/lease-time.js` (`leaseSeconds`, `isValidLeaseTime`: every read of a stored lease
  time, shared with the client as `@shared/lease-time.js`), `reservedLeaseFirstSql` and
  `activeLeaseSql` in `utils/lease-sql.js` (which lease to believe for an address, and is a
  lease active),
  `services/dhcp-lease-sync.js` (`syncLeasesNow`: every lease sync, which reports the leases as a fact; `ingestLeases` in `services/dhcp-lease-ingest.js` is what the owner keeps of them, and `startDhcpNameSync` there puts the DHCP names in DNS on every DHCP apply; `holdLeaseSync` to keep it still;
  it releases a lease holding another client's reservation, `holdsAnotherClientsReservation` in the
  lifecycle service, and runs after every DHCP apply through `onDhcpApplied` in `services/backend-apply.js`), `readSetting` in `models/setting.js` (one stored setting, null when absent), `roleSwitchedOff` in `utils/role-switches.js` (is DNS or DHCP switched off in CIDRella: no stack serves it then; the registry and the DNS proxy both ask it), `findNeighbor` in `utils/nd-cache.js` (every IPv6 neighbor
  lookup: a link-local address is keyed with its interface, so look it up with one),
  `createUpstreamPool` in `utils/upstream-pool.js` (every encrypted query to a forwarder
  upstream, DoT or DoH: reused connections, retry, address failover, fail closed),
  `plainUpstreams` and `backupMode` in `utils/forwarding-settings.js` (the plaintext primary
  then backup, and On failure or Load balance; nothing else joins the two lists),
  `utils/plain-dns.js` (`plainUdpQuery`, `plainTcpQuery`: one plain query, either family;
  tests stand up a server with `plainDnsServer` in `tests/helpers/plain-dns-server.js`, and take a
  port with `freePort` in `tests/helpers/free-port.js` (`{ tcp: true }` for a TCP port;
  `onFreePort(start)` for code that must be handed a port and may find it taken, retried; a test's own HTTP or HTTPS server starts with `listenLocal(server)` there, which lets the system pick)), `utils/dns-wire.js` (TCP framing, and
  `addEdns`/`removeOpt`: the OPT record the proxy adds for a client without EDNS and strips again),
  `timeQuery` in `utils/upstream-probe.js` (one timed query over plain, DoT or DoH) and
  `services/resolver-benchmark.js` (the one-minute resolver performance test),
  `failureCause` in `utils/dns-ede.js` (the one place a failed DNS answer gets its cause,
  from the rcode and EDE; the client reads its labels through `@shared`),
  `probeAddress` in `utils/upstream-probe.js` (one real query to one upstream address; the
  health chip and `scripts/check-dns-providers.js` both use it), `forwarderHealth` in
  `utils/forwarder-health.js` (the Forwarders health entries, cached 30 s),
  `createReservoir` / `quantileOfSorted` in `utils/samples.js` (latency samples and their
  percentiles),
  `fillScopeOptions` in `services/subnet-dhcp-topology.js` (the options a scope gets from an
  enabled set, blanks filled from its network; new scopes and Bulk Change), `networkOptionFills` in
  `utils/dhcp-network-options.js` (what a scope takes from its network, either family; DNS is
  CIDRella's address alone, never an outside fallback; the scope dialog imports it through
  `@shared`),
  `resolveEffectiveScopeOptions` in `models/dhcp-scope.js` (what a scope serves; the defaults
  are copied at creation and never read after, see ARCHITECTURE.md DHCP option layering),
  `defaultLeaseTime` in `models/dhcp-option.js` (the lease time a new scope starts with: IPv4
  the Lease Time (51) default, always added to new scopes and shipped as 3600; IPv6 the
  `default_lease_time` setting, the Address lifetime row; every scope-creating path asks it,
  and `GET /dhcp/options` reports it as `leaseTime`), client `ADDRESS_LIFETIME_ROW`,
  `LIFETIME_KEY` and `editorEntries` in `composables/useDhcpOptionCatalog.js` (the DHCPv6
  lifetime row the option tables show, keyed 0, and sent as `leaseTime`),
  `models/session.js` (every sign-in session rule: idle and 24 hour limits, ending sessions
  with a reason; see ARCHITECTURE.md Sign-in sessions), `models/filtering-exemption.js`
  (every rule for a host with DNS filtering off: keyed by MAC, else address; `exemptAddressSet`
  is what the proxy and the reads both use) and `utils/filtering-pause.js` (the pause periods,
  client through `@shared`), `utils/query-log.js` (the DNS proxy's query lines in the DNS
  backend's log, for a backend whose `logSource()` says `proxyQueries`; the line format and its
  parser are `utils/query-log-line.js`; the writer itself, path given, is
  `utils/query-log-writer.js`), the DNS proxy process in `dns-proxy/` (`main.js` the entry,
  `runtime.js` its answers to the web app's messages, `server.js` the proxy, `forwarder.js` the
  encrypted forwarder, `wildcard-chain.js` the one answer it edits (a backend's
  `splitWildcardChains`), `db.js` its read-only connection and cached `setting`, `protocol.js` its
  messages, `outbox.js` the bounded outbox, `code-id.js` its code id; the socket is the shared
  `ipc/`: `framing.js`, `server.js` (`createIpcServer`, `boundedQueue`), `client.js`
  (`createProcessClient`: reconnect, hello, code-id restart, requests by id), `code-id.js` and
  `code-gone.js`,
  `constants.js` the DATA_DIR rule and `proxyRuntimePaths`; it imports leaf helpers only, no
  database, config, backend, service, route or model module but the two read ones below, which
  `tests/unit/dns-proxy/closure-guard.test.js` enforces), the web app's side of it: `utils/dns-proxy.js` and
  `utils/encrypted-forwarder.js` (facades, same names as before), `utils/dns-proxy-client.js`
  (the socket client: `freshProxyStatus`, `requestDrain`, `sendProxyConfig`, `sendReload`),
  `services/dns-proxy-sinks.js` (where its reports land), `services/dns-proxy-watchdog.js`
  (restart and bypass) and `services/dns-proxy-supervisor.js` (`restartProxyProcess`); a test of
  the proxy's behavior mocks the client with `inProcessProxyClient` from
  `tests/helpers/proxy-in-process.js`; `models/filtering-exemption-read.js` (`exemptAddressSet`
  without the model's writes), `models/setting-value.js` (a stored setting's value, decoded, for
  both processes), `utils/atomic-write.js` (`atomicWrite`, re-exported by
  `backends/shared/validated-files.js`), `utils/forwarding-modes.js` (`backupModeOf`, the pure
  rule `backupMode` reads), `recursionTargets` in `utils/forwarding-settings.js` (where the DNS
  backend sends recursion: the forwarder, or the plaintext upstreams while `dns_forwarder_down`),
  `formatHostPort` in `utils/address.js` (`host:port`, bracketing IPv6), `utils/resolution-feed.js` (the Resolution Map's live event
  buffer; the map never reads the proxy's `getAndReset*` counters) and `utils/geo-cities.js`
  (the city table: coarsening, file format and lookup, shared with
  `scripts/build-geo-cities.js`), client `components/analytics/ResolutionCanvas.vue` (the map and
  globe renderer; its math is `utils/resolution-map-geometry.js`), `utils/country-geo.js` (each
  country's landing point and atlas outline, generated) and `components/GeoAttribution.vue`
  (the DB-IP credit every page showing GeoIP results carries), client
  `composables/useSessionActivity.js` (what counts as activity and the warnings, mounted once in
  `App.vue` with `SessionTimeoutDialog`) and `utils/session.js` (why the last session ended, for
  the sign-in page),
  `isTopologyAddress` in `utils/cidr.js` (is this the network or broadcast address topology
  reserves; nothing on /31, /32, /127, /128), `macFromDuid` in `utils/duid.js`, client
  `utils/ip.js` `dhcpPoolScopeFor` (the pool an address falls in, either family),
  `divideGatewayDefault`, `GATEWAY_POSITION_OPTIONS` and `inferGatewayPosition` (with
  `components/GatewayField.vue`, the one gateway picker: network dialogs and the scope dialog), and in `views/networks-workspace-data.js` `addressCount`,
  `formatAddressCount` (BigInt-safe sizes), `compareCellValues` (address-aware table sort) and
  `networkSearchMatches` (what the explorer matches a network against, CIDR overlap included),
  `networkUtilization` (how full a network is: used addresses on IPv4, DHCP pool use on IPv6),
  `prefixCoverage` with `formatCoveragePercent`/`formatCoverageCounts` (how much of a container
  its allocated networks hold) and `nextFreePrefix` (the lowest free /N in a container, as it
  stands or to carve), client `components/SuggestAddressButton.vue` (Next free and Random for
  any address field; the server's `suggestAddress` in `models/address-suggest.js` decides,
  `GET /subnets/:id/suggest-address`), `byStateLine` in `utils/ipLifecycleDisplay.js` (a
  summary's `by_state` in the address-type wording), server `dhcpPoolUse` in
  `models/dhcp-pool-use.js` (`pool_size` and `pool_in_use` of a network's address pools, on the
  tree and the summary), `childNetwork` in `utils/cidr.js` (one child of a split by index, for
  paging), `isEui64InterfaceId` and `macFromEui64` in `utils/address.js`, `groupHosts` and
  `hostMatches` in `utils/ip-hosts.js` (a network's addresses grouped into devices by MAC and
  DUID, a projection; the model test's fake estate uses it too) with `subnetHosts` in
  `models/ip-hosts.js` (`GET /subnets/:id/hosts`) and `rowHasFactsSql` in
  `models/subnet-ip-read.js` (a stored row with real facts, not an IPv4 placeholder), client
  `networks-workspace/HostTable.vue` (the Hosts view) and `workspace-table.css` (the table
  chrome it shares with WorkspaceTable), `dialogs/NextPrefixDialog.vue` (Allocate next free
  prefix), the optional `track` field on a `workspace-actions.js` entry (its button's
  `data-track`), `reconcileDnsHold` in the lifecycle service for ADR 004 (a disabled
  record holds its address as `reserved` owned by `dns`; call it after any DNS write that can
  change whether a record is served), `utils/scan-coverage.js` for "will the scanner probe
  this" (`scannerCoveredSql` plus `isAutomaticScanAllowed` for the public-network and IPv6
  gates SQL cannot express; the scheduler and the stale sweep both apply both). Add to this list when you
  make something shared. These guards enforce what they can detect, each baselined so it fails
  only on NEW instances (fix one by deleting its baseline entry, never by adding one):
  `npm run lint` refuses an import of a backend adapter (`server/src/backends/<name>/`) from
  outside `server/src/backends/` (ESLint for static imports, `scripts/check-backend-imports.js`
  for `vi.mock` and `import()` strings; tests of the adapters live under `tests/*/backends/`), a vendor import outside `src/ui`, a raw `<select>`/`<input>` outside
  the baselined files, a `dot`/`pill`/`badge` class outside the status components, and an import
  cycle in `client/src` (`scripts/check-client-cycles.js`, static imports in `.js` and `.vue`,
  baseline 0; a low module takes a callback the higher one registers, as `configureApi` in
  `api/client.js` does, instead of importing it), and in shipped code (`server/src`,
  `client/src`) a regex that backtracks super-linearly or whose alternation binds looser than
  its anchor (`eslint-plugin-regexp`, `sonarjs/anchor-precedence`), a call statement that drops
  the promise of an async function (`cidrella/no-floating-async` in
  `scripts/eslint-rules/no-floating-async.js`; `await` it, `return` it, `.catch()` it, or `void`
  it when the function handles its own errors; client files with old instances are baselined in
  `eslint.config.mjs`), and a redirect-following `curl` in `scripts/` without
  `--proto '=https' --proto-redir '=https'` (`scripts/check-curl-https.js`);
  `npm run check:reuse` runs `check-duplicate-exports.js` (a local copy of an exported helper),
  `check-scoped-css-dupes.js` (an identical rule in two scoped style blocks; `--drift` lists
  same-name-different-body candidates as a report) and `check-confirm-dialogs.js` (a Dialog
  whose footer carries its own danger or warn Button instead of using ConfirmDialog; its
  baseline is empty). CI runs all of them.
- **Selection and status marks**: a selected or open item is shown by a 1px outline in the
  accent color plus a soft tint (the explorer's All Allocated Networks row is the model); a
  checked item that is not the open one gets the tint alone. A state (ok, warning, error) is
  shown by a `StatusDot` or an icon beside the text. Neither uses a colored left bar.
- **UI instrumentation**: key UI elements carry `data-track` attributes consumed by the dev
  tracking endpoint. Preserve them when refactoring components.
- **Linting**: ESLint only (`eslint.config.mjs`), correctness-focused. Stylistic Vue rules
  are intentionally off, formatting is Prettier's job and lint does not duplicate it.
- **Formatting**: Prettier (`.prettierrc.json`, pinned exact). Adopted 2026-09-12, reversing
  the earlier no-Prettier rule. The settings were measured off the existing code rather than
  taken as defaults: single quotes (the repo had 708 to zero), `printWidth: 100` (p95 of real
  line length was 94), Vue `<script>` left flush with the tag. Scope is CODE ONLY, `.js`
  `.vue` `.css`. Markdown, JSON, YAML and HTML are in `.prettierignore` so hand-formatted
  prose and machine-parsed files keep the shape their consumers expect, notably the
  `## vX.Y.Z — YYYY-MM-DD` headings that `build-releases-manifest.js` parses.
  - Run `npm run format` to sweep, `npm run format:check` to verify. CI runs the check
    (added 2026-11-22, after 29 files had drifted with nothing checking them).
  - The reason for the original rule was blame, and that is handled by
    `.git-blame-ignore-revs` instead. Git uses it via
    `git config blame.ignoreRevsFile .git-blame-ignore-revs`, GitHub honors it with no
    config. Only add purely mechanical commits to that file.
  - Adopting it is all-or-nothing on purpose. The global format-on-edit hook activates the
    moment a Prettier config exists, so a partly swept tree would drip formatting noise into
    every unrelated commit afterward.
