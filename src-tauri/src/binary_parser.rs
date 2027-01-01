//! Port of lib/mod-data-parser.js and lib/fcs-parser.js.
//!
//! Deep-parses Kenshi's binary .mod / .level files to extract every item+property
//! key a file touches. Only WHAT is changed matters, plus representative values.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Instant, UNIX_EPOCH};

/// One property an item touches. `kind`, `name` and `id` repeat for every
/// property of the same item, so they are shared instead of copied per
/// property. `name` is the display name (item_name, which a mod may rename
/// and which is often just "0"); `id` is the record's string_id, the stable
/// identity other records reference it by. Conflict grouping must use the
/// identity, not the display name: two records can share a name, and one
/// record can be renamed.
#[derive(Clone, Debug)]
pub struct Touch {
    pub kind: Arc<str>,
    pub name: Arc<str>,
    pub id: Arc<str>,
    pub key: String,
    pub value: String,
    pub zones: Option<Vec<(i32, i32)>>,
}

impl Touch {
    /// (tag, value) identifying the record this touch belongs to. Records
    /// with a string_id are identified by it; the rare record without one
    /// falls back to its display name (the pre-existing behaviour). The tag
    /// keeps an id "Foo" distinct from a nameless-id record named "Foo".
    pub fn identity_parts(&self) -> (&'static str, &str) {
        if self.id.is_empty() {
            ("name", &self.name)
        } else {
            ("id", &self.id)
        }
    }

    pub fn identity_key(&self) -> String {
        let (tag, value) = self.identity_parts();
        format!("{tag}:{value}")
    }
}

// Kenshi ItemType enum (community FCS tools). Missing ids fall back to TYPE_<n>.
fn item_type_name(id: i32) -> String {
    match id {
        0 => "BUILDING",
        1 => "CHARACTER",
        2 => "WEAPON",
        3 => "ARMOUR",
        4 => "ITEM",
        5 => "ANIMAL_ANIMATION",
        6 => "ATTACHMENT",
        7 => "RACE",
        9 => "NATURE",
        10 => "FACTION",
        13 => "TOWN",
        16 => "LOCATIONAL_DAMAGE",
        17 => "COMBAT_TECHNIQUE",
        18 => "DIALOGUE",
        19 => "DIALOGUE_LINE",
        21 => "RESEARCH",
        22 => "AI_TASK",
        24 => "ANIMATION",
        25 => "STATS",
        26 => "PERSONALITY",
        27 => "CONSTANTS",
        28 => "BIOMES",
        29 => "BUILDING_PART",
        30 => "INSTANCE_COLLECTION",
        31 => "DIALOG_ACTION",
        32 => "TEMPORARY_INFO",
        33 => "MOD_FILENAME",
        34 => "PLATOON",
        35 => "GAMESTATE_BUILDING",
        36 => "GAMESTATE_CHARACTER",
        37 => "GAMESTATE_FACTION",
        38 => "GAMESTATE_TOWN_INSTANCE_LIST",
        39 => "STATE",
        40 => "SAVED_STATE",
        41 => "INVENTORY_STATE",
        42 => "INVENTORY_ITEM_STATE",
        43 => "REPEATABLE_BUILDING_PART_SLOT",
        44 => "MATERIAL_SPEC",
        45 => "MATERIAL_SPECS_COLLECTION",
        46 => "CONTAINER",
        47 => "MATERIAL_SPECS_CLOTHING",
        49 => "VENDOR_LIST",
        50 => "MATERIAL_SPECS_WEAPON",
        51 => "WEAPON_MANUFACTURER",
        52 => "SQUAD_TEMPLATE",
        53 => "ROAD",
        55 => "COLOR_DATA",
        56 => "CAMERA",
        57 => "MEDICAL_STATE",
        59 => "FOLIAGE_LAYER",
        60 => "FOLIAGE_MESH",
        61 => "GRASS",
        62 => "BUILDING_FUNCTIONALITY",
        63 => "DAY_SCHEDULE",
        64 => "NEW_GAME_STARTOFF",
        66 => "CHARACTER_APPEARANCE",
        67 => "GAMESTATE_AI",
        68 => "WILDLIFE_BIRDS",
        69 => "MAP_FEATURES",
        70 => "DIPLOMATIC_ASSAULTS",
        71 => "SINGLE_DIPLOMATIC_ASSAULT",
        72 => "AI_PACKAGE",
        73 => "DIALOGUE_PACKAGE",
        74 => "GUN_DATA",
        76 => "ANIMAL_CHARACTER",
        77 => "UNIQUE_SQUAD_TEMPLATE",
        78 => "FACTION_TEMPLATE",
        80 => "WEATHER",
        81 => "SEASON",
        82 => "EFFECT",
        83 => "ITEM_PLACEMENT_GROUP",
        84 => "WORD_SWAPS",
        86 => "NEST_ITEM",
        87 => "CHARACTER_PHYSICS_ATTACHMENT",
        88 => "LIGHT",
        89 => "HEAD",
        92 => "FOLIAGE_BUILDING",
        93 => "FACTION_CAMPAIGN",
        94 => "GAMESTATE_TOWN",
        95 => "BIOME_GROUP",
        96 => "EFFECT_FOG_VOLUME",
        97 => "FARM_DATA",
        98 => "FARM_PART",
        99 => "ENVIRONMENT_RESOURCES",
        100 => "RACE_GROUP",
        101 => "ARTIFACTS",
        102 => "MAP_ITEM",
        103 => "BUILDINGS_SWAP",
        104 => "ITEMS_CULTURE",
        105 => "ANIMATION_EVENT",
        107 => "CROSSBOW",
        111 => "LIMB_REPLACEMENT",
        _ => return format!("TYPE_{}", id),
    }
    .to_string()
}

