//! Crash & Log Doctor — diagnoses Kenshi crashes by correlating:
//! 1. Latest `crashDump*.zip` (Windows Minidump `MDMP`: exception code, x64 stack
//!    return-address scan, and loaded non-system DLL → mod attribution).
//! 2. `kenshi.log` (fatal `OGRE EXCEPTION(...)` errors near the end of the log).
//! 3. `RE_Kenshi_log.txt` (duplicate plugin DLL conflicts, shader-patcher activity
//!    near crash time, and plugin-to-mod mapping).
//! 4. `kenshi_info.log` (aggregated non-fatal engine noise so players aren't
//!    misled by routine warnings).

use flate2::read::DeflateDecoder;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_DMP_BYTES: u64 = 64 * 1024 * 1024;
const STACK_SCAN_BYTES: usize = 8192;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModLookupInput {
    pub filename: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub file_path: String,
    #[serde(default)]
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashFinding {
    /// `"fatal"` | `"warning"` | `"info"`
    pub severity: String,
    pub category: String,
    pub title: String,
    pub detail: String,
    pub matched_mod_filename: Option<String>,
    pub matched_mod_name: Option<String>,
    pub dll_name: Option<String>,
    pub dll_path: Option<String>,
    pub source_log: String,
    pub stack_frames: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashDiagnosisReport {
    pub has_crash_data: bool,
    pub dump_file: Option<String>,
    pub dump_modified_ms: Option<u64>,
    pub exception_code: Option<String>,
    pub exception_module: Option<String>,
    pub ogre_exception: Option<String>,
    pub findings: Vec<CrashFinding>,
    pub kenshi_log_tail: Vec<String>,
    pub re_kenshi_log_tail: Vec<String>,
}

#[derive(Debug, Clone)]
struct LoadedModule {
    base: u64,
    end: u64,
    basename: String,
    full_path: String,
}

#[derive(Debug, Clone)]
struct MinidumpSummary {
    exception_code: u32,
    exception_module: Option<String>,
    stack_hits: Vec<(String, String, u64)>, // (basename, full_path, offset)
}

fn norm_path(p: &str) -> String {
    p.replace('\\', "/").to_ascii_lowercase()
}

/// Canonical workshop id: digits without leading zeros. An all-zero id is
/// not a real workshop item (the UGC path likewise only accepts positive
/// ids), so it yields `None` instead of matching another all-zero string.
fn canonical_workshop_id(digits: &str) -> Option<String> {
    let trimmed = digits.trim_start_matches('0');
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn extract_workshop_id(p: &str) -> Option<String> {
    let n = norm_path(p);
    // The marker must start at a path-segment boundary: a folder named
    // `myworkshop` contains the substring but is not Steam's workshop tree.
    // A non-numeric segment after the marker does not end the search; a
    // later real marker (or an `id=` parameter) can still carry the id.
    let marker = "workshop/content/233860/";
    let mut search_from = 0;
    while let Some(rel) = n[search_from..].find(marker) {
        let idx = search_from + rel;
        if idx == 0 || n.as_bytes()[idx - 1] == b'/' {
            let rest = &n[idx + marker.len()..];
            let id = rest.split('/').next().unwrap_or("");
            if !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()) {
                if let Some(canonical) = canonical_workshop_id(id) {
                    return Some(canonical);
                }
            }
        }
        search_from = idx + marker.len();
    }
    // Only a real query parameter counts: a bare `id=` substring also
    // matches inside `valid=`, `grid=` and similar names, in URL
    // parameters and in folder names alike, inventing an id that then
    // attributes a DLL to an unrelated mod.
    for param in ["?id=", "&id="] {
        let mut from = 0;
        while let Some(rel) = n[from..].find(param) {
            let rest = &n[from + rel + param.len()..];
            let id: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Some(canonical) = canonical_workshop_id(&id) {
                return Some(canonical);
            }
            from += rel + param.len();
        }
    }
    None
}

fn match_dll_to_mod<'a>(dll_path: &str, mods: &'a [ModLookupInput]) -> Option<&'a ModLookupInput> {
    let dll_norm = norm_path(dll_path);

    // The folder the DLL actually loaded from is stronger evidence than a
    // shared workshop id: a local copy and the Steam copy of one item both
    // carry the same id (in the URL / path), and checking the id first
    // attributed the Steam copy's DLL to whichever copy came first in the
    // list. Among folder matches the longest prefix wins, so a mod nested
    // inside another mod's folder beats its parent. A prefix with fewer
    // than two segments (`c:/`, `/`) is a root, not a mod folder, and
    // would match every DLL under it.
    let mut best: Option<(&ModLookupInput, usize)> = None;
    for m in mods {
        if m.file_path.is_empty() {
            continue;
        }
        let mod_norm = norm_path(&m.file_path);
        let Some(slash) = mod_norm.rfind('/') else {
            continue;
        };
        let dir_prefix = &mod_norm[..=slash];
        if dir_prefix.split('/').filter(|seg| !seg.is_empty()).count() < 2 {
            continue;
        }
        if dll_norm.starts_with(dir_prefix)
            && best.is_none_or(|(_, best_len)| dir_prefix.len() > best_len)
        {
            best = Some((m, dir_prefix.len()));
        }
    }
    if let Some((m, _)) = best {
        return Some(m);
    }

    let dll_wid = extract_workshop_id(&dll_norm)?;
    mods.iter().find(|m| {
        extract_workshop_id(&m.file_path).as_deref() == Some(dll_wid.as_str())
            || extract_workshop_id(&m.url).as_deref() == Some(dll_wid.as_str())
    })
}

fn match_name_to_mod<'a>(name: &str, mods: &'a [ModLookupInput]) -> Option<&'a ModLookupInput> {
    let target = name.trim().to_ascii_lowercase();
    if target.is_empty() {
        return None;
    }
    let target_stem = target.strip_suffix(".mod").unwrap_or(&target);
    mods.iter().find(|m| {
        let fn_low = m.filename.to_ascii_lowercase();
        let fn_stem = fn_low.strip_suffix(".mod").unwrap_or(&fn_low);
        let disp_low = m.display_name.to_ascii_lowercase();
        fn_low == target || fn_stem == target_stem || disp_low == target_stem
    })
}

