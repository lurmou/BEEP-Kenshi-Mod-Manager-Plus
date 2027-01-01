//! Extended Kenshi localization formats beyond `.mod` (FCS):
//! - GNU gettext `.pot` / `.po` -> pure-Rust `.mo` binary compiler (RE_Kenshi & mod plugins)
//! - MyGUI `.layout` XML (`Caption` / `ToolTip`) via `quick-xml`, merged by `mods.cfg` order
//! - `tips.txt` / `names*.txt`, merged by `mods.cfg` order
//!
//! All Red Team guardrails are enforced here:
//! - `.mo` Little-Endian magic `0x950412de`, strict unsigned-byte sorted keys, UTF-8 header,
//!   roundtrip binary verification, and printf/`{n}` placeholder multiset validation.
//! - Never overwrite author-supplied native `<target_locale>/*.mo` files; track Unilang-deployed
//!   `.mo` files with SHA-256 in `Unilang_<LANG>_Patch.assets.json` to detect Steam Workshop drift.
//! - `.layout` rewritten strictly via `quick-xml` (no regex) with `#{...}` / `#RRGGBB` token protection.

use crate::kenshi_patch::{canonical_target_lang, patch_folder_for_lang, KenshiModInput};
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, Writer};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};

const ASSETS_MANIFEST_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DeployedMoRecord {
    pub source_pot_path: String,
    pub source_pot_sha256: String,
    pub target_mo_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetsManifest {
    pub version: u32,
    pub target_lang: String,
    /// `target_mo_path (lowercase)` -> record of `.mo` deployed by Unilang.
    pub deployed_mo: BTreeMap<String, DeployedMoRecord>,
    /// `sha256(source_text)` -> translated text cache for `.pot`/`.layout`/`.txt`.
    pub translations: HashMap<String, String>,
}

impl AssetsManifest {
    fn new(target_lang: &str) -> Self {
        Self {
            version: ASSETS_MANIFEST_VERSION,
            target_lang: target_lang.to_string(),
            deployed_mo: BTreeMap::new(),
            translations: HashMap::new(),
        }
    }
}

pub fn assets_manifest_path(game_dir: &Path, target_lang: &str) -> PathBuf {
    let folder = patch_folder_for_lang(target_lang);
    game_dir
        .join("Mods")
        .join(&folder)
        .join(format!("{folder}.assets.json"))
}

pub fn load_assets_manifest(game_dir: &Path, target_lang: &str) -> AssetsManifest {
    let path = assets_manifest_path(game_dir, target_lang);
    if let Ok(bytes) = fs::read(&path) {
        if let Ok(m) = serde_json::from_slice::<AssetsManifest>(&bytes) {
            return m;
        }
    }
    AssetsManifest::new(target_lang)
}

pub fn save_assets_manifest(
    game_dir: &Path,
    target_lang: &str,
    manifest: &AssetsManifest,
) -> Result<(), String> {
    let path = assets_manifest_path(game_dir, target_lang);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建补丁目录失败：{e}"))?;
    }
    let data = serde_json::to_vec_pretty(manifest).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("assets.json.tmp");
    fs::write(&tmp, &data).map_err(|e| format!("写入资产清单失败：{e}"))?;
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp, &path).map_err(|e| format!("保存资产清单失败：{e}"))?;
    Ok(())
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    format!("{:x}", h.finalize())
}

pub fn gettext_locale_for_lang(target_lang: &str) -> &'static str {
    match canonical_target_lang(target_lang).as_str() {
        "zh-CN" => "zh_CN",
        "zh-TW" => "zh_TW",
        "ja" => "ja_JP",
        "ko" => "ko_KR",
        "es" => "es_ES",
        "fr" => "fr_FR",
        "de" => "de_DE",
        "pt-BR" => "pt_BR",
        "ru" => "ru_RU",
        "pl" => "pl_PL",
        "tr" => "tr_TR",
        "it" => "it_IT",
        "uk" => "uk_UA",
        _ => "zh_CN",
    }
}

fn plural_forms_for_lang(target_lang: &str) -> &'static str {
    match canonical_target_lang(target_lang).as_str() {
        "zh-CN" | "zh-TW" | "ja" | "ko" | "tr" => "nplurals=1; plural=0;",
        "fr" | "pt-BR" => "nplurals=2; plural=(n > 1);",
        "ru" | "uk" => "nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : n%10>=2 && n%10<=4 && (n%100<12 || n%100>14) ? 1 : 2);",
        "pl" => "nplurals=3; plural=(n==1 ? 0 : n%10>=2 && n%10<=4 && (n%100<12 || n%100>14) ? 1 : 2);",
        _ => "nplurals=2; plural=(n != 1);",
    }
}

// ---------------------------------------------------------------------------
// PO / POT Parser
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PoEntry {
    pub msgctxt: Option<String>,
    pub msgid: String,
    pub msgid_plural: Option<String>,
    pub msgstr: Vec<String>,
}

fn unescape_po_string(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('\\') => out.push('\\'),
                Some('"') => out.push('"'),
                Some('a') => out.push('\x07'),
                Some('b') => out.push('\x08'),
                Some('f') => out.push('\x0c'),
                Some('v') => out.push('\x0b'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Parse the string part of a PO field line: one or more C-syntax quoted
/// literals, concatenated. Adjacent literals may share a line
/// (`msgid "Hello " "world"`); taking everything between the first and
/// last quote instead kept the inner `" "` verbatim in the msgid, so the
/// entry never matched the game's source string. The whole remainder
/// must be literals and whitespace — trailing garbage or an unterminated
/// literal is malformed and yields None, never a partial string.
fn extract_quoted_po_literal(line: &str) -> Option<String> {
    let bytes = line.as_bytes();
    let mut i = 0usize;
    let mut out = String::new();
    let mut literals = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b' ' | b'\t' => i += 1,
            b'"' => {
                let start = i + 1;
                i = start;
                let mut closed = false;
                while i < bytes.len() {
                    match bytes[i] {
                        // An escaped character never closes the literal,
                        // and `\\` before a quote leaves it closing.
                        b'\\' => i += 2,
                        b'"' => {
                            closed = true;
                            break;
                        }
                        _ => i += 1,
                    }
                }
                if !closed || i > bytes.len() {
                    return None;
                }
                out.push_str(&unescape_po_string(&line[start..i]));
                literals += 1;
                i += 1;
            }
            _ => return None,
        }
    }
    if literals == 0 {
        None
    } else {
        Some(out)
    }
}

