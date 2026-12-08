# CIDRella Release Notes

This file is the canonical source of truth for what shipped in each release. Each section starts with a fenced YAML metadata block consumed by the build-time release-manifest generator (introduced in v0.4.12), followed by human prose. Newest releases first.

The `min_from` field in the YAML block declares the lowest version that may upgrade *directly* to this release. An empty value (`min_from: ""`) means any prior version may jump straight to this release.

---

## v0.7.1 — 2026-12-08

```yaml
min_from: "0.6.4"
breaking: false
security: false
```

Routine updates to the Node runtime and the packages CIDRella ships. Nothing else changes.

### Known issues

- The known issues listed for 0.7.0 all still apply.

### Changed

- **Node 26.14.0.** The Node that CIDRella ships, in the release tarball and the Docker image,
  moves from 26.13.1 to 26.14.0. It is a routine release, not a security one.
- **Bundled packages refreshed.** The web interface moves to Vite 8.4.2, Vue 3.5.47, Vue
  Router 5.6.1, axios 1.22.0 and Chart.js 4.6.3; the server to helmet 8.3.1, maxmind 5.1.1,
  ip-address 10.7.7 and negotiator 0.6.5.

### Developer notes

- The `rolldown` override in `client/package.json` and `server/package.json` moves from 1.2.6
  to 1.4.0, still an exact pin. Vite 8.4.2 needs rolldown ~1.4.0; with 1.2.6 the client build
  fails with "Missing field `optimizeModulePreloadRelativePaths`".
- Vite 8.4 puts Vue's runtime, Pinia, the API client and auth in the entry chunk (471 kB to
  693 kB; the total JavaScript is unchanged), so the build prints the 500 kB chunk warning.
- CI runs Node 24 and the release bundles Node 26, so CI does not test the shipped runtime.
  This release's server and client suites were run on Node 26.14.0 by hand.
- Development dependencies were updated to clear Dependabot's alerts in `cross-spawn`,
  `minimatch` and `glob` (lint and test tooling only; none of it ships). `@vue/test-utils`
  reaches `glob` and `editorconfig` through `js-beautify`, whose newest release still requires
  vulnerable versions, so `client/package.json` overrides them under `js-beautify` to `glob`
  ^14.0.9 and `editorconfig` ^4.0.3. Drop the override once `js-beautify` moves.

---

## v0.7.0 — 2026-12-08

```yaml
min_from: "0.6.4"
breaking: false
security: false
```

0.7.0 will let CIDRella run as more than one instance: a controller that owns the data, and
members that keep serving DNS and DHCP from a synced copy.

### Known issues

- A box that is already set up cannot become a member without a reinstall, unless it is a
  controller that was replaced. That includes a controller rolled back below 0.7.0: its members
  no longer know it. See docs/UPGRADE.md.
- After a member is promoted because the controller died, nobody serves DHCP if the old
  controller did. Move DHCP to an instance and use **Start without the old leases**.
- A member promoted because the controller died takes no backups until you switch them on: it
  was told not to when it joined. The Instances page says so. A planned handover carries the
  backup schedule over.
- An old controller that clients can still reach, but the other instances cannot, keeps
  taking changes and serving DHCP after a forced promotion until one of them reaches it.
- After DHCP moves to another instance, DHCPv6 clients rebind instead of renewing: the new
  server has its own DUID. DHCPv4 clients renew as usual.
- Anomaly detection scores the controller's own clients only; a member's clients are not scored.
- The Resolution Map shows the queries of the box you are looking at.
- Rolling back below 0.7.0 with `cidrella-rollback` leaves the DNS proxy's 0.7.0 unit, which
  the older proxy cannot run under: DNS falls back to the backend answering on port 53 itself.
  Put the older unit back with
  `cp /opt/cidrella/scripts/systemd/cidrella-dns-proxy.service /etc/systemd/system/ &&
  systemctl daemon-reload && systemctl restart cidrella-dns-proxy`. A failed update's own
  rollback does this for you.

### New

- **Members.** A new install can join an existing CIDRella instead of being set up on its own:
  choose **Join an existing CIDRella** during the first run and enter the other box's address
  and a join token from its **Settings > System > Instances** page. The box that was there first
  is the controller: it owns the data and every change is made there. A member keeps a copy that
  follows the controller within seconds, answers DNS from it, and keeps answering when the
  controller is away. A member shows only what is about that box: its interfaces and servers,
  the Instances page, its own Performance, Intelligence and Resolution Map, its updates and its
  DNS and DHCP logs, and its leases while it serves DHCP. Everything else is changed on the
  controller, which the member's header links to. You sign in to it with the controller's
  accounts. A member's Instances page shows what every instance's DNS and DHCP servers are doing,
  as the controller last told it.
- **Member logs on the controller.** **Settings > Maintenance > Logs** on the controller picks
  an instance and follows that member's DNS or DHCP log live.
- **A member is as sensitive as the controller.** It holds the whole copy, password hashes and
  two-factor secrets included, so that you can sign in to it while the controller is down.
- **Analytics from every instance.** A member sends the controller its query log and its
  performance figures, and the Dashboard, Performance and Intelligence pages on the controller
  gain an instance select once there is a member: All instances, or one. Counts are added up;
  latency percentiles, CPU and memory cannot be, so with All selected they are shown per instance
  and the summary names the highest. Clients a member hears are marked online on the controller
  with the time the member heard them.
- **DHCP on a member.** **Settings > System > Instances** shows which instance serves DHCP and
  offers **Move DHCP here** on the others. The leases are handed over, DHCP stops for a moment,
  and the member keeps serving while the controller is away. If the instance that had DHCP is
  gone for good, **Start without the old leases** starts the new one with the leases the
  controller last heard about. The new instance must be where the clients can reach it: the same
  segments, or the relays pointed at it. A member serves DHCP only on the interfaces switched on
  for DHCP in its own **Settings > General > Interfaces**, and DHCP cannot move to a member with
  none.
- **Changing the controller.** On the controller, **Make controller** beside a member hands the
  role over: changes are refused on both for the few seconds it takes, the member takes over,
  and the old controller restarts as its member. On a member, **Promote this instance** is for
  when the controller is gone for good: it asks you to type the instance's name and shows when
  it last synced, since changes made on the old controller after that are lost. The other
  members follow the new controller within about a minute. DHCP stays on the instance that
  serves it.
- **An old controller that comes back** stops taking changes when it hears of the new one, and
  says so on its Instances page and in the header. It keeps a copy of its database and a report
  of the changes the new controller never received, both of which you can keep, and offers
  **Rejoin as a member** with a join token from the new controller. If the instance that
  replaced it is gone, **Take the controller back** undoes the replacement. A promotion is
  refused while another instance answers as the controller.
- **A member that lost its controller** (the new one does not know it) can join again from its
  Instances page with a join token, without a reinstall.
- **Backups and restore belong to the controller.** A member takes none. A restore brings the
  data back and keeps the instances, which then each take a full copy. To replace a dead
  controller, promote a member; do not restore its backup onto a new box.
- **DHCP clients are given the instances.** Where a scope's DNS servers option names
  CIDRella, clients get the instance serving DHCP, the controller and the members, so they keep
  resolving when one is away. At most three per family: clients use only the first few, and the
  Instances page names any instance left out. Other resolvers you listed stay in the list, and a
  scope pointed elsewhere is untouched. IPv4 and IPv6 scopes both. A member the controller has
  not heard from for 90 seconds is left out until it calls again; clients pick up the change
  when they renew their lease.
- A single CIDRella is a controller with no members and looks as it did.

### Security

- **A controller steps down only for a takeover it can confirm.** Before, any member's sync
  credential could tell the controller another instance had taken over, and it stopped. Now it
  asks the instance named, and stays the controller unless that one answers as the controller
  at the newer epoch.
- **A member cannot take over a live controller by saying so.** A listed instance answers for
  itself, so a compromised member could confirm its own takeover, stop the controller and pull
  the other members after it. Now a running controller steps down only for the member it
  handed over to. Any other claim leaves it the controller, marked contested on the Instances
  page, until an admin there steps it down or removes the claimant. Members leave a controller
  that still answers only for the member it named, and follow anyone else only after it has
  been silent for 10 minutes, going back once it answers and contests nobody they followed.
- **A box joining a controller proves its sync identity.** A join token could be used to take
  over another member's place in the list. Now the joining box proves it holds its identity's
  key, and a join that would replace a listed instance is refused.
- **The updater no longer follows links in the data directory as root.** Its progress file,
  log, database snapshots and permission fixes now run as the `cidrella` user, so a link
  planted in `/var/lib/cidrella` could not be used to write or expose a system file. The
  update into 0.7.0 still starts under the old updater; the protection holds from the next
  update on.
- **The key the updater trusts is kept where only root can write it.** The record of the
  release signing key moved from `/var/lib/cidrella/.key-state.json`, in the service user's
  directory, to `/etc/cidrella/key-state.json`. Code running as `cidrella` could have replaced
  it with its own key, and the next update would have taken a release signed with it. The old
  file is removed without being read: no key rotation has been published, so nothing in it was
  needed.
- **The DNS proxy runs as an account of its own, `cidrella-dns`.** It parses packets from
  the network, and as `cidrella` a flaw there could have written the database, read the sync
  credential and other secrets, and reached the privileged helper. Now it reads the database
  and writes its own directory, `/var/lib/cidrella/dns-proxy`, and nothing else. The database
  files become 0640 (they were readable by every local account) with an ACL for the proxy; the
  `acl` package is installed for it. The PowerDNS query log lines are written by the web app.
- **PowerDNS, Kea and radvd run as accounts of their own.** They ran as `cidrella`, the group
  that may talk to the privileged helper, which can stop services and start an update; PowerDNS
  Recursor and Kea parse packets from the network. Now they run as `cidrella-pdns`,
  `cidrella-kea` and `cidrella-radvd`, and in Docker dnsmasq runs as `cidrella-dnsmasq`.
  Natively dnsmasq drops to the `dnsmasq` package's account rather than `nobody`. Each
  writes its own directory under `/var/lib/cidrella`, which the web app shares with it through
  its group. A daemon that is running restarts once, when the web app starts after the update.
  In Docker the web app has s6 reload and restart them, and the image no longer carries `sudo`.
- **Other local accounts can no longer read the data directory.** `/var/lib/cidrella` was
  0755, so any account on the host could read the update log, the event log and dnsmasq's
  configs and leases. It is 0750 now, and only the DNS proxy and dnsmasq's own user are let
  through, by an ACL, to what they use. On a native install each DNS and DHCP daemon sees its
  own directory and nothing else of it, and the DNS proxy no longer sees the daemons'
  directories or the logs. Nothing in it is readable by other accounts either: the web app
  and the updater write under umask 0027, files older releases left are cleared, and the
  DNS proxy and dnsmasq's user read the GeoIP database and dnsmasq's files through ACLs. On a
  filesystem without ACLs the directory keeps its mode.
- **DHCP clients are given only a member's own DNS address.** A member reports the addresses
  it answers DNS on, and DHCP clients are given them. Now the controller keeps one only when it
  is in a network CIDRella manages or is the member's own address, and a member can change its
  list once a minute at most.
- **A member's audit rows say only what the controller can check.** A user's name is kept only
  for the user the row names, a backdated row is dated no earlier than the member's joining,
  and a member can add a limited number of rows an hour. The audit log names the member beside
  every row it sent.
- **A password change ends the user's sessions on every instance.** Before, it ended them on
  the controller only. And a two-factor code used on one instance is refused on the others
  while the controller can be reached.
- Lower-severity fixes: requests between instances are rate limited, and a member asking for
  a full copy of the data over and over is refused; a failed join says the same thing however
  it failed; a log stream ticket is the user it was issued to and their permission is checked
  again; a line a member sends cannot add fields to the controller's log stream; the dnsmasq
  log permission fix no longer follows a link in place of its directory.

### Changed

- **The DHCP scope API refuses what it would never serve.** A scope on a network that is not
  allocated is refused (`subnet_not_allocated`): it was stored and never reached the DHCP
  server. `dns_servers` on an IPv4 scope is refused too: IPv4 DNS servers are option 6 in the
  scope's options, and the field is the DHCPv6 one. Configuring a network now always renders
  DHCP. The UI never sent either.
- **A lease sync writes only what changed.** A DHCP lease keeps its row from one sync to the
  next, and a lease the server lists unchanged is not rewritten. Nothing looks different in the
  DHCP tables.
- **`cidrella-rollback` can take you back below 0.7.0.** An update normally keeps the running
  release's rollback, but one from before 0.7.0 cannot undo the daemons' new accounts, and on the
  PowerDNS + Kea stack the release it restored came up in Safe Mode. Updating from such a
  release now installs 0.7.0's rollback, which puts the old daemon units back; the old one stays
  as `cidrella-rollback.prev`. Rolling back into 0.7.0 again works too: Kea gets back a run
  directory it can write to.
- **`cidrella-rollback` reports success only when the restored release answers healthy.** It
  used to count an active service as success, Safe Mode included. It now waits up to a minute
  for `/api/health`, then watches the serving stack's DNS and DHCP daemons for 15 seconds, and
  fails, naming the daemon, if one is failing or being restarted.

### Developer notes

- Groundwork for instances (ADR 006, `docs/REDUNDANCY-PLAN.md` phase 0): every table and
  settings key has a data class in `server/src/sync/registry.js`; what a daemon or the proxy
  observes goes through `facts()` in `server/src/sync/facts.js`; a DHCP apply no longer writes
  DNS records itself, the name sync listens for it; boot work that changes the data of record
  is grouped in `repairEstateAtBoot` and `startControllerJobs`.
- The change log (phase 1, migration 095): `sync_log` records the newest change to every row of
  the data of record through triggers generated at boot (`server/src/sync/log.js`), and
  `exportChanges` and `applyChanges` in `server/src/sync/changes.js` make a copy of it, as a
  delta or a snapshot. A restore, a rolled-back update and a migration each start a new
  dataset. `INSERT OR REPLACE` into a table of the data of record is refused by
  `check-db-ownership`.
- Member mode (phase 2, migration 096): `sync_instances`, a sync identity certificate served by
  SNI on the web port, pairing by join token, `/api/sync/*` for instances and `/api/instances`
  for admins, `startMemberSync`, the member write gate and guard triggers. `GET /api/features`
  carries `instance`, and the permission projection carries `read_only`.

## v0.6.4 — 2026-11-16

```yaml
min_from: "0.6.3"
breaking: false
security: false
```

The web app gives up the rights the privileged helper took over in 0.6.3, and backup files can be
named from a template.

### New

- **Backup file names from a template.** Settings, Maintenance, Backup & Restore has a File
  name field built from `{{hostname}}`, `{{version}}`, `{{schema}}`, `{{stack}}`,
  `{{trigger}}` (manual or scheduled), `{{date}}` and `{{time}}`, with a preview of the next
  name. The default keeps today's names. A template without both the date and the time gets a
  counter, `-00` to `-FF`. Backups are recognized by the manifest inside them rather than by
  their names, so a renamed archive in the backups folder is still listed.

### Security

- **The web app can no longer send raw network packets or control daemons.** 0.6.3 moved
  ARP and ping probes, daemon control, update starts and NTP into the privileged helper, but
  left the web app its old rights, unused, so a rollback to an earlier release kept working.
  They are gone now: `cidrella.service` no longer has `CAP_NET_RAW`, and the polkit rule
  grants the `cidrella` account nothing. The sign-in page and the API run with the right to
  bind ports under 1024 and no other.
- **Node 26.13.1.** The Node that CIDRella ships, in the release tarball and the Docker image,
  moves from 26.13.0 to 26.13.1, which Node published as a security release. The packages
  bundled with it are refreshed too.

### Fixed

- **The generated TLS certificate renews itself.** It lasts a year and was left to run out, so
  browsers went from "not trusted" to "expired" on day 366. It is now replaced 30 days before it
  ends, at start and once a day, and served without a restart. A certificate you uploaded is
  never replaced; the log warns when it is within 30 days of ending. Reset certificate now names
  the host in the new certificate straight away, where it used to take a restart.
- **The update screen offers Install again after updates from the command line.** It kept
  showing the last update made from the screen itself (for some installs, the one to 0.6.0)
  and hid Install while it did, because `cidrella-update` does not replace that record. A
  completed update to a version other than the one running is now treated as history.
- **The DHCP table pages only the rows it shows.** With Show available switched off, a page
  held a few leased or reserved rows under a count of every address in the pool, and a search
  for a free address read "Showing 0 of 1". The server now leaves those rows out before it pages
  and counts. The DNS table no longer hides the records of an available address.
- **A server outside the stack is stopped after an update too.** At every start CIDRella stops
  the DNS and DHCP servers its stack does not use. On the first start after an update the
  privileged helper was restarting at that moment, and the stop was lost until the next start.
  It is now asked again as soon as the helper answers.
- **A new backup file is readable by its owner alone.** It was written readable by everyone
  (inside a folder only CIDRella can open) until the next update tightened it. It holds the TLS
  key and the password hashes, so it now gets its final permissions as it is written.

### Upgrading

Requires 0.6.3: update to 0.6.3 first from anything older. No database migrations. The update
replaces `cidrella.service` and the polkit rule; `cidrella-rollback` returns to 0.6.3, which
uses the helper for all of this. Docker images already ran this way from 0.6.3.

## v0.6.3 — 2026-11-11

```yaml
min_from: "0.4.17"
breaking: false
security: false
```

DNS no longer stops while the web app is busy or restarting. The DNS proxy and the encrypted
forwarder run as a service of their own, so an update, a web app restart, a backup or a slow
page keeps answering names. IPv6 networks are treated as an inventory of what is known, with
hosts grouped into devices, next-free suggestions and prefix planning for both families.

### New

- **The DNS proxy runs as its own service.** `cidrella-dns-proxy` (the `dns-proxy` service in
  Docker) carries the proxy and the encrypted forwarder, and keeps answering while the web app
  restarts, updates or stalls. An update restarts it only when its own code changed. If it
  stops answering or its process dies, CIDRella restarts it, and after three failed restarts
  hands port 53 to the DNS backend (bypass) as before. With the proxy down, recursion goes to
  the plain upstreams in plaintext mode; with DNS over TLS or HTTPS it fails rather than leave
  unencrypted.
- **Hosts.** A network's Addresses view has a Hosts / Addresses switch. Hosts groups addresses
  into devices by MAC and DUID (MACs read from EUI-64 addresses and DUID-LL included), and is
  the default on IPv6. A host opens to its addresses, temporary ones folded, and names its
  addresses in the other family. The address details panel has a Host section linking the
  device's other addresses, IPv4 and IPv6.
- **Suggest an address.** Next free and Random sit beside the address field in the
  reservation, DHCP reservation and DNS A/AAAA dialogs, and a network's actions have "Reserve
  next free address". Both families.
