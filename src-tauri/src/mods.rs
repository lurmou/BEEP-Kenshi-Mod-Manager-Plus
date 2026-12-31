//! Port of lib/mod-parser.js and lib/mod-discovery.js.
//!
//! Kenshi .mod files are little-endian binary: an int32 header, an int32 version,
//! an optional int32 (header >= 17), then four length-prefixed UTF-8 strings
//! (author, description, dependencies, references).

use crate::commands_links::is_dir_link;
use rayon::prelude::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};

/// Guard against corrupted length prefixes allocating huge buffers.
const MAX_HEADER_STRING_LEN: usize = 4 * 1024 * 1024;

fn skippable(s: &str) -> bool {
    matches!(
        s.to_ascii_lowercase().as_str(),
        "gamedata.base" | "rebirth.mod" | "newwworld.mod" | "dialogue.mod"
    )
}

/// Split a header dependency/reference list into normalized filenames.
///
/// Entries are authored by hand in the FCS, so "A.mod, B.mod" (space after
/// the comma), padded vanilla entries (" gamedata.base ") and duplicates
/// all occur. Normalizing here, at the single producer, keeps every
/// consumer on the same footing: without the trim the vanilla filter
/// misses padded entries and they surface as phantom missing
/// dependencies, whitespace-only entries resolve to nothing, and
/// duplicate entries inflate problem counts and detail lists. Only the
/// ends are trimmed, so filenames with internal spaces survive; the
/// first occurrence's spelling and order are preserved.
fn split_dep_list(raw: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for entry in raw.split(',') {
        let entry = entry.trim();
        if entry.is_empty() || skippable(entry) {
            continue;
        }
        if seen.insert(entry.to_lowercase()) {
            out.push(entry.to_string());
        }
    }
    out
}

struct HeaderReader<R> {
    inner: R,
}

impl<R: Read> HeaderReader<R> {
    fn new(inner: R) -> Self {
        Self { inner }
    }

    fn i32(&mut self) -> Option<i32> {
        let mut buf = [0u8; 4];
        self.inner.read_exact(&mut buf).ok()?;
        Some(i32::from_le_bytes(buf))
    }

    fn string(&mut self) -> Option<String> {
        let len = self.i32()?;
        // A negative length is corruption, not an empty string: treating it
        // as empty leaves the reader misaligned, so every following field
        // is read from the wrong offset and presented as valid metadata
        // (phantom dependencies, no parse error) instead of failing the
        // header. Zero is the only empty-string length. This matches
        // binary_parser::Cursor::read_string.
        if len < 0 {
            return None;
        }
        if len == 0 {
            return Some(String::new());
        }
        let len = len as usize;
        if len > MAX_HEADER_STRING_LEN {
            return None;
        }
        let mut buf = vec![0u8; len];
        self.inner.read_exact(&mut buf).ok()?;
        Some(String::from_utf8_lossy(&buf).into_owned())
    }
}

/// Parse only the binary header of a .mod file without reading the rest of the
/// file into memory. Large overhaul mods can be 50+ MB while the header is only
/// a few hundred bytes.
fn parse_mod_file(path: &Path) -> Option<Value> {
    let file = fs::File::open(path).ok()?;
    let mut r = HeaderReader::new(BufReader::with_capacity(8192, file));
    let header = r.i32()?;
    if header <= 15 {
        return None;
    }
    let version = if header >= 17 {
        let _header_len = r.i32()?; // v17 header byte length
        r.i32()? // actual mod version
    } else {
        r.i32()?
    };
    let author = r.string()?;
    let description = r.string()?;
    let deps_raw = r.string()?;
    let refs_raw = r.string()?;

    Some(json!({
        "version": version,
        "author": author,
        "description": description,
        "dependencies": split_dep_list(&deps_raw),
        "references": split_dep_list(&refs_raw),
    }))
}