fn is_system_or_core_module(basename: &str, full_path: &str) -> bool {
    let fl = norm_path(full_path);
    if fl.contains("/windows/system32/")
        || fl.contains("/windows/winsxs/")
        || fl.contains("/windows/syswow64/")
        || fl.contains("/program files/nvidia")
        || fl.contains("/program files/amd")
    {
        return true;
    }
    let bn = basename.to_ascii_lowercase();
    matches!(
        bn.as_str(),
        "kenshi_x64.exe"
            | "kenshi.exe"
            | "ogremain_x64.dll"
            | "rendersystem_direct3d11_x64.dll"
            | "rendersystem_direct3d9_x64.dll"
            | "plugin_terrain_x64.dll"
            | "plugin_particleuniverse_x64.dll"
            | "myguiengine_x64.dll"
            | "skyx_x64.dll"
            | "ois64.dll"
            | "physxloader64.dll"
            | "physxcore64.dll"
            | "physxcooking64.dll"
            | "steam_api64.dll"
            | "kenshilib.dll"
            | "re_kenshi.dll"
            | "gameoverlayrenderer64.dll"
            | "ntdll.dll"
            | "kernel32.dll"
            | "kernelbase.dll"
            | "ucrtbase.dll"
            | "msvcrt.dll"
            | "msvcr100.dll"
            | "msvcp100.dll"
            | "mfc100u.dll"
    )
    // d3d11.dll/dxgi.dll are deliberately NOT in the basename list above:
    // they are Windows system components, so a copy loaded from the game or
    // a mod folder is a proxy/wrapper (ReShade-style) and exactly the kind
    // of module crash attribution must surface. The genuine system copies
    // are already excluded by the System32/SysWOW64/WinSxS path check.
}

fn read_u16_le(buf: &[u8], off: usize) -> Option<u16> {
    let b: [u8; 2] = buf.get(off..off + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(b))
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    let b: [u8; 4] = buf.get(off..off + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(b))
}

fn read_u64_le(buf: &[u8], off: usize) -> Option<u64> {
    let b: [u8; 8] = buf.get(off..off + 8)?.try_into().ok()?;
    Some(u64::from_le_bytes(b))
}

/// Extract the first `.dmp` file from a ZIP archive using only standard Central
/// Directory parsing and `flate2` raw deflate decompression.
fn extract_dmp_from_zip(zip_bytes: &[u8]) -> Option<Vec<u8>> {
    if zip_bytes.len() < 22 {
        return None;
    }
    let search_start = zip_bytes.len().saturating_sub(65_557);
    let mut eocd_pos = None;
    for pos in (search_start..=zip_bytes.len() - 22).rev() {
        if &zip_bytes[pos..pos + 4] != b"PK\x05\x06" {
            continue;
        }
        // The archive comment may itself contain the EOCD signature bytes;
        // only a record whose declared comment ends exactly at EOF is real.
        let Some(comment_len) = read_u16_le(zip_bytes, pos + 20) else {
            continue;
        };
        if pos + 22 + comment_len as usize == zip_bytes.len() {
            eocd_pos = Some(pos);
            break;
        }
    }
    let eocd = eocd_pos?;
    let total_entries = read_u16_le(zip_bytes, eocd + 10)? as usize;
    let cd_offset = read_u32_le(zip_bytes, eocd + 16)? as usize;

    let mut cur = cd_offset;
    for _ in 0..total_entries {
        if zip_bytes.get(cur..cur + 4)? != b"PK\x01\x02" {
            break;
        }
        let flags = read_u16_le(zip_bytes, cur + 8)?;
        let method = read_u16_le(zip_bytes, cur + 10)?;
        let comp_size = read_u32_le(zip_bytes, cur + 20)? as usize;
        let uncomp_size = read_u32_le(zip_bytes, cur + 24)? as u64;
        let name_len = read_u16_le(zip_bytes, cur + 28)? as usize;
        let extra_len = read_u16_le(zip_bytes, cur + 30)? as usize;
        let comment_len = read_u16_le(zip_bytes, cur + 32)? as usize;
        let local_off = read_u32_le(zip_bytes, cur + 42)? as usize;

        let name_bytes = zip_bytes.get(cur + 46..cur + 46 + name_len)?;
        let name = String::from_utf8_lossy(name_bytes);
        cur = cur
            .checked_add(46)?
            .checked_add(name_len)?
            .checked_add(extra_len)?
            .checked_add(comment_len)?;

        // A bad first `.dmp` entry must not hide a usable later one: every
        // per-entry failure below skips to the next central-directory entry.
        // Bit 0 of the general-purpose flags marks an encrypted entry, whose
        // bytes are not a deflate stream we can read.
        if !name.to_ascii_lowercase().ends_with(".dmp")
            || uncomp_size == 0
            || uncomp_size > MAX_DMP_BYTES
            || flags & 0x1 != 0
            || !matches!(method, 0 | 8)
        {
            continue;
        }

        if zip_bytes.get(local_off..local_off + 4) != Some(b"PK\x03\x04") {
            continue;
        }
        let Some(l_name_len) = read_u16_le(zip_bytes, local_off + 26) else {
            continue;
        };
        let Some(l_extra_len) = read_u16_le(zip_bytes, local_off + 28) else {
            continue;
        };
        let Some(data_start) = local_off
            .checked_add(30)
            .and_then(|v| v.checked_add(l_name_len as usize))
            .and_then(|v| v.checked_add(l_extra_len as usize))
        else {
            continue;
        };
        let Some(comp_slice) = data_start
            .checked_add(comp_size)
            .and_then(|end| zip_bytes.get(data_start..end))
        else {
            continue;
        };

        match method {
            // Stored entries carry the payload verbatim, so the two sizes
            // must agree; a larger compressed size would append trailing
            // bytes (and could exceed the dump size cap) to the payload.
            0 if comp_size as u64 == uncomp_size => return Some(comp_slice.to_vec()),
            8 => {
                // Read one byte past the cap so an over-expanding stream is
                // detected instead of silently truncated, and require the
                // expanded length to match the declared size.
                let mut decoder = DeflateDecoder::new(comp_slice).take(MAX_DMP_BYTES + 1);
                let mut out = Vec::with_capacity((uncomp_size as usize).min(4 * 1024 * 1024));
                if decoder.read_to_end(&mut out).is_ok() && out.len() as u64 == uncomp_size {
                    return Some(out);
                }
            }
            _ => {}
        }
    }
    None
}