- **Allocate next free prefix.** A subdivided container says how much of it is allocated, and
  "Allocate next free prefix…" (in the create menu and the container's own menu) finds the
  lowest free /N and carves or configures it.
- **DHCPv6 pool use.** An IPv6 network with a DHCPv6 pool shows how full the pool is (the
  explorer meter, utilization, "X of Y in use"), and the IPv6 Known tile breaks its count down
  by address type.
- **A privileged helper does the work that needs privileges.** `cidrella-helper` (the `helper`
  service in Docker) is now the one process that sends ARP and ping probes, starts, stops and
  reloads the DNS and DHCP daemons, starts an update and turns NTP on, from a fixed list and
  under an account of its own. The web app, which serves the sign-in page and every API route,
  asks it instead of doing these itself, so a flaw in a page can no longer send raw packets or
  control daemons. In Docker the web app has already lost both. On a native install it keeps
  them, unused, for one more release so a rollback still works.

### Changed

- **A scan fails while the privileged helper is down** ("the privileged helper is not
  answering") instead of recording every address as unanswered, and the deep health check fails
  with it.
- **A host that goes offline keeps its name, MAC and DNS record for a day, not an hour.** A
  laptop that slept longer than its lease plus an hour was forgotten at every wake and learned
  again: its name stopped resolving while it slept, and its history filled with retirements.
  Dynamic and rogue addresses, and SLAAC addresses past their lifetime, now retire after 24
  hours offline.
- **IPv6 networks list only what is known.** Show available is gone there, and the count reads
  "N known addresses". Large IPv6 networks page and count in the database instead of loading
  every address.
- **Search finds addresses by their expanded IPv6 spelling and by CIDR,** in both families, in
  the address table and the network search.
- **The subnet calculator pages large splits from the server** instead of building every child.

### Fixed

- **An update no longer stops PowerDNS and Kea while it checks the new release.** On the
  PowerDNS + Kea stack, the update's preflight check stopped both, taking DNS down for about 15 s
  and DHCP for about 12 s (measured on a production appliance), and an update that then failed
  could have left them stopped. The check now leaves every service on the host alone.
- **Sites behind a CNAME to a wildcard resolve on PowerDNS with DNSSEC on.** `www.nasa.gov` and
  names like it answered SERVFAIL on every query, though their signatures are valid. PowerDNS
  Recursor rejects that answer from a forwarder, so it now gets the chain one step at a time.
- **An update no longer stops at "polkit daemon is not running" after a reboot.** It checked for
  polkit in a way that failed whenever polkit had not been started since boot, and then refused.
- **DNSSEC failures are counted for every client.** A client that asks without EDNS, as many
  appliances and older tools do, had its DNSSEC failures logged as "other", so the DNSSEC
  failures series on Performance stayed empty while they happened.
- **The Process panel on Performance shows the DNS proxy.** Since the proxy became its own
  service the panel showed the web app's CPU and memory beside the proxy's latency.
- **A rollback no longer leaves anomaly detection stopped.** `cidrella-rollback` and an update's
  automatic rollback start it again; it used to stay down, with no error, until the next reboot
  or update. An update installs the rollback tool of the release it replaces, so
  `cidrella-rollback` has this from the update after 0.6.3.
- **DNS keeps answering while a backup runs.** A backup stopped every DNS answer until it
  finished (13 s measured on a production appliance).
- **Opening the blocklist stats no longer stops DNS for up to 3 s.** The domain count is
  counted when the blocklist changes, and the page shows "Counting…" until the first count is
  in.
- **Restarting, reloading or stopping a DNS or DHCP daemon no longer holds up DNS answers,**
  and neither do the health and metrics status reads, while systemctl runs.
- **A second backup, or a restore, started while one runs is refused** with a message instead
  of racing it.
- **The carve row's network and prefix inputs no longer overflow the divide dialog.**
- **The subnet calculator gives exact sizes for large IPv6 networks.** A /64 read "more than
  2^53" addresses; it now reads 2^64, and its usable count is given in full.
- **A probe that cannot run says why.** Probing one or more addresses answered an empty result
  (or "Probe completed but no result recorded") when its scan failed, and left the failed scan in
  the network's scan history. It now answers with the reason and leaves no scan behind.
- **A DNS or DHCP change made while a daemon could not be reloaded is loaded later.** When the
  reload reached the daemon neither through the privileged helper nor by signal, the change sat
  on disk until some later change reloaded it: a removed reservation kept being served. The
  daemon is now marked for a restart, which happens when the helper answers again, or at the
  next boot.
- **A lease's Expires column shows when it expires.** The Addresses, DNS and DHCP tables showed
  "Just now" for every active lease, because an expiry is in the future and the column counted
  back from it. It now shows the date and time the lease ends, as the classic tables do.
- **dnsmasq no longer logs "chmod: ... Operation not permitted" every time it starts.** Its unit
  set the log file's mode without the right to change a file another account owns; that step now
  runs with full privileges, so a log file that was readable by everyone is made 0640 again.
- **Installing or updating no longer leaves the polkit rule unloaded for a moment.** polkit
  reloads as soon as the rule file changes, and read it while the install or update was still
  writing it ("Error loading script"), so a daemon start or reload asked for right then was
  refused. The new rule is now swapped in whole, and an unchanged rule is not rewritten.

### Upgrading

Upgrades directly from 0.4.17 or later. 0.6.2 shipped only as pre-releases, so an update from
0.6.1 also runs its migrations, 090 and 091 (see v0.6.2 below). Three more run on every
upgrade: 092 replaces the per-network address index with one that pages a network's addresses
in order, 093 drops `dhcp_scopes.gateway`, and 094 deletes the retired `offline_metadata_retention_days` setting,
which nothing has read since addresses began retiring after a fixed hour. The gateway column was
never served: a scope hands out its network's gateway, and what clients get does not change. The
scope API no longer returns `gateway` and refuses a request that sets one (400); set the gateway
on the network.

The update installs and starts `cidrella-dns-proxy.service`. The first update to 0.6.3 has the
same short DNS gap as any update before it; later updates leave the proxy running unless its
code changed. Rolling back to 0.6.1 or 0.6.2 with `cidrella-rollback` works: the new proxy exits
within a second of the old code being in place, and the old release runs its proxy itself.

The update also creates the `cidrella-helper` account, installs a new polkit rule granting it
daemon control, and installs and starts `cidrella-helper.service` before the web app. A rollback
to 0.6.1 or 0.6.2 works the same way: the helper exits once its code is gone, and the old
release runs its probes and daemon control itself with the rights `cidrella.service` and the
polkit rule still give it.
The next release removes those rights from the web app and requires 0.6.3 or later to upgrade.

Docker: the image adds a `cidrella-helper` user (UID and GID 65531). Only it may run `arping`
and `ping`, and the `cidrella` sudoers rule for `arping` is gone.

## v0.6.2 — 2026-10-26

```yaml
min_from: "0.4.17"
breaking: false
security: true
```

Bug fix release, with one security fix. The rogue DHCP probe sees Kea servers, the DNS proxy
comes back from bypass on its own, a client whose lease ran out no longer shows as a rogue, and
the DHCP lease time and defaults are set in one place. Four DHCP options that could never be
saved now can be.

### Security

- **A request path ending in many slashes no longer stalls DNS.** Before sign-in, every request
  path had its trailing slashes trimmed by a pattern that slows down sharply on a long run of
  them: one path of 16,000 slashes, well inside Node's header limit, held the event loop for
  146 ms, and the DNS proxy shares that loop. Anyone who could reach the web port could do it
  without an account. The trim is linear now. Found by the first SonarQube Cloud scan, which
  also led to new lint checks for slow regexes, dropped promises and plain-HTTP redirects.

### Fixed

- **The rogue DHCP probe finds Kea servers.** The IPv4 probe sent its DISCOVER to the subnet's
  broadcast address (10.0.3.255, say). Kea takes a DHCPv4 packet only when it is sent to
  255.255.255.255 or to Kea's own address, so a rogue Kea server went unseen: one served a LAN
  for four days while the probe reported nothing. dnsmasq answers either form. The probe now
  sends to 255.255.255.255 from each interface, as a client does, and finds both.
- **DNS proxy bypass ends on its own.** When the health monitor moved the DNS backend onto the
  LAN port because the proxy had failed, nothing moved it back: filtering, GeoIP blocking and
  the query log stayed off until the setting was deleted by hand, and a restart kept the
  bypass. The monitor now retries the proxy while bypassed (after 5 minutes, doubling to an
  hour) and ends the bypass when the proxy binds, with an audit row. A restart tries the proxy
  first.
- **A client whose lease ran out is no longer shown as a rogue.** When a lease expired, the
  address lost its owner but could keep its online flag for up to two scan intervals, and an
  online address with no owner is a rogue. The address now goes offline when its lease ends,
  unless the host was heard from after that. A host that keeps using the address answers the
  next scan and is flagged then. An expired lease that dnsmasq or Kea still lists no longer
  counts as activity or as a new lease in the address history.
- **CIDRella no longer flags its own addresses as rogue.** The scanner probes every address
  on the networks CIDRella is attached to, including its own, and its own always answer. An
  address of the appliance with nothing allocated to it was shown as a rogue device.
  Scans, Neighbor Discovery and DNS queries now never make one of its interface addresses a
  rogue, in either family, and the next scan clears a flag already set.
- **Backups no longer carry the database's free space or the blocklist feeds.** A backup copied
  the database file as it was, with every free page in it: SQLite keeps the space a blocklist
  refresh once used, so 140 MB of data was a 322 MB file, and each of seven backups carried it. A backup now
  writes a compact copy and leaves out the blocklist feeds' domains, the largest table, which
  are downloads. Each category's settings are kept, and after a restore the first refresh
  fetches every enabled feed again.
- **Switching server stacks removes the old stack's logs.** After a switch, the stack that
  stopped serving left its logs behind, and since logrotate rotates on size, a log nothing wrote
  any more was never rotated or compressed again: 127 MB of dnsmasq logs on one install. The
  switch now deletes them, and boot removes any an earlier switch left. Kea's legal log is kept
  for the audit retention either way.
- **The DNS proxy answers a query it cannot read.** A malformed query was dropped, so the
  client waited out its timeout and tried again, and the log line did not say who sent it. The
  proxy now answers FORMERR and logs the client's address and the start of the message.
- **Under Kea, lease names no longer end in a dot.** Kea stores a client's name as a fully
  qualified one, `laptop.` when no suffix is configured, and CIDRella read that trailing dot as
  "at the root of DNS": the address showed `laptop.`, and a dynamic lease's DNS record would
  have been made outside its zone. The dot is dropped when the lease is read.
- **The lease time can be changed from Bulk Change, and new scopes use its default.** Ticking
  Lease Time (51) in Bulk Change changed only the defaults table, never a scope, and a new scope
  ignored the Lease Time default and took a hidden setting instead. Both now use the Lease Time
  default, and the scope dialog has a Lease time field.
- **Classless Static Route (121), Static Route (33), Policy Filter (21) and Path MTU Plateau
  Table (25) can be saved.** Each value is a comma-separated list, and these options refused a
  comma, so none of them could be set or served by either DHCP server.
- **dnsmasq sends the DHCP options it does not know at the right size.** For an option outside
  its own table, dnsmasq guesses the type from the value, so Path MTU Aging Timeout (24) went
  out as two bytes instead of four, and a text option whose value looked like a number or an
  address went out as one (a value such as `1.2` was a configuration error). CIDRella now tells
  dnsmasq the width of each number and keeps text as text. Options entered in dnsmasq's own
  syntax (hex bytes, route pairs) are unchanged.
- **A scan that fails while starting is marked failed.** It used to stay pending, which blocked
  every later scan of that network, including after a restart.
- **Toasts appear once.** Six pages showed every message twice.
- **The address history shows a cleared value as cleared.** A hostname that was removed read as
  if the old name had been set.
- **Docker installs rotate their DNS logs.** In the container, `dnsmasq.log` and `pdns.log`
  grew until they were cleared by hand. They now rotate at 50 MB and keep seven copies, as on a
  native install.
- **PowerDNS Recursor no longer logs about 31 warnings at every start and zone change.** It
  stopped adding its built-in private reverse zones, which CIDRella already serves.
- **The Resolution Map's location can be set from the keyboard.** While setting the location,
  the arrow keys move a marker (Shift for larger steps) and Enter sets it; on the globe the
  arrow keys turn it. The anomaly triage rows are announced as buttons again.

### Changed

- **DHCP defaults are copied when a scope is created and not followed after.** Use default is
  gone, and so is the Used by column. An existing scope changes through its dialog or Bulk
  Change. On upgrade every option that followed a default becomes the scope's own copy of the
  value it was serving, so nothing served changes. Through the API, a scope option sent with
  `use_default` writes nothing.
- **The lease time is the first row of every option list.** For DHCPv4 it is option 51, shipped
  as 3600 seconds and always added to new scopes. DHCPv6 has no lease-time option, so it gets an
  Address lifetime row: the lifetimes of a stateful lease, or the prefix lifetimes advertised
  for SLAAC and stateless networks. A new DHCPv6 scope starts from that default rather than a
  fixed 86400 seconds.
- **The Dashboard draws DHCPv4 and DHCPv6 traffic on separate charts.** Kea's counts for the two
  are no longer added together. History from before the upgrade appears on the DHCPv4 chart.
- **Add DHCP scope opens on the network you are viewing,** with its pool suggested, instead of
  on a network picker.
- **Under PowerDNS, the reverse zone for unique local IPv6 addresses (`d.f.ip6.arpa`) follows
  CIDRella's site-local rule.** Recursor used to answer it locally every time. It is now answered
  locally only while every upstream DNS server is a public address, and forwarded to a private
  resolver otherwise, as under dnsmasq.

### Upgrading

Upgrades directly from 0.4.17 or later. Two database migrations run on upgrade: 090 adds the
per-family DHCP traffic columns and 091 turns options that followed a default into the scope's
own values.

## v0.6.1 — 2026-10-23

```yaml
min_from: "0.4.17"
breaking: false
security: true
```

Bug fix release. Lapsed DHCP lease records get released, returning clients get their name
back instead of an incremented name, and under Kea they get their last address back too. All
three showed up with Kea DHCP.

### Fixed

- **A lapsed lease's DNS name no longer outlives it.** When a lease lapsed while its host was
  still online, the address lost its DHCP name but the A record and PTR the lease made stayed
  in DNS for good. They now go when the lease lapses. Records already left behind this way,
  including ones whose address has no row, are removed by the stale-address sweep after the
  upgrade.
- **A returning client gets its own name back.** A client that came back on a new address
  found its old, lapsed record holding its name and took the next suffix. Under Kea, which
  hands a returning client the next free address, one laptop collected `name` and `name-00`
  through `name-13` in two weeks. A DHCPv4 client now takes back its name and the old record
  is removed. A returning DHCPv6 client still takes a suffix: its address keeps no MAC to
  match it by (ADR 005).
- **Under Kea a returning client gets its last address back.** Kea kept a lapsed lease for
  an hour, then gave a client that came back later the next free address, so a laptop that
  slept for hours at a time moved one address up the pool each time it woke, and its history,
  liveness and anomaly identity split across every address it passed through. Kea now keeps a
  lapsed or released lease for a week and gives it back to the same client, DHCPv4 and DHCPv6
  alike, as dnsmasq usually does. A held address is not reserved: when a pool has nothing
  else free, Kea gives it to a new client. This takes effect for leases that lapse after the
  upgrade.
- **An IPv6 network can no longer overlap the IPv4-mapped range** (`::ffff:0:0/96`). Its
  addresses read as IPv4, so `::fffe:0:0/95` split into `0.0.0.0/0`. Creating one is now
  refused, in the form and the API. Nobody allocates there (it sits in reserved `::/8`).

### Changed

- **Node.js 24.22.1, a security update.** Node's October 21, 2026 security release fixes four
  high-severity issues, among them an out-of-bounds write in the Brotli decoder that permits
  remote code execution (CVE-2026-111497) and two TLS certificate hostname check bypasses
  (CVE-2026-105483, CVE-2026-106069). The bundled runtime (native installs) and the Docker
  image's base are both 24.22.1 now; the Docker image was on 24.21.0.

  **Versions before 0.6.1 are exposed to the Brotli flaw without signing in.** The API
  decodes a request body sent with `Content-Encoding: br` before it checks who is asking, so
  anyone who can reach the web port can hand the vulnerable decoder a crafted stream. Upgrade
  from 0.6.0 or earlier to 0.6.1. On a native install, also update the system Brotli library
  (`apt update && apt upgrade`; on Debian 13 the fixed `libbrotli1` is `1.1.0-2+deb13u1`):
  CIDRella does not use it, but PowerDNS and curl link it.
- A GitHub release page now opens with that version's section of these notes.

## v0.6.0 — 2026-10-18

```yaml
min_from: "0.4.17"
breaking: false
security: false
```

The PowerDNS + Kea stack, selectable. dnsmasq stays the default; an upgrade
changes nothing until someone switches.

0.6.0 is the first release since 0.5.0. It also carries everything from the
0.5.1 and 0.5.2 release candidates, whose notes follow this section: the
DNS/DHCP backend layer (0.5.1) and the Kea adapter (0.5.2). This section
covers what came after them, from the 0.5.3 candidates.

### New

- **CIDRella is licensed under Apache-2.0.** The release carries `LICENSE`
  and a `NOTICE` file, which also credits the DB-IP geolocation data. Until
  now the repository had no license.
- **Choose the servers: dnsmasq, or PowerDNS + Kea.** Settings > General >
  Servers shows which stack answers DNS and DHCP, whether each is
  installed, and what a switch adds and loses. Switch moves every role at
  once, with the leases (IPv4 and IPv6, the DHCPv6 server DUID kept, so
  clients keep their addresses). DNS and DHCP stop for a few seconds while
  the servers change over; every zone must answer on the new stack before
  the switch commits (any lease it does not show is reported), and if it does not come
  up the old one takes over again. The setup wizard offers the same choice
  and switches before it writes the interfaces. `/api/backend-stack` is the
  API (admin only, audited).
- **Router Advertisements on the PowerDNS + Kea stack come from radvd**,
  with the flags, lifetimes and DNS options dnsmasq sends. It runs only
  while a DHCPv6 scope has something to advertise. Native installs and
  updates install Debian's `radvd`, mask its own unit and add
  `cidrella-radvd` (off); the Docker image carries Alpine's.
- **A PowerDNS backend for DNS.** CIDRella's zones go to PowerDNS
  Authoritative through its HTTP API, and PowerDNS Recursor takes dnsmasq's
  place behind the DNS proxy: local zones to Authoritative, everything else
  to CIDRella's forwarder, so encrypted upstreams, the blocklist and query
  logging work as they do now. Records keep their own TTLs, and zones answer
  SOA and NS. An edit answers at once: Recursor's cache under a changed zone
  is wiped. DNSSEC validation works as with dnsmasq, lenient on signature
  times until the clock is synchronized. Authoritative's database is
  rebuilt from CIDRella's and is not part of a backup.
- **PowerDNS answers what dnsmasq answered without being told.** A reverse
  lookup for an address an A or AAAA record names inside a CIDRella network
  gets that name, in the CIDRella reverse zone covering it, or in a zone
  PowerDNS keeps for the network (private space) or for that one address
  (public space, so the rest still resolves upstream). A stored PTR wins.
  The reserved names (`localhost`, `invalid`, the private reverse zones and
  the like) answer locally, and `home.arpa`, `internal` and `local` too
  while every upstream is public. A zone set to forward unknown names
  upstream works: on NXDOMAIN the DNS proxy asks the forwarder.
- **PowerDNS ships with CIDRella.** A native install or update adds
  PowerDNS's repository (Authoritative 5.0 and Recursor 5.3, the signing
  key checked by fingerprint), installs `pdns-server`,
  `pdns-backend-sqlite3` and `pdns-recursor`, masks their own units so they
  never take port 53, and adds `cidrella-pdns-auth` and
  `cidrella-pdns-recursor`, which stay off. If the install fails, the update
  goes on and dnsmasq keeps serving. The Docker image carries Alpine's
  PowerDNS (Authoritative 5.0, Recursor 5.4), down until switched to.
- **Settings > Logs has a tab per role**, named for the server filling it.
  Kea's DHCP audit log cannot be cleared from there.
- **Settings > Logs > DNS on PowerDNS** shows a line per query (the client,
  the answer and how long it took, or why it was blocked) and PowerDNS's own
  messages, from `pdns.log`, rotated like dnsmasq's log. A PowerDNS that was
  already running keeps writing its messages to the journal until CIDRella
  next restarts it; query lines appear at once.
- The header and Analytics chips name each server (PowerDNS, Kea, radvd),
  and radvd shows Idle rather than Stopped when it has nothing to
  advertise.
- **The audit log says who, how, from where and what changed.** Each entry
  names the person (kept after the account is deleted) or the system and
  what acted, whether it came from a sign-in, an API token or an update run
  from a shell, and the client address. An edit shows each changed field as
  old → new, and a save that changes nothing adds no entry; secrets show as
  changed, never their values. Settings > Logs > Audit Log has Who and
  Source IP columns and a filter by origin.
- **More is recorded**: a database reset, clearing a log, a backup or the IP
  lifecycle report downloaded, anomaly settings, dismissing or deleting an
  anomaly, deleting a scan, a manual blocklist or GeoIP refresh, a lease
  sync, a per-address scan setting. So is what CIDRella does on its own: a
  DNS or DHCP server restarted, stopped or failing to start, the DNS proxy
  falling back to bypass and recovering, the server stack boot fell back to,
  a scheduled backup (or its failure), scheduled list updates that changed
  something, stale addresses retired, and an update or rollback, recorded at
  the next start even when it ran from a shell.

### Fixed

- A DHCP Reservation now takes effect when an earlier lease holds its address for another
  client. The server will not hand out a leased address, so a reservation whose MAC (or DUID)
  changed kept handing its new client a pool address for as long as the old client's lease
  lasted, and a lease carried over by a switch from dnsmasq lasted forever (dnsmasq gives
  every reserved host an infinite lease). The lease sync now releases such a lease, and runs
  after every DHCP change. A switch to PowerDNS + Kea also gives an infinite lease the
  scope's lease time instead of carrying it over as infinite.
- On PowerDNS + Kea, the DHCP lease table now follows renewals. CIDRella synced only when an
  address was handed out or reclaimed, so a lease that was renewed showed as expired.
- An expired lease no longer stays in the DHCP lease table for good. One the server no
  longer holds is kept for an hour, so its name outlives it while the host is away, and then
  removed. Some had stayed indefinitely.
- On PowerDNS + Kea, switching DHCP off now stops it. Kea ignored the switch and kept serving
  every scope on the DHCP interfaces, so a box with DHCP off could still hand out addresses on
  the LAN. Kea now listens on no interface while DHCP is off, as dnsmasq does.
- Switching DNS off now stops DNS on either stack. The DNS proxy ignored the switch and kept
  answering on the LAN, which on PowerDNS + Kea meant DNS carried on as if it were on. The
  proxy now does not listen while DNS is off, and its health check no longer reads that as a
  failure and turns on bypass.
- A DNS or DHCP server switched off in CIDRella now shows as Off, in grey, in the header and
  on the Analytics status rails, as does the DNS proxy while DNS is off. They showed as
  running, or the proxy as stopped in red. radvd with nothing to advertise is grey in the
  header too.
- The anomaly triage map uses its whole width. Calm devices were squeezed into a strip just
  left of center, because one scale served both sides of the flag line and calm scores never
  go far above it; each side now has its own.
- The triage map's "flagged in 24 hours" count, which sets dot size and rings, counted every
  flagged window from the day before, whatever its time: the sidecar's timestamps compared as
  text against SQLite's. The 7-day event list had the same edge. Both now compare times.
- On the triage map, blue fill now means only a flagged, low severity window. A device calm
  now but flagged in the last 24 hours has a grey dot with a blue outline, and a device with
  no window in the last day is faded, with the window's age in its tooltip.
- The triage queue says its number is the last flagged score, which can differ from where the
  device sits on the map (its newest window).
- On PowerDNS + Kea, a DNS query sent without Recursion Desired was refused, even for a name
  CIDRella serves: PowerDNS Recursor refuses any such query, where dnsmasq answered it. Home
  Assistant's hourly reverse lookup of every address on a network sends them, which showed as
  a spike of refused answers on the hour in Analytics > Performance. The DNS proxy now asks the
  backend with Recursion Desired set, on either stack, and returns the client's own flag.
- On PowerDNS + Kea, Kea's DHCPv6 server no longer answers on a network without DHCPv6. It
  listened on every DHCP interface, with no DHCPv6 network or none on that link, and answered
  each request with "no addresses available". A client that takes that answer as an offer
  asks again at once, without end: one on a LAN without DHCPv6 sent about 8,000 requests an
  hour. Kea now listens only on the links its DHCPv6 networks are on, and DHCPv4 on no
  interface when there are no DHCPv4 scopes, as dnsmasq did.
- A change to the DHCP DNS Servers default now survives a restart. At every start CIDRella
  wrote the default back to its own address plus 9.9.9.9, so removing the fallback resolver
  (in Settings or with Bulk Change) lasted only until the next restart or update, and clients
  could then get an outside resolver's "no such name" for a local one. Now only CIDRella's
  own entry moves, when the server's address changes; the rest of the list is left as set.
- DHCP no longer hands out 9.9.9.9 beside CIDRella's address. A new install's DNS Servers
  default, a new scope, and Bulk Change with DNS left blank now give CIDRella's address alone.
  Most clients ask either server, not the second only as a backup, so the outside one answered
  without filtering and without local names. An existing default or scope that still lists
  9.9.9.9 keeps it until someone removes it.
- The three charts in each row of Analytics > Performance are the same height. A chart with a
  one-line legend, such as Upstream latency, left its panel shorter than the others.
- Settings > Filtering > Categories shows its last rows. The table took the height of the
  whole section, not what was left under the settings above it, so the bottom of the list sat
  under the panel's edge.
- The Networks workspace no longer shows "Appliance configuration needs attention" after every
  DNS or DHCP change. It read the apply status while the change was still being applied, a
  fraction of a second, and never looked again. It now waits for the apply to finish and
  warns only on a failure or an apply still unfinished after 15 seconds.
- CIDRella no longer sends HSTS. Its certificate is self-signed until you upload one, and HSTS on a
  self-signed host turned the browser's certificate warning into one you cannot click past,
  so the appliance could only be reached by IP address. It now sends `max-age=0`. A browser
  that already holds an entry from an earlier release drops it only on a visit with a trusted
  certificate; otherwise clear it by hand (`chrome://net-internals/#hsts` in Chrome or Brave,
  "Forget About This Site" in Firefox).
- Docker: dnsmasq now runs as the `cidrella` account. It used to drop to its
  default user, so every reload and stop signal from CIDRella was refused and
  a configuration change never reached the running dnsmasq until the
  container restarted.
- Settings > Logs: each log and the audit table scroll inside their own box,
  and the page stays where it is.
- On PowerDNS the dashboard and Analytics counted no DNS queries; they now
  count every query, in bypass mode too, where PowerDNS logs them itself.
- On a stack where DHCP has its own server, an interface change now reaches
  it (and radvd) as well as the DNS server.
- The encrypted forwarder now truncates a UDP answer larger than the buffer
  the asker offered (TC set, so it asks again over TCP). It used to send the
  whole answer, and PowerDNS Recursor drops one that size: every DNSKEY over
  1232 bytes failed, so with DNSSEC on every outside name answered SERVFAIL
  on the PowerDNS + Kea stack.
- After a reboot the DNS proxy now listens on an IPv6 address that was not
  usable yet when CIDRella started (still in Duplicate Address Detection).
  It used to log `EADDRNOTAVAIL` and never try again, so IPv6 clients got no
  DNS until CIDRella restarted. It now binds again, for about a minute.
- A reverse lookup for an address in 100.64.0.0/10 (carrier-grade NAT
  space) now answers NXDOMAIN, on either stack. With DNSSEC on it answered
  SERVFAIL: Quad9 and Cloudflare make up those answers with no DNSSEC proof,
  as they do for the private ranges CIDRella already answered itself. Like
  `home.arpa`, the range stays forwarded while an upstream is a private
  address, since an ISP's own resolver may serve it. An address CIDRella has
  a record for is answered with its name, as before.

### Upgrade notes

- Audit entries are kept 90 days instead of 7; an install still on 7 moves
  to 90. Existing entries keep their user and get the new action names
  (`vlan_created` rather than `create`).

- The DHCP-only switch of the 0.5.2 candidates (Kea answering DHCP beside dnsmasq's DNS,
  and `/api/dhcp/server`) is gone. An install left on it comes back on
  dnsmasq for both at boot, with Kea's leases carried over; switch to
  PowerDNS + Kea from Settings > General > Servers to run Kea again.
- `cidrella-dnsmasq.service` gains a start condition: it does not start
  while `/var/lib/cidrella/runtime/dnsmasq.disabled` exists, which the
  switch to PowerDNS + Kea writes. The update installs the new unit file
  and never restarts dnsmasq.
- Rolling back to a release without the stack switch while PowerDNS + Kea
  serves is refused; `cidrella-rollback --force` stops PowerDNS, Kea and
  radvd and starts dnsmasq first, and the leases Kea holds are lost. Switch
  back to dnsmasq in Settings first to keep them.

### Known issues

These work with dnsmasq and not yet with PowerDNS + Kea:

- A reverse lookup for an address outside every CIDRella network (dnsmasq
  answers it from its hosts file).
- Names only dnsmasq knows: SLAAC hosts (`ra-names`) and bare DHCP
  hostnames.
- A record named outside its zone (an absolute name ending in a dot) is
  not served.
- A name under a zone that forwards unknown names upstream is not retried
  in bypass mode, and the retried answer is not DNSSEC-validated.
- Not yet verified on hardware: a client's Renew and Rebind across a
  switch in each direction.

---

## v0.5.2 — 2026-10-07 [pre-release]

```yaml
min_from: "0.4.17"
breaking: false
security: false
```

Kea as a second DHCP backend, on a backend contract that describes what each
backend can do. A development line: 0.5.2 and 0.5.3 get release candidates
only, and ship together as 0.6.0, where a host runs either dnsmasq or the
PowerDNS + Kea stack (0.5.3). Until that stack lands, Kea is not offered.

### Added

- **Choose the DHCP server** (not shown yet: the panel returns in 0.5.3 as
  the stack choice, and `/api/dhcp/server` stays for testing). Settings >
  DHCP > Server shows which server
  hands out addresses, what switching to the other would add or lose, and
  switches with the leases: every IPv4 and IPv6 lease moves, under the same
  DHCPv6 server identity, so clients keep their addresses and renew as
  usual. DHCP stops for a few seconds during the move and the DNS server
  restarts once. If the new server does not start, the old one takes DHCP
  back; a switch a crash interrupts is undone at the next boot. Admins only,
  and audited. dnsmasq keeps DNS and the IPv6 Router Advertisements either
  way.
- **Kea ships with CIDRella.** A native install or update adds ISC's Kea 3.0
  repository (its signing key checked by fingerprint), installs
  `isc-kea-dhcp4`, `isc-kea-dhcp6` and `isc-kea-hooks`, masks ISC's own Kea
  units so they never take ports 67 and 547, and adds the `cidrella`
  account to group `_kea`. Kea stays off until you switch to it; CIDRella
  then runs it as `cidrella-kea@dhcp4` and `cidrella-kea@dhcp6`. Updates
  never restart it, the same rule as dnsmasq. Nothing switches to it while
  it is hidden. If the install fails, the
  update goes on and dnsmasq keeps serving. The Docker image carries
  Alpine's Kea 3.0 and its hooks, down until switched to.
- **Kea's audit log follows the audit log retention.** Kea's legal log
  (one file a day) is pruned with the audit log, by the same setting.
- A setting naming Kea on a host without it (a backup restored from another
  host) falls back to dnsmasq at boot and says so in the log.

### Changed

- **Backend features.** `server/src/backends/features.js` lists every
  feature CIDRella offers, or may offer, that depends on which DNS or DHCP
  backend fills a role (60 of them, from the feature survey of 2026-10-07).
  Each backend says which it supports, and `GET /api/features` reports them
  with the reason a feature is off. A write that needs a feature the active
  backend lacks gets 409 `BACKEND_FEATURE_UNSUPPORTED`. With dnsmasq nothing
  that works today changes.
- **Health and metrics.** `backends.<role>.features` carries the same
  support per role. The 0.5.1 `capabilities` keys stay one more release,
  derived from it. The `services.dnsmasq` field of `/api/health/system` and
  the top-level `dnsmasq` field of `/api/metrics/services`, deprecated in
  0.5.1, are gone: read `backends`.
- **Lease times** are read by one parser shared by the server and the
  client (`utils/lease-time.js`); the stored text ("12h", "3600") is
  unchanged.

- **Backups carry Kea's leases and server identity** (`kea/`), but not its
  control password, logs, sockets or rendered config: a restore keeps the
  host's password, and the next boot renders the config and restarts DNS
  and DHCP on what was restored.
- **Docker:** port 547/udp is listed with the others in the image.

### Fixed

- **The Docker image did not build.** Alpine's `arping` package now
  conflicts with `iputils`, and the client build stage lacked the server
  helpers the client shares. The image uses iputils' arping, and CI now
  builds the image on every push.
- **Docker: the scanner's ARP probe never ran.** arping runs as the
  unprivileged `cidrella` account and had no capability to open its raw
  socket, so every probe fell back to ICMP. The arping binary now carries
  `CAP_NET_RAW`, which compose already grants.

- **DHCPv6 Captive Portal (option 103) broke dnsmasq's config.** dnsmasq has
  no name for option 103, so the line it was written as
  (`option6:captive-portal`) failed its config check. It is written by number.
- **The update preflight could restart DNS and DHCP.** The probe update.sh
  runs before switching slots rendered config into its own directory, then
  restarted the host's dnsmasq if it was down. It now starts nothing. This
  takes effect from the update after 0.5.2: the first update into it still
  runs the old script.

### Developer notes

- The DHCP option catalog no longer carries `dnsmasqName`; the dnsmasq
  adapter spells options itself (`backends/dnsmasq/option-names.js`).
- `releaseLease` takes a `BackendLease` and may return a promise;
  `retireStaleDynamicAddresses` is async.
- Where several leases name one address, the reserved client's is read
  first by its DHCP Reservation as well as by dnsmasq's `infinite` expiry
  (`reservedLeaseFirstSql`), so a backend that reports real expiries ranks
  the same way.
- **The Kea adapter** (`server/src/backends/kea/`) renders `kea-dhcp4.conf`
  and `kea-dhcp6.conf` from the same scope model dnsmasq renders from
  (`backends/shared/dhcp-scope-model.js`), reads and releases leases through
  Kea's control API, and feeds fingerprinting from Kea's legal log. It passes
  the backend contract, and every catalog option of both families passes
  Kea 3.0's own config check.
- **Selecting the DHCP backend.** `backends/index.js` chooses the DHCP
  backend from the `dhcp_backend` setting (`selectDhcpBackend`, read at boot
  by `selectDhcpBackendAtBoot`); DNS and RA stay with dnsmasq. The setting is
  not editable through `/api/settings`: only the switch
  (`services/dhcp-backend-switch.js`, `GET`/`POST /api/dhcp/server`) writes
  it. `onBackendChanged` rebinds the lease watcher, the fingerprint watcher
  and the metrics log tails when the role moves, and `holdLeaseSync` keeps
  the lease sync still during a switch.
- While Kea serves DHCP, dnsmasq renders only its DHCPv6 scope files, for the
  Router Advertisements, plus `dhcp-ignore=tag:!nosuchtag` so it answers no
  request (it binds UDP 547 beside Kea whenever an RA carries the M or O
  flag). The RA role gained `applyRouterAdvertisements`, and `importLeases`
  replaces a backend's leases and takes the server DUID.
- The log readers follow a backend's log onto a new file
  (`createLogFollower` in `utils/log-reader.js`), and the DHCP message counts
  come from the DHCP backend's own counters where it keeps them
  (`dhcpCounters`), from its log otherwise.
- dnsmasq and Kea share their service control
  (`backends/shared/unit-control.js`). Its `enableFile` keeps a daemon s6
  supervises down until it is wanted: Kea's s6 run script waits for it.
- A backend may prune its own audit log (`pruneLogs(days)`), called from the
  daily audit log prune for every backend (`allBackends()`).
- The integration harness gains `kea-switch`: install a candidate, switch to
  Kea and back through the API.

---

## v0.5.1 — 2026-10-09 [pre-release]

```yaml
min_from: "0.4.17"
breaking: false
security: false
```

Groundwork for moving DHCP to Kea and DNS to PowerDNS. Every dnsmasq call now
goes through one backend layer, with dnsmasq as its only adapter. A golden
test snapshots every generated file and command for every apply path; the
refactor left them byte for byte the same, and the fixes below are the only
changes to what dnsmasq is given. It also signs people out after
inactivity, and filtering can be paused or turned off for one host. Schema
runs to 88 (migration 082, record names, 087, sessions, and 088, hosts with
filtering off, all below).

**Everyone signs in once after this update.** Sign-ins now have a session on
the server, and a sign-in from before the update has none.

### New

- **Sign out after inactivity.** Settings > Access > Sessions sets how long a
  sign-in survives without anyone using it: never, 15, 30 or 60 minutes. The
  default is 60. Clicking, typing or scrolling in any CIDRella tab counts;
  a dashboard refreshing on its own does not. A minute before the limit a
  dialog counts down with **Stay signed in**. Every session also still ends
  24 hours after sign-in, whatever the setting, and five minutes before that
  a dialog offers to sign in again so nothing is lost. The sign-in page says
  why the last session ended.
- **Sessions are recorded** (schema 87): who signed in, from which address
  and browser, when they were last active, and how the session ended. Each
  end is also in the audit log as `session_ended`. Ended sessions are kept as
  long as the audit log keeps its rows. An administrator can list them with
  `GET /api/auth/sessions` (`?live=1`, `?user_id=`); a screen comes later.
- **Pause filtering.** Settings > Filtering has a **Disable filtering** choice:
  5, 15 or 30 minutes, or an hour. Blocklists and GeoIP stop for every client
  at once and start again by themselves when the time is up, even across a
  restart. The page counts down and offers **Resume now**. Each pause and
  resume is in the audit log.
- **Turn filtering off for one host** (schema 88). The Addresses, DNS and DHCP
  tables have a **Filtering** column (off by default; add it from the column
  menu) with a toggle per address. Off stays off until someone turns it back
  on. It follows the device: a host with a known MAC is kept by its MAC, so a
  DHCP client stays unfiltered when its lease moves it to a new address, and
  every row of that device changes together. A host with no MAC is kept by its
  address. Both need `dns:write`, the permission the Filtering page already
  uses. Each change is in the address's history and the audit log.
- **Resolution Map.** A new Analytics section draws every answer the resolver
  gives as a flight from this CIDRella to where GeoIP puts it, live. A GeoIP
  block flies red and bursts where it lands, and a blocklist block flashes a
  shield over home; a panel counts the last minute and lists the top destinations and the
  latest names. It switches between a flat map and a globe you can turn.
  Answers land at their city, to about 100 km, from DB-IP's free City Lite
  data, which ships with the release and is refreshed when the release build
  takes routine updates. An admin sets this CIDRella's location by clicking
  the map (**Set location**); until then flights leave from the middle of the
  browser's country. It needs GeoIP on. Nothing is stored: the map shows the
  server's last 2,000 decisions.
- **DB-IP is credited** on the GeoIP page and the Resolution Map, as its free
  databases' license (CC BY 4.0) asks.

### Changed

- **The address grid outlines every address in a Network Range with the range type's color**, whatever the address's status. Before, an assigned, reserved or DHCP address in a range showed only its status color and the range was invisible. The status keeps the fill and the range keeps the outline, in both grid densities.
- **The Divide dialog says why it stops at 256 networks.** One divide makes at most 256, so the change and its preview stay reviewable. When that cap, not the network's size, stops the slider, a line under it says so and points to dividing one of the new networks again.
- **Signing out ends only that browser's session.** It used to end every
  session the account had, and the user menu's Sign out never told the server
  at all, so the token stayed valid until it expired. A password change now
  keeps the session it was made in and ends the account's others; an
  administrator's password reset, a role change and deleting a user end all
  of that account's sessions, as does a restore for every account.

- **DNS/DHCP backend layer.** `server/src/backends/` holds a registry
  (`index.js`), the contract every adapter keeps (`contract.js`) and the
  dnsmasq adapter (`backends/dnsmasq/`, the code that used to live in
  `utils/dnsmasq.js`, `utils/dhcp.js` and the lease and log helpers). Apply
  operations are desired state: each reads the database and reports whether
  the daemon changed and what it took to apply. Adapters never write the
  database. The after-commit hooks, boot, the Interfaces save, the DNS proxy
  bypass, lease sync and release, the DHCPv6 probe, the clock-sync signal
  and the four log readers all go through it.
- **Health reports backends by role.** `/api/health/system` and
  `/api/metrics/services` add `backends`: for DNS, DHCP and Router
  Advertisements, the daemon's name, whether it is running, whether a restart
  is pending, and what it can do. The header chips, the Analytics status rail
  and Needs attention read it, one chip or row per daemon. With dnsmasq the
  screen looks the same.
- Boot validates the listen and resolver changes as one `dnsmasq --test`.

### Deprecated

- `services.dnsmasq` on `/api/health/system` and the top-level `dnsmasq` on
  `/api/metrics/services`. Read `backends` instead; both go in 0.6.0.
- `dnsmasqName` in `GET /api/dhcp/options`. It moves into the dnsmasq adapter
  with the Kea release.

### Fixed

- **Turning GeoIP off stops country blocking at once.** Before, answers in
  blocked countries were still refused until the service restarted. A database
  refresh while GeoIP is off also no longer turns blocking back on.

- **Saving your preferences no longer signs you out.** Changing the time
  format bumped the account's update time, which invalidated the token the
  change was made with on its next request.

- **SRV records answer under their zone.** An SRV record `_sip._tcp` in
  `example.lan` was written as `srv-host=_sip._tcp,...`, so dnsmasq answered
  `_sip._tcp` and a client asking for `_sip._tcp.example.lan` got nothing. It
  is now qualified with its zone, and the DNS tables show the full name too.
  Boot renders the zones once, so existing SRV records are corrected on the
  upgrade without an edit (an unchanged install writes nothing and signals
  nothing). DNSMASQ-04.
- **The dnsmasq health check means CIDRella's dnsmasq.** It asked `pidof
  dnsmasq`, which also finds the dnsmasq that libvirt, LXD or NetworkManager
  run, so a stopped `cidrella-dnsmasq` could show as running in the header,
  the Analytics rail and Needs attention. It now asks systemd about the
  `cidrella-dnsmasq` unit, the same check the restart decision already used,
  and falls back to `pidof` only where there is no systemctl (Docker).
  DNSMASQ-05.
- **A reboot with DNSSEC on no longer restarts dnsmasq for nothing.** The
  interface and DNSSEC blocks in `dnsmasq.conf` swapped places on every
  write, so each boot, and each Interfaces save that changed nothing,
  validated the conf and restarted dnsmasq, dropping its cache. The interface
  block now sits above the DNSSEC block, where both writers leave it. The
  first boot after the upgrade may restart once if the last write before it
  was an Interfaces save. DNSMASQ-03.
- **One rule for dotted record names.** A record named `nas.home.lan` in
  zone `example.lan` was served as `nas.home.lan`, while the CNAME target
  check read it as `nas.home.lan.example.lan`, so a CNAME could point at a
  name nothing answered. Names now follow the zone-file rule: a name ending
  in `.` is absolute, every other name is relative to its zone (`www.sub`
  is `www.sub.example.lan`). Migration 082 adds the dot to existing dotted
  names outside their zone, so every record keeps serving the name it
  served, and the Pi-hole import marks out-of-zone names the same way. A
  full name is now shown without its trailing dot. DNS-NAME-01.
- **Stopping CIDRella is no longer logged as a failure.** The launcher exits
  with 143 after a SIGTERM, the shell convention, and systemd counted that as
  a failed exit, so every stop, restart and update showed `Failed with result
  'exit-code'` in the journal and in `systemctl status`. The unit now lists 143
  as a clean exit. Restarts behave as before.

### Developer notes

- Only `server/src/backends/**` may import an adapter. ESLint refuses static
  imports and `scripts/check-backend-imports.js` (part of `npm run lint`)
  refuses `import()` calls and test `vi.mock` paths.
- `tests/contract/backend-contract.js` runs one contract against the dnsmasq
  adapter and an in-memory fake (`tests/helpers/fake-backends.js`). Caller
  tests stub `services/backend-apply.js` with `stubBackendApply`.
- `utils/after-commit.js` takes its hook handlers from `registerHookHandlers`
  at boot instead of importing them. That removed the last server import
  cycle; the CI madge baseline is now 0.
- A DNS role op, `servedTtl(record)`, reports the TTL the backend answers a
  record with; record reads carry it as `served_ttl` (the 60 second
  `local-ttl` fix itself shipped in 0.5.0).
- Neutral helpers moved out of the dnsmasq code: `utils/reverse-zones.js`,
  `utils/config-value-validation.js` (was `utils/dnsmasq-escape.js`),
  `listenableAddresses` in `utils/interface-config.js`, and
  `syncServerDnsDefault` in `models/dhcp-option.js`.
- `docs/DNSMASQ-COUPLING.md` maps the seams and what is left before Kea,
  including the stored lease-time syntax (DNSMASQ-07).

---

## v0.5.0 — 2026-10-08

```yaml
min_from: "0.4.17"
breaking: true
security: false
```

### Breaking changes

The workspace UI is now the interface. `/networks` and `/system` render the
new views; the previous ones stay reachable at `/networks-classic` and
`/system-classic` from the "Classic interface" links in the header user menu.
The Interface preference that switched between them is gone. The preview
routes from the 0.4.x era (`/networks-preview`, `/system-preview`,
`/anomalies-preview`) redirect to the new paths and keep their query and hash,
so bookmarks still land. `/dns`, `/dhcp`, `/blocklists`, `/geoip` and
`/range-types` redirect into the matching Settings area. The classic views
will be removed in a later release.

Schema runs to 73. Migrations 070 through 073 rebuild `subnets`,
`dns_records`, the DHCP tables and the rogue tables so every row carries an
address family. Anything that reads these tables directly must expect:

- `subnets.broadcast_address` and `subnets.total_addresses` are nullable (an
  IPv6 /64 holds more addresses than an INTEGER represents) and
  `last_address` carries the top of the prefix for both families.
- `dhcp_reservations` and `dhcp_leases` make the MAC optional and add `duid`
  and `iaid`. The DHCP option tables include the address family in their
  unique keys, since DHCPv4 and DHCPv6 option codes are separate namespaces.
- `dhcp_authorized_servers.server_ip` is nullable. A trusted server may be
  named by IP of either family, MAC or DUID, with at least one required.
- `rogue_dhcp_events` gains `kind` (`dhcp4`, `dhcp6`, `ra`), the address
  family, the server DUID and the advertised prefixes, and the dedup key
  includes `kind`.

Backups taken on 0.5.0 carry `schema_version: 73` and are refused by the
0.4.x restore. Rolling back through the slot swap restores the pre-update
database snapshot, so changes made on 0.5.0 do not carry back.

The client toolkit moved from PrimeVue 4.5.5 (archived upstream on
2026-06-28) to OpenVue 1.0.0, an API-compatible continuation of the same
line. No page, theme or stylesheet changed as a result; the swap was audited
file by file and every theme verified against the values captured under
PrimeVue.

Every enabled DNS zone now answers the names under it itself. A name that
exists only in the domain's public DNS, such as an apex address or MX records
hosted elsewhere, stops resolving for LAN clients until it is added to the
zone in CIDRella, or the zone's "Look up names this zone doesn't have
upstream" switch is turned on. Migration 083 adds that switch, off for every
zone.

`min_from` stays at 0.4.17: installs on 0.4.17, 0.4.18 or any 0.4.18
pre-release upgrade directly. The 0.4.18 lifecycle reconciliation still runs
first on a 0.4.17 host.

### New

- **Dashboard is a health board.** Analytics > Dashboard now answers one
  question, is the network healthy right now. A status rail (services,
  forwarders, detector, and the inventory counts as links), a Needs attention
  list of every open condition with a link to where it is acted on (rogue
  DHCP servers, rogue hosts, anomalous devices, scope conflicts, DHCP review,
  reconciliation, a stopped service, and a note when the rogue probe cannot
  run so silence is not read as safety), resolution figures with sparklines
  (p95 latency, cache hit rate, timeouts), DNS traffic as answered against
  blocked with the top clients and domains, DHCP traffic as client requests
  against server replies, and the address plan as one bar. The range selector
  drives the traffic and resolution panels only. Each source loads on its own,
  so one failing endpoint marks its panel unavailable instead of blanking the
  page. The old doughnuts and inventory tiles are gone.
- **Performance reads like the Dashboard.** Analytics > Performance has the
  same head, service rail and panels. Seven figures with sparklines lead
  (queries per minute, p95 latency, cache hit rate, timeouts, peak pending,
  process CPU and memory), then Latency, Queries and Cache charts side by
  side and the process charts under their figures. The Dashboard's
  resolution figures and these are the same numbers from one helper. A range
  with no queries says so instead of drawing a zero line, p95 leads instead
  of the average, sub-10 ms latencies keep one decimal, process CPU reads as
  a share of one core the way top does (it was divided by the host's cores,
  which on a 16-core box turned 30% into 1.9%), and the memory gauge that
  measured the process against total system RAM is gone. The DNS Requests
  chart (a copy of the Dashboard's DNS traffic plus DHCP) and the dual-axis
  Process Resources chart (the memory and CPU charts drawn a third time) are
  gone.
- **Intelligence shows the permitted side.** Analytics > Intelligence is
  "DNS filtering": a rail that says whether the blocklist, GeoIP and DNSSEC
  are on (and how many categories, countries), a Verdicts panel with the
  allowed count, block rate and the two block counts over one stacked bar,
  and an allowed-against-blocked line over the range from the same query log
  the counts come from. Then ranked lists: Permitted domains and clients
  (new endpoints `/api/analytics/allowed/top-domains` and `top-clients`;
  the old top lists counted blocked queries too), Blocked by list (domains,
  categories, hosts, and the host-and-domain pairs), Blocked by GeoIP
  (countries, new, plus domains and hosts), and Answered without DNSSEC
  last. A filter that is off says so with a link to its setting instead of
  an empty chart. The doughnuts are gone: a top-10 reads as a bar per row,
  and a category split of 16,698 ads to 29 malware is unreadable as slices.
  Chart legends are buttons: clicking one hides that series, so the blocked
  line can be read on its own axis without the allowed line dwarfing it.
- The per-minute DHCP counter is split into client messages (DISCOVER,
  REQUEST, RELEASE, INFORM, DECLINE) and server messages (OFFER, ACK, NAK),
  migration 079. The old combined column stays as their sum.
- The DHCP view tags each lease and reservation "in pool" or "outside pool"
  beside its assignment. A reservation outside the pool is plain
  information; a dynamic lease outside every pool is flagged, since dnsmasq
  only hands out pool addresses.
- Each contributing factor in the Evidence drawer now shows what the
  device's peers typically do beside its own observed and baseline values,
  with a one-line reading: "Above its peers too" for a device that stands
  out from the network, or "In line with what peers do" when the whole
  network moved together, which is what a CDN change looks like. The
  sidecar computes the fleet median from the per-device medians it already
  keeps at training time, so nothing new is stored per window.
- **Anomaly triage.** Analytics > Anomalies is now a triage page: a queue of
  flagged devices and a map of every monitored device, plotted by how far its
  latest window sits from its own baseline against how much the traffic is
  shaped like an attack. Hovering either side highlights the other. Opening a
  device slides in an Evidence drawer with the behavior timeline, score
  history, contributing signals, why the latest window was flagged, the DNS
  queries behind that window, and where the device sits among its peers.
  Each contributing factor also lists the names that back it, ranked by the
  factor's own measure: the random-looking names for the entropy signal, the
  longest for the length signal, the NXDOMAIN or blocked ones for those rates,
  the never-seen-before ones for the new-domain ratio. A plain top-by-count
  list never shows a DGA hour of once-each names; this does.
  Picking another device while the drawer is open swaps its content in place;
  a click anywhere else closes it. The previous panel stays reachable as
  Anomalies under the user menu's classic links, and the old
  `/anomalies-workspace` address lands on the new page.
- **Threat shape.** The sidecar now scores every window it scores for the
  model on five attack-shaped signals (domain entropy, NXDOMAIN rate, longest
  name, subdomain depth, blocked share) and stores the 0..1 result beside the
  model score as `threat_score` (migration 077). A device the model has
  learned to accept, say one that has tunneled every night since a firmware
  update, still lands high on this axis. Windows scored before the upgrade
  have no value and draw as hollow dots until the next scoring cycle.
- **A first-run setup.** The first sign-in on a fresh install now opens a
  five-step wizard: set the admin password, optionally add a second factor,
  choose the deployment (DNS & DHCP, DNS only, or DHCP only) and the interfaces
  it applies to, bring in a Pi-hole's records and static leases or restore a
  CIDRella backup, then review and start. Nothing but the password and the
  second factor is applied before the last step, each step keeps its own marker
  so an interrupted setup resumes, and the workspace's empty state offers to
  create the first network afterwards. The old account wizard, dead since
  v0.4.0, and its pre-auth `POST /api/setup` are gone; `/api/setup/state`
  behind auth holds the step markers, and the login and `/api/auth/me` payloads
  carry `setup_required`. Upgraded installs are marked done by migration 074.
- **Two-factor sign-in.** Any account can add a time-based one-time password
  (TOTP, the standard authenticator-app kind) and receives ten one-time backup
  codes when it does. Sign-in then takes the password first and the code
  second (`POST /api/auth/login` answers `totp_required` with a five-minute
  challenge, `POST /api/auth/login/totp` finishes it); a used backup code is
  spent, and a low count is mentioned after sign-in. Enrolment, fresh backup
  codes and turning it off live under Settings > Access > Two-factor, and the
  first-run wizard offers the same enrolment. The verification runs on node's
  own crypto; the client gained the `qrcode` package to draw the enrolment QR.
  Migration 075 adds the columns and the backup-code table.
- **The password rule is four settings.** A minimum length (`password_min_length`,
  0 for none), mixed case, a number and a symbol
  (`password_require_mixed_case`, `password_require_number`,
  `password_require_symbol`), each changed on its own from the first-run
  password step or Settings > Access > Password rule. The served policy tells
  every password form which parts apply. The maximum stays 1024.
- **DHCP is off on a fresh install** until the first-run deployment step
  applies a role that serves it. Installs already in use keep their setting
  (migration 076).
- **A restore keeps the restoring operator's two-factor enrolment.** The
  backup's users and passwords win, as before, but an authenticator enrolled
  minutes earlier no longer vanishes with them: it is parked in the restored
  data and applied to the same username at the first boot, unless that account
  already had two-factor on in the backup.
- **IPv6, off by default.** One switch, "IPv6 support" under Settings >
  General > Interfaces, turns it on. While it is off dnsmasq and the resolver
  bind IPv4 only, IPv6 DHCP scopes are left out of the generated config, the
  DHCPv6 and Router Advertisement detectors are skipped and reported as
  disabled, scheduled scans skip IPv6 networks, host IPv6 addresses are hidden
  from the Interfaces page, and creating an IPv6 network, an `ip6.arpa` zone,
  an AAAA record, an IPv6 forwarder or encrypted upstream, an IPv6 scope or
  reservation, or an IPv6 blocklist sinkhole answers 400 with "IPv6 support
  is disabled. Enable it under Settings > General > Interfaces." Existing IPv6
  rows stay readable, editable in their non-IPv6 fields, and deletable.
  Turning the switch on regenerates dnsmasq and rebinds the resolver, no
  restart of the appliance needed. `GET /api/features` reports the state to
  every signed-in user.
- **IPv6 networks.** Create, divide, carve, merge and template-name IPv6
  prefixes with the same dialogs as IPv4; prefix bounds run to 128 and the
  name template fills hextets. An IPv6 network is shown as a table of the
  addresses CIDRella knows about (there is no grid or utilization gauge, since
  a /64 cannot be enumerated), with an assigned count and the DHCPv6 mode in
  place of the pool tile. Discovery uses all-nodes multicast plus the kernel
  neighbor cache, never a sweep, and echoes every allocated address so quiet
  static hosts go offline correctly.
- **DNS over IPv6.** AAAA records in forward zones, `ip6.arpa` reverse zones
  with PTRs for allocated addresses, IPv6 forwarders and encrypted upstreams,
  and the DNS proxy listening on IPv6. Reverse zones of either spelling sort
  by the network they cover.
- **DHCPv6 per network.** Each IPv6 network picks a mode: `slaac` (Router
  Advertisement only), `stateless` (SLAAC plus DHCPv6 for options) or
  `stateful` (managed addresses from a pool). The SLAAC modes need a /64.
  Only `stateful` issues leases and accepts reservations, which bind a DUID
  (and optional IAID) instead of a MAC; the leases table and search know both
  identities, and the DUID and IAID columns are available in the column
  picker. Under the SLAAC modes an observed global address becomes a `slaac`
  claim that expires with the scope lease time.
- **DHCPv6 option defaults.** Settings > DHCP now has "Scopes & Leases IPv4"
  and "Scopes & Leases IPv6" tabs, one set of global defaults per family (the
  IPv6 tab shows while the IPv6 switch is on). The IPv6 catalog covers the
  `option6:` names dnsmasq accepts (DNS servers, domain search, NTP, SNTP,
  information refresh time, time zones, SIP, NIS, boot file URL, captive
  portal) plus custom codes. DNS servers and the search list are enabled by
  default and resolve to CIDRella's IPv6 address on the network and the
  network's domain, the same way the IPv4 defaults do. New IPv6 scopes inherit
  the enabled defaults, the scope editor shows the IPv6 catalog on an IPv6
  network, and every value reaches dnsmasq as an `option6:` line with
  bracketed addresses. Routers, prefixes and lifetimes are never options in
  DHCPv6; they come from Router Advertisements. Rapid Commit (14) is listed
  as always on: dnsmasq gives a stateful client that asks for it its address
  in one Reply and has no switch to turn that off, so it has no value to set.
- **Rogue DHCPv6 servers and rogue routers.** The rogue detector now sends a
  DHCPv6 SOLICIT and keys answers by server DUID, and reads Router
  Advertisement default routes from the kernel. The Rogue DHCP page labels
  each finding DHCPv4, DHCPv6 or Router, shows the DUID or the MAC and
  advertised prefixes, and the allowlist accepts an IP, MAC or DUID. RA
  detection needs `accept_ra` on the interface and is reported per interface
  as unsupported, never as clean, when it is off.
- **Anomaly detection** identifies IPv6 hosts and the blocklist sinkhole has
  its own IPv6 address field.
- **The networks workspace.** An explorer tree with folders (drag a network
  onto a folder to move it), a work surface of network, address, DNS and DHCP
  tables that filter and sort the whole set before paging so a hostname on
  page three is found, a details popover pinned to the resource rather than
  the row, row menus that carry the current context, keyboard-operable rows,
  bulk selection with run-aware actions, divide and merge from the selection
  bar with a reviewed plan, and one mutation-and-refresh contract so every
  edit shows up where it should. Configuration of a new network is previewed
  by the server (`POST /api/subnets/configuration-preview`) so the dialog
  shows what allocation will actually do.
- **The settings workspace.** `/system` hosts every settings editor in one
  shell with the open area and section carried in the URL. Banners are gone;
  text size lives in the header user menu. Analytics sections are likewise
  carried as `?view=` so links and Back work.
- **Anomaly triage view** at `/anomalies-workspace`, alongside the existing
  anomalies view on Analytics; the two are kept until real data decides the
  merge.
- **Role capabilities in the client.** Login and `/auth/me` carry the user's
  permissions, so the UI skips reads the user cannot make and hides write
  controls. The server still authorizes every call.
- **Workspace read API.** `/api/workspace/networks`, `/dns-records` and
  `/dhcp-addresses`; `GET /api/subnets/:id/ips/:ip` returns one canonical
  projection without creating a row; `GET /api/subnets/:id/summary` returns
  whole-network counts; `/subnets/:id/ips` accepts explicit filters and
  returns `filteredTotal`; `GET /api/dns/zones` and `GET /api/dhcp/scopes`
  accept folder, network and search filters; `GET /api/audit` accepts
  `entity_id`.
- **Install a local build.** `cidrella-update --tarball FILE` installs a
  signed release tarball from disk through the same verify, downgrade,
  `min_from` and preflight path as a GitHub release. The `.minisig` sits next
  to the tarball and the version comes from its `RELEASE.json`.
- **Plain-text update logs.** `update.log` no longer contains color codes or
  box-drawing characters, so it reads cleanly in vim, less, journalctl and
  the web UI. The installer warns when the host locale is not UTF-8.
- **A restore asks about DHCP.** The restore dialog now requires a choice:
  serve DHCP after the restart (this is the appliance the backup came from)
  or DNS only (this is a copy of another appliance, and a second DHCP server
  would fight the real one). The choice is written into the restored data
  before the swap, applied on the first boot, and can be changed later under
  Settings > General > Interfaces. The restored database also gains its own
  audit entry naming who restored, which backup, and the DHCP choice; before
  this the only record lived in the database the restore replaced.
  `POST /api/operations/restore` takes `?dhcp=enabled|disabled`; omitted
  keeps the backup's own setting.
- Bundled Node runtime is 24.21.0.
- **Selected addresses get the single-address actions.** Right-clicking one
  of several checked addresses, in the table or either grid, opens a menu for
  the whole selection: Create DHCP Scope (one unbroken run outside any scope,
  opened with that run as the pool), Reserve or Release, Set range type,
  the Liveness scan switch, Reset scan to Inherit, and Probe now (up to
  256 addresses). Right-clicking checked networks likewise offers Merge and
  Apply defaults. New endpoint `PUT /api/subnets/:id/ips/bulk-scan-enabled`
  takes `start_ip`, `end_ip` and `scan_enabled` (`true`, `false` or `null`);
  `POST /api/scans/probe` also takes `{ subnet_id, ips: [...] }` and answers
  `{ results: [...] }` from one targeted scan.
- **Create DNS entry for an address.** The address row menu and the address
  details panel offer Create DNS entry, which opens the record editor with an
  A (or AAAA) record for that address in the network's domain zone. It is
  available where DNS may claim the address (unassigned, an IP Reservation or
  the gateway, outside a DHCP pool) and needs `dns:write`. Elsewhere it is
  shown greyed out, with the reason as its tooltip.
- **Gateway position in the DHCP scope dialog and first-run setup.** The scope
  dialog shows its network's gateway as First IP, Last IP, None or Custom (an
  IPv4 scope; DHCPv6 has no router option). The gateway is the network's, so
  changing it updates the network, and with it the Gateway range, before the
  scope saves. The router option follows the new gateway unless the scope
  overrides it, and a new scope's untouched suggested pool is refilled around
  it. First-run setup asks where new networks put their gateway (first or
  last address) on the deployment step and sets New Network Defaults at Start,
  before a Pi-hole import creates its network.
- **Address history says more, and keeps it.** An address's Lifecycle tab
  now survives the address row: deallocating or deleting a network, or a
  reservation removed with its row, no longer erases what happened to its
  addresses, and the history follows an address into a new network. New
  events name what used to read as "Allocation changed": IP Reservation
  created and released (with the note), DHCP Reservation created and removed
  (with the MAC or DUID and hostname), held for a disabled DNS record and
  released, and Lease expired. A Network Range Type added to or taken off an
  address is recorded too, stored once per run of addresses so a /16 or an
  IPv6 /64 costs one row, and only for what changed. Each event names the
  user whose action caused it. Migration 080 rebuilds `ip_events` and adds
  `ip_range_events`; `GET /api/subnets/:id/ips/:ip/events` answers for an
  address with no row.
- Address tables offer a Last Scanned column, and the address panel shows
  it.
- **DHCP Bulk Change.** Settings, DHCP has a Bulk Change tab: the defaults
  editor beside a list of the family's scopes. It starts from your DHCPv4 (or,
  with IPv6 on, DHCPv6) defaults, can reset to the defaults CIDRella ships,
  and shows per scope which options would change, old and new. Each selected
  scope gets exactly the options ticked under Apply (typing a value into a
  blank row ticks it); a blank Subnet Mask,
  Router, Domain, Search List or DNS Servers is filled from that scope's
  network, as for a new scope. Lease time and pools stay as they are. A
  checkbox (on by default) saves the editor as your defaults too. A
  SLAAC-only scope sends no options and is listed but not selectable.
- **Analytics, Performance shows failed answers and each upstream.** A
  Failed answers panel gives the failure rate and counts DNSSEC and upstream
  failures and provider failovers. Charts show failures by cause, upstream
  timeouts, resent drops and refused connections, and each provider's p95
  latency; lists name the domains that failed and rank the upstreams. The
  cause comes from the Extended DNS Error (RFC 8914) dnsmasq puts in a
  SERVFAIL, so a DNSSEC failure, an unreachable upstream and the proxy timing
  out are told apart. The query log keeps the error code and cause per query.
  Migration 085 adds the counts to the minute rows and a `metrics_forwarder`
  table with one row a minute per provider address.
- **The Forwarders health chip probes the upstreams in use.** With encrypted
  forwarding on it used to test the plain DNS servers, which nothing queried.
  It now sends a real query to each provider address over DoT or DoH, all at
  once, and the tooltip gives each one's time or what went wrong.
- **A backup resolver, used on failure or in turn.** Settings > DNS >
  Upstream Forwarders takes a primary and a backup in every mode: a preset or
  a custom resolver, plaintext, DoT or DoH. "When there is a backup" picks On
  failure (every query goes to the primary, the backup answers only when it
  does not) or Load balance (queries take turns, each covering for the
  other). Load balance is the default, which is how two encrypted providers
  behaved before. An existing plaintext list stays as the primary.
- **Test performance.** A button beside the resolvers times every preset and
  any custom resolver for a minute over the mode's protocol, straight from
  CIDRella with no local cache: common names a resolver usually has cached,
  and random names under unsigned zones that it has to look up. The dialog
  lists each one's p50 and p95 for both, and its failures, and sets the one
  you pick as the primary or the backup. Nothing is saved until you save.

### Changed
- **Plaintext DNS goes through CIDRella's forwarder.** dnsmasq now forwards
  to the in-Node forwarder in every mode, not only with DoT or DoH, so On
  failure and Load balance mean the same thing for plaintext. Left to
  itself, dnsmasq sent 45 queries to one plain server for every one to the
  other. Plain forwarding now gets per-address counts in
  `metrics_forwarder` and shows on Performance like an encrypted provider.
  One trade-off: with the DNS proxy bypassed and the Node service fully
  down, plaintext forwarding stops too.
- **History no longer records every probe.** A scan that only confirms an
  address's state records nothing; Online and Offline mark a change, and Last
  Scanned says when it was last probed. Migration 080 drops the existing
  "Scanned" rows, which were most of the history table.

- **DHCPv6 defaults.** A new /64 scope now defaults to stateless DHCPv6:
  addresses still come from SLAAC (which Android needs; it has no DHCPv6
  addressing), and DHCPv6 adds NTP and the other options. SLAAC stays
  available, first among the alternatives. The configure API takes the same
  default when `dhcp_v6_mode` is left out.
- **IPv6 NTP default.** DHCPv6 option 56 now has a default, like option 42:
  four IPv6 servers from `2.pool.ntp.org`, the only pool name that answers
  with IPv6 addresses. New IPv6 scopes use it. Existing scopes keep what they
  served before the upgrade (see the next item), so to offer it on them, use
  Bulk Change. The release build refreshes both lists, so
  `scripts/refresh-ntp-defaults.js`
  now updates `DHCP6_DEFAULT_NTP_SERVERS` as well.
- **DHCP defaults are opt-in per scope.** A default option used to reach
  every scope that had no value of its own, ticked or not, so Bulk Change
  could not take one off a scope. Now a scope serves a default only when the
  option is set to Use default in the scope's options, and then it follows
  every later edit of the default. Settings > DHCP calls the checkbox column
  Add to new scopes (the defaults a new scope uses) and counts the scopes
  using each default. Bulk Change with "Also make these my defaults" sets the
  selected scopes to Use default; without it they get the values as their
  own. The upgrade keeps what every scope serves: migration 086 sets each
  scope to Use default for every default it was being served. It also
  repairs IPv6 scope options that a divide or merge had stored as IPv4.

- Checking rows no longer opens a bar above the table. The bar pushed the
  rows down as it appeared, so the row under the pointer moved and the
  selection looked wrong. A checked selection is acted on from its
  right-click menu, which already offered every action the bar had. The
  header checkbox now shows the selection (checked, or partly checked) and
  clears it when clicked. Merge (on checked networks) and Divide network
  stay in their menus when they cannot run, greyed out with the reason
  (only unallocated sibling networks merge, only an unallocated network
  divides), as the bar's Merge button used to.
- Liveness scan is one switch in the row menu instead of an Enable or a
  Disable entry. The switch shows the current state, on or off for an
  address and on, off or half-way (mixed) for a selection, and choosing it
  flips the state; a mixed selection turns scanning on.
- At All Allocated Networks and in a folder, the DNS and DHCP tabs are the same record
  and address tables as inside a network, across every network in view,
  with the same columns and filters. They used to list zones and scopes
  until one was picked. The zones and scopes are now the cards above the
  table: click one to narrow the table to it, right-click for its actions
  (open, edit, add a record or reservation, delete). "Switch forward /
  reverse" is gone; the forward zone cards and the reverse zone picker do
  that.

- Every IP table filters and sorts on any column, over the whole result. A
  Filter button lists every column; picking one shows its values with how
  many rows carry each, or a text box for a free-text column, and the active
  filters show as chips. The same filters on Addresses, DNS and DHCP. The
  old dropdowns took their choices from the page on screen, so a value that
  was not on it could not be picked: a disabled DNS record among a network's
  1,068 could not be found. Free addresses and free DHCP pool addresses are
  counted and filtered too. Links written with the old filter keys (the
  Dashboard's rogue link among them) still open with the same filter.

- Addresses, DNS and DHCP are one table model. Each of the three tables can
  show any column the others have: an address row can show its DNS record
  (name, type, TTL, whether it is enabled, what wrote it) and its DHCP
  Reservation or lease (assignment, pool membership, DUID, IAID), and a DNS
  row can show its address's status, type, lease and MAC. A column means
  the same thing on every table, so the old Enabled and Source columns are
  split into Record Enabled, Reservation Enabled, Source (the address's
  allocation) and Record Source. Each table keeps a few columns it cannot
  hide, marked with a lock in the Columns dialog; they can still be moved.
  Saved column choices carry over.

- The address grid shows the whole network. Grid and compact grid read up
  to 4,096 addresses (a /20) in one page, so a /22 or /21 is one grid with
  no pages to turn; a /19 or larger pages the grid in /20 chunks. The table
  keeps its 32 to 512 rows a page, and the DNS and DHCP reads on the same
  page keep the table's size. Measured on the dev stack: a /22 grid draws in
  60 ms and answers a click in 85 ms, a /20 in 200 and 250.
- API responses are gzip compressed. A full /20 address read is 4 MB of
  JSON that leaves as 70 KB; a 256-row table page goes from 260 KB to 7 KB.
  Every JSON response benefits, the table views included. The log event
  stream is excluded, since compression would hold events back.
- "Whitelist" is now "Allowlist" everywhere: the DNS exception list under
  Blocklists, the anomaly detector's skip list, the UI, the API and the
  schema. Migration 078 renames the two tables and the anomaly column in
  place; nothing in the lists changes. The API answers both
  `/api/blocklists/allowlist` and `/api/anomalies/allowlist` and their old
  `/whitelist` spellings for this release, so a page loaded before the
  upgrade keeps working. Audit entries written from now on use the new
  names; older entries keep theirs.
- Every confirmation in the app is one component. The 29 hand-built confirm
  dialogs (delete this, deallocate that, accept an overlap, merge, reset,
  restore) now share `ConfirmDialog`: same Cancel and primary buttons, same
  busy and disabled handling, Escape and the close button both count as
  Cancel, and the two type-the-word gates (deleting a zone with records,
  resetting the database) use one field. Merge Networks shows a disabled
  Merge button while the plan has conflicts instead of hiding it. A guard in
  `npm run check:reuse` refuses a new hand-built one.
- Status dots are one component. The dashboard rail and attention list, the
  triage rail, the log viewer, the Intelligence, Performance and GeoIP
  service tiles, the workspace explorer, the network header's state chip and
  health strip, and the Online and Enabled table cells all render through
  `StatusDot` instead of drawing their own circle. Off states now show the
  same hollow muted ring everywhere; Online and Enabled keep the green word.
- The duplicated scoped CSS behind the reuse audit moved into shared sheets:
  `utilities.css` (muted, text-sm, w-full, mono, sr-only, action-buttons,
  dialog-actions, card-header, field-error), `panel-chrome.css` (the DNS and
  DHCP panels' info bar, sidebar search and empty states) and the range
  dialogs' `range-dialogs.css`. The scoped-CSS guard's baseline dropped from
  52 classes to 27; what remains is drift (same name, different bodies) that
  needs a design decision, plus the classic views.
- The network editor uses the shared `ScanToggle` instead of its own copy of
  the Inherit / Enabled / Disabled control, and its checkboxes and the divide
  slider are the toolkit's `Checkbox` and `Slider` rather than raw inputs.

### Fixed

- **Names under a CIDRella zone are answered locally.** dnsmasq answered only
  the exact names and types CIDRella had records for and sent every other
  query in the zone upstream: the AAAA and HTTPS lookups browsers make for a
  host with only an A record, service discovery (`lb._dns-sd._udp`), and ad
  names with the search suffix appended after the blocklist refused them. For
  a domain that is also public those ended at its public nameservers, and one
  slow to answer stalled the lookup for 2 to 3 seconds (3,305 such lookups a
  day on one install). `conf.d/local-zones.conf` now makes every enabled
  zone local, so these get an immediate NXDOMAIN or NODATA. A zone that needs
  its unknown names looked up publicly can opt out in its settings. The
  zones are rendered at every start, so an upgraded install gets the file
  without waiting for a DNS edit.
- **A zone's record list no longer fails with an internal error** when one
  name has both an address record and one without an address, such as an
  apex with an A and an MX. Sorting tied on the name and then compared the
  missing address, which threw. Records without an address now sort first.
- **MX and SRV targets take a trailing dot**, as a zone file writes them
  (`aspmx.l.google.com.`). CNAME already did. The dot is dropped when the
  record is stored, on create and on edit.
- **An SRV record can be entered by its full name**
  (`_sip._tcp.example.com`), as the DNS table shows it. Every other type
  already took its full name; an SRV took only `_sip._tcp`.
- **Show domain names, in the DNS table's toolbar.** On, as before, every
  name is shown in full. Off, names read as a zone file writes them: the
  apex is `@`, names in the zone are relative, and anything else is absolute
  with a trailing dot, targets (CNAME, MX, SRV, PTR) included. The choice is
  kept per browser.
- **Choosing a zone, a network's reverse zones or a DHCP scope starts its
  table on page 1.** It kept the page of the list before it, so a short zone
  picked from page 2 of a long one showed an empty page.
- **A network's DNS tab lists its domain's zone-wide records.** An MX, a TXT,
  or an apex A on a public address has no network of its own, so it was only
  in the All Allocated Networks view and vanished from a network's DNS tab
  even with its zone picked. Such a record now shows under every network
  whose domain is its zone, with Zone-wide as its Network.
- **Reserved names no longer fail DNSSEC validation.** Names set aside for
  local use (`localhost`, `.internal`, `home.arpa`, `.local`, `.onion`,
  `_dns.resolver.arpa`, the encrypted-DNS discovery probe, and the reverse
  zones of loopback, link-local and private addresses in both families) were
  forwarded upstream. Quad9 makes up an answer for them with no DNSSEC proof,
  so with DNSSEC on dnsmasq called it BOGUS and the client got SERVFAIL:
  2,192 times in one day's log on one install. dnsmasq now answers them
  itself. `.internal`, `home.arpa`, `.local` and the IPv6 ULA reverse zone
  stay forwarded when an upstream is a private address, since a site
  resolver may serve them.
- **Encrypted forwarding rides out Quad9 dropping its connections.** Quad9
  ends a DoT connection after anything from 1 to 25 seconds, busy or not,
  and the queries in flight went with it. A dropped query was sent once more
  and then given up, which surfaced as SERVFAIL, often on the DNSSEC lookups
  behind an answer. It is now sent up to three times on fresh connections
  before the next address is tried, and only a query that finally fails is
  logged as an upstream error.
- **Encrypted forwarding tries the next provider when one fails.** With
  more than one provider set, the providers took turns per query and a
  query the chosen one could not answer got SERVFAIL. When Quad9 timed out
  on both its addresses for two hours one night, about one forwarded query
  in ten came back BOGUS. A query now goes to the next provider when the
  first gives no answer. A send waits 2.5 seconds rather than 5 and a query
  gets 4.5 seconds in all, under the proxy's 5 seconds and dnsmasq's 10. A
  provider that gave no answer goes to the back of the line for 30 seconds,
  so a dead primary costs one slow query rather than one on every query.
- **The DNS proxy's query count stopped at 1,000 a minute.** It counted the
  latency samples it kept rather than the queries it saw, so a busy minute
  read as 1,000. It now counts every query.
- **Encrypted forwarding keeps its connections open.** With DNS-over-TLS or
  DNS-over-HTTPS on, every lookup that missed dnsmasq's cache opened a new
  TCP and TLS connection to the upstream: about 46 ms an answer against a
  10 ms round trip. One connection per upstream address now carries every
  query (DoT pipelined, DoH over HTTP/2 with one stream per query, or
  keep-alive HTTP/1.1 for a server that offers nothing newer), and a
  reconnect resumes the TLS session; a repeat lookup takes about 12 ms. A
  connection the upstream closed while a query was in flight is retried once
  on a new one, an address that refuses the connection moves to the
  upstream's next address (only the first was ever used), and every answer
  is still verified against the upstream's certificate with no plaintext
  fallback. Failures of the encrypted path now reach the journal, at most one
  line a minute with a count of the ones in between; before, they were only
  counted.
- **The AdGuard preset works.** It named `unfiltered.dns.adguard-dns.com`,
  which doesn't resolve and which AdGuard's servers refuse, so every
  encrypted query to it failed. It is now `unfiltered.adguard-dns.com`, and
  migration 084 moves an upstream saved from the old preset.
- **Local names get a 60 second TTL, and the appliance's `/etc/hosts` stays
  home.** dnsmasq answered every local record with a TTL of 0, so clients
  looked a name up again for nearly every request. On a client that also
  lists a public resolver (a scope handing out `10.0.3.250,9.9.9.9`, say),
  any slow answer let the public resolver's NXDOMAIN win, and the browser
  failed a burst of requests with `ERR_NAME_NOT_RESOLVED`. Local records now
  carry a 60 second TTL. dnsmasq also read the appliance's own `/etc/hosts`,
  where Proxmox and Debian map the host's name to `127.0.1.1`, and served
  that to the whole network next to the real addresses; `no-hosts` stops it.
  Both are lines CIDRella manages in `dnsmasq.conf`, so the first boot after
  the upgrade adds them and restarts dnsmasq once. The installer's include
  mode, which points a host's own dnsmasq at CIDRella's `conf.d`, is not
  affected.
- **The TTL column shows the TTL clients get.** It showed a record's stored
  TTL, or the zone's SOA minimum (the negative-cache TTL) when it had none,
  but dnsmasq serves every record except a CNAME with its one local TTL.
  Record reads now carry `served_ttl`, and the column shows it, marked
  "default" when it is not the record's own. The stored TTL is kept.
- **Address history stops repeating itself.** Three loops filled it on a
  busy network:
  - Every lease sync, about every 10 seconds, wrote "Lease obtained" again for
    each DHCP Reservation address. One production install had 610,000 of
    these in a week, nearly all of its history. A renewal now records
    nothing; a lease is recorded when it is new to the address (no lease,
    another client's, or an expired one before it).
  - Devices that ignore the scanner's probe but renew DHCP or query DNS all
    day flipped offline at every scan and back online minutes later. A missed
    probe now leaves a host online when anything heard from it since the
    previous scan, and marks it offline only after a whole scan interval of
    silence.
  - Hosts on WiFi flipped offline now and then while they were up, Proxmox
    hosts with a WiFi management interface among them. WiFi drops broadcast
    ARP (about one probe in three on one install) and sometimes a lone ping.
    A host that was online now gets three more pings before the scanner
    calls it offline.
  - The cleanup sweep "retired" the same empty addresses every hour, because
    an unanswered probe labeled them as found by the scanner. Only a reply
    does that now, and retiring an address with nothing learned on it
    records nothing.
  - A lease sync that read the lease file while dnsmasq was rewriting it saw
    some leases or none, released the rest, and restored them on the next
    sync. Each one left a "Hostname changed" pair that showed the same name,
    dozens of addresses at a time. The lease file is now synced only once two
    reads a moment apart agree and it ends on a whole line.

  Existing repeated rows age out with the usual history retention.
- **Quieter logs and a smaller scan table.**
  - The anomaly detector's own requests to the server, about one a second,
    no longer go into the server's access log. On one install they were 9
    of every 10 lines in its journal. A failed one is still logged.
  - A device model saved by another scikit-learn version (a backup restored
    from another machine, or a package upgrade) printed a warning on every
    scoring cycle and could score wrongly. The detector now retrains that
    device's model and uses the new one.
  - Device model files nothing tracks are removed after each training run:
    the files left under old IP names when models moved to MAC keys, and
    the model of a device added to the allowlist. One install carried 32 of
    them in every backup. A client that later held one of those addresses
    without a known MAC would have been scored with another device's model.
  - Finished network scans are pruned to the newest 100 per network. They
    were never deleted, about 175 a day on one install.
- **dnsmasq no longer reads CIDRella's half-written files.** DNS records and
  DHCP Reservations are written through a temp file beside the real one, in a
  directory dnsmasq watches, and dnsmasq loaded the temp file too, once
  mid-write. The temp file's name now starts with a dot, which dnsmasq skips.
- **Anomaly scores are no longer dropped for clients on short leases.** On
  installs where the anomaly detector created its score table itself, a
  client scored under its MAC and then under its IP in the same hour (its
  lease lapsed in between) lost that hour's score to a leftover uniqueness
  rule. Migration 081 rebuilds the table without it, keeping every score and
  its id.
- **A new NIC is no longer a conflict forever.** A host behind a DNS record
  or a gateway that got a new network card, or a VM recreated with one, was
  reported as a MAC mismatch on every scan, and nothing in the UI could change
  the stored MAC. The scan now takes the new MAC and records one "MAC changed"
  event. A DHCP Reservation or a live lease still sets its MAC, and a
  different one answering there is still reported.
- **The address panel stays on the tab you picked.** The Networks
  workspace refreshes its rows every minute, and each refresh sent an open
  address panel back to Overview from Lifecycle or Device, and cleared a
  reservation note being typed. Only choosing another address resets it now.
- **A tab left open across an update no longer breaks on its next page.**
  It asked for script files the new build had replaced, the server answered
  with the app's page instead of a 404, and the browser stopped with "Failed
  to fetch dynamically imported module". A missing file under `/assets/` is
  now a 404, and the app reloads itself once to pick up the new build.
- Divide Network worked on the selected network instead of the one it was
  opened for. Opening it from the menu of one network while another (or one
  already deleted or merged) was selected previewed and divided the selected
  one: "subnet not found" for a deleted network, or an allocated network
  divided and its children allocated. The dialog now keeps the network it was
  opened for.
- Create network opens with no folder. It used to fill in the folder being
  browsed, or the first folder in the list when there was none, so a network
  landed in a folder nobody picked. A folder's own menu still fills in that
  folder.
- Allocating a network started its gateway at None, so the network was
  allocated without one unless the operator noticed. It now starts at the New
  Network Defaults gateway position (Settings > General).
- Deallocating a network now clears everything the allocation gave it. Its
  folder, gateway position and scanning settings used to stay behind, so the
  unallocated block still sat in its old folder.
- In the address grid, a press anywhere but on a cell clears the selection.
  A press inside a menu or dialog keeps it, since that is where a selection
  is acted on.
- The Network Range editor now edits the chosen type's name, color and
  description (a type is shared, so the change reaches every range that uses
  it). The Set Range Type dialog has a Clear range type button, for one
  address or a multi-selection in either view: it removes the tag from the
  selected addresses and keeps it on the rest of its range
  (`PUT /subnets/:id/ranges/clear-type`).
- A Network Range's color now shows. In the address grid a cell inside a
  range takes the range's color (a status cell keeps its status color and
  shows the range as a stripe along its foot); in the tables the range name
  is drawn in the range's color. A rename or recolor of a Network Range Type
  shows on every address in its ranges at the next read, since the name and
  color are read from the type, never copied. The colors the grid uses for a
  status (gray, amber, violet, red, cyan, blue, green) and anything close to
  them, plus grays, are refused for a type; a type that already holds one can
  still be renamed. The type dialog offers swatches that pass.

- SLAAC IPv6 scopes advertised no DNS server. dnsmasq carries the DNS
  servers and search list in its Router Advertisements only when those
  options are set, and a SLAAC scope wrote no options at all, so clients got
  addresses but no IPv6 DNS. A SLAAC scope now writes those two options (and
  only those; it runs no DHCPv6 service for the rest).
- A hostname typed into a DHCP option resolved to every address it has, so
  `2.pool.ntp.org` put IPv6 addresses into DHCPv4 option 42 and IPv4 ones into
  DHCPv6 option 56. The lookup now keeps only the option's family and warns
  when a name has none (`pool.ntp.org` has no IPv6 address).

- Renaming a host no longer restarts dnsmasq. Generated PTRs were written as
  `ptr-record` lines in `conf.d`, which dnsmasq only reads at start, so every
  DNS name change from a DHCP lease or a record edit restarted DNS and DHCP.
  They are now served from the hosts file, which dnsmasq reloads in place:
  `hosts.d/records.hosts` (one file replacing the per-zone `zone-*.hosts`)
  lists each address's canonical PTR name first. `conf.d` keeps only the PTRs
  the hosts file cannot answer, such as operator overrides.

- Two DHCP clients sending the same hostname no longer restart dnsmasq all day.
  dnsmasq gives a shared name to whichever client renewed last, and every
  renewal moved the DNS name and swapped the PTRs, which restarted dnsmasq (33
  times an hour on one network with two mesh units both named `deco-XE75`). A
  lease name is now unique in its zone and stays with the address that holds
  it; the next client to ask for it gets the first free of `-00` through `-FF`
  (`deco-XE75-00`), in DNS and in every table. Two unnamed clients of one
  vendor are told apart the same way. See ADR 005.

- Right-clicking a dragged grid range acted on the one cell under the pointer,
  and its Set Range Type reset the selection to that cell. The menu now
  targets the selection.
- Shift+click selects a run of rows in the address table, as it already did
  in the grid; Ctrl+click (Command on a Mac) checks one row.

- DHCP scope cards show their lease time. The scopes API gives it as
  dnsmasq writes it ("900s", "12h"), which the cards read as a number and
  showed as a dash.

- The select-all box in the workspace tables showed a "-" after it cleared
  every row, and could show unchecked after checking them all. It now shows
  checked, partly checked or clear as the selection is. A partly checked box
  now checks every row when clicked, as macOS and Windows do; it used to
  clear the selection. A fully checked box still clears it.
- Several networks can be allocated at once. Check unallocated networks
  and choose Allocate N networks from the row menu. Each keeps the name it
  was given (a network still named by its CIDR takes the name template) and
  gets the default gateway, with no reverse DNS zone or DHCP scope. A
  network that fails is reported and stays in the dialog.
- A new network is always created unallocated: address space only, with a
  name, folder, VLAN and description. Gateway, domain, scanning, reverse DNS
  and DHCP are chosen when you allocate it, and the Add Network form no
  longer offers them. Create used to allocate every new network, and then
  allocated one when its reverse DNS or DHCP box was ticked.

- Selection reads the same everywhere: the open or selected item (a network
  in the explorer, a zone or scope in the DNS and DHCP panels, a triage row,
  an anomaly host, the Analytics section) is outlined and tinted like All
  Allocated Networks, and a checked network is tinted, instead of carrying
  a colored bar on its left edge. Notes that carried a colored edge for
  their state (first-run and backup-code notes, the update panel) now lead
  with a status dot or an icon.

- DNS records can be enabled, disabled and deleted in bulk. The DNS table
  has checkboxes, Ctrl-click and Shift-click, and right-clicking the checked
  records offers Enable records, Disable records and Delete records (which
  asks first). Generated records (PTRs, lease-written A records) are left
  out, and an entry that cannot apply stays greyed out with the reason. New
  endpoint `POST /api/dns/records/bulk` with `{ action, ids }` answers
  `{ action, applied, skipped }`; each record goes through the same workflow
  as the single-record routes, and one that is refused is skipped with its
  reason while the rest apply.

- The explorer's network list picks like the tables: Ctrl-click (Command
  on a Mac) checks or unchecks a network, Shift-click checks the run from
  the last one checked, and a plain click still opens it. The explorer and
  the Networks table share one selection, and right-clicking a checked
  network in either opens the menu for the whole selection (Merge, Apply
  defaults). Unallocated networks in the explorer now have the right-click
  menu too. The DNS and DHCP tables have no bulk actions, so their rows
  stay single-pick.

- All Allocated Networks is the home button: whichever table was open, it
  shows every allocated network on the Networks tab, with no search,
  filter, sort or zone choice left over. The Infrastructure breadcrumb does
  the same. Stepping into a folder on the DNS tab keeps the zone you were
  looking at when the folder has it, and otherwise opens on the first zone
  of the side you last used. Both used to drop to the page's first load of
  every zone's records, PTRs first, and kept the rows from before.

- A network with only a reverse zone opens its DNS tab on that zone. With
  the forward side remembered it used to open on the mixed list with no
  zone chosen.

- The zone and scope cards follow the explorer search without losing the
  rest: a search on one tab used to replace the workspace's list of zones
  with the matches, so a network opened afterwards showed no zone cards,
  and a chosen zone the search hid left an empty table with no card lit.
  The table now moves to a zone the search leaves.

- Searching All Unallocated Networks finds its networks. Any search used to
  empty the table. A folder picked in the unallocated explorer opens that
  folder's allocated networks; it used to list the unallocated ones.

- The Ungrouped folder shows only its own networks' DNS records and DHCP
  addresses; it used to show the whole estate's. The workspace reads take
  `folder_id=ungrouped` for the networks in no folder (`/api/workspace/*`,
  `/api/dns/zones`, `/api/dhcp/scopes`), and Ungrouped survives a reload.

- A reload brings back the table as it was: the page (it went back to the
  first), the sort (it was not kept), a network's reverse zones chosen in
  the picker (never saved), the Show available switch (it reset to on), and
  the table search on the first load of a folder or All Allocated Networks.

- Analytics keeps the range you picked. A minute's auto-refresh still out
  when you changed the range could answer last and put the old range's
  charts back; the spinner also stopped when the first of two overlapping
  loads finished.

- Leaving Settings > Updates stops its timers. A request still out when you
  left used to start one afterwards: a status check every two seconds for
  as long as the tab stayed open, or, if an update finished meanwhile, a
  page reload wherever you had gone.

- A SLAAC or stateless IPv6 network accepts static AAAA records, IP
  Reservations and a gateway anywhere in the /64, and its free addresses read
  available. Its scope used to count as a DHCP pool covering the whole prefix,
  so every AAAA was refused, every address read "DHCP Scope", the gateway
  could not be changed and the network health check flagged it. Only a
  stateful DHCPv6 scope is a pool.

- No DHCPv6 scope is offered on a prefix shorter than /64. A stateful one was,
  and was the default, but dnsmasq refuses it, and the refused line then made
  every later DHCP change fail until the scope was removed.

- A stateful DHCPv6 scope's default pool steps around the gateway, as the
  IPv4 one does. On a small network (a /120) it used to contain the gateway
  and the configure failed with a server error.

- Dividing or merging an IPv6 network carries its DHCPv6 scope, mode, lease
  time and options to every new network whose prefix allows the mode (a
  SLAAC scope cannot follow a /64 split into /65s). It used to drop the scope
  without saying so.

- CIDRella's IPv6 Router Advertisements no longer offer the appliance as a
  default router (router lifetime 0); clients take their router from the
  network router's own advertisements. The SLAAC and stateless modes now
  advertise the scope's lease time as the prefix's valid lifetime.

- Releasing an offline DHCPv6 lease works: dhcp_release6 is given dnsmasq's
  server DUID, which it needs, instead of an address, which made dnsmasq
  ignore every release and blocked the server for about five seconds each
  time. The server DUID is read from anywhere in the lease file, not only its
  first line, which on a dual-stack appliance it never is.

- Creating a DHCP scope from a selection on an IPv6 network keeps the
  addresses you selected as a stateful pool. The dialog used to open with no
  DHCPv6 mode and save a stateful pool over the whole /64.

- An IPv6 scan no longer fails when an address nobody assigned answers on a
  network without a stateful DHCPv6 scope, or when a single address is probed
  on a SLAAC network. Every such scan used to end "failed", so it marked
  nothing offline, and a probe answered with a server error.

- DNS-over-HTTPS forwarding connects. The upstream lookup answered in a form
  current Node.js versions no longer accept, so every DoH query failed and
  resolution returned SERVFAIL, for IPv4 upstreams as well; an IPv6 upstream
  address was also given an IPv4 socket. DNS-over-TLS was not affected.

- A CNAME can point at a host that has only an AAAA record, on the DNS page
  and in a Pi-hole import. It used to be refused as a target that does not
  exist.

- The Pi-hole import handles IPv6. A host line with an IPv6 address becomes
  an AAAA record (refused, with nothing imported, while IPv6 is switched
  off) instead of failing the whole import as an invalid IPv4 address. DHCP
  host lines are matched to a network of their own family: any IPv6 network
  used to make the DHCP step fail with a server error after the DNS records
  had already been imported. IPv6 DHCP host lines are counted and left out,
  since a DHCPv6 reservation needs the client's DUID and Pi-hole gives a MAC.

- An address typed in any spelling is stored in one. A gateway entered as
  `FD00:1:0:0::1` used to be stored as typed beside the canonical address
  row, so the network listed the gateway twice, counted it twice and called
  its policy custom instead of first. Gateways, range bounds and DHCP scope
  pool bounds and server lists are now stored canonical, and a probe of
  `FD00::77` is a probe of `fd00::77` rather than of an unknown rogue host.

- Searching an IPv6 network for one address finds it: an available address
  is listed, as on IPv4, and a stored one is found in any spelling. DNS
  record and zone searches also match an AAAA address however it is written.

- With IPv6 switched off, every route that would add or change IPv6
  configuration refuses it with the one IPv6-disabled message: dividing,
  merging, reserving, ranges, a gateway change, scan settings and scans of an
  IPv6 network, DHCPv6 options and custom options, a DHCPv6 scope's options,
  and testing an IPv6 forwarder. Starting a scan of an IPv6 network used to
  be accepted and then fail in the background. An IPv6 network can still be
  renamed and described, and deleted.

- A DHCP scope refuses a DNS or NTP server, or a gateway, of the other
  family, naming the field. They used to be accepted and silently left out
  of the configuration.

- An IPv6 address whose `::` stands for no zero groups at all, such as
  `1::2:3:4:5:6:7:8`, is refused as invalid. It used to be accepted as a
  different address.

- The DNS forwarders card shows a saved IPv6 forwarder in its stored
  spelling and no longer reports unsaved changes after saving one typed
  differently.

- An IPv6 host the scan reported online can be reported gone. The scan now
  echoes every online address of the network, including ones nobody
  allocated and link-local ones (on their interface). Before, a departed
  unassigned host or a rotated privacy address stayed online forever,
  because the stale sweep leaves scanned networks to the scanner and the
  scanner never looked at them again.

- An IPv6 host whose firewall drops ping (Windows does by default) is
  online when it answers Neighbor Discovery, the IPv6 counterpart of the
  ARP probe IPv4 uses. It used to be marked offline on every scan, and on a
  SLAAC network it flipped online and offline each time.

- A scan clears the rogue flag only on addresses it actually re-checked, and
  records a "rogue cleared" event for each. An IPv6 scan probes a sparse set,
  so a rogue reported from DNS traffic was silently cleared by the next scan
  that never looked at it.

- The DHCP figures count DHCPv6. The DHCPv6 messages (SOLICIT, ADVERTISE,
  RENEW, REPLY and the rest) were not recognised, so a healthy DHCPv6
  network showed requests the server never answered.

- Router Advertisement and DHCPv6 server checks read each router's MAC on its
  own link. Two links using the same link-local address (fe80::1 is common)
  used to share one MAC, so a rogue router could inherit a trusted one's.

- Deallocating a network that was divided from a larger one removes its
  generated reverse DNS. After an IPv6 divide (a /56 into /64s, say) a child's
  PTRs live in its parent's `ip6.arpa` zone, and the cleanup only looked in
  zones named after the child, so the PTRs kept answering.

- Releasing an IPv6 address removes its placeholder PTR. IPv6 reverse DNS
  covers allocated addresses only, but every AAAA record or DHCPv6
  reservation ever removed left a bare-address PTR row behind.

- A /128 network's reverse DNS works: its zone is the /124 one, which PTR
  lookups find. A 32-nibble `ip6.arpa` zone name is refused, and a PTR name
  must make one whole address with its zone (`7` or `ff.1` in an `ip6.arpa`
  zone, or `999` in an `in-addr.arpa` one, used to be accepted). Upper-case
  nibbles are lowercased.

- A blocked query answered by the IPv6 sinkhole alone is logged NOERROR, as
  it is sent, not NXDOMAIN.

- Both addresses of a point-to-point network (/31, /127) and the one address
  of a host network (/32, /128) can be reserved and read as ordinary
  addresses. The first one used to be refused as a protected network
  address, which those prefixes do not have.

- An IPv6 network longer than /64 is named after its whole address by the
  default template, so sibling /127 links get two names instead of one. The
  template also takes `%network`, the whole network address.

- An unnamed DHCPv6 client is named after its vendor, as a DHCPv4 one is,
  from the MAC its DUID carries (DUID-LLT and DUID-LL).

- Blocklist feeds, the Pi-hole import and the MAC vendor download reach IPv6
  addresses while IPv6 support is switched on: an IPv6 address in the URL, or
  a host with only an IPv6 address. Private, loopback and link-local IPv6
  addresses are refused as their IPv4 counterparts are.

- A host that left an IPv6 network is no longer marked online and then
  offline again on every scan while the kernel still remembers it.

- IPv6 addresses can be probed from the address panel and the probe dialog.
  Probing one IPv6 address used to disable the Probe button for IPv4 addresses
  too until the page was reloaded.

- The DHCP scope and range tables show IPv6 pool and range sizes (a /64 reads
  2^64) instead of "0 addresses" or a dash, and the pool total counts them.
  A SLAAC or stateless scope says it has no pool.

- IPv6 networks small enough to count, such as a /120, show their
  utilization and count towards the high-utilization warning.

- Tables of networks and ranges sort IPv6 by address: 2001:db8:a:: comes
  before 2001:db8:10::.

- An AAAA record inside a stateful DHCPv6 pool gets the same "inside a DHCP
  pool" warning an A record gets.

- A DHCP option address of the other family (192.168.1.53 in a DHCPv6
  option) is left out with a warning when the option is saved. It used to be
  saved and then never sent to clients.

- Dividing an IPv6 network with a custom gateway keeps that gateway on the
  new network that contains it.

- The classic network view opens on an IPv6 network instead of failing to
  render.

- DHCPv6 traffic no longer contributes stray partial entries to device
  fingerprinting, which reads DHCPv4 only.

- Two backups started in the same second, a scheduled one and a click, keep
  both archives. The second used to overwrite the first archive and then
  fail. The later one now takes a `-2` suffix.

- After a restore the backup list shows every archive in the backups
  directory, the restored one and any taken after it included. The list
  came back as it was when the restored backup was taken, so newer archives
  stayed on disk unlisted, could be neither downloaded nor deleted, and
  retention never counted them.

- Clicking the DNS zone card that is already chosen keeps it. It used to
  clear the choice and drop the table to the mixed record list, where the
  PTR records sort first, so a second click on a forward zone looked like a
  jump to a reverse one. The same holds for a network in the reverse zone
  picker.

- The reverse zone picker is grouped by network and searchable. Each
  network is a heading (name, CIDR, zone count, record count) over its
  zones in address order, each zone with the /24 it covers; reverse zones
  no allocated network uses close the list under Other zones. The search
  box matches a network's name or CIDR, a zone's name or CIDR, or an
  address (10.0.1.77 finds 1.0.10.in-addr.arpa). Choosing a network's
  heading shows every one of its reverse records at once, and the choice
  is kept in the page address. `GET /api/workspace/dns-records` takes
  `zone_type=forward|reverse`.

- The DNS tab's reverse zone list is in address order (10.0.2.0 before
  10.0.10.0 before 172.16.0.0) and scrolls when it is long. At All
  Allocated Networks it no longer lists the reverse zone a deallocated
  network leaves behind (disabled, and used by no allocated network); an
  enabled reverse zone for space kept outside IPAM still shows.

- Two repeated creation buttons are gone: the explorer's "+" (the header's
  Create button opens the same menu) and the Networks tab's Allocate
  network (Create network is in the Create menu, the Actions menu and a
  folder's right-click menu). The DNS tab's Add DNS record and the Ranges
  tab's add button stay; neither has another way in.

- All Unallocated Networks shows its network table without the Networks,
  DNS and DHCP tabs. Unallocated space has no DNS or DHCP of its own, so
  the tabs had nothing to switch to.

- All Unallocated Networks has a Show hierarchy switch beside Network
  Scope. On (the default) the explorer draws the tree of subdivided
  containers as before; off, it lists only the networks that can be
  allocated. The choice is remembered per browser, and each folder's count
  is the number of networks it can allocate.

- The explorer names its two estates by allocation state: All Allocated
  Networks (every configured network, with its zones and scopes; formerly
  All Networks) and All Unallocated Networks (the address space ready to
  allocate, with its count). The second replaces the Browse unallocated
  link.

- Moving an unallocated network into a folder asks first. Filing it in a
  folder allocates it, so Move to folder, and dragging it onto a folder in
  the explorer, now say so and wait for Continue before opening the network
  form (which files it in that folder when saved). Dragging an unallocated
  network used to do nothing at all.

- Merge from the networks workspace failed with "At least 2 subnet IDs
  required" after showing its preview. The dialog previewed the checked
  networks but sent the old Networks page's selection, which is empty in
  the workspace. It now merges exactly the networks it previewed.

- Deallocating or deleting a network no longer merges its unallocated
  siblings. Deallocating both halves of a divided /24, for example, folded
  them back into one /24 on its own. The halves now stay as they are, and
  are merged only when you choose Merge on them.

- Sorting the DNS table by its Value column puts addresses in network order.
  It compared them as text, so 10.0.0.10 came before 10.0.0.9. Addresses now
  sort numerically, as the IP column does, with names (CNAME, MX and PTR
  targets) after them.

- A host named by a manual DNS record no longer shows a blank address. A
  record created before its network existed, or kept when the network was
  deleted and configured again, was served by DNS but never claimed its
  address: the Addresses row had no type or hostname, and neither the
  Addresses search nor the All Allocated Networks search could find the host.
  Configuring a network now adopts the manual A and AAAA records that
  already name its addresses (static DNS, a gateway's name, or a disabled
  DNS hold), and addresses left blank this way are repaired on first start.

- A disabled DNS record now holds its address (ADR 004). Disabling a record,
  or its forward zone, used to leave the address unassigned: it could be
  retired or offered as free, and a host still answering there showed as
  rogue. The address is now kept for the record, shown as "disabled DNS",
  and protected like an IP Reservation, while the name stays unpublished.
  Enabling the record makes it static DNS again; deleting it frees the
  address. A DHCP Reservation, a live lease, an enabled record or an IP
  Reservation still take precedence, and a record inside an enabled DHCP
  scope does not hold. Existing disabled records are picked up on first
  start.

- A disabled DNS record no longer passes for a live one. The address
  details panel warns when every record naming an address is disabled, and
  says a disabled record neither answers nor claims the address, which is
  why an online host there shows as rogue. The related-records line counts
  the disabled ones ("1 disabled record references this address", where it
  used to read "1 records"), and disabled records, zones and scopes are
  dimmed in the workspace tables.

- The IP Management search's shortcut hint works and shows your platform's
  key. It always read "⌘ K" and nothing listened for it. Ctrl+K on Windows
  and Linux, Command+K on a Mac, now jumps to the search.

- Hosts on a public network no longer stay "online" forever. The scheduler
  skips a publicly routable network unless scanning is switched on for it by
  name, but the offline sweep still counted it as scanned and left its
  hosts alone, so one scan's results never aged out. A network like
  `1.1.1.0/24` scanned once showed every address online and rogue from then
  on. Both now use one rule.

- The Dashboard's rogue hosts count matches the address tables and links
  somewhere useful. It counted only flagged hosts while the tables call any
  online host at an unassigned address rogue, and it linked to an
  all-networks addresses view that does not exist, which landed on the
  Networks tab with a filter nothing could match. It now shows a row per
  network (the three busiest) linking to that network's addresses filtered
  to rogue. A link to a view the workspace cannot show now drops its
  filters instead of carrying them onto the tab it lands on.

- Analytics charts shrink when the window does. They grew with a wider
  window but kept their width when it narrowed, so the Performance CPU and
  Memory charts overlapped until a reload.

- The IP Management tables show each column the same way whichever table it
  is in. The Addresses and DHCP tables read one column catalog but filled it
  from different fields: a free pool address was "DHCP Scope" in one and a
  dash or "available" in the other, Expires printed the raw `infinite` in
  one and "Never" in the other, Last seen was relative in one and a raw
  timestamp in the other, Enabled read "Disabled" on every row of both, and
  Scanning printed `true`. Now the server stamps every address read, DHCP
  view included, with the same status and a lease state (active, expired or
  none), and one adapter fills the shared columns. The Lease column shows
  the lease dnsmasq holds and nothing else; whether an address is free for
  DHCP is the Status column's job. The DHCP status filter still selects by
  what holds the pool slot, now named in words (Free in pool, Leased, No
  active lease, Held outside DHCP). Each table offers only the columns its
  rows can fill, so the DNS table no longer lists Lease or MAC and the
  Addresses table no longer lists Enabled or Network.
- Adding a range no longer needs a trip to Settings first. The Network Range
  Type select in Add range offers "New type", which opens name, color and
  description inline, and Create makes the type and the range in one save
  (with no custom type yet the dialog opens on it). Settings > General >
  Naming keeps the type list for renaming, recoloring and deleting, now
  through the same editor the workspace uses.
- The IP Management workspace refreshes its shared reads once a minute, and
  in a network context that reload showed the "Loading live data" popover and
  dimmed the table every time. The minute refresh now updates the rows in
  place with no popover; the popover is for a load you asked for. A hidden
  tab skips the tick on every auto-refreshing page (Dashboard, Performance,
  Intelligence, Anomalies, the workspace).
- The workspace DNS table printed "0 sec" as the TTL of every record, because
  a record with no TTL of its own (which is all of them unless one was set by
  hand) was read as zero. It now shows the zone TTL the record takes, in
  seconds as the SOA form states it, marked "inherited" the way Scanning
  marks an inherited setting. The column header reads "TTL (s)".
- The anomaly bell counted flagged windows, so one device with a noisy
  night read as a dozen anomalies. The bell and the "active anomalies"
  figure now count devices; the per-severity breakdown still counts
  windows, and the summary carries `active_windows` for the raw figure.
- Opening IP Management on a network flashed the estate tabs (Networks, DNS,
  DHCP) for a few hundred milliseconds before the network's own tabs
  appeared. The page now reads the context from the route before any data
  loads, so the right tab set is there on the first paint and only the
  counts fill in.
- In the workspace tables the word "online" and the word "Enabled" are green,
  not only the dot beside them, matching the classic tables. The folder rows
  in the resource explorer lost their "..." button; a right-click on the row
  opens the same menu, with Create network on it.
- The DHCP view showed "unknown" in the Online column for every free pool
  address. Those rows are synthesized from the pool and had no online value
  at all. An address nothing has ever answered at is offline, which is what
  the Addresses view already said for the same rows.
- Deallocating a network left its DNS behind: every placeholder and
  lease-written PTR stayed, its reverse zones stayed enabled, dnsmasq kept
  answering for an unallocated block, and DHCP reservations were left
  pointing at it. Deallocate and delete now remove the generated PTR and
  A/AAAA records, disable reverse zones no other allocated network covers
  (configuring the block again re-enables them), and refuse while
  reservations exist. The confirmation dialogs list what is removed,
  disabled and kept before you commit; the old one-liner did not mention
  DHCP at all.
- The linked-zone strip above a network's DNS view showed at most two cards,
  so a /22 with reverse DNS appeared to own one reverse zone when it owns
  four. The strip now shows every linked zone and scope. Two or more reverse
  zones fold into one card of the same shape that opens a list of them and
  names the one the table is filtered to. A narrow-screen rule that silently
  dropped the second card is gone too.
- The update panel's checklist froze at "Verifying signature" and the page had
  to be reloaded by hand to learn the update had finished. The checklist named
  phases the script never reports and knew nothing of the ones it does, and
  once the server restarted the panel fetched the status once and stopped
  watching. The steps now follow the script's real phases, show its own
  message under the active one, keep polling through the restart, and reload
  the page five seconds after completion (or on the Reload now button) so the
  browser picks up the new interface. An upgrade that starts from an older
  release still runs that release's panel, so this first applies to upgrades
  out of 0.5.0.
- The anomaly score is the Isolation Forest decision value, where negative
  means anomalous, and every chart treated it as a 0..1 badness. The Behavior
  Timeline clamped negatives to zero and kept the highest score per cell, so
  it has drawn a blank grid on every install since it shipped. The gauge drew
  a sliver, the sparklines were flat, "more anomalous than N% of clients"
  was backwards, and "Escalating" was awarded to a device whose score was
  climbing, which is one calming down. All of them now read the sign the
  sidecar writes. The timeline's day labels also clipped ("14d ago" read as
  "4d ago").
- A disabled DHCP reservation could not be deleted, renamed or moved once DNS
  had claimed its address: the delete path tried to release an allocation
  the reservation did not hold and got a 409. Only an enabled reservation
  releases now.
- A GeoIP block on a mixed answer set could name a country that had nothing
  to do with the block, and charged every resolved country's hit counter in
  the Intelligence analytics. Only the blocking countries are reported and
  counted.
- The header showed CPU 0% on a healthy dot when the health read failed. It
  now shows Unavailable with an Unknown dot and drops the stale reading.
- The Users page clears a revealed password or token when its dialog closes.
- The address breakdown counted the current page instead of the network.
- Four hover states never painted because their color variable was
  undefined.
- Custom DHCP options were stored and shown but never written to dnsmasq.
  They are now emitted by code with the type they were defined with.
- A host whose DHCP lease lapsed while it stayed online (a static address set
  by hand, another DHCP server, a restored lease file) kept its old lease name
  on the rogue row until it had been offline for an hour, which never came.
  The lease name now goes the moment an online host loses its lease, or when
  an absent host returns as a rogue still carrying a retained name. The
  device's own name stays visible as DHCP fingerprint evidence.
- After signing in, users return to the view they were on.
- The client and server had drifted copies of the CIDR math: the client's
  /31 and /32 usable range was wrong and garbage parsed to a plausible
  number. Both tiers now share one core.
- The IPv6 parser accepted a dotted quad before `::` and folded it onto a
  different valid address.

---

## v0.4.18 — 2026-09-07

```yaml
min_from: "0.4.17"
breaking: true
security: false
```

### Breaking changes

This release removes the legacy `ip_addresses.status` field in favor of the
new canonical allocation state and source model. Integrations that depend on the
old field or its status semantics must be updated, and upgrades with ambiguous
DNS or DHCP claims require operator reconciliation before migration can
continue.

If your system has a conflict with the new allocation model you will be warned
during upgrade. The upgrade will not go forward and you will be given a set of
instructions to reconcile the conflicts. This should be a rare occurrence but
I was not able to guarantee recent CIDRella versions would completely guard
against the possibility.

A manual A record may name a configured gateway without taking ownership of
it; the address stays `gateway`. A CIDRella service address is an ordinary
host address and is allocated as `static_dns` by its A record. DHCP
Reservations and leases on protected or static-DNS addresses are still
rejected.

### New

- The `system` allocation is limited to the network number and broadcast
  address (schema 63). A gateway row that was classified `system` becomes
  `gateway`, a service address with an enabled manual A record becomes
  `static_dns`, and a `system` row with neither becomes `unassigned` while
  keeping its liveness and learned MAC.
- Gateway intent is stored per network as `first`, `last`, `custom` or `none`
  (schema 64) and returned as `gateway_policy` beside the resolved
  `gateway_address`. Dividing a first- or last-usable network gives every
  child the same policy and computes each child's own endpoint. Merging
  compatible children keeps it. Changing the global Network Defaults later no
  longer alters an existing network's gateway. Existing rows are marked
  `custom` when they have a gateway and `none` when they do not, and the
  startup reconciler promotes a literal first- or last-usable address to the
  matching policy.
- Divide, carve and merge run through one preview-and-execute planner. The
  preview returns the resolved target networks, gateways, scope and pool
  lineage, exact conflicts and a dependency token. Execution accepts that
  token and refuses it when a relevant network, DHCP, DNS, lease, reservation
  or allocation fact changed in between. Conflicts are resolved by naming
  exact record identities from the preview, not with a blanket force flag.
  Reservations and leases move to the resulting network instead of being
  deleted or left detached. Carve remainders can be merged back when their
  union is one exact CIDR.
- DHCP scopes own explicit pool intervals (schema 66), returned as `pools` on
  the scope. The mask, router and broadcast options come from the target
  network, so a child scope never keeps its parent's mask, broadcast or router.
  Merging children whose scope policies differ returns a
  `dhcp_scope_policy_conflict` instead of keeping the policy of whichever scope
  came first in the request.
- Generated DNS and DHCP configuration is tracked as desired and applied
  generations (schema 65). A network mutation can succeed in the database
  while its configuration is still being written; pending work is retried and
  resumed after a restart.
- A scan belongs to the topology revision that started it (schema 68). A scan
  still running when its network was divided, merged or changed has its
  results discarded instead of writing stale ownership back into the new
  networks.
- IP allocation now has one canonical state and transition boundary across
  Networks, DNS, DHCP, imports, scans, and passive liveness. The legacy
  `ip_addresses.status` storage field is removed by schema 58. Schema 59
  enforces that interface context is present only for IPv6 link-local identity
  and retains DHCPv6 DUID/IAID fields for future live adapters.
- Upgrades from schema 54 inventory ambiguous claims before mutation and write
  a mode-600 reconciliation report. Interrupted reconciliation is retried on
  the next startup. Multiple enabled manual A or AAAA names for one IP block
  migration until one address record remains and the aliases are CNAMEs.
- A blocked update now names every conflicting host, record, DHCP Reservation,
  lease, or scope and explains the required administrative choice. CLI updates
  print the protected report path. The web update panel can download reports
  on versions that include lifecycle-report support; an automatic rollback to
  v0.4.17 requires reading the same report from the CLI because that older UI
  predates the download control.
- Pi-hole import rejects the entire batch when more than one A record targets
  the same canonical IP. The response lists every affected record and explains
  the CNAME remediation, so the source can be corrected and imported later.
- Learned dynamic and rogue metadata now retires after one continuous hour
  offline. A temporary offline edge clears the active rogue flag but preserves
  the reason and observations until retirement. Static administrative
  assignments keep observations until the assignment is removed.
- DNS tables show record provenance as Source. They no longer infer IP
  allocation Type from `dns_source`; allocation labels come only from the
  server's canonical lifecycle projection.
- UI and documentation now consistently distinguish a DHCP Reservation, a
  static DHCP client-to-address binding, from an IP Reservation, an
  administrative hold with no DHCP client identity. Canonical Type labels use
  those exact terms while stored states and API identifiers remain unchanged.
- Every non-reserved IP row in the DHCP table now offers **Add DHCP
  Reservation**. The dialog carries over the row's network and IP plus any
  known MAC address and hostname.
- Network, DNS, and DHCP IP-row context menus now consistently offer **Probe
  Now**, including protected network or broadcast addresses and managed DNS
  rows. The Network table no longer offers **Create DHCP Scope** from an
  individual IP row; scope creation remains available from the Grid view.
- Forward A-record context menus now offer **Add CNAME**. The existing A
  record's fully qualified hostname is pre-filled as the CNAME target.
- Managed IPv4 reverse zones now contain one PTR row for every usable address
  in subnets up to 65,536 usable addresses. Each row shows the canonical DNS or
  DHCP hostname when one exists and the IP address itself as a generated
  placeholder otherwise. Startup reconciliation fills gaps left by older
  releases and repairs stale generated rows without overwriting an
  operator-created PTR override. Larger reverse zones remain supported without
  full placeholder materialization.
- Lifecycle diagnostics are available from localhost deep health and the
  authenticated metrics API, including allocation counts, scope conflicts,
  online rogue hosts, retirement actions, and reconciliation outcome.
- **The Anomalies page is now a pattern-based triage view.** Flagged clients
  are classified by the shape of their score history, escalating, recurring,
  resolved one-off, or still learning a baseline, so a host that is genuinely
  getting worse is separable from one that spiked once and recovered or from a
  recurring scheduled job. Selecting a client opens the detector's per-window
  history as a timeline rather than a single current score, alongside a score
  gauge, an hour by day behavior heatmap, per-signal trend charts, and the
  client's standing against the network percentile. A new
  `GET /api/anomalies/events` endpoint backs the view. The existing `/active`
  endpoint returns only currently-unresolved rows, which hid recurring and
  resolved anomalies between occurrences.
- **Anomaly detection is keyed by MAC address** wherever a current DHCP lease
  makes one known, falling back to the IP for statically configured hosts
  (schema 60). Scores, learned models, and the whitelist all follow the device,
  so a device that takes over an IP no longer inherits the previous holder's
  learned baseline. Existing rows are backfilled against the current lease
  table, which is a best-effort approximation rather than an exact one because
  historical lease-to-IP mapping is not retained.
- **Device fingerprint changes are recorded instead of overwritten in place**
  (schema 61). A MAC that suddenly reclassifies to a different device type, OS
  family, or vendor class is a strong tell for spoofing or for a rogue device
  taking over a trusted address, and that history is now kept per changed
  field. The DHCP parameter request list is deliberately excluded, since it
  varies between transactions on the same device and would be too noisy to be
  useful.
- Anomaly detection mechanics and UI have received a much-needed overhaul.

The disposable-appliance live DHCP matrix and the full pre-release security
pipeline remain release gates and are intentionally deferred until DHCP can be
enabled on a test interface.

---

## v0.4.17 — 2026-08-19

```yaml
min_from: "0.4.15"
breaking: false
security: false
```

A correctness release, plus the work needed to keep category blocking usable as upstream feeds keep growing. Several rules that the appliance enforces in more than one place turned out to disagree with themselves, and the disagreements were doing real damage: an address with what is now called an IP Reservation could stay flagged as a rogue device indefinitely, an address could silently lose its hostname while its DNS record still pointed at it, and the updater could proceed with its disk-space check and all four of its upgrade guards quietly disabled. Separately, the Malware blocklist category had stopped refreshing entirely because the feed outgrew a hardcoded download limit. Schema migrates forward to **version 54**. No breaking API changes.

### New
- **Service accounts with API tokens.** Settings > Access > Users can now create an account of type **Service account**, for a machine rather than a person. It has no password and is refused at the login endpoint outright; it authenticates only by presenting an API token as `Authorization: Bearer cidr_pat_...`. Tokens are issued per account from the same screen, carry that account's role and nothing more, and are **shown once at creation**: only a SHA-256 hash is stored, so the database never holds a working credential. Each token can be revoked individually without disturbing the account or its other tokens, and the list shows when each was last used. An expiry of **0 days means never**, which is the right default for an unattended poller that has nobody to renew it; any other value sets a hard expiry. The account's role is re-read on every request, so a role change or a deletion takes effect immediately rather than at the next token issue.
- **Maximum feed size is now an operator setting.** Settings > Filtering > Categories gains a "Max Feed Size (MB)" field, default **128**, range 1 to 2048. It caps a single category download, so a category pointed at a runaway or hostile source URL still cannot fill the disk. The old ceiling was hardcoded at 20MB, which is what made the Malware category fail (see Fixed).

### Changed
- **Category blocking scales to feeds of millions of domains.** Upstream lists outgrew the previous design: the Block List Project malware feed passed 51MB and 2.65 million entries in 2026, up from around 5MB for most other categories. Three things changed. Feeds are **streamed and parsed line by line** rather than buffered whole, so importing one no longer holds a 51MB string plus two multi-million-element arrays in memory at once, and peak memory during a refresh dropped from roughly 790MB to under 200MB. Domains are **written in batches** with the event loop released between them, so a refresh no longer freezes DNS for about four seconds in a single transaction; the longest uninterrupted pause is now around 60ms. And domain lookups **read from SQLite instead of an in-memory map**, which removes a hard ceiling at 16,777,216 domains where the resolver would have started throwing, drops several hundred MB of permanent memory, and makes allowed-domain edits and category toggles instant because there is no longer a map to rebuild on every change (that rebuild had grown to about 2.8 seconds). A lookup costs roughly 4 microseconds including the subdomain walk, against a hot path that already reads SQLite per query.
- **Blocklist refreshes skip unchanged feeds.** Each category now records the feed's `ETag` and `Last-Modified` and sends them back as a conditional request, so a scheduled refresh of an unchanged feed completes in milliseconds with no download, no parse and no database writes. Feeds are also requested compressed, which takes the malware list from 51MB to 17MB on the wire. Previously every scheduled refresh re-downloaded every enabled feed in full.
- **A refresh can no longer leave a gap in blocking.** The old refresh deleted a category's domains and then re-inserted them inside one transaction. Domains are now staged first, applied to the live table before anything is removed, and only then swept, so a domain present in both the old and new feed is never momentarily absent. A refresh that fails partway leaves the previous list completely untouched instead of a partial one, and a feed that downloads but parses to zero valid domains is refused rather than being allowed to empty the category.
- **DNS names are stored in a single canonical form.** Record names are lowercased and no longer keep a redundant copy of their own zone suffix, and zone names are lowercased. A one-time migration rewrites existing rows. **This is visible in the UI**: a device that reported its own name in mixed case, such as `S24-Ultra`, now displays as `s24-ultra`. DNS itself is case-insensitive so nothing resolves differently, and the name shown was already being lowercased everywhere it was compared. The reason for the change is in the Fixed section below: the two spellings were the bug.

### Fixed
- **The Malware category can be refreshed again.** It failed with "Response too large" and stayed empty. Category downloads were capped at a hardcoded 20MB and the Block List Project malware feed had grown to 51MB, so the guard was doing its job against a limit that upstream had outgrown. Raising the number alone would not have been enough: the old code buffered the whole feed into a single string, which JavaScript refuses to do beyond 512MB, and loaded every domain into a map that fails hard past 16.7 million entries. Both limits are gone (see Changed), and the remaining ceiling is the operator-configurable feed size, defaulting to 128MB. Any category whose feed exceeded the old limit was affected; malware is the one that actually crossed it. The error message now names the feed's actual size, the current limit and the setting to raise, instead of a bare "Response too large".
- **An address with an IP Reservation or static assignment could stay flagged as a rogue device forever.** Whether an address counts as claimed was decided in two places, and they used different rules. The scanner honored the administrative declaration, the passive DNS watcher did not. Creating an IP Reservation does not clear an existing rogue flag, so if an address was flagged first, only a scan would clear it, and on a subnet the scanner does not cover no scan ever comes. The address list showed rogue ahead of the legacy locked state, so the row read as ROGUE indefinitely. Both paths now ask the same question.
- **An address could lose its hostname while its DNS record still pointed at it.** A startup task removes hostnames whose DNS record has gone away. It rebuilt the expected name by joining the record name to its zone, but names arriving from DHCP Leases and DHCP Reservations were stored exactly as the device reported them, so a device calling itself `S24-Ultra` produced a name that never matched the lowercased form the rest of the system uses. The record was present and correct, and the hostname was stripped anyway. Storing one canonical form (see Changed) removes the mismatch rather than papering over it at each comparison.
- **The updater's disk-space check could pass when the disk was full.** On a host whose `/opt` device has a long name, such as an LVM path, `df` wraps its output onto a second line and the check read the use percentage instead of the free megabytes. The comparison then failed in a way that neither the error trap nor `set -e` catches, so the update proceeded regardless and ran out of space partway through extraction. It now uses the shared preflight check, which asks `df` for guaranteed single-line output.
- **The updater could disable every upgrade guard at once.** The running version was read with a helper that returned the literal string `unknown` if it could not locate a working Node binary, and `unknown` switches off the pre-signature downgrade guard, the major/minor guard, the post-signature downgrade guard and the `min_from` skip-upgrade gate together, so the update proceeded unconditionally. The read now falls back to parsing `package.json` directly, so it succeeds even where no usable Node exists, and `unknown` once again means only what it should: there is no version to read.
- **The installer could install a build for the wrong processor architecture.** Releases through v0.4.15 shipped arm64 alongside x64, and `install.sh` matched any tarball and took the first one, so pinning an older version with `--version` on an ordinary amd64 machine could fetch the ARM build. Its signature matched, so verification passed and the install completed, leaving an appliance whose native modules cannot load. The installer now selects by architecture and derives the signature from the file it actually chose.
- **The MAC vendor database download had no size limit and no timeout.** It fetched the Wireshark manufacturer file and read the whole response into memory in one piece, with nothing bounding either how large that response could be or how long the request could hang. A broken or hostile upstream could therefore stall the refresh indefinitely or hand back an unbounded body. It now goes through the same guarded download path the blocklist feeds use, with a 30 second timeout and a 32MB ceiling against a real file of roughly 5MB, and it is read a line at a time rather than buffered whole. The address that file is fetched from has not changed and was never operator-controlled, so this was never a redirection risk.
- **Searching the blocked-domain list was slow on large categories.** Every search ran two full passes over the domain table, one purely to produce a result count, and with the malware category at over 2.6 million entries that count alone blocked the server for up to 400ms per search. The count is gone: the search now fetches one row beyond the page to decide whether a Next button should be live. A search that matches something is 70 to 400 times faster; a search that matches nothing is about twice as fast, because it still has to read the whole list to be sure. **The results pager now shows "Page 3" rather than "Page 3 of 12"**, since an exact match count cannot be produced without the pass that was removed.
- **A Pi-hole import could give one address a second hostname, which the DNS page refuses.** The DNS page has always rejected pointing a second name at an address already named by a DHCP Reservation, an active lease, or another A record, and tells you to add a CNAME instead. The importer skipped that check, so a file could quietly create what the UI forbids. It is now applied to imports as well. An import's own records are not judged against each other, so a file that deliberately maps one address to two names still imports, and re-importing the same file still works.
- **A Pi-hole import could create a CNAME that the DNS page refuses.** The importer only checked that a CNAME's target looked like a valid domain, so a file could land a CNAME in a local zone pointing at an arbitrary external host, or at a name that does not exist anywhere. The DNS page has always required a CNAME target to be fully qualified, inside the zone it is being written to, and already present there as an enabled A or CNAME record. Imports now apply the same three rules. A file's own records count as present, so a CNAME whose target is defined further down the same file still imports.
- **A failed import now reports every problem at once, and imports nothing.** Validation used to stop at the first bad record, so fixing a file meant re-uploading once per problem. The response now lists every record it could not accept, with the reason for each, and a structured `problems` array alongside the message. Nothing is written when anything is wrong: a partial import leaves you guessing which half landed.
- **The password rule was enforced at first-run setup but not when changing a password.** Creating the initial admin required an uppercase letter, a lowercase letter and a number. Changing a password afterwards checked only the length, so the policy could be escaped seconds after install by setting something like `aaaaaaaa`. The first-run wizard also checked only the length client-side, so a password it appeared to accept was rejected only after submit. All three now apply one rule, and the wizard fetches that rule from the server and shows it under the field rather than restating it.
- **An update could roll back a healthy install after you changed the web port.** The updater worked out which port to health-check after switching slots by reading the database through the `sqlite3` command-line tool, which the installer has never installed. That lookup therefore always failed silently and the updater probed 8443 regardless of what was configured. If the port had been changed in the UI to anything other than 8443 or 443, the post-switch health check could not reach the appliance, judged the new version broken, and rolled back a slot that was working. It now reads the setting with the bundled Node runtime, the same way the rest of the update does.
- **A failed update could leave the appliance down instead of rolling itself back.** The A/B design exists so a bad release is undone automatically, and there were two holes in that. First, if the new version failed to *start* at all, rather than starting and then failing its health check, the updater aborted at the restart itself and never reached the health verification step that triggers the automatic rollback, so the appliance was left pointing at the broken version. That left an odd asymmetry: a new version that came up unhealthy was rolled back correctly, while one that could not start at all, the more likely failure, was not. Second, a version that cannot start is restarted repeatedly by the service manager, and that quickly exhausts a rate limit which applies to the *service* rather than to the version, so it went on to block the rollback from starting the known-good version being restored. The updater now treats a failed restart as a health failure and rolls back through the normal path, and clears that rate limit before restoring. `cidrella-rollback` clears it too, since it is run precisely when a version is crash-looping. DNS and DHCP were never affected either way: dnsmasq is a separate service that updates never restart.
- **An address with a manual A record could show as available.** In the subnet address list, an address that had a DNS record but no stored row of its own was built as a placeholder that declared itself to have no static DNS, which suppressed the lookup that would have found the record. The same address seen through the DHCP scope view showed correctly. Both now agree.
- **The scanner status chip could show three different states at once.** With a scan queued but not yet started, the chip label read "Scanner pending", the tooltip on that same button read "Scanner Active", and the status dot showed OK. Pending is now a state of its own and all three agree.
- **Host details showed a different hostname than the row you clicked.** The address table strips the subnet's own domain from a hostname, so `laptop.home.lan` displays as `laptop`. The host details dialog showed the full name, so the same device appeared under two names one click apart.
- **A subnet with no name rendered as "10.0.0.0/24 — undefined"** in the network and VLAN settings pickers.
- **The DHCP scope dialog accepted a pool whose start was after its end** and submitted it, where the network wizard caught the same mistake with a clear message. It is now rejected before submit, with the reason.
- **The footer's last-sync time had no days bucket**, so twelve hours after a sync it read "30h AGO" rather than "1d ago", and an unreadable timestamp rendered "NaNh AGO".
- **Domain fields accepted values that are not domains.** The shared name check only required a value to start and end with a letter or digit with letters, digits, dots and hyphens in between. That let through three shapes DNS has no meaning for: an IP address such as `10.0.0.1`, a name with an empty label such as `sub..evil.com`, and a label longer than the 63 characters DNS permits. The consequence worth naming is the first one: a dotted-quad typed into a subnet or scope domain name was written into the generated dnsmasq configuration as though it were a name. All fifteen places that validate a domain now apply one rule and reject all three. Deliberately unchanged: a single-label name such as `lan` or `local` is still accepted, because `domain=lan` is a legitimate configuration that existing installs use, and mixed case is still accepted because DNS is case-insensitive and names are already normalized when stored.
- **The allowed-domain list accepted a domain of any length**, where every other route caps names at 253 characters.
- **`folder_id` was validated three different ways** across the routes that accept it, so the same request could be accepted by one and rejected by another. All three now apply one rule, and all three now check that the folder actually exists.
- **A subnet could be given VLAN ID 0, which is not an assignable VLAN.** 802.1Q reserves 0 for priority tagging, so the usable range is 1 to 4094, and that is what the VLAN table and every VLAN form already enforced. Subnet create, update and divide checked 0 to 4094 instead, so a subnet could be stamped with a VLAN ID that no VLAN record is allowed to exist for, and two such subnets then reported colliding with each other on it. All of them now share one check. The UI never offered 0, so reaching this needed a direct API call, and any existing row is left as it is until you next save the subnet.

### Upgrade notes
- **Schema migrates forward to version 53**, normalizing stored DNS names (`052`) and reworking blocklist storage for large feeds (`053`). Both are forward-only, and `052` is idempotent. Existing zone names, subnet domain pointers and record names are rewritten together, so nothing is left pointing at the old spelling.
- **Blocked-domain lists are re-downloaded once after upgrading.** Migration `053` rebuilds the domain table in a more compact form (roughly half the disk per domain, and faster to search) and recreates it empty rather than copying millions of rows through the upgrade, which would have stalled the first boot. The table holds nothing but data fetched from upstream feeds, so the scheduler simply refetches every enabled category about ten seconds after the service starts. **Category blocking is inactive for those first few seconds**, and for as long as the downloads take on a slow link. Your allowed-domains list is operator data and is not touched. The migration itself is quick: measured at 0.17s against a database holding 2.65 million domains.
- **Database file size after this release.** On a fresh install expect roughly 155MB once the malware category has downloaded: about 90MB of domains and about 65MB of working space that each refresh reuses rather than growing. On an upgraded appliance the file does not shrink, because SQLite returns freed pages to its own free list instead of returning them to the filesystem. A box that was holding the old 2.65-million-domain table stays at its previous size (around 317MB in testing) and then reuses that space for subsequent refreshes, so it stops growing rather than getting smaller. Reclaiming it needs a manual `VACUUM`, which is not run automatically because it rewrites the whole database and needs roughly double the space while it works.
- **A stored domain that was never valid is now refused when you next edit it.** The tighter check above runs on write, not on existing rows, so nothing breaks on upgrade and no stored value is rewritten. If an appliance is holding a domain field containing an IP address, an empty label or an over-long label, that record keeps working exactly as before until someone saves it, at which point the save is rejected with the reason. Such a value was already producing a dnsmasq directive that meant nothing, so the rejection is surfacing a pre-existing problem rather than creating one.
- **No breaking API changes** and no manual config changes required.

---

## v0.4.16 — 2026-08-05

```yaml
min_from: "0.4.15"
breaking: false
security: false
```

A feature release on top of the v0.4.15 resilience base: encrypted DNS forwarding, DNSSEC validation, rogue-DHCP detection, passive device/OS fingerprinting, an authoritative-only mode, and a consolidated DNS-forwarding settings UI. Schema migrates forward to **version 51**. No breaking API changes. **Hosts must be on v0.4.15 to upgrade directly.** Older hosts upgrade to v0.4.15 first (see Upgrade notes).

### New
- **Manual device-fingerprint reset.** `DELETE /api/devices/:mac/fingerprint` (and a "Reset to detected" button in the host-info popup) removes an operator override so the device re-identifies automatically on its next DHCP lease. Previously a manual classification was permanent.
- **Encrypted DNS forwarders (DoT / DoH).** CIDRella can forward upstream queries over DNS-over-TLS or DNS-over-HTTPS. An in-process stub (no external daemon, no stubby/dnsproxy) relays to the chosen resolver and dnsmasq points `server=` at it instead of plaintext IPs. Ships preset **unfiltered** resolvers: Cloudflare, Google, Quad9 (the unfiltered `9.9.9.10` tier, *not* the malware-filtered `9.9.9.9`), and AdGuard, plus custom hostname/address/DoH-URL entry. **Fails closed**: any encrypted-path error returns SERVFAIL rather than silently dropping to plaintext, surfaced via `/api/health/system` and the settings UI. DNSSEC validation keeps working end-to-end through the tunnel. New `GET/PUT /api/dns/encryption` routes.
- **DNSSEC validation.** A UI toggle enables dnsmasq DNSSEC validation against the root trust anchor. The DNS proxy gained a per-LAN-address TCP listener so large/signed answers and validating-stub resolvers (DO bit, TC fallback) work while blocklist + GeoIP filtering stay in place. dnsmasq starts with `dnssec-no-timecheck` to survive boot-time clock skew; a timesync watcher enables system NTP and SIGHUPs dnsmasq exactly once to switch it to enforcing signature timestamps. `install.sh`/preflight enable NTP as root, and a polkit rule lets the service account call `timedatectl set-ntp true` at runtime.
- **Rogue DHCP server detection.** A scheduled probe broadcasts a DHCP DISCOVER per LAN segment and flags any server that answers and isn't CIDRella's own or on the user allowlist. Pure UDP (no raw socket or extra capability) and sends only DISCOVER, so no lease is consumed. Degrades gracefully if `:68` can't bind. The header dnsmasq + Ops chips turn **yellow** (not red) on unacknowledged rogues, and the Ops popover links straight to the System tab.
- **Passive device / OS fingerprinting.** Because CIDRella is the DHCP server, it now identifies each client's device type and OS family for free by tailing dnsmasq's `log-dhcp` output, reconstructing transactions by xid to capture DHCP option 55 / option 60 / hostname per MAC, then classifying offline (option signatures + hostname patterns + MAC OUI vendor, with a confidence boost when ≥2 signals agree). No active scanning, no raw sockets. Surfaced as a **Device** column in the IP table and a right-click **"More info"** host-metadata popup; operator overrides (`PUT /api/devices/:mac/fingerprint`) survive later DHCP recaptures.
- **Authoritative-only mode.** A new "Do not provide recursion" option makes CIDRella answer only for its own zones and stop forwarding external queries (all `server=` lines omitted, encrypted stub stopped). Category blocking and GeoIP toggles lock off with a toast explanation while it's active, since those only apply to forwarded queries.
- **Offline host detail retention.** A new setting under Settings > General > Naming & Scanning controls how long a dynamically assigned address keeps what CIDRella learned about it (MAC, hostname, vendor, device type) once the host has gone offline. Default is 7 days, matching IP lifecycle history. Previously nothing ever cleared it, so an address that had not been seen in weeks still displayed a MAC and a device. Addresses an admin declared are exempt and keep their details until the declaration is removed: those with a static DNS record, a DHCP Reservation, or a manual locked/assigned status now called an IP Reservation. Vendor and device need no separate handling because both are derived from the MAC when the page renders, and a manual device override is stored against the MAC, so it returns intact if that host comes back.

### Changed
- **Release tarball contents are now allowlisted, not deny-listed.** `scripts/` staging is driven by `scripts/release-files.txt`, which names exactly the 25 paths an operator or the appliance needs (installers, updater/recovery entry points, wrappers, both minisign pubkeys, shared shell libs, and the systemd/polkit/sudoers/logrotate assets). The previous deny-list failed open: any new dev script shipped unless someone remembered to exclude it, and four build-only tools were doing exactly that. The build now also fails if an allowlisted path goes missing, so a rename can't silently drop a runtime file.
- **Release builds and CI no longer execute dependency install scripts.** `npm ci` now runs with `--ignore-scripts` in the release staging install and in CI, so a compromised dependency cannot run code on the machine holding the signing key. This is the delivery vector used by the September 2025 npm attacks (the Shai-Hulud worm shipped its credential stealer in a `postinstall` hook). Safe because no CIDRella dependency needs a build step: better-sqlite3 13 and @duckdb/node-api ship prebuilt binaries. A new build guard (`scripts/check-install-scripts.js`) fails the build if any staged dependency ever declares `preinstall`/`install`/`postinstall`, since npm skips such scripts silently and the breakage would otherwise appear as an unexplained runtime error.
- **Runtime and dependency refresh.** Bundled Node updated to 24.18.0 (security line). Cleared npm audit advisories: axios and form-data (client, high) and body-parser (server, low). Major upgrades: better-sqlite3 13 (prebuilt binding layout; the updater and build now accept it), @duckdb/node-api 1.5.5, and Pinia 4. Routine minors: Vite 8.1.5, Vue 3.5.40, Vue Router 5.2, helmet, express-rate-limit. PrimeVue is deliberately held at 4.5.5 (with @primeuix/themes 2 and primeicons 7), exact-pinned rather than caret-ranged. PrimeVue 5 added client-side license enforcement that paints a watermark unless a signed key is registered and renewed yearly, so the release build now refuses to offer those three majors.
- **System-config routes moved to a dedicated `system:read`/`system:write` permission scope.** The interfaces and app-settings routes previously borrowed the IPAM `subnets:*` scopes, which would have silently granted settings/interface writes to any future role given `subnets:write`. Every role keeps read access (as before); writes remain admin-only. No behavior change for existing roles.
- **Apply-coupled settings keys removed from the generic settings API.** `dnssec_enabled`, `dns_no_recursion`, `forwarder_encryption`, `forwarder_encrypted_upstreams`, `rogue_dhcp_detection_enabled`, `rogue_dhcp_probe_interval_min`, and `dns_upstream_servers` are no longer writable via `PUT /api/settings`. Their authoritative routes (which persist AND apply) are the only write paths. A bare settings write could previously store a value (e.g. `forwarder_encryption=tls` with no stub running) that a later unrelated config regen would apply, breaking DNS forwarding.
- **GeoIP IP/CIDR allowlist entries are stored in canonical form** (host bits masked, explicit prefix, IPv6 compressed) so duplicates by spelling (`10.5.5.5/8` vs `10.0.0.0/8` vs `010.0.0.0/8`) collapse to one entry. Existing rows are canonicalized (and same-network duplicates merged) automatically at startup.
- **Settings › Filtering is one flat sub-tab layer.** The inner tabs that used to nest inside Categories and GeoIP were promoted to siblings: Categories | Search | Allowed Domains | GeoIP Rules | Allowed IPs | Anomalies. Old deep-links keep working.
- **Unified status indicators.** All status dots and badges now share two components driven by the theme-safe status tokens, with a text/ARIA label on every indicator (previously several were color-only) and a hollow-ring shape for idle/off states so state survives grayscale. Warning-count badges follow their chip's severity (yellow for warnings; red reserved for errors) instead of always showing red.
- **Empty tables show designed empty states** (icon, explanation, and an action button where one is obvious) instead of a bare "No X found." line.
- **Consolidated DNS forwarding settings.** "Upstream Forwarders" and the former standalone "DNS Encryption" card are now one card: a Plaintext / DoT / DoH mode selector swaps the plaintext IP list for the curated provider picker, with a single Save that writes both concerns.
- **Rogue DHCP events record the relay that forwarded the offer.** The probe never read `giaddr`, the field that names the relay agent in the path. Without it, a genuine second DHCP server and CIDRella's own offer returning through a relay that rewrote the server identifier look identical in the events table. The relay address is now stored per event and the page shows a "Via relay" column reading either that address or "direct".
- **"Blocklists" renamed to "Category Blocking"** in the navigation for clarity.
- **Single shared allowlist for category + GeoIP blocking.** The allowlist (extracted into a shared component, now also a tab on the GeoIP page) is one global allowlist that exempts a domain from **both** category blocking and GeoIP. Previously it exempted only category blocking.
- **Theme picker in the user menu.** The header user dropdown now has a quick theme switcher (grouped light/dark) alongside the full grid on the Themes page.
- **Interfaces page fixes.** sysfs-based interface enumeration (IP-less interfaces no longer show as "missing"), stale-interface removal, a corrected `ToggleSwitch` binding, and a dark-mode CSS token regression fix.
- **arm64 builds discontinued.** Releases are linux-x64 only from this version; v0.4.15 was the final arm64 release. The installer and updater now refuse on arm64 hosts instead of fetching a tarball whose bundled native modules (better-sqlite3, DuckDB) cannot load on that architecture.

### Fixed
- **Saving Filtering settings no longer fails with a validation error.** The blocklist settings endpoint demanded a JS boolean and an integer schedule while the UI (correctly) sends `'true'`/`'false'` strings and named schedules (`off`/`6h`/`12h`/`daily`/`weekly`). Every save from that page was rejected.
- **Backend boot no longer restarts dnsmasq when nothing changed.** The config writers now detect no-op regenerations, so a clean service restart leaves dnsmasq (and DNS/DHCP service) untouched instead of blipping it up to three times; dnsmasq is still started if it's found down.
- **dnsmasq no longer restarts every few seconds on an active network.** Each zone config file carries the zone's SOA serial in a header comment, DHCP lease churn bumps that serial continuously, and change detection compared the generated file byte-for-byte. A purely cosmetic comment edit therefore counted as a config change. On a busy LAN this restarted dnsmasq roughly every 18 seconds (about 4,800 times a day), flushing the DNS cache on each one and holding the cache hit rate near zero. Change detection now compares only directive lines, which is all dnsmasq reads from the file. The file is still rewritten so the comment stays accurate. Present since v0.4.15.
- **A malformed release heading no longer silently drops a release from the signed update manifest.** The manifest generator recognizes release sections by a strict header format, and anything that failed to match was skipped without comment. A single ASCII hyphen where the em-dash separator belongs was therefore enough to omit the release being built from `releases.json` entirely, so every existing installation would keep seeing the previous version as the newest one, while the build's other two version checks both reported success. The same omission also made the release's `min_from` lookup return nothing, which disabled its skip-upgrade gate in the signed `RELEASE.json`. A line that looks like a release header but does not parse is now a hard error that names the line and fails the build, rather than a silent skip. The three build tools that each had their own idea of what a release heading looks like (the version guard, the build script, and the manifest generator) now share one definition, so they can no longer disagree about whether a release exists. Affects the build only, no installed appliance is impacted.
- **The DHCP pool could be set to include the subnet's gateway, and dnsmasq would lease the router's address to a client.** The rule that a gateway must never fall inside a DHCP pool was enforced when resizing a scope and when changing a subnet's gateway, but not on the two other routes that write the very same row: creating or editing a range (`POST`/`PUT /api/subnets/:id/ranges`), and configuring a subnet with an explicitly chosen pool (`POST /api/subnets/:id/configure`). dnsmasq builds its `dhcp-range` directly from that row, so either route could put the gateway into the live pool and a client would eventually be handed the router's own address. The check now lives in one place and every route that writes a pool calls it. An explicitly requested pool is refused. A pool CIDRella derives itself is shrunk to exclude the gateway, the way the subnet-divide path already did. The DHCP scope dialog also used to suggest the subnet's entire usable range when you picked a network from the dropdown, which starts on the gateway for the usual `.1` layout. It now suggests the same gateway-safe pool it already used when opened from a subnet. That derived case also previously only looked at the pool's first and last address, so a gateway sitting anywhere in the middle was missed.
- **The self-signed TLS certificate now carries a subjectAltName.** It only ever had a common name, and browsers have required a SAN since Chrome 58, so the appliance certificate was rejected by name regardless of what the operator did about trust, including installing it into their own trust store. The generated certificate now covers `localhost`, the system's short hostname and its FQDN, and every non-loopback IPv4 address the appliance holds. A CIDRella-generated certificate without a SAN is replaced once, on the first start after upgrading, so a browser exception recorded against the old one has to be accepted again. A certificate you installed yourself is never touched, even if it lacks a SAN, since replacing it would destroy your private key along with it. In that case CIDRella logs what is wrong and leaves it in place. Note this does not remove the browser warning on its own: the certificate is still self-signed, so it still has to be trusted or replaced with one of your own. If a browser refuses to offer the usual exception, that is HSTS from a previous visit, and reaching the appliance by IP is the quickest way in.
- **Rogue DHCP detection could stop running silently and stay stopped until the service restarted.** The probe guarded itself with a single "in progress" flag that was set before the socket existed and cleared only on the normal completion path, so anything that threw in between (enumerating interfaces, reading the authorized-server list) left the flag stuck on. Every probe after that returned "skipped" and logged nothing whatsoever, so detection would be off with no indication anywhere that it had stopped. The flag is now cleared on every exit path including the failure ones, a stalled probe is reclaimed instead of being honored forever, a watchdog forces completion if a run ever hangs past its listen window, and every skip is logged with the reason. Present since the feature shipped.
- **You can now tell a working rogue-DHCP probe from a dead one.** A probe that ran cleanly logged nothing at all, and the only routine evidence that detection was alive was a warning that appears solely when a rogue is actually found. On a healthy network that is indistinguishable from a probe that has not run in weeks. `GET /api/dhcp/rogue/status` now reports when the last probe ran, its outcome, any error it hit, and whether probing has gone stale relative to the configured interval, and the page warns when detection is enabled but nothing has probed recently. A manual probe that gets skipped now says so instead of reporting a successful scan that found nothing.
- **CIDRella no longer flags its own interface addresses as rogue devices.** The appliance scans the networks it is attached to, so it probes its own addresses and they always answer, which looked exactly like an unknown host squatting on an address nothing had been assigned. It only stayed hidden for the interfaces that happen to carry a DNS record, since a manual A record already counted as a claim, so on a multi-homed box the interfaces without one were reported as rogues indefinitely. Both the scanner and the passive DNS path now treat an address the appliance holds as claimed, and such addresses display as **system** with a "This CIDRella interface" note. Rows already mislabelled read correctly immediately rather than waiting for the next scan to clear the flag.
- **MAC addresses are recorded for scanned and passively seen hosts, including rogues.** The scanner parsed arping's reply with a pattern that only matched one of the two arping implementations, the one that prints the MAC in square brackets. On a host running the other one, which prints it bare, every MAC was silently discarded even though arping had reported it. Nothing downstream recovered it either: a successful arping skips the ICMP fallback, and arping does not populate the kernel neighbour table, so the ARP-table lookup that exists for this purpose had nothing to find. The parser now accepts either format. Separately, the passive path that records hosts from DNS queries never looked up a MAC at all, so rogues discovered that way had none. It now reads the kernel ARP table, which normally holds an entry for a host that just sent a query. This matters most for rogue addresses: an address CIDRella never assigned is exactly the one an operator has to physically track down, and the MAC is what makes that possible. Off-link hosts still show no MAC, which is correct, since the only address ARP could offer for those is the gateway's. Present since v0.4.15.
- **Hosts that have left the network no longer show as online indefinitely.** DHCP lease sync marked every address in dnsmasq's lease file online on every read, treating "holds a lease" as "is present". A DHCP Reservation reaches that file with an infinite expiry, so it never aged out, and because any device renewing its lease rewrites the file, the sync re-asserted liveness within seconds of the scanner having correctly marked the host offline. On a busy network that happened continuously: a laptop that left in the morning still read as online that evening, and the same write bumped "last seen" each time, so that column reported the age of the lease file rather than the last sighting. Liveness is now owned only by the two things that observe it, the active scanner and the passive DNS watcher, and lease sync is limited to what it actually knows, which is the assignment. The staleness sweep now also covers addresses on subnets the scanner does not probe, so they still go offline. Liveness changes are recorded in IP history, which they were not before. Present since v0.4.15. A manual A record in an enabled forward zone is the operator declaring that an address is in use, but two paths ignored that declaration. The Networks table inferred "rogue" from "online and unassigned" without consulting the static-DNS claim it had already computed for the same row, and the passive path that watches DNS proxy queries checked nothing at all before creating a rogue row, so a host was flagged the moment it resolved anything, even while holding a valid DHCP Lease. The passive path now checks manual A records, active leases, and DHCP Reservations before it flags an address. Rows already mislabelled clear themselves the next time the address is seen, matched on that exact reason so a genuine conflict such as a MAC mismatch stays flagged. Present since v0.4.15.
- **Synthesized DNS responses now echo the client's EDNS OPT** (UDP payload size + DO bit) and carry the correct rcode in the flags word. This fixes a latent bug where blocked / NXDOMAIN / SERVFAIL answers encoded as NOERROR.
- **DoT mode no longer requires a DoH URL.** `doh_url` validation is now scoped to DoH (HTTPS) mode; a custom DoT upstream needs only address + hostname.
- **Encrypted-forwarder error reporting is a 10-minute sliding window** instead of a counter that only reset on save, so the surfaced "recent errors" is actually recent.

### Upgrade notes
- **`min_from` is now `0.4.15` and the v0.4.15 legacy-updater compatibility bridge is removed.** Release tarballs no longer carry the placeholder `duckdb`/`raw-socket` binding files that let pre-bootstrap (v0.4.14-era, pre.4) updaters pass their stale native-binding checks. A host still running one of those updaters gets a clean `min_from` refusal naming the remedy: **upgrade to v0.4.15 first**, then to this release. Hosts on v0.4.15 (or any v0.4.16 pre-release) are unaffected. Their updaters self-bootstrap into this release's updater before any native checks run.
- **Schema migrates forward to version 51**, adding the rogue-DHCP authorized-server allowlist (`047`), the per-MAC `device_fingerprints` table (`049`), the GeoIP IP/CIDR allowlist (`050`), and the rogue-DHCP relay-agent column (`051`). The `048` migration slot is intentionally skipped: it was an interim GeoIP-allowlist table that was superseded by unifying the allowlist into the existing one. Transparent and forward-only.
- **Enabling DNSSEC enables system NTP** and installs a polkit rule scoped to exactly `org.freedesktop.timedate1.set-ntp` for the service account. Validation is lenient on signature timestamps until the clock first syncs, then becomes enforcing.
- **No breaking API changes** and no manual config changes required.
- **arm64 hosts cannot upgrade to this release.** v0.4.15 is the last supported version on arm64; `cidrella-update` on an arm64 host refuses with an explanatory error rather than installing a broken build.

---

## v0.4.15 — 2026-04-19

```yaml
min_from: ""
breaking: false
security: true
```

**Security release. All running v0.4.14 hosts should upgrade.** This release closes every CRITICAL and HIGH finding from the post-ship pentest of v0.4.14 (three security agents + code audit), plus every MEDIUM/LOW that had a cheap fix. No schema change.

The v0.4.14 release is also flagged on GitHub as deprecated in favor of this release; upgraders coming from v0.4.13 or earlier can hop straight to v0.4.15.

### Fixed
- This release contains security, reliability, upgrade, DNS/DHCP/IP lifecycle,
  liveness scanning, dependency, and crash-recovery fixes. The detailed fixes
  are grouped by severity and pre-release validation phase below.

### Fixed: Critical
- **Unauthenticated process-crash DoS on `/api/auth/login`.** In v0.4.14, sending `{"username":"admin","password":{}}` (or any non-string shape for either field) triggered an unhandled promise rejection inside `bcrypt.compare`, which terminated the Node process. Systemd's 5 s restart loop meant one request every ~6 s kept the service 100 % offline. Fixed with strict `typeof` guards at the top of the login and change-password handlers, try/catch around every async code path, and a `process.on('unhandledRejection')` backstop so a future unprotected async handler can't kill the process either.
- **Authenticated dnsmasq config injection via DNS PTR record `name`.** The PTR name was written unescaped into `conf.d/zone-<id>.conf`, so a payload containing `\naddress=/evil.com/6.6.6.6\n` in the name field turned into an arbitrary dnsmasq directive after the next reload, hijacking DNS for any domain served by the proxy. Fixed with a strict PTR-name regex (`^[0-9]+(\.[0-9]+)*$`) at the route validator and belt-and-suspenders at the config writer.
- **Authenticated dnsmasq config injection via DHCP scope option values.** Symmetric problem on the DHCP side: `PUT /api/dhcp/scopes/:id` option values were interpolated raw into `dhcp-scope-N.conf`, letting any `dhcp:write` user push an attacker DNS server to every DHCP client via a newline-injected `dhcp-option=tag:scopeN,6,6.6.6.6`. Fixed with a shared `validateDnsmasqConfigValue()` sanitizer applied in both the route validator and the config writer. TXT record values get the same treatment (v0.4.14 also let a TXT value containing a newline break the zone file and kill DNS+DHCP via the dnsmasq restart loop).

### Fixed: High
- **Unauthenticated setup takeover on pre-first-login hosts.** `POST /api/setup` executed `DELETE FROM users; INSERT …` whenever the `installation_complete` setting wasn't the literal string `"true"`. On testerella that flag was `"false"` even though a seeded admin already existed, so any unauthenticated caller could swap in their own admin. `{"skip":true}` also silently flipped the flag unauthenticated. Fixed by marking the installation complete inside `ensureDefaults()` the moment any user row exists, re-checking the invariant inside the setup transaction (double-winner protection), and returning 409 Conflict when any user is present.
- **DNS + DHCP service DoS via TXT-record newline.** Already covered under dnsmasq injection above.
- **Authenticated DoS via `/api/subnets/calculate`.** Dividing `10.0.0.0/10` into `/30` returned ~60 MB of JSON in one response and hung the host for ~30 s. Now refuses any request that would produce more than 65 536 children with a 400 naming the limit. The child-count check runs before `calculateSubnets()`, so memory never spikes.
- **Type-confusion 5xx leaks on every write endpoint.** Sending `{"mac_address":123,...}` returned `{"error":"mac_address.toLowerCase is not a function"}`; `{"vlan_id":true}` returned a raw SQLite bind error. The global error handler echoed `err.message` verbatim for every 5xx. Fixed two ways in parallel: (1) `typeof` guards at the top of every write handler (subnets POST/PUT, DHCP Scopes and DHCP Reservations, DNS zones + records, blocklists source_url, settings) reject with clean 400s before the crash-bait string methods run, and (2) the global 5xx handler now returns a fixed `"Internal server error"`. The full `err.message` still lands in the server log. 4xx errors still surface their validation messages, because those are what the UI shows to the user. JSON-parse errors are collapsed to `"Invalid JSON body"`.
- **`PUT /api/settings/:key` accepted any JSON shape.** Writing `{"value":{"a":1}}` for `dns_listen_port` persisted `"[object Object]"`, which would fail `parseInt()` at the next restart and bind to port 0. Fixed with a per-key schema (type + range/enum/regex for every editable setting). Invalid values return 400 with a diagnostic message. Bulk and single-key setters share the schema.
- **Authenticated write rate-limiter added.** v0.4.14 had only a login rate-limiter, so a compromised token could fill the DB at unlimited rate. A per-user/IP write limiter now caps POST/PUT/PATCH/DELETE across all `/api/*` routes at 300/min (5 req/s sustained). Plenty for human use, too slow to brick the server. Reads are intentionally unlimited.
- **SSRF in Pi-hole probe/fetch and blocklist source URLs.** Both paths let the server connect to any attacker-supplied URL without hostname-resolution + IP-range checks, enabling internal port scans and (for blocklist) response-body exfiltration. A shared `validateOutboundUrl()` helper now resolves the hostname, rejects loopback/link-local/RFC1918/CGNAT/AWS-metadata/TEST-NET ranges, and the blocklist fetch runs with `redirect: 'error'` so a redirect can't bypass the pre-check.
- **JSON 404 for unknown `/api/*` paths.** v0.4.14 fell through to the HTML SPA index, breaking any API client parsing JSON. A catch-all `/api` 404 handler now returns `{"error":"Not found"}`.

### Fixed: Medium / Low
- **`/api/auth/change-password` now rate-limited.** 10/15 min/IP with `skipSuccessfulRequests:true`. Prevents brute-forcing the current password from a stolen token.
- **`/api/auth/login` limiter no longer locks out valid users.** `skipSuccessfulRequests:true` plus a raised burst of 20/15 min. A legitimate login after a mistyped attempt doesn't count against the lockout. Per-username lockouts were considered and rejected; they let an attacker lock the admin out of their own account.
- **Bcrypt dummy-hash on unknown username.** Login now always runs a bcrypt compare (against a randomized dummy hash) even when the username is unknown, so response-time enumeration (valid ~80 ms vs missing ~10 ms in v0.4.14) no longer works.
- **Unknown-user login attempts are audited.** Previously only wrong-password got an audit row; unknown-user attempts left no trace. Now logged as `login_failed` with `reason:unknown_user` and the truncated attempted username.
- **CNAME self-loop accepted.** v0.4.14 let you create a CNAME whose value resolved back to itself (dnsmasq SERVFAILs but it's still a foot-gun). Now rejected at validation.
- **Cross-forward-zone PTR overwrite.** Creating an A record whose IP already had a PTR pointing at a different forward zone silently rewrote the PTR. v0.4.15 refuses the write with a 409 and a `ptr_conflict` payload; callers can pass `force_ptr:true` to opt in explicitly.
- **Display-string validator on subnet name/description.** Reject `<` `>` and control characters to keep stored data benign even if a future UI surface ever uses `v-html`. No v-html exists today, but the pentest flagged the latent risk.
- **POST `/api/auth/logout`.** Bumps `users.updated_at` for the caller's user, which invalidates the caller's JWT via the existing iat-vs-updated_at check in the auth middleware. Not a true denylist, but equivalent for a single-admin tool and doesn't grow unbounded.
- **MX/SRV/TTL integer range validation.** `{"priority":"high"}` or `{"ttl":"forever"}` now return 400 at the route. v0.4.14 persisted them unchecked and let them reach the config writer.
- **`PUT /api/dhcp/scopes/:id` / POST scope** now validates `domain_name` / `domain_search` / lease_time as strings with domain+escape checks.
- **`ipToLong()` type guard.** Defense-in-depth. Throws `"expected string, got <type>"` if anything non-string slips through a route.

### Additional fixes (caught during pre-release agent sweep)
Re-running the three security agents against v0.4.15 code (before shipping the tarball) found a few items that the v0.4.14 diff introduced or glossed over:

- **writeLimiter was effectively a no-op.** Mounted BEFORE `authMiddleware`, so `req.user?.id` was always undefined in the keyGenerator and every request shared the same IP-fallback bucket that never seemed to increment. Moved the mount below `app.use(authMiddleware)` so user-id keying works and the 300-writes-per-minute cap is actually enforced. Verified live: rapid POSTs now decrement `RateLimit-Remaining` as expected.
- **Logout token invalidation raced the 1-second SQLite timestamp granularity.** Login + immediate-same-second logout left `iat == updated_at`; the `iat < updated_at` middleware check then let the token keep working. Logout now writes `datetime('now','+1 second')` so the next request's token is guaranteed `iat < updated_at`.
- **`routes/folders.js` had its own local `try/catch` that leaked `err.message`,** bypassing the global generic-5xx handler. Removed the local handler and replaced the silent-strip `sanitizeName` regex with `validateDisplayString` from `utils/ip.js` for both `name` and `description` (matches the convention used by subnets / vlans / dns zones / dhcp scopes).
- **`validateDisplayString` now applied to** DNS zone `description`, DHCP scope `description`, VLAN `name`, range `description`, and range-type `name`/`description`. `color` on range-types gets a strict `#RGB`/`#RRGGBB` regex so a later UI that does inline-style binding can't be tricked.
- **Ranges POST/PUT now type-guards `start_ip`/`end_ip`/`range_type_id`** before calling `ipToLong`. A non-string IP previously produced a 500 the generic handler masked; now returns a clean 400.
- **Settings bulk prototype-key 500 fixed.** `SETTING_SCHEMA[key]` for `__proto__` / `toString` / `hasOwnProperty` returned `Object.prototype` and crashed the validator. Switched to `Object.hasOwn()`. No pollution was ever landed, but the 500s were noise and could have drowned real errors.

### Additional fixes (pre.2 respin after real-world deployment)
Pre.1 was published to GitHub and exercised against testerella + production. Four classes of issue surfaced that pre.2 rolls up.

- **Port-coercion bypass on `PUT /api/interfaces/config`.** The ship-gate api-security-tester found that `{"https_port":[443]}` executed a live port swap because `Number.isInteger(Number(v))` coerces single-element arrays. The new route used its own hand-rolled validator that diverged from `settings.js`'s. Fixed with a shared `utils/validation.js` module (`validPortOrError` + `validateInterfaceConfig`), and both `PUT /api/interfaces/config` and `PUT /api/settings/:key` now drive off the same helpers. Drift becomes unreachable.
- **`interfaces` shape validation on `PUT /api/interfaces/config`.** Same endpoint stored any object shape (including `__proto__` keys) in the settings table. Now regex-validates each interface name (`^[a-zA-Z0-9._-]{1,32}$`) and boolean-checks each sub-field, sharing the `validateInterfaceConfig` from the bulk endpoint.
- **Backups silently shipped multi-GB dnsmasq logs.** GNU tar 1.35 rejects `--exclude` arguments when the action flag is a bare keyletter (`'czf'`) rather than `'-czf'`. The pre.1 hot-patch exclude was a no-op. Backups from Apr 1 to Apr 20 on production included up to 1.5 GB of `dnsmasq.log`. Fixed with `-czf`/`-xzf` everywhere, a `RUNTIME_ARTIFACT_EXCLUDES` constant shared across createBackup / restoreBackup / takePreRestoreSnapshot / analyzeArchive, and a regression test pinning the `czf`-with-exclude failure. Also added a dnsmasq logrotate config (50 MiB / 7 rotations / copytruncate) installed by `scripts/install.sh` so the underlying bloat is bounded going forward.
- **Restore could freeze a small LXC host.** `/tmp` is tmpfs-backed on Debian 13 / systemd 257 LXCs, so multi-GB restore staging happened in RAM. An uncompressed 1 GB extract on a 1 GB host triggered the 2026-04-21 freeze incident. Four fixes: (1) upload + extract staging moved from `os.tmpdir()` to `DATA_DIR`; (2) a preflight size check returns HTTP 507 Insufficient Storage when the uncompressed effective payload + 512 MiB margin exceeds free space, refusing the restore before any writes; (3) `tar` extract timeout now scales with payload (30 s per 100 MB, floor 60 s, cap 30 min) instead of the old fixed 60 s; (4) same-filesystem staging lets the swap loop use `renameSync` with an EXDEV fallback to `cp -a`, halving I/O on the happy path. `analyzeArchive()` parses `tar tzvf` output to compute effective payload size.
- **Pre-restore snapshot EACCES on log files.** `takePreRestoreSnapshot` used `cp -a` for `certs/` and `dnsmasq/`, which failed with EACCES on root-owned `dnsmasq.log` (dnsmasq creates the log as `nobody:root 0660`). Replaced with a `tar -cf -` to `tar -xf -` pipe (via `spawnSync` argv chaining, no shell) with the same `RUNTIME_ARTIFACT_EXCLUDES`, so the snapshot skips logs entirely and doesn't need to read them.
- **Log-tail readers no longer crash the server on EACCES.** `log-reader.js` (used by `passive-liveness.js` and `metrics-aggregator.js` to tail `dnsmasq.log`) had no try/catch around `fs.openSync`; a permission-denied read escaped the `setInterval` callback and became an `uncaughtException` firing every 5–10 seconds. Now any open/read failure (EACCES, EBUSY during rotation, transient I/O) returns empty-lines-and-unchanged-offset and the poller continues. Plus `UMask=0022` on `cidrella-dnsmasq.service` so fresh dnsmasq logs come up `0644` and cidrella can read them.
- **Tar-extract failure no longer crashes the service.** `restoreBackup`'s `try/catch` wrapped both the extract step and the swap step, so a corrupt upload triggered `process.exit(1)` even though `DATA_DIR` was still pristine. Split into two blocks: extract failures return a clean 500 with the staging dir cleaned up; only swap-loop failures still trigger the exit-for-restart recovery path.
- **Boot-time sweeper for stranded restore-staging files.** OOM/SIGKILL/panic between upload-start and cleanup used to leave multi-GB `.restore-upload-*.tar.gz` and `.restore-staging-*/` entries under `DATA_DIR` forever, silently eating the very disk headroom the preflight measures. `sweepStaleRestoreArtifacts()` runs on server boot, removing artifacts older than 1 hour.
- **`update.sh` can now force-through gates.** Added `--force` flag that bypasses the same-version short-circuit and downgrade guards (both the early check and the authoritative post-minisign check). Does NOT bypass signature verification, health probe, or `min_from`. `--help` output added.
- **`update.sh` verify step no longer hardcodes port 8443.** `discover_verify_port` reads the target port from the DB (`https_port` setting), then systemd drop-in, then a fallback list. Upgrades on a 443/80 host no longer fail the health probe at 8443.
- **`cidrella-update --version <tag>`** accepts pre-release tags (e.g. `0.4.15-pre.1`). `compareSemver` in `server/src/utils/update-checker.js` and `semver_cmp` in `scripts/lib/slots.sh` both got a proper semver 2.0 rewrite (dot-split identifiers, numeric-vs-alphanumeric precedence) so `0.4.14 < 0.4.15-pre.1 < 0.4.15-pre.2 < 0.4.15` orders correctly. UI auto-update path never surfaces pre-releases (GitHub `/releases/latest` skips them, and `releases.json` is not uploaded for `--pre` builds).
- **`cidrella-reset-password admin` no longer hangs.** Infinite `exec` loop between `cidrella-reset-password` and `cidrella-node`. The reset wrapper set `CIDRELLA_NODE=$NODE_BIN` where `$NODE_BIN` was `cidrella-node` itself, and `cidrella-node`'s override check then exec'd itself forever. Two-layer fix: the reset wrapper no longer passes `CIDRELLA_NODE` through sudo, and `cidrella-node` now guards with `readlink -f` self-reference detection.
- **Active scan capabilities are ambient-only.** Install/update now remove stale file capabilities from the bundled Node binary instead of setting them. Mixing Node file caps with `AmbientCapabilities=` clears the ambient set during exec, so child `arping` probes lose `CAP_NET_RAW` and every ARP scan records hosts as down. Deep health and startup logs now warn when ambient `CAP_NET_RAW` is missing so unsupported hosts/containers are visible without breaking passive/DHCP operation.
- **Frontend build stack moved to Vite 8.** The client toolchain now uses the supported Vite 8 line, with Vue Router 5 and Pinia 3, clearing the dev-only Vite/esbuild audit findings without using forced or legacy peer resolution.
- **Server dependency stack modernized.** Express is now on 5.x, `better-sqlite3` is now on 12.x, and analytics moved from the legacy `duckdb` package to the official `@duckdb/node-api` package family, keeping the backend framework and native database bindings aligned with the bundled Node 24 runtime.
- **Bundled npm has a stable wrapper.** Fresh installs and updates now install `/usr/local/bin/cidrella-npm`, which runs npm from `/opt/cidrella/runtime/node/bin` through the active symlink. Admin commands no longer need to put `/opt/cidrella-a` or `/opt/cidrella-b` runtime paths on `PATH`.
- **Large blocklists use less startup memory.** The DNS proxy now streams blocklist rows out of SQLite and keeps one domain-to-category lookup map instead of materializing the full row set plus separate Set/Map structures. On testerella's 869k-domain blocklist this avoided the Node heap OOM/GC loop seen during pre-release startup.
- **Recent backend crashes are surfaced in the UI.** Very early in backend boot, CIDRella now captures recent `systemd` / `journalctl` crash context for the `cidrella` service and exposes a summarized reason through `/api/health/system`. The header Ops chip now warns when a recent backend OOM/fatal restart was detected instead of leaving the operator to discover it over SSH.
- **Backend startup now leaves an early-failure sentinel and safe mode.** The systemd service starts through a tiny launcher that writes `/var/lib/cidrella/runtime/backend-startup-status.json` before importing the full backend. Once CIDRella is substantially up and HTTPS is listening, the backend clears that file. If startup dies before readiness, the launcher records the early failure count, prior failure details, and the last backend output in that text JSON file. After repeated early failures it stops the crash loop and serves a minimal safe-mode diagnostic page/API on the configured HTTPS port.
- **Stale DNS hostnames no longer linger in Networks.** Scanner liveness updates no longer overwrite the DNS ownership source on existing IP rows, and startup reconciliation now clears zone-qualified hostnames that have no backing forward A record even if an older scan already changed their source to `scanner`. DHCP Leases and DHCP Reservations are protected from this cleanup.
- **Stale unqualified DNS hostnames are reconciled too.** Startup reconciliation now treats short hostnames as belonging to the subnet's `domain_name` when checking for a backing A record, so deleted DNS records like `right-gdo` no longer leave short names behind in Networks.
- **A-record names are normalized against the target subnet domain.** For an IP in a subnet with `domain_name`, creating `test` or `test.<domain>.` stores the same relative record name, while external absolute names such as `test.google.com.` are accepted and retained as absolute names with the trailing dot.
- **Dynamic DHCP lease hostnames now stay in DNS.** Lease sync now persists the effective hostname used for DHCP-sourced A records, including generated fallbacks, so later DHCP config regeneration no longer prunes dynamic lease DNS entries. DHCP Reservations still take priority over dynamic lease hostnames for the same IP.
- **IP table Type rendering is consistent.** Networks, DHCP, and DNS now share the same Type labels and pill colors for `static DNS`, `dynamic DHCP`, `DHCP Reservation`, `IP Reservation`, and `rogue`, with the shared rendering logic centralized for future column customization work.
- **DHCP scopes show the full address range.** Selecting a DHCP Scope now shows every IP in that scope, including available/unassigned addresses, with DHCP Leases and DHCP Reservations overlaid on top. Unassigned addresses remain `Status = available` with no Type.
- **Active liveness probes now fall back from ARP to ICMP.** Scheduled scans and manual "Probe Now" both try `arping` first, then ICMP ping when ARP gets no response. Manual probe results report the method that answered for that IP.
- **Duplicate stale DHCP host rows are reconciled.** Startup and DHCP Lease sync now keep only one `ip_addresses` row per DHCP MAC, preferring active DHCP Lease or DHCP Reservation rows and otherwise keeping the most recently seen row. Older offline duplicates from previous leases no longer linger in Networks.
- **Old offline DHCP host memories expire after 24 hours.** DHCP-owned `ip_addresses` rows with no active DHCP Lease or DHCP Reservation are now pruned once they have been offline for more than 24 hours, returning those IPs to an available state instead of keeping stale host/MAC details indefinitely.
- **Scan-only offline rows are no longer retained.** When active scans re-check an `available` IP with no DNS hostname, DHCP backing, DHCP Reservation, IP Reservation, or scan override and it does not respond, CIDRella now deletes the ephemeral `ip_addresses` row instead of keeping an old `last_seen_at` record forever.
- **Active scan liveness no longer ages out between scans.** The 10-minute passive DNS staleness sweep now only expires rows whose latest liveness source is passive DNS. ARP/ping scan results stay online until the next active scan disproves them, and DHCP lease rows remain owned by lease sync/expiry instead of being marked offline by the passive timeout.
- **Release builds now gate on runtime/package health.** `scripts/build-release.sh` runs a release health check before building, compares the bundled Node runtime against official Node release/LTS metadata, audits the production client/server dependency trees, and checks Docker-only release inputs such as the Node base-image major and `s6-overlay` version. Known Node, package, or pinned Docker runtime security updates are blocking unless the developer accepts the scripted update path; routine Node/package/LTS/Docker updates warn with package/version detail and can be applied or bypassed intentionally.
- **Updater compatibility bootstrap added.** After a signed release tarball is downloaded, verified, extracted, and passes `RELEASE.json` policy gates, `update.sh` can hand off to the updater shipped inside that verified release before running compatibility-sensitive preflight. The 0.4.15 release artifact also includes harmless placeholder files for legacy pre.4 updaters that only checked old `duckdb` / `raw-socket` binding paths, allowing those hosts to reach the fixed updater instead of failing early.

### Upgrade notes
- **Clean upgrade from any prior v0.4.x.** No schema change, no config change. Login rate limiter state resets on restart (as always), so an in-progress lockout from the v0.4.14 pentest window clears immediately.
- **Fresh installs probe port 443 and 80.** If both are free, `install.sh` writes a systemd drop-in at `/etc/systemd/system/cidrella.service.d/port-override.conf` binding the UI to 443/80 (so users browse to `https://cidrella.local` without a port suffix). If either port is in use, the default 8443/8080 stays. The cidrella service account already has `CAP_NET_BIND_SERVICE` in ambient capabilities, so no root-bind or iptables redirect is required.
- **Upgrades NEVER touch the port configuration.** `update.sh` leaves the drop-in override alone, so an existing 8443 install stays on 8443 and an existing 443 install stays on 443. To change port numbers post-install, edit `/etc/systemd/system/cidrella.service.d/port-override.conf` manually and `systemctl daemon-reload && systemctl restart cidrella`.
- **New System → Interfaces "Web Ports" section** shows the current HTTPS/HTTP ports (read-only) plus a live toggle to disable the HTTP-to-HTTPS redirect listener. Disabling it is useful when nginx/traefik fronts the UI, or when the operator simply doesn't want port 80 exposed.
- **v0.4.14 release page updated** to link to this security release. Users still on v0.4.13 or earlier can skip v0.4.14 entirely.
- **No breaking API changes.** The only observable behavior change for well-behaved clients is that malformed bodies now return 400 with a clearer message instead of the v0.4.14 500-with-stack-trace-ish response. API clients that relied on parsing the raw error text must migrate to looking at the HTTP status.

---

## v0.4.14 — 2026-04-19

```yaml
min_from: ""
breaking: false
security: false
```

A large feature + hardening release centered on the subnet / DNS / DHCP interaction layer, plus a UI design-system refresh and a scanner permissions fix. Schema migrates forward to **version 45** (migration `045_dns_zones_decouple_subnet.sql`). The upgrade is transparent (existing subnets keep their DNS zones via a new pointer-style linkage), but this is the largest single schema change since the original DNS/DHCP tables landed.

### New
- **UI design-system pass.** New CSS token set (`--p-*` aligned with PrimeVue Aura), per-view type scale, normalized status pills, shared `EmptyState` and `FooterBar` components, collapsible page `HeaderBar`, grouped System rail, tweaked Dashboard donut palette, and optional Range Map tab on the Analytics view. Several follow-on tweaks from real use: nav font bumped +30%, IP Management moved to a persistent left rail, and line-chart data-label clutter suppressed by default.
- **"Add DHCP Scope" right-click menu** on allocated-leaf subnets in IP Management → Networks. Opens the scope dialog pre-filled with the parent subnet's gateway / mask / domain, and suggested Start/End IPs derived from the subnet size via `dhcpRangeDefaults()`.
- **VLAN collision warnings.** Saving or configuring a subnet with a VLAN ID that is already in use on another subnet now returns a `vlan_warning` payload naming the peer subnets. The UI surfaces a warn toast ("VLAN 42 is already used on 10.0.3.0/24, 10.2.0.0/24"). Not an error. Sharing a VLAN across CIDRs is valid but rare, and the warning makes accidental re-use visible.
- **Child subnets can have their own folder.** `subnets.folder_id` is now writable on children. `buildTree` promotes a child with its own folder to the root of that folder in the tree, so reorganization doesn't require detaching the child from its parent first. Drag-and-drop now works for child subnets too (the previous `:draggable="!subnet.parent_id"` gate was lifted).
- **Grid view readability.** Sub-pixel rounding artifacts fixed by replacing container `gap` with per-cell `box-shadow`. Every 16th column gets a thicker inset shadow for easier visual counting. DHCP Reservations render dark blue and DNS-configured IPs pale green (distinct from IP Reservations in violet, gateway orange, and system-range gray). Tooltip now includes a `Role: network` / `Role: broadcast` line for boundary cells (their Type stays `system`). Legend always shows every possible color plus any user-defined range types.
- **Multi-select bulk IP actions on the grid.** Right-click a rectangle of selected cells to create or release IP Reservations, remove addresses from a DHCP Scope, or add a DHCP Scope. Middle-of-pool removal is refused client-side with a guidance toast ("can't split a DHCP pool") instead of hitting the server.
- **Safe-divide with lossy-IP cleanup.** Dividing a subnet that contains DHCP Reservations, DNS A records, leases, or IP Reservations that would fall outside the new child prefixes now opens a confirmation dialog listing each flagged IP with its reason (`network` / `broadcast` / `outside_selection`), carrier (DHCP Reservation / IP record / DNS A), hostname, and MAC. "Divide Anyway" retries with `force_lossy: true`, and the server returns a `lossy_cleanup` summary that the client surfaces as a toast ("Removed 3 DHCP Reservations, 2 DNS records, 1 lease"). `force` and `force_lossy` are separate gates so the two failure modes stay distinguishable.
- **Pool-shrink on divide.** When a child inherits a DHCP pool whose range includes the child's new gateway, the divide response carries a `pool_adjustments` entry and the client fires a warn toast per adjustment. The pool is resized to exclude the gateway rather than being deleted.
- **DNS-in-pool warn toast.** Saving a DNS A record whose IP is inside an active DHCP pool fires a warn toast ("DHCP may reassign this address. Consider a DHCP Reservation instead"). The record still saves.
- **Ranges table cleanup and IP Reservation ranges.** Ranges now hides auto-generated system rows (Network / Broadcast / Gateway stay in the grid but not the table) and inserts contiguous IP Reservation ranges so a held span shows as one row instead of N.
- **Three startup self-heals** in `server/src/index.js`:
  - `reconcileDnsOrphans` clears `ip_addresses.hostname` / `detection_source` on rows sourced from DNS that have no backing A record (cleans up artifacts from the record-rename bug fixed in this release).
  - Gateway-range repair rewrites Gateway-type `ranges.start_ip` rows that disagree with `subnets.gateway_address` (legacy fallout from an earlier `migrateConfigToChild` bug).
  - The pre-existing scope-options sweep stays.

### Changed
- **`dns_zones.subnet_id` dropped.** Migration 045 rebuilds `dns_zones` without the foreign key to `subnets`. Zones are now subnet-agnostic. The link is one-way via `subnets.domain_name` → `dns_zones.name`. Multiple subnets can share a zone; renaming a zone propagates the new name to every pointing subnet; deleting a zone clears `domain_name` on every pointing subnet. About 200 lines of compensating complexity (parent-zone migration on divide/merge, sibling zone reassignment on delete, the rename/adopt/detach state machine in subnet PUT) were removed as a result. Two HIGH architect-audit findings (partial-divide reverse-zone stranding, cross-sibling PTR lookup) evaporated structurally and need no further code.
- **PTR lookup by zone name, not subnet.** `findPtrLocation` in `utils/ip-sync.js` no longer filters by `subnet_id`. DHCP Reservations on any subnet now write PTRs into whichever reverse zone covers the IP, regardless of which subnet nominally owns the zone. This makes shared-zone and cross-subnet PTR flows work correctly.
- **DHCP Reservation POST guard.** `/api/dhcp/reservations` now rejects requests against subnets that are non-leaf or unallocated, closing a divide-then-insert race that could strand a DHCP Reservation on an about-to-be-deleted parent.
- **Gateway-in-pool guarded on both sides.** PUT `/api/subnets/:id` (subnet side) and PUT `/api/dhcp/scopes/:id` (scope side) both reject an edit that would place the gateway inside an active DHCP pool, with a symmetric error message.
- **`ip_events.subnet_id` follows `ip_addresses.subnet_id`** on transfer during divide/merge, so historical event rows stay queryable under the current owning subnet.
- **DNS record PUT clears old `ip_addresses.hostname`** on name-only renames (previously only on value-only changes), plugging the orphan leak that `reconcileDnsOrphans` now sweeps on startup.
- **DHCP Scope / DHCP Reservation dropdowns filter to allocated leaf subnets only.** Non-leaf and unallocated subnets no longer appear as pick targets in `ScopeDialog` or the DhcpPanel DHCP Reservation dialog, matching the server-side guard.
- **MAC input cursor preservation.** The MAC formatter in `DhcpPanel` now counts hex characters before the caret and restores the cursor to the equivalent position after reformatting. Backspace mid-string no longer looks like "last char deleted."
- **"Delete Range" → "Delete DHCP Scope"** for scope-backed ranges. The range context menu relabels itself and routes the delete through `dhcpStore.deleteScope`, which atomically deletes the scope + options + range. Other range types keep the original "Delete Range" label and endpoint.
- **`afterCommit` single-flight regeneration.** Three regen hooks (`regenerate_dns`, `regenerate_dhcp`, `regenerate_dnsmasq_conf`) coalesce concurrent writes. `queueRegen(name)` is the out-of-request entry point used by the lease watcher. Callers that need the regen to complete synchronously (e.g. `applyInterfaceConfig` → `restartDnsmasq`) call the underlying function inline. The post-commit hooks fire in a microtask after `res.on('finish')` and are not a synchronous-completion primitive.

### Fixed
- **`arping` no longer runs under `sudo`.** The subnet scanner was shelling out to `sudo arping` despite `cidrella.service` having `AmbientCapabilities=CAP_NET_RAW` set, which broke scanning on any host with `NoNewPrivileges=yes` (everything from v0.4.8 onward). The scanner now invokes `arping` directly, relying on the inherited capability. Matches the sudo-removal pattern established in v0.4.11 for systemctl paths.
- **`PUT /api/subnets/:id` rejecting unchanged CIDR.** The guard was `if (cidr !== undefined)` which fired even when the body echoed the existing value (which the UI does on any subnet-edit submission). Now only rejects a *changed* CIDR. Dragging a subnet into a folder without editing anything else no longer errors.
- **Lossy-divide detector missing non-boundary carriers.** Previously only caught gateway/boundary IPs. Now also catches DHCP Reservations, `ip_addresses` rows with real state including IP Reservations, DNS A records, and `outside_selection` for partial divides where one or more children don't cover an existing record.
- **Stale gateway-range rows after child divides.** A previous version of `migrateConfigToChild` copied `parent.gateway_address` into children's Gateway-type `ranges` rows, leaving ranges pointing at IPs that weren't in the child's prefix. Now self-heals on startup.

### Upgrade notes
- **Schema migrates to version 45.** Migration is non-destructive. `subnets.domain_name` already held the linkage in a duplicated form, so the migration just removes the `dns_zones.subnet_id` column. No user action required.
- **Backups from v0.4.14 carry `schema_version: 45`.** v0.4.13 and earlier will refuse a v0.4.14 backup during restore (per the newer-than-running refusal added in the resilient-update work).
- **Any direct SQL integrations against `dns_zones.subnet_id`** need to switch to joining via `subnets.domain_name = dns_zones.name`. CIDRella itself does not expose this column externally; the note is for anyone who was querying the DB directly.

---

## v0.4.13 — 2026-04-15

```yaml
min_from: ""
breaking: false
security: false
```

A defensive hotfix for three silent-failure modes that surfaced during real-world deployment of v0.4.12. None of these are regressions in v0.4.12 code. All three were latent gaps in how v0.4.11's polkit migration interacts with the upgrade path. None affected fresh installs. All three are fixed so that the class cannot recur.

### Fixed
- **`update.sh` now reconciles polkit state on every upgrade, and hard-fails if reconciliation fails.** v0.4.11 added a polkit dependency and set it up in `install.sh`, but never added the corresponding reconciliation to `update.sh`. Hosts that reached v0.4.11 via `cidrella-update` (not a fresh install) ended up with v0.4.11 code and systemd unit file but no polkit package, no `/etc/polkit-1/rules.d/49-cidrella.rules`, and no templated `/etc/systemd/system/cidrella-update@.service`. The first UI update attempt then failed with a systemd "Access denied" error. v0.4.13 adds a pre-switchover block to `update.sh` that: installs `polkitd` (or legacy `policykit-1`) if missing; refreshes the rule file from the shipped copy regardless of drift; ensures the polkit daemon is active (handles the Debian `polkit.service` / `polkitd.service` naming drift and the LXC `status=217/USER` NSS-cache race on first start); installs the templated worker unit if absent. Any failure in this block **aborts the update** with a diagnostic naming both package names, the exact recovery commands, and an explicit "your current version has not been modified" assurance. The block runs before the systemd unit-file install so a failure leaves the host's systemd state fully untouched.
- **`build-release.sh` now hard-fails the build if `package.json.version` has no matching `## vX.Y.Z` header in `RELEASE-NOTES.md`.** v0.4.12 was initially built from a RELEASE-NOTES.md that did not yet contain a v0.4.12 entry, so the signed releases.json manifest published with v0.4.12 listed v0.4.11 as the newest release. Hosts fetching the manifest would have seen "up to date" and silently missed v0.4.12. Caught during validation and fixed post-hoc with a manifest re-upload to the existing v0.4.12 release (tarball and signature unchanged, only the manifest assets). v0.4.13 adds a pre-preflight guard that runs before any expensive build work. A missing entry exits 1 with the exact file name, header format, and date to add.
- **`cidrella-update@.service` ExecStart no longer fails via systemd's variable expansion.** The inline `bash -c` wrapper that strips the timestamp suffix from `%i` used plain `$1` / `$instance` / `$version` references. systemd parses `$VARNAME` as its own environment-variable substitution before the string reaches bash, so systemd replaced those references with empty strings (env vars `1`, `instance`, `version` don't exist), and bash ran with `instance=""; version=""; exec update.sh --version ""`. update.sh's `--version` argument is optional and falls back to `releases/latest` when empty, which made this an accidental-success mode. v0.4.11 → v0.4.12 installed correctly only because `releases/latest` happened to be v0.4.12 at the moment. A release lag of one version would have silently installed the wrong thing. Fixed by escaping the dollar signs as `$$` so systemd passes them through to bash literally. Validated end-to-end by running `systemctl start cidrella-update@0.4.99_test.service` and verifying update.sh correctly tries to fetch `releases/tags/v0.4.99` (and fails at the network layer because that tag doesn't exist), proving the version arg is flowing through.

