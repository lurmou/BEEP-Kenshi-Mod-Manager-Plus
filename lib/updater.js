// Update checker and in-place installer.
//
// Two independent problems are handled here:
//
// 1. Source. The old updater only talked to api.github.com, which is unreachable for
//    a large share of players. Sources are now tried in order: a static JSON manifest
//    you host yourself, then GitHub Releases. Put your own host first (see
//    CUSTOM_SOURCES) and GitHub stays as the fallback that needs no maintenance.
//
// 2. Applying. You cannot overwrite a running .exe on Windows — the image is locked,
//    so "extract over the install directory" silently fails on the one file that
//    matters. The update is unpacked to a staging folder, then a detached helper
//    waits for this process to exit, copies the files in, and relaunches.

const https = require('https');
const http = require('http');
const { getAgent } = require('./network');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const GITHUB_REPO = 'lurmou/BEEP-Kenshi-Mod-Manager-Plus';
const CURRENT_VERSION = require('../package.json').version;
const USER_AGENT = 'beep-kenshi-mod-manager-plus';

// Static update manifests, tried before GitHub. Format served at the URL:
//
//   {
//     "version": "1.3.1",
//     "win":     "https://example.com/beep-plus/BEEP-Plus-1.3.1-win.zip",
//     "linux":   "https://example.com/beep-plus/BEEP-Plus-1.3.1-linux.zip",
//     "notes":   "what changed",
//     "page":    "https://example.com/beep-plus"
//   }
//
// Add an entry here and it takes priority over GitHub — no other code change needed.
const CUSTOM_SOURCES = [
  // 'https://your-server.example/beep-plus/version.json',
];

// Remembers the last resolved release so downloadAndApplyUpdate can tell whether a
// URL came from a source we control (and skip GitHub-specific naming heuristics).
let lastResolved = null;

function fetchText(url, redirects = 4) {
  return new Promise((resolve) => {
    if (redirects < 0) return resolve(null);

    let target;
    try {
      target = new URL(url);
    } catch {
      return resolve(null);
    }

    const client = target.protocol === 'http:' ? http : https;
    // HTTPS through a proxy needs the tunnel agent; plain http keeps the default path.
    const reqOptions = { headers: { 'User-Agent': USER_AGENT } };
    const proxyAgent = client === https ? getAgent() : undefined;
    if (proxyAgent) reqOptions.agent = proxyAgent;
    const req = client.get(target, reqOptions, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        resolve(fetchText(new URL(res.headers.location, target).toString(), redirects - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        resolve(null);
        return;
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
    });

    req.on('error', () => resolve(null));
    req.setTimeout(8000, () => { req.destroy(); resolve(null); });
  });
}

async function checkCustomSource(url) {
  const raw = await fetchText(url);
  if (!raw) return null;

  let info;
  try {
    info = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!info || !info.version) return null;

  const latest = String(info.version).replace(/^v/, '');
  const downloadUrl = process.platform === 'win32' ? info.win : process.platform === 'linux' ? info.linux : null;

  return {
    hasUpdate: compareVersions(latest, CURRENT_VERSION) > 0,
    currentVersion: CURRENT_VERSION,
    latestVersion: latest,
    downloadUrl: downloadUrl || null,
    releaseUrl: info.page || url,
    releaseName: info.name || `v${latest}`,
    body: info.notes || '',
    source: 'custom',
  };
}

async function checkGithub() {
  const raw = await fetchText(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`);
  if (!raw) return null;

  try {
    const release = JSON.parse(raw);
    const latest = (release.tag_name || '').replace(/^v/, '');
    if (!latest) return null;

    // Pick the asset for THIS OS. GitHub lists assets in upload order, not by
    // platform — taking the first .zip handed Windows users the Linux build.
    const assets = (release.assets || []).filter((a) => a.browser_download_url);
    let asset = null;
    if (process.platform === 'win32') {
      asset = assets.find((a) => /win/i.test(a.name) && a.name.toLowerCase().endsWith('.zip'));
    } else if (process.platform === 'linux') {
      asset = assets.find((a) => /linux/i.test(a.name));
    }

    return {
      hasUpdate: compareVersions(latest, CURRENT_VERSION) > 0,
      currentVersion: CURRENT_VERSION,
      latestVersion: latest,
      downloadUrl: asset ? asset.browser_download_url : null,
      releaseUrl: release.html_url || `https://github.com/${GITHUB_REPO}/releases/latest`,
      releaseName: release.name || `v${latest}`,
      body: release.body || '',
      source: 'github',
    };
  } catch {
    return null;
  }
}

/**
 * Look for a newer version. Custom sources win; GitHub is the fallback.
 * Returns null only when every source failed.
 */
async function checkForUpdate() {
  for (const url of CUSTOM_SOURCES) {
    const result = await checkCustomSource(url);
    if (result) {
      lastResolved = result;
      return result;
    }
  }

  const github = await checkGithub();
  if (github) lastResolved = github;
  return github || null;
}

