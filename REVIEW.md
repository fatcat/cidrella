# Review findings

Open issues found by review, audits and agents, and not fixed yet. How to use this file is in
`AGENTS.md` (Review findings): record an issue here when you find it and do not fix it in the
same change; when it is fixed, delete its entry in the commit that fixes it and name the ID in
the commit message. Git history is the record of what was fixed.

Each entry: an ID, the severity (**high**: wrong data, a broken feature or a security issue;
**medium**: a parity gap or wrong display; **low**: cosmetic, gating or a test gap), whether it
was confirmed in the code or is only plausible, where it is, what happens, why, and the fix that
was suggested.

Entries under **Will not fix** are decided: the maintainer chose to leave them. They stay here so
the behavior they describe is explained when someone runs into it. Do not raise or fix them
again unless the maintainer reopens one.

#### SEC-070-09: The updater's signing trust anchor lives in the service user's directory

**high**, confirmed in code (found by the SEC-070-03 re-review, 2026-12-02). `scripts/lib/rotation.sh:33`, `scripts/update.sh:855-858`, `scripts/lib/rotation.sh:124-141`

- **What happens:** `KEY_STATE_FILE` is `/var/lib/cidrella/.key-state.json`, and `update.sh`
  verifies a release tarball against its `primary_pubkey`. The directory belongs to `cidrella`,
  so code running as that user can unlink the file, even a root-owned 0600 one, and put its own
  key there. The next update then accepts a tarball signed with that key, which is root on the
  host once delivered (a MITM, a repository compromise, or an operator running `--tarball`).
  `save_key_state` also writes `${KEY_STATE_FILE}.tmp.$$` as root through `writeFileSync`, which
  follows a planted link at that guessable name, and its `chmod 600` after the `mv` races a swap.
- **Why:** The key state was put beside the rest of CIDRella's data; nothing in it belongs to
  the service user.
- **Fix:** Keep it root-only, e.g. `/etc/cidrella/key-state.json`, 0600 in a 0700 root directory,
  written with a temp file made by `mktemp` in that directory. On the first run after the move,
  do not copy the old file's `primary_pubkey` blindly: derive it again from the shipped key and
  the verified rotation announcements.

#### SEC-070-04: A member's reported DNS address is served to DHCP clients unchecked

**medium**, confirmed live (stored), DHCP impact confirmed in code. `server/src/routes/sync.js:346-360`, `server/src/models/sync-instance.js:45-62`, `server/src/utils/instance-dns.js:46-69`

- **What happens:** `GET /api/sync/changes?addr=203.0.113.47` with a member credential stored that
  public address as the member's DNS address, and `instanceDnsServers` would serve it on every
  scope whose DNS option names CIDRella. The write happens before the schema check, so a request
  answered 409 `schema_mismatch` still changed it. Each change also regenerates DHCP and writes
  an audit row, with no rate limit.
- **Fix:** Store the reported addresses only after the request passes every check, and accept
  only addresses inside a managed network or equal to the address the controller reaches the
  member at.

#### SEC-070-05: A member can forge audit rows in the controller's log

**medium**, confirmed live. `server/src/sync/outbox-intake.js:25-62`, `server/src/routes/audit.js:94`

- **What happens:** `POST /api/sync/outbox` audit rows keep the member's `action`, `actor`,
  `source`, `sourceIp`, `details` and `at`. A row with `actor: "admin"` shows as username
  `admin`; `at` may be backdated without limit (only the upper bound is clamped). 500 rows per
  request, no rate limit and no budget, so a member can also flood the table. Only `origin`
  (`member:<name>`) stays honest.
- **Fix:** Keep `actor` only when it names a user on the estate and the row came from that
  member's own session; drop `source`/`sourceIp` or prefix them; clamp `at` to a window around
  the member's `now`; give audit rows an hourly budget like facts (`NEW_ROWS_PER_HOUR`). Show
  `origin` beside the user on the audit page.

#### SEC-070-06: The DNS proxy runs as the web app's user, with the helper socket in reach

**medium**, confirmed in code. `scripts/systemd/cidrella-dns-proxy.service`, `server/src/ipc/server.js`, `server/src/helper/main.js:106`

- **What happens:** The proxy parses packets from the LAN and the internet, but runs as
  `cidrella` with `ReadWritePaths=/var/lib/cidrella`. A compromise there can write the database,
  read `jwt_secret`, the sync key and credential, and connect to the helper socket
  (0660, group `cidrella`, no peer check), where a new connection replaces the web app's and can
  ask for unit stops and an update.
- **Fix:** Run the proxy as its own user outside group `cidrella`, the database read-only, `sync/`
  inaccessible. Have the helper check the peer uid (`SO_PEERCRED`).

#### SEC-070-07: A password change on the controller leaves members' sessions open; TOTP codes replay across instances

**medium**, sessions confirmed live, TOTP confirmed in code. `server/src/sync/registry.js:83`, `server/src/models/session.js:118`, `server/src/auth/totp-step.js:24-27`

- **What happens:** `sessions` is host data and `endUserSessions` runs only on the box that made
  the change. After a password change or reset on the controller, a session on a member stayed
  signed in (up to the 24 h limit). Deleting a user or changing a role does reach members. Each
  box keeps its own last-used TOTP step, so one code works on the controller and a member within
  its window.
