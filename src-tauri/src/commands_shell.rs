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

#[command]
pub fn open_external(url: String) -> Result<(), String> {
    tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| e.to_string())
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
    use super::get_app_version;

    #[test]
    fn app_version_matches_cargo_package() {
        assert_eq!(get_app_version(), env!("CARGO_PKG_VERSION"));
        assert!(!get_app_version().is_empty());
    }
}
