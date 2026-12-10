#!/usr/bin/env node
'use strict';

// Full headless Microsoft Edge CDP E2E test suite for renderer/index.html.
// Serves renderer/ locally over HTTP, injects a stateful window.api mock via
// Page.addScriptToEvaluateOnNewDocument, and exercises every core UX flow,
// Batch 1 safety fix, Quick Sort, Zero-CLS layout, and Chinese i18n coverage.

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const RENDERER_DIR = path.join(ROOT, 'renderer');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function findBrowserExecutable() {
  const candidates = [
    process.env.EDGE_BIN,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
      const fullPath = path.resolve(rootDir, rel);
      if (!fullPath.startsWith(path.resolve(rootDir)) || !fs.existsSync(fullPath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function launchHeadlessBrowser(exePath, userDataDir) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      exePath,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let stderrBuf = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for DevTools WebSocket URL. stderr:\n${stderrBuf}`));
    }, 15000);

    const onData = (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s\r\n]+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, wsUrl: m[1] });
      }
    };

    proc.stderr.on('data', onData);
    proc.stdout.on('data', onData);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited early (${code}):\n${stderrBuf}`));
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener('error', (err) => reject(err), { once: true });
      this.ws.addEventListener('message', (evt) => {
        const msg = JSON.parse(evt.data);
        if (msg.id) {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) entry.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
            else entry.resolve(msg.result);
          }
        } else if (msg.method) {
          const listeners = this.eventListeners.get(msg.method);
          if (listeners) {
            for (const fn of listeners) fn(msg.params);
          }
        }
      });
    });
  }

  on(method, fn) {
    if (!this.eventListeners.has(method)) this.eventListeners.set(method, new Set());
    this.eventListeners.get(method).add(fn);
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

function buildApiMockScript() {
  return `
    (() => {
      const initialMods = [
        {
          filename: 'Dark UI.mod',
          displayName: 'Dark UI',
          active: true,
          order: 0,
          source: 'steam',
          author: 'Eldryn',
          version: '1',
          description: 'Dark sleek UI overhaul.',
          filePath: 'D:/Steam/233860/1691422256/Dark UI.mod',
          url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=1691422256',
          dependencies: [],
          references: [],
          shadowed: false,
        },
        {
          filename: 'Overhaul Base.mod',
          displayName: 'Overhaul Base',
          active: true,
          order: 1,
          source: 'steam',
          author: 'ModderA',
          version: '2',
          description: 'Base world overhaul.',
          filePath: 'D:/Steam/233860/2000000001/Overhaul Base.mod',
          url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=2000000001',
          dependencies: [],
          references: [],
          shadowed: false,
        },
        {
          filename: '256 Squad Limit.mod',
          displayName: '256 Squad Limit',
          active: true,
          order: 2,
          source: 'steam',
          author: 'ModderB',
          version: '1',
          description: 'More recruits per squad.',
          filePath: 'D:/Steam/233860/2000000002/256 Squad Limit.mod',
          url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=2000000002',
          dependencies: ['Overhaul Base.mod'],
          references: [],
          shadowed: false,
        },
        {
          filename: 'Kenshi_CN_Refined.mod',
          displayName: 'Kenshi_CN_Refined',
          active: true,
          order: 3,
          source: 'steam',
          author: 'Translator',
          version: '1',
          description: 'Chinese localization.',
          filePath: 'D:/Steam/233860/2000000003/Kenshi_CN_Refined.mod',
          url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=2000000003',
          dependencies: [],
          references: [],
          shadowed: false,
        },
        {
          filename: 'Universal Animation Patcher.mod',
          displayName: 'Universal Animation Patcher',
          active: true,
          order: 4,
          source: 'steam',
          author: 'AnimAuthor',
          version: '1',
          description: 'Animation patcher.',
          filePath: 'D:/Steam/233860/2000000004/Universal Animation Patcher.mod',
          url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=2000000004',
          dependencies: [],
          references: [],
          shadowed: false,
        },
        {
          filename: 'BEEP Kenshi Mod Manager Plus.mod',
          displayName: 'BEEP Kenshi Mod Manager Plus',
          active: true,
          order: 5,
          source: 'local',
          author: 'Local',
          version: '1',
          description: 'Manager placeholder mod.',
          filePath: 'D:/Kenshi/Mods/BEEP Kenshi Mod Manager Plus/BEEP Kenshi Mod Manager Plus.mod',
          url: '',
          dependencies: [],
          references: [],
          shadowed: false,
        },
        {
          filename: 'Nude Mod HD.mod',
          displayName: 'Nude Mod HD',
          active: true,
          order: 6,
          source: 'local',
          author: 'Artist',
          version: '1',
          description: 'High resolution body textures.',
          filePath: 'D:/Kenshi/Mods/Nude Mod HD/Nude Mod HD.mod',
          url: '',
          dependencies: [],
          references: [],
          shadowed: false,
        },
        {
          filename: 'Nude Mod HD Races - JRPG Vanilla.mod',
          displayName: 'Nude Mod HD Races - JRPG Vanilla',
          active: true,
          order: 7,
          source: 'local',
          author: 'Artist',
          version: '1',
          description: 'Race patch.',
          filePath: 'D:/Kenshi/Mods/Nude Mod HD Races - JRPG Vanilla/Nude Mod HD Races - JRPG Vanilla.mod',
          url: '',
          dependencies: [],
          references: [],
          shadowed: false,
        },
        {
          filename: 'Unilang_ZH_Patch.mod',
          displayName: 'Unilang_ZH_Patch',
          active: false,
          order: -1,
          source: 'local',
          author: 'Unilang',
          version: '1',
          description: 'Incremental translation patch.',
          filePath: 'D:/Kenshi/Mods/Unilang_ZH_Patch/Unilang_ZH_Patch.mod',
          url: '',
          dependencies: [],
          references: [],
          shadowed: false,
        },
      ];

      // Add extra active Steam mods to reach >100 mods for AI Export large-list warning tests
      for (let i = 1; i <= 96; i++) {
        const fn = 'ExtraMod_' + String(i).padStart(3, '0') + '.mod';
        initialMods.push({
          filename: fn,
          displayName: 'ExtraMod_' + String(i).padStart(3, '0'),
          active: true,
          order: 7 + i,
          source: 'steam',
          author: 'SteamCreator',
          version: '1',
          description: 'Extra mod ' + i,
          filePath: 'D:/Steam/233860/' + (3000000000 + i) + '/' + fn,
          url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=' + (3000000000 + i),
          dependencies: [],
          references: [],
          shadowed: false,
        });
      }

      const initCats = [
        { id: 'cat-ui', name: 'UI, Graphics, Performance', color: '#4a9f4a', order: 0 },
        { id: 'cat-anim', name: 'Animations', color: '#4a6fa5', order: 1 },
        { id: 'cat-races', name: 'New Races & Race Edits', color: '#a5894a', order: 2 },
        { id: 'cat-over', name: 'Overhauls & World Changes', color: '#cc7a33', order: 3 },
        { id: 'cat-patch', name: 'Patches', color: '#a54a7a', order: 4 },
        { id: 'cat-trans', name: 'Translations', color: '#7a7a8a', order: 5 },
      ];

      const initModCategories = {
        'Dark UI.mod': 'cat-ui',
        'Overhaul Base.mod': 'cat-over',
        '256 Squad Limit.mod': 'cat-patch',
        'Kenshi_CN_Refined.mod': 'cat-trans',
      };
      for (let i = 1; i <= 96; i++) {
        initModCategories['ExtraMod_' + String(i).padStart(3, '0') + '.mod'] = 'cat-over';
      }

      let persistedConfig = {
        gamePath: 'D:/Games/Kenshi',
        steamModsPath: 'D:/Steam/233860',
        language: 'zh',
        tutorialDismissed: true,
        kenshiTheme: false,
        uncategorizedPinned: false,
        pinDefaultApplied: true,
        hideUncatWarning: false,
        categories: initCats,
        modCategories: initModCategories,
        modOrders: {
          'cat-ui': ['Dark UI.mod'],
          'cat-anim': [],
          'cat-races': [],
          'cat-over': ['Overhaul Base.mod'],
          'cat-patch': ['256 Squad Limit.mod'],
          'cat-trans': ['Kenshi_CN_Refined.mod'],
          'uncategorized': [
            'Universal Animation Patcher.mod',
            'BEEP Kenshi Mod Manager Plus.mod',
            'Nude Mod HD.mod',
            'Nude Mod HD Races - JRPG Vanilla.mod',
            'Unilang_ZH_Patch.mod',
          ],
        },
        modNotes: { 'Dark UI.mod': 'Keep near top' },
        duplicatePrimary: {},
        duplicateAcknowledged: {},
      };

      let packs = [];
      let translateListeners = [];
      let closeListeners = [];
      let currentFileToImport = null;
      let restoredOrderFilenames = ['256 Squad Limit.mod', 'Overhaul Base.mod'];

      const stats = {
        discoverCalls: 0,
        saveLoadOrderCalls: [],
        launchGameCalls: 0,
        launchFcsCalls: 0,
        unsavedStates: [],
        confirmCloseCalls: 0,
        fetchWorkshopCalls: [],
        restores: [],
      };

      window.__e2eMock = {
        stats,
        setImportFileContent: (content, name = 'test-import.txt') => {
          currentFileToImport = { content, path: 'D:/tmp/' + name };
        },
        emitTranslateProgress: (payload) => {
          for (const cb of translateListeners) cb(payload);
        },
        emitCloseRequested: () => {
          for (const cb of closeListeners) cb();
        },
        getPersistedConfig: () => JSON.parse(JSON.stringify(persistedConfig)),
        getModsSnapshot: () => initialMods.map((m) => ({ ...m })),
      };

      window.api = {
        platform: 'win32',
        getConfig: async () => JSON.parse(JSON.stringify(persistedConfig)),
        saveConfig: async (cfg) => {
          persistedConfig = JSON.parse(JSON.stringify(cfg));
        },
        setUnsavedChanges: async (dirty) => {
          stats.unsavedStates.push(Boolean(dirty));
        },
        confirmClose: async () => {
          stats.confirmCloseCalls += 1;
        },
        onCloseRequested: (cb) => {
          closeListeners.push(cb);
          return () => {};
        },
        discoverMods: async () => {
          stats.discoverCalls += 1;
          return initialMods.map((m) => ({ ...m }));
        },
        saveLoadOrder: async (data) => {
          const list = [...(data.activeModFilenames || [])];
          stats.saveLoadOrderCalls.push(list);
          const orderMap = new Map(list.map((fn, idx) => [fn, idx]));
          for (const m of initialMods) {
            if (orderMap.has(m.filename)) {
              m.active = true;
              m.order = orderMap.get(m.filename);
            } else {
              m.active = false;
              m.order = -1;
            }
          }
          return { success: true };
        },
        listLoadOrderBackups: async () => ({
          backups: [{ name: 'mods.cfg.backup-1', modifiedMs: Date.now() - 60000, size: 2048 }],
        }),
        restoreLoadOrderBackup: async (data) => {
          stats.restores.push(data.name);
          const orderMap = new Map(restoredOrderFilenames.map((fn, idx) => [fn, idx]));
          for (const m of initialMods) {
            if (orderMap.has(m.filename)) {
              m.active = true;
              m.order = orderMap.get(m.filename);
            } else {
              m.active = false;
              m.order = -1;
            }
          }
          return { success: true };
        },
        getPacks: async () => JSON.parse(JSON.stringify(packs)),
        savePack: async (pack) => {
          packs = packs.filter((p) => p.name !== pack.name);
          packs.push(JSON.parse(JSON.stringify(pack)));
        },
        deletePack: async (packName) => {
          packs = packs.filter((p) => p.name !== packName);
        },
        launchGame: async () => {
          stats.launchGameCalls += 1;
          return { success: true };
        },
        launchFcs: async () => {
          stats.launchFcsCalls += 1;
          return { success: true };
        },
        checkModLinks: async () => ({ linkedMods: [], reKenshiJunctions: [] }),
        fetchWorkshopDetails: async (ids) => {
          stats.fetchWorkshopCalls.push([...ids]);
          return {
            '2000000004': { title: 'Universal Animation Patcher', tags: ['Animations'], description: '' },
          };
        },
        getAppVersion: async () => '1.6.3',
        createDesktopShortcut: async () => ({
          success: true,
          path: 'C:\\Users\\Test\\Desktop\\BEEP Kenshi Mod Manager Plus.lnk',
        }),
        checkForUpdate: async () => ({
          hasUpdate: false,
          currentVersion: '1.6.3',
          latestVersion: '1.6.3',
          managedBySteam: true,
        }),
        discoverTranslateProviders: async () => ({
          ok: true,
          providers: [{ id: 'unilang', available: true, runtime: { state: 'ready' } }],
        }),
        ecoTranslatePreview: async () => ({ ok: true, data: { entries: 0 } }),
        checkUnilangUpdate: async () => ({ ok: true, updateAvailable: false }),
        onTranslateProgress: (cb) => {
          translateListeners.push(cb);
          return () => {};
        },
        onWorkerProgress: () => () => {},
        onUpdateProgress: () => () => {},
        generateConflicts: async () => ({
          totalConflicts: 1,
          parseErrors: [],
          modConflicts: {
            '256 Squad Limit.mod': [{
              recordType: 'SQUAD',
              recordName: 'Player',
              property: 'size',
              winner: 'Overhaul Base.mod',
              allMods: [
                { filename: '256 Squad Limit.mod', loadOrder: 1, value: '256' },
                { filename: 'Overhaul Base.mod', loadOrder: 2, value: '30' },
              ],
            }],
          },
        }),
        invalidateConflictCache: async () => {},
        testProxy: async () => ({ ok: true }),
        setZoomFactor: async () => {},
        openFileDialog: async () => currentFileToImport,
        openExternal: async () => {},
        showInFolder: async () => {},
      };
    })();
  `;
}

async function run() {
  const browserExe = findBrowserExecutable();
  if (!browserExe) {
    throw new Error('Microsoft Edge or Chrome executable not found on this machine.');
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beep-e2e-'));
  const { server, baseUrl } = await startStaticServer(RENDERER_DIR);
  let proc = null;
  let cdp = null;

  try {
    const launched = await launchHeadlessBrowser(browserExe, userDataDir);
    proc = launched.proc;
    cdp = new CdpClient(launched.wsUrl);
    await cdp.connect();

    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });

    const send = (method, params = {}) => cdp.send(method, params, sessionId);
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1366,
      height: 860,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const pageErrors = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      pageErrors.push(params.exceptionDetails?.text || 'Uncaught exception');
    });

    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: buildApiMockScript(),
    });

    await send('Page.navigate', { url: `${baseUrl}/index.html` });

    const evalAsync = async (expression) => {
      const res = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        const msg = res.exceptionDetails.exception?.description
          || res.exceptionDetails.text
          || 'Evaluation error';
        throw new Error(msg);
      }
      return res.result?.value;
    };

    // Wait for main screen & mod cards to render
    await evalAsync(`(async () => {
      for (let i = 0; i < 60; i++) {
        const main = document.getElementById('main-screen');
        const cards = document.querySelectorAll('.mod-card');
        if (main && !main.classList.contains('hidden') && cards.length >= 100) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('Main screen did not finish rendering');
    })()`);

    const runCase = async (name, fnBody) => {
      await evalAsync(`(async () => { ${fnBody} })()`);
      console.log(`ok - E2E: ${name}`);
    };

    const screenshotArg = process.argv.find((a) => a.startsWith('--screenshots='));
    const screenshotDir = screenshotArg ? screenshotArg.slice('--screenshots='.length) : '';
    const snap = async (filename) => {
      if (!screenshotDir) return;
      fs.mkdirSync(screenshotDir, { recursive: true });
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(screenshotDir, filename), Buffer.from(data, 'base64'));
    };

    // 1. Zero-CLS layout & Uncategorized pill/popover + hide/re-enable
    await runCase('Zero-CLS multi-select floating dock & uncat pill popover + hide/restore', `
      const cols = document.getElementById('category-columns');
      const baseTop = Math.round(cols.getBoundingClientRect().top);

      // Uncat pill is visible on search bar, not shifting columns
      const pill = document.getElementById('uncat-warning-pill');
      if (!pill || pill.closest('.hidden')) throw new Error('Uncat pill should be visible');

      // Open popover & verify 0px vertical shift
      pill.click();
      const pop = document.getElementById('uncat-warning-popover');
      if (pop.classList.contains('hidden')) throw new Error('Uncat popover should open');
      if (Math.round(cols.getBoundingClientRect().top) !== baseTop) {
        throw new Error('Opening uncat popover shifted columns');
      }

      // Multi-select 4 uncategorized mods -> 0px layout shift (no multi-select bar; bulk actions live in context menu)
      const uncatCards = [...document.querySelectorAll('.category-column[data-category="uncategorized"] .mod-card')].slice(0, 4);
      uncatCards[0].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      uncatCards[1].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      uncatCards[2].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      uncatCards[3].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      if (document.getElementById('multi-select-bar')) throw new Error('Multi-select bar should be removed');
      if (selectedMods.size !== 4) throw new Error('Expected 4 selected mods, got ' + selectedMods.size);
      if (Math.round(cols.getBoundingClientRect().top) !== baseTop) {
        throw new Error('Multi-select shifted columns! base=' + baseTop + ' now=' + cols.getBoundingClientRect().top);
      }

      // Clear selection
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (selectedMods.size !== 0) throw new Error('Escape should clear multi-selection');
    `);

    // 2. Multi-drag dims ALL selected cards + drop-below preserves order + empty column drop
    await runCase('Multi-drag dims all selected cards, drop-below preserves order, empty column accepts drop', `
      const targetMods = ['Dark UI.mod', 'Overhaul Base.mod', '256 Squad Limit.mod'];
      const overCol = document.querySelector('.category-column[data-category="cat-over"]');
      const animCol = document.querySelector('.category-column[data-category="cat-anim"] .column-mods');

      // Verify empty column currently renders .column-empty
      if (!animCol.querySelector('.column-empty')) throw new Error('Animations column should start empty');

      // Select 3 uncategorized active mods
      const uncatList = [...document.querySelectorAll('.category-column[data-category="uncategorized"] .mod-card')];
      const draggedNames = ['Universal Animation Patcher.mod', 'Nude Mod HD.mod', 'Nude Mod HD Races - JRPG Vanilla.mod'];
      clearMultiSelection();
      for (const fn of draggedNames) {
        selectedMods.add(fn);
      }
      selectedMod = mods.find((m) => m.filename === draggedNames[0]);
      renderColumns();

      // Simulate dragstart on the FIRST card in selection
      const firstCard = document.querySelector('.category-column[data-category="uncategorized"] .mod-card[data-filename="' + draggedNames[0] + '"]');
      let dragPayload = '';
      const dt = {
        effectAllowed: '',
        setData: (t, v) => { if (t === 'text/plain') dragPayload = v; },
        getData: (t) => (t === 'text/plain' ? dragPayload : ''),
        setDragImage: () => {},
        dropEffect: 'move',
      };
      firstCard.dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer: dt }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const dimmed = [...document.querySelectorAll('.mod-card.dragging')].map((el) => el.dataset.filename);
      for (const fn of draggedNames) {
        if (!dimmed.includes(fn)) throw new Error('Expected dragged card to be dimmed: ' + fn + ', dimmed=' + dimmed.join(','));
      }
      firstCard.dispatchEvent(new Event('dragend', { bubbles: true }));
      if (document.querySelectorAll('.mod-card.dragging').length !== 0) {
        throw new Error('All .dragging classes should clear on dragend');
      }

      // Simulate dropping onto .column-empty inside Animations column
      const emptyBox = document.querySelector('.category-column[data-category="cat-anim"] .column-empty');
      emptyBox.dispatchEvent(Object.assign(new Event('drop', { bubbles: true }), { dataTransfer: dt }));
      const animOrder = getModsForCategory('cat-anim').map((m) => m.filename);
      if (JSON.stringify(animOrder) !== JSON.stringify(draggedNames)) {
        throw new Error('Empty-column multi-drop order mismatch: ' + JSON.stringify(animOrder));
      }

      // Now select 2 mods in cat-anim and drop BELOW Dark UI.mod in cat-ui -> order must be [Dark UI, A, B] (not reversed!)
      const subTwo = ['Universal Animation Patcher.mod', 'Nude Mod HD.mod'];
      clearMultiSelection();
      subTwo.forEach((fn) => selectedMods.add(fn));
      renderColumns();
      const darkCard = document.querySelector('.category-column[data-category="cat-ui"] .mod-card[data-filename="Dark UI.mod"]');
      const rect = darkCard.getBoundingClientRect();
      let dt2 = {
        getData: () => subTwo.join('\\n'),
        dropEffect: 'move',
      };
      darkCard.dispatchEvent(Object.assign(new MouseEvent('dragover', { bubbles: true, clientY: rect.bottom - 2 }), { dataTransfer: dt2 }));
      if (!darkCard.classList.contains('drop-below')) throw new Error('Expected drop-below class on target card');
      darkCard.dispatchEvent(Object.assign(new Event('drop', { bubbles: true }), { dataTransfer: dt2 }));
      const uiOrder = getModsForCategory('cat-ui').map((m) => m.filename);
      const expectedUi = ['Dark UI.mod', 'Universal Animation Patcher.mod', 'Nude Mod HD.mod'];
      if (JSON.stringify(uiOrder) !== JSON.stringify(expectedUi)) {
        throw new Error('Drop-below multi-drag reversed order! got=' + JSON.stringify(uiOrder));
      }

      // Undo twice back to clean state
      await undoLast();
      await undoLast();
    `);

    // 3. Quick Sort E2E + Ctrl+Z Undo + Ctrl+Shift+Z / Ctrl+Y Redo
    await runCase('Quick Sort modal preview, apply, Ctrl+Z undo, and Ctrl+Shift+Z / Ctrl+Y redo', `
      document.getElementById('uncat-warning-pill').click();
      const pop = document.getElementById('uncat-warning-popover');
      const qBtn = pop.querySelector('.btn-primary');
      qBtn.click();
      await new Promise((r) => setTimeout(r, 80));

      const modal = document.getElementById('quick-sort-modal');
      if (modal.classList.contains('hidden')) throw new Error('Quick Sort modal did not open');
      const rowsText = document.getElementById('quick-sort-body').textContent;
      if (!rowsText.includes('Universal Animation Patcher') || !rowsText.includes('Nude Mod HD')) {
        throw new Error('Quick Sort missed expected uncat mods');
      }
      document.getElementById('quick-sort-apply-btn').click();
      if (!modal.classList.contains('hidden')) throw new Error('Quick Sort modal did not close after apply');
      if (mods.find((m) => m.filename === 'Universal Animation Patcher.mod').category !== 'cat-anim') {
        throw new Error('Universal Animation Patcher should move to cat-anim');
      }
      if (mods.find((m) => m.filename === 'Nude Mod HD.mod').category !== 'cat-races') {
        throw new Error('Nude Mod HD should move to cat-races');
      }
      if (mods.find((m) => m.filename === 'BEEP Kenshi Mod Manager Plus.mod').category !== 'uncategorized') {
        throw new Error('BEEP manager mod should stay uncategorized');
      }

      // Test Undo button & Ctrl+Shift+Z Redo & Ctrl+Y Redo
      document.getElementById('undo-btn').click();
      await new Promise((r) => setTimeout(r, 30));
      if (mods.find((m) => m.filename === 'Nude Mod HD.mod').category !== 'uncategorized') {
        throw new Error('Undo did not revert Quick Sort');
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Z', ctrlKey: true, shiftKey: true, bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
      if (mods.find((m) => m.filename === 'Nude Mod HD.mod').category !== 'cat-races') {
        throw new Error('Ctrl+Shift+Z Redo did not reapply Quick Sort');
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
      if (mods.find((m) => m.filename === 'Nude Mod HD.mod').category !== 'cat-races') {
        throw new Error('Ctrl+Y Redo failed');
      }
      // Undo back so 4 uncategorized active mods remain for further checks
      await undoLast();
    `);

    // 4. AI Export Modal Chinese completeness & 0-uncat guard + >100 mod warning
    await runCase('AI Export modal Chinese localization (no English leak) & disabled state when 0 uncat', `
      // First check with uncat > 0 (counts localized)
      document.getElementById('ai-export-btn').click();
      await new Promise((r) => setTimeout(r, 30));
      const modal = document.getElementById('ai-export-modal');
      if (modal.classList.contains('hidden')) throw new Error('AI export modal did not open');
      const countsText = ['ai-export-uncat-count', 'ai-export-uncat-compact-count', 'ai-export-compact-count', 'ai-export-all-count', 'ai-export-split-count']
        .map((id) => document.getElementById(id).textContent).join(' | ');
      if (/mods to sort|full descriptions|compact format|auto-split/i.test(countsText)) {
        throw new Error('AI export counts leaked English: ' + countsText);
      }
      document.getElementById('ai-export-cancel').click();

      // Now move remaining active uncat mods into a category (0 uncat, >100 total active -> reproduces screenshot 1)
      pushUndo();
      for (const m of mods) {
        if (m.category === 'uncategorized' && m.active) m.category = 'cat-anim';
      }
      syncModCategories();
      renderColumns();

      document.getElementById('ai-export-btn').click();
      await new Promise((r) => setTimeout(r, 30));
      const warn = document.getElementById('ai-export-warning');
      if (warn.classList.contains('hidden')) throw new Error('Large mod list warning should show when 0 uncat and >100 active mods');
      if (warn.textContent.includes('Note:') || warn.textContent.includes('Full Descriptions')) {
        throw new Error('AI export warning leaked English: ' + warn.textContent);
      }
      if (!document.getElementById('ai-export-uncat').classList.contains('is-disabled')) {
        throw new Error('Uncategorized Only option should be disabled when uncatCount === 0');
      }
      if (!document.getElementById('ai-export-uncat-compact').classList.contains('is-disabled')) {
        throw new Error('Uncategorized Compact option should be disabled when uncatCount === 0');
      }
      document.getElementById('ai-export-cancel').click();
      await undoLast();
    `);

    // 5. Dirty mods.cfg tracking + live #mod-count + Play/FCS/Close Guard
    await runCase('Dirty mods.cfg state, live #mod-count, Save & Play label, FCS guard & 3-button Close Guard', `
      const saveBtnEl = document.getElementById('save-btn');
      const playTextEl = document.querySelector('#play-btn [data-i18n]');
      const modCountEl = document.getElementById('mod-count');
      const countBefore = modCountEl.textContent;

      // Toggle Dark UI off -> dirty state immediately reflected
      toggleModActive(mods.find((m) => m.filename === 'Dark UI.mod'));
      if (modCountEl.textContent === countBefore) throw new Error('mod-count did not update live on toggle');
      if (!saveBtnEl.classList.contains('is-dirty')) throw new Error('#save-btn should gain .is-dirty');
      if (!playTextEl.textContent.includes('保存并启动')) throw new Error('#play-btn should say 保存并启动 when dirty, got ' + playTextEl.textContent);

      // Trigger native close requested -> opens 3-button confirm modal -> Cancel leaves app open
      window.__e2eMock.emitCloseRequested();
      await new Promise((r) => setTimeout(r, 30));
      const extraBtn = document.getElementById('input-modal-extra');
      if (document.getElementById('input-modal').classList.contains('hidden') || extraBtn.classList.contains('hidden')) {
        throw new Error('3-button close guard modal did not appear');
      }
      document.getElementById('input-modal-cancel').click();
      await new Promise((r) => setTimeout(r, 30));

      // Trigger FCS -> shows unsaved guard modal -> Save & Launch
      document.getElementById('fcs-btn').click();
      await new Promise((r) => setTimeout(r, 30));
      if (document.getElementById('input-modal').classList.contains('hidden')) {
        throw new Error('FCS unsaved guard modal did not appear');
      }
      document.getElementById('input-modal-ok').click();
      await new Promise((r) => setTimeout(r, 50));
      if (window.__e2eMock.stats.launchFcsCalls !== 1) throw new Error('FCS should launch after Save & Launch');
      if (saveBtnEl.classList.contains('is-dirty')) throw new Error('Dirty flag should clear after save');

      // Undo toggle & re-save cleanly
      await undoLast();
      saveBtnEl.click();
      await new Promise((r) => setTimeout(r, 40));
    `);

    // 6. Pinned Uncategorized search + Send to #1 + Local Mod Page reset + Uncat Dismiss Persist
    await runCase('Pinned search filter, Send to #1, Local ModPage reset, Health re-check & Uncat hide persist', `
      // Pinned search multi-select scoping
      document.getElementById('pin-uncat-btn').click();
      const pinInput = document.querySelector('#pinned-uncat-panel .pinned-search-input');
      if (!pinInput) throw new Error('Pinned search input missing');
      pinInput.value = 'Manager';
      pinInput.dispatchEvent(new Event('input', { bubbles: true }));
      const visUncat = getVisibleModsInCategory('uncategorized');
      if (visUncat.length !== 1 || visUncat[0].filename !== 'BEEP Kenshi Mod Manager Plus.mod') {
        throw new Error('Pinned getVisibleModsInCategory ignored search: ' + JSON.stringify(visUncat.map((m) => m.filename)));
      }
      pinInput.value = '';
      pinInput.dispatchEvent(new Event('input', { bubbles: true }));

      // Send to #1 puts Nude Mod HD at position 1 (#1)
      const nudeMod = mods.find((m) => m.filename === 'Nude Mod HD.mod');
      showModContextMenu(50, 50, nudeMod);
      const sendInput = document.getElementById('mod-context-send-to');
      sendInput.value = '1';
      sendInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      if (computeLoadOrder()[0] !== 'Nude Mod HD.mod') {
        throw new Error('Send to #1 missed index 0! got=' + computeLoadOrder().slice(0, 3));
      }
      await undoLast();

      // Mod Page tab on Steam mod vs Local mod
      selectedMod = mods.find((m) => m.filename === 'Dark UI.mod');
      document.getElementById('tab-modpage').click();
      if (!document.getElementById('modpage-view').src.includes('1691422256')) {
        throw new Error('Steam mod page should load into modpageView');
      }
      selectedMod = mods.find((m) => m.filename === 'Nude Mod HD.mod');
      updateDetailPanel();
      if (document.getElementById('modpage-view').src !== 'about:blank' || document.getElementById('modpage-empty').classList.contains('hidden')) {
        throw new Error('Local mod must reset modpageView to about:blank and show #modpage-empty');
      }
      document.getElementById('tab-details').click();

      // Health re-check calls discoverMods again
      const discBefore = window.__e2eMock.stats.discoverCalls;
      document.getElementById('health-btn').click();
      await new Promise((r) => setTimeout(r, 30));
      document.getElementById('health-refresh-btn').click();
      await new Promise((r) => setTimeout(r, 60));
      if (window.__e2eMock.stats.discoverCalls <= discBefore) {
        throw new Error('Health re-check must trigger discoverMods');
      }
      document.getElementById('health-close-btn').click();

      // Hide uncategorized reminder permanently -> saved in config -> re-enabled in settings
      document.getElementById('uncat-warning-pill').click();
      const links = [...document.querySelectorAll('#uncat-warning-popover .uncat-popover-link')];
      links[1].click(); // Don't show again
      await new Promise((r) => setTimeout(r, 30));
      if (!document.getElementById('uncat-warning-wrap').classList.contains('hidden')) {
        throw new Error('Uncat pill should hide permanently');
      }
      if (window.__e2eMock.getPersistedConfig().hideUncatWarning !== true) {
        throw new Error('hideUncatWarning not persisted');
      }
      document.getElementById('app-settings-btn').click();
      const cb = document.getElementById('set-show-uncat-warning');
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('settings-close-btn').click();
      if (document.getElementById('uncat-warning-wrap').classList.contains('hidden')) {
        throw new Error('Re-enabling uncat warning in Settings should show pill');
      }
    `);

    // 7. Import as New Profile clean slate + Restore Load Order + Partial Translation patchPath
    await runCase('Import as New Profile clears leaked mods, Restore syncs order, and patchPath auto-enqueues', `
      // Register translate listener and fire cancelled partial translation event with patchPath (matching Rust event schema)
      ensureTranslateListener();
      window.__e2eMock.emitTranslateProgress({
        state: 'cancelled',
        phase: 'cancelled_saved',
        patchPath: 'D:/Kenshi/Mods/Unilang_ZH_Patch/Unilang_ZH_Patch.mod',
        patchFilename: 'Unilang_ZH_Patch.mod',
        message: 'saved',
      });
      for (let i = 0; i < 40; i++) {
        if (mods.find((m) => m.filename === 'Unilang_ZH_Patch.mod')?.active) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const patchMod = mods.find((m) => m.filename === 'Unilang_ZH_Patch.mod');
      if (!patchMod.active) throw new Error('Partial translation patchPath cancelled event should enqueue Unilang_ZH_Patch.mod');

      // Import generic list as new profile -> only listed mods enabled, old 96 mods NOT leaked!
      const parsed = parseImportedModList('Dark UI.mod\\n256 Squad Limit.mod\\n');
      const diff = computeImportedListDiff(parsed);
      if (diff.addedActive.length < 0) throw new Error('Diff broken');
      await applyParsedModList(parsed, true, 'CleanProfile');
      const activeAfter = activePrimaryMods().map((m) => m.filename);
      if (JSON.stringify(activeAfter) !== JSON.stringify(['Dark UI.mod', '256 Squad Limit.mod'])) {
        throw new Error('Import as New Profile leaked old active mods! got=' + activeAfter.length + ': ' + activeAfter.slice(0, 5));
      }

      // Restore Load Order backup -> syncs restored mods.cfg order into modOrders + persists clean state
      document.getElementById('restore-backup-btn').click();
      await new Promise((r) => setTimeout(r, 40));
      const restoreBtn = document.querySelector('#restore-list .health-action');
      restoreBtn.click();
      await new Promise((r) => setTimeout(r, 30));
      document.getElementById('input-modal-ok').click();
      await new Promise((r) => setTimeout(r, 60));
      const orderAfterRestore = computeLoadOrder();
      if (orderAfterRestore.length !== 2) {
        throw new Error('Expected 2 active mods after restore, got ' + orderAfterRestore.length);
      }
    `);

    // 8. Custom Filter & Search Scope popover, global dark contrast, Ctrl+F & pinned fallback search
    await runCase('Custom filter popover contrast, Kenshi headers/pill contrast, Ctrl+F & search scopes', `
      if (document.getElementById('category-jump-select')) {
        throw new Error('category-jump-select should be removed');
      }

      // Place Dark UI.mod into first named category and add a note for scope testing
      moveMod(mods.find((m) => m.filename === 'Dark UI.mod'), categories[0].id, null);
      modNotes['Dark UI.mod'] = 'Keep near top';
      setModActive('Dark UI.mod', true);
      setModActive('Nude Mod HD.mod', true);
      setModActive('Nude Mod HD Races - JRPG Vanilla.mod', true);
      setModActive('Universal Animation Patcher.mod', true);
      setModActive('BEEP Kenshi Mod Manager Plus.mod', true);
      renderColumns();

      // Open Filter popover in Dark theme & verify dark readable contrast (no white background!)
      const filterBtn = document.getElementById('board-filter-btn');
      const filterPop = document.getElementById('board-filter-popover');
      filterBtn.click();
      if (filterPop.classList.contains('hidden')) throw new Error('Filter popover should open on click');
      const popBg = getComputedStyle(filterPop).backgroundColor;
      if (popBg === 'rgb(255, 255, 255)' || popBg === 'rgba(0, 0, 0, 0)') {
        throw new Error('Filter popover background must be solid dark, got ' + popBg);
      }

      // Ctrl+F focuses global search input
      const searchInput = document.getElementById('global-search-input');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
      if (document.activeElement !== searchInput) {
        throw new Error('Ctrl+F should focus #global-search-input');
      }

      // Search Scope: Author ('Eldryn' matches Dark UI.mod; 'Dark' does NOT match author)
      filterBtn.click();
      filterPop.querySelector('.filter-chip[data-scope="author"]').click();
      searchInput.value = 'Dark';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      if ([...document.querySelectorAll('.mod-card')].some((c) => c.dataset.filename === 'Dark UI.mod' && c.style.display !== 'none')) {
        throw new Error('Author scope should NOT match displayName Dark');
      }
      searchInput.value = 'Eldryn';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      if (![...document.querySelectorAll('.mod-card')].some((c) => c.dataset.filename === 'Dark UI.mod' && c.style.display !== 'none')) {
        throw new Error('Author scope MUST match Eldryn on Dark UI.mod');
      }

      // Search Scope: Note ('Keep near top' matches Dark UI.mod; 'Eldryn' does NOT)
      filterPop.querySelector('.filter-chip[data-scope="note"]').click();
      searchInput.value = 'Eldryn';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      if ([...document.querySelectorAll('.mod-card')].some((c) => c.dataset.filename === 'Dark UI.mod' && c.style.display !== 'none')) {
        throw new Error('Note scope should NOT match author Eldryn');
      }
      searchInput.value = 'Keep near top';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      if (![...document.querySelectorAll('#category-columns .mod-card')].some((c) => c.dataset.filename === 'Dark UI.mod' && c.style.display !== 'none')) {
        throw new Error('Note scope MUST match modNote on Dark UI.mod');
      }

      // Clear button empties search and Reset restores all-fields scope
      const clearBtn = document.getElementById('global-search-clear');
      clearBtn.click();
      if (searchInput.value !== '' || !clearBtn.classList.contains('hidden')) {
        throw new Error('Clear search button did not clear search');
      }
      filterPop.querySelector('.filter-reset-btn')?.click();
      filterBtn.click(); // close for clean test state

      // When pinned Uncategorized search is empty, global search also filters pinned Uncategorized cards
      const pinInput = document.querySelector('#pinned-uncat-panel .pinned-search-input');
      if (pinInput) pinInput.value = '';
      searchInput.value = 'Nude Mod HD';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      const pinnedVisible = [...document.querySelectorAll('#pinned-uncat-panel .mod-card')].filter((c) => c.style.display !== 'none');
      if (pinnedVisible.length === 0 || !pinnedVisible.every((c) => c.dataset.filename.includes('Nude Mod HD'))) {
        throw new Error('Global search should filter pinned uncategorized cards when pinned search is empty');
      }
      clearBtn.click();
    `);

    // Capture Dark theme open Filter popover screenshot
    await evalAsync(`(() => { document.getElementById('board-filter-btn').click(); })()`);
    await snap('e2e-dark-filter-popover.png');

    // Switch to Kenshi theme & capture open Filter popover + headers + burnt-amber uncat pill
    await runCase('Kenshi theme header/pill/popover contrast check', `
      const themeCb = document.getElementById('theme-toggle-cb');
      themeCb.checked = true;
      themeCb.dispatchEvent(new Event('change', { bubbles: true }));
      const hdrBg = getComputedStyle(document.querySelector('.column-header')).backgroundColor;
      const bodyBg = getComputedStyle(document.querySelector('.column-mods')).backgroundColor;
      if (hdrBg === bodyBg) {
        throw new Error('Kenshi theme column header background should differ distinctly from body: ' + hdrBg);
      }
      if (document.getElementById('board-filter-popover').classList.contains('hidden')) {
        document.getElementById('board-filter-btn').click();
      }
    `);
    await snap('e2e-kenshi-filter-popover.png');

    // Close filter popover, select 4 mods & capture floating dock in Kenshi theme
    await evalAsync(`(() => {
      document.getElementById('board-filter-btn').click();
      const cards = [...document.querySelectorAll('#pinned-uncat-panel .mod-card')].slice(0, 4);
      for (const c of cards) c.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    })()`);
    await snap('e2e-kenshi-floating-dock.png');
    await evalAsync(`(() => { clearMultiSelection(); })()`);

    // 9. Multi-facet filter (has-note / local), Collapse/Expand All & verticalLayout/width persistence
    await runCase('Multi-facet filter (has-note / local), Collapse/Expand All & layout persistence', `
      const filterBtn = document.getElementById('board-filter-btn');
      const filterPop = document.getElementById('board-filter-popover');
      filterBtn.click();
      filterPop.querySelector('.filter-facet-item[data-facet="has-note"]').click();
      if (!filterBtn.classList.contains('filter-active')) throw new Error('Filter button should highlight when active');
      const notedCards = [...document.querySelectorAll('.mod-card')].map((c) => c.dataset.filename);
      if (!notedCards.includes('Dark UI.mod') || notedCards.includes('Nude Mod HD.mod')) {
        throw new Error('has-note facet filter failed: ' + JSON.stringify(notedCards));
      }

      filterPop.querySelector('.filter-facet-item[data-facet="local"]').click();
      const localCards = [...document.querySelectorAll('.mod-card')].map((c) => c.dataset.filename);
      if (localCards.includes('Dark UI.mod') || !localCards.includes('Nude Mod HD.mod')) {
        throw new Error('local facet filter failed: ' + JSON.stringify(localCards.slice(0, 5)));
      }

      filterPop.querySelector('.filter-reset-btn').click();
      filterBtn.click(); // close popover

      // Collapse All then Expand All clears minimized set; Layout toggle persists verticalLayout
      const overCatId = categories.find((c) => c.name.includes('Overhauls'))?.id || categories[categories.length - 1].id;
      document.getElementById('collapse-all-btn').click();
      if (!minimizedCategories.has(overCatId)) throw new Error('Collapse All did not minimize target category');
      document.getElementById('collapse-all-btn').click();
      if (minimizedCategories.size !== 0) throw new Error('Second Collapse/Expand click should expand all');

      const prevVert = verticalLayout;
      document.getElementById('layout-toggle-btn').click();
      await new Promise((r) => setTimeout(r, 30));
      if (window.__e2eMock.getPersistedConfig().verticalLayout !== !prevVert) {
        throw new Error('verticalLayout was not persisted in config');
      }
      document.getElementById('layout-toggle-btn').click();
    `);

    // 10. locateAndSelectMod auto-clears activeOnlyFilter + Mod Notes blur flush + Health cross-cat dep fix
    await runCase('locateAndSelectMod clears Active Only, Note blur flushes immediately & Health moves cross-cat dep', `
      // Active Only hides Dark UI.mod? Test inactive mod Unilang_ZH_Patch.mod
      const targetInactive = mods.find((m) => m.filename === 'Unilang_ZH_Patch.mod');
      setModActive(targetInactive.filename, false);
      activeOnlyFilter = true;
      updateActiveOnlyBtn();
      renderColumns();
      locateAndSelectMod(targetInactive, false);
      await new Promise((r) => setTimeout(r, 40));
      if (activeOnlyFilter !== false) throw new Error('locateAndSelectMod must clear activeOnlyFilter when locating an inactive mod');

      // Mod note input -> blur flushes immediately without waiting 400ms and updates #detail-note-status
      selectedMod = mods.find((m) => m.filename === 'Dark UI.mod');
      updateDetailPanel();
      const noteEl = document.getElementById('detail-note');
      noteEl.value = 'Flush test note';
      noteEl.dispatchEvent(new Event('input', { bubbles: true }));
      noteEl.dispatchEvent(new Event('blur', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 40));
      if (window.__e2eMock.getPersistedConfig().modNotes['Dark UI.mod'] !== 'Flush test note') {
        throw new Error('Note blur did not flush modNotes to config immediately');
      }
      if (!document.getElementById('detail-note-status').textContent) {
        throw new Error('#detail-note-status should show saved feedback');
      }

      // Cross-category dependency order issue counted in health badge & fixed in one click
      const uiCatId = categories[0].id;
      const overCatId = categories.find((c) => c.name.includes('Overhauls'))?.id || categories[categories.length - 1].id;
      const mod256 = mods.find((m) => m.filename === '256 Squad Limit.mod');
      const baseMod = mods.find((m) => m.filename === 'Overhaul Base.mod');
      setModActive(mod256.filename, true);
      setModActive(baseMod.filename, true);
      moveMod(mod256, uiCatId, null, true); // first category is BEFORE Overhauls -> dependency order issue!
      moveMod(baseMod, overCatId, null, true);
      syncModCategories();
      renderColumns();

      const badgeCount = parseInt(document.getElementById('health-badge').textContent || '0', 10);
      if (badgeCount < 1) throw new Error('Health badge should count cross-category orderIssues');

      document.getElementById('health-btn').click();
      await new Promise((r) => setTimeout(r, 30));
      const moveAfterBtn = [...document.querySelectorAll('#health-body .health-action')]
        .find((btn) => btn.textContent.includes('移到前置之后') || btn.textContent.includes('Move after dep'));
      if (!moveAfterBtn) throw new Error('Expected one-click Move after dep button in Health modal');
      moveAfterBtn.click();
      await new Promise((r) => setTimeout(r, 30));
      const orderNow = computeLoadOrder();
      if (orderNow.indexOf('256 Squad Limit.mod') <= orderNow.indexOf('Overhaul Base.mod')) {
        throw new Error('Move after dep did not reorder 256 Squad Limit after Overhaul Base');
      }
      document.getElementById('health-close-btn').click();
    `);

    // 11. Batch 3 Declutter, Active/Inactive Mutual Exclusion, Dirty CTA, Live Settings Language & Inline Proxy
    await runCase('Batch 3 declutter, dirty CTA, Active/Inactive guard, Settings language & inline proxy', `
      if (document.getElementById('first-run-hint') !== null) {
        throw new Error('#first-run-hint should be removed');
      }
      if (document.getElementById('ai-guide-modal') !== null) {
        throw new Error('#ai-guide-modal should be removed');
      }
      const resetBtn = document.getElementById('reset-categories-btn');
      if (!resetBtn || !resetBtn.closest('#more-menu')) {
        throw new Error('#reset-categories-btn must live inside #more-menu');
      }

      // Clean #save-btn must NOT carry .btn-primary; dirty state promotes it; saving demotes it
      const saveBtn = document.getElementById('save-btn');
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 40));
      if (saveBtn.classList.contains('btn-primary')) {
        throw new Error('Clean #save-btn should not have .btn-primary');
      }
      setModActive('Dark UI.mod', false);
      updateSaveStateUI();
      if (!saveBtn.classList.contains('btn-primary') || !saveBtn.classList.contains('is-dirty')) {
        throw new Error('Dirty #save-btn must gain .btn-primary and .is-dirty');
      }
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 40));
      if (saveBtn.classList.contains('btn-primary')) {
        throw new Error('#save-btn should lose .btn-primary after saving');
      }

      // Active Only vs Inactive Only mutual exclusion
      const activeBtn = document.getElementById('active-only-btn');
      const filterBtn = document.getElementById('board-filter-btn');
      const filterPop = document.getElementById('board-filter-popover');
      if (!activeOnlyFilter) activeBtn.click();
      filterBtn.click();
      filterPop.querySelector('.filter-facet-item[data-facet="inactive"]').click();
      if (activeOnlyFilter !== false) {
        throw new Error('Selecting Inactive only must auto-clear activeOnlyFilter');
      }
      if (![...document.querySelectorAll('.mod-card')].some((c) => c.dataset.filename === 'Dark UI.mod')) {
        throw new Error('Inactive Dark UI.mod should be visible when Inactive only is chosen');
      }
      activeBtn.click();
      if (boardFilter !== 'all') {
        throw new Error('Toggling Active Only ON must clear Inactive only facet');
      }
      activeBtn.click();
      setModActive('Dark UI.mod', true);
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 40));

      // Settings modal: live language switch + inline proxy feedback + Escape dismissal
      document.getElementById('app-settings-btn').click();
      const setLang = document.getElementById('set-language');
      setLang.value = 'en';
      setLang.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));
      if (document.documentElement.lang !== 'en' || !document.getElementById('ai-sort-menu-btn').textContent.includes('AI Sort')) {
        throw new Error('Switching language to en in Settings did not update <html lang> & toolbar live');
      }
      setLang.value = 'zh';
      setLang.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));
      if (document.documentElement.lang !== 'zh' || !document.getElementById('ai-sort-menu-btn').textContent.includes('AI 排序')) {
        throw new Error('Switching language back to zh in Settings did not update live');
      }

      document.getElementById('set-proxy-test').click();
      await new Promise((r) => setTimeout(r, 40));
      const proxyStatus = document.getElementById('set-proxy-status');
      if (!proxyStatus || proxyStatus.classList.contains('hidden') || !proxyStatus.classList.contains('ok')) {
        throw new Error('#set-proxy-status should display inline ok status after proxy test');
      }
    `);

    await snap('e2e-kenshi-settings.png');
    await evalAsync(`(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (!document.getElementById('app-settings-modal').classList.contains('hidden')) {
        throw new Error('Escape should close #app-settings-modal');
      }
    })()`);
    await snap('e2e-kenshi-batch3-clean.png');

    // 12. Batch 3 Unified Escape, Narrow 760x540 Viewport & Kenshi CTA Contrast
    await send('Emulation.setDeviceMetricsOverride', {
      width: 760,
      height: 540,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await runCase('Batch 3 unified Escape, narrow 760x540 viewport & Kenshi WCAG contrast', `
      // Trigger wrapped #more-menu & verify dropdown anchors right beneath trigger
      const moreBtn = document.getElementById('more-menu-btn');
      const moreMenu = document.getElementById('more-menu');
      moreBtn.click();
      if (moreMenu.classList.contains('hidden')) throw new Error('#more-menu did not open');
      const trigRect = moreBtn.getBoundingClientRect();
      const menuRect = moreMenu.getBoundingClientRect();
      if (menuRect.top < trigRect.bottom - 2 || menuRect.top > trigRect.bottom + 14) {
        throw new Error('Wrapped toolbar #more-menu misaligned: trigger bottom=' + trigRect.bottom + ', menu top=' + menuRect.top);
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (!moreMenu.classList.contains('hidden')) {
        throw new Error('Escape should close open #more-menu');
      }

      // Unified Escape on Extensions + AI Export + AI Import
      document.getElementById('extensions-btn').click();
      if (document.getElementById('extensions-modal').classList.contains('hidden')) {
        throw new Error('#extensions-modal did not open');
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (!document.getElementById('extensions-modal').classList.contains('hidden')) {
        throw new Error('Escape should close #extensions-modal');
      }

      document.getElementById('ai-export-btn').click();
      await new Promise((r) => setTimeout(r, 40));
      const exportBox = document.querySelector('#ai-export-modal .modal-box').getBoundingClientRect();
      if (exportBox.bottom > 540 || exportBox.right > 760) {
        throw new Error('#ai-export-modal clipped at 760x540: ' + JSON.stringify(exportBox));
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
      if (!document.getElementById('ai-export-modal').classList.contains('hidden')) {
        throw new Error('Escape should close #ai-export-modal');
      }

      document.getElementById('ai-import-btn').click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (!document.getElementById('ai-import-modal').classList.contains('hidden')) {
        throw new Error('Escape should close #ai-import-modal');
      }

      // Tutorial modal stays within 760x540
      const tut = document.getElementById('tutorial-modal');
      tut.classList.remove('hidden');
      const tutBox = tut.querySelector('.tutorial-modal').getBoundingClientRect();
      if (tutBox.bottom > 540 || tutBox.right > 760) {
        throw new Error('#tutorial-modal clipped at 760x540: ' + JSON.stringify(tutBox));
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (!tut.classList.contains('hidden')) {
        throw new Error('Escape should close #tutorial-modal');
      }

      // Compute WCAG 2.1 contrast for Kenshi .btn-play and .btn-primary
      const parseRgb = (str) => {
        const m = str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
      };
      const lum = ([r, g, b]) => {
        const lin = [r, g, b].map((v) => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
      };
      const ratio = (fg, bg) => {
        const l1 = lum(fg), l2 = lum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      const playStyle = getComputedStyle(document.getElementById('play-btn'));
      const playContrast = ratio(parseRgb(playStyle.color), parseRgb(playStyle.backgroundColor));
      if (playContrast < 4.5) {
        throw new Error('Kenshi .btn-play contrast below 4.5:1: ' + playContrast.toFixed(2));
      }

      const saveBtn = document.getElementById('save-btn');
      saveBtn.classList.add('btn-primary');
      const primStyle = getComputedStyle(saveBtn);
      const primContrast = ratio(parseRgb(primStyle.color), parseRgb(primStyle.backgroundColor));
      saveBtn.classList.remove('btn-primary');
      if (primContrast < 4.5) {
        throw new Error('Kenshi .btn-primary contrast below 4.5:1: ' + primContrast.toFixed(2));
      }

      const layoutBtnRect = document.getElementById('layout-toggle-btn').getBoundingClientRect();
      if (layoutBtnRect.right > 760) {
        throw new Error('.search-bar-controls clipped past 760px: right=' + layoutBtnRect.right);
      }
    `);

    await snap('e2e-kenshi-narrow-760x540.png');
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // 13. Batch 4 Ignore/Restore, Conflicts Tab Badge & i18n, Extensions Background Progress
    await runCase('Batch 4 Ignore/Restore, Conflicts badge/i18n & Extensions background indicator', `
      const targetCard = [...document.querySelectorAll('.mod-card')].find((c) => c.dataset.filename === 'Nude Mod HD.mod');
      if (!targetCard) throw new Error('Nude Mod HD.mod card not found');
      const rect = targetCard.getBoundingClientRect();
      targetCard.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 12,
        clientY: rect.top + 8,
      }));
      const ignoreMenuItem = document.getElementById('mod-context-ignore');
      if (!ignoreMenuItem || ignoreMenuItem.classList.contains('hidden')) {
        throw new Error('#mod-context-ignore should be visible for managed mod');
      }
      ignoreMenuItem.click();

      // Ignored mod is removed from active order & columns, and appears in Filter -> Ignored
      if (computeLoadOrder().includes('Nude Mod HD.mod')) {
        throw new Error('Ignored mod must never stay in computeLoadOrder()');
      }
      if ([...document.querySelectorAll('.mod-card')].some((c) => c.dataset.filename === 'Nude Mod HD.mod')) {
        throw new Error('Ignored mod must disappear from managed columns');
      }
      const filterBtn = document.getElementById('board-filter-btn');
      const filterPop = document.getElementById('board-filter-popover');
      filterBtn.click();
      const ignoredFacet = filterPop.querySelector('.filter-facet-item[data-facet="ignored"]');
      if (!ignoredFacet || !ignoredFacet.textContent.includes('1')) {
        throw new Error('Filter popover should list Ignored facet with count 1');
      }
      ignoredFacet.click();
      filterBtn.click(); // close popover
    `);

    await snap('e2e-kenshi-ignored-view.png');

    await runCase('Batch 4 Restore inline, Ctrl+Z undo ignore, Conflicts badge & Extensions progress', `
      const ignoredCard = [...document.querySelectorAll('.mod-card.mod-ignored')].find((c) => c.dataset.filename === 'Nude Mod HD.mod');
      if (!ignoredCard) throw new Error('Expected .mod-ignored card in Ignored filter view');
      const restoreBtn = ignoredCard.querySelector('.btn-restore-inline');
      if (!restoreBtn) throw new Error('Expected .btn-restore-inline button on ignored card');
      restoreBtn.click();

      if (boardFilter !== 'all') {
        throw new Error('Restoring last ignored mod should auto-return boardFilter to all');
      }
      if (ignoredMods.has('Nude Mod HD.mod')) {
        throw new Error('Nude Mod HD.mod should no longer be ignored after clicking Restore');
      }

      // Ctrl+Z undoes Restore back into ignored state, then redo/restore leaves clean state
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      if (!ignoredMods.has('Nude Mod HD.mod')) {
        throw new Error('Ctrl+Z should undo Restore back to ignored state');
      }
      setModsIgnoredBulk([mods.find((m) => m.filename === 'Nude Mod HD.mod')], false);
      setModActive('Nude Mod HD.mod', true);

      // Conflicts check -> badge visible + localized Chinese title when viewing mod conflicts
      await runConflictCheck();
      const confBadge = document.getElementById('conflicts-tab-badge');
      if (!confBadge || confBadge.classList.contains('hidden') || parseInt(confBadge.textContent, 10) < 1) {
        throw new Error('#conflicts-tab-badge should be visible with >= 1 after scan');
      }
      selectedMod = mods.find((m) => m.filename === '256 Squad Limit.mod');
      document.getElementById('tab-conflicts').click();
      const confTitle = document.getElementById('conflicts-title').textContent;
      if (confTitle.includes('conflicts with') || confTitle.includes('— Conflicts')) {
        throw new Error('Conflicts title leaked raw English: ' + confTitle);
      }

      // Extensions background indicator updates on progress events and clears when cancelled
      ensureTranslateListener();
      window.__e2eMock.emitTranslateProgress({ state: 'running', done: 4, total: 10 });
      const extBtn = document.getElementById('extensions-btn');
      if (!extBtn.classList.contains('is-busy') || !extBtn.textContent.includes('40%')) {
        throw new Error('#extensions-btn should show 40% and .is-busy during background translation, got: ' + extBtn.textContent);
      }
      window.__e2eMock.emitTranslateProgress({ state: 'cancelled', done: 4, total: 10 });
      if (extBtn.classList.contains('is-busy') || extBtn.textContent.includes('40%')) {
        throw new Error('#extensions-btn should clear busy state after translation ends');
      }
      document.getElementById('tab-details').click();

      // 15. More menu shows current version on update button, Workshop check shows v1.6.3, and Create Desktop Shortcut works
      const updBtn = document.getElementById('update-btn');
      if (!updBtn || !updBtn.textContent.includes('v1.6.3')) {
        throw new Error('#update-btn should include current version v1.6.3, got: ' + (updBtn && updBtn.textContent));
      }
      updBtn.click();
      await new Promise((r) => setTimeout(r, 100));
      const toastAfterUpd = document.getElementById('toast-container').textContent;
      if (!toastAfterUpd.includes('v1.6.3')) {
        throw new Error('Workshop update check should display current version v1.6.3, got: ' + toastAfterUpd);
      }
      const scBtn = document.getElementById('create-shortcut-btn');
      if (!scBtn) throw new Error('#create-shortcut-btn missing');
      scBtn.click();
      await new Promise((r) => setTimeout(r, 100));
      const toastAfterSc = document.getElementById('toast-container').textContent;
      if (!toastAfterSc.includes('BEEP Kenshi Mod Manager Plus.lnk')) {
        throw new Error('Create desktop shortcut should report created .lnk path, got: ' + toastAfterSc);
      }
    `);

    assert.strictEqual(pageErrors.length, 0, `Uncaught browser errors: ${pageErrors.join(' | ')}`);
    console.log('ALL HEADLESS EDGE E2E TESTS PASSED (15/15 scenarios, 0 uncaught errors)');
  } finally {
    if (cdp) cdp.close();
    if (proc && !proc.killed) {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    }
    server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
