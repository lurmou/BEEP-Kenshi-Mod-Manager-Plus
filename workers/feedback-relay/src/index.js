/**
 * Universal Multi-Project In-App Feedback Gateway (Cloudflare Worker + R2)
 *
 * Single Worker + single R2 bucket serving all registered apps via `payload.app`:
 *   - GET  /health                  -> service status & registered app IDs
 *   - GET  /img/:app/:filename      -> serves uploaded screenshots from R2
 *   - GET  /status/:app/:id         -> fetches receipt status from R2
 *   - POST /submit                  -> validates against APPS allowlist, scrubs
 *                                      sensitive data, stores screenshots in R2,
 *                                      runs optional AI triage/routing, and creates
 *                                      a structured GitHub Issue.
 */

import { getAppRegistry } from './apps.js';

const MAX_BODY_BYTES = 6 * 1024 * 1024;
const MAX_SCREENSHOTS = 4;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MIN_IMAGE_BYTES = 100;
const ISSUES_CACHE_TTL_MS = 15 * 60 * 1000;
const AI_TIMEOUT_MS = 8000;

const ALLOWED_CATEGORIES = new Set(['bug', 'feature', 'translation', 'crash', 'other']);

const CATEGORY_META = {
  bug: { label: 'Bug', ghLabels: ['bug'] },
  feature: { label: 'Feature Request', ghLabels: ['enhancement'] },
  translation: { label: 'Translation / Unilang', ghLabels: ['bug'] },
  crash: { label: 'Crash / Compatibility', ghLabels: ['bug'] },
  other: { label: 'Feedback', ghLabels: [] },
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Feedback-App, X-BEEP-Client',
  'Access-Control-Max-Age': '86400',
};

