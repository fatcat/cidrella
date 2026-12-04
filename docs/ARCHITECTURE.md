# CIDRella Architecture

This document describes the intended backend ownership boundaries and the
current state of the refactor. CIDRella is no longer a route-heavy prototype:
core database writes are being consolidated behind models and services, with
guardrails to prevent new ad hoc writers.

## Runtime Shape

| Area | Implementation |
| --- | --- |
| Web/API | Node.js, Express, ES modules |
| UI | Vue 3, PrimeVue, Pinia, Vue Router |
| Primary storage | SQLite via `better-sqlite3`, WAL mode |
| Analytics storage | DuckDB |
| DNS/DHCP | dnsmasq behind the backend layer (`server/src/backends/`), generated config/state files |
| DNS filtering | Node DNS proxy for blocklist and GeoIP decisions |
| Anomaly detection | Python sidecar using DuckDB features and SQLite status/scores |
| Native process manager | systemd |
| Docker process manager | s6-overlay |

Persistent state is rooted at `DATA_DIR` (`/var/lib/cidrella` native,
`/data` Docker). Application code is rooted at `/opt/cidrella` on native
installs.

### Event loop

The web API, the DNS proxy's watchdog and daemon control share one Node event loop. The DNS
proxy and the encrypted forwarder run in a process of their own (DNS proxy process, below), so
a slow handler now delays the web UI and the watchdog, not DNS answers. The rules still hold:

- A command runs through `runCommand` (`server/src/utils/run-command.js`): async, always with a
  timeout, rejecting with the exit code and stderr. `npm run lint` refuses a new `execSync`,
  `execFileSync` or `spawnSync` in `server/src`; the files still allowed one are listed in
  `eslint.config.mjs`, and BACKLOG.md (Process isolation, item 1) says why each stays.
- SQL that scans a large table, or copies the database, runs in the database worker
  (`runDbTask`, `server/src/utils/db-worker/`): a worker thread with its own read-only
  connection, one per task. Backups copy the database there, and the blocklist domain count is
  recounted there when the blocklist changes and read back from a setting.
- A backend's `applyActivation`, `activate`, `restart`, `stop` and `status` return Promises.
  A caller that needs the daemon changed before its next step (boot, proxy bypass, the
  interfaces save, the stack switch) awaits it. `createUnitControl` runs the changes to one unit
  in the order asked, one at a time, so a reload never reaches systemd while a restart of the
  same unit is under way.
- A backup and a restore never overlap: the second is refused with `BACKUP_IN_PROGRESS` (409).

## Layer Responsibilities

| Layer | Responsibility |
| --- | --- |
| `server/src/db/` | Connection lifecycle, migrations, low-level initialization, DB adapters. |
| `server/src/models/` | Table or aggregate ownership. Models own write semantics and local invariants. |
| `server/src/backends/` | DNS/DHCP backend adapters behind one contract (`contract.js`) and a registry (`index.js`). Adapters render, activate and read their daemon; they never write the database. |
| `server/src/services/` | Cross-model workflows, transactions, audit coordination, queued side effects, process/file coordination. |
| `server/src/routes/` | Auth, permission checks, input parsing, request validation, response shaping. |
| `server/src/utils/` | Pure helpers or external process/file utilities. DB-writing utilities must be explicit exceptions. |
| `server/anomaly/` | Python anomaly sidecar and its storage boundary. |

The highest priority is centralized writes. Read-heavy projections may stay
near routes until a read model meaningfully reduces duplication or ambiguity.

## Canonical IP Model

IP state is the most important shared contract in CIDRella. It is displayed in
Networks, DHCP, and DNS views, so those views must not infer conflicting state.

The lease set may be read by another instance (the member that serves DHCP, see Instances).
It is validated and then passed to the same `ingestLeases`: no precedence rule changes with
who read it. While a handover between instances is pending, no lease set is accepted.

Current owners:

- `server/src/services/ip-lifecycle-service.js` owns allocation transitions,
  liveness workflows, rogue reconciliation, and stale cleanup across protocol
  and topology sources.
- `server/src/models/ip-address.js` is the low-level lifecycle repository. It
  persists canonical rows and events only for the lifecycle service and its
  internal protocol-metadata projection helper.
- `server/src/models/ip-view.js` owns the canonical IP API/read projection used
  to render assignment status, address type, online state, hostnames, MAC
  details, and range context.

Terminology:

- `allocation_state`: the mutually exclusive authority for an address.
- `ip_display_status`: a derived value of available, DHCP Scope, or in use.
- `address_type`: how an assigned address was instantiated, such as
  static DNS, DHCP Reservation, dynamic DHCP, IP Reservation, or SLAAC. System
  is reserved for topology-defined non-host addresses: the IPv4 network and
  broadcast addresses and the IPv6 subnet-router anycast address. Rogue is a
  derived classification for an online unassigned address that is not one of
  the appliance's own interface addresses. When a DHCP lease
  runs out, its holder stays online only if something heard it after the lease
  ended; otherwise the expiry takes it offline, so a client that simply left is
  never shown as a rogue. Available addresses should not have a type.
- `network_range_type`: an optional custom organizational tag projected from
  a non-system range. It does not affect allocation, DNS, DHCP, scanning, or
  topology. Custom Network Range Type ranges cannot overlap each other.
- `online_status`: active/passive liveness state, independent of assignment.
- `hostname`: one primary hostname for an IP. Additional names should be CNAMEs.
- `IP Reservation`: an administrative address hold with no DHCP client
  identity. Its internal allocation state is `reserved`, owned by
  `admin_reservation`.
- `disabled DNS`: an address held by a manual A or AAAA record that exists but
  is not served (the record or its forward zone is disabled). Its internal
  allocation state is `reserved`, owned by `dns`. It protects the address like
  an IP Reservation; deleting the record releases it. See ADR 004.
- `DHCP Reservation`: a static DHCP client-to-address binding. Its internal
  allocation state is `static_dhcp` and its protocol row is stored in
  `dhcp_reservations`.

Allocation authority and naming are separate. A hostname or PTR value must not
change an address from a protected `system` or `gateway` allocation, and
allocation precedence must not be reimplemented as hostname precedence.
For every usable IPv4 address in a managed subnet with reverse DNS enabled,
reverse-DNS projection provides a PTR row when the subnet has at most 65,536
usable addresses. Larger reverse zones remain supported without full
placeholder materialization. The projection uses the canonical real hostname
supplied by an enabled manual A record, DHCP Reservation, or retained
DHCP-derived DNS record when one exists. Otherwise it uses the canonical IP
text as the placeholder value. An explicitly operator-created, non-placeholder
PTR is an override and is not replaced by reconciliation. Generated PTR rows
carry `dns`, `dhcp`, `reservation`, or `placeholder` provenance so they can
safely converge when their source changes. Every path that creates, changes,
removes, imports, migrates, or reconciles one of those facts must converge on
the same PTR result through the shared DNS/IP lifecycle boundary.

A record name follows the zone-file rule. A name ending in `.` is absolute:
its FQDN is the name without the dot. Every other name is relative to its
zone, dotted or not (`www.sub` in `example.lan` is `www.sub.example.lan`,
and an SRV name `_sip._tcp` is `_sip._tcp.example.lan`). Names are stored
lowercase; `@`, the zone name itself, and a name ending in `.<zone>` (with or
without the dot) are stored relative (`@`, or the part before the zone).
`normalizeRecordNameForZone` is the one write sink for that form and
`fqdnForRecordName` the one reader, and any SQL that builds an FQDN must give
the same answer (`@` is the zone, a trailing dot is absolute, anything else
gets `.<zone>`). Importers whose names are absolute by meaning, the Pi-hole
import, mark an out-of-zone name with the trailing dot. Before 0.5.1 a dotted
name without the dot was served as absolute; migration 082 added the dot to
those so they kept serving the same name.

