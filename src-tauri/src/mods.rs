//! Port of lib/mod-parser.js and lib/mod-discovery.js.
//!
//! Kenshi .mod files are little-endian binary: an int32 header, an int32 version,
//! an optional int32 (header >= 17), then four length-prefixed UTF-8 strings
//! (author, description, dependencies, references).

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

fn skippable(s: &str) -> bool {
    matches!(
        s.to_ascii_lowercase().as_str(),
        "gamedata.base" | "rebirth.mod" | "newwworld.mod" | "dialogue.mod"
    )
}

struct Reader<'a> {
    data: &'a [u8],
    offset: usize,
}

impl<'a> Reader<'a> {
    fn i32(&mut self) -> Option<i32> {
        let bytes = self.data.get(self.offset..self.offset + 4)?;
        self.offset += 4;
        Some(i32::from_le_bytes(bytes.try_into().ok()?))
    }

    fn string(&mut self) -> Option<String> {
        let len = self.i32()?;
        if len <= 0 {
            return Some(String::new());
        }
        let start = self.offset;
        let end = start + len as usize;
        let bytes = self.data.get(start..end)?;
        self.offset = end;
        Some(String::from_utf8_lossy(bytes).into_owned())
    }
}

/// Parse the binary header of a .mod file. Returns metadata or null on failure.
fn parse_mod_file(path: &Path) -> Option<Value> {
    let data = fs::read(path).ok()?;
    if data.len() < 8 {
        return None;
    }
    let mut r = Reader {
        data: &data,
        offset: 0,
    };
    let header = r.i32()?;
    if header <= 15 {
        return None;
    }
    let version = r.i32()?;
    if header >= 17 {
        r.i32()?; // skip extra field
    }
    let author = r.string()?;
    let description = r.string()?;
    let deps_raw = r.string()?;
    let refs_raw = r.string()?;

    let split_filtered = |raw: &str| -> Vec<String> {
        raw.split(',')
            .filter(|s| !s.is_empty() && !skippable(s))
            .map(|s| s.to_string())
            .collect()
    };

    Some(json!({
        "version": version,
        "author": author,
        "description": description,
        "dependencies": split_filtered(&deps_raw),
        "references": split_filtered(&refs_raw),
    }))
}

fn read_mods_cfg(game_path: &Path) -> Vec<String> {
    let path = game_path.join("data").join("mods.cfg");
    match fs::read_to_string(path) {
        Ok(text) => text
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

fn scan_folder(folder: &Path, active: &[String], source: &str) -> Vec<Value> {
    let mut mods = Vec::new();
    let entries = match fs::read_dir(folder) {
        Ok(e) => e,
        Err(_) => return mods,
    };

    for entry in entries.flatten() {
        let ty = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if !ty.is_dir() || ty.is_symlink() {
            continue;
        }
        let dir = entry.path();
        let mod_file = match fs::read_dir(&dir) {
            Ok(files) => files.flatten().find_map(|f| {
                let name = f.file_name().to_string_lossy().into_owned();
                if name.to_ascii_lowercase().ends_with(".mod") {
                    Some(name)
                } else {
                    None
                }
            }),
            Err(_) => continue,
        };
        let mod_file = match mod_file {
            Some(f) => f,
            None => continue,
        };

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

        let dir_name = entry.file_name().to_string_lossy().into_owned();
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

        let order_index = active.iter().position(|f| f == &mod_file);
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

        mods.push(json!({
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
        }));
    }
    // read_dir order is filesystem-specific; sort so duplicate resolution and
    // tie-breaking between identically named mods are stable across runs.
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
    if let Some(&index) = indices.iter().find(|&&i| {
        mods[i].get("source").and_then(|v| v.as_str()) == Some("local")
    }) {
        return index;
    }

    // The existing Mods/<name> symlink decides, when there is one.
    if let Some(target) = link_target(mods_dir, filename) {
        if let Some(&index) = indices.iter().find(|&&i| mod_parent(mods, i).as_ref() == Some(&target))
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
                .map_or(false, |p| p.eq_ignore_ascii_case(preferred_path))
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
    if !meta.file_type().is_symlink() {
        return None;
    }
    let target = fs::read_link(&link).ok()?;
    Some(fs::canonicalize(&target).unwrap_or(target))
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
    let local = scan_folder(&resolve_dir(game, "Mods"), &active, "local");

    let steam = if !steam_path.is_empty() && steam_path != "NONE" {
        scan_folder(Path::new(steam_path), &active, "steam")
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
