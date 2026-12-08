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

#[cfg(not(windows))]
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
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = Command::new("reg")
        .args(["query", key, "/v", value])
        .creation_flags(CREATE_NO_WINDOW)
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

enum VdfToken {
    Value(String),
    Open,
    Close,
}

/// Split VDF text into quoted values and braces. Steam writes block braces on
/// their own lines, so line-oriented matching misses every nested block.
fn tokenize_vdf(text: &str) -> Vec<VdfToken> {
    let bytes = text.as_bytes();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => {
                i += 1;
                let start = i;
                while i < bytes.len() && bytes[i] != b'"' {
                    i += 1;
                }
                tokens.push(VdfToken::Value(text[start..i].to_string()));
                i += 1;
            }
            b'{' => {
                tokens.push(VdfToken::Open);
                i += 1;
            }
            b'}' => {
                tokens.push(VdfToken::Close);
                i += 1;
            }
            b'/' if bytes.get(i + 1) == Some(&b'/') => {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
            }
            _ => i += 1,
        }
    }
    tokens
}

fn parse_library_folders(vdf: &Path) -> Vec<PathBuf> {
    let text = match fs::read_to_string(vdf) {
        Ok(t) => t,
        Err(_) => return Vec::new(),
    };
    let tokens = tokenize_vdf(&text);
    let mut libs = Vec::new();
    // Parallel to the open-block stack: true for the numbered "0"/"1"/... blocks.
    let mut numeric_block: Vec<bool> = Vec::new();
    let mut i = 0;
    while i < tokens.len() {
        match &tokens[i] {
            VdfToken::Open => {
                numeric_block.push(false);
                i += 1;
            }
            VdfToken::Close => {
                numeric_block.pop();
                i += 1;
            }
            VdfToken::Value(name) => match tokens.get(i + 1) {
                // `"name" {` — nested block. Library ids are pure numbers.
                Some(VdfToken::Open) => {
                    numeric_block
                        .push(!name.is_empty() && name.chars().all(|c| c.is_ascii_digit()));
                    i += 2;
                }
                // `"path" "<value>"` inside a numbered library block.
                Some(VdfToken::Value(value))
                    if name == "path" && numeric_block.last() == Some(&true) =>
                {
                    let raw = if cfg!(windows) {
                        value.replace("\\\\", "\\")
                    } else {
                        value.replace("\\\\", "/")
                    };
                    libs.push(PathBuf::from(raw));
                    i += 2;
                }
                _ => i += 1,
            },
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

    if let Some(found) = find_kenshi_in_libraries(&libraries) {
        return Some(found);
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

fn find_kenshi_in_libraries(libraries: &[PathBuf]) -> Option<Value> {
    for lib in libraries {
        let game = lib.join("steamapps/common/Kenshi");
        let workshop = lib.join(format!("steamapps/workshop/content/{}", KENSHI_APP_ID));
        if game.exists() {
            return Some(json!({
                "gamePath": game.to_string_lossy(),
                "steamModsPath": if workshop.exists() { workshop.to_string_lossy().into_owned() } else { String::new() }
            }));
        }
    }
    for lib in libraries {
        let manifest = lib.join(format!("steamapps/appmanifest_{}.acf", KENSHI_APP_ID));
        let workshop = lib.join(format!("steamapps/workshop/content/{}", KENSHI_APP_ID));
        if manifest.exists() {
            return Some(json!({
                "gamePath": Value::Null,
                "steamModsPath": if workshop.exists() { workshop.to_string_lossy().into_owned() } else { String::new() }
            }));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn find_kenshi_prefers_real_install_over_stale_manifest() {
        let root = std::env::temp_dir().join(format!("beep-steam-lib-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let stale_lib = root.join("lib1");
        let real_lib = root.join("lib2");
        fs::create_dir_all(stale_lib.join("steamapps")).unwrap();
        fs::write(
            stale_lib.join(format!("steamapps/appmanifest_{}.acf", KENSHI_APP_ID)),
            "stale",
        )
        .unwrap();
        let real_game = real_lib.join("steamapps/common/Kenshi");
        let real_ws = real_lib.join(format!("steamapps/workshop/content/{}", KENSHI_APP_ID));
        fs::create_dir_all(&real_game).unwrap();
        fs::create_dir_all(&real_ws).unwrap();

        let found = find_kenshi_in_libraries(&[stale_lib, real_lib]).expect("should find lib2");
        assert_eq!(found["gamePath"].as_str(), Some(real_game.to_string_lossy().as_ref()));
        assert_eq!(found["steamModsPath"].as_str(), Some(real_ws.to_string_lossy().as_ref()));

        let _ = fs::remove_dir_all(&root);
    }
}
