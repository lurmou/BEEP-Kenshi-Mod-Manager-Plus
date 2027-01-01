# BEEP Kenshi Mod Manager Plus — Contributor & AI Agent Guide

Windows x64 desktop load-order manager for Kenshi: Tauri 2 shell, Rust backend
(`src-tauri/`), HTML/CSS renderer (`renderer/`) whose TypeScript core (`renderer/src/`)
is typechecked and bundled with Vite into `renderer/dist/`. Read [CONTRIBUTING.md](CONTRIBUTING.md) and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before designing or modifying
anything; this file is the operating contract on top of them, not a substitute.

## Architecture boundaries

- **Tauri is the product.** The Electron backend (`main.js`, `preload.js`,
  `lib/`, `worker/`) is a reference implementation kept for comparison. New
  work targets Tauri; do not add features to the Electron path, and do not
  delete it without an explicit decision recorded in an issue or PR.
- **The `window.api` contract is stable.** Renderer code calls `window.api.*`
  only. A new backend operation means three coordinated changes: a registered
  Rust command in `src-tauri/src/`, a forwarding entry in
  `renderer/src/lib/bridge.ts` (installed by `renderer/src/core-entry.ts`), and the renderer call site. The adapter must
  keep rejecting unimplemented methods explicitly — never fail silently.
- `tauri.conf.json` must keep `withGlobalTauri: true`; without it the adapter
  cannot see `window.__TAURI__` and the app breaks at startup.
- Long-running work (conflict scans, downloads) runs off the UI thread and
  reports through throttled Tauri events (`worker-progress`,
  `update-progress`). Do not flood the WebView with per-item events.
- Pure renderer logic that can be tested without a DOM belongs in a helper
  module (see `renderer/selection-helpers.js`) with coverage in
  `tools/test-selection.js`, not inline in `renderer/app.js`.

## Data-safety invariants (user files are not ours to lose)

- `mods.cfg` is written with **CRLF** line endings, via a temporary file plus
  rename, after copying the previous file to `mods.cfg.backup` (plus a
  timestamped copy when content actually changes, pruned to the latest ten).
  Any change to load-order persistence must preserve all four properties and
  add or update a Rust test proving them.
- `config.json` is passed through as a JSON value: unknown fields written by
  other versions must survive a load/save round trip. Back up to
  `config.json.bak` before overwriting.
- Profile switching must not rewrite `mods.cfg` until the user explicitly
  saves or plays.
- Link handling (`commands_links.rs`) touches real Workshop directories:
  verify the target of a link before replacing or removing it, and never
  delete through a link into the Workshop tree. A stale or broken link is a
  repairable state, not proof of a healthy one.
- Downloads that will be executed or installed (updater, ecosystem tools)
  verify integrity **fail-closed**: missing asset, fetch failure, empty body,
  or checksum mismatch rejects that source and moves to the next mirror.
  "Verification unavailable" must never degrade to "install anyway".

## Security and release rules

- The updater signing key is never committed, printed, or pasted into issues,
  PRs, or logs. Release archives are signed manually; the unsigned CI
  artifact is a build check and must not be distributed as a release.
- Version numbers stay in sync across `package.json`, `package-lock.json`,
  `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` in the same change.
- Treat every path, mod name, and archive entry coming from disk or network as
  untrusted input: no shell string interpolation, no path traversal out of the
  intended directory, no logging of credentials or full local paths in
  user-facing diagnostics.
- Dependency updates are verified individually (changelog, breaking changes,
  CI) before merging. Major bumps are never auto-merged.

## Code intelligence workflow

- **Own code first, symbol-level:** for Rust, prefer an LSP-backed tool
  (Serena/rust-analyzer) — symbol overview before reading a large module,
  reference lookup before renaming or changing a command signature, and
  diagnostics immediately after editing instead of waiting for CI. Note the
  blind spots: trait-method references, macro-generated code, and
  `cfg`-gated code for other targets are not fully covered by diagnostics.
- **Text search with `rg`**, structural audit with `ast-grep` (YAML `kind:`
  rules for multi-line signatures and attribute-heavy code; bare inline
  patterns miss those forms). Summarise large JSON output in the shell; never
  paste hundreds of KB of raw results into context.
- Kenshi's own binaries and mod files are inputs, not source to refactor:
  parser changes in `binary_parser.rs` are verified against fixture-shaped
  tests covering every block form (bool, float, int, vec3, quat, string,
  file, section), not only the form that motivated the change.

## Verification gate (before calling anything done)

Reproduce first: for a bug fix, demonstrate the failure on unmodified code
(failing test or recorded manual repro), enumerate every form the scenario
can take, then fix and cover each form with a test. Report exactly what was
run; a skipped or unavailable check is stated as such, never as a pass.

```bash
# Rust backend
cargo fmt --manifest-path src-tauri/Cargo.toml --check
(cd src-tauri && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked)

# Renderer helpers and localisation integrity (11 locales, key parity).
# test-selection.js loads renderer/dist/beep-core.cjs, so build the UI
# core first — on a fresh clone it does not exist yet.
npm ci
npm run typecheck
npm run build:ui
node tools/test-selection.js
node tools/check-locales.js
```

- UI or flow changes additionally need a manual pass against a real Kenshi
  installation (discovery, save/restore round trip with backups, conflict
  scan, profile switch) — use a game directory you can afford to modify, and
  say in the PR which flows were exercised.
- New user-facing strings go into every file in `renderer/locales/` in the
  same change; `check-locales.js` enforces parity and placeholder shape.
- Pre-commit gates live in `.lefthook.yml` (gitleaks, cargo fmt, frontend and
  i18n tests, shellcheck, actionlint). Install once with `lefthook install`;
  do not bypass a failing gate with `--no-verify` to land a change.
- CI (`.github/workflows/ci.yml`) runs Rust checks and the Windows build
  (typecheck, `build:ui`, JS syntax checks, Node helper tests,
  check-locales, full `npm run tauri:build`) on windows-latest, plus a
  Security & Lint job (gitleaks, actionlint, zizmor, cargo-deny, Tauri
  audit) on ubuntu-latest. A green local subset is not a substitute for CI on
  Windows-specific code paths.