fn decode_minidump_string(data: &[u8], rva: usize) -> Option<String> {
    let byte_len = read_u32_le(data, rva)? as usize;
    let raw = data.get(rva + 4..rva + 4 + byte_len)?;
    let units: Vec<u16> = raw
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&c| u16::from_le_bytes(c))
        .collect();
    Some(String::from_utf16_lossy(&units))
}

fn parse_minidump(data: &[u8]) -> Option<MinidumpSummary> {
    if data.get(0..4)? != b"MDMP" {
        return None;
    }
    let num_streams = read_u32_le(data, 8)? as usize;
    let stream_dir_rva = read_u32_le(data, 12)? as usize;

    let mut modules: Vec<LoadedModule> = Vec::new();
    let mut mem_ranges: Vec<(u64, u64, usize)> = Vec::new();
    let mut exc_code: Option<u32> = None;
    let mut exc_addr: u64 = 0;
    let mut rsp_opt: Option<u64> = None;

    for i in 0..num_streams {
        // A truncated or corrupt stream directory must not discard the
        // streams already parsed: entries are sequential, so an unreadable
        // entry means every later one is unreadable too — stop there and
        // keep the partial summary instead of failing the whole dump.
        let Some(dir_off) = stream_dir_rva.checked_add(i.saturating_mul(12)) else {
            break;
        };
        let (Some(stype), Some(srva)) = (
            read_u32_le(data, dir_off),
            read_u32_le(data, dir_off + 8).map(|v| v as usize),
        ) else {
            break;
        };

        match stype {
            4 => {
                // ModuleListStream
                // An out-of-range stream RVA skips only this stream; the
                // remaining streams still carry usable diagnosis data.
                let Some(count) = read_u32_le(data, srva).map(|v| v as usize) else {
                    continue;
                };
                let mut off = srva + 4;
                for _ in 0..count {
                    let base = match read_u64_le(data, off) {
                        Some(v) => v,
                        None => break,
                    };
                    let size = match read_u32_le(data, off + 8) {
                        Some(v) => v as u64,
                        None => break,
                    };
                    // MINIDUMP_MODULE: BaseOfImage(8) + SizeOfImage(4) + CheckSum(4) + TimeDateStamp(4) = +20
                    let name_rva = match read_u32_le(data, off + 20) {
                        Some(v) => v as usize,
                        None => break,
                    };
                    if let Some(full_path) = decode_minidump_string(data, name_rva) {
                        let basename = full_path
                            .rsplit(['\\', '/'])
                            .next()
                            .unwrap_or(&full_path)
                            .to_string();
                        modules.push(LoadedModule {
                            base,
                            end: base.saturating_add(size),
                            basename,
                            full_path,
                        });
                    }
                    off += 108;
                }
            }
            5 => {
                // MemoryListStream
                // An out-of-range stream RVA skips only this stream; the
                // remaining streams still carry usable diagnosis data.
                let Some(count) = read_u32_le(data, srva).map(|v| v as usize) else {
                    continue;
                };
                let mut off = srva + 4;
                for _ in 0..count {
                    let start = match read_u64_le(data, off) {
                        Some(v) => v,
                        None => break,
                    };
                    let dsize = match read_u32_le(data, off + 8) {
                        Some(v) => v as u64,
                        None => break,
                    };
                    let drva = match read_u32_le(data, off + 12) {
                        Some(v) => v as usize,
                        None => break,
                    };
                    mem_ranges.push((start, start.saturating_add(dsize), drva));
                    off += 16;
                }
            }
            6 => {
                // ExceptionStream
                exc_code = read_u32_le(data, srva + 8);
                exc_addr = read_u64_le(data, srva + 24).unwrap_or(0);
                let ctx_size = read_u32_le(data, srva + 160).unwrap_or(0) as usize;
                let ctx_rva = read_u32_le(data, srva + 164).unwrap_or(0) as usize;
                if ctx_size >= 0x100 {
                    rsp_opt = read_u64_le(data, ctx_rva + 0x98);
                }
            }
            _ => {}
        }
    }

    let find_mod = |addr: u64| -> Option<&LoadedModule> {
        modules.iter().find(|m| addr >= m.base && addr < m.end)
    };

    let exception_module =
        find_mod(exc_addr).map(|m| format!("{}+0x{:X}", m.basename, exc_addr - m.base));

    let mut stack_hits = Vec::new();
    if let Some(rsp) = rsp_opt {
        for &(start, end, drva) in &mem_ranges {
            if rsp >= start && rsp < end {
                let offset_in_seg = (rsp - start) as usize;
                let avail = ((end - rsp) as usize).min(STACK_SCAN_BYTES);
                let mut pos = 0;
                while pos + 8 <= avail {
                    if let Some(val) = read_u64_le(data, drva + offset_in_seg + pos) {
                        if let Some(m) = find_mod(val) {
                            if !is_system_or_core_module(&m.basename, &m.full_path) {
                                stack_hits.push((
                                    m.basename.clone(),
                                    m.full_path.clone(),
                                    val - m.base,
                                ));
                            }
                        }
                    }
                    pos += 8;
                }
                break;
            }
        }
    }

    Some(MinidumpSummary {
        exception_code: exc_code.unwrap_or(0),
        exception_module,
        stack_hits,
    })
}

fn format_exception_code(code: u32) -> String {
    let label = match code {
        0xE06D7363 => "C++ Exception",
        0xC0000005 => "Access Violation",
        0xC00000FD => "Stack Overflow",
        0xC000001D => "Illegal Instruction",
        0xC0000094 => "Integer Divide by Zero",
        _ => "Fatal Exception",
    };
    format!("0x{code:08X} ({label})")
}

fn read_tail_text(path: &Path, max_bytes: u64) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len > max_bytes {
        file.seek(SeekFrom::Start(len - max_bytes)).ok()?;
    }
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn read_head_text(path: &Path, max_bytes: usize) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut buf = Vec::new();
    file.take(max_bytes as u64).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn find_latest_crash_zip(game_dir: &Path) -> Option<(PathBuf, u64)> {
    let mut best: Option<(PathBuf, u64)> = None;
    let entries = fs::read_dir(game_dir).ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let low = name.to_ascii_lowercase();
        if low.starts_with("crashdump") && low.ends_with(".zip") {
            let mtime = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            if best.as_ref().map(|(_, t)| mtime > *t).unwrap_or(true) {
                best = Some((entry.path(), mtime));
            }
        }
    }
    best
}

