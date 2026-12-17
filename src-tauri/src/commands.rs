//! Tauri commands for BEEP Kenshi Mod Manager Plus.
//!
//! Migrated from main.js IPC handlers. Keep the signatures aligned with what
//! renderer/tauri-adapter.js expects — the renderer itself stays unchanged.

use crate::state;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[tauri::command]
pub fn platform() -> &'static str {
    std::env::consts::OS
}

#[tauri::command]
pub fn set_unsaved_changes(dirty: bool) {
    state::set_unsaved_changes(dirty);
}

#[tauri::command]
pub fn confirm_close(window: tauri::WebviewWindow) {
    state::allow_close_once();
    let _ = window.destroy();
}

fn has_kenshi_exe(dir: &Path) -> bool {
    dir.join("kenshi_x64.exe").is_file() || dir.join("kenshi.exe").is_file()
}

fn validate_game_path_inner(dir: &Path) -> Value {
    if has_kenshi_exe(dir) {
        return json!({
            "valid": true,
            "isModsSubfolder": false,
            "suggestedParent": Value::Null,
        });
    }
    let is_mods_name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.eq_ignore_ascii_case("mods"))
        .unwrap_or(false);
    if is_mods_name {
        if let Some(parent) = dir.parent() {
            if has_kenshi_exe(parent) {
                return json!({
                    "valid": false,
                    "isModsSubfolder": true,
                    "suggestedParent": parent.to_string_lossy(),
                });
            }
        }
    }
    json!({
        "valid": false,
        "isModsSubfolder": false,
        "suggestedParent": Value::Null,
    })
}

#[tauri::command]
pub fn validate_game_path(game_path: String) -> Value {
    let trimmed = game_path.trim();
    if trimmed.is_empty() {
        return json!({
            "valid": false,
            "isModsSubfolder": false,
            "suggestedParent": Value::Null,
        });
    }
    validate_game_path_inner(Path::new(trimmed))
}

#[tauri::command]
pub fn get_config(app: tauri::AppHandle) -> Value {
    state::read_config(&app)
}

#[tauri::command]
pub fn save_config(app: tauri::AppHandle, config: Value) -> Result<(), String> {
    let path = state::config_path(&app);
    save_config_to_path(&path, &config)?;
    state::set_config(&app, config);
    Ok(())
}

/// Save `config.json` without ever destroying the last recoverable copy.
///
/// The one-generation `config.json.bak` is the documented manual recovery
/// path, so it is part of the commit, not a courtesy:
///
/// - A previous config that parses as a JSON object is rotated into
///   `config.json.bak` through a temp file plus rename, so a failed copy
///   cannot truncate the previous backup; if the rotation fails the save
///   aborts and the current config is left untouched.
/// - A previous config that does not parse (or is not an object) is
///   preserved verbatim as `config.json.corrupt-<millis>` and the backup
///   is left alone: rotating corruption into the only backup slot would
///   destroy the good copy a user is told to restore from.
/// - A previous config that cannot be read at all aborts the save rather
///   than overwriting a file whose contents could not be backed up.
fn save_config_to_path(path: &Path, config: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    match fs::read(path) {
        Ok(existing) => {
            let usable =
                serde_json::from_slice::<Value>(&existing).is_ok_and(|value| value.is_object());
            if usable {
                let backup = path.with_file_name("config.json.bak");
                write_atomic(&backup, &existing)
                    .map_err(|e| format!("config backup failed, config not saved: {e}"))?;
            } else {
                let mut stamp = now_millis();
                let mut aside = path.with_file_name(format!("config.json.corrupt-{stamp}"));
                while aside.exists() {
                    stamp += 1;
                    aside = path.with_file_name(format!("config.json.corrupt-{stamp}"));
                }
                write_atomic(&aside, &existing)
                    .map_err(|e| format!("config backup failed, config not saved: {e}"))?;
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            return Err(format!("config backup failed, config not saved: {e}"));
        }
    }
    write_atomic(path, text.as_bytes()).map_err(|e| e.to_string())
}

/// Portable data folder: next to the executable, matching Electron's
/// `app.isPackaged ? path.dirname(app.getPath('exe')) : __dirname`.
/// Steam Workshop copies are managed by Steam, so writing user modpacks or
/// databases into the Workshop folder risks losing them on Workshop updates;
/// redirect those installs to the per-user AppData directory instead.
fn portable_dir(app: &tauri::AppHandle) -> PathBuf {
    if crate::updater::is_workshop_install() {
        return state::user_data_dir(app);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            return parent.to_path_buf();
        }
    }
    state::user_data_dir(app)
}

