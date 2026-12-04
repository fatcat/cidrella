/**
 * install_logrotate_configs (scripts/lib/systemd-install.sh), the one way
 * install.sh and update.sh put the logrotate configs in place. pdns.log sits in
 * a group-writable directory (SEC-070-10), so its config rotates as an account
 * (`su`); a `su` naming an account the host lacks would fail every logrotate
 * run, so such a config is skipped.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import fs from 'fs';
import os from 'os';
import path from 'path';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const LIB = path.join(REPO_ROOT, 'scripts/lib/systemd-install.sh');
const CONFIGS = path.join(REPO_ROOT, 'scripts/logrotate');

let dir;
let src;
let target;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logrotate-install-'));
  src = path.join(dir, 'src');
  target = path.join(dir, 'logrotate.d');
  fs.mkdirSync(src);
  fs.mkdirSync(target);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

// Runs the function as install.sh and update.sh do (set -euo pipefail, the
// log helpers sourced); resolves the output. Throws if the function fails.
function install(from = src, to = target) {
  return execFileSync(
    'bash',
    [
      '-c',
      'set -euo pipefail; ok() { echo "OK $*"; }; warn() { echo "WARN $*"; }; . "$1"; install_logrotate_configs "$2" "$3"; echo DONE',
      'bash',
      LIB,
      from,
      to,
    ],
    { encoding: 'utf8' },
  );
}

const config = (name, body) => fs.writeFileSync(path.join(src, name), body);
const me = os.userInfo().username;
const myGroup = execFileSync('id', ['-gn'], { encoding: 'utf8' }).trim();

describe('install_logrotate_configs', () => {
  it('installs a config without su, 0644, and returns under set -e', () => {
    config('plain', '/var/log/x.log {\n  rotate 1\n}\n');
    const out = install();
    expect(out).toContain('OK Installed logrotate config');
    expect(out).toMatch(/DONE\n$/);
    expect(fs.statSync(path.join(target, 'plain')).mode & 0o777).toBe(0o644);
  });

  it('installs a config whose su account and group exist', () => {
    config('mine', `/var/log/x.log {\n  su ${me} ${myGroup}\n}\n`);
    install();
    expect(fs.existsSync(path.join(target, 'mine'))).toBe(true);
  });

  it('skips a config whose su account is missing, and installs the rest', () => {
    config('gone', '/var/log/x.log {\n    su cidrella-nosuch cidrella-nosuch\n}\n');
    config('plain', '/var/log/y.log {\n  rotate 1\n}\n');
    const out = install();
    expect(out).toContain('WARN Skipped logrotate config gone');
    expect(fs.readdirSync(target)).toEqual(['plain']);
  });

  it('skips a config whose su group is missing', () => {
    config('nogroup', `/var/log/x.log {\n  su ${me} cidrella-nosuch\n}\n`);
    expect(install()).toContain('WARN Skipped logrotate config nogroup');
    expect(fs.readdirSync(target)).toEqual([]);
  });

  it('does nothing on a host without the target directory', () => {
    config('plain', '/var/log/x.log {}\n');
    expect(install(src, path.join(dir, 'missing'))).toBe('DONE\n');
  });

  it('rotates pdns.log as the web app, in the daemon group', () => {
    const pdns = fs.readFileSync(path.join(CONFIGS, 'cidrella-pdns'), 'utf8');
    expect(pdns).toMatch(/^\s+su cidrella cidrella-pdns$/m);
  });
});
