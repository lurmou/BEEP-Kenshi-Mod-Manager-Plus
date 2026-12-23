//! Native Steamworks UGC subscription/unsubscription via a short-lived child process.
//!
//! BEEP never redistributes any Valve binaries. Instead, it dynamically loads the
//! official `steam_api64.dll` / `libsteam_api.so` already shipped inside the user's
//! Kenshi installation directory, runs `ISteamUGC::SubscribeItem` (+ `DownloadItem`)
//! or `UnsubscribeItem` in an isolated short-lived subprocess (AppID 233860), pumps
//! callbacks, and exits cleanly in ~1s so Steam releases the "Playing" status while
//! continuing Workshop downloads/cleanup in the background.

use std::collections::VecDeque;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::path::{Path, PathBuf};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const KENSHI_APP_ID: u32 = 233860;
pub const WORKER_FLAG: &str = "--beep-steam-ugc";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UgcAction {
    Subscribe,
    Unsubscribe,
    Download,
}

impl UgcAction {
    pub fn as_str(&self) -> &'static str {
        match self {
            UgcAction::Subscribe => "subscribe",
            UgcAction::Unsubscribe => "unsubscribe",
            UgcAction::Download => "download",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "subscribe" => Some(UgcAction::Subscribe),
            "unsubscribe" => Some(UgcAction::Unsubscribe),
            "download" => Some(UgcAction::Download),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UgcBatchResult {
    pub ok: bool,
    pub action: String,
    pub app_id: u32,
    pub steam_api_path: Option<String>,
    pub submitted_ids: Vec<String>,
    pub failed_ids: Vec<String>,
    pub elapsed_ms: u64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

/// Locate the game's own bundled Steamworks library (`steam_api64.dll` / `libsteam_api.so`).
pub fn locate_steam_api_library(game_dir: &Path) -> Option<PathBuf> {
    if !game_dir.is_dir() {
        return None;
    }

    let target_names: &[&str] = if cfg!(target_os = "windows") {
        &["steam_api64.dll", "steam_api.dll"]
    } else if cfg!(target_os = "macos") {
        &["libsteam_api.dylib"]
    } else {
        &["libsteam_api.so"]
    };

    // Fast path: check game root directory first (Kenshi ships steam_api64.dll here).
    for name in target_names {
        let direct = game_dir.join(name);
        if direct.is_file() {
            return Some(direct);
        }
    }

    // BFS up to depth 4, skipping large or untrusted directories.
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
    queue.push_back((game_dir.to_path_buf(), 0));

    while let Some((dir, depth)) = queue.pop_front() {
        if depth >= 4 {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if path.is_file() {
                if target_names.iter().any(|t| name.eq_ignore_ascii_case(t)) {
                    return Some(path);
                }
            } else if path.is_dir() {
                let lower = name.to_ascii_lowercase();
                if matches!(
                    lower.as_str(),
                    "mods" | "data" | "save" | "saves" | "workshop" | ".git"
                ) {
                    continue;
                }
                queue.push_back((path, depth + 1));
            }
        }
    }

    None
}

fn parse_workshop_ids(raw: &[String]) -> Vec<u64> {
    let mut ids = Vec::with_capacity(raw.len());
    for s in raw {
        if let Ok(id) = s.trim().parse::<u64>() {
            if id > 0 && !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    ids
}

/// Strictly parse the worker arguments after the flag:
/// `<action> <app_id> <steam_api_path> <ids_csv>`.
///
/// Every field is required and must be well-formed. In particular an
/// unrecognised action must never fall back to a default: the actions
/// mutate the user's Workshop subscriptions, and defaulting a mistyped
/// `unsubscribe` to `subscribe` would perform the opposite mutation.
/// IDs go through the same deduplication / positive-only rule as the
/// Tauri commands (`parse_workshop_ids`).
fn parse_worker_args(args: &[String]) -> Option<(UgcAction, u32, PathBuf, Vec<u64>)> {
    let action = UgcAction::parse(args.get(2)?)?;
    let app_id = args.get(3)?.parse::<u32>().ok().filter(|id| *id > 0)?;
    let lib_path = PathBuf::from(args.get(4)?);
    if lib_path.as_os_str().is_empty() {
        return None;
    }
    let parts: Vec<String> = args.get(5)?.split(',').map(str::to_string).collect();
    let ids = parse_workshop_ids(&parts);
    if ids.is_empty() {
        return None;
    }
    Some((action, app_id, lib_path, ids))
}

/// Entrypoint hook called at line 1 of `main()` (before `tauri_plugin_single_instance`).
/// If invoked with `--beep-steam-ugc <action> <app_id> <steam_api_path> <ids_csv>`,
/// runs the Steamworks UGC batch call, prints JSON to stdout, and returns `Some(exit_code)`.
pub fn maybe_run_cli_worker() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|s| s.as_str()) != Some(WORKER_FLAG) {
        return None;
    }

    let Some((action, app_id, lib_path, ids)) = parse_worker_args(&args) else {
        // Fail closed: report the malformed invocation and perform no
        // subscription mutation at all.
        let result = UgcBatchResult {
            ok: false,
            action: args.get(2).cloned().unwrap_or_default(),
            app_id: KENSHI_APP_ID,
            steam_api_path: None,
            submitted_ids: vec![],
            failed_ids: vec![],
            elapsed_ms: 0,
            message: "Invalid Steam UGC worker arguments; no action taken.".into(),
            error_code: Some("invalid_worker_args".into()),
        };
        if let Ok(json) = serde_json::to_string(&result) {
            println!("{json}");
        }
        return Some(1);
    };

    let result = run_steam_ugc_in_process(app_id, &lib_path, &ids, action);
    if let Ok(json) = serde_json::to_string(&result) {
        println!("{json}");
    }
    Some(if result.ok { 0 } else { 1 })
}

/// Run `cmd` to completion, capturing stdout/stderr, but give up after
/// `timeout`: the child is killed and `Ok(None)` is returned. Reader
/// threads drain both pipes so a chatty child cannot deadlock on a full
/// pipe buffer while we poll for exit.
fn run_command_with_timeout(
    cmd: &mut Command,
    timeout: Duration,
) -> std::io::Result<Option<std::process::Output>> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;

    // Readers forward chunks over channels instead of returning one buffer
    // on join: joining would wait for pipe EOF, which a descendant that
    // inherited the write end can postpone indefinitely even after the
    // child itself has exited.
    fn spawn_reader<R: Read + Send + 'static>(mut pipe: R) -> Receiver<Vec<u8>> {
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            loop {
                match pipe.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if tx.send(chunk[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        rx
    }
    let stdout_rx = spawn_reader(child.stdout.take().expect("stdout piped"));
    let stderr_rx = spawn_reader(child.stderr.take().expect("stderr piped"));

    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            // Dropping the receivers detaches the readers: a descendant
            // that inherited the pipe write end cannot keep us waiting
            // for EOF, and readers exit once their sends start failing
            // or the pipes close.
            drop(stdout_rx);
            drop(stderr_rx);
            return Ok(None);
        }
        thread::sleep(Duration::from_millis(50));
    };

    // The child has exited, so EOF normally follows immediately. Collect
    // for a short grace period only: if a descendant still holds a pipe
    // open, return what was captured instead of hanging past the deadline
    // the caller asked for.
    let grace_deadline = Instant::now() + Duration::from_secs(2);
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut stdout_open = true;
    let mut stderr_open = true;
    while (stdout_open || stderr_open) && Instant::now() < grace_deadline {
        let mut progressed = false;
        if stdout_open {
            match stdout_rx.try_recv() {
                Ok(chunk) => {
                    stdout.extend_from_slice(&chunk);
                    progressed = true;
                }
                Err(TryRecvError::Disconnected) => stdout_open = false,
                Err(TryRecvError::Empty) => {}
            }
        }
        if stderr_open {
            match stderr_rx.try_recv() {
                Ok(chunk) => {
                    stderr.extend_from_slice(&chunk);
                    progressed = true;
                }
                Err(TryRecvError::Disconnected) => stderr_open = false,
                Err(TryRecvError::Empty) => {}
            }
        }
        if !progressed {
            thread::sleep(Duration::from_millis(10));
        }
    }

    Ok(Some(std::process::Output {
        status,
        stdout,
        stderr,
    }))
}

/// Spawn a short-lived child process of the current BEEP binary to invoke Steamworks `ISteamUGC`.
pub fn spawn_steam_ugc_worker(
    app_id: u32,
    game_dir: &Path,
    workshop_ids: &[u64],
    action: UgcAction,
) -> Result<UgcBatchResult, String> {
    let started = Instant::now();
    if workshop_ids.is_empty() {
        return Ok(UgcBatchResult {
            ok: true,
            action: action.as_str().into(),
            app_id,
            steam_api_path: None,
            submitted_ids: vec![],
            failed_ids: vec![],
            elapsed_ms: 0,
            message: "No Workshop IDs to process.".into(),
            error_code: None,
        });
    }

    let steam_api_path = locate_steam_api_library(game_dir).ok_or_else(|| {
        format!(
            "steam_api64.dll / libsteam_api.so not found in Kenshi directory: {}",
            game_dir.display()
        )
    })?;

    let exe = std::env::current_exe()
        .map_err(|e| format!("Failed to locate current executable: {e}"))?;

    let ids_csv = workshop_ids
        .iter()
        .map(|id| id.to_string())
        .collect::<Vec<_>>()
        .join(",");

    let mut cmd = Command::new(&exe);
    cmd.arg(WORKER_FLAG)
        .arg(action.as_str())
        .arg(app_id.to_string())
        .arg(&steam_api_path)
        .arg(&ids_csv)
        .env("SteamAppId", app_id.to_string())
        .env("SteamGameId", app_id.to_string())
        .current_dir(game_dir);

    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    // The worker normally exits in ~1s, but SteamAPI_Init can block for a
    // long time when Steam is not running or its IPC stalls. Waiting with
    // no deadline (Command::output) would hang this command forever, so
    // bound the wait and kill the worker past the deadline. The budget
    // covers init plus the worker's own throttling (120ms per batch of 10
    // plus callback flush), with generous headroom.
    let chunks = workshop_ids.len().div_ceil(10) as u64;
    let timeout = Duration::from_secs(30) + Duration::from_millis(200 * chunks);
    let output = run_command_with_timeout(&mut cmd, timeout)
        .map_err(|e| format!("Failed to spawn Steamworks helper process: {e}"))?
        .ok_or_else(|| {
            format!(
                "Steamworks helper process did not finish within {}s and was terminated. \
                 Ensure Steam is running and signed in, then retry.",
                timeout.as_secs()
            )
        })?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    if let Some(json_line) = stdout.lines().rev().find(|l| l.trim_start().starts_with('{')) {
        if let Ok(mut parsed) = serde_json::from_str::<UgcBatchResult>(json_line) {
            parsed.elapsed_ms = started.elapsed().as_millis() as u64;
            return Ok(parsed);
        }
    }

    let stderr = String::from_utf8_lossy(&output.stderr);
    Err(format!(
        "Steamworks helper process returned no valid JSON (exit={:?}): {}",
        output.status.code(),
        if stderr.trim().is_empty() {
            stdout.trim()
        } else {
            stderr.trim()
        }
    ))
}

/// Dynamically load the game's bundled Steamworks library and call `ISteamUGC::SubscribeItem` / `UnsubscribeItem`.
/// Must only run inside the short-lived `--beep-steam-ugc` child process.
pub fn run_steam_ugc_in_process(
    app_id: u32,
    steam_api_path: &Path,
    workshop_ids: &[u64],
    action: UgcAction,
) -> UgcBatchResult {
    let started = Instant::now();
    let lib_str = steam_api_path.to_string_lossy().into_owned();
    let make_err = |code: &str, msg: String| UgcBatchResult {
        ok: false,
        action: action.as_str().into(),
        app_id,
        steam_api_path: Some(lib_str.clone()),
        submitted_ids: vec![],
        failed_ids: workshop_ids.iter().map(|id| id.to_string()).collect(),
        elapsed_ms: started.elapsed().as_millis() as u64,
        message: msg,
        error_code: Some(code.to_string()),
    };

    if !steam_api_path.is_file() {
        return make_err(
            "steam_api_not_found",
            format!("Steamworks library not found: {lib_str}"),
        );
    }

    unsafe {
        let lib = match libloading::Library::new(steam_api_path) {
            Ok(l) => l,
            Err(e) => {
                return make_err(
                    "steam_api_load_failed",
                    format!("Failed to load {lib_str}: {e}"),
                )
            }
        };

        // 1. Initialize SteamAPI (SDK >= 1.59 InitFlat, fallback to classic SteamAPI_Init).
        let init_ok = if let Ok(init_flat) = lib
            .get::<unsafe extern "C" fn(*mut c_char) -> c_int>(b"SteamAPI_InitFlat\0")
        {
            let mut err_buf = [0 as c_char; 1024];
            let rc = init_flat(err_buf.as_mut_ptr());
            if rc != 0 {
                let err_msg = CStr::from_ptr(err_buf.as_ptr()).to_string_lossy();
                return make_err(
                    "steam_init_failed",
                    format!(
                        "SteamAPI_InitFlat failed (code={rc}): {err_msg}. Ensure Steam is running and owns AppID {app_id}."
                    ),
                );
            }
            true
        } else if let Ok(init_fn) = lib.get::<unsafe extern "C" fn() -> bool>(b"SteamAPI_Init\0") {
            init_fn()
        } else {
            return make_err(
                "steam_api_load_failed",
                "Library exports neither SteamAPI_InitFlat nor SteamAPI_Init.".into(),
            );
        };

        if !init_ok {
            return make_err(
                "steam_init_failed",
                format!(
                    "SteamAPI_Init returned false. Ensure Steam is running, signed in, and owns Kenshi (AppID {app_id})."
                ),
            );
        }

        let shutdown_fn = lib
            .get::<unsafe extern "C" fn()>(b"SteamAPI_Shutdown\0")
            .ok();
        let run_callbacks_fn = lib
            .get::<unsafe extern "C" fn()>(b"SteamAPI_RunCallbacks\0")
            .ok();

        // 2. Probe ISteamUGC flat C accessor (SDK >= 1.48), then fall back to classic
        //    SteamClient() + SteamAPI_ISteamClient_GetISteamUGC (used by Kenshi's SDK).
        const UGC_VERSIONS: &[&[u8]] = &[
            b"SteamAPI_SteamUGC_v021\0",
            b"SteamAPI_SteamUGC_v020\0",
            b"SteamAPI_SteamUGC_v019\0",
            b"SteamAPI_SteamUGC_v018\0",
            b"SteamAPI_SteamUGC_v017\0",
            b"SteamAPI_SteamUGC_v016\0",
            b"SteamAPI_SteamUGC_v015\0",
            b"SteamAPI_SteamUGC_v014\0",
            b"SteamAPI_SteamUGC_v013\0",
            b"SteamAPI_SteamUGC_v012\0",
        ];

        let mut ugc_ptr: *mut c_void = std::ptr::null_mut();
        for sym_name in UGC_VERSIONS {
            if let Ok(getter) = lib.get::<unsafe extern "C" fn() -> *mut c_void>(*sym_name) {
                let ptr = getter();
                if !ptr.is_null() {
                    ugc_ptr = ptr;
                    break;
                }
            }
        }

        if ugc_ptr.is_null() {
            if let (Ok(steam_client_fn), Ok(get_user_fn), Ok(get_pipe_fn), Ok(get_ugc_fn)) = (
                lib.get::<unsafe extern "C" fn() -> *mut c_void>(b"SteamClient\0"),
                lib.get::<unsafe extern "C" fn() -> c_int>(b"SteamAPI_GetHSteamUser\0"),
                lib.get::<unsafe extern "C" fn() -> c_int>(b"SteamAPI_GetHSteamPipe\0"),
                lib.get::<unsafe extern "C" fn(*mut c_void, c_int, c_int, *const c_char) -> *mut c_void>(
                    b"SteamAPI_ISteamClient_GetISteamUGC\0",
                ),
            ) {
                let client = steam_client_fn();
                let h_user = get_user_fn();
                let h_pipe = get_pipe_fn();
                if !client.is_null() && h_user != 0 && h_pipe != 0 {
                    // Kenshi's bundled steam_api64.dll (SDK 1.38) uses STEAMUGC_INTERFACE_VERSION008;
                    // requesting a newer vtable (e.g. 021) from modern steamclient64.dll would mismatch
                    // the flat C wrapper's compiled vtable slot offsets.
                    const CLASSIC_UGC_VERSIONS: &[&[u8]] = &[
                        b"STEAMUGC_INTERFACE_VERSION008\0",
                        b"STEAMUGC_INTERFACE_VERSION009\0",
                        b"STEAMUGC_INTERFACE_VERSION010\0",
                        b"STEAMUGC_INTERFACE_VERSION011\0",
                        b"STEAMUGC_INTERFACE_VERSION007\0",
                    ];
                    for ver_bytes in CLASSIC_UGC_VERSIONS {
                        let ptr = get_ugc_fn(
                            client,
                            h_user,
                            h_pipe,
                            ver_bytes.as_ptr() as *const c_char,
                        );
                        if !ptr.is_null() {
                            ugc_ptr = ptr;
                            break;
                        }
                    }
                }
            }
        }

        if ugc_ptr.is_null() {
            if let Some(sh) = shutdown_fn {
                sh();
            }
            return make_err(
                "ugc_interface_failed",
                "Failed to acquire ISteamUGC interface pointer.".into(),
            );
        }

        let download_fn = lib
            .get::<unsafe extern "C" fn(*mut c_void, u64, bool) -> bool>(
                b"SteamAPI_ISteamUGC_DownloadItem\0",
            )
            .ok();

        let action_fn = match action {
            UgcAction::Subscribe => match lib
                .get::<unsafe extern "C" fn(*mut c_void, u64) -> u64>(
                    b"SteamAPI_ISteamUGC_SubscribeItem\0",
                ) {
                Ok(f) => Some(f),
                Err(e) => {
                    if let Some(sh) = shutdown_fn {
                        sh();
                    }
                    return make_err(
                        "ugc_interface_failed",
                        format!("Missing ISteamUGC export: {e}"),
                    );
                }
            },
            UgcAction::Unsubscribe => match lib
                .get::<unsafe extern "C" fn(*mut c_void, u64) -> u64>(
                    b"SteamAPI_ISteamUGC_UnsubscribeItem\0",
                ) {
                Ok(f) => Some(f),
                Err(e) => {
                    if let Some(sh) = shutdown_fn {
                        sh();
                    }
                    return make_err(
                        "ugc_interface_failed",
                        format!("Missing ISteamUGC export: {e}"),
                    );
                }
            },
            UgcAction::Download => {
                if download_fn.is_none() {
                    if let Some(sh) = shutdown_fn {
                        sh();
                    }
                    return make_err(
                        "ugc_interface_failed",
                        "Missing ISteamUGC_DownloadItem export.".into(),
                    );
                }
                None
            }
        };

        let mut submitted_ids = Vec::with_capacity(workshop_ids.len());
        let mut failed_ids = Vec::new();

        // 3. Submit in throttled batches of 10 so Steam IPC does not drop calls.
        for chunk in workshop_ids.chunks(10) {
            for &id in chunk {
                if matches!(action, UgcAction::Download) {
                    let ok = download_fn
                        .as_ref()
                        .map(|dl| dl(ugc_ptr, id, true))
                        .unwrap_or(false);
                    if ok {
                        submitted_ids.push(id.to_string());
                    } else {
                        failed_ids.push(id.to_string());
                    }
                } else if let Some(ref f) = action_fn {
                    let call_handle = f(ugc_ptr, id);
                    if call_handle != 0 {
                        submitted_ids.push(id.to_string());
                        if matches!(action, UgcAction::Subscribe) {
                            if let Some(dl) = &download_fn {
                                let _ = dl(ugc_ptr, id, true);
                            }
                        }
                    } else {
                        failed_ids.push(id.to_string());
                    }
                }
            }
            if let Some(rc) = &run_callbacks_fn {
                rc();
            }
            thread::sleep(Duration::from_millis(120));
        }

        // Flush IPC callbacks before shutdown so Steam persists all requests.
        for _ in 0..4 {
            if let Some(rc) = &run_callbacks_fn {
                rc();
            }
            thread::sleep(Duration::from_millis(150));
        }

        if let Some(sh) = shutdown_fn {
            sh();
        }

        UgcBatchResult {
            ok: failed_ids.is_empty(),
            action: action.as_str().into(),
            app_id,
            steam_api_path: Some(lib_str),
            elapsed_ms: started.elapsed().as_millis() as u64,
            message: format!(
                "Submitted {} item(s) to Steam ({} failed).",
                submitted_ids.len(),
                failed_ids.len()
            ),
            submitted_ids,
            failed_ids,
            error_code: None,
        }
    }
}

#[tauri::command]
pub fn check_steam_ugc_ready(game_path: String) -> Value {
    let found = locate_steam_api_library(Path::new(&game_path));
    json!({
        "ok": true,
        "ready": found.is_some(),
        "steamApiPath": found.map(|p| p.to_string_lossy().into_owned()),
    })
}

#[tauri::command]
pub async fn subscribe_workshop_items(game_path: String, workshop_ids: Vec<String>) -> Value {
    let parsed = parse_workshop_ids(&workshop_ids);
    let game_dir = PathBuf::from(game_path);
    match tokio::task::spawn_blocking(move || {
        spawn_steam_ugc_worker(KENSHI_APP_ID, &game_dir, &parsed, UgcAction::Subscribe)
    })
    .await
    {
        Ok(Ok(res)) => serde_json::to_value(res).unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() })),
        Ok(Err(e)) => json!({ "ok": false, "error": e }),
        Err(e) => json!({ "ok": false, "error": format!("Worker task panicked: {e}") }),
    }
}

