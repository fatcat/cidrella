# Controller and members: redundant CIDRella instances

Status: design accepted 2026-11-11, target 0.7.0. Phases 0 to 7 are done on `dev/0.7.0`
(2026-11-22), and run on two separate hosts: on dnsmasq 2026-11-22, on both stacks
2026-12-04. Phase 7 decided that the instance list, the
epoch and the DHCP assignment belong to the running estate, not to a backup: a restore keeps
the box's present ones (`sync/restore.js`), and a dead controller is recovered by promoting a
member. Phase 6 (promotion) differs from section 7 in these ways:
a fenced controller runs as a member with no controller, so the member rules apply to it
unchanged; there is no marker file, the handover is the estate setting `controller_handover_to`
plus a host freeze flag; a coordinated handover does not move DHCP, which stays where it was;
a member's cursor is honored across a promotion only up to the head the new controller took
over at (`epoch_base`); and the old controller is told by a notice the new one keeps retrying.
Phase 5 (DHCP on a member) differs from section 7
in three ways: there is no marker file, since the settings plus `dhcp_ready_term` on each box are
the state and boot redoes a step cut short; leases are handed over through the replicated
`dhcp_leases` table, not a snapshot directory; and the old instance's final report is a third
setting, `dhcp_handover_from`. Phase 4 sends up the clients a member hears, the
fingerprints it reads and its metrics and query rows; rogue DHCP events and a member's leases
wait for phase 5, and the anomaly sidecar scores the controller's own clients only. Phase 3 left the NS records out: a name for each
instance in every zone is a naming-policy choice that has not been made, and NS only matters
where a parent zone delegates to CIDRella (see BACKLOG.md). Changed while building phase 2: the guard triggers
need no flag, since the apply sets every trigger on the tables aside; a join ends with the
process exiting so it restarts as a member; a member's audit rows wait in `sync_outbox` and
its other observations were dropped until phase 4. Changed from this design while building phase 1:
the HTTP endpoint for changes waits for phase 2, where the credential that guards it is made
(the export and apply are functions until then); a replaced database is detected by a token
written at every boot (`DATA_DIR/sync/incarnation`) and a restore marks the database it brings
in; an apply sets foreign keys and the tables' other triggers aside and checks foreign keys at
the end, where the design said deferred foreign keys. This document is the plan of record. What phase 0 built is in
`docs/ARCHITECTURE.md` (Instances: Who Owns the Data) and ADR 006.

## Context

CIDRella runs as one instance. An admin who wants a second DNS server today installs another
copy and restores a backup onto it, which drifts the moment either side changes. Redundancy is
built in instead, and the mechanism is used even on a single box so it cannot rot:

- Every install is a **member**: it runs the DNS and DHCP daemons and the DNS proxy, driven
  from a local database.
- Exactly one install is also the **controller**: it owns every write to the data of record
  and the full UI. A single box is controller and member in one process on one database.
- Other members pair with the controller, hold a synced read-only copy of its data, serve DNS
  (and stand by for DHCP) from it, and show a mostly read-only UI. They keep serving when the
  controller is away.
- An admin can promote a member to controller. No election.
- Analytics is aggregated on the controller, with a per-instance filter.

Decided: aggregated analytics, promotion included, the names Controller and
Member, target 0.7.0. The branch `dev/0.7.0` is cut from the released 0.6.4 commit when the
first code is ready; `min_from` is 0.6.4.

Wording: "role" already means three things in the code (user role, deployment role, DNS/DHCP
role switches), so the code calls this the **instance mode** (`controller` or `member`), under
`server/src/sync/`. An "instance" is any install.

## Design

### 1. Data classes (one registry)

`server/src/sync/registry.js` classifies every table and every settings key. A guard test
(modeled on `tests/unit/services/audit-coverage.test.js`) fails when a table in `sqlite_master`
or a key in `DEFAULTS` is unclassified, or an entry is stale.

- **estate**: replicated from the controller to every member, so any member can be promoted
  without loss. All configuration tables, `ip_addresses` (whole row), `dhcp_leases`,
  `dns_records`, fingerprints, rogue events, scans and results, `ip_events`,
  `ip_range_events`, `audit_log`, `users`, `user_backup_codes`, `api_tokens`, anomaly
  allowlist and scores, estate settings keys, the config columns of `blocklist_categories`,
  and a new `sync_instances`.
