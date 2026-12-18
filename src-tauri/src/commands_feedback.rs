//! In-app feedback submission to the Cloudflare Worker + R2 relay.
//!
//! Connects directly (no proxy required) first, falling back to the user's
//! configured HTTP(S) proxy if direct delivery fails on restricted networks.
//! Sensitive paths and tokens are scrubbed locally before leaving the device.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::command;

pub const DEFAULT_FEEDBACK_ENDPOINT: &str = "https://feedback.944695239.xyz";
pub const FEEDBACK_APP_ID: &str = "beep";
const MAX_SCREENSHOTS: usize = 4;
const MAX_SCREENSHOT_B64_LEN: usize = 3 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackSubmitRequest {
    pub category: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub locale: String,
    #[serde(default)]
    pub diagnostics: String,
    #[serde(default)]
    pub screenshots_b64: Vec<String>,
    #[serde(default)]
    pub force_create: bool,
}

#[derive(Debug, Serialize)]
struct RelaySubmitPayload {
    app: String,
    category: String,
    title: String,
    description: String,
    app_version: String,
    channel: String,
    os: String,
    locale: String,
    diagnostics: String,
    screenshots_b64: Vec<String>,
    force_create: bool,
}

fn feedback_endpoint() -> String {
    std::env::var("BEEP_FEEDBACK_ENDPOINT")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| {
            s.starts_with("https://")
                || s.starts_with("http://127.0.0.1")
                || s.starts_with("http://localhost")
        })
        .unwrap_or_else(|| DEFAULT_FEEDBACK_ENDPOINT.to_string())
}

fn detect_install_channel_from_path(exe_path: &str) -> &'static str {
    let lower = exe_path.to_ascii_lowercase().replace('\\', "/");
    if lower.contains("/steamapps/workshop/content/233860/") {
        "steam"
    } else if cfg!(debug_assertions) {
        "dev"
    } else {
        "github"
    }
}

fn detect_install_channel() -> &'static str {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.to_str().map(detect_install_channel_from_path))
        .unwrap_or("github")
}

/// Redact the profile name in `<drive>:\Users\<name>\...` paths.
///
/// Windows paths are case-insensitive and logs freely mix `\` and `/`, so
/// the match is too: any drive letter, either separator on both sides of
/// `Users`, any casing. The name runs to the next separator or quote, which
/// also covers profile names containing spaces (`Alice Smith`).
fn redact_users_profile_names(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut copied = 0usize;
    let mut i = 0usize;
    // Shortest profile prefix: `C:\Users\` is 9 bytes.
    while i + 9 <= bytes.len() {
        let is_profile = bytes[i].is_ascii_alphabetic()
            && bytes[i + 1] == b':'
            && matches!(bytes[i + 2], b'\\' | b'/')
            && &bytes[i + 3..i + 8] == b"users"
            && matches!(bytes[i + 8], b'\\' | b'/');
        if !is_profile {
            i += 1;
            continue;
        }
        let name_start = i + 9;
        let mut name_end = name_start;
        while name_end < bytes.len()
            && !matches!(bytes[name_end], b'\\' | b'/' | b'"' | b'\'' | b'\r' | b'\n')
        {
            name_end += 1;
        }
        // Trailing spaces belong to the surrounding prose, not the name.
        let mut span_end = name_end;
        while span_end > name_start && bytes[span_end - 1] == b' ' {
            span_end -= 1;
        }
        if span_end > name_start && &input[name_start..span_end] != "%USER%" {
            out.push_str(&input[copied..name_start]);
            out.push_str("%USER%");
            copied = span_end;
        }
        i = name_end.max(name_start);
    }
    out.push_str(&input[copied..]);
    out
}

/// Redact `\<username>\` / `/<username>/` path segments, case-insensitively
/// (a lowercased log path must not slip past a mixed-case `USERNAME`).
fn redact_username_segments(input: &str, username: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let needle = username.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut copied = 0usize;
    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find(&needle) {
        let start = search_from + rel;
        let end = start + needle.len();
        let before_ok = start > 0 && matches!(bytes[start - 1], b'\\' | b'/');
        let after_ok = end == bytes.len()
            || matches!(bytes[end], b'\\' | b'/' | b'"' | b'\'' | b'\r' | b'\n');
        if before_ok && after_ok {
            out.push_str(&input[copied..start]);
            out.push_str("%USER%");
            copied = end;
            search_from = end;
        } else {
            search_from = start + 1;
        }
    }
    out.push_str(&input[copied..]);
    out
}