/// Strip a PO keyword only at a word boundary: `msgidx` and
/// `msgstrfoo` are not fields, and treating them as `msgid`/`msgstr`
/// attempts flushed the previous entry and left the continuation
/// pointer aimed at its last field. Whitespace or an immediately
/// following quote (`msgid"foo"`) is a boundary; an alphanumeric or
/// underscore continuation is a different word.
fn strip_po_keyword<'a>(line: &'a str, keyword: &str) -> Option<&'a str> {
    let rest = line.strip_prefix(keyword)?;
    match rest.chars().next() {
        Some(c) if c.is_ascii_alphanumeric() || c == '_' => None,
        _ => Some(rest),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PoField {
    Ctxt,
    Id,
    IdPlural,
    Str(usize),
}

/// Upper bound on accepted `msgstr[n]` plural indices. Real locales top
/// out at 6 forms (Arabic/Welsh); 32 leaves generous headroom while
/// keeping a hostile `.pot` (e.g. `msgstr[100000000]`) from forcing the
/// flush below to allocate a Vec sized by an untrusted index.
const MAX_PO_PLURAL_FORMS: usize = 32;

pub fn parse_po_entries(content: &str) -> Vec<PoEntry> {
    let mut entries = Vec::new();
    let mut msgctxt: Option<String> = None;
    let mut msgid: Option<String> = None;
    let mut msgid_plural: Option<String> = None;
    let mut msgstr: BTreeMap<usize, String> = BTreeMap::new();
    let mut active: Option<PoField> = None;

    let flush = |msgctxt: &mut Option<String>,
                 msgid: &mut Option<String>,
                 msgid_plural: &mut Option<String>,
                 msgstr: &mut BTreeMap<usize, String>,
                 entries: &mut Vec<PoEntry>| {
        if let Some(id) = msgid.take() {
            if !id.is_empty() {
                let max_idx = msgstr.keys().copied().max().unwrap_or(0);
                let mut vec_str = vec![String::new(); max_idx + 1];
                for (k, v) in msgstr.iter() {
                    if let Some(slot) = vec_str.get_mut(*k) {
                        *slot = v.clone();
                    }
                }
                entries.push(PoEntry {
                    msgctxt: msgctxt.take(),
                    msgid: id,
                    msgid_plural: msgid_plural.take(),
                    msgstr: vec_str,
                });
            } else {
                msgctxt.take();
                msgid_plural.take();
            }
        } else {
            msgctxt.take();
            msgid_plural.take();
        }
        msgstr.clear();
    };

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            flush(
                &mut msgctxt,
                &mut msgid,
                &mut msgid_plural,
                &mut msgstr,
                &mut entries,
            );
            active = None;
            continue;
        }
        if line.starts_with('#') {
            continue;
        }

        if let Some(rest) = strip_po_keyword(line, "msgctxt") {
            if msgctxt.is_some() || msgid.is_some() {
                flush(
                    &mut msgctxt,
                    &mut msgid,
                    &mut msgid_plural,
                    &mut msgstr,
                    &mut entries,
                );
            }
            match extract_quoted_po_literal(rest) {
                Some(lit) => {
                    msgctxt = Some(lit);
                    active = Some(PoField::Ctxt);
                }
                // A malformed field line must detach continuation lines
                // from the previous field instead of appending to it.
                None => active = None,
            }
        } else if let Some(rest) = strip_po_keyword(line, "msgid_plural") {
            match extract_quoted_po_literal(rest) {
                Some(lit) => {
                    msgid_plural = Some(lit);
                    active = Some(PoField::IdPlural);
                }
                None => active = None,
            }
        } else if let Some(rest) = strip_po_keyword(line, "msgid") {
            if msgid.is_some() {
                flush(
                    &mut msgctxt,
                    &mut msgid,
                    &mut msgid_plural,
                    &mut msgstr,
                    &mut entries,
                );
            }
            match extract_quoted_po_literal(rest) {
                Some(lit) => {
                    msgid = Some(lit);
                    active = Some(PoField::Id);
                }
                None => active = None,
            }
        } else if let Some(rest) = line.strip_prefix("msgstr[") {
            // An out-of-range or unparseable index is a malformed form:
            // drop it and detach continuation lines from the previous
            // form instead of letting them append to it.
            active = None;
            if let Some(close_idx) = rest.find(']') {
                if let Ok(idx) = rest[..close_idx].trim().parse::<usize>() {
                    if idx < MAX_PO_PLURAL_FORMS {
                        if let Some(lit) = extract_quoted_po_literal(&rest[close_idx + 1..]) {
                            msgstr.insert(idx, lit);
                            active = Some(PoField::Str(idx));
                        }
                    }
                }
            }
        } else if let Some(rest) = strip_po_keyword(line, "msgstr") {
            match extract_quoted_po_literal(rest) {
                Some(lit) => {
                    msgstr.insert(0, lit);
                    active = Some(PoField::Str(0));
                }
                None => active = None,
            }
        } else if let Some(lit) = extract_quoted_po_literal(line) {
            match active {
                Some(PoField::Ctxt) => {
                    msgctxt.get_or_insert_with(String::new).push_str(&lit);
                }
                Some(PoField::Id) => {
                    msgid.get_or_insert_with(String::new).push_str(&lit);
                }
                Some(PoField::IdPlural) => {
                    msgid_plural.get_or_insert_with(String::new).push_str(&lit);
                }
                Some(PoField::Str(idx)) => {
                    msgstr.entry(idx).or_default().push_str(&lit);
                }
                None => {}
            }
        } else {
            // An unrecognised or malformed line (unknown keyword,
            // unterminated literal, trailing garbage) ends the current
            // field: a following continuation must not append to the
            // field before it.
            active = None;
        }
    }

    flush(
        &mut msgctxt,
        &mut msgid,
        &mut msgid_plural,
        &mut msgstr,
        &mut entries,
    );
    entries
}

// ---------------------------------------------------------------------------
// Placeholder & Token Guardrails (Red Team)
// ---------------------------------------------------------------------------

