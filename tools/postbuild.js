#!/usr/bin/env node
// Post-build step for BEEP Plus.
//
// electron-builder is invoked with `--dir` only, because two things have to happen
// before the release archive is valid:
//
//   1. The Windows exe needs its icon and version strings. electron-builder skips that
//      when signAndEditExecutable is false, so rcedit is run here.
//   2. The zip the in-app updater downloads must be created AFTER step 1 — otherwise
//      the archive ships an exe with the default Electron icon.
//
// Usage: node tools/postbuild.js [win|linux]

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const pkg = require('../package.json');
const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const platform = process.argv[2] || 'win';

const productName = pkg.build.productName;
const unpacked = path.join(dist, `${platform}-unpacked`);

if (!fs.existsSync(unpacked)) {
  console.error(`Missing ${unpacked}. Run electron-builder first.`);
  process.exit(1);
}

function stampWindowsExe() {
  const exe = path.join(unpacked, `${productName}.exe`);
  const rcedit = path.join(root, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe');

  if (!fs.existsSync(exe)) {
    console.warn(`warning: ${exe} not found, skipping icon/version stamp`);
    return;
  }
  if (!fs.existsSync(rcedit)) {
    console.warn('warning: rcedit not installed, skipping icon/version stamp');
    return;
  }

  try {
    const exeArgs = [
      exe,
      '--set-icon', path.join(root, 'icon.ico'),
      '--set-file-version', pkg.version,
      '--set-product-version', pkg.version,
      '--set-version-string', 'ProductName', productName,
      '--set-version-string', 'FileDescription', productName,
    ];
    execFileSync(rcedit, exeArgs, { stdio: 'inherit' });
    console.log(`Stamped ${path.basename(exe)} (icon, version ${pkg.version})`);
  } catch (err) {
    // Not fatal: the build is still publishable, just with default metadata.
    console.warn('warning: rcedit failed, exe metadata left untouched:', err.message);
  }
}

function makeZip(zipPath) {
  fs.rmSync(zipPath, { force: true });

  // 7za ships with electron-builder and is much faster than Compress-Archive on a
  // few-hundred-MB app directory.
  try {
    const seven = require('7zip-bin');
    execFileSync(seven.path7za, ['a', '-tzip', '-mx=5', zipPath, '.'], {
      cwd: unpacked,
      stdio: 'inherit',
    });
    return;
  } catch (err) {
    console.warn('warning: 7za unavailable, falling back to Compress-Archive:', err.message);
  }

  const ps = `Compress-Archive -Path '${path.join(unpacked, '*')}' -DestinationPath '${zipPath}' -CompressionLevel Optimal -Force`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'inherit' });
}

// Refuse to ship a half-built directory: a failed electron-builder run leaves no
// app.asar, and an asarUnpack regression leaves worker/ unable to resolve lib/.
const asarPath = path.join(unpacked, 'resources', 'app.asar');
if (!fs.existsSync(asarPath)) {
  console.error(`Missing ${asarPath}. The electron-builder run did not finish.`);
  process.exit(1);
}

const unpackedRoot = path.join(unpacked, 'resources', 'app.asar.unpacked');
for (const rel of ['worker/conflict-worker.js', 'lib/conflict-detector.js']) {
  if (!fs.existsSync(path.join(unpackedRoot, rel))) {
    console.error(`Missing app.asar.unpacked/${rel}. Check asarUnpack in package.json.`);
    process.exit(1);
  }
}

// A stale output directory ships old code under a new version number. That happens
// when electron-builder cannot delete the previous appOutDir (locked files, sandbox
// guards) and silently reuses it. Compare what is actually inside the archive.
let packagedVersion = null;
try {
  const asar = require('@electron/asar');
  packagedVersion = JSON.parse(asar.extractFile(asarPath, 'package.json').toString('utf8')).version;
} catch (err) {
  console.error(`Could not read app.asar metadata: ${err.message}`);
  process.exit(1);
}

if (packagedVersion !== pkg.version) {
  console.error(`Packaged version is ${packagedVersion}, expected ${pkg.version}.`);
  console.error('The output directory is stale — remove dist/ and rebuild.');
  process.exit(1);
}

if (platform === 'win') stampWindowsExe();

const zipName = `BEEP-Plus-${pkg.version}-${platform}.zip`;
const zipPath = path.join(dist, zipName);
makeZip(zipPath);

const sizeMb = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(1);
console.log(`Wrote ${zipPath} (${sizeMb} MB)`);
console.log(`Workshop upload folder: ${unpacked}`);