### Changed
- **`INSTALL-NATIVE.md` now documents the polkit requirement explicitly.** New package-table row, new prerequisites subsection explaining the sudo → polkit migration, full recovery procedure for stuck CLI-upgraded hosts, and an update to the "What the installer does" bullet list. The polkit requirement has been there since v0.4.11 but wasn't documented at the install-doc level, only inside individual commit messages and RELEASE-NOTES.md entries.

### Upgrade notes
- **If you're on a fresh-install v0.4.11 or v0.4.12 host**: UI update to v0.4.13 works normally.
- **If you're on a CLI-upgraded v0.4.11 host** (upgraded via `cidrella-update` from v0.4.10 or earlier): you still need to run the manual polkit recovery procedure documented in `docs/INSTALL-NATIVE.md` (or the v0.4.12 Known issues section of this file) **before** your first UI update. v0.4.13's improved reconciliation block only helps on the *next* upgrade *after* you're already running v0.4.13. You cannot use the broken v0.4.11 UI updater to install the v0.4.13 update that fixes the updater. Alternative: run `cidrella-update` from a root shell; it bypasses the polkit requirement and works on every v0.4.11+ host regardless of how it got there.
- **If you're on v0.4.12**: the update.sh shipping in v0.4.12 still lacks the polkit reconciliation block, but v0.4.12 hosts that upgraded cleanly already have polkit installed, so the new block will be a no-op on the v0.4.12 → v0.4.13 hop. The reconciliation only matters for hosts that were missing state when they hit v0.4.13.

