#!/usr/bin/env node
'use strict';
/**
 * Guard: every shell library in scripts/lib ships in the release tarball.
 *
 * The tarball takes scripts/ from an allowlist, scripts/release-files.txt.
 * install.sh, update.sh and the libraries themselves source each other, so a
 * library left off the list fails every install or update that reaches it
 * (as lib/data-dir.sh nearly did). The build checks the other direction, that
 * every listed path exists.
 */
const fs = require('fs');
const path = require('path');

const SCRIPTS = path.resolve(__dirname);
const listed = new Set(
  fs
    .readFileSync(path.join(SCRIPTS, 'release-files.txt'), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#')),
);
const missing = fs
  .readdirSync(path.join(SCRIPTS, 'lib'))
  .filter((name) => name.endsWith('.sh'))
  .map((name) => `lib/${name}`)
  .filter((rel) => !listed.has(rel));

if (missing.length) {
  console.error(
    `  Release-files check FAILED: scripts/release-files.txt does not list ${missing.join(', ')}.\n` +
      '  Add each to the shared shell libraries there, or the tarball ships without it.',
  );
  process.exit(1);
}
console.log('  Release-files check OK (every scripts/lib/*.sh is in release-files.txt)');
