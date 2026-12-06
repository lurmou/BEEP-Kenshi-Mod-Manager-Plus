# Security Policy / 安全政策

## Supported Versions / 支持的版本

| Version | Supported |
| --- | --- |
| `main` / `1.5.x` | Yes |

## Reporting a Vulnerability / 漏洞报告

**Please do not disclose security vulnerabilities or unpatched bypasses in public Issues.**

Use GitHub **Private Vulnerability Reporting** to report security issues privately:

- <https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/security/advisories/new>

When reporting, please include:
- Application version or commit SHA
- Reproduction steps or minimal PoC
- Affected file/mod path or boundary (updater signature check, local file handling, IPC/local ecosystem)

## Security & Integrity Notes

- **Release Signing & Verification**: Official builds verify updates via `minisign-verify`. Signing private keys (`TAURI_SIGNING_PRIVATE_KEY_PATH`) must never be committed or uploaded.
- **Load-Order & Config Safety**: Destructive writes create backups (`mods.cfg.backup` + timestamped copies, `config.json.bak`) before updating files; source mod files are never mutated for translations.
- **Local Config Privacy**: Do not share an unredacted `config.json` from `%APPDATA%\com.beepkenshi.modmanagerplus\` publicly if it contains local paths or personal mod notes.