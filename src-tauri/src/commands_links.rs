//! Port of the symlink management handlers in main.js:379-468.
//!
//! Steam mods live in workshop/content/233860/<id>/; the game expects them
//! under <gamePath>/Mods/<modname>. Directory symlinks bridge the two, same as
//! the old Kenshi Mod Manager. On Windows this needs admin privileges.

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::command;

fn link_name(mod_filename: &str) -> String {
    Path::new(mod_filename)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// Remove a directory symlink. `remove_file` handles file links; Windows needs
/// `remove_dir` for links that point at a directory, so try both.
fn remove_link(link: &Path) -> std::io::Result<()> {
    match fs::remove_file(link) {
        Ok(()) => Ok(()),
        Err(first) => fs::remove_dir(link).or(Err(first)),
    }
}

fn create_dir_link(target: &Path, link: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        std::os::windows::fs::symlink_dir(target, link)
    }
    #[cfg(not(windows))]
    {
        std::os::unix::fs::symlink(target, link)
    }
}

/// Windows reports a missing symlink privilege as 1314 (ERROR_PRIVILEGE_NOT_HELD),
/// which std does not classify as PermissionDenied. Access denied is 5.
fn needs_admin(error: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        error.kind() == std::io::ErrorKind::PermissionDenied
            || matches!(error.raw_os_error(), Some(5) | Some(1314))
    }
    #[cfg(not(windows))]
    {
        let _ = error;
        false
    }
}

#[command]
pub fn check_mod_links(game_path: String, steam_mods: Vec<Value>) -> Value {
    let mods_dir = Path::new(&game_path).join("Mods");
    let mut linked = Vec::new();
    for mod_info in steam_mods {
        let filename = mod_info
            .get("filename")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let path = mods_dir.join(link_name(filename));
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.file_type().is_symlink() {
                linked.push(filename.to_string());
            }
        }
    }
    json!({ "linkedMods": linked })
}

#[command]
pub fn create_mod_links(game_path: String, mods: Vec<Value>) -> Value {
    let mods_dir = Path::new(&game_path).join("Mods");
    if let Err(e) = fs::create_dir_all(&mods_dir) {
        return json!({
            "created": [], "skipped": [], "errors": [
                { "error": format!("Failed to create Mods directory: {}", e) }
            ], "needsAdmin": false
        });
    }

    let mut created = Vec::new();
    let mut skipped = Vec::new();
    let mut errors = Vec::new();

    for mod_info in mods {
        let filename = mod_info
            .get("filename")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let file_path = mod_info
            .get("filePath")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let target = Path::new(file_path)
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| PathBuf::from(file_path));
        let link = mods_dir.join(link_name(filename));

        if link.exists() || fs::symlink_metadata(&link).is_ok() {
            skipped.push(filename.to_string());
            continue;
        }

        let result = create_dir_link(&target, &link);

        match result {
            Ok(_) => created.push(filename.to_string()),
            Err(e) => {
                if needs_admin(&e) {
                    return json!({
                        "created": created, "skipped": skipped, "errors": errors,
                        "needsAdmin": true
                    });
                }
                errors.push(json!({ "filename": filename, "error": e.to_string() }));
            }
        }
    }
    json!({
        "created": created, "skipped": skipped, "errors": errors, "needsAdmin": false
    })
}

#[command]
pub fn remove_mod_links(game_path: String, mods: Vec<Value>) -> Value {
    let mods_dir = Path::new(&game_path).join("Mods");
    let mut removed = Vec::new();
    let mut skipped = Vec::new();
    let mut errors = Vec::new();

    for mod_info in mods {
        let filename = mod_info
            .get("filename")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let link = mods_dir.join(link_name(filename));
        match fs::symlink_metadata(&link) {
            Ok(meta) if meta.file_type().is_symlink() => match remove_link(&link) {
                Ok(_) => removed.push(filename.to_string()),
                Err(e) => errors.push(json!({ "filename": filename, "error": e.to_string() })),
            },
            Ok(_) => skipped.push(filename.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                skipped.push(filename.to_string())
            }
            Err(e) => errors.push(json!({ "filename": filename, "error": e.to_string() })),
        }
    }
    json!({ "removed": removed, "skipped": skipped, "errors": errors })
}

/// Point `Mods/<name>` at the chosen copy of a mod whose .mod filename exists
/// in more than one folder. A physical folder always wins (it is what the game
/// reads), so only symlinks are repointed. Creating or replacing a link on
/// Windows needs elevation, which is reported as `needsAdmin`.
#[command]
pub fn set_duplicate_primary(game_path: String, filename: String, file_path: String) -> Value {
    let mods_dir = Path::new(&game_path).join("Mods");
    let target = Path::new(&file_path)
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from(&file_path));
    if !target.is_dir() {
        return json!({ "ok": false, "error": "mod folder not found" });
    }

    let link = mods_dir.join(link_name(&filename));
    let mut relinked = false;
    let mut previous_target = None;
    if let Ok(meta) = fs::symlink_metadata(&link) {
        if !meta.file_type().is_symlink() {
            // A real directory with this name lives in Mods/ — the game loads it
            // regardless of any link, so switching would silently do nothing.
            return json!({ "ok": false, "localCopy": true });
        }
        previous_target = fs::read_link(&link).ok();
        if let Err(e) = remove_link(&link) {
            if needs_admin(&e) {
                return json!({ "ok": false, "needsAdmin": true, "error": e.to_string() });
            }
            return json!({ "ok": false, "error": e.to_string() });
        }
        relinked = true;
    }

    if let Err(e) = fs::create_dir_all(&mods_dir) {
        return json!({ "ok": false, "error": e.to_string() });
    }

    match create_dir_link(&target, &link) {
        Ok(_) => json!({ "ok": true, "relinked": relinked }),
        Err(e) => {
            // Leave the game as it was if the switch cannot be completed.
            if let Some(previous) = previous_target {
                let _ = create_dir_link(&previous, &link);
            }
            if needs_admin(&e) {
                return json!({ "ok": false, "needsAdmin": true, "error": e.to_string() });
            }
            json!({ "ok": false, "error": e.to_string() })
        }
    }
}
