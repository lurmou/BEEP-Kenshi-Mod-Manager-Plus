//! LurmouSuite local ecosystem discovery & `mod.translate.v1` client.
//!
//! Discovers local translation providers (e.g. Unilang or any third-party tool)
//! via `%LOCALAPPDATA%\LurmouSuite\apps\*.json`, verifies liveness via
//! `GET /api/health`, silently launches `headlessLaunch` when offline, and
//! bridges the 5 `mod.translate.v1` endpoints to the renderer.

use crate::kenshi_assets::{
    deploy_extended_assets, normalize_asset_text, scan_extended_assets,
};
use crate::kenshi_patch::{
    KenshiField, KenshiModInput, KenshiStringEntry, analyze_load_order_for_lang,
    canonical_target_lang, curated_kenshi_terms_for_lang, extract_community_mod_tm_and_terms,
    extract_official_kenshi_terms_for_lang, extract_official_kenshi_tm_for_lang,
    is_kenshi_running, patch_filename_for_lang, patch_path_for_lang, write_kenshi_patch_bundle,
};
use futures_util::StreamExt;
use futures_util::future::{Either, select};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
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
const UNITS_CONCURRENCY_INIT: usize = 3;
const UNITS_CONCURRENCY_MAX: usize = 8;
const SOFT_CEILING_COOLDOWN: Duration = Duration::from_secs(45);
const MAX_BATCH_RETRIES: u32 = 4;