function jsonResp(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

function scrubSensitive(text) {
  if (!text) return '';
  let s = String(text);
  s = s.replace(/(authorization\s*[:=]\s*)(bearer\s+)?[a-z0-9._\-+/=]{8,}/gi, '$1[REDACTED]');
  s = s.replace(/([?&](?:p|t|s|password|token|apikey|api_key|secret)=)[^&\s]+/gi, '$1[REDACTED]');
  s = s.replace(/(\b(?:password|token|apikey|api_key|secret)\s*[=:]\s*)[^&\s,;"']+/gi, '$1[REDACTED]');
  s = s.replace(/\b(gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED_GH_TOKEN]');
  s = s.replace(/([A-Za-z]:\\Users\\)[^\\/\r\n"']+/gi, '$1%USER%');
  s = s.replace(/(\/Users\/)[^/\r\n"']+/g, '$1~');
  s = s.replace(/(\/home\/)[^/\r\n"']+/g, '$1~');
  return s;
}

function detectImageType(bytes) {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { ext: 'png', contentType: 'image/png' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { ext: 'gif', contentType: 'image/gif' };
  }
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  return null;
}

function decodeBase64(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomHex(byteCount) {
  const arr = new Uint8Array(byteCount);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function trimTrailingSlashes(input) {
  let s = String(input || '');
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(input)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function checkAndRecordRateLimit(env, appId, ip) {
  if (!env.FEEDBACK_BUCKET) return { allowed: true };
  const maxPerHour = Math.max(1, Number.parseInt(env.RATE_LIMIT_PER_HOUR || '6', 10) || 6);
  const key = `ratelimit/${appId}/${(await sha256Hex(ip || 'unknown')).slice(0, 24)}.json`;
  const now = Date.now();
  const windowStart = now - 3600 * 1000;

  let timestamps = [];
  try {
    const obj = await env.FEEDBACK_BUCKET.get(key);
    if (obj) {
      const parsed = await obj.json();
      if (Array.isArray(parsed)) timestamps = parsed.filter((t) => typeof t === 'number' && t > windowStart);
    }
  } catch {
    timestamps = [];
  }

  if (timestamps.length >= maxPerHour) return { allowed: false, limit: maxPerHour };

  timestamps.push(now);
  await env.FEEDBACK_BUCKET.put(key, JSON.stringify(timestamps), {
    httpMetadata: { contentType: 'application/json' },
  });
  return { allowed: true, remaining: maxPerHour - timestamps.length };
}

async function saveScreenshots(env, appId, screenshotsB64) {
  if (!env.FEEDBACK_BUCKET || !Array.isArray(screenshotsB64)) return [];
  const saved = [];
  const baseUrl = trimTrailingSlashes(env.PUBLIC_BASE_URL);

  for (const rawItem of screenshotsB64.slice(0, MAX_SCREENSHOTS)) {
    if (typeof rawItem !== 'string') continue;
    const trimmed = rawItem.trim();
    const match = trimmed.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i);
    const rawB64 = match ? match[2] : trimmed;
    if (rawB64.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64) continue;

    let bytes;
    try {
      bytes = decodeBase64(rawB64);
    } catch {
      continue;
    }
    if (bytes.length < MIN_IMAGE_BYTES || bytes.length > MAX_IMAGE_BYTES) continue;

    const detected = detectImageType(bytes);
    if (!detected) continue;

    const filename = `fb_${Math.floor(Date.now() / 1000)}_${randomHex(4)}.${detected.ext}`;
    await env.FEEDBACK_BUCKET.put(`screenshots/${appId}/${filename}`, bytes, {
      httpMetadata: { contentType: detected.contentType },
    });
    saved.push({
      filename,
      url: baseUrl ? `${baseUrl}/img/${appId}/${filename}` : `/img/${appId}/${filename}`,
    });
  }
  return saved;
}

function getRepoMapForApp(appId, appCfg) {
  return { [appId]: appCfg.repo, ...(appCfg.relatedRepos || {}) };
}

async function fetchOpenIssuesCached(env, appId, appCfg) {
  const repoMap = getRepoMapForApp(appId, appCfg);
  const cacheKey = `cache/${appId}_open_issues.json`;

  if (env.FEEDBACK_BUCKET) {
    try {
      const cached = await env.FEEDBACK_BUCKET.get(cacheKey);
      if (cached) {
        const data = await cached.json();
        if (data && typeof data.fetched_at === 'number' && Date.now() - data.fetched_at < ISSUES_CACHE_TTL_MS) {
          return data.repos || {};
        }
      }
    } catch {
      // ignore cache read error
    }
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Universal-Feedback-Relay/1.0',
  };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;

  async function fetchRepo(repo) {
    try {
      const resp = await fetch(`https://api.github.com/repos/${repo}/issues?state=open&per_page=30`, { headers });
      if (!resp.ok) return [];
      const arr = await resp.json();
      if (!Array.isArray(arr)) return [];
      return arr
        .filter((it) => !it.pull_request)
        .map((it) => ({
          number: it.number,
          title: String(it.title || '').slice(0, 120),
          url: String(it.html_url || ''),
        }));
    } catch {
      return [];
    }
  }

  const entries = await Promise.all(
    Object.entries(repoMap).map(async ([key, repo]) => [key, await fetchRepo(repo)])
  );
  const repos = Object.fromEntries(entries);

  if (env.FEEDBACK_BUCKET) {
    try {
      await env.FEEDBACK_BUCKET.put(
        cacheKey,
        JSON.stringify({ fetched_at: Date.now(), repos }),
        { httpMetadata: { contentType: 'application/json' } }
      );
    } catch {
      // ignore cache write error
    }
  }
  return repos;
}

async function runAiTriage(env, appId, appCfg, rec, openIssuesByKey) {
  const apiKey = String(env.AI_API_KEY || '').trim();
  if (!apiKey) return null;

  const provider = String(env.AI_PROVIDER || 'gemini').trim().toLowerCase();
  const model = String(env.AI_MODEL || (provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini')).trim();
  const repoMap = getRepoMapForApp(appId, appCfg);
  const repoKeys = Object.keys(repoMap);

  const issueDigest = {};
  for (const k of repoKeys) {
    issueDigest[k] = (openIssuesByKey[k] || []).slice(0, 25).map((i) => ({ n: i.number, t: i.title }));
  }

  const systemPrompt = [
    `You are the triage router for "${appCfg.name}" (app id: "${appId}").`,
    appCfg.aiContext ? `Context: ${appCfg.aiContext}` : '',
    `Allowed target_repo keys: ${repoKeys.map((k) => `"${k}" (${repoMap[k]})`).join(', ')}.`,
    'Return STRICT JSON only with keys: action ("create_issue"|"faq"|"duplicate"|"spam"|"needs_review"), target_repo, clean_title (<=90 chars, keep original language), labels (["bug"] or ["enhancement"]), summary (1-2 sentences), faq_reply (localized step-by-step reply ONLY when action is faq), duplicate_issue_number (0 unless duplicate).',
    'Rules: mark "spam" only for gibberish/ads/test posts; mark "duplicate" only when symptoms clearly match an exact open issue in open_issues; mark "faq" only for obvious config questions' +
      (appCfg.faqHints ? ` (e.g. ${appCfg.faqHints})` : '') +
      '; otherwise prefer "create_issue".',
  ]
    .filter(Boolean)
    .join('\n');

  const userPayload = JSON.stringify({
    app: appId,
    locale: rec.locale,
    category: rec.category,
    title: rec.title,
    description: rec.description,
    app_version: rec.app_version,
    channel: rec.channel,
    has_screenshots: rec.screenshots.length > 0,
    diagnostics_excerpt: rec.diagnostics.slice(0, 2000),
    open_issues: issueDigest,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  try {
    let rawText = '';
    if (provider === 'gemini') {
      const base = trimTrailingSlashes(env.AI_BASE_URL || 'https://generativelanguage.googleapis.com');
      const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPayload }] }],
          generationConfig: { temperature: 0.1, maxOutputTokens: 600, responseMimeType: 'application/json' },
        }),
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else {
      const base = trimTrailingSlashes(env.AI_BASE_URL || 'https://api.openai.com/v1');
      const resp = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 600,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPayload },
          ],
        }),
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      rawText = data?.choices?.[0]?.message?.content || '';
    }

    const parsed = JSON.parse(rawText);
    const validActions = new Set(['create_issue', 'faq', 'duplicate', 'spam', 'needs_review']);
    if (!validActions.has(parsed.action)) return null;

    const targetRepo = repoMap[parsed.target_repo] ? parsed.target_repo : appId;
    let dupIssue = null;
    if (parsed.action === 'duplicate' && Number.isInteger(parsed.duplicate_issue_number)) {
      dupIssue = (openIssuesByKey[targetRepo] || []).find((i) => i.number === parsed.duplicate_issue_number) || null;
      if (!dupIssue) parsed.action = 'create_issue';
    }

    return {
      action: parsed.action,
      target_repo: targetRepo,
      clean_title: scrubSensitive(String(parsed.clean_title || rec.title).trim()).slice(0, 100) || rec.title,
      labels: Array.isArray(parsed.labels)
        ? parsed.labels.filter((l) => typeof l === 'string' && /^[a-z0-9:_-]{1,32}$/i.test(l)).slice(0, 4)
        : [],
      summary: scrubSensitive(String(parsed.summary || '').trim()).slice(0, 400),
      faq_reply: String(parsed.faq_reply || '').trim().slice(0, 1500),
      duplicate_issue: dupIssue,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildIssueBody(appCfg, rec, triage) {
  const cat = CATEGORY_META[rec.category] || CATEGORY_META.other;
  const lines = [
    '## Description',
    rec.description || '_No additional description provided._',
    '',
    '## Environment',
    '| Field | Value |',
    '| :--- | :--- |',
    `| Feedback ID | \`${rec.id}\` |`,
    `| App | ${appCfg.name} (\`${rec.app}\`) |`,
    `| Category | ${cat.label} (\`${rec.category}\`) |`,
    `| App Version | \`${rec.app_version || 'unknown'}\` |`,
    `| Channel | \`${rec.channel || 'unknown'}\` |`,
    `| OS | \`${rec.os || 'unknown'}\` |`,
    `| Locale | \`${rec.locale || 'en'}\` |`,
  ];
  if (triage?.summary) lines.push('', '## AI Triage Note', `> ${triage.summary}`);
  if (rec.screenshots.length > 0) {
    lines.push('', '## Screenshots', ...rec.screenshots.map((s, i) => `![screenshot-${i + 1}](${s.url})`));
  }
  if (rec.diagnostics) {
    lines.push('', '<details>', '<summary>Sanitized Diagnostics</summary>', '', '```text', rec.diagnostics.slice(0, 6000), '```', '</details>');
  }
  lines.push('', `> Submitted via ${appCfg.name} in-app feedback.`);
  return lines.join('\n');
}

async function createGitHubIssue(env, appId, appCfg, rec, triage) {
  const token = String(env.GITHUB_TOKEN || '').trim();
  if (!token) return { ok: false, targetRepo: appId, error: 'github_token_not_configured' };

  const repoMap = getRepoMapForApp(appId, appCfg);
  const overrideKey = appCfg.categoryRepoOverrides?.[rec.category];
  const targetKey =
    (triage?.target_repo && repoMap[triage.target_repo] ? triage.target_repo : null) ||
    (overrideKey && repoMap[overrideKey] ? overrideKey : null) ||
    appId;
  const repo = repoMap[targetKey];

  const cat = CATEGORY_META[rec.category] || CATEGORY_META.other;
  const baseTitle = triage?.clean_title || rec.title;
  const issueTitle = (baseTitle.startsWith('[') ? baseTitle : `[${cat.label}] ${baseTitle}`).slice(0, 120);
  const body = buildIssueBody(appCfg, rec, triage);
  const labels = Array.from(new Set([...(triage?.labels || cat.ghLabels)]));

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Universal-Feedback-Relay/1.0',
    'Content-Type': 'application/json; charset=utf-8',
  };

  async function postIssue(withLabels) {
    const payload = { title: issueTitle, body };
    if (withLabels && labels.length > 0) payload.labels = labels;
    return fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  }

  try {
    let resp = await postIssue(true);
    if (resp.status === 422 && labels.length > 0) resp = await postIssue(false);
    if (!resp.ok) {
      return { ok: false, targetRepo: targetKey, error: `github_http_${resp.status}: ${(await resp.text()).slice(0, 240)}` };
    }
    const data = await resp.json();
    return { ok: true, targetRepo: targetKey, number: Number(data.number || 0), url: String(data.html_url || '') };
  } catch (err) {
    return { ok: false, targetRepo: targetKey, error: String(err).slice(0, 200) };
  }
}

async function appendDuplicateComment(env, repo, issueNumber, rec) {
  const token = String(env.GITHUB_TOKEN || '').trim();
  if (!token || !repo || !issueNumber) return;
  const parts = [
    `Additional in-app report \`${rec.id}\` (\`${rec.app}\`) matched this issue:`,
    `- **Version**: \`${rec.app_version || 'unknown'}\` (${rec.channel || 'unknown'}) · **OS**: \`${rec.os || 'unknown'}\` · **Locale**: \`${rec.locale || 'en'}\``,
  ];
  if (rec.description) parts.push(`- **Notes**: ${rec.description.slice(0, 500)}`);
  if (rec.screenshots.length > 0) parts.push('', ...rec.screenshots.map((s, i) => `![screenshot-${i + 1}](${s.url})`));

  try {
    await fetch(`https://api.github.com/repos/${repo}/issues/${issueNumber}/comments`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Universal-Feedback-Relay/1.0',
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({ body: parts.join('\n') }),
    });
  } catch {
    // Non-fatal
  }
}

async function saveReceipt(env, appId, receipt) {
  if (!env.FEEDBACK_BUCKET) return;
  await env.FEEDBACK_BUCKET.put(`receipts/${appId}/${receipt.id}.json`, JSON.stringify(receipt), {
    httpMetadata: { contentType: 'application/json' },
  });
}

async function handleSubmit(request, env, registry) {
  const contentLen = Number.parseInt(request.headers.get('content-length') || '0', 10);
  if (contentLen > MAX_BODY_BYTES) return jsonResp(413, { ok: false, error: 'Payload too large (max 6 MB).' });

  let payload;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return jsonResp(413, { ok: false, error: 'Payload too large (max 6 MB).' });
    payload = JSON.parse(text);
  } catch {
    return jsonResp(400, { ok: false, error: 'Invalid JSON payload.' });
  }

  if (!payload || typeof payload !== 'object') return jsonResp(400, { ok: false, error: 'Invalid payload.' });
  if (payload.website && String(payload.website).trim() !== '') {
    return jsonResp(200, { ok: true, id: `FB-${Date.now()}`, status: 'filtered' });
  }

  const appId = String(payload.app || request.headers.get('X-Feedback-App') || 'beep').trim().toLowerCase();
  const appCfg = registry[appId];
  if (!appCfg) return jsonResp(403, { ok: false, error: `Unknown or unauthorized app: ${appId}` });

  const title = scrubSensitive(String(payload.title || '').trim()).slice(0, 120);
  const description = scrubSensitive(String(payload.description || '').trim()).slice(0, 4000);
  if (title.length < 2) return jsonResp(400, { ok: false, error: 'Title must be at least 2 characters.' });

  const rawCategory = String(payload.category || 'bug').trim().toLowerCase();
  const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : 'other';
  const rate = await checkAndRecordRateLimit(env, appId, request.headers.get('CF-Connecting-IP') || 'unknown');
  if (!rate.allowed) return jsonResp(429, { ok: false, error: 'Too many feedback submissions. Please try again in an hour.' });

  const fbId = `FB-${Date.now().toString(36).toUpperCase()}-${randomHex(2).toUpperCase()}`;
  const screenshots = await saveScreenshots(env, appId, payload.screenshots_b64);

  const rec = {
    id: fbId,
    app: appId,
    category,
    title,
    description,
    app_version: scrubSensitive(String(payload.app_version || '').trim()).slice(0, 48),
    channel: scrubSensitive(String(payload.channel || '').trim()).slice(0, 32),
    os: scrubSensitive(String(payload.os || '').trim()).slice(0, 80),
    locale: scrubSensitive(String(payload.locale || 'en').trim()).slice(0, 16),
    diagnostics: scrubSensitive(String(payload.diagnostics || '').trim()).slice(0, 8000),
    screenshots,
    created_at: new Date().toISOString(),
  };

  let triage = null;
  if (!payload.force_create && env.AI_API_KEY) {
    const openIssues = await fetchOpenIssuesCached(env, appId, appCfg);
    triage = await runAiTriage(env, appId, appCfg, rec, openIssues);
  }

  if (triage?.action === 'spam') {
    await saveReceipt(env, appId, { id: fbId, app: appId, status: 'filtered', created_at: rec.created_at, title });
    return jsonResp(200, { ok: true, id: fbId, app: appId, status: 'filtered' });
  }
  if (triage?.action === 'faq' && triage.faq_reply) {
    await saveReceipt(env, appId, { id: fbId, app: appId, status: 'faq', created_at: rec.created_at, title, faq_reply: triage.faq_reply });
    return jsonResp(200, { ok: true, id: fbId, app: appId, status: 'faq', faq_reply: triage.faq_reply, can_force_submit: true });
  }
  if (triage?.action === 'duplicate' && triage.duplicate_issue) {
    const dup = triage.duplicate_issue;
    const repoMap = getRepoMapForApp(appId, appCfg);
    await appendDuplicateComment(env, repoMap[triage.target_repo] || appCfg.repo, dup.number, rec);
    await saveReceipt(env, appId, {
      id: fbId, app: appId, status: 'duplicate', target_repo: triage.target_repo,
      github_issue_number: dup.number, github_issue_url: dup.url, created_at: rec.created_at, title,
    });
    return jsonResp(200, {
      ok: true, id: fbId, app: appId, status: 'duplicate', target_repo: triage.target_repo,
      github_issue_number: dup.number, github_issue_url: dup.url, summary: triage.summary,
    });
  }
  if (triage?.action === 'needs_review') {
    await saveReceipt(env, appId, {
      id: fbId, app: appId, status: 'needs_review', target_repo: triage.target_repo,
      created_at: rec.created_at, title, description, screenshots, summary: triage.summary,
    });
    return jsonResp(200, { ok: true, id: fbId, app: appId, status: 'needs_review', summary: triage.summary });
  }

  const gh = await createGitHubIssue(env, appId, appCfg, rec, triage);
  const receipt = {
    id: fbId, app: appId, status: gh.ok ? 'synced' : 'pending_sync',
    target_repo: gh.targetRepo || appId, github_issue_number: gh.number || 0,
    github_issue_url: gh.url || '', screenshots, created_at: rec.created_at,
    title, error: gh.ok ? '' : gh.error,
  };
  await saveReceipt(env, appId, receipt);

  return jsonResp(200, {
    ok: true, id: fbId, app: appId, status: receipt.status, target_repo: receipt.target_repo,
    github_issue_number: receipt.github_issue_number, github_issue_url: receipt.github_issue_url,
    screenshots: screenshots.map((s) => s.url),
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

    const registry = getAppRegistry(env);
    const path = new URL(request.url).pathname;

    if (request.method === 'GET' && path === '/health') {
      return jsonResp(200, {
        ok: true,
        service: 'universal-feedback-relay',
        public_base_url: env.PUBLIC_BASE_URL || '',
        apps: Object.keys(registry),
        ai_enabled: Boolean(env.AI_API_KEY),
        github_enabled: Boolean(env.GITHUB_TOKEN),
      });
    }

    if (request.method === 'GET' && path.startsWith('/img/')) {
      const rest = path.slice('/img/'.length).split('/').filter(Boolean);
      const appId = rest.length === 2 ? rest[0] : 'beep';
      const fn = rest.length === 2 ? rest[1] : rest[0];
      if (!registry[appId] || !/^fb_\d+_[a-f0-9]{8}\.(png|jpg|webp|gif)$/.test(fn || '') || !env.FEEDBACK_BUCKET) {
        return new Response('Not Found', { status: 404 });
      }
      const obj = await env.FEEDBACK_BUCKET.get(`screenshots/${appId}/${fn}`);
      if (!obj) return new Response('Not Found', { status: 404 });
      return new Response(obj.body, {
        status: 200,
        headers: {
          'Content-Type': obj.httpMetadata?.contentType || 'image/png',
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if (request.method === 'GET' && path.startsWith('/status/')) {
      const rest = path.slice('/status/'.length).split('/').filter(Boolean);
      const appId = rest.length === 2 ? rest[0] : 'beep';
      const id = rest.length === 2 ? rest[1] : rest[0];
      if (!registry[appId] || !/^FB-[A-Z0-9-]+$/i.test(id || '') || !env.FEEDBACK_BUCKET) {
        return jsonResp(404, { ok: false, error: 'Not found' });
      }
      const obj = await env.FEEDBACK_BUCKET.get(`receipts/${appId}/${id}.json`);
      if (!obj) return jsonResp(404, { ok: false, error: 'Not found' });
      const data = await obj.json();
      return jsonResp(200, {
        ok: true, id: data.id, app: appId, status: data.status,
        target_repo: data.target_repo || appId,
        github_issue_number: data.github_issue_number || 0,
        github_issue_url: data.github_issue_url || '',
        faq_reply: data.faq_reply || '', created_at: data.created_at || '',
      });
    }

    if (request.method === 'POST' && path === '/submit') {
      return handleSubmit(request, env, registry);
    }

    return jsonResp(404, { ok: false, error: 'Not found' });
  },
};
