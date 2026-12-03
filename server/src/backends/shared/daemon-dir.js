/**
 * A backend daemon's directory under DATA_DIR. The daemon runs as an account
 * of its own (SEC-070-10: cidrella-pdns, cidrella-kea, cidrella-radvd, and
 * cidrella-dnsmasq in Docker), outside group cidrella, so it cannot reach the
 * privileged helper. Its directory stays the web app's, with the daemon's
 * group, setgid: what either one creates there takes that group, and the web
 * app's account is in it. The install and update scripts set the group and
 * the setgid bit (prepare_daemon_access in scripts/lib/data-dir.sh,
 * init-data.sh in Docker); the web app may not set it (its unit has
 * RestrictSUIDSGID), and needs not: a directory made inside one takes it
 * from its parent.
 */
import fs from 'fs';

// Read, write and search for the group, the daemon's account.
const GROUP_RWX = 0o070;
const SETGID = 0o2000;

/**
 * Make `dir` (and its parents) with read, write and search for the group,
 * or give them back to one the web app owns that lacks them. A chmod would
 * clear the setgid bit, so one that has it is left alone: the scripts gave
 * it the group's access with the bit.
 */
export function ensureSharedDir(dir) {
  if (!fs.existsSync(dir)) {
    // The umask, not a chmod after: mkdir keeps the setgid bit a directory
    // takes from its parent. Synchronous, so nothing else runs meanwhile.
    const old = process.umask(0o007);
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o770 });
    } finally {
      process.umask(old);
    }
    return;
  }
  const stat = fs.statSync(dir);
  if (
    stat.uid === process.getuid?.() &&
    (stat.mode & SETGID) === 0 &&
    (stat.mode & GROUP_RWX) !== GROUP_RWX
  ) {
    fs.chmodSync(dir, (stat.mode & 0o777) | GROUP_RWX);
  }
}