fn normalize_source_text(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Two-tier adaptive concurrency controller:
/// - Scales up by +1 after 2 consecutive clean batches (respecting soft ceiling cooldown).
/// - On a single 429: steps down by 1 and sets a soft ceiling for 45s.
/// - On consecutive 429s (bucket exhausted): halves concurrency with backoff.
struct AdaptiveConcurrency {
    limit: usize,
    max_limit: usize,
    consecutive_ok: usize,
    consecutive_429: usize,
    soft_ceiling: Option<(usize, Instant)>,
}

impl AdaptiveConcurrency {
    fn new(init: usize, max_limit: usize) -> Self {
        Self {
            limit: init.clamp(1, max_limit),
            max_limit,
            consecutive_ok: 0,
            consecutive_429: 0,
            soft_ceiling: None,
        }
    }

    fn on_success(&mut self) {
        self.consecutive_429 = 0;
        self.consecutive_ok += 1;
        if self.consecutive_ok < 2 || self.limit >= self.max_limit {
            return;
        }
        if let Some((ceil, until)) = self.soft_ceiling {
            if Instant::now() < until && self.limit >= ceil {
                return;
            }
            if Instant::now() >= until {
                self.soft_ceiling = None;
            }
        }
        self.limit = (self.limit + 1).min(self.max_limit);
        self.consecutive_ok = 0;
    }

    fn on_rate_limit(&mut self) -> Duration {
        self.consecutive_ok = 0;
        self.consecutive_429 += 1;
        if self.consecutive_429 == 1 {
            self.limit = self.limit.saturating_sub(1).max(1);
            self.soft_ceiling = Some((self.limit, Instant::now() + SOFT_CEILING_COOLDOWN));
            Duration::from_secs(2)
        } else {
            self.limit = (self.limit / 2).max(1);
            self.soft_ceiling = Some((self.limit, Instant::now() + SOFT_CEILING_COOLDOWN));
            Duration::from_secs((self.consecutive_429 as u64).min(4) * 3)
        }
    }
}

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

async fn check_token_valid(ep: &ResolvedEndpoint) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(800))
        .build()
    else {
        return false;
    };
    let mut req = client.get(format!("{}/api/overview", ep.base_url));
    if !ep.token.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", ep.token));
    }
    match req.send().await {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

async fn ensure_endpoint(card: &AppCard) -> Result<ResolvedEndpoint, String> {
    if let Some(ep) = resolve_runtime(card) {
        if check_health(&ep).await.is_some() {
            if check_token_valid(&ep).await {
                return Ok(ep);
            }
            if let Some(fresh) = resolve_runtime(card) {
                if check_token_valid(&fresh).await {
                    return Ok(fresh);
                }
            }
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
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn()
        .map_err(|e| format!("启动 {} 后台服务失败：{e}", card.name))?;

    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        if let Some(ep) = resolve_runtime(card) {
            if check_health(&ep).await.is_some() {
                // Re-read server.json after /api/health responds so a stale
                // pre-spawn token can never race with the newly started server.
                let candidate = resolve_runtime(card).unwrap_or(ep);
                if check_token_valid(&candidate).await {
                    return Ok(candidate);
                }
            }
        }
    }

    Err(format!("等待 {} 后台服务就绪超时", card.name))
}

#[command]
pub async fn discover_translate_providers() -> Value {
    if find_card("unilang").is_none() {
        if let Some(exe) = detect_local_unilang_exe() {
            if let Some(ver) = query_exe_version(&exe) {
                let _ = write_unilang_app_card(&exe, &ver);
            }
        }
    }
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
        let version = if !live_version.is_empty() {
            live_version
        } else if !card.version.trim().is_empty() {
            card.version
        } else if let Some(hl) = &card.headless_launch {
            query_exe_version(Path::new(&hl.exe)).unwrap_or_default()
        } else {
            String::new()
        };
        providers.push(json!({
            "id": card.id,
            "name": card.name,
            "version": version,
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

fn seeded_official_games() -> &'static Mutex<HashSet<String>> {
    static SEEDED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SEEDED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn seeded_official_tm_games() -> &'static Mutex<HashSet<String>> {
    static SEEDED_TM: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SEEDED_TM.get_or_init(|| Mutex::new(HashSet::new()))
}

async fn seed_official_kenshi_terms_once(
    client: &reqwest::Client,
    ep: &ResolvedEndpoint,
    game_dir: &Path,
    target_lang: &str,
) {
    let key = format!(
        "{}::{}",
        game_dir.to_string_lossy().to_ascii_lowercase(),
        target_lang.to_ascii_lowercase()
    );
    if let Ok(guard) = seeded_official_games().lock() {
        if guard.contains(&key) {
            return;
        }
    }
    let dir_owned = game_dir.to_path_buf();
    let lang_owned = target_lang.to_string();
    let terms = tokio::task::spawn_blocking(move || {
        extract_official_kenshi_terms_for_lang(&dir_owned, &lang_owned)
    })
    .await
    .unwrap_or_default();

    let mut payload_terms: Vec<Value> = curated_kenshi_terms_for_lang(target_lang)
        .into_iter()
        .map(|t| {
            json!({
                "source": t.source,
                "target": t.target,
                "note": t.note,
                "forbidden": t.forbidden,
                "caseSensitive": t.case_sensitive,
            })
        })
        .collect();
    for (source, target, note) in terms {
        payload_terms.push(json!({ "source": source, "target": target, "note": note }));
    }
    if payload_terms.is_empty() {
        return;
    }
    let mut req = client
        .post(format!("{}/api/v1/terms/import", ep.base_url))
        .json(&json!({
            "game": "kenshi",
            "targetLang": target_lang,
            "terms": payload_terms,
        }));
    if !ep.token.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", ep.token));
    }
    if let Ok(resp) = req.send().await {
        if resp.status().is_success() {
            if let Ok(mut guard) = seeded_official_games().lock() {
                guard.insert(key);
            }
        }
    }
}

async fn seed_official_kenshi_tm_once(
    client: &reqwest::Client,
    ep: &ResolvedEndpoint,
    game_dir: &Path,
    target_lang: &str,
) {
    let key = format!(
        "{}::{}",
        game_dir.to_string_lossy().to_ascii_lowercase(),
        target_lang.to_ascii_lowercase()
    );
    if let Ok(guard) = seeded_official_tm_games().lock() {
        if guard.contains(&key) {
            return;
        }
    }
    let dir_owned = game_dir.to_path_buf();
    let lang_owned = target_lang.to_string();
    let Some((content_hash, pairs)) = tokio::task::spawn_blocking(move || {
        extract_official_kenshi_tm_for_lang(&dir_owned, &lang_owned)
    })
    .await
    .ok()
    .flatten() else {
        return;
    };
    let entries: Vec<Value> = pairs
        .into_iter()
        .map(|(source, target)| {
            json!({
                "source": source,
                "target": target,
                "modName": "Kenshi Official",
                "quality": "reviewed",
                "origin": "import",
            })
        })
        .collect();
    let source_key = format!("kenshi:official-po:{}", canonical_target_lang(target_lang));
    let mut req = client
        .post(format!("{}/api/v1/tm/import", ep.base_url))
        .json(&json!({
            "game": "kenshi",
            "targetLang": target_lang,
            "sourceKey": source_key,
            "contentHash": content_hash,
            "entries": entries,
        }));
    if !ep.token.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", ep.token));
    }
    if let Ok(resp) = req.send().await {
        if resp.status().is_success() {
            if let Ok(mut guard) = seeded_official_tm_games().lock() {
                guard.insert(key);
            }
        }
    }
}

fn seeded_community_tm_hashes() -> &'static Mutex<HashSet<String>> {
    static SEEDED_COMMUNITY: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SEEDED_COMMUNITY.get_or_init(|| Mutex::new(HashSet::new()))
}

async fn seed_community_kenshi_tm_and_terms_once(
    client: &reqwest::Client,
    ep: &ResolvedEndpoint,
    inputs: &[KenshiModInput],
    target_lang: &str,
) -> (usize, usize) {
    let inputs_owned = inputs.to_vec();
    let lang_owned = target_lang.to_string();
    let Some(extracted) = tokio::task::spawn_blocking(move || {
        extract_community_mod_tm_and_terms(&inputs_owned, &lang_owned)
    })
    .await
    .ok()
    .flatten() else {
        return (0, 0);
    };

    let cache_key = format!(
        "{}::{}",
        canonical_target_lang(target_lang),
        extracted.content_hash
    );
    if let Ok(guard) = seeded_community_tm_hashes().lock() {
        if guard.contains(&cache_key) {
            return (extracted.tm_entries.len(), extracted.terms.len());
        }
    }

    let tm_count = extracted.tm_entries.len();
    let terms_count = extracted.terms.len();
    let source_mods = extracted.source_mod_count;

    let entries: Vec<Value> = extracted
        .tm_entries
        .into_iter()
        .map(|e| {
            json!({
                "source": e.source,
                "target": e.target,
                "modName": e.mod_name,
                "quality": e.quality,
                "origin": "community_mod",
            })
        })
        .collect();

    let source_key = format!("kenshi:community-mods:{}", canonical_target_lang(target_lang));
    let mut tm_req = client
        .post(format!("{}/api/v1/tm/import", ep.base_url))
        .json(&json!({
            "game": "kenshi",
            "targetLang": target_lang,
            "sourceKey": source_key,
            "contentHash": extracted.content_hash,
            "entries": entries,
        }));
    if !ep.token.is_empty() {
        tm_req = tm_req.header("Authorization", format!("Bearer {}", ep.token));
    }
    let tm_ok = matches!(tm_req.send().await, Ok(r) if r.status().is_success());

    if !extracted.terms.is_empty() {
        let payload_terms: Vec<Value> = extracted
            .terms
            .into_iter()
            .map(|(source, target, note)| {
                json!({
                    "source": source,
                    "target": target,
                    "note": note,
                })
            })
            .collect();
        let mut terms_req = client
            .post(format!("{}/api/v1/terms/import", ep.base_url))
            .json(&json!({
                "game": "kenshi",
                "targetLang": target_lang,
                "terms": payload_terms,
            }));
        if !ep.token.is_empty() {
            terms_req = terms_req.header("Authorization", format!("Bearer {}", ep.token));
        }
        let _ = terms_req.send().await;
    }

    if tm_ok {
        log::info!(
            "seeded community dictionary into Unilang ({}): {} TM entries, {} entity terms from {} community translation mod(s)",
            target_lang,
            tm_count,
            terms_count,
            source_mods
        );
        if let Ok(mut guard) = seeded_community_tm_hashes().lock() {
            guard.insert(cache_key);
        }
    }

    (tm_count, terms_count)
}

fn truncate_related_snippet(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    if trimmed.chars().count() <= max_chars {
        trimmed.to_string()
    } else {
        let mut out: String = trimmed.chars().take(max_chars).collect();
        out.push('…');
        out
    }
}

async fn probe_qa_repair_count(ep: &ResolvedEndpoint, game_dir: &Path, target_lang: &str) -> usize {
    let Ok(client) = local_client(15) else {
        return 0;
    };
    seed_official_kenshi_terms_once(&client, ep, game_dir, target_lang).await;
    let mut req = client
        .post(format!("{}/api/qa/rescan", ep.base_url))
        .json(&json!({
            "game_id": "kenshi",
            "target_lang": target_lang,
            "include_term_missing": false,
            "purge_tm": false,
        }));
    if !ep.token.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", ep.token));
    }
    let Ok(resp) = req.send().await else {
        return 0;
    };
    if !resp.status().is_success() {
        return 0;
    }
    resp.json::<Value>()
        .await
        .ok()
        .and_then(|v| v.get("flaggedUnits").and_then(|n| n.as_u64()))
        .unwrap_or(0) as usize
}

#[command]
pub async fn eco_translate_preview(
    provider_id: String,
    game_path: String,
    mods: Vec<Value>,
    target_lang: Option<String>,
) -> Value {
    let target_lang = canonical_target_lang(target_lang.as_deref().unwrap_or("zh-CN"));
    let patch_filename = patch_filename_for_lang(&target_lang);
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
        let lang_clone = target_lang.clone();
        let game_clone = game_path.clone();
        let (analysis, asset_scan) = match tokio::task::spawn_blocking(move || {
            let a = analyze_load_order_for_lang(&inputs, &[], &lang_clone);
            let s = scan_extended_assets(Path::new(&game_clone), &inputs, &[], &lang_clone);
            (a, s)
        })
        .await
        {
            Ok(pair) => pair,
            Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        };
        let has_engine = probe_has_engine(&ep).await;
        let repairable_units =
            probe_qa_repair_count(&ep, Path::new(&game_path), &target_lang).await;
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
                "targetLang": target_lang,
                "mode": "units.translate.v1",
                "hasEngine": has_engine,
                "runningGame": running_game,
                "patchFilename": patch_filename,
                "patchCoveredUnits": analysis.covered_by_patch.len() + asset_scan.covered_units,
                "patchKeptOriginalUnits": analysis.patch_kept_original_units,
                "totalMissingUnits": analysis.total_missing_units + asset_scan.missing_units.len(),
                "missingChars": analysis.missing_chars + asset_scan.missing_chars,
                "repairableUnits": repairable_units,
                "assetStats": {
                    "moTargets": asset_scan.mo_targets.len(),
                    "layoutTargets": asset_scan.layout_targets.len(),
                    "txtTargets": asset_scan.txt_targets.len(),
                    "skippedNativeMo": asset_scan.skipped_native_mo,
                },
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
            "targetLang": target_lang,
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
    target_lang: Option<String>,
) -> Value {
    let target_lang = canonical_target_lang(target_lang.as_deref().unwrap_or("zh-CN"));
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

        let dedup_key = format!(
            "kenshi::{}::{}",
            game_path.trim().to_ascii_lowercase(),
            target_lang.to_ascii_lowercase()
        );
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
        let lang_clone = target_lang.clone();
        tauri::async_runtime::spawn(async move {
            run_units_stream_sync(
                app,
                ep,
                job_clone,
                game_path,
                lang_clone,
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
            "targetLang": target_lang,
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
    dedup_saved: usize,
    doubt_count: usize,
    review_url: Option<String>,
    current_limit: usize,
    active_mods: Vec<String>,
    last_sample: Option<(String, String)>,
    translated_by_norm: HashMap<String, String>,
    first_error: Option<String>,
}

#[derive(Clone)]
struct WorkBatch {
    mod_id: String,
    mod_name: String,
    entries: Vec<KenshiStringEntry>,
    retries: u32,
}

#[allow(clippy::too_many_arguments)]
async fn run_units_stream_sync(
    app: tauri::AppHandle,
    ep: ResolvedEndpoint,
    job_id: String,
    game_path: String,
    target_lang: String,
    mut inputs: Vec<KenshiModInput>,
    excludes: Vec<String>,
    use_mt: bool,
    cancel: Arc<AtomicBool>,
    cancel_notify: Arc<Notify>,
) {
    let patch_filename = patch_filename_for_lang(&target_lang);
    let started = Instant::now();
    let emit_simple = |state: &str,
                       phase: &str,
                       done: usize,
                       total: usize,
                       message: String,
                       patch: Option<String>,
                       error: Option<String>,
                       extra: Value| {
        let _ = app.emit(
            "translate-progress",
            &json!({
                "jobId": job_id,
                "state": state,
                "phase": phase,
                "phaseData": extra,
                "done": done,
                "total": total,
                "concurrency": 0,
                "elapsedSecs": started.elapsed().as_secs(),
                "message": message,
                "patchFilename": patch_filename,
                "patchPath": patch,
                "error": error,
            }),
        );
    };

    let client = match local_client(120) {
        Ok(c) => c,
        Err(e) => {
            finish_local_job(&job_id);
            emit_simple("failed", "failed", 0, 0, e.clone(), None, Some(e), json!({}));
            return;
        }
    };

    // Best-effort seed official Kenshi terminology (with curated false-friend
    // forbidden lists), official TM sentence pairs, and local community
    // translation `.mod` TM/glossary pairs BEFORE QA rescan.
    seed_official_kenshi_terms_once(&client, &ep, Path::new(&game_path), &target_lang).await;
    seed_official_kenshi_tm_once(&client, &ep, Path::new(&game_path), &target_lang).await;
    seed_community_kenshi_tm_and_terms_once(&client, &ep, &inputs, &target_lang).await;

    // Zero-token QA rescan + TM purge + doubt-only retranslation: automatically
    // catch and retranslate previously mis-translated entries (e.g. forbidden
    // terms like "猫咪" for "cats") before building/updating the patch.
    let mut retranslated_doubts = 0usize;
    let mut tm_purged = 0usize;
    if use_mt && !cancel.load(Ordering::Relaxed) {
        emit_simple(
            "running",
            "rescanning",
            0,
            0,
            "Checking existing translations against updated rules...".into(),
            None,
            None,
            json!({}),
        );
        let mut rescan_req = client
            .post(format!("{}/api/qa/rescan", ep.base_url))
            .json(&json!({
                "game_id": "kenshi",
                "target_lang": target_lang,
                "include_term_missing": false,
                "purge_tm": true,
            }));
        if !ep.token.is_empty() {
            rescan_req = rescan_req.header("Authorization", format!("Bearer {}", ep.token));
        }
        if let Ok(resp) = rescan_req.send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.json::<Value>().await {
                    tm_purged = body
                        .get("tmPurged")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0) as usize;
                }
            }
        }

        if !cancel.load(Ordering::Relaxed) {
            let mut ret_req = client
                .post(format!("{}/api/games/kenshi/retranslate-doubt", ep.base_url))
                .json(&json!({}));
            if !ep.token.is_empty() {
                ret_req = ret_req.header("Authorization", format!("Bearer {}", ep.token));
            }
            if let Ok(resp) = ret_req.send().await {
                if resp.status().is_success() {
                    if let Ok(body) = resp.json::<Value>().await {
                        let doubt_units = body
                            .get("doubtUnits")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0) as usize;
                        let job_ids: Vec<u64> = body
                            .get("jobIds")
                            .and_then(|v| v.as_array())
                            .map(|arr| arr.iter().filter_map(|v| v.as_u64()).collect())
                            .unwrap_or_default();
                        let total_jobs = job_ids.len();
                        if total_jobs > 0 {
                            emit_simple(
                                "running",
                                "retranslating_doubt",
                                0,
                                total_jobs,
                                format!("Retranslating {doubt_units} flagged entries ({total_jobs} mods)..."),
                                None,
                                None,
                                json!({
                                    "doneMods": 0,
                                    "totalMods": total_jobs,
                                    "doubtUnits": doubt_units,
                                }),
                            );
                            let mut pending: Vec<u64> = job_ids;
                            let mut done_jobs = 0usize;
                            while !pending.is_empty() {
                                if cancel.load(Ordering::Relaxed) {
                                    for jid in &pending {
                                        let mut creq = client.post(format!(
                                            "{}/api/jobs/{}/cancel",
                                            ep.base_url, jid
                                        ));
                                        if !ep.token.is_empty() {
                                            creq = creq.header(
                                                "Authorization",
                                                format!("Bearer {}", ep.token),
                                            );
                                        }
                                        let _ = creq.send().await;
                                    }
                                    finish_local_job(&job_id);
                                    emit_simple(
                                        "cancelled",
                                        "cancelled",
                                        done_jobs,
                                        total_jobs,
                                        format!("Cancelled ({done_jobs}/{total_jobs} mods retranslated)"),
                                        None,
                                        None,
                                        json!({ "done": done_jobs, "total": total_jobs }),
                                    );
                                    return;
                                }

                                let _ = select(
                                    std::pin::pin!(cancel_notify.notified()),
                                    std::pin::pin!(tokio::time::sleep(Duration::from_millis(800))),
                                )
                                .await;
                                if cancel.load(Ordering::Relaxed) {
                                    continue;
                                }

                                let mut still_pending = Vec::with_capacity(pending.len());
                                for jid in pending {
                                    let mut greq =
                                        client.get(format!("{}/api/jobs/{}", ep.base_url, jid));
                                    if !ep.token.is_empty() {
                                        greq = greq.header(
                                            "Authorization",
                                            format!("Bearer {}", ep.token),
                                        );
                                    }
                                    let finished = match greq.send().await {
                                        Ok(r) if r.status().is_success() => r
                                            .json::<Value>()
                                            .await
                                            .ok()
                                            .and_then(|v| {
                                                v.get("state")
                                                    .and_then(|s| s.as_str())
                                                    .map(|s| {
                                                        matches!(s, "done" | "failed" | "cancelled")
                                                    })
                                            })
                                            .unwrap_or(true),
                                        _ => true,
                                    };
                                    if finished {
                                        done_jobs += 1;
                                    } else {
                                        still_pending.push(jid);
                                    }
                                }
                                pending = still_pending;
                                emit_simple(
                                    "running",
                                    "retranslating_doubt",
                                    done_jobs,
                                    total_jobs,
                                    format!(
                                        "Retranslating {doubt_units} flagged entries ({done_jobs}/{total_jobs} mods)..."
                                    ),
                                    None,
                                    None,
                                    json!({
                                        "doneMods": done_jobs,
                                        "totalMods": total_jobs,
                                        "doubtUnits": doubt_units,
                                    }),
                                );
                            }
                            retranslated_doubts = doubt_units;
                        }
                    }
                }
            }
        }
    }

    // If any old entries were retranslated or poisoned TM rows purged, exclude
    // our own managed patch from the covered set so all updated translations in
    // Unilang DB are pulled fresh (0-token Layer 1 reuse) into the rewritten patch.
    if retranslated_doubts > 0 || tm_purged > 0 {
        let managed_patch = patch_filename.to_ascii_lowercase();
        inputs.retain(|m| {
            let id_match = m.id.to_ascii_lowercase() == managed_patch;
            let file_match = m
                .path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_ascii_lowercase() == managed_patch)
                .unwrap_or(false);
            !(id_match || file_match)
        });
    }

    emit_simple(
        "running",
        "parsing",
        0,
        0,
        "Scanning enabled mods...".into(),
        None,
        None,
        json!({}),
    );

    let lang_for_scan = target_lang.clone();
    let game_for_scan = game_path.clone();
    let excludes_for_scan = excludes.clone();
    let (analysis, asset_scan) = match tokio::task::spawn_blocking(move || {
        let a = analyze_load_order_for_lang(&inputs, &excludes_for_scan, &lang_for_scan);
        let s = scan_extended_assets(
            Path::new(&game_for_scan),
            &inputs,
            &excludes_for_scan,
            &lang_for_scan,
        );
        (a, s)
    })
    .await
    {
        Ok(pair) => pair,
        Err(e) => {
            finish_local_job(&job_id);
            emit_simple(
                "failed",
                "failed",
                0,
                0,
                format!("Failed to parse mods: {e}"),
                None,
                Some(e.to_string()),
                json!({}),
            );
            return;
        }
    };

    let covered_by_patch = analysis.covered_by_patch;
    let kept_original_entries = analysis.kept_original_entries;
    let mut all_missing = analysis.missing;
    for (idx, au) in asset_scan.missing_units.iter().enumerate() {
        all_missing.push(KenshiStringEntry {
            mod_id: "__unilang_assets__".to_string(),
            mod_name: "RE_Kenshi / UI / Txt".to_string(),
            item_type: -1,
            id_number: idx as i32,
            string_id: au.key.clone(),
            original_name: String::new(),
            field: KenshiField::Prop(au.context.clone()),
            text: au.source.clone(),
        });
    }
    let total = all_missing.len();
    if total == 0 {
        let out_path = patch_path_for_lang(Path::new(&game_path), &target_lang);
        let covered_count = covered_by_patch.len() + asset_scan.covered_units;
        if let Err(err) = write_kenshi_patch_bundle(
            &out_path,
            &target_lang,
            &covered_by_patch,
            &kept_original_entries,
        ) {
            finish_local_job(&job_id);
            emit_simple(
                "failed",
                "failed",
                0,
                0,
                format!("Failed to write patch: {err}"),
                None,
                Some(err),
                json!({}),
            );
            return;
        }
        let _ = deploy_extended_assets(
            Path::new(&game_path),
            &target_lang,
            &asset_scan,
            &HashMap::new(),
        );
        finish_local_job(&job_id);
        let (phase, msg) = if covered_count > 0 {
            (
                "succeeded_covered",
                format!("All enabled mods are covered ({covered_count} entries preserved in {patch_filename})"),
            )
        } else {
            (
                "succeeded_none",
                "All enabled mods are already localized.".into(),
            )
        };
        emit_simple(
            "succeeded",
            phase,
            0,
            0,
            msg,
            Some(out_path.to_string_lossy().into_owned()),
            None,
            json!({ "covered": covered_count, "patch": patch_filename }),
        );
        return;
    }

    // Cross-mod source deduplication: translate each unique normalized source
    // string once, then fan translations back out to every matching mod entry.
    let mut entity_siblings: HashMap<(String, i32, String), Vec<(String, String)>> = HashMap::new();
    for entry in &all_missing {
        entity_siblings
            .entry((
                entry.mod_id.clone(),
                entry.item_type,
                entry.string_id.clone(),
            ))
            .or_default()
            .push((entry.field_type_hint(), entry.text.clone()));
    }
    let entity_siblings = Arc::new(entity_siblings);
    let mut mod_order: Vec<(String, String)> = Vec::new();
    let mut by_mod: HashMap<String, Vec<KenshiStringEntry>> = HashMap::new();
    let mut seen_norm: HashSet<String> = HashSet::new();
    for entry in &all_missing {
        let norm = normalize_source_text(&entry.text);
        if !seen_norm.insert(norm) {
            continue;
        }
        if !by_mod.contains_key(&entry.mod_id) {
            mod_order.push((entry.mod_id.clone(), entry.mod_name.clone()));
        }
        by_mod
            .entry(entry.mod_id.clone())
            .or_default()
            .push(entry.clone());
    }
    let unique_total = seen_norm.len();
    let dedup_saved = total.saturating_sub(unique_total);

    let mut queue: VecDeque<WorkBatch> = VecDeque::new();
    for (mod_id, mod_name) in mod_order {
        if let Some(entries) = by_mod.remove(&mod_id) {
            for chunk in chunk_entries_smart(entries) {
                queue.push_back(WorkBatch {
                    mod_id: mod_id.clone(),
                    mod_name: mod_name.clone(),
                    entries: chunk,
                    retries: 0,
                });
            }
        }
    }

    let shared = Arc::new(Mutex::new(StreamProgressState {
        dedup_saved,
        current_limit: UNITS_CONCURRENCY_INIT,
        ..Default::default()
    }));

    let emit_rich = |st_guard: &StreamProgressState, state: &str| {
        let elapsed = started.elapsed().as_secs_f64();
        let speed = if elapsed >= 1.0 && st_guard.done > 0 {
            (st_guard.done as f64) / elapsed
        } else {
            0.0
        };
        let eta_secs = if speed > 0.05 && unique_total > st_guard.done {
            Some(((unique_total - st_guard.done) as f64 / speed).round() as u64)
        } else {
            None
        };
        let pct = (st_guard.done * 100)
            .checked_div(unique_total)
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
                "phase": "translating",
                "phaseData": { "done": st_guard.done, "total": unique_total, "pct": pct },
                "done": st_guard.done,
                "total": unique_total,
                "concurrency": st_guard.active_mods.len().max(1),
                "concurrencyLimit": st_guard.current_limit,
                "dedupSaved": st_guard.dedup_saved,
                "activeMods": active_unique,
                "elapsedSecs": elapsed as u64,
                "speed": (speed * 10.0).round() / 10.0,
                "etaSecs": eta_secs,
                "stats": {
                    "reused": st_guard.reused,
                    "mtNew": st_guard.mt_new,
                },
                "sample": sample,
                "message": format!("Translating · {} / {} ({}%)", st_guard.done, unique_total, pct),
                "patchFilename": patch_filename,
                "patchPath": Value::Null,
                "error": Value::Null,
            }),
        );
    };

    // Two-tier adaptive concurrency event loop.
    enum BatchOutcome {
        Ok,
        RateLimited(WorkBatch),
        Fatal(String),
        Cancelled,
    }

    let mut aimd = AdaptiveConcurrency::new(UNITS_CONCURRENCY_INIT, UNITS_CONCURRENCY_MAX);
    let mut in_flight: futures_util::stream::FuturesUnordered<_> =
        futures_util::stream::FuturesUnordered::new();

    loop {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        if shared.lock().ok().and_then(|g| g.first_error.clone()).is_some() {
            break;
        }

        while in_flight.len() < aimd.limit {
            let Some(batch) = queue.pop_front() else {
                break;
            };
            let client = client.clone();
            let ep = ep.clone();
            let cancel = cancel.clone();
            let cancel_notify = cancel_notify.clone();
            let shared = shared.clone();

            if let Ok(mut st_guard) = shared.lock() {
                st_guard.current_limit = aimd.limit;
                st_guard.active_mods.push(batch.mod_name.clone());
                emit_rich(&st_guard, "running");
            }

            let siblings_ref = Arc::clone(&entity_siblings);
            let target_lang_req = target_lang.clone();
            in_flight.push(async move {
                if cancel.load(Ordering::Relaxed) {
                    return BatchOutcome::Cancelled;
                }
                let units_payload: Vec<Value> = batch
                    .entries
                    .iter()
                    .map(|e| {
                        let hint = e.field_type_hint();
                        let related: Vec<String> = siblings_ref
                            .get(&(e.mod_id.clone(), e.item_type, e.string_id.clone()))
                            .map(|list| {
                                list.iter()
                                    .filter(|(f, t)| *f != hint && t != &e.text)
                                    .take(2)
                                    .map(|(f, t)| {
                                        format!("{f}: {}", truncate_related_snippet(t, 140))
                                    })
                                    .collect()
                            })
                            .unwrap_or_default();
                        json!({
                            "key": e.unit_key(),
                            "source": e.text,
                            "fieldType": hint,
                            "related": related,
                            "existingTarget": Value::Null,
                        })
                    })
                    .collect();

                let mut active_ep = ep.clone();
                let mut auth_retried = false;
                let (status, body) = loop {
                    let mut req = client
                        .post(format!("{}/api/v1/units/translate", active_ep.base_url))
                        .json(&json!({
                            "game": "kenshi",
                            "modKey": batch.mod_id,
                            "modName": batch.mod_name,
                            "targetLang": target_lang_req,
                            "units": units_payload,
                            "options": { "useMt": use_mt },
                        }));
                    if !active_ep.token.is_empty() {
                        req = req.header("Authorization", format!("Bearer {}", active_ep.token));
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

                    let Some(resp_result) = send_res else {
                        if let Ok(mut st_guard) = shared.lock() {
                            if let Some(pos) = st_guard.active_mods.iter().position(|m| m == &batch.mod_name) {
                                st_guard.active_mods.remove(pos);
                            }
                        }
                        return BatchOutcome::Cancelled;
                    };

                    let resp = match resp_result {
                        Ok(r) => r,
                        Err(e) => {
                            if let Ok(mut st_guard) = shared.lock() {
                                if let Some(pos) = st_guard.active_mods.iter().position(|m| m == &batch.mod_name) {
                                    st_guard.active_mods.remove(pos);
                                }
                            }
                            return BatchOutcome::Fatal(format!("请求 Unilang 条目翻译接口失败：{e}"));
                        }
                    };

                    let st = resp.status();
                    if st.as_u16() == 401 && !auth_retried {
                        auth_retried = true;
                        if let Some(fresh) = find_card("unilang").and_then(|c| resolve_runtime(&c)) {
                            if !fresh.token.is_empty() && fresh.token != active_ep.token {
                                active_ep = fresh;
                                continue;
                            }
                        }
                    }

                    let b: Value = match select(
                        std::pin::pin!(cancel_notify.notified()),
                        std::pin::pin!(resp.json::<Value>()),
                    )
                    .await
                    {
                        Either::Left(_) => {
                            if let Ok(mut st_guard) = shared.lock() {
                                if let Some(pos) = st_guard.active_mods.iter().position(|m| m == &batch.mod_name) {
                                    st_guard.active_mods.remove(pos);
                                }
                            }
                            return BatchOutcome::Cancelled;
                        }
                        Either::Right((b, _)) => b.unwrap_or_else(|_| json!({})),
                    };
                    break (st, b);
                };

                let remove_active = |st_guard: &mut StreamProgressState, name: &str| {
                    if let Some(pos) = st_guard.active_mods.iter().position(|m| m == name) {
                        st_guard.active_mods.remove(pos);
                    }
                };

                if status.as_u16() == 429 {
                    if let Ok(mut st_guard) = shared.lock() {
                        remove_active(&mut st_guard, &batch.mod_name);
                    }
                    return BatchOutcome::RateLimited(batch);
                }

                if !status.is_success() {
                    if let Ok(mut st_guard) = shared.lock() {
                        remove_active(&mut st_guard, &batch.mod_name);
                    }
                    let err = body
                        .get("error")
                        .and_then(|v| v.as_str())
                        .unwrap_or("条目翻译失败")
                        .to_string();
                    return BatchOutcome::Fatal(err);
                }

                let mut by_key: HashMap<String, (String, String)> = HashMap::new();
                let mut batch_doubt_count = body
                    .get("qaSummary")
                    .and_then(|q| q.get("doubtCount"))
                    .and_then(|v| v.as_u64())
                    .map(|n| n as usize);
                let mut counted_doubts = 0usize;
                if let Some(arr) = body.get("units").and_then(|v| v.as_array()) {
                    for u in arr {
                        if u.get("doubt").and_then(|v| v.as_bool()) == Some(true) {
                            counted_doubts += 1;
                        }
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
                let batch_doubts = batch_doubt_count.take().unwrap_or(counted_doubts);
                let batch_review_url = body
                    .get("reviewUrl")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim_start_matches('/').to_string())
                    .filter(|s| !s.is_empty());

                if let Ok(mut st_guard) = shared.lock() {
                    remove_active(&mut st_guard, &batch.mod_name);
                    if batch_doubts > 0 {
                        st_guard.doubt_count += batch_doubts;
                        if st_guard.review_url.is_none() {
                            st_guard.review_url = batch_review_url;
                        }
                    }
                    for entry in batch.entries {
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
                            let norm = normalize_source_text(&entry.text);
                            st_guard.translated_by_norm.insert(norm, zh.clone());
                        }
                        st_guard.done += 1;
                    }
                }
                BatchOutcome::Ok
            });
        }

        if in_flight.is_empty() {
            break;
        }

        let outcome = match select(
            std::pin::pin!(cancel_notify.notified()),
            std::pin::pin!(in_flight.next()),
        )
        .await
        {
            Either::Left(_) => break,
            Either::Right((Some(o), _)) => o,
            Either::Right((None, _)) => break,
        };

        match outcome {
            BatchOutcome::Ok => {
                aimd.on_success();
                if let Ok(mut st_guard) = shared.lock() {
                    st_guard.current_limit = aimd.limit;
                    emit_rich(&st_guard, "running");
                }
            }
            BatchOutcome::RateLimited(mut batch) => {
                let backoff = aimd.on_rate_limit();
                if batch.retries < MAX_BATCH_RETRIES {
                    batch.retries += 1;
                    queue.push_front(batch);
                } else if let Ok(mut st_guard) = shared.lock() {
                    st_guard.first_error = Some("触发限流重试上限，请稍后再试".into());
                }
                if let Ok(mut st_guard) = shared.lock() {
                    st_guard.current_limit = aimd.limit;
                    emit_rich(&st_guard, "running");
                }
                let _ = select(
                    std::pin::pin!(cancel_notify.notified()),
                    std::pin::pin!(tokio::time::sleep(backoff)),
                )
                .await;
            }
            BatchOutcome::Fatal(err) => {
                if let Ok(mut st_guard) = shared.lock() {
                    if st_guard.first_error.is_none() {
                        st_guard.first_error = Some(err);
                    }
                }
                break;
            }
            BatchOutcome::Cancelled => break,
        }
    }

    let (done, first_error, translated_by_norm, doubt_count, review_url) = {
        let mut st_guard = shared.lock().unwrap();
        (
            st_guard.done,
            st_guard.first_error.take(),
            std::mem::take(&mut st_guard.translated_by_norm),
            st_guard.doubt_count,
            st_guard.review_url.take(),
        )
    };

    if cancel.load(Ordering::Relaxed) {
        let mut saved_patch: Option<String> = None;
        let mut saved_units = 0usize;
        if !translated_by_norm.is_empty() {
            let mut partial_pairs: Vec<(KenshiStringEntry, String)> =
                Vec::with_capacity(covered_by_patch.len() + all_missing.len());
            partial_pairs.extend(covered_by_patch);
            for entry in all_missing {
                if entry.item_type < 0 {
                    continue;
                }
                let norm = normalize_source_text(&entry.text);
                if let Some(zh) = translated_by_norm.get(&norm) {
                    partial_pairs.push((entry, zh.clone()));
                }
            }
            let out_path = patch_path_for_lang(Path::new(&game_path), &target_lang);
            if let Ok((_, written_entries)) = write_kenshi_patch_bundle(
                &out_path,
                &target_lang,
                &partial_pairs,
                &kept_original_entries,
            ) {
                saved_units = written_entries;
                saved_patch = Some(out_path.to_string_lossy().into_owned());
            }
        }
        finish_local_job(&job_id);
        let (phase, msg) = if saved_patch.is_some() {
            (
                "cancelled_saved",
                format!(
                    "Cancelled ({done}/{unique_total} done; saved {saved_units} entries to {patch_filename})"
                ),
            )
        } else {
            (
                "cancelled",
                format!("Cancelled ({done}/{unique_total} done; progress saved in Unilang TM)"),
            )
        };
        emit_simple(
            "cancelled",
            phase,
            done,
            unique_total,
            msg,
            saved_patch,
            None,
            json!({
                "done": done,
                "total": unique_total,
                "saved": saved_units,
                "patch": patch_filename,
            }),
        );
        return;
    }

    if let Some(err) = first_error {
        let mut saved_patch: Option<String> = None;
        let mut saved_units = 0usize;
        if !translated_by_norm.is_empty() {
            let mut partial_pairs: Vec<(KenshiStringEntry, String)> =
                Vec::with_capacity(covered_by_patch.len() + all_missing.len());
            partial_pairs.extend(covered_by_patch);
            for entry in all_missing {
                if entry.item_type < 0 {
                    continue;
                }
                let norm = normalize_source_text(&entry.text);
                if let Some(zh) = translated_by_norm.get(&norm) {
                    partial_pairs.push((entry, zh.clone()));
                }
            }
            let out_path = patch_path_for_lang(Path::new(&game_path), &target_lang);
            if let Ok((_, written_entries)) = write_kenshi_patch_bundle(
                &out_path,
                &target_lang,
                &partial_pairs,
                &kept_original_entries,
            ) {
                saved_units = written_entries;
                saved_patch = Some(out_path.to_string_lossy().into_owned());
            }
        }
        finish_local_job(&job_id);
        let msg = if saved_patch.is_some() {
            format!("{err} (saved {saved_units} completed entries to {patch_filename})")
        } else {
            err.clone()
        };
        emit_simple(
            "failed",
            "failed",
            done,
            unique_total,
            msg,
            saved_patch,
            Some(err),
            json!({
                "done": done,
                "total": unique_total,
                "saved": saved_units,
                "patch": patch_filename,
            }),
        );
        return;
    }

    // Fan unique translations back out to all matching mod entries, and preserve
    // valid existing overrides already carried by an enabled Unilang_ZH_Patch.mod.
    let mut translated_pairs: Vec<(KenshiStringEntry, String)> =
        Vec::with_capacity(covered_by_patch.len() + all_missing.len());
    translated_pairs.extend(covered_by_patch);
    let mut asset_tr_by_norm: HashMap<String, String> = HashMap::new();
    for entry in all_missing {
        let norm = normalize_source_text(&entry.text);
        if let Some(zh) = translated_by_norm.get(&norm) {
            if entry.item_type < 0 {
                asset_tr_by_norm.insert(normalize_asset_text(&entry.text), zh.clone());
            } else {
                translated_pairs.push((entry, zh.clone()));
            }
        }
    }

    let out_path = patch_path_for_lang(Path::new(&game_path), &target_lang);
    let (override_count, written_entries) = match write_kenshi_patch_bundle(
        &out_path,
        &target_lang,
        &translated_pairs,
        &kept_original_entries,
    ) {
        Ok(counts) => counts,
        Err(err) => {
            finish_local_job(&job_id);
            emit_simple(
                "failed",
                "failed",
                done,
                unique_total,
                format!("Failed to write patch: {err}"),
                None,
                Some(err),
                json!({}),
            );
            return;
        }
    };

    let asset_stats = match deploy_extended_assets(
        Path::new(&game_path),
        &target_lang,
        &asset_scan,
        &asset_tr_by_norm,
    ) {
        Ok(st) => st,
        Err(err) => {
            finish_local_job(&job_id);
            emit_simple(
                "failed",
                "failed",
                done,
                unique_total,
                format!("Failed to deploy extended assets: {err}"),
                Some(out_path.to_string_lossy().into_owned()),
                Some(err),
                json!({}),
            );
            return;
        }
    };

    finish_local_job(&job_id);
    emit_simple(
        "succeeded",
        "succeeded",
        done,
        unique_total,
        format!(
            "Generated {patch_filename} ({override_count} records, {written_entries} entries, {} .mo, {} .layout, {} .txt)",
            asset_stats.mo_written, asset_stats.layout_written, asset_stats.txt_written
        ),
        Some(out_path.to_string_lossy().into_owned()),
        None,
        json!({
            "patch": patch_filename,
            "records": override_count,
            "entries": written_entries,
            "moWritten": asset_stats.mo_written,
            "layoutWritten": asset_stats.layout_written,
            "txtWritten": asset_stats.txt_written,
            "doubtCount": doubt_count,
            "reviewUrl": review_url,
            "retranslatedDoubts": retranslated_doubts,
            "tmPurged": tm_purged,
        }),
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

const UNILANG_GITHUB_REPO: &str = "lurmou/Unilang";
const UNILANG_GITEE_REPO: &str = "lurmoumu/Unilang";
const UNILANG_RELEASES_URL: &str = "https://github.com/lurmou/Unilang/releases";

fn unilang_install_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|p| p.join("Unilang"))
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share"))
            })
            .map(|p| p.join("Unilang"))
    }
}

