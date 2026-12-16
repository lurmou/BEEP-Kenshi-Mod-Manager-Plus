//! Port of the process-launch and folder-open handlers in main.js.
//!
//! Uses std::process::Command directly — no shell plugin needed. Launched
//! processes are detached so closing the manager does not close the game.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const DETACHED_PROCESS: u32 = 0x00000008;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn find_first(dir: &Path, candidates: &[&str]) -> Option<PathBuf> {
    candidates
        .iter()
        .map(|name| dir.join(name))
        .find(|p| p.exists())
}

fn spawn_detached(exe: &Path, cwd: &Path) -> Result<(), String> {
    let mut cmd = Command::new(exe);
    cmd.current_dir(cwd);
    #[cfg(windows)]
    {
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to launch {}: {}", exe.display(), e))
}

#[command]
pub fn launch_game(game_path: String) -> Value {
    let dir = Path::new(&game_path);
    let exe = match find_first(
        dir,
        &["kenshi_x64.exe", "kenshi_GOG_x64.exe", "kenshi.exe"],
    ) {
        Some(p) => p,
        None => {
            return json!({
                "success": false,
                "error": format!("Could not find Kenshi executable in {}", game_path)
            })
        }
    };

    #[cfg(target_os = "linux")]
    {
        // Mirrors main.js: try Steam (Proton) first, fall back to wine.
        if Command::new("xdg-open")
            .arg("steam://rungameid/233860")
            .status()
            .map(|s| !s.success())
            .unwrap_or(true)
        {
            if let Err(e) = spawn_detached(Path::new("wine"), dir) {
                return json!({ "success": false, "error": e });
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        if let Err(e) = spawn_detached(&exe, dir) {
            return json!({ "success": false, "error": e });
        }
    }
    json!({ "success": true })
}

#[command]
pub fn launch_fcs(game_path: String) -> Value {
    let dir = Path::new(&game_path);
    let exe = match find_first(dir, &["forgotten construction set.exe", "FCS_gog.exe"]) {
        Some(p) => p,
        None => {
            return json!({
                "success": false,
                "error": format!(
                    "Could not find the FCS executable (forgotten construction set.exe or FCS_gog.exe) in {}",
                    game_path
                )
            })
        }
    };

    #[cfg(target_os = "linux")]
    {
        if Command::new("xdg-open")
            .arg("steam://rungameid/285220")
            .status()
            .map(|s| !s.success())
            .unwrap_or(true)
        {
            if let Err(e) = spawn_detached(Path::new("wine"), dir) {
                return json!({ "success": false, "error": e });
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        if let Err(e) = spawn_detached(&exe, dir) {
            return json!({ "success": false, "error": e });
        }
    }
    json!({ "success": true })
}

/// The executable path reaches PowerShell through the environment, never
/// through string interpolation: a double-quoted PowerShell string is
/// expandable, so a `$` or backtick in the install path would be rewritten
/// (`$name` expands, `$(...)` is evaluated) before Start-Process sees it.
/// Same pattern as the desktop-shortcut script in commands_shell.rs.
const ADMIN_RELAUNCH_SCRIPT: &str =
    "Start-Process -FilePath $env:BEEP_RELAUNCH_EXE -Verb RunAs";

#[command]
pub fn relaunch_as_admin(app: tauri::AppHandle) -> Value {
    #[cfg(windows)]
    {
        let exe = match std::env::current_exe() {
            Ok(p) => p,
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        };
        let mut cmd = Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            ADMIN_RELAUNCH_SCRIPT,
        ])
        .env("BEEP_RELAUNCH_EXE", &exe)
        .creation_flags(CREATE_NO_WINDOW);
        match cmd.spawn() {
            Ok(_) => {
                // Exit promptly so the single-instance lock is released before
                // the elevated copy starts (it is launched only after the user
                // accepts UAC). Waiting 500 ms left a window where the elevated
                // instance could be rejected as a "second instance".
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    app.exit(0);
                });
                json!({ "success": true })
            }
            Err(e) => json!({ "success": false, "error": e.to_string() }),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        json!({ "success": false, "error": "Admin relaunch is Windows-only" })
    }
}

#[cfg(test)]
mod tests {
    use super::ADMIN_RELAUNCH_SCRIPT;

    #[test]
    fn admin_relaunch_passes_exe_via_environment_not_interpolation() {
        // Healthy path preserved: still Start-Process with elevation.
        assert!(ADMIN_RELAUNCH_SCRIPT.starts_with("Start-Process -FilePath "));
        assert!(ADMIN_RELAUNCH_SCRIPT.ends_with(" -Verb RunAs"));
        // The path itself is never spliced into the script text, so `$`,
        // `$(...)` and backticks in the install path cannot be expanded.
        assert_eq!(
            ADMIN_RELAUNCH_SCRIPT,
            "Start-Process -FilePath $env:BEEP_RELAUNCH_EXE -Verb RunAs"
        );
        assert!(!ADMIN_RELAUNCH_SCRIPT.contains("{}"));
    }
}