struct Cursor<'a> {
    buf: &'a [u8],
    offset: usize,
}

// Parsing limits: a damaged or malicious .mod must not be able to make the
// scanner allocate unbounded memory or run for minutes.
const MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_COUNT: i32 = 1_000_000;
const MAX_TOUCHES: usize = 8_000_000;
const MAX_STRING_BYTES: i32 = 16 * 1024 * 1024;

fn counted(value: Result<i32, ()>) -> Result<i32, ()> {
    let count = value?;
    // A negative count is just as corrupt as an oversized one: the loops
    // below would run zero times and every following read would be
    // misaligned, silently yielding empty or garbage touches instead of a
    // parse error.
    if !(0..=MAX_COUNT).contains(&count) {
        log::warn!("parser rejected count {count} (limit {MAX_COUNT})");
        Err(())
    } else {
        Ok(count)
    }
}

/// Push one touch, enforcing the total cap as we go. Checking only after
/// each item is not enough: a single item can encode far more than
/// MAX_TOUCHES minimal entries (e.g. reference sections) inside the
/// MAX_FILE_BYTES budget, so the cap must trip during the item, not after.
fn push_touch(touches: &mut Vec<Touch>, touch: Touch) -> Result<(), ()> {
    push_touch_limited(touches, touch, MAX_TOUCHES)
}

fn push_touch_limited(touches: &mut Vec<Touch>, touch: Touch, limit: usize) -> Result<(), ()> {
    if touches.len() >= limit {
        log::warn!("parser exceeded {limit} touched properties");
        return Err(());
    }
    touches.push(touch);
    Ok(())
}

fn read_mod_bytes(path: &Path) -> Option<Vec<u8>> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() > MAX_FILE_BYTES {
        log::warn!(
            "skip {}: {} bytes exceeds the parser limit of {}",
            path.display(),
            meta.len(),
            MAX_FILE_BYTES
        );
        return None;
    }
    fs::read(path).ok()
}

// ---------------------------------------------------------------------------
// Per-file parse cache.
//
// Touches are cached on disk keyed by (path, size, mtime, parser version). Only
// files whose parse took at least CACHE_MIN_PARSE_MS are stored, so small mods
// are still parsed directly instead of paying for disk I/O.
// ---------------------------------------------------------------------------

// v2: CachedTouch gained the record string_id; v1 entries keyed touches by
// display name only and must not be served.
const PARSER_CACHE_VERSION: u32 = 2;
const CACHE_MIN_PARSE_MS: u128 = 1;
const CACHE_MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct CachedTouch {
    kind: String,
    name: String,
    id: String,
    key: String,
    value: String,
}

#[derive(Serialize, Deserialize)]
struct TouchCacheFile {
    version: u32,
    path: String,
    len: u64,
    mtime_millis: u64,
    touches: Vec<CachedTouch>,
}

fn file_signature(path: &Path) -> Option<(u64, u64, String)> {
    let meta = fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Some((meta.len(), mtime, path.to_string_lossy().into_owned()))
}

