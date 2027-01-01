// Pure Quick Sort engine: classifies uncategorized Kenshi mods into standard
// load-order categories using Steam Workshop tags, localized keywords, and
// dependency context.
import type { CategoryItem, ModItem, QuickSortHit, QuickSortResult, WorkshopDetail } from './types';

interface CategoryRule {
  canonical: string;
  tags: string[];
  re: RegExp;
  label: string;
}

function normalizeKey(name: string | null | undefined): string {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
}

const CATEGORY_RULES: readonly CategoryRule[] = [
  {
    canonical: 'Translations',
    tags: ['translation', 'translations', 'localization'],
    re: /(?:汉化|中文版|简体中文|繁体中文|译本|翻译|[\[\(._\-\s](?:cn|chs|cht|zh|zh-cn|jp|kr|ru)[\]\)._\-\s]|(?:_cn|_chs|_cht|\.cn|\.chs|\.cht)$|\b(?:chinese|translation|translations|localization|localized)\b|^unilang_.*_patch\.mod$)/i,
    label: 'CN/Translation',
  },
  {
    canonical: 'Animations',
    tags: ['animations', 'animation'],
    re: /\b(?:animation|animations|mca|martial\s*arts?|stance|stances|combat\s*move\w*)\b|动画|动作/i,
    label: 'Animations',
  },
  {
    canonical: 'Patches',
    tags: ['patch', 'patches'],
    re: /\b(?:compat|compatibility|patch|patcher|bugfix|bug\s*fix|fixes|fix)\b|兼容|补丁|修复/i,
    label: 'Patch/Compat',
  },
  {
    canonical: 'UI, Graphics, Performance',
    tags: ['ui', 'graphical', 'graphics', 'performance'],
    re: /\b(?:ui|hud|dark\s*ui|nice\s*map|map|font|fonts|texture|textures|compressed|reshade|shader|water\s*optimizer|particle\w*|weather|lighting|fps|performance|camera)\b|界面|字体|地图|画质|光影|性能优化/i,
    label: 'UI/Graphics/FPS',
  },
  {
    canonical: 'New Races & Race Edits',
    tags: ['races', 'race', 'characters', 'character'],
    re: /\b(?:race|races|jrpg|nude|hair|hairs|face|faces|body|bodies|skin|skins|beauty|skeletons?|hive|hiver|shek|scorchlander|greenlander|cosmetic)\b|种族|发型|捏脸|体形|身形|美化/i,
    label: 'Races/Appearance',
  },
  {
    canonical: 'Animals',
    tags: ['creatures', 'animals', 'creature', 'animal'],
    re: /\b(?:animal|animals|beast|beasts|bonedog|garru|pack\s*bull|beak\s*thing|creature|creatures|tame\s*beast\w*|pets?)\b|动物|野兽|宠物|驯兽/i,
    label: 'Animals/Creatures',
  },
  {
    canonical: 'Game Starts',
    tags: ['starts', 'new starts', 'game starts'],
    re: /\b(?:game\s*start\w*|new\s*start\w*|starts?|scenario\w*|wanderer|nobodies)\b|开局/i,
    label: 'Game Starts',
  },
  {
    canonical: 'Buildings',
    tags: ['buildings', 'building'],
    re: /\b(?:building|buildings|interior|interiors|furniture|house|houses|wall|walls|gate|gates|outpost|camp|storage\s*box|turret\w*)\b|建筑|家具|城墙|哨站/i,
    label: 'Buildings',
  },
  {
    canonical: 'Armor & Weapons',
    tags: ['weapons', 'clothing/armour', 'armour', 'armor', 'weapon'],
    re: /\b(?:weapon|weapons|armor|armour|katana|sabre|saber|sword|swords|blade|nodachi|crossbow|backpack|clothing|clothes|helmet|boots|hat|gear|equipment)\b|武器|护甲|防具|装备|背包|刀剑|服饰/i,
    label: 'Armor/Weapons',
  },
  {
    canonical: 'Overhauls & World Changes',
    tags: ['total overhaul', 'overhaul', 'world changes'],
    re: /\b(?:overhaul|reactive\s*world|universal\s*wasteland|uwe|genesis|kaizo|living\s*world|world\s*state|project\s*kathun|age\s*of\s*blood)\b|大型改造|世界改造|大修/i,
    label: 'Overhaul/World',
  },
  {
    canonical: 'Faction Edits & Additions',
    tags: ['factions', 'faction', 'npcs'],
    re: /\b(?:faction|factions|recruit|recruits|recruitable|prisoner\w*|squad\s*limit|256\s*squad|guild|mercenary|dialogue|npc|bounty|slaver)\b|阵营|招募|俘虏|雇佣兵|人数上限/i,
    label: 'Factions/NPCs',
  },
  {
    canonical: 'Economy',
    tags: ['economy', 'items', 'gameplay'],
    re: /\b(?:economy|shop|shops|shopkeeper|trade|trader|merchant|vendor|money|cats|stackable|weight|food|ration|farming|mine|mining|craft\w*)\b|经济|商店|商人|交易|堆叠|食物|耕种|制造/i,
    label: 'Economy/Craft',
  },
];

const META_SKIP_RE = /\bbeep\s*kenshi\s*mod\s*manager\b/i;

export function resolveUserCategory(
  categories: readonly CategoryItem[] | null | undefined,
  canonicalName: string,
): CategoryItem | null {
  if (!Array.isArray(categories) || categories.length === 0) return null;
  const targetNorm = normalizeKey(canonicalName);
  let exact = categories.find((c) => normalizeKey(c.name) === targetNorm);
  if (exact) return exact;

  const segments = canonicalName.split(/[,&/]/);
  const shortTokens = segments.map((s) => normalizeKey(s)).filter((s) => s.length >= 2);
  exact = categories.find((c) => shortTokens.includes(normalizeKey(c.name)));
  if (exact) return exact;

  // Shortened renames of a multi-word canonical name ("Starts" for
  // "Game Starts", "Races" for "New Races & Race Edits", singular
  // "Animation" for "Animations") match no comma/ampersand segment above,
  // which silently disabled the whole rule. Accept a user name whose
  // stemmed words form a contiguous run of the canonical words, provided
  // it carries at least one distinctive word — generic fragments alone
  // ("Edits", "Game", "New") must not claim a category.
  const canonicalWords = stemmedWords(canonicalName);
  const shortened = categories.find((c) => {
    const userWords = stemmedWords(c.name);
    if (userWords.length === 0 || userWords.every((w) => GENERIC_CATEGORY_WORDS.has(w))) {
      return false;
    }
    for (let i = 0; i + userWords.length <= canonicalWords.length; i += 1) {
      if (userWords.every((w, j) => canonicalWords[i + j] === w)) return true;
    }
    return false;
  });
  if (shortened) return shortened;

  // Decorated names ("01 - Translations", "My Armor Mods") as the weakest
  // tier: a whole segment must appear as a contiguous whole-word run in
  // the user name. The previous raw substring test let "Armored Vehicles"
  // and "Weaponsmith" claim Armor & Weapons, "Not Translations" claim
  // Translations, and any such weak match listed first shadow a later
  // exact segment alias ("Graphics Tweaks" over "UI"). A negation word
  // directly before the run ("Not/No/Anti Translations") rejects it.
  const segmentWords = segments
    .map((seg) => rawWords(seg))
    .filter((words) => words.length > 0 && words.join('').length >= 4);
  return (
    categories.find((c) => {
      const userWords = rawWords(c.name);
      return segmentWords.some((words) => {
        for (let i = 0; i + words.length <= userWords.length; i += 1) {
          if (!words.every((w, j) => userWords[i + j] === w)) continue;
          if (i > 0 && NEGATION_WORDS.has(userWords[i - 1])) continue;
          return true;
        }
        return false;
      });
    }) || null
  );
}

const NEGATION_WORDS = new Set(['not', 'no', 'non', 'anti']);