- **Fix:** An estate `users.sessions_valid_after` the middleware compares with the session's
  creation time, set by every "end sessions". Have the controller hold the TOTP step and a member
  check it against the synced value plus its own.

#### SEC-070-08: Lower-severity items from the 0.7.0 security review

**low**, confirmed.

- `server/src/routes/logs.js:80`: `sseLine` strips `\r` only, so a member returning lines with
  `\n` can forge SSE events in the controller's log stream (rendered escaped, not XSS). Strip
  `\n` too.
- `server/src/routes/sync.js`: no rate limit on `/api/sync/*` but join; every bogus `dataset`
  costs a full snapshot; `x-cidrella-identity` (8 KB) is parsed and verified before any
  credential check. Add a per-credential limiter and one ahead of the identity parse.
- `server/src/routes/instances.js:260-312`: `POST /api/instances/rejoin` (admin, member only)
  reports `ECONNREFUSED` versus a TLS pin failure for any host and port: a connection oracle.
  Return one error for every failure to reach a controller.
- `server/src/routes/logs.js:34-35,235-244`: SSE stream tickets are not bound to a user and the
  stream checks no permission. Bind the ticket to the user and recheck `dns:read`.
- `server/src/routes/sync.js:98-103`: unauthenticated `/api/sync/hello` returns the mode and
  epoch headers (by design for discovery; noted).
- Both boxes send `Strict-Transport-Security: max-age=0`, which turns HSTS off.
- `server/src/sync/find-controller.js` `confirmsTakeover`: the controller believes what the
  named instance answers about its own mode and epoch. An instance that is listed and fully in an
  attacker's hands (it needs an admin's join token) can still answer as controller at a higher
  epoch and fence the controller. Nothing checks the claimed epoch against the change log's
  lineage. Raised by the SEC-070-01 re-verification; a redundancy design question more than a bug.
- `scripts/lib/dnsmasq-perms.sh`: O_NOFOLLOW covers only the file name. With `dnsmasq/` itself
  replaced by a link, a file named `dnsmasq.log` in another directory gets group `cidrella` and
  mode 0640. Open the directory with O_NOFOLLOW and the file relative to it.

#### TEST-FLAKE-PORT-CHANGE-01: The HTTPS port change test fails now and then under the full suite

**low**, test only, seen once 2026-11-25. `server/tests/integration/sync-client.test.js:430`

- **What happens:** "after a port change > the new server presents both certificates the same
  way" failed in 111 ms in the commit hook's full run. It passes alone. The error text was not
  kept.
- **Why (unconfirmed):** It takes a port from `freePort({ tcp: true })`, which releases it, and
  then `applyHttpsPortChange` binds that number. A test file running beside it can take the port
  in between, as in the DNS proxy tests fixed in a571c1a.
- **Fix:** Capture the error the next time it fails. If it is the port, let the test retry the
  change on another port when the bind is refused, or run the file on its own.

#### TEST-FLAKE-PROXY-BIND-01: The no-EDNS proxy test sometimes binds one socket of two

**low**, test only, seen once 2026-12-02 in the full suite. `server/tests/integration/dns-proxy-no-edns.test.js:104`

- **What happens:** `beforeAll` waits for `freshProxyStatus().server.bound` to reach 2 (it
  listens on `127.0.0.1` and `::1`) and timed out at 1. The file passed five runs in a row on
  its own. Which bind failed was not kept.
- **Why (unconfirmed):** the same race as TEST-FLAKE-PORT-CHANGE-01. `freePort({ both: true })`
  finds a port free on both protocols and releases it, and a file running beside it can take one
  of them before the proxy binds.
- **Fix:** Let the proxy bind port 0 in tests and report the port it got, or retry the setup on
  another port when a bind is refused.

---

## Will not fix

#### DNSMASQ-02: A reservation change reaches dnsmasq twice and logs a duplicate per line

**low**, confirmed from prod's dnsmasq log (2026-10-06). `server/src/backends/dnsmasq/dhcp.js:418`
(`regenerateReservations`)

- **What happens:** Changing a DHCP Reservation logs `duplicate dhcp-host IP address ... at
  line N of .../dhcp-hosts.d/reservations.hosts` once for every line of the file (24 on prod at
  11:26:36). CIDRella wrote the file at 11:26:34.74 and reloaded dnsmasq (SIGHUP) at
  11:26:34.84, which read every reservation; dnsmasq then handled the queued inotify event for
  the same write and read the file again on top. Both copies are identical and dnsmasq keeps
  the first, so nothing is served wrong.
- **Why:** The change reaches dnsmasq by SIGHUP and by inotify on `dhcp-hostsdir`. The reload is
  still needed: dnsmasq notices a removed reservation only on SIGHUP.
- **Fix:** Cosmetic, once per reservation change; leaving it is reasonable. To silence it, write
  reservations to a file dnsmasq reads only on reload (`dhcp-hostsfile` instead of
  `dhcp-hostsdir`), which also drops the inotify path.
- **Will not fix** (decided 2026-10-08, confirmed 2026-11-09). The fix rewrites every managed
  install's live dnsmasq.conf and cannot reach include-mode installs, for log noise only.
  Found reading prod's logs, 2026-10-06.
