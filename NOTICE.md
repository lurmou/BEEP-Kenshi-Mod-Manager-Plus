# NOTICE

BEEP Kenshi Mod Manager Plus is distributed under the MIT License; see [LICENSE](LICENSE). This file collects attribution for the original project, third-party assets and dependencies. It is informational and does not change the license of any component.

## Original project

**BEEP Kenshi Mod Manager**  
Copyright (c) 2026 Derthi  
https://github.com/Derthi/BEEP-Kenshi-Mod-Manager  
Licensed under the MIT License.

This repository continues that project. The upstream commit history and copyright notice are retained.

## Project modifications

**BEEP Kenshi Mod Manager Plus**  
Copyright (c) 2026 lurmou  
https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus

The Tauri 2 and Rust backend, the management features added in 1.4 and the documentation in this repository are modifications by lurmou under the same MIT License.

## Kenshi assets and trademarks

- `renderer/kenshi-map.jpg` is derived from Kenshi's in-game GUI map texture.
- `renderer/Beep.jpg`, `renderer/BeepFull.webp`, `icon.ico`, `icon.png` and `src-tauri/icons/` contain Beep artwork from Kenshi.
- Screenshots under `docs/screenshots/` show the application and its user interface, including the artwork above.

Kenshi and its assets are the property of **Lo-Fi Games**. They are **not** covered by the MIT License. They are included for the same non-commercial, player-facing purpose as in the original project. Kenshi is a trademark of Lo-Fi Games; this tool is unofficial and is neither affiliated with nor endorsed by Lo-Fi Games.

## Rust dependencies

The application is built with Tauri 2 and Rust. Direct dependencies declared in `src-tauri/Cargo.toml` are:

- **Apache-2.0 OR MIT** — `tauri`, `tauri-build`, `tauri-plugin-dialog`, `tauri-plugin-log`, `tauri-plugin-opener`, `tauri-plugin-single-instance`, `tauri-plugin-window-state`, `base64`, `futures-util`, `log`, `rayon`, `reqwest`, `rustc-hash`, `serde`, `serde_json`, `sha2`.
- **MIT** — `bincode`, `minisign-verify`, `tokio`.

The complete dependency graph, versions and checksums are recorded in `src-tauri/Cargo.lock`. Transitive dependencies remain under their own licenses; consult each crate's package metadata for the exact terms.

## Node.js and legacy Electron dependencies

Build and development dependencies declared in `package.json` include:

- **MIT** — Electron, electron-builder, rcedit.
- **Apache-2.0** — sharp.
- **Apache-2.0 OR MIT** — `@tauri-apps/cli`.

The complete dependency graph and versions are recorded in `package-lock.json`. The `main.js`, `preload.js`, `lib/` and `worker/` directories are the legacy Electron backend retained for reference and are covered by this project's MIT License.

## Bundled and fetched code

No third-party source code is vendored in this repository beyond the dependencies described above. Dependencies are fetched from their package registries at build time. Web content opened through the embedded browser (mod pages, the Workshop and the modding guide) is served by its respective site and is not part of this repository.

## Attribution corrections

If you believe an attribution is missing or inaccurate, please open an issue at https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/issues with the relevant file and source.
