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
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::process::Stdio;
#[cfg(windows)]
use std::time::{Duration, Instant};
#[cfg(windows)]
use tauri::Emitter;
#[cfg(windows)]
use tokio::io::AsyncReadExt;
#[cfg(windows)]
use tokio::process::Command;

pub const KENSHI_PATCHER_WORKSHOP_ID: &str = "3585091348";
pub const KENSHI_FIXER_WORKSHOP_ID: &str = "3618459884";
pub const DOTNET9_DESKTOP_URL: &str =
    "https://aka.ms/dotnet/9.0/windowsdesktop-runtime-win-x64.exe";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalToolsStatus {
    pub kenshi_patcher_path: Option<String>,
    pub kenshi_fixer_path: Option<String>,
    pub kenshi_patcher_workshop_id: String,
    pub kenshi_fixer_workshop_id: String,
    pub dotnet9_desktop_installed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DotnetInstallResult {
    pub ok: bool,
    pub installed: bool,
    pub message: String,
    pub fallback_url: String,
}

pub fn has_dotnet9_desktop() -> bool {
    #[cfg(windows)]
    {
        let mut roots: Vec<PathBuf> = Vec::new();
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            roots.push(PathBuf::from(pf));
        }
        let default_pf = PathBuf::from(r"C:\Program Files");
        if !roots.iter().any(|p| p == &default_pf) {
            roots.push(default_pf);
        }
        for root in roots {
            let shared = root
                .join("dotnet")
                .join("shared")
                .join("Microsoft.WindowsDesktop.App");
            if let Ok(entries) = fs::read_dir(&shared) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if name.starts_with("9.") && entry.path().is_dir() {
                        return true;
                    }
                }
            }
        }
        false
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn sync_kenshi_app_config(exe_path: &Path, game_path: Option<&str>, steam_mods_path: Option<&str>) {
    let Some(dir) = exe_path.parent() else {
        return;
    };
    let cfg_path = dir.join("kenshiAppConfig.json");
    // Read-modify-write must distinguish "no config yet" from "config we
    // cannot understand". Treating a parse failure (hand-edit typo, BOM,
    // non-object root, non-UTF-8 bytes) as an empty object would overwrite
    // every other setting in the file with just the two path keys below, so
    // an existing but unparseable file is left untouched. An absent or
    // empty file holds no settings to lose and is created as before.
    let mut obj: Map<String, Value> = match fs::read_to_string(&cfg_path) {
        Ok(raw) if raw.trim().is_empty() => Map::new(),
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Object(map)) => map,
            _ => return,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Map::new(),
        Err(_) => return,
    };

    let mut changed = false;
    if let Some(gp) = game_path.map(str::trim).filter(|s| !s.is_empty()) {
        let missing = obj
            .get("KenshiPath")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .is_empty();
        if missing {
            obj.insert("KenshiPath".to_string(), Value::String(gp.to_string()));
            changed = true;
        }
    }
    if let Some(sp) = steam_mods_path.map(str::trim).filter(|s| !s.is_empty()) {
        let missing = obj
            .get("SteamPath")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .is_empty();
        if missing {
            obj.insert("SteamPath".to_string(), Value::String(sp.to_string()));
            changed = true;
        }
    }
    if changed {
        if let Ok(text) = serde_json::to_string_pretty(&Value::Object(obj)) {
            let _ = fs::write(&cfg_path, text);
        }
    }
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
    if let Some(steamapps) = game_path.parent().and_then(|p| p.parent()) {
        let fallback = steamapps
            .join("workshop")
            .join("content")
            .join("233860")
            .join(workshop_id)
            .join(exe_name);
        if fallback.is_file() {
            return Some(fallback);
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
            // The patcher is spawned directly (tokio Command, no shell), so
            // shell metacharacters in a mod filename (`&`, `|`, `;` are all
            // legal in Windows filenames) reach it literally and must not be
            // filtered out: silently dropping such a mod from a batch would
            // report success while that mod was never patched. The one
            // character that cannot be represented is the comma, which is
            // the list separator in this CLI protocol — a comma in a name
            // would be split into two bogus targets, so reject it (and
            // control/quote characters, which cannot occur in a real
            // filename) with an explicit error naming the mod instead.
            let mut cleaned: Vec<String> = Vec::new();
            for name in mod_filenames {
                let name = name.trim();
                if name.is_empty() {
                    continue;
                }
                if name.contains([',', '\r', '\n', '"']) {
                    return Err(format!(
                        "mod filename cannot be passed to KenshiPatcher (contains a comma or quote): {name}"
                    ));
                }
                cleaned.push(name.to_string());
            }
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
        dotnet9_desktop_installed: has_dotnet9_desktop(),
    }
}

