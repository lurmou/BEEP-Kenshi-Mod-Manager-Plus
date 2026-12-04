//! Port of the symlink management handlers in main.js:379-468.
//!
//! Steam mods live in workshop/content/233860/<id>/; the game expects them
//! under <gamePath>/Mods/<modname>. Directory links bridge the two, same as
//! the old Kenshi Mod Manager. On Windows, symlink_dir requires elevation or
//! Developer Mode, so we fall back to an NTFS Directory Junction which works
//! without administrator privileges.

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::command;

#[cfg(windows)]
use std::os::windows::fs::FileTypeExt;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Returns true for both directory symlinks and Windows NTFS directory junctions.
pub(crate) fn is_dir_link(file_type: fs::FileType) -> bool {
    #[cfg(windows)]
    {
        file_type.is_symlink() || file_type.is_symlink_dir()
    }
    #[cfg(not(windows))]
    {
        file_type.is_symlink()
    }
}

fn link_name(mod_filename: &str) -> String {
    Path::new(mod_filename)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// Remove a directory symlink or junction. `remove_file` handles file links;
/// Windows needs `remove_dir` for links/junctions that point at a directory, so
/// try both.
fn remove_link(link: &Path) -> std::io::Result<()> {
    match fs::remove_file(link) {
        Ok(()) => Ok(()),
        Err(first) => fs::remove_dir(link).or(Err(first)),
    }
}

#[cfg(windows)]
fn strip_extended_prefix(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{stripped}"))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path.to_path_buf()
    }
}

/// Create an NTFS Directory Junction on Windows. Unlike directory symlinks,
/// junctions do not require SeCreateSymbolicLinkPrivilege (admin / Developer
/// Mode) and work across local volumes.
#[cfg(windows)]
fn create_dir_junction(target: &Path, link: &Path) -> std::io::Result<()> {
    let abs_target = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    let clean_target = strip_extended_prefix(&abs_target);
    let clean_link = strip_extended_prefix(link);

    let link_str = clean_link.to_string_lossy();
    let target_str = clean_target.to_string_lossy();
    if link_str.contains('"') || target_str.contains('"') {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "path contains double quote",
        ));
    }

    // Wrap the full mklink invocation in outer quotes for `cmd /C` so spaces
    // and special characters inside quoted paths are preserved verbatim.
    let raw = format!("/D /C \"mklink /J \"{link_str}\" \"{target_str}\"\"");
    let output = std::process::Command::new("cmd")
        .raw_arg(raw)
        .creation_flags(CREATE_NO_WINDOW)
        .output()?;

    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        Err(std::io::Error::other(format!(
            "mklink /J failed: {detail}"
        )))
    }
}

fn create_dir_link(target: &Path, link: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        match std::os::windows::fs::symlink_dir(target, link) {
            Ok(()) => Ok(()),
            Err(e) if needs_admin(&e) => create_dir_junction(target, link).or(Err(e)),
            Err(e) => Err(e),
        }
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
            if is_dir_link(meta.file_type()) {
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
            Ok(meta) if is_dir_link(meta.file_type()) => match remove_link(&link) {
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
        if !is_dir_link(meta.file_type()) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "beep-links-test-{tag}-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(windows)]
    #[test]
    fn junction_works_without_admin_and_is_detected_as_dir_link() {
        let base = temp_dir("junction");
        let target = base.join("workshop mod (中文)");
        let link = base.join("Mods").join("My Mod");
        fs::create_dir_all(&target).unwrap();
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        fs::write(target.join("My Mod.mod"), b"payload").unwrap();

        create_dir_junction(&target, &link).expect("junction should succeed without admin");

        let meta = fs::symlink_metadata(&link).unwrap();
        assert!(is_dir_link(meta.file_type()));
        assert_eq!(fs::read(link.join("My Mod.mod")).unwrap(), b"payload");
        assert!(fs::read_link(&link).is_ok());

        remove_link(&link).expect("junction should be removable without deleting target");
        assert!(!link.exists());
        assert!(target.join("My Mod.mod").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn create_dir_link_bridges_target_folder() {
        let base = temp_dir("create");
        let target = base.join("source");
        let link = base.join("linked");
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("test.mod"), b"ok").unwrap();

        create_dir_link(&target, &link).expect("directory link should succeed");
        let meta = fs::symlink_metadata(&link).unwrap();
        assert!(is_dir_link(meta.file_type()));
        assert_eq!(fs::read(link.join("test.mod")).unwrap(), b"ok");

        remove_link(&link).unwrap();
        assert!(target.join("test.mod").exists());

        let _ = fs::remove_dir_all(&base);
    }
}
