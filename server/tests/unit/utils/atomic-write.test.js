/**
 * atomicWrite replaces a file in one rename, and its temp name, which is
 * known in advance, is never followed: another account may write in the
 * directory (the DNS proxy's, SEC-070-06).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { atomicWrite } from '../../../src/utils/atomic-write.js';

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-write-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('atomicWrite', () => {
  it('writes the file with the mode asked for', () => {
    const file = path.join(dir, 'config.json');
    atomicWrite(file, '{"a":1}', { mode: 0o640 });
    expect(fs.readFileSync(file, 'utf8')).toBe('{"a":1}');
    expect(fs.statSync(file).mode & 0o777).toBe(0o640 & ~process.umask());
  });

  it('does not write through a link planted at its temp name', () => {
    const file = path.join(dir, 'config.json');
    const victim = path.join(dir, 'victim');
    fs.writeFileSync(victim, 'untouched');
    fs.symlinkSync(victim, path.join(dir, `.config.json.tmp.${process.pid}`));
    atomicWrite(file, 'new');
    expect(fs.readFileSync(victim, 'utf8')).toBe('untouched');
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(false);
  });
});
