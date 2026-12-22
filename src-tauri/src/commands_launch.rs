//! Port of the process-launch and folder-open handlers in main.js.
//!
//! Uses std::process::Command directly — no shell plugin needed. Launched
//! processes are detached so closing the manager does not close the game.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::command;
#[cfg(windows)]
use tauri::Emitter;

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

/// Build the detached launch command. `args` is explicit because the Linux
/// Wine fallback launches `wine <game exe>`: dropping the argument (as the
/// Tauri port initially did, unlike main.js `spawn('wine', [exePath])`)
/// starts Wine with nothing to run while still reporting success.
fn detached_command(exe: &Path, cwd: &Path, args: &[&Path]) -> Command {
    let mut cmd = Command::new(exe);
    cmd.args(args);
    cmd.current_dir(cwd);
    #[cfg(windows)]
    {
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    cmd
}

fn spawn_detached(exe: &Path, cwd: &Path, args: &[&Path]) -> Result<(), String> {
    detached_command(exe, cwd, args)
        .spawn()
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
            if let Err(e) = spawn_detached(Path::new("wine"), dir, &[&exe]) {
                return json!({ "success": false, "error": e });
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        if let Err(e) = spawn_detached(&exe, dir, &[]) {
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
            if let Err(e) = spawn_detached(Path::new("wine"), dir, &[&exe]) {
                return json!({ "success": false, "error": e });
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        if let Err(e) = spawn_detached(&exe, dir, &[]) {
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
const ADMIN_RELAUNCH_SCRIPT: &str = "try { Start-Process -FilePath $env:BEEP_RELAUNCH_EXE -Verb RunAs -ArgumentList @('--beep-wait-for-pid', $env:BEEP_RELAUNCH_PID) -ErrorAction Stop } catch { exit 1 }";

/// Argument the elevated copy receives so it can wait for this process to
/// exit before the single-instance plugin sees it.
pub const WAIT_FOR_PID_FLAG: &str = "--beep-wait-for-pid";

/// Parse `--beep-wait-for-pid <pid>` from argv. Anything malformed (missing,
/// non-numeric, zero) means "no predecessor to wait for", never a hang.
pub fn parse_wait_pid(args: &[String]) -> Option<u32> {
    let pos = args.iter().position(|a| a == WAIT_FOR_PID_FLAG)?;
    let pid: u32 = args.get(pos + 1)?.parse().ok()?;
    (pid != 0).then_some(pid)
}

/// What the old process does once the PowerShell helper finishes: exit only
/// when the elevated copy actually started (UAC accepted). A declined prompt
/// or a helper failure keeps this process alive.
#[derive(Debug, PartialEq, Eq)]
pub enum RelaunchOutcome {
    ExitForElevatedCopy,
    StayAlive,
}

pub fn relaunch_outcome(helper_succeeded: bool) -> RelaunchOutcome {
    if helper_succeeded {
        RelaunchOutcome::ExitForElevatedCopy
    } else {
        RelaunchOutcome::StayAlive
    }
}

/// Called at the top of `main()`, before the single-instance plugin: when
/// this process is the elevated copy from `relaunch_as_admin`, wait (bounded)
/// for the predecessor to exit so its single-instance lock is released.
/// Without this the elevated copy would be rejected as a second instance,
/// which is why the old code exited before the UAC decision was known.
pub fn wait_for_predecessor() {
    let args: Vec<String> = std::env::args().collect();
    let Some(pid) = parse_wait_pid(&args) else {
        return;
    };
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        const SYNCHRONIZE: u32 = 0x0010_0000;
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
            fn WaitForSingleObject(handle: *mut c_void, millis: u32) -> u32;
            fn CloseHandle(handle: *mut c_void) -> i32;
        }
        // SAFETY: plain Win32 calls; the handle is checked for null and
        // closed exactly once. A null handle means the predecessor already
        // exited. The wait is bounded so a stuck predecessor cannot hang
        // startup forever; on timeout we proceed and let single-instance
        // arbitrate, as before.
        unsafe {
            let handle = OpenProcess(SYNCHRONIZE, 0, pid);
            if !handle.is_null() {
                let _ = WaitForSingleObject(handle, 30_000);
                let _ = CloseHandle(handle);
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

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
        .env("BEEP_RELAUNCH_PID", std::process::id().to_string())
        .creation_flags(CREATE_NO_WINDOW);
        match cmd.spawn() {
            Ok(mut child) => {
                // Wait for the helper: Start-Process -Verb RunAs returns
                // success only after UAC is accepted and the elevated copy
                // has started; declining the prompt makes it fail. Exit
                // only on success — the elevated copy waits for this PID
                // (see wait_for_predecessor), so the single-instance lock
                // is still released before it proceeds. On failure stay
                // alive and tell the renderer, instead of closing the app
                // with nothing relaunched.
                std::thread::spawn(move || {
                    let succeeded = child.wait().map(|st| st.success()).unwrap_or(false);
                    match relaunch_outcome(succeeded) {
                        RelaunchOutcome::ExitForElevatedCopy => app.exit(0),
                        RelaunchOutcome::StayAlive => {
                            let _ = app.emit("admin-relaunch-failed", ());
                        }
                    }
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
    use super::{
        detached_command, parse_wait_pid, relaunch_outcome, RelaunchOutcome,
        ADMIN_RELAUNCH_SCRIPT,
    };
    use std::ffi::OsStr;
    use std::path::Path;

    #[test]
    fn admin_relaunch_passes_exe_via_environment_not_interpolation() {
        // Healthy path preserved: still Start-Process with elevation.
        assert!(ADMIN_RELAUNCH_SCRIPT.contains("Start-Process -FilePath $env:BEEP_RELAUNCH_EXE"));
        assert!(ADMIN_RELAUNCH_SCRIPT.contains("-Verb RunAs"));
        // The path itself is never spliced into the script text, so `$`,
        // `$(...)` and backticks in the install path cannot be expanded.
        assert!(!ADMIN_RELAUNCH_SCRIPT.contains("{}"));
        // A declined UAC prompt must surface as a helper failure the old
        // process can act on, and the elevated copy gets the wait flag.
        assert!(ADMIN_RELAUNCH_SCRIPT.contains("-ErrorAction Stop"));
        assert!(ADMIN_RELAUNCH_SCRIPT.contains("catch { exit 1 }"));
        assert!(ADMIN_RELAUNCH_SCRIPT.contains("--beep-wait-for-pid"));
        assert!(ADMIN_RELAUNCH_SCRIPT.contains("$env:BEEP_RELAUNCH_PID"));
    }

    #[test]
    fn relaunch_exits_only_when_elevated_copy_started() {
        assert_eq!(relaunch_outcome(true), RelaunchOutcome::ExitForElevatedCopy);
        assert_eq!(relaunch_outcome(false), RelaunchOutcome::StayAlive);
    }

    #[test]
    fn detached_command_carries_wine_target_argument() {
        // Wine fallback shape: wine must receive the game/FCS exe as its
        // argument, matching main.js spawn('wine', [exePath]).
        let exe = Path::new("/games/Kenshi/kenshi_x64.exe");
        let cmd = detached_command(Path::new("wine"), Path::new("/games/Kenshi"), &[exe]);
        assert_eq!(cmd.get_program(), OsStr::new("wine"));
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), vec![exe.as_os_str()]);
        assert_eq!(cmd.get_current_dir(), Some(Path::new("/games/Kenshi")));
        // Healthy direct-launch shape: no extra arguments.
        let cmd = detached_command(exe, Path::new("/games/Kenshi"), &[]);
        assert_eq!(cmd.get_program(), exe.as_os_str());
        assert_eq!(cmd.get_args().count(), 0);
    }

    #[test]
    fn wait_pid_parsing_covers_all_shapes() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // Healthy shapes.
        assert_eq!(parse_wait_pid(&args(&["beep", "--beep-wait-for-pid", "1234"])), Some(1234));
        assert_eq!(parse_wait_pid(&args(&["beep"])), None);
        // Malformed shapes never hang or wait on a bogus process.
        assert_eq!(parse_wait_pid(&args(&["beep", "--beep-wait-for-pid"])), None);
        assert_eq!(parse_wait_pid(&args(&["beep", "--beep-wait-for-pid", "abc"])), None);
        assert_eq!(parse_wait_pid(&args(&["beep", "--beep-wait-for-pid", "0"])), None);
        assert_eq!(parse_wait_pid(&args(&["beep", "--beep-wait-for-pid", "-1"])), None);
    }
}