/// Scrub local user directory names and common token patterns before upload.
pub fn scrub_local_text(input: &str) -> String {
    let mut out = redact_users_profile_names(input);

    // Redact current OS username if known and non-trivial (>= 3 chars)
    if let Ok(user) = std::env::var("USERNAME").or_else(|_| std::env::var("USER")) {
        let trimmed = user.trim();
        if trimmed.len() >= 3
            && !matches!(
                trimmed.to_ascii_lowercase().as_str(),
                "user" | "admin" | "root"
            )
        {
            out = redact_username_segments(&out, trimmed);
        }
    }

    // Redact GitHub tokens if accidentally pasted. A short look-alike
    // (`ghp_example`) must not stop the scan: a real token later in the
    // same text still has to be caught.
    for token_prefix in ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"] {
        let mut search_from = 0usize;
        while let Some(rel_idx) = out[search_from..].find(token_prefix) {
            let idx = search_from + rel_idx;
            let end = out[idx..]
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .map(|off| idx + off)
                .unwrap_or(out.len());
            if end - idx > token_prefix.len() + 8 {
                out.replace_range(idx..end, "[REDACTED_TOKEN]");
                search_from = idx + "[REDACTED_TOKEN]".len();
            } else {
                search_from = idx + token_prefix.len();
            }
        }
    }

    out
}

fn is_valid_feedback_id(id: &str) -> bool {
    let trimmed = id.trim();
    trimmed.len() >= 5
        && trimmed.len() <= 48
        && trimmed.starts_with("FB-")
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn build_http_client(proxy: Option<&str>, timeout_secs: u64) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent(format!(
            "BEEP-Kenshi-Mod-Manager-Plus/{}",
            env!("CARGO_PKG_VERSION")
        ));
    if let Some(p) = proxy {
        let proxy_obj = reqwest::Proxy::all(p).map_err(|e| e.to_string())?;
        builder = builder.proxy(proxy_obj);
    } else {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|e| e.to_string())
}

async fn send_post_json(
    app: &tauri::AppHandle,
    url: &str,
    payload: &RelaySubmitPayload,
) -> Result<(u16, Value), String> {
    let direct_client = build_http_client(None, 20)?;
    let client_header = format!("beep-plus/{}", env!("CARGO_PKG_VERSION"));

    let attempt = direct_client
        .post(url)
        .header("X-Feedback-App", FEEDBACK_APP_ID)
        .header("X-BEEP-Client", &client_header)
        .json(payload)
        .send()
        .await;

    let resp = match attempt {
        Ok(r) => r,
        Err(direct_err) => {
            if let Some(proxy) = crate::state::proxy_url(app) {
                let proxy_client = build_http_client(Some(&proxy), 20)?;
                proxy_client
                    .post(url)
                    .header("X-Feedback-App", FEEDBACK_APP_ID)
                    .header("X-BEEP-Client", &client_header)
                    .json(payload)
                    .send()
                    .await
                    .map_err(|proxy_err| {
                        format!("Direct failed ({direct_err}); proxy failed ({proxy_err})")
                    })?
            } else {
                return Err(direct_err.to_string());
            }
        }
    };

    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let body = serde_json::from_str::<Value>(&text)
        .unwrap_or_else(|_| json!({ "ok": false, "error": format!("HTTP {status}: {}", text.chars().take(200).collect::<String>()) }));
    Ok((status, body))
}

#[command]
pub async fn submit_feedback(app: tauri::AppHandle, payload: FeedbackSubmitRequest) -> Value {
    let title = scrub_local_text(payload.title.trim());
    if title.chars().count() < 2 {
        return json!({ "ok": false, "errorCode": "title_too_short", "error": "Title must be at least 2 characters." });
    }

    let description = scrub_local_text(payload.description.trim());
    let diagnostics = scrub_local_text(payload.diagnostics.trim());

    let screenshots_b64: Vec<String> = payload
        .screenshots_b64
        .into_iter()
        .take(MAX_SCREENSHOTS)
        .filter(|s| {
            let t = s.trim();
            !t.is_empty() && t.len() <= MAX_SCREENSHOT_B64_LEN
        })
        .collect();

    let relay_payload = RelaySubmitPayload {
        app: FEEDBACK_APP_ID.to_string(),
        category: payload.category.trim().to_ascii_lowercase(),
        title,
        description,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        channel: detect_install_channel().to_string(),
        os: format!("{} ({})", std::env::consts::OS, std::env::consts::ARCH),
        locale: payload.locale.trim().to_string(),
        diagnostics,
        screenshots_b64,
        force_create: payload.force_create,
    };

    let url = format!("{}/submit", feedback_endpoint());
    match send_post_json(&app, &url, &relay_payload).await {
        Ok((status, mut body)) => {
            if let Some(obj) = body.as_object_mut() {
                obj.insert("httpStatus".to_string(), json!(status));
            }
            body
        }
        Err(err) => json!({
            "ok": false,
            "errorCode": "network_error",
            "error": err,
        }),
    }
}