fn unilang_runtime_file() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .map(|p| p.join("Unilang").join("server.json"))
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config"))
            })
            .map(|p| p.join("Unilang").join("server.json"))
    }
}

/// Architecture family named by a release-asset filename, if any.
///
/// Multi-character spellings are folded first so `x86_64` is not also read
/// as 32-bit `x86`, and `aarch64`/`arm64` are not read as 32-bit `arm`.
fn unilang_asset_arch(lower_name: &str) -> Option<&'static str> {
    let folded = lower_name
        .replace("x86_64", " archx64 ")
        .replace("x86-64", " archx64 ")
        .replace("aarch64", " archarm64 ")
        .replace("arm64", " archarm64 ");
    let tokens: Vec<&str> = folded
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();
    let has = |names: &[&str]| tokens.iter().any(|t| names.contains(t));
    if has(&["archx64", "amd64", "x64", "win64"]) {
        Some("x86_64")
    } else if has(&["archarm64"]) {
        Some("aarch64")
    } else if has(&["x86", "i386", "i686", "win32", "32bit"]) {
        Some("x86")
    } else if has(&["armv7", "armhf", "arm"]) {
        Some("arm")
    } else {
        None
    }
}

fn pick_unilang_asset(assets: &[Value]) -> Option<(String, String)> {
    pick_unilang_asset_for(assets, cfg!(windows), std::env::consts::ARCH)
}

