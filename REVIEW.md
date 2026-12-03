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

#### SEC-070-10: The other daemons running as `cidrella` can reach the helper's socket

**low**, found while fixing SEC-070-06, 2026-12-02. `scripts/systemd/cidrella-pdns-recursor.service`, `cidrella-pdns-auth.service`, `cidrella-kea@.service`, `cidrella-radvd.service`, `server/src/helper/main.js`

- **What happens:** PowerDNS Recursor and Authoritative, Kea and radvd run as `cidrella`, so
  they are in the group that may connect to `/run/cidrella-helper/helper.sock`. Recursor and
  Kea parse packets from the network; a flaw there could ask the helper for unit stops and an
  update. Their units confine their writes to their own directories, but not their connects.
- **Why:** The helper trusts group `cidrella`; it has no peer check, since Node exposes no
  `SO_PEERCRED`.
- **Done so far:** the four systemd units carry `InaccessiblePaths=-/run/cidrella-helper`
  (2026-12-02). Docker has no such sandbox: there they still reach it.
- **Fix:** Their own accounts, as the DNS proxy has (SEC-070-06), or a peer check in the helper
  through a native `SO_PEERCRED`.

#### SEC-070-08: Lower-severity design items from the 0.7.0 security review

**low**, confirmed.

- `server/src/routes/sync.js:98-103`: unauthenticated `/api/sync/hello` returns the mode and
  epoch headers (by design for discovery; noted).
- `server/src/sync/find-controller.js` `confirmsTakeover`: the controller believes what the
  named instance answers about its own mode and epoch. An instance that is listed and fully in an
  attacker's hands (it needs an admin's join token) can still answer as controller at a higher
  epoch and fence the controller. Nothing checks the claimed epoch against the change log's
  lineage. Raised by the SEC-070-01 re-verification; a redundancy design question more than a bug.

---

## Will not fix

#### SEC-070-08-HSTS: CIDRella sends `Strict-Transport-Security: max-age=0`

Decided 2026-12-02 by the maintainer: kept. The certificate is self-signed until one is
uploaded, and HSTS on a self-signed host makes the browser's warning impossible to click past,
locking the user out for the max-age; going back to a self-signed certificate after uploading
one would do the same. `max-age=0` also clears an entry an older release left
(`server/src/index.js`, the helmet setup).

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
