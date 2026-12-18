//! Native pure-Rust Kenshi dangling-reference scanner and non-destructive
//! auto-fix patch generator (`BEEP_AutoFix_Patch.mod`).
//!
//! Scans Kenshi's base game data (`gamedata.base`, `Newwworld.mod`,
//! `Dialogue.mod`, `rebirth.mod`) plus active mods in `mods.cfg` load order to
//! locate broken (dangling) record references, then optionally emits a minimal
//! incremental v16 `.mod` override that marks each broken reference with
//! Kenshi's FCS deletion sentinel (`i32::MAX`, `i32::MAX`, `i32::MAX`) without
//! modifying any original mod file.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

pub const AUTOFIX_MOD_DIR: &str = "BEEP_AutoFix_Patch";
pub const AUTOFIX_MOD_NAME: &str = "BEEP_AutoFix_Patch.mod";

const MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_COUNT: i32 = 1_000_000;
const MAX_STRING_BYTES: i32 = 16 * 1024 * 1024;
const REF_DELETE_SENTINEL: i32 = i32::MAX; // 2147483647 (0x7FFFFFFF)
const RECORD_FLAG_MODIFIED: i32 = 0x8000_0001u32 as i32;
const RECORD_FLAG_REMOVED_BIT: u32 = 0x0000_0004;