fn read_mods_cfg(game_path: &Path) -> Vec<String> {
    let path = game_path.join("data").join("mods.cfg");
    match fs::read_to_string(path) {
        Ok(text) => text
            .strip_prefix('\u{feff}')
            .unwrap_or(&text)
            .lines()
            .map(|line| line.trim().to_string())
            .filter(|line| !line.is_empty())
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// Resolve a child directory by name, case-insensitively (mod-discovery.js:21-35).
fn resolve_dir(parent: &Path, name: &str) -> PathBuf {
    let direct = parent.join(name);
    if direct.exists() {
        return direct;
    }
    if let Ok(entries) = fs::read_dir(parent) {
        let lower = name.to_ascii_lowercase();
        for entry in entries.flatten() {
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false)
                && entry.file_name().to_string_lossy().to_ascii_lowercase() == lower
            {
                return entry.path();
            }
        }
    }
    direct
}

fn percent_encode(s: &str) -> String {
    let mut out = String::new();
    for byte in s.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{:02X}", byte)),
        }
    }
    out
}

fn build_active_index(active: &[String]) -> HashMap<String, usize> {
    let mut map = HashMap::with_capacity(active.len());
    for (idx, name) in active.iter().enumerate() {
        map.entry(name.to_ascii_lowercase()).or_insert(idx);
    }
    map
}

fn canonical_dir_key(dir: &Path) -> String {
    let resolved = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let raw = resolved.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    if cfg!(windows) {
        stripped.to_ascii_lowercase()
    } else {
        stripped.to_string()
    }
}

fn current_exe_dir_key() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let parent = exe.parent()?;
    Some(canonical_dir_key(parent))
}

/// Identifies non-game Workshop tool placeholder `.mod` stubs (such as the
/// manager's own Workshop wrapper or original BEEP) without ever matching
/// normal Kenshi mods that mention "Beep" or Unilang translation patches.
fn is_tool_placeholder_mod(
    dir: &Path,
    dir_name: &str,
    filename: &str,
    source: &str,
    self_exe_dir_key: Option<&str>,
) -> bool {
    if let Some(self_key) = self_exe_dir_key {
        if canonical_dir_key(dir) == self_key {
            return true;
        }
    }
    if source == "steam" && matches!(dir_name, "3851327721" | "3618459884" | "3585091348") {
        return true;
    }
    matches!(
        filename.to_ascii_lowercase().as_str(),
        "beep kenshi mod manager plus.mod" | "beep kenshi mod manager.mod"
    )
}

/// Pick the .mod file that represents a mod folder.
///
/// A folder can hold more than one .mod file (an optional variant or a
/// translation patch next to the main file). `read_dir` order is
/// unspecified, so taking the first match made the discovered mod depend
/// on filesystem enumeration order. Kenshi/FCS identify a local mod by the
/// folder name matching the .mod stem, so that file wins; otherwise (Steam
/// Workshop folders are numeric ids) the choice falls back to a stable
/// case-insensitive name order.
fn pick_mod_file(dir_name: &str, candidates: &[String]) -> Option<String> {
    let mut sorted: Vec<&String> = candidates.iter().collect();
    sorted.sort_by(|a, b| {
        a.to_ascii_lowercase()
            .cmp(&b.to_ascii_lowercase())
            .then_with(|| a.cmp(b))
    });
    sorted
        .iter()
        .find(|name| {
            name.get(..name.len().saturating_sub(4))
                .is_some_and(|stem| stem.eq_ignore_ascii_case(dir_name))
        })
        .or_else(|| sorted.first())
        .map(|name| (*name).clone())
}

