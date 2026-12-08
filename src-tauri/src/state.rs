//! Shared application state.
//!
//! The user's config is loaded once at startup and kept in memory so commands
//! and background fetchers (updater, Steam API) do not re-read the file on every
//! call and always observe the same values — notably the proxy.

use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::RwLock;
use tauri::Manager;

static UNSAVED_CHANGES: AtomicBool = AtomicBool::new(false);
static ALLOW_CLOSE: AtomicBool = AtomicBool::new(false);

pub fn set_unsaved_changes(dirty: bool) {
    UNSAVED_CHANGES.store(dirty, Ordering::SeqCst);
}

pub fn has_unsaved_changes() -> bool {
    UNSAVED_CHANGES.load(Ordering::SeqCst)
}

pub fn allow_close_once() {
    ALLOW_CLOSE.store(true, Ordering::SeqCst);
    UNSAVED_CHANGES.store(false, Ordering::SeqCst);
}

pub fn is_close_allowed() -> bool {
    ALLOW_CLOSE.load(Ordering::SeqCst)
}

pub struct AppState {
    config: RwLock<Value>,
}

/// Directory that holds config.json. Mirrors Electron's app.getPath('userData'):
/// %APPDATA%/BEEP Kenshi Mod Manager Plus on Windows.
pub fn user_data_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("failed to resolve app data directory")
}

pub fn config_path(app: &tauri::AppHandle) -> PathBuf {
    user_data_dir(app).join("config.json")
}

/// Older builds (Electron) stored config.json under %APPDATA%\<app name>;
/// Tauri uses the bundle identifier. Import the old file once so upgrading
/// users keep categories, notes and paths instead of starting at the setup
/// screen.
fn migrate_legacy_config(app: &tauri::AppHandle) {
    let target = config_path(app);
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

/// Configs written before category data existed (config-store.js:15-19).
fn apply_defaults(config: &mut Value) {
    if let Some(obj) = config.as_object_mut() {
        obj.entry("categories").or_insert_with(|| json!([]));
        obj.entry("modCategories").or_insert_with(|| json!({}));
        obj.entry("modOrders").or_insert_with(|| json!({}));
    }
}

/// Load the config once; called from `setup` before the window is created.
pub fn init(app: &tauri::AppHandle) {
    migrate_legacy_config(app);
    let mut config: Value = match fs::read_to_string(config_path(app)) {
        Ok(text) => match serde_json::from_str(&text) {
            Ok(value) => value,
            Err(error) => {
                log::warn!("config.json is not valid JSON: {error}");
                Value::Null
            }
        },
        Err(error) => {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!("failed to read config.json: {error}");
            }
            Value::Null
        }
    };
    apply_defaults(&mut config);
    app.manage(AppState {
        config: RwLock::new(config),
    });
}

pub fn read_config(app: &tauri::AppHandle) -> Value {
    app.state::<AppState>()
        .config
        .read()
        .map(|value| value.clone())
        .unwrap_or(Value::Null)
}

pub fn set_config(app: &tauri::AppHandle, config: Value) {
    if let Ok(mut slot) = app.state::<AppState>().config.write() {
        *slot = config;
    }
}

/// Configured HTTP proxy ("http://host:port"), if any.
pub fn proxy_url(app: &tauri::AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    let config = state.config.read().ok()?;
    let proxy = config.get("proxyUrl")?.as_str()?.trim().to_string();
    if proxy.is_empty() {
        None
    } else {
        Some(proxy)
    }
}