pub fn extract_printf_and_brace_placeholders(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;

    while i < len {
        if bytes[i] == b'%' {
            let start = i;
            i += 1;
            if i < len && bytes[i] == b'%' {
                out.push("%%".to_string());
                i += 1;
                continue;
            }
            // Optional positional argument: [0-9]+\$
            let mut j = i;
            while j < len && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j > i && j < len && bytes[j] == b'$' {
                i = j + 1;
            }
            // Flags
            let mut has_space_flag = false;
            while i < len && matches!(bytes[i], b'-' | b'+' | b' ' | b'#' | b'0') {
                if bytes[i] == b' ' {
                    has_space_flag = true;
                }
                i += 1;
            }
            // Width
            if i < len && bytes[i] == b'*' {
                i += 1;
            } else {
                while i < len && bytes[i].is_ascii_digit() {
                    i += 1;
                }
            }
            // Precision
            if i < len && bytes[i] == b'.' {
                i += 1;
                if i < len && bytes[i] == b'*' {
                    i += 1;
                } else {
                    while i < len && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                }
            }
            // Length modifier
            if i + 1 < len && matches!(&bytes[i..i + 2], b"hh" | b"ll") {
                i += 2;
            } else if i < len && matches!(bytes[i], b'h' | b'l' | b'j' | b'z' | b't' | b'L') {
                i += 1;
            }
            // Conversion specifier
            if i < len
                && matches!(
                    bytes[i],
                    b'd' | b'i'
                        | b'o'
                        | b'u'
                        | b'x'
                        | b'X'
                        | b'e'
                        | b'E'
                        | b'f'
                        | b'F'
                        | b'g'
                        | b'G'
                        | b'a'
                        | b'A'
                        | b'c'
                        | b's'
                        | b'p'
                        | b'n'
                )
            {
                // Prose like "50% chance" / "50% of damage" is not a
                // placeholder: the space flag plus the first letter of the
                // following word only looks like "% c" / "% o". A real
                // space-flag conversion ("% d items", "% d" at end) is not
                // glued to more letters.
                if has_space_flag
                    && i + 1 < len
                    && bytes[i + 1].is_ascii_alphabetic()
                {
                    i = start + 1;
                    continue;
                }
                i += 1;
                if let Ok(tok) = std::str::from_utf8(&bytes[start..i]) {
                    out.push(tok.to_string());
                }
                continue;
            } else {
                i = start + 1;
                continue;
            }
        } else if bytes[i] == b'{' {
            let start = i;
            let mut j = i + 1;
            while j < len && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            if j > i + 1 && j < len && bytes[j] == b'}' {
                if let Ok(tok) = std::str::from_utf8(&bytes[start..=j]) {
                    out.push(tok.to_string());
                }
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }

    out.sort();
    out
}

pub fn placeholders_match(source: &str, translated: &str) -> bool {
    extract_printf_and_brace_placeholders(source)
        == extract_printf_and_brace_placeholders(translated)
}

fn extract_mygui_tokens(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    while i < len {
        if bytes[i] == b'#' {
            if i + 1 < len && bytes[i + 1] == b'{' {
                if let Some(rel_end) = text[i + 2..].find('}') {
                    let end = i + 2 + rel_end + 1;
                    tokens.push(text[i..end].to_string());
                    i = end;
                    continue;
                }
            } else if i + 7 <= len && bytes[i + 1..i + 7].iter().all(|b| b.is_ascii_hexdigit()) {
                if i + 9 <= len && bytes[i + 7..i + 9].iter().all(|b| b.is_ascii_hexdigit()) {
                    tokens.push(text[i..i + 9].to_string());
                    i += 9;
                    continue;
                }
                tokens.push(text[i..i + 7].to_string());
                i += 7;
                continue;
            }
        }
        i += 1;
    }
    tokens.sort();
    tokens
}

pub fn mygui_tokens_match(source: &str, translated: &str) -> bool {
    extract_mygui_tokens(source) == extract_mygui_tokens(translated)
}

// ---------------------------------------------------------------------------
// Pure-Rust GNU Gettext `.mo` Binary Compiler & Roundtrip Verifier
// ---------------------------------------------------------------------------

/// GNU gettext / Boost.Locale `pj_winberger_hash` over a single key slice
/// (for plural entries, GNU gettext hashes only `msgid` before the NUL byte).
fn pjw_hash(bytes: &[u8]) -> u32 {
    let mut h: u32 = 0;
    for &b in bytes {
        h = (h << 4).wrapping_add(b as u32);
        let g = h & 0xF000_0000;
        if g != 0 {
            h ^= g >> 24;
            h ^= g;
        }
    }
    h
}

fn is_prime(n: u32) -> bool {
    if n < 2 {
        return false;
    }
    if n == 2 || n == 3 {
        return true;
    }
    if n.is_multiple_of(2) || n.is_multiple_of(3) {
        return false;
    }
    let mut i = 5u32;
    while (i as u64) * (i as u64) <= n as u64 {
        if n.is_multiple_of(i) || n.is_multiple_of(i + 2) {
            return false;
        }
        i += 6;
    }
    true
}

fn next_prime(min: u32) -> u32 {
    let mut cand = min.max(3) | 1;
    while !is_prime(cand) {
        cand += 2;
    }
    cand
}

fn mo_hash_table_size(bytes: &[u8]) -> u32 {
    if bytes.len() < 28 {
        return 0;
    }
    let magic = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    if magic == 0x9504_12de {
        u32::from_le_bytes([bytes[20], bytes[21], bytes[22], bytes[23]])
    } else if magic == 0xde12_0495 {
        u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]])
    } else {
        0
    }
}

pub fn compile_mo_bytes(entries: &[PoEntry], target_lang: &str) -> Result<Vec<u8>, String> {
    let mut kv: BTreeMap<Vec<u8>, Vec<u8>> = BTreeMap::new();

    let header = format!(
        "Project-Id-Version: Unilang\nLanguage: {}\nMIME-Version: 1.0\nContent-Type: text/plain; charset=UTF-8\nContent-Transfer-Encoding: 8bit\nPlural-Forms: {}\n",
        gettext_locale_for_lang(target_lang),
        plural_forms_for_lang(target_lang)
    );
    kv.insert(Vec::new(), header.into_bytes());

    for e in entries {
        if e.msgid.is_empty() {
            continue;
        }
        let mut key = Vec::new();
        if let Some(ctx) = &e.msgctxt {
            key.extend_from_slice(ctx.as_bytes());
            key.push(0x04);
        }
        key.extend_from_slice(e.msgid.as_bytes());
        if let Some(pl) = &e.msgid_plural {
            key.push(0x00);
            key.extend_from_slice(pl.as_bytes());
        }

        let val = if e.msgid_plural.is_some() {
            let mut joined = Vec::new();
            let forms = if e.msgstr.is_empty() {
                vec![e.msgid.clone()]
            } else {
                e.msgstr.clone()
            };
            for (idx, s) in forms.iter().enumerate() {
                if idx > 0 {
                    joined.push(0x00);
                }
                let safe = if s.trim().is_empty() {
                    &e.msgid
                } else {
                    s.as_str()
                };
                joined.extend_from_slice(safe.as_bytes());
            }
            joined
        } else {
            let s = e.msgstr.first().map(|s| s.as_str()).unwrap_or("");
            if s.trim().is_empty() {
                e.msgid.as_bytes().to_vec()
            } else {
                s.as_bytes().to_vec()
            }
        };

        kv.insert(key, val);
    }

    let nstrings = kv.len() as u32;
    let orig_tab_offset: u32 = 28;
    let trans_tab_offset: u32 = orig_tab_offset + nstrings * 8;
    let hash_tab_size: u32 = next_prime(((nstrings * 4) / 3).max(3));
    let hash_tab_offset: u32 = trans_tab_offset + nstrings * 8;
    let data_start: u32 = hash_tab_offset + hash_tab_size * 4;

    let mut orig_tab = Vec::with_capacity((nstrings as usize) * 8);
    let mut trans_tab = Vec::with_capacity((nstrings as usize) * 8);
    let mut hash_tab = vec![0u32; hash_tab_size as usize];
    let mut orig_data = Vec::new();
    let mut trans_data = Vec::new();

    for (idx, k) in kv.keys().enumerate() {
        let off = data_start + (orig_data.len() as u32);
        orig_tab.extend_from_slice(&(k.len() as u32).to_le_bytes());
        orig_tab.extend_from_slice(&off.to_le_bytes());
        orig_data.extend_from_slice(k);
        orig_data.push(0);

        // GNU gettext / Boost.Locale hashes the NUL-terminated key prefix.
        let hash_slice = k.split(|&b| b == 0).next().unwrap_or(k.as_slice());
        let hval = pjw_hash(hash_slice);
        let mut slot = (hval % hash_tab_size) as usize;
        let incr = (1 + (hval % (hash_tab_size - 2))) as usize;
        while hash_tab[slot] != 0 {
            slot = (slot + incr) % (hash_tab_size as usize);
        }
        hash_tab[slot] = (idx as u32) + 1;
    }

    let trans_data_start = data_start + (orig_data.len() as u32);
    for v in kv.values() {
        let off = trans_data_start + (trans_data.len() as u32);
        trans_tab.extend_from_slice(&(v.len() as u32).to_le_bytes());
        trans_tab.extend_from_slice(&off.to_le_bytes());
        trans_data.extend_from_slice(v);
        trans_data.push(0);
    }

    let mut out = Vec::with_capacity(
        28 + orig_tab.len()
            + trans_tab.len()
            + hash_tab.len() * 4
            + orig_data.len()
            + trans_data.len(),
    );
    out.extend_from_slice(&0x9504_12de_u32.to_le_bytes()); // magic
    out.extend_from_slice(&0u32.to_le_bytes()); // revision
    out.extend_from_slice(&nstrings.to_le_bytes());
    out.extend_from_slice(&orig_tab_offset.to_le_bytes());
    out.extend_from_slice(&trans_tab_offset.to_le_bytes());
    out.extend_from_slice(&hash_tab_size.to_le_bytes());
    out.extend_from_slice(&hash_tab_offset.to_le_bytes());
    out.extend_from_slice(&orig_tab);
    out.extend_from_slice(&trans_tab);
    for entry in &hash_tab {
        out.extend_from_slice(&entry.to_le_bytes());
    }
    out.extend_from_slice(&orig_data);
    out.extend_from_slice(&trans_data);

    verify_mo_bytes(&out, &kv)?;
    Ok(out)
}

