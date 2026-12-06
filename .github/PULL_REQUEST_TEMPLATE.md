## Summary / 改动说明

<!-- Summarize what changed, why, and any relevant Issue (#...). -->

- Related Issue (if any): `#`

## Verification Checklist (per CONTRIBUTING.md)

- [ ] `cargo clippy --all-targets -- -D warnings` and `cargo test` pass in `src-tauri`
- [ ] `node --check` passes for modified JS files (`renderer/app.js`, `renderer/tauri-adapter.js`, `tools/zip-tauri.js`) and `npm run tauri:build` / manual checks pass as needed
- [ ] Preserved the `window.api` contract via `renderer/tauri-adapter.js`
- [ ] Preserved `config.json` compatibility, `mods.cfg` CRLF line endings, and backup files (`mods.cfg.backup` / `config.json.bak`)
- [ ] If bumping version, synced across `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`
- [ ] Confirmed no signing private key (`TAURI_SIGNING_PRIVATE_KEY_PATH`) or personal `config.json` is committed