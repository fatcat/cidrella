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

#### SEC-070-06: The DNS proxy runs as the web app's user, with the helper socket in reach

**medium**, confirmed in code. `scripts/systemd/cidrella-dns-proxy.service`, `server/src/ipc/server.js`, `server/src/helper/main.js:106`

- **What happens:** The proxy parses packets from the LAN and the internet, but runs as
  `cidrella` with `ReadWritePaths=/var/lib/cidrella`. A compromise there can write the database,
  read `jwt_secret`, the sync key and credential, and connect to the helper socket
  (0660, group `cidrella`, no peer check), where a new connection replaces the web app's and can
  ask for unit stops and an update.
- **Fix:** Run the proxy as its own user outside group `cidrella`, the database read-only, `sync/`
  inaccessible. Have the helper check the peer uid (`SO_PEERCRED`).

#### SEC-070-08: Lower-severity design items from the 0.7.0 security review

**low**, confirmed.

- `server/src/routes/sync.js:98-103`: unauthenticated `/api/sync/hello` returns the mode and
  epoch headers (by design for discovery; noted).
- Both boxes send `Strict-Transport-Security: max-age=0`, which turns HSTS off.
- `server/src/sync/find-controller.js` `confirmsTakeover`: the controller believes what the
  named instance answers about its own mode and epoch. An instance that is listed and fully in an
  attacker's hands (it needs an admin's join token) can still answer as controller at a higher
  epoch and fence the controller. Nothing checks the claimed epoch against the change log's
  lineage. Raised by the SEC-070-01 re-verification; a redundancy design question more than a bug.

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