pub fn verify_mo_bytes(bytes: &[u8], expected: &BTreeMap<Vec<u8>, Vec<u8>>) -> Result<(), String> {
    if bytes.len() < 28 {
        return Err("生成的 .mo 文件过小".into());
    }
    let read_u32 = |off: usize| -> u32 {
        u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
    };
    if read_u32(0) != 0x9504_12de {
        return Err(".mo magic 校验失败".into());
    }
    if read_u32(4) != 0 {
        return Err(".mo revision 校验失败".into());
    }
    let nstrings = read_u32(8) as usize;
    if nstrings != expected.len() {
        return Err(format!(
            ".mo 条目数量不匹配：预期 {}，实际 {}",
            expected.len(),
            nstrings
        ));
    }
    let orig_tab = read_u32(12) as usize;
    let trans_tab = read_u32(16) as usize;
    let hash_tab_size = read_u32(20) as usize;
    let hash_tab_offset = read_u32(24) as usize;
    if hash_tab_size < 3 || hash_tab_offset + hash_tab_size * 4 > bytes.len() {
        return Err(".mo 哈希表范围无效".into());
    }

    let mut parsed_keys: Vec<Vec<u8>> = Vec::with_capacity(nstrings);
    let mut parsed_vals: Vec<Vec<u8>> = Vec::with_capacity(nstrings);

    for i in 0..nstrings {
        let o_len = read_u32(orig_tab + i * 8) as usize;
        let o_off = read_u32(orig_tab + i * 8 + 4) as usize;
        let t_len = read_u32(trans_tab + i * 8) as usize;
        let t_off = read_u32(trans_tab + i * 8 + 4) as usize;

        if o_off + o_len >= bytes.len() || bytes[o_off + o_len] != 0 {
            return Err(format!(".mo 原文偏移越界或缺少 NUL 终止符（索引 {i}）"));
        }
        if t_off + t_len >= bytes.len() || bytes[t_off + t_len] != 0 {
            return Err(format!(".mo 译文偏移越界或缺少 NUL 终止符（索引 {i}）"));
        }
        let k = bytes[o_off..o_off + o_len].to_vec();
        if let Some(prev) = parsed_keys.last() {
            if prev >= &k {
                return Err(".mo 键未按无符号字节严格升序排列".into());
            }
        }
        parsed_keys.push(k);
        parsed_vals.push(bytes[t_off..t_off + t_len].to_vec());
    }

    for (k, v) in expected {
        match parsed_keys.binary_search(k) {
            Ok(idx) => {
                if &parsed_vals[idx] != v {
                    return Err(".mo 往返校验译文不一致".into());
                }
            }
            Err(_) => return Err(".mo 往返校验缺失键".into()),
        }

        // Verify Boost.Locale's exact PJW hash lookup also finds this entry.
        let hash_slice = k.split(|&b| b == 0).next().unwrap_or(k.as_slice());
        let hval = pjw_hash(hash_slice) as usize;
        let mut slot = hval % hash_tab_size;
        let incr = 1 + (hval % (hash_tab_size - 2));
        let start_slot = slot;
        loop {
            let entry = read_u32(hash_tab_offset + slot * 4) as usize;
            if entry == 0 {
                return Err(".mo 哈希表查找未命中".into());
            }
            if entry <= nstrings && parsed_keys[entry - 1] == *k {
                if &parsed_vals[entry - 1] != v {
                    return Err(".mo 哈希表译文不一致".into());
                }
                break;
            }
            slot = (slot + incr) % hash_tab_size;
            if slot == start_slot {
                return Err(".mo 哈希表探测循环未命中".into());
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// MyGUI `.layout` XML Extraction & Rewriting (`quick-xml`)
// ---------------------------------------------------------------------------

fn is_translatable_ui_text(s: &str) -> bool {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return false;
    }
    // Strip #{...} and #RRGGBB tokens to check if there is actual prose/label left.
    let mut stripped = trimmed.to_string();
    for tok in extract_mygui_tokens(trimmed) {
        stripped = stripped.replace(&tok, " ");
    }
    stripped.chars().any(|c| c.is_ascii_alphabetic())
}

pub fn extract_layout_strings(xml_bytes: &[u8]) -> Result<Vec<String>, String> {
    let mut reader = Reader::from_reader(xml_bytes);
    reader.config_mut().trim_text(false);
    let mut out = Vec::new();
    let mut buf = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if e.name().as_ref().eq_ignore_ascii_case("Property") {
                    let mut key_match = false;
                    let mut val_opt: Option<String> = None;
                    for attr in e.attributes().flatten() {
                        let k = attr.key.as_ref();
                        if k.eq_ignore_ascii_case("key") {
                            if let Ok(v) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            {
                                if v.eq_ignore_ascii_case("Caption")
                                    || v.eq_ignore_ascii_case("ToolTip")
                                {
                                    key_match = true;
                                }
                            }
                        } else if k.eq_ignore_ascii_case("value") {
                            if let Ok(v) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            {
                                val_opt = Some(v.into_owned());
                            }
                        }
                    }
                    if key_match {
                        if let Some(val) = val_opt {
                            if is_translatable_ui_text(&val) {
                                out.push(val);
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("XML 解析失败：{e}")),
            _ => {}
        }
        buf.clear();
    }
    Ok(out)
}

pub fn rewrite_layout_xml(
    xml_bytes: &[u8],
    translations: &HashMap<String, String>,
) -> Result<(Vec<u8>, usize), String> {
    let mut reader = Reader::from_reader(xml_bytes);
    reader.config_mut().trim_text(false);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mut replaced = 0usize;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(Event::Start(ref e)) => {
                if e.name().as_ref().eq_ignore_ascii_case("Property") {
                    let (elem, did) = rewrite_property_tag(e, translations);
                    if did {
                        replaced += 1;
                    }
                    writer
                        .write_event(Event::Start(elem))
                        .map_err(|err| err.to_string())?;
                } else {
                    writer
                        .write_event(Event::Start(e.clone()))
                        .map_err(|err| err.to_string())?;
                }
            }
            Ok(Event::Empty(ref e)) => {
                if e.name().as_ref().eq_ignore_ascii_case("Property") {
                    let (elem, did) = rewrite_property_tag(e, translations);
                    if did {
                        replaced += 1;
                    }
                    writer
                        .write_event(Event::Empty(elem))
                        .map_err(|err| err.to_string())?;
                } else {
                    writer
                        .write_event(Event::Empty(e.clone()))
                        .map_err(|err| err.to_string())?;
                }
            }
            Ok(ev) => {
                writer
                    .write_event(ev.into_owned())
                    .map_err(|err| err.to_string())?;
            }
            Err(e) => return Err(format!("XML 重写失败：{e}")),
        }
        buf.clear();
    }

    Ok((writer.into_inner().into_inner(), replaced))
}

fn rewrite_property_tag<'a>(
    e: &BytesStart<'a>,
    translations: &HashMap<String, String>,
) -> (BytesStart<'static>, bool) {
    let mut key_match = false;
    let mut orig_val: Option<String> = None;
    let mut attrs: Vec<(String, String)> = Vec::new();

    for attr in e.attributes().flatten() {
        let k = attr.key.as_ref().to_string();
        let v = attr
            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| attr.value.into_owned());
        if k.eq_ignore_ascii_case("key")
            && (v.eq_ignore_ascii_case("Caption") || v.eq_ignore_ascii_case("ToolTip"))
        {
            key_match = true;
        } else if k.eq_ignore_ascii_case("value") {
            orig_val = Some(v.clone());
        }
        attrs.push((k, v));
    }

    let mut replaced = false;
    let mut out_elem = BytesStart::new(e.name().as_ref().to_string());
    let new_val_opt = if key_match {
        orig_val.as_deref().and_then(|src| {
            let norm = normalize_asset_text(src);
            translations.get(&norm).and_then(|tr| {
                if !tr.trim().is_empty() && mygui_tokens_match(src, tr) {
                    Some(tr.clone())
                } else {
                    None
                }
            })
        })
    } else {
        None
    };

    for (k, v) in attrs {
        if k.eq_ignore_ascii_case("value") {
            if let Some(ref nv) = new_val_opt {
                out_elem.push_attribute((k.as_str(), nv.as_str()));
                replaced = true;
                continue;
            }
        }
        out_elem.push_attribute((k.as_str(), v.as_str()));
    }

    (out_elem.into_owned(), replaced)
}

