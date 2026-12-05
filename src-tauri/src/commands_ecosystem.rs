//! LurmouSuite local ecosystem discovery & `mod.translate.v1` client.
//!
//! Discovers local translation providers (e.g. Unilang or any third-party tool)
//! via `%LOCALAPPDATA%\LurmouSuite\apps\*.json`, verifies liveness via
//! `GET /api/health`, silently launches `headlessLaunch` when offline, and
//! bridges the 5 `mod.translate.v1` endpoints to the renderer.

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{Emitter, command};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const DETACHED_PROCESS: u32 = 0x0000_0008;

const CAPABILITY_TRANSLATE_V1: &str = "mod.translate.v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadlessLaunch {
    pub exe: String,
    #[serde(default)]
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiLaunch {
    pub exe: Option<String>,
    pub url_template: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppCard {
    #[serde(default)]
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub games: Vec<String>,
    pub runtime_file: Option<String>,
    pub endpoint: Option<String>,
    pub headless_launch: Option<HeadlessLaunch>,
    pub ui_launch: Option<UiLaunch>,
}

#[derive(Debug, Clone, Deserialize)]
struct RuntimeInfo {
    port: u16,
    token: String,
}

#[derive(Debug, Clone)]
struct ResolvedEndpoint {
    base_url: String,
    port: u16,
    token: String,
}

fn ecosystem_apps_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|p| p.join("LurmouSuite").join("apps"))
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share"))
            })
            .map(|p| p.join("LurmouSuite").join("apps"))
    }
}

fn load_app_cards_from(dir: &Path) -> Vec<AppCard> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut cards = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(card) = serde_json::from_str::<AppCard>(&text) else {
            continue;
        };
        if card.schema_version >= 1
            && card
                .capabilities
                .iter()
                .any(|c| c == CAPABILITY_TRANSLATE_V1)
            && card.games.iter().any(|g| g.eq_ignore_ascii_case("kenshi"))
        {
            cards.push(card);
        }
    }
    cards.sort_by(|a, b| a.id.cmp(&b.id));
    cards
}

fn load_app_cards() -> Vec<AppCard> {
    ecosystem_apps_dir()
        .map(|d| load_app_cards_from(&d))
        .unwrap_or_default()
}

fn find_card(provider_id: &str) -> Option<AppCard> {
    load_app_cards()
        .into_iter()
        .find(|c| c.id.eq_ignore_ascii_case(provider_id))
}

fn resolve_runtime(card: &AppCard) -> Option<ResolvedEndpoint> {
    if let Some(rt_path) = &card.runtime_file {
        if let Ok(text) = fs::read_to_string(rt_path) {
            if let Ok(rt) = serde_json::from_str::<RuntimeInfo>(&text) {
                return Some(ResolvedEndpoint {
                    base_url: format!("http://127.0.0.1:{}", rt.port),
                    port: rt.port,
                    token: rt.token,
                });
            }
        }
    }
    if let Some(ep) = &card.endpoint {
        let trimmed = ep.trim_end_matches('/').to_string();
        return Some(ResolvedEndpoint {
            base_url: trimmed,
            port: 0,
            token: String::new(),
        });
    }
    None
}

fn local_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| e.to_string())
}

async fn check_health(ep: &ResolvedEndpoint) -> Option<String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(600))
        .build()
        .ok()?;
    let resp = client
        .get(format!("{}/api/health", ep.base_url))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    if body.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Some(
            body.get("version")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        )
    } else {
        None
    }
}

async fn ensure_endpoint(card: &AppCard) -> Result<ResolvedEndpoint, String> {
    if let Some(ep) = resolve_runtime(card) {
        if check_health(&ep).await.is_some() {
            return Ok(ep);
        }
    }

    let Some(launch) = &card.headless_launch else {
        return Err(format!("{} 服务未启动，且未配置后台启动命令", card.name));
    };
    let exe = Path::new(&launch.exe);
    if !exe.exists() {
        return Err(format!("找不到 {} 可执行文件：{}", card.name, launch.exe));
    }

    let mut cmd = std::process::Command::new(exe);
    cmd.args(&launch.args);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS);
    }
    cmd.spawn()
        .map_err(|e| format!("启动 {} 后台服务失败：{e}", card.name))?;

    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        if let Some(ep) = resolve_runtime(card) {
            if check_health(&ep).await.is_some() {
                return Ok(ep);
            }
        }
    }

    Err(format!("等待 {} 后台服务就绪超时", card.name))
}

