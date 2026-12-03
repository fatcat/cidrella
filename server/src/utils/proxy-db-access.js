/**
 * The DNS proxy reads the database, and runs as its own user, cidrella-dns,
 * outside the web app's group (SEC-070-06). It is given read on the database
 * files alone, by an ACL, and the files lose their read for anyone else
 * (0640, the web app's group keeps it). SQLite makes the -wal and -shm files
 * again when the database is first opened after every connection closed,
 * with no ACL, so the web app grants it again at every boot, once it has the
 * database open; install.sh and update.sh do it before the proxy starts.
 *
 * Nothing is narrowed until the ACL is in place: without the cidrella-dns
 * account (development, tests, a box installed before it) or setfacl, or on
 * a filesystem without ACLs, the files keep the mode they have.
 */
import fs from 'fs';
import path from 'path';
import { findExecutable } from './executable.js';
import { runCommand } from './run-command.js';

export const PROXY_USER = 'cidrella-dns';

/** Whether the system has the account, from /etc/passwd. */
function proxyUserExists(passwd = '/etc/passwd') {
  try {
    return fs
      .readFileSync(passwd, 'utf8')
      .split('\n')
      .some((line) => line.startsWith(`${PROXY_USER}:`));
  } catch {
    return false;
  }
}

/**
 * Give the proxy's account read on `dbFile` and its -wal and -shm, and
 * traverse on their directory; then make those files 0640. Resolves what was
 * done: 'granted', or why not ('no-user', 'no-setfacl', 'failed').
 */
export async function grantProxyDbRead(dbFile, { passwd } = {}) {
  if (!proxyUserExists(passwd)) return 'no-user';
  const setfacl = findExecutable('setfacl');
  if (!setfacl) {
    console.warn(`[db] setfacl is not installed: ${PROXY_USER} reads the database by its mode`);
    return 'no-setfacl';
  }
  const files = [dbFile, `${dbFile}-wal`, `${dbFile}-shm`].filter((file) => {
    try {
      return fs.lstatSync(file).isFile();
    } catch {
      return false;
    }
  });
  try {
    await runCommand(setfacl, ['-m', `u:${PROXY_USER}:x`, '--', path.dirname(dbFile)]);
    await runCommand(setfacl, ['-m', `u:${PROXY_USER}:r`, '--', ...files]);
  } catch (err) {
    console.warn(
      `[db] could not give ${PROXY_USER} read on the database, its mode is left as it is: ` +
        `${(err.stderr || err.message || '').trim()}`,
    );
    return 'failed';
  }
  for (const file of files) {
    try {
      // The ACL's mask is the group bits: r keeps the grant in force.
      fs.chmodSync(file, 0o640);
    } catch {
      /* removed since */
    }
  }
  return 'granted';
}