#[tauri::command]
pub async fn unsubscribe_workshop_items(game_path: String, workshop_ids: Vec<String>) -> Value {
    let parsed = parse_workshop_ids(&workshop_ids);
    let game_dir = PathBuf::from(game_path);
    match tokio::task::spawn_blocking(move || {
        spawn_steam_ugc_worker(KENSHI_APP_ID, &game_dir, &parsed, UgcAction::Unsubscribe)
    })
    .await
    {
        Ok(Ok(res)) => serde_json::to_value(res).unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() })),
        Ok(Err(e)) => json!({ "ok": false, "error": e }),
        Err(e) => json!({ "ok": false, "error": format!("Worker task panicked: {e}") }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn parses_and_deduplicates_workshop_ids() {
        let raw = vec![
            "2983145281".into(),
            " 1613829988 ".into(),
            "2983145281".into(),
            "bad".into(),
            "0".into(),
        ];
        assert_eq!(parse_workshop_ids(&raw), vec![2983145281, 1613829988]);
    }

    #[test]
    fn worker_args_reject_malformed_invocations() {
        let argv = |rest: &[&str]| -> Vec<String> {
            std::iter::once("beep".to_string())
                .chain(std::iter::once(WORKER_FLAG.to_string()))
                .chain(rest.iter().map(|s| s.to_string()))
                .collect()
        };
        // Healthy forms keep working, IDs deduplicated like the commands.
        let (action, app_id, lib, ids) =
            parse_worker_args(&argv(&["unsubscribe", "233860", "steam_api64.dll", "123,456,123"]))
                .expect("healthy worker args");
        assert_eq!(action, UgcAction::Unsubscribe);
        assert_eq!(app_id, KENSHI_APP_ID);
        assert_eq!(lib, PathBuf::from("steam_api64.dll"));
        assert_eq!(ids, vec![123, 456]);
        assert!(
            parse_worker_args(&argv(&["subscribe", "233860", "steam_api64.dll", "123"])).is_some()
        );
        assert!(
            parse_worker_args(&argv(&["download", "233860", "steam_api64.dll", "123"])).is_some()
        );

        // A mistyped or missing action must not default to subscribe.
        assert!(
            parse_worker_args(&argv(&["unsubscrib", "233860", "steam_api64.dll", "123"])).is_none()
        );
        assert!(parse_worker_args(&argv(&[])).is_none());
        // Bad app id / empty library path / no usable IDs are rejected,
        // not silently replaced with defaults.
        assert!(
            parse_worker_args(&argv(&["unsubscribe", "abc", "steam_api64.dll", "123"])).is_none()
        );
        assert!(
            parse_worker_args(&argv(&["unsubscribe", "0", "steam_api64.dll", "123"])).is_none()
        );
        assert!(parse_worker_args(&argv(&["unsubscribe", "233860", "", "123"])).is_none());
        assert!(
            parse_worker_args(&argv(&["unsubscribe", "233860", "steam_api64.dll", "0,bad"])).is_none()
        );
        assert!(parse_worker_args(&argv(&["unsubscribe", "233860", "steam_api64.dll"])).is_none());
    }

    #[test]
    fn locates_steam_api_library_in_kenshi_root() {
        let base = std::env::temp_dir().join(format!(
            "beep_steam_api_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let lib_name = if cfg!(target_os = "windows") {
            "steam_api64.dll"
        } else if cfg!(target_os = "macos") {
            "libsteam_api.dylib"
        } else {
            "libsteam_api.so"
        };
        let lib_path = base.join(lib_name);
        fs::write(&lib_path, b"dummy").unwrap();

        assert_eq!(locate_steam_api_library(&base), Some(lib_path));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn worker_wait_returns_output_for_fast_child() {
        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("cmd");
            c.args(["/C", "echo beep-worker-ok"]);
            c
        } else {
            let mut c = Command::new("sh");
            c.args(["-c", "echo beep-worker-ok"]);
            c
        };
        let output = run_command_with_timeout(&mut cmd, Duration::from_secs(10))
            .unwrap()
            .expect("fast child must finish before the deadline");
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).contains("beep-worker-ok"));
    }

    #[cfg(not(windows))]
    #[test]
    fn worker_wait_does_not_hang_when_descendant_holds_pipe() {
        // The shell exits at once but its background child inherits stdout,
        // so pipe EOF is ~10s away. Collection must stop at the grace
        // deadline and still return the output captured so far.
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "echo beep-worker-ok; sleep 10 &"]);
        let started = Instant::now();
        let output = run_command_with_timeout(&mut cmd, Duration::from_secs(10))
            .unwrap()
            .expect("child itself exits immediately");
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).contains("beep-worker-ok"));
        assert!(
            started.elapsed() < Duration::from_secs(8),
            "grace deadline must cut collection short, took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn worker_wait_kills_child_past_deadline() {
        // Simulates SteamAPI_Init blocking (Steam not running / IPC stall):
        // the wait must end at the deadline instead of hanging forever.
        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("ping");
            c.args(["-n", "30", "127.0.0.1"]);
            c
        } else {
            let mut c = Command::new("sleep");
            c.arg("30");
            c
        };
        let started = Instant::now();
        let output = run_command_with_timeout(&mut cmd, Duration::from_millis(300)).unwrap();
        assert!(output.is_none(), "overdue child must be reported as timed out");
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "deadline must cut the wait short, took {:?}",
            started.elapsed()
        );
    }
}