---

## v0.4.12 — 2026-04-15

```yaml
min_from: ""
breaking: false
security: false
```

### New
- **Skip-upgrade foundation.** Each release now ships a signed `releases.json` manifest as a GitHub release asset alongside the tarball. The manifest is the machine-readable view of this file, parsed from the YAML metadata blocks under each section. A new server-side fetcher downloads, signature-verifies, and caches the manifest; `GET /api/version` uses it to compute the highest reachable target from the currently-running version. Skip-upgrade comes alive starting here. Future releases that declare a `min_from` will force users through the named intermediate instead of silently allowing a jump that would skip a load-bearing migration.
- **`min_from` gate in `update.sh`.** After the post-minisign `RELEASE.json` read, a new gate checks the target release's `min_from` field against the running version. If the gate fires, the update refuses with a diagnostic-sufficient error naming both versions and the required intermediate, wipes the target slot so the refused payload doesn't sit on disk, and emits a `preflight fail reason=min_from_unmet` event. Backward compatible: pre-v0.4.12 tarballs without the field pass through unchanged.
- **Multi-hop chain display in the Updates panel (read-only).** When the manifest indicates the user is more than one release behind the latest and the latest requires going through an intermediate, the Updates panel renders the full chain path (e.g. `v0.4.9 → v0.5.0 → v0.5.5`), labels the Install button "Install Step 1 of N", and hints that the user should return after each completion to continue the chain manually. No auto-chain, no Stop button, no cross-restart state machine. All three are deferred to v0.5.x per agent-team consensus. The ~10 lines of state-machine complexity saved here are not worth the partial-success failure modes they'd introduce.
- **`manifestAvailable` field in `GET /api/version`.** When the signed manifest can't be fetched or verified, the server falls back to the legacy GitHub API one-hop check and surfaces `manifestAvailable: false` in the response. The Updates panel shows a "skip-upgrade information unavailable" note under the Install button so the degradation is visible. The architect pre-implementation review flagged silent fallback as a repeat of exactly the class of bug v0.4.11 fixed. This closes that loop.
- **`build-release.sh` manifest step.** Step 5.5 lints `RELEASE-NOTES.md` (hard-fails on any issue), generates `dist/releases.json`, signs it with the primary minisign key, and post-sign verifies against the committed `scripts/cidrella.pub`. Step 7 uploads the manifest and signature as release assets alongside the tarball.
- **`RELEASE.json` inside each tarball gains a `min_from` field.** Authoritative after signature verification. update.sh uses it for the min_from gate and falls back to "no gate" when the field is absent.
- **New harness scenarios.** `skip-upgrade` (CLI cidrella-update end-to-end on bundled-Node hosts, a regression guard for the v0.4.11 bare-`node` preflight fix), `min-from-blocked` (unit-style reproduction of the gate logic against five synthetic RELEASE.json fixtures), `manifest-fallback` (forces signature verification failure via wrong-pubkey swap and asserts the API surfaces `manifestAvailable: false`).
- **Defense-in-depth "Reset update state" affordance.** The Updates panel's Version card has a new always-visible three-dot button that opens a confirmation and clears the in-progress update-status record. Works regardless of the current state. It's insurance against any future stuck-state bug the reaper doesn't catch.

