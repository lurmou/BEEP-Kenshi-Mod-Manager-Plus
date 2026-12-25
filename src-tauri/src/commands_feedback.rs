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

/// Redact the profile name in `Users`/`home` path segments.
///
/// Requiring a drive letter missed every other root a profile path can
/// hang off: UNC shares (`\\NAS\Users\<name>\...`), rooted paths
/// (`\Users\<name>\...`) and macOS-style `/Users/<name>/...` — all leaked
/// whenever the profile name differed from the current `USERNAME`
/// (renamed profile, domain account, another user's log). Matching the
/// `Users` segment itself covers all roots; the cost is over-redacting a
/// plain folder literally named `Users` in feedback text, which is the
/// safe direction for a scrubber. Windows paths are case-insensitive and
/// logs freely mix `\` and `/`, so the match is too. The name runs to the
/// next separator or quote, which also covers profile names containing
/// spaces (`Alice Smith`); an apostrophe only ends the name when it is
/// not followed by a letter, so `O'Brien` is redacted whole while a
/// single-quoted path (`'C:\Users\alice' failed`) keeps its prose.
fn redact_users_profile_names(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut copied = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        // The profile segment itself, at any root: `Users` (Windows/macOS)
        // or `home` (Linux), including relative paths (`Users\\<name>`,
        // `home/<name>`) where no separator precedes the segment. The
        // preceding byte must be a boundary so `myhome/<name>` and
        // `homebrew/<name>` stay untouched, matching the renderer
        // scrubber (scrubFeedbackText) shape for shape.
        let seg_len = if bytes[i..].starts_with(b"users") {
            5
        } else if bytes[i..].starts_with(b"home") {
            4
        } else {
            0
        };
        // Boundary = previous byte is not an ASCII letter/digit (multibyte
        // bytes are >= 0x80, so fullwidth/CJK wrappers count as boundary).
        // An allowlist of wrappers missed backtick/bracket/brace/angle/
        // comma/semicolon/pipe/bold around a relative path, leaking the
        // name; a letter/digit before the segment means a longer segment
        // name (`myhome`, `xUsers`) and stays untouched. Mirrors the
        // renderer scrubber (scrubFeedbackText).
        let before_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        let sep_ok = bytes
            .get(i + seg_len)
            .is_some_and(|b| matches!(b, b'\\' | b'/'));
        if seg_len == 0 || !before_ok || !sep_ok {
            i += 1;
            continue;
        }
        // Repeated separators (`Users//<name>`) are still one profile path.
        let mut name_start = i + seg_len + 1;
        while bytes
            .get(name_start)
            .is_some_and(|b| matches!(b, b'\\' | b'/'))
        {
            name_start += 1;
        }
        let mut name_end = name_start;
        while name_end < bytes.len() {
            // Closing wrappers and list separators end the name too:
            // `[Users\alice]` must keep its bracket, and in
            // `Users\alice,Users\bob` the second segment head must not be
            // swallowed or bob is never scanned.
            if input.is_char_boundary(name_end)
                && input[name_end..].starts_with([
                    '。', '，', '；', '：', '）', '】', '」', '』', '〉', '》', '、',
                ])
            {
                break;
            }
            match bytes[name_end] {
                b'\\' | b'/' | b'"' | b'\r' | b'\n' | b'\t' | b'`' | b')' | b']' | b'}'
                | b'>' | b',' | b';' | b'|' | b'*' | b':' => break,
                b'\'' => {
                    let next_is_letter = bytes
                        .get(name_end + 1)
                        .is_some_and(|b| b.is_ascii_alphabetic() || *b >= 0x80);
                    if next_is_letter {
                        name_end += 1;
                    } else {
                        break;
                    }
                }
                _ => name_end += 1,
            }
        }
        // Trailing spaces belong to the surrounding prose, not the name.
        let mut span_end = name_end;
        while span_end > name_start && bytes[span_end - 1] == b' ' {
            span_end -= 1;
        }
        if span_end > name_start && !matches!(&input[name_start..span_end], "%USER%" | "~") {
            out.push_str(&input[copied..name_start]);
            out.push_str("%USER%");
            copied = span_end;
        }
        i = name_end.max(name_start);
    }
    out.push_str(&input[copied..]);
    out
}

