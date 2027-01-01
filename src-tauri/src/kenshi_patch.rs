//! Kenshi `.mod` whitelisted string extraction, load-order Chinese coverage
//! analysis, and incremental override patch writer (`Unilang_ZH_Patch.mod`).
//!
//! Maintained solely in BEEP Plus so Unilang stays game-format agnostic via
//! `units.translate.v1`.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const PATCH_FOLDER: &str = "Unilang_ZH_Patch";
#[cfg(test)]
pub const PATCH_FILENAME: &str = "Unilang_ZH_Patch.mod";

const MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_COUNT: i32 = 1_000_000;
const MAX_STRING_BYTES: i32 = 16 * 1024 * 1024;

pub fn canonical_target_lang(raw: &str) -> String {
    let norm = raw.trim().to_ascii_lowercase().replace('_', "-");
    match norm.as_str() {
        "" | "zh" | "zh-cn" | "zh-hans" | "zh-sg" => "zh-CN".into(),
        "zh-tw" | "zh-hk" | "zh-hant" => "zh-TW".into(),
        "ja" | "ja-jp" => "ja".into(),
        "ko" | "ko-kr" => "ko".into(),
        "es" | "es-es" | "es-mx" | "es-419" => "es".into(),
        "fr" | "fr-fr" => "fr".into(),
        "de" | "de-de" => "de".into(),
        "pt" | "pt-br" | "pt-pt" => "pt-BR".into(),
        "ru" | "ru-ru" => "ru".into(),
        "pl" | "pl-pl" => "pl".into(),
        "tr" | "tr-tr" => "tr".into(),
        "it" | "it-it" => "it".into(),
        "uk" | "uk-ua" => "uk".into(),
        _ => norm,
    }
}

pub fn patch_folder_for_lang(target_lang: &str) -> String {
    match canonical_target_lang(target_lang).as_str() {
        "zh-CN" => PATCH_FOLDER.into(),
        "zh-TW" => "Unilang_ZHTW_Patch".into(),
        "ja" => "Unilang_JA_Patch".into(),
        "ko" => "Unilang_KO_Patch".into(),
        "es" => "Unilang_ES_Patch".into(),
        "fr" => "Unilang_FR_Patch".into(),
        "de" => "Unilang_DE_Patch".into(),
        "pt-BR" => "Unilang_PTBR_Patch".into(),
        "ru" => "Unilang_RU_Patch".into(),
        "pl" => "Unilang_PL_Patch".into(),
        "tr" => "Unilang_TR_Patch".into(),
        other => {
            let tag: String = other
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .map(|c| c.to_ascii_uppercase())
                .collect();
            if tag.is_empty() {
                PATCH_FOLDER.into()
            } else {
                format!("Unilang_{tag}_Patch")
            }
        }
    }
}

pub fn patch_filename_for_lang(target_lang: &str) -> String {
    format!("{}.mod", patch_folder_for_lang(target_lang))
}

pub fn patch_path_for_lang(game_dir: &Path, target_lang: &str) -> PathBuf {
    let folder = patch_folder_for_lang(target_lang);
    let file = format!("{folder}.mod");
    game_dir.join("Mods").join(folder).join(file)
}