A DHCP lease's name is its effective name (ADR 005), decided when leases are
read from dnsmasq and before they are stored: unique within its forward zone
and sticky to the address that holds it. A client whose name another address
holds gets the first free suffix `-00` through `-FF`; a client that sends no
name keeps the name its address holds before any vendor fallback applies. A
name held only by the same client's lapsed lease (known by its MAC, so
DHCPv4) is that client's to take back on a new address, and the old record
goes. A lapsed lease's DNS record and PTR go with its name: at once when the
host is online, at retirement otherwise.

Leases reach CIDRella from the DHCP backend in one shape (`BackendLease` in
`backends/contract.js`). Only dnsmasq writes a DHCP Reservation's lease with
the expiry `infinite`; Kea reports its real expiry. Where several stored
leases name one address, the one whose name and expiry are shown is the
reserved client's: a lease that is `infinite`, or whose MAC (DHCPv4) or DUID
(DHCPv6) matches an enabled DHCP Reservation for that address
(`reservedLeaseFirstSql` in `utils/lease-sql.js`). That ranking chooses which
lease to read; it decides no allocation, which stays with `allocation_state`.

dnsmasq serves the PTR result from its hosts file: every A and AAAA name is
written to `hosts.d/records.hosts` with each address's canonical PTR name
first, since dnsmasq answers a reverse lookup with the first hosts line for an
address and reloads that file without a restart. Only a PTR the hosts file
cannot answer (an operator override, or a PTR with no matching A record) is
written as a `ptr-record` line in `conf.d`, which needs a restart.

Every enabled zone, forward or reverse, answers the names under it itself:
`conf.d/local-zones.conf` holds a `local=/zone/` line for each, so a name or
type CIDRella has no record for gets NXDOMAIN or NODATA from dnsmasq instead
of a lookup upstream. A zone with `forward_unknown` set is left out, for a
split-horizon domain whose public records CIDRella does not hold; its unknown
names go upstream as before.

IPv6 topology follows the same model with three differences. The subnet-router
anycast address is the network address of the prefix and is the only IPv6
`system` row; there is no broadcast address, no Broadcast range, and no
broadcast exclusion anywhere. Gateway policy `first` means network plus one
and `last` means the last address of the prefix, because IPv6 reserves no
endpoints. An IPv6 network never materializes per-address rows: only topology
rows and observed or allocated facts persist, reads are sparse, and
utilization reports counts rather than a total when the prefix exceeds what a
JavaScript number holds. Reverse projection for IPv6 writes PTR rows only for
allocated addresses, into one `ip6.arpa` zone at the nibble boundary of the
prefix (the prefix length rounded down to a multiple of four, at most 31
nibbles, so a /128 uses its /124 zone), and never walks the address space for
placeholders. Releasing an IPv6 address to `unassigned` removes its
bare-address placeholder PTR with it; IPv4 keeps one for every address.
Point-to-point and host prefixes (/31, /32, /127, /128) reserve nothing, so
none of their addresses is a `system` row (RFC 3021, RFC 6164).
An IPv4-mapped address (`::ffff:10.0.0.1`) is the IPv4 address it maps, so
`::ffff:10.0.0.0/120` is the network `10.0.0.0/24`, and no IPv6 network may
overlap `::ffff:0:0/96` (`validateNetworkBounds` refuses one): its addresses
and children would read back as IPv4.

A suggested address (`GET /api/subnets/:id/suggest-address`,
`models/address-suggest.js`, both families) is advisory. It is an address with
no stored row that claims it or saw a host there (an IPv4 network's empty
placeholder row is neither), outside every DHCP pool, not a topology address or the gateway,
and on IPv6 not an EUI-64 interface ID (`xxxx:xxff:fexx:xxxx`), so it never
collides with a SLAAC host; the winner is confirmed by reading it through the
read model, which must show it `available`. Nothing is held: the write that
uses it goes through the lifecycle service like any other, which refuses it if
a claim landed in between. A suggestion is not an allocation and adds no
precedence.

Host association (`utils/ip-hosts.js` `groupHosts`, `models/ip-hosts.js`,
`GET /api/subnets/:id/hosts`, both families) groups a network's address rows
into the devices holding them, so an IPv6 network reads as hosts rather than
as every address each one holds. It is a projection: it never changes
`allocation_state`, ownership, hostname selection or PTRs, and every address row
stays its own identity (governance plan rule 17). Two rows are one host when
they share any identifier: the observed MAC (`mac_address`, else
`last_seen_mac`), the MAC inside a DUID-LL or DUID-LLT (`macFromDuid`), the MAC
an EUI-64 interface ID encodes (`macFromEui64`), the DUID, or a DUID and MAC
pair a DHCP lease or reservation of the network holds. The host key is the MAC
(observed first, then derived), else the DUID, else the address itself (with
its interface for a link-local one), a host of one. Only stored rows with real
facts count (`rowHasFactsSql` in `models/subnet-ip-read.js`); the network
address is no device, the gateway is. Each address gets a kind: link-local,
reservation, static, DHCP and EUI-64 are stable; an address the lifecycle
service recorded as `slaac_privacy` is temporary, and so is a SLAAC address
first seen under a day ago when the host has an established SLAAC address (seen
a day or more, or EUI-64) in the same /64, a heuristic since nothing marks an
RFC 8981 address; anything else is shown as it is. A host's display name is the
stored hostname of its first stable address, else its most recently seen named
address; every distinct name is listed, and each address keeps its own. A dual
stack host's other family is found by its MAC: stored rows in any network, and
that family's active leases and enabled reservations.

Known limitation: anomaly detection identifies a client by its DHCPv4 lease
MAC, falling back to its address (`resolveIdentity` in `models/anomaly.js`,
`resolve_device_key` in `server/anomaly/storage.py`). A DHCPv6 lease carries a
DUID, not a MAC, and a SLAAC host has no lease, so every IPv6 client is scored
under its current address. In practice: a host's IPv6 traffic is a separate
client from its IPv4 traffic, so allowlisting it by its IPv4 address does not
cover its IPv6 queries; and an RFC 8981 temporary address rotates about daily,
before the 48 hours of history training needs, so those addresses stay in
learning and are never scored. Lifting it means keying identity, history and
training on the device (the DHCPv6 DUID, or the Neighbor Discovery MAC) rather
than on one address, in both the server and the sidecar.

Hostname selection is centralized in `models/ip-lifecycle.js`. A `static_dns`
or `gateway` address takes its name from static DNS. A `static_dhcp`
address takes its DHCP Reservation name, and a `dynamic_dhcp` address takes its
DHCP Lease name. An address without a protocol-owned allocation may retain
learned naming metadata during its retirement window; ties resolve as static
DNS, DHCP Reservation, then DHCP Lease. That window is the offline one: a lease
name outlives its lease only while the host is absent. An address that is
online with no owner (a rogue) drops its lease name at once, whether the lease
lapsed while the host was still heard or the host reappeared still carrying a
retained name; what the device calls itself stays available as DHCP fingerprint
evidence, keyed by MAC. This selection changes naming only and never changes
`allocation_state`.

The executable vocabulary, allowed state transitions, and canonical hostname
selector live in `server/src/models/ip-lifecycle.js`. Normalized protocol
ownership and topology projection are recorded in
`docs/adr/001-ip-protocol-table-ownership.md` and
`docs/adr/002-ip-topology-projection.md`.

The allocation a manual A or AAAA record implies does not depend on whether
the record or its network came first. Configuring a network adopts the
records that already name its addresses, and startup runs the same
reconciliation (`reconcileStaticDnsAllocations`) so rows that drifted
converge. Addresses owned by DHCP, topology or an IP Reservation are left
alone. A record inside an enabled DHCP scope is reported as a conflict,
not allocated.

CIDRella's interface addresses have no special allocation state. When an
enabled manual A or AAAA record names one, it is an ordinary `static_dns`
allocation and receives the same DNS-versus-DHCP exclusion as every other
static DNS address. DNS and DHCP service roles are capabilities, not allocation
types.