function rawWords(name: string | null | undefined): string[] {
  return String(name || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const GENERIC_CATEGORY_WORDS = new Set(['new', 'game', 'edit', 'addition', 'change']);

function stemmedWords(name: string | null | undefined): string[] {
  return String(name || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => {
      if (w.length > 4 && /(?:ch|sh|ss|x|z)es$/.test(w)) return w.slice(0, -2);
      if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
      return w;
    });
}

export function classifyMod(
  mod: ModItem | null | undefined,
  workshopDetail: WorkshopDetail | null | undefined,
  allMods: readonly ModItem[] | null | undefined,
  categories: readonly CategoryItem[] | null | undefined,
): QuickSortHit | null {
  if (!mod || !mod.filename) return null;
  const displayName = String(mod.displayName || mod.filename || '');
  const filename = String(mod.filename || '');
  const combinedText = `${displayName} ${filename}`;

  if (META_SKIP_RE.test(combinedText)) return null;

  for (const rule of CATEGORY_RULES) {
    const targetCat = resolveUserCategory(categories, rule.canonical);
    if (!targetCat) continue;

    const kwMatch = combinedText.match(rule.re);
    if (kwMatch) {
      return {
        filename,
        displayName: mod.displayName || mod.filename,
        targetCatId: targetCat.id,
        targetCatName: targetCat.name,
        reasonType: 'keyword',
        reasonDetail: kwMatch[0].trim(),
      };
    }

    const matchedTag = (workshopDetail?.tags || []).find((origTag) => {
      const low = String(origTag || '').toLowerCase().trim();
      return rule.tags.includes(low);
    });
    if (matchedTag) {
      return {
        filename,
        displayName: mod.displayName || mod.filename,
        targetCatId: targetCat.id,
        targetCatName: targetCat.name,
        reasonType: 'tag',
        reasonDetail: String(matchedTag).trim(),
      };
    }
  }

  const deps = Array.isArray(mod.dependencies) ? mod.dependencies : [];
  if (deps.length > 0 && Array.isArray(allMods)) {
    const lowerDeps = deps.map((d) => String(d || '').toLowerCase());
    const patchCat = resolveUserCategory(categories, 'Patches');
    if (patchCat && /\b(?:addon|add-on|compat|patch|fix)\b|补丁|扩展/i.test(combinedText)) {
      const depMod = allMods.find((m) => lowerDeps.includes(String(m.filename || '').toLowerCase()));
      if (depMod) {
        return {
          filename,
          displayName: mod.displayName || mod.filename,
          targetCatId: patchCat.id,
          targetCatName: patchCat.name,
          reasonType: 'dependency',
          reasonDetail: depMod.filename,
        };
      }
    }
  }

  return null;
}

// Steam installs workshop items as
// steamapps/workshop/content/<appid>/<workshopId>/<file>.mod, so the id is
// the segment after the appid — taking a fixed offset from the filename
// lands on the appid itself (233860) for the standard layout. Parse the
// structure instead; fall back to a numeric parent folder for
// non-standard layouts, then to the mod URL at the call site.
export function workshopIdFromPath(
  filePath: string,
  filename: string,
  numericParentFallback = true,
): string {
  const parts = String(filePath || '').replace(/\\/g, '/').split('/');
  for (let i = 0; i + 3 < parts.length; i += 1) {
    if (
      parts[i].toLowerCase() === 'workshop' &&
      parts[i + 1].toLowerCase() === 'content' &&
      /^\d+$/.test(parts[i + 2]) &&
      /^\d+$/.test(parts[i + 3])
    ) {
      return parts[i + 3];
    }
  }
  if (!numericParentFallback) return '';
  const modIdx = parts.lastIndexOf(filename);
  const parent = modIdx >= 1 ? parts[modIdx - 1] : '';
  const grandparent = modIdx >= 2 ? parts[modIdx - 2].toLowerCase() : '';
  // A numeric parent directly under content/ is the appid, not an item id.
  if (grandparent === 'content') return '';
  return /^\d+$/.test(parent) ? parent : '';
}

export function classifyModsForQuickSort(
  targetMods: readonly ModItem[] | null | undefined,
  categories: readonly CategoryItem[] | null | undefined,
  workshopDetails: Record<string, WorkshopDetail> = {},
  allMods: readonly ModItem[] = [],
): QuickSortResult {
  const matched: QuickSortHit[] = [];
  const unmatched: Array<{ filename: string; displayName: string }> = [];
  const seen = new Set<string>();

  for (const mod of targetMods || []) {
    if (!mod || !mod.filename || seen.has(mod.filename)) continue;
    seen.add(mod.filename);

    let wid = '';
    if (mod.source === 'steam' && mod.filePath) {
      wid = workshopIdFromPath(mod.filePath, mod.filename);
    }
    if (!wid && mod.url) {
      const m = String(mod.url).match(/[?&]id=(\d+)/);
      if (m) wid = m[1];
    }

    const detail = wid ? workshopDetails[wid] : null;
    const hit = classifyMod(mod, detail, allMods, categories);
    if (hit) {
      matched.push(hit);
    } else {
      unmatched.push({
        filename: mod.filename,
        displayName: mod.displayName || mod.filename,
      });
    }
  }

  return { matched, unmatched };
}
