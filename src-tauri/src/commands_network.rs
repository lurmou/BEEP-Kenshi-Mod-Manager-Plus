//! Port of lib/steam-api.js: Steam Workshop detail fetches via the public Web API.
//! The HTTP(S) proxy configured in config.json is applied, mirroring lib/network.js.

use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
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
        return json!({ "ok": false, "errorCode": "no_proxy", "error": "No proxy configured" });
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

fn parse_steam_collection_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Some(trimmed.to_string());
    }
    for marker in ["?id=", "&id=", "CommunityFilePage/"] {
        if let Some(pos) = trimmed.find(marker) {
            let rest = &trimmed[pos + marker.len()..];
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if !digits.is_empty() {
                return Some(digits);
            }
        }
    }
    None
}

/// Fetch a Steam Workshop collection (title + ordered child mod list) via
/// Steam's public `GetCollectionDetails` + `GetPublishedFileDetails` APIs.
#[command]
pub async fn fetch_steam_collection(app: tauri::AppHandle, input: String) -> Value {
    let Some(collection_id) = parse_steam_collection_id(&input) else {
        return json!({
            "ok": false,
            "errorCode": "invalid_url",
            "error": "Invalid Steam Workshop collection URL or ID"
        });
    };

    let client = match build_client(&app) {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "error": e }),
    };

    let col_body = format!("collectioncount=1&publishedfileids[0]={collection_id}");
    let col_resp = match client
        .post("https://api.steampowered.com/ISteamRemoteStorage/GetCollectionDetails/v1/")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(col_body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return json!({
                "ok": false,
                "errorCode": "request_failed",
                "errorDetail": e.to_string(),
                "error": format!("Steam request failed: {e}")
            })
        }
    };

    let col_json: Value = match col_resp.json().await {
        Ok(v) => v,
        Err(e) => {
            return json!({
                "ok": false,
                "errorCode": "invalid_response",
                "errorDetail": e.to_string(),
                "error": format!("Invalid Steam response: {e}")
            })
        }
    };

    let Some(details) = col_json
        .pointer("/response/collectiondetails/0")
        .filter(|d| d.get("result").and_then(|v| v.as_i64()) == Some(1))
    else {
        return json!({
            "ok": false,
            "errorCode": "not_found_or_private",
            "error": "Collection not found or is private"
        });
    };

    let child_ids: Vec<String> = details
        .get("children")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|c| c.get("filetype").and_then(|v| v.as_i64()).unwrap_or(0) == 0)
                .filter_map(|c| c.get("publishedfileid").and_then(|v| v.as_str()))
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();

    if child_ids.is_empty() {
        return json!({
            "ok": false,
            "errorCode": "empty_collection",
            "error": "Collection contains no Workshop items"
        });
    }

    let mut query_ids = Vec::with_capacity(child_ids.len() + 1);
    query_ids.push(collection_id.clone());
    query_ids.extend(child_ids.iter().cloned());

    #[derive(Clone, Default)]
    struct ItemMeta {
        title: String,
        preview: String,
        file_size: u64,
        time_updated: i64,
        subscriptions: u64,
        tags: Vec<String>,
    }

    let mut meta_map: HashMap<String, ItemMeta> = HashMap::new();
    for chunk in query_ids.chunks(100) {
        let mut form = format!("itemcount={}", chunk.len());
        for (i, id) in chunk.iter().enumerate() {
            form.push_str(&format!("&publishedfileids[{i}]={id}"));
        }
        if let Ok(resp) = client
            .post("https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(form)
            .send()
            .await
        {
            if let Ok(v) = resp.json::<Value>().await {
                if let Some(items) = v
                    .pointer("/response/publishedfiledetails")
                    .and_then(|x| x.as_array())
                {
                    for item in items {
                        if let Some(id) = item.get("publishedfileid").and_then(|x| x.as_str()) {
                            let title = item
                                .get("title")
                                .and_then(|x| x.as_str())
                                .unwrap_or("")
                                .trim()
                                .to_string();
                            let preview = item
                                .get("preview_url")
                                .and_then(|x| x.as_str())
                                .unwrap_or("")
                                .to_string();
                            let file_size = item
                                .get("file_size")
                                .and_then(|x| {
                                    x.as_u64()
                                        .or_else(|| x.as_str().and_then(|s| s.parse::<u64>().ok()))
                                })
                                .unwrap_or(0);
                            let time_updated = item
                                .get("time_updated")
                                .and_then(|x| {
                                    x.as_i64()
                                        .or_else(|| x.as_str().and_then(|s| s.parse::<i64>().ok()))
                                })
                                .unwrap_or(0);
                            let subscriptions = item
                                .get("subscriptions")
                                .and_then(|x| {
                                    x.as_u64()
                                        .or_else(|| x.as_str().and_then(|s| s.parse::<u64>().ok()))
                                })
                                .unwrap_or(0);
                            let tags: Vec<String> = item
                                .get("tags")
                                .and_then(|x| x.as_array())
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|t| t.get("tag").and_then(|s| s.as_str()))
                                        .map(|s| s.trim().to_string())
                                        .filter(|s| !s.is_empty())
                                        .take(3)
                                        .collect()
                                })
                                .unwrap_or_default();
                            meta_map.insert(
                                id.to_string(),
                                ItemMeta {
                                    title,
                                    preview,
                                    file_size,
                                    time_updated,
                                    subscriptions,
                                    tags,
                                },
                            );
                        }
                    }
                }
            }
        }
    }

    let col_meta = meta_map.get(&collection_id).cloned().unwrap_or_default();
    let collection_title = if col_meta.title.is_empty() {
        format!("Collection {collection_id}")
    } else {
        col_meta.title.clone()
    };

    let mut total_size: u64 = 0;
    let items: Vec<Value> = child_ids
        .into_iter()
        .map(|id| {
            let meta = meta_map.get(&id).cloned().unwrap_or_default();
            total_size = total_size.saturating_add(meta.file_size);
            let display_title = if meta.title.is_empty() {
                format!("Workshop #{id}")
            } else {
                meta.title
            };
            json!({
                "workshopId": id,
                "title": display_title,
                "previewUrl": meta.preview,
                "fileSize": meta.file_size,
                "timeUpdated": meta.time_updated,
                "subscriptions": meta.subscriptions,
                "tags": meta.tags,
                "url": format!("https://steamcommunity.com/sharedfiles/filedetails/?id={id}"),
            })
        })
        .collect();

    json!({
        "ok": true,
        "collectionId": collection_id,
        "title": collection_title,
        "totalSize": total_size,
        "timeUpdated": col_meta.time_updated,
        "subscriptions": col_meta.subscriptions,
        "url": format!("https://steamcommunity.com/sharedfiles/filedetails/?id={collection_id}"),
        "items": items,
    })
}