const BASE_GAME_FILES: &[&str] = &[
    "gamedata.base",
    "Newwworld.mod",
    "Dialogue.mod",
    "rebirth.mod",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveModFile {
    pub filename: String,
    pub file_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryCount {
    pub section: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModDanglingSummary {
    pub mod_name: String,
    pub dangling_count: usize,
    pub record_count: usize,
    pub top_sections: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DanglingRefSample {
    pub source_mod: String,
    pub record_type: String,
    pub record_name: String,
    pub record_id: String,
    pub section: String,
    pub target_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanDanglingResult {
    pub ok: bool,
    pub scanned_base_files: usize,
    pub scanned_mod_files: usize,
    pub skipped_files: Vec<String>,
    pub total_records: usize,
    pub total_dangling_refs: usize,
    pub affected_records: usize,
    pub affected_mods: Vec<ModDanglingSummary>,
    pub category_counts: Vec<CategoryCount>,
    pub samples: Vec<DanglingRefSample>,
    pub autofix_patch_exists: bool,
    pub autofix_patch_active: bool,
    pub elapsed_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateAutofixResult {
    pub ok: bool,
    pub mod_filename: String,
    pub mod_path: String,
    pub fixed_refs: usize,
    pub fixed_records: usize,
    pub affected_mods: usize,
    pub verified_remaining: usize,
    pub elapsed_ms: u64,
    pub error: Option<String>,
}

struct Cursor<'a> {
    buf: &'a [u8],
    offset: usize,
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

    fn read_string(&mut self) -> Result<String, ()> {
        let len = self.read_i32()?;
        if !(0..=MAX_STRING_BYTES).contains(&len) {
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

    fn skip_string(&mut self) -> Result<(), ()> {
        let len = self.read_i32()?;
        if !(0..=MAX_STRING_BYTES).contains(&len) {
            return Err(());
        }
        self.skip(len as usize)
    }

    fn skip(&mut self, n: usize) -> Result<(), ()> {
        if self.offset.saturating_add(n) > self.buf.len() {
            return Err(());
        }
        self.offset += n;
        Ok(())
    }
}

fn counted(v: Result<i32, ()>) -> Result<i32, ()> {
    let n = v?;
    if !(0..=MAX_COUNT).contains(&n) {
        Err(())
    } else {
        Ok(n)
    }
}

fn is_record_deleted(flags: i32) -> bool {
    flags == i32::MAX || ((flags as u32) & RECORD_FLAG_REMOVED_BIT) != 0
}

fn item_type_label(id: i32) -> String {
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
        34 => "PLATOON",
        44 => "MATERIAL_SPEC",
        45 => "MATERIAL_SPECS_COLLECTION",
        46 => "CONTAINER",
        47 => "MATERIAL_SPECS_CLOTHING",
        49 => "VENDOR_LIST",
        50 => "MATERIAL_SPECS_WEAPON",
        51 => "WEAPON_MANUFACTURER",
        52 => "SQUAD_TEMPLATE",
        55 => "COLOR_DATA",
        62 => "BUILDING_FUNCTIONALITY",
        64 => "NEW_GAME_STARTOFF",
        66 => "CHARACTER_APPEARANCE",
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
        93 => "FACTION_CAMPAIGN",
        95 => "BIOME_GROUP",
        97 => "FARM_DATA",
        98 => "FARM_PART",
        100 => "RACE_GROUP",
        101 => "ARTIFACTS",
        103 => "BUILDINGS_SWAP",
        104 => "ITEMS_CULTURE",
        105 => "ANIMATION_EVENT",
        107 => "CROSSBOW",
        111 => "LIMB_REPLACEMENT",
        _ => return format!("TYPE_{}", id),
    }
    .to_string()
}

#[derive(Debug, Clone)]
struct RecordMeta {
    item_type: i32,
    id_number: i32,
    name: String,
    deleted: bool,
}

#[derive(Debug, Clone)]
struct RefOrigin {
    source_mod: String,
    from_user_mod: bool,
}

#[derive(Default)]
struct MergedWorld {
    records: HashMap<String, RecordMeta>,
    /// Key: (record_string_id, section_name, target_string_id)
    refs: HashMap<(String, String, String), RefOrigin>,
    scanned_base_files: usize,
    scanned_mod_files: usize,
    skipped_files: Vec<String>,
}

/// One mutation a parsed file would make to the merged world. Ingest collects
/// these while parsing and applies them only after the whole file parses, so
/// a truncated/corrupt file that is reported as skipped cannot leave partial
/// records, refs, or sentinel removals behind in the merged world.
enum IngestOp {
    Record {
        string_id: String,
        item_type: i32,
        id_number: i32,
        name: String,
        flags: i32,
        deleted: bool,
    },
    RefSet {
        key: (String, String, String),
        origin: RefOrigin,
    },
    RefRemove {
        key: (String, String, String),
    },
}

fn apply_ingest_op(world: &mut MergedWorld, op: IngestOp) {
    match op {
        IngestOp::Record {
            string_id,
            item_type,
            id_number,
            name,
            flags,
            deleted,
        } => {
            let entry = world
                .records
                .entry(string_id)
                .or_insert_with(|| RecordMeta {
                    item_type,
                    id_number,
                    name: name.clone(),
                    deleted: false,
                });
            if deleted {
                entry.deleted = true;
            } else {
                entry.deleted = false;
                if !name.is_empty()
                    && (((flags as u32) & 0x0000_0002) != 0 || entry.name.is_empty())
                {
                    entry.name = name;
                }
            }
        }
        IngestOp::RefSet { key, origin } => {
            world.refs.insert(key, origin);
        }
        IngestOp::RefRemove { key } => {
            world.refs.remove(&key);
        }
    }
}

fn ingest_mod_file(
    world: &mut MergedWorld,
    path: &Path,
    display_name: &str,
    from_user_mod: bool,
) -> Result<(), String> {
    let meta = fs::metadata(path).map_err(|e| format!("{display_name}: {e}"))?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(format!("{display_name}: exceeds max file size"));
    }
    let buf = fs::read(path).map_err(|e| format!("{display_name}: {e}"))?;
    if buf.len() < 12 {
        return Err(format!("{display_name}: file too small"));
    }

    let mut cur = Cursor {
        buf: &buf,
        offset: 0,
    };
    let file_version = cur
        .read_i32()
        .map_err(|_| format!("{display_name}: truncated version"))?;
    if file_version <= 15 {
        return Err(format!("{display_name}: unsupported FCS v{file_version}"));
    }

    if file_version >= 17 {
        let header_len = cur
            .read_i32()
            .map_err(|_| format!("{display_name}: truncated v17 header"))?;
        if header_len < 0 || 8usize.saturating_add(header_len as usize) > buf.len() {
            return Err(format!("{display_name}: invalid v17 header length"));
        }
        cur.offset = 8 + header_len as usize;
    } else {
        cur.read_i32()
            .map_err(|_| format!("{display_name}: header"))?;
        cur.skip_string()
            .map_err(|_| format!("{display_name}: author"))?;
        cur.skip_string()
            .map_err(|_| format!("{display_name}: description"))?;
        cur.skip_string()
            .map_err(|_| format!("{display_name}: dependencies"))?;
        cur.skip_string()
            .map_err(|_| format!("{display_name}: references"))?;
    }

    cur.read_i32()
        .map_err(|_| format!("{display_name}: lastID"))?;
    let item_count =
        counted(cur.read_i32()).map_err(|_| format!("{display_name}: invalid item count"))?;

    let mut ops: Vec<IngestOp> = Vec::new();

    for _ in 0..item_count {
        cur.read_i32()
            .map_err(|_| format!("{display_name}: legacy_id"))?;
        let item_type = cur
            .read_i32()
            .map_err(|_| format!("{display_name}: item_type"))?;
        let id_number = cur
            .read_i32()
            .map_err(|_| format!("{display_name}: id_number"))?;
        let item_name = cur
            .read_string()
            .map_err(|_| format!("{display_name}: item_name"))?;
        let string_id = cur
            .read_string()
            .map_err(|_| format!("{display_name}: string_id"))?;
        let flags = cur
            .read_i32()
            .map_err(|_| format!("{display_name}: flags"))?;

        let deleted = is_record_deleted(flags);
        if !string_id.is_empty() {
            ops.push(IngestOp::Record {
                string_id: string_id.clone(),
                item_type,
                id_number,
                name: item_name,
                flags,
                deleted,
            });
        }

        // Skip bools (key + 1 byte)
        let bool_count =
            counted(cur.read_i32()).map_err(|_| format!("{display_name}: bool_count"))?;
        for _ in 0..bool_count {
            cur.skip_string()
                .map_err(|_| format!("{display_name}: bool key"))?;
            cur.skip(1)
                .map_err(|_| format!("{display_name}: bool val"))?;
        }

        // Skip floats (key + 4 bytes)
        let float_count =
            counted(cur.read_i32()).map_err(|_| format!("{display_name}: float_count"))?;
        for _ in 0..float_count {
            cur.skip_string()
                .map_err(|_| format!("{display_name}: float key"))?;
            cur.skip(4)
                .map_err(|_| format!("{display_name}: float val"))?;
        }

        // Skip ints (key + 4 bytes)
        let int_count =
            counted(cur.read_i32()).map_err(|_| format!("{display_name}: int_count"))?;
        for _ in 0..int_count {
            cur.skip_string()
                .map_err(|_| format!("{display_name}: int key"))?;
            cur.skip(4)
                .map_err(|_| format!("{display_name}: int val"))?;
        }

        // Skip vec3s (key + 12 bytes)
        let vec3_count =
            counted(cur.read_i32()).map_err(|_| format!("{display_name}: vec3_count"))?;
        for _ in 0..vec3_count {
            cur.skip_string()
                .map_err(|_| format!("{display_name}: vec3 key"))?;
            cur.skip(12)
                .map_err(|_| format!("{display_name}: vec3 val"))?;
        }

        // Skip quats (key + 16 bytes)
        let quat_count =
            counted(cur.read_i32()).map_err(|_| format!("{display_name}: quat_count"))?;
        for _ in 0..quat_count {
            cur.skip_string()
                .map_err(|_| format!("{display_name}: quat key"))?;
            cur.skip(16)
                .map_err(|_| format!("{display_name}: quat val"))?;
        }

        // Skip strings (key + string)
        let str_count =
            counted(cur.read_i32()).map_err(|_| format!("{display_name}: str_count"))?;
        for _ in 0..str_count {
            cur.skip_string()
                .map_err(|_| format!("{display_name}: str key"))?;
            cur.skip_string()
                .map_err(|_| format!("{display_name}: str val"))?;
        }

        // Skip file refs (key + string)
        let file_count =
            counted(cur.read_i32()).map_err(|_| format!("{display_name}: file_count"))?;
        for _ in 0..file_count {
            cur.skip_string()
                .map_err(|_| format!("{display_name}: file key"))?;
            cur.skip_string()
                .map_err(|_| format!("{display_name}: file val"))?;
        }

        // Reference sections — the core graph we validate
        let section_count =
            counted(cur.read_i32()).map_err(|_| format!("{display_name}: section_count"))?;
        for _ in 0..section_count {
            let section_name = cur
                .read_string()
                .map_err(|_| format!("{display_name}: section_name"))?;
            let ref_count =
                counted(cur.read_i32()).map_err(|_| format!("{display_name}: ref_count"))?;
            for _ in 0..ref_count {
                let target_id = cur
                    .read_string()
                    .map_err(|_| format!("{display_name}: ref_id"))?;
                let v0 = cur.read_i32().map_err(|_| format!("{display_name}: v0"))?;
                let v1 = cur.read_i32().map_err(|_| format!("{display_name}: v1"))?;
                let v2 = cur.read_i32().map_err(|_| format!("{display_name}: v2"))?;

                if string_id.is_empty() || target_id.is_empty() {
                    continue;
                }
                let key = (string_id.clone(), section_name.clone(), target_id);
                if v0 == REF_DELETE_SENTINEL
                    && v1 == REF_DELETE_SENTINEL
                    && v2 == REF_DELETE_SENTINEL
                {
                    ops.push(IngestOp::RefRemove { key });
                } else {
                    ops.push(IngestOp::RefSet {
                        key,
                        origin: RefOrigin {
                            source_mod: display_name.to_string(),
                            from_user_mod,
                        },
                    });
                }
            }
        }

        // Skip instances
        let instance_count =
            counted(cur.read_i32()).map_err(|_| format!("{display_name}: instance_count"))?;
        for _ in 0..instance_count {
            cur.skip_string()
                .map_err(|_| format!("{display_name}: inst id"))?;
            cur.skip_string()
                .map_err(|_| format!("{display_name}: inst target"))?;
            cur.skip(28)
                .map_err(|_| format!("{display_name}: inst xform"))?;
            let state_count =
                counted(cur.read_i32()).map_err(|_| format!("{display_name}: state_count"))?;
            for _ in 0..state_count {
                cur.skip_string()
                    .map_err(|_| format!("{display_name}: state"))?;
            }
        }
    }

    // Whole file parsed: now replay its mutations in file order.
    for op in ops {
        apply_ingest_op(world, op);
    }

    if from_user_mod {
        world.scanned_mod_files += 1;
    } else {
        world.scanned_base_files += 1;
    }
    Ok(())
}

fn load_merged_world(
    game_path: &Path,
    active_mods: &[ActiveModFile],
    exclude_autofix_mod: bool,
) -> MergedWorld {
    let mut world = MergedWorld::default();
    let data_dir = game_path.join("data");

    for base_name in BASE_GAME_FILES {
        let p = data_dir.join(base_name);
        if p.is_file() {
            if let Err(err) = ingest_mod_file(&mut world, &p, base_name, false) {
                world.skipped_files.push(err);
            }
        }
    }

    for m in active_mods {
        if exclude_autofix_mod && m.filename.eq_ignore_ascii_case(AUTOFIX_MOD_NAME) {
            continue;
        }
        let p = Path::new(&m.file_path);
        if !p.is_file() {
            world
                .skipped_files
                .push(format!("{}: file not found", m.filename));
            continue;
        }
        if let Err(err) = ingest_mod_file(&mut world, p, &m.filename, true) {
            world.skipped_files.push(err);
        }
    }

    world
}

struct DanglingEntry {
    record_id: String,
    section: String,
    target_id: String,
    source_mod: String,
}

fn collect_dangling_entries(world: &MergedWorld, include_vanilla_only: bool) -> Vec<DanglingEntry> {
    let live_ids: HashSet<&str> = world
        .records
        .iter()
        .filter(|(_, meta)| !meta.deleted)
        .map(|(id, _)| id.as_str())
        .collect();

    let mut out = Vec::new();
    for ((record_id, section, target_id), origin) in &world.refs {
        if !include_vanilla_only && !origin.from_user_mod {
            continue;
        }
        if !live_ids.contains(record_id.as_str()) {
            continue;
        }
        if !live_ids.contains(target_id.as_str()) {
            out.push(DanglingEntry {
                record_id: record_id.clone(),
                section: section.clone(),
                target_id: target_id.clone(),
                source_mod: origin.source_mod.clone(),
            });
        }
    }
    out.sort_by(|a, b| {
        a.source_mod
            .cmp(&b.source_mod)
            .then_with(|| a.record_id.cmp(&b.record_id))
            .then_with(|| a.section.cmp(&b.section))
            .then_with(|| a.target_id.cmp(&b.target_id))
    });
    out
}

fn autofix_patch_path(game_path: &Path) -> PathBuf {
    game_path
        .join("mods")
        .join(AUTOFIX_MOD_DIR)
        .join(AUTOFIX_MOD_NAME)
}

fn write_i32(out: &mut Vec<u8>, v: i32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn write_string(out: &mut Vec<u8>, s: &str) {
    write_i32(out, s.len() as i32);
    out.extend_from_slice(s.as_bytes());
}

fn write_autofix_patch_mod(
    path: &Path,
    world: &MergedWorld,
    entries: &[DanglingEntry],
) -> Result<(usize, usize), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    // Group dangling targets by record_id -> section_name -> Vec<target_id>
    let mut by_record: BTreeMap<&str, BTreeMap<&str, Vec<&str>>> = BTreeMap::new();
    for e in entries {
        by_record
            .entry(e.record_id.as_str())
            .or_default()
            .entry(e.section.as_str())
            .or_default()
            .push(e.target_id.as_str());
    }

    let fixed_records = by_record.len();
    let fixed_refs = entries.len();

    let mut out = Vec::with_capacity(4096 + fixed_records * 128 + fixed_refs * 48);
    write_i32(&mut out, 16); // FCS v16
    write_i32(&mut out, 1); // mod version
    write_string(&mut out, "BEEP AutoFix");
    let desc = format!(
        "Auto-generated dangling-reference repair patch by BEEP ({} broken refs stripped across {} records). Place at the bottom of your load order (above translation patches).",
        fixed_refs, fixed_records
    );
    write_string(&mut out, &desc);
    write_string(&mut out, ""); // dependencies (empty to avoid false missing-dep errors)
    write_string(&mut out, ""); // references
    write_i32(&mut out, 0); // lastID
    write_i32(&mut out, fixed_records as i32);

    for (record_id, sections) in &by_record {
        let meta = match world.records.get(*record_id) {
            Some(m) => m,
            None => continue,
        };
        write_i32(&mut out, 0); // legacy_id
        write_i32(&mut out, meta.item_type);
        write_i32(&mut out, meta.id_number);
        write_string(&mut out, &meta.name);
        write_string(&mut out, record_id);
        write_i32(&mut out, RECORD_FLAG_MODIFIED);

        write_i32(&mut out, 0); // bools
        write_i32(&mut out, 0); // floats
        write_i32(&mut out, 0); // ints
        write_i32(&mut out, 0); // vec3s
        write_i32(&mut out, 0); // quats
        write_i32(&mut out, 0); // strings
        write_i32(&mut out, 0); // files

        write_i32(&mut out, sections.len() as i32);
        for (section_name, targets) in sections {
            write_string(&mut out, section_name);
            write_i32(&mut out, targets.len() as i32);
            for target_id in targets {
                write_string(&mut out, target_id);
                write_i32(&mut out, REF_DELETE_SENTINEL);
                write_i32(&mut out, REF_DELETE_SENTINEL);
                write_i32(&mut out, REF_DELETE_SENTINEL);
            }
        }

        write_i32(&mut out, 0); // instances
    }

    let tmp = path.with_extension("mod.tmp");
    fs::write(&tmp, &out).map_err(|e| e.to_string())?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok((fixed_refs, fixed_records))
}

fn scan_dangling_references_impl(
    game_path: &Path,
    active_mods: &[ActiveModFile],
) -> ScanDanglingResult {
    let started = Instant::now();
    if !game_path.join("data").join("gamedata.base").is_file() {
        return ScanDanglingResult {
            ok: false,
            scanned_base_files: 0,
            scanned_mod_files: 0,
            skipped_files: Vec::new(),
            total_records: 0,
            total_dangling_refs: 0,
            affected_records: 0,
            affected_mods: Vec::new(),
            category_counts: Vec::new(),
            samples: Vec::new(),
            autofix_patch_exists: autofix_patch_path(game_path).is_file(),
            autofix_patch_active: active_mods
                .iter()
                .any(|m| m.filename.eq_ignore_ascii_case(AUTOFIX_MOD_NAME)),
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: Some("gamedata.base not found in Kenshi data directory".to_string()),
        };
    }

    let world = load_merged_world(game_path, active_mods, false);
    let entries = collect_dangling_entries(&world, false);

    type ModCountsEntry<'a> = (usize, HashSet<&'a str>, HashMap<&'a str, usize>);
    let mut affected_record_set: HashSet<&str> = HashSet::new();
    let mut mod_counts: HashMap<&str, ModCountsEntry<'_>> = HashMap::new();
    let mut cat_counts: HashMap<&str, usize> = HashMap::new();

    for e in &entries {
        affected_record_set.insert(e.record_id.as_str());
        *cat_counts.entry(e.section.as_str()).or_insert(0) += 1;
        let entry = mod_counts
            .entry(e.source_mod.as_str())
            .or_insert_with(|| (0, HashSet::new(), HashMap::new()));
        entry.0 += 1;
        entry.1.insert(e.record_id.as_str());
        *entry.2.entry(e.section.as_str()).or_insert(0) += 1;
    }

    let mut affected_mods: Vec<ModDanglingSummary> = mod_counts
        .into_iter()
        .map(|(mod_name, (dangling_count, rec_set, sec_map))| {
            let mut secs: Vec<(&str, usize)> = sec_map.into_iter().collect();
            secs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            ModDanglingSummary {
                mod_name: mod_name.to_string(),
                dangling_count,
                record_count: rec_set.len(),
                top_sections: secs
                    .into_iter()
                    .take(4)
                    .map(|(s, _)| s.to_string())
                    .collect(),
            }
        })
        .collect();
    affected_mods.sort_by(|a, b| {
        b.dangling_count
            .cmp(&a.dangling_count)
            .then_with(|| a.mod_name.cmp(&b.mod_name))
    });

    let mut category_counts: Vec<CategoryCount> = cat_counts
        .into_iter()
        .map(|(section, count)| CategoryCount {
            section: section.to_string(),
            count,
        })
        .collect();
    category_counts.sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| a.section.cmp(&b.section))
    });

    let samples: Vec<DanglingRefSample> = entries
        .iter()
        .take(30)
        .map(|e| {
            let meta = world.records.get(&e.record_id);
            DanglingRefSample {
                source_mod: e.source_mod.clone(),
                record_type: meta
                    .map(|m| item_type_label(m.item_type))
                    .unwrap_or_else(|| "UNKNOWN".to_string()),
                record_name: meta
                    .map(|m| m.name.clone())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| e.record_id.clone()),
                record_id: e.record_id.clone(),
                section: e.section.clone(),
                target_id: e.target_id.clone(),
            }
        })
        .collect();

    ScanDanglingResult {
        ok: true,
        scanned_base_files: world.scanned_base_files,
        scanned_mod_files: world.scanned_mod_files,
        skipped_files: world.skipped_files,
        total_records: world.records.len(),
        total_dangling_refs: entries.len(),
        affected_records: affected_record_set.len(),
        affected_mods,
        category_counts,
        samples,
        autofix_patch_exists: autofix_patch_path(game_path).is_file(),
        autofix_patch_active: active_mods
            .iter()
            .any(|m| m.filename.eq_ignore_ascii_case(AUTOFIX_MOD_NAME)),
        elapsed_ms: started.elapsed().as_millis() as u64,
        error: None,
    }
}

fn generate_autofix_patch_impl(
    game_path: &Path,
    active_mods: &[ActiveModFile],
) -> GenerateAutofixResult {
    let started = Instant::now();
    let patch_path = autofix_patch_path(game_path);

    if !game_path.join("data").join("gamedata.base").is_file() {
        return GenerateAutofixResult {
            ok: false,
            mod_filename: AUTOFIX_MOD_NAME.to_string(),
            mod_path: patch_path.to_string_lossy().to_string(),
            fixed_refs: 0,
            fixed_records: 0,
            affected_mods: 0,
            verified_remaining: 0,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: Some("gamedata.base not found in Kenshi data directory".to_string()),
        };
    }

    // Exclude any pre-existing BEEP_AutoFix_Patch.mod so regeneration is always clean.
    let mut world = load_merged_world(game_path, active_mods, true);
    let entries = collect_dangling_entries(&world, false);
    let affected_mod_set: HashSet<&str> = entries.iter().map(|e| e.source_mod.as_str()).collect();
    let affected_mods = affected_mod_set.len();

    let (fixed_refs, fixed_records) = match write_autofix_patch_mod(&patch_path, &world, &entries) {
        Ok(counts) => counts,
        Err(err) => {
            return GenerateAutofixResult {
                ok: false,
                mod_filename: AUTOFIX_MOD_NAME.to_string(),
                mod_path: patch_path.to_string_lossy().to_string(),
                fixed_refs: 0,
                fixed_records: 0,
                affected_mods,
                verified_remaining: entries.len(),
                elapsed_ms: started.elapsed().as_millis() as u64,
                error: Some(err),
            };
        }
    };

    // Round-trip verify: apply the freshly written patch onto `world` and confirm 0 remain.
    let verified_remaining =
        if let Err(err) = ingest_mod_file(&mut world, &patch_path, AUTOFIX_MOD_NAME, true) {
            return GenerateAutofixResult {
                ok: false,
                mod_filename: AUTOFIX_MOD_NAME.to_string(),
                mod_path: patch_path.to_string_lossy().to_string(),
                fixed_refs,
                fixed_records,
                affected_mods,
                verified_remaining: entries.len(),
                elapsed_ms: started.elapsed().as_millis() as u64,
                error: Some(format!("Generated patch failed verification: {err}")),
            };
        } else {
            collect_dangling_entries(&world, false).len()
        };

    GenerateAutofixResult {
        ok: true,
        mod_filename: AUTOFIX_MOD_NAME.to_string(),
        mod_path: patch_path.to_string_lossy().to_string(),
        fixed_refs,
        fixed_records,
        affected_mods,
        verified_remaining,
        elapsed_ms: started.elapsed().as_millis() as u64,
        error: None,
    }
}

#[tauri::command]
pub async fn scan_dangling_references(
    game_path: String,
    active_mods: Vec<ActiveModFile>,
) -> ScanDanglingResult {
    tauri::async_runtime::spawn_blocking(move || {
        scan_dangling_references_impl(Path::new(&game_path), &active_mods)
    })
    .await
    .unwrap_or_else(|e| ScanDanglingResult {
        ok: false,
        scanned_base_files: 0,
        scanned_mod_files: 0,
        skipped_files: Vec::new(),
        total_records: 0,
        total_dangling_refs: 0,
        affected_records: 0,
        affected_mods: Vec::new(),
        category_counts: Vec::new(),
        samples: Vec::new(),
        autofix_patch_exists: false,
        autofix_patch_active: false,
        elapsed_ms: 0,
        error: Some(format!("Scanner task failed: {e}")),
    })
}

#[tauri::command]
pub async fn generate_autofix_patch(
    game_path: String,
    active_mods: Vec<ActiveModFile>,
) -> GenerateAutofixResult {
    tauri::async_runtime::spawn_blocking(move || {
        generate_autofix_patch_impl(Path::new(&game_path), &active_mods)
    })
    .await
    .unwrap_or_else(|e| GenerateAutofixResult {
        ok: false,
        mod_filename: AUTOFIX_MOD_NAME.to_string(),
        mod_path: String::new(),
        fixed_refs: 0,
        fixed_records: 0,
        affected_mods: 0,
        verified_remaining: 0,
        elapsed_ms: 0,
        error: Some(format!("AutoFix task failed: {e}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    type SyntheticRef<'a> = (&'a str, i32, i32, i32);
    type SyntheticSection<'a> = (&'a str, Vec<SyntheticRef<'a>>);
    type SyntheticItem<'a> = (i32, i32, &'a str, &'a str, i32, Vec<SyntheticSection<'a>>);

    fn write_synthetic_mod(path: &Path, items: &[SyntheticItem<'_>]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut out = Vec::new();
        write_i32(&mut out, 16);
        write_i32(&mut out, 1);
        write_string(&mut out, "Test");
        write_string(&mut out, "Test mod");
        write_string(&mut out, "");
        write_string(&mut out, "");
        write_i32(&mut out, 0);
        write_i32(&mut out, items.len() as i32);
        for (item_type, id_num, name, sid, flags, sections) in items {
            write_i32(&mut out, 0);
            write_i32(&mut out, *item_type);
            write_i32(&mut out, *id_num);
            write_string(&mut out, name);
            write_string(&mut out, sid);
            write_i32(&mut out, *flags);
            for _ in 0..7 {
                write_i32(&mut out, 0); // bools..files
            }
            write_i32(&mut out, sections.len() as i32);
            for (sec_name, refs) in sections {
                write_string(&mut out, sec_name);
                write_i32(&mut out, refs.len() as i32);
                for (target, v0, v1, v2) in refs {
                    write_string(&mut out, target);
                    write_i32(&mut out, *v0);
                    write_i32(&mut out, *v1);
                    write_i32(&mut out, *v2);
                }
            }
            write_i32(&mut out, 0); // instances
        }
        fs::write(path, out).unwrap();
    }

    #[test]
    fn scan_and_autofix_round_trip_clears_dangling_refs() {
        let tmp = std::env::temp_dir().join(format!("beep_mod_fixer_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let base_path = tmp.join("data").join("gamedata.base");
        let mod_a = tmp.join("mods").join("BrokenMod").join("BrokenMod.mod");

        // Base defines one valid faction ("1-base")
        write_synthetic_mod(
            &base_path,
            &[(
                10,
                1,
                "United Cities",
                "1-base",
                0x8000_0000u32 as i32,
                vec![],
            )],
        );

        // User mod defines a character referencing valid "1-base" AND missing "999-missing"
        write_synthetic_mod(
            &mod_a,
            &[(
                1,
                10,
                "Test Guard",
                "10-BrokenMod.mod",
                0x8000_0000u32 as i32,
                vec![(
                    "faction",
                    vec![("1-base", 100, 0, 0), ("999-missing", 100, 0, 0)],
                )],
            )],
        );

        let active = vec![ActiveModFile {
            filename: "BrokenMod.mod".to_string(),
            file_path: mod_a.to_string_lossy().to_string(),
        }];

        let scan1 = scan_dangling_references_impl(&tmp, &active);
        assert!(scan1.ok);
        assert_eq!(scan1.total_dangling_refs, 1);
        assert_eq!(scan1.affected_records, 1);
        assert_eq!(scan1.affected_mods[0].mod_name, "BrokenMod.mod");
        assert_eq!(scan1.samples[0].target_id, "999-missing");

        let gen = generate_autofix_patch_impl(&tmp, &active);
        assert!(gen.ok, "generate failed: {:?}", gen.error);
        assert_eq!(gen.fixed_refs, 1);
        assert_eq!(gen.fixed_records, 1);
        assert_eq!(gen.verified_remaining, 0);

        // Now include BEEP_AutoFix_Patch.mod at the bottom of active_mods and re-scan
        let mut active_with_patch = active.clone();
        active_with_patch.push(ActiveModFile {
            filename: AUTOFIX_MOD_NAME.to_string(),
            file_path: gen.mod_path.clone(),
        });
        let scan2 = scan_dangling_references_impl(&tmp, &active_with_patch);
        assert!(scan2.ok);
        assert_eq!(scan2.total_dangling_refs, 0);
        assert!(scan2.autofix_patch_exists);
        assert!(scan2.autofix_patch_active);

        let _ = fs::remove_dir_all(&tmp);
    }

    /// Write a synthetic mod, then cut the tail so parsing fails inside the
    /// last item, after earlier items have been fully read.
    fn write_truncated_mod(path: &Path, items: &[SyntheticItem<'_>]) {
        write_synthetic_mod(path, items);
        let bytes = fs::read(path).unwrap();
        fs::write(path, &bytes[..bytes.len() - 6]).unwrap();
    }

    #[test]
    fn skipped_truncated_file_leaves_no_partial_mutations() {
        let tmp = std::env::temp_dir().join(format!("beep_mod_fixer_trunc_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let base_path = tmp.join("gamedata.base");
        write_synthetic_mod(
            &base_path,
            &[(10, 1, "United Cities", "1-base", 0x8000_0000u32 as i32, vec![])],
        );
        let sentinel = REF_DELETE_SENTINEL;

        // A: truncated mod whose first item carries a dangling ref. The file
        // is skipped, so neither its record nor its ref may enter the world.
        let broken_a = tmp.join("BrokenA.mod");
        write_truncated_mod(
            &broken_a,
            &[
                (
                    1,
                    10,
                    "Broken Guard",
                    "10-BrokenA.mod",
                    0x8000_0000u32 as i32,
                    vec![("faction", vec![("999-missing", 100, 0, 0)])],
                ),
                (1, 11, "Tail", "11-BrokenA.mod", 0x8000_0000u32 as i32, vec![]),
            ],
        );
        let mut world = MergedWorld::default();
        ingest_mod_file(&mut world, &base_path, "gamedata.base", false).unwrap();
        assert!(ingest_mod_file(&mut world, &broken_a, "BrokenA.mod", true).is_err());
        assert!(!world.records.contains_key("10-BrokenA.mod"));
        assert_eq!(collect_dangling_entries(&world, false).len(), 0);
        assert_eq!(world.scanned_mod_files, 0);

        // B: truncated mod that defines the target of a good mod's ref before
        // truncating must not make that ref look valid.
        let good = tmp.join("Good.mod");
        write_synthetic_mod(
            &good,
            &[(
                1,
                10,
                "Good Guard",
                "10-Good.mod",
                0x8000_0000u32 as i32,
                vec![("faction", vec![("50-Target.mod", 100, 0, 0)])],
            )],
        );
        let broken_b = tmp.join("BrokenB.mod");
        write_truncated_mod(
            &broken_b,
            &[
                (10, 50, "Target", "50-Target.mod", 0x8000_0000u32 as i32, vec![]),
                (1, 11, "Tail", "11-BrokenB.mod", 0x8000_0000u32 as i32, vec![]),
            ],
        );
        let mut world = MergedWorld::default();
        ingest_mod_file(&mut world, &base_path, "gamedata.base", false).unwrap();
        ingest_mod_file(&mut world, &good, "Good.mod", true).unwrap();
        assert!(ingest_mod_file(&mut world, &broken_b, "BrokenB.mod", true).is_err());
        assert_eq!(collect_dangling_entries(&world, false).len(), 1);

        // C: truncated patch whose sentinel removal is read before truncation
        // must not clear the dangling ref it would have removed.
        let dangling_mod = tmp.join("Dangling.mod");
        write_synthetic_mod(
            &dangling_mod,
            &[(
                1,
                10,
                "Dangling Guard",
                "10-Dangling.mod",
                0x8000_0000u32 as i32,
                vec![("faction", vec![("999-missing", 100, 0, 0)])],
            )],
        );
        let broken_patch = tmp.join("BrokenPatch.mod");
        write_truncated_mod(
            &broken_patch,
            &[
                (
                    1,
                    10,
                    "Dangling Guard",
                    "10-Dangling.mod",
                    0x8000_0000u32 as i32,
                    vec![("faction", vec![("999-missing", sentinel, sentinel, sentinel)])],
                ),
                (1, 11, "Tail", "11-BrokenPatch.mod", 0x8000_0000u32 as i32, vec![]),
            ],
        );
        let mut world = MergedWorld::default();
        ingest_mod_file(&mut world, &base_path, "gamedata.base", false).unwrap();
        ingest_mod_file(&mut world, &dangling_mod, "Dangling.mod", true).unwrap();
        assert_eq!(collect_dangling_entries(&world, false).len(), 1);
        assert!(ingest_mod_file(&mut world, &broken_patch, "BrokenPatch.mod", true).is_err());
        assert_eq!(collect_dangling_entries(&world, false).len(), 1);

        // D (healthy control): the same sentinel patch, fully written, still
        // clears the dangling ref.
        let good_patch = tmp.join("GoodPatch.mod");
        write_synthetic_mod(
            &good_patch,
            &[(
                1,
                10,
                "Dangling Guard",
                "10-Dangling.mod",
                0x8000_0000u32 as i32,
                vec![("faction", vec![("999-missing", sentinel, sentinel, sentinel)])],
            )],
        );
        ingest_mod_file(&mut world, &good_patch, "GoodPatch.mod", true).unwrap();
        assert_eq!(collect_dangling_entries(&world, false).len(), 0);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    #[ignore]
    fn real_kenshi_install_scan() {
        let game_path = Path::new(r"E:\SteamLibrary\steamapps\common\Kenshi");
        if !game_path.join("data").join("gamedata.base").is_file() {
            println!("Real Kenshi install not present; skipping");
            return;
        }
        let cfg_text = fs::read_to_string(game_path.join("data").join("mods.cfg")).unwrap();
        let mods_dir = game_path.join("mods");
        let ws_dir = Path::new(r"E:\SteamLibrary\steamapps\workshop\content\233860");

        let mut lookup: HashMap<String, PathBuf> = HashMap::new();
        for root in [&mods_dir, ws_dir] {
            if let Ok(entries) = fs::read_dir(root) {
                for ent in entries.flatten() {
                    let p = ent.path();
                    if p.is_dir() {
                        if let Ok(files) = fs::read_dir(&p) {
                            for f in files.flatten() {
                                let fp = f.path();
                                if fp
                                    .extension()
                                    .and_then(|e| e.to_str())
                                    .map(|e| e.eq_ignore_ascii_case("mod"))
                                    .unwrap_or(false)
                                {
                                    if let Some(name) = fp.file_name().and_then(|n| n.to_str()) {
                                        lookup.entry(name.to_lowercase()).or_insert(fp);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        let mut active = Vec::new();
        for line in cfg_text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(fp) = lookup.get(&trimmed.to_lowercase()) {
                active.push(ActiveModFile {
                    filename: trimmed.to_string(),
                    file_path: fp.to_string_lossy().to_string(),
                });
            }
        }

        let res = scan_dangling_references_impl(game_path, &active);
        println!(
            "REAL SCAN: ok={} base={} mods={} skipped={} total_records={} dangling={} affected_records={} elapsed={}ms",
            res.ok,
            res.scanned_base_files,
            res.scanned_mod_files,
            res.skipped_files.len(),
            res.total_records,
            res.total_dangling_refs,
            res.affected_records,
            res.elapsed_ms
        );
        for m in res.affected_mods.iter().take(15) {
            println!(
                "  MOD: {} -> {} dangling ({} records) {:?}",
                m.mod_name, m.dangling_count, m.record_count, m.top_sections
            );
        }
        for c in res.category_counts.iter().take(10) {
            println!("  CAT: {} -> {}", c.section, c.count);
        }
        for s in res.samples.iter().take(10) {
            println!(
                "  SAMPLE: [{}] {} ({}) :: {} -> {}",
                s.source_mod, s.record_name, s.record_type, s.section, s.target_id
            );
        }
    }
}