### Fixed
- **Reaper error message is generic.** v0.4.11's stale-status reaper baked the NNP-trap-specific diagnostic into every future reaped record, which would mislead users hitting unrelated causes. Now says "update worker did not report progress within the grace window" with a `reason_code: worker_silent` field, and the historical NNP context lives here in RELEASE-NOTES.md where it belongs.

### Known issues
- **Upgrades from v0.4.11 via `update.sh` leave polkit unconfigured on hosts installed before v0.4.11.** The v0.4.11 polkit setup (package install + rule drop + daemon start) lives in `install.sh`, not `update.sh`. Hosts that reached v0.4.11 via `cidrella-update` (not a fresh install) therefore have the new Node code and systemd unit but no polkit daemon and no rule file. The next UI update attempt fails with "Access denied" from systemctl. Recovery: install polkit manually (`apt-get install polkitd`), copy `/opt/cidrella/scripts/polkit/49-cidrella.rules` to `/etc/polkit-1/rules.d/`, start the daemon, clear `/var/lib/cidrella/update-status.json`, retry the update. v0.4.13 adds a polkit reconciliation block to `update.sh` that hard-fails the update with a diagnostic if polkit can't be installed or started, preventing a silent broken-updater handoff from recurring.
- **Manifest shipped incomplete.** The initial v0.4.12 release was built from a RELEASE-NOTES.md that did not yet contain a v0.4.12 entry, so the signed releases.json manifest listed v0.4.11 as the latest version. Hosts fetching the manifest would see "up to date" and not offer v0.4.12 as an available update. Fixed post-hoc by regenerating the manifest with the v0.4.12 entry and re-uploading `releases.json` + `releases.json.minisig` to the v0.4.12 release (tarball and tarball signature unchanged). The v0.4.13 release adds a build-time guard that hard-fails the build if `package.json.version` doesn't have a matching entry in RELEASE-NOTES.md, so this class of bug can't recur.