const WORKSHOP_DETAILS_BATCH_SIZE: usize = 100;

fn chunk_ids<T>(items: &[T], chunk_size: usize) -> Vec<&[T]> {
    if items.is_empty() || chunk_size == 0 {
        return Vec::new();
    }
    items.chunks(chunk_size).collect()
}

const STEAM_WORKSHOP_DETAILS_ENDPOINT: &str =
    "https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/";

async fn fetch_workshop_details_at(
    client: &reqwest::Client,
    endpoint: &str,
    workshop_ids: &[String],
) -> Value {
    let mut result = HashMap::new();
    for (batch_idx, chunk) in chunk_ids(workshop_ids, WORKSHOP_DETAILS_BATCH_SIZE)
        .into_iter()
        .enumerate()
    {
        // Form body: itemcount=N&publishedfileids[0]=ID...
        let mut form = format!("itemcount={}", chunk.len());
        for (i, id) in chunk.iter().enumerate() {
            form.push_str(&format!("&publishedfileids[{}]={}", i, id));
        }

        let response = client
            .post(endpoint)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(form)
            .send()
            .await;

        let json: Value = match response {
            Ok(resp) => match resp.json().await {
                Ok(j) => j,
                Err(err) => {
                    log::warn!("fetch_workshop_details batch {} parse failed: {}", batch_idx, err);
                    continue;
                }
            },
            Err(err) => {
                log::warn!("fetch_workshop_details batch {} request failed: {}", batch_idx, err);
                continue;
            }
        };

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
    }
    Value::Object(result.into_iter().collect())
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

    fetch_workshop_details_at(&client, STEAM_WORKSHOP_DETAILS_ENDPOINT, &workshop_ids).await
}

// ---------------------------------------------------------------------------
// Missing dependency auto-finder (Steam Workshop RequiredItems + Browse search)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingDepRequest {
    pub dep_filename: String,
    #[serde(default)]
    pub parent_workshop_ids: Vec<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct WorkshopHit {
    id: String,
    title: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DepCandidate {
    id: String,
    title: String,
    url: String,
    steam_url: String,
    source: &'static str,
    confidence: &'static str,
}

fn required_items_cache() -> &'static Mutex<HashMap<String, Vec<WorkshopHit>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Vec<WorkshopHit>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn search_cache() -> &'static Mutex<HashMap<String, Vec<WorkshopHit>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Vec<WorkshopHit>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn percent_encode_query(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for byte in s.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", byte)),
        }
    }
    out
}

/// The character an HTML numeric character reference stands for. The value
/// is not the code point verbatim: 0, surrogates and anything above
/// U+10FFFF decode to U+FFFD, 0x0D decodes to LF, and the C1 range
/// 0x80..=0x9F is remapped through Windows-1252 (`&#128;` is the euro
/// sign, `&#150;` an en dash; five values have no mapping and stay control
/// characters). Passing the number through `char::from_u32` instead put a
/// NUL into Workshop titles for `&#0;`, leaked the literal reference for
/// surrogates, and left C1 controls where the page shows punctuation.
fn numeric_reference_char(entity: &str) -> Option<char> {
    let (digits, radix) = match entity
        .strip_prefix("#x")
        .or_else(|| entity.strip_prefix("#X"))
    {
        Some(hex) => (hex, 16),
        None => (entity.strip_prefix('#')?, 10),
    };
    if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
        return None;
    }
    // Saturating accumulation: arbitrarily long digit strings (or long
    // leading-zero runs) must not overflow into a parse failure that leaks
    // the literal reference into the title.
    let mut value: u32 = 0;
    for c in digits.chars() {
        let digit = c.to_digit(radix)?;
        value = value
            .saturating_mul(radix)
            .saturating_add(digit)
            .min(0x11_0000);
    }
    const WINDOWS_1252_C1: [u32; 32] = [
        0x20AC, 0, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039,
        0x0152, 0, 0x017D, 0, 0, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC,
        0x2122, 0x0161, 0x203A, 0x0153, 0, 0x017E, 0x0178,
    ];
    let mapped = match value {
        0 | 0xD800..=0xDFFF => 0xFFFD,
        0x0D => 0x0A,
        0x80..=0x9F => {
            let repaired = WINDOWS_1252_C1[(value - 0x80) as usize];
            if repaired == 0 {
                value
            } else {
                repaired
            }
        }
        v if v > 0x10_FFFF => 0xFFFD,
        v => v,
    };
    char::from_u32(mapped)
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        // A reference candidate is an alphanumeric/`#` run closed by `;`.
        // Scanning to the next `;` however far away let a bare `&` pair
        // with a semicolon sentences later; bounding the candidate keeps
        // literal ampersands literal and the scan linear.
        let candidate_len = rest[1..]
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '#'))
            .unwrap_or(rest.len() - 1);
        let entity = &rest[1..1 + candidate_len];
        let closed = rest[1 + candidate_len..].starts_with(';');
        let decoded = if closed && !entity.is_empty() {
            match entity {
                // AMP/LT/GT/QUOT are the uppercase forms the HTML standard
                // defines; APOS/NBSP have no uppercase form and stay literal.
                "amp" | "AMP" => Some('&'),
                "lt" | "LT" => Some('<'),
                "gt" | "GT" => Some('>'),
                "quot" | "QUOT" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ if entity.starts_with('#') => numeric_reference_char(entity),
                _ => None,
            }
        } else {
            None
        };
        if let Some(ch) = decoded {
            out.push(ch);
            rest = &rest[candidate_len + 2..];
            continue;
        }
        out.push('&');
        rest = &rest[1..];
    }
    out.push_str(rest);
    out
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    decode_html_entities(&out).trim().to_string()
}

/// Largest char boundary at or before `cap` bytes. Slicing a `str` at a
/// non-boundary byte index panics, so byte caps over arbitrary HTML must be
/// floored to a boundary first (a multibyte char can straddle the cap).
fn floor_char_boundary(s: &str, cap: usize) -> usize {
    let mut end = cap.min(s.len());
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    end
}

fn extract_id_param(s: &str) -> Option<String> {
    let pos = s.find("?id=").or_else(|| s.find("&id="))?;
    let digits: String = s[pos + 4..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.is_empty() {
        None
    } else {
        Some(digits)
    }
}

/// Parse Steam Workshop's `id="RequiredItems"` HTML block into (id, title) pairs.
fn parse_required_items_html(html: &str) -> Vec<WorkshopHit> {
    let Some(start) = html
        .find("id=\"RequiredItems\"")
        .or_else(|| html.find("id='RequiredItems'"))
    else {
        return Vec::new();
    };
    let slice = &html[start..];
    // RequiredItems sits in a sidebar panel; stop at the next panel or script
    // boundary so we never pick up unrelated links further down the page.
    // The boundary is whichever marker appears first in the page, not the
    // first marker in this list that appears anywhere after the block.
    let end = ["class=\"panel\"", "class=\"rightDetailsBlock\"", "<script"]
        .iter()
        .filter_map(|marker| slice.find(marker))
        .min()
        .unwrap_or_else(|| floor_char_boundary(slice, 32 * 1024));
    let block = &slice[..end];

    let mut items = Vec::new();
    let mut seen = HashSet::new();
    let mut cursor = block;
    while let Some(a_pos) = cursor.find("<a ") {
        cursor = &cursor[a_pos..];
        let Some(a_end) = cursor.find("</a>") else {
            break;
        };
        let anchor = &cursor[..a_end + 4];
        cursor = &cursor[a_end + 4..];

        if !anchor.contains("filedetails/?id=") {
            continue;
        }
        let Some(id) = extract_id_param(anchor) else {
            continue;
        };
        if !seen.insert(id.clone()) {
            continue;
        }
        let title = if let Some(div_pos) = anchor.find("requiredItem") {
            let after = &anchor[div_pos..];
            if let Some(gt) = after.find('>') {
                let inner = &after[gt + 1..];
                let inner_end = inner.find("</div>").unwrap_or(inner.len());
                strip_html_tags(&inner[..inner_end])
            } else {
                strip_html_tags(anchor)
            }
        } else {
            strip_html_tags(anchor)
        };
        if !title.is_empty() {
            items.push(WorkshopHit { id, title });
        }
    }
    items
}

/// Parse Steam Workshop browse/search HTML into (id, title) pairs.
fn parse_workshop_search_html(html: &str) -> Vec<WorkshopHit> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    let mut cursor = html;
    while let Some(item_pos) = cursor.find("class=\"workshopItem\"") {
        cursor = &cursor[item_pos + 20..];
        let next_item = cursor
            .find("class=\"workshopItem\"")
            .unwrap_or_else(|| floor_char_boundary(cursor, 8192));
        let card = &cursor[..next_item];

        let id = card
            .find("data-publishedfileid=\"")
            .and_then(|pos| {
                let after = &card[pos + 22..];
                let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
                if digits.is_empty() {
                    None
                } else {
                    Some(digits)
                }
            })
            .or_else(|| extract_id_param(card));

        let Some(id) = id else {
            continue;
        };
        if !seen.insert(id.clone()) {
            continue;
        }

        let title = card
            .find("workshopItemTitle")
            .and_then(|pos| {
                let after = &card[pos..];
                let gt = after.find('>')?;
                let inner = &after[gt + 1..];
                let end = inner.find("</div>").unwrap_or(inner.len());
                Some(strip_html_tags(&inner[..end]))
            })
            .unwrap_or_default();

        if !title.is_empty() {
            items.push(WorkshopHit { id, title });
            if items.len() >= 10 {
                break;
            }
        }
    }
    items
}

