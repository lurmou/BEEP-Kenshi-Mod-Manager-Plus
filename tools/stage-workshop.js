#!/usr/bin/env node
// Assemble a clean Steam Workshop content directory and SteamCMD VDF for updating
// BEEP Kenshi Mod Manager Plus without touching Steam Workshop multi-language
// descriptions, screenshots, or local user config files.
//
// Usage:
//   npm run tauri:build
//   npm run workshop:stage -- --note "v1.5.1: ..."
//   steamcmd +login <steam_account> +workshop_build_item "<repo>/dist-tauri/workshop-update.vdf" +quit

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const APP_ID = '233860';
const DEFAULT_PUBLISHED_ID = '3851327721';
const DEFAULT_UNILANG_SHA256 = '838fa31073d2af0b4d3157acdeaff4c41abaad4c36e19343c12dcb3cbd36b117';
const MOD_DIR_NAME = 'BEEP Kenshi Mod Manager Plus';
const REQUIRED_TEMPLATE_FILES = [
  'BEEP Kenshi Mod Manager Plus.mod',
  '_BEEP Kenshi Mod Manager Plus.img',
  '_BEEP Kenshi Mod Manager Plus.info',
];

function parseArgs(argv) {
  const opts = {
    publishedId: DEFAULT_PUBLISHED_ID,
    unilangSha256: DEFAULT_UNILANG_SHA256,
    note: '',
    template: process.env.WORKSHOP_TEMPLATE_DIR || '',
    out: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    const next = argv[i + 1];
    if ((arg === '--note' || arg === '--published-id' || arg === '--template' || arg === '--out' || arg === '--unilang-sha256') && next == null) {
      throw new Error(`Missing value for ${arg}`);
    }
    if (arg === '--note') {
      opts.note = next;
      i += 1;
    } else if (arg === '--published-id') {
      opts.publishedId = next;
      i += 1;
    } else if (arg === '--template') {
      opts.template = next;
      i += 1;
    } else if (arg === '--out') {
      opts.out = next;
      i += 1;
    } else if (arg === '--unilang-sha256') {
      opts.unilangSha256 = next;
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function hasTemplateFiles(dir) {
  return Boolean(dir) && REQUIRED_TEMPLATE_FILES.every((f) => fs.existsSync(path.join(dir, f)));
}

function queryWindowsReg(key, valueName) {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync('reg.exe', ['query', key, '/v', valueName], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const re = new RegExp(`^\\s*${valueName}\\s+REG_\\w+\\s+(.+)$`, 'im');
    const match = re.exec(out);
    return match ? path.normalize(match[1].trim()) : '';
  } catch {
    return '';
  }
}

function findSteamRoots() {
  const candidates = [
    process.env.STEAM_PATH,
    queryWindowsReg('HKCU\\Software\\Valve\\Steam', 'SteamPath'),
    queryWindowsReg('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'),
    process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'Steam') : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Steam') : '',
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
    'D:\\Steam',
    'E:\\Steam',
  ];
  return [...new Set(candidates.filter((p) => p && fs.existsSync(p)))];
}

function parseLibraryPaths(steamRoot) {
  const libraries = [steamRoot];
  const vdfPath = path.join(steamRoot, 'steamapps', 'libraryfolders.vdf');
  if (!fs.existsSync(vdfPath)) {
    return libraries;
  }
  const raw = fs.readFileSync(vdfPath, 'utf8');
  const re = /"path"\s+"((?:[^"\\]|\\.)+)"/g;
  let match = re.exec(raw);
  while (match) {
    const lib = match[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"');
    if (lib && fs.existsSync(lib)) {
      libraries.push(lib);
    }
    match = re.exec(raw);
  }
  return [...new Set(libraries)];
}

function discoverTemplateDir(publishedId, explicitDir) {
  if (explicitDir) {
    const resolved = path.resolve(explicitDir);
    if (!hasTemplateFiles(resolved)) {
      throw new Error(
        `Missing required Workshop template files (${REQUIRED_TEMPLATE_FILES.join(', ')}) in ${resolved}`,
      );
    }
    return resolved;
  }

  for (const steamRoot of findSteamRoots()) {
    for (const lib of parseLibraryPaths(steamRoot)) {
      const candidates = [
        path.join(lib, 'steamapps', 'workshop', 'content', APP_ID, publishedId),
        path.join(lib, 'steamapps', 'common', 'Kenshi', 'mods', MOD_DIR_NAME),
      ];
      for (const candidate of candidates) {
        if (hasTemplateFiles(candidate)) {
          return candidate;
        }
      }
    }
  }

  throw new Error(
    `Could not locate Workshop placeholder files (${REQUIRED_TEMPLATE_FILES.join(', ')}). ` +
      'Pass --template "<path-to-mod-folder>" or set WORKSHOP_TEMPLATE_DIR.',
  );
}

function sha256Hex(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function escapeVdfString(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ');
}

function updateModInfoTimestamp(rawInfo) {
  const isoNow = new Date().toISOString();
  if (/<lastUpdate>[\s\S]*?<\/lastUpdate>/.test(rawInfo)) {
    return rawInfo.replace(/<lastUpdate>[\s\S]*?<\/lastUpdate>/, `<lastUpdate>${isoNow}</lastUpdate>`);
  }
  return rawInfo;
}

function buildReadme(version, exeSha256, unilangSha256) {
  return [
    `BEEP Kenshi Mod Manager Plus (v${version})`,
    '',
    '[中文]',
    '- 本工具为独立 Mod 管理器，无需在 Kenshi 游戏启动器中勾选本 Mod。',
    '- 请直接双击运行同目录下的 beep-kenshi-mod-manager-plus.exe（建议右键 -> 发送到 -> 桌面快捷方式）。',
    '- 注意：请保持 WebView2Loader.dll 与 exe 位于同一目录，勿单独移动 exe。',
    '- 开源仓库与独立版下载：https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus',
    '- 国内 Gitee 镜像仓库：https://gitee.com/lurmoumu/BEEP-Kenshi-Mod-Manager-Plus',
    '- Unilang 翻译扩展开源仓库：https://github.com/lurmou/Unilang',
    `- beep-kenshi-mod-manager-plus.exe SHA-256: ${exeSha256}`,
    `- unilang.exe SHA-256: ${unilangSha256}`,
    '',
    '[English]',
    '- Standalone Mod Manager. Do NOT enable this mod in the Kenshi launcher.',
    '- Run beep-kenshi-mod-manager-plus.exe directly (right-click -> Send to -> Desktop to create a shortcut).',
    '- Keep WebView2Loader.dll next to the executable.',
    '- Open-source repo & releases: https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus',
    '- Gitee mirror: https://gitee.com/lurmoumu/BEEP-Kenshi-Mod-Manager-Plus',
    '- Unilang translation extension: https://github.com/lurmou/Unilang',
    `- beep-kenshi-mod-manager-plus.exe SHA-256: ${exeSha256}`,
    `- unilang.exe SHA-256: ${unilangSha256}`,
    '',
  ].join('\r\n');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        'Usage: node tools/stage-workshop.js [options]',
        '  --note <text>           Workshop changenote (default: "v<version> update")',
        '  --published-id <id>     Steam Workshop item ID (default: 3851327721)',
        '  --template <dir>        Folder with .mod, .img, .info placeholder files',
        '  --out <dir>             Output contentfolder (default: dist-tauri/workshop-stage)',
        '  --unilang-sha256 <hex>  SHA-256 printed in README.txt for unilang.exe',
      ].join('\n'),
    );
    return;
  }

  const root = path.join(__dirname, '..');
  const pkg = require(path.join(root, 'package.json'));
  const releaseDir = path.join(root, 'src-tauri', 'target', 'release');
  const exeSrc = path.join(releaseDir, 'beep-kenshi-mod-manager-plus.exe');
  const loaderSrc = path.join(releaseDir, 'WebView2Loader.dll');

  if (!fs.existsSync(exeSrc)) {
    throw new Error(`Missing ${exeSrc}. Run "npm run tauri:build" first.`);
  }
  if (!fs.existsSync(loaderSrc)) {
    throw new Error(`Missing ${loaderSrc}. Run "npm run tauri:build" first.`);
  }

  const templateDir = discoverTemplateDir(opts.publishedId, opts.template);
  const outRoot = path.join(root, 'dist-tauri');
  const stageDir = opts.out ? path.resolve(opts.out) : path.join(outRoot, 'workshop-stage');
  const vdfPath = path.join(outRoot, 'workshop-update.vdf');

  fs.mkdirSync(outRoot, { recursive: true });
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  // Copy placeholder mod files (read-only from templateDir).
  fs.copyFileSync(
    path.join(templateDir, 'BEEP Kenshi Mod Manager Plus.mod'),
    path.join(stageDir, 'BEEP Kenshi Mod Manager Plus.mod'),
  );
  fs.copyFileSync(
    path.join(templateDir, '_BEEP Kenshi Mod Manager Plus.img'),
    path.join(stageDir, '_BEEP Kenshi Mod Manager Plus.img'),
  );
  const rawInfo = fs.readFileSync(path.join(templateDir, '_BEEP Kenshi Mod Manager Plus.info'), 'utf8');
  fs.writeFileSync(
    path.join(stageDir, '_BEEP Kenshi Mod Manager Plus.info'),
    updateModInfoTimestamp(rawInfo),
    'utf8',
  );

  // Copy built executable and WebView2Loader.dll.
  const exeDst = path.join(stageDir, 'beep-kenshi-mod-manager-plus.exe');
  const loaderDst = path.join(stageDir, 'WebView2Loader.dll');
  fs.copyFileSync(exeSrc, exeDst);
  fs.copyFileSync(loaderSrc, loaderDst);

  const exeSha256 = sha256Hex(exeDst);
  fs.writeFileSync(
    path.join(stageDir, 'README.txt'),
    buildReadme(pkg.version, exeSha256, opts.unilangSha256),
    'utf8',
  );

  // Intentionally omit title, description, previewfile, and visibility so SteamCMD
  // updates only the item contents and preserves multi-language Workshop web tabs.
  const changenote = opts.note || `v${pkg.version} update`;
  const vdfBody = [
    '"workshopitem"',
    '{',
    `\t"appid"\t\t"${escapeVdfString(APP_ID)}"`,
    `\t"publishedfileid"\t\t"${escapeVdfString(opts.publishedId)}"`,
    `\t"contentfolder"\t\t"${escapeVdfString(stageDir)}"`,
    `\t"changenote"\t\t"${escapeVdfString(changenote)}"`,
    '}',
    '',
  ].join('\n');
  fs.writeFileSync(vdfPath, vdfBody, 'utf8');

  console.log(`Template source : ${templateDir}`);
  console.log(`Staged folder   : ${stageDir}`);
  for (const name of fs.readdirSync(stageDir).sort()) {
    const size = fs.statSync(path.join(stageDir, name)).size;
    console.log(`  - ${name} (${size} bytes)`);
  }
  console.log(`EXE SHA-256     : ${exeSha256}`);
  console.log(`VDF generated   : ${vdfPath}`);
  console.log('');
  console.log('Upload command:');
  console.log(`  steamcmd +login <YOUR_STEAM_ACCOUNT> +workshop_build_item "${vdfPath}" +quit`);
}

main();
