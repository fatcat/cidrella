/**
 * The DNS proxy's account is given read on the database by an ACL, and the
 * files are narrowed to 0640 only once it is (SEC-070-06).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const run = vi.hoisted(() => ({ calls: [], fail: false }));
vi.mock('../../../src/utils/run-command.js', () => ({
  runCommand: async (cmd, args) => {
    run.calls.push([cmd, ...args]);
    if (run.fail) throw Object.assign(new Error('failed'), { stderr: 'Operation not supported' });
    return { stdout: '', stderr: '' };
  },
}));
const exe = vi.hoisted(() => ({ setfacl: '/usr/bin/setfacl' }));
vi.mock('../../../src/utils/executable.js', () => ({
  findExecutable: (name) => (name === 'setfacl' ? exe.setfacl : null),
}));

const { grantProxyDbRead } = await import('../../../src/utils/proxy-db-access.js');

let dir;
let db;
let passwd;
const mode = (file) => fs.statSync(file).mode & 0o777;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-db-'));
  db = path.join(dir, 'cidrella.db');
  for (const file of [db, `${db}-wal`]) fs.writeFileSync(file, '', { mode: 0o644 });
  fs.chmodSync(db, 0o644);
  fs.chmodSync(`${db}-wal`, 0o644);
  passwd = path.join(dir, 'passwd');
  fs.writeFileSync(
    passwd,
    'root:x:0:0::/root:/bin/sh\ncidrella-dns:x:990:990::/:/usr/sbin/nologin\n',
  );
  run.calls = [];
  run.fail = false;
  exe.setfacl = '/usr/bin/setfacl';
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('grantProxyDbRead', () => {
  it('grants read on the files there are and traverse on the directory, then narrows them', async () => {
    expect(await grantProxyDbRead(db, { passwd })).toBe('granted');
    expect(run.calls).toEqual([
      ['/usr/bin/setfacl', '-m', 'u:cidrella-dns:x', '--', dir],
      ['/usr/bin/setfacl', '-m', 'u:cidrella-dns:r', '--', db, `${db}-wal`],
    ]);
    expect(mode(db)).toBe(0o640);
    expect(mode(`${db}-wal`)).toBe(0o640);
  });

  it('leaves the mode alone when the ACL could not be set, or there is no setfacl', async () => {
    run.fail = true;
    expect(await grantProxyDbRead(db, { passwd })).toBe('failed');
    expect(mode(db)).toBe(0o644);
    exe.setfacl = null;
    expect(await grantProxyDbRead(db, { passwd })).toBe('no-setfacl');
    expect(mode(db)).toBe(0o644);
  });

  it('does nothing without the account', async () => {
    fs.writeFileSync(passwd, 'root:x:0:0::/root:/bin/sh\n');
    expect(await grantProxyDbRead(db, { passwd })).toBe('no-user');
    expect(run.calls).toEqual([]);
  });
});