## Current Write Owners

The ownership checker (`npm run check:db-ownership`) enforces strict ownership
for the tables already migrated. `npm run check:db-ownership:report` lists
remaining consolidation opportunities.

| Domain | Current Owner |
| --- | --- |
| IP lifecycle transitions and liveness workflows | `services/ip-lifecycle-service.js` |
| IP lifecycle persistence and IP events | `models/ip-address.js` |
| IP read projection | `models/ip-view.js` |
| Scan runs and results | `models/scan-run.js` |
| DNS records, PTR helpers, SOA bumps, Pi-hole DNS imports | `models/dns-record.js` |
| DNS zones and zone/subnet domain pointer sync | `models/dns-zone.js` |
| DHCP scopes and explicit scope options | `models/dhcp-scope.js` |
| DHCP Reservations and DHCP Reservation IP/PTR sync | `models/dhcp-reservation.js` |
| DHCP lease replacement and DHCP-derived DNS A sync | `models/dhcp-lease.js` |
| DHCP option defaults/catalog maintenance | `models/dhcp-option.js` |
| Ranges and range repair | `models/range.js` |
| Range types | `models/range-type.js` |
| Folders | `models/folder.js` |
| VLANs | `models/vlan.js` |
| Users | `models/user.js` |
| Settings | `models/setting.js` |
| GeoIP rules | `models/geoip-rule.js` |
| Anomaly route mutations | `models/anomaly.js` |
| Blocklist route mutations | `models/blocklist-store.js` |
| Audit retention | `models/audit-log.js` |

## Topology Services

Subnet topology workflows touch several aggregates and must remain services,
not route-local SQL.

- `services/subnet-topology.js` owns subnet lifecycle helpers, system range
  creation, subnet insertion, user-range copy, parent config clearing,
  edit/configure transaction bodies, merge/delete transaction bodies,
  intermediate-container consolidation, and subnet name-template application.
- `services/subnet-dhcp-topology.js` owns DHCP mutations needed during subnet
  configure/divide/merge/delete workflows.
- `services/subnet-dns-topology.js` owns DNS mutations needed during subnet
  configure/divide/merge/delete workflows, including forward zone creation,
  reverse zone/PTR stub creation, and A-record cleanup during divide.
- `services/operation-maintenance.js` owns operational maintenance workflows
  that are too broad for a table model.

Topology services may call model functions and may own transaction boundaries.
Routes should pass validated inputs and turn service results into HTTP
responses.

### Canonical network and DHCP transformations

The network model owns normalized CIDR and persistent gateway intent (`first`,
`last`, `custom`, or `none`). `gateway_address` is the resolved value and
`topology_revision` is the concurrency boundary for transformation plans.

Inherited/global scheduled scanning applies only to non-global IPv4 networks.
Globally routable networks require an explicit per-network scan opt-in. Manual
targeted scans remain explicit operations. This prevents an IPAM-only public
prefix from causing Internet hosts to be classified as local rogue devices.
Global Network Defaults initialize new independent networks only. They do not
rewrite existing policy during split or merge.

Split, carve, and merge compile through one deterministic plan and execute in
one transaction. The transaction rehomes IP identities, DHCP scopes and pool
intervals, reservations, leases, DNS/PTR projections, and organizational range
fragments before removing source ownership. It then reconciles topology roles
through the canonical IP lifecycle service. See
[ADR 003](adr/003-network-dhcp-transformation-ownership.md) and the
[Network/DHCP governance plan](NETWORK-DHCP-GOVERNANCE-PLAN.md).

## Liveness and Scanning

Liveness comes from active and passive sources:

- active scans use the scanner and `models/scan-run.js`
- passive DHCP lease activity routes through DHCP lease sync and IP model writes
- passive DNS query activity is reported as a fact (`facts().clientSeen`,
  `sync/facts.js`) and written by `utils/ip-liveness.js`

Manual probes and scheduled scans should share the same probe implementation.
ARP should be attempted first where appropriate, with ICMP ping fallback inside
the same probe. A probe updates `last_scanned_at`; address history records only
a change of liveness (online, offline), never the probe itself.

An unanswered probe marks a host offline only when nothing else heard from it
since the previous scan. Many devices ignore probes and still renew DHCP or
query DNS all day; while any source has seen the host after the last scan
(`last_seen_at` newer than `last_scanned_at`), a missed probe leaves it online
and writes no event. After a whole scan interval of silence the next miss marks
it offline. An unanswered probe never makes the scanner the address's
`detection_source`: only a reply does.

A host that was online when the scan began is not called offline on one missed
probe. When its ARP request (IPv4) and single echo both go unanswered, it gets
`OFFLINE_CONFIRM_PINGS` more echoes, and one reply keeps it online. WiFi
clients drop broadcast ARP, which the radio never retransmits, and miss a lone
echo now and then; unicast echoes are retransmitted. A host already offline gets
no retry, so a scan of empty addresses costs nothing extra.

A stored MAC is authoritative only where DHCP sets it: a DHCP Reservation's
client (`static_dhcp`) and a live lease's holder (`dynamic_dhcp`). A different
MAC answering there is a scan conflict ("MAC mismatch"). Anywhere else (a DNS
record, a gateway or other topology address, an unassigned row) the stored MAC
is only the last one seen, so a scan that sees another replaces it once and
records `mac_changed` with source `scanner`; a NIC swapped or a VM recreated is
not a conflict on every scan after. `macIsAuthoritative` in
`models/ip-lifecycle.js` is the one test of which is which.

## DNS/DHCP Config Generation

Everything that changes what DNS or DHCP serve goes through the backend layer:
an after-commit hook (`regenerate_dns`, `regenerate_dhcp`,
`regenerate_dnsmasq_conf`) runs `services/backend-apply.js`, which calls the
adapter for each role from `backends/index.js`. Apply operations are desired
state: they read the database, make the daemon match it, and report
`{changed, activation, activated}`. Adapters never write the database
(`check-db-ownership` refuses it), and neither does an apply: it is a pure
render. Neutral work stays in services and listens for the apply instead: the
DHCP name sync (`syncDhcpDnsRecords`, started by `startDhcpNameSync` in
`services/dhcp-lease-ingest.js`) runs from `onDhcpRendered`, once the config is
written and checked and before the backend takes it, so a failed write leaves
the records alone. Only
`backends/**` imports an adapter, enforced by ESLint and
`scripts/check-backend-imports.js`. `docs/DNSMASQ-COUPLING.md` maps the seams.

Which adapter fills each role is the server stack, one setting
(`backend_stack`): `dnsmasq` for DNS, DHCP and Router Advertisements, or
`pdns-kea` (PowerDNS for DNS, Kea for DHCP, radvd for Router Advertisements).
Never a mix. `services/stack-switch.js` moves every role and the leases from
one stack to the other, and boot (`selectStackAtBoot`) stops every daemon
outside the stack. Nothing else changes which adapter answers a role.

A returning DHCP client should land on its last address under either stack,
because address history, liveness and anomaly identity are keyed by address.
dnsmasq does this on its own. Kea keeps a lapsed or released lease for a week
(`hold-reclaimed-time`, rendered in `backends/kea/render.js`) and gives it back
to the same client; Kea's one-hour default let a client that slept longer move
one address up the pool per wake. A held address is not reserved: Kea gives it
to a new client once its pool has nothing else free.

The dnsmasq adapter (`backends/dnsmasq/`) generates its files from database
state using atomic writes. Different file classes have different reload
behavior:

- hosts-style files can usually be hot-read by dnsmasq
- CNAME/MX/TXT/SRV and other `conf.d` changes require reload/SIGHUP
- DHCP host and scope changes regenerate the corresponding dnsmasq state

The backend should keep DNS and DHCP table ownership in models/services; config
generators should read and emit, not invent persistence semantics.

### DHCP option layering