- **host**: never leaves the box. `sessions`, `backups`, `schema_version`,
  `configuration_generations`, `blocklist_domains`/`blocklist_stage`, `mac_vendors`, the
  fetch-state columns of `blocklist_categories`, and host settings keys (`interface_config`,
  ports, `dns_enabled`, `dhcp_enabled`, `backend_stack`, proxy bypass state, `update_*`,
  `backup_*`, setup state, `jwt_secret`, `restore_carryover`).
- **collected**: kept on the instance that produced it and copied up to the controller, never
  sent down. `metrics*`, DuckDB `dns_queries`, `anomaly_models`. A forced promotion loses the
  old controller's own collected history; the dialog says so.

### 2. Controller to member: a row log kept by triggers

Rejected: restore on a schedule (swaps the file, exits the process, copies host settings),
whole-table transfer (`ip_addresses` changes about once a client a minute), the SQLite session
extension (not compiled into better-sqlite3 13.0.3), WAL shipping (the file also holds host
tables and the blocklist cache).

- **Log**: `sync_log(seq, tbl, pk, op)` with one row per (table, key), so it holds current
  state plus tombstones and never grows past that. Every estate table has a single-column key
  (`id`, or `settings.key`, `blocklist_categories.slug`, `device_fingerprints.mac_address`).
- **Triggers** are generated from the registry and installed by `ensureSyncTriggers(db, mode)`
  in `initDb` after migrations and on every mode change, by diffing `sqlite_master`. That
  covers rebuild migrations, which drop triggers. They are plain SQL, so the anomaly sidecar's
  own connection and raw SQL in models are captured. Trigger body is delete-then-insert on the
  log (an `INSERT OR REPLACE` there breaks under `UPDATE OR IGNORE`). `check-db-ownership.js`
  gains a ban on `INSERT OR REPLACE` into estate tables.
- **Always on for the controller**, single box included, so the path is exercised everywhere.
  With no other members paired, tombstones are pruned at once.
- **Wire**: `GET /api/sync/changes?dataset=&epoch=&since=&schema=`, gzip NDJSON, long-poll when
  the member is current. A response is always the whole delta to head (coalescing makes a
  partial page inconsistent). A snapshot is the same format with every row.
- **Apply on a member**: download, verify the trailer hash, then one transaction with deferred
  foreign keys: deletes, then `INSERT ... ON CONFLICT DO UPDATE`, mirror the log rows and the
  cursor. After commit, `queueRegen` per touched table from the registry's hook map
  (`utils/after-commit.js`), and the matching proxy reloads. No restart.
- **Re-bootstrap** (snapshot) when the controller's `dataset_id` changed (restore, migration),
  the cursor is below the log floor, the epoch rule fails, or an apply throws. Different
  schema versions: sync pauses, the member keeps serving, the UI says which side to update.
- **Prerequisites**: `replaceLeases` (`models/dhcp-lease.js:34`) becomes a diff-upsert so a
  lease keeps its id; `syncDhcpDnsRecords` stops touching `updated_at` on unchanged records
  (`dhcp-lease.js:399`).

### 3. A member never writes estate data