/// Check whether Kenshi is currently running (best-effort, zero extra deps).
pub fn is_kenshi_running() -> Option<String> {
    #[cfg(windows)]
    {
        let output = std::process::Command::new("tasklist")
            .args(["/FO", "CSV", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
        for name in ["kenshi_x64.exe", "kenshi_gog_x64.exe", "kenshi.exe"] {
            if text.contains(&format!("\"{name}\"")) {
                return Some(name.to_string());
            }
        }
        None
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum KenshiField {
    Name,
    Prop(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KenshiStringEntry {
    pub mod_id: String,
    pub mod_name: String,
    pub item_type: i32,
    pub id_number: i32,
    pub string_id: String,
    pub original_name: String,
    pub field: KenshiField,
    pub text: String,
}

impl KenshiStringEntry {
    /// Stable unit key passed to `units.translate.v1` (`POST /api/v1/units/translate`).
    pub fn unit_key(&self) -> String {
        match &self.field {
            KenshiField::Name => format!("{}:{}:name", self.item_type, self.string_id),
            KenshiField::Prop(prop) => {
                format!("{}:{}:prop:{}", self.item_type, self.string_id, prop)
            }
        }
    }

    /// Concise semantic field hint for LLM disambiguation (e.g. `weapon.name`, `faction.description`).
    pub fn field_type_hint(&self) -> String {
        let kind = match self.item_type {
            0 => "building",
            1 => "character",
            2 => "weapon",
            3 => "armour",
            4 => "item",
            7 => "race",
            10 => "faction",
            13 => "town",
            21 => "research",
            46 => "container",
            52 | 77 => "squad",
            64 => "game_start",
            76 => "animal",
            78 => "faction_template",
            97 => "farm",
            107 => "crossbow",
            _ => "record",
        };
        match &self.field {
            KenshiField::Name => format!("{kind}.name"),
            KenshiField::Prop(prop) => format!("{kind}.{}", prop.to_ascii_lowercase()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KenshiOverrideRecord {
    pub item_type: i32,
    pub id_number: i32,
    pub string_id: String,
    pub item_name: String,
    pub renamed: bool,
    pub string_props: Vec<(String, String)>,
}

#[derive(Debug, Clone)]
pub struct KenshiModInput {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    pub enabled: bool,
}

#[derive(Debug, Clone)]
pub struct KenshiModSummary {
    pub id: String,
    pub name: String,
    pub total_units: usize,
    pub translated_units: usize,
    pub missing_units: usize,
    pub missing_chars: usize,
    pub skipped: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PatchManifestEntry {
    pub source_hash: String,
    pub target: String,
    pub status: String, // "translated" | "kept_original"
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PatchManifest {
    pub version: u32,
    pub target_lang: String,
    pub entries: HashMap<String, PatchManifestEntry>,
}

pub fn manifest_path_for_patch(patch_path: &Path) -> PathBuf {
    let mut name = patch_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| PATCH_FOLDER.to_string());
    name.push_str(".manifest.json");
    patch_path.with_file_name(name)
}

pub fn source_text_hash(text: &str) -> String {
    let norm = text.trim().replace("\r\n", "\n");
    let digest = Sha256::digest(norm.as_bytes());
    let mut hex = String::with_capacity(16);
    for b in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn manifest_entry_key(item_type: i32, string_id: &str, field: &KenshiField) -> String {
    match field {
        KenshiField::Name => format!("{item_type}|{string_id}|name"),
        KenshiField::Prop(p) => format!("{item_type}|{string_id}|prop:{p}"),
    }
}

fn is_short_verbatim_code(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return true;
    }
    let char_count = trimmed.chars().count();
    let word_count = trimmed.split_whitespace().count();
    word_count == 1 || (word_count <= 2 && char_count <= 12)
}

pub fn load_patch_manifest(patch_path: &Path) -> Option<PatchManifest> {
    let mpath = manifest_path_for_patch(patch_path);
    let raw = fs::read_to_string(&mpath).ok()?;
    let manifest: PatchManifest = serde_json::from_str(&raw).ok()?;
    if manifest.version >= 1 {
        Some(manifest)
    } else {
        None
    }
}

pub fn write_patch_manifest(patch_path: &Path, manifest: &PatchManifest) -> Result<(), String> {
    let mpath = manifest_path_for_patch(patch_path);
    if let Some(parent) = mpath.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(manifest).map_err(|e| e.to_string())?;
    let tmp = mpath.with_extension("json.tmp");
    fs::write(&tmp, body).map_err(|e| e.to_string())?;
    if mpath.exists() {
        let _ = fs::remove_file(&mpath);
    }
    fs::rename(&tmp, &mpath).map_err(|e| e.to_string())?;
    Ok(())
}

/// Atomically write both `Unilang_<LANG>_Patch.mod` (game override binary) and
/// `Unilang_<LANG>_Patch.manifest.json` (source-of-truth state with `source_hash`).
/// Returns `(override_record_count, translated_entry_count)`.
pub fn write_kenshi_patch_bundle(
    patch_path: &Path,
    target_lang: &str,
    pairs: &[(KenshiStringEntry, String)],
    existing_kept_original: &[KenshiStringEntry],
) -> Result<(usize, usize), String> {
    let lang = canonical_target_lang(target_lang);
    let non_latin = uses_non_latin_script(&lang);

    let mut manifest = PatchManifest {
        version: 1,
        target_lang: lang.clone(),
        entries: HashMap::with_capacity(pairs.len() + existing_kept_original.len()),
    };

    for e in existing_kept_original {
        let key = manifest_entry_key(e.item_type, &e.string_id, &e.field);
        manifest.entries.insert(
            key,
            PatchManifestEntry {
                source_hash: source_text_hash(&e.text),
                target: e.text.clone(),
                status: "kept_original".to_string(),
            },
        );
    }

    let mut mod_pairs: Vec<(KenshiStringEntry, String)> = Vec::with_capacity(pairs.len());
    let mut deps_seen = HashSet::new();
    let mut deps = Vec::new();

    for (entry, target) in pairs {
        let trimmed_target = target.trim();
        if trimmed_target.is_empty() {
            continue;
        }
        let is_translated = if non_latin {
            text_matches_target_script(trimmed_target, &lang)
                || (lang == "ja" && contains_cjk(trimmed_target))
        } else {
            !trimmed_target.eq_ignore_ascii_case(entry.text.trim())
        };

        let key = manifest_entry_key(entry.item_type, &entry.string_id, &entry.field);
        let src_hash = source_text_hash(&entry.text);

        if is_translated {
            manifest.entries.insert(
                key,
                PatchManifestEntry {
                    source_hash: src_hash,
                    target: target.clone(),
                    status: "translated".to_string(),
                },
            );
            if deps_seen.insert(entry.mod_id.clone()) {
                deps.push(entry.mod_id.clone());
            }
            mod_pairs.push((entry.clone(), target.clone()));
        } else if is_short_verbatim_code(&entry.text) {
            // Short proper nouns / codes (e.g. "MK-II", "Ray") kept verbatim:
            // record in manifest so they do not infinite-loop, without polluting `.mod`.
            manifest.entries.insert(
                key,
                PatchManifestEntry {
                    source_hash: src_hash,
                    target: entry.text.clone(),
                    status: "kept_original".to_string(),
                },
            );
        }
        // Long multi-word English strings echoed verbatim by a rate-limited/failing
        // engine are intentionally NOT recorded as covered so the next sync retries them.
    }

    let overrides = build_override_records(&mod_pairs);
    let override_count = overrides.len();
    write_kenshi_patch_mod(patch_path, &deps, &overrides)?;
    write_patch_manifest(patch_path, &manifest)?;
    Ok((override_count, mod_pairs.len()))
}

#[derive(Debug, Clone)]
pub struct KenshiOrderAnalysis {
    pub mods: Vec<KenshiModSummary>,
    pub missing: Vec<KenshiStringEntry>,
    pub covered_by_patch: Vec<(KenshiStringEntry, String)>,
    pub kept_original_entries: Vec<KenshiStringEntry>,
    pub patch_kept_original_units: usize,
    pub total_missing_units: usize,
    pub missing_chars: usize,
}

pub fn contains_cjk(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(
            c as u32,
            0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x2A6DF
        )
    })
}

pub fn contains_kana(text: &str) -> bool {
    text.chars()
        .any(|c| matches!(c as u32, 0x3040..=0x309F | 0x30A0..=0x30FF | 0xFF66..=0xFF9F))
}

pub fn contains_hangul(text: &str) -> bool {
    text.chars()
        .any(|c| matches!(c as u32, 0xAC00..=0xD7AF | 0x1100..=0x11FF | 0x3130..=0x318F))
}

pub fn contains_cyrillic(text: &str) -> bool {
    text.chars().any(|c| matches!(c as u32, 0x0400..=0x052F))
}

/// Returns `true` if `target_lang` uses a non-Latin script distinct from English,
/// allowing script-based coverage detection across third-party localization mods.
fn uses_non_latin_script(target_lang: &str) -> bool {
    let lang = canonical_target_lang(target_lang);
    matches!(lang.as_str(), "zh-CN" | "zh-TW" | "ja" | "ko" | "ru" | "uk")
}

pub fn text_matches_target_script(text: &str, target_lang: &str) -> bool {
    match canonical_target_lang(target_lang).as_str() {
        "zh-CN" | "zh-TW" => contains_cjk(text),
        "ja" => contains_kana(text),
        "ko" => contains_hangul(text),
        "ru" | "uk" => contains_cyrillic(text),
        _ => false,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ModScriptProfile {
    Japanese,
    Chinese,
    Korean,
    Cyrillic,
    LatinOrOther,
}

fn classify_mod_profile(entries: &[KenshiStringEntry]) -> ModScriptProfile {
    if entries.is_empty() {
        return ModScriptProfile::LatinOrOther;
    }
    let total = entries.len();
    let mut kana = 0usize;
    let mut cjk = 0usize;
    let mut hangul = 0usize;
    let mut cyrillic = 0usize;
    for e in entries {
        if contains_kana(&e.text) {
            kana += 1;
        }
        if contains_cjk(&e.text) {
            cjk += 1;
        }
        if contains_hangul(&e.text) {
            hangul += 1;
        }
        if contains_cyrillic(&e.text) {
            cyrillic += 1;
        }
    }
    // A script profile must be a share of the corpus, never an absolute
    // count: with an `|| count >= 3` escape, a 1000-entry English mod
    // containing three kana/hangul/cyrillic/CJK names was classified as a
    // foreign translation mod and skipped wholesale. Japanese also needs
    // kana comparable to its kanji-bearing entries (kana and kanji mix in
    // genuine Japanese text), otherwise a Chinese-dominant corpus with a
    // kana minority (Japanese names inside a Chinese mod) reads Japanese.
    let qualifies = |count: usize| count > 0 && count * 10 >= total;
    if qualifies(kana) && kana * 2 >= cjk {
        ModScriptProfile::Japanese
    } else if qualifies(hangul) {
        ModScriptProfile::Korean
    } else if qualifies(cyrillic) {
        ModScriptProfile::Cyrillic
    } else if qualifies(cjk) {
        ModScriptProfile::Chinese
    } else {
        ModScriptProfile::LatinOrOther
    }
}

fn is_other_unilang_patch(mod_id: &str, active_patch_filename: &str) -> bool {
    let lower = mod_id.to_ascii_lowercase();
    lower.starts_with("unilang_")
        && lower.ends_with("_patch.mod")
        && !mod_id.eq_ignore_ascii_case(active_patch_filename)
}

fn is_foreign_non_latin_patch(profile: ModScriptProfile, target_lang: &str) -> bool {
    !matches!(
        (profile, canonical_target_lang(target_lang).as_str()),
        (ModScriptProfile::Chinese, "zh-CN" | "zh-TW")
            | (ModScriptProfile::Japanese, "ja")
            | (ModScriptProfile::Korean, "ko")
            | (ModScriptProfile::Cyrillic, "ru" | "uk")
            | (ModScriptProfile::LatinOrOther, _)
    )
}

fn is_translatable_name_type(item_type: i32) -> bool {
    matches!(
        item_type,
        0   // BUILDING
        | 1 // CHARACTER
        | 2 // WEAPON
        | 3 // ARMOUR
        | 4 // ITEM
        | 7 // RACE
        | 10 // FACTION
        | 13 // TOWN
        | 16 // LIMB / BODY_PART
        | 21 // RESEARCH
        | 46 // CONTAINER
        | 50 // WEAPON_MODEL
        | 51 // WEAPON_MANUFACTURER
        | 52 // SQUAD_TEMPLATE
        | 64 // NEW_GAME_STARTOFF
        | 71 // SINGLE_DIPLOMATIC_ASSAULT
        | 76 // ANIMAL_CHARACTER
        | 77 // UNIQUE_SQUAD_TEMPLATE
        | 78 // FACTION_TEMPLATE
        | 86 // NEST_ITEM
        | 87 // BELT / LANTERN_ITEM
        | 95 // BIOME_GROUP
        | 97 // FARM_DATA
        | 100 // RACE_GROUP
        | 101 // ARTIFACTS
        | 102 // MAP_ITEM
        | 104 // CULTURE / FACTION_STYLE
        | 107 // CROSSBOW
        | 111 // LIMB_REPLACEMENT
    )
}

/// Human-readable semantic label for a Kenshi FCS `item_type` ID.
#[cfg(test)]
pub(crate) fn item_type_label(item_type: i32) -> Option<&'static str> {
    Some(match item_type {
        18 => "dialogue",
        19 => "dialogue_line",
        62 => "building_functionality",
        71 => "single_diplomatic_assault",
        93 => "faction_campaign",
        _ => return None,
    })
}

fn is_translatable_prop_key(item_type: i32, key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "description" | "text" | "title" | "notes" | "word" | "name"
    ) {
        return true;
    }
    if matches!(
        (item_type, lower.as_str()),
        (
            0,
            "building category" | "building group" | "inventory content name"
        ) | (13, "unexplored name")
            | (21, "category")
            | (51, "company description")
            | (52, "building name")
            | (62, "string")
            | (64, "difficulty" | "style")
            | (93, "display name")
    ) {
        return true;
    }
    if let Some(rest) = lower.strip_prefix("text") {
        if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
            return true;
        }
    }
    false
}

fn looks_like_internal_identifier(trimmed: &str) -> bool {
    // Pure snake_case / SCREAMING_SNAKE_CASE code IDs without spaces (e.g. `armour_plate_01`, `NPC_01`).
    // Keep mixed-case prefixed UI names like `SP_CageOfShame` translatable.
    if !trimmed.contains(' ')
        && trimmed.contains('_')
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        let has_camel_word = trimmed.split('_').any(|seg| {
            seg.len() >= 4
                && seg.chars().any(|c| c.is_ascii_uppercase())
                && seg.chars().any(|c| c.is_ascii_lowercase())
        });
        if !has_camel_word {
            return true;
        }
    }
    // Pure version tags like `v1.0`, `v2.3.1`, `V1.0b`.
    if let Some(rest) = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
    {
        if !rest.is_empty()
            && rest.chars().next().is_some_and(|c| c.is_ascii_digit())
            && rest
                .chars()
                .all(|c| c.is_ascii_digit() || c == '.' || c == '-' || c.is_ascii_alphabetic())
            && rest.chars().filter(|c| c.is_ascii_alphabetic()).count() <= 1
        {
            return true;
        }
    }
    false
}

fn looks_like_translatable_text(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() || !trimmed.chars().any(|c| c.is_alphabetic()) {
        return false;
    }
    if looks_like_internal_identifier(trimmed) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    !(lower.contains('\\')
        || lower.starts_with("data/")
        || lower.ends_with(".dds")
        || lower.ends_with(".mesh")
        || lower.ends_with(".png")
        || lower.ends_with(".tga")
        || lower.ends_with(".wav")
        || lower.ends_with(".ogg")
        || lower.ends_with(".xml")
        || lower.ends_with(".mod"))
}

struct Cursor<'a> {
    buf: &'a [u8],
    offset: usize,
}

impl<'a> Cursor<'a> {
    fn read_i32(&mut self) -> Result<i32, String> {
        if self.offset + 4 > self.buf.len() {
            return Err("unexpected EOF reading i32".into());
        }
        let v = i32::from_le_bytes(self.buf[self.offset..self.offset + 4].try_into().unwrap());
        self.offset += 4;
        Ok(v)
    }

    fn read_count(&mut self) -> Result<usize, String> {
        let count = self.read_i32()?;
        if !(0..=MAX_COUNT).contains(&count) {
            return Err(format!("invalid count {count}"));
        }
        Ok(count as usize)
    }

    fn read_string(&mut self) -> Result<String, String> {
        let len = self.read_i32()?;
        if !(0..=MAX_STRING_BYTES).contains(&len) {
            return Err(format!("invalid string length {len}"));
        }
        if len == 0 {
            return Ok(String::new());
        }
        let len = len as usize;
        if self.offset + len > self.buf.len() {
            return Err("unexpected EOF reading string".into());
        }
        let s = String::from_utf8_lossy(&self.buf[self.offset..self.offset + len]).into_owned();
        self.offset += len;
        Ok(s)
    }

    fn skip(&mut self, n: usize) -> Result<(), String> {
        if self.offset + n > self.buf.len() {
            return Err("unexpected EOF skipping bytes".into());
        }
        self.offset += n;
        Ok(())
    }
}

/// Returns true when a `DIALOGUE_LINE` (type 19) record is a pure, unmodified
/// or removed reference to base-game `Dialogue.mod` rather than a mod-added or
/// modified dialogue line.
fn is_pure_dialogue_mod_ref(item_type: i32, string_id: &str, flags: u32) -> bool {
    if item_type != 19 {
        return false;
    }
    if !string_id.to_ascii_lowercase().ends_with("-dialogue.mod") {
        return false;
    }
    let is_removed = (flags & 0x0000_0004) != 0 || flags == i32::MAX as u32;
    let is_untouched_ref = (flags & 0x8000_0000) != 0 && (flags & 0x0000_0003) == 0;
    is_removed || is_untouched_ref
}

pub fn parse_kenshi_mod_strings(
    path: &Path,
    mod_id: &str,
    mod_name: &str,
) -> Result<Vec<KenshiStringEntry>, String> {
    parse_kenshi_mod_strings_inner(path, mod_id, mod_name, false)
}

fn parse_kenshi_mod_strings_inner(
    path: &Path,
    mod_id: &str,
    mod_name: &str,
    patch_mode: bool,
) -> Result<Vec<KenshiStringEntry>, String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(format!("file too large ({} bytes)", meta.len()));
    }
    let buf = fs::read(path).map_err(|e| e.to_string())?;
    let mut cur = Cursor {
        buf: &buf,
        offset: 0,
    };

    let file_version = cur.read_i32()?;
    if file_version <= 15 {
        return Err(format!("unsupported .mod version {file_version}"));
    }
    if file_version >= 17 {
        let header_len = cur.read_i32()?;
        if header_len < 0 || 8usize.saturating_add(header_len as usize) > buf.len() {
            return Err(format!("invalid v17 header length {header_len}"));
        }
        cur.offset = 8 + header_len as usize;
    } else {
        let _version = cur.read_i32()?;
        let _author = cur.read_string()?;
        let _description = cur.read_string()?;
        let _dependencies = cur.read_string()?;
        let _references = cur.read_string()?;
    }
    let _last_id = cur.read_i32()?;

    let item_count = cur.read_count()?;
    let mut entries = Vec::new();

    for _ in 0..item_count {
        let _legacy_id = cur.read_i32()?;
        let item_type = cur.read_i32()?;
        let id_number = cur.read_i32()?;
        let item_name = cur.read_string()?;
        let string_id = cur.read_string()?;
        let flags = cur.read_i32()? as u32;
        let skip_dialogue_ref = !patch_mode && is_pure_dialogue_mod_ref(item_type, &string_id, flags);
        // In patch_mode (reading our own Unilang_*_Patch.mod), only treat `item_name`
        // as an actual override when the Kenshi RENAMED bit (0x02) is set. Records that
        // only translated Description/text0 carry flags = 0x80000001 (bit 0x02 clear),
        // so their placeholder English `item_name` must NOT mark Name as translated.
        let name_is_override = !patch_mode || (flags & 0x0000_0002) != 0;

        if !skip_dialogue_ref
            && name_is_override
            && !string_id.is_empty()
            && is_translatable_name_type(item_type)
            && looks_like_translatable_text(&item_name)
        {
            entries.push(KenshiStringEntry {
                mod_id: mod_id.to_string(),
                mod_name: mod_name.to_string(),
                item_type,
                id_number,
                string_id: string_id.clone(),
                original_name: item_name.clone(),
                field: KenshiField::Name,
                text: item_name.clone(),
            });
        }

        let bool_count = cur.read_count()?;
        for _ in 0..bool_count {
            let _ = cur.read_string()?;
            cur.skip(1)?;
        }
        let float_count = cur.read_count()?;
        for _ in 0..float_count {
            let _ = cur.read_string()?;
            cur.skip(4)?;
        }
        let int_count = cur.read_count()?;
        for _ in 0..int_count {
            let _ = cur.read_string()?;
            cur.skip(4)?;
        }
        let vec3_count = cur.read_count()?;
        for _ in 0..vec3_count {
            let _ = cur.read_string()?;
            cur.skip(12)?;
        }
        let quat_count = cur.read_count()?;
        for _ in 0..quat_count {
            let _ = cur.read_string()?;
            cur.skip(16)?;
        }
        let str_count = cur.read_count()?;
        for _ in 0..str_count {
            let key = cur.read_string()?;
            let value = cur.read_string()?;
            if !skip_dialogue_ref
                && !string_id.is_empty()
                && is_translatable_prop_key(item_type, &key)
                && looks_like_translatable_text(&value)
            {
                entries.push(KenshiStringEntry {
                    mod_id: mod_id.to_string(),
                    mod_name: mod_name.to_string(),
                    item_type,
                    id_number,
                    string_id: string_id.clone(),
                    original_name: item_name.clone(),
                    field: KenshiField::Prop(key),
                    text: value,
                });
            }
        }
        let file_count = cur.read_count()?;
        for _ in 0..file_count {
            let _ = cur.read_string()?;
            let _ = cur.read_string()?;
        }
        let section_count = cur.read_count()?;
        for _ in 0..section_count {
            let _ = cur.read_string()?;
            let ref_count = cur.read_count()?;
            for _ in 0..ref_count {
                let _ = cur.read_string()?;
                cur.skip(12)?;
            }
        }
        let instance_count = cur.read_count()?;
        for _ in 0..instance_count {
            let _ = cur.read_string()?;
            let _ = cur.read_string()?;
            cur.skip(28)?;
            let state_count = cur.read_count()?;
            for _ in 0..state_count {
                let _ = cur.read_string()?;
            }
        }
    }

    Ok(entries)
}

fn write_i32(out: &mut Vec<u8>, v: i32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn write_string(out: &mut Vec<u8>, s: &str) {
    // Kenshi .mod length prefixes are UTF-8 byte lengths.
    write_i32(out, s.len() as i32);
    out.extend_from_slice(s.as_bytes());
}

/// Atomically write an incremental override `.mod` containing ONLY translated
/// string records.
pub fn write_kenshi_patch_mod(
    path: &Path,
    dependencies: &[String],
    overrides: &[KenshiOverrideRecord],
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let mut out = Vec::with_capacity(4096 + overrides.len() * 128);
    write_i32(&mut out, 16);
    write_i32(&mut out, 1);
    write_string(&mut out, "Unilang");
    let desc = if dependencies.is_empty() {
        "Auto-generated translation patch via Unilang. Place at the bottom of your load order."
            .to_string()
    } else {
        format!(
            "Auto-generated translation patch via Unilang (covers {} mods). Place at the bottom of your load order.",
            dependencies.len()
        )
    };
    write_string(&mut out, &desc);
    // Keep header dependencies & references empty so disabling any individual mod
    // never triggers false "missing dependency" errors on the unified translation patch.
    write_string(&mut out, "");
    write_string(&mut out, "");
    write_i32(&mut out, 0);
    write_i32(&mut out, overrides.len() as i32);

    for rec in overrides {
        write_i32(&mut out, 0);
        write_i32(&mut out, rec.item_type);
        write_i32(&mut out, rec.id_number);
        write_string(&mut out, &rec.item_name);
        write_string(&mut out, &rec.string_id);
        // Kenshi v16 override flags:
        // 0x80000003 = MODIFIED | RENAMED (required for Kenshi to apply item_name overrides)
        // 0x80000001 = MODIFIED only (for string_props overrides such as text0 / Description)
        let flags: i32 = if rec.renamed {
            0x8000_0003u32 as i32
        } else {
            0x8000_0001u32 as i32
        };
        write_i32(&mut out, flags);

        write_i32(&mut out, 0); // bools
        write_i32(&mut out, 0); // floats
        write_i32(&mut out, 0); // ints
        write_i32(&mut out, 0); // vec3s
        write_i32(&mut out, 0); // quats

        write_i32(&mut out, rec.string_props.len() as i32);
        for (k, v) in &rec.string_props {
            write_string(&mut out, k);
            write_string(&mut out, v);
        }

        write_i32(&mut out, 0); // files
        write_i32(&mut out, 0); // sections
        write_i32(&mut out, 0); // instances
    }

    let tmp = path.with_extension("mod.tmp");
    fs::write(&tmp, &out).map_err(|e| e.to_string())?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn build_override_records(
    translated: &[(KenshiStringEntry, String)],
) -> Vec<KenshiOverrideRecord> {
    let mut grouped: BTreeMap<(i32, String), KenshiOverrideRecord> = BTreeMap::new();
    for (entry, zh) in translated {
        let key = (entry.item_type, entry.string_id.clone());
        let rec = grouped.entry(key).or_insert_with(|| KenshiOverrideRecord {
            item_type: entry.item_type,
            id_number: entry.id_number,
            string_id: entry.string_id.clone(),
            item_name: entry.original_name.clone(),
            renamed: false,
            string_props: Vec::new(),
        });
        match &entry.field {
            KenshiField::Name => {
                rec.item_name = zh.clone();
                rec.renamed = true;
            }
            KenshiField::Prop(prop) => {
                if let Some(existing) = rec.string_props.iter_mut().find(|(k, _)| k == prop) {
                    existing.1 = zh.clone();
                } else {
                    rec.string_props.push((prop.clone(), zh.clone()));
                }
            }
        }
    }
    grouped.into_values().collect()
}

#[cfg(test)]
pub fn analyze_load_order(mods: &[KenshiModInput], exclude_ids: &[String]) -> KenshiOrderAnalysis {
    analyze_load_order_for_lang(mods, exclude_ids, "zh-CN")
}

pub fn analyze_load_order_for_lang(
    mods: &[KenshiModInput],
    exclude_ids: &[String],
    target_lang: &str,
) -> KenshiOrderAnalysis {
    let target_lang = canonical_target_lang(target_lang);
    let patch_filename = patch_filename_for_lang(&target_lang);
    let non_latin = uses_non_latin_script(&target_lang);

    let mut parsed_by_mod: Vec<(usize, Vec<KenshiStringEntry>)> = Vec::new();
    let mut mod_profiles: Vec<ModScriptProfile> = vec![ModScriptProfile::LatinOrOther; mods.len()];
    let mut summaries: Vec<KenshiModSummary> = Vec::with_capacity(mods.len());
    let mut winners: HashMap<(i32, String, KenshiField), (usize, String)> = HashMap::new();
    let mut patch_entries: HashMap<(i32, String, KenshiField), String> = HashMap::new();
    let mut patch_manifest: Option<PatchManifest> = None;
    let mut patch_idx: Option<usize> = None;

    for (idx, m) in mods.iter().enumerate() {
        if !m.enabled {
            summaries.push(KenshiModSummary {
                id: m.id.clone(),
                name: m.name.clone(),
                total_units: 0,
                translated_units: 0,
                missing_units: 0,
                missing_chars: 0,
                skipped: true,
                reason: Some("disabled".into()),
            });
            continue;
        }
        if is_other_unilang_patch(&m.id, &patch_filename) {
            summaries.push(KenshiModSummary {
                id: m.id.clone(),
                name: m.name.clone(),
                total_units: 0,
                translated_units: 0,
                missing_units: 0,
                missing_chars: 0,
                skipped: true,
                reason: Some("other_lang_unilang_patch".into()),
            });
            continue;
        }
        if m.id.eq_ignore_ascii_case(&patch_filename) {
            patch_idx = Some(idx);
            if let Some(manifest) = load_patch_manifest(&m.path) {
                patch_manifest = Some(manifest);
            } else if let Ok(entries) =
                parse_kenshi_mod_strings_inner(&m.path, &m.id, &m.name, true)
            {
                // Legacy fallback when no `.manifest.json` exists yet.
                for e in entries {
                    if !e.text.trim().is_empty() {
                        patch_entries.insert((e.item_type, e.string_id, e.field), e.text);
                    }
                }
            }
            summaries.push(KenshiModSummary {
                id: m.id.clone(),
                name: m.name.clone(),
                total_units: 0,
                translated_units: 0,
                missing_units: 0,
                missing_chars: 0,
                skipped: true,
                reason: Some("unilang_patch".into()),
            });
            continue;
        }
        if exclude_ids
            .iter()
            .any(|ex| ex.eq_ignore_ascii_case(&m.id) || ex.eq_ignore_ascii_case(&m.name))
        {
            summaries.push(KenshiModSummary {
                id: m.id.clone(),
                name: m.name.clone(),
                total_units: 0,
                translated_units: 0,
                missing_units: 0,
                missing_chars: 0,
                skipped: true,
                reason: Some("excluded".into()),
            });
            continue;
        }

        match parse_kenshi_mod_strings(&m.path, &m.id, &m.name) {
            Ok(entries) => {
                let profile = classify_mod_profile(&entries);
                mod_profiles[idx] = profile;
                // Skip foreign non-Latin translation mods (e.g. third-party Chinese mods
                // when translating to Japanese) so we extract the true underlying English
                // source instead of doing relay translation (EN -> ZH -> JA).
                if is_foreign_non_latin_patch(profile, &target_lang) {
                    summaries.push(KenshiModSummary {
                        id: m.id.clone(),
                        name: m.name.clone(),
                        total_units: entries.len(),
                        translated_units: 0,
                        missing_units: 0,
                        missing_chars: 0,
                        skipped: true,
                        reason: Some("foreign_translation_mod".into()),
                    });
                    continue;
                }
                for e in &entries {
                    winners.insert(
                        (e.item_type, e.string_id.clone(), e.field.clone()),
                        (idx, e.text.clone()),
                    );
                }
                summaries.push(KenshiModSummary {
                    id: m.id.clone(),
                    name: m.name.clone(),
                    total_units: entries.len(),
                    translated_units: 0,
                    missing_units: 0,
                    missing_chars: 0,
                    skipped: false,
                    reason: None,
                });
                parsed_by_mod.push((idx, entries));
            }
            Err(err) => {
                summaries.push(KenshiModSummary {
                    id: m.id.clone(),
                    name: m.name.clone(),
                    total_units: 0,
                    translated_units: 0,
                    missing_units: 0,
                    missing_chars: 0,
                    skipped: true,
                    reason: Some(err),
                });
            }
        }
    }

    let mut missing = Vec::new();
    let mut covered_by_patch = Vec::new();
    let mut kept_original_entries = Vec::new();
    let mut patch_kept_original_units = 0usize;
    let mut total_missing_units = 0usize;
    let mut missing_chars = 0usize;

    for (idx, entries) in parsed_by_mod {
        let mut translated = 0usize;
        let mut mod_missing = 0usize;
        let mut mod_chars = 0usize;

        for e in entries {
            let key = (e.item_type, e.string_id.clone(), e.field.clone());
            let Some((winner_idx, winner_text)) = winners.get(&key) else {
                continue;
            };
            let winner_is_target_script = if non_latin {
                if text_matches_target_script(winner_text, &target_lang) {
                    true
                } else if target_lang == "ja"
                    && contains_cjk(winner_text)
                    && mod_profiles[*winner_idx] == ModScriptProfile::Japanese
                {
                    // Pure-Kanji terms (e.g. `刀`, `聖国`) inherit the Japanese mod's corpus profile.
                    true
                } else {
                    false
                }
            } else {
                false
            };
            if winner_is_target_script {
                translated += 1;
            } else if *winner_idx == idx {
                if let Some(p_idx) = patch_idx {
                    if p_idx > idx {
                        if let Some(ref manifest) = patch_manifest {
                            let mkey = manifest_entry_key(e.item_type, &e.string_id, &e.field);
                            if let Some(me) = manifest.entries.get(&mkey) {
                                if me.source_hash == source_text_hash(&e.text) {
                                    translated += 1;
                                    if me.status == "kept_original" {
                                        patch_kept_original_units += 1;
                                        kept_original_entries.push(e);
                                    } else {
                                        covered_by_patch.push((e, me.target.clone()));
                                    }
                                    continue;
                                }
                            }
                        } else if let Some(localized) = patch_entries.get(&key) {
                            translated += 1;
                            let is_kept_original = if non_latin {
                                if target_lang == "ja" {
                                    !(contains_kana(localized) || contains_cjk(localized))
                                } else {
                                    !text_matches_target_script(localized, &target_lang)
                                }
                            } else {
                                localized.trim().eq_ignore_ascii_case(e.text.trim())
                            };
                            if is_kept_original {
                                patch_kept_original_units += 1;
                                kept_original_entries.push(e);
                            } else {
                                covered_by_patch.push((e, localized.clone()));
                            }
                            continue;
                        }
                    }
                }
                let chars = e.text.chars().count();
                mod_missing += 1;
                mod_chars += chars;
                total_missing_units += 1;
                missing_chars += chars;
                missing.push(e);
            } else {
                translated += 1;
            }
        }
        summaries[idx].translated_units = translated;
        summaries[idx].missing_units = mod_missing;
        summaries[idx].missing_chars = mod_chars;
    }

    KenshiOrderAnalysis {
        mods: summaries,
        missing,
        covered_by_patch,
        kept_original_entries,
        patch_kept_original_units,
        total_missing_units,
        missing_chars,
    }
}

fn unescape_po_quoted(line: &str) -> Option<String> {
    let trimmed = line.trim();
    let inner = trimmed.strip_prefix('"')?.strip_suffix('"')?;
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => break,
            }
        } else {
            out.push(c);
        }
    }
    Some(out)
}

/// A `#, fuzzy` flag comment marks the following entry's `msgstr` as an
/// unvalidated guess (GNU gettext: only non-fuzzy entries are compiled by
/// `msgfmt` and become usable). Such entries must not seed the authoritative
/// glossary/TM extracted from Kenshi's official PO files.
fn po_flag_line_is_fuzzy(line: &str) -> bool {
    let Some(flags) = line.strip_prefix("#,") else {
        return false;
    };
    flags.split(',').any(|flag| flag.trim() == "fuzzy")
}

fn is_official_glossary_record_type(record_type: &str) -> bool {
    matches!(
        record_type,
        "FACTION"
            | "TOWN"
            | "RACE"
            | "WEAPON"
            | "ARMOUR"
            | "ITEM"
            | "BUILDING"
            | "RESEARCH"
            | "CROSSBOW"
            | "ANIMAL_CHARACTER"
    )
}

fn official_kenshi_locale_dir(target_lang: &str) -> Option<&'static str> {
    match canonical_target_lang(target_lang).as_str() {
        "zh-CN" => Some("zh_CN"),
        "ja" => Some("ja_JP"),
        "ko" => Some("ko_KR"),
        "es" => Some("es_ES"),
        "fr" => Some("fr_FR"),
        "de" => Some("de_DE"),
        "pt-BR" => Some("pt_BR"),
        "ru" => Some("ru_RU"),
        _ => None,
    }
}

/// Extract authoritative terminology strictly from Kenshi's official
/// `locale/<lang>/gamedata.po` (never from third-party fan-translation mods).
pub fn extract_official_kenshi_terms_for_lang(
    game_dir: &Path,
    target_lang: &str,
) -> Vec<(String, String, String)> {
    let Some(locale_dir) = official_kenshi_locale_dir(target_lang) else {
        return Vec::new();
    };
    let po_path = game_dir.join("locale").join(locale_dir).join("gamedata.po");
    let Ok(content) = fs::read_to_string(&po_path) else {
        return Vec::new();
    };
    parse_official_kenshi_po_terms_for_lang(&content, target_lang)
}

#[cfg(test)]
pub fn parse_official_kenshi_po_terms(content: &str) -> Vec<(String, String, String)> {
    parse_official_kenshi_po_terms_for_lang(content, "zh-CN")
}

pub fn parse_official_kenshi_po_terms_for_lang(
    content: &str,
    target_lang: &str,
) -> Vec<(String, String, String)> {
    let target_lang = canonical_target_lang(target_lang);
    let non_latin = uses_non_latin_script(&target_lang);
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Field {
        None,
        Ctx,
        Id,
        Str,
    }

    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut cur_field = Field::None;
    let mut msgctxt = String::new();
    let mut msgid = String::new();
    let mut msgstr = String::new();
    let mut fuzzy = false;

    let flush = |msgctxt: &mut String,
                 msgid: &mut String,
                 msgstr: &mut String,
                 fuzzy: &mut bool,
                 seen: &mut HashSet<String>,
                 out: &mut Vec<(String, String, String)>| {
        let ctx = msgctxt.trim();
        let src = msgid.trim();
        let tgt = msgstr.trim();
        // Official Kenshi name entries use `msgctxt "<TYPE>,<NAME>,"` (trailing comma, no field name).
        if !*fuzzy && ctx.ends_with(',') {
            if let Some(rec_type) = ctx.split(',').next() {
                let src_len = src.chars().count();
                let script_ok = if non_latin {
                    if target_lang == "ja" {
                        contains_kana(tgt) || contains_cjk(tgt)
                    } else {
                        text_matches_target_script(tgt, &target_lang)
                    }
                } else {
                    !tgt.eq_ignore_ascii_case(src)
                };
                if is_official_glossary_record_type(rec_type)
                    && (3..=48).contains(&src_len)
                    && !src.contains('\n')
                    && !tgt.is_empty()
                    && !tgt.contains('\n')
                    && src != tgt
                    && script_ok
                    && src.chars().any(|c| c.is_ascii_alphabetic())
                {
                    let key = src.to_ascii_lowercase();
                    if seen.insert(key) {
                        out.push((
                            src.to_string(),
                            tgt.to_string(),
                            format!("official:{rec_type}"),
                        ));
                    }
                }
            }
        }
        msgctxt.clear();
        msgid.clear();
        msgstr.clear();
        *fuzzy = false;
    };

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            flush(
                &mut msgctxt,
                &mut msgid,
                &mut msgstr,
                &mut fuzzy,
                &mut seen,
                &mut out,
            );
            cur_field = Field::None;
            continue;
        }
        if line.starts_with('#') {
            if po_flag_line_is_fuzzy(line) {
                // A flag comment after a complete entry belongs to the next
                // entry even without a blank-line separator.
                if !msgstr.is_empty() {
                    flush(
                        &mut msgctxt,
                        &mut msgid,
                        &mut msgstr,
                        &mut fuzzy,
                        &mut seen,
                        &mut out,
                    );
                    cur_field = Field::None;
                }
                fuzzy = true;
            } else if line.starts_with("#~") && msgctxt.is_empty() && msgid.is_empty() {
                // The pending flag belonged to this obsolete entry.
                fuzzy = false;
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("msgctxt ") {
            if !msgctxt.is_empty() || !msgid.is_empty() {
                flush(
                    &mut msgctxt,
                    &mut msgid,
                    &mut msgstr,
                    &mut fuzzy,
                    &mut seen,
                    &mut out,
                );
            }
            if let Some(s) = unescape_po_quoted(rest) {
                msgctxt.push_str(&s);
                cur_field = Field::Ctx;
            }
        } else if let Some(rest) = line.strip_prefix("msgid ") {
            if !msgid.is_empty() || !msgstr.is_empty() {
                flush(
                    &mut msgctxt,
                    &mut msgid,
                    &mut msgstr,
                    &mut fuzzy,
                    &mut seen,
                    &mut out,
                );
            }
            if let Some(s) = unescape_po_quoted(rest) {
                msgid.push_str(&s);
                cur_field = Field::Id;
            }
        } else if line.starts_with("msgid_plural ") || line.starts_with("msgstr[") {
            // Plural forms are not glossary names; detach their continuation
            // lines instead of appending them to `msgid`.
            cur_field = Field::None;
        } else if let Some(rest) = line.strip_prefix("msgstr ") {
            if let Some(s) = unescape_po_quoted(rest) {
                msgstr.push_str(&s);
                cur_field = Field::Str;
            }
        } else if line.starts_with('"') {
            if let Some(s) = unescape_po_quoted(line) {
                match cur_field {
                    Field::Ctx => msgctxt.push_str(&s),
                    Field::Id => msgid.push_str(&s),
                    Field::Str => msgstr.push_str(&s),
                    Field::None => {}
                }
            }
        }
    }
    flush(
        &mut msgctxt,
        &mut msgid,
        &mut msgstr,
        &mut fuzzy,
        &mut seen,
        &mut out,
    );
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CuratedKenshiTerm {
    pub source: &'static str,
    pub target: &'static str,
    pub note: &'static str,
    pub forbidden: &'static [&'static str],
    pub case_sensitive: bool,
}

const fn curated_term(
    source: &'static str,
    target: &'static str,
    note: &'static str,
    forbidden: &'static [&'static str],
) -> CuratedKenshiTerm {
    CuratedKenshiTerm {
        source,
        target,
        note,
        forbidden,
        case_sensitive: false,
    }
}

const fn curated_term_cs(
    source: &'static str,
    target: &'static str,
    note: &'static str,
    forbidden: &'static [&'static str],
) -> CuratedKenshiTerm {
    CuratedKenshiTerm {
        source,
        target,
        note,
        forbidden,
        case_sensitive: true,
    }
}

