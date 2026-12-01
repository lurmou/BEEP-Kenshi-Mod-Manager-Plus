//! Tauri commands for BEEP Kenshi Mod Manager Plus.
//!
//! Migrated from main.js IPC handlers. Keep the signatures aligned with what
//! renderer/tauri-adapter.js expects — the renderer itself stays unchanged.

use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use tauri::Manager;

/// Directory that holds config.json. Mirrors Electron's app.getPath('userData'):
/// %APPDATA%/BEEP Kenshi Mod Manager Plus on Windows.
fn user_data_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("failed to resolve app data directory")
}

#[tauri::command]
pub fn platform() -> &'static str {
    std::env::consts::OS
}

/// Older builds (Electron) stored config.json under %APPDATA%\<app name>;
/// Tauri uses the bundle identifier. Import the old file once so upgrading
/// users keep categories, notes and paths instead of starting at the setup
/// screen.
fn migrate_legacy_config(app: &tauri::AppHandle) {
    let target = user_data_dir(app).join("config.json");
    if target.exists() {
        return;
    }
    let Some(app_data) = user_data_dir(app).parent().map(|p| p.to_path_buf()) else {
        return;
    };
    // Current Electron userData, then the product-name layout, then the
    // original BEEP release that Plus itself migrated from.
    for legacy in [
        "beep-kenshi-mod-manager-plus",
        "BEEP Kenshi Mod Manager Plus",
        "BEEP Kenshi Mod Manager",
    ] {
        let source = app_data.join(legacy).join("config.json");
        if source.is_file() {
            if let Some(dir) = target.parent() {
                let _ = fs::create_dir_all(dir);
            }
            let _ = fs::copy(&source, &target);
            return;
        }
    }
}

#[tauri::command]
pub fn get_config(app: tauri::AppHandle) -> Value {
    migrate_legacy_config(&app);
    let path = user_data_dir(&app).join("config.json");
    let mut config: Value = match fs::read_to_string(&path) {
        Ok(text) => match serde_json::from_str(&text) {
            Ok(value) => value,
            Err(_) => return Value::Null,
        },
        Err(_) => return Value::Null,
    };

    // Migrate configs written before category data existed (config-store.js:15-19).
    if let Some(obj) = config.as_object_mut() {
        obj.entry("categories").or_insert_with(|| json!([]));
        obj.entry("modCategories").or_insert_with(|| json!({}));
        obj.entry("modOrders").or_insert_with(|| json!({}));
    }
    config
}

#[tauri::command]
pub fn save_config(app: tauri::AppHandle, config: Value) -> Result<(), String> {
    let dir = user_data_dir(&app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    fs::write(dir.join("config.json"), text).map_err(|e| e.to_string())
}

/// Portable data folder: next to the executable, matching Electron's
/// `app.isPackaged ? path.dirname(app.getPath('exe')) : __dirname`.
fn portable_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            return parent.to_path_buf();
        }
    }
    user_data_dir(app)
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