- **Facts sink** (`server/src/sync/facts.js`): `leases`, `clientSeen`, `fingerprint`,
  `rogueEvent`, `daemonEvent`, `audit`, `queryRows`, `metrics`. `LocalSink` calls today's
  functions (the controller's own daemons, so every single box); `RemoteSink` queues and posts
  to the controller. Producers: `services/dhcp-lease-sync.js`, `utils/passive-liveness.js`,
  `utils/dhcp-fingerprint.js`, `services/dns-proxy-sinks.js`, `services/system-audit.js`,
  `utils/metrics-aggregator.js`, `db/duckdb.js`.
- **Mode-gated starts** in `server/src/index.js`: estate repairs at boot and controller jobs
  (scan scheduler, rogue detection, backup scheduler, audit prune, anomaly sidecar, shared
  defaults) run on the controller only. Scanning and rogue detection stay on the controller's
  host in 0.7.0; scanning from another member's segment is later work. Rogue detection
  trusts the other instances' DHCP: their addresses, and for DHCPv6 the server DUID each
  reports with its sync (a member is heard from a link-local address no list holds).
- **`syncDhcpDnsRecords` moves** out of `applyDhcp` (`services/backend-apply.js:52`) into the
  controller's lease ingest, so an apply is a pure render.
- **Write gate**: one middleware after `authMiddleware` refuses non-GET requests on a member
  with "This is a member of <controller>. Make changes there.", except an allowlist (sign-in,
  pairing, promote, interfaces, certificates, update, read-style POSTs). `permissionProjection`
  (`auth/roles.js`) drops write permissions on a member, so the client's existing `can()`
  gating greys out controls with no per-view work.
- **Database guard**: on a member, `BEFORE` triggers on estate tables abort unless the sync
  apply has its flag set. Stops the sidecar and stray SQL too.
- **Auth writes** on a member (`totp_last_step`, token `last_used_at`, preferences) go to a
  host shadow table or are skipped; backup codes are consumed through the controller only.

### 4. Facts up

- **Leases**: a member posts its full lease set (`BackendLease[]`, `backends/contract.js`)
  with its instance id, epoch and DHCP term. The controller accepts leases only from the
  instance named in the estate setting `dhcp_active_instance`, so `ingestLeases` keeps its
  replace-all meaning. Lease releases the controller wants ride back in the response and are
  acknowledged.
- **Other facts** carry the time they were observed; ingest honors it (liveness stamps "now"
  today, `models/ip-address.js:180,319`).
- **Controller away**: DNS and DHCP keep serving. New DHCP clients get their DNS names when
  the controller returns. Accepted for 0.7.0.
- **Analytics**: each instance keeps its own metrics rows and query rows as today and ships
  them up from a cursor; the controller stores them with an instance column. Analytics pages
  gain an instance filter (All by default); latency percentiles are shown per instance, not
  merged.

### 5. Trust and pairing

- Each instance gets a long-lived **sync identity certificate** in `DATA_DIR/sync/`, served on
  the same port by SNI. The web certificate is not pinned: it is replaced by upload and reset
  and never renewed.
- The controller makes a **join token**: one use, 15 minutes, carrying the controller's
  sync-cert fingerprint, so there is no trust on first use. The member exchanges it for a
  per-instance credential, stored hashed like `api_tokens` and replicated so a promoted
  controller knows the others. The join carries a call proof (purpose `join`) made with the
  joining box's sync identity, so the fingerprint it gives is one whose key it holds; a join
  naming an instance ID or fingerprint already listed under another identity is refused.
- `utils/sync-client.js`: the only client allowed to call a private address with a pinned
  certificate. `utils/url-guard.js` stays as it is for everything else.
- The channel carries password hashes and TOTP secrets, because an admin must be able to sign
  in on a member while the controller is dead. The pairing dialog says a member is as
  sensitive as the controller. Facts from a member are untrusted input: existing lease
  rejection rules, the active-instance check and rate limits apply.
- The controller holds no credential for a member (it issues them), so when it reads from a
  member (a daemon log) it sends a **call proof**: its sync identity signs the member's
  fingerprint, a purpose and the time (`callProof` in `sync/identity-proof.js`). The member
  takes it within 60 seconds either side of now, only for that purpose, and only from the
  certificate of the controller it follows, at an epoch not below its own (`fromOwnController`
  in `sync/require-member.js`). The hello proof signs different text, so neither stands in for
  the other.

### 6. Clients find every member

- **DHCP DNS option**: `networkOptionFills` (`utils/dhcp-network-options.js`) and
  `syncServerDnsDefault` (`models/dhcp-option.js`) store one address computed on the writing
  host. This becomes a render-time list of every DNS-serving instance's address from
  `sync_instances`, the DHCP-active instance first. Canonical IP model gate: contract docs
  first, both families, differential tests. A member the controller has not heard from for
  `CURRENT_MS` is left out (`sync_instances.out_of_contact`, set and cleared by the controller's
  `followMemberContact` every 15 s and cleared as soon as the member syncs). The flag is data of
  record, not a host column, so a member serving DHCP builds the same list from its copy. A
  client holds what it got until its lease renews, and that delay is the remaining exposure.
- **NS records** (PowerDNS stack): one NS per DNS-serving instance with its address records,
  generated in `backends/pdns/render.js`. dnsmasq serves no NS; nothing to do there.

### 7. DHCP on one instance, and promotion

Both follow `services/stack-switch.js`: marker file, `holdHooks` and `holdLeaseSync`, the
deciding setting written last, recovery at boot.

- **Move DHCP**: quiesce the old instance, hand its leases over (the `handover/` snapshot and
  `importLeases` the stack switch uses), bump `dhcp_term`, start the new one. A stale instance
  that reports leases gets a refusal that tells it to stop DHCP. A member serves DHCP only on
  the interfaces its own Interfaces page switches on: with no saved interface config (a member
  never ran the first-run interface step) that is none, unlike a fresh controller, which serves
  on every interface. Each member reports how many interfaces would serve DHCP
  (`sync_instances.dhcp_interfaces`), and a move to one with none is refused
  (`no_dhcp_interface`); one that holds DHCP with none reports its DHCP as `no_interface`.
- **Coordinated handover** (old controller reachable): freeze writes, wait for the target to
  reach head, move DHCP if needed, target becomes controller at epoch+1 in one transaction
  (mode written last), the old controller becomes a plain member of it.
- **Forced promotion** (old controller dead): typed confirmation showing the member's last
  sync time; epoch+1; taking over DHCP is a second confirmation that the old one is off.
- **Fencing**: every request carries the epoch. A controller that sees a higher one stops
  taking writes and stops DHCP, but only once the instance named as having taken over answers
  `hello`, over a connection pinned to its certificate, as the controller at that epoch or a
  newer one (`confirmsTakeover` in `sync/find-controller.js`). A credential says who is
  calling, not that anyone took over, and a listed instance can answer `hello` however it
  likes, so even a confirmed claim fences a live controller only when it comes from the member
  that controller handed over to (`handedOverTo` in `sync/promotion-state.js`, which also
  covers a handover cancelled as the target took over). Any other claim leaves it the
  controller, still taking changes, and **contested** (`contestedState`): an admin there steps
  it down or removes the claimant (SEC-070-08). Members leave a controller that still answers
  only for the member its copy names in `controller_handover_to`, or the one a frozen
  controller names in its `hello`. When their controller has not answered for 10 minutes they
  follow the highest epoch presented under a pinned certificate, found by trying the addresses
  in `sync_instances`, and check back on the one they left (`checkBack`): once it answers as
  the controller and contests nobody they followed, they go back to it with a full copy.
- **Returning old controller**: fences itself, saves its database as a pre-demotion snapshot
  with a report of changes no member had received, then syncs from the new controller. No
  merge.
- **Not closable without a witness**: a forced promotion while the old controller is merely
  cut off waits for an admin on that controller to accept it. An old controller cut off from the members but still
  reachable by clients after a forced promotion (two controllers, possibly two DHCP servers),
  and a handover where the target stops answering after the point of no return. The UI states
  both in plain words where the choice is made.
- **A controller rolled back below 0.7.0**: `cidrella-rollback` restores the pre-update
  database, which has no member list, no member credentials and no epoch. Updating that box
  to 0.7.0 again does not bring the members back: it refuses their credentials, and they
  refuse its lower epoch, which is the fencing rule doing its job against an older database.
  The members serve DNS read-only throughout, and hold every change made since the upgrade.
  Recovery is by hand: promote a member (forced), then reinstall the rolled-back box and join
  it as a member (a box whose setup is done cannot join, and Rejoin is only for a replaced
  controller; see BACKLOG.md). Pairing each member again with a new join token also works, and
  loses those changes. No automatic way back is built.
  - Not built: a warning from `cidrella-rollback`. The rollback script that runs is the one
    from the slot being rolled back to, so a rollback below 0.7.0 runs a script that knows
    nothing of members. `docs/UPGRADE.md` says so instead.

### 8. UI

- First-run gains "Join an existing CIDRella" (controller address and join token) beside the
  normal path (`client/src/views/FirstRun.vue`, `routes/setup.js`).
- Header chip naming the mode (Controller, or Member of <name>, with sync state) through
  `StatusDot`; no banner.
- Settings, System, **Instances** (controller): the list with version, last contact, sync
  lag, DNS and DHCP state; Add member (join token); Move DHCP here; Promote. On a member the
  same page shows its controller and offers Promote. Each answer to a member's sync carries
  every instance's DNS and DHCP state the controller can vouch for (its own, and each member's
  while in contact: the `x-cidrella-services` header), so a member's page shows them too, for as
  long as it is in touch with the controller. When the controller answers without the
  sync API and reports a version below 0.7.0, the page says it was rolled back and that
  Promote is the way forward.