// ---------------------------------------------------------------------------
// Scanning & Deployment Across RE_Kenshi + Enabled Mods
// ---------------------------------------------------------------------------

pub fn normalize_asset_text(text: &str) -> String {
    text.trim().replace("\r\n", "\n")
}

#[derive(Debug, Clone)]
pub struct MoTarget {
    #[allow(dead_code)]
    pub label: String,
    pub source_pot_path: PathBuf,
    pub source_pot_sha256: String,
    pub target_mo_path: PathBuf,
    pub entries: Vec<PoEntry>,
    pub needs_deploy: bool,
}

#[derive(Debug, Clone)]
pub struct LayoutTarget {
    pub rel_path: String,
    pub source_path: PathBuf,
    pub strings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct TxtTarget {
    pub rel_path: String,
    pub source_path: PathBuf,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct AssetUnit {
    pub key: String,
    pub source: String,
    pub context: String,
}

#[derive(Debug, Default)]
pub struct AssetScanResult {
    pub mo_targets: Vec<MoTarget>,
    pub layout_targets: Vec<LayoutTarget>,
    pub txt_targets: Vec<TxtTarget>,
    pub missing_units: Vec<AssetUnit>,
    pub missing_chars: usize,
    pub covered_units: usize,
    pub skipped_native_mo: usize,
    pub cached_translations: HashMap<String, String>,
}

fn collect_files_recursive(root: &Path, max_depth: usize, out: &mut Vec<PathBuf>) {
    if max_depth == 0 || !root.is_dir() {
        return;
    }
    let Ok(rd) = fs::read_dir(root) else {
        return;
    };
    for ent in rd.flatten() {
        let p = ent.path();
        if p.is_dir() {
            collect_files_recursive(&p, max_depth - 1, out);
        } else if p.is_file() {
            out.push(p);
        }
    }
}

fn find_locale_pot_files(locale_dir: &Path, target_locale: &str) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let Ok(rd) = fs::read_dir(locale_dir) else {
        return found;
    };
    let mut candidates: Vec<(i32, i32, PathBuf)> = Vec::new();
    for ent in rd.flatten() {
        let p = ent.path();
        if !p.is_dir() {
            continue;
        }
        let lang_dir = ent.file_name().to_string_lossy().into_owned();
        if lang_dir.eq_ignore_ascii_case(target_locale) {
            continue;
        }
        let prio = if lang_dir.eq_ignore_ascii_case("en_GB") {
            0
        } else if lang_dir.eq_ignore_ascii_case("en_US") || lang_dir.eq_ignore_ascii_case("en") {
            1
        } else {
            2
        };
        // Prefer LC_MESSAGES/ over direct locale/<lang>/*.{po,pot} when both define the same domain.
        let search_dirs = [(p.join("LC_MESSAGES"), 0i32), (p.clone(), 1i32)];
        for (dir, layout_prio) in search_dirs {
            if !dir.is_dir() {
                continue;
            }
            if let Ok(files) = fs::read_dir(&dir) {
                for f in files.flatten() {
                    let fp = f.path();
                    if !fp.is_file() {
                        continue;
                    }
                    if let Some(ext) = fp.extension().and_then(|e| e.to_str()) {
                        if ext.eq_ignore_ascii_case("pot") || ext.eq_ignore_ascii_case("po") {
                            candidates.push((prio, layout_prio, fp));
                        }
                    }
                }
            }
        }
    }
    candidates.sort_by_key(|(prio, layout_prio, _)| (*prio, *layout_prio));
    let mut seen_domains: HashSet<String> = HashSet::new();
    for (_, _, fp) in candidates {
        let domain = fp
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !domain.is_empty() && seen_domains.insert(domain) {
            found.push(fp);
        }
    }
    found
}

pub fn scan_extended_assets(
    game_dir: &Path,
    inputs: &[KenshiModInput],
    excludes: &[String],
    target_lang: &str,
) -> AssetScanResult {
    let mut result = AssetScanResult::default();
    if game_dir.as_os_str().is_empty() || !game_dir.is_dir() {
        return result;
    }

    let target_locale = gettext_locale_for_lang(target_lang);
    let manifest = load_assets_manifest(game_dir, target_lang);
    result.cached_translations = manifest.translations.clone();

    let exclude_set: HashSet<String> = excludes.iter().map(|s| s.to_ascii_lowercase()).collect();

    // 1. Scan RE_Kenshi/locale & Mod/locale for .pot/.po
    let mut locale_roots: Vec<(String, PathBuf)> = Vec::new();
    let re_kenshi_locale = game_dir.join("RE_Kenshi").join("locale");
    if re_kenshi_locale.is_dir() {
        locale_roots.push(("RE_Kenshi".to_string(), re_kenshi_locale));
    }

    let mut layout_winners: BTreeMap<String, PathBuf> = BTreeMap::new();
    let mut txt_winners: BTreeMap<String, PathBuf> = BTreeMap::new();

    for m in inputs {
        if !m.enabled {
            continue;
        }
        let lower_id = m.id.to_ascii_lowercase();
        if lower_id.starts_with("unilang_") && lower_id.ends_with("_patch.mod") {
            continue;
        }
        if exclude_set.contains(&lower_id) {
            continue;
        }
        let Some(mod_dir) = m.path.parent() else {
            continue;
        };
        if !mod_dir.is_dir() {
            continue;
        }

        let mod_locale = mod_dir.join("locale");
        if mod_locale.is_dir() {
            locale_roots.push((m.name.clone(), mod_locale));
        }

        let mut all_files = Vec::new();
        collect_files_recursive(mod_dir, 4, &mut all_files);
        for fp in all_files {
            let Ok(rel) = fp.strip_prefix(mod_dir) else {
                continue;
            };
            let rel_norm = rel.to_string_lossy().replace('\\', "/");
            let fname_lower = fp
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();

            if fname_lower.ends_with(".layout") {
                layout_winners.insert(rel_norm.to_ascii_lowercase(), fp);
            } else if fname_lower == "tips.txt"
                || (fname_lower.starts_with("names") && fname_lower.ends_with(".txt"))
            {
                txt_winners.insert(rel_norm.to_ascii_lowercase(), fp);
            }
        }
    }

    for (label, locale_dir) in locale_roots {
        for pot_path in find_locale_pot_files(&locale_dir, target_locale) {
            let Some(stem) = pot_path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let target_mo_path = locale_dir
                .join(target_locale)
                .join("LC_MESSAGES")
                .join(format!("{stem}.mo"));
            let mo_key = target_mo_path.to_string_lossy().to_ascii_lowercase();

            // Red Team guardrail: never overwrite an author-provided native .mo!
            if target_mo_path.exists() && !manifest.deployed_mo.contains_key(&mo_key) {
                result.skipped_native_mo += 1;
                continue;
            }

            let Ok(pot_bytes) = fs::read(&pot_path) else {
                continue;
            };
            let pot_sha = sha256_hex(&pot_bytes);
            let pot_text = String::from_utf8_lossy(&pot_bytes);
            let entries = parse_po_entries(&pot_text);
            if entries.is_empty() {
                continue;
            }

            let needs_deploy = match manifest.deployed_mo.get(&mo_key) {
                None => true,
                Some(rec) => {
                    if rec.source_pot_sha256 != pot_sha || !target_mo_path.exists() {
                        true
                    } else if let Ok(mo_bytes) = fs::read(&target_mo_path) {
                        sha256_hex(&mo_bytes) != rec.target_mo_sha256
                            || mo_hash_table_size(&mo_bytes) == 0
                    } else {
                        true
                    }
                }
            };

            result.mo_targets.push(MoTarget {
                label: format!("{label}/{stem}.mo"),
                source_pot_path: pot_path,
                source_pot_sha256: pot_sha,
                target_mo_path,
                entries,
                needs_deploy,
            });
        }
    }

    // 2. Scan winning .layout files
    for (rel_lower, fp) in layout_winners {
        let Ok(bytes) = fs::read(&fp) else {
            continue;
        };
        let Ok(strings) = extract_layout_strings(&bytes) else {
            continue;
        };
        if !strings.is_empty() {
            // Preserve original relative casing where possible
            let rel_orig = fp
                .file_name()
                .map(|_| rel_lower.clone())
                .unwrap_or(rel_lower);
            result.layout_targets.push(LayoutTarget {
                rel_path: rel_orig,
                source_path: fp,
                strings,
            });
        }
    }

    // 3. Scan winning tips.txt / names*.txt
    for (rel_lower, fp) in txt_winners {
        let Ok(bytes) = fs::read(&fp) else {
            continue;
        };
        let text = String::from_utf8_lossy(&bytes);
        let lines: Vec<String> = text
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| {
                !l.is_empty()
                    && !l.starts_with("//")
                    && !l.starts_with('#')
                    && l.chars().any(|c| c.is_ascii_alphabetic())
            })
            .collect();
        if !lines.is_empty() {
            result.txt_targets.push(TxtTarget {
                rel_path: rel_lower,
                source_path: fp,
                lines,
            });
        }
    }

