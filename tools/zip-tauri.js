#!/usr/bin/env node
// Packaging step for the Tauri build.
//
// tauri.conf.json sets bundle.active = false: MSI/NSIS bundling downloads WiX
// and NSIS from GitHub, which is frequently unreachable here, and the release
// only ships the bare exe anyway. This script zips that exe under the same
// name convention the updater expects (<name>-win.zip in the release assets).
//
// Usage: npm run tauri:build && npm run tauri:zip

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const pkg = require('../package.json');
const root = path.join(__dirname, '..');
const exeName = 'beep-kenshi-mod-manager-plus.exe';
const exe = path.join(root, 'src-tauri', 'target', 'release', exeName);

if (!fs.existsSync(exe)) {
  console.error(`Missing ${exe}. Run "npm run tauri:build" first.`);
  process.exit(1);
}

const outDir = path.join(root, 'dist-tauri');
fs.mkdirSync(outDir, { recursive: true });

const zipPath = path.join(outDir, `BEEP-Plus-${pkg.version}-win.zip`);
if (fs.existsSync(zipPath)) fs.rmSync(zipPath);

// The asset name must contain "win" and end in ".zip" or the updater refuses it.
const quote = (value) => value.replace(/'/g, "''");
execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `Compress-Archive -LiteralPath '${quote(exe)}' -DestinationPath '${quote(zipPath)}' -Force`,
  ],
  { stdio: 'inherit' },
);

const size = (fs.statSync(zipPath).size / 1048576).toFixed(1);
console.log(`Wrote ${zipPath} (${size} MB)`);