fn scan_folder(
    folder: &Path,
    active_index: &HashMap<String, usize>,
    source: &str,
    self_exe_dir_key: Option<&str>,
) -> Vec<Value> {
    let entries: Vec<_> = match fs::read_dir(folder) {
        Ok(e) => e.flatten().collect(),
        Err(_) => return Vec::new(),
    };

    let mut mods: Vec<Value> = entries
        .into_par_iter()
        .filter_map(|entry| {
            let ty = entry.file_type().ok()?;
            if !ty.is_dir() || is_dir_link(ty) {
                return None;
            }
            let dir = entry.path();
            let dir_name = entry.file_name().to_string_lossy().into_owned();
            // Only regular files count: a subdirectory named "*.mod" is not
            // a mod file and must not shadow the real one.
            let candidates: Vec<String> = fs::read_dir(&dir)
                .ok()?
                .flatten()
                .filter(|f| f.metadata().map(|m| m.is_file()).unwrap_or(false))
                .map(|f| f.file_name().to_string_lossy().into_owned())
                .filter(|name| name.to_ascii_lowercase().ends_with(".mod"))
                .collect();
            let mod_file = pick_mod_file(&dir_name, &candidates)?;

            let mod_path = dir.join(&mod_file);
            let metadata = parse_mod_file(&mod_path);
            if metadata.is_none() {
                log::debug!("could not parse mod header: {}", mod_path.display());
            }
            let base = Path::new(&mod_file)
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();

            let img = dir.join(format!("_{}.img", base));
            let image_path = if img.exists() {
                Some(img.to_string_lossy().into_owned())
            } else {
                None
            };

            let url = if source == "steam" {
                format!(
                    "https://steamcommunity.com/sharedfiles/filedetails/?id={}",
                    dir_name
                )
            } else {
                format!(
                    "https://www.nexusmods.com/kenshi/search/?gsearch={}",
                    percent_encode(&base)
                )
            };

            let order_index = active_index.get(&mod_file.to_ascii_lowercase()).copied();
            let get_str = |key: &str| -> String {
                metadata
                    .as_ref()
                    .and_then(|m| m.get(key))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string()
            };
            let get_arr = |key: &str| -> Value {
                metadata
                    .as_ref()
                    .and_then(|m| m.get(key))
                    .cloned()
                    .unwrap_or_else(|| json!([]))
            };

            let is_tool_placeholder =
                is_tool_placeholder_mod(&dir, &dir_name, &mod_file, source, self_exe_dir_key);
            let has_patch_rule = dir.join(format!("{base}.patch")).is_file();
            let has_unpatched_backup = dir.join(format!("{base}.unpatched")).is_file();
            let is_fixer_patch = mod_file.eq_ignore_ascii_case("KenshiFixer_Generated.mod")
                || mod_file.eq_ignore_ascii_case(crate::mod_fixer::AUTOFIX_MOD_NAME);

            Some(json!({
                "filename": mod_file,
                "displayName": base,
                "filePath": mod_path.to_string_lossy(),
                "imagePath": image_path,
                "url": url,
                "author": get_str("author"),
                "description": get_str("description"),
                "version": metadata.as_ref().and_then(|m| m.get("version")).cloned().unwrap_or(json!(0)),
                "dependencies": get_arr("dependencies"),
                "references": get_arr("references"),
                "source": source,
                "active": order_index.is_some(),
                "order": order_index.map(|i| i as i64).unwrap_or(-1),
                "parseError": metadata.is_none(),
                "isToolPlaceholder": is_tool_placeholder,
                "hasPatchRule": has_patch_rule,
                "hasUnpatchedBackup": has_unpatched_backup,
                "isFixerPatch": is_fixer_patch,
            }))
        })
        .collect();
    // read_dir + parallel scan order is nondeterministic; sort so duplicate
    // resolution and tie-breaking between identically named mods stay stable.
    mods.sort_by(|a, b| {
        let pa = a.get("filePath").and_then(|v| v.as_str()).unwrap_or("");
        let pb = b.get("filePath").and_then(|v| v.as_str()).unwrap_or("");
        pa.cmp(pb)
    });
    mods
}