---

## v0.4.11 — 2026-04-15

```yaml
min_from: ""
breaking: false
security: true
```

### New
- **Polkit-gated systemctl path** replaces sudo for all in-app updates and dnsmasq reload/restart calls from the cidrella server. New templated worker unit `cidrella-update@.service` is started via D-Bus, authorized by `/etc/polkit-1/rules.d/49-cidrella.rules`, and runs as root with no inherited sandbox. The cidrella service account never invokes sudo for these paths anymore.
- **Stale update-status auto-recovery.** A new reaper in the server detects `update-status.json` records that claim an in-progress update but have no live worker behind them. After a 180-second grace, the record is rewritten as `failed` with a diagnostic error, exposing the UI's Dismiss button and unblocking the user. The reaper runs both lazily (on every status read) and eagerly (on server boot).
- **Polkit is now a hard install dependency.** `scripts/install.sh` installs `polkitd` (modern Debian/Ubuntu) or `policykit-1` (older), probes `pkaction --version`, and verifies the daemon is active. Failures abort the install with a diagnostic.
- **Update worker unit instances are uniquely tagged.** The systemd template instance name is `cidrella-update@VERSION_EPOCH.service`, where `EPOCH` is the wall-clock seconds at start time. Retries of the same target version no longer collide on a previously-failed instance's state.
- **`RELEASE-NOTES.md` is now the canonical release-info source.** Future build-time tooling will parse this file's YAML metadata blocks to generate a signed `releases.json` manifest (planned v0.4.12).

