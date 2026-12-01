//! Port of the shell-style handlers in main.js: opening URLs, revealing files,
//! and opening the game's local Mods folder.

use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use tauri::command;

#[command]
pub fn open_external(url: String) -> Result<(), String> {
    tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| e.to_string())
}

#[command]
pub fn show_in_folder(file_path: String) -> Result<(), String> {
    tauri_plugin_opener::reveal_item_in_dir(&file_path).map_err(|e| e.to_string())
}

/// Resolve the game's Mods folder case-insensitively (main.js:292-309).
#[command]
pub fn open_mods_folder(game_path: String) -> Value {
    let game = Path::new(&game_path);
    let mut mods_dir = game.join("Mods");
    if !mods_dir.exists() {
        if let Ok(entries) = fs::read_dir(game) {
            if let Some(entry) = entries.flatten().find(|e| {
                e.file_type().map(|t| t.is_dir()).unwrap_or(false)
                    && e.file_name().to_string_lossy().to_ascii_lowercase() == "mods"
            }) {
                mods_dir = entry.path();
            }
        }
    }
    if !mods_dir.exists() {
        return json!({
            "success": false,
            "error": format!("Mods folder not found in {}", game_path)
        });
    }
    match tauri_plugin_opener::open_path(&mods_dir, None::<&str>) {
        Ok(_) => json!({ "success": true }),
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}