`resolveEffectiveScopeOptions` (`models/dhcp-scope.js`) is the one place a
scope's served options are worked out; dnsmasq and Kea render its
`effective.options` and never read the option tables. The defaults
(`dhcp_option_defaults`) are a template for new scopes and nothing more: a
scope created by the dialog, the configure step or a divide copies the
defaults marked Add to new scopes (`enabled_by_default`) as its own rows
(`insertScopeOptionsFromDefaults`), and after that the scope stands alone. An
existing scope changes through its dialog or Bulk Change; an edit of a default
reaches no existing scope. (Migration 086 had made a scope follow a default
through a `value IS NULL` row, Use default; migration 091 turned every such row
into the scope's own copy and retired the model.) Precedence, lowest first:
IPv4 the scope's own rows, the legacy scope columns (only when the scope has no
rows), the network; IPv6 legacy columns, own rows, the network. The router
(option 3) is always the network's gateway, or none when the network has none: a
scope has no gateway of its own (migration 093 dropped the column).

Every scope has one lease time, its `lease_time`, never an option row, and
every option list shows it as its first row. IPv4: option 51, as the defaults
editor, Bulk Change and the scope dialog show it. The 51 default is always
added to new scopes (its checkbox is locked, `replaceDefaultOptions` keeps it
on) and is shipped as 3600. IPv6 has no lease-time option, so the row is
Address lifetime, with no code: the valid and preferred lifetimes of a stateful
lease (dnsmasq's `dhcp-range`, Kea's `valid-lifetime` and
`preferred-lifetime`), and the advertised prefix lifetimes in stateless and
SLAAC modes (dnsmasq's `ra-only`/`ra-stateless` range, radvd's
`AdvValidLifetime` and `AdvPreferredLifetime`, which also bound RDNSS and
DNSSL). Its default is the `default_lease_time` setting, shipped as `1h`; IPv4
falls back to it only when the 51 default holds no lease time
(`defaultLeaseTime` in `models/dhcp-option.js`, which every scope-creating path
and `GET /dhcp/options` as `leaseTime` ask). The API carries the IPv6 one as
`leaseTime` beside the options, never as an option code: the defaults `PUT`
saves it, and Bulk Change sets it on the selected scopes when its row is
ticked, a SLAAC-only scope included (that scope takes the lifetime and no
options), reporting the change with `field: 'address_lifetime'` and no code.

### DNS proxy process

The DNS proxy (`server/src/dns-proxy/server.js`) and the encrypted forwarder
(`dns-proxy/forwarder.js`, 127.0.0.1:5356) run as their own process,
`dns-proxy/main.js`, so DNS keeps answering while the web app restarts,
updates or stalls. It runs as `cidrella-dns-proxy.service` natively, the
`dns-proxy` s6 longrun in Docker, and a child of the web app in development.
`CIDRELLA_DNS_PROXY_SUPERVISOR` tells the web app which (`systemd`, `s6`, or
unset for the child).

- **Its account.** It parses packets from the network, so it runs as
  `cidrella-dns`, outside group `cidrella` (SEC-070-06). It writes
  `DATA_DIR/dns-proxy` alone (the web app's, group `cidrella-dns`, setgid,
  2770; the web app's account is in that group) and reads the database by an
  ACL, the database files 0640: `prepare_dns_proxy_access` in
  `scripts/lib/data-dir.sh` sets that up, and `utils/proxy-db-access.js`
  grants the ACL again at every boot, since SQLite makes the `-wal` and
  `-shm` anew. Without setfacl or ACL support the files keep their mode. The
  unit makes `sync/`, `certs/`, `backups/`, `snapshots/`, `runtime/` and the
  helper's socket inaccessible to it. The query lines the DNS backend's log
  carries for PowerDNS are written by the web app from the proxy's query rows.
  The DNS and DHCP daemons follow the same rule (SEC-070-10): PowerDNS runs as
  `cidrella-pdns`, Kea as `cidrella-kea`, radvd as `cidrella-radvd`, and in
  Docker dnsmasq as `cidrella-dnsmasq` (natively it drops to its package's
  user). Each daemon's directory is the web app's, with the daemon's group,
  setgid, and the web app's account is in that group; the units' UMask 0007
  leaves what either makes usable to the other (`prepare_daemon_access` in
  `scripts/lib/data-dir.sh`, `init-data.sh` in Docker,
  `backends/shared/daemon-dir.js`). Kea's `run/` is its own, 0750. In Docker
  the web app reloads and restarts them through s6 (`s6-svc`), which each run
  script lets group `cidrella` do (`s6-svperms`).
  The data directory itself is 0750 (SEC-070-11, `restrict_data_dir` in
  `scripts/lib/data-dir.sh`, `init-data.sh` in Docker): an ACL gives search
  alone to the DNS proxy and dnsmasq's package user (and in Docker the daemon
  accounts). Natively each daemon unit mounts an empty
  `/var/lib/cidrella` with its own directory bound in
  (`TemporaryFileSystem=`, `BindPaths=`), and the proxy's unit hides the
  daemons' directories and the logs. Search lets an account open a file it
  knows the name of, so nothing in the data directory is world-readable
  (SEC-070-12): the web app and the sidecar run under umask 0027 (`UMask=` in
  their units, `umask` in the s6 run scripts), the scripts' `write_data_file`
  and `append_data_file` likewise, and `restrict_data_dir` clears the world
  bits older releases left. The DNS proxy reads `geoip/` and dnsmasq's user
  `dnsmasq/` through an ACL with a default entry, so files written there later
  are theirs to read as well.
- **Talking to it.** The web app's client (`utils/dns-proxy-client.js`)
  connects to `DATA_DIR/dns-proxy/dns-proxy.sock` (0660; the path must fit
  in 107 bytes) and sends one JSON object per line (`dns-proxy/protocol.js`).
  `dns-proxy/runtime.js` answers the messages; the tests drive the same
  runtime in their own process (`tests/helpers/proxy-in-process.js`).
  `utils/dns-proxy.js` and `utils/encrypted-forwarder.js` keep their export
  names as facades over the client.
- **Config.** Where to listen and forward is computed in the web app
  (`proxyConfigNow`) and saved to `DATA_DIR/dns-proxy/dns-proxy-config.json`
  (0640), so a proxy that starts first serves from it.
- **The database.** The proxy opens it read-only with a zero busy timeout
  (`dns-proxy/db.js`) and never writes it; a setting reads through a 2 s
  cache. It sends query rows, the clients it saw and Resolution Map events to
  the web app (`services/dns-proxy-sinks.js`), which stays the only DuckDB
  writer and records liveness through the lifecycle rules. While the web app
  is away those wait in a bounded outbox, the oldest dropped and counted.
- **Restore and rollback.** Before the database files are swapped the proxy
  closes its connection (`db-release` from a restore, `systemctl kill -s
  SIGUSR2 cidrella-dns-proxy` from `update.sh` and `rollback.sh`) until the
  next web app says hello. It also opens the file again when the database or
  its `-shm` is replaced under it.
- **Updates.** `update.sh` restarts only `cidrella`. Both processes compute a
  code id over the proxy's import closure (`ipc/code-id.js`); when the
  web app's differs from the running proxy's, it asks the proxy to exit once,
  and the supervisor starts the new code. A guard test keeps the closure away
  from the web app's modules.
- **The forwarder follows the web app's connect.** On a first boot the proxy
  starts before the database exists, so the forwarder has nothing to forward
  to. Each connect ends with `refresh-forwarder`, which applies its settings
  only if they changed, so that start, or a restore, takes effect and a plain
  web app restart keeps its listeners.
- **A rollback to a release without it.** The proxy exits when its code is
  gone from the path through the install symlink (`ipc/code-gone.js`; the
  slot it started from stays on disk). Its exit status keeps the unit from
  restarting it and `ConditionPathExists` covers a later start or boot, so the
  old web app can run the proxy itself.

### Privileged helper