/// Redact `<username>` path segments, case-insensitively (a lowercased
/// log path must not slip past a mixed-case `USERNAME`).
///
/// A segment at the tail of a path is followed by prose punctuation, not
/// another separator: `D:\games\alice today`, `(D:\games\alice)`,
/// `D:\games\alice;` and sentence-final `D:\games\alice.` all leaked when
/// only separators/quotes counted as terminators. Account names cannot
/// contain `,;:[]` etc. or end in a period, so those bytes after the exact
/// username are terminators, never part of a longer name; a period only
/// counts when what follows is not alphanumeric, so a file named
/// `alice.mod` stays intact. Symmetrically the segment may open a
/// relative path (`alice\kenshi.log`, `"alice\kenshi.log"`), but a weak
/// opener (start/quote/paren) only redacts with a strong terminator, so
/// prose (`alice in wonderland`) is left alone.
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
        let before_strong = start > 0 && matches!(bytes[start - 1], b'\\' | b'/');
        let before_weak =
            start == 0 || matches!(bytes[start - 1], b'"' | b'\'' | b'(' | b'=');
        let (after_strong, after_weak) = if end == bytes.len() {
            (true, false)
        } else {
            let c = bytes[end];
            let strong = matches!(c, b'\\' | b'/' | b'"' | b'\'' | b'\r' | b'\n');
            let weak = matches!(c, b' ' | b'\t' | b')' | b']' | b'}' | b';' | b',' | b':')
                || (c == b'.'
                    && bytes
                        .get(end + 1)
                        .is_none_or(|n| matches!(n, b' ' | b'\t' | b'"' | b'\'' | b'\r' | b'\n')));
            (strong, weak)
        };
        if (before_strong && (after_strong || after_weak)) || (before_weak && after_strong) {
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
        // Every caller-supplied text field is scrubbed, not just the prose
        // ones: category/locale are free strings at this command boundary.
        category: scrub_local_text(payload.category.trim()).to_ascii_lowercase(),
        title,
        description,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        channel: detect_install_channel().to_string(),
        os: format!("{} ({})", std::env::consts::OS, std::env::consts::ARCH),
        locale: scrub_local_text(payload.locale.trim()),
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
    fn redact_users_profile_names_covers_every_path_root() {
        // Each root leaked when the profile name differed from USERNAME,
        // because the old match required a drive letter. Direct calls keep
        // this independent of the test machine's USERNAME.
        for raw in [
            r"mods at \\NAS\Users\alice\Kenshi\mods",
            "//NAS/Users/alice/Kenshi/mods",
            "log /Users/alice/Library/kenshi.log",
            r"path \Users\alice\AppData\beep",
            r"C:\Users\alice\AppData\beep",
            r"relative Users\alice\kenshi.log",
            "home /home/alice/kenshi.log",
            "relative home/alice/kenshi.log",
            "double C:/Users//alice/kenshi.log",
        ] {
            let scrubbed = redact_users_profile_names(raw);
            assert!(!scrubbed.contains("alice"), "username leaked: {scrubbed}");
            assert!(scrubbed.contains("%USER%"), "not redacted: {scrubbed}");
        }
        // An apostrophe inside the name must not leave the tail behind,
        // while a single-quoted path keeps the prose after it.
        assert_eq!(
            redact_users_profile_names(r"C:\Users\O'Brien\AppData\beep"),
            r"C:\Users\%USER%\AppData\beep"
        );
        assert_eq!(
            redact_users_profile_names(r"error 'C:\Users\alice' failed"),
            r"error 'C:\Users\%USER%' failed"
        );
        // Healthy text stays untouched.
        for raw in [
            "the Users folder is missing",
            r"D:\SteamLibrary\steamapps\common\Kenshi\kenshi.log",
            r"D:\mods\users.txt",
            r"C:\Users\%USER%\AppData",
            "home page / myhome/alice / homebrew/x",
            r"xUsers\alice\kenshi.log",
            r"1Users\alice\kenshi.log",
        ] {
            assert_eq!(redact_users_profile_names(raw), raw);
        }
    }

    #[test]
    fn redact_users_profile_names_covers_wrapper_boundaries() {
        // A relative profile path wrapped in markdown/prose punctuation
        // leaked the name when the boundary was a wrapper allowlist.
        for (raw, expected) in [
            (r"code `Users\alice\kenshi.log`", r"code `Users\%USER%\kenshi.log`"),
            (r"bracket [Users\alice]", r"bracket [Users\%USER%]"),
            (r"brace {Users\alice}", r"brace {Users\%USER%}"),
            (r"angle <Users\alice>", r"angle <Users\%USER%>"),
            (r"list a,Users\alice\x", r"list a,Users\%USER%\x"),
            (r"semi;Users\alice\x", r"semi;Users\%USER%\x"),
            (r"pipe |Users\alice\x", r"pipe |Users\%USER%\x"),
            (r"bold *Users\alice*", r"bold *Users\%USER%*"),
            ("fullwidth （Users\\alice）", "fullwidth （Users\\%USER%）"),
            ("cjk 【Users\\alice】", "cjk 【Users\\%USER%】"),
            ("日志在Users\\alice\\kenshi.log", "日志在Users\\%USER%\\kenshi.log"),
            ("code `home/alice/kenshi.log`", "code `home/%USER%/kenshi.log`"),
            // A list separator must not swallow the next segment head.
            (r"Users\alice,Users\bob", r"Users\%USER%,Users\%USER%"),
            (r"Users\alice；Users\bob", r"Users\%USER%；Users\%USER%"),
            // CJK username bytes must not panic the terminator check.
            (r"Users\小明\kenshi.log", r"Users\%USER%\kenshi.log"),
        ] {
            assert_eq!(redact_users_profile_names(raw), expected, "{raw}");
        }
    }

    #[test]
    fn redact_username_segments_covers_path_tail_terminators() {
        // A username segment at a path tail is followed by prose
        // punctuation; every shape below leaked before.
        for (raw, expected) in [
            (r"failed at D:\games\alice today", r"failed at D:\games\%USER% today"),
            (r"(D:\games\alice)", r"(D:\games\%USER%)"),
            (r"D:\games\alice; retry", r"D:\games\%USER%; retry"),
            (r"saved under D:\games\alice.", r"saved under D:\games\%USER%."),
            (r"alice\kenshi.log missing", r"%USER%\kenshi.log missing"),
            (r#"open "alice\kenshi.log""#, r#"open "%USER%\kenshi.log""#),
        ] {
            assert_eq!(redact_username_segments(raw, "alice"), expected);
        }
        // Healthy text stays untouched: prose, and a file named after the
        // user (period followed by an extension is not a terminator).
        for raw in ["alice in wonderland", r"D:\mods\alice.mod", "alice.mod is broken"] {
            assert_eq!(redact_username_segments(raw, "alice"), raw);
        }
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
