#!/usr/bin/env node
// Packaging step for the Tauri build.
//
// tauri.conf.json sets bundle.active = false: MSI/NSIS bundling downloads WiX
// and NSIS from GitHub, which is frequently unreachable here, and the release
// only ships the bare exe anyway. This script zips the exe (plus the WebView2
// loader it links against) under the name convention the updater expects
// (<name>-win.zip in the release assets).
//
// Usage: npm run tauri:build && npm run tauri:zip

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, execSync } = require('child_process');

const pkg = require('../package.json');
const root = path.join(__dirname, '..');
const exeName = 'beep-kenshi-mod-manager-plus.exe';
const exe = path.join(root, 'src-tauri', 'target', 'release', exeName);
// Tauri links WebView2Loader.dll dynamically on this toolchain. Without it the
// exe exits with STATUS_DLL_NOT_FOUND (0xC0000135) before any window appears.
const loader = path.join(root, 'src-tauri', 'target', 'release', 'WebView2Loader.dll');

if (!fs.existsSync(exe)) {
  console.error(`Missing ${exe}. Run "npm run tauri:build" first.`);
  process.exit(1);
}
if (!fs.existsSync(loader)) {
  console.error(`Missing ${loader}. Run "npm run tauri:build" first.`);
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
    `Compress-Archive -LiteralPath '${quote(exe)}','${quote(loader)}' -DestinationPath '${quote(zipPath)}' -Force`,
  ],
  { stdio: 'inherit' },
);

const size = (fs.statSync(zipPath).size / 1048576).toFixed(1);
console.log(`Wrote ${zipPath} (${size} MB)`);

// Publish this next to the zip as `<zip>.sha256`; the in-app updater fetches it
// and refuses an archive whose hash does not match.
const digest = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
const checksumPath = `${zipPath}.sha256`;
fs.writeFileSync(checksumPath, `${digest}  ${path.basename(zipPath)}\n`, 'utf8');
console.log(`Wrote ${checksumPath}`);

// Sign the archive for the in-app updater. The private key must not live in the
// repository: pass its path with TAURI_SIGNING_PRIVATE_KEY_PATH (defaults to the
// user profile). BEEP_ALLOW_UNSIGNED=1 is only for local test builds.
const signingKey =
  process.env.TAURI_SIGNING_PRIVATE_KEY_PATH ||
  (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, '.beep-kenshi-updater.key') : '');

if (signingKey && fs.existsSync(signingKey)) {
  const cli = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tauri.cmd' : 'tauri');
  const keyPassword = process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD || '';
  // .cmd shims need a shell; keep the paths quoted for spaces in user profiles.
  execSync(
    `"${cli}" signer sign -f "${signingKey}" --password=${keyPassword} --app-version "${pkg.version}" "${zipPath}"`,
    { stdio: 'inherit' },
  );
  console.log(`Wrote ${zipPath}.sig`);
} else if (process.env.BEEP_ALLOW_UNSIGNED === '1') {
  console.warn('warning: publishing an unsigned update archive (BEEP_ALLOW_UNSIGNED=1)');
} else {
  console.error(
    `Missing signing key at ${signingKey || '(not configured)'}. ` +
      'Set TAURI_SIGNING_PRIVATE_KEY_PATH, or BEEP_ALLOW_UNSIGNED=1 for a local test build.',
  );
  process.exit(1);
}