fn dep_stem(dep_filename: &str) -> String {
    let trimmed = dep_filename.trim();
    // Compare the trailing bytes, not a str slice: `&trimmed[len - 4..]`
    // panics when len - 4 falls inside a multibyte char (a Chinese dep name
    // without the ".mod" suffix). Once the last four bytes are ASCII ".mod",
    // len - 4 is a char boundary and slicing there is safe.
    let bytes = trimmed.as_bytes();
    let without_ext = if bytes.len() >= 4 && bytes[bytes.len() - 4..].eq_ignore_ascii_case(b".mod")
    {
        &trimmed[..trimmed.len() - 4]
    } else {
        trimmed
    };
    without_ext.replace(['_', '-'], " ").trim().to_string()
}

fn normalize_tokens(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|tok| !tok.is_empty())
        .map(|tok| tok.to_string())
        .collect()
}

/// Score how well a Workshop item title matches a missing `.mod` filename stem.
/// Returns 0..=100.
fn score_match(dep_stem: &str, candidate_title: &str) -> u32 {
    let norm_dep: String = dep_stem
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect();
    let norm_title: String = candidate_title
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect();
    if norm_dep.is_empty() || norm_title.is_empty() {
        return 0;
    }
    if norm_dep == norm_title {
        return 100;
    }
    if contains_at_token_boundaries(&norm_dep, candidate_title)
        || contains_at_token_boundaries(&norm_title, dep_stem)
    {
        return 85;
    }
    let dep_tokens: HashSet<String> = normalize_tokens(dep_stem).into_iter().collect();
    let title_tokens: HashSet<String> = normalize_tokens(candidate_title).into_iter().collect();
    if dep_tokens.is_empty() || title_tokens.is_empty() {
        return 0;
    }
    let overlap = dep_tokens.intersection(&title_tokens).count();
    if overlap == 0 {
        return 0;
    }
    let recall = (overlap as f64) / (dep_tokens.len() as f64);
    let precision = (overlap as f64) / (title_tokens.len() as f64);
    ((recall * 0.7 + precision * 0.3) * 80.0).round() as u32
}

/// Whether `short_norm` (already lowercased, alphanumeric-only) occurs in
/// `long_text` aligned to whole tokens. A raw substring check scores "UI"
/// inside "Guide" or "Dark" inside "Darkness" as a strong match; requiring
/// the occurrence to start and end on token boundaries keeps "UI" in
/// "UI Overhaul" and "Dark UI" in "Dark UI - Updated" strong without those
/// false positives. CJK text has no spaces to tokenize on, so a multi-char
/// CJK needle keeps plain substring semantics; a single CJK character is
/// too broad and must still align to a token. Hangul counts as CJK here:
/// Korean titles commonly compound without spaces (전투강화팩), so a
/// multi-syllable needle gets the same substring semantics as Han/kana.
fn contains_at_token_boundaries(short_norm: &str, long_text: &str) -> bool {
    let long_norm: String = long_text
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect();
    let has_cjk = short_norm.chars().any(|c| {
        matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{ac00}'..='\u{d7a3}' | '\u{1100}'..='\u{11ff}' | '\u{3130}'..='\u{318f}')
    });
    if has_cjk && short_norm.chars().count() >= 2 {
        return long_norm.contains(short_norm);
    }
    let mut starts = HashSet::new();
    let mut ends = HashSet::new();
    let mut offset = 0;
    for token in normalize_tokens(long_text) {
        starts.insert(offset);
        offset += token.len();
        ends.insert(offset);
    }
    long_norm
        .match_indices(short_norm)
        .any(|(start, _)| starts.contains(&start) && ends.contains(&(start + short_norm.len())))
}

fn make_candidate(hit: &WorkshopHit, source: &'static str, confidence: &'static str) -> DepCandidate {
    DepCandidate {
        id: hit.id.clone(),
        title: hit.title.clone(),
        url: format!("https://steamcommunity.com/sharedfiles/filedetails/?id={}", hit.id),
        steam_url: format!("steam://url/CommunityFilePage/{}", hit.id),
        source,
        confidence,
    }
}

async fn fetch_required_items(
    client: &reqwest::Client,
    parent_id: &str,
) -> Result<Vec<WorkshopHit>, String> {
    if let Ok(cache) = required_items_cache().lock() {
        if let Some(hit) = cache.get(parent_id) {
            return Ok(hit.clone());
        }
    }
    let url = format!(
        "https://steamcommunity.com/sharedfiles/filedetails/?id={}",
        parent_id
    );
    let html = client
        .get(&url)
        .header("Accept-Language", "en-US,en;q=0.9")
        .send()
        .await
        .map_err(|e| e.to_string())?
        // An HTTP error page parses to zero hits; without this it would be
        // cached as a legitimate empty result for the whole session.
        .error_for_status()
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let parsed = parse_required_items_html(&html);
    if let Ok(mut cache) = required_items_cache().lock() {
        cache.insert(parent_id.to_string(), parsed.clone());
    }
    Ok(parsed)
}