    // Collect missing vs covered units across all extended assets
    let mut seen_missing_norm: HashSet<String> = HashSet::new();
    let mut push_text = |src: &str, ctx: &str| {
        let norm = normalize_asset_text(src);
        if norm.is_empty() {
            return;
        }
        let h = sha256_hex(norm.as_bytes());
        if manifest.translations.contains_key(&h) {
            result.covered_units += 1;
        } else if seen_missing_norm.insert(norm.clone()) {
            result.missing_chars += src.chars().count();
            result.missing_units.push(AssetUnit {
                key: format!("asset:{h}"),
                source: src.to_string(),
                context: ctx.to_string(),
            });
        }
    };

    for mo in &result.mo_targets {
        for e in &mo.entries {
            push_text(&e.msgid, "ui.gettext");
            if let Some(pl) = &e.msgid_plural {
                push_text(pl, "ui.gettext_plural");
            }
        }
    }
    for lay in &result.layout_targets {
        for s in &lay.strings {
            push_text(s, "ui.mygui_layout");
        }
    }
    for txt in &result.txt_targets {
        for l in &txt.lines {
            push_text(l, "ui.text_list");
        }
    }

    result
}

#[derive(Debug, Default)]
pub struct AssetDeployStats {
    pub mo_written: usize,
    pub layout_written: usize,
    pub txt_written: usize,
}