/// Pick the standalone Unilang binary for this platform by best match, not
/// by first match: release asset order is not a contract, so an ARM64,
/// 32-bit, updater/helper or archive asset listed before the real binary
/// must not win. The download is renamed to `unilang(.exe)` and smoke
/// tested, so a wrong pick fails the whole update (with rollback) even
/// when the correct asset is present later in the list. An asset naming a
/// different architecture than the host (`std::env::consts::ARCH`) is
/// rejected outright; the desktop shell stays a last-resort fallback, as
/// before, and auxiliary executables are never the server binary.
fn pick_unilang_asset_for(
    assets: &[Value],
    windows: bool,
    host_arch: &str,
) -> Option<(String, String)> {
    const AUXILIARY: &[&str] = &[
        "updater", "helper", "test", "tests", "debug", "setup", "installer", "symbols",
    ];
    const ARCHIVE_SUFFIXES: &[&str] = &[
        ".tar.gz", ".tgz", ".tar.xz", ".zip", ".7z", ".deb", ".rpm", ".appimage", ".sig",
        ".sha256", ".asc", ".txt", ".json", ".exe",
    ];

    let mut best: Option<(i32, String, String)> = None;
    for a in assets {
        let Some(name) = a.get("name").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(url) = a
            .get("browser_download_url")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|u| !u.is_empty())
        else {
            continue;
        };
        let lower = name.to_lowercase();
        if !lower.contains("unilang") {
            continue;
        }
        if windows {
            if !lower.ends_with(".exe") {
                continue;
            }
        } else if !lower.contains("linux")
            || ARCHIVE_SUFFIXES.iter().any(|s| lower.ends_with(s))
        {
            continue;
        }
        let tokens: Vec<&str> = lower
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|t| !t.is_empty())
            .collect();
        if tokens.iter().any(|t| AUXILIARY.contains(t)) {
            continue;
        }
        let asset_arch = unilang_asset_arch(&lower);
        if let Some(arch) = asset_arch {
            if arch != host_arch {
                continue;
            }
        }

        let mut score = 0i32;
        if lower == "unilang.exe" || lower == "unilang" {
            score += 100;
        }
        if asset_arch.is_some() {
            score += 40;
        }
        if tokens.iter().any(|t| matches!(*t, "windows" | "win" | "linux")) {
            score += 20;
        }
        if tokens.iter().any(|t| matches!(*t, "server" | "cli")) {
            score += 10;
        }
        if tokens.contains(&"desktop") {
            score -= 50;
        }
        if best.as_ref().is_none_or(|(best_score, _, _)| score > *best_score) {
            best = Some((score, name.to_string(), url.to_string()));
        }
    }
    best.map(|(_, name, url)| (name, url))
}