fn is_windows_reserved_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Sanitize a modpack name into a safe cross-platform filename while preserving
/// Unicode characters (so non-ASCII names like Chinese/Japanese packs do not
/// collapse into identical `____.json` files).
fn sanitize_pack_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        return "unnamed".to_string();
    }
    if is_windows_reserved_name(trimmed) {
        return format!("_{trimmed}");
    }
    // Keep room for ".json" plus a collision suffix under the 255-byte
    // filename limit common to Windows and Linux filesystems.
    let mut truncated = trimmed.to_string();
    while truncated.len() > 200 {
        truncated.pop();
    }
    let truncated = truncated.trim_end_matches([' ', '.']);
    if truncated.is_empty() {
        "unnamed".to_string()
    } else {
        truncated.to_string()
    }
}

/// Port of config-store.js loadPacks / savePack / deletePack.
#[tauri::command]
pub fn get_packs(app: tauri::AppHandle) -> Value {
    let dir = portable_dir(&app).join("modpacks");
    let mut packs = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.ends_with(".json") {
                continue;
            }
            if let Ok(text) = fs::read_to_string(entry.path()) {
                if let Ok(pack) = serde_json::from_str::<Value>(&text) {
                    packs.push(pack);
                }
            }
        }
    }
    json!(packs)
}

fn stored_pack_name(path: &Path) -> Option<String> {
    let text = fs::read_to_string(path).ok()?;
    let value = serde_json::from_str::<Value>(&text).ok()?;
    value.get("name")?.as_str().map(str::to_string)
}

/// A pack's identity is the `name` stored inside its file, not its filename:
/// sanitizing is lossy, so distinct names ("a:b" vs "a/b", "pack." vs
/// "pack", "CON" vs "_CON") can map to the same filename, and legacy
/// ASCII-only filenames do not resemble the name at all.
fn find_pack_file(dir: &Path, pack_name: &str) -> Option<PathBuf> {
    let mut matches: Vec<PathBuf> = fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with(".json"))
                && stored_pack_name(path).as_deref() == Some(pack_name)
        })
        .collect();
    matches.sort();
    matches.into_iter().next()
}

