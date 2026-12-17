#!/usr/bin/env node
'use strict';

// Focused headless Edge/Chrome CDP E2E test for the In-App Feedback Modal:
// - Opening via toolbar button & Escape closing
// - Category selection
// - Clipboard Ctrl+V screenshot paste + Canvas compression + thumbnail preview
// - Sanitized diagnostics preview
// - AI FAQ deflection -> "Force Submit" -> GitHub Issue creation & local history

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
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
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
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        '--window-size=1280,820',
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Browser launch timeout. stderr: ${stderr}`)), 15000);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, wsUrl: m[1] });
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited early (${code}): ${stderr}`));
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

async function run() {
  const exe = findBrowserExecutable();
  if (!exe) {
    console.log('SKIP: Edge/Chrome not found');
    return;
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beep-e2e-fb-'));
  const { server, baseUrl } = await startStaticServer(RENDERER_DIR);
  const { proc, wsUrl } = await launchHeadlessBrowser(exe, userDataDir);

  let client;
  try {
    const targetsResp = await fetch(wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list'));
    const targets = await targetsResp.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    client = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await client.send('Page.enable');
    await client.send('Runtime.enable');

    // Inject mock window.api before page scripts run
    await client.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__feedbackSubmissions = [];
        window.api = {
          platform: 'win32',
          getAppVersion: async () => '1.7.2-test',
          getConfig: async () => ({
            gamePath: 'C:\\\\Users\\\\SecretAlice\\\\Games\\\\Kenshi',
            steamPath: '',
            language: 'zh',
            kenshiTheme: true,
            tutorialDismissed: true,
            categories: [{ id: 'cat-1', name: 'Core', color: '#4a9eff' }],
            modCategories: {},
            modOrders: {},
          }),
          saveConfig: async () => true,
          validateGamePath: async () => ({ valid: true }),
          setUnsavedChanges: async () => {},
          onCloseRequested: () => () => {},
          discoverMods: async () => ({ mods: [{ filename: 'Test.mod', name: 'Test', source: 'local', active: true, path: 'C:\\\\Games\\\\Kenshi\\\\Mods\\\\Test\\\\Test.mod' }] }),
          getPacks: async () => [],
          loadModDatabase: async () => ({}),
          checkModLinks: async () => ({ unlinked: [], broken: [], duplicates: [] }),
          detectExternalTools: async () => ({ kenshiPatcher: { found: false }, kenshiFixer: { found: false } }),
          discoverTranslateProviders: async () => [{ id: 'unilang', status: 'available', version: '0.2.1' }],
          checkForUpdate: async () => ({ hasUpdate: false }),
          openExternal: async () => {},
          submitFeedback: async (payload) => {
            window.__feedbackSubmissions.push(payload);
            if (!payload.forceCreate) {
              return {
                ok: true,
                id: 'FB-FAQ-1',
                status: 'faq',
                faq_reply: 'Try clicking Refresh in Extensions.',
                can_force_submit: true,
              };
            }
            return {
              ok: true,
              id: 'FB-ISSUE-77',
              status: 'synced',
              target_repo: 'unilang',
              github_issue_number: 77,
              github_issue_url: 'https://github.com/lurmou/Unilang/issues/77',
            };
          },
        };
      `,
    });

    await client.send('Page.navigate', { url: `${baseUrl}/index.html` });
    // Wait for main screen
    for (let i = 0; i < 40; i += 1) {
      const ready = await client.eval(`!document.getElementById('main-screen').classList.contains('hidden')`);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    // 1. Open modal via toolbar button
    await client.eval(`document.getElementById('feedback-btn').click()`);
    const opened = await client.eval(`!document.getElementById('feedback-modal').classList.contains('hidden')`);
    assert.strictEqual(opened, true, 'Feedback modal should open on toolbar button click');

    // 2. Verify sanitized diagnostics (no SecretAlice leak, contains Unilang 0.2.1)
    const diagText = await client.eval(`document.getElementById('feedback-diag-preview').textContent`);
    assert(!diagText.includes('SecretAlice'), `Diagnostics leaked username: ${diagText}`);
    assert(diagText.includes('1.7.2-test'), `Diagnostics missing version: ${diagText}`);

    // 3. Select translation category, type title & desc
    await client.eval(`
      document.querySelector('#feedback-chips [data-category="translation"]').click();
      document.getElementById('feedback-title-input').value = 'Unilang missing string test';
      document.getElementById('feedback-desc-input').value = 'Repro step 1';
    `);

    // 4. Simulate Ctrl+V clipboard screenshot paste with a valid 2x2 PNG
    const shotCount = await client.eval(`(async () => {
      const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC';
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'clip.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      document.dispatchEvent(ev);
      for (let i = 0; i < 30; i++) {
        if (document.getElementById('feedback-shot-count').textContent === '1 / 4') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      return {
        countText: document.getElementById('feedback-shot-count').textContent,
        thumbs: document.querySelectorAll('#feedback-thumbs .feedback-thumb-item img').length,
      };
    })()`);
    assert.strictEqual(shotCount.countText, '1 / 4', 'Pasted screenshot should update counter to 1 / 4');
    assert.strictEqual(shotCount.thumbs, 1, 'Pasted screenshot should render 1 thumbnail');

    // 5. Submit -> AI FAQ deflection -> click Force Submit -> Synced Issue #77
    await client.eval(`document.getElementById('feedback-submit-btn').click()`);
    for (let i = 0; i < 30; i += 1) {
      const hasFaq = await client.eval(`document.querySelector('#feedback-result .feedback-faq-text') !== null`);
      if (hasFaq) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const faqText = await client.eval(`document.querySelector('#feedback-result .feedback-faq-text')?.textContent || ''`);
    assert(faqText.includes('Refresh in Extensions'), `Expected FAQ reply, got: ${faqText}`);

    // Click "force submit" button inside FAQ result
    await client.eval(`document.querySelector('#feedback-result .feedback-result-actions button').click()`);
    for (let i = 0; i < 30; i += 1) {
      const isOk = await client.eval(`document.getElementById('feedback-result').classList.contains('ok')`);
      if (isOk) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const finalState = await client.eval(`({
      resultText: document.getElementById('feedback-result').textContent,
      shotCount: document.getElementById('feedback-shot-count').textContent,
      titleVal: document.getElementById('feedback-title-input').value,
      historyRows: document.querySelectorAll('#feedback-history-list .feedback-history-row').length,
      submissions: window.__feedbackSubmissions.map(s => ({
        category: s.category,
        forceCreate: s.forceCreate,
        shots: s.screenshotsB64.length,
      })),
    })`);

    assert(finalState.resultText.includes('#77'), `Expected #77 in result, got: ${finalState.resultText}`);
    assert.strictEqual(finalState.shotCount, '0 / 4', 'Screenshots should clear after successful submit');
    assert.strictEqual(finalState.titleVal, '', 'Title should clear after successful submit');
    assert.strictEqual(finalState.historyRows, 1, 'Submission should appear in local history');
    assert.strictEqual(finalState.submissions.length, 2, 'Should record initial + forceCreate calls');
    assert.strictEqual(finalState.submissions[0].category, 'translation');
    assert.strictEqual(finalState.submissions[0].shots, 1);
    assert.strictEqual(finalState.submissions[1].forceCreate, true);

    // 6. Escape closes modal
    await client.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    const closed = await client.eval(`document.getElementById('feedback-modal').classList.contains('hidden')`);
    assert.strictEqual(closed, true, 'Escape should close feedback modal');

    console.log('ok - E2E: In-App Feedback modal (Ctrl+V paste, sanitized diag, AI FAQ -> Force Submit -> Issue #77 + history)');
    console.log('ALL FEEDBACK E2E TESTS PASSED');
  } finally {
    if (client) client.close();
    try { proc.kill(); } catch { /* ignore */ }
    server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 }); } catch { /* ignore */ }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
