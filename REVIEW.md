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

#### SEC-070-12: In Docker the daemons can open world-readable files in `/data` by name

**low**, found while fixing SEC-070-11, 2026-12-03. `rootfs/etc/s6-overlay/scripts/init-data.sh`

- **What happens:** `/data` is 0750 now, and the DNS proxy and the four daemon accounts pass
  through it by an ACL, search only. They cannot list it, but one that knows a name can read a
  file the web app left world-readable there: `events.jsonl`, `releases-manifest.cache.json`,
  `sync/identity.crt`, the other daemons' configs. Native installs hide these from the units
  (`TemporaryFileSystem=`, `InaccessiblePaths=`); s6 has no such sandbox. The same holds
  natively for dnsmasq's package user, which the installer's include mode lets through for a
  host's own dnsmasq.
- **Why:** The web app writes under the default umask, 0022, and the daemons need search on
  `/data` to reach their own directories.
- **Fix:** Run the web app under umask 0027 in Docker, now that each daemon reads its own
  directory through its group, and give the DNS proxy `geoip/` through a group or an ACL (it
  reads the database by name today). Then clear the world bits on what is already there in
  `init-data.sh`.

---

## Will not fix

#### SEC-070-08-HELLO: `/api/sync/hello` answers its mode and epoch to anyone

Decided 2026-12-03 by the maintainer: kept. A box that holds no credential for the instance it
asks (a controller that was replaced, a member whose controller took over before it joined)
still has to learn which instance is the controller, and the mode and epoch are all such a
caller gets (`server/src/routes/sync.js`, the hello route). Every other answer needs a
credential or an identity proof.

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
