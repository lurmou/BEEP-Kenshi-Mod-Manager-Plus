//! Port of lib/updater.js: update check against custom manifests and GitHub
//! Releases, plus the in-place Windows installer (staging + detached helper).

use minisign_verify::{PublicKey, Signature};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::command;
use tauri::Emitter;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const GITHUB_REPO: &str = "lurmou/BEEP-Kenshi-Mod-Manager-Plus";
const USER_AGENT: &str = "beep-kenshi-mod-manager-plus";
// Static manifests are tried before GitHub. Add URLs here to self-host updates.
const CUSTOM_SOURCES: &[&str] = &[];

/// Minisign public key for update archives (generated with `tauri signer generate`).
/// Releases must publish `<zip>.sig`; an unsigned update is refused.
const UPDATE_PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDRBOUI5RkJCQTIwNkMyRDQKUldUVXdnYWl1NStiU25oV0JaelZKejNjRUhKOWk0NGxmTmNQc3B0bjFMMTRCSGlNZU9NNXVuWEgK";

/// Last result returned by `check_for_update`: (downloadUrl, fromCustomSource).
/// Used to decide whether a download URL came from a source we control, which
/// mirrors `lastResolved` in updater.js.
static LAST_RESOLVED: Mutex<Option<(String, bool)>> = Mutex::new(None);

fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn read_proxy(app: &tauri::AppHandle) -> Option<String> {
    crate::state::proxy_url(app)
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Verify `<zip>.sig` against the embedded minisign public key.
///
/// Tauri's signer publishes both keys and signatures as base64 of the minisign
/// text block: the public key file wraps a two-line block, the `.sig` file wraps
/// a four-line signature block.
fn verify_update_signature(archive: &Path, signature_b64: &str) -> Result<(), String> {
    use base64::Engine;
    let engine = base64::engine::general_purpose::STANDARD;

    let key_text = engine
        .decode(UPDATE_PUBLIC_KEY.trim())
        .map_err(|e| format!("invalid embedded update key: {e}"))?;
    let key_text = String::from_utf8(key_text)
        .map_err(|e| format!("invalid embedded update key: {e}"))?;
    let key_line = key_text
        .lines()
        .nth(1)
        .ok_or_else(|| "embedded update key is missing its key line".to_string())?;
    let public_key =
        PublicKey::from_base64(key_line).map_err(|e| format!("invalid embedded update key: {e}"))?;

    let signature_text = engine
        .decode(signature_b64.trim())
        .map_err(|e| format!("invalid update signature encoding: {e}"))?;
    let signature_text = String::from_utf8(signature_text)
        .map_err(|e| format!("invalid update signature encoding: {e}"))?;
    let signature =
        Signature::decode(&signature_text).map_err(|e| format!("invalid update signature: {e}"))?;

    let bytes = std::fs::read(archive).map_err(|e| e.to_string())?;
    public_key
        .verify(&bytes, &signature, false)
        .map_err(|e| format!("update signature mismatch: {e}"))
}

fn build_client(app: &tauri::AppHandle, timeout: Duration) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(timeout)
        .user_agent(USER_AGENT)
        .redirect(reqwest::redirect::Policy::limited(4));
    if let Some(proxy) = read_proxy(app) {
        let url = reqwest::Proxy::all(&proxy).map_err(|e| e.to_string())?;
        builder = builder.proxy(url);
    }
    builder.build().map_err(|e| e.to_string())
}

/// Download client: no overall deadline (a slow link must still finish), but a
/// stalled socket is aborted after 120 s — the same intent as the socket
/// timeout in updater.js, unlike reqwest's total-request `timeout`.
fn build_download_client(app: &tauri::AppHandle) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(120))
        .user_agent(USER_AGENT)
        .redirect(reqwest::redirect::Policy::limited(4));
    if let Some(proxy) = read_proxy(app) {
        let url = reqwest::Proxy::all(&proxy).map_err(|e| e.to_string())?;
        builder = builder.proxy(url);
    }
    builder.build().map_err(|e| e.to_string())
}

fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |s: &str| -> Vec<i64> {
        s.trim_start_matches('v')
            .split('.')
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

async fn fetch_text(app: &tauri::AppHandle, url: &str) -> Option<String> {
    let client = build_client(app, Duration::from_secs(8)).ok()?;
    let resp = client.get(url).send().await.ok()?;
    if resp.status() != reqwest::StatusCode::OK {
        return None;
    }
    resp.text().await.ok()
}

async fn check_custom_source(app: &tauri::AppHandle, url: &str) -> Option<Value> {
    let raw = fetch_text(app, url).await?;
    let info: Value = serde_json::from_str(&raw).ok()?;
    let latest = info.get("version")?.as_str()?.trim_start_matches('v').to_string();
    if latest.is_empty() {
        return None;
    }
    let download_url = if cfg!(windows) {
        info.get("win").and_then(|v| v.as_str())
    } else {
        info.get("linux").and_then(|v| v.as_str())
    };
    Some(json!({
        "hasUpdate": compare_versions(&latest, &app_version()) == std::cmp::Ordering::Greater,
        "currentVersion": app_version(),
        "latestVersion": latest,
        "downloadUrl": download_url,
        "releaseUrl": info.get("page").and_then(|v| v.as_str()).unwrap_or(url),
        "releaseName": info.get("name").and_then(|v| v.as_str()).map(|s| s.to_string()).unwrap_or(format!("v{}", latest)),
        "body": info.get("notes").and_then(|v| v.as_str()).unwrap_or(""),
        "source": "custom",
    }))
}

async fn check_github(app: &tauri::AppHandle) -> Option<Value> {
    let raw = fetch_text(
        app,
        &format!("https://api.github.com/repos/{}/releases/latest", GITHUB_REPO),
    )
    .await?;
    let release: Value = serde_json::from_str(&raw).ok()?;
    let latest = release
        .get("tag_name")?
        .as_str()?
        .trim_start_matches('v')
        .to_string();
    if latest.is_empty() {
        return None;
    }

    // Pick the asset for THIS OS by name, not upload order.
    let mut download_url = None;
    if let Some(assets) = release.get("assets").and_then(|v| v.as_array()) {
        for asset in assets {
            let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let url = asset.get("browser_download_url").and_then(|v| v.as_str());
            if let Some(url) = url {
                if cfg!(windows) && name.to_lowercase().contains("win") && name.to_lowercase().ends_with(".zip") {
                    download_url = Some(url.to_string());
                    break;
                }
                if !cfg!(windows) && name.to_lowercase().contains("linux") {
                    download_url = Some(url.to_string());
                    break;
                }
            }
        }
    }

    Some(json!({
        "hasUpdate": compare_versions(&latest, &app_version()) == std::cmp::Ordering::Greater,
        "currentVersion": app_version(),
        "latestVersion": latest,
        "downloadUrl": download_url,
        "releaseUrl": release.get("html_url").and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or(format!("https://github.com/{}/releases/latest", GITHUB_REPO)),
        "releaseName": release.get("name").and_then(|v| v.as_str()).map(|s| s.to_string()).unwrap_or(format!("v{}", latest)),
        "body": release.get("body").and_then(|v| v.as_str()).unwrap_or(""),
        "source": "github",
    }))
}

fn remember_resolved(info: &Value) {
    let url = info
        .get("downloadUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let custom = info.get("source").and_then(|v| v.as_str()) == Some("custom");
    if let Ok(mut slot) = LAST_RESOLVED.lock() {
        *slot = Some((url, custom));
    }
}

/// Workshop copies are updated by Steam. Letting the in-app updater replace the
/// executable would fight the Steam client and could be overwritten on the next
/// Workshop update, so updates are disabled when the executable lives under
/// `steamapps/workshop/content/233860/`.
fn is_workshop_path(path: &std::path::Path) -> bool {
    let normalized = path.to_string_lossy().replace('/', "\\").to_lowercase();
    normalized.contains("\\steamapps\\workshop\\content\\233860\\")
}

pub(crate) fn is_workshop_install() -> bool {
    std::env::current_exe()
        .ok()
        .map(|path| is_workshop_path(&path))
        .unwrap_or(false)
}

/// Look for a newer version. Custom manifests win; GitHub is the fallback.
#[command]
pub async fn check_for_update(app: tauri::AppHandle) -> Value {
    if is_workshop_install() {
        return json!({
            "hasUpdate": false,
            "currentVersion": app_version(),
            "latestVersion": app_version(),
            "downloadUrl": null,
            "releaseUrl": format!("https://github.com/{}/releases/latest", GITHUB_REPO),
            "releaseName": "",
            "body": "",
            "source": "steam-workshop",
            "managedBySteam": true,
        });
    }
    for url in CUSTOM_SOURCES {
        if let Some(result) = check_custom_source(&app, url).await {
            remember_resolved(&result);
            return result;
        }
    }
    match check_github(&app).await {
        Some(result) => {
            remember_resolved(&result);
            result
        }
        None => {
            log::warn!("update check failed: no update source was reachable");
            Value::Null
        }
    }
}

/// Zip asset names must indicate a Windows build unless the URL came from a
/// manifest we control (mirrors the trust rule in updater.js).
fn is_trusted_asset(download_url: &str) -> bool {
    match LAST_RESOLVED.lock() {
        Ok(slot) => matches!(slot.as_ref(), Some((url, true)) if url == download_url),
        Err(_) => false,
    }
}

/// Download the update zip and hand the swap to a detached helper script.
/// Progress is emitted as `update-progress` events ({ received, total }).
#[command]
pub async fn download_update(
    app: tauri::AppHandle,
    download_url: String,
) -> Value {
    if is_workshop_install() {
        return json!({ "success": false, "error": "Updates for the Steam Workshop copy are managed by Steam." });
    }
    if !cfg!(windows) {
        return json!({ "success": false, "error": "Automatic install is only supported on Windows. Please download the update manually." });
    }

    let file_name = download_url
        .split('?')
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_lowercase();
    if !file_name.ends_with(".zip") {
        return json!({ "success": false, "error": "The update asset is not a .zip archive." });
    }
    if !file_name.contains("win") && !is_trusted_asset(&download_url) {
        return json!({ "success": false, "error": "Refusing to install a non-Windows build. Download the update manually." });
    }

    // Staging area: %TEMP%/beep-update-<random>
    let tmp_dir = std::env::temp_dir().join(format!(
        "beep-update-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    if std::fs::create_dir_all(&tmp_dir).is_err() {
        return json!({ "success": false, "error": "Failed to create a temporary folder." });
    }
    let zip_path = tmp_dir.join("update.zip");
    let staging_dir = tmp_dir.join("staging");

    // Download with progress events.
    let client = match build_download_client(&app) {
        Ok(c) => c,
        Err(e) => return json!({ "success": false, "error": e }),
    };
    let response = match client.get(&download_url).send().await {
        Ok(r) => r,
        Err(e) => return json!({ "success": false, "error": e.to_string() }),
    };
    if response.status() != reqwest::StatusCode::OK {
        log::warn!("update download failed: HTTP {}", response.status().as_u16());
        return json!({ "success": false, "error": format!("Download failed: HTTP {}", response.status().as_u16()) });
    }
    let total = response.content_length().unwrap_or(0);
    let mut file = match std::fs::File::create(&zip_path) {
        Ok(f) => f,
        Err(e) => return json!({ "success": false, "error": e.to_string() }),
    };
    use futures_util::StreamExt;
    let mut stream = response.bytes_stream();
    let mut received: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(bytes) => {
                if file.write_all(&bytes).is_err() {
                    return json!({ "success": false, "error": "Failed to write the update file." });
                }
                received += bytes.len() as u64;
                // Throttle like main.js: at most one event per 250 ms.
                if last_emit.elapsed().as_millis() >= 250 {
                    last_emit = std::time::Instant::now();
                    let _ = app.emit("update-progress", json!({ "received": received, "total": total }));
                }
            }
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        }
    }
    drop(file);
    let _ = app.emit("update-progress", json!({ "received": received, "total": total }));

    // Integrity: the release publishes `<zip>.sha256`. When present, the
    // downloaded archive must match it before anything is extracted; older
    // releases without a checksum asset keep working but are logged.
    let checksum_url = format!("{}.sha256", download_url);
    match fetch_text(&app, &checksum_url).await {
        Some(text) => {
            let expected = text
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_lowercase();
            match sha256_file(&zip_path) {
                Ok(actual) if !expected.is_empty() && expected == actual => {
                    log::info!("update archive checksum verified: {actual}");
                }
                Ok(actual) => {
                    log::warn!("update checksum mismatch: expected {expected}, got {actual}");
                    return json!({ "success": false, "error": "The update failed its checksum verification. Download it manually from the release page." });
                }
                Err(error) => {
                    log::warn!("could not hash the update archive: {error}");
                    return json!({ "success": false, "error": format!("Could not verify the update archive: {error}") });
                }
            }
        }
        None => {
            log::warn!("no .sha256 asset published for this update; skipping the integrity check");
        }
    }

    // Authenticity: every release must ship `<zip>.sig`; unsigned archives are
    // refused so a compromised mirror cannot push arbitrary code.
    let signature_url = format!("{}.sig", download_url);
    match fetch_text(&app, &signature_url).await {
        Some(signature) => match verify_update_signature(&zip_path, &signature) {
            Ok(()) => log::info!("update archive signature verified"),
            Err(error) => {
                log::warn!("update signature check failed: {error}");
                return json!({ "success": false, "error": "The update failed its signature verification. Download it manually from the release page." });
            }
        },
        None => {
            log::warn!("update is not signed: {signature_url} is missing");
            return json!({ "success": false, "error": "This update is not signed and was refused. Download it manually from the release page." });
        }
    }

    // Extract with PowerShell Expand-Archive (same as the Electron build).
    let mut extract_cmd = tokio::process::Command::new("powershell.exe");
    extract_cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        &format!(
            "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
            zip_path.to_string_lossy().replace('\'', "''"),
            staging_dir.to_string_lossy().replace('\'', "''"),
        ),
    ]);
    // A GUI-subsystem process would otherwise pop a console window.
    #[cfg(windows)]
    extract_cmd.creation_flags(CREATE_NO_WINDOW);
    let extract = extract_cmd.output().await;
    match extract {
        Ok(out) if out.status.success() => {}
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            log::warn!("update extraction failed: {stderr}");
            return json!({ "success": false, "error": format!("Extraction failed: {}", if stderr.is_empty() { "PowerShell failed".into() } else { stderr }) });
        }
        Err(e) => return json!({ "success": false, "error": format!("Extraction failed: {}", e) }),
    }

    let exe_name = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
        .unwrap_or_else(|| "beep-kenshi-mod-manager-plus.exe".to_string());
    let app_path = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));

    let source_dir = find_app_root(&staging_dir, &exe_name);

    // Detached helper: waits for this PID to exit, robocopy, relaunch, cleanup.
    let helper_path = tmp_dir.join("apply-update.cmd");
    let helper_script = "@echo off\r\n:wait\r\ntasklist /FI \"PID eq %BEEP_PID%\" 2>nul | find \"%BEEP_PID%\" >nul\r\nif not errorlevel 1 (\r\n  timeout /t 1 /nobreak >nul\r\n  goto wait\r\n)\r\nrobocopy \"%BEEP_SRC%\" \"%BEEP_DST%\" /E /IS /IT /R:5 /W:2 /NFL /NDL /NJH /NJS >nul\r\nstart \"\" \"%BEEP_EXE%\"\r\nrd /s /q \"%BEEP_SRC%\" >nul 2>nul\r\n";
    if std::fs::write(&helper_path, helper_script).is_err() {
        return json!({ "success": false, "error": "Failed to write the update helper." });
    }

    let exe_path = app_path.join(&exe_name);
    let pid = std::process::id();
    let mut helper_cmd = std::process::Command::new("cmd.exe");
    helper_cmd
        .args(["/c", &helper_path.to_string_lossy()])
        .env("BEEP_PID", pid.to_string())
        .env("BEEP_SRC", &source_dir)
        .env("BEEP_DST", &app_path)
        .env("BEEP_EXE", &exe_path);
    #[cfg(windows)]
    helper_cmd.creation_flags(CREATE_NO_WINDOW);
    if helper_cmd.spawn().is_err() {
        log::warn!("failed to start the update helper");
        return json!({ "success": false, "error": "Failed to start the update helper." });
    }

    // The helper waits for this PID to exit before swapping the .exe, so quit
    // shortly after the result reaches the renderer (main.js does the same).
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        handle.exit(0);
    });

    json!({ "success": true, "willRestart": true })
}

/// electron-builder zips the output directory contents; tolerate one wrapping folder.
fn find_app_root(dir: &Path, exe_name: &str) -> PathBuf {
    if dir.join(exe_name).exists() {
        return dir.to_path_buf();
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        let dirs: Vec<PathBuf> = entries
            .flatten()
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .map(|e| e.path())
            .collect();
        if dirs.len() == 1 && dirs[0].join(exe_name).exists() {
            return dirs[0].clone();
        }
    }
    dir.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::is_workshop_path;
    use std::path::Path;

    #[test]
    fn detects_workshop_install_paths() {
        assert!(is_workshop_path(Path::new(
            r"C:\Program Files (x86)\Steam\steamapps\workshop\content\233860\3618459884\beep.exe"
        )));
        assert!(is_workshop_path(Path::new(
            "D:/SteamLibrary/steamapps/workshop/content/233860/123/beep.exe"
        )));
        assert!(!is_workshop_path(Path::new(
            r"C:\SteamLibrary\steamapps\common\Kenshi\beep.exe"
        )));
        assert!(!is_workshop_path(Path::new(
            r"C:\SteamLibrary\steamapps\workshop\content\2338600\beep.exe"
        )));
    }
}
