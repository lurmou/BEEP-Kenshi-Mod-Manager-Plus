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

/// The panel only ever shows web pages (Steam guide / Workshop / mod page).
/// `Url::parse` alone also accepts `file:`, `data:`, `javascript:` and other
/// schemes, which would render local files or attacker-shaped HTML inside
/// the app chrome; embedded credentials are rejected for the same reason
/// `open_external` rejects them. Returns the normalized URL to load.
fn validate_panel_url(url: &str) -> Result<tauri::Url, String> {
    let parsed = tauri::Url::parse(url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("unsupported panel url scheme: {}", parsed.scheme()));
    }
    if parsed.host_str().is_none_or(|h| h.is_empty()) {
        return Err("panel url has no host".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("panel url must not embed credentials".to_string());
    }
    Ok(parsed)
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
    let target = validate_panel_url(&url).map_err(|e| {
        log::warn!("embedded panel: rejected url {url}: {e}");
        e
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

#[cfg(test)]
mod tests {
    use super::validate_panel_url;

    #[test]
    fn accepts_healthy_web_pages() {
        for url in [
            "https://steamcommunity.com/sharedfiles/filedetails/?id=1850250979",
            "https://steamcommunity.com/app/233860/workshop/",
            "https://www.nexusmods.com/kenshi/search/?gsearch=Foo",
            "http://example.com/page",
        ] {
            assert!(validate_panel_url(url).is_ok(), "{url}");
        }
    }

    #[test]
    fn rejects_non_web_schemes() {
        for url in [
            "file:///C:/Users/x/secret.txt",
            "data:text/html,<h1>fake login</h1>",
            "javascript:alert(1)",
            "blob:https://example.com/id",
            "steam://openurl/https://example.com",
            "about:blank",
            "chrome://settings",
        ] {
            assert!(validate_panel_url(url).is_err(), "{url}");
        }
    }

    #[test]
    fn rejects_embedded_credentials_and_unparseable() {
        assert!(validate_panel_url("https://user:pass@steamcommunity.com/").is_err());
        assert!(validate_panel_url("https://user@steamcommunity.com/").is_err());
        assert!(validate_panel_url("not a url").is_err());
    }

    #[test]
    fn returns_normalized_url() {
        let parsed = validate_panel_url("HTTPS://SteamCommunity.COM/app/233860").unwrap();
        assert_eq!(parsed.as_str(), "https://steamcommunity.com/app/233860");
    }
}