#[tauri::command]
pub async fn run_kenshi_patcher(
    exe_path: String,
    action: String,
    mod_filenames: Vec<String>,
    game_path: Option<String>,
    steam_path: Option<String>,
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
    sync_kenshi_app_config(&path, game_path.as_deref(), steam_path.as_deref());
    let work_dir = path.parent().unwrap_or_else(|| Path::new("."));

    #[cfg(windows)]
    {
        if !has_dotnet9_desktop() {
            return Err("DOTNET9_MISSING".to_string());
        }
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new(&path);
        cmd.args(&args)
            .current_dir(work_dir)
            .creation_flags(CREATE_NO_WINDOW);
        let output = cmd
            .output()
            .await
            .map_err(|e| format!("failed to launch KenshiPatcher: {e}"))?;
        let code = output.status.code().unwrap_or(-1);
        let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        let no_patch_mods = stderr.contains("No mod available for patching selected");
        Ok(PatcherRunResult {
            ok: output.status.success() || no_patch_mods,
            exit_code: if no_patch_mods { 0 } else { code },
            stdout,
            stderr,
        })
    }

    #[cfg(not(windows))]
    {
        let _ = (work_dir, args);
        Err("KenshiPatcher.exe requires Windows".to_string())
    }
}

#[tauri::command]
pub fn launch_kenshi_fixer(
    exe_path: String,
    game_path: Option<String>,
    steam_path: Option<String>,
) -> Result<(), String> {
    let path = PathBuf::from(exe_path.trim());
    if !path.is_file() {
        return Err("KenshiFixer.exe was not found at the specified path".to_string());
    }
    let fname = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if fname != "kenshifixer.exe" {
        return Err("Executable must be KenshiFixer.exe".to_string());
    }
    sync_kenshi_app_config(&path, game_path.as_deref(), steam_path.as_deref());
    let work_dir = path.parent().unwrap_or_else(|| Path::new("."));

    #[cfg(windows)]
    {
        if !has_dotnet9_desktop() {
            return Err("DOTNET9_MISSING".to_string());
        }
        std::process::Command::new(&path)
            .current_dir(work_dir)
            .spawn()
            .map_err(|e| format!("failed to launch KenshiFixer: {e}"))?;
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = work_dir;
        Err("KenshiFixer.exe requires Windows".to_string())
    }
}