pub fn run_diagnosis(game_dir: &Path, mods: &[ModLookupInput]) -> CrashDiagnosisReport {
    let mut findings: Vec<CrashFinding> = Vec::new();
    let mut dump_file: Option<String> = None;
    let mut dump_modified_ms: Option<u64> = None;
    let mut exception_code: Option<String> = None;
    let mut exception_module: Option<String> = None;
    let mut ogre_exception: Option<String> = None;

    // 1. Inspect kenshi.log tail for fatal OGRE EXCEPTION
    let kenshi_log = game_dir.join("kenshi.log");
    if let Some(tail) = read_tail_text(&kenshi_log, 96 * 1024) {
        for line in tail.lines().rev() {
            if line.contains("OGRE EXCEPTION(") {
                ogre_exception = Some(line.trim().to_string());
                break;
            }
        }
    }

    // 2. Inspect latest crashDump*.zip minidump
    if let Some((zip_path, mtime)) = find_latest_crash_zip(game_dir) {
        dump_file = zip_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned());
        dump_modified_ms = Some(mtime);
        if let Ok(zip_bytes) = fs::read(&zip_path) {
            if let Some(dmp_bytes) = extract_dmp_from_zip(&zip_bytes) {
                if let Some(summary) = parse_minidump(&dmp_bytes) {
                    exception_code = Some(format_exception_code(summary.exception_code));
                    exception_module = summary.exception_module.clone();

                    // Group stack hits by DLL full path preserving first-seen order
                    let mut order: Vec<String> = Vec::new();
                    let mut grouped: HashMap<String, (String, Vec<String>)> = HashMap::new();
                    for (bn, fp, off) in summary.stack_hits {
                        let key = norm_path(&fp);
                        if !grouped.contains_key(&key) {
                            order.push(key.clone());
                            grouped.insert(key.clone(), (bn.clone(), Vec::new()));
                        }
                        if let Some((_, frames)) = grouped.get_mut(&key) {
                            let frame = format!("{bn}+0x{off:X}");
                            if !frames.contains(&frame) && frames.len() < 6 {
                                frames.push(frame);
                            }
                        }
                    }

                    for key in order {
                        if let Some((bn, frames)) = grouped.remove(&key) {
                            let matched = match_dll_to_mod(&key, mods);
                            let mod_name = matched.map(|m| {
                                if m.display_name.is_empty() {
                                    m.filename.clone()
                                } else {
                                    m.display_name.clone()
                                }
                            });
                            let detail = match &ogre_exception {
                                Some(ogre) => {
                                    format!("Stack frames: {} · {}", frames.join(", "), ogre)
                                }
                                None => format!("Stack frames: {}", frames.join(", ")),
                            };
                            findings.push(CrashFinding {
                                severity: "fatal".to_string(),
                                category: "crash_stack".to_string(),
                                title: format!("{} ({})", mod_name.as_deref().unwrap_or(&bn), bn),
                                detail,
                                matched_mod_filename: matched.map(|m| m.filename.clone()),
                                matched_mod_name: mod_name,
                                dll_name: Some(bn),
                                dll_path: Some(key),
                                source_log: dump_file
                                    .clone()
                                    .unwrap_or_else(|| "crashDump.zip".into()),
                                stack_frames: frames,
                            });
                        }
                    }
                }
            }
        }
    }

    // 3. Inspect RE_Kenshi_log.txt for duplicate plugin DLLs & runtime shader-patcher context
    let re_log = game_dir.join("RE_Kenshi_log.txt");
    if re_log.is_file() {
        let mut dll_to_mods: HashMap<String, Vec<String>> = HashMap::new();
        if let Some(head) = read_head_text(&re_log, 256 * 1024) {
            for line in head.lines() {
                if let Some(pos) = line.find("RE_Kenshi: ") {
                    let rest = &line[pos + "RE_Kenshi: ".len()..];
                    if let Some((mod_part, dll_part)) = rest.split_once(" -> ") {
                        let dll_file = dll_part
                            .trim()
                            .rsplit(['\\', '/'])
                            .next()
                            .unwrap_or(dll_part.trim())
                            .to_ascii_lowercase();
                        if dll_file.ends_with(".dll") {
                            let list = dll_to_mods.entry(dll_file).or_default();
                            let name = mod_part.trim().to_string();
                            if !list.contains(&name) {
                                list.push(name);
                            }
                        }
                    }
                }
            }

            // Flag duplicate plugin DLLs loaded by 2+ mods
            for (dll, owners) in &dll_to_mods {
                if owners.len() >= 2 {
                    let first_mod = owners.iter().find_map(|o| match_name_to_mod(o, mods));
                    findings.push(CrashFinding {
                        severity: "warning".to_string(),
                        category: "duplicate_dll".to_string(),
                        title: format!("Duplicate plugin DLL: {dll}"),
                        detail: format!(
                            "Loaded by multiple mods: {}. Keep only one enabled.",
                            owners.join(" & ")
                        ),
                        matched_mod_filename: first_mod.map(|m| m.filename.clone()),
                        matched_mod_name: first_mod.map(|m| m.display_name.clone()),
                        dll_name: Some(dll.clone()),
                        dll_path: None,
                        source_log: "RE_Kenshi_log.txt".to_string(),
                        stack_frames: Vec::new(),
                    });
                }
            }

            // Explicit plugin conflict error lines (avoiding duplicates if already caught above)
            let mut seen_conflict = HashSet::new();
            for line in head.lines() {
                let low = line.to_ascii_lowercase();
                if (low.contains("another copy") && low.contains("already loaded"))
                    || low.contains("enable only one")
                {
                    if let Some(colon) = line.find("Error ") {
                        let msg = line[colon..].trim().to_string();
                        if seen_conflict.insert(msg.clone())
                            && dll_to_mods.values().all(|v| v.len() < 2)
                        {
                            findings.push(CrashFinding {
                                severity: "warning".to_string(),
                                category: "plugin_conflict".to_string(),
                                title: "RE_Kenshi plugin conflict".to_string(),
                                detail: msg,
                                matched_mod_filename: None,
                                matched_mod_name: None,
                                dll_name: None,
                                dll_path: None,
                                source_log: "RE_Kenshi_log.txt".to_string(),
                                stack_frames: Vec::new(),
                            });
                        }
                    }
                }
            }
        }

        // Check tail for active runtime shader patcher right before crash when Ogre threw
        if ogre_exception.is_some() {
            if let Some(tail) = read_tail_text(&re_log, 64 * 1024) {
                let tail_lines: Vec<&str> = tail.lines().collect();
                let recent = &tail_lines[tail_lines.len().saturating_sub(80)..];
                if recent
                    .iter()
                    .any(|l| l.contains("Dust: [Dust] ShaderPatch:"))
                {
                    let dust_mod = match_name_to_mod("Dust", mods);
                    findings.push(CrashFinding {
                        severity: "warning".to_string(),
                        category: "shader_interaction".to_string(),
                        title: "Runtime shader patcher active before OGRE crash (Dust)".to_string(),
                        detail: "Dust patched HLSL shaders shortly before the OGRE GpuProgramParameters exception; test disabling Dust or render-hook plugins (e.g. KEO) to isolate.".to_string(),
                        matched_mod_filename: dust_mod.map(|m| m.filename.clone()),
                        matched_mod_name: dust_mod.map(|m| m.display_name.clone()),
                        dll_name: Some("Dust.dll".to_string()),
                        dll_path: None,
                        source_log: "RE_Kenshi_log.txt".to_string(),
                        stack_frames: Vec::new(),
                    });
                }
            }
        }
    }

    // If Ogre exception occurred but no mod DLL was on the stack, still report it
    if let Some(ref ogre) = ogre_exception {
        if !findings.iter().any(|f| f.severity == "fatal") {
            findings.insert(
                0,
                CrashFinding {
                    severity: "fatal".to_string(),
                    category: "ogre_exception".to_string(),
                    title: "OGRE Engine Exception".to_string(),
                    detail: ogre.clone(),
                    matched_mod_filename: None,
                    matched_mod_name: None,
                    dll_name: None,
                    dll_path: None,
                    source_log: "kenshi.log".to_string(),
                    stack_frames: Vec::new(),
                },
            );
        }
    }

    // 4. Summarize non-fatal noise in kenshi_info.log
    let info_log = game_dir.join("kenshi_info.log");
    if let Some(tail) = read_tail_text(&info_log, 128 * 1024) {
        let mut missing_meshes = 0usize;
        let mut invalid_part_map = 0usize;
        let mut missing_features = 0usize;
        let mut extra_zones = 0usize;
        for line in tail.lines() {
            if line.contains("Loaded mesh doesn't exist:") {
                missing_meshes += 1;
            } else if line.contains("Part map contains invalid colour:") {
                invalid_part_map += 1;
            } else if line.contains("[MapFeatureSource]") && line.contains("not found") {
                missing_features += 1;
            } else if line.contains("[Bad save data] Extra zone file:") {
                extra_zones += 1;
            }
        }
        let mut parts = Vec::new();
        if missing_meshes > 0 {
            parts.push(format!("missing distant meshes: {missing_meshes}"));
        }
        if invalid_part_map > 0 {
            parts.push(format!("invalid part-map colors: {invalid_part_map}"));
        }
        if missing_features > 0 {
            parts.push(format!("missing map features: {missing_features}"));
        }
        if extra_zones > 0 {
            parts.push(format!("extra save zone files: {extra_zones}"));
        }
        if !parts.is_empty() {
            findings.push(CrashFinding {
                severity: "info".to_string(),
                category: "non_fatal_noise".to_string(),
                title: "Non-fatal engine warnings (usually safe to ignore)".to_string(),
                detail: parts.join(" · "),
                matched_mod_filename: None,
                matched_mod_name: None,
                dll_name: None,
                dll_path: None,
                source_log: "kenshi_info.log".to_string(),
                stack_frames: Vec::new(),
            });
        }
    }

    let kenshi_log_tail = extract_clean_log_tail(&game_dir.join("kenshi.log"), 25, true);
    let re_kenshi_log_tail = extract_clean_log_tail(&game_dir.join("RE_Kenshi_log.txt"), 25, false);

    let has_crash_data = dump_file.is_some() || ogre_exception.is_some() || !findings.is_empty();
    CrashDiagnosisReport {
        has_crash_data,
        dump_file,
        dump_modified_ms,
        exception_code,
        exception_module,
        ogre_exception,
        findings,
        kenshi_log_tail,
        re_kenshi_log_tail,
    }
}

