//! Port of the file-dialog and file-I/O handlers in main.js.
//!
//! Dialog methods are `blocking_*`, so these commands must be `async` — Tauri
//! runs async commands on a worker thread, avoiding an event-loop deadlock.

use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use tauri::command;
use tauri_plugin_dialog::DialogExt;

/// `FilePath::into_path()` returns a `Result`; dialogs return an `Option`.
/// Combine both into a single `Option<PathBuf>`.
fn dialog_path(file_path: tauri_plugin_dialog::FilePath) -> Option<PathBuf> {
    file_path.into_path().ok()
}

#[command]
pub async fn pick_folder(app: tauri::AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .blocking_pick_folder()
        .and_then(dialog_path)
        .map(|p| p.to_string_lossy().into_owned())
}

#[command]
pub async fn open_file_dialog(
    app: tauri::AppHandle,
    filters: Option<Value>,
) -> Result<Value, String> {
    let mut builder = app.dialog().file();
    if let Some(filters) = filters {
        if let Some(array) = filters.as_array() {
            for filter in array {
                let name = filter
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Files");
                let extensions: Vec<&str> = filter
                    .get("extensions")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
                    .unwrap_or_default();
                if !extensions.is_empty() {
                    let refs: Vec<&str> = extensions.clone();
                    builder = builder.add_filter(name, refs.as_slice());
                }
            }
        }
    } else {
        builder = builder.add_filter("Text Files", ["txt"].as_slice());
    }

    let path = match builder.blocking_pick_file().and_then(dialog_path) {
        Some(p) => p,
        None => return Ok(Value::Null),
    };
    // Read failures reject like fs.readFileSync in main.js, instead of handing
    // the renderer an object it reads as a cancelled dialog.
    let content = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(json!({
        "path": path.to_string_lossy(),
        "content": content,
    }))
}

#[command]
pub async fn save_file_dialog(app: tauri::AppHandle, default_name: Option<String>) -> Option<String> {
    let mut builder = app.dialog().file();
    builder = builder.add_filter("Text Files", ["txt"].as_slice());
    if let Some(name) = default_name {
        builder = builder.set_file_name(name);
    }
    builder
        .blocking_save_file()
        .and_then(dialog_path)
        .map(|p| p.to_string_lossy().into_owned())
}

#[command]
pub fn write_file(file_path: String, content: String) -> Result<(), String> {
    let path = PathBuf::from(file_path);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    fs::write(path, content).map_err(|e| e.to_string())
}

/// Grant the asset protocol access to one file. Mod preview images live
/// anywhere the user's mods are, so the renderer asks for the exact path
/// before pointing an <img> at it instead of widening the global scope.
#[command]
pub fn allow_asset_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri::Manager;
    app.asset_protocol_scope()
        .allow_file(path)
        .map_err(|e| e.to_string())
}
