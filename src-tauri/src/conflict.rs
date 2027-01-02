//! Port of lib/conflict-detector.js, lib/zone-diff.js and lib/result-cache.js.
//!
//! Heavy parsing runs on async command threads (Tauri runs them off the main
//! thread), so the WebView stays responsive — the same reason Electron used a
//! utility-process worker.

use crate::binary_parser::{parse_fcs_def, parse_level_data, parse_mod_data, Touch};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;

/// Set by `cancel_conflicts`; checked between mods and level files.
static SCAN_CANCELLED: AtomicBool = AtomicBool::new(false);

fn cancelled() -> bool {
    SCAN_CANCELLED.load(Ordering::Relaxed)
}

/// FNV-1a over string parts. Used to deduplicate touches without allocating a
/// formatted key; a matching key string is only built once per unique touch.
fn hash_parts(parts: &[&[u8]]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for part in parts {
        for byte in *part {
            hash ^= *byte as u64;
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Dedupe/grouping identity is the record's string_id (see Touch), never
/// its display name: same-name records are distinct, renamed records are
/// the same. `tag` separates id identities from name fallbacks.
fn touch_key_hash(kind: &str, tag: &str, identity: &str, key: &str) -> u64 {
    hash_parts(&[
        kind.as_bytes(),
        tag.as_bytes(),
        identity.as_bytes(),
        key.as_bytes(),
    ])
}

fn level_touch_key_hash(
    prefix: &str,
    kind: &str,
    tag: &str,
    identity: &str,
    key: &str,
) -> u64 {
    hash_parts(&[
        prefix.as_bytes(),
        kind.as_bytes(),
        tag.as_bytes(),
        identity.as_bytes(),
        key.as_bytes(),
    ])
}

// ---------------------------------------------------------------------------
// Result cache (port of result-cache.js: 2 entries, 5-minute TTL)
// ---------------------------------------------------------------------------

const MAX_ENTRIES: usize = 2;
const TTL: Duration = Duration::from_secs(5 * 60);

struct CacheEntry {
    key: String,
    data: Value,
    at: Instant,
}

fn cache() -> &'static Mutex<Vec<CacheEntry>> {
    static CACHE: OnceLock<Mutex<Vec<CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

fn stat_line(path: &Path) -> String {
    match fs::metadata(path) {
        Ok(meta) => {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .unwrap_or(0);
            format!("{}|{}|{}", path.to_string_lossy(), meta.len(), mtime)
        }
        Err(_) => format!("{}|-", path.to_string_lossy()),
    }
}

/// Digest of everything one mod contributes to the scan: its identity, the
/// .mod file itself, and every asset/level/zone file the scan walks (the
/// same set `walk_dir` returns, so dotfiles, .img previews and nested .mod
/// files stay excluded). Keying the caches on the .mod alone served stale
/// results for up to the disk TTL when only files inside the mod folder
/// changed — `invalidate_conflict_cache` clears memory, but the disk entry
/// was still reachable under the unchanged fingerprint.
fn mod_digest(mod_entry: &Value) -> u64 {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    mod_entry
        .get("filename")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .hash(&mut hasher);
    let file_path = mod_entry
        .get("filePath")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    stat_line(Path::new(file_path)).hash(&mut hasher);
    if let Some(dir) = Path::new(file_path).parent() {
        // read_dir order is OS-dependent; sort so an untouched tree always
        // produces the same digest.
        let mut assets = walk_dir(dir);
        assets.sort();
        for rel_path in &assets {
            rel_path.hash(&mut hasher);
            stat_line(&dir.join(rel_path)).hash(&mut hasher);
        }
    }
    hasher.finish()
}

fn fingerprint(active_mods: &[Value], game_path: &str) -> String {
    // Simple stable hash over the per-mod digests (the JS build used sha1,
    // but the key is internal only — any stable digest works). Digests are
    // computed in parallel because the asset walk dominates; they are
    // combined in load order so reordering mods changes the key. fcs.def is
    // included because the scan reads property descriptions from it.
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let digests: Vec<u64> = active_mods.par_iter().map(mod_digest).collect();
    let mut hasher = DefaultHasher::new();
    game_path.hash(&mut hasher);
    if !game_path.is_empty() {
        stat_line(&Path::new(game_path).join("fcs.def")).hash(&mut hasher);
    }
    for digest in digests {
        digest.hash(&mut hasher);
    }
    format!("{:016x}", hasher.finish())
}

pub fn cache_get(key: &str) -> Option<Value> {
    let mut store = cache().lock().ok()?;
    let now = Instant::now();
    let idx = store.iter().position(|e| e.key == key)?;
    if now.duration_since(store[idx].at) > TTL {
        store.remove(idx);
        return None;
    }
    let hit = store.remove(idx);
    store.push(hit); // refresh LRU position
    store.last().map(|e| e.data.clone())
}

pub fn cache_set(key: String, data: Value) {
    let mut store = match cache().lock() {
        Ok(s) => s,
        Err(_) => return,
    };
    store.retain(|e| e.key != key);
    store.push(CacheEntry { key, data, at: Instant::now() });
    while store.len() > MAX_ENTRIES {
        store.remove(0);
    }
}

pub fn cache_clear() {
    if let Ok(mut store) = cache().lock() {
        store.clear();
    }
}

// ---------------------------------------------------------------------------
// Persistent cache: survives restarts so the first scan of a session is instant.
// Keyed by the same fingerprint (every file the scan reads: path + size +
// mtime), with a TTL bounding the residual blind spot — a file replaced with
// identical size and mtime (e.g. a timestamp-preserving unzip) is invisible
// to any stat-based key.
// ---------------------------------------------------------------------------

// v4: conflict grouping switched from display name to record string_id;
// v3 results contain same-name false positives and miss renamed records.
const DISK_CACHE_VERSION: u64 = 4;
const DISK_CACHE_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const DISK_CACHE_MAX_BYTES: u64 = 32 * 1024 * 1024;

fn disk_cache_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_cache_dir()
        .ok()
        .map(|dir| dir.join("conflicts.json"))
}

/// Freshness of a disk-cache entry written at `saved_at`, read at `now`.
///
/// A `savedAt` in the future (the system clock was ahead when the entry
/// was written and has since been corrected, or the file was copied from
/// a machine whose clock is ahead) must not count as age zero: computing
/// the age as `now.saturating_sub(saved_at)` on every read keeps it at
/// zero until real time passes the future timestamp, so the TTL that
/// bounds the fingerprint's stat blind spot never fires and a stale
/// result can be served for as long as the clock was ahead. HTTP caching
/// clamps apparent age at zero too (RFC 9111 section 4.2.3), but there
/// resident time is added on top, so the entry still ages; a bare
/// timestamp difference recomputed per read has no such term. Rejecting
/// future timestamps fails closed: the cost is one rescan.
fn disk_cache_fresh(saved_at: u64, now: u64) -> bool {
    saved_at <= now && now - saved_at <= DISK_CACHE_TTL.as_secs()
}

fn disk_cache_get(app: &tauri::AppHandle, key: &str) -> Option<Value> {
    let path = disk_cache_path(app)?;
    if fs::metadata(&path).ok()?.len() > DISK_CACHE_MAX_BYTES {
        return None;
    }
    let text = fs::read_to_string(&path).ok()?;
    let payload: Value = serde_json::from_str(&text).ok()?;
    if payload.get("version").and_then(|v| v.as_u64()) != Some(DISK_CACHE_VERSION) {
        return None;
    }
    if payload.get("fingerprint").and_then(|v| v.as_str()) != Some(key) {
        return None;
    }
    let saved_at = payload.get("savedAt").and_then(|v| v.as_u64())?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_secs();
    if !disk_cache_fresh(saved_at, now) {
        return None;
    }
    payload.get("data").cloned()
}

fn disk_cache_set(app: &tauri::AppHandle, key: &str, data: &Value) {
    let Some(path) = disk_cache_path(app) else {
        return;
    };
    let Some(dir) = path.parent() else {
        return;
    };
    let saved_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let payload = json!({
        "version": DISK_CACHE_VERSION,
        "fingerprint": key,
        "savedAt": saved_at,
        "data": data,
    });
    let Ok(text) = serde_json::to_string(&payload) else {
        return;
    };
    if text.len() as u64 > DISK_CACHE_MAX_BYTES {
        return;
    }
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    // Write then rename so a crash cannot leave a truncated cache behind.
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, text).is_err() {
        return;
    }
    let _ = fs::remove_file(&path);
    let _ = fs::rename(&tmp, &path);
}

// ---------------------------------------------------------------------------
// Conflict detection (port of conflict-detector.js)
// ---------------------------------------------------------------------------

/// Insertion-ordered map. The JS detector kept these as plain objects, whose
/// keys iterate in first-insertion order; HashMap iteration is randomized per
/// process, which made conflict lists reorder on every scan.
struct OrderedMap<V> {
    keys: Vec<String>,
    values: FxHashMap<String, V>,
}

impl<V> Default for OrderedMap<V> {
    fn default() -> Self {
        Self {
            keys: Vec::new(),
            values: FxHashMap::default(),
        }
    }
}

impl<V> OrderedMap<V> {
    fn get(&self, key: &str) -> Option<&V> {
        self.values.get(key)
    }

    fn insert(&mut self, key: String, value: V) {
        if self.values.insert(key.clone(), value).is_none() {
            self.keys.push(key);
        }
    }

    fn with_entry<F: FnOnce() -> V>(&mut self, key: &str, make: F) -> &mut V {
        if !self.values.contains_key(key) {
            self.keys.push(key.to_string());
            self.values.insert(key.to_string(), make());
        }
        self.values.get_mut(key).expect("inserted above")
    }

    fn iter_in_order(&self) -> impl Iterator<Item = (&String, &V)> {
        self.keys
            .iter()
            .filter_map(|k| self.values.get(k).map(|v| (k, v)))
    }

    fn values_in_order(&self) -> impl Iterator<Item = &V> {
        self.keys.iter().filter_map(|k| self.values.get(k))
    }
}

/// Recursively collect asset files (relative, forward slashes), skipping .mod,
/// .img and dotfiles.
fn walk_dir(dir: &Path) -> Vec<String> {
    // Build relative paths from a prefix string instead of joining/stripping
    // paths for every entry; this dominated the asset phase on large mod trees.
    fn collect(dir: &Path, prefix: &str, out: &mut Vec<String>) {
        let entries = match fs::read_dir(dir) {
            Ok(e) => e,
            Err(_) => return,
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let file_type = match entry.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            if file_type.is_dir() {
                collect(&entry.path(), &format!("{prefix}{name}/"), out);
            } else if file_type.is_file() {
                let lower = name.to_lowercase();
                if lower.ends_with(".mod") || lower.ends_with(".img") {
                    continue;
                }
                out.push(format!("{prefix}{name}"));
            }
        }
    }

    let mut results = Vec::new();
    collect(dir, "", &mut results);
    results
}

/// First entry per key, preserving order. A mod can contribute several
/// same-stem .level files (e.g. interiors.level in two subfolders); the
/// per-file `seen` set resets between them, so one mod can appear twice
/// in a level hash group. A conflict needs 2+ distinct mods, and each
/// mod is listed once (first value wins, matching within-file dedupe).
fn first_per_key<E, K: Eq>(entries: &[E], key: impl Fn(&E) -> K) -> Vec<&E> {
    let mut seen: Vec<K> = Vec::new();
    let mut out = Vec::new();
    for e in entries {
        let k = key(e);
        if !seen.contains(&k) {
            seen.push(k);
            out.push(e);
        }
    }
    out
}

fn mods_in_order(entries: &[(&String, usize)]) -> Vec<Value> {
    let mut list: Vec<(String, usize)> = entries
        .iter()
        .map(|(f, pos)| ((*f).clone(), *pos))
        .collect();
    list.sort_by_key(|(_, pos)| *pos);
    list.into_iter()
        .map(|(filename, load_order)| json!({ "filename": filename, "loadOrder": load_order }))
        .collect()
}

/// The shared conflict detection entry point.
/// `active_mods`: [{ filename, filePath }] in load order.
/// Returns None when the scan was cancelled.
pub fn detect_conflicts(
    app: &tauri::AppHandle,
    active_mods: &[Value],
    game_path: Option<&str>,
    progress: &dyn Fn(&str, usize, usize),
) -> Option<Value> {
    SCAN_CANCELLED.store(false, Ordering::Relaxed);
    let emit_progress = |phase: &str, done: usize, total: usize| progress(phase, done, total);

    let cache_key = fingerprint(active_mods, game_path.unwrap_or(""));
    if let Some(cached) = cache_get(&cache_key) {
        emit_progress("cache", 1, 1);
        return Some(cached);
    }
    if let Some(cached) = disk_cache_get(app, &cache_key) {
        cache_set(cache_key.clone(), cached.clone());
        emit_progress("cache", 1, 1);
        return Some(cached);
    }

    // Mod metadata is indexed instead of copied into every intermediate entry.
    let filenames: Vec<String> = active_mods
        .iter()
        .map(|m| {
            m.get("filename")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        })
        .collect();
    let file_paths: Vec<String> = active_mods
        .iter()
        .map(|m| {
            m.get("filePath")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        })
        .collect();

    // Load order position per filename (position + 1, matching the JS build).
    let order_index: FxHashMap<String, usize> = active_mods
        .iter()
        .enumerate()
        .filter_map(|(i, m)| {
            m.get("filename")
                .and_then(|v| v.as_str())
                .map(|f| (f.to_string(), i + 1))
        })
        .collect();

    let fcs_def = game_path.and_then(parse_fcs_def);

    let touch_cache = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|dir| dir.join("touches"));

    // Phase 1: parse all mods and collect what each touches.
    let scan_started = Instant::now();
    // `hash_meta` keeps type/name/key once per hash; entries only carry the mod
    // index and the representative value.
    let mut hash_meta: FxHashMap<String, (Arc<str>, Arc<str>, String)> = FxHashMap::default();
    let mut hash_to_mods: OrderedMap<Vec<(usize, String)>> = OrderedMap::default();
    let mut parse_errors: Vec<String> = Vec::new();

    for (mi, _mod_entry) in active_mods.iter().enumerate() {
        if cancelled() {
            return None;
        }
        let touches = parse_mod_data(Path::new(&file_paths[mi]), touch_cache.as_deref());
        let touches = match touches {
            Some(t) => t,
            None => {
                parse_errors.push(filenames[mi].clone());
                emit_progress("mods", mi + 1, active_mods.len());
                continue;
            }
        };

        let mut seen: FxHashSet<u64> = FxHashSet::default();
        for t in &touches {
            let (tag, identity) = t.identity_parts();
            if !seen.insert(touch_key_hash(&t.kind, tag, identity, &t.key)) {
                continue; // dedupe within the same mod
            }
            let hash = format!("{}|{}|{}", t.kind, t.identity_key(), t.key);
            hash_meta
                .entry(hash.clone())
                .or_insert_with(|| (t.kind.clone(), t.name.clone(), t.key.clone()));
            hash_to_mods
                .with_entry(&hash, Vec::new)
                .push((mi, t.value.clone()));
        }
        emit_progress("mods", mi + 1, active_mods.len());
    }

    // Phase 2: find data conflicts (hashes touched by 2+ mods).
    let mods_done = scan_started.elapsed().as_millis();
    let mut mod_conflicts: Map<String, Value> = Map::new();
    let mut total_conflicts = 0usize;

    let push_conflict = |mod_conflicts: &mut Map<String, Value>, filename: &str, entry: Value| {
        let list = mod_conflicts
            .entry(filename.to_string())
            .or_insert_with(|| json!([]));
        if let Value::Array(arr) = list {
            arr.push(entry);
        }
    };

    for (hash, entries) in hash_to_mods.iter_in_order() {
        if entries.len() < 2 {
            continue;
        }
        // Skip when every mod sets the same value (not a real conflict).
        let vals: Vec<&str> = entries.iter().map(|(_, value)| value.as_str()).collect();
        if vals.len() > 1 && vals.iter().all(|v| *v == vals[0]) {
            continue;
        }
        total_conflicts += 1;

        let (ctype, cname, ckey) = match hash_meta.get(hash) {
            Some((kind, name, key)) => (kind.as_ref(), name.as_ref(), key.as_str()),
            None => ("", "", ""),
        };

        let order_refs: Vec<(&String, usize)> = entries
            .iter()
            .map(|(mi, _)| {
                let name = &filenames[*mi];
                (name, order_index.get(name).copied().unwrap_or(0))
            })
            .collect();
        let all_mods = mods_in_order(&order_refs);
        let winner = all_mods
            .last()
            .and_then(|v| v.get("filename").and_then(|f| f.as_str()))
            .unwrap_or("")
            .to_string();

        let mut values = Map::new();
        for (mi, value) in entries {
            values.insert(filenames[*mi].clone(), json!(value));
        }

        // Property description from fcs.def
        let key_desc = fcs_def
            .as_ref()
            .and_then(|d| d.descriptions.get(&(ctype.to_string(), ckey.to_string())))
            .cloned()
            .unwrap_or_default();

        let conflict = json!({
            "type": ctype,
            "name": cname,
            "key": ckey,
            "keyDesc": key_desc,
            "allMods": all_mods,
            "winner": winner,
            "values": Value::Object(values),
        });

        for (mi, _) in entries {
            push_conflict(&mut mod_conflicts, &filenames[*mi], conflict.clone());
        }
    }

    // Phase 3: scan mod directories for asset files and zone/level data.
    let data_done = scan_started.elapsed().as_millis();
    // Walk and classify per mod in parallel, then merge in mod order so the
    // conflict lists keep the same insertion order as the sequential version.
    struct ModScan {
        assets: Vec<(String, String)>,
        levels: Vec<(PathBuf, String)>,
        zones: Vec<(i32, i32, PathBuf)>,
    }

    let mod_dirs: Vec<Option<PathBuf>> = file_paths
        .iter()
        .map(|path| Path::new(path).parent().map(|dir| dir.to_path_buf()))
        .collect();

    let scans: Vec<ModScan> = mod_dirs
        .par_iter()
        .map(|dir| {
            let mut scan = ModScan {
                assets: Vec::new(),
                levels: Vec::new(),
                zones: Vec::new(),
            };
            let Some(dir) = dir else {
                return scan;
            };
            for rel_path in walk_dir(dir) {
                let lower = rel_path.to_lowercase();
                if lower.ends_with(".level") {
                    // leveldata.level is a region INDEX, not edit data — skip it.
                    if Path::new(&lower)
                        .file_name()
                        .map(|n| n == "leveldata.level")
                        .unwrap_or(false)
                    {
                        continue;
                    }
                    scan.levels.push((dir.join(&rel_path), rel_path));
                } else if lower.ends_with(".zone") {
                    // zone.X.Y.zone — the sector is in the filename
                    let base = Path::new(&lower)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("");
                    let parts: Vec<&str> = base.split('.').collect();
                    if parts.len() == 4 && parts[0] == "zone" {
                        if let (Ok(zx), Ok(zy)) = (parts[1].parse::<i32>(), parts[2].parse::<i32>()) {
                            scan.zones.push((zx, zy, dir.join(&rel_path)));
                        }
                    }
                } else {
                    scan.assets.push((lower, rel_path));
                }
            }
            scan
        })
        .collect();

    let mut asset_to_mods: OrderedMap<Vec<(usize, String)>> = OrderedMap::default();
    let mut level_files: Vec<(usize, PathBuf, String)> = Vec::new(); // (modIndex, absPath, relPath)
    let mut zone_files: Vec<(usize, i32, i32, PathBuf)> = Vec::new(); // (modIndex, zx, zy, absPath)

    for (mi, scan) in scans.into_iter().enumerate() {
        if cancelled() {
            return None;
        }
        for (lower, rel_path) in scan.assets {
            asset_to_mods
                .with_entry(&lower, Vec::new)
                .push((mi, rel_path));
        }
        for (abs_path, rel_path) in scan.levels {
            level_files.push((mi, abs_path, rel_path));
        }
        for (zx, zy, abs_path) in scan.zones {
            zone_files.push((mi, zx, zy, abs_path));
        }
        emit_progress("assets", mi + 1, active_mods.len());
    }

    // Asset file conflicts (meshes, textures, sounds, ...)
    for (_path, entries) in asset_to_mods.iter_in_order() {
        if entries.len() < 2 {
            continue;
        }
        total_conflicts += 1;

        let rel_path = &entries[0].1;
        let (folder, file) = match rel_path.rfind('/') {
            Some(i) => (&rel_path[..i], &rel_path[i + 1..]),
            None => (".", rel_path.as_str()),
        };

        let order_refs: Vec<(&String, usize)> = entries
            .iter()
            .map(|(mi, _)| {
                let name = &filenames[*mi];
                (name, order_index.get(name).copied().unwrap_or(0))
            })
            .collect();
        let all_mods = mods_in_order(&order_refs);
        let winner = all_mods
            .last()
            .and_then(|v| v.get("filename").and_then(|f| f.as_str()))
            .unwrap_or("")
            .to_string();

        let conflict = json!({
            "type": "ASSET",
            "name": folder,
            "key": file,
            "allMods": all_mods,
            "winner": winner,
        });
        for (mi, _) in entries {
            push_conflict(&mut mod_conflicts, &filenames[*mi], conflict.clone());
        }
    }

    // Per-mod exterior sectors from zone.X.Y.zone filenames.
    let assets_done = scan_started.elapsed().as_millis();
    let mut exterior_zones_by_mod: OrderedMap<OrderedMap<(i32, i32, PathBuf)>> =
        OrderedMap::default();
    let mut sector_to_mods: OrderedMap<Vec<String>> = OrderedMap::default();
    for (mi, zx, zy, path) in &zone_files {
        let mod_filename = &filenames[*mi];
        let key = format!("{},{}", zx, zy);
        exterior_zones_by_mod
            .with_entry(mod_filename, OrderedMap::default)
            .insert(key.clone(), (*zx, *zy, path.clone()));
        let mods = sector_to_mods.with_entry(&key, Vec::new);
        if !mods.contains(mod_filename) {
            mods.push(mod_filename.clone());
        }
    }

    // Phase 4: deep-parse .level files for item-level conflicts.
    let mut level_meta: FxHashMap<String, (Arc<str>, Arc<str>, String)> = FxHashMap::default();
    type LevelHashToMods = OrderedMap<Vec<(usize, String, Option<Arc<Vec<(i32, i32)>>>)>>;
    let mut level_hash_to_mods: LevelHashToMods = OrderedMap::default();
    let mut per_mod_edits: OrderedMap<(BTreeMap<String, Value>, BTreeMap<String, Value>)> =
        OrderedMap::default();

    // Interior edits have no sector of their own — place them at the mod's edited sectors.
    let mut mod_zones: FxHashMap<String, Vec<(i32, i32)>> = FxHashMap::default();
    for (mod_file, zone_map) in exterior_zones_by_mod.iter_in_order() {
        mod_zones.insert(
            mod_file.clone(),
            zone_map
                .values_in_order()
                .map(|(zx, zy, _)| (*zx, *zy))
                .collect(),
        );
    }

    for (li, (mi, path, rel_path)) in level_files.iter().enumerate() {
        if cancelled() {
            return None;
        }
        let touches = parse_level_data(path, touch_cache.as_deref());
        if let Some(touches) = touches {
            let mod_filename = &filenames[*mi];
            let prefix = Path::new(rel_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_uppercase();
            let is_interiors = prefix == "INTERIORS";
            let mod_zone_list = if is_interiors {
                mod_zones.get(mod_filename).cloned()
            } else {
                None
            };
            // Shared between every touch of this file: the JS build stores the
            // same array reference, so copying it per property would multiply
            // memory by (touches x sectors).
            let shared_zones: Option<Arc<Vec<(i32, i32)>>> =
                mod_zone_list.as_ref().map(|zones| Arc::new(zones.clone()));

            let level_type: Arc<str> = Arc::from(format!("LEVEL:{}", prefix));
            let unnamed: Arc<str> = Arc::from("(unnamed)");
            let mut seen: FxHashSet<u64> = FxHashSet::default();
            let mut interior_items: Vec<Value> = Vec::new();
            let mut interior_count: i64 = 0;

            for t in &touches {
                let (tag, identity) = t.identity_parts();
                if !seen.insert(level_touch_key_hash(&prefix, &t.kind, tag, identity, &t.key)) {
                    continue;
                }
                let hash = format!("{}:{}|{}|{}", prefix, t.kind, t.identity_key(), t.key);

                // Interior edits have no sector of their own, so the "All Edits"
                // bucket is identical for every sector the mod edits. Collect it
                // once instead of once per (property, sector): the JS build did
                // the latter, which is O(touches x sectors) and dominated the
                // scan for world-overhaul mods.
                if is_interiors {
                    interior_count += 1;
                    if interior_items.len() < 40 {
                        interior_items.push(json!({
                            "type": t.kind,
                            "name": if t.name.is_empty() { unnamed.clone() } else { t.name.clone() },
                            "prop": t.key,
                        }));
                    }
                }

                let display_name: Arc<str> = if t.name.is_empty() {
                    unnamed.clone()
                } else {
                    t.name.clone()
                };
                level_meta
                    .entry(hash.clone())
                    .or_insert_with(|| (level_type.clone(), display_name, t.key.clone()));
                level_hash_to_mods
                    .with_entry(&hash, Vec::new)
                    .push((*mi, t.value.clone(), shared_zones.clone()));
            }

            if is_interiors && interior_count > 0 {
                if let Some(zones) = &mod_zone_list {
                    let layers = per_mod_edits
                        .with_entry(mod_filename, || (BTreeMap::new(), BTreeMap::new()));
                    for (zx, zy) in zones {
                        let z_key = format!("{},{}", zx, zy);
                        let bucket = layers.1.entry(z_key).or_insert_with(|| {
                            json!({ "zx": zx, "zy": zy, "items": [], "itemCount": 0 })
                        });
                        if let Some(obj) = bucket.as_object_mut() {
                            let count = obj.get("itemCount").and_then(|c| c.as_i64()).unwrap_or(0);
                            obj.insert("itemCount".to_string(), json!(count + interior_count));
                            if let Some(items) = obj.get_mut("items").and_then(|v| v.as_array_mut()) {
                                let room = 40usize.saturating_sub(items.len());
                                items.extend(interior_items.iter().take(room).cloned());
                            }
                        }
                    }
                }
            }
        }
        emit_progress("levels", li + 1, level_files.len());
    }

    for (hash, raw_entries) in level_hash_to_mods.iter_in_order() {
        // One entry per mod: same-stem .level files inside a single mod
        // must not make the mod conflict with itself.
        let entries = first_per_key(raw_entries, |(mi, _, _)| *mi);
        if entries.len() < 2 {
            continue;
        }
        let vals: Vec<&str> = entries.iter().map(|(_, value, _)| value.as_str()).collect();
        if vals.len() > 1 && vals.iter().all(|v| *v == vals[0]) {
            continue;
        }
        total_conflicts += 1;

        let (ctype, cname, ckey) = match level_meta.get(hash) {
            Some((kind, name, key)) => (kind.as_ref(), name.as_ref(), key.as_str()),
            None => ("", "", ""),
        };

        let order_refs: Vec<(&String, usize)> = entries
            .iter()
            .map(|(mi, _, _)| {
                let name = &filenames[*mi];
                (name, order_index.get(name).copied().unwrap_or(0))
            })
            .collect();
        let all_mods = mods_in_order(&order_refs);
        let winner = all_mods
            .last()
            .and_then(|v| v.get("filename").and_then(|f| f.as_str()))
            .unwrap_or("")
            .to_string();

        let mut values = Map::new();
        for (mi, value, _) in &entries {
            values.insert(filenames[*mi].clone(), json!(value));
        }

        // Collect zone coordinates from any entry that has them.
        let zones = entries.iter().find_map(|(_, _, z)| z.clone());

        let conflict = json!({
            "type": ctype,
            "name": cname,
            "key": ckey,
            "allMods": all_mods,
            "winner": winner,
            "values": Value::Object(values),
            "zones": zones.as_ref().map(|zs| {
                Value::Array(zs.iter().map(|(zx, zy)| json!({ "zx": zx, "zy": zy })).collect())
            }).unwrap_or(Value::Null),
        });
        for (mi, _, _) in &entries {
            push_conflict(&mut mod_conflicts, &filenames[*mi], conflict.clone());
        }
    }

    // Exterior placement: 2+ mods overriding the same sector is one conflict.
    let levels_done = scan_started.elapsed().as_millis();
    for (key, mods) in sector_to_mods.iter_in_order() {
        if mods.len() < 2 {
            continue;
        }
        total_conflicts += 1;
        let zx: i32 = key.split(',').next().and_then(|s| s.parse().ok()).unwrap_or(0);
        let zy: i32 = key.split(',').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);

        let order_refs: Vec<(&String, usize)> =
            mods.iter().map(|f| (f, order_index.get(f).copied().unwrap_or(0))).collect();
        let all_mods = mods_in_order(&order_refs);
        let winner = all_mods
            .last()
            .and_then(|v| v.get("filename").and_then(|f| f.as_str()))
            .unwrap_or("")
            .to_string();

        // Each participant's .zone path for this sector, for object-level diffs.
        let mut zone_paths = Map::new();
        for f in mods {
            if let Some((_, _, path)) = exterior_zones_by_mod.get(f).and_then(|m| m.get(key)) {
                zone_paths.insert(f.clone(), json!(path.to_string_lossy()));
            }
        }

        let conflict = json!({
            "type": "LEVEL:EXTERIORS",
            "name": format!("sector {},{}", zx, zy),
            "key": "placement",
            "allMods": all_mods,
            "winner": winner,
            "zones": [{ "zx": zx, "zy": zy }],
            "zonePaths": Value::Object(zone_paths),
        });
        for m in mods {
            push_conflict(&mut mod_conflicts, m, conflict.clone());
        }
    }

    // Per-mod exterior "All Edits" from its .zone files.
    for (mod_file, zone_map) in exterior_zones_by_mod.iter_in_order() {
        let layers = per_mod_edits.with_entry(mod_file, || (BTreeMap::new(), BTreeMap::new()));
        for (zx, zy, path) in zone_map.values_in_order() {
            layers.0.insert(
                format!("{},{}", zx, zy),
                json!({
                    "zx": zx, "zy": zy,
                    "items": [], "itemCount": 0,
                    "zonePath": path.to_string_lossy(),
                }),
            );
        }
    }

    // Sorted per-mod edits output; drop mods with no mappable zones.
    // Top-to-bottom, left-to-right (zone-diff.js sorts zy then zx numerically;
    // a string-keyed map would order "10,2" before "9,1").
    let to_arr = |m: &BTreeMap<String, Value>| -> Vec<Value> {
        let mut values: Vec<Value> = m.values().cloned().collect();
        values.sort_by(|a, b| {
            let num = |v: &Value, key: &str| v.get(key).and_then(|n| n.as_i64()).unwrap_or(0);
            num(a, "zy")
                .cmp(&num(b, "zy"))
                .then_with(|| num(a, "zx").cmp(&num(b, "zx")))
        });
        values
    };
    let mut per_mod_edits_out = Map::new();
    for (mod_file, (ext, int)) in per_mod_edits.iter_in_order() {
        let exterior = to_arr(ext);
        let interior = to_arr(int);
        if exterior.is_empty() && interior.is_empty() {
            continue;
        }
        per_mod_edits_out.insert(
            mod_file.clone(),
            json!({
                "exterior": exterior,
                "interior": interior,
                "extZoneCount": exterior.len(),
                "intZoneCount": interior.len(),
            }),
        );
    }

    if !parse_errors.is_empty() {
        log::warn!(
            "conflict scan could not parse {} mod file(s): {}",
            parse_errors.len(),
            parse_errors.join(", ")
        );
    }

    log::info!(
        "conflict scan timings: mods={mods_done}ms data={data_done}ms assets={assets_done}ms levels={levels_done}ms total={}ms",
        scan_started.elapsed().as_millis()
    );

    let result = json!({
        "modConflicts": Value::Object(mod_conflicts),
        "totalConflicts": total_conflicts,
        "parseErrors": parse_errors,
        "perModEdits": Value::Object(per_mod_edits_out),
    });
    cache_set(cache_key.clone(), result.clone());
    disk_cache_set(app, &cache_key, &result);
    Some(result)
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Port of the 'detect-conflicts' worker request. Progress is streamed through
/// the caller's Channel (ordered, high-throughput). Returns
/// `{ "cancelled": true, ... }` when `cancel_conflicts` was called mid-scan.
#[tauri::command]
pub async fn generate_conflicts(
    app: tauri::AppHandle,
    active_mods: Vec<Value>,
    game_path: Option<String>,
    on_progress: tauri::ipc::Channel<Value>,
) -> Value {
    // Heavy parsing must not block the invoke thread pool serially — spawn on
    // a blocking task so the WebView event loop stays free.
    tokio::task::spawn_blocking(move || {
        let progress = |phase: &str, done: usize, total: usize| {
            let _ = on_progress.send(json!({ "phase": phase, "done": done, "total": total }));
        };
        match detect_conflicts(&app, &active_mods, game_path.as_deref(), &progress) {
            Some(result) => result,
            None => json!({
                "cancelled": true,
                "modConflicts": {},
                "totalConflicts": 0,
                "parseErrors": [],
                "perModEdits": {},
            }),
        }
    })
    .await
    .unwrap_or_else(|e| json!({ "modConflicts": {}, "totalConflicts": 0, "parseErrors": [], "perModEdits": {}, "error": e.to_string() }))
}

/// Abort the scan in progress; the pending `generate_conflicts` resolves with
/// `{ "cancelled": true }`.
#[tauri::command]
pub fn cancel_conflicts() -> Value {
    SCAN_CANCELLED.store(true, Ordering::Relaxed);
    json!({ "cancelled": true })
}

/// Port of 'invalidate-conflict-cache' — called after re-discovering mods.
#[tauri::command]
pub async fn invalidate_conflict_cache() -> Value {
    cache_clear();
    json!({ "cleared": true })
}

/// Port of 'diff-sector'. Errors resolve to null (matching the JS build).
#[tauri::command]
pub async fn diff_sector(
    zone_path: String,
    game_path: Option<String>,
    zx: i32,
    zy: i32,
) -> Option<Value> {
    tokio::task::spawn_blocking(move || {
        let game = game_path.unwrap_or_default();
        conflict_diff_sector(std::path::Path::new(&zone_path), &game, zx, zy)
    })
    .await
    .unwrap_or(None)
}

/// Port of 'diff-sector-conflict'. Errors resolve to null.
#[tauri::command]
pub async fn diff_sector_conflict(
    zone_paths_by_mod: serde_json::Map<String, Value>,
    game_path: Option<String>,
    zx: i32,
    zy: i32,
) -> Option<Value> {
    tokio::task::spawn_blocking(move || {
        let game = game_path.unwrap_or_default();
        conflict_diff_sector_conflict(&zone_paths_by_mod, &game, zx, zy)
    })
    .await
    .unwrap_or(None)
}

// ---------------------------------------------------------------------------
// Zone diff (port of zone-diff.js)
// ---------------------------------------------------------------------------

fn find_vanilla_zones(game_path: &str, zx: i32, zy: i32) -> Vec<PathBuf> {
    let name = format!("zone.{}.{}.zone", zx, zy);
    let candidates = [
        Path::new(game_path).join("data/newland/leveldata/Newwworld").join(&name),
        Path::new(game_path).join("data/newland/leveldata/rebirth").join(&name),
        Path::new(game_path).join("data/leveldata").join(&name),
    ];
    candidates.into_iter().filter(|c| c.exists()).collect()
}

type ZoneIndex = BTreeMap<String, (String, BTreeMap<String, String>)>;

/// Index a parsed sector by object id -> { type, props }.
fn index_zone(touches: &[Touch]) -> ZoneIndex {
    let mut objs: ZoneIndex = BTreeMap::new();
    for t in touches {
        let entry = objs
            .entry(t.identity_key())
            .or_insert_with(|| (t.kind.to_string(), BTreeMap::new()));
        entry.1.insert(t.key.clone(), t.value.clone());
    }
    objs
}

/// Union of all base layers for a sector (first layer wins on id collision).
fn index_base_paths(base_paths: &[PathBuf]) -> ZoneIndex {
    let mut v: ZoneIndex = BTreeMap::new();
    for p in base_paths {
        if let Some(t) = parse_level_data(p, None) {
            for (k, val) in index_zone(&t) {
                v.entry(k).or_insert(val);
            }
        }
    }
    v
}

fn friendly(kind: &str) -> String {
    let mapped = match kind {
        "GAMESTATE_BUILDING" => "structure",
        "GAMESTATE_CHARACTER" => "character",
        "GAMESTATE_TOWN" => "town",
        "GRASS" => "foliage",
        _ => "",
    };
    if !mapped.is_empty() {
        return mapped.to_string();
    }
    let lower = kind.to_lowercase().replace('_', " ");
    if lower.is_empty() { "object".to_string() } else { lower }
}

fn label_of(obj: &(String, BTreeMap<String, String>)) -> String {
    let props = &obj.1;
    // JS uses `a || b || c`, so an empty property falls through to the next one.
    ["name", "exterior layout name", "interior layout name"]
        .iter()
        .filter_map(|key| props.get(*key))
        .find(|value| !value.is_empty())
        .cloned()
        .unwrap_or_else(|| friendly(&obj.0))
}

// Real placement props; everything else (resident/handle refs) is renumbered on save.
fn is_geo_key(key: &str) -> bool {
    let lower = key.to_lowercase();
    lower.contains("pos") || lower.contains("rotation") || lower.contains("scale")
}

/// JS parseFloat: parse the longest numeric prefix.
fn parse_float_prefix(s: &str) -> Option<f64> {
    let bytes = s.as_bytes();
    let mut end = 0;
    let mut seen_dot = false;
    for (i, c) in bytes.iter().enumerate() {
        if c.is_ascii_digit() {
            end = i + 1;
        } else if (*c == b'.' && !seen_dot)
            || ((*c == b'-' || *c == b'+') && i == 0)
        {
            if *c == b'.' {
                seen_dot = true;
            }
            end = i + 1;
        } else {
            break;
        }
    }
    if end == 0 {
        return None;
    }
    s[..end].parse::<f64>().ok()
}

#[derive(Default)]
struct Changeset {
    moved: Vec<(String, f64)>,   // (label, dist)
    added_names: Vec<String>,
    removed_names: Vec<String>,
    by_id: BTreeMap<String, (String, String, f64)>, // id -> (kind, label, dist)
}

fn changeset(m: &ZoneIndex, v: &ZoneIndex) -> Changeset {
    let mut cs = Changeset::default();
    const POS: [(&str, u8); 3] = [
        ("world X pos", 0),
        ("world Y pos", 1),
        ("world Z pos", 2),
    ];

    for (id, m_obj) in m {
        let v_obj = match v.get(id) {
            Some(o) => o,
            None => {
                cs.added_names.push(label_of(m_obj));
                continue;
            }
        };
        let mut dx = 0.0f64;
        let mut dy = 0.0f64;
        let mut dz = 0.0f64;
        let mut changed = false;
        for (k, mv) in &m_obj.1 {
            let vv = match v_obj.1.get(k) {
                Some(vv) => vv,
                None => continue,
            };
            if vv == mv || !is_geo_key(k) {
                continue;
            }
            if let Some((_, axis)) = POS.iter().find(|(name, _)| *name == k) {
                if let (Some(a), Some(b)) = (parse_float_prefix(mv), parse_float_prefix(vv)) {
                    let d = a - b;
                    changed = true;
                    match axis {
                        0 => dx = d,
                        1 => dy = d,
                        _ => dz = d,
                    }
                }
            } else {
                changed = true; // rotation / scale
            }
        }
        if changed {
            let label = label_of(m_obj);
            let dist = (dx * dx + dy * dy + dz * dz).sqrt();
            cs.by_id.insert(id.clone(), ("moved".to_string(), label.clone(), dist));
            cs.moved.push((label, dist));
        }
    }
    for (id, v_obj) in v {
        if !m.contains_key(id) {
            let label = label_of(v_obj);
            cs.removed_names.push(label.clone());
            cs.by_id.insert(id.clone(), ("removed".to_string(), label, 0.0));
        }
    }
    cs.moved.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    cs
}

/// [name, name, ...] -> [{ name, count }] sorted by count desc, then name.
fn aggregate(names: Vec<String>) -> Value {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for n in names {
        *counts.entry(n).or_insert(0) += 1;
    }
    let mut list: Vec<(String, usize)> = counts.into_iter().collect();
    list.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    Value::Array(
        list.into_iter()
            .map(|(name, count)| json!({ "name": name, "count": count }))
            .collect(),
    )
}

fn moved_json(moved: &[(String, f64)]) -> Value {
    Value::Array(
        moved
            .iter()
            .map(|(name, dist)| json!({ "name": name, "dist": dist }))
            .collect(),
    )
}

/// Port of zone-diff.js diffSector. Returns None where JS returned null.
fn conflict_diff_sector(mod_zone_path: &Path, game_path: &str, zx: i32, zy: i32) -> Option<Value> {
    let mod_touches = parse_level_data(mod_zone_path, None)?;
    let base_paths = find_vanilla_zones(game_path, zx, zy);
    if base_paths.is_empty() {
        return Some(json!({ "baseline": false }));
    }
    let v = index_base_paths(&base_paths);
    let m = index_zone(&mod_touches);
    let cs = changeset(&m, &v);
    let moved_n = cs.moved.len();
    let added_n = cs.added_names.len();
    let removed_n = cs.removed_names.len();
    Some(json!({
        "baseline": true,
        "moved": moved_json(&cs.moved),
        "added": aggregate(cs.added_names),
        "removed": aggregate(cs.removed_names),
        "summary": { "moved": moved_n, "added": added_n, "removed": removed_n },
    }))
}

/// Port of zone-diff.js diffSectorConflict.
fn conflict_diff_sector_conflict(
    zone_paths_by_mod: &Map<String, Value>,    game_path: &str,
    zx: i32,
    zy: i32,
) -> Option<Value> {
    let mod_files: Vec<String> = zone_paths_by_mod.keys().cloned().collect();
    if mod_files.len() < 2 {
        return None;
    }
    let base_paths = find_vanilla_zones(game_path, zx, zy);
    if base_paths.is_empty() {
        return Some(json!({ "baseline": false, "zx": zx, "zy": zy }));
    }
    let v = index_base_paths(&base_paths);

    let mut mods_json: Vec<Value> = Vec::new();
    let mut unparsed_mods: Vec<String> = Vec::new();
    let mut changed_by: BTreeMap<String, Vec<(String, String, String, f64)>> = BTreeMap::new();

    for mod_name in &mod_files {
        let path = zone_paths_by_mod
            .get(mod_name)
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let touches = match parse_level_data(Path::new(path), None) {
            Some(t) => t,
            // An unreadable participant is not "no overlap": report it so
            // the UI cannot present the remaining mods' result as complete.
            None => {
                unparsed_mods.push(mod_name.clone());
                continue;
            }
        };
        let cs = changeset(&index_zone(&touches), &v);
        for (id, (kind, label, dist)) in &cs.by_id {
            changed_by
                .entry(id.clone())
                .or_default()
                .push((mod_name.clone(), kind.clone(), label.clone(), *dist));
        }
        let moved_n = cs.moved.len();
        let added_n = cs.added_names.len();
        let removed_n = cs.removed_names.len();
        mods_json.push(json!({
            "mod": mod_name,
            "moved": moved_json(&cs.moved),
            "added": aggregate(cs.added_names),
            "removed": aggregate(cs.removed_names),
            "summary": { "moved": moved_n, "added": added_n, "removed": removed_n },
        }));
    }

    // Overlap = a base object changed by 2+ mods, at least one of them MOVED it.
    let mut overlap: Vec<Value> = Vec::new();
    for list in changed_by.values() {
        if list.len() < 2 {
            continue;
        }
        if !list.iter().any(|(_, kind, _, _)| kind == "moved") {
            continue;
        }
        overlap.push(json!({
            "name": list[0].2,
            "mods": list.iter().map(|(m, kind, _, dist)| json!({
                "mod": m, "kind": kind, "dist": dist,
            })).collect::<Vec<_>>(),
        }));
    }
    overlap.sort_by(|a, b| {
        let alen = a.get("mods").and_then(|m| m.as_array()).map(|m| m.len()).unwrap_or(0);
        let blen = b.get("mods").and_then(|m| m.as_array()).map(|m| m.len()).unwrap_or(0);
        blen.cmp(&alen).then_with(|| {
            let an = a.get("name").and_then(|n| n.as_str()).unwrap_or("");
            let bn = b.get("name").and_then(|n| n.as_str()).unwrap_or("");
            an.cmp(bn)
        })
    });

    let unparsed_count = unparsed_mods.len();
    Some(json!({
        "baseline": true,
        "zx": zx,
        "zy": zy,
        "overlap": overlap,
        "mods": mods_json,
        "unparsedMods": unparsed_mods,
        "summary": {
            "overlap": overlap.len(),
            "modCount": mod_files.len(),
            "unparsed": unparsed_count,
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "beep-conflict-test-{tag}-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Two mods sharing one texture path, plus a game dir with fcs.def.
    /// Returns (root, active_mods, game_path).
    fn fixture(tag: &str) -> (PathBuf, Vec<Value>, String) {
        let root = temp_dir(tag);
        let game = root.join("game");
        fs::create_dir_all(&game).unwrap();
        fs::write(game.join("fcs.def"), b"[WEAPON]\n").unwrap();
        let mut mods = Vec::new();
        for name in ["Alpha", "Beta"] {
            let dir = root.join(name);
            fs::create_dir_all(dir.join("textures")).unwrap();
            fs::write(dir.join(format!("{name}.mod")), b"MODDATA").unwrap();
            fs::write(dir.join("textures").join("shared.dds"), b"AAAA").unwrap();
            mods.push(json!({
                "filename": format!("{name}.mod"),
                "filePath": dir.join(format!("{name}.mod")).to_string_lossy(),
            }));
        }
        (root, mods, game.to_string_lossy().into_owned())
    }

    #[test]
    fn fingerprint_is_stable_for_an_untouched_tree() {
        let (root, mods, game) = fixture("stable");
        assert_eq!(fingerprint(&mods, &game), fingerprint(&mods, &game));
        // Load order is part of the result (winner selection), so swapping
        // mods must change the key.
        let swapped = vec![mods[1].clone(), mods[0].clone()];
        assert_ne!(fingerprint(&mods, &game), fingerprint(&swapped, &game));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn fingerprint_sees_asset_changes_inside_a_mod_folder() {
        let (root, mods, game) = fixture("assets");
        let base = fingerprint(&mods, &game);
        let beta_tex = root.join("Beta").join("textures");

        // Added asset file, .mod untouched.
        fs::write(beta_tex.join("extra.dds"), b"XX").unwrap();
        assert_ne!(fingerprint(&mods, &game), base, "added asset");
        fs::remove_file(beta_tex.join("extra.dds")).unwrap();
        assert_eq!(fingerprint(&mods, &game), base, "addition reverted");

        // Edited asset file (size change; mtime resolution varies by FS).
        fs::write(beta_tex.join("shared.dds"), b"BBBBBBBB").unwrap();
        assert_ne!(fingerprint(&mods, &game), base, "edited asset");
        fs::write(beta_tex.join("shared.dds"), b"AAAA").unwrap();

        // Removed asset file.
        fs::remove_file(beta_tex.join("shared.dds")).unwrap();
        assert_ne!(fingerprint(&mods, &game), base, "removed asset");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn fingerprint_sees_level_zone_and_fcs_def_changes() {
        let (root, mods, game) = fixture("levels");
        let base = fingerprint(&mods, &game);
        let leveldata = root.join("Alpha").join("leveldata");
        fs::create_dir_all(&leveldata).unwrap();

        fs::write(leveldata.join("interiors.level"), b"L").unwrap();
        let with_level = fingerprint(&mods, &game);
        assert_ne!(with_level, base, "added .level");

        fs::write(leveldata.join("zone.1.2.zone"), b"Z").unwrap();
        assert_ne!(fingerprint(&mods, &game), with_level, "added .zone");

        fs::write(Path::new(&game).join("fcs.def"), b"[WEAPON]\n[ARMOUR]\n").unwrap();
        assert_ne!(fingerprint(&mods, &game), with_level, "edited fcs.def");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn fingerprint_ignores_files_the_scan_ignores() {
        let (root, mods, game) = fixture("ignored");
        let base = fingerprint(&mods, &game);
        let alpha = root.join("Alpha");
        // Dotfiles, .img previews and nested .mod files are skipped by
        // walk_dir, so they must not bust the cache either.
        fs::write(alpha.join(".hidden"), b"x").unwrap();
        fs::write(alpha.join("preview.img"), b"i").unwrap();
        fs::write(alpha.join("textures").join("nested.mod"), b"m").unwrap();
        assert_eq!(fingerprint(&mods, &game), base);
        let _ = fs::remove_dir_all(&root);
    }

    fn touch(name: &str, id: &str, key: &str, value: &str) -> Touch {
        Touch {
            kind: Arc::from("WEAPON"),
            name: Arc::from(name),
            id: Arc::from(id),
            key: key.to_string(),
            value: value.to_string(),
            zones: None,
        }
    }

    #[test]
    fn dedupe_identity_separates_same_name_records_and_merges_renames() {
        let hash_of = |t: &Touch| {
            let (tag, identity) = t.identity_parts();
            touch_key_hash(&t.kind, tag, identity, &t.key)
        };
        // Same display name, different records: distinct dedupe keys, so
        // neither touch is swallowed within a mod nor grouped as one
        // record across mods.
        assert_ne!(
            hash_of(&touch("Katana", "1-a.mod", "k", "true")),
            hash_of(&touch("Katana", "2-b.mod", "k", "false"))
        );
        // Same record under a renamed display name: one identity.
        assert_eq!(
            hash_of(&touch("Katana Mk2", "1-a.mod", "k", "true")),
            hash_of(&touch("Katana", "1-a.mod", "k", "false"))
        );
        // Healthy shape unchanged: same record, same name, same key.
        assert_eq!(
            hash_of(&touch("Katana", "1-a.mod", "k", "true")),
            hash_of(&touch("Katana", "1-a.mod", "k", "true"))
        );
        // Id-less fallback keeps the old name grouping, and cannot collide
        // with a record whose id equals that name.
        assert_eq!(
            hash_of(&touch("Katana", "", "k", "true")),
            hash_of(&touch("Katana", "", "k", "false"))
        );
        assert_ne!(
            hash_of(&touch("1-a.mod", "", "k", "true")),
            hash_of(&touch("Katana", "1-a.mod", "k", "true"))
        );
    }

    #[test]
    fn index_zone_keys_objects_by_record_identity() {
        let touches = vec![
            touch("Katana", "1-a.mod", "world X pos", "1"),
            touch("Katana", "2-b.mod", "world X pos", "2"),
            touch("Katana Mk2", "1-a.mod", "world Y pos", "3"),
        ];
        let index = index_zone(&touches);
        // Same-name records stay separate objects; the renamed touch joins
        // its own record instead of forming a third object.
        assert_eq!(index.len(), 2);
        assert_eq!(index["id:1-a.mod"].1.len(), 2);
        assert_eq!(index["id:2-b.mod"].1.len(), 1);
    }

    #[test]
    fn sector_conflict_reports_unparseable_participants() {
        let root = temp_dir("zone-unparsed");
        // Base sector present so baseline is true; contents are garbage,
        // which parse_level_data rejects (too short / bad version).
        let base_dir = root.join("game/data/newland/leveldata/Newwworld");
        fs::create_dir_all(&base_dir).unwrap();
        fs::write(base_dir.join("zone.1.2.zone"), b"junk").unwrap();
        let mut by_mod = Map::new();
        for name in ["Alpha.mod", "Beta.mod"] {
            let zone = root.join(name).with_extension("zone");
            fs::write(&zone, b"junk").unwrap();
            by_mod.insert(name.to_string(), json!(zone.to_string_lossy()));
        }
        let result = conflict_diff_sector_conflict(
            &by_mod,
            root.join("game").to_str().unwrap(),
            1,
            2,
        )
        .expect("two participants and a base sector");
        // Neither participant parsed: both are named instead of a silent
        // empty mods list presenting as "no overlap".
        assert_eq!(result["baseline"], json!(true));
        assert_eq!(result["mods"].as_array().map(Vec::len), Some(0));
        assert_eq!(
            result["unparsedMods"],
            json!(["Alpha.mod", "Beta.mod"])
        );
        assert_eq!(result["summary"]["modCount"], json!(2));
        assert_eq!(result["summary"]["unparsed"], json!(2));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn first_per_key_collapses_same_mod_level_entries() {
        // Same mod twice (two same-stem .level files, different values):
        // one entry remains, so the group cannot conflict with itself.
        let same_mod = vec![(0usize, "1"), (0, "2")];
        assert_eq!(first_per_key(&same_mod, |(mi, _)| *mi).len(), 1);
        // Healthy shape: two mods stay two entries, order preserved,
        // first value per mod wins when a third entry repeats a mod.
        let mixed = vec![(0usize, "1"), (0, "2"), (1, "3")];
        let kept: Vec<(usize, &str)> = first_per_key(&mixed, |(mi, _)| *mi)
            .into_iter()
            .copied()
            .collect();
        assert_eq!(kept, vec![(0, "1"), (1, "3")]);
        // Empty and single-entry groups are unchanged.
        let empty: Vec<(usize, &str)> = Vec::new();
        assert!(first_per_key(&empty, |(mi, _)| *mi).is_empty());
        assert_eq!(first_per_key(&[(2usize, "x")], |(mi, _)| *mi).len(), 1);
    }

    #[test]
    fn disk_cache_future_saved_at_is_not_fresh_forever() {
        let now = 1_800_000_000u64;
        let ttl = DISK_CACHE_TTL.as_secs();
        // Healthy shapes: just written, inside the TTL, exactly at it.
        assert!(disk_cache_fresh(now, now));
        assert!(disk_cache_fresh(now - 3600, now));
        assert!(disk_cache_fresh(now - ttl, now));
        // Past the TTL is stale, as before.
        assert!(!disk_cache_fresh(now - ttl - 1, now));
        assert!(!disk_cache_fresh(0, now));
        // A future savedAt (clock ahead at write time, corrected since)
        // is not fresh while it is still in the future: the old
        // saturating age stayed zero until real time passed savedAt, so
        // the entry outlived the TTL by the full clock error.
        assert!(!disk_cache_fresh(now + 1, now));
        assert!(!disk_cache_fresh(now + 365 * 86_400, now));
        assert!(!disk_cache_fresh(now + 365 * 86_400, now + 180 * 86_400));
    }
}
