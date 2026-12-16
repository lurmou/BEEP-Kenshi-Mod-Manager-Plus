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

/// Returns true when `path` is a Windows NTFS directory junction (`mklink /J`,
/// `IO_REPARSE_TAG_MOUNT_POINT`) rather than a true symlink (`symlink_dir`).
/// RE_Kenshi 0.3.5 (`boost::filesystem::canonical` in Boost 1.60) corrupts
/// junction targets, breaking plugin DLL loading.
#[cfg(windows)]
pub(crate) fn is_ntfs_junction(path: &Path) -> bool {
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[repr(C)]
    struct Win32FindDataW {
        file_attributes: u32,
        creation_time: FileTime,
        last_access_time: FileTime,
        last_write_time: FileTime,
        file_size_high: u32,
        file_size_low: u32,
        reserved0: u32,
        reserved1: u32,
        file_name: [u16; 260],
        alternate_file_name: [u16; 14],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn FindFirstFileW(
            lp_file_name: *const u16,
            lp_find_file_data: *mut Win32FindDataW,
        ) -> *mut c_void;
        fn FindClose(h_find_file: *mut c_void) -> i32;
    }

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
    const INVALID_HANDLE_VALUE: isize = -1;

    let raw = path.to_string_lossy();
    let trimmed = raw.trim_end_matches(['\\', '/']);
    if trimmed.is_empty() || trimmed.ends_with(':') {
        return false;
    }
    let wide: Vec<u16> = OsStr::new(trimmed)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut data = std::mem::MaybeUninit::<Win32FindDataW>::zeroed();
    // SAFETY: `wide` is NUL-terminated UTF-16 and `data` points to properly aligned memory.
    let handle = unsafe { FindFirstFileW(wide.as_ptr(), data.as_mut_ptr()) };
    if handle as isize == INVALID_HANDLE_VALUE {
        return false;
    }
    // SAFETY: `handle` was returned valid by `FindFirstFileW` and `data` was initialized by it.
    let data = unsafe {
        let _ = FindClose(handle);
        data.assume_init()
    };
    (data.file_attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        && data.reserved0 == IO_REPARSE_TAG_MOUNT_POINT
}

#[cfg(not(windows))]
pub(crate) fn is_ntfs_junction(_path: &Path) -> bool {
    false
}

pub(crate) fn is_re_kenshi_plugin_mod(mod_dir: &Path) -> bool {
    #[cfg(windows)]
    {
        mod_dir.join("RE_Kenshi.json").is_file()
    }
    #[cfg(not(windows))]
    {
        if mod_dir.join("RE_Kenshi.json").is_file() {
            return true;
        }
        fs::read_dir(mod_dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .any(|ent| {
                ent.file_name()
                    .to_string_lossy()
                    .eq_ignore_ascii_case("RE_Kenshi.json")
                    && ent.path().is_file()
            })
    }
}

fn link_name(mod_filename: &str) -> String {
    Path::new(mod_filename)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// A usable link name must name an entry inside `Mods/`; an empty stem (or
/// `.`/`..`) would make the link path the `Mods` directory itself.
fn valid_link_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".."
}

/// The workshop folder a mod's `.mod` file lives in, i.e. where its link in
/// `Mods/` must point. `None` when `file_path` has no parent folder.
fn expected_target(file_path: &str) -> Option<PathBuf> {
    let parent = Path::new(file_path).parent()?;
    if parent.as_os_str().is_empty() {
        None
    } else {
        Some(parent.to_path_buf())
    }
}

/// True only when `link` actually resolves to `target`. Comparing canonical
/// forms handles relative link targets, junctions (whose `read_link` returns
/// an extended-length path), symlinked parents and case differences, and a
/// broken link canonicalizes to an error rather than matching anything.
fn link_points_to(link: &Path, target: &Path) -> bool {
    match (fs::canonicalize(link), fs::canonicalize(target)) {
        (Ok(resolved), Ok(expected)) => resolved == expected,
        _ => false,
    }
}

/// Resolve a raw `read_link` result for recreation: a relative target is
/// relative to the folder containing the link, not the process CWD.
fn resolve_link_target(mods_dir: &Path, raw: &Path) -> PathBuf {
    if raw.is_relative() {
        mods_dir.join(raw)
    } else {
        raw.to_path_buf()
    }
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

/// Fixed `cmd /C` line for junction creation; link and target arrive via
/// the BEEP_MKLINK_LINK / BEEP_MKLINK_TARGET environment variables.
#[cfg(windows)]
const MKLINK_JUNCTION_RAW: &str =
    "/D /C \"mklink /J \"%BEEP_MKLINK_LINK%\" \"%BEEP_MKLINK_TARGET%\"\"";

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

    // Paths reach cmd through the environment, never through interpolation:
    // cmd expands `%VAR%` even inside double quotes, so a mod or game folder
    // named e.g. `%TEMP%` would be rewritten to a different path. The value
    // substituted for %BEEP_MKLINK_*% is not rescanned, and the `"` rejection
    // above keeps an expanded value from breaking out of its quotes. The
    // outer quotes keep spaces and special characters verbatim, as before.
    let output = std::process::Command::new("cmd")
        .raw_arg(MKLINK_JUNCTION_RAW)
        .env("BEEP_MKLINK_LINK", &clean_link)
        .env("BEEP_MKLINK_TARGET", &clean_target)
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

fn create_dir_link(
    target: &Path,
    link: &Path,
    allow_junction_fallback: bool,
) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        match std::os::windows::fs::symlink_dir(target, link) {
            Ok(()) => Ok(()),
            Err(e) if allow_junction_fallback && needs_admin(&e) => {
                create_dir_junction(target, link).or(Err(e))
            }
            Err(e) => Err(e),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = allow_junction_fallback;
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
    let mut re_kenshi_junctions = Vec::new();
    for mod_info in steam_mods {
        let filename = mod_info
            .get("filename")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let file_path = mod_info
            .get("filePath")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let name = link_name(filename);
        if !valid_link_name(&name) {
            continue;
        }
        let path = mods_dir.join(name);
        if let Ok(meta) = fs::symlink_metadata(&path) {
            let ft = meta.file_type();
            if is_dir_link(ft) {
                // A link with the right name is not enough: after an
                // unsubscribe/resubscribe it can still point at the old
                // workshop folder (or nowhere), and the game would load
                // that copy while the UI claims the mod is linked.
                if expected_target(file_path)
                    .is_some_and(|target| link_points_to(&path, &target))
                {
                    linked.push(filename.to_string());
                }
                if is_ntfs_junction(&path) {
                    let mod_dir = Path::new(file_path)
                        .parent()
                        .filter(|p| !p.as_os_str().is_empty());
                    let resolved = fs::read_link(&path).ok();
                    let target_dir = resolved.as_deref().or(mod_dir);
                    if target_dir.is_some_and(is_re_kenshi_plugin_mod) {
                        re_kenshi_junctions.push(filename.to_string());
                    }
                }
            }
        }
    }
    json!({
        "linkedMods": linked,
        "reKenshiJunctions": re_kenshi_junctions,
    })
}

#[command]
pub fn create_mod_links(game_path: String, mods: Vec<Value>) -> Value {
    let mods_dir = Path::new(&game_path).join("Mods");
    if let Err(e) = fs::create_dir_all(&mods_dir) {
        return json!({
            "created": [], "skipped": [], "skippedReKenshi": [], "errors": [
                { "error": format!("Failed to create Mods directory: {}", e) }
            ], "needsAdmin": false
        });
    }

    let mut created = Vec::new();
    let mut skipped = Vec::new();
    let mut skipped_re_kenshi = Vec::new();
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
        let name = link_name(filename);
        if !valid_link_name(&name) {
            errors.push(json!({ "filename": filename, "error": "invalid mod filename" }));
            continue;
        }
        let Some(target) = expected_target(file_path) else {
            errors.push(json!({ "filename": filename, "error": "mod folder not found" }));
            continue;
        };
        if !target.is_dir() {
            // The source vanished between scan and click; creating the link
            // anyway would leave a dangling entry reported as created.
            errors.push(json!({ "filename": filename, "error": "mod folder not found" }));
            continue;
        }
        let link = mods_dir.join(name);

        let mut previous_target = None;
        let mut previous_was_junction = false;
        if let Ok(meta) = fs::symlink_metadata(&link) {
            if !is_dir_link(meta.file_type()) {
                // A physical folder/file wins over any link (existing rule).
                skipped.push(filename.to_string());
                continue;
            }
            if link_points_to(&link, &target) {
                skipped.push(filename.to_string());
                continue;
            }
            // Stale, broken or wrong-target link: the user explicitly asked
            // to link this mod, so repoint it instead of silently keeping
            // whatever the old link loads.
            previous_was_junction = is_ntfs_junction(&link);
            previous_target = fs::read_link(&link)
                .ok()
                .map(|raw| resolve_link_target(&mods_dir, &raw));
            if let Err(e) = remove_link(&link) {
                errors.push(json!({ "filename": filename, "error": e.to_string() }));
                continue;
            }
        }

        let is_re_kenshi = is_re_kenshi_plugin_mod(&target);
        let result = create_dir_link(&target, &link, !is_re_kenshi);

        match result {
            Ok(_) => created.push(filename.to_string()),
            Err(e) => {
                // Restore the previous link if the switch cannot complete,
                // except a junction for an RE_Kenshi plugin mod: restoring
                // that would reinstate the state the check flags as broken.
                if let Some(previous) = &previous_target {
                    if !(is_re_kenshi && previous_was_junction) && previous.is_dir() {
                        let prev_allow = !is_re_kenshi_plugin_mod(previous);
                        let _ = create_dir_link(previous, &link, prev_allow);
                    }
                }
                if is_re_kenshi && needs_admin(&e) {
                    skipped_re_kenshi.push(filename.to_string());
                    continue;
                }
                if needs_admin(&e) {
                    return json!({
                        "created": created, "skipped": skipped, "skippedReKenshi": skipped_re_kenshi, "errors": errors,
                        "needsAdmin": true
                    });
                }
                errors.push(json!({ "filename": filename, "error": e.to_string() }));
            }
        }
    }
    json!({
        "created": created,
        "skipped": skipped,
        "skippedReKenshi": skipped_re_kenshi,
        "errors": errors,
        "needsAdmin": false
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
        let name = link_name(filename);
        if !valid_link_name(&name) {
            skipped.push(filename.to_string());
            continue;
        }
        let link = mods_dir.join(name);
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

    let name = link_name(&filename);
    if !valid_link_name(&name) {
        return json!({ "ok": false, "error": "invalid mod filename" });
    }
    let link = mods_dir.join(name);
    let mut relinked = false;
    let mut previous_target = None;
    if let Ok(meta) = fs::symlink_metadata(&link) {
        if !is_dir_link(meta.file_type()) {
            // A real directory with this name lives in Mods/ — the game loads it
            // regardless of any link, so switching would silently do nothing.
            return json!({ "ok": false, "localCopy": true });
        }
        previous_target = fs::read_link(&link)
            .ok()
            .map(|raw| resolve_link_target(&mods_dir, &raw));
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

    let allow_junction = !is_re_kenshi_plugin_mod(&target);
    match create_dir_link(&target, &link, allow_junction) {
        Ok(_) => json!({ "ok": true, "relinked": relinked }),
        Err(e) => {
            // Leave the game as it was if the switch cannot be completed.
            if let Some(previous) = previous_target {
                let prev_allow = !is_re_kenshi_plugin_mod(&previous);
                let _ = create_dir_link(&previous, &link, prev_allow);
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
        assert!(is_ntfs_junction(&link));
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

        create_dir_link(&target, &link, true).expect("directory link should succeed");
        let meta = fs::symlink_metadata(&link).unwrap();
        assert!(is_dir_link(meta.file_type()));
        assert_eq!(fs::read(link.join("test.mod")).unwrap(), b"ok");

        remove_link(&link).unwrap();
        assert!(target.join("test.mod").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn re_kenshi_plugin_mod_blocks_junction_and_flags_existing_junction() {
        let base = temp_dir("re-kenshi-guard");
        let game_dir = base.join("Kenshi");
        let ws_dir = base.join("Workshop").join("12345");
        let mod_file = ws_dir.join("PluginMod.mod");
        fs::create_dir_all(game_dir.join("Mods")).unwrap();
        fs::create_dir_all(&ws_dir).unwrap();
        fs::write(&mod_file, b"mod").unwrap();
        fs::write(ws_dir.join("RE_Kenshi.json"), b"{\"Plugins\":[\"P.dll\"]}").unwrap();

        let res = create_mod_links(
            game_dir.to_string_lossy().into_owned(),
            vec![json!({
                "filename": "PluginMod.mod",
                "filePath": mod_file.to_string_lossy().into_owned(),
            })],
        );
        let link_path = game_dir.join("Mods").join("PluginMod");
        if fs::symlink_metadata(&link_path).is_ok() {
            // If Developer Mode / admin allowed symlink_dir, it must be a real symlink, not a junction.
            assert!(!is_ntfs_junction(&link_path));
            let _ = remove_link(&link_path);
        } else {
            let skipped = res["skippedReKenshi"].as_array().unwrap();
            assert_eq!(skipped.len(), 1);
            assert_eq!(skipped[0], "PluginMod.mod");
        }

        // Simulate an existing NTFS junction created by an older version and verify detection + cleanup.
        create_dir_junction(&ws_dir, &link_path).unwrap();
        let chk = check_mod_links(
            game_dir.to_string_lossy().into_owned(),
            vec![json!({
                "filename": "PluginMod.mod",
                "filePath": mod_file.to_string_lossy().into_owned(),
            })],
        );
        let flagged = chk["reKenshiJunctions"].as_array().unwrap();
        assert_eq!(flagged.len(), 1);
        assert_eq!(flagged[0], "PluginMod.mod");

        let rm = remove_mod_links(
            game_dir.to_string_lossy().into_owned(),
            vec![json!({
                "filename": "PluginMod.mod",
                "filePath": mod_file.to_string_lossy().into_owned(),
            })],
        );
        assert_eq!(rm["removed"].as_array().unwrap().len(), 1);
        assert!(!link_path.exists());
        assert!(ws_dir.join("RE_Kenshi.json").exists());

        let _ = fs::remove_dir_all(&base);
    }

    fn link_fixture(tag: &str) -> (PathBuf, PathBuf, PathBuf, PathBuf) {
        // (base, game_dir, current workshop folder, stale workshop folder)
        let base = temp_dir(tag);
        let game_dir = base.join("Kenshi");
        let current = base.join("workshop").join("222");
        let stale = base.join("workshop").join("111");
        fs::create_dir_all(game_dir.join("Mods")).unwrap();
        fs::create_dir_all(&current).unwrap();
        fs::create_dir_all(&stale).unwrap();
        fs::write(current.join("Foo.mod"), b"new").unwrap();
        fs::write(stale.join("Foo.mod"), b"old").unwrap();
        (base, game_dir, current, stale)
    }

    fn foo_mod(folder: &Path) -> Value {
        json!({
            "filename": "Foo.mod",
            "filePath": folder.join("Foo.mod").to_string_lossy().into_owned(),
        })
    }

    #[test]
    fn stale_link_is_not_linked_and_create_repairs_it() {
        let (base, game_dir, current, stale) = link_fixture("stale");
        let link = game_dir.join("Mods").join("Foo");
        create_dir_link(&stale, &link, true).unwrap();

        let game = game_dir.to_string_lossy().into_owned();
        let chk = check_mod_links(game.clone(), vec![foo_mod(&current)]);
        assert_eq!(chk["linkedMods"].as_array().unwrap().len(), 0);

        let res = create_mod_links(game.clone(), vec![foo_mod(&current)]);
        assert_eq!(res["created"].as_array().unwrap().len(), 1);
        assert_eq!(fs::read(link.join("Foo.mod")).unwrap(), b"new");
        let chk = check_mod_links(game, vec![foo_mod(&current)]);
        assert_eq!(chk["linkedMods"].as_array().unwrap().len(), 1);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn broken_link_is_not_linked_and_create_repairs_it() {
        let (base, game_dir, current, _stale) = link_fixture("broken");
        let link = game_dir.join("Mods").join("Foo");
        let gone = base.join("workshop").join("gone");
        // Junctions cannot point at a missing folder; use a plain symlink
        // where the platform allows it and skip the setup otherwise.
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(&gone, &link).is_ok();
        #[cfg(not(windows))]
        let made = std::os::unix::fs::symlink(&gone, &link).is_ok();
        if made {
            let game = game_dir.to_string_lossy().into_owned();
            let chk = check_mod_links(game.clone(), vec![foo_mod(&current)]);
            assert_eq!(chk["linkedMods"].as_array().unwrap().len(), 0);

            let res = create_mod_links(game, vec![foo_mod(&current)]);
            assert_eq!(res["created"].as_array().unwrap().len(), 1);
            assert_eq!(fs::read(link.join("Foo.mod")).unwrap(), b"new");
        }

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(not(windows))]
    #[test]
    fn link_to_a_file_is_not_linked_and_relative_link_is() {
        let (base, game_dir, current, _stale) = link_fixture("file-link");
        let link = game_dir.join("Mods").join("Foo");
        std::os::unix::fs::symlink(current.join("Foo.mod"), &link).unwrap();

        let game = game_dir.to_string_lossy().into_owned();
        let chk = check_mod_links(game.clone(), vec![foo_mod(&current)]);
        assert_eq!(chk["linkedMods"].as_array().unwrap().len(), 0);

        // A relative link to the right folder is a correct link.
        remove_link(&link).unwrap();
        std::os::unix::fs::symlink("../../workshop/222", &link).unwrap();
        let chk = check_mod_links(game.clone(), vec![foo_mod(&current)]);
        assert_eq!(chk["linkedMods"].as_array().unwrap().len(), 1);
        let res = create_mod_links(game, vec![foo_mod(&current)]);
        assert_eq!(res["skipped"].as_array().unwrap().len(), 1);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn create_rejects_missing_source_and_physical_folder_wins() {
        let (base, game_dir, current, _stale) = link_fixture("missing-src");
        let game = game_dir.to_string_lossy().into_owned();

        let ghost = json!({
            "filename": "Bar.mod",
            "filePath": base.join("workshop/333/Bar.mod").to_string_lossy().into_owned(),
        });
        let res = create_mod_links(game.clone(), vec![ghost]);
        assert_eq!(res["errors"].as_array().unwrap().len(), 1);
        assert!(fs::symlink_metadata(game_dir.join("Mods").join("Bar")).is_err());

        // A real folder named like the mod is left untouched.
        let physical = game_dir.join("Mods").join("Foo");
        fs::create_dir_all(&physical).unwrap();
        fs::write(physical.join("keep.txt"), b"keep").unwrap();
        let res = create_mod_links(game, vec![foo_mod(&current)]);
        assert_eq!(res["skipped"].as_array().unwrap().len(), 1);
        assert_eq!(fs::read(physical.join("keep.txt")).unwrap(), b"keep");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn empty_filename_never_touches_the_mods_dir() {
        let (base, game_dir, current, _stale) = link_fixture("empty-name");
        let game = game_dir.to_string_lossy().into_owned();
        let bad = json!({
            "filename": "",
            "filePath": current.join("Foo.mod").to_string_lossy().into_owned(),
        });

        let chk = check_mod_links(game.clone(), vec![bad.clone()]);
        assert_eq!(chk["linkedMods"].as_array().unwrap().len(), 0);
        let res = create_mod_links(game.clone(), vec![bad.clone()]);
        assert_eq!(res["errors"].as_array().unwrap().len(), 1);
        let rm = remove_mod_links(game, vec![bad]);
        assert_eq!(rm["skipped"].as_array().unwrap().len(), 1);
        assert!(game_dir.join("Mods").is_dir());

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn junction_paths_with_percent_var_names_are_not_expanded() {
        // cmd expands %VAR% even inside quotes; a folder literally named
        // %TEMP% must reach mklink verbatim (paths go via the environment).
        let base = temp_dir("junction-percent");
        let target = base.join("%TEMP%").join("workshop mod");
        let link = base.join("Mods").join("%PATH% mod");
        fs::create_dir_all(&target).unwrap();
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        fs::write(target.join("Percent.mod"), b"payload").unwrap();

        create_dir_junction(&target, &link).expect("junction should succeed");

        assert_eq!(
            fs::read(link.join("Percent.mod")).unwrap(),
            b"payload",
            "junction must point at the literal %TEMP% folder"
        );
        let _ = fs::remove_dir_all(&base);
    }
}