/// Curated Kenshi core proper nouns and high-risk false-friend terms with
/// explicit `forbidden` literal translations so Unilang's `termbase::check`
/// can catch and retry classic MT/LLM slips while keeping Unilang core game-agnostic.
pub fn curated_kenshi_terms_for_lang(target_lang: &str) -> Vec<CuratedKenshiTerm> {
    const CUR: &str = "curated:kenshi-currency";
    const RACE: &str = "curated:kenshi-race";
    const CREATURE: &str = "curated:kenshi-creature";
    const CORE: &str = "curated:kenshi-core";

    match canonical_target_lang(target_lang).as_str() {
        "zh-CN" => vec![
            curated_term("cats", "凯特币", CUR, &["猫", "猫咪", "小猫"]),
            curated_term_cs("Cat", "凯特币", CUR, &["猫", "猫咪", "小猫"]),
            curated_term("catans", "凯特币", CUR, &["猫", "猫咪"]),
            curated_term("Skeleton", "骨人", RACE, &["骷髅", "骨架", "骸骨"]),
            curated_term("Hiver", "蜂巢族", RACE, &["蜂箱", "蜂窝", "蜂巢人"]),
            curated_term("Beak Thing", "喙嘴兽", CREATURE, &["鸟嘴怪", "长喙怪", "长着鸟嘴的家伙"]),
            curated_term("Shek", "沙克", RACE, &["谢克"]),
            curated_term("Mongrel", "蒙格勒", CORE, &["杂种镇", "孟格尔"]),
            curated_term("Meitou", "铭刀", CORE, &["梅图"]),
            curated_term("Holy Nation", "圣国", CORE, &["神圣国"]),
            curated_term("High Paladin", "高阶圣骑士", CORE, &["大帕拉丁"]),
            curated_term("Paladin", "圣骑士", CORE, &["帕拉丁"]),
            curated_term("Tengu's Vault", "天狗的地牢", CORE, &["天狗宝库"]),
            curated_term("Tengu Vault", "天狗的地牢", CORE, &["天狗宝库"]),
            curated_term("Beep", "哔噗", CORE, &["哔"]),
            curated_term("Foodcube", "食物块", CORE, &["食物方块"]),
            curated_term("Okran", "奥克兰", CORE, &["奥克朗"]),
            curated_term("Narko", "纳尔科", CORE, &["纳科"]),
            curated_term("Tech Hunter", "科技猎人", CORE, &[]),
            curated_term("Fog Islands", "雾岛", CORE, &[]),
            curated_term("Black Desert", "黑沙漠", CORE, &[]),
            curated_term("Lord Phoenix", "凤凰领主", CORE, &[]),
            curated_term("Bonedog", "骨犬", CREATURE, &["骨狗"]),
            curated_term("Crab Raider", "螃蟹掠夺者", CORE, &[]),
            curated_term("Starving Bandit", "饥饿强盗", CORE, &[]),
            curated_term("Dust Bandit", "沙尘强盗", CORE, &[]),
            curated_term("The Hub", "枢纽城", CORE, &[]),
        ],
        "zh-TW" => vec![
            curated_term("cats", "凱特幣", CUR, &["貓", "貓咪", "小貓"]),
            curated_term_cs("Cat", "凱特幣", CUR, &["貓", "貓咪", "小貓"]),
            curated_term("catans", "凱特幣", CUR, &["貓", "貓咪"]),
            curated_term("Skeleton", "骨人", RACE, &["骷髏", "骨架", "骸骨"]),
            curated_term("Hiver", "蜂巢族", RACE, &["蜂箱", "蜂窩", "蜂巢人"]),
            curated_term("Beak Thing", "喙嘴獸", CREATURE, &["鳥嘴怪", "長喙怪"]),
            curated_term("Shek", "沙克", RACE, &["謝克"]),
            curated_term("Mongrel", "蒙格勒", CORE, &["雜種鎮", "孟格爾"]),
            curated_term("Meitou", "銘刀", CORE, &["梅圖"]),
            curated_term("Holy Nation", "聖國", CORE, &["神聖國"]),
            curated_term("High Paladin", "高階聖騎士", CORE, &["大帕拉丁"]),
            curated_term("Paladin", "聖騎士", CORE, &["帕拉丁"]),
            curated_term("United Cities", "聯合城", CORE, &[]),
            curated_term("Tengu's Vault", "天狗的地牢", CORE, &["天狗寶庫"]),
            curated_term("Tengu Vault", "天狗的地牢", CORE, &["天狗寶庫"]),
            curated_term("Beep", "嗶噗", CORE, &["嗶"]),
            curated_term("Foodcube", "食物塊", CORE, &["食物方塊"]),
            curated_term("Okran", "奧克蘭", CORE, &[]),
            curated_term("The Hub", "樞紐城", CORE, &[]),
            curated_term("Fog Islands", "霧島", CORE, &[]),
            curated_term("Black Desert", "黑沙漠", CORE, &[]),
            curated_term("Dust Bandit", "沙塵強盜", CORE, &[]),
        ],
        "ja" => vec![
            curated_term("cats", "キャット", CUR, &["猫", "ネコ", "ねこ"]),
            curated_term_cs("Cat", "キャット", CUR, &["猫", "ネコ", "ねこ"]),
            curated_term("Skeleton", "スケルトン", RACE, &["骸骨", "ガイコツ"]),
            curated_term("Beak Thing", "ビークシング", CREATURE, &["くちばし"]),
            curated_term("Shek", "シェク", RACE, &[]),
            curated_term("Hiver", "ハイブ", RACE, &["巣箱"]),
            curated_term("Mongrel", "モングレル", CORE, &["雑種"]),
            curated_term("Meitou", "メイトウ", CORE, &["銘刀"]),
            curated_term("Holy Nation", "ホーリーネーション", CORE, &[]),
            curated_term("High Paladin", "ハイパラディン", CORE, &[]),
            curated_term("United Cities", "都市連合", CORE, &[]),
            curated_term("Tengu's Vault", "テングの金庫", CORE, &[]),
            curated_term("Beep", "ビープ", CORE, &["ビープ音"]),
            curated_term("The Hub", "ハブ", CORE, &[]),
            curated_term("Fog Islands", "フォグアイランド", CORE, &[]),
            curated_term("Black Desert", "ブラックデザート", CORE, &[]),
            curated_term("Dust Bandit", "ダスト盗賊", CORE, &[]),
        ],
        "ko" => vec![
            curated_term("cats", "캣", CUR, &["고양이"]),
            curated_term_cs("Cat", "캣", CUR, &["고양이"]),
            curated_term("Skeleton", "스켈레톤", RACE, &["해골"]),
            curated_term("Beak Thing", "비크 씽", CREATURE, &["부리"]),
            curated_term("Shek", "셰크", RACE, &["쉑"]),
            curated_term("Hiver", "하이브", RACE, &["벌집"]),
            curated_term("Mongrel", "몽그렐", CORE, &["잡종"]),
            curated_term("Meitou", "메이토", CORE, &[]),
            curated_term("Holy Nation", "홀리 네이션", CORE, &[]),
            curated_term("United Cities", "연합 도시", CORE, &[]),
            curated_term("Beep", "비프", CORE, &["삐"]),
            curated_term("The Hub", "허브", CORE, &[]),
            curated_term("Fog Islands", "안개 섬", CORE, &[]),
            curated_term("Black Desert", "검은 사막", CORE, &[]),
        ],
        _ => Vec::new(),
    }
}