function downloadFile(url, destPath, redirects = 4, onProgress = null) {
  return new Promise((resolve) => {
    if (redirects < 0) return resolve({ ok: false, error: 'Too many redirects' });

    let target;
    try {
      target = new URL(url);
    } catch {
      return resolve({ ok: false, error: 'Invalid download URL' });
    }

    const client = target.protocol === 'http:' ? http : https;
    // HTTPS through a proxy needs the tunnel agent; plain http keeps the default path.
    const reqOptions = { headers: { 'User-Agent': USER_AGENT } };
    const proxyAgent = client === https ? getAgent() : undefined;
    if (proxyAgent) reqOptions.agent = proxyAgent;
    const req = client.get(target, reqOptions, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        resolve(downloadFile(new URL(res.headers.location, target).toString(), destPath, redirects - 1, onProgress));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        resolve({ ok: false, error: `Download failed: HTTP ${res.statusCode}` });
        return;
      }

      const total = Number(res.headers['content-length']) || 0;
      let received = 0;
      if (onProgress) {
        // A hundred-plus MB download with no feedback looks like a hang.
        res.on('data', (chunk) => {
          received += chunk.length;
          onProgress({ received, total });
        });
      }
      const file = fs.createWriteStream(destPath);
      res.pipe(file);
      file.on('finish', () => {
        file.close(() => resolve({ ok: true }));
      });
      file.on('error', (err) => resolve({ ok: false, error: err.message }));
    });

    req.on('error', (err) => resolve({ ok: false, error: err.message }));
    req.setTimeout(120000, () => { req.destroy(); resolve({ ok: false, error: 'Download timed out' }); });
  });
}

function runPowerShell(command, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
    });

    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      resolve({ ok: false, error: 'Extraction timed out' });
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });

    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ ok: true });
      else resolve({ ok: false, error: stderr.trim() || `PowerShell exited with ${code}` });
    });
  });
}

// electron-builder zips the contents of the output directory, so the archive root is
// usually the app root. Tolerate an extra wrapping folder too.
function findAppRoot(dir, exeName) {
  if (fs.existsSync(path.join(dir, exeName))) return dir;
  try {
    const dirs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
    if (dirs.length === 1) {
      const inner = path.join(dir, dirs[0].name);
      if (fs.existsSync(path.join(inner, exeName))) return inner;
    }
  } catch { /* fall through */ }
  return dir;
}

// The helper is deliberately plain ASCII: paths are passed through environment
// variables (Unicode-safe) instead of being embedded in a .cmd file, so a user
// profile with non-Latin characters cannot corrupt it.
const HELPER_SCRIPT = `@echo off
:wait
tasklist /FI "PID eq %BEEP_PID%" 2>nul | find "%BEEP_PID%" >nul
if not errorlevel 1 (
  timeout /t 1 /nobreak >nul
  goto wait
)
robocopy "%BEEP_SRC%" "%BEEP_DST%" /E /IS /IT /R:5 /W:2 /NFL /NDL /NJH /NJS >nul
start "" "%BEEP_EXE%"
rd /s /q "%BEEP_SRC%" >nul 2>nul
`;

/**
 * Download, unpack to a staging folder, then hand the swap to a detached helper that
 * waits for this process to exit. Returns { success, error?, willRestart? }.
 * The caller is expected to quit the app when willRestart is true.
 */
async function downloadAndApplyUpdate(downloadUrl, appPath, exeName, onProgress = null) {
  if (process.platform !== 'win32') {
    return { success: false, error: 'Automatic install is only supported on Windows. Please download the update manually.' };
  }

  const fileName = (downloadUrl || '').split('?')[0].split('/').pop().toLowerCase();
  if (!fileName.endsWith('.zip')) {
    return { success: false, error: 'The update asset is not a .zip archive.' };
  }

  // GitHub assets must carry "win" in the name; a self-hosted manifest is trusted.
  const trusted = Boolean(lastResolved && lastResolved.downloadUrl === downloadUrl && lastResolved.source === 'custom');
  if (!trusted && !/win/.test(fileName)) {
    return { success: false, error: 'Refusing to install a non-Windows build. Download the update manually.' };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beep-update-'));
  const zipPath = path.join(tmpDir, 'update.zip');
  const stagingDir = path.join(tmpDir, 'staging');

  const downloaded = await downloadFile(downloadUrl, zipPath, 4, onProgress);
  if (!downloaded.ok) return { success: false, error: downloaded.error };

  fs.mkdirSync(stagingDir, { recursive: true });
  const extracted = await runPowerShell(
    `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${stagingDir.replace(/'/g, "''")}' -Force`,
    180000,
  );
  if (!extracted.ok) return { success: false, error: `Extraction failed: ${extracted.error}` };

  const sourceDir = findAppRoot(stagingDir, exeName);
  const exePath = path.join(appPath, exeName);

  const helperPath = path.join(tmpDir, 'apply-update.cmd');
  fs.writeFileSync(helperPath, HELPER_SCRIPT, 'ascii');

  const helper = spawn('cmd.exe', ['/c', helperPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      BEEP_PID: String(process.pid),
      BEEP_SRC: sourceDir,
      BEEP_DST: appPath,
      BEEP_EXE: exePath,
    },
  });
  helper.unref();

  return { success: true, willRestart: true };
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

module.exports = { checkForUpdate, downloadAndApplyUpdate, CUSTOM_SOURCES, GITHUB_REPO };