### Fixed
- **UI updater stuck at "Starting update..." on v0.4.8/v0.4.9 hosts.** The v0.4.8 systemd hardening on `cidrella.service` enabled seven directives (`RestrictSUIDSGID`, `ProtectKernelTunables`, `ProtectKernelModules`, `ProtectKernelLogs`, `ProtectClock`, `PrivateDevices`, `LockPersonality`) that each *implicitly* set `NoNewPrivileges=yes` per `systemd.exec(5)`. The author left the explicit `NoNewPrivileges=true` commented out, knowing it would break sudo's setuid escalation, but did not catch the implicit set. Every `sudo` call from the cidrella process (including the UI updater's `sudo systemd-run`) silently failed with `sudo: unable to change to root gid: Operation not permitted`. Because the API spawned the child with `stdio: 'ignore'`, the failure was invisible: the API wrote the initial `state: starting` row to `update-status.json`, returned HTTP 202, and the panel sat there waiting for a worker that didn't exist.
- **DNS reload silently failing after blocklist or config changes.** Same root cause as above. The `cidrella-dnsmasq-hup` wrapper required sudo, which doesn't work under NoNewPrivileges. dnsmasq kept serving stale config until something forced a real restart. Replaced with `systemctl reload cidrella-dnsmasq` (gated by polkit), with `cidrella-dnsmasq.service` now exposing `ExecReload=/bin/kill -HUP $MAINPID`.
- **CLI updater preflight failing as "syntax errors" on bundled-Node-only hosts.** The v0.4.3-v0.4.10 `update.sh` preflight ran `node --check` with a bare `node`, not the resolved bundled binary. On hosts installed from a v0.4.7+ tarball with no system Node (the supported config since the bundled-runtime migration), the bare invocation hit command-not-found, and the stderr was swallowed by `2>/dev/null`, which the script then reported as "syntax errors". Result: CLI updates appeared broken with a misleading error on every bundled-Node-only host. Fixed by routing the preflight syntax check through the existing `resolve_node` helper (added in v0.4.3 but never wired into this callsite). Diagnostic output is now captured and surfaced on failure instead of being discarded.
- **Update worker error reporting.** The install handler in `server/src/routes/version.js` no longer uses `stdio: 'ignore'`. Spawn errors are captured from stderr and written into `update-status.json` as `state: failed` with the actual error string. Silent failure mode for the spawn is gone.