/// Extract authoritative bilingual sentence/dialogue/item TM pairs from Kenshi's
/// official `locale/<lang>/gamedata.po` and `locale/<lang>/LC_MESSAGES/main.po`.
/// Returns `(content_hash_hex, pairs)` for idempotent `POST /api/v1/tm/import`.
pub fn extract_official_kenshi_tm_for_lang(
    game_dir: &Path,
    target_lang: &str,
) -> Option<(String, Vec<(String, String)>)> {
    let locale_dir = official_kenshi_locale_dir(target_lang)?;
    let base = game_dir.join("locale").join(locale_dir);
    let candidates = [
        base.join("gamedata.po"),
        base.join("LC_MESSAGES").join("main.po"),
    ];
    let mut hasher = Sha256::new();
    hasher.update(canonical_target_lang(target_lang).as_bytes());
    hasher.update(b"\n");
    let mut seen: HashSet<String> = HashSet::new();
    let mut pairs: Vec<(String, String)> = Vec::new();
    let mut any_file = false;

    for path in &candidates {
        let Ok(content) = fs::read_to_string(path) else {
            continue;
        };
        any_file = true;
        hasher.update(
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .as_bytes(),
        );
        hasher.update(b"\0");
        hasher.update(content.as_bytes());
        hasher.update(b"\0");
        for (src, tgt) in parse_official_kenshi_po_tm_for_lang(&content, target_lang) {
            let key = src
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_ascii_lowercase();
            if seen.insert(key) {
                pairs.push((src, tgt));
            }
        }
    }

    if !any_file || pairs.is_empty() {
        return None;
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Some((hex, pairs))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommunityTmEntry {
    pub source: String,
    pub target: String,
    pub mod_name: String,
    pub quality: &'static str,
}

#[derive(Debug, Clone)]
pub struct CommunityDictionaryExtract {
    pub content_hash: String,
    pub tm_entries: Vec<CommunityTmEntry>,
    pub terms: Vec<(String, String, String)>,
    pub source_mod_count: usize,
}

fn looks_like_mt_mod_name(mod_id: &str, mod_name: &str) -> bool {
    let combined = format!(
        "{} {}",
        mod_id.to_ascii_lowercase(),
        mod_name.to_ascii_lowercase()
    );
    [
        "机翻",
        "机译",
        "ai汉化",
        "ai翻译",
        "gpt",
        "deepl",
        "auto_trans",
        "autotrans",
        "machine_trans",
    ]
    .iter()
    .any(|kw| combined.contains(kw))
}

/// Extract reusable translation memory (TM) pairs and entity glossary terms
/// by pairing earlier English `.mod` entries with later community-translated
/// `.mod` overrides in the active load order (skipping Unilang/AutoFix patches).
pub fn extract_community_mod_tm_and_terms(
    mods: &[KenshiModInput],
    target_lang: &str,
) -> Option<CommunityDictionaryExtract> {
    let target_lang = canonical_target_lang(target_lang);
    let active_patch_filename = patch_filename_for_lang(&target_lang);
    let mut english_originals: HashMap<(i32, String, KenshiField), String> = HashMap::new();
    // norm_source_lower -> CommunityTmEntry
    let mut tm_by_source: BTreeMap<String, CommunityTmEntry> = BTreeMap::new();
    let mut terms_by_source: BTreeMap<String, (String, String, String)> = BTreeMap::new();
    let mut contributing_mods: HashSet<String> = HashSet::new();

    for m in mods {
        if !m.enabled {
            continue;
        }
        let lower_id = m.id.to_ascii_lowercase();
        if lower_id == active_patch_filename.to_ascii_lowercase()
            || is_other_unilang_patch(&m.id, &active_patch_filename)
            || lower_id == "beep_autofix_patch.mod"
            || lower_id == "kenshifixer.mod"
        {
            continue;
        }
        let Ok(entries) = parse_kenshi_mod_strings(&m.path, &m.id, &m.name) else {
            continue;
        };
        if entries.is_empty() {
            continue;
        }
        // Same foreign-translation guard as analyze_load_order_for_lang:
        // Han characters are shared by Chinese and Japanese, so a Japanese
        // mod's kanji entries would otherwise pair as Chinese TM (and vice
        // versa a Chinese mod must not seed Japanese TM). Script alone
        // cannot tell the two apart; the corpus profile can.
        let profile = classify_mod_profile(&entries);
        if is_foreign_non_latin_patch(profile, &target_lang) {
            continue;
        }
        let is_mt_mod = looks_like_mt_mod_name(&m.id, &m.name);
        let quality: &'static str = if is_mt_mod { "translated" } else { "reviewed" };

        for e in entries {
            let text = e.text.trim();
            if text.is_empty() || text.len() > 2000 {
                continue;
            }
            let key = (e.item_type, e.string_id.clone(), e.field.clone());
            // Pure-kanji Japanese terms (e.g. `聖国`) carry no kana, so the
            // kana-only script test drops them; inside a Japanese-profile
            // mod they are Japanese, matching the coverage rule in
            // analyze_load_order_for_lang.
            let is_target = if target_lang == "ja" {
                contains_kana(text)
                    || (contains_cjk(text) && profile == ModScriptProfile::Japanese)
            } else {
                text_matches_target_script(text, &target_lang)
            };
            if !is_target {
                if text.chars().any(|c| c.is_ascii_alphabetic()) {
                    english_originals.entry(key).or_insert_with(|| text.to_string());
                }
                continue;
            }

            let Some(src_en) = english_originals.get(&key) else {
                continue;
            };
            if src_en.eq_ignore_ascii_case(text) {
                continue;
            }

            let norm_key = src_en
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_ascii_lowercase();
            let replace_existing = match tm_by_source.get(&norm_key) {
                None => true,
                Some(prev) => prev.quality != "reviewed" && quality == "reviewed",
            };
            if replace_existing {
                contributing_mods.insert(m.id.clone());
                tm_by_source.insert(
                    norm_key.clone(),
                    CommunityTmEntry {
                        source: src_en.clone(),
                        target: text.to_string(),
                        mod_name: m.name.clone(),
                        quality,
                    },
                );
            }

            if quality == "reviewed"
                && matches!(e.field, KenshiField::Name)
                && is_translatable_name_type(e.item_type)
                && !src_en.contains('\n')
                && !src_en.contains('\r')
                && (3..=40).contains(&src_en.chars().count())
                && !text.contains('\n')
                && text.chars().count() <= 40
            {
                terms_by_source.entry(norm_key).or_insert_with(|| {
                    (
                        src_en.clone(),
                        text.to_string(),
                        format!("Community mod: {}", m.name),
                    )
                });
            }
        }
    }

    if tm_by_source.is_empty() {
        return None;
    }

    let mut hasher = Sha256::new();
    hasher.update(target_lang.as_bytes());
    let mut tm_entries = Vec::with_capacity(tm_by_source.len());
    for (k, entry) in tm_by_source {
        hasher.update(k.as_bytes());
        hasher.update(b"\x1f");
        hasher.update(entry.target.as_bytes());
        hasher.update(b"\x1f");
        hasher.update(entry.quality.as_bytes());
        hasher.update(b"\n");
        tm_entries.push(entry);
    }
    let digest = hasher.finalize();
    let mut content_hash = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut content_hash, "{b:02x}");
    }

    let mut terms: Vec<(String, String, String)> = terms_by_source.into_values().collect();
    terms.truncate(1500);

    Some(CommunityDictionaryExtract {
        content_hash,
        tm_entries,
        terms,
        source_mod_count: contributing_mods.len(),
    })
}