fn write_unilang_app_card(exe_path: &Path, version: &str) -> Result<PathBuf, String> {
    let apps_dir = ecosystem_apps_dir().ok_or_else(|| "无法定位本地应用发现目录".to_string())?;
    fs::create_dir_all(&apps_dir).map_err(|e| format!("创建发现目录失败：{e}"))?;
    let runtime_file = unilang_runtime_file()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let card = json!({
        "schemaVersion": 1,
        "id": "unilang",
        "name": "Unilang",
        "version": version.trim_start_matches('v'),
        "capabilities": [CAPABILITY_TRANSLATE_V1, CAPABILITY_UNITS_V1],
        "games": ["app-json", "barotrauma", "kenshi", "minecraft", "stellaris"],
        "runtimeFile": runtime_file,
        "headlessLaunch": {
            "exe": exe_path.to_string_lossy(),
            "args": ["serve", "--idle-exit-min", "15"]
        },
        "uiLaunch": {
            "urlTemplate": "http://127.0.0.1:{port}/{route}"
        },
        "updatedAt": now_secs
    });
    let card_path = apps_dir.join("unilang.json");
    let tmp_path = apps_dir.join("unilang.json.tmp");
    let body = serde_json::to_string_pretty(&card).map_err(|e| e.to_string())?;
    fs::write(&tmp_path, body).map_err(|e| format!("写入发现清单失败：{e}"))?;
    fs::rename(&tmp_path, &card_path).map_err(|e| format!("注册发现清单失败：{e}"))?;
    Ok(card_path)
}