fn sanitize_log_line(line: &str) -> String {
    // Log tails leave the device in the crash AI export, so they get the
    // same scrubber as feedback text. The old local rule only redacted
    // the first drive-letter Users occurrence: forward-slash, UNC, rooted
    // and relative profile paths, a profile path at end of line, every
    // later occurrence, home-directory paths and pasted tokens all leaked.
    crate::commands_feedback::scrub_local_text(line.trim())
}

fn extract_clean_log_tail(path: &Path, max_lines: usize, skip_noise: bool) -> Vec<String> {
    let Some(tail) = read_tail_text(path, 64 * 1024) else {
        return Vec::new();
    };
    let mut lines: Vec<String> = Vec::new();
    for raw in tail.lines() {
        let s = raw.trim();
        if s.is_empty() {
            continue;
        }
        if skip_noise
            && (s.contains("Loaded mesh doesn't exist:")
                || s.contains("Part map contains invalid colour:")
                || s.contains("[MapFeatureSource]")
                || s.contains("[Bad save data] Extra zone file:"))
        {
            continue;
        }
        let cleaned = sanitize_log_line(s);
        let clipped = if cleaned.len() > 300 {
            let mut end = 300;
            while !cleaned.is_char_boundary(end) && end > 0 {
                end -= 1;
            }
            format!("{}...", &cleaned[..end])
        } else {
            cleaned
        };
        lines.push(clipped);
    }
    if lines.len() > max_lines {
        lines.split_off(lines.len() - max_lines)
    } else {
        lines
    }
}