The web app serves the login page and every API route, so it holds no
raw-socket capability and no right to control daemons. One small process does
that for it: `server/src/helper/main.js`, run as `cidrella-helper.service`
(user `cidrella-helper`) natively and the `helper` s6 longrun in Docker.

- **What it runs.** A closed list (`helper/commands.js`): `arping` for one IPv4
  address, `ping` for one address of either family (zoned to a host interface
  for a link-local target or `ff02::1`), `systemctl` start, stop, restart,
  reload and reset-failed on CIDRella's own units (`MANAGED_UNITS`), the update
  worker's start, and `timedatectl set-ntp true`. Every argument is checked and
  rewritten to its canonical form; nothing runs through a shell. It keeps no
  state and reads no database, settings or config, and a guard test
  (`tests/unit/helper/closure-guard.test.js`) keeps its imports to its own
  modules, `ipc/` and four leaf utilities.
- **Its rights.** `CAP_NET_RAW` (ambient, for arping and ping), and the polkit
  grants in `scripts/polkit/49-cidrella.rules`, which match the account: that
  is why it runs as its own user. The rule holds the same unit and verb table
  as `MANAGED_UNITS`, and a test runs the rule file against it. In Docker,
  arping carries its own file capability and arping and ping are mode 0750,
  group `cidrella-helper`, so the web app and the DNS proxy cannot run them;
  s6 has no systemctl, so daemon control stays on its signal path there.
- **Talking to it.** `/run/cidrella-helper/helper.sock`, mode 0660 in a setgid
  directory of group `cidrella`: only the web app's account connects. The
  framing, hello, code-id restart and code-gone exit are the DNS proxy's
  (`ipc/`), so an update restarts it only when its code changed, and a
  rollback to a release without it leaves it down (exit 64).