### Security
- The polkit migration is a defense-in-depth improvement: the cidrella service account no longer needs setuid escalation for any system-management operation. The only remaining sudo entry in `/etc/sudoers.d/cidrella` is for `arping` (used by the network scanner). ICMP fallback now uses system `ping` rather than a Node raw-socket dependency.
- The hardening directives on `cidrella.service` are **unchanged**. The sandbox was never the problem. The use of sudo from inside it was the issue. The implicit-NNP behavior is now acknowledged in the unit file's comment block.

### Upgrade notes
- Hosts on **v0.4.7 or earlier** are unaffected by the UI updater regression and may upgrade normally via either the UI updater or `cidrella-update`.
- Hosts on **v0.4.8 or v0.4.9** are blocked from the UI updater by the regression itself. **The CLI updater is also unreliable on these hosts because of the bare-`node` preflight bug** (see Recovery, below). The only universally reliable recovery is the manual systemctl-edit procedure.
- Hosts on **v0.4.10** can use either path: UI works (v0.4.10 introduced no new break), or `cidrella-update` works *if* the host has system Node installed. On bundled-Node-only v0.4.10 hosts, CLI still fails until v0.4.11's preflight fix lands. UI is the recommended path from v0.4.10.

### Recovery from v0.4.8 / v0.4.9 (manual systemctl-edit procedure)

You must do this from a root shell on the host. SSH in as root, or `sudo -i`.

#### Step 1: Stop the cidrella server
```bash
systemctl stop cidrella.service
```
DNS and DHCP keep running because `cidrella-dnsmasq.service` is a separate unit and is not affected.

#### Step 2: Override the breaking directives
```bash
systemctl edit cidrella.service
```
Paste this into the override editor:
```ini
[Service]
# Temporary override: disables the v0.4.8 hardening directives that
# implicitly set NoNewPrivileges=yes and break sudo escalation.
# v0.4.11 replaces sudo with polkit-gated systemctl, after which this
# override should be REMOVED with `systemctl revert cidrella.service`.
RestrictSUIDSGID=false
ProtectKernelTunables=false
ProtectKernelModules=false
ProtectKernelLogs=false
ProtectClock=false
PrivateDevices=false
LockPersonality=false
```
Save and exit, then:
```bash
systemctl daemon-reload
```

#### Step 3: Clear the stuck update status
```bash
rm -f /var/lib/cidrella/update-status.json
```

#### Step 4: Start cidrella and run the UI update
```bash
systemctl start cidrella.service
```
Wait ~10 seconds, then load the web UI, navigate to **System → Updates**, click **Check Now** if needed, and click **Install Update**. The update should proceed normally through every phase.

#### Step 5: Revert the override after the update completes
v0.4.11's `cidrella.service` no longer needs sudo for any UI-triggered action, so the original hardening can come back unchanged.
```bash
systemctl revert cidrella.service
systemctl restart cidrella.service
```
Confirm health:
```bash
systemctl status cidrella.service
curl -sk https://localhost:8443/api/health/deep | head
```

### Why CLI recovery (`cidrella-update`) is *not* the recommended path
Two separate bugs interact:
1. The cidrella service account can't sudo from inside the hardened cidrella.service, but `cidrella-update` is invoked from a root shell, so sudo escalation is not blocked. Good so far.
2. **However**, v0.4.9's `update.sh` preflight calls `node --check` with a bare `node` binary, expecting system Node to be present. On hosts installed from the bundled-Node v0.4.7+ tarball with no system Node, that command is "not found" and the script misreports it as a syntax error in `server/src/index.js`. The CLI update appears to fail for an unrelated reason.

If your host *does* have system Node installed (e.g., you installed it manually for development, or you upgraded from a pre-v0.4.7 install), CLI recovery may work. If you're on a clean bundled-Node-only install, CLI recovery does not work on v0.4.8 / v0.4.9. Use the systemctl-edit procedure above.

This bare-`node` bug is fixed in v0.4.11; from v0.4.11 forward, CLI updates are reliable on bundled-Node-only hosts.

---

## v0.4.10 — 2026-04-14

```yaml
min_from: ""
breaking: false
security: false
```

### Known issues
**The in-app UI updater is broken on this release** due to systemd hardening that implicitly sets `NoNewPrivileges=yes`, which blocks sudo escalation from inside the cidrella service. Same root cause as v0.4.8 and v0.4.9. **Install v0.4.11 or later instead.** If you're already on v0.4.10, see the v0.4.11 entry's *Recovery* section.

### New
- **Integration test harness** at `scripts/test-harness/`. SSH-driven scenario runner with three seed scenarios (fresh-install with 32 assertions, secret-file-perms with 12, post-install-hook with 8). Agent-facing `manifest.json` with `catches`/`does_not_catch` fields so review agents can discover and use the harness without reading scenario source. JSON result emission with `schema_version: 1`. Dev-only, excluded from release tarballs via `.buildignore`.
- Validator agent (`~/.claude/agents/validator.md` §8) updated to discover and use the harness before hand-rolling validation SSH sessions.

### Fixed
- **OOM kills on small-RAM installs** (1GB LXCs were getting killed by the kernel OOM killer during DuckDB startup and during heavy log ingestion). DuckDB memory limits explicit. Logs subsystem batches and back-pressures.
- **Rotation hardening (security findings).** `scripts/lib/rotation.sh` `load_key_state` replaced `eval "$parsed"` with newline-separated values + `IFS= read -r`, closing a shell-injection vector from a crafted `.key-state.json`. Pubkey base64 charset + length bound check at parse time. `fetch_rotation_announcements` curl calls hardened with `--proto '=https' --proto-redir '=https'` so a crafted `browser_download_url` can't smuggle `file://` schemes. The undocumented `revoked_pubkey_strict_check` env bypass was removed; the check is now unconditional.
- **`update.sh` bootstrap path resolution.** `readlink -f "$0"` now runs *before* the `cd /` anchor. The prior order caused `./update.sh` invocations to resolve `$0` relative to `/`, producing `//scripts/lib` as the lib path. Added a fallback to `$INSTALL_LINK/scripts/lib` and a diagnostic that prints `$0`, the resolved path, and `$INSTALL_LINK`.
- **`update.sh` canonical-command nudge.** Direct `./update.sh` invocations now print a tip suggesting `cidrella-update` (the wrapper). Suppressed under `--from-api`.
- **Test harness `capture_command`** rewritten without the `head -c` pipefail+SIGPIPE race that silently mis-reported >4KB successful commands as `<command-failed>`.
- **`scripts/post-install.sh` header note** documenting the `set -eu` conflict with the "warn and continue" contract for future maintainers.

### Upgrade notes
- v0.4.10 is downloadable but contains the v0.4.8/v0.4.9 UI updater regression. Treat as deprecated; install v0.4.11+ instead.

---

## v0.4.9 — 2026-04-13

```yaml
min_from: ""
breaking: false
security: true
```

### Known issues
**The in-app UI updater is broken on this release** (same root cause as v0.4.8). See the v0.4.11 entry for the recovery procedure.

### New
- **Post-install hook convention.** `scripts/post-install.sh` runs after every successful install or update. Receives a structured environment (`CIDRELLA_HOOK_REASON`, `CIDRELLA_HOOK_FROM_VERSION`, `CIDRELLA_HOOK_TO_VERSION`) and follows a "warn and continue" contract. The hook does not gate the install.
- **Break-glass key rotation consumption code.** `scripts/lib/rotation.sh` consumes signed `cidrella-rotation-N.json` announcements and applies them via persisted state in `/var/lib/cidrella/.key-state.json`. Sequence-number replay protection. `not_before`/`not_after` window enforcement. Update flow consults the rotation state before fetching the next release.
- **CLI password reset audit trail.** `scripts/cidrella-reset-password` writes an `audit_log` row, populates `users.password_reset_by`, and the affected user sees a banner on next login if the reset was unauthorized.
- **Backup/restore version safety + pre-restore snapshots.** Every backup carries a manifest with `version` and `schema_version`. Restore refuses newer-than-running backups. Restore takes a `pre-restore` snapshot to `/var/lib/cidrella/snapshots/pre-restore/` before touching the live DB so a bad restore is recoverable.
- **Secret file permission tightening.** DB at 600, server.key at 600, certs/backups/anomaly directories at 700, dnsmasq state at 755 (intentional, since dnsmasq drops privileges).

---

## v0.4.8 — 2026-04-12

```yaml
min_from: ""
breaking: false
security: true
```

### Known issues
**This release introduced the UI updater regression.** The systemd hardening sweep enabled directives that implicitly set `NoNewPrivileges=yes`, which broke sudo escalation from inside the cidrella service and silently disabled the in-app updater. See the v0.4.11 entry for the recovery procedure.

### New
- **Comprehensive systemd hardening sweep** on all three units (`cidrella.service`, `cidrella-dnsmasq.service`, `cidrella-anomaly.service`). `ProtectSystem=strict`, `PrivateDevices`, `ProtectKernel*`, `LockPersonality`, `RestrictSUIDSGID`, `RestrictNamespaces`, `RemoveIPC`, narrow `CapabilityBoundingSet`. Largest single attack-surface reduction the project has shipped.
- **Runtime bundle size reduction.** Stripped unused tooling from the bundled Node runtime directory. ~15% smaller release tarball.
- **Break-glass minisign pubkey embedded** in `install.sh` from this release forward. Provides a recovery path if the primary release-signing key is rotated or compromised.
- **`scripts/lib/tighten-secrets.sh`** extracted for reuse between install and update flows. Schema checks hardened.
- **Build-time pubkey consistency checks.** Build script verifies that the embedded primary and break-glass pubkeys match the keys actually used to sign the release.

---

## v0.4.7 — 2026-04-11

```yaml
min_from: ""
breaking: false
security: false
```

### New
- **Bundled Node runtime + bcryptjs (Phase 2 of the bulletproof update train).** Release tarballs now include their own pinned Node binary at `runtime/node/bin/node`. systemd `ExecStart` uses the bundled path, eliminating the Node ABI mismatch failure class. `bcrypt` (native module) was replaced with `bcryptjs` (pure JS) to reduce the bundled native-module surface.
- **Setcap is re-applied between extract and preflight** so the bundled Node has `cap_net_raw,cap_net_bind_service+ep` from the moment it boots, not after switchover.
- **`UPGRADING-0.4.6-to-0.4.7.md` hot-patch runbook** for users who needed to recover from the bundled-Node migration mid-flight.

### Upgrade notes
- This release introduces bundled Node. After upgrading, `node` may no longer be installed system-wide and is not required.

---

## v0.4.6 — 2026-04-11

```yaml
min_from: ""
breaking: false
security: true
```

### New
- `.buildignore` system for excluding files from release tarballs.
- Sudoers tightening: replaced overly-broad `kill -HUP [0-9]*` rule with a dedicated `cidrella-dnsmasq-hup` wrapper that verifies the target via `/proc/<pid>/comm`. Removed the unused `nmap` rule entirely.
- `/api-browser` gated in production builds.
- Dev secret rotation script.

### Fixed
- `cd /` anchor in `update.sh`.
- `tee` log capture in install/update flows.
- Validator-agent release-hygiene checklist.

---

## v0.4.5 — 2026-04-10

```yaml
min_from: ""
breaking: false
security: false
```

### Fixed
- UI `--scope` invocation fix.
- Anomaly staleness reporting.
- `update.sh` errors are now diagnostic-sufficient on their own (no more "see line 350" type messages).
- Install-start event emission.
- Anomaly daemon restart on update.
- `backup.js` now includes `analytics.duckdb` and the anomaly model files.

---

## v0.4.4 — 2026-04-09

```yaml
min_from: ""
breaking: false
security: false
```

### New
- **Shared bash library** at `scripts/lib/`: `verify.sh`, `slots.sh`, `preflight.sh`, `systemd-install.sh`, `log.sh`. Sourced by install.sh, update.sh, and rollback.sh. One implementation per concern.
- **Structured JSONL events** at `/var/lib/cidrella/events.jsonl` from every shell script. Append-only. Format: `{ts, phase, event, data}`. CI and the test harness assert on structured events instead of string-matching log output.

---

## v0.4.3 — 2026-04-08

```yaml
min_from: ""
breaking: false
security: false
```

### New
- **Bundled Node runtime plumbing (Phase 0 of the bulletproof update train).** `update.sh` and rollback.sh learn to prefer `$INSTALL_LINK/runtime/node/bin/node` if present, fallback `/usr/bin/node`. Embedded `RELEASE.json` inside the tarball with `version`, `built_at`, `commit_sha`, `bundled_node_version`. Verified post-minisign so the downgrade guard runs against signed data.
- The downgrade guard now uses the verified `RELEASE.json` version, not the GitHub API's `tag_name`.

---

## v0.4.2 — 2026-04-11

```yaml
min_from: ""
breaking: false
security: false
```

### New
- A/B slot layout shipped to general availability. `/opt/cidrella` is a symlink to `/opt/cidrella-a` or `/opt/cidrella-b`. Updates extract to the inactive slot, preflight on port 18443 with isolated `/tmp/cidrella-preflight` data dir, atomic symlink swap, auto-rollback on health failure.
- Pre-update DB snapshot to `/var/lib/cidrella/snapshots/pre-update/`. SQLite WAL-checkpointed, DuckDB analytics included.
- Schema version compatibility check refuses startup on new-DB-old-code (prevents unsafe rollback corruption).
- Backup manifest with `version` + `schema_version` gating restore.

---

## v0.4.1 — 2026-04-11

```yaml
min_from: ""
breaking: false
security: false
```

### New
- Installation documentation overhaul with security guidance.

---

## v0.4.0 — 2026-04-11

```yaml
min_from: ""
breaking: false
security: true
```

### New
- Security hardening pass.
- Code quality and DRY consolidation.
- Initial release of the v0.4.x train.

---

## v0.3.0 — 2026-03-15

```yaml
min_from: ""
breaking: false
security: false
```

### New
- Package and dependency updates.

---

## v0.2.0 — 2026-03-12

```yaml
min_from: ""
breaking: false
security: false
```

### New
- Metrics performance improvements.

---

## v0.1.0 — 2026-03-10

```yaml
min_from: ""
breaking: false
security: false
```

### New
- Initial public release.
- Version management and update checking system.
