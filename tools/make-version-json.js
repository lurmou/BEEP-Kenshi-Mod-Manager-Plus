#!/usr/bin/env node
// Generates the static update manifest consumed by lib/updater.js.
//
// Usage:
//   node tools/make-version-json.js --base https://your-server.example/beep-plus
//   node tools/make-version-json.js --base https://cdn.example.com/beep --notes "Fixed X"
//
// Run it after `npm run build`, with the zips uploaded next to the manifest.
// Host the output at the URL you put in CUSTOM_SOURCES (lib/updater.js).

const fs = require('fs');
const path = require('path');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const pkg = require('../package.json');
const productName = (pkg.build && pkg.build.productName) || pkg.name;
const version = arg('version', pkg.version);
const base = arg('base', '');
const notes = arg('notes', `${productName} ${version}`);
const outPath = arg('out', path.join(__dirname, '..', 'dist', 'version.json'));

if (!base) {
  console.error('Missing --base <url>. Example:\n  node tools/make-version-json.js --base https://example.com/beep-plus');
  process.exit(1);
}

const trimmed = base.replace(/\/+$/, '');
const manifest = {
  version,
  win: `${trimmed}/BEEP-Plus-${version}-win.zip`,
  linux: `${trimmed}/BEEP-Plus-${version}-linux.zip`,
  notes,
  page: trimmed,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

console.log(`Wrote ${outPath}`);
console.log(JSON.stringify(manifest, null, 2));
console.log('\nNext: upload the zips and version.json to that directory, then point');
console.log('CUSTOM_SOURCES in lib/updater.js at the manifest URL.');