#[command]
pub async fn discover_translate_providers() -> Value {
    let cards = load_app_cards();
    let mut providers = Vec::with_capacity(cards.len());
    for card in cards {
        let ep = resolve_runtime(&card);
        let (online, live_version, port) = match &ep {
            Some(ep) => match check_health(ep).await {
                Some(v) => (true, v, ep.port),
                None => (false, String::new(), 0),
            },
            None => (false, String::new(), 0),
        };
        providers.push(json!({
            "id": card.id,
            "name": card.name,
            "version": if !live_version.is_empty() { live_version } else { card.version },
            "capabilities": card.capabilities,
            "online": online,
            "port": port,
            "canAutoStart": card.headless_launch.is_some(),
            "hasUi": card.ui_launch.is_some(),
        }));
    }
    json!({ "providers": providers })
}

#[command]
pub async fn ensure_translate_provider(provider_id: String) -> Value {
    let Some(card) = find_card(&provider_id) else {
        return json!({ "ok": false, "error": format!("未找到翻译扩展：{provider_id}") });
    };
    match ensure_endpoint(&card).await {
        Ok(ep) => json!({ "ok": true, "port": ep.port, "baseUrl": ep.base_url }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

#[command]
pub async fn open_translate_provider_ui(provider_id: String, route: Option<String>) -> Value {
    let Some(card) = find_card(&provider_id) else {
        return json!({ "ok": false, "error": format!("未找到翻译扩展：{provider_id}") });
    };
    let route = route.unwrap_or_default();
    if let Ok(ep) = ensure_endpoint(&card).await {
        if let Some(ui) = &card.ui_launch {
            if let Some(tpl) = &ui.url_template {
                let url = tpl
                    .replace("{port}", &ep.port.to_string())
                    .replace("{route}", route.trim_start_matches('/'));
                return match tauri_plugin_opener::open_url(&url, None::<&str>) {
                    Ok(_) => json!({ "ok": true, "url": url }),
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                };
            }
        }
    }
    if let Some(ui) = &card.ui_launch {
        if let Some(exe) = &ui.exe {
            let mut cmd = std::process::Command::new(exe);
            #[cfg(windows)]
            {
                cmd.creation_flags(DETACHED_PROCESS);
            }
            return match cmd.spawn() {
                Ok(_) => json!({ "ok": true }),
                Err(e) => json!({ "ok": false, "error": e.to_string() }),
            };
        }
    }
    json!({ "ok": false, "error": "该扩展未配置界面入口" })
}

#[command]
pub async fn eco_translate_preview(
    provider_id: String,
    game_path: String,
    mods: Vec<Value>,
) -> Value {
    let Some(card) = find_card(&provider_id) else {
        return json!({ "ok": false, "error": format!("未找到翻译扩展：{provider_id}") });
    };
    let ep = match ensure_endpoint(&card).await {
        Ok(ep) => ep,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let client = match local_client(60) {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let mut req = client
        .post(format!("{}/api/v1/translate/preview", ep.base_url))
        .json(&json!({
            "game": "kenshi",
            "gamePath": game_path,
            "targetLang": "zh-CN",
            "mods": mods,
        }));
    if !ep.token.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", ep.token));
    }
    match req.send().await {
        Ok(resp) => {
            let status = resp.status();
            let body: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            if status.is_success() {
                json!({ "ok": true, "data": body })
            } else {
                let err = body
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("预览请求失败");
                json!({ "ok": false, "error": err })
            }
        }
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[command]
pub async fn eco_translate_sync(
    app: tauri::AppHandle,
    provider_id: String,
    game_path: String,
    mods: Vec<Value>,
    use_mt: Option<bool>,
    exclude_mods: Option<Vec<String>>,
) -> Value {
    let Some(card) = find_card(&provider_id) else {
        return json!({ "ok": false, "error": format!("未找到翻译扩展：{provider_id}") });
    };
    let ep = match ensure_endpoint(&card).await {
        Ok(ep) => ep,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let client = match local_client(30) {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let mut req = client
        .post(format!("{}/api/v1/translate/sync", ep.base_url))
        .json(&json!({
            "game": "kenshi",
            "gamePath": game_path,
            "targetLang": "zh-CN",
            "mods": mods,
            "options": {
                "useMt": use_mt.unwrap_or(true),
                "excludeMods": exclude_mods.unwrap_or_default(),
            }
        }));
    if !ep.token.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", ep.token));
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    let status = resp.status();
    let body: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let err = body
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("启动翻译任务失败");
        return json!({ "ok": false, "error": err });
    }
    let job_id = body
        .get("jobId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let deduplicated = body
        .get("deduplicated")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if !job_id.is_empty() {
        let app_clone = app.clone();
        let ep_clone = ep.clone();
        let job_clone = job_id.clone();
        tauri::async_runtime::spawn(async move {
            stream_job_progress(app_clone, ep_clone, job_clone).await;
        });
    }

    json!({
        "ok": true,
        "jobId": job_id,
        "deduplicated": deduplicated,
    })
}

async fn fetch_job_snapshot(ep: &ResolvedEndpoint, job_id: &str) -> Option<Value> {
    let client = local_client(10).ok()?;
    let mut req = client.get(format!("{}/api/v1/jobs/{}", ep.base_url, job_id));
    if !ep.token.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", ep.token));
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json().await.ok()
}

fn is_terminal_state(payload: &Value) -> bool {
    matches!(
        payload.get("state").and_then(|v| v.as_str()),
        Some("succeeded" | "failed" | "cancelled")
    )
}

async fn stream_job_progress(app: tauri::AppHandle, ep: ResolvedEndpoint, job_id: String) {
    if let Ok(client) = reqwest::Client::builder().no_proxy().build() {
        let mut req = client.get(format!("{}/api/v1/jobs/{}/events", ep.base_url, job_id));
        if !ep.token.is_empty() {
            req = req.header("Authorization", format!("Bearer {}", ep.token));
        }
        if let Ok(resp) = req.send().await {
            if resp.status().is_success() {
                let mut stream = resp.bytes_stream();
                let mut buf = String::new();
                while let Some(Ok(chunk)) = stream.next().await {
                    buf.push_str(&String::from_utf8_lossy(&chunk));
                    while let Some(nl) = buf.find('\n') {
                        let line = buf[..nl].trim().to_string();
                        buf.drain(..=nl);
                        if let Some(json_str) = line.strip_prefix("data:") {
                            if let Ok(payload) = serde_json::from_str::<Value>(json_str.trim()) {
                                let terminal = is_terminal_state(&payload);
                                let _ = app.emit("translate-progress", &payload);
                                if terminal {
                                    return;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Snapshot fallback if SSE disconnected before emitting a terminal state.
    for _ in 0..300 {
        if let Some(snap) = fetch_job_snapshot(&ep, &job_id).await {
            let terminal = is_terminal_state(&snap);
            let _ = app.emit("translate-progress", &snap);
            if terminal {
                return;
            }
        } else {
            return;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

#[command]
pub async fn eco_translate_cancel(provider_id: String, job_id: String) -> Value {
    let Some(card) = find_card(&provider_id) else {
        return json!({ "ok": false, "error": format!("未找到翻译扩展：{provider_id}") });
    };
    let Some(ep) = resolve_runtime(&card) else {
        return json!({ "ok": false, "error": "扩展服务未运行" });
    };
    let client = match local_client(10) {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let mut req = client.post(format!("{}/api/v1/jobs/{}/cancel", ep.base_url, job_id));
    if !ep.token.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", ep.token));
    }
    match req.send().await {
        Ok(resp) if resp.status().is_success() => json!({ "ok": true }),
        Ok(resp) => json!({ "ok": false, "error": format!("HTTP {}", resp.status().as_u16()) }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn loads_valid_app_cards_and_ignores_unrelated_games_or_unknown_fields() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "beep-eco-test-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();

        fs::write(
            dir.join("unilang.json"),
            r#"{
              "schemaVersion": 1,
              "id": "unilang",
              "name": "Unilang",
              "version": "0.1.0",
              "capabilities": ["mod.translate.v1", "units.translate.v1"],
              "games": ["kenshi", "barotrauma"],
              "headlessLaunch": {
                "exe": "C:\\Unilang\\unilang.exe",
                "args": ["serve", "--idle-exit-min", "15"]
              },
              "futureField": "ignored"
            }"#,
        )
        .unwrap();

        fs::write(
            dir.join("other.json"),
            r#"{
              "schemaVersion": 1,
              "id": "other",
              "name": "Other",
              "capabilities": ["mod.translate.v1"],
              "games": ["minecraft"]
            }"#,
        )
        .unwrap();

        let cards = load_app_cards_from(&dir);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].id, "unilang");
        assert!(cards[0].capabilities.contains(&"units.translate.v1".to_string()));
        assert_eq!(
            cards[0].headless_launch.as_ref().unwrap().args,
            vec!["serve", "--idle-exit-min", "15"]
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
