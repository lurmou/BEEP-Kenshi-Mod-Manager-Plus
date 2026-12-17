/**
 * Multi-project allowlist registry for the Universal Feedback Gateway.
 *
 * To onboard a new repository:
 *   1. Add one entry to BUILTIN_APPS below (or set EXTRA_APPS_JSON in Cloudflare).
 *   2. Grant the shared Fine-grained GITHUB_TOKEN "Issues: Read and write" on that repo.
 *   3. Run `npx wrangler deploy`.
 */

export const BUILTIN_APPS = {
  beep: {
    name: 'BEEP Kenshi Mod Manager Plus',
    repo: 'lurmou/BEEP-Kenshi-Mod-Manager-Plus',
    relatedRepos: {
      unilang: 'lurmou/Unilang',
    },
    categoryRepoOverrides: {
      translation: 'unilang',
    },
    aiContext:
      'BEEP Kenshi Mod Manager Plus (Kenshi mod load order manager, Steam Workshop links, conflict detector, Health Center, launcher, UI, updater). Related repo "unilang": Unilang mod translation engine/extension integrated with BEEP (translation packs, missing string detection, glossary/MT).',
    faqHints:
      'Selecting the Kenshi root folder containing kenshi_x64.exe (not Mods subfolder), clicking Save before Play, enabling LinkMods for Steam mods.',
  },
  unilang: {
    name: 'Unilang',
    repo: 'lurmou/Unilang',
    relatedRepos: {
      beep: 'lurmou/BEEP-Kenshi-Mod-Manager-Plus',
    },
    categoryRepoOverrides: {},
    aiContext:
      'Unilang (universal game/mod translation engine & desktop app: PO/MO/mod string extraction, glossary, translation memory, MT providers, QA checks).',
    faqHints:
      'Configuring translation provider/API key in settings, selecting target language, or re-scanning missing strings.',
  },
  plinth: {
    name: 'Plinth Mod Manager',
    repo: 'lurmou/Plinth',
    relatedRepos: {},
    categoryRepoOverrides: {},
    aiContext:
      'Plinth (multi-game mod manager starting with Barotrauma, load order management, Steam Workshop integration, mod conflict detection).',
    faqHints: '',
  },
  limitbreak: {
    name: 'LimitBreak',
    repo: 'lurmou/limitbreak',
    relatedRepos: {},
    categoryRepoOverrides: {},
    aiContext:
      'LimitBreak (music player across mobile Flutter & desktop Tauri with Navidrome/Subsonic backend, lyrics sync, playlist import, listening rooms/voice).',
    faqHints: '',
  },
};

export function getAppRegistry(env) {
  const registry = { ...BUILTIN_APPS };
  if (env.EXTRA_APPS_JSON) {
    try {
      const extra = JSON.parse(env.EXTRA_APPS_JSON);
      if (extra && typeof extra === 'object') {
        for (const [k, v] of Object.entries(extra)) {
          if (/^[a-z0-9_-]{2,32}$/.test(k) && v && typeof v.repo === 'string' && v.repo.includes('/')) {
            registry[k] = {
              name: String(v.name || k),
              repo: String(v.repo),
              relatedRepos: v.relatedRepos && typeof v.relatedRepos === 'object' ? v.relatedRepos : {},
              categoryRepoOverrides:
                v.categoryRepoOverrides && typeof v.categoryRepoOverrides === 'object'
                  ? v.categoryRepoOverrides
                  : {},
              aiContext: String(v.aiContext || ''),
              faqHints: String(v.faqHints || ''),
            };
          }
        }
      }
    } catch {
      // Ignore malformed EXTRA_APPS_JSON
    }
  }
  return registry;
}
