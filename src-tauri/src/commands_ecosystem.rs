//! LurmouSuite local ecosystem discovery & `mod.translate.v1` client.
//!
//! Discovers local translation providers (e.g. Unilang or any third-party tool)
//! via `%LOCALAPPDATA%\LurmouSuite\apps\*.json`, verifies liveness via
//! `GET /api/health`, silently launches `headlessLaunch` when offline, and
//! bridges the 5 `mod.translate.v1` endpoints to the renderer.

use crate::kenshi_patch::{
    KenshiModInput, KenshiStringEntry, PATCH_FILENAME, analyze_load_order, build_override_records,
    is_kenshi_running, patch_path, write_kenshi_patch_mod,
};
use futures_util::StreamExt;
use futures_util::future::{Either, select};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{Emitter, command};
use tokio::sync::Notify;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const DETACHED_PROCESS: u32 = 0x0000_0008;

const CAPABILITY_TRANSLATE_V1: &str = "mod.translate.v1";
const CAPABILITY_UNITS_V1: &str = "units.translate.v1";
const UNITS_BATCH_MAX_ITEMS: usize = 25;
const UNITS_BATCH_MAX_CHARS: usize = 2500;
const UNITS_CONCURRENCY: usize = 3;

struct CancelHandle {
    flag: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

struct LocalStreamJobs {
    next_id: AtomicU64,
    active: Mutex<HashMap<String, (String, CancelHandle)>>,
}

fn local_jobs() -> &'static LocalStreamJobs {
    static JOBS: OnceLock<LocalStreamJobs> = OnceLock::new();
    JOBS.get_or_init(|| LocalStreamJobs {
        next_id: AtomicU64::new(1),
        active: Mutex::new(HashMap::new()),
    })
}

fn chunk_entries_smart(entries: Vec<KenshiStringEntry>) -> Vec<Vec<KenshiStringEntry>> {
    let mut batches = Vec::new();
    let mut cur = Vec::new();
    let mut cur_chars = 0usize;
    for entry in entries {
        let chars = entry.text.chars().count();
        if !cur.is_empty()
            && (cur.len() >= UNITS_BATCH_MAX_ITEMS || cur_chars + chars > UNITS_BATCH_MAX_CHARS)
        {
            batches.push(std::mem::take(&mut cur));
            cur_chars = 0;
        }
        cur_chars += chars;
        cur.push(entry);
    }
    if !cur.is_empty() {
        batches.push(cur);
    }
    batches
}

fn supports_units_v1(card: &AppCard) -> bool {
    card.capabilities.iter().any(|c| c == CAPABILITY_UNITS_V1)
}

fn parse_mod_inputs(mods: &[Value]) -> Vec<KenshiModInput> {
    mods.iter()
        .filter_map(|m| {
            let id = m.get("id").and_then(|v| v.as_str())?.to_string();
            let name = m
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(&id)
                .to_string();
            let path = m.get("path").and_then(|v| v.as_str())?;
            let enabled = m.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
            Some(KenshiModInput {
                id,
                name,
                path: PathBuf::from(path),
                enabled,
            })
        })
        .collect()
}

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
                .any(|c| c == CAPABILITY_TRANSLATE_V1 || c == CAPABILITY_UNITS_V1)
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

