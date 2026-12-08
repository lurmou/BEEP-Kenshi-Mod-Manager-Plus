// Pure Quick Sort engine: classifies uncategorized Kenshi mods into standard
// load-order categories using Steam Workshop tags, localized keywords, and
// dependency context. Leaves low-confidence/meta mods unmatched rather than guessing.

(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = exportsObj;
  }
  if (root) {
    root.BeepQuickSort = exportsObj;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function normalizeKey(name) {
    return String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
  }

  // Canonical Kenshi category rules ordered from most specific to broader roles.
  const CATEGORY_RULES = [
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

  function resolveUserCategory(categories, canonicalName) {
    if (!Array.isArray(categories) || categories.length === 0) return null;
    const targetNorm = normalizeKey(canonicalName);
    let exact = categories.find((c) => normalizeKey(c.name) === targetNorm);
    if (exact) return exact;

    // Fallback for shortened category names (e.g. "UI", "Weapons", "Races", "Overhauls")
    const shortTokens = canonicalName
      .split(/[,&/]/)
      .map((s) => normalizeKey(s))
      .filter((s) => s.length >= 2);
    exact = categories.find((c) => {
      const n = normalizeKey(c.name);
      return shortTokens.some((tok) => n === tok || (tok.length >= 4 && n.includes(tok)));
    });
    return exact || null;
  }

  function classifyMod(mod, workshopDetail, allMods, categories) {
    if (!mod || !mod.filename) return null;
    const displayName = String(mod.displayName || mod.filename || '');
    const filename = String(mod.filename || '');
    const combinedText = `${displayName} ${filename}`;

    if (META_SKIP_RE.test(combinedText)) return null;

    const tags = Array.isArray(workshopDetail?.tags)
      ? workshopDetail.tags.map((t) => String(t || '').toLowerCase().trim()).filter(Boolean)
      : [];

    for (const rule of CATEGORY_RULES) {
      const targetCat = resolveUserCategory(categories, rule.canonical);
      if (!targetCat) continue;

      // 1. Filename / display name keyword match (strong signal)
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

      // 2. Steam Workshop tag match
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

    // 3. Dependency-based patch fallback: if mod looks like a patch/add-on or depends on a
    // categorized mod without matching above, route explicit patch/fix/compat mods cleanly.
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

  function classifyModsForQuickSort(targetMods, categories, workshopDetails = {}, allMods = []) {
    const matched = [];
    const unmatched = [];
    const seen = new Set();

    for (const mod of targetMods || []) {
      if (!mod || !mod.filename || seen.has(mod.filename)) continue;
      seen.add(mod.filename);

      let wid = '';
      if (mod.source === 'steam' && mod.filePath) {
        const parts = String(mod.filePath).replace(/\\/g, '/').split('/');
        const modIdx = parts.lastIndexOf(mod.filename);
        const folderId = modIdx >= 2 ? parts[modIdx - 2] : '';
        if (/^\d+$/.test(folderId)) wid = folderId;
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

  return {
    classifyMod,
    classifyModsForQuickSort,
    resolveUserCategory,
  };
}));
