/**
 * A DNS or DHCP daemon's directory, shared with the daemon's own account
 * through its group (SEC-070-10). The scripts make it setgid; the web app
 * only keeps the group's access, and never sets the bit (RestrictSUIDSGID).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureSharedDir } from '../../../../src/backends/shared/daemon-dir.js';

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-dir-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const modeOf = (p) => fs.statSync(p).mode & 0o7777;

describe('ensureSharedDir', () => {
  it('makes a missing directory, its parents too, with the group able to write it', () => {
    const target = path.join(dir, 'pdns', 'auth');
    ensureSharedDir(target);
    expect(modeOf(target)).toBe(0o770);
  });

  it('gives the group back its access on one the web app owns', () => {
    const target = path.join(dir, 'kea');
    fs.mkdirSync(target);
    fs.chmodSync(target, 0o750);
    ensureSharedDir(target);
    expect(modeOf(target)).toBe(0o770);
  });

  it('keeps the setgid bit a new directory takes from its parent', () => {
    const parent = path.join(dir, 'pdns');
    fs.mkdirSync(parent);
    fs.chmodSync(parent, 0o2770);
    const target = path.join(parent, 'auth');
    ensureSharedDir(target);
    expect(modeOf(target)).toBe(0o2770);
  });

  it('never chmods a setgid one, which would clear the bit', () => {
    const target = path.join(dir, 'kea');
    fs.mkdirSync(target);
    fs.chmodSync(target, 0o2750);
    ensureSharedDir(target);
    expect(modeOf(target)).toBe(0o2750);
  });

  it('leaves one the group can already use as it is, setgid kept', () => {
    const target = path.join(dir, 'radvd');
    fs.mkdirSync(target);
    fs.chmodSync(target, 0o2770);
    ensureSharedDir(target);
    expect(modeOf(target)).toBe(0o2770);
  });
});