- **The one door.** `utils/privileged.js` is the only place the web app runs
  these commands. With `CIDRELLA_HELPER_SOCKET` set it asks the helper;
  unset (development, tests, update.sh's preflight probe) it runs the same
  commands itself, built by the same `commands.js`. A preflight probe never
  connects: the helper serves one web app at a time.
- **When it is down.** A scan fails ("the privileged helper is not
  answering") rather than recording every address as unanswered, which would
  mark a network offline and retire its hosts a day later. A daemon restart or
  reload that reaches the daemon neither through the helper nor by signal
  leaves the restart-pending marker (`backends/shared/unit-control.js`), and
  the helper's next hello restarts each service of the serving stack that
  carries it (`activatePendingBackends` in `services/backend-apply.js`, through
  `onHelperHello`), as boot would; the change is on disk, only not loaded.
  `/api/health/deep` fails its ping check, which an update's health check
  rolls back on.
- **The web app has none of these rights.** `cidrella.service` holds
  `CAP_NET_BIND_SERVICE` only, and the polkit rule grants the `cidrella`
  account nothing. 0.6.3 shipped the helper with the web app's old rights left
  in place, unused, because `rollback.sh` reinstalls neither units nor polkit
  rules and a rollback could land on a release that still ran these itself.
  0.6.4 removed them and requires 0.6.3 (`min_from`), so a rollback lands on a
  release that uses the helper.

### Proxy bypass

The DNS proxy holds the LAN port and the backend answers it on an internal
port. The watchdog in the web app (`services/dns-proxy-watchdog.js`) checks
the proxy every 3 seconds: dead is a process that stopped reporting (gone, or
its event loop hung) or one bound to nothing while it should serve. After
three dead checks in a row it restarts it: a rebind for one that reports, a
SIGKILL and a start by its supervisor for one that does not
(`services/dns-proxy-supervisor.js`). When three restarts fail, bypass puts
the backend on the LAN port (`dns_proxy_bypass`, `activateBypass`), so names
still resolve without filtering, GeoIP blocking or the query log, and the
proxy's saved config says not to serve, so its own restarts leave the port
alone.

With the process gone the forwarder is gone too, so the bypass sets
`dns_forwarder_down` and the backend forwards to the plaintext upstreams
(`recursionTargets` in `utils/forwarding-settings.js`). Only in plaintext
mode: with DoT or DoH it keeps pointing at 127.0.0.1:5356, and recursion
fails rather than go out in the clear. No setting allows a plain backup in
an encrypted mode.

Bypass ends on its own:

- While bypassed, the health monitor tries the proxy again: the backend back
  on its internal port, then the proxy on the LAN port. The first try comes
  after 5 minutes and each failed one doubles the wait, up to an hour, since
  a try costs a few seconds of DNS while the backend moves. A try waits while
  no listen address can be bound at all.
- A restart forgets a stored bypass before the backends are applied
  (`clearBypassAtBoot`), so the proxy is always tried first.

Entering and leaving bypass each write an audit row; a failed try is only
logged. An interface change while bypassed leaves the proxy alone, and it
binds the new addresses when it recovers.

### Why an answer failed

The DNS proxy sorts every failed answer into one cause with `failureCause` in
`utils/dns-ede.js`, from the rcode and the Extended DNS Error (RFC 8914, EDNS
option 15) in the answer. The query log keeps the EDE code and the cause per
query; the minute rows keep a count per cause.

A backend can only send an EDE in an answer to a query with EDNS, so the proxy
asks the backend with an OPT record (no DO bit, 512-byte limit) when the client
sent none, and takes it out of the answer before the client sees it
(`addEdns` and `removeOpt` in `utils/dns-wire.js`). Without that, a client that
asks without EDNS had every failure logged as `other`.

| Cause | When |
| --- | --- |
| `dnssec` | SERVFAIL with EDE 1, 2, 5 to 12, 25 or 27 |
| `upstream` | SERVFAIL with EDE 22 or 23 |
| `timeout` | the proxy gave up waiting for dnsmasq |
| `refused` | REFUSED |
| `other` | any other SERVFAIL, including one with no EDE |

Measured on dnsmasq 2.91 (2026-10-08, scratch instances on testerella):

- A name that fails validation gets SERVFAIL with an EDE of dnsmasq's own: 6
  (DNSSEC Bogus) or 7 (Signature Expired) for `dnssec-failed.org`.
- dnsmasq relays the EDE an upstream sends with its SERVFAIL, whether or not it
  validates itself. So the encrypted forwarder's own SERVFAIL carries EDE 22
  when no provider answered, and that reaches the client as `upstream`.
- A dead or refusing plain upstream gets no answer from dnsmasq at all; it
  gives up after 10 seconds. The client, or the proxy in front of it, times out,
  which is why `timeout` is its own cause and the forwarder keeps a query
  under 4.5 seconds.
- Local names answer with no EDE.

**A forwarded CNAME chain ending in a wildcard** goes to PowerDNS one step at a
time. PowerDNS Recursor (5.3 and 5.4) checks the wildcard's NSEC proof under the
query name, finds it does not cover that name, and answers SERVFAIL with EDE 12:
`www.nasa.gov`, a CNAME to a wildcard under `go-vip.net`, failed on every query.
Full recursion passes, and forwarding straight to Quad9 or Google fails the same
way. So for a backend with `splitWildcardChains`, the forwarder cuts such an
answer to the query name's own records (`dns-proxy/wildcard-chain.js`), and the
recursor asks for the target itself. Every record is still validated. dnsmasq
validates the whole chain and does not chase a CNAME, so it gets the answer as is.

Each upstream address also gets a minute row in `metrics_forwarder` (queries,
answers, timeouts, resent drops, refused connections, failovers, p50 and p95
latency), plaintext included.

### Upstream forwarding: primary, backup, and the timing chain

With recursion on, dnsmasq has one `server=` line, `127.0.0.1#5356`, in every
mode (but bypass with the proxy process down, Proxy bypass above). The
forwarder there (`dns-proxy/forwarder.js`, in the DNS proxy process) sends
each query on as plain DNS, DoT or DoH. Plaintext has its own
path because dnsmasq left to itself does not take turns: on dnsmasq 2.91 two
plain servers got 45 queries to 1.

The forwarder has at most two upstreams, a primary and a backup
(`dns_upstream_servers` and `dns_upstream_backup_servers` for plaintext, read
through `plainUpstreams()` in `utils/forwarding-settings.js`;
`forwarder_encrypted_upstreams` for DoT and DoH). `dns_upstream_backup_mode`
says where a query starts:

- **On failure** (`failover`): always at the primary. The backup is asked only
  when the primary gives no answer.
- **Load balance** (`balance`, the default): the two take turns, and each is
  asked when the other gives no answer.

A resolver's addresses are tried in order within it. An upstream that gave no
answer is held for 30 seconds (`ENCRYPTED_FORWARDER_HOLD_MS`): it goes to the
back of the line until it answers again or the settings change, so a dead
primary costs one slow query, not one per query.

The waits nest so each layer answers before the one in front gives up: a send
waits 2.5 s (`ENCRYPTED_FORWARDER_TIMEOUT_MS`), a query gets 4.5 s across
every upstream (`ENCRYPTED_FORWARDER_BUDGET_MS`), the DNS proxy waits 5 s for
dnsmasq (`PROXY_UDP_TIMEOUT_MS`), and dnsmasq waits 10 s for the forwarder.
When nothing answers the forwarder returns SERVFAIL with EDE 22; there is no
fallback from encrypted to plaintext.

### What deallocating a network takes with it

Deallocating (or deleting) an allocated network removes what the app wrote for
it and keeps what a person wrote. DHCP scopes, scope options and leases go.
PTR records with source `placeholder`, `dhcp` or `reservation` for addresses
inside the block go, found by address in every reverse zone that overlaps the
block (after a divide a child's PTRs live in its parent's zone), as do A/AAAA
records with source `dhcp` or `reservation`.
Manual records and the `dns` PTRs that mirror them stay. Forward zones are
shared DNS objects and are never touched. Each reverse zone the block maps to
is disabled unless another allocated network with reverse DNS still overlaps
it; configuring the block again with reverse DNS re-enables the same zone rows.
DHCP reservations are a promise someone made on purpose, so the delete refuses
with 409 `reservations_present` while any exist in the network or below it.
`GET /api/subnets/:id/deallocation-preview` reports the same selection
read-only for the confirmation dialog (`subnet-dns-topology.js`
`dnsDeallocationImpact`, `subnet-topology.js` `deallocationPreview`).

## Instances: Who Owns the Data

CIDRella is being built to run as several instances: one controller that owns
every write and members that hold a synced copy (`docs/REDUNDANCY-PLAN.md`,
ADR 006). Until members exist every install is the owner, and the rules below
already hold on a single box.

- **Data classes.** `server/src/sync/registry.js` gives every table and every
  settings key one of three classes. `estate` is the data of record: all
  configuration, addresses, leases, DNS records, history, users. `host` is
  about this box alone: sessions, the backup list, the downloaded blocklists,
  interface and port settings, which servers it runs, update state.
  `collected` is measured where it happens: the metrics tables and the anomaly
  models. `tests/unit/sync/registry.test.js` fails on a table or key that is
  not classified.
- **An apply only renders.** `services/backend-apply.js` reads the database
  and writes nothing to it.
- **Observations are facts.** Code that watches a daemon or the proxy reports
  what it saw through `facts()` in `server/src/sync/facts.js` and never writes
  it: the DHCP backend's leases (`services/dhcp-lease-sync.js`), a client heard
  from (`utils/passive-liveness.js`, `services/dns-proxy-sinks.js`), a DHCP
  fingerprint (`utils/dhcp-fingerprint.js`). The owner's sink, `localSink`,
  writes them: leases through `ingestLeases` in
  `services/dhcp-lease-ingest.js`.
- **The owner's own work is grouped.** `repairEstateAtBoot` (the repairs boot
  makes to the data) and `startControllerJobs` (scans, rogue DHCP detection,
  the backup schedule, the stale-address sweep, audit pruning) in
  `server/src/index.js` are the only boot steps that change the data of record
  unasked.
- **A sync writes what changed.** `replaceLeases` keeps a lease in its row
  across syncs and leaves an unchanged one alone, so `dhcp_leases.last_seen` is
  when a lease was last new or renewed. The lease sync stamps a DHCP-made DNS
  record at most once an hour.
- **Every change to the data of record is logged.** `sync_log` holds one row
  per estate row that has changed, naming its table and key: the newest
  change, an upsert or a delete. Triggers fill it, generated by
  `server/src/sync/log.js` from the registry and the live schema and put right
  at every boot (`ensureSyncLog`, the last step of `initDb`), so raw SQL and a
  second connection are logged like a model write. An update that changes no
  estate column, a host settings key and a host column are not logged.
  Migrations run with the triggers off. Never write `INSERT OR REPLACE` into
  an estate table: REPLACE removes the row it collides with without firing
  its delete trigger (`check-db-ownership` refuses it).
- **The log describes one dataset.** `sync_state` holds its id. A new one
  starts, with an empty log, when the log cannot vouch for the database: after
  a migration, after a restore (`forgetDataset` marks the restored database),
  and when the database file is not the one the data directory last booted (a
  rolled-back update), which a token written at every boot to both the
  database and `DATA_DIR/sync/incarnation` detects.
- **A copy is made from the log.** `exportChanges` in
  `server/src/sync/changes.js` writes what a copy at a given cursor is missing,
  a delta when the log can serve it and a snapshot of everything when it
  cannot (no cursor, another dataset, a cursor below the floor that
  `pruneTombstones` leaves). `applyChanges` takes it in one transaction: rows
  go in exactly as sent with foreign keys and the tables' other triggers set
  aside, the log rows are mirrored, foreign keys are checked at the end, and
  the applies the changed tables call for (`hooks` in the registry) are
  queued. Members ask for it at `GET /api/sync/changes` (`sync/member.js`).
- **Instance mode.** A box is a controller or a member (`sync_state.mode`,
  read through `server/src/sync/mode.js`). A single box is a controller with
  no members. A member holds a copy of the data of record, serves DNS from
  it, and never writes it.
- **Instances trust a pinned certificate.** Each box has a sync identity in
  `DATA_DIR/sync/` (`sync/identity.js`): a certificate made once and never
  replaced, served on the web port to a TLS client that asks for the name
  `cidrella-sync`. `utils/sync-client.js` is the only client that calls
  another instance, and its one trust decision is that certificate's SHA-256.
  The web certificate is not involved, so replacing it breaks nothing.
- **Pairing.** The controller makes a join token (one use, 15 minutes, hashed
  at rest) that carries its own certificate fingerprint, so the joining box
  trusts nothing on first use. `POST /api/sync/join` trades it for a
  credential, stored hashed in `sync_instances` and in a 0600 file on the
  member. `joinController` in `sync/member.js` then takes a snapshot, marks
  the box a member and exits for the service manager to restart it.
- **A member follows.** `startMemberSync` asks `GET /api/sync/changes` for
  what it is missing, one request at a time; with nothing to send the
  controller holds the request until something changes. A controller on
  another schema pauses the sync and the member keeps serving. After an
  apply the DNS and DHCP servers follow through the registry's hooks and the
  DNS proxy through the reload table in `sync/member.js`.
- **A member cannot write the data of record.** Three layers: the UI gets a
  permission projection with no write permission (`auth/roles.js`);
  `memberWriteGate` (`sync/write-gate.js`) refuses every write request not
  on its allowlist of requests about this box alone; and guard triggers
  (`ensureSyncTriggers` in member mode) abort any write to an estate row or
  column from anything but the sync apply. Boot skips the repairs and
  seeding that change that data, the controller's jobs do not start, what
  the box observes goes to `memberSink` (queued for the controller), and an
  audit row waits in `sync_outbox`.
  `tests/integration/member-tripwire.test.js` runs a member's own work
  against the guards.
- **Clients are given every instance.** Each instance reports the addresses
  it answers DNS on (`sync_instances.dns_addresses`, data of record). A
  scope's DNS servers option (6, and 23 for DHCPv6) names CIDRella by one
  address; when the scope's options are resolved
  (`resolveEffectiveScopeOptions`), that entry is served as every DNS-serving
  instance, the one serving DHCP first and then the controller, each by its address inside the scope's
  network when it has one (`utils/instance-dns.js`). At most three are served per
  family (`MAX_SERVED_INSTANCES`): clients use the first few and ignore the rest
  (glibc reads three), and the Instances page names any instance left out. Other resolvers a person
  listed stay where they are, a list naming no instance is served as it is,
  and nothing stored changes. A change to the instances re-renders DHCP.
- **A member reports what it observes.** Its facts sink is the remote one
  (`sync/remote-sink.js`): the clients its DNS proxy hears are held per
  address and written to `sync_outbox` every 30 seconds as one row, a DHCP
  fingerprint as a row of its own, and `sendOutbox` carries them with the
  audit rows. The controller applies each through the same functions its own
  sink calls (`sync/member-facts.js`), as of the time the member observed
  it, read by the member's clock. A sighting older than the stale window, or
  older than what the row already holds, only moves `last_seen_at` forward:
  it never brings an address online, makes a row or a rogue.
- **One instance serves DHCP.** The data of record names it:
  `dhcp_active_instance` (absent: the controller), `dhcp_term` (raised by
  one at every move) and `dhcp_handover_from` (an instance that lost DHCP
  and still owes its last leases). `servesDhcpHere` in `sync/dhcp-active.js`
  is the one rule, behind `roleSwitchedOff('dhcp')`: the active instance
  serves once nothing is owed and its own server has loaded the leases at
  that term (`dhcp_ready_term`, kept on the box). A member's own
  `dhcp_enabled` is ignored. The serving member posts its whole lease set to
  `POST /api/sync/leases`; the controller takes it only from the active
  instance at the current term and keeps it through `ingestLeases`, the same
  path as its own leases, so a lease set means the same thing whoever read
  it. The answer carries the leases to release (`blocking`, and the ones the
  controller decided on since, `releaseLeaseAnywhere`). A report that fails
  is sent again within 30 seconds, and the member keeps serving meanwhile.
- **Moving DHCP** (`services/dhcp-move.js`, `POST /api/instances/:id/dhcp`).
  From the controller: it stops answering, reads its leases one last time,
  then writes the term and the new instance; the member imports the leases
  from its copy of `dhcp_leases` and starts (`services/dhcp-follow.js`). From
  a member: the new instance waits while the old one stops, posts a final
  report and the controller clears the handover. `POST
  /api/instances/dhcp/force` clears it for an instance that is gone: the new
  one starts with the leases the controller last heard, and if the old one
  is in fact alive two servers answer. Nothing can close that without a
  witness, and the dialog says so. The DHCPv6 server DUID does not move, so
  DHCPv6 clients rebind.
- **Collected data goes up with its instance.** A member uploads new rows of
  the metrics tables and of DuckDB `dns_queries` from a cursor
  (`sync/collected-upload.js` to `POST /api/sync/collected/:stream`). The
  controller stores them under the member's instance id (NULL is the box's
  own rows) and keeps a high-water mark per instance and stream, so a batch
  sent twice counts once. Analytics reads take `?instance=`
  (`sync/instance-filter.js`): all by default, sums added up, and figures
  that cannot be merged (p95, CPU, memory) left out of a merged minute and
  offered per instance instead. The anomaly sidecar reads the box's own
  rows only.