async fn search_workshop_items(
    client: &reqwest::Client,
    query: &str,
) -> Result<Vec<WorkshopHit>, String> {
    let key = query.to_lowercase();
    if let Ok(cache) = search_cache().lock() {
        if let Some(hit) = cache.get(&key) {
            return Ok(hit.clone());
        }
    }
    let url = format!(
        "https://steamcommunity.com/workshop/browse/?appid=233860&searchtext={}&browsesort=textsearch&section=readytouseitems",
        percent_encode_query(query)
    );
    let html = client
        .get(&url)
        .header("Accept-Language", "en-US,en;q=0.9")
        .send()
        .await
        .map_err(|e| e.to_string())?
        // An HTTP error page parses to zero hits; without this it would be
        // cached as a legitimate empty result for the whole session.
        .error_for_status()
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let parsed = parse_workshop_search_html(&html);
    if let Ok(mut cache) = search_cache().lock() {
        cache.insert(key, parsed.clone());
    }
    Ok(parsed)
}

/// Resolve missing `.mod` dependencies to Steam Workshop pages.
///
/// Strategy:
/// 1. Fetch each parent Workshop mod's page once and parse its author-declared
///    `RequiredItems` block (highest precision).
/// 2. Fall back to Steam Workshop text search (`appid=233860`) for dependencies
///    without a strong RequiredItems match (e.g., local mods or unlisted deps).
#[command]
pub async fn find_missing_dependencies(
    app: tauri::AppHandle,
    requests: Vec<MissingDepRequest>,
) -> Value {
    if requests.is_empty() {
        return json!({ "results": {}, "error": null });
    }
    let client = match build_client(&app) {
        Ok(c) => c,
        Err(e) => return json!({ "results": {}, "error": e }),
    };

    // Deduplicate parent Workshop IDs across all missing dependencies.
    let mut parent_ids: Vec<String> = Vec::new();
    let mut seen_parents = HashSet::new();
    for req in &requests {
        for pid in &req.parent_workshop_ids {
            if !pid.is_empty() && pid.chars().all(|c| c.is_ascii_digit()) && seen_parents.insert(pid.clone()) {
                parent_ids.push(pid.clone());
            }
        }
    }

    let mut parent_required: HashMap<String, Vec<WorkshopHit>> = HashMap::new();
    let mut network_error: Option<String> = None;

    let fetched_parents: Vec<(String, Result<Vec<WorkshopHit>, String>)> = stream::iter(parent_ids)
        .map(|pid| {
            let client = client.clone();
            async move {
                let res = fetch_required_items(&client, &pid).await;
                (pid, res)
            }
        })
        .buffer_unordered(4)
        .collect()
        .await;

    for (pid, res) in fetched_parents {
        match res {
            Ok(items) => {
                parent_required.insert(pid, items);
            }
            Err(e) => {
                if network_error.is_none() {
                    network_error = Some(e);
                }
            }
        }
    }

    // First pass: match against RequiredItems; collect deps that still need search.
    let mut candidates_by_dep: HashMap<String, Vec<DepCandidate>> = HashMap::new();
    let mut needs_search: Vec<(String, String)> = Vec::new();

    for req in &requests {
        let stem = dep_stem(&req.dep_filename);
        let mut req_hits: Vec<(u32, WorkshopHit)> = Vec::new();
        let mut seen_ids = HashSet::new();
        for pid in &req.parent_workshop_ids {
            if let Some(items) = parent_required.get(pid) {
                for item in items {
                    if seen_ids.insert(item.id.clone()) {
                        let score = score_match(&stem, &item.title);
                        req_hits.push((score, item.clone()));
                    }
                }
            }
        }
        req_hits.sort_by_key(|hit| std::cmp::Reverse(hit.0));

        let best_score = req_hits.first().map(|(s, _)| *s).unwrap_or(0);
        let mut list = Vec::new();
        for (score, hit) in req_hits.into_iter().take(4) {
            let conf = if score >= 70 {
                "high"
            } else if score >= 35 {
                "medium"
            } else {
                "low"
            };
            list.push(make_candidate(&hit, "requiredItem", conf));
        }

        // If no RequiredItem matched strongly, also run a Workshop search.
        if best_score < 60 && !stem.is_empty() {
            needs_search.push((req.dep_filename.clone(), stem));
        }
        candidates_by_dep.insert(req.dep_filename.clone(), list);
    }

    let search_results: Vec<(String, String, Result<Vec<WorkshopHit>, String>)> =
        stream::iter(needs_search)
            .map(|(dep_filename, stem)| {
                let client = client.clone();
                async move {
                    let res = search_workshop_items(&client, &stem).await;
                    (dep_filename, stem, res)
                }
            })
            .buffer_unordered(3)
            .collect()
            .await;

    for (dep_filename, stem, res) in search_results {
        match res {
            Ok(hits) => {
                let entry = candidates_by_dep.entry(dep_filename).or_default();
                let mut existing: HashSet<String> = entry.iter().map(|c| c.id.clone()).collect();
                let mut scored: Vec<(u32, WorkshopHit)> = hits
                    .into_iter()
                    .filter(|h| !existing.contains(&h.id))
                    .map(|h| (score_match(&stem, &h.title), h))
                    .collect();
                scored.sort_by_key(|hit| std::cmp::Reverse(hit.0));

                for (score, hit) in scored.into_iter().take(3) {
                    if score == 0 && !entry.is_empty() {
                        continue;
                    }
                    let conf = if score >= 75 {
                        "high"
                    } else if score >= 40 {
                        "medium"
                    } else {
                        "low"
                    };
                    if existing.insert(hit.id.clone()) {
                        entry.push(make_candidate(&hit, "search", conf));
                    }
                }
            }
            Err(e) => {
                if network_error.is_none() {
                    network_error = Some(e);
                }
            }
        }
    }

    let mut results_map = serde_json::Map::new();
    let mut any_found = false;
    for req in &requests {
        let candidates = candidates_by_dep
            .remove(&req.dep_filename)
            .unwrap_or_default();
        if !candidates.is_empty() {
            any_found = true;
        }
        results_map.insert(
            req.dep_filename.clone(),
            json!({
                "depFilename": req.dep_filename,
                "candidates": candidates,
            }),
        );
    }

    json!({
        "results": Value::Object(results_map),
        "error": if any_found { Value::Null } else { json!(network_error) },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_required_items_block_from_workshop_html() {
        let html = r#"
        <div class="rightDetailsBlock">
          <div class="requiredItemsContainer" id="RequiredItems">
            <a href="https://steamcommunity.com/workshop/filedetails/?id=1358096888" target="_blank">
              <div class="requiredItem">Reactive World</div>
            </a>
            <a href="https://steamcommunity.com/sharedfiles/filedetails/?id=2142406806">
              <div class="requiredItem">Universal Wasteland Expansion &amp; Patches</div>
            </a>
          </div>
        </div>
        <div class="panel">
          <a href="https://steamcommunity.com/sharedfiles/filedetails/?id=999999">
            <div class="requiredItem">Unrelated Footer Link</div>
          </a>
        </div>
        "#;

        let items = parse_required_items_html(html);
        assert_eq!(
            items,
            vec![
                WorkshopHit {
                    id: "1358096888".into(),
                    title: "Reactive World".into(),
                },
                WorkshopHit {
                    id: "2142406806".into(),
                    title: "Universal Wasteland Expansion & Patches".into(),
                },
            ]
        );
    }

    #[test]
    fn required_items_block_stops_at_earliest_boundary() {
        // Every ordering of the three boundary markers must stop the block
        // at the first one in the page; picking by marker priority instead
        // let the block run past an earlier script/rightDetailsBlock
        // boundary whenever a panel existed further down.
        let dep = "<div id=\"RequiredItems\">\
            <a href=\"https://steamcommunity.com/sharedfiles/filedetails/?id=111\">\
            <div class=\"requiredItem\">Real Dep</div></a>";
        let unrelated = "<a href=\"https://steamcommunity.com/sharedfiles/filedetails/?id=999\">\
            <div class=\"requiredItem\">Unrelated</div></a>";
        let markers = [
            "<div class=\"panel\">",
            "<div class=\"rightDetailsBlock\">",
            "<script>",
        ];
        for first in 0..markers.len() {
            for second in 0..markers.len() {
                if second == first {
                    continue;
                }
                let third = 3 - first - second;
                let html = format!(
                    "{dep}{}{unrelated}{}{}",
                    markers[first], markers[second], markers[third]
                );
                let items = parse_required_items_html(&html);
                assert_eq!(items.len(), 1, "boundary order {first},{second},{third}");
                assert_eq!(items[0].id, "111");
            }
            // A single boundary of any kind also ends the block.
            let html = format!("{dep}{}{unrelated}", markers[first]);
            let items = parse_required_items_html(&html);
            assert_eq!(items.len(), 1, "single boundary {first}");
            assert_eq!(items[0].id, "111");
        }
        // Healthy form unchanged: multiple deps before the boundary are all
        // kept, in order.
        let html = format!(
            "{dep}<a href=\"https://steamcommunity.com/sharedfiles/filedetails/?id=222\">\
             <div class=\"requiredItem\">Second Dep</div></a>{}{unrelated}",
            markers[0]
        );
        let items = parse_required_items_html(&html);
        assert_eq!(
            items.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(),
            vec!["111", "222"]
        );
    }

    #[test]
    fn parses_workshop_search_results_html() {
        let html = r#"
        <div class="workshopItem">
          <a href="https://steamcommunity.com/sharedfiles/filedetails/?id=1691422256&searchtext=dark+ui" class="ugc" data-publishedfileid="1691422256"></a>
          <div class="workshopItemTitle ellipsis">Dark UI</div>
        </div>
        <div class="workshopItem">
          <a href="https://steamcommunity.com/sharedfiles/filedetails/?id=765190000" data-publishedfileid="765190000"></a>
          <div class="workshopItemTitle ellipsis">Transparent UI &amp; Dark Theme</div>
        </div>
        "#;

        let items = parse_workshop_search_html(html);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "1691422256");
        assert_eq!(items[0].title, "Dark UI");
        assert_eq!(items[1].title, "Transparent UI & Dark Theme");
    }

    #[test]
    fn dep_stem_handles_multibyte_names_without_extension() {
        // len - 4 lands inside a multibyte char here; slicing there panicked.
        assert_eq!(dep_stem("战斗增强"), "战斗增强");
        assert_eq!(dep_stem("战斗增强.mod"), "战斗增强");
        assert_eq!(dep_stem("战斗增强.MOD"), "战斗增强");
        assert_eq!(dep_stem("Reactive World.mod"), "Reactive World");
        assert_eq!(dep_stem("Dark UI"), "Dark UI");
        assert_eq!(dep_stem("256_Squad-Limit.mod"), "256 Squad Limit");
    }

    #[test]
    fn html_parsers_survive_multibyte_chars_straddling_byte_caps() {
        // No panel/script boundary after RequiredItems, so the 32 KiB cap
        // applies; pad so a multibyte char straddles it.
        let mut required = String::from(
            "<div id=\"RequiredItems\"><a href=\"https://steamcommunity.com/sharedfiles/filedetails/?id=123\"><div class=\"requiredItem\">Dep</div></a>",
        );
        while required.len() < 32 * 1024 + 4 {
            required.push('x');
        }
        required.push_str(&"战".repeat(64));
        let items = parse_required_items_html(&required);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "123");

        // Same for the 8 KiB per-card cap in search results.
        let mut search = String::from(
            "<div class=\"workshopItem\"><a data-publishedfileid=\"456\" href=\"https://steamcommunity.com/sharedfiles/filedetails/?id=456\"></a><div class=\"workshopItemTitle\">Title</div>",
        );
        while search.len() < 8192 + 24 {
            search.push('x');
        }
        search.push_str(&"战".repeat(64));
        let hits = parse_workshop_search_html(&search);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "456");
    }

    #[test]
    fn scores_mod_filename_against_workshop_titles() {
        assert_eq!(score_match(&dep_stem("Reactive World.mod"), "Reactive World"), 100);
        assert!(score_match(&dep_stem("256_Squad_Limit.mod"), "256 Squad Limit") >= 95);
        assert!(score_match(&dep_stem("Dark UI.mod"), "Dark UI - Updated") >= 80);
        assert_eq!(score_match(&dep_stem("Reactive World.mod"), "Cute Cat Ears"), 0);
    }

    #[test]
    fn score_match_substring_must_align_to_token_boundaries() {
        // Substrings inside a longer token are not a strong match: "UI"
        // inside "Guide" previously scored 85 (high confidence) and, as the
        // best RequiredItems score, suppressed the Workshop search fallback.
        assert_eq!(score_match("UI", "Guide to Kenshi"), 0);
        assert_eq!(score_match("Dark", "Darkness Falls"), 0);
        assert_eq!(score_match("Guide", "UI"), 0);
        assert_eq!(score_match("256", "12560 Squad Limit"), 0);
        assert_eq!(score_match("战", "战斗增强包"), 0);
        // Healthy forms keep their scores: whole-token containment, the
        // space-insensitive equality, and multi-char CJK substring.
        assert_eq!(score_match("UI", "UI Overhaul"), 85);
        assert_eq!(score_match("Dark UI", "Dark UI - Updated"), 85);
        assert_eq!(score_match("ReactiveWorld", "Reactive World"), 100);
        assert_eq!(score_match("战斗", "战斗增强包"), 85);
        // Hangul is CJK too: a multi-syllable Korean needle inside a
        // spaceless compound title is the same strong match, while a
        // single syllable stays too broad. Whole-token Korean containment
        // already scored 85 and must not change.
        assert_eq!(score_match("전투", "전투강화팩"), 85);
        assert_eq!(score_match("전", "전투강화팩"), 0);
        assert_eq!(score_match("전투", "전투 강화"), 85);
        assert_eq!(score_match("전투", "강화팩"), 0);
        assert_eq!(score_match("Reactive World", "Cute Cat Ears"), 0);
    }

    #[test]
    fn parses_steam_collection_ids_from_urls_and_raw_numbers() {
        assert_eq!(
            parse_steam_collection_id("https://steamcommunity.com/sharedfiles/filedetails/?id=2983145281&searchtext=test"),
            Some("2983145281".to_string())
        );
        assert_eq!(
            parse_steam_collection_id("steam://url/CommunityFilePage/2983145281"),
            Some("2983145281".to_string())
        );
        assert_eq!(
            parse_steam_collection_id("2983145281"),
            Some("2983145281".to_string())
        );
        assert_eq!(parse_steam_collection_id("not-a-url"), None);
    }

    #[test]
    fn decode_html_entities_follows_numeric_reference_rules() {
        // Healthy forms keep decoding exactly as before.
        assert_eq!(decode_html_entities("Tom &amp; Jerry"), "Tom & Jerry");
        assert_eq!(decode_html_entities("&#65;&#x42;&#X43;"), "ABC");
        assert_eq!(decode_html_entities("It&#39;s &quot;fine&quot;"), "It's \"fine\"");
        assert_eq!(decode_html_entities("a&nbsp;b"), "a b");
        assert_eq!(decode_html_entities("&#0000000000000000065;"), "A");
        // Numeric values are not code points verbatim: 0, surrogates and
        // out-of-range values become U+FFFD instead of a NUL in the title
        // or the literal reference leaking through.
        assert_eq!(decode_html_entities("A &#0; B"), "A \u{FFFD} B");
        assert_eq!(decode_html_entities("&#xD800;"), "\u{FFFD}");
        assert_eq!(decode_html_entities("&#1114112;"), "\u{FFFD}");
        assert_eq!(decode_html_entities("&#99999999999999999999;"), "\u{FFFD}");
        assert_eq!(decode_html_entities("&#13;"), "\n");
        // The C1 range reads as Windows-1252; the five unmapped values
        // stay control characters.
        assert_eq!(decode_html_entities("&#128;"), "\u{20AC}");
        assert_eq!(decode_html_entities("&#150;"), "\u{2013}");
        assert_eq!(decode_html_entities("&#129;"), "\u{0081}");
        // Uppercase forms the standard defines decode; undefined ones and
        // unknown or malformed references stay literal, and a bare
        // ampersand never pairs with a distant semicolon.
        assert_eq!(decode_html_entities("&AMP;&LT;&GT;&QUOT;"), "&<>\"");
        assert_eq!(decode_html_entities("&APOS;&NBSP;"), "&APOS;&NBSP;");
        assert_eq!(decode_html_entities("&unknown;"), "&unknown;");
        assert_eq!(decode_html_entities("&#; &#x; &#65x;"), "&#; &#x; &#65x;");
        assert_eq!(decode_html_entities("A & B; C"), "A & B; C");
        assert_eq!(decode_html_entities("&foo&amp;"), "&foo&");
        assert_eq!(decode_html_entities("no entities"), "no entities");
    }

    #[test]
    fn chunk_ids_splits_workshop_batches_at_100() {
        let empty: Vec<String> = Vec::new();
        assert!(chunk_ids(&empty, WORKSHOP_DETAILS_BATCH_SIZE).is_empty());

        let one = vec!["1"];
        assert_eq!(chunk_ids(&one, 100), vec![&["1"][..]]);

        let exact_100: Vec<usize> = (0..100).collect();
        let c100 = chunk_ids(&exact_100, WORKSHOP_DETAILS_BATCH_SIZE);
        assert_eq!(c100.len(), 1);
        assert_eq!(c100[0].len(), 100);

        let over_101: Vec<usize> = (0..101).collect();
        let c101 = chunk_ids(&over_101, WORKSHOP_DETAILS_BATCH_SIZE);
        assert_eq!(c101.len(), 2);
        assert_eq!(c101[0].len(), 100);
        assert_eq!(c101[1].len(), 1);

        let batch_250: Vec<usize> = (0..250).collect();
        let c250 = chunk_ids(&batch_250, WORKSHOP_DETAILS_BATCH_SIZE);
        assert_eq!(c250.len(), 3);
        assert_eq!(c250[0].len(), 100);
        assert_eq!(c250[1].len(), 100);
        assert_eq!(c250[2].len(), 50);
    }

    #[test]
    fn fetch_workshop_details_batches_250_ids_over_real_http() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock steam listener");
        let addr = listener.local_addr().unwrap();

        let server = std::thread::spawn(move || {
            let mut batch_sizes = Vec::new();
            for _ in 0..3 {
                let (mut stream, _) = listener.accept().expect("accept request");
                let mut raw = Vec::new();
                let mut chunk = [0u8; 2048];
                let mut header_end = None;
                let mut content_len = 0usize;
                loop {
                    let n = stream.read(&mut chunk).expect("read http request");
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&chunk[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let headers = String::from_utf8_lossy(&raw[..pos]);
                            for line in headers.lines() {
                                if let Some(val) = line
                                    .strip_prefix("content-length:")
                                    .or_else(|| line.strip_prefix("Content-Length:"))
                                {
                                    content_len = val.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                    if let Some(end) = header_end {
                        if raw.len() >= end + content_len {
                            break;
                        }
                    }
                }
                let body = String::from_utf8_lossy(&raw[header_end.unwrap_or(0)..]).to_string();
                let mut ids = Vec::new();
                for pair in body.split('&') {
                    if let Some((k, v)) = pair.split_once('=') {
                        if k.starts_with("publishedfileids[") {
                            ids.push(v.to_string());
                        }
                    }
                }
                batch_sizes.push(ids.len());
                let details: Vec<Value> = ids
                    .into_iter()
                    .map(|id| {
                        json!({
                            "publishedfileid": id,
                            "result": 1,
                            "title": format!("Mod {id}"),
                            "description": format!("Desc {id}"),
                            "tags": [{ "tag": "UI" }],
                            "time_updated": 1700000000i64,
                            "file_size": 1024i64,
                        })
                    })
                    .collect();
                let payload = json!({ "response": { "publishedfiledetails": details } }).to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    payload.len(),
                    payload
                );
                stream.write_all(resp.as_bytes()).expect("write response");
            }
            batch_sizes
        });

        let ids: Vec<String> = (1000..1250).map(|i| i.to_string()).collect();
        let client = reqwest::Client::new();
        let endpoint = format!("http://{addr}/GetPublishedFileDetails/v1/");
        let result = tauri::async_runtime::block_on(fetch_workshop_details_at(&client, &endpoint, &ids));

        let batch_sizes = server.join().expect("join mock steam server");
        assert_eq!(batch_sizes, vec![100, 100, 50]);
        let obj = result.as_object().expect("workshop object");
        assert_eq!(obj.len(), 250);
        assert_eq!(obj["1000"]["title"], "Mod 1000");
        assert_eq!(obj["1249"]["tags"][0], "UI");
    }
}