fn stable_hash(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn cache_file(cache_dir: &Path, path: &Path, len: u64, mtime: u64) -> PathBuf {
    let key = format!(
        "{}|{}|{}|{}",
        path.to_string_lossy(),
        len,
        mtime,
        PARSER_CACHE_VERSION
    );
    cache_dir.join(format!("{:016x}.bin", stable_hash(key.as_bytes())))
}

fn load_cached_touches(cache_dir: &Path, path: &Path) -> Option<Vec<Touch>> {
    load_cached_touches_limited(cache_dir, path, CACHE_MAX_BYTES, MAX_TOUCHES)
}

fn load_cached_touches_limited(
    cache_dir: &Path,
    path: &Path,
    max_bytes: u64,
    max_touches: usize,
) -> Option<Vec<Touch>> {
    let (len, mtime, path_str) = file_signature(path)?;
    let file = cache_file(cache_dir, path, len, mtime);
    // The store side caps entries at CACHE_MAX_BYTES / MAX_TOUCHES; enforce
    // the same bounds on load so a corrupted or foreign cache file is
    // rejected before it is read and deserialized whole.
    if fs::metadata(&file).ok()?.len() > max_bytes {
        log::warn!("ignore oversized touch cache {}", file.display());
        return None;
    }
    let data = fs::read(&file).ok()?;
    let cache: TouchCacheFile = bincode::deserialize(&data).ok()?;
    if cache.version != PARSER_CACHE_VERSION
        || cache.path != path_str
        || cache.len != len
        || cache.mtime_millis != mtime
        || cache.touches.len() > max_touches
    {
        return None;
    }
    // Re-intern the repeated type/name strings so memory matches a fresh parse.
    let mut kinds: HashMap<String, Arc<str>> = HashMap::new();
    let mut names: HashMap<String, Arc<str>> = HashMap::new();
    let mut ids: HashMap<String, Arc<str>> = HashMap::new();
    let mut touches = Vec::with_capacity(cache.touches.len());
    for touch in cache.touches {
        let kind = kinds
            .entry(touch.kind)
            .or_insert_with_key(|key| Arc::from(key.as_str()))
            .clone();
        let name = names
            .entry(touch.name)
            .or_insert_with_key(|key| Arc::from(key.as_str()))
            .clone();
        let id = ids
            .entry(touch.id)
            .or_insert_with_key(|key| Arc::from(key.as_str()))
            .clone();
        // Zone coordinates on Touch are not consumed by conflict detection;
        // they are recomputed on a cache miss and omitted here.
        touches.push(Touch {
            kind,
            name,
            id,
            key: touch.key,
            value: touch.value,
            zones: None,
        });
    }
    Some(touches)
}

fn store_cached_touches(
    cache_dir: &Path,
    path: &Path,
    touches: &[Touch],
    expected: &(u64, u64, String),
) {
    // `expected` is the signature captured before the file was read. If the
    // file changed while it was being parsed (e.g. a Steam Workshop update),
    // the touches describe the old contents; keying them to the new
    // signature would serve stale conflicts until the file changes again.
    if file_signature(path).as_ref() != Some(expected) {
        return;
    }
    let (len, mtime, path_str) = expected.clone();
    let payload = TouchCacheFile {
        version: PARSER_CACHE_VERSION,
        path: path_str,
        len,
        mtime_millis: mtime,
        touches: touches
            .iter()
            .map(|touch| CachedTouch {
                kind: touch.kind.to_string(),
                name: touch.name.to_string(),
                id: touch.id.to_string(),
                key: touch.key.clone(),
                value: touch.value.clone(),
            })
            .collect(),
    };
    let Ok(bytes) = bincode::serialize(&payload) else {
        return;
    };
    if bytes.len() as u64 > CACHE_MAX_BYTES {
        return;
    }
    if fs::create_dir_all(cache_dir).is_err() {
        return;
    }
    let file = cache_file(cache_dir, path, len, mtime);
    // Unique tmp name: parallel scans of the same file must not interleave
    // writes to one shared tmp path.
    static TMP_SEQ: AtomicUsize = AtomicUsize::new(0);
    let tmp = file.with_extension(format!(
        "bin.tmp-{}-{}",
        std::process::id(),
        TMP_SEQ.fetch_add(1, Ordering::SeqCst)
    ));
    if fs::write(&tmp, bytes).is_err() {
        return;
    }
    let _ = fs::remove_file(&file);
    let _ = fs::rename(&tmp, &file);
}

impl<'a> Cursor<'a> {
    fn read_i32(&mut self) -> Result<i32, ()> {
        if self.offset + 4 > self.buf.len() {
            return Err(());
        }
        let v = i32::from_le_bytes(self.buf[self.offset..self.offset + 4].try_into().unwrap());
        self.offset += 4;
        Ok(v)
    }

    fn read_f32(&mut self) -> Result<f32, ()> {
        if self.offset + 4 > self.buf.len() {
            return Err(());
        }
        let v = f32::from_le_bytes(self.buf[self.offset..self.offset + 4].try_into().unwrap());
        self.offset += 4;
        Ok(v)
    }

    fn read_u8(&mut self) -> Result<u8, ()> {
        if self.offset + 1 > self.buf.len() {
            return Err(());
        }
        let v = self.buf[self.offset];
        self.offset += 1;
        Ok(v)
    }

    fn read_string(&mut self) -> Result<String, ()> {
        let len = self.read_i32()?;
        if len < 0 {
            return Err(());
        }
        if len == 0 {
            return Ok(String::new());
        }
        if len > MAX_STRING_BYTES {
            return Err(());
        }
        let len = len as usize;
        if self.offset + len > self.buf.len() {
            return Err(());
        }
        let s = String::from_utf8_lossy(&self.buf[self.offset..self.offset + len]).into_owned();
        self.offset += len;
        Ok(s)
    }

    fn skip(&mut self, n: usize) -> Result<(), ()> {
        if self.offset + n > self.buf.len() {
            return Err(());
        }
        self.offset += n;
        Ok(())
    }
}

/// JS `String(float)` on a Float32 read: cast f32 to f64 and print shortest repr.
fn float_to_js_string(v: f32) -> String {
    format!("{}", v as f64)
}

/// Parse one property block sequence shared by .mod and .level item layouts.
/// Level data additionally captures `zone_x_<n>` / `zone_y_<n>` integer keys and
/// stamps the resolved coordinates on every touch from this item (JS behaviour).
#[allow(clippy::too_many_arguments)]
fn read_item_properties(
    cur: &mut Cursor,
    type_name: &str,
    display_name: &str,
    record_id: &str,
    touches: &mut Vec<Touch>,
    is_level: bool,
) -> Result<(), ()> {
    let item_start = touches.len();
    let kind: Arc<str> = Arc::from(type_name);
    let name: Arc<str> = Arc::from(display_name);
    let id: Arc<str> = Arc::from(record_id);
    // Boolean properties
    let bool_count = counted(cur.read_i32())?;
    for _ in 0..bool_count {
        let key = cur.read_string()?;
        let value = if cur.read_u8()? != 0 { "true" } else { "false" };
        push_touch(
            touches,
            Touch {
                kind: kind.clone(),
                name: name.clone(),
                id: id.clone(),
                key,
                value: value.to_string(),
                zones: None,
            },
        )?;
    }

    // Float properties
    let float_count = counted(cur.read_i32())?;
    for _ in 0..float_count {
        let key = cur.read_string()?;
        let value = float_to_js_string(cur.read_f32()?);
        push_touch(
            touches,
            Touch {
                kind: kind.clone(),
                name: name.clone(),
                id: id.clone(),
                key,
                value,
                zones: None,
            },
        )?;
    }

    // Integer properties (level data may embed zone coordinates here)
    let int_count = counted(cur.read_i32())?;
    let mut item_zones: Vec<Option<(Option<i32>, Option<i32>)>> = Vec::new();
    for _ in 0..int_count {
        let key = cur.read_string()?;
        let raw = cur.read_i32()?;
        let value = raw.to_string();
        push_touch(
            touches,
            Touch {
                kind: kind.clone(),
                name: name.clone(),
                id: id.clone(),
                key: key.clone(),
                value,
                zones: None,
            },
        )?;
        // zone_x_<idx> / zone_y_<idx> keys carry placement sector coordinates.
        // Only .level files use them; the index is capped because the JS build
        // used a sparse array where a crafted key cannot allocate memory.
        if is_level {
            let key_idx = if let Some(rest) = key.strip_prefix("zone_x_") {
                rest.parse::<usize>().ok().map(|i| (i, 0))
            } else {
                key.strip_prefix("zone_y_")
                    .and_then(|s| s.parse::<usize>().ok())
                    .map(|i| (i, 1))
            };
            if let Some((idx, axis)) = key_idx.filter(|(idx, _)| *idx <= 4096) {
                if item_zones.len() <= idx {
                    item_zones.resize(idx + 1, None);
                }
                let slot = item_zones[idx].get_or_insert((None, None));
                if axis == 0 {
                    slot.0 = Some(raw);
                } else {
                    slot.1 = Some(raw);
                }
            }
        }
    }
    // Only fully-resolved coordinate pairs count (JS: filter z.zx !== undefined && z.zy !== undefined)
    let zones: Vec<(i32, i32)> = item_zones
        .into_iter()
        .flatten()
        .filter_map(|(x, y)| match (x, y) {
            (Some(x), Some(y)) => Some((x, y)),
            _ => None,
        })
        .collect();

    // Vec3 properties
    let vec3_count = counted(cur.read_i32())?;
    for _ in 0..vec3_count {
        let key = cur.read_string()?;
        let x = cur.read_f32()?;
        let y = cur.read_f32()?;
        let z = cur.read_f32()?;
        let value = format!("{:.1}, {:.1}, {:.1}", x, y, z);
        push_touch(
            touches,
            Touch {
                kind: kind.clone(),
                name: name.clone(),
                id: id.clone(),
                key,
                value,
                zones: None,
            },
        )?;
    }

    // Quaternion properties
    let quat_count = counted(cur.read_i32())?;
    for _ in 0..quat_count {
        let key = cur.read_string()?;
        let w = cur.read_f32()?;
        let x = cur.read_f32()?;
        let y = cur.read_f32()?;
        let z = cur.read_f32()?;
        let value = format!("{:.2}, {:.2}, {:.2}, {:.2}", w, x, y, z);
        push_touch(
            touches,
            Touch {
                kind: kind.clone(),
                name: name.clone(),
                id: id.clone(),
                key,
                value,
                zones: None,
            },
        )?;
    }

    // String properties (truncate long values like the JS build)
    let str_count = counted(cur.read_i32())?;
    for _ in 0..str_count {
        let key = cur.read_string()?;
        let mut value = cur.read_string()?;
        if value.chars().count() > 80 {
            let cut: String = value.chars().take(77).collect();
            value = format!("{}...", cut);
        }
        push_touch(
            touches,
            Touch {
                kind: kind.clone(),
                name: name.clone(),
                id: id.clone(),
                key,
                value,
                zones: None,
            },
        )?;
    }

    // File references
    let file_count = counted(cur.read_i32())?;
    for _ in 0..file_count {
        let key = cur.read_string()?;
        let value = cur.read_string()?;
        push_touch(
            touches,
            Touch {
                kind: kind.clone(),
                name: name.clone(),
                id: id.clone(),
                key,
                value,
                zones: None,
            },
        )?;
    }

    // Reference sections
    let section_count = counted(cur.read_i32())?;
    for _ in 0..section_count {
        let section_name = cur.read_string()?;
        let ref_count = counted(cur.read_i32())?;
        for _ in 0..ref_count {
            let ref_id = cur.read_string()?;
            cur.read_i32()?;
            cur.read_i32()?;
            cur.read_i32()?;
            // .mod keys include the referenced id (mod-data-parser.js:166);
            // .level collapses references per section (:378).
            let key = if is_level {
                format!("ref:{}", section_name)
            } else {
                format!("ref:{}:{}", section_name, ref_id)
            };
            push_touch(
                touches,
                Touch {
                    kind: kind.clone(),
                    name: name.clone(),
                    id: id.clone(),
                    key,
                    value: ref_id,
                    zones: None,
                },
            )?;
        }
    }

    // Instances (skipped — no touches)
    let instance_count = counted(cur.read_i32())?;
    for _ in 0..instance_count {
        cur.read_string()?;
        cur.read_string()?;
        cur.skip(28)?;
        let state_count = counted(cur.read_i32())?;
        for _ in 0..state_count {
            cur.read_string()?;
        }
    }

    if !zones.is_empty() {
        for t in touches.iter_mut().skip(item_start) {
            t.zones = Some(zones.clone());
        }
    }
    Ok(())
}

/// Port of parseModData. Returns the touches a .mod file makes, or None on failure.
pub fn parse_mod_data(path: &Path, cache_dir: Option<&Path>) -> Option<Vec<Touch>> {
    if let Some(dir) = cache_dir {
        if let Some(touches) = load_cached_touches(dir, path) {
            return Some(touches);
        }
    }
    let started = Instant::now();
    let signature = cache_dir.and_then(|_| file_signature(path));
    let buf = read_mod_bytes(path)?;
    if buf.len() < 12 {
        return None;
    }
    let mut cur = Cursor { buf: &buf, offset: 0 };
    let mut touches = Vec::new();

    let file_version = cur.read_i32().ok()?;
    if file_version <= 15 {
        return None;
    }

    if file_version >= 17 {
        let header_len = cur.read_i32().ok()?;
        if header_len < 0 || 8usize.saturating_add(header_len as usize) > buf.len() {
            return None;
        }
        cur.offset = 8 + header_len as usize;
    } else {
        cur.read_i32().ok()?; // version
        cur.read_string().ok()?; // author
        cur.read_string().ok()?; // description
        cur.read_string().ok()?; // dependencies
        cur.read_string().ok()?; // references
    }
    cur.read_i32().ok()?; // lastID

    let item_count = match counted(cur.read_i32()) {
        Ok(count) => count,
        Err(()) => {
            log::warn!("skip {}: invalid item count", path.display());
            return None;
        }
    };
    for _ in 0..item_count {
        cur.read_i32().ok()?; // legacy ID
        let item_type = cur.read_i32().ok()?;
        let type_name = item_type_name(item_type);
        cur.read_i32().ok()?; // id number
        let item_name = cur.read_string().ok()?;
        let string_id = cur.read_string().ok()?;
        cur.read_i32().ok()?; // flags

        if read_item_properties(
            &mut cur,
            &type_name,
            &item_name,
            &string_id,
            &mut touches,
            false,
        )
        .is_err()
        {
            return None;
        }
        if touches.len() > MAX_TOUCHES {
            log::warn!(
                "skip {}: exceeded {} touched properties",
                path.display(),
                MAX_TOUCHES
            );
            return None;
        }
    }
    if let Some(dir) = cache_dir {
        if started.elapsed().as_millis() >= CACHE_MIN_PARSE_MS {
            if let Some(signature) = &signature {
                store_cached_touches(dir, path, &touches, signature);
            }
        }
    }
    Some(touches)
}

/// Port of parseLevelData. Level files use a simpler header and stamp zone
/// coordinates on the touching item's properties.
pub fn parse_level_data(path: &Path, cache_dir: Option<&Path>) -> Option<Vec<Touch>> {
    if let Some(dir) = cache_dir {
        if let Some(touches) = load_cached_touches(dir, path) {
            return Some(touches);
        }
    }
    let started = Instant::now();
    let signature = cache_dir.and_then(|_| file_signature(path));
    let buf = read_mod_bytes(path)?;
    if buf.len() < 12 {
        return None;
    }
    let mut cur = Cursor { buf: &buf, offset: 0 };
    let mut touches = Vec::new();

    let file_version = cur.read_i32().ok()?;
    if file_version < 15 {
        return None;
    }
    cur.read_i32().ok()?; // lastId
    let item_count = match counted(cur.read_i32()) {
        Ok(count) => count,
        Err(()) => {
            log::warn!("skip {}: invalid item count", path.display());
            return None;
        }
    };

    for _ in 0..item_count {
        cur.read_i32().ok()?; // legacy ID
        let item_type = cur.read_i32().ok()?;
        let type_name = item_type_name(item_type);
        cur.read_i32().ok()?; // id number
        let item_name = cur.read_string().ok()?;
        let string_id = cur.read_string().ok()?;
        // itemName is often just "0" — prefer stringId as the display name.
        let display_name = if !string_id.is_empty() {
            string_id.clone()
        } else if !item_name.is_empty() {
            item_name
        } else {
            "(unnamed)".to_string()
        };
        cur.read_i32().ok()?; // flags

        if read_item_properties(
            &mut cur,
            &type_name,
            &display_name,
            &string_id,
            &mut touches,
            true,
        )
        .is_err()
        {
            return None;
        }
        if touches.len() > MAX_TOUCHES {
            log::warn!(
                "skip {}: exceeded {} touched properties",
                path.display(),
                MAX_TOUCHES
            );
            return None;
        }
    }
    if let Some(dir) = cache_dir {
        if started.elapsed().as_millis() >= CACHE_MIN_PARSE_MS {
            if let Some(signature) = &signature {
                store_cached_touches(dir, path, &touches, signature);
            }
        }
    }
    Some(touches)
}

// ---------------------------------------------------------------------------
// fcs.def parser (port of fcs-parser.js) — only descriptions are consumed.
// ---------------------------------------------------------------------------

pub struct FcsDef {
    pub descriptions: HashMap<(String, String), String>,
}

pub fn parse_fcs_def(game_path: &str) -> Option<FcsDef> {
    // Decode lossily like the JS build: a stray non-UTF-8 byte must not discard
    // every property description.
    let bytes = fs::read(Path::new(game_path).join("fcs.def")).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let mut map: HashMap<(String, String), String> = HashMap::new();
    let mut current_types: Vec<String> = Vec::new();

    for line in text.lines() {
        // Type header: [TYPE_NAME] or [TYPE_A,TYPE_B]
        if line.starts_with('[') && line.trim_end().ends_with(']') {
            let raw = line.trim().trim_start_matches('[').trim_end_matches(']');
            if raw.chars().all(|c| c.is_ascii_uppercase() || c == '_' || c == ',' || c.is_whitespace()) {
                current_types = raw
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                continue;
            }
        }
        if current_types.is_empty() {
            continue;
        }

        // Property line: "name: TYPE/VALUE "description""
        let trimmed = line.trim();
        if let Some(colon) = trimmed.find(':') {
            let after = &trimmed[colon + 1..];
            // Require whitespace after the colon (fcs-parser.js uses `:\s+`);
            // this also skips group headers such as "damage:".
            if !after.starts_with(|c: char| c.is_whitespace()) {
                continue;
            }
            let prop_name = trimmed[..colon].trim();
            let rest = after.trim_end();
            let first = prop_name.chars().next();
            let valid_first = first
                .map(|c| c.is_ascii_alphabetic() || c == '_')
                .unwrap_or(false);
            if !valid_first || prop_name.is_empty() {
                continue;
            }
            // The description is the trailing quoted segment: `"..."`.
            if let Some(body) = rest.strip_suffix('"') {
                if let Some(open) = body.rfind('"') {
                    let inner = &body[open + 1..];
                    if !inner.is_empty() && !inner.contains('"') {
                        for t in &current_types {
                            map.insert((t.clone(), prop_name.to_string()), inner.to_string());
                        }
                    }
                }
            }
        }
    }
    Some(FcsDef { descriptions: map })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn i32_bytes(value: i32) -> Vec<u8> {
        value.to_le_bytes().to_vec()
    }

    fn string_bytes(text: &str) -> Vec<u8> {
        let mut out = i32_bytes(text.len() as i32);
        out.extend_from_slice(text.as_bytes());
        out
    }

    /// version 17, empty header, lastID 0, then the given item count.
    fn mod_header(item_count: i32) -> Vec<u8> {
        [i32_bytes(17), i32_bytes(0), i32_bytes(0), i32_bytes(item_count)].concat()
    }

    fn item_head(name: &str, string_id: &str) -> Vec<u8> {
        [
            i32_bytes(0), // legacy ID
            i32_bytes(2), // WEAPON
            i32_bytes(1), // id number
            string_bytes(name),
            string_bytes(string_id),
            i32_bytes(0), // flags
        ]
        .concat()
    }

    fn zero_properties() -> Vec<u8> {
        i32_bytes(0).repeat(9)
    }

    fn write_temp(bytes: &[u8]) -> PathBuf {
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "beep-binary-parser-test-{}-{}.mod",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        fs::write(&path, bytes).unwrap();
        path
    }

    fn parse(bytes: &[u8]) -> Option<Vec<Touch>> {
        let path = write_temp(bytes);
        let result = parse_mod_data(&path, None);
        let _ = fs::remove_file(&path);
        result
    }

    #[test]
    fn valid_minimal_mod_parses() {
        let mut props = i32_bytes(1);
        props.extend(string_bytes("k"));
        props.push(1); // bool value true
        props.extend(i32_bytes(0).repeat(8));
        let touches = parse(&[mod_header(1), item_head("Item", "id1"), props].concat())
            .expect("valid mod must parse");
        assert_eq!(touches.len(), 1);
        assert_eq!(touches[0].key, "k");
        assert_eq!(touches[0].value, "true");
    }

    #[test]
    fn zero_items_and_empty_names_still_parse() {
        assert_eq!(parse(&mod_header(0)).map(|t| t.len()), Some(0));
        let bytes = [mod_header(1), item_head("", ""), zero_properties()].concat();
        assert_eq!(parse(&bytes).map(|t| t.len()), Some(0));
    }

    #[test]
    fn negative_item_count_is_a_parse_error() {
        assert!(parse(&mod_header(-5)).is_none());
    }

    #[test]
    fn negative_property_count_is_a_parse_error() {
        // bool_count = -1 with every later count zero: previously the loop
        // ran zero times, reads stayed aligned by luck, and the corrupt
        // file silently reported no touches and no parse error.
        let mut props = i32_bytes(-1);
        props.extend(i32_bytes(0).repeat(8));
        let bytes = [mod_header(1), item_head("Item", "id1"), props].concat();
        assert!(parse(&bytes).is_none());
    }

    #[test]
    fn negative_string_length_is_a_parse_error() {
        let head = [
            i32_bytes(0),
            i32_bytes(2),
            i32_bytes(1),
            i32_bytes(-100), // item name length
            string_bytes("id1"),
            i32_bytes(0),
        ]
        .concat();
        let bytes = [mod_header(1), head, zero_properties()].concat();
        assert!(parse(&bytes).is_none());
    }

    #[test]
    fn negative_level_item_count_is_a_parse_error() {
        // version 15, lastId 0, item_count -1
        let bytes = [i32_bytes(15), i32_bytes(0), i32_bytes(-1)].concat();
        let path = write_temp(&bytes);
        let result = parse_level_data(&path, None);
        let _ = fs::remove_file(&path);
        assert!(result.is_none());
    }

    fn temp_cache_dir() -> PathBuf {
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "beep-touch-cache-test-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn one_touch() -> Vec<Touch> {
        vec![Touch {
            kind: Arc::from("WEAPON"),
            name: Arc::from("Item"),
            id: Arc::from("id1"),
            key: "k".to_string(),
            value: "v".to_string(),
            zones: None,
        }]
    }

    #[test]
    fn cache_round_trips_and_stale_signature_is_not_stored() {
        let dir = temp_cache_dir();
        let path = write_temp(&mod_header(0));
        let signature = file_signature(&path).unwrap();
        store_cached_touches(&dir, &path, &one_touch(), &signature);
        let loaded = load_cached_touches(&dir, &path).expect("healthy cache must load");
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].key, "k");
        assert_eq!(loaded[0].identity_key(), "id:id1");

        // Signature captured before a rewrite must not store afterwards:
        // the touches would describe the old contents under the new key.
        let dir2 = temp_cache_dir();
        let stale = (signature.0 + 1, signature.1, signature.2.clone());
        store_cached_touches(&dir2, &path, &one_touch(), &stale);
        assert!(load_cached_touches(&dir2, &path).is_none());
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&dir2);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn oversized_or_overfull_cache_is_rejected_on_load() {
        let dir = temp_cache_dir();
        let path = write_temp(&mod_header(0));
        let signature = file_signature(&path).unwrap();
        store_cached_touches(&dir, &path, &one_touch(), &signature);
        // Healthy limits load; a byte cap below the entry size and a touch
        // cap below the stored count both reject instead of serving.
        assert!(
            load_cached_touches_limited(&dir, &path, CACHE_MAX_BYTES, MAX_TOUCHES).is_some()
        );
        assert!(load_cached_touches_limited(&dir, &path, 1, MAX_TOUCHES).is_none());
        assert!(load_cached_touches_limited(&dir, &path, CACHE_MAX_BYTES, 0).is_none());
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn touch_limit_trips_during_the_item() {
        let touch = || Touch {
            kind: Arc::from("WEAPON"),
            name: Arc::from("Item"),
            id: Arc::from("id1"),
            key: "k".to_string(),
            value: "v".to_string(),
            zones: None,
        };
        let mut touches = Vec::new();
        assert!(push_touch_limited(&mut touches, touch(), 2).is_ok());
        assert!(push_touch_limited(&mut touches, touch(), 2).is_ok());
        assert!(push_touch_limited(&mut touches, touch(), 2).is_err());
        assert_eq!(touches.len(), 2);
    }

    fn bool_prop(key: &str, value: bool) -> Vec<u8> {
        let mut props = i32_bytes(1);
        props.extend(string_bytes(key));
        props.push(u8::from(value));
        props.extend(i32_bytes(0).repeat(8));
        props
    }

    #[test]
    fn mod_touch_identity_is_string_id_not_display_name() {
        // Two records sharing a display name are different records; one
        // record renamed by a mod is still the same record. Grouping by
        // item_name reported the first pair as a conflict and missed the
        // second.
        let same_name = parse(
            &[
                mod_header(2),
                item_head("Katana", "1-a.mod"),
                bool_prop("k", true),
                item_head("Katana", "2-b.mod"),
                bool_prop("k", false),
            ]
            .concat(),
        )
        .expect("valid mod must parse");
        assert_eq!(same_name.len(), 2);
        assert_eq!(same_name[0].identity_key(), "id:1-a.mod");
        assert_eq!(same_name[1].identity_key(), "id:2-b.mod");
        // Display name is unchanged for the UI.
        assert_eq!(&*same_name[0].name, "Katana");

        let renamed = parse(
            &[
                mod_header(1),
                item_head("Katana Mk2", "1-a.mod"),
                bool_prop("k", true),
            ]
            .concat(),
        )
        .expect("valid mod must parse");
        assert_eq!(renamed[0].identity_key(), same_name[0].identity_key());
        assert_eq!(&*renamed[0].name, "Katana Mk2");
    }

    #[test]
    fn touch_identity_falls_back_to_name_without_string_id() {
        let touches = parse(
            &[
                mod_header(2),
                item_head("Katana", ""),
                bool_prop("k", true),
                item_head("1-a.mod", ""),
                bool_prop("k", false),
            ]
            .concat(),
        )
        .expect("valid mod must parse");
        assert_eq!(touches[0].identity_key(), "name:Katana");
        // An id-less record named like another record's id must not merge
        // with that record's identity.
        assert_eq!(touches[1].identity_key(), "name:1-a.mod");
        assert_ne!(touches[1].identity_key(), "id:1-a.mod");
    }

    #[test]
    fn level_touch_identity_matches_mod_identity() {
        // version 15, lastId 0, one item; level display name stays the
        // string_id as before, and identity is the same id: key a .mod
        // touch for the record carries.
        let bytes = [
            i32_bytes(15),
            i32_bytes(0),
            i32_bytes(1),
            item_head("0", "1-a.mod"),
            bool_prop("k", true),
        ]
        .concat();
        let path = write_temp(&bytes);
        let touches = parse_level_data(&path, None).expect("valid level must parse");
        let _ = fs::remove_file(&path);
        assert_eq!(touches.len(), 1);
        assert_eq!(&*touches[0].name, "1-a.mod");
        assert_eq!(touches[0].identity_key(), "id:1-a.mod");
    }
}