async fn probe_has_engine(ep: &ResolvedEndpoint) -> bool {
    let Ok(client) = local_client(5) else {
        return true;
    };
    let mut req = client.get(format!("{}/api/engines", ep.base_url));
    if !ep.token.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", ep.token));
    }
    let Ok(resp) = req.send().await else {
        return true;
    };
    if !resp.status().is_success() {
        return true;
    }
    let Ok(body) = resp.json::<Value>().await else {
        return true;
    };
    if let Some(items) = body
        .get("engines")
        .or_else(|| body.get("items"))
        .and_then(|v| v.as_array())
    {
        return items
            .iter()
            .any(|e| e.get("enabled").and_then(|v| v.as_bool()) == Some(true));
    }
    true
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

    // Prefer `units.translate.v1`: BEEP Plus extracts & analyzes Kenshi .mod
    // files locally without coupling Unilang to Kenshi's binary format.
    if supports_units_v1(&card) {
        let inputs = parse_mod_inputs(&mods);
        let analysis = match tokio::task::spawn_blocking(move || analyze_load_order(&inputs, &[]))
            .await
        {
            Ok(a) => a,
            Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        };
        let has_engine = probe_has_engine(&ep).await;
        let running_game = is_kenshi_running().is_some();
        let mod_rows: Vec<Value> = analysis
            .mods
            .into_iter()
            .map(|m| {
                json!({
                    "id": m.id,
                    "name": m.name,
                    "totalUnits": m.total_units,
                    "translatedUnits": m.translated_units,
                    "missingUnits": m.missing_units,
                    "missingChars": m.missing_chars,
                    "skipped": m.skipped,
                    "reason": m.reason,
                })
            })
            .collect();
        return json!({
            "ok": true,
            "data": {
                "game": "kenshi",
                "targetLang": "zh-CN",
                "mode": "units.translate.v1",
                "hasEngine": has_engine,
                "runningGame": running_game,
                "patchFilename": PATCH_FILENAME,
                "totalMissingUnits": analysis.total_missing_units,
                "missingChars": analysis.missing_chars,
                "mods": mod_rows,
            }
        });
    }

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

    if supports_units_v1(&card) {
        if game_path.trim().is_empty() {
            return json!({ "ok": false, "error": "缺少 gamePath 参数" });
        }
        if let Some(proc_name) = is_kenshi_running() {
            return json!({
                "ok": false,
                "error": format!("游戏正在运行（{proc_name}），请先退出 Kenshi 再生成汉化补丁")
            });
        }

        let dedup_key = format!("kenshi::{}", game_path.trim().to_ascii_lowercase());
        let (job_id, cancel_flag, cancel_notify, deduplicated) = {
            let mut active = match local_jobs().active.lock() {
                Ok(g) => g,
                Err(_) => return json!({ "ok": false, "error": "任务锁损坏" }),
            };
            if let Some((existing_id, _)) = active.iter().find(|(_, (k, _))| k == &dedup_key) {
                (
                    existing_id.clone(),
                    Arc::new(AtomicBool::new(false)),
                    Arc::new(Notify::new()),
                    true,
                )
            } else {
                let seq = local_jobs().next_id.fetch_add(1, Ordering::Relaxed);
                let id = format!("units-stream-{seq}");
                let flag = Arc::new(AtomicBool::new(false));
                let notify = Arc::new(Notify::new());
                active.insert(
                    id.clone(),
                    (
                        dedup_key,
                        CancelHandle {
                            flag: flag.clone(),
                            notify: notify.clone(),
                        },
                    ),
                );
                (id, flag, notify, false)
            }
        };

        if deduplicated {
            return json!({
                "ok": true,
                "jobId": job_id,
                "deduplicated": true,
            });
        }

        let inputs = parse_mod_inputs(&mods);
        let excludes = exclude_mods.unwrap_or_default();
        let use_mt_flag = use_mt.unwrap_or(true);
        let job_clone = job_id.clone();
        tauri::async_runtime::spawn(async move {
            run_units_stream_sync(
                app,
                ep,
                job_clone,
                game_path,
                inputs,
                excludes,
                use_mt_flag,
                cancel_flag,
                cancel_notify,
            )
            .await;
        });

        return json!({
            "ok": true,
            "jobId": job_id,
            "deduplicated": false,
        });
    }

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

#[derive(Default)]
struct StreamProgressState {
    done: usize,
    reused: usize,
    mt_new: usize,
    active_mods: Vec<String>,
    last_sample: Option<(String, String)>,
    translated_pairs: Vec<(KenshiStringEntry, String)>,
    first_error: Option<String>,
}

