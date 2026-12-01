// Builds the size-reduced package that is published to the mirror.
//
// Chromium ships 55 locale packs (42 MB unpacked); the application only has Chinese
// and English strings, so the other 53 are never read. Dropping them cuts the archive
// from ~116 MB to ~80 MB, which keeps it under the 100 MB file limit some mirrors
// enforce.
//
// Usage: node tools/build-lite.js
// Output: dist-lite/win-unpacked/  (zip it the same way as the full build)

const path = require('path');
const { build, Platform } = require('electron-builder');

const pkg = require(path.join(__dirname, '..', 'package.json'));

(async () => {
  const result = await build({
    targets: Platform.WINDOWS.createTarget('dir'),
    config: {
      ...pkg.build,
      electronLanguages: ['zh-CN', 'en-US'],
      directories: {
        ...(pkg.build.directories || {}),
        output: 'dist-lite',
      },
    },
  });

  const files = result || [];
  for (const f of files) {
    console.log(`built: ${f}`);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