- `GET /api/features` carries the mode; the client store reads it once, as it does features.
- **A member shows only what is about that box** (`client/src/utils/member-ui.js`): Analytics
  Performance, Intelligence and Resolution Map; Settings Interfaces, Servers, Instances, TLS
  Certificate, Appearance, Updates, Logs (its daemon logs, no audit log) and its old backup
  archives; a read-only lease list while it serves DHCP. A link to another page lands on
  Analytics with a line naming the controller, and the mode chip links to the controller. The
  write gate stays the rule; hiding is presentation.
- **The controller reads a member's daemon log**: Maintenance > Logs picks an instance, and the
  controller follows that member's log by asking it every two seconds (`GET /api/sync/logs`).

## Phases

Each leaves the tree shippable with single-box behavior unchanged.

0. **Contract and groundwork.** `docs/REDUNDANCY-PLAN.md` (this design, tracked), ARCHITECTURE
   section and an ADR; registry and classification guard; lease diff-upsert; facts sink with
   `LocalSink`; grouped controller-only starts; `syncDhcpDnsRecords` moved. Refactor only.
1. **Change log.** `sync_log`, trigger generator, snapshot and delta endpoints, apply code, and
   a loopback test: random model writes, raw SQL and a second connection on one database,
   applied to another, then table-by-table equality.