#[allow(clippy::too_many_arguments)]
async fn run_units_stream_sync(
    app: tauri::AppHandle,
    ep: ResolvedEndpoint,
    job_id: String,
    game_path: String,
    inputs: Vec<KenshiModInput>,
    excludes: Vec<String>,
    use_mt: bool,
    cancel: Arc<AtomicBool>,
    cancel_notify: Arc<Notify>,
) {
    let started = Instant::now();
    let emit_simple = |state: &str,
                       done: usize,
                       total: usize,
                       message: String,
                       patch: Option<String>,
                       error: Option<String>| {
        let _ = app.emit(
            "translate-progress",
            &json!({
                "jobId": job_id,
                "state": state,
                "done": done,
                "total": total,
                "concurrency": UNITS_CONCURRENCY,
                "elapsedSecs": started.elapsed().as_secs(),
                "message": message,
                "patchFilename": PATCH_FILENAME,
                "patchPath": patch,
                "error": error,
            }),
        );
    };

    emit_simple("running", 0, 0, "正在本地解析启用模组...".into(), None, None);

    let analysis = match tokio::task::spawn_blocking(move || analyze_load_order(&inputs, &excludes))
        .await
    {
        Ok(a) => a,
        Err(e) => {
            finish_local_job(&job_id);
            emit_simple(
                "failed",
                0,
                0,
                format!("解析模组失败：{e}"),
                None,
                Some(e.to_string()),
            );
            return;
        }
    };

    let total = analysis.missing.len();
    if total == 0 {
        let out_path = patch_path(Path::new(&game_path));
        if let Err(err) = write_kenshi_patch_mod(&out_path, &[], &[]) {
            finish_local_job(&job_id);
            emit_simple(
                "failed",
                0,
                0,
                format!("写出空补丁失败：{err}"),
                None,
                Some(err),
            );
            return;
        }
        finish_local_job(&job_id);
        emit_simple(
            "succeeded",
            0,
            0,
            "所有启用模组均已汉化，无需额外翻译".into(),
            Some(out_path.to_string_lossy().into_owned()),
            None,
        );
        return;
    }

    // Group missing entries by mod in load order, then split into smart batches
    // (<= 25 units and <= 2500 chars each).
    let mut mod_order: Vec<(String, String)> = Vec::new();
    let mut by_mod: HashMap<String, Vec<KenshiStringEntry>> = HashMap::new();
    for entry in analysis.missing {
        if !by_mod.contains_key(&entry.mod_id) {
            mod_order.push((entry.mod_id.clone(), entry.mod_name.clone()));
        }
        by_mod.entry(entry.mod_id.clone()).or_default().push(entry);
    }

    let mut work_batches: Vec<(String, String, Vec<KenshiStringEntry>)> = Vec::new();
    for (mod_id, mod_name) in mod_order {
        if let Some(entries) = by_mod.remove(&mod_id) {
            for chunk in chunk_entries_smart(entries) {
                work_batches.push((mod_id.clone(), mod_name.clone(), chunk));
            }
        }
    }

    let client = match local_client(120) {
        Ok(c) => c,
        Err(e) => {
            finish_local_job(&job_id);
            emit_simple("failed", 0, total, e.clone(), None, Some(e));
            return;
        }
    };

    let shared = Arc::new(Mutex::new(StreamProgressState::default()));
    let emit_rich = |st_guard: &StreamProgressState, state: &str| {
        let elapsed = started.elapsed().as_secs_f64();
        let speed = if elapsed >= 1.0 && st_guard.done > 0 {
            (st_guard.done as f64) / elapsed
        } else {
            0.0
        };
        let eta_secs = if speed > 0.05 && total > st_guard.done {
            Some(((total - st_guard.done) as f64 / speed).round() as u64)
        } else {
            None
        };
        let pct = (st_guard.done * 100)
            .checked_div(total)
            .unwrap_or(0)
            .min(100);
        let active_unique: Vec<String> = {
            let mut seen = HashSet::new();
            st_guard
                .active_mods
                .iter()
                .filter(|m| seen.insert((*m).clone()))
                .cloned()
                .collect()
        };
        let sample = st_guard
            .last_sample
            .as_ref()
            .map(|(s, t)| json!({ "source": s, "target": t }));
        let _ = app.emit(
            "translate-progress",
            &json!({
                "jobId": job_id,
                "state": state,
                "done": st_guard.done,
                "total": total,
                "concurrency": active_unique.len().max(1),
                "activeMods": active_unique,
                "elapsedSecs": elapsed as u64,
                "speed": (speed * 10.0).round() / 10.0,
                "etaSecs": eta_secs,
                "stats": {
                    "reused": st_guard.reused,
                    "mtNew": st_guard.mt_new,
                },
                "sample": sample,
                "message": format!("正在翻译 · {} / {} ({}%)", st_guard.done, total, pct),
                "patchFilename": PATCH_FILENAME,
                "patchPath": Value::Null,
                "error": Value::Null,
            }),
        );
    };

    let batches_stream = futures_util::stream::iter(work_batches).map(|(mod_id, mod_name, chunk)| {
        let client = client.clone();
        let ep = ep.clone();
        let cancel = cancel.clone();
        let cancel_notify = cancel_notify.clone();
        let shared = shared.clone();
        let emit_rich_ref = &emit_rich;

        async move {
            if cancel.load(Ordering::Relaxed) {
                return;
            }
            if let Ok(st_guard) = shared.lock() {
                if st_guard.first_error.is_some() {
                    return;
                }
            }

            if let Ok(mut st_guard) = shared.lock() {
                st_guard.active_mods.push(mod_name.clone());
                emit_rich_ref(&st_guard, "running");
            }

            let units_payload: Vec<Value> = chunk
                .iter()
                .map(|e| {
                    json!({
                        "key": e.unit_key(),
                        "source": e.text,
                        "existingTarget": Value::Null,
                    })
                })
                .collect();

            let mut req = client
                .post(format!("{}/api/v1/units/translate", ep.base_url))
                .json(&json!({
                    "game": "kenshi",
                    "modKey": mod_id,
                    "modName": mod_name,
                    "targetLang": "zh-CN",
                    "units": units_payload,
                    "options": { "useMt": use_mt },
                }));
            if !ep.token.is_empty() {
                req = req.header("Authorization", format!("Bearer {}", ep.token));
            }

            let send_res = match select(
                std::pin::pin!(cancel_notify.notified()),
                std::pin::pin!(req.send()),
            )
            .await
            {
                Either::Left(_) => None,
                Either::Right((res, _)) => Some(res),
            };

            let remove_active = |st_guard: &mut StreamProgressState| {
                if let Some(pos) = st_guard.active_mods.iter().position(|m| m == &mod_name) {
                    st_guard.active_mods.remove(pos);
                }
            };

            let Some(resp_result) = send_res else {
                if let Ok(mut st_guard) = shared.lock() {
                    remove_active(&mut st_guard);
                }
                return;
            };

            let resp = match resp_result {
                Ok(r) => r,
                Err(e) => {
                    if let Ok(mut st_guard) = shared.lock() {
                        remove_active(&mut st_guard);
                        if st_guard.first_error.is_none() {
                            st_guard.first_error = Some(format!("请求 Unilang 条目翻译接口失败：{e}"));
                        }
                    }
                    return;
                }
            };

            let status = resp.status();
            let body: Value = match select(
                std::pin::pin!(cancel_notify.notified()),
                std::pin::pin!(resp.json::<Value>()),
            )
            .await
            {
                Either::Left(_) => {
                    if let Ok(mut st_guard) = shared.lock() {
                        remove_active(&mut st_guard);
                    }
                    return;
                }
                Either::Right((b, _)) => b.unwrap_or_else(|_| json!({})),
            };

            if !status.is_success() {
                let err = body
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("条目翻译失败")
                    .to_string();
                if let Ok(mut st_guard) = shared.lock() {
                    remove_active(&mut st_guard);
                    if st_guard.first_error.is_none() {
                        st_guard.first_error = Some(err);
                    }
                }
                return;
            }

            let mut by_key: HashMap<String, (String, String)> = HashMap::new();
            if let Some(arr) = body.get("units").and_then(|v| v.as_array()) {
                for u in arr {
                    if let (Some(k), Some(t)) = (
                        u.get("key").and_then(|v| v.as_str()),
                        u.get("target").and_then(|v| v.as_str()),
                    ) {
                        if !t.is_empty() {
                            let origin = u
                                .get("origin")
                                .and_then(|v| v.as_str())
                                .unwrap_or("mt")
                                .to_string();
                            by_key.insert(k.to_string(), (t.to_string(), origin));
                        }
                    }
                }
            }

            if let Ok(mut st_guard) = shared.lock() {
                remove_active(&mut st_guard);
                for entry in chunk {
                    let k = entry.unit_key();
                    if let Some((zh, origin)) = by_key.get(&k) {
                        if origin == "mt" || origin == "llm" {
                            st_guard.mt_new += 1;
                        } else {
                            st_guard.reused += 1;
                        }
                        if entry.text.chars().count() <= 40 && zh.chars().count() <= 40 {
                            st_guard.last_sample = Some((entry.text.clone(), zh.clone()));
                        }
                        st_guard.translated_pairs.push((entry, zh.clone()));
                    }
                    st_guard.done += 1;
                }
                emit_rich_ref(&st_guard, "running");
            }
        }
    });

    batches_stream
        .buffer_unordered(UNITS_CONCURRENCY)
        .collect::<Vec<()>>()
        .await;

    let (done, first_error, translated_pairs) = {
        let mut st_guard = shared.lock().unwrap();
        (
            st_guard.done,
            st_guard.first_error.take(),
            std::mem::take(&mut st_guard.translated_pairs),
        )
    };

    if cancel.load(Ordering::Relaxed) {
        finish_local_job(&job_id);
        emit_simple(
            "cancelled",
            done,
            total,
            format!("已取消（已完成 {done}/{total} 条，均已保存至 Unilang 主库，下次可无缝续翻）"),
            None,
            None,
        );
        return;
    }

    if let Some(err) = first_error {
        finish_local_job(&job_id);
        emit_simple("failed", done, total, err.clone(), None, Some(err));
        return;
    }

    let mut deps_seen = HashSet::new();
    let mut deps = Vec::new();
    for (entry, _) in &translated_pairs {
        if deps_seen.insert(entry.mod_id.clone()) {
            deps.push(entry.mod_id.clone());
        }
    }

    let overrides = build_override_records(&translated_pairs);
    let override_count = overrides.len();
    let out_path = patch_path(Path::new(&game_path));
    if let Err(err) = write_kenshi_patch_mod(&out_path, &deps, &overrides) {
        finish_local_job(&job_id);
        emit_simple(
            "failed",
            done,
            total,
            format!("写入汉化补丁失败：{err}"),
            None,
            Some(err),
        );
        return;
    }

    finish_local_job(&job_id);
    emit_simple(
        "succeeded",
        done,
        total,
        format!(
            "已生成 {PATCH_FILENAME}（{override_count} 条记录覆盖，共 {} 处译文）",
            translated_pairs.len()
        ),
        Some(out_path.to_string_lossy().into_owned()),
        None,
    );
}

fn finish_local_job(job_id: &str) {
    if let Ok(mut active) = local_jobs().active.lock() {
        active.remove(job_id);
    }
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
    if let Ok(active) = local_jobs().active.lock() {
        if let Some((_, handle)) = active.get(&job_id) {
            handle.flag.store(true, Ordering::Relaxed);
            handle.notify.notify_waiters();
            return json!({ "ok": true });
        }
    }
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
