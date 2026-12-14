//! Interoperability with external Kenshi community tools:
//! - KenshiPatcher (Workshop ID 3585091348, MIT) via its headless CLI mode
//! - KenshiFixer (Workshop ID 3618459884) detection & anchor support
//!
//! Note on Windows console attachment: KenshiPatcher's `Program.cs` calls
//! `AttachConsole(ATTACH_PARENT_PROCESS)`; if the parent is a GUI process with
//! no console, it allocates a console and blocks on `Console.ReadKey()` before
//! exiting. Wrapping invocation through `cmd.exe /C` with `CREATE_NO_WINDOW`
//! gives it a hidden parent console so it runs silently and exits cleanly.

use serde::Serialize;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use tokio::process::Command;

pub const KENSHI_PATCHER_WORKSHOP_ID: &str = "3585091348";
pub const KENSHI_FIXER_WORKSHOP_ID: &str = "3618459884";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalToolsStatus {
    pub kenshi_patcher_path: Option<String>,
    pub kenshi_fixer_path: Option<String>,
    pub kenshi_patcher_workshop_id: String,
    pub kenshi_fixer_workshop_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatcherRunResult {
    pub ok: bool,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

fn find_tool_exe(
    exe_name: &str,
    workshop_id: &str,
    game_path: &Path,
    steam_path: Option<&Path>,
    custom_path: Option<&str>,
) -> Option<PathBuf> {
    if let Some(custom) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(custom);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Some(ws) = steam_path {
        let candidate = ws.join(workshop_id).join(exe_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let in_game = game_path.join(exe_name);
    if in_game.is_file() {
        return Some(in_game);
    }
    None
}

fn build_patcher_args(action: &str, mod_filenames: &[String]) -> Result<Vec<String>, String> {
    match action {
        "updateall" => Ok(vec!["--updateall".to_string()]),
        "listpatchinfo" => Ok(vec!["--listpatchinfo".to_string()]),
        "update" | "freshpatch" | "reset" => {
            let cleaned: Vec<String> = mod_filenames
                .iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && !s.contains(['\r', '\n', '&', '|', ';', '"']))
                .collect();
            if cleaned.is_empty() {
                return Err(format!(
                    "action --{action} requires at least one mod filename"
                ));
            }
            Ok(vec![format!("--{action}"), cleaned.join(",")])
        }
        other => Err(format!("unsupported KenshiPatcher action: {other}")),
    }
}

#[tauri::command]
pub fn detect_external_tools(
    game_path: String,
    steam_path: Option<String>,
    custom_patcher_path: Option<String>,
) -> ExternalToolsStatus {
    let game = Path::new(&game_path);
    let steam_pb = steam_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let patcher = find_tool_exe(
        "KenshiPatcher.exe",
        KENSHI_PATCHER_WORKSHOP_ID,
        game,
        steam_pb.as_deref(),
        custom_patcher_path.as_deref(),
    );
    let fixer = find_tool_exe(
        "KenshiFixer.exe",
        KENSHI_FIXER_WORKSHOP_ID,
        game,
        steam_pb.as_deref(),
        None,
    );
    ExternalToolsStatus {
        kenshi_patcher_path: patcher.map(|p| p.to_string_lossy().into_owned()),
        kenshi_fixer_path: fixer.map(|p| p.to_string_lossy().into_owned()),
        kenshi_patcher_workshop_id: KENSHI_PATCHER_WORKSHOP_ID.to_string(),
        kenshi_fixer_workshop_id: KENSHI_FIXER_WORKSHOP_ID.to_string(),
    }
}

#[tauri::command]
pub async fn run_kenshi_patcher(
    exe_path: String,
    action: String,
    mod_filenames: Vec<String>,
) -> Result<PatcherRunResult, String> {
    let path = PathBuf::from(exe_path.trim());
    if !path.is_file() {
        return Err("KenshiPatcher.exe was not found at the specified path".to_string());
    }
    let fname = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if fname != "kenshipatcher.exe" {
        return Err("Executable must be KenshiPatcher.exe".to_string());
    }

    let args = build_patcher_args(action.trim(), &mod_filenames)?;
    let work_dir = path.parent().unwrap_or_else(|| Path::new("."));

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new("cmd.exe");
        cmd.arg("/C")
            .arg(&path)
            .args(&args)
            .current_dir(work_dir)
            .creation_flags(CREATE_NO_WINDOW);
        let output = cmd
            .output()
            .await
            .map_err(|e| format!("failed to launch KenshiPatcher: {e}"))?;
        let code = output.status.code().unwrap_or(-1);
        Ok(PatcherRunResult {
            ok: output.status.success(),
            exit_code: code,
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        })
    }

    #[cfg(not(windows))]
    {
        let _ = (work_dir, args);
        Err("KenshiPatcher.exe requires Windows".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn validates_patcher_cli_actions() {
        assert_eq!(
            build_patcher_args("updateall", &[]).unwrap(),
            vec!["--updateall"]
        );
        assert_eq!(
            build_patcher_args("freshpatch", &["A.mod".into(), "B.mod".into()]).unwrap(),
            vec!["--freshpatch", "A.mod,B.mod"]
        );
        assert!(build_patcher_args("update", &[]).is_err());
        assert!(build_patcher_args("rm -rf", &[]).is_err());
        assert!(build_patcher_args("reset", &["bad&cmd".into()]).is_err());
    }

    #[test]
    fn detects_patcher_and_fixer_in_workshop_dirs() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("beep-ext-tools-{uniq}"));
        let game = root.join("Kenshi");
        let ws = root.join("workshop");
        fs::create_dir_all(&game).unwrap();
        fs::create_dir_all(ws.join(KENSHI_PATCHER_WORKSHOP_ID)).unwrap();
        fs::create_dir_all(ws.join(KENSHI_FIXER_WORKSHOP_ID)).unwrap();
        fs::write(
            ws.join(KENSHI_PATCHER_WORKSHOP_ID)
                .join("KenshiPatcher.exe"),
            b"MZ",
        )
        .unwrap();
        fs::write(
            ws.join(KENSHI_FIXER_WORKSHOP_ID).join("KenshiFixer.exe"),
            b"MZ",
        )
        .unwrap();

        let status = detect_external_tools(
            game.to_string_lossy().into_owned(),
            Some(ws.to_string_lossy().into_owned()),
            None,
        );
        assert!(status
            .kenshi_patcher_path
            .as_deref()
            .unwrap()
            .ends_with("KenshiPatcher.exe"));
        assert!(status
            .kenshi_fixer_path
            .as_deref()
            .unwrap()
            .ends_with("KenshiFixer.exe"));

        let _ = fs::remove_dir_all(&root);
    }
}