#[tauri::command]
pub async fn install_dotnet9_desktop(app: tauri::AppHandle) -> DotnetInstallResult {
    if has_dotnet9_desktop() {
        return DotnetInstallResult {
            ok: true,
            installed: true,
            message: ".NET 9.0 Desktop Runtime is already installed.".to_string(),
            fallback_url: DOTNET9_DESKTOP_URL.to_string(),
        };
    }

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let started = Instant::now();
        let _ = app.emit(
            "dotnet-install-progress",
            json!({
                "stage": "starting",
                "message": "winget: Microsoft.DotNet.DesktopRuntime.9",
                "elapsedSec": 0
            }),
        );

        let mut child = match Command::new("winget")
            .args([
                "install",
                "--id",
                "Microsoft.DotNet.DesktopRuntime.9",
                "--exact",
                "--silent",
                "--accept-package-agreements",
                "--accept-source-agreements",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                return DotnetInstallResult {
                    ok: false,
                    installed: false,
                    message: format!("winget unavailable: {e}"),
                    fallback_url: DOTNET9_DESKTOP_URL.to_string(),
                };
            }
        };

        let mut stdout_pipe = child.stdout.take();
        let mut stderr_pipe = child.stderr.take();
        let app_out = app.clone();
        let out_task = tokio::spawn(async move {
            let mut collected = String::new();
            if let Some(mut reader) = stdout_pipe.take() {
                let mut buf = [0u8; 512];
                while let Ok(n) = reader.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    let chunk = String::from_utf8_lossy(&buf[..n]).into_owned();
                    collected.push_str(&chunk);
                    if let Some(line) = chunk
                        .split(['\r', '\n'])
                        .map(str::trim)
                        .rev()
                        .find(|l| !l.is_empty() && l.chars().any(|c| c.is_alphanumeric()))
                    {
                        let _ = app_out.emit(
                            "dotnet-install-progress",
                            json!({
                                "stage": "running",
                                "message": line.chars().take(120).collect::<String>(),
                                "elapsedSec": started.elapsed().as_secs()
                            }),
                        );
                    }
                }
            }
            collected
        });

        let err_task = tokio::spawn(async move {
            let mut collected = String::new();
            if let Some(mut reader) = stderr_pipe.take() {
                let _ = reader.read_to_string(&mut collected).await;
            }
            collected
        });

        let app_tick = app.clone();
        let tick_task = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(1));
            loop {
                interval.tick().await;
                let _ = app_tick.emit(
                    "dotnet-install-progress",
                    json!({
                        "stage": "tick",
                        "elapsedSec": started.elapsed().as_secs()
                    }),
                );
            }
        });

        let status = child.wait().await;
        tick_task.abort();
        let stdout = out_task.await.unwrap_or_default().trim().to_string();
        let stderr = err_task.await.unwrap_or_default().trim().to_string();

        match status {
            Ok(st) => {
                let installed = has_dotnet9_desktop();
                let detail = if !stderr.is_empty() { stderr } else { stdout };
                DotnetInstallResult {
                    ok: installed || st.success(),
                    installed,
                    message: if installed {
                        ".NET 9.0 Desktop Runtime installed.".to_string()
                    } else if !detail.is_empty() {
                        detail
                    } else {
                        format!("winget exited with code {}", st.code().unwrap_or(-1))
                    },
                    fallback_url: DOTNET9_DESKTOP_URL.to_string(),
                }
            }
            Err(e) => DotnetInstallResult {
                ok: false,
                installed: false,
                message: format!("winget wait failed: {e}"),
                fallback_url: DOTNET9_DESKTOP_URL.to_string(),
            },
        }
    }

    #[cfg(not(windows))]
    {
        let _ = app;
        DotnetInstallResult {
            ok: false,
            installed: false,
            message: "Automatic .NET 9 installation is only supported on Windows.".to_string(),
            fallback_url: DOTNET9_DESKTOP_URL.to_string(),
        }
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
        // Shell metacharacters are legal filename characters and the
        // patcher is spawned without a shell: such mods must be passed
        // through, not silently dropped from the batch.
        assert_eq!(
            build_patcher_args(
                "freshpatch",
                &["Cats & Dogs.mod".into(), "Plain.mod".into()]
            )
            .unwrap(),
            vec!["--freshpatch", "Cats & Dogs.mod,Plain.mod"]
        );
        assert_eq!(
            build_patcher_args("update", &["A;B.mod".into(), "A|B.mod".into()]).unwrap(),
            vec!["--update", "A;B.mod,A|B.mod"]
        );
        // A comma is the list separator: it cannot be represented, so the
        // whole call fails loudly instead of splitting into bogus targets.
        let err = build_patcher_args(
            "freshpatch",
            &["Hello, World.mod".into(), "Plain.mod".into()],
        )
        .unwrap_err();
        assert!(err.contains("Hello, World.mod"), "{err}");
        assert!(build_patcher_args("reset", &["bad\"name.mod".into()]).is_err());
        assert!(build_patcher_args("reset", &["bad\nname.mod".into()]).is_err());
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

    fn sync_case(name: &str, initial: Option<&[u8]>) -> Option<Vec<u8>> {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("beep-appcfg-{name}-{uniq}"));
        fs::create_dir_all(&root).unwrap();
        let cfg = root.join("kenshiAppConfig.json");
        if let Some(bytes) = initial {
            fs::write(&cfg, bytes).unwrap();
        }
        sync_kenshi_app_config(
            &root.join("KenshiPatcher.exe"),
            Some(r"D:\Games\Kenshi"),
            Some(r"D:\Steam\workshop"),
        );
        // Bytes, not String: the non-UTF-8 case must round-trip verbatim.
        let result = fs::read(&cfg).ok();
        let _ = fs::remove_dir_all(&root);
        result
    }

    #[test]
    fn sync_app_config_fills_missing_paths_and_keeps_other_settings() {
        // Healthy: valid object, paths missing, other settings preserved.
        let out = sync_case(
            "fill",
            Some(br#"{"KenshiPath":"","Theme":"dark","AutoUpdate":true}"#),
        )
        .unwrap();
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(v["KenshiPath"], r"D:\Games\Kenshi");
        assert_eq!(v["SteamPath"], r"D:\Steam\workshop");
        assert_eq!(v["Theme"], "dark");
        assert_eq!(v["AutoUpdate"], true);

        // Healthy: paths already set — file left byte-identical.
        let original = r#"{"KenshiPath":"E:\\K","SteamPath":"E:\\S","Theme":"dark"}"#;
        assert_eq!(
            sync_case("present", Some(original.as_bytes())).unwrap(),
            original.as_bytes()
        );

        // Healthy: absent and empty files are created with the paths.
        for (name, initial) in [("absent", None), ("empty", Some(&b""[..]))] {
            let out = sync_case(name, initial).unwrap();
            let v: Value = serde_json::from_slice(&out).unwrap();
            assert_eq!(v["KenshiPath"], r"D:\Games\Kenshi", "{name}");
            assert_eq!(v["SteamPath"], r"D:\Steam\workshop", "{name}");
        }
    }

    #[test]
    fn sync_app_config_never_overwrites_unparseable_config() {
        // Each of these holds user settings we cannot read back; syncing
        // paths must not replace the file with just the two path keys.
        let cases: [(&str, &[u8]); 4] = [
            ("trailing-comma", br#"{"Theme":"dark","AutoUpdate":true,}"#),
            ("bom", b"\xef\xbb\xbf{\"Theme\":\"dark\"}"),
            ("array-root", br#"["dark",true]"#),
            ("non-utf8", b"{\"Theme\":\"\xff\"}"),
        ];
        for (name, initial) in cases {
            let out = sync_case(name, Some(initial)).unwrap();
            assert_eq!(out, initial, "{name} must be untouched");
        }
    }
}