pub fn parse_official_kenshi_po_tm_for_lang(
    content: &str,
    target_lang: &str,
) -> Vec<(String, String)> {
    let target_lang = canonical_target_lang(target_lang);
    let non_latin = uses_non_latin_script(&target_lang);
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Field {
        None,
        Id,
        Str,
    }

    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut cur_field = Field::None;
    let mut msgid = String::new();
    let mut msgstr = String::new();
    let mut fuzzy = false;

    let flush = |msgid: &mut String,
                 msgstr: &mut String,
                 fuzzy: &mut bool,
                 seen: &mut HashSet<String>,
                 out: &mut Vec<(String, String)>| {
        let src = msgid.trim();
        let tgt = msgstr.trim();
        let src_len = src.chars().count();
        let script_ok = if non_latin {
            if target_lang == "ja" {
                contains_kana(tgt) || contains_cjk(tgt)
            } else {
                text_matches_target_script(tgt, &target_lang)
            }
        } else {
            !tgt.eq_ignore_ascii_case(src)
        };
        if !*fuzzy
            && (3..=600).contains(&src_len)
            && !tgt.is_empty()
            && src != tgt
            && script_ok
            && src.chars().any(|c| c.is_ascii_alphabetic())
        {
            let key = src
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_ascii_lowercase();
            if seen.insert(key) {
                out.push((src.to_string(), tgt.to_string()));
            }
        }
        msgid.clear();
        msgstr.clear();
        *fuzzy = false;
    };

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            flush(&mut msgid, &mut msgstr, &mut fuzzy, &mut seen, &mut out);
            cur_field = Field::None;
            continue;
        }
        if line.starts_with('#') {
            if po_flag_line_is_fuzzy(line) {
                if !msgstr.is_empty() {
                    flush(&mut msgid, &mut msgstr, &mut fuzzy, &mut seen, &mut out);
                    cur_field = Field::None;
                }
                fuzzy = true;
            } else if line.starts_with("#~") && msgid.is_empty() {
                fuzzy = false;
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("msgid ") {
            if !msgid.is_empty() || !msgstr.is_empty() {
                flush(&mut msgid, &mut msgstr, &mut fuzzy, &mut seen, &mut out);
            }
            if let Some(s) = unescape_po_quoted(rest) {
                msgid.push_str(&s);
                cur_field = Field::Id;
            }
        } else if let Some(rest) = line.strip_prefix("msgstr ") {
            if let Some(s) = unescape_po_quoted(rest) {
                msgstr.push_str(&s);
                cur_field = Field::Str;
            }
        } else if line.starts_with("msgctxt ")
            || line.starts_with("msgid_plural ")
            || line.starts_with("msgstr[")
        {
            if line.starts_with("msgctxt ") && (!msgid.is_empty() || !msgstr.is_empty()) {
                flush(&mut msgid, &mut msgstr, &mut fuzzy, &mut seen, &mut out);
            }
            cur_field = Field::None;
        } else if line.starts_with('"') {
            if let Some(s) = unescape_po_quoted(line) {
                match cur_field {
                    Field::Id => msgid.push_str(&s),
                    Field::Str => msgstr.push_str(&s),
                    Field::None => {}
                }
            }
        }
    }
    flush(&mut msgid, &mut msgstr, &mut fuzzy, &mut seen, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "beep-kenshi-patch-{tag}-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_sample_mod(path: &Path, file_version: i32, weapon_name: &str, desc: &str) {
        let mut out = Vec::new();
        write_i32(&mut out, file_version);
        if file_version >= 17 {
            let mut hdr = Vec::new();
            write_i32(&mut hdr, 2); // mod version
            write_string(&mut hdr, "Author");
            write_string(&mut hdr, "Sample mod");
            write_string(&mut hdr, "gamedata.base");
            write_string(&mut hdr, "");
            write_i32(&mut hdr, 0); // v17 trailing header fields
            write_i32(&mut hdr, 0);
            hdr.push(0);
            write_i32(&mut out, hdr.len() as i32);
            out.extend_from_slice(&hdr);
        } else {
            write_i32(&mut out, 2);
            write_string(&mut out, "Author");
            write_string(&mut out, "Sample mod");
            write_string(&mut out, "gamedata.base");
            write_string(&mut out, "");
        }
        write_i32(&mut out, 10);
        write_i32(&mut out, 1);

        write_i32(&mut out, 0);
        write_i32(&mut out, 2); // WEAPON
        write_i32(&mut out, 77);
        write_string(&mut out, weapon_name);
        write_string(&mut out, "100-Sample.mod");
        write_i32(&mut out, 0);

        write_i32(&mut out, 1);
        write_string(&mut out, "is_heavy");
        out.push(1);
        write_i32(&mut out, 0); // floats
        write_i32(&mut out, 0); // ints
        write_i32(&mut out, 0); // vec3s
        write_i32(&mut out, 0); // quats
        write_i32(&mut out, 2);
        write_string(&mut out, "description");
        write_string(&mut out, desc);
        write_string(&mut out, "mesh_tag");
        write_string(&mut out, "data/weapons/katana.mesh");
        write_i32(&mut out, 0);
        write_i32(&mut out, 0);
        write_i32(&mut out, 0);

        fs::write(path, out).unwrap();
    }

    #[test]
    fn script_profile_is_a_corpus_share_not_an_absolute_count() {
        fn entries(parts: &[(&str, usize)]) -> Vec<KenshiStringEntry> {
            parts
                .iter()
                .flat_map(|(text, n)| {
                    (0..*n).map(move |_| KenshiStringEntry {
                        mod_id: "M.mod".into(),
                        mod_name: "M".into(),
                        item_type: 2,
                        id_number: 0,
                        string_id: "s".into(),
                        original_name: String::new(),
                        field: KenshiField::Name,
                        text: (*text).into(),
                    })
                })
                .collect()
        }
        // Noise forms: three foreign-script names in a large English mod
        // must not reclassify (and thereby skip) the whole mod.
        for foreign in ["カタナ", "검", "меч", "刀"] {
            assert_eq!(
                classify_mod_profile(&entries(&[("Desert Katana", 1000), (foreign, 3)])),
                ModScriptProfile::LatinOrOther,
                "noise form {foreign}"
            );
        }
        // Chinese-dominant corpus with a kana minority is Chinese.
        assert_eq!(
            classify_mod_profile(&entries(&[
                ("沙漠之刃", 800),
                ("カタナ", 150),
                ("Desert Katana", 50)
            ])),
            ModScriptProfile::Chinese
        );
        // Healthy forms keep their profiles.
        assert_eq!(
            classify_mod_profile(&entries(&[("聖国", 1), ("砂漠の砂で鍛えられた鋭い刀。", 1)])),
            ModScriptProfile::Japanese
        );
        assert_eq!(
            classify_mod_profile(&entries(&[("カタナ", 3), ("Desert Katana", 17)])),
            ModScriptProfile::Japanese
        );
        assert_eq!(
            classify_mod_profile(&entries(&[("沙漠之刃", 500), ("Desert Katana", 500)])),
            ModScriptProfile::Chinese
        );
        assert_eq!(
            classify_mod_profile(&entries(&[("검", 200), ("Desert Katana", 800)])),
            ModScriptProfile::Korean
        );
        assert_eq!(
            classify_mod_profile(&entries(&[("меч", 200), ("Desert Katana", 800)])),
            ModScriptProfile::Cyrillic
        );
        assert_eq!(classify_mod_profile(&[]), ModScriptProfile::LatinOrOther);
    }

    #[test]
    fn roundtrip_incremental_patch_preserves_utf8_byte_lengths() {
        let dir = temp_dir("roundtrip");
        let src = dir.join("Sample.mod");
        write_sample_mod(&src, 17, "Desert Katana", "A sharp desert blade.");

        let extracted = parse_kenshi_mod_strings(&src, "Sample.mod", "Sample").unwrap();
        assert_eq!(extracted.len(), 2);
        assert_eq!(extracted[0].unit_key(), "2:100-Sample.mod:name");
        assert_eq!(extracted[0].field_type_hint(), "weapon.name");
        assert_eq!(extracted[1].unit_key(), "2:100-Sample.mod:prop:description");
        assert_eq!(extracted[1].field_type_hint(), "weapon.description");

        let translated = vec![
            (extracted[0].clone(), "沙漠武士刀".to_string()),
            (extracted[1].clone(), "一把锋利的沙漠之刃。".to_string()),
        ];
        let overrides = build_override_records(&translated);
        let patch = dir.join(PATCH_FILENAME);
        write_kenshi_patch_mod(&patch, &["Sample.mod".into()], &overrides).unwrap();

        let reparsed = parse_kenshi_mod_strings(&patch, PATCH_FILENAME, "Unilang Patch").unwrap();
        assert_eq!(reparsed.len(), 2);
        assert_eq!(reparsed[0].text, "沙漠武士刀");
        assert_eq!(reparsed[1].text, "一把锋利的沙漠之刃。");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn later_chinese_mod_covers_earlier_mod_entries() {
        let dir = temp_dir("coverage");
        let base = dir.join("Base.mod");
        let cn = dir.join("Base_CN.mod");
        write_sample_mod(&base, 16, "Desert Katana", "A sharp desert blade.");
        write_sample_mod(&cn, 16, "沙漠武士刀", "一把锋利的沙漠之刃。");

        let analysis = analyze_load_order(
            &[
                KenshiModInput {
                    id: "Base.mod".into(),
                    name: "Base".into(),
                    path: base,
                    enabled: true,
                },
                KenshiModInput {
                    id: "Base_CN.mod".into(),
                    name: "Base CN".into(),
                    path: cn,
                    enabled: true,
                },
            ],
            &[],
        );
        assert_eq!(analysis.total_missing_units, 0);
        assert_eq!(analysis.mods[0].translated_units, 2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enabled_unilang_patch_at_bottom_covers_earlier_mod_entries() {
        let dir = temp_dir("unilang-patch-coverage");
        let base = dir.join("Base.mod");
        let patch = dir.join(PATCH_FILENAME);
        write_sample_mod(&base, 16, "Desert Katana", "A sharp desert blade.");
        write_kenshi_patch_mod(
            &patch,
            &["Base.mod".into()],
            &[KenshiOverrideRecord {
                item_type: 2,
                id_number: 77,
                string_id: "100-Sample.mod".into(),
                item_name: "沙漠武士刀".into(),
                renamed: true,
                string_props: vec![("description".into(), "一把锋利的沙漠之刃。".into())],
            }],
        )
        .unwrap();

        // Patch loaded AFTER Base.mod covers both entries.
        let after = analyze_load_order(
            &[
                KenshiModInput {
                    id: "Base.mod".into(),
                    name: "Base".into(),
                    path: base.clone(),
                    enabled: true,
                },
                KenshiModInput {
                    id: PATCH_FILENAME.into(),
                    name: PATCH_FOLDER.into(),
                    path: patch.clone(),
                    enabled: true,
                },
            ],
            &[],
        );
        assert_eq!(after.total_missing_units, 0);
        assert_eq!(after.covered_by_patch.len(), 2);
        assert_eq!(after.mods[0].translated_units, 2);

        // Patch loaded BEFORE Base.mod is overridden by Base.mod, so still missing.
        let before = analyze_load_order(
            &[
                KenshiModInput {
                    id: PATCH_FILENAME.into(),
                    name: PATCH_FOLDER.into(),
                    path: patch,
                    enabled: true,
                },
                KenshiModInput {
                    id: "Base.mod".into(),
                    name: "Base".into(),
                    path: base,
                    enabled: true,
                },
            ],
            &[],
        );
        assert_eq!(before.total_missing_units, 2);
        assert!(before.covered_by_patch.is_empty());

        // Non-CJK entries intentionally kept as-is inside Unilang_ZH_Patch.mod (e.g. "MK-II")
        // should still count as covered and not loop forever as missing.
        let code_mod = dir.join("Code.mod");
        let code_patch = dir.join("CodePatch.mod");
        write_sample_mod(&code_mod, 16, "MK-II", "Standard issue.");
        write_kenshi_patch_mod(
            &code_patch,
            &["Code.mod".into()],
            &[KenshiOverrideRecord {
                item_type: 2,
                id_number: 77,
                string_id: "100-Sample.mod".into(),
                item_name: "MK-II".into(),
                renamed: true,
                string_props: vec![("description".into(), "标准制式。".into())],
            }],
        )
        .unwrap();
        let kept_latin = analyze_load_order(
            &[
                KenshiModInput {
                    id: "Code.mod".into(),
                    name: "Code".into(),
                    path: code_mod,
                    enabled: true,
                },
                KenshiModInput {
                    id: PATCH_FILENAME.into(),
                    name: PATCH_FOLDER.into(),
                    path: code_patch,
                    enabled: true,
                },
            ],
            &[],
        );
        assert_eq!(kept_latin.total_missing_units, 0);
        assert_eq!(kept_latin.covered_by_patch.len(), 1);
        assert_eq!(kept_latin.kept_original_entries.len(), 1);
        assert_eq!(kept_latin.patch_kept_original_units, 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extract_official_kenshi_po_terms_keeps_entity_names_and_skips_descriptions() {
        let po = r#"
msgctxt "FACTION,The Holy Nation,"
msgid "The Holy Nation"
msgstr "圣国"

msgctxt "BUILDING,Ancient Citadel,Description"
msgid "A bad place"
msgstr "恶土"

msgctxt "WEAPON,Falling Sun,"
msgid "Falling Sun"
msgstr "落日"
"#;
        let terms = parse_official_kenshi_po_terms(po);
        assert_eq!(
            terms,
            vec![
                (
                    "The Holy Nation".to_string(),
                    "圣国".to_string(),
                    "official:FACTION".to_string()
                ),
                (
                    "Falling Sun".to_string(),
                    "落日".to_string(),
                    "official:WEAPON".to_string()
                ),
            ]
        );
    }

    #[test]
    fn multi_language_patch_names_and_latin_script_coverage() {
        assert_eq!(patch_filename_for_lang("zh-CN"), "Unilang_ZH_Patch.mod");
        assert_eq!(patch_filename_for_lang("ja"), "Unilang_JA_Patch.mod");
        assert_eq!(patch_filename_for_lang("ko"), "Unilang_KO_Patch.mod");
        assert_eq!(patch_filename_for_lang("es"), "Unilang_ES_Patch.mod");

        let dir = temp_dir("es-coverage");
        let base = dir.join("Base.mod");
        let es_patch = dir.join("Unilang_ES_Patch.mod");
        write_sample_mod(&base, 16, "MK-II", "A sharp desert blade.");
        write_kenshi_patch_mod(
            &es_patch,
            &["Base.mod".into()],
            &[KenshiOverrideRecord {
                item_type: 2,
                id_number: 77,
                string_id: "100-Sample.mod".into(),
                item_name: "MK-II".into(),
                renamed: true,
                string_props: vec![(
                    "description".into(),
                    "Una hoja afilada del desierto.".into(),
                )],
            }],
        )
        .unwrap();

        let analysis = analyze_load_order_for_lang(
            &[
                KenshiModInput {
                    id: "Base.mod".into(),
                    name: "Base".into(),
                    path: base,
                    enabled: true,
                },
                KenshiModInput {
                    id: "Unilang_ES_Patch.mod".into(),
                    name: "Unilang_ES_Patch".into(),
                    path: es_patch,
                    enabled: true,
                },
            ],
            &[],
            "es",
        );
        assert_eq!(analysis.total_missing_units, 0);
        assert_eq!(analysis.covered_by_patch.len(), 1);
        assert_eq!(analysis.kept_original_entries.len(), 1);
        assert_eq!(analysis.patch_kept_original_units, 1);

        // Description-only override (renamed=false -> flags=0x80000001) must NOT mark even a short Name as covered.
        let desc_only_dir = temp_dir("desc-only-short-name");
        let mug_base = desc_only_dir.join("Base.mod");
        let mug_patch = desc_only_dir.join(PATCH_FILENAME);
        write_sample_mod(&mug_base, 16, "Iron Mug", "A heavy iron mug.");
        write_kenshi_patch_mod(
            &mug_patch,
            &["Base.mod".into()],
            &[KenshiOverrideRecord {
                item_type: 2,
                id_number: 77,
                string_id: "100-Sample.mod".into(),
                item_name: "Iron Mug".into(),
                renamed: false,
                string_props: vec![("description".into(), "一只沉重的铁杯。".into())],
            }],
        )
        .unwrap();
        let mug_analysis = analyze_load_order(
            &[
                KenshiModInput {
                    id: "Base.mod".into(),
                    name: "Base".into(),
                    path: mug_base,
                    enabled: true,
                },
                KenshiModInput {
                    id: PATCH_FILENAME.into(),
                    name: PATCH_FOLDER.into(),
                    path: mug_patch,
                    enabled: true,
                },
            ],
            &[],
        );
        assert_eq!(mug_analysis.total_missing_units, 1);
        assert_eq!(mug_analysis.missing[0].field, KenshiField::Name);
        let _ = fs::remove_dir_all(&desc_only_dir);

        // Internal code identifiers and pure version strings are filtered out.
        assert!(!looks_like_translatable_text("armour_plate_01"));
        assert!(!looks_like_translatable_text("NPC_GUARD_02"));
        assert!(!looks_like_translatable_text("v1.2.3"));
        assert!(looks_like_translatable_text("Desert Katana"));
        assert!(looks_like_translatable_text("MK-II"));

        // Japanese scan ignores Unilang_ZH_Patch.mod and third-party Chinese mods,
        // while still respecting pure-Kanji terms inside genuine Japanese mods.
        let zh_patch = dir.join("Unilang_ZH_Patch.mod");
        let zh_third = dir.join("Base_CHS.mod");
        let ja_mod = dir.join("Base_JP.mod");
        let en_base = dir.join("EnBase.mod");
        write_sample_mod(&en_base, 16, "Desert Katana", "A sharp desert blade.");
        write_sample_mod(&zh_third, 16, "沙漠武士刀", "一把锋利的沙漠之刃。");
        write_sample_mod(&zh_patch, 16, "沙漠武士刀", "一把锋利的沙漠之刃。");
        write_sample_mod(&ja_mod, 16, "聖国", "砂漠の砂で鍛えられた鋭い刀。");

        let ja_with_zh_enabled = analyze_load_order_for_lang(
            &[
                KenshiModInput {
                    id: "EnBase.mod".into(),
                    name: "EnBase".into(),
                    path: en_base.clone(),
                    enabled: true,
                },
                KenshiModInput {
                    id: "Base_CHS.mod".into(),
                    name: "Base_CHS".into(),
                    path: zh_third,
                    enabled: true,
                },
                KenshiModInput {
                    id: "Unilang_ZH_Patch.mod".into(),
                    name: "Unilang_ZH_Patch".into(),
                    path: zh_patch,
                    enabled: true,
                },
            ],
            &[],
            "ja",
        );
        assert_eq!(ja_with_zh_enabled.total_missing_units, 2);
        assert_eq!(ja_with_zh_enabled.missing[0].text, "Desert Katana");

        let ja_native = analyze_load_order_for_lang(
            &[
                KenshiModInput {
                    id: "EnBase.mod".into(),
                    name: "EnBase".into(),
                    path: en_base,
                    enabled: true,
                },
                KenshiModInput {
                    id: "Base_JP.mod".into(),
                    name: "Base_JP".into(),
                    path: ja_mod,
                    enabled: true,
                },
            ],
            &[],
            "ja",
        );
        // Both pure-Kanji `聖国` and Kana description are recognized as Japanese!
        assert_eq!(ja_native.total_missing_units, 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn manifest_tracks_source_hash_invalidation_and_echoed_english_retry() {
        let dir = temp_dir("manifest-sot");
        let base = dir.join("Base.mod");
        let patch = dir.join(PATCH_FILENAME);
        write_sample_mod(
            &base,
            17,
            "Storage Shed: Empire Cuisine",
            "Stores imperial rations.",
        );

        let parsed = parse_kenshi_mod_strings(&base, "Base.mod", "Base").unwrap();
        assert_eq!(parsed.len(), 2);
        let name_entry = parsed
            .iter()
            .find(|e| e.field == KenshiField::Name)
            .unwrap()
            .clone();
        let desc_entry = parsed
            .iter()
            .find(|e| matches!(e.field, KenshiField::Prop(_)))
            .unwrap()
            .clone();

        // Simulate engine echoing long English Name verbatim while translating Description.
        let (recs, written) = write_kenshi_patch_bundle(
            &patch,
            "zh-CN",
            &[
                (name_entry.clone(), "Storage Shed: Empire Cuisine".into()),
                (desc_entry.clone(), "储存帝国口粮。".into()),
            ],
            &[],
        )
        .unwrap();
        assert_eq!(recs, 1);
        assert_eq!(written, 1); // Only Description was genuinely translated.

        let after_echo = analyze_load_order(
            &[
                KenshiModInput {
                    id: "Base.mod".into(),
                    name: "Base".into(),
                    path: base.clone(),
                    enabled: true,
                },
                KenshiModInput {
                    id: PATCH_FILENAME.into(),
                    name: PATCH_FOLDER.into(),
                    path: patch.clone(),
                    enabled: true,
                },
            ],
            &[],
        );
        // Echoed long English Name stays missing (retryable!), Description is covered.
        assert_eq!(after_echo.total_missing_units, 1);
        assert_eq!(after_echo.missing[0].field, KenshiField::Name);
        assert_eq!(after_echo.covered_by_patch.len(), 1);

        // Now translate both properly.
        write_kenshi_patch_bundle(
            &patch,
            "zh-CN",
            &[
                (name_entry, "储藏棚：帝国料理".into()),
                (desc_entry, "储存帝国口粮。".into()),
            ],
            &[],
        )
        .unwrap();

        let all_done = analyze_load_order(
            &[
                KenshiModInput {
                    id: "Base.mod".into(),
                    name: "Base".into(),
                    path: base.clone(),
                    enabled: true,
                },
                KenshiModInput {
                    id: PATCH_FILENAME.into(),
                    name: PATCH_FOLDER.into(),
                    path: patch.clone(),
                    enabled: true,
                },
            ],
            &[],
        );
        assert_eq!(all_done.total_missing_units, 0);

        // Upstream mod updates its Description text -> source_hash changes -> auto-marked missing!
        write_sample_mod(
            &base,
            17,
            "Storage Shed: Empire Cuisine",
            "Stores imperial rations and spices.",
        );
        let after_update = analyze_load_order(
            &[
                KenshiModInput {
                    id: "Base.mod".into(),
                    name: "Base".into(),
                    path: base,
                    enabled: true,
                },
                KenshiModInput {
                    id: PATCH_FILENAME.into(),
                    name: PATCH_FOLDER.into(),
                    path: patch,
                    enabled: true,
                },
            ],
            &[],
        );
        assert_eq!(after_update.total_missing_units, 1);
        assert!(matches!(
            after_update.missing[0].field,
            KenshiField::Prop(_)
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn curated_terms_include_forbidden_false_friends() {
        let zh = curated_kenshi_terms_for_lang("zh-CN");
        let cats = zh.iter().find(|t| t.source == "cats").expect("cats term");
        assert_eq!(cats.target, "凯特币");
        assert!(cats.forbidden.contains(&"猫咪"));
        assert!(cats.forbidden.contains(&"猫"));
        assert!(zh.iter().any(|t| t.source == "Cat" && t.case_sensitive));
        assert!(zh.iter().any(|t| t.source == "Holy Nation" && t.target == "圣国"));
        assert!(zh.iter().any(|t| t.source == "The Hub" && t.target == "枢纽城"));

        let zh_tw = curated_kenshi_terms_for_lang("zh-TW");
        assert!(zh_tw.iter().any(|t| t.source == "Cat" && t.case_sensitive));
        assert!(zh_tw.iter().any(|t| t.source == "United Cities"));

        let ja = curated_kenshi_terms_for_lang("ja");
        assert!(ja
            .iter()
            .any(|t| t.source == "cats" && t.forbidden.contains(&"猫")));
        assert!(ja.iter().any(|t| t.source == "Cat" && t.case_sensitive));
        assert!(ja.iter().any(|t| t.source == "Holy Nation"));

        let ko = curated_kenshi_terms_for_lang("ko");
        assert!(ko.iter().any(|t| t.source == "Cat" && t.case_sensitive));
        assert!(ko.iter().any(|t| t.source == "Holy Nation"));
    }

    #[test]
    fn item_type_labels_and_word_swaps_guard() {
        assert_eq!(item_type_label(18), Some("dialogue"));
        assert_eq!(item_type_label(19), Some("dialogue_line"));
        assert_eq!(item_type_label(62), Some("building_functionality"));
        assert_eq!(item_type_label(71), Some("single_diplomatic_assault"));
        assert_eq!(item_type_label(93), Some("faction_campaign"));
        assert!(!is_translatable_name_type(84));
    }

    #[test]
    fn parse_official_po_tm_extracts_dialogues_and_descriptions() {
        let sample = r#"
msgctxt "DIALOGUE_LINE,Mercenary,"
msgid "2000 'cats per day. 1 day minimum charge. No refunds."
msgstr "每天2000凯特币。最低1天起雇。概不退款。"

msgctxt "BUILDING,Skeleton Repair Bed,"
msgid "Skeleton Repair Bed"
msgstr "骨人修理床"

msgid "Untranslated line"
msgstr ""
"#;
        let pairs = parse_official_kenshi_po_tm_for_lang(sample, "zh-CN");
        assert_eq!(pairs.len(), 2);
        assert_eq!(
            pairs[0],
            (
                "2000 'cats per day. 1 day minimum charge. No refunds.".into(),
                "每天2000凯特币。最低1天起雇。概不退款。".into()
            )
        );
        assert_eq!(
            pairs[1],
            ("Skeleton Repair Bed".into(), "骨人修理床".into())
        );
    }

    #[test]
    fn official_po_terms_skip_fuzzy_entries() {
        // `#, fuzzy` marks an unvalidated guess: it must not seed the
        // authoritative glossary. Other flags and plain entries stay, the
        // flag must not leak into the next entry (including through an
        // obsolete `#~` entry), plural forms stay out, and adjacent entries
        // without a blank-line separator must not merge into one term.
        let po = r#"
#, fuzzy
msgctxt "FACTION,The Holy Nation,"
msgid "The Holy Nation"
msgstr "圣国"

#, c-format, fuzzy
msgctxt "WEAPON,Falling Sun,"
msgid "Falling Sun"
msgstr "落日"

#, c-format
msgctxt "WEAPON,Desert Katana,"
msgid "Desert Katana"
msgstr "沙漠刀"

msgctxt "RACE,Skeleton,"
msgid "Skeleton"
msgstr "骨人"

#, fuzzy
#~ msgctxt "TOWN,Blister Hill,"
#~ msgid "Blister Hill"
#~ msgstr "水泡山"

msgctxt "TOWN,Blister Hill,"
msgid "Blister Hill"
msgstr "水泡山"

msgctxt "ITEM,Repair Kit,"
msgid "Repair Kit"
msgid_plural "Repair Kits"
msgstr[0] "修理包"
msgstr[1] "修理包们"

msgctxt "ARMOUR,Samurai Armour,"
msgid "Samurai Armour"
msgstr "武士铠"
msgctxt "BUILDING,Ancient Citadel,"
msgid "Ancient Citadel"
msgstr "远古城堡"
"#;
        let terms = parse_official_kenshi_po_terms(po);
        assert_eq!(
            terms,
            vec![
                (
                    "Desert Katana".to_string(),
                    "沙漠刀".to_string(),
                    "official:WEAPON".to_string()
                ),
                (
                    "Skeleton".to_string(),
                    "骨人".to_string(),
                    "official:RACE".to_string()
                ),
                (
                    "Blister Hill".to_string(),
                    "水泡山".to_string(),
                    "official:TOWN".to_string()
                ),
                (
                    "Samurai Armour".to_string(),
                    "武士铠".to_string(),
                    "official:ARMOUR".to_string()
                ),
                (
                    "Ancient Citadel".to_string(),
                    "远古城堡".to_string(),
                    "official:BUILDING".to_string()
                ),
            ]
        );
    }

    #[test]
    fn official_po_tm_skips_fuzzy_entries() {
        let po = r#"
#, fuzzy
msgid "Skeleton Repair Bed"
msgstr "骨人修理床"

#, fuzzy, c-format
msgid "The Holy Nation"
msgstr "圣国"

#, c-format
msgid "Desert Katana"
msgstr "沙漠刀"

msgid "Falling Sun"
msgstr "落日"

#, fuzzy
#~ msgid "Blister Hill"
#~ msgstr "水泡山"

msgid "Blister Hill"
msgstr "水泡山"

msgid "Samurai Armour"
msgstr "武士铠"
msgid "Ancient Citadel"
msgstr "远古城堡"
"#;
        let pairs = parse_official_kenshi_po_tm_for_lang(po, "zh-CN");
        assert_eq!(
            pairs,
            vec![
                ("Desert Katana".to_string(), "沙漠刀".to_string()),
                ("Falling Sun".to_string(), "落日".to_string()),
                ("Blister Hill".to_string(), "水泡山".to_string()),
                ("Samurai Armour".to_string(), "武士铠".to_string()),
                ("Ancient Citadel".to_string(), "远古城堡".to_string()),
            ]
        );
    }

    #[test]
    fn community_tm_uses_script_profile_not_han_characters_alone() {
        let dir = temp_dir("community-tm-profile");
        let base = dir.join("Base.mod");
        let jp = dir.join("Base_JP.mod");
        let cn = dir.join("Base_CN.mod");
        write_sample_mod(&base, 16, "Desert Katana", "A sharp desert blade.");
        // Kanji-only name plus a kana description: a Japanese-profile mod.
        write_sample_mod(&jp, 16, "聖国", "砂漠の砂で鍛えられた鋭い刀。");
        write_sample_mod(&cn, 16, "沙漠武士刀", "一把锋利的沙漠之刃。");
        let input = |id: &str, path: &Path| KenshiModInput {
            id: id.into(),
            name: id.trim_end_matches(".mod").into(),
            path: path.to_path_buf(),
            enabled: true,
        };
        let base_in = input("Base.mod", &base);

        // A Japanese mod must not seed Chinese TM through shared Han
        // characters, and a Chinese mod must not seed Japanese TM.
        assert!(extract_community_mod_tm_and_terms(
            &[base_in.clone(), input("Base_JP.mod", &jp)],
            "zh-CN"
        )
        .is_none());
        assert!(extract_community_mod_tm_and_terms(
            &[base_in.clone(), input("Base_CN.mod", &cn)],
            "ja"
        )
        .is_none());

        // Healthy forms still pair, including the pure-kanji Japanese name.
        let ja = extract_community_mod_tm_and_terms(
            &[base_in.clone(), input("Base_JP.mod", &jp)],
            "ja",
        )
        .expect("Japanese community TM");
        assert_eq!(ja.tm_entries.len(), 2);
        assert!(ja
            .tm_entries
            .iter()
            .any(|e| e.source == "Desert Katana" && e.target == "聖国"));

        let zh = extract_community_mod_tm_and_terms(
            &[base_in, input("Base_CN.mod", &cn)],
            "zh-CN",
        )
        .expect("Chinese community TM");
        assert_eq!(zh.tm_entries.len(), 2);
        assert!(zh
            .tm_entries
            .iter()
            .any(|e| e.source == "Desert Katana" && e.target == "沙漠武士刀"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pure_dialogue_mod_ref_guard_filters_only_untouched_or_removed_refs() {
        // Pure reference to Dialogue.mod (external bit set, modified/renamed clear) -> skip
        assert!(is_pure_dialogue_mod_ref(19, "12345-Dialogue.mod", 0x8000_0000));
        assert!(is_pure_dialogue_mod_ref(19, "99-dialogue.mod", 0x8000_0000));
        // Removed Dialogue.mod line -> skip
        assert!(is_pure_dialogue_mod_ref(19, "12345-Dialogue.mod", 0x8000_0004));
        assert!(is_pure_dialogue_mod_ref(19, "12345-Dialogue.mod", i32::MAX as u32));
        // Modified / renamed Dialogue.mod line -> keep
        assert!(!is_pure_dialogue_mod_ref(19, "12345-Dialogue.mod", 0x8000_0001));
        assert!(!is_pure_dialogue_mod_ref(19, "12345-Dialogue.mod", 0x8000_0002));
        assert!(!is_pure_dialogue_mod_ref(19, "12345-Dialogue.mod", 0x8000_0003));
        // Added line (external bit clear) or non-Dialogue.mod line -> keep
        assert!(!is_pure_dialogue_mod_ref(19, "12345-Dialogue.mod", 0x0000_0000));
        assert!(!is_pure_dialogue_mod_ref(19, "12345-MyMod.mod", 0x8000_0000));
        // Non-DIALOGUE_LINE record referencing Dialogue.mod -> keep
        assert!(!is_pure_dialogue_mod_ref(18, "12345-Dialogue.mod", 0x8000_0000));
    }

    #[test]
    fn parse_mod_strings_skips_pure_dialogue_mod_ref_and_keeps_modified_and_added() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "beep-dialogue-ref-test-{}-{unique}.mod",
            std::process::id()
        ));

        let mut buf = Vec::new();
        write_i32(&mut buf, 16); // file_version
        write_i32(&mut buf, 1); // mod version
        write_string(&mut buf, "Author");
        write_string(&mut buf, "Desc");
        write_string(&mut buf, "");
        write_string(&mut buf, "");
        write_i32(&mut buf, 0); // lastID
        write_i32(&mut buf, 3); // item_count

        let items = [
            // 1. Pure Dialogue.mod ref -> skipped
            ("1-Dialogue.mod", 0x8000_0000u32 as i32, "Vanilla untouched line"),
            // 2. Modified Dialogue.mod ref -> kept
            ("2-Dialogue.mod", 0x8000_0001u32 as i32, "Vanilla modified line"),
            // 3. Mod-added line -> kept
            ("3-CustomMod.mod", 0x0000_0000u32 as i32, "Brand new mod line"),
        ];
        for (sid, flags, text) in items {
            write_i32(&mut buf, 0); // legacy_id
            write_i32(&mut buf, 19); // DIALOGUE_LINE
            write_i32(&mut buf, 1); // id_number
            write_string(&mut buf, ""); // item_name
            write_string(&mut buf, sid);
            write_i32(&mut buf, flags);
            write_i32(&mut buf, 0); // bools
            write_i32(&mut buf, 0); // floats
            write_i32(&mut buf, 0); // ints
            write_i32(&mut buf, 0); // vec3s
            write_i32(&mut buf, 0); // quats
            write_i32(&mut buf, 1); // strings
            write_string(&mut buf, "text0");
            write_string(&mut buf, text);
            write_i32(&mut buf, 0); // files
            write_i32(&mut buf, 0); // sections
            write_i32(&mut buf, 0); // instances
        }
        fs::write(&path, &buf).unwrap();

        let entries = parse_kenshi_mod_strings(&path, "custom.mod", "Custom").unwrap();
        let texts: Vec<&str> = entries.iter().map(|e| e.text.as_str()).collect();
        assert_eq!(texts, vec!["Vanilla modified line", "Brand new mod line"]);

        let _ = fs::remove_file(&path);
    }
}