#[command]
pub async fn get_feedback_status(app: tauri::AppHandle, id: String) -> Value {
    if !is_valid_feedback_id(&id) {
        return json!({ "ok": false, "error": "Invalid feedback ID" });
    }
    let url = format!(
        "{}/status/{}/{}",
        feedback_endpoint(),
        FEEDBACK_APP_ID,
        id.trim()
    );

    let direct_client = match build_http_client(None, 12) {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "error": e }),
    };

    let resp = match direct_client.get(&url).send().await {
        Ok(r) => r,
        Err(direct_err) => {
            if let Some(proxy) = crate::state::proxy_url(&app) {
                match build_http_client(Some(&proxy), 12) {
                    Ok(pc) => match pc.get(&url).send().await {
                        Ok(r) => r,
                        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
                    },
                    Err(e) => return json!({ "ok": false, "error": e }),
                }
            } else {
                return json!({ "ok": false, "error": direct_err.to_string() });
            }
        }
    };

    let text = match resp.text().await {
        Ok(t) => t,
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    serde_json::from_str::<Value>(&text)
        .unwrap_or_else(|_| json!({ "ok": false, "error": "Invalid response" }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrub_local_text_redacts_windows_user_paths_and_tokens() {
        let raw = r#"Error reading C:\Users\Alice\AppData\Roaming\beep\config.json with ghp_1234567890abcdef12345678"#;
        let scrubbed = scrub_local_text(raw);
        assert!(!scrubbed.contains("Alice"), "username leaked: {scrubbed}");
        assert!(scrubbed.contains(r"C:\Users\%USER%\AppData"));
        assert!(
            !scrubbed.contains("ghp_1234567890"),
            "token leaked: {scrubbed}"
        );
        assert!(scrubbed.contains("[REDACTED_TOKEN]"));
    }

    #[test]
    fn scrub_local_text_redacts_profile_name_in_every_path_shape() {
        // Each shape leaked the name before: lowercase `users`, a drive
        // past F, mixed separators, forward slashes, a space in the name.
        for raw in [
            r"c:\users\bob\AppData\config.json",
            r"G:\Users\bob\Documents\log.txt",
            r"C:\Users/bob/AppData\config.json",
            "C:/users/bob/AppData/config.json",
            r"C:\Users\bob smith\AppData\config.json",
            r#"error at "D:\USERS\bob\mods\x.mod" failed"#,
        ] {
            let scrubbed = scrub_local_text(raw);
            assert!(!scrubbed.contains("bob"), "username leaked: {scrubbed}");
            assert!(!scrubbed.contains("smith"), "username leaked: {scrubbed}");
            assert!(scrubbed.contains("%USER%"), "not redacted: {scrubbed}");
        }
        // Healthy text stays untouched.
        for raw in [
            "the Users folder is missing",
            r"D:\SteamLibrary\steamapps\common\Kenshi\kenshi.log",
            "already scrubbed C:\\Users\\%USER%\\AppData",
        ] {
            assert_eq!(scrub_local_text(raw), raw);
        }
    }

    #[test]
    fn scrub_local_text_token_scan_survives_short_lookalike() {
        let raw = "see ghp_example in docs, real one ghp_1234567890abcdefghij here";
        let scrubbed = scrub_local_text(raw);
        assert!(scrubbed.contains("ghp_example"), "look-alike changed: {scrubbed}");
        assert!(
            !scrubbed.contains("ghp_1234567890"),
            "token leaked: {scrubbed}"
        );
        assert!(scrubbed.contains("[REDACTED_TOKEN]"));
    }

    #[test]
    fn redact_username_segments_is_case_insensitive() {
        assert_eq!(
            redact_username_segments(r"D:\games\alice\mods\foo.mod", "Alice"),
            r"D:\games\%USER%\mods\foo.mod"
        );
        assert_eq!(
            redact_username_segments("/home/ALICE/kenshi.log", "Alice"),
            "/home/%USER%/kenshi.log"
        );
        // Not a path segment: left alone.
        assert_eq!(
            redact_username_segments("alice in wonderland", "Alice"),
            "alice in wonderland"
        );
    }

    #[test]
    fn validate_feedback_id_blocks_path_traversal() {
        assert!(is_valid_feedback_id("FB-M9K2X-A1B2"));
        assert!(!is_valid_feedback_id("../secret"));
        assert!(!is_valid_feedback_id("FB-123/../../etc"));
        assert!(!is_valid_feedback_id(""));
    }

    #[test]
    fn detect_install_channel_identifies_workshop_path() {
        assert_eq!(
            detect_install_channel_from_path(
                r"D:\SteamLibrary\steamapps\workshop\content\233860\3851327721\beep-kenshi-mod-manager-plus.exe"
            ),
            "steam"
        );
    }
}
