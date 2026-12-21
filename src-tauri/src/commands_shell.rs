//! Port of the shell-style handlers in main.js: opening URLs, revealing files,
//! and opening the game's local Mods folder.

use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use tauri::command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Validate a URL before handing it to the OS opener, returning the
/// normalized form that is actually opened.
///
/// Several callers pass URLs that come from a server response (the custom
/// update source's `page` field, the feedback service's `github_issue_url`,
/// Steam collection data), and the opener dispatches to whatever protocol
/// handler the OS has registered for the scheme. Only the shapes the
/// renderer legitimately opens are allowed: `http(s)` pages and the two
/// Steam client forms (`steam://openurl/<http(s) URL>` and
/// `steam://url/CommunityFilePage/<id>`). Everything else — `file:`,
/// `ms-msdt:`, `steam://rungameid/...`, embedded credentials, hostless or
/// relative URLs — is rejected instead of reaching a protocol handler.
/// Opening the parsed/normalized string (not the raw input) also removes
/// parser differentials from stripped tabs/newlines or backslash tricks.
fn validate_external_url(raw: &str) -> Result<String, String> {
    let parsed = tauri::Url::parse(raw)
        .map_err(|_| "Blocked external URL: not a valid absolute URL".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Blocked external URL: embedded credentials are not allowed".to_string());
    }
    match parsed.scheme() {
        "http" | "https" => {
            if parsed.host_str().is_none_or(|h| h.is_empty()) {
                return Err("Blocked external URL: missing host".to_string());
            }
            Ok(parsed.to_string())
        }
        "steam" => validate_steam_url(&parsed),
        _ => Err("Blocked external URL: unsupported scheme".to_string()),
    }
}

fn validate_steam_url(parsed: &tauri::Url) -> Result<String, String> {
    let host = parsed.host_str().unwrap_or_default();
    if host.eq_ignore_ascii_case("openurl") {
        // steam://openurl/<nested URL>; the nested URL's query/fragment are
        // parsed as this URL's own, so reassemble before validating it.
        let mut nested = parsed.path().trim_start_matches('/').to_string();
        if let Some(query) = parsed.query() {
            nested.push('?');
            nested.push_str(query);
        }
        if let Some(fragment) = parsed.fragment() {
            nested.push('#');
            nested.push_str(fragment);
        }
        let nested = tauri::Url::parse(&nested)
            .map_err(|_| "Blocked external URL: invalid nested Steam URL".to_string())?;
        let nested_ok = matches!(nested.scheme(), "http" | "https")
            && nested.host_str().is_some_and(|h| !h.is_empty())
            && nested.username().is_empty()
            && nested.password().is_none();
        if nested_ok {
            return Ok(parsed.to_string());
        }
        return Err("Blocked external URL: Steam openurl target must be http(s)".to_string());
    }
    if host.eq_ignore_ascii_case("url") {
        // steam://url/CommunityFilePage/<numeric workshop id>
        let id = parsed
            .path()
            .strip_prefix("/CommunityFilePage/")
            .unwrap_or_default();
        if !id.is_empty()
            && id.bytes().all(|b| b.is_ascii_digit())
            && parsed.query().is_none()
            && parsed.fragment().is_none()
        {
            return Ok(parsed.to_string());
        }
        return Err("Blocked external URL: unsupported Steam URL".to_string());
    }
    Err("Blocked external URL: unsupported Steam URL".to_string())
}

#[command]
pub fn open_external(url: String) -> Result<(), String> {
    let validated = validate_external_url(&url)?;
    tauri_plugin_opener::open_url(&validated, None::<&str>).map_err(|e| e.to_string())
}

#[command]
pub fn show_in_folder(file_path: String) -> Result<(), String> {
    tauri_plugin_opener::reveal_item_in_dir(&file_path).map_err(|e| e.to_string())
}