- **The controller can change, by an admin's hand.** No election.
  `services/controller-promotion.js` holds every step and
  `sync/promotion-state.js` the host state. The estate has an **epoch**, a
  number that goes up by one at every promotion. Every request from one
  instance to another carries the highest epoch the caller knows
  (`x-cidrella-epoch`) and the controller it follows (`x-cidrella-controller`),
  set in one place, `sync/controller-call.js`; every answer carries the
  controller's. An epoch more than 1000 above the receiver's own is refused.
  - *Asking first.* Before any promotion the box says hello to every other
    instance on its list (`askEveryone` in `sync/find-controller.js`) and is
    refused with `controller_reachable` while one answers as a controller. The
    hello answer also says which instance serves DHCP and at what term; the
    highest term heard is what the new controller writes down, so a member
    that had missed a DHCP move does not undo it. A box with no credential (a
    replaced controller) proves who it is with its sync identity key
    (`sync/identity-proof.js`); that is good for hello only. A hello that is
    refused still carries the answerer's mode and epoch, so a member the new
    controller does not know learns there is one and is told to join it.
  - *Forced* (`POST /api/instances/promote-self`, on a member, when the
    controller is gone): in one transaction the member takes epoch + 1,
    controller mode, the log triggers and its own row as the controller's, and
    remembers where it took over (`epoch_base`: the head, whose log it carried
    on from, and that log's epoch). It then takes in its own outbox and keeps
    telling the old controller (`POST /api/sync/fence`, a 0600 notice file in
    `DATA_DIR/sync/` until it is heard). The same route on a replaced
    controller takes the role back when no other instance has it.
  - *Coordinated* (`POST /api/instances/:id/promote`, on the controller): the
    controller writes the estate setting `controller_handover_to` and freezes
    (every write answers `controller_handover`). The named member sees the
    setting in its copy, which means it holds everything, promotes itself and
    calls `POST /api/sync/handover-done` with a credential minted for the old
    controller, which becomes its member and hands on its backup schedule. If
    the old controller wrote anything after the member's copy it keeps a
    database copy and a report first, and refuses to finish when it can keep
    neither. While frozen it waits five minutes for that call before a higher
    epoch from anyone else fences it. `POST /api/instances/promote/cancel`
    unfreezes; it cannot know whether the member already took over.
  - *Contested*: a controller that hears a higher epoch from an instance on
    its list, confirmed by that instance's `hello`, fences itself only when
    the instance is the member it handed over to (`handedOverTo` in
    `sync/promotion-state.js`: the freeze target, or the target of a handover
    it cancelled, at exactly the next epoch). Any other claim leaves it the
    controller, writable, and contested (`contestedState`, audited
    `controller_contested`, answered 409 `contested`, shown on the Instances
    page and the header chip). An admin there decides:
    `POST /api/instances/contested/step-down` re-checks the claim and fences,
    `POST /api/instances/contested/remove` removes the claimant by the same
    rule as `DELETE /api/instances/:id` (`removeInstance`). The claimant keeps
    its takeover notice pending and shows `notice_contested` (SEC-070-08).
  - *Fencing*: a controller that fences (a handover, or an admin stepping it
    down) saves its database (`snapshots/pre-demotion/`, timestamped, newest
    three kept), writes a divergence report (`sync/divergence-report-*.json`,
    every change above the lower of the cursors of the instance named as the
    new controller and the one that said so), and becomes **a member with no
    controller** (`fenced` in `sync_state`, with who was named and who told
    it). So every member rule holds without a second set of checks: the write
    gate, the guard triggers, no controller jobs, no DHCP.
  - *Joining again*: `POST /api/instances/rejoin` joins any member, replaced
    controller or not, to a controller with a join token, like a first-run
    join, after saving a copy of its database.
  - *Members find the controller* by asking every instance on their list
    `GET /api/sync/hello`. While the one they follow answers as the
    controller, they follow only the member it named for a handover (in
    their copy, `controller_handover_to`, or its own answer, `handover_to`).
    When it says it is fenced or a member, they follow the highest epoch.
    When it has not answered for `UNPROVEN_FOLLOW_AFTER_MS` (10 minutes,
    `controller_silent_since`), they follow the highest epoch too, mark it
    `followed_unproven`, and each round ask the one they left (`checkBack`,
    as of the epoch they left it at): fenced clears the mark, contested by the
    one followed now means stay, and a controller contesting nobody they
    followed takes them back, from a full copy.
  - *A cursor means something only in the log it came from.* A member says
    whose log its copy is from (`copy_from`) and at what epoch. The controller
    carries it on from its cursor when that is its own log at its own epoch,
    or the log it took over from, up to the head it took over at; otherwise
    it is sent everything. A delta that will not go in also ends in a
    snapshot.
  - `dhcp_active_instance` absent means "the controller" only until the first
    promotion, which writes it: DHCP does not move with the controller role.
  - Not closable without a witness, and said where the choice is made: an old
    controller cut off from the instances but reachable by clients keeps
    taking changes and serving until one of them reaches it; two members
    forced at once while they cannot reach each other land on the same epoch
    (a member that moves between them is sent everything).

## Security and Operations Boundaries

Expected low-level write exceptions:

- migrations in `server/src/db/migrations/`
- the startup-only canonical address backfill in `server/src/db/ip-identity.js`
- DB initialization in `server/src/db/init.js`
- backup and restore implementation
- DuckDB analytics adapter
- anomaly sidecar storage in `server/anomaly/storage.py`
- maintenance CLI scripts such as password reset and web port reset
- metrics/log/cache utilities that are explicitly allowlisted

Native installs rely on systemd ambient capabilities for privileged ports (the
web app, the DNS proxy) and raw probes (the privileged helper alone; see
Privileged helper). The web app warns when the process that runs the probes
lacks the capability.

Outbound URL fetches must use the guarded/pinned URL helper in
`utils/url-guard.js` when the URL is operator supplied.

### Sign-in sessions

A login JWT names a row in `sessions` (`sid`), and that row, not the token,
decides whether the login still works. `models/session.js` holds every rule:

- A session ends after `session_idle_timeout_minutes` without activity (0, 15,
  30 or 60; 0 is no inactivity limit), and always 24 hours after sign-in. The
  JWT's `exp` matches the 24 hours.
- Activity is a person using the page. The client reports input with
  `POST /api/auth/activity` at most once a minute
  (`composables/useSessionActivity.js`), and only that and sign-in move
  `last_activity_at`. Ordinary requests never do: the dashboards poll on
  timers.
- Signing out, a password change or reset, a role change, deleting a user and
  a restore end sessions through the model, with the reason stored on the row
  and written to the audit log. `users.updated_at` is no longer a revocation
  signal.
- API tokens (`cidr_pat_`) are not sessions and never go idle.

### Audit trail

Every audit row goes through `recordAudit` in `services/audit.js`;
`models/audit-log.js` stores it. A row says who (`actor`: the username, or
`system`), how (`origin`: `ui` for a sign-in, `api-token`, `cli` for an update
or rollback run from a shell, `system`), from where (`source_ip`) and, for the
system's own rows, what acted (`source`: `backend`, `proxy-health`,
`scheduler`, `boot`, `timesync`, `liveness`, `retention`, `update`,
`rollback`). The request context comes from `utils/request-actor.js`, set
after authentication and carried into the work a request starts, so a daemon
restart caused by an edit is the editor's.

