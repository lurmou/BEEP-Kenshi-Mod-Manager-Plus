//! Port of lib/steam-api.js: Steam Workshop detail fetches via the public Web API.
//! The HTTP(S) proxy configured in config.json is applied, mirroring lib/network.js.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;
use tauri::command;

/// Configured proxy ("http://host:port"), served from the in-memory config.
fn read_proxy(app: &tauri::AppHandle) -> Option<String> {
    crate::state::proxy_url(app)
}

fn build_client(app: &tauri::AppHandle) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("BEEP-Kenshi-Mod-Manager-Plus/1.4");
    if let Some(proxy) = read_proxy(app) {
        let url = reqwest::Proxy::all(&proxy).map_err(|e| e.to_string())?;
        builder = builder.proxy(url);
    }
    builder.build().map_err(|e| e.to_string())
}

/// Port of network.js testProxy: GET api.github.com through the given proxy.
#[command]
pub async fn test_proxy(proxy: String) -> Value {
    let proxy = proxy.trim().to_string();
    if proxy.is_empty() {
        return json!({ "ok": false, "error": "No proxy configured" });
    }
    let builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("BEEP-Kenshi-Mod-Manager-Plus/1.4");
    let client = match reqwest::Proxy::all(&proxy) {
        Ok(p) => builder.proxy(p),
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    let client = match client.build() {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    match client.get("https://api.github.com").send().await {
        Ok(resp) => json!({ "ok": true, "status": resp.status().as_u16() }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

/// Port of steam-api.js fetchWorkshopDetails. Returns id -> { title, description, tags }.
#[command]
pub async fn fetch_workshop_details(
    app: tauri::AppHandle,
    workshop_ids: Vec<String>,
) -> Value {
    if workshop_ids.is_empty() {
        return json!({});
    }

    let client = match build_client(&app) {
        Ok(c) => c,
        Err(_) => return json!({}),
    };

    // Form body: itemcount=N&publishedfileids[0]=ID...
    let mut form = String::from(format!("itemcount={}", workshop_ids.len()));
    for (i, id) in workshop_ids.iter().enumerate() {
        form.push_str(&format!("&publishedfileids[{}]={}", i, id));
    }

    let response = client
        .post("https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form)
        .send()
        .await;

    let json: Value = match response {
        Ok(resp) => match resp.json().await {
            Ok(j) => j,
            Err(_) => return json!({}),
        },
        Err(_) => return json!({}),
    };

    let mut result = HashMap::new();
    if let Some(items) = json
        .pointer("/response/publishedfiledetails")
        .and_then(|v| v.as_array())
    {
        for item in items {
            if item.get("result").and_then(|v| v.as_i64()) != Some(1) {
                continue;
            }
            let tags: Vec<String> = item
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|t| t.get("tag").and_then(|v| v.as_str()))
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string())
                        .collect()
                })
                .unwrap_or_default();
            if let Some(id) = item.get("publishedfileid").and_then(|v| v.as_str()) {
                let time_updated = item
                    .get("time_updated")
                    .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
                    .unwrap_or(0);
                result.insert(
                    id.to_string(),
                    json!({
                        "title": item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                        "description": item.get("description").and_then(|v| v.as_str()).unwrap_or(""),
                        "tags": tags,
                        "timeUpdated": time_updated,
                        "fileSize": item.get("file_size").and_then(|v| v.as_i64()).unwrap_or(0),
                    }),
                );
            }
        }
    }
    Value::Object(result.into_iter().collect())
}