fn save_pack_in_dir(dir: &Path, pack: &Value) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let raw_name = pack
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("unnamed");
    let text = serde_json::to_string_pretty(pack).map_err(|e| e.to_string())?;
    // Re-saving the same pack updates its existing file, wherever it lives
    // (including legacy filenames); a different pack that merely sanitizes
    // to the same filename gets a suffixed file instead of overwriting it.
    let path = match find_pack_file(dir, raw_name) {
        Some(existing) => existing,
        None => {
            let base = sanitize_pack_filename(raw_name);
            let mut candidate = dir.join(format!("{base}.json"));
            let mut suffix = 2;
            while candidate.exists() {
                candidate = dir.join(format!("{base}-{suffix}.json"));
                suffix += 1;
            }
            candidate
        }
    };
    write_atomic(&path, text.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_pack(app: tauri::AppHandle, pack: Value) -> Result<(), String> {
    let dir = portable_dir(&app).join("modpacks");
    save_pack_in_dir(&dir, &pack)
}

fn delete_pack_in_dir(dir: &Path, pack_name: &str) -> Result<(), String> {
    // Only delete a file whose stored name matches, so deleting one pack
    // can never remove a sibling that sanitizes to the same filename.
    if let Some(path) = find_pack_file(dir, pack_name) {
        return fs::remove_file(path).map_err(|e| e.to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn delete_pack(app: tauri::AppHandle, pack_name: String) -> Result<(), String> {
    let dir = portable_dir(&app).join("modpacks");
    delete_pack_in_dir(&dir, &pack_name)
}

/// Port of the mod-database handlers in main.js:181-200.
#[tauri::command]
pub fn load_mod_database(app: tauri::AppHandle) -> Value {
    let path = portable_dir(&app).join("mod-database.json");
    match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or(Value::Null),
        Err(_) => Value::Null,
    }
}

#[tauri::command]
pub fn save_mod_database(app: tauri::AppHandle, data: Value) -> Result<String, String> {
    let path = portable_dir(&app).join("mod-database.json");
    let text = serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// Port of lib/load-order.js. Writes mods.cfg with CRLF line endings and keeps
/// the previous version: the legacy one-generation `mods.cfg.backup` plus up to
/// ten timestamped copies. Every write is preceded by the backup, so a failed
/// write never loses the old load order.
#[tauri::command]
pub fn save_load_order(game_path: String, active_mod_filenames: Vec<String>) -> Value {
    let data_dir = PathBuf::from(&game_path).join("data");
    if !data_dir.exists() {
        return json!({
            "success": false,
            "error": format!("Kenshi data directory not found: {}", data_dir.to_string_lossy())
        });
    }
    save_load_order_in_dir(&data_dir, &active_mod_filenames.join("\r\n"))
}

/// Back up the current mods.cfg, then replace it. The backup is part of the
/// commit, not a courtesy: when no backup copy could be written the old file
/// is left untouched and the save fails, because overwriting would destroy
/// the only copy of the previous load order. A partial backup (one of the
/// two copies written) still saves, with the failure reported as
/// `backupError`.
fn save_load_order_in_dir(data_dir: &Path, content: &str) -> Value {
    let cfg = data_dir.join("mods.cfg");
    let backup = match backup_current(&cfg, Some(content.as_bytes())) {
        Ok(backup) => backup,
        Err(error) => {
            return json!({
                "success": false,
                "error": format!("backup failed, load order not saved: {error}")
            });
        }
    };
    match write_atomic(&cfg, content.as_bytes()) {
        Ok(_) => match backup {
            Some(warning) => json!({ "success": true, "backupError": warning }),
            None => json!({ "success": true }),
        },
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}

/// Legacy one-generation backup name, still written so older builds and
/// external tools keep finding it.
const LEGACY_BACKUP: &str = "mods.cfg.backup";
const BACKUP_PREFIX: &str = "mods.cfg.bak-";
const BACKUP_LIMIT: usize = 10;

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// Write through a temp file and rename, so a failed write never leaves a
/// truncated mods.cfg behind.
fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("mods.cfg");
    let tmp = path.with_file_name(format!("{name}.tmp"));
    fs::write(&tmp, bytes)?;
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

fn backup_millis(name: &str) -> Option<u128> {
    name.strip_prefix(BACKUP_PREFIX)?.parse::<u128>().ok()
}

fn is_allowed_backup(name: &str) -> bool {
    name == LEGACY_BACKUP || backup_millis(name).is_some()
}

/// Copy the existing mods.cfg aside unless the new content is identical (so
/// repeated saves do not rotate away useful history). The legacy and
/// timestamped copies are attempted independently: one blocked destination
/// (a directory squatting on the name, a locked file) must not prevent the
/// other copy. An error is returned only when no copy could be written, so
/// callers can refuse to overwrite the last copy of the old load order. A
/// missing mods.cfg is not an error. `Ok(Some(warning))` means exactly one
/// copy was written; `Ok(None)` means both were, or there was nothing to
/// back up.
fn backup_current(cfg: &Path, new_bytes: Option<&[u8]>) -> Result<Option<String>, String> {
    let existing = match fs::read(cfg) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if let Some(new_bytes) = new_bytes {
        if existing == new_bytes {
            return Ok(None);
        }
    }

    let dir = cfg.parent().ok_or_else(|| "mods.cfg has no parent".to_string())?;
    let legacy = fs::copy(cfg, dir.join(LEGACY_BACKUP));

    let mut stamp = now_millis();
    let mut destination = dir.join(format!("{BACKUP_PREFIX}{stamp}"));
    while destination.exists() {
        stamp += 1;
        destination = dir.join(format!("{BACKUP_PREFIX}{stamp}"));
    }
    let timestamped = fs::copy(cfg, &destination);
    if timestamped.is_ok() {
        prune_backups(dir);
    }

    combine_backup_results(legacy, timestamped)
}

/// One surviving copy is enough to proceed (with a warning); zero copies is
/// an error, so the caller leaves the current mods.cfg untouched.
fn combine_backup_results(
    legacy: std::io::Result<u64>,
    timestamped: std::io::Result<u64>,
) -> Result<Option<String>, String> {
    match (legacy, timestamped) {
        (Ok(_), Ok(_)) => Ok(None),
        (Ok(_), Err(e)) => Ok(Some(format!("timestamped backup failed: {e}"))),
        (Err(e), Ok(_)) => Ok(Some(format!("legacy backup failed: {e}"))),
        (Err(legacy_err), Err(timestamped_err)) => Err(format!(
            "legacy backup failed: {legacy_err}; timestamped backup failed: {timestamped_err}"
        )),
    }
}

fn prune_backups(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut stamps: Vec<u128> = entries
        .flatten()
        .filter_map(|entry| backup_millis(&entry.file_name().to_string_lossy()))
        .collect();
    if stamps.len() <= BACKUP_LIMIT {
        return;
    }
    stamps.sort_unstable();
    let remove = stamps.len() - BACKUP_LIMIT;
    for stamp in stamps.into_iter().take(remove) {
        let _ = fs::remove_file(dir.join(format!("{BACKUP_PREFIX}{stamp}")));
    }
}

#[tauri::command]
pub fn list_load_order_backups(game_path: String) -> Value {
    let data_dir = PathBuf::from(&game_path).join("data");
    let mut backups = Vec::new();
    if let Ok(entries) = fs::read_dir(&data_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_allowed_backup(&name) {
                continue;
            }
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(_) => continue,
            };
            if !metadata.is_file() {
                continue;
            }
            let modified_ms = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .unwrap_or(0);
            backups.push(json!({
                "name": name,
                "modifiedMs": modified_ms,
                "size": metadata.len(),
            }));
        }
    }
    backups.sort_by(|a, b| {
        b.get("modifiedMs")
            .and_then(|v| v.as_u64())
            .cmp(&a.get("modifiedMs").and_then(|v| v.as_u64()))
    });
    json!({ "backups": backups })
}

#[tauri::command]
pub fn restore_load_order_backup(game_path: String, name: String) -> Value {
    let data_dir = PathBuf::from(&game_path).join("data");
    restore_load_order_in_dir(&data_dir, &name)
}

fn restore_load_order_in_dir(data_dir: &Path, name: &str) -> Value {
    if !is_allowed_backup(name) {
        return json!({ "success": false, "error": "invalid backup name" });
    }
    let source = data_dir.join(name);
    let bytes = match fs::read(&source) {
        Ok(bytes) => bytes,
        Err(e) => return json!({ "success": false, "error": e.to_string() }),
    };

    let cfg = data_dir.join("mods.cfg");
    // Keep the current file recoverable as well: restoring is undoable. As
    // with saving, no backup copy at all means the restore does not happen.
    let backup = match backup_current(&cfg, Some(&bytes)) {
        Ok(backup) => backup,
        Err(e) => return json!({ "success": false, "error": e }),
    };
    match write_atomic(&cfg, &bytes) {
        Ok(_) => match backup {
            Some(warning) => json!({ "success": true, "backupError": warning }),
            None => json!({ "success": true }),
        },
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn temp_data_dir(tag: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "beep-load-order-test-{tag}-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn backups(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| backup_millis(name).is_some())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn first_write_has_nothing_to_back_up() {
        let dir = temp_data_dir("first");
        write_load_order_for_test(&dir, "A.mod");
        assert!(backups(&dir).is_empty());
        assert_eq!(fs::read_to_string(dir.join("mods.cfg")).unwrap(), "A.mod");
    }

    #[test]
    fn identical_saves_do_not_rotate_backups() {
        let dir = temp_data_dir("identical");
        write_load_order_for_test(&dir, "A.mod");
        write_load_order_for_test(&dir, "B.mod");
        assert_eq!(backups(&dir).len(), 1);
        write_load_order_for_test(&dir, "B.mod");
        assert_eq!(backups(&dir).len(), 1);
        assert_eq!(
            fs::read_to_string(dir.join(LEGACY_BACKUP)).unwrap(),
            "A.mod"
        );
    }

    #[test]
    fn backups_rotate_and_keep_the_newest_ten() {
        let dir = temp_data_dir("rotate");
        for i in 0..15 {
            write_load_order_for_test(&dir, &format!("mod-{i}.mod"));
            std::thread::sleep(Duration::from_millis(2));
        }
        let names = backups(&dir);
        assert_eq!(names.len(), BACKUP_LIMIT);
        // The newest backup holds the content that was replaced last.
        let newest = fs::read_to_string(dir.join(&names[names.len() - 1])).unwrap();
        assert_eq!(newest, "mod-13.mod");
    }

    #[test]
    fn restore_returns_the_old_bytes_and_backs_up_current() {
        let dir = temp_data_dir("restore");
        write_load_order_for_test(&dir, "A.mod");
        write_load_order_for_test(&dir, "B.mod\r\nC.mod");
        let names = backups(&dir);
        assert_eq!(names.len(), 1);
        let restore = restore_for_test(&dir, &names[0]);
        assert!(restore);
        assert_eq!(fs::read_to_string(dir.join("mods.cfg")).unwrap(), "A.mod");
        assert_eq!(
            fs::read_to_string(dir.join(LEGACY_BACKUP)).unwrap(),
            "B.mod\r\nC.mod"
        );
    }

    #[test]
    fn restore_rejects_paths_and_unknown_names() {
        let dir = temp_data_dir("reject");
        write_load_order_for_test(&dir, "A.mod");
        for name in ["../mods.cfg", "mods.cfg", "mods.cfg.bak-abc", "other.backup"] {
            assert!(!restore_for_test(&dir, name), "{name} should be rejected");
        }
    }

    #[test]
    fn backup_result_combinations() {
        let err = || std::io::Error::new(std::io::ErrorKind::PermissionDenied, "blocked");
        // Healthy: both copies written, no warning.
        assert_eq!(combine_backup_results(Ok(1), Ok(1)).unwrap(), None);
        // Either copy alone is enough, with the failure named.
        let legacy_only = combine_backup_results(Ok(1), Err(err())).unwrap();
        assert!(legacy_only.unwrap().contains("timestamped"));
        let timestamped_only = combine_backup_results(Err(err()), Ok(1)).unwrap();
        assert!(timestamped_only.unwrap().contains("legacy"));
        // No copy at all is an error naming both failures.
        let none = combine_backup_results(Err(err()), Err(err())).unwrap_err();
        assert!(none.contains("legacy") && none.contains("timestamped"));
    }

    #[test]
    fn blocked_legacy_backup_still_writes_timestamped_copy() {
        let dir = temp_data_dir("legacy-blocked");
        fs::write(dir.join("mods.cfg"), "A.mod").unwrap();
        // A directory squatting on the legacy name blocks that copy; the old
        // code aborted the backup there, then overwrote mods.cfg anyway,
        // losing the previous load order with no backup anywhere.
        fs::create_dir(dir.join(LEGACY_BACKUP)).unwrap();
        let result = save_load_order_in_dir(&dir, "B.mod");
        assert_eq!(result["success"], Value::Bool(true), "{result}");
        assert!(result["backupError"].as_str().unwrap().contains("legacy"));
        assert_eq!(fs::read_to_string(dir.join("mods.cfg")).unwrap(), "B.mod");
        let names = backups(&dir);
        assert_eq!(names.len(), 1);
        assert_eq!(fs::read_to_string(dir.join(&names[0])).unwrap(), "A.mod");
    }

    #[test]
    fn unreadable_current_cfg_aborts_save_and_restore() {
        let dir = temp_data_dir("cfg-is-dir");
        // mods.cfg as a directory: the backup read fails with something other
        // than NotFound, so neither save nor restore may touch it.
        fs::create_dir(dir.join("mods.cfg")).unwrap();
        fs::write(dir.join(LEGACY_BACKUP), "A.mod").unwrap();
        let save = save_load_order_in_dir(&dir, "B.mod");
        assert_eq!(save["success"], Value::Bool(false), "{save}");
        assert!(save["error"].as_str().unwrap().contains("backup failed"));
        assert!(!dir.join("mods.cfg.tmp").exists());
        let restore = restore_load_order_in_dir(&dir, LEGACY_BACKUP);
        assert_eq!(restore["success"], Value::Bool(false), "{restore}");
        assert!(dir.join("mods.cfg").is_dir());
    }

    #[test]
    fn restore_with_blocked_legacy_backup_warns_but_restores() {
        let dir = temp_data_dir("restore-legacy-blocked");
        write_load_order_for_test(&dir, "A.mod");
        write_load_order_for_test(&dir, "B.mod");
        let names = backups(&dir);
        assert_eq!(names.len(), 1);
        fs::remove_file(dir.join(LEGACY_BACKUP)).unwrap();
        fs::create_dir(dir.join(LEGACY_BACKUP)).unwrap();
        let result = restore_load_order_in_dir(&dir, &names[0]);
        assert_eq!(result["success"], Value::Bool(true), "{result}");
        assert!(result["backupError"].as_str().unwrap().contains("legacy"));
        assert_eq!(fs::read_to_string(dir.join("mods.cfg")).unwrap(), "A.mod");
        // The pre-restore content survives in a new timestamped copy.
        let after = backups(&dir);
        assert_eq!(after.len(), 2);
        assert_eq!(
            fs::read_to_string(dir.join(&after[after.len() - 1])).unwrap(),
            "B.mod"
        );
    }

    #[test]
    fn write_atomic_replaces_an_existing_file() {
        let dir = temp_data_dir("atomic");
        let path = dir.join("mods.cfg");
        fs::write(&path, "old").unwrap();
        write_atomic(&path, b"new").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        assert!(!dir.join("mods.cfg.tmp").exists());
    }

    #[test]
    fn sanitize_pack_filename_preserves_unicode_and_blocks_unsafe_names() {
        assert_eq!(sanitize_pack_filename("战斗增强"), "战斗增强");
        assert_eq!(sanitize_pack_filename("画质优化"), "画质优化");
        assert_ne!(
            sanitize_pack_filename("战斗增强"),
            sanitize_pack_filename("画质优化")
        );
        assert_eq!(sanitize_pack_filename("../evil:pack*"), "_evil_pack_");
        assert_eq!(sanitize_pack_filename("CON"), "_CON");
        assert_eq!(sanitize_pack_filename("   ...  "), "unnamed");
    }

    #[test]
    fn delete_pack_handles_unicode_and_legacy_files_safely() {
        let dir = temp_data_dir("packs");
        let legacy = dir.join("____.json");
        fs::write(&legacy, r#"{"name":"战斗增强"}"#).unwrap();

        // Deleting a different 4-char CJK pack must NOT remove the legacy file.
        delete_pack_in_dir(&dir, "画质优化").unwrap();
        assert!(legacy.exists());

        // Deleting the matching legacy pack removes it cleanly.
        delete_pack_in_dir(&dir, "战斗增强").unwrap();
        assert!(!legacy.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    fn pack_names_in_dir(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .flatten()
            .filter_map(|entry| stored_pack_name(&entry.path()))
            .collect();
        names.sort();
        names
    }

    #[test]
    fn save_pack_keeps_names_that_sanitize_to_the_same_filename() {
        // Every lossy-sanitization collision shape: replaced punctuation,
        // trimmed trailing dot, reserved-name prefix, replaced symbols.
        for (first, second) in [
            ("战斗:增强", "战斗/增强"),
            ("pack.", "pack"),
            ("CON", "_CON"),
            ("a?b", "a*b"),
        ] {
            let dir = temp_data_dir("pack-collision");
            save_pack_in_dir(&dir, &json!({ "name": first, "v": 1 })).unwrap();
            save_pack_in_dir(&dir, &json!({ "name": second, "v": 2 })).unwrap();
            let mut expected = vec![first.to_string(), second.to_string()];
            expected.sort();
            assert_eq!(pack_names_in_dir(&dir), expected, "{first} vs {second}");

            // Deleting one must leave the other untouched.
            delete_pack_in_dir(&dir, first).unwrap();
            assert_eq!(pack_names_in_dir(&dir), vec![second.to_string()]);

            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn save_pack_updates_same_name_and_delete_ignores_unknown_names() {
        let dir = temp_data_dir("pack-update");
        save_pack_in_dir(&dir, &json!({ "name": "战斗/增强", "v": 1 })).unwrap();
        save_pack_in_dir(&dir, &json!({ "name": "战斗/增强", "v": 2 })).unwrap();
        assert_eq!(pack_names_in_dir(&dir), vec!["战斗/增强".to_string()]);
        let path = find_pack_file(&dir, "战斗/增强").unwrap();
        assert!(fs::read_to_string(path).unwrap().contains("\"v\": 2"));

        // A never-saved name that sanitizes to the same filename deletes nothing.
        delete_pack_in_dir(&dir, "战斗:增强").unwrap();
        assert_eq!(pack_names_in_dir(&dir), vec!["战斗/增强".to_string()]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_pack_truncates_overlong_names_instead_of_failing() {
        let dir = temp_data_dir("pack-long");
        let long = "战".repeat(150);
        save_pack_in_dir(&dir, &json!({ "name": long.clone() })).unwrap();
        assert_eq!(pack_names_in_dir(&dir), vec![long]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_game_path_detects_root_mods_subfolder_and_invalid() {
        let dir = temp_data_dir("validate-game");
        let mods_dir = dir.join("mods");
        let other_dir = dir.join("other");
        fs::create_dir_all(&mods_dir).unwrap();
        fs::create_dir_all(&other_dir).unwrap();

        assert_eq!(validate_game_path_inner(&dir)["valid"], Value::Bool(false));
        fs::write(dir.join("kenshi_x64.exe"), b"").unwrap();
        assert_eq!(validate_game_path_inner(&dir)["valid"], Value::Bool(true));

        let mods_res = validate_game_path_inner(&mods_dir);
        assert_eq!(mods_res["valid"], Value::Bool(false));
        assert_eq!(mods_res["isModsSubfolder"], Value::Bool(true));
        assert_eq!(mods_res["suggestedParent"].as_str(), Some(dir.to_string_lossy().as_ref()));

        let invalid_res = validate_game_path_inner(&other_dir);
        assert_eq!(invalid_res["valid"], Value::Bool(false));
        assert_eq!(invalid_res["isModsSubfolder"], Value::Bool(false));

        let _ = fs::remove_dir_all(&dir);
    }

    fn corrupt_asides(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("config.json.corrupt-"))
            .collect();
        names.sort();
        names
    }

    #[test]
    fn save_config_rotates_previous_object_into_backup() {
        // Healthy path: unknown fields from other versions survive in both
        // the new config and the one-generation backup.
        let dir = temp_data_dir("config-healthy");
        let path = dir.join("config.json");
        fs::write(&path, r#"{"gamePath":"K","futureField":{"x":1}}"#).unwrap();
        save_config_to_path(&path, &json!({ "gamePath": "K2", "futureField": { "x": 1 } }))
            .unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("config.json.bak")).unwrap(),
            r#"{"gamePath":"K","futureField":{"x":1}}"#
        );
        let saved: Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["gamePath"], "K2");
        assert_eq!(saved["futureField"]["x"], 1);
        assert!(corrupt_asides(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_config_first_write_has_nothing_to_back_up() {
        let dir = temp_data_dir("config-first");
        let path = dir.join("config.json");
        save_config_to_path(&path, &json!({ "gamePath": "K" })).unwrap();
        assert!(!dir.join("config.json.bak").exists());
        assert!(corrupt_asides(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_config_corrupt_previous_preserves_backup_and_sets_corruption_aside() {
        // Every unusable shape: unparseable, empty, and valid JSON that is
        // not an object. None of them may rotate into config.json.bak, the
        // documented manual recovery copy.
        for (tag, previous) in [
            ("config-corrupt", "{corrupt"),
            ("config-empty", ""),
            ("config-array", "[1,2]"),
            ("config-null", "null"),
        ] {
            let dir = temp_data_dir(tag);
            let path = dir.join("config.json");
            fs::write(&path, previous).unwrap();
            fs::write(dir.join("config.json.bak"), r#"{"categories":["good"]}"#).unwrap();
            save_config_to_path(&path, &json!({ "gamePath": "K" })).unwrap();
            assert_eq!(
                fs::read_to_string(dir.join("config.json.bak")).unwrap(),
                r#"{"categories":["good"]}"#,
                "{tag}: good backup must survive"
            );
            let asides = corrupt_asides(&dir);
            assert_eq!(asides.len(), 1, "{tag}");
            assert_eq!(
                fs::read_to_string(dir.join(&asides[0])).unwrap(),
                previous,
                "{tag}: corrupt bytes preserved verbatim"
            );
            let saved: Value =
                serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
            assert_eq!(saved["gamePath"], "K", "{tag}");
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn save_config_blocked_backup_aborts_and_leaves_config_untouched() {
        let dir = temp_data_dir("config-bak-blocked");
        let path = dir.join("config.json");
        fs::write(&path, r#"{"categories":["only-copy"]}"#).unwrap();
        // A directory squatting on the backup name blocks the rotation; the
        // old code ignored the failed copy and overwrote the only copy.
        fs::create_dir(dir.join("config.json.bak")).unwrap();
        let error = save_config_to_path(&path, &json!({ "categories": [] })).unwrap_err();
        assert!(error.contains("config backup failed"), "{error}");
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            r#"{"categories":["only-copy"]}"#
        );
        assert!(!dir.join("config.json.bak.tmp").exists());
        assert!(!dir.join("config.json.tmp").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_config_unreadable_previous_aborts() {
        let dir = temp_data_dir("config-is-dir");
        let path = dir.join("config.json");
        fs::create_dir(&path).unwrap();
        fs::write(dir.join("config.json.bak"), r#"{"categories":["good"]}"#).unwrap();
        let error = save_config_to_path(&path, &json!({ "gamePath": "K" })).unwrap_err();
        assert!(error.contains("config backup failed"), "{error}");
        assert!(path.is_dir());
        assert_eq!(
            fs::read_to_string(dir.join("config.json.bak")).unwrap(),
            r#"{"categories":["good"]}"#
        );
        let _ = fs::remove_dir_all(&dir);
    }

    fn write_load_order_for_test(dir: &Path, content: &str) -> bool {
        let result = save_load_order_in_dir(dir, content);
        assert_eq!(result["success"], Value::Bool(true), "{result}");
        // A backup was written exactly when a timestamped copy exists.
        !backups(dir).is_empty()
    }

    fn restore_for_test(dir: &Path, name: &str) -> bool {
        restore_load_order_in_dir(dir, name)["success"] == Value::Bool(true)
    }
}
