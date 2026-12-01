//! Tauri commands for BEEP Kenshi Mod Manager Plus.
//!
//! Migrated from main.js IPC handlers. Keep the signatures aligned with what
//! renderer/tauri-adapter.js expects — the renderer itself stays unchanged.

use crate::state;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

#[tauri::command]
pub fn platform() -> &'static str {
    std::env::consts::OS
}

#[tauri::command]
pub fn get_config(app: tauri::AppHandle) -> Value {
    state::read_config(&app)
}

#[tauri::command]
pub fn save_config(app: tauri::AppHandle, config: Value) -> Result<(), String> {
    let path = state::config_path(&app);
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())?;
    state::set_config(&app, config);
    Ok(())
}

/// Portable data folder: next to the executable, matching Electron's
/// `app.isPackaged ? path.dirname(app.getPath('exe')) : __dirname`.
fn portable_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            return parent.to_path_buf();
        }
    }
    state::user_data_dir(app)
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

#[tauri::command]
pub fn save_pack(app: tauri::AppHandle, pack: Value) -> Result<(), String> {
    let dir = portable_dir(&app).join("modpacks");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = pack
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("unnamed")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect::<String>();
    let text = serde_json::to_string_pretty(&pack).map_err(|e| e.to_string())?;
    fs::write(dir.join(format!("{}.json", name)), text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_pack(app: tauri::AppHandle, pack_name: String) -> Result<(), String> {
    let safe = pack_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect::<String>();
    let path = portable_dir(&app).join("modpacks").join(format!("{}.json", safe));
    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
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
/// a one-generation backup, matching what the Electron build produced.
#[tauri::command]
pub fn save_load_order(game_path: String, active_mod_filenames: Vec<String>) -> Value {
    let data_dir = PathBuf::from(&game_path).join("data");
    if !data_dir.exists() {
        return json!({
            "success": false,
            "error": format!("Kenshi data directory not found: {}", data_dir.to_string_lossy())
        });
    }

    let cfg = data_dir.join("mods.cfg");
    let backup = data_dir.join("mods.cfg.backup");
    if cfg.exists() {
        if let Err(e) = fs::copy(&cfg, &backup) {
            return json!({ "success": false, "error": e.to_string() });
        }
    }

    let content = active_mod_filenames.join("\r\n");
    match fs::write(&cfg, content) {
        Ok(_) => json!({ "success": true }),
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}