2. **Member mode, DNS only.** Sync identity, pairing, sync client, sync loop, write gate,
   permission projection, guard triggers, first-run join, mode chip, Instances page.
3. **Clients find every member.** DNS option list and NS records.
4. **Facts and analytics.** Remote sink, ingest endpoints, instance column, analytics filter.
5. **DHCP on a member.** Active-instance move, lease reports, release commands. Highest risk:
   lifecycle writes arrive late from another host, under the canonical IP model gate.
6. **Promotion.** Coordinated, then forced, fencing, the divergence report.
7. **Hardening.** Version and schema skew, restore on the controller, backups on a plain
   member (off: it holds no record), UPGRADE and README, release notes, harness scenario.

## Verification

- Gates every phase: `npm test`, `npm run lint`, `npm run check:reuse`,
  `npm run check:db-ownership`, `npm run build:client`, both IP families where addresses are
  involved.
- **Loopback replica test** (phase 1) as above, plus: a rebuild migration, an
  `UPDATE OR IGNORE`, a cascade delete, a restore, a member days behind.
- **Tripwire test** (phase 2): boot a member-mode process on a seeded database with the log
  triggers installed, run every boot step and job, feed leases, liveness, fingerprints, proxy
  batches, a sign-in and an `applyDhcp`; assert the log is empty.
- **Two live instances**: testerella plus a throwaway LXC (destroyed after). Pair, edit a
  zone on the controller and query the member; stop the controller and confirm the member
  still answers and serves its UI read-only; move DHCP and check a client renews; coordinated
  handover and back; forced promotion with the old controller off, then bring it back and read
  its report. Roll the controller back to 0.6.4 with a member paired: the warning shows, the
  member keeps answering and names the rollback, and a forced promotion followed by joining
  the old box recovers every change.
- Playwright on the join path, the Instances page, and a member's read-only views.
- Never on prod. Prod takes 0.7.0 as a single box first; a second instance there is the
  maintainer's call.

## Open, with defaults

- Scanning and rogue detection only on the controller's host in 0.7.0.
- New DHCP clients' DNS names wait for the controller when it is away.