fn compare_semver(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |s: &str| -> Vec<i64> {
        s.trim()
            .trim_start_matches('v')
            .split(['.', '-', '+'])
            .take(3)
            .map(|p| p.parse::<i64>().unwrap_or(0))
            .collect()
    };
    let pa = parse(a);
    let pb = parse(b);
    for i in 0..3 {
        let va = pa.get(i).copied().unwrap_or(0);
        let vb = pb.get(i).copied().unwrap_or(0);
        if va != vb {
            return va.cmp(&vb);
        }
    }
    std::cmp::Ordering::Equal
}

fn pick_unilang_sha256_url(assets: &[Value], exe_name: &str) -> Option<String> {
    let target = format!("{exe_name}.sha256").to_lowercase();
    for a in assets {
        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if name.to_lowercase() == target {
            if let Some(u) = a
                .get("browser_download_url")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|u| !u.is_empty())
            {
                return Some(u.to_string());
            }
        }
    }
    None
}

#[derive(Clone)]
struct UnilangReleaseSource {
    version: String,
    asset_name: String,
    download_url: String,
    sha256_url: Option<String>,
    releases_page: String,
    source_name: &'static str,
}

fn parse_unilang_release_item(
    release: &Value,
    releases_page: &str,
    source_name: &'static str,
) -> Option<UnilangReleaseSource> {
    if release.get("draft").and_then(|v| v.as_bool()) == Some(true)
        || release.get("prerelease").and_then(|v| v.as_bool()) == Some(true)
    {
        return None;
    }
    let version = release
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if version.is_empty() {
        return None;
    }
    let assets = release
        .get("assets")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let (asset_name, download_url) = pick_unilang_asset(&assets)?;
    let sha256_url = pick_unilang_sha256_url(&assets, &asset_name)?;
    let html_url = release
        .get("html_url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(releases_page)
        .to_string();
    Some(UnilangReleaseSource {
        version,
        asset_name,
        download_url,
        sha256_url: Some(sha256_url),
        releases_page: html_url,
        source_name,
    })
}

fn pick_best_unilang_release(
    payload: &Value,
    releases_page: &str,
    source_name: &'static str,
) -> Option<UnilangReleaseSource> {
    if let Some(arr) = payload.as_array() {
        let mut best: Option<UnilangReleaseSource> = None;
        for item in arr {
            let Some(cand) = parse_unilang_release_item(item, releases_page, source_name) else {
                continue;
            };
            let take = match &best {
                None => true,
                Some(cur) => {
                    compare_semver(&cand.version, &cur.version) == std::cmp::Ordering::Greater
                }
            };
            if take {
                best = Some(cand);
            }
        }
        return best;
    }
    parse_unilang_release_item(payload, releases_page, source_name)
}

async fn fetch_unilang_release_from(
    client: &reqwest::Client,
    api_url: &str,
    releases_page: &str,
    source_name: &'static str,
) -> Option<UnilangReleaseSource> {
    let resp = client.get(api_url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let payload: Value = resp.json().await.ok()?;
    pick_best_unilang_release(&payload, releases_page, source_name)
}

async fn resolve_unilang_sources(app: &tauri::AppHandle) -> Vec<UnilangReleaseSource> {
    let mut builder = reqwest::Client::builder()
        .user_agent("beep-kenshi-mod-manager-plus")
        .timeout(Duration::from_secs(6));
    if let Some(proxy_url) = crate::state::proxy_url(app) {
        if let Ok(proxy) = reqwest::Proxy::all(&proxy_url) {
            builder = builder.proxy(proxy);
        }
    }
    let Ok(client) = builder.build() else {
        return Vec::new();
    };
    let gh_api = format!("https://api.github.com/repos/{UNILANG_GITHUB_REPO}/releases?per_page=8");
    let gitee_api = format!(
        "https://gitee.com/api/v5/repos/{UNILANG_GITEE_REPO}/releases?page=1&per_page=8&direction=desc"
    );
    let gitee_page = format!("https://gitee.com/{UNILANG_GITEE_REPO}/releases");

    let (gh, gitee) = futures_util::future::join(
        fetch_unilang_release_from(&client, &gh_api, UNILANG_RELEASES_URL, "github"),
        fetch_unilang_release_from(&client, &gitee_api, &gitee_page, "gitee"),
    )
    .await;

    let mut out = Vec::new();
    match (gh, gitee) {
        (Some(g), Some(gt)) => {
            if compare_semver(&gt.version, &g.version) == std::cmp::Ordering::Greater {
                out.push(gt);
                out.push(g);
            } else {
                out.push(g);
                out.push(gt);
            }
        }
        (Some(g), None) => out.push(g),
        (None, Some(gt)) => out.push(gt),
        (None, None) => {}
    }
    out
}

fn detect_local_unilang_exe() -> Option<PathBuf> {
    if let Some(card) = find_card("unilang") {
        if let Some(hl) = card.headless_launch {
            let p = PathBuf::from(&hl.exe);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    let bin = if cfg!(windows) { "unilang.exe" } else { "unilang" };
    if let Some(dir) = unilang_install_dir() {
        let p = dir.join(bin);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(cur_exe) = std::env::current_exe() {
        if let Some(parent) = cur_exe.parent() {
            let p = parent.join(bin);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

#[command]
pub async fn import_local_unilang_exe(app: tauri::AppHandle) -> Value {
    use tauri_plugin_dialog::DialogExt;

    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut builder = app.dialog().file();
    #[cfg(windows)]
    {
        builder = builder.add_filter("Unilang Engine (unilang.exe)", ["exe"].as_slice());
    }
    let picked = match builder.blocking_pick_file().and_then(|p| p.into_path().ok()) {
        Some(p) => p,
        None => return json!({ "ok": false, "cancelled": true }),
    };

    // Version probing spawns the picked exe and waits for it, and the
    // install step kills a running engine and copies the file: all blocking
    // work, so keep it off the async runtime threads.
    match tokio::task::spawn_blocking(move || import_local_unilang_exe_blocking(picked)).await {
        Ok(result) => result,
        Err(e) => json!({
            "ok": false,
            "error": format!("导入任务失败：{e}"),
        }),
    }
}

fn import_local_unilang_exe_blocking(picked: PathBuf) -> Value {
    let file_name = picked
        .file_name()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if file_name.contains("desktop") {
        return json!({
            "ok": false,
            "error": "你选择的是桌面独立版（unilang-desktop.exe），直接双击即可打开窗口；若要接入 BEEP 自动翻译，请选择命令行引擎 unilang.exe。",
        });
    }

    let Some(version) = query_exe_version(&picked) else {
        return json!({
            "ok": false,
            "error": "无法识别该可执行文件的版本号，请确认选择的是 Unilang 命令行引擎（unilang.exe）。",
        });
    };

    let Some(install_dir) = unilang_install_dir() else {
        return json!({
            "ok": false,
            "error": "无法定位本地安装目录（LOCALAPPDATA）",
        });
    };
    if let Err(e) = fs::create_dir_all(&install_dir) {
        return json!({
            "ok": false,
            "error": format!("创建安装目录失败：{e}"),
        });
    }

    let bin_name = if cfg!(windows) { "unilang.exe" } else { "unilang" };
    let target_exe = install_dir.join(bin_name);
    if picked != target_exe {
        stop_running_unilang();
        if let Err(e) = fs::copy(&picked, &target_exe) {
            return json!({
                "ok": false,
                "error": format!("复制 unilang.exe 失败：{e}"),
            });
        }
    }

    if let Err(e) = write_unilang_app_card(&target_exe, &version) {
        return json!({
            "ok": false,
            "error": e,
        });
    }

    json!({
        "ok": true,
        "version": version,
        "exePath": target_exe.to_string_lossy(),
    })
}

fn query_exe_version(exe: &Path) -> Option<String> {
    let mut cmd = std::process::Command::new(exe);
    cmd.arg("--version");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let token = text
        .split_whitespace()
        .find(|t| t.trim_start_matches('v').chars().next().is_some_and(|c| c.is_ascii_digit()))?;
    Some(token.trim_start_matches('v').to_string())
}

fn stop_running_unilang() {
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("taskkill");
        cmd.args(["/IM", "unilang.exe", "/F"])
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.output();
    }
}

fn sha256_file_hex(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Fail-closed SHA-256 verification for a downloaded Unilang executable.
///
/// The binary is executed (`--version` smoke test) and registered as a
/// translation provider right after install, so "checksum unavailable"
/// must never be treated as "checksum verified": a mirror that publishes
/// no `.sha256` asset, a failed fetch, a non-success status, or an
/// unreadable/empty checksum body all reject this source, and the caller
/// falls through to the next mirror. This mirrors the self-updater's
/// refusal to install an unsigned archive (updater.rs); same-origin
/// checksums only prove the bytes match what that origin published, so a
/// publisher signature remains the stronger long-term anchor.
async fn verify_unilang_download_sha256(
    client: &reqwest::Client,
    sha256_url: Option<&str>,
    path: &Path,
) -> Result<(), String> {
    let Some(url) = sha256_url else {
        return Err("该源未发布 SHA-256 校验文件，已拒绝安装未校验的可执行文件".to_string());
    };
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("获取 SHA-256 校验文件失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "获取 SHA-256 校验文件失败：HTTP {}",
            resp.status().as_u16()
        ));
    }
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取 SHA-256 校验文件失败：{e}"))?;
    let expected = text
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_lowercase();
    if expected.is_empty() {
        return Err("SHA-256 校验文件为空，已拒绝安装未校验的可执行文件".to_string());
    }
    let actual = sha256_file_hex(path)?;
    if expected != actual {
        return Err("文件 SHA-256 校验失败".to_string());
    }
    Ok(())
}

#[command]
pub async fn check_unilang_update(app: tauri::AppHandle) -> Value {
    let local_exe = detect_local_unilang_exe();
    let current_ver = local_exe
        .as_deref()
        .and_then(query_exe_version)
        .or_else(|| {
            find_card("unilang")
                .map(|c| c.version.trim_start_matches('v').to_string())
        });
    let sources = resolve_unilang_sources(&app).await;
    let Some(best) = sources.first() else {
        return json!({
            "ok": false,
            "installed": local_exe.is_some(),
            "currentVersion": current_ver,
            "error": "无法获取 Unilang 最新版本信息（GitHub 与 Gitee 均未响应）",
            "releasesUrl": UNILANG_RELEASES_URL,
        });
    };
    let latest_clean = best.version.trim_start_matches('v').to_string();
    let has_update = match (&local_exe, &current_ver) {
        (Some(_), Some(cur)) => {
            compare_semver(&latest_clean, cur) == std::cmp::Ordering::Greater
        }
        (Some(_), None) => true,
        (None, _) => false,
    };
    json!({
        "ok": true,
        "installed": local_exe.is_some(),
        "currentVersion": current_ver,
        "latestVersion": latest_clean,
        "hasUpdate": has_update,
        "source": best.source_name,
        "releasesUrl": best.releases_page,
    })
}

#[command]
pub async fn install_unilang_extension(app: tauri::AppHandle) -> Value {
    let emit_progress = |phase: &str, received: u64, total: u64, message: &str| {
        let _ = app.emit(
            "unilang-install-progress",
            json!({
                "phase": phase,
                "received": received,
                "total": total,
                "message": message,
            }),
        );
    };

    let mut meta_builder = reqwest::Client::builder()
        .user_agent("beep-kenshi-mod-manager-plus")
        .timeout(Duration::from_secs(15));
    let mut dl_builder = reqwest::Client::builder()
        .user_agent("beep-kenshi-mod-manager-plus")
        .connect_timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::limited(4));
    if let Some(proxy_url) = crate::state::proxy_url(&app) {
        if let Ok(proxy) = reqwest::Proxy::all(&proxy_url) {
            meta_builder = meta_builder.proxy(proxy.clone());
            dl_builder = dl_builder.proxy(proxy);
        }
    }
    let (meta_client, dl_client) = match (meta_builder.build(), dl_builder.build()) {
        (Ok(mc), Ok(dc)) => (mc, dc),
        (Err(e), _) | (_, Err(e)) => {
            return json!({
                "ok": false,
                "error": format!("初始化下载客户端失败：{e}"),
                "releasesUrl": UNILANG_RELEASES_URL,
            });
        }
    };

    emit_progress("checking", 0, 0, "正在查询 Unilang 最新版本（GitHub / Gitee）…");
    let mut remaining_sources = resolve_unilang_sources(&app).await;
    if remaining_sources.is_empty() {
        return json!({
            "ok": false,
            "error": "无法连接 GitHub / Gitee 获取 Unilang 安装包，请检查网络或代理设置。",
            "releasesUrl": UNILANG_RELEASES_URL,
        });
    }

    let Some(install_dir) = unilang_install_dir() else {
        return json!({
            "ok": false,
            "error": "无法定位本地安装目录（LOCALAPPDATA）",
            "releasesUrl": UNILANG_RELEASES_URL,
        });
    };
    if let Err(e) = fs::create_dir_all(&install_dir) {
        return json!({
            "ok": false,
            "error": format!("创建安装目录失败：{e}"),
            "releasesUrl": UNILANG_RELEASES_URL,
        });
    }

    let bin_name = if cfg!(windows) { "unilang.exe" } else { "unilang" };
    let target_exe = install_dir.join(bin_name);
    let tmp_exe = install_dir.join(format!("{bin_name}.downloading"));
    let bak_exe = install_dir.join(format!("{bin_name}.bak"));

    let mut chosen_source: Option<UnilangReleaseSource> = None;
    let mut final_received: u64 = 0;
    let mut final_total: u64 = 0;
    let mut last_err = String::from("下载失败");
    let first_release_page = remaining_sources[0].releases_page.clone();

    let policy = crate::mirror::StreamPolicy::default();
    let expected_magic: Option<&[u8]> = if cfg!(windows) {
        Some(b"MZ")
    } else {
        None
    };

    while !remaining_sources.is_empty() {
        let _ = fs::remove_file(&tmp_exe);
        // Only race candidates matching the highest available version together; lower-version
        // mirrors remain in reserve if every mirror at top version fails.
        let top_ver = remaining_sources[0].version.clone();
        let tier_indices: Vec<usize> = remaining_sources
            .iter()
            .enumerate()
            .filter(|(_, s)| compare_semver(&s.version, &top_ver) == std::cmp::Ordering::Equal)
            .map(|(i, _)| i)
            .collect();
        let tier_urls: Vec<String> = tier_indices
            .iter()
            .map(|&i| remaining_sources[i].download_url.clone())
            .collect();

        emit_progress(
            "downloading",
            0,
            0,
            &format!("正在竞速连接最优源下载 {} ({})…", remaining_sources[0].asset_name, top_ver),
        );

        let warm = match crate::mirror::open_fastest_stream(&dl_client, &tier_urls, expected_magic, policy).await {
            Ok(w) => w,
            Err(e) => {
                last_err = e;
                for &idx in tier_indices.iter().rev() {
                    remaining_sources.remove(idx);
                }
                continue;
            }
        };

        let src_idx = tier_indices[warm.candidate_pos];
        let src = remaining_sources.remove(src_idx);
        let has_fallback = !remaining_sources.is_empty();
        let total_hint = warm.total_bytes;

        let asset_name_for_cb = src.asset_name.clone();
        let received = match crate::mirror::drain_stream_to_file(
            warm,
            &tmp_exe,
            has_fallback,
            policy,
            |rec, tot| emit_progress("downloading", rec, tot, &asset_name_for_cb),
        )
        .await
        {
            Ok(r) => r,
            Err(e) => {
                let _ = fs::remove_file(&tmp_exe);
                last_err = format!("{} {e}", src.source_name);
                continue;
            }
        };

        // Same-origin SHA-256 verification, fail-closed: an unavailable
        // checksum rejects this source instead of installing unverified.
        if let Err(e) = verify_unilang_download_sha256(
            &meta_client,
            src.sha256_url.as_deref(),
            &tmp_exe,
        )
        .await
        {
            let _ = fs::remove_file(&tmp_exe);
            last_err = format!("{} {e}", src.source_name);
            continue;
        }

        chosen_source = Some(src);
        final_received = received;
        final_total = total_hint;
        break;
    }

    let Some(src) = chosen_source else {
        return json!({
            "ok": false,
            "error": last_err,
            "releasesUrl": first_release_page,
        });
    };

    emit_progress("registering", final_received, final_total, "正在替换并校验 Unilang…");
    stop_running_unilang();
    let _ = fs::remove_file(&bak_exe);
    let mut had_bak = false;
    if target_exe.exists() {
        for _ in 0..4 {
            if fs::rename(&target_exe, &bak_exe).is_ok() {
                had_bak = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        if !had_bak {
            let _ = fs::remove_file(&tmp_exe);
            return json!({
                "ok": false,
                "error": "旧版 unilang.exe 正被占用，请先停止翻译任务或关闭相关进程后重试。",
                "releasesUrl": src.releases_page,
            });
        }
    }

    if let Err(e) = fs::rename(&tmp_exe, &target_exe) {
        let _ = fs::remove_file(&tmp_exe);
        if had_bak {
            let _ = fs::rename(&bak_exe, &target_exe);
        }
        return json!({
            "ok": false,
            "error": format!("替换可执行文件失败：{e}"),
            "releasesUrl": src.releases_page,
        });
    }

    // Smoke test newly installed binary; roll back if it fails to report version.
    if query_exe_version(&target_exe).is_none() {
        let _ = fs::remove_file(&target_exe);
        if had_bak {
            let _ = fs::rename(&bak_exe, &target_exe);
        }
        return json!({
            "ok": false,
            "error": "新版 unilang.exe 启动自检失败，已自动回滚到上一版本。",
            "releasesUrl": src.releases_page,
        });
    }
    if had_bak {
        let _ = fs::remove_file(&bak_exe);
    }

    let card_path = match write_unilang_app_card(&target_exe, &src.version) {
        Ok(p) => p,
        Err(e) => {
            return json!({
                "ok": false,
                "error": e,
                "releasesUrl": src.releases_page,
            });
        }
    };

    emit_progress("done", final_received, final_total, "安装完成");
    json!({
        "ok": true,
        "version": src.version,
        "source": src.source_name,
        "exePath": target_exe.to_string_lossy(),
        "cardPath": card_path.to_string_lossy(),
    })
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

    #[test]
    fn adaptive_concurrency_ramps_up_steps_down_by_one_then_halves_on_burst_429() {
        let mut aimd = AdaptiveConcurrency::new(3, 8);
        assert_eq!(aimd.limit, 3);
        aimd.on_success();
        assert_eq!(aimd.limit, 3);
        aimd.on_success();
        assert_eq!(aimd.limit, 4);
        aimd.on_success();
        aimd.on_success();
        assert_eq!(aimd.limit, 5);

        // Single 429 steps down by 1 (5 -> 4) and sets soft ceiling.
        let b1 = aimd.on_rate_limit();
        assert_eq!(aimd.limit, 4);
        assert_eq!(b1, Duration::from_secs(2));

        // Consecutive 429 halves (4 -> 2) with longer backoff.
        let b2 = aimd.on_rate_limit();
        assert_eq!(aimd.limit, 2);
        assert!(b2 > b1);
    }

    fn spawn_sha256_mock(status_line: &'static str, body: String) -> String {
        use std::io::{Read as IoRead, Write as IoWrite};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let body = body.clone();
                std::thread::spawn(move || {
                    let mut sock = stream;
                    let mut req_buf = [0u8; 1024];
                    let _ = sock.read(&mut req_buf);
                    let resp = format!(
                        "HTTP/1.1 {status_line}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = sock.write_all(resp.as_bytes());
                    let _ = sock.flush();
                });
            }
        });
        format!("http://127.0.0.1:{}/unilang.exe.sha256", addr.port())
    }

    #[test]
    fn unilang_sha256_verification_is_fail_closed() {
        let dir = std::env::temp_dir().join(format!(
            "beep-eco-sha-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("unilang.exe");
        fs::write(&exe, b"MZ fake unilang binary").unwrap();
        let good = sha256_file_hex(&exe).unwrap();

        tauri::async_runtime::block_on(async {
            let client = reqwest::Client::builder().no_proxy().build().unwrap();

            // No checksum asset published by this mirror: reject.
            assert!(
                verify_unilang_download_sha256(&client, None, &exe)
                    .await
                    .is_err()
            );

            // Checksum fetch fails (connection refused): reject, not skip.
            let dead = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let dead_url = format!(
                "http://127.0.0.1:{}/unilang.exe.sha256",
                dead.local_addr().unwrap().port()
            );
            drop(dead);
            assert!(
                verify_unilang_download_sha256(&client, Some(&dead_url), &exe)
                    .await
                    .is_err()
            );

            // Checksum endpoint returns an error status: reject.
            let not_found = spawn_sha256_mock("404 Not Found", "not found".to_string());
            assert!(
                verify_unilang_download_sha256(&client, Some(&not_found), &exe)
                    .await
                    .is_err()
            );

            // Empty checksum body: reject.
            let empty = spawn_sha256_mock("200 OK", String::new());
            assert!(
                verify_unilang_download_sha256(&client, Some(&empty), &exe)
                    .await
                    .is_err()
            );

            // Mismatched checksum: reject.
            let wrong = spawn_sha256_mock("200 OK", "0".repeat(64));
            assert!(
                verify_unilang_download_sha256(&client, Some(&wrong), &exe)
                    .await
                    .is_err()
            );

            // Matching checksum (sha256sum-style body): accept.
            let ok = spawn_sha256_mock("200 OK", format!("{good}  unilang.exe\n"));
            assert!(
                verify_unilang_download_sha256(&client, Some(&ok), &exe)
                    .await
                    .is_ok()
            );
        });

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pick_best_unilang_release_skips_incomplete_and_picks_highest_semver() {
        let exe_name = if cfg!(windows) {
            "unilang.exe"
        } else {
            "unilang-linux-x64"
        };
        let sha_name = format!("{exe_name}.sha256");

        // Simulates Gitee where v0.2.0 only has source tarballs (failed sync),
        // while v0.1.0 has both the binary and its .sha256 checksum.
        let payload = serde_json::json!([
            {
                "tag_name": "v0.3.0-beta.1",
                "prerelease": true,
                "assets": [
                    { "name": exe_name, "browser_download_url": "https://example.test/0.3.0/exe" },
                    { "name": sha_name, "browser_download_url": "https://example.test/0.3.0/sha" }
                ]
            },
            {
                "tag_name": "v0.2.0",
                "draft": false,
                "prerelease": false,
                "assets": [
                    { "name": "v0.2.0.zip", "browser_download_url": "https://example.test/0.2.0/src.zip" }
                ]
            },
            {
                "tag_name": "v0.1.5",
                "assets": [
                    { "name": exe_name, "browser_download_url": "https://example.test/0.1.5/exe" }
                ]
            },
            {
                "tag_name": "v0.1.0",
                "html_url": "https://example.test/releases/v0.1.0",
                "assets": [
                    { "name": exe_name, "browser_download_url": "https://example.test/0.1.0/exe" },
                    { "name": sha_name, "browser_download_url": "https://example.test/0.1.0/sha" }
                ]
            },
            {
                "tag_name": "v0.0.9",
                "assets": [
                    { "name": exe_name, "browser_download_url": "https://example.test/0.0.9/exe" },
                    { "name": sha_name, "browser_download_url": "https://example.test/0.0.9/sha" }
                ]
            }
        ]);

        let picked = pick_best_unilang_release(&payload, "https://example.test/releases", "Gitee")
            .expect("should fall back to complete v0.1.0");
        assert_eq!(picked.version, "v0.1.0");
        assert_eq!(picked.download_url, "https://example.test/0.1.0/exe");
        assert_eq!(
            picked.sha256_url.as_deref(),
            Some("https://example.test/0.1.0/sha")
        );
        assert_eq!(picked.releases_page, "https://example.test/releases/v0.1.0");
    }

    #[test]
    fn import_local_unilang_rejects_desktop_build_and_unreadable_exe() {
        let desktop = import_local_unilang_exe_blocking(PathBuf::from("unilang-desktop.exe"));
        assert_eq!(desktop["ok"], false);
        assert!(desktop["error"].as_str().unwrap().contains("桌面独立版"));

        let missing = import_local_unilang_exe_blocking(PathBuf::from(
            "beep-test-nonexistent-unilang.exe",
        ));
        assert_eq!(missing["ok"], false);
        assert!(missing["error"].as_str().unwrap().contains("无法识别"));
    }

    #[test]
    fn pick_unilang_asset_prefers_host_binary_over_first_listed_lookalikes() {
        let assets = |pairs: &[(&str, &str)]| -> Vec<Value> {
            pairs
                .iter()
                .map(|(name, url)| {
                    serde_json::json!({ "name": name, "browser_download_url": url })
                })
                .collect()
        };
        let pick = |pairs: &[(&str, &str)], windows: bool, arch: &str| {
            pick_unilang_asset_for(&assets(pairs), windows, arch).map(|(name, _)| name)
        };

        // Healthy shapes, including the current release layout
        // (desktop shell listed before the standalone binary).
        assert_eq!(
            pick(
                &[
                    ("unilang-desktop.exe", "u1"),
                    ("unilang-desktop.exe.sha256", "u2"),
                    ("unilang.exe", "u3"),
                    ("unilang.exe.sha256", "u4"),
                ],
                true,
                "x86_64"
            )
            .as_deref(),
            Some("unilang.exe")
        );
        assert_eq!(
            pick(&[("unilang-linux-x64", "u1")], false, "x86_64").as_deref(),
            Some("unilang-linux-x64")
        );
        // Desktop shell remains the fallback when it is the only exe.
        assert_eq!(
            pick(&[("unilang-desktop.exe", "u1")], true, "x86_64").as_deref(),
            Some("unilang-desktop.exe")
        );

        // Wrong-architecture and auxiliary executables listed first must
        // not shadow the host binary listed later.
        for lookalike in [
            "unilang-windows-arm64.exe",
            "unilang-windows-aarch64.exe",
            "unilang-windows-x86.exe",
            "unilang-windows-i686.exe",
            "unilang-updater.exe",
            "unilang-helper.exe",
            "unilang-test.exe",
            "unilang-setup.exe",
        ] {
            assert_eq!(
                pick(
                    &[(lookalike, "u1"), ("unilang.exe", "u2")],
                    true,
                    "x86_64"
                )
                .as_deref(),
                Some("unilang.exe"),
                "{lookalike} must not win over unilang.exe"
            );
        }
        // x86_64 spelling is 64-bit, not 32-bit x86; an ARM64 host picks
        // the ARM64 asset over a generic one.
        assert_eq!(
            pick(
                &[
                    ("unilang-windows-x86_64.exe", "u1"),
                    ("unilang-windows.exe", "u2")
                ],
                true,
                "x86_64"
            )
            .as_deref(),
            Some("unilang-windows-x86_64.exe")
        );
        assert_eq!(
            pick(
                &[
                    ("unilang-windows-x64.exe", "u1"),
                    ("unilang-windows-arm64.exe", "u2")
                ],
                true,
                "aarch64"
            )
            .as_deref(),
            Some("unilang-windows-arm64.exe")
        );
        // Only a wrong-architecture asset: no pick, rather than a
        // download that can only fail its smoke test.
        assert_eq!(
            pick(&[("unilang-windows-arm64.exe", "u1")], true, "x86_64"),
            None
        );
        // An empty download URL does not count as a candidate.
        assert_eq!(
            pick(
                &[("unilang.exe", ""), ("unilang-windows-x64.exe", "u2")],
                true,
                "x86_64"
            )
            .as_deref(),
            Some("unilang-windows-x64.exe")
        );

        // Linux: archives, packages and wrong-arch binaries listed first
        // must not shadow the plain host binary.
        for lookalike in [
            "unilang-linux-arm64",
            "unilang-linux-x86_64.tar.gz",
            "unilang-linux-amd64.deb",
            "unilang-linux-x86_64.zip",
            "unilang-linux-x86_64.sha256",
        ] {
            assert_eq!(
                pick(
                    &[(lookalike, "u1"), ("unilang-linux-x86_64", "u2")],
                    false,
                    "x86_64"
                )
                .as_deref(),
                Some("unilang-linux-x86_64"),
                "{lookalike} must not win over the plain binary"
            );
        }
    }

    #[test]
    fn pick_unilang_sha256_url_skips_empty_urls() {
        let assets = vec![
            serde_json::json!({ "name": "unilang.exe.sha256", "browser_download_url": "" }),
            serde_json::json!({ "name": "unilang.exe.sha256", "browser_download_url": "https://example.test/sha" }),
        ];
        assert_eq!(
            pick_unilang_sha256_url(&assets, "unilang.exe").as_deref(),
            Some("https://example.test/sha")
        );
    }
}