/// Kenshi identifies a mod by its .mod filename, so two folders that ship the
/// same filename (a local copy plus its Workshop subscription, or two Workshop
/// items) occupy the same load-order slot: only one can be loaded at a time.
///
/// Both stay in the list so the user can see the conflict and pick a winner.
/// Exactly one entry per filename is the primary (`shadowed: false`); the rest
/// are marked `shadowed` and never enabled. The primary is chosen by, in order:
/// a physical copy in Mods/ (always loaded), the current Mods/<name> symlink,
/// the user's saved choice (`duplicatePrimary` in the config), then path order.
fn mark_duplicates(
    mods: &mut [Value],
    preferred: &std::collections::HashMap<String, String>,
    mods_dir: &Path,
) {
    let mut groups: std::collections::HashMap<String, Vec<usize>> =
        std::collections::HashMap::new();
    for (index, mod_value) in mods.iter().enumerate() {
        let filename = mod_value
            .get("filename")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        groups.entry(filename).or_default().push(index);
    }

    for (filename, indices) in groups {
        if indices.len() < 2 {
            continue;
        }
        let display_filename = mods[indices[0]]
            .get("filename")
            .and_then(|v| v.as_str())
            .unwrap_or(&filename)
            .to_string();
        let primary = choose_primary(
            &indices,
            mods,
            preferred.get(&filename),
            mods_dir,
            &display_filename,
        );
        let primary_path = mods[primary]
            .get("filePath")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let shadowed_paths: Vec<String> = indices
            .iter()
            .filter(|&&i| i != primary)
            .map(|&i| {
                mods[i]
                    .get("filePath")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string()
            })
            .collect();

        log::info!(
            "duplicate .mod filename {filename}: loading {primary_path}, shadowing {}",
            shadowed_paths.join(", ")
        );

        for &index in &indices {
            if let Some(object) = mods[index].as_object_mut() {
                object.insert("duplicateGroup".into(), json!(filename));
                object.insert("duplicateCount".into(), json!(indices.len()));
                if index == primary {
                    object.insert("shadowed".into(), json!(false));
                    object.insert("duplicates".into(), json!(shadowed_paths));
                } else {
                    object.insert("shadowed".into(), json!(true));
                    object.insert("primaryPath".into(), json!(primary_path));
                }
            }
        }
    }
}

fn choose_primary(
    indices: &[usize],
    mods: &[Value],
    preferred: Option<&String>,
    mods_dir: &Path,
    filename: &str,
) -> usize {
    // A real folder in Mods/ cannot be overridden by a link; the game reads it.
    if let Some(&index) = indices
        .iter()
        .find(|&&i| mods[i].get("source").and_then(|v| v.as_str()) == Some("local"))
    {
        return index;
    }

    // The existing Mods/<name> symlink decides, when there is one.
    if let Some(target) = link_target(mods_dir, filename) {
        if let Some(&index) = indices
            .iter()
            .find(|&&i| mod_parent(mods, i).as_ref() == Some(&target))
        {
            return index;
        }
    }

    // Otherwise the user's explicit choice, then discovery order (path-sorted).
    if let Some(preferred_path) = preferred {
        if let Some(&index) = indices.iter().find(|&&i| {
            mods[i]
                .get("filePath")
                .and_then(|v| v.as_str())
                .is_some_and(|p| p.eq_ignore_ascii_case(preferred_path))
        }) {
            return index;
        }
    }

    indices[0]
}

fn mod_parent(mods: &[Value], index: usize) -> Option<PathBuf> {
    let path = mods[index].get("filePath").and_then(|v| v.as_str())?;
    let parent = Path::new(path).parent()?;
    Some(fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf()))
}

fn link_target(mods_dir: &Path, filename: &str) -> Option<PathBuf> {
    let stem = Path::new(filename).file_stem()?;
    let link = mods_dir.join(stem);
    let meta = fs::symlink_metadata(&link).ok()?;
    if !is_dir_link(meta.file_type()) {
        return None;
    }
    // Canonicalize the link itself, not the raw read_link result: a
    // relative target is relative to the folder containing the link, but
    // canonicalize resolves a relative path against the process CWD, so
    // canonicalizing the raw target of a manually created relative link
    // pointed at a nonexistent (or unrelated) folder and the duplicate
    // primary fell back to discovery order instead of the copy the game
    // actually loads through the link. A broken link canonicalizes to an
    // error and yields None, leaving the preferred/discovery fallback.
    fs::canonicalize(&link).ok()
}

/// Discovery parses every mod header and walks both mod folders, so it runs on
/// the blocking pool instead of the command thread.
#[tauri::command]
pub async fn discover_mods(config: Value) -> Value {
    tokio::task::spawn_blocking(move || discover_mods_blocking(config))
        .await
        .unwrap_or_else(|_| json!([]))
}

