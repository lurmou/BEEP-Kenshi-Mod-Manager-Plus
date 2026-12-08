#!/usr/bin/env node
'use strict';

// Focused headless Edge/Chrome CDP E2E test for automatic soft-ignoring of
// Workshop tool placeholder .mod stubs (e.g. BEEP Kenshi Mod Manager Plus.mod).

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
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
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
    const timer = setTimeout(() => reject(new Error(`Browser launch timeout:\n${stderrBuf}`)), 15000);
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
          if (listeners) for (const fn of listeners) fn(msg.params);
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

function buildMockScript(scenario) {
  return `
    (() => {
      const scenario = ${JSON.stringify(scenario)};
      let savedConfig = {
        gamePath: 'C:/Games/Kenshi',
        steamModsPath: 'C:/Games/Steam/workshop/content/233860',
        language: 'zh',
        tutorialDismissed: true,
        categories: [],
        modCategories: {},
        modOrders: {},
        modNotes: {},
        ignoredMods: [],
        autoIgnoredTools: [],
      };
      let saveLoadOrderCalls = 0;
      let saveConfigCalls = 0;

      window.__testStats = () => ({
        saveLoadOrderCalls,
        saveConfigCalls,
        savedConfig: JSON.parse(JSON.stringify(savedConfig)),
      });

      window.api = {
        platform: 'win32',
        getConfig: async () => JSON.parse(JSON.stringify(savedConfig)),
        saveConfig: async (cfg) => {
          saveConfigCalls += 1;
          savedConfig = JSON.parse(JSON.stringify(cfg));
          return { ok: true };
        },
        discoverMods: async () => JSON.parse(JSON.stringify(scenario.mods)),
        saveLoadOrder: async () => {
          saveLoadOrderCalls += 1;
          return { ok: true };
        },
        listLoadOrderBackups: async () => [],
        getPacks: async () => [],
        loadModDatabase: async () => ({}),
        saveModDatabase: async () => ({ ok: true }),
        checkModLinks: async () => ({ linkedMods: [], reKenshiJunctions: [] }),
        detectSteam: async () => ({ gamePath: 'C:/Games/Kenshi', steamModsPath: 'C:/Games/Steam/workshop/content/233860' }),
        fetchWorkshopDetails: async () => ({}),
        discoverTranslateProviders: async () => ({ providers: [] }),
        checkForUpdate: async () => null,
        setUnsavedChanges: async () => {},
        confirmClose: async () => {},
        onCloseRequested: () => () => {},
        getZoomFactor: () => 1,
        setZoomFactor: () => {},
        onAppCloseRequested: () => () => {},
        onWorkerProgress: () => () => {},
        onTranslateProgress: () => () => {},
        onUnilangInstallProgress: () => () => {},
      };
    })();
  `;
}

async function runScenario(cdp, baseUrl, name, scenario, evalBody) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const pageErrors = [];
  cdp.on('Runtime.exceptionThrown', (params) => {
    const desc = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Runtime exception';
    pageErrors.push(desc);
  });

  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  }, sessionId);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: buildMockScript(scenario),
  }, sessionId);

  await cdp.send('Page.navigate', { url: `${baseUrl}/index.html` }, sessionId);

  // Wait for board to finish loading
  const waitRes = await cdp.send('Runtime.evaluate', {
    expression: `(async () => {
      for (let i = 0; i < 60; i++) {
        if (typeof mods !== 'undefined' && mods.length > 0 && document.querySelectorAll('.mod-card').length > 0) {
          await new Promise((r) => setTimeout(r, 150));
          return 'ready';
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('Timed out waiting for board ready: mods=' + (typeof mods !== 'undefined' ? mods.length : 'undef') + ' cards=' + document.querySelectorAll('.mod-card').length + ' status=' + (document.getElementById('status-text')?.textContent || ''));
    })()`,
    awaitPromise: true,
    returnByValue: true,
  }, sessionId);
  if (waitRes.exceptionDetails) {
    throw new Error(`${name} setup failed: ${waitRes.exceptionDetails.text} | pageErrors: ${pageErrors.join(' || ')}`);
  }

  const res = await cdp.send('Runtime.evaluate', {
    expression: `(async () => { ${evalBody} })()`,
    awaitPromise: true,
    returnByValue: true,
  }, sessionId);

  await cdp.send('Target.closeTarget', { targetId });

  if (res.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
    throw new Error(`${name} failed: ${desc}`);
  }
  assert.strictEqual(pageErrors.length, 0, `${name} uncaught errors: ${pageErrors.join(' | ')}`);
  console.log(`ok - ${name}`);
}

