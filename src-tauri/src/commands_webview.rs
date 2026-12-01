//! Embedded browser panel for the Guide / Workshop tabs.
//!
//! Tauri has no Electron-style `<webview>` element. This hosts a native child
//! webview (WebView2 on Windows) positioned over the panel area, using the
//! multiwebview API, which requires the `unstable` Cargo feature.
//!
//! The renderer keeps a placeholder element for layout and calls these
//! commands to place / show / hide the native view.

use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Rect, WebviewUrl};

/// Single reusable panel: switching tabs navigates this view instead of
/// creating a new webview each time.
const PANEL_LABEL: &str = "steam-panel";

fn logical_rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
    Rect {
        position: LogicalPosition::new(x, y).into(),
        size: LogicalSize::new(width, height).into(),
    }
}

fn panel(app: &AppHandle) -> Option<tauri::Webview> {
    app.get_webview(PANEL_LABEL)
}

/// Create the panel (first call) or navigate the existing one, then place and
/// show it. Async on purpose: creating a webview on Windows deadlocks when done
/// from a synchronous command (see wry#583).
#[tauri::command]
pub async fn open_embedded_panel(
    app: AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let target = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    let bounds = logical_rect(x, y, width, height);

    if let Some(view) = panel(&app) {
        view.navigate(target).map_err(|e| e.to_string())?;
        view.set_bounds(bounds).map_err(|e| e.to_string())?;
        view.show().map_err(|e| e.to_string())?;
        return Ok(());
    }

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    // WebviewWindow -> &Webview -> Window: add_child lives on Window.
    let native: &tauri::Webview = window.as_ref();
    native
        .window()
        .add_child(
            WebviewBuilder::new(PANEL_LABEL, WebviewUrl::External(target)),
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn set_embedded_bounds(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if let Some(view) = panel(&app) {
        view.set_bounds(logical_rect(x, y, width, height))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn show_embedded_panel(app: AppHandle) -> Result<(), String> {
    if let Some(view) = panel(&app) {
        view.show().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn hide_embedded_panel(app: AppHandle) -> Result<(), String> {
    if let Some(view) = panel(&app) {
        view.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn close_embedded_panel(app: AppHandle) -> Result<(), String> {
    if let Some(view) = panel(&app) {
        view.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}