fn discover_mods_blocking(config: Value) -> Value {
    let game_path = config
        .get("gamePath")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let steam_path = config
        .get("steamModsPath")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let game = Path::new(game_path);
    let active = read_mods_cfg(game);
    let active_index = build_active_index(&active);
    let self_dir_key = current_exe_dir_key();
    let local = scan_folder(
        &resolve_dir(game, "Mods"),
        &active_index,
        "local",
        self_dir_key.as_deref(),
    );

    let steam = if !steam_path.is_empty() && steam_path != "NONE" {
        scan_folder(
            Path::new(steam_path),
            &active_index,
            "steam",
            self_dir_key.as_deref(),
        )
    } else {
        Vec::new()
    };

    let mut preferred = std::collections::HashMap::new();
    if let Some(map) = config.get("duplicatePrimary").and_then(|v| v.as_object()) {
        for (filename, path) in map {
            if let Some(path) = path.as_str() {
                preferred.insert(filename.to_ascii_lowercase(), path.to_string());
            }
        }
    }

    let mut all = local;
    all.extend(steam);
    mark_duplicates(&mut all, &preferred, &game.join("Mods"));
    json!(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn encode_mod_header(
        header: i32,
        version: i32,
        author: &str,
        description: &str,
        deps: &str,
        refs: &str,
    ) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&header.to_le_bytes());
        if header >= 17 {
            let mut body = Vec::new();
            body.extend_from_slice(&version.to_le_bytes());
            for s in [author, description, deps, refs] {
                body.extend_from_slice(&(s.len() as i32).to_le_bytes());
                body.extend_from_slice(s.as_bytes());
            }
            out.extend_from_slice(&(body.len() as i32).to_le_bytes());
            out.extend_from_slice(&body);
        } else {
            out.extend_from_slice(&version.to_le_bytes());
            for s in [author, description, deps, refs] {
                out.extend_from_slice(&(s.len() as i32).to_le_bytes());
                out.extend_from_slice(s.as_bytes());
            }
        }
        out
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "beep-mods-test-{tag}-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_mod_header_without_needing_full_body() {
        let dir = temp_dir("header");
        let path = dir.join("Sample.mod");
        let mut bytes = encode_mod_header(
            17,
            42,
            "Beep",
            "Cyber Beep",
            "gamedata.base,Rebirth.mod,BaseLib.mod",
            "Dialogue.mod,RefMod.mod",
        );
        // Append trailing payload to ensure streaming stops after header.
        bytes.extend(std::iter::repeat_n(0xABu8, 64 * 1024));
        fs::write(&path, bytes).unwrap();

        let meta = parse_mod_file(&path).expect("header should parse");
        assert_eq!(meta["version"], 42);
        assert_eq!(meta["author"], "Beep");
        assert_eq!(meta["description"], "Cyber Beep");
        assert_eq!(meta["dependencies"], json!(["BaseLib.mod"]));
        assert_eq!(meta["references"], json!(["RefMod.mod"]));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn dep_lists_are_normalized_at_parse_time() {
        // Healthy shape stays byte-identical (also covered above).
        assert_eq!(
            split_dep_list("gamedata.base,Rebirth.mod,BaseLib.mod"),
            vec!["BaseLib.mod".to_string()]
        );
        // Space after the comma and padded entries trim to the filename.
        assert_eq!(
            split_dep_list("gamedata.base, BaseLib.mod"),
            vec!["BaseLib.mod".to_string()]
        );
        assert_eq!(
            split_dep_list("\tBaseLib.mod\t, My Mod.mod "),
            vec!["BaseLib.mod".to_string(), "My Mod.mod".to_string()]
        );
        // Padded vanilla entries are still vanilla, not phantom deps.
        assert!(split_dep_list(" gamedata.base , Dialogue.mod ").is_empty());
        assert!(split_dep_list(" Newwworld.mod ").is_empty());
        // Whitespace-only and empty entries drop out.
        assert_eq!(
            split_dep_list("BaseLib.mod, ,RefMod.mod,,"),
            vec!["BaseLib.mod".to_string(), "RefMod.mod".to_string()]
        );
        assert!(split_dep_list("").is_empty());
        // Duplicates (exact, case-variant, padded) collapse to the first
        // occurrence, preserving order.
        assert_eq!(
            split_dep_list("BaseLib.mod,baselib.mod, BaseLib.mod ,Other.mod"),
            vec!["BaseLib.mod".to_string(), "Other.mod".to_string()]
        );
    }

    #[test]
    fn rejects_invalid_or_oversized_mod_headers() {
        let dir = temp_dir("invalid");
        let old_hdr = dir.join("Old.mod");
        fs::write(&old_hdr, encode_mod_header(15, 1, "a", "b", "", "")).unwrap();
        assert!(parse_mod_file(&old_hdr).is_none());

        let corrupt = dir.join("Corrupt.mod");
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&17i32.to_le_bytes());
        bytes.extend_from_slice(&1i32.to_le_bytes());
        bytes.extend_from_slice(&0i32.to_le_bytes());
        bytes.extend_from_slice(&(i32::MAX).to_le_bytes());
        fs::write(&corrupt, bytes).unwrap();
        assert!(parse_mod_file(&corrupt).is_none());

        // A negative string length in any of the four header fields is
        // corruption: it must fail the header, not read as an empty string
        // and shift every following field (which surfaced phantom
        // dependencies with no parse error).
        for neg_at in 0..4 {
            let path = dir.join(format!("Negative{neg_at}.mod"));
            let mut bytes = Vec::new();
            bytes.extend_from_slice(&17i32.to_le_bytes());
            bytes.extend_from_slice(&0i32.to_le_bytes());
            bytes.extend_from_slice(&1i32.to_le_bytes());
            for field in 0..4 {
                if field == neg_at {
                    bytes.extend_from_slice(&(-1i32).to_le_bytes());
                } else {
                    bytes.extend_from_slice(&0i32.to_le_bytes());
                }
            }
            // Trailing well-formed strings: the old reader consumed these
            // as the shifted fields and reported a valid header.
            for s in ["Desc", "Phantom.mod", ""] {
                bytes.extend_from_slice(&(s.len() as i32).to_le_bytes());
                bytes.extend_from_slice(s.as_bytes());
            }
            fs::write(&path, bytes).unwrap();
            assert!(parse_mod_file(&path).is_none(), "field {neg_at}");
        }

        // Healthy counterpart: zero-length strings are valid and stay empty.
        let empty = dir.join("Empty.mod");
        fs::write(&empty, encode_mod_header(17, 1, "", "", "", "")).unwrap();
        let meta = parse_mod_file(&empty).expect("empty strings should parse");
        assert_eq!(meta["author"], "");
        assert_eq!(meta["dependencies"], json!([]));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_folder_matches_mods_cfg_case_insensitively() {
        let dir = temp_dir("scan");
        let mod_dir = dir.join("MyMod");
        fs::create_dir_all(&mod_dir).unwrap();
        fs::write(
            mod_dir.join("MyMod.mod"),
            encode_mod_header(16, 3, "Author", "Desc", "", ""),
        )
        .unwrap();

        let active_index = build_active_index(&["other.mod".to_string(), "mymod.mod".to_string()]);
        let found = scan_folder(&dir, &active_index, "local", None);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0]["active"], true);
        assert_eq!(found[0]["order"], 1);
        assert_eq!(found[0]["isToolPlaceholder"], false);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn detects_tool_placeholder_mods_without_false_positives() {
        let dir = temp_dir("placeholder");
        let self_dir = dir.join("RenamedManagerFolder");
        let beep_mod_dir = dir.join("BeepOverhaul");
        let patch_dir = dir.join("Unilang_ZH_Patch");
        let workshop_plus_dir = dir.join("3851327721");
        for d in [&self_dir, &beep_mod_dir, &patch_dir, &workshop_plus_dir] {
            fs::create_dir_all(d).unwrap();
        }
        let self_key = canonical_dir_key(&self_dir);

        assert!(is_tool_placeholder_mod(
            &self_dir,
            "RenamedManagerFolder",
            "CustomToolStub.mod",
            "local",
            Some(&self_key)
        ));
        assert!(is_tool_placeholder_mod(
            &workshop_plus_dir,
            "3851327721",
            "AnyName.mod",
            "steam",
            None
        ));
        assert!(is_tool_placeholder_mod(
            &dir,
            "LocalPlus",
            "BEEP Kenshi Mod Manager Plus.mod",
            "local",
            None
        ));
        // Must NEVER match normal Kenshi "Beep" mods or Unilang translation patches.
        assert!(!is_tool_placeholder_mod(
            &beep_mod_dir,
            "BeepOverhaul",
            "Cyber Beep Overhaul.mod",
            "steam",
            Some(&self_key)
        ));
        assert!(!is_tool_placeholder_mod(
            &patch_dir,
            "Unilang_ZH_Patch",
            "Unilang_ZH_Patch.mod",
            "local",
            Some(&self_key)
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pick_mod_file_prefers_folder_match_and_is_order_independent() {
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // Folder-matching main file wins over an optional variant in either
        // enumeration order, case-insensitively on stem and extension.
        for candidates in [
            names(&["AAA_Optional.mod", "MyMod.mod"]),
            names(&["MyMod.mod", "AAA_Optional.mod"]),
            names(&["aaa_optional.mod", "mymod.MOD"]),
        ] {
            let picked = pick_mod_file("MyMod", &candidates).unwrap();
            assert!(picked.eq_ignore_ascii_case("mymod.mod"), "picked {picked}");
        }
        // No folder match (numeric Steam Workshop folder): stable
        // case-insensitive name order, independent of enumeration order.
        for candidates in [
            names(&["B_Patch.mod", "a_Main.mod"]),
            names(&["a_Main.mod", "B_Patch.mod"]),
        ] {
            assert_eq!(
                pick_mod_file("3851327721", &candidates).as_deref(),
                Some("a_Main.mod")
            );
        }
        // Healthy single file and empty folder are unchanged.
        assert_eq!(
            pick_mod_file("MyMod", &names(&["Other.mod"])).as_deref(),
            Some("Other.mod")
        );
        assert_eq!(pick_mod_file("MyMod", &[]), None);
    }

    #[test]
    fn scan_folder_ignores_mod_named_directory_and_picks_folder_match() {
        let dir = temp_dir("multi-mod");
        let mod_dir = dir.join("MyMod");
        fs::create_dir_all(mod_dir.join("ZZZ.mod")).unwrap();
        fs::write(
            mod_dir.join("AAA_Optional.mod"),
            encode_mod_header(16, 1, "Optional", "Variant", "", ""),
        )
        .unwrap();
        fs::write(
            mod_dir.join("MyMod.mod"),
            encode_mod_header(16, 2, "Main", "Main mod", "", ""),
        )
        .unwrap();

        let active_index = build_active_index(&["mymod.mod".to_string()]);
        let found = scan_folder(&dir, &active_index, "local", None);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0]["filename"], "MyMod.mod");
        assert_eq!(found[0]["author"], "Main");
        assert_eq!(found[0]["active"], true);

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn duplicate_primary_follows_relative_and_absolute_links() {
        let base = temp_dir("dup-link");
        let ws111 = base.join("workshop").join("111");
        let ws222 = base.join("workshop").join("222");
        let mods_dir = base.join("game").join("Mods");
        for d in [&ws111, &ws222, &mods_dir] {
            fs::create_dir_all(d).unwrap();
        }
        let mods = vec![
            json!({"filename": "Dup.mod", "source": "steam",
                   "filePath": ws111.join("Dup.mod").to_string_lossy()}),
            json!({"filename": "Dup.mod", "source": "steam",
                   "filePath": ws222.join("Dup.mod").to_string_lossy()}),
        ];
        let link = mods_dir.join("Dup");

        // Relative link (manual ln -s / another manager): the copy the
        // game loads through the link is the primary, even though it is
        // not first in discovery order.
        std::os::unix::fs::symlink("../../workshop/222", &link).unwrap();
        assert_eq!(
            choose_primary(&[0, 1], &mods, None, &mods_dir, "Dup.mod"),
            1
        );
        fs::remove_file(&link).unwrap();

        // Healthy shape: an absolute link resolves the same as before.
        std::os::unix::fs::symlink(&ws111, &link).unwrap();
        assert_eq!(
            choose_primary(&[0, 1], &mods, None, &mods_dir, "Dup.mod"),
            0
        );
        fs::remove_file(&link).unwrap();

        // Broken link: no primary from the link, so the user's saved
        // choice (then discovery order) decides, as before.
        std::os::unix::fs::symlink("../../workshop/999", &link).unwrap();
        let preferred = ws222.join("Dup.mod").to_string_lossy().into_owned();
        assert_eq!(
            choose_primary(&[0, 1], &mods, Some(&preferred), &mods_dir, "Dup.mod"),
            1
        );
        assert_eq!(
            choose_primary(&[0, 1], &mods, None, &mods_dir, "Dup.mod"),
            0
        );

        let _ = fs::remove_dir_all(&base);
    }
}
