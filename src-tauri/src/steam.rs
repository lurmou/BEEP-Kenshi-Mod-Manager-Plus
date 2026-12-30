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
    match fs::read_to_string(vdf) {
        Ok(text) => parse_library_folders_text(&text),
        Err(_) => Vec::new(),
    }
}

/// Which kind of block each open brace belongs to. The old
/// `libraryfolders.vdf` format stores the path directly under the numbered
/// key (`"1" "E:\\SteamLibrary"`, root key `LibraryFolders`, plus
/// `TimeNextStatsReport`/`ContentStatsID` metadata); the current format
/// nests a block per library with a `path` field and an `apps` map whose
/// numbered keys hold byte counts, not paths. Accepting every numbered
/// key/value pair would turn those app sizes into relative "libraries"
/// resolved against the process working directory, so the old form is
/// only recognised directly under the root block.
#[derive(PartialEq)]
enum VdfBlock {
    Root,
    Numeric,
    Other,
}

fn parse_library_folders_text(text: &str) -> Vec<PathBuf> {
    let tokens = tokenize_vdf(text);
    let mut libs = Vec::new();
    let mut blocks: Vec<VdfBlock> = Vec::new();
    let push_path = |libs: &mut Vec<PathBuf>, value: &str| {
        let raw = if cfg!(windows) {
            value.replace("\\\\", "\\")
        } else {
            value.replace("\\\\", "/")
        };
        libs.push(PathBuf::from(raw));
    };
    let mut i = 0;
    while i < tokens.len() {
        match &tokens[i] {
            VdfToken::Open => {
                blocks.push(VdfBlock::Other);
                i += 1;
            }
            VdfToken::Close => {
                blocks.pop();
                i += 1;
            }
            VdfToken::Value(name) => match tokens.get(i + 1) {
                // `"name" {` — nested block. Library ids are pure numbers.
                Some(VdfToken::Open) => {
                    blocks.push(
                        if blocks.is_empty() && name.eq_ignore_ascii_case("libraryfolders") {
                            VdfBlock::Root
                        } else if !name.is_empty() && name.chars().all(|c| c.is_ascii_digit()) {
                            VdfBlock::Numeric
                        } else {
                            VdfBlock::Other
                        },
                    );
                    i += 2;
                }
                // `"path" "<value>"` inside a numbered library block.
                Some(VdfToken::Value(value))
                    if name == "path" && blocks.last() == Some(&VdfBlock::Numeric) =>
                {
                    push_path(&mut libs, value);
                    i += 2;
                }
                // Any other `"key" "<value>"` pair is consumed whole:
                // stepping one token would re-read the value as the next
                // key, so the old format's numeric metadata values
                // (`"TimeNextStatsReport" "1623440523"`) would pair with
                // the following key and masquerade as a library. The old
                // format's `"1" "<path>"` entries live directly under the
                // root block.
                Some(VdfToken::Value(value)) => {
                    if !name.is_empty()
                        && name.chars().all(|c| c.is_ascii_digit())
                        && blocks.len() == 1
                        && blocks[0] == VdfBlock::Root
                        && !value.trim().is_empty()
                    {
                        push_path(&mut libs, value);
                    }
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
    // Preference passes, strongest evidence first. A leftover
    // `steamapps/common/Kenshi` folder (e.g. only `mods/` remains after the
    // game moved to another library) or a stale manifest in an earlier
    // library must not shadow a real install in a later one. The weaker
    // forms stay as fallbacks so a lone partial folder is still reported
    // exactly as before.
    let game_result = |lib: &Path| {
        let game = lib.join("steamapps/common/Kenshi");
        let workshop = lib.join(format!("steamapps/workshop/content/{}", KENSHI_APP_ID));
        json!({
            "gamePath": game.to_string_lossy(),
            "steamModsPath": if workshop.exists() { workshop.to_string_lossy().into_owned() } else { String::new() }
        })
    };
    for lib in libraries {
        if is_kenshi_folder(&lib.join("steamapps/common/Kenshi")) {
            return Some(game_result(lib));
        }
    }
    for lib in libraries {
        if lib.join("steamapps/common/Kenshi").exists() {
            return Some(game_result(lib));
        }
    }
    let manifest_result = |lib: &Path| {
        let workshop = lib.join(format!("steamapps/workshop/content/{}", KENSHI_APP_ID));
        json!({
            "gamePath": Value::Null,
            "steamModsPath": if workshop.exists() { workshop.to_string_lossy().into_owned() } else { String::new() }
        })
    };
    for lib in libraries {
        let manifest = lib.join(format!("steamapps/appmanifest_{}.acf", KENSHI_APP_ID));
        let workshop = lib.join(format!("steamapps/workshop/content/{}", KENSHI_APP_ID));
        if manifest.exists() && workshop.exists() {
            return Some(manifest_result(lib));
        }
    }
    for lib in libraries {
        let manifest = lib.join(format!("steamapps/appmanifest_{}.acf", KENSHI_APP_ID));
        if manifest.exists() {
            return Some(manifest_result(lib));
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

    fn temp_root(name: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("beep-steam-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&root);
        root
    }

    #[test]
    fn find_kenshi_prefers_real_install_over_leftover_game_folder() {
        let root = temp_root("leftover");
        // Library 1: leftover folder with only mods/ after the game moved.
        let stale_lib = root.join("lib1");
        fs::create_dir_all(stale_lib.join("steamapps/common/Kenshi/mods")).unwrap();
        // Library 2: the real install.
        let real_lib = root.join("lib2");
        let real_game = real_lib.join("steamapps/common/Kenshi");
        fs::create_dir_all(real_game.join("data")).unwrap();
        fs::write(real_game.join("kenshi_x64.exe"), "").unwrap();
        let real_ws = real_lib.join(format!("steamapps/workshop/content/{}", KENSHI_APP_ID));
        fs::create_dir_all(&real_ws).unwrap();

        let found = find_kenshi_in_libraries(&[stale_lib, real_lib]).expect("should find lib2");
        assert_eq!(
            found["gamePath"].as_str(),
            Some(real_game.to_string_lossy().as_ref())
        );
        assert_eq!(
            found["steamModsPath"].as_str(),
            Some(real_ws.to_string_lossy().as_ref())
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn find_kenshi_prefers_manifest_with_workshop_over_stale_manifest() {
        let root = temp_root("manifest-ws");
        let stale_lib = root.join("lib1");
        fs::create_dir_all(stale_lib.join("steamapps")).unwrap();
        fs::write(
            stale_lib.join(format!("steamapps/appmanifest_{}.acf", KENSHI_APP_ID)),
            "stale",
        )
        .unwrap();
        let real_lib = root.join("lib2");
        fs::create_dir_all(real_lib.join("steamapps")).unwrap();
        fs::write(
            real_lib.join(format!("steamapps/appmanifest_{}.acf", KENSHI_APP_ID)),
            "real",
        )
        .unwrap();
        let real_ws = real_lib.join(format!("steamapps/workshop/content/{}", KENSHI_APP_ID));
        fs::create_dir_all(&real_ws).unwrap();

        let found = find_kenshi_in_libraries(&[stale_lib, real_lib]).expect("should find lib2");
        assert!(found["gamePath"].is_null());
        assert_eq!(
            found["steamModsPath"].as_str(),
            Some(real_ws.to_string_lossy().as_ref())
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn find_kenshi_keeps_weaker_fallbacks_when_nothing_stronger_exists() {
        let root = temp_root("fallback");
        // Only a leftover game folder: still reported, as before.
        let stale_lib = root.join("lib1");
        let stale_game = stale_lib.join("steamapps/common/Kenshi");
        fs::create_dir_all(stale_game.join("mods")).unwrap();
        let found =
            find_kenshi_in_libraries(std::slice::from_ref(&stale_lib)).expect("fallback folder");
        assert_eq!(
            found["gamePath"].as_str(),
            Some(stale_game.to_string_lossy().as_ref())
        );
        assert_eq!(found["steamModsPath"].as_str(), Some(""));

        // Only a manifest without workshop content: still reported.
        let manifest_lib = root.join("lib2");
        fs::create_dir_all(manifest_lib.join("steamapps")).unwrap();
        fs::write(
            manifest_lib.join(format!("steamapps/appmanifest_{}.acf", KENSHI_APP_ID)),
            "only",
        )
        .unwrap();
        let found = find_kenshi_in_libraries(&[manifest_lib]).expect("fallback manifest");
        assert!(found["gamePath"].is_null());
        assert_eq!(found["steamModsPath"].as_str(), Some(""));

        // Nothing at all.
        assert!(find_kenshi_in_libraries(&[root.join("lib3")]).is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parse_library_folders_reads_old_and_new_formats() {
        // Old format: path directly under the numbered key, metadata
        // entries at the root are not libraries.
        let old = r#"
"LibraryFolders"
{
	"TimeNextStatsReport"		"1623440523"
	"ContentStatsID"		"123456789"
	"1"		"E:\\Gry\\Steam"
	"2"		"F:\\SteamLibrary"
}
"#;
        let libs = parse_library_folders_text(old);
        assert_eq!(libs.len(), 2, "old format libraries: {libs:?}");
        assert!(libs[0].ends_with("Steam"), "first library: {:?}", libs[0]);
        assert!(libs[1].ends_with("SteamLibrary"), "second library: {:?}", libs[1]);

        // Current format: numbered blocks with `path`; the `apps` map's
        // numbered keys hold byte counts and must not become libraries.
        let new = r#"
"libraryfolders"
{
	"0"
	{
		"path"		"C:\\Steam"
		"apps"
		{
			"233860"		"123456"
		}
	}
	"1"
	{
		"path"		"D:\\SteamLibrary"
	}
}
"#;
        let libs = parse_library_folders_text(new);
        assert_eq!(libs.len(), 2, "new format libraries: {libs:?}");
        assert!(libs[0].ends_with("Steam"), "first library: {:?}", libs[0]);
        assert!(libs[1].ends_with("SteamLibrary"), "second library: {:?}", libs[1]);

        // Empty old-format values and numbered pairs outside the root
        // block are not libraries.
        let stray = r#"
"LibraryFolders"
{
	"1"		""
	"other"
	{
		"2"		"G:\\NotALibrary"
	}
}
"#;
        assert!(parse_library_folders_text(stray).is_empty());
    }
}
