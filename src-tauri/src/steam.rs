//! Port of lib/steam-detect.js — auto-detect Kenshi game and workshop paths.
//!
//! Windows registry is queried through `reg query` (same as the Node version),
//! so no extra crate is needed. VDF parsing is a small regex-free scanner that
//! matches the JS implementation's numbered-library-block approach.

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::command;

const KENSHI_APP_ID: &str = "233860";

fn home_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

fn is_kenshi_folder(path: &Path) -> bool {
    path.join("data").exists()
        && ["kenshi_x64.exe", "kenshi_GOG_x64.exe", "kenshi.exe"]
            .iter()
            .any(|exe| path.join(exe).exists())
}

#[cfg(windows)]
fn reg_query(key: &str, value: &str) -> Option<String> {
    let output = Command::new("reg")
        .args(["query", key, "/v", value])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 3 && parts[0] == value && parts[1] == "REG_SZ" {
            return Some(parts[2..].join(" "));
        }
    }
    None
}

#[cfg(not(windows))]
fn reg_query(_key: &str, _value: &str) -> Option<String> {
    None
}

fn parse_library_folders(vdf: &Path) -> Vec<PathBuf> {
    let text = match fs::read_to_string(vdf) {
        Ok(t) => t,
        Err(_) => return Vec::new(),
    };
    let mut libs = Vec::new();
    // VDF is nested quotes: find every "path" "<value>" pair inside numbered blocks.
    // A simple line scanner is enough for libraryfolders.vdf layout.
    let mut in_block = false;
    let mut depth = 0i32;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.ends_with('{') && trimmed.starts_with('"') {
            // numbered block like "0" {  — only top-level library blocks
            if depth == 0 {
                in_block = true;
            }
            depth += 1;
            continue;
        }
        if trimmed == "}" {
            depth -= 1;
            if depth == 0 {
                in_block = false;
            }
            continue;
        }
        if in_block && depth == 1 && trimmed.starts_with("\"path\"") {
            // find the opening quote of the value (after `"path"` itself)
            if let Some(rel) = trimmed[6..].find('"') {
                let start = 6 + rel;
                if let Some(end) = trimmed[start + 1..].find('"') {
                    let raw = &trimmed[start + 1..start + 1 + end];
                    let path = raw.replace("\\\\", "\\");
                    libs.push(PathBuf::from(path));
                }
            }
        }
    }
    libs
}

fn detect_gog() -> Option<Value> {
    #[cfg(windows)]
    {
        if let Some(path) = reg_query(
            "HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\1193046833",
            "path",
        ) {
            let p = PathBuf::from(&path);
            if is_kenshi_folder(&p) {
                return Some(json!({ "gamePath": path, "steamModsPath": "" }));
            }
        }
        let common = [
            "GOG Games\\Kenshi",
            "GOG\\Kenshi",
            "Games\\Kenshi",
            "Program Files\\Kenshi",
            "Program Files (x86)\\Kenshi",
            "Program Files (x86)\\GOG Galaxy\\Games\\Kenshi",
            "Program Files\\GOG Galaxy\\Games\\Kenshi",
        ];
        for drive in b'C'..=b'Z' {
            let root = PathBuf::from(format!("{}:\\", drive as char));
            if !root.exists() {
                continue;
            }
            for rel in common {
                let p = root.join(rel);
                if is_kenshi_folder(&p) {
                    return Some(json!({
                        "gamePath": p.to_string_lossy(),
                        "steamModsPath": ""
                    }));
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        let home = home_dir();
        let candidates = [
            home.join("GOG Games/Kenshi"),
            home.join("Games/Kenshi"),
            home.join("games/Kenshi"),
            home.join(".local/share/GOG/Kenshi"),
            PathBuf::from("/opt/GOG Games/Kenshi"),
            PathBuf::from("/opt/games/Kenshi"),
        ];
        for p in candidates {
            if is_kenshi_folder(&p) {
                return Some(json!({
                    "gamePath": p.to_string_lossy(),
                    "steamModsPath": ""
                }));
            }
        }
        if let Ok(entries) = fs::read_dir(home.join("Games")) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if name.contains("kenshi") && is_kenshi_folder(&entry.path()) {
                    return Some(json!({
                        "gamePath": entry.path().to_string_lossy(),
                        "steamModsPath": ""
                    }));
                }
            }
        }
    }
    None
}

#[command]
pub fn detect_steam() -> Option<Value> {
    #[cfg(windows)]
    let mut steam_path = reg_query(
        "HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam",
        "InstallPath",
    )
    .map(PathBuf::from);
    #[cfg(not(windows))]
    let mut steam_path: Option<PathBuf> = None;

    #[cfg(not(windows))]
    {
        let home = home_dir();
        for p in [
            home.join(".steam/steam"),
            home.join(".local/share/Steam"),
            home.join(".var/app/com.valvesoftware.Steam/.steam/steam"),
            home.join("snap/steam/common/.steam/steam"),
        ] {
            if p.join("steamapps").exists() {
                steam_path = Some(p);
                break;
            }
        }
    }

    if !steam_path.as_ref().map(|p| p.exists()).unwrap_or(false) {
        #[cfg(windows)]
        {
            let default = PathBuf::from("C:\\Program Files (x86)\\Steam");
            if default.exists() {
                steam_path = Some(default);
            }
        }
        if steam_path.is_none() {
            return detect_gog();
        }
    }

    let steam = steam_path.unwrap();
    let mut libraries = parse_library_folders(&steam.join("steamapps/libraryfolders.vdf"));
    if !libraries.iter().any(|p| p == &steam) {
        libraries.insert(0, steam.clone());
    }

    for lib in libraries {
        let manifest = lib.join(format!("steamapps/appmanifest_{}.acf", KENSHI_APP_ID));
        let game = lib.join("steamapps/common/Kenshi");
        let workshop = lib.join(format!("steamapps/workshop/content/{}", KENSHI_APP_ID));
        if manifest.exists() || game.exists() {
            return Some(json!({
                "gamePath": if game.exists() { Some(game.to_string_lossy()) } else { None },
                "steamModsPath": if workshop.exists() { workshop.to_string_lossy().into_owned() } else { String::new() }
            }));
        }
    }

    let default_game = steam.join("steamapps/common/Kenshi");
    let default_workshop = steam.join(format!("steamapps/workshop/content/{}", KENSHI_APP_ID));
    if default_game.exists() {
        return Some(json!({
            "gamePath": default_game.to_string_lossy(),
            "steamModsPath": if default_workshop.exists() { default_workshop.to_string_lossy().into_owned() } else { String::new() }
        }));
    }

    detect_gog()
}