The rule is short but complete:

- One row per action. An edit passes `before` and `after` and keeps only the
  fields that changed, as `changes: { field: [old, new] }`; a save that
  changes nothing writes no row. Settings writes compare `settingsSnapshot`
  before and after.
- A secret (a field named like a password, key, token or TOTP secret) is
  recorded as changed, never its value.
- A bulk action is one row with `sample()`: a count and the first 20 items.
- Recorded beyond edits: sign-in and sign-out, a database reset (the first row
  of the new database), clearing a log, a backup or the IP lifecycle report
  downloaded, a manual blocklist or GeoIP refresh, a lease sync.
- The system records changes of state, not checks: a backend daemon
  restarted, stopped or failing to restart (`backends/shared/unit-events.js`,
  heard by `services/system-audit.js`; quiet during boot but for a failure,
  and during a server switch, which has its own row), proxy bypass on and off,
  DNSSEC timestamps enforced after a late clock sync or left lenient, the
  stack boot falls back to, an interrupted switch, a scheduled backup or its
  failure, a scheduled blocklist or GeoIP refresh that changed something,
  stale addresses retired (one row per sweep; each address's history is in
  `ip_events`), and pruning.
- A version change is recorded at the first boot of the new version
  (`services/version-audit.js`): it compares `last_running_version` and reads
  the updater's `events.jsonl` for how. An update the UI started names the
  person; a rollback that restored the pre-update database is still caught.
- Not recorded: previews, probes and tests, reloads, health checks, one
  user's display preferences, starting TOTP enrolment (enabling it is).
  `tests/unit/services/audit-coverage.test.js` fails on a write route that
  neither records nor says why.

Rows are kept `audit_log_retention_days` (90).

### Filtering pause and hosts with filtering off

Before either filtering check (the blocklist before forwarding, GeoIP on the
answer), the DNS proxy asks `filteringBypass(clientIp)` in `dns-proxy/server.js`.
Filtering is skipped for every client while `filtering_paused_until` is in the
future, and for one client whose address is in the exempt set. Bypassed
queries log as `allowed`.

- The pause is a stored deadline (`PUT /api/blocklists/pause`, 5, 15, 30 or 60
  minutes from `utils/filtering-pause.js`, 0 resumes). It needs no timer to
  end, and a restart mid-pause keeps it.
- A host is exempt through `filtering_exemptions`, which
  `models/filtering-exemption.js` alone writes. A host is keyed by its device's
  MAC when the address has one (stored, seen by a scan, or on an active lease)
  and by its address otherwise, so a DHCP client keeps the exemption on a new
  lease. The table stands apart from `ip_addresses`, so it outlives that row.
- The proxy holds the exempt addresses in memory (`exemptAddressSet`) and
  rebuilds the set when an exemption or the blocklist settings change, after
  each lease sync, and every minute. The Addresses, DNS and DHCP reads show
  the same answer as `filtering_enabled`, through `enrichIpViewRows`.

### Resolution Map feed

Each filtering decision the proxy makes (a permitted answer, a GeoIP block, a
blocklist block) is recorded once in `utils/resolution-feed.js`, a ring buffer
of the last 2,000 events held in memory and never stored. The Analytics map
polls it (`GET /api/analytics/resolution-map?since=`) with a sequence cursor.
It is separate from the `getAndReset*` counters on purpose: those belong to the
per-minute aggregator, and a second reader would steal its counts.

- An event's place comes from the GeoIP lookup the policy already does.
  `evaluateResolvedPolicy` names a `destination` (country plus city point) for
  every verdict, so it looks answers up even when filtering is paused or off
  for the client; such answers are still never blocked.
- City points come from `server/assets/geo-cities.bin`, built from DB-IP City
  Lite by `scripts/build-geo-cities.js` at release build time and never
  committed. `utils/geo-cities.js` owns its coarsening (cells of about 100 km,
  one place per IPv4 /22 and IPv6 /40 block), its format and its lookup. The
  point is found on a GeoIP cache miss and kept in `geoCache` beside the
  country, so a hit costs nothing extra; a cell naming a different country than
  the country database is ignored. Without the file, answers land at their
  country's middle (`client/src/utils/country-geo.js`, generated by
  `scripts/gen-country-geo.js`).

## Guardrails

Use these before committing:

```bash
npm run check:db-ownership
npm test
```

For refactor planning:

```bash
npm run check:db-ownership:report
```

The ownership checker is intentionally table-by-table. Do not hide every SQL
statement just to satisfy an abstraction. The goal is clear ownership of writes
and predictable domain behavior.

## Deferred Cleanup

These are valuable but not required before the core ownership model is stable:

- Add route import-boundary linting so migrated routes cannot import write DB
  primitives.
- Move read-heavy dashboard and analytics queries into explicit read models.
- Continue reducing direct `getDb()` exposure from routes as services mature.
- Tighten settings upserts to avoid `INSERT OR REPLACE` where metadata matters.
- Add a machine-readable table-to-owner map consumed by docs and CI.
- Review backup, restore, reset, and install scripts as explicit exceptions and
  keep their command/file safety tests focused.
