# Contributing

## Before you start

- This project is a Windows x64 desktop application. Development requires Node.js 20+, Rust stable and the WebView2 runtime.
- Kenshi is required for meaningful manual verification. Use a real Steam or GOG installation, but avoid saving or restoring against a game directory you cannot afford to modify.
- The 1.4 application is the Tauri build. The Electron backend (`main.js`, `preload.js`, `lib/`, `worker/`) is kept for reference and is not the target of new work.
- By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

```bash
npm install
npm run tauri:dev
```

The Tauri CLI is declared in `devDependencies`. If the Rust linker fails on the GNU toolchain, install Visual Studio Build Tools with the MSVC and Windows SDK components and build with the MSVC target.

## Project conventions

- Keep the `window.api` contract stable. Renderer code calls `window.api.*`; new backend operations go through `renderer/src/lib/bridge.ts` and a registered Tauri command.
- Preserve compatibility with existing `config.json` and `mods.cfg` files. `config.json` is passed through as a JSON value, and `mods.cfg` must use CRLF line endings.
- Keep the previous file before destructive writes. Load-order saves create `mods.cfg.backup` plus a timestamped copy; config saves create `config.json.bak`.
- Release archives must be signed. The private key is never committed; see `tools/zip-tauri.js` and `TAURI_SIGNING_PRIVATE_KEY_PATH`.
- Version numbers must stay in sync across `package.json`, `package-lock.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`.

## Verification

Automated coverage consists of Rust unit tests across the backend modules in `src-tauri/src/` (load-order backups, mod header parsing, patching, updater, network and link handling, among others) and Node tests for the pure renderer helpers in `tools/test-selection.js`. UI flows are still verified by running the application and checking the affected flow against a real mod list.

Run the automated tests with:

```bash
cd src-tauri
cargo test --locked
cd ..
npm ci
npm run typecheck
npm run build:ui
node tools/test-selection.js
node tools/check-locales.js
```

Before a release, at minimum:

1. Start the packaged executable with `WebView2Loader.dll` next to it.
2. Discover local and Workshop mods and check that duplicate filenames do not create duplicate columns.
3. Save and restore a load order; confirm the backups appear and round-trip.
4. Run a conflict scan and open the overview and a detail view.
5. Switch a profile and confirm `mods.cfg` is not rewritten until Save or Play.
6. Check the in-app update against the previous release.

## Continuous integration

Every push to `main`, every pull request and every manual run executes `.github/workflows/ci.yml` on `windows-latest`:

- **Rust checks** — `cargo clippy --locked --all-targets -- -D warnings` and `cargo test --locked` in `src-tauri`.
- **Windows build** — after the checks pass, `npm ci`, TypeScript typecheck and UI build (`npm run typecheck`, `npm run build:ui`), JavaScript syntax checks, the Node helper tests (`node tools/test-selection.js`, `node tools/check-locales.js`) and `npm run tauri:build`.
- **Artifact** — the unsigned release executable (and `WebView2Loader.dll` when produced by the toolchain) is uploaded as `beep-plus-windows-<sha>` for seven days.

The CI artifact is a build check, not a release. It is not signed and must not be distributed. Publishing a release remains a manual step with the signing key.

## Commit and release notes

- Commit messages are short English sentences. The body may be Chinese when it adds useful context.
- Release notes use a factual register, grouped under **Added**, **Changed**, **Fixed** and **Removed**. One sentence per item, describing what changed and its impact. Do not include internal reasoning or conversational phrasing.
- Do not publish a build until the package, checksum and signature have been verified.

## Reporting issues

Include the application version, Windows version, whether Kenshi is from Steam or GOG, and the relevant log excerpt. The Tauri log plugin writes to `%LOCALAPPDATA%\com.beepkenshi.modmanagerplus\logs\`; the configuration directory is `%APPDATA%\com.beepkenshi.modmanagerplus\`.

Do not attach a real `config.json` without checking it for local paths or personal notes.