pub fn deploy_extended_assets(
    game_dir: &Path,
    target_lang: &str,
    scan: &AssetScanResult,
    new_translations_by_norm: &HashMap<String, String>,
) -> Result<AssetDeployStats, String> {
    let mut stats = AssetDeployStats::default();
    if scan.mo_targets.is_empty() && scan.layout_targets.is_empty() && scan.txt_targets.is_empty() {
        return Ok(stats);
    }

    let mut manifest = load_assets_manifest(game_dir, target_lang);
    let mut lookup_by_norm: HashMap<String, String> = HashMap::new();

    // Seed from existing manifest cache
    let register_all =
        |src: &str, manifest: &mut AssetsManifest, lookup: &mut HashMap<String, String>| {
            let norm = normalize_asset_text(src);
            let h = sha256_hex(norm.as_bytes());
            if let Some(tr) = new_translations_by_norm.get(&norm) {
                if !tr.trim().is_empty() {
                    manifest.translations.insert(h, tr.clone());
                    lookup.insert(norm, tr.clone());
                    return;
                }
            }
            if let Some(cached) = manifest.translations.get(&h) {
                lookup.insert(norm, cached.clone());
            }
        };

    for mo in &scan.mo_targets {
        for e in &mo.entries {
            register_all(&e.msgid, &mut manifest, &mut lookup_by_norm);
            if let Some(pl) = &e.msgid_plural {
                register_all(pl, &mut manifest, &mut lookup_by_norm);
            }
        }
    }
    for lay in &scan.layout_targets {
        for s in &lay.strings {
            register_all(s, &mut manifest, &mut lookup_by_norm);
        }
    }
    for txt in &scan.txt_targets {
        for l in &txt.lines {
            register_all(l, &mut manifest, &mut lookup_by_norm);
        }
    }

    // 1. Compile & deploy .mo files
    for mo in &scan.mo_targets {
        let mut compiled_entries = Vec::with_capacity(mo.entries.len());
        let mut any_new = false;
        for e in &mo.entries {
            let norm_id = normalize_asset_text(&e.msgid);
            let mut msgstr = Vec::new();
            let tr_id = lookup_by_norm
                .get(&norm_id)
                .filter(|t| placeholders_match(&e.msgid, t))
                .cloned()
                .unwrap_or_else(|| e.msgid.clone());
            if new_translations_by_norm.contains_key(&norm_id) {
                any_new = true;
            }
            msgstr.push(tr_id);

            if let Some(pl) = &e.msgid_plural {
                let norm_pl = normalize_asset_text(pl);
                let tr_pl = lookup_by_norm
                    .get(&norm_pl)
                    .filter(|t| placeholders_match(pl, t))
                    .cloned()
                    .unwrap_or_else(|| pl.clone());
                if new_translations_by_norm.contains_key(&norm_pl) {
                    any_new = true;
                }
                msgstr.push(tr_pl);
            }

            compiled_entries.push(PoEntry {
                msgctxt: e.msgctxt.clone(),
                msgid: e.msgid.clone(),
                msgid_plural: e.msgid_plural.clone(),
                msgstr,
            });
        }

        if !mo.needs_deploy && !any_new {
            continue;
        }

        let mo_bytes = compile_mo_bytes(&compiled_entries, target_lang)?;
        let mo_sha = sha256_hex(&mo_bytes);
        if let Some(parent) = mo.target_mo_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建 locale 目录失败：{e}"))?;
        }
        let tmp = mo.target_mo_path.with_extension("mo.tmp");
        fs::write(&tmp, &mo_bytes).map_err(|e| format!("写入 .mo 失败：{e}"))?;
        if mo.target_mo_path.exists() {
            let _ = fs::remove_file(&mo.target_mo_path);
        }
        fs::rename(&tmp, &mo.target_mo_path).map_err(|e| format!("替换 .mo 失败：{e}"))?;

        let mo_key = mo.target_mo_path.to_string_lossy().to_ascii_lowercase();
        manifest.deployed_mo.insert(
            mo_key,
            DeployedMoRecord {
                source_pot_path: mo.source_pot_path.to_string_lossy().into_owned(),
                source_pot_sha256: mo.source_pot_sha256.clone(),
                target_mo_sha256: mo_sha,
            },
        );
        stats.mo_written += 1;
    }

    // 2. Patch .layout files into Mods/Unilang_<LANG>_Patch/<rel_path>
    let patch_dir = game_dir
        .join("Mods")
        .join(patch_folder_for_lang(target_lang));

    for lay in &scan.layout_targets {
        let Ok(bytes) = fs::read(&lay.source_path) else {
            continue;
        };
        let Ok((rewritten, count)) = rewrite_layout_xml(&bytes, &lookup_by_norm) else {
            continue;
        };
        if count == 0 {
            continue;
        }
        let dest = patch_dir.join(&lay.rel_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建 layout 目录失败：{e}"))?;
        }
        fs::write(&dest, rewritten).map_err(|e| format!("写入 .layout 失败：{e}"))?;
        stats.layout_written += 1;
    }

    // 3. Patch tips.txt / names*.txt into Mods/Unilang_<LANG>_Patch/<rel_path>
    for txt in &scan.txt_targets {
        let Ok(bytes) = fs::read(&txt.source_path) else {
            continue;
        };
        let orig_text = String::from_utf8_lossy(&bytes);
        let mut out_lines = Vec::new();
        let mut changed = 0usize;
        for line in orig_text.lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() && !trimmed.starts_with("//") && !trimmed.starts_with('#') {
                let norm = normalize_asset_text(trimmed);
                if let Some(tr) = lookup_by_norm.get(&norm) {
                    if !tr.trim().is_empty() {
                        out_lines.push(tr.clone());
                        changed += 1;
                        continue;
                    }
                }
            }
            out_lines.push(line.to_string());
        }
        if changed == 0 {
            continue;
        }
        let dest = patch_dir.join(&txt.rel_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建 txt 目录失败：{e}"))?;
        }
        fs::write(&dest, out_lines.join("\r\n")).map_err(|e| format!("写入 txt 失败：{e}"))?;
        stats.txt_written += 1;
    }

    save_assets_manifest(game_dir, target_lang, &manifest)?;
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mo_compile_and_roundtrip_verify_with_msgctxt_and_plurals() {
        let entries = vec![
            PoEntry {
                msgctxt: None,
                msgid: "Search mods...".into(),
                msgid_plural: None,
                msgstr: vec!["搜索模组...".into()],
            },
            PoEntry {
                msgctxt: Some("HUD".into()),
                msgid: "%d item".into(),
                msgid_plural: Some("%d items".into()),
                msgstr: vec!["%d 个物品".into()],
            },
        ];
        let bytes = compile_mo_bytes(&entries, "zh-CN").expect("mo compile");
        assert_eq!(&bytes[0..4], &0x9504_12de_u32.to_le_bytes());
        assert!(mo_hash_table_size(&bytes) >= 3);
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("Language: zh_CN\n"));
        assert!(text.contains("MIME-Version: 1.0\n"));
    }

    #[test]
    fn parse_po_entries_rejects_huge_plural_index() {
        // A tiny hostile .pot must not size the msgstr Vec: the huge
        // form is dropped, valid forms and their continuations survive,
        // and the dropped form's continuation does not leak into them.
        let entries = parse_po_entries(
            "msgid \"%d item\"\nmsgid_plural \"%d items\"\n\
             msgstr[0] \"one\"\nmsgstr[100000000] \"boom\"\n\"leak\"\n\
             msgstr[1] \"many\"\n\" more\"\n",
        );
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].msgstr, vec!["one".to_string(), "many more".to_string()]);

        // Only a huge form: falls back to the single empty form, no
        // giant allocation and no max_idx + 1 overflow.
        let entries = parse_po_entries(
            "msgid \"x\"\nmsgid_plural \"xs\"\nmsgstr[18446744073709551615] \"boom\"\n",
        );
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].msgstr, vec![String::new()]);

        // Healthy sparse forms within range keep their slots.
        let entries = parse_po_entries(
            "msgid \"x\"\nmsgid_plural \"xs\"\nmsgstr[2] \"few\"\nmsgstr[5] \"other\"\n",
        );
        assert_eq!(
            entries[0].msgstr,
            vec![
                String::new(),
                String::new(),
                "few".to_string(),
                String::new(),
                String::new(),
                "other".to_string()
            ]
        );
    }

    #[test]
    fn parse_po_entries_concatenates_adjacent_literals_and_detaches_malformed_fields() {
        // Adjacent literals on one line concatenate (C string syntax);
        // the inner quotes must not survive into the msgid/msgstr.
        let entries = parse_po_entries(
            "msgid \"Hello \" \"world\"\nmsgstr \"你好\" \"世界\"\n",
        );
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].msgid, "Hello world");
        assert_eq!(entries[0].msgstr, vec!["你好世界".to_string()]);

        // Escaped quotes inside a literal, and a backslash-escaped
        // backslash right before the closing quote.
        let entries = parse_po_entries(
            "msgid \"Say \\\"hi\\\\\"\nmsgstr \"说\\\"嗨\\\\\"\n",
        );
        assert_eq!(entries[0].msgid, "Say \"hi\\");
        assert_eq!(entries[0].msgstr, vec!["说\"嗨\\".to_string()]);

        // A malformed msgstr line detaches the continuation from msgid:
        // it must not be appended to the source string.
        let entries = parse_po_entries("msgid \"Save\"\nmsgstr broken\n\"保存\"\n");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].msgid, "Save");
        assert_eq!(entries[0].msgstr, vec![String::new()]);

        // An unterminated msgstr literal behaves the same.
        let entries = parse_po_entries("msgid \"Save\"\nmsgstr \"保存\n\"续\"\n");
        assert_eq!(entries[0].msgid, "Save");
        assert_eq!(entries[0].msgstr, vec![String::new()]);

        // A malformed msgid line must not let its continuation leak
        // into the next entry's msgstr.
        let entries = parse_po_entries(
            "msgid \"A\"\nmsgstr \"甲\"\nmsgid broken\n\"leak\"\nmsgid \"B\"\n",
        );
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[1].msgid, "B");
        assert_eq!(entries[1].msgstr, vec![String::new()]);

        // Keyword look-alikes are not fields and do not flush or
        // capture the following continuation.
        let entries = parse_po_entries("msgid \"A\"\nmsgstrfoo \"x\"\n\"leak\"\n");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].msgid, "A");
        assert_eq!(entries[0].msgstr, vec![String::new()]);

        // Healthy forms are unchanged: context, empty first literal
        // with multi-line continuation, plurals, obsolete entries.
        let entries = parse_po_entries(
            "msgctxt \"HUD\"\nmsgid \"\"\n\"Hello \"\n\"world\"\n             msgstr \"你好世界\"\n\n             msgid \"%d item\"\nmsgid_plural \"%d items\"\n             msgstr[0] \"one\"\nmsgstr[1] \"many\"\n\n             #~ msgid \"Old\"\n#~ msgstr \"旧\"\n",
        );
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].msgctxt.as_deref(), Some("HUD"));
        assert_eq!(entries[0].msgid, "Hello world");
        assert_eq!(entries[0].msgstr, vec!["你好世界".to_string()]);
        assert_eq!(entries[1].msgid_plural.as_deref(), Some("%d items"));
        assert_eq!(
            entries[1].msgstr,
            vec!["one".to_string(), "many".to_string()]
        );
    }

    #[test]
    fn scan_extended_assets_upgrades_hashless_deployed_mo() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "beep-assets-hash-upgrade-{}-{unique}",
            std::process::id()
        ));
        let pot = dir
            .join("RE_Kenshi")
            .join("locale")
            .join("en_GB")
            .join("LC_MESSAGES")
            .join("re_kenshi.pot");
        let mo = dir
            .join("RE_Kenshi")
            .join("locale")
            .join("zh_CN")
            .join("LC_MESSAGES")
            .join("re_kenshi.mo");
        fs::create_dir_all(pot.parent().unwrap()).unwrap();
        fs::create_dir_all(mo.parent().unwrap()).unwrap();

        let pot_bytes = b"msgid \"RE_Kenshi settings\"\nmsgstr \"\"\n";
        fs::write(&pot, pot_bytes).unwrap();
        // Minimal valid-looking LE .mo header with hash_size = 0 (legacy compiler).
        let mut hashless = vec![0u8; 28];
        hashless[0..4].copy_from_slice(&0x9504_12de_u32.to_le_bytes());
        fs::write(&mo, &hashless).unwrap();

        let mut manifest = AssetsManifest::new("zh-CN");
        let mo_key = mo.to_string_lossy().to_ascii_lowercase();
        manifest.deployed_mo.insert(
            mo_key,
            DeployedMoRecord {
                source_pot_path: pot.to_string_lossy().into_owned(),
                source_pot_sha256: sha256_hex(pot_bytes),
                target_mo_sha256: sha256_hex(&hashless),
            },
        );
        save_assets_manifest(&dir, "zh-CN", &manifest).unwrap();

        let scan = scan_extended_assets(&dir, &[], &[], "zh-CN");
        assert_eq!(scan.mo_targets.len(), 1);
        assert!(
            scan.mo_targets[0].needs_deploy,
            "hashless .mo must be flagged for PJW hash upgrade"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn placeholder_guard_rejects_mismatched_printf() {
        assert!(placeholders_match(
            "Found %d items in %s",
            "在 %s 中找到 %d 项"
        ));
        // Note: order differs but multiset differs? Wait: %d + %s vs %s + %d have the same multiset!
        assert!(placeholders_match("Found %d items", "找到 %d 项"));
        assert!(!placeholders_match("Found %d items", "找到 %s 项"));
        assert!(!placeholders_match("Hello {0}", "你好"));
    }

    #[test]
    fn placeholder_guard_ignores_literal_percent_in_prose() {
        // Space flag + word-initial conversion letter is prose, not "% c".
        assert!(placeholders_match("50% chance to hit", "50% 命中率"));
        assert!(placeholders_match("50% of damage", "50% 的伤害"));
        assert!(placeholders_match("10% increase", "提高 10%"));
        assert!(placeholders_match("25% success rate", "25% 成功率"));
        assert!(placeholders_match("5% experience bonus", "5% 经验加成"));
        assert!(placeholders_match("50%  damage dealt", "50% 伤害"));
        // Healthy space-flag conversions stay placeholders.
        assert!(placeholders_match("Found % d items", "找到 % d 项"));
        assert!(placeholders_match("Value: % d", "值：% d"));
        assert!(placeholders_match("% 5d items", "% 5d 项"));
        assert!(!placeholders_match("Found % d items", "找到项"));
        // Other forms unchanged.
        assert!(placeholders_match("%5.1f%% done", "完成 %5.1f%%"));
        assert!(placeholders_match("%1$s %2$d", "%2$d %1$s"));
        assert!(placeholders_match("50%!", "50%！"));
    }

    #[test]
    fn layout_xml_rewrites_caption_with_proper_escaping_and_token_protection() {
        let xml = br##"<?xml version="1.0" encoding="UTF-8"?>
<MyGUI type="Layout">
    <Widget type="Button" skin="Button" name="OkBtn">
        <Property key="Caption" value="Save &amp; Exit"/>
        <Property key="ToolTip" value="#FF0000Warning: #{Cancel}"/>
    </Widget>
</MyGUI>"##;
        let strings = extract_layout_strings(xml).expect("extract");
        assert_eq!(strings, vec!["Save & Exit", "#FF0000Warning: #{Cancel}"]);

        let mut tr = HashMap::new();
        tr.insert("Save & Exit".into(), "保存 & 退出".into());
        // Missing #{Cancel} token -> must be rejected by mygui_tokens_match!
        tr.insert(
            "#FF0000Warning: #{Cancel}".into(),
            "#FF0000警告：取消".into(),
        );

        let (out, count) = rewrite_layout_xml(xml, &tr).expect("rewrite");
        assert_eq!(count, 1);
        let out_str = String::from_utf8(out).unwrap();
        assert!(out_str.contains("保存 &amp; 退出"));
        assert!(out_str.contains("#FF0000Warning: #{Cancel}"));
    }

    #[test]
    fn find_locale_pot_files_supports_direct_lang_dir_and_prefers_lc_messages() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let locale_dir = std::env::temp_dir().join(format!(
            "beep-locale-direct-po-{}-{unique}",
            std::process::id()
        ));
        let en_dir = locale_dir.join("en_GB");
        let lc_dir = en_dir.join("LC_MESSAGES");
        let target_dir = locale_dir.join("zh_CN");
        fs::create_dir_all(&lc_dir).unwrap();
        fs::create_dir_all(&target_dir).unwrap();

        let direct_only = en_dir.join("gamedata.po");
        let direct_shadowed = en_dir.join("shared.po");
        let lc_preferred = lc_dir.join("shared.pot");
        let target_po = target_dir.join("ignored.po");

        fs::write(&direct_only, b"msgid \"a\"\nmsgstr \"\"\n").unwrap();
        fs::write(&direct_shadowed, b"msgid \"direct\"\nmsgstr \"\"\n").unwrap();
        fs::write(&lc_preferred, b"msgid \"lc\"\nmsgstr \"\"\n").unwrap();
        fs::write(&target_po, b"msgid \"target\"\nmsgstr \"\"\n").unwrap();

        let found = find_locale_pot_files(&locale_dir, "zh_CN");
        assert_eq!(found.len(), 2);
        assert!(found.contains(&direct_only));
        assert!(found.contains(&lc_preferred));
        assert!(!found.contains(&direct_shadowed));
        assert!(!found.contains(&target_po));

        let _ = fs::remove_dir_all(&locale_dir);
    }
}