async function main() {
  const exe = findBrowserExecutable();
  if (!exe) throw new Error('No headless Edge/Chrome found');
  const { server, baseUrl } = await startStaticServer(RENDERER_DIR);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beep-placeholder-e2e-'));
  const { proc, wsUrl } = await launchHeadlessBrowser(exe, userDataDir);
  const cdp = new CdpClient(wsUrl);

  try {
    await cdp.connect();

    // Scenario 1: Inactive tool placeholder (typical user) -> silent soft-ignore, zero dirty state, zero mods.cfg write,
    // normal "Beep" mod & Unilang patch untouched, restore sticks across reload.
    await runScenario(
      cdp,
      baseUrl,
      'Scenario 1: inactive placeholder auto-ignored silently + restore persists across reload',
      {
        mods: [
          {
            filename: 'Cyber Beep Overhaul.mod',
            displayName: 'Cyber Beep Overhaul',
            filePath: 'C:/Games/Steam/workshop/content/233860/111111/Cyber Beep Overhaul.mod',
            source: 'steam',
            active: true,
            order: 0,
            dependencies: [],
            references: [],
            isToolPlaceholder: false,
          },
          {
            filename: 'Unilang_ZH_Patch.mod',
            displayName: 'Unilang_ZH_Patch',
            filePath: 'C:/Games/Kenshi/Mods/Unilang_ZH_Patch/Unilang_ZH_Patch.mod',
            source: 'local',
            active: true,
            order: 1,
            dependencies: [],
            references: [],
            isToolPlaceholder: false,
          },
          {
            filename: 'BEEP Kenshi Mod Manager Plus.mod',
            displayName: 'BEEP Kenshi Mod Manager Plus',
            filePath: 'C:/Games/Steam/workshop/content/233860/3851327721/BEEP Kenshi Mod Manager Plus.mod',
            source: 'steam',
            active: false,
            order: -1,
            dependencies: [],
            references: [],
            isToolPlaceholder: true,
          },
        ],
      },
      `
        const visibleFiles = [...document.querySelectorAll('.mod-card')].map((el) => el.dataset.filename);
        if (visibleFiles.includes('BEEP Kenshi Mod Manager Plus.mod')) {
          throw new Error('Placeholder should be hidden from main board on first load');
        }
        if (!visibleFiles.includes('Cyber Beep Overhaul.mod') || !visibleFiles.includes('Unilang_ZH_Patch.mod')) {
          throw new Error('Normal Beep mod or Unilang patch was wrongly hidden: ' + visibleFiles.join(', '));
        }
        if (!ignoredMods.has('BEEP Kenshi Mod Manager Plus.mod')) {
          throw new Error('Placeholder should be in ignoredMods');
        }
        const stats = window.__testStats();
        if (stats.saveLoadOrderCalls !== 0) {
          throw new Error('Must NOT silently write mods.cfg on startup');
        }
        if (!stats.savedConfig.autoIgnoredTools.includes('beep kenshi mod manager plus.mod')) {
          throw new Error('autoIgnoredTools should be persisted to config.json');
        }
        if (isLoadOrderDirty() || (saveBtn && saveBtn.classList.contains('is-dirty'))) {
          throw new Error('Inactive placeholder should NOT mark load order dirty');
        }

        // Switch to Filter -> Ignored and click Restore
        const filterBtn = document.getElementById('board-filter-btn');
        const filterPop = document.getElementById('board-filter-popover');
        filterBtn.click();
        const ignoredFacet = filterPop.querySelector('.filter-facet-item[data-facet="ignored"]');
        if (!ignoredFacet || !ignoredFacet.textContent.includes('1')) {
          throw new Error('Filter popover should list Ignored facet with count 1');
        }
        ignoredFacet.click();
        filterBtn.click();

        const ignoredCard = [...document.querySelectorAll('.mod-card.mod-ignored')]
          .find((c) => c.dataset.filename === 'BEEP Kenshi Mod Manager Plus.mod');
        if (!ignoredCard) throw new Error('Expected placeholder card in Filter -> Ignored');
        ignoredCard.querySelector('.btn-restore-inline').click();

        if (ignoredMods.has('BEEP Kenshi Mod Manager Plus.mod')) {
          throw new Error('Placeholder should be removed from ignoredMods after Restore');
        }

        // Reload mods: autoIgnoredTools must prevent re-ignoring
        await loadMods();
        if (ignoredMods.has('BEEP Kenshi Mod Manager Plus.mod')) {
          throw new Error('Restored placeholder must NOT be auto-ignored again on reload');
        }
      `,
    );

    // Scenario 2: Accidentally enabled placeholder in mods.cfg -> soft-ignored, unchecked in memory,
    // dirty state + Chinese status hint shown, still zero silent mods.cfg write.
    await runScenario(
      cdp,
      baseUrl,
      'Scenario 2: active placeholder auto-ignored with non-destructive hint & dirty state',
      {
        mods: [
          {
            filename: 'Cyber Beep Overhaul.mod',
            displayName: 'Cyber Beep Overhaul',
            filePath: 'C:/Games/Steam/workshop/content/233860/111111/Cyber Beep Overhaul.mod',
            source: 'steam',
            active: true,
            order: 0,
            dependencies: [],
            references: [],
            isToolPlaceholder: false,
          },
          {
            filename: 'BEEP Kenshi Mod Manager Plus.mod',
            displayName: 'BEEP Kenshi Mod Manager Plus',
            filePath: 'C:/Games/Kenshi/Mods/BEEP Kenshi Mod Manager Plus/BEEP Kenshi Mod Manager Plus.mod',
            source: 'local',
            active: true,
            order: 1,
            dependencies: [],
            references: [],
            isToolPlaceholder: true,
          },
        ],
      },
      `
        const stats = window.__testStats();
        if (stats.saveLoadOrderCalls !== 0) {
          throw new Error('Must NOT silently write mods.cfg even when placeholder was active');
        }
        const ph = mods.find((m) => m.filename === 'BEEP Kenshi Mod Manager Plus.mod');
        if (!ph || ph.active !== false || !ignoredMods.has(ph.filename)) {
          throw new Error('Active placeholder should be unchecked in memory and added to ignoredMods');
        }
        const statusText = (typeof statusBar !== 'undefined' && statusBar?.textContent) || '';
        if (!statusText.includes('管理器占位模组')) {
          throw new Error('Expected Chinese auto-ignore hint in status bar, got: ' + statusText);
        }
        if (!isLoadOrderDirty() || !saveBtn || !saveBtn.classList.contains('is-dirty')) {
          throw new Error('Active placeholder removal should mark load order as having unsaved changes');
        }
      `,
    );

    console.log('ALL TOOL PLACEHOLDER E2E TESTS PASSED');
  } finally {
    cdp.close();
    try { proc.kill(); } catch { /* ignore */ }
    server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
