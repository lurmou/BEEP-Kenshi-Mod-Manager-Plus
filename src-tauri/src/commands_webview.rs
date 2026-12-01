//! Embedded browser panel for the Guide / Workshop / Mod Page tabs.
//!
//! Tauri has no Electron-style `<webview>` element. This hosts a native child
//! webview (WebView2 on Windows) positioned over the panel area, using the
//! multiwebview API, which requires the `unstable` Cargo feature.
//!
//! The renderer keeps a placeholder element for layout and calls these
//! commands to place / show / hide the native view.

use std::sync::Mutex;

use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Rect, WebviewUrl};

/// Single reusable panel: switching tabs navigates this view instead of
/// creating a new webview each time.
const PANEL_LABEL: &str = "steam-panel";

/// Creation is not idempotent: a second `add_child` with the same label fails
/// while the first one is still being registered. The renderer can fire two
/// navigations back to back (tab switch + mod selection), so create-or-navigate
/// runs under a lock and re-checks for the panel once it owns it.
static PANEL_LOCK: Mutex<()> = Mutex::new(());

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
    let target = tauri::Url::parse(&url).map_err(|e| {
        log::warn!("embedded panel: invalid url {url}: {e}");
        e.to_string()
    })?;
    let bounds = logical_rect(x, y, width, height);

    let _guard = PANEL_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

    if let Some(view) = panel(&app) {
        return navigate(&view, target, bounds, &url);
    }

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    // WebviewWindow -> &Webview -> Window: add_child lives on Window.
    let native: &tauri::Webview = window.as_ref();
    let created = native.window().add_child(
        WebviewBuilder::new(PANEL_LABEL, WebviewUrl::External(target.clone())),
        LogicalPosition::new(x, y),
        LogicalSize::new(width, height),
    );
    if let Err(error) = created {
        // A concurrent call may have won the race and registered the panel
        // between our lookup and add_child; reuse it instead of failing.
        if let Some(view) = panel(&app) {
            log::info!("embedded panel: reused after create conflict ({error})");
            return navigate(&view, target, bounds, &url);
        }
        log::warn!("embedded panel: create failed for {url}: {error}");
        return Err(error.to_string());
    }
    log::info!("embedded panel: created for {url}");
    Ok(())
}

fn navigate(
    view: &tauri::Webview,
    target: tauri::Url,
    bounds: Rect,
    url: &str,
) -> Result<(), String> {
    if let Err(error) = view.navigate(target) {
        log::warn!("embedded panel: navigate to {url} failed: {error}");
        return Err(error.to_string());
    }
    if let Err(error) = view.set_bounds(bounds) {
        log::warn!("embedded panel: set_bounds failed: {error}");
        return Err(error.to_string());
    }
    if let Err(error) = view.show() {
        log::warn!("embedded panel: show failed: {error}");
        return Err(error.to_string());
    }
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