/// Resolve the game's Mods folder case-insensitively (main.js:292-309).
#[command]
pub fn open_mods_folder(game_path: String) -> Value {
    let game = Path::new(&game_path);
    let mut mods_dir = game.join("Mods");
    if !mods_dir.exists() {
        if let Ok(entries) = fs::read_dir(game) {
            if let Some(entry) = entries.flatten().find(|e| {
                e.file_type().map(|t| t.is_dir()).unwrap_or(false)
                    && e.file_name().to_string_lossy().to_ascii_lowercase() == "mods"
            }) {
                mods_dir = entry.path();
            }
        }
    }
    if !mods_dir.exists() {
        return json!({
            "success": false,
            "error": format!("Mods folder not found in {}", game_path)
        });
    }
    match tauri_plugin_opener::open_path(&mods_dir, None::<&str>) {
        Ok(_) => json!({ "success": true }),
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}

/// Create a Windows Desktop `.lnk` shortcut pointing to the running executable.
#[command]
pub fn create_desktop_shortcut() -> Value {
    #[cfg(windows)]
    {
        let exe = match std::env::current_exe() {
            Ok(p) => p,
            Err(e) => {
                return json!({
                    "success": false,
                    "error": format!("Failed to locate executable: {e}")
                });
            }
        };
        let work_dir = exe
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| Path::new(".").to_path_buf());
        create_windows_shortcut(&exe, &work_dir, "BEEP Kenshi Mod Manager Plus")
    }
    #[cfg(not(windows))]
    {
        json!({
            "success": false,
            "error": "Desktop shortcut creation is only supported on Windows."
        })
    }
}

#[cfg(windows)]
fn create_windows_shortcut(target: &Path, work_dir: &Path, shortcut_name: &str) -> Value {
    let script = "$desktop = [Environment]::GetFolderPath('Desktop'); \
        if (-not $desktop) { throw 'Desktop folder not found' }; \
        $lnk = Join-Path $desktop ($env:BEEP_SC_NAME + '.lnk'); \
        $ws = New-Object -ComObject WScript.Shell; \
        $sc = $ws.CreateShortcut($lnk); \
        $sc.TargetPath = $env:BEEP_SC_TARGET; \
        $sc.WorkingDirectory = $env:BEEP_SC_WORKDIR; \
        $sc.IconLocation = $env:BEEP_SC_TARGET + ',0'; \
        $sc.Description = $env:BEEP_SC_NAME; \
        $sc.Save(); \
        Write-Output $lnk";

    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("BEEP_SC_NAME", shortcut_name)
        .env("BEEP_SC_TARGET", target)
        .env("BEEP_SC_WORKDIR", work_dir)
        .creation_flags(CREATE_NO_WINDOW);

    match cmd.output() {
        Ok(out) if out.status.success() => {
            let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
            json!({ "success": true, "path": path })
        }
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            json!({
                "success": false,
                "error": if stderr.is_empty() {
                    format!("PowerShell exited with status {}", out.status)
                } else {
                    stderr
                }
            })
        }
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}

#[cfg(test)]
mod tests {
    use super::{get_app_version, validate_external_url};

    #[test]
    fn app_version_matches_cargo_package() {
        assert_eq!(get_app_version(), env!("CARGO_PKG_VERSION"));
        assert!(!get_app_version().is_empty());
    }

    #[test]
    fn external_url_allows_legitimate_shapes() {
        // Healthy paths: every shape the renderer actually opens.
        for url in [
            "https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases",
            "https://steamcommunity.com/sharedfiles/filedetails/?id=2983145281",
            "http://example.com/page",
            "HTTPS://Example.COM/Path",
            "steam://openurl/https://steamcommunity.com/sharedfiles/filedetails/?id=2983145281",
            "steam://openurl/http://example.com/page",
            "steam://url/CommunityFilePage/2983145281",
        ] {
            assert!(validate_external_url(url).is_ok(), "should allow {url}");
        }
    }

    #[test]
    fn external_url_normalizes_what_it_opens() {
        // The opener receives the parsed form, so stripped tabs and
        // backslash tricks cannot smuggle a different target past the check.
        assert_eq!(
            validate_external_url("ht\ttps://example.com/").unwrap(),
            "https://example.com/"
        );
        assert_eq!(
            validate_external_url("https:\\\\example.com\\page").unwrap(),
            "https://example.com/page"
        );
    }

    #[test]
    fn external_url_blocks_protocol_handlers_and_bad_shapes() {
        for url in [
            "file:///C:/Windows/System32/calc.exe",
            "ms-msdt:/id PCWDiagnostic",
            "search-ms:query=x",
            "vscode://file/C:/x",
            "javascript:alert(1)",
            "mailto:someone@example.com",
            "tel:+123456",
            "steam://rungameid/440",
            "steam://install/440",
            "steam://openurl/file:///C:/x",
            "steam://openurl/javascript:alert(1)",
            "steam://openurl/https://user:pass@example.com/",
            "steam://url/CommunityFilePage/not-a-number",
            "steam://url/CommunityFilePage/123/extra",
            "steam://url/CommunityFilePage/",
            "https://user:pass@example.com/",
            "https://",
            "//evil.example/x",
            "/relative/path",
            "",
            "not a url",
        ] {
            assert!(validate_external_url(url).is_err(), "should block {url:?}");
        }
    }
}