#[tauri::command]
pub fn diagnose_crashes(game_path: String, mods: Vec<ModLookupInput>) -> CrashDiagnosisReport {
    let dir = Path::new(&game_path);
    if !dir.is_dir() {
        return CrashDiagnosisReport {
            has_crash_data: false,
            dump_file: None,
            dump_modified_ms: None,
            exception_code: None,
            exception_module: None,
            ogre_exception: None,
            findings: Vec::new(),
            kenshi_log_tail: Vec::new(),
            re_kenshi_log_tail: Vec::new(),
        };
    }
    run_diagnosis(dir, &mods)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::DeflateEncoder;
    use flate2::Compression;
    use std::io::Write;
    use std::time::SystemTime;

    fn build_synthetic_minidump(dll_path: &str, base: u64, hit_offset: u64) -> Vec<u8> {
        let mut buf = vec![0u8; 4096];
        // Header: MDMP, version, 3 streams, stream_dir_rva = 32
        buf[0..4].copy_from_slice(b"MDMP");
        buf[8..12].copy_from_slice(&3u32.to_le_bytes());
        buf[12..16].copy_from_slice(&32u32.to_le_bytes());

        // Stream 0: ModuleListStream (4) at 256
        buf[32..36].copy_from_slice(&4u32.to_le_bytes());
        buf[40..44].copy_from_slice(&256u32.to_le_bytes());
        // Stream 1: ExceptionStream (6) at 512
        buf[44..48].copy_from_slice(&6u32.to_le_bytes());
        buf[52..56].copy_from_slice(&512u32.to_le_bytes());
        // Stream 2: MemoryListStream (5) at 1024
        buf[56..60].copy_from_slice(&5u32.to_le_bytes());
        buf[64..68].copy_from_slice(&1024u32.to_le_bytes());

        // UTF-16LE string at 1536
        let utf16: Vec<u16> = dll_path.encode_utf16().collect();
        let byte_len = (utf16.len() * 2) as u32;
        buf[1536..1540].copy_from_slice(&byte_len.to_le_bytes());
        for (i, u) in utf16.iter().enumerate() {
            buf[1540 + i * 2..1542 + i * 2].copy_from_slice(&u.to_le_bytes());
        }

        // ModuleListStream at 256: count=1, entry at 260
        buf[256..260].copy_from_slice(&1u32.to_le_bytes());
        buf[260..268].copy_from_slice(&base.to_le_bytes());
        buf[268..272].copy_from_slice(&0x200000u32.to_le_bytes());
        buf[280..284].copy_from_slice(&1536u32.to_le_bytes()); // ModuleNameRva at +20

        // ExceptionStream at 512: code=0xE06D7363, addr=base+hit_offset, ctx_size=0x200, ctx_rva=2048
        buf[520..524].copy_from_slice(&0xE06D7363u32.to_le_bytes());
        buf[536..544].copy_from_slice(&(base + hit_offset).to_le_bytes());
        buf[672..676].copy_from_slice(&0x200u32.to_le_bytes());
        buf[676..680].copy_from_slice(&2048u32.to_le_bytes());

        // Context at 2048: RSP = 0x10000 at +0x98
        let rsp: u64 = 0x10000;
        buf[2048 + 0x98..2048 + 0xA0].copy_from_slice(&rsp.to_le_bytes());

        // MemoryListStream at 1024: count=1, start=0x10000, size=64, rva=3072
        buf[1024..1028].copy_from_slice(&1u32.to_le_bytes());
        buf[1028..1036].copy_from_slice(&rsp.to_le_bytes());
        buf[1036..1040].copy_from_slice(&64u32.to_le_bytes());
        buf[1040..1044].copy_from_slice(&3072u32.to_le_bytes());

        // Stack data at 3072: put return address inside DLL
        buf[3072 + 16..3072 + 24].copy_from_slice(&(base + hit_offset).to_le_bytes());
        buf
    }

    /// Entries are (name, method, compressed bytes, declared uncompressed
    /// size, general-purpose flags).
    fn build_zip(entries: &[(&str, u16, &[u8], u32, u16)], comment: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (filename, method, comp, uncomp_size, flags) in entries {
            let name_b = filename.as_bytes();
            let local_off = out.len() as u32;
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&flags.to_le_bytes());
            out.extend_from_slice(&method.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes()); // time/date
            out.extend_from_slice(&0u32.to_le_bytes()); // crc
            out.extend_from_slice(&(comp.len() as u32).to_le_bytes());
            out.extend_from_slice(&uncomp_size.to_le_bytes());
            out.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(name_b);
            out.extend_from_slice(comp);

            central.extend_from_slice(b"PK\x01\x02");
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&flags.to_le_bytes());
            central.extend_from_slice(&method.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&(comp.len() as u32).to_le_bytes());
            central.extend_from_slice(&uncomp_size.to_le_bytes());
            central.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&local_off.to_le_bytes());
            central.extend_from_slice(name_b);
        }
        let cd_off = out.len() as u32;
        let cd_size = central.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(b"PK\x05\x06");
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_off.to_le_bytes());
        out.extend_from_slice(&(comment.len() as u16).to_le_bytes());
        out.extend_from_slice(comment);
        out
    }

    fn deflate(payload: &[u8]) -> Vec<u8> {
        let mut enc = DeflateEncoder::new(Vec::new(), Compression::fast());
        enc.write_all(payload).unwrap();
        enc.finish().unwrap()
    }

    fn build_single_file_zip(filename: &str, payload: &[u8], deflate_it: bool) -> Vec<u8> {
        if deflate_it {
            let comp = deflate(payload);
            build_zip(&[(filename, 8, &comp, payload.len() as u32, 0)], b"")
        } else {
            build_zip(&[(filename, 0, payload, payload.len() as u32, 0)], b"")
        }
    }

    #[test]
    fn extract_dmp_skips_bad_entries_and_fake_eocd_in_comment() {
        let payload: &[u8] = b"MDMP-real-dump";
        let comp = deflate(payload);
        // Healthy stored / deflated / commented archives are unchanged.
        assert_eq!(
            extract_dmp_from_zip(&build_zip(&[("a.dmp", 0, payload, 14, 0)], b"")),
            Some(payload.to_vec())
        );
        assert_eq!(
            extract_dmp_from_zip(&build_zip(&[("a.dmp", 8, &comp, 14, 0)], b"hello")),
            Some(payload.to_vec())
        );
        // An archive comment containing the EOCD signature must not be
        // mistaken for the real end-of-central-directory record.
        let mut comment = b"note PK\x05\x06".to_vec();
        comment.extend_from_slice(&[0u8; 30]);
        assert_eq!(
            extract_dmp_from_zip(&build_zip(&[("a.dmp", 0, payload, 14, 0)], &comment)),
            Some(payload.to_vec())
        );
        // A bad first `.dmp` entry (unsupported method, corrupt deflate,
        // encrypted flag, empty, size mismatch) must not hide a later one.
        let trailing: &[u8] = b"MDMP-real-dumpTRAILING";
        for bad in [
            ("a.dmp", 99u16, &b"junk"[..], 4u32, 0u16),
            ("a.dmp", 8, &b"\xff\xff\xff"[..], 10, 0),
            ("a.dmp", 8, &comp[..], 14, 1),
            ("a.dmp", 0, &b""[..], 0, 0),
            ("a.dmp", 0, trailing, 14, 0),
            ("a.dmp", 8, &comp[..], 4, 0),
        ] {
            let zip = build_zip(&[bad, ("b.dmp", 0, payload, 14, 0)], b"");
            assert_eq!(
                extract_dmp_from_zip(&zip),
                Some(payload.to_vec()),
                "bad first entry {bad:?} hid the valid second entry"
            );
        }
        // With no usable entry at all, extraction still reports none.
        assert_eq!(
            extract_dmp_from_zip(&build_zip(&[("a.txt", 0, payload, 14, 0)], b"")),
            None
        );
    }

    #[test]
    fn diagnoses_minidump_zip_and_maps_dll_to_workshop_mod() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("beep-crash-doctor-{uniq}"));
        fs::create_dir_all(&dir).unwrap();

        let dmp = build_synthetic_minidump(
            r"E:\SteamLibrary\steamapps\workshop\content\233860\3834042449\KEO.dll",
            0x7FF9_6CA8_0000,
            0x5A839,
        );
        let zip = build_single_file_zip("crashDump1.0.65_x64.dmp", &dmp, true);
        fs::write(dir.join("crashDump1.0.65_x64.zip"), zip).unwrap();
        fs::write(
            dir.join("kenshi.log"),
            "18:31:47: OGRE EXCEPTION(2:InvalidParametersException): Parameter called corner1 does not exist.\n",
        )
        .unwrap();
        fs::write(
            dir.join("RE_Kenshi_log.txt"),
            "27.082 RE_Kenshi: Action RPG -> WASDCombatPlugin.dll\n28.512 RE_Kenshi: WASDCombatPlugin -> WASDCombatPlugin.dll\n2392.045 Dust: [Dust] ShaderPatch: patched objects.hlsl\n",
        )
        .unwrap();

        let mods = vec![
            ModLookupInput {
                filename: "KEO.mod".into(),
                display_name: "KEO".into(),
                file_path: r"E:\SteamLibrary\steamapps\workshop\content\233860\3834042449\KEO.mod"
                    .into(),
                url: "https://steamcommunity.com/sharedfiles/filedetails/?id=3834042449".into(),
            },
            ModLookupInput {
                filename: "Action RPG.mod".into(),
                display_name: "Action RPG".into(),
                file_path:
                    r"E:\SteamLibrary\steamapps\workshop\content\233860\3824431439\Action RPG.mod"
                        .into(),
                url: "https://steamcommunity.com/sharedfiles/filedetails/?id=3824431439".into(),
            },
            ModLookupInput {
                filename: "Dust.mod".into(),
                display_name: "Dust".into(),
                file_path: r"E:\SteamLibrary\steamapps\workshop\content\233860\3703458265\Dust.mod"
                    .into(),
                url: "https://steamcommunity.com/sharedfiles/filedetails/?id=3703458265".into(),
            },
        ];

        let report = run_diagnosis(&dir, &mods);
        assert!(report.has_crash_data);
        assert_eq!(
            report.exception_code.as_deref(),
            Some("0xE06D7363 (C++ Exception)")
        );
        assert!(report.findings.iter().any(|f| {
            f.severity == "fatal"
                && f.matched_mod_filename.as_deref() == Some("KEO.mod")
                && f.stack_frames.iter().any(|s| s == "KEO.dll+0x5A839")
        }));
        assert!(report.findings.iter().any(|f| {
            f.category == "duplicate_dll" && f.dll_name.as_deref() == Some("wasdcombatplugin.dll")
        }));
        assert!(report.findings.iter().any(|f| {
            f.category == "shader_interaction"
                && f.matched_mod_filename.as_deref() == Some("Dust.mod")
        }));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitize_log_line_covers_every_profile_path_shape() {
        for raw in [
            r"loaded C:\Users\alice\Kenshi\kenshi.log",
            "loaded C:/Users/alice/Kenshi/kenshi.log",
            r"loaded \\NAS\Users\alice\kenshi.log",
            r"loaded \Users\alice\kenshi.log",
            r"loaded Users\alice\kenshi.log",
            r"profile at C:\Users\alice",
            "loaded /home/alice/kenshi.log",
            r"C:\Users\alice\a.log and C:\Users\bob\b.log",
            "double C:/Users//alice/kenshi.log",
        ] {
            let scrubbed = sanitize_log_line(raw);
            assert!(!scrubbed.contains("alice"), "username leaked: {scrubbed}");
            assert!(!scrubbed.contains("bob"), "username leaked: {scrubbed}");
            assert!(scrubbed.contains("%USER%"), "not redacted: {scrubbed}");
        }
        // Healthy text stays untouched.
        for raw in [
            "the Users folder is missing",
            r"D:\SteamLibrary\steamapps\common\Kenshi\kenshi.log",
            "home page / myhome/alice / homebrew/x",
        ] {
            assert_eq!(sanitize_log_line(raw), raw);
        }
    }

    #[test]
    fn parse_minidump_keeps_good_streams_when_one_stream_is_corrupt() {
        let base = 0x1_0000_0000u64;
        // Healthy control: all three streams parse.
        let healthy = build_synthetic_minidump(r"C:\mods\Foo\foo.dll", base, 0x1000);
        let summary = parse_minidump(&healthy).expect("healthy dump must parse");
        assert_eq!(summary.exception_code, 0xE06D7363);
        assert_eq!(summary.exception_module.as_deref(), Some("foo.dll+0x1000"));
        assert_eq!(summary.stack_hits.len(), 1);

        // Inflated stream count: directory entries past EOF stop the scan,
        // the three real streams survive.
        let mut inflated = healthy.clone();
        inflated[8..12].copy_from_slice(&1000u32.to_le_bytes());
        let summary = parse_minidump(&inflated).expect("inflated count must not discard streams");
        assert_eq!(summary.exception_code, 0xE06D7363);
        assert_eq!(summary.stack_hits.len(), 1);

        // Module stream RVA out of range: exception stream still parses,
        // only the module attribution is lost.
        let mut bad_module = healthy.clone();
        bad_module[40..44].copy_from_slice(&999_999u32.to_le_bytes());
        let summary = parse_minidump(&bad_module).expect("bad module RVA must not discard dump");
        assert_eq!(summary.exception_code, 0xE06D7363);
        assert!(summary.exception_module.is_none());
        assert!(summary.stack_hits.is_empty());

        // Memory stream RVA out of range: module + exception survive,
        // only the stack scan is lost.
        let mut bad_memory = healthy.clone();
        bad_memory[64..68].copy_from_slice(&999_999u32.to_le_bytes());
        let summary = parse_minidump(&bad_memory).expect("bad memory RVA must not discard dump");
        assert_eq!(summary.exception_code, 0xE06D7363);
        assert_eq!(summary.exception_module.as_deref(), Some("foo.dll+0x1000"));
        assert!(summary.stack_hits.is_empty());
    }

    fn lookup_mod(filename: &str, file_path: &str, url: &str) -> ModLookupInput {
        ModLookupInput {
            filename: filename.to_string(),
            display_name: String::new(),
            file_path: file_path.to_string(),
            url: url.to_string(),
        }
    }

    #[test]
    fn dll_attribution_prefers_its_folder_over_a_shared_workshop_id() {
        // Local copy first, Steam copy second, both carrying id 111.
        let mods = vec![
            lookup_mod(
                "LocalCopy.mod",
                r"C:\Kenshi\mods\LocalCopy\LocalCopy.mod",
                "https://steamcommunity.com/sharedfiles/filedetails/?id=111",
            ),
            lookup_mod(
                "SteamCopy.mod",
                r"D:\Steam\steamapps\workshop\content\233860\111\SteamCopy.mod",
                "https://steamcommunity.com/sharedfiles/filedetails/?id=111",
            ),
        ];
        let matched = match_dll_to_mod(
            r"D:\Steam\steamapps\workshop\content\233860\111\plugin.dll",
            &mods,
        );
        assert_eq!(matched.map(|m| m.filename.as_str()), Some("SteamCopy.mod"));
        // Healthy controls: the local folder still wins for its own DLL,
        // and a DLL elsewhere under the workshop id still matches by id.
        let matched = match_dll_to_mod(r"C:\Kenshi\mods\LocalCopy\plugin.dll", &mods);
        assert_eq!(matched.map(|m| m.filename.as_str()), Some("LocalCopy.mod"));
        let matched = match_dll_to_mod(
            r"E:\Other\steamapps\workshop\content\233860\111\plugin.dll",
            &mods,
        );
        assert_eq!(matched.map(|m| m.filename.as_str()), Some("LocalCopy.mod"));

        // Nested mod folder beats the parent mod folder.
        let nested = vec![
            lookup_mod("Outer.mod", r"C:\Kenshi\mods\Outer\Outer.mod", ""),
            lookup_mod("Inner.mod", r"C:\Kenshi\mods\Outer\Inner\Inner.mod", ""),
        ];
        let matched = match_dll_to_mod(r"C:\Kenshi\mods\Outer\Inner\plugin.dll", &nested);
        assert_eq!(matched.map(|m| m.filename.as_str()), Some("Inner.mod"));

        // A mod file at a drive root must not claim every DLL on the drive.
        let root_mod = vec![lookup_mod("Root.mod", r"C:\Root.mod", "")];
        assert!(match_dll_to_mod(r"C:\Windows\plugin.dll", &root_mod).is_none());
    }

    #[test]
    fn workshop_id_extraction_requires_real_boundaries() {
        // Healthy forms keep working, with or without leading zeros.
        assert_eq!(
            extract_workshop_id(r"D:\Steam\workshop\content\233860\000111\plugin.dll").as_deref(),
            Some("111")
        );
        assert_eq!(
            extract_workshop_id("https://steamcommunity.com/sharedfiles/filedetails/?id=111")
                .as_deref(),
            Some("111")
        );
        assert_eq!(
            extract_workshop_id("https://x.test/?foo=1&id=222").as_deref(),
            Some("222")
        );
        // `id=` inside a longer name is not a parameter, in a URL or a path.
        assert_eq!(
            extract_workshop_id("https://x.test/?valid=999&id=111").as_deref(),
            Some("111")
        );
        assert_eq!(extract_workshop_id(r"C:\Kenshi\plugins\valid=111\plugin.dll"), None);
        assert_eq!(extract_workshop_id(r"C:\Kenshi\grid=111\plugin.dll"), None);
        // A folder merely containing the marker as a substring is not the
        // workshop tree; a later real marker still counts.
        assert_eq!(
            extract_workshop_id(r"C:\myworkshop\content\233860\111\plugin.dll"),
            None
        );
        assert_eq!(
            extract_workshop_id(
                r"C:\myworkshop\content\233860\999\workshop\content\233860\111\plugin.dll"
            )
            .as_deref(),
            Some("111")
        );
        // All-zero and non-numeric ids are not workshop items.
        assert_eq!(extract_workshop_id("https://x.test/?id=000"), None);
        assert_eq!(
            extract_workshop_id(r"D:\Steam\workshop\content\233860\abc\plugin.dll"),
            None
        );
    }

    #[test]
    fn system_module_filter_is_path_based_for_dxgi_and_d3d11() {
        // Genuine system copies: excluded by path (healthy path unchanged).
        assert!(is_system_or_core_module(
            "dxgi.dll",
            r"C:\Windows\System32\dxgi.dll"
        ));
        assert!(is_system_or_core_module(
            "d3d11.dll",
            r"C:\Windows\SysWOW64\d3d11.dll"
        ));
        assert!(is_system_or_core_module(
            "DXGI.DLL",
            r"C:\Windows\WinSxS\amd64_microsoft-windows-dxgi\dxgi.dll"
        ));
        // Proxy/wrapper copies in the game or a mod folder must stay visible
        // to crash attribution instead of being filtered by basename.
        assert!(!is_system_or_core_module(
            "dxgi.dll",
            r"D:\Steam\steamapps\common\Kenshi\dxgi.dll"
        ));
        assert!(!is_system_or_core_module(
            "d3d11.dll",
            r"D:\Steam\steamapps\common\Kenshi\mods\graphics\d3d11.dll"
        ));
        // Unknown path cannot prove a system copy either.
        assert!(!is_system_or_core_module("dxgi.dll", ""));
        // Game-bundled core DLLs keep the unconditional basename exclusion,
        // and ordinary plugin DLLs stay visible.
        assert!(is_system_or_core_module(
            "ogremain_x64.dll",
            r"D:\Steam\steamapps\common\Kenshi\ogremain_x64.dll"
        ));
        assert!(!is_system_or_core_module(
            "some_plugin.dll",
            r"D:\Steam\steamapps\common\Kenshi\some_plugin.dll"
        ));
    }
}
