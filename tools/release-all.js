#!/usr/bin/env node
'use strict';

// One-command local release pipeline for BEEP Kenshi Mod Manager Plus:
//   1. Build Tauri release binary (`npm run tauri:build`)
//   2. Zip, SHA-256 checksum, and Minisign signature (`npm run tauri:zip`)
//   3. Publish GitHub Release via `gh release create` (which triggers Gitee auto-sync)
//   4. Stage Steam Workshop bundle (`node tools/stage-workshop.js`)
//   5. Upload to Steam Workshop via local `steamcmd` (using cached local credentials)
//
// Usage:
//   npm run release:all -- --note "v1.6.1: ..."
//   npm run release:all -- --note "v1.6.1: ..." --dry-run

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const pkg = require('../package.json');
const REPO = 'lurmou/BEEP-Kenshi-Mod-Manager-Plus';

function parseArgs(argv) {
  const opts = {
    note: '',
    notesFile: '',
    steamAccount: process.env.STEAM_ACCOUNT || '',
    dryRun: false,
    skipBuild: false,
    skipWorkshop: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--skip-build') {
      opts.skipBuild = true;
    } else if (arg === '--skip-workshop') {
      opts.skipWorkshop = true;
    } else if (arg === '--note' && argv[i + 1] != null) {
      opts.note = argv[++i];
    } else if (arg === '--notes-file' && argv[i + 1] != null) {
      opts.notesFile = argv[++i];
    } else if (arg === '--steam-account' && argv[i + 1] != null) {
      opts.steamAccount = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function printHelp() {
  console.log([
    'Usage: npm run release:all -- --note "<release notes>" [options]',
    '',
    'Options:',
    '  --note <text>            Release & Workshop changelog note (required unless --notes-file)',
    '  --notes-file <path>      Read full GitHub Release notes from a markdown file',
    '  --steam-account <user>   SteamCMD login account (auto-detected from steamcmd config.vdf if omitted)',
    '  --skip-build             Reuse existing release binary & dist-tauri zip',
    '  --skip-workshop          Only publish GitHub Release (and Gitee auto-sync)',
    '  --dry-run                Validate environment and print steps without publishing',
  ].join('\n'));
}

function findSteamCmd() {
  const candidates = [
    process.env.STEAMCMD_BIN,
    'D:\\Tools\\steamcmd\\steamcmd.exe',
    'C:\\steamcmd\\steamcmd.exe',
    'D:\\steamcmd\\steamcmd.exe',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['steamcmd'], {
    encoding: 'utf8',
  });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0];
  }
  return null;
}

function detectCachedSteamAccount(steamCmdPath) {
  if (!steamCmdPath) return '';
  const cfgPath = path.join(path.dirname(steamCmdPath), 'config', 'config.vdf');
  if (!fs.existsSync(cfgPath)) return '';
  const raw = fs.readFileSync(cfgPath, 'utf8');
  const m = raw.match(/"Accounts"\s*\{\s*"([^"]+)"\s*\{/);
  return m ? m[1] : '';
}

function runStep(label, cmd, args, opts = {}) {
  console.log(`\n==> ${label}`);
  if (opts.dryRun) {
    const shown = args.map((a, i) => (args[i - 1] === '+login' ? '<account>' : a));
    console.log(`  [dry-run] ${cmd} ${shown.join(' ')}`);
    return;
  }
  const env = { ...process.env, ...(opts.env || {}) };
  execFileSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: opts.shell || false,
    env,
  });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const version = pkg.version;
  const tag = `v${version}`;
  const notesBody = opts.notesFile
    ? fs.readFileSync(path.resolve(ROOT, opts.notesFile), 'utf8').trim()
    : opts.note.trim();

  if (!notesBody) {
    printHelp();
    throw new Error('Missing --note or --notes-file.');
  }

  const workshopNote = opts.note.trim() || `${tag} release`;
  const steamCmd = opts.skipWorkshop ? null : findSteamCmd();
  const steamAccount = opts.steamAccount || detectCachedSteamAccount(steamCmd);

  if (!opts.skipWorkshop) {
    if (!steamCmd) {
      throw new Error('steamcmd not found. Set STEAMCMD_BIN or pass --skip-workshop.');
    }
    if (!steamAccount) {
      throw new Error('No cached Steam account found in steamcmd config.vdf. Pass --steam-account <user>.');
    }
  }

  // Prefer D:\Project\.tmp on Windows if D:\Project exists to avoid C: ENOSPC during cargo builds.
  const buildEnv = {};
  if (process.platform === 'win32' && fs.existsSync('D:\\Project')) {
    const tmpDir = 'D:\\Project\\.tmp';
    if (!opts.dryRun) fs.mkdirSync(tmpDir, { recursive: true });
    buildEnv.TEMP = tmpDir;
    buildEnv.TMP = tmpDir;
  }

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const zipPath = path.join('dist-tauri', `BEEP-Plus-${version}-win.zip`);
  const shaPath = `${zipPath}.sha256`;
  const sigPath = `${zipPath}.sig`;
  const vdfPath = path.join(ROOT, 'dist-tauri', 'workshop-update.vdf');

  console.log(`Release target : ${tag} (${REPO})`);
  console.log(`Workshop upload: ${opts.skipWorkshop ? 'skipped' : `${steamCmd} (account configured)`}`);

  if (!opts.skipBuild) {
    runStep('1/5 Build Tauri release binary', npmCmd, ['run', 'tauri:build'], {
      dryRun: opts.dryRun,
      shell: true,
      env: buildEnv,
    });
    runStep('2/5 Package zip, SHA-256 & Minisign signature', npmCmd, ['run', 'tauri:zip'], {
      dryRun: opts.dryRun,
      shell: true,
      env: buildEnv,
    });
  } else {
    console.log('\n==> 1-2/5 Skipped build (--skip-build)');
  }

  if (!opts.dryRun) {
    for (const reqFile of [zipPath, shaPath, sigPath]) {
      if (!fs.existsSync(path.join(ROOT, reqFile))) {
        throw new Error(`Missing release artifact: ${reqFile}`);
      }
    }
  }

  runStep(
    '3/5 Publish GitHub Release (auto-triggers Gitee mirror)',
    'gh',
    [
      'release',
      'create',
      tag,
      zipPath,
      shaPath,
      sigPath,
      '--repo',
      REPO,
      '--target',
      'main',
      '--title',
      `BEEP Plus ${tag}`,
      '--notes',
      notesBody,
    ],
    { dryRun: opts.dryRun },
  );

  if (!opts.skipWorkshop) {
    runStep(
      '4/5 Stage Steam Workshop bundle',
      process.execPath,
      [path.join('tools', 'stage-workshop.js'), '--note', workshopNote],
      { dryRun: opts.dryRun },
    );
    runStep(
      '5/5 Upload to Steam Workshop via SteamCMD',
      steamCmd,
      ['+login', steamAccount, '+workshop_build_item', vdfPath, '+quit'],
      { dryRun: opts.dryRun },
    );
  }

  if (!opts.dryRun && buildEnv.TEMP && fs.existsSync(buildEnv.TEMP)) {
    try { fs.rmSync(buildEnv.TEMP, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  console.log(`\nDone! ${tag} release pipeline completed.`);
}

try {
  main();
} catch (err) {
  console.error(`\nRelease failed: ${err.message}`);
  process.exit(1);
}
