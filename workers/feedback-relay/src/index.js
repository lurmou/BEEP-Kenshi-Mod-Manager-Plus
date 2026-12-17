/**
 * BEEP Kenshi Mod Manager Plus — In-App Feedback Relay (Cloudflare Worker + R2)
 *
 * Single-worker, zero-server-ops relay:
 *   - GET  /health           -> service status
 *   - GET  /img/:filename    -> serves uploaded screenshots directly from R2
 *   - GET  /status/:id       -> fetches receipt status from R2
 *   - POST /submit           -> validates, scrubs, stores screenshots in R2,
 *                               runs optional AI triage/routing (FAQ / duplicate /
 *                               spam / BEEP vs Unilang repo routing), and creates
 *                               a structured GitHub Issue.
 */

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
  'Access-Control-Allow-Headers': 'Content-Type, X-BEEP-Client',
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
  // Redact Windows / macOS / Linux home directory usernames
  s = s.replace(/([A-Za-z]:\\Users\\)[^\\/\r\n"']+/gi, '$1%USER%');
  s = s.replace(/(\/Users\/)[^/\r\n"']+/g, '$1~');
  s = s.replace(/(\/home\/)[^/\r\n"']+/g, '$1~');
  return s;
}

function detectImageType(bytes) {
  if (bytes.length < 12) return null;
  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { ext: 'png', contentType: 'image/png' };
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }
  // GIF: 47 49 46 38
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { ext: 'gif', contentType: 'image/gif' };
  }
  // WebP: RIFF....WEBP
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
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function randomHex(byteCount) {
  const arr = new Uint8Array(byteCount);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(input) {
  const data = new TextEncoder().encode(String(input));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function checkAndRecordRateLimit(env, ip) {
  if (!env.FEEDBACK_BUCKET) return { allowed: true };
  const maxPerHour = Math.max(1, parseInt(env.RATE_LIMIT_PER_HOUR || '6', 10) || 6);
  const key = `ratelimit/${(await sha256Hex(ip || 'unknown')).slice(0, 24)}.json`;
  const now = Date.now();
  const windowStart = now - 3600 * 1000;

  let timestamps = [];
  try {
    const obj = await env.FEEDBACK_BUCKET.get(key);
    if (obj) {
      const parsed = await obj.json();
      if (Array.isArray(parsed)) {
        timestamps = parsed.filter((t) => typeof t === 'number' && t > windowStart);
      }
    }
  } catch {
    timestamps = [];
  }

  if (timestamps.length >= maxPerHour) {
    return { allowed: false, limit: maxPerHour };
  }

  timestamps.push(now);
  await env.FEEDBACK_BUCKET.put(key, JSON.stringify(timestamps), {
    httpMetadata: { contentType: 'application/json' },
  });
  return { allowed: true, remaining: maxPerHour - timestamps.length };
}

async function saveScreenshots(env, screenshotsB64) {
  if (!env.FEEDBACK_BUCKET || !Array.isArray(screenshotsB64)) return [];
  const saved = [];
  const baseUrl = String(env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');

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
    await env.FEEDBACK_BUCKET.put(`screenshots/${filename}`, bytes, {
      httpMetadata: { contentType: detected.contentType },
    });
    saved.push({
      filename,
      url: baseUrl ? `${baseUrl}/img/${filename}` : `/img/${filename}`,
    });
  }
  return saved;
}

async function fetchOpenIssuesCached(env) {
  const beepRepo = env.BEEP_REPO || 'lurmou/BEEP-Kenshi-Mod-Manager-Plus';
  const unilangRepo = env.UNILANG_REPO || 'lurmou/Unilang';
  const cacheKey = 'cache/open_issues.json';

  if (env.FEEDBACK_BUCKET) {
    try {
      const cached = await env.FEEDBACK_BUCKET.get(cacheKey);
      if (cached) {
        const data = await cached.json();
        if (data && typeof data.fetched_at === 'number' && Date.now() - data.fetched_at < ISSUES_CACHE_TTL_MS) {
          return data;
        }
      }
    } catch {
      // ignore cache read error
    }
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'BEEP-Feedback-Relay/1.0',
  };
  if (env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  }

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
          labels: Array.isArray(it.labels) ? it.labels.map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean) : [],
        }));
    } catch {
      return [];
    }
  }

  const [beepIssues, unilangIssues] = await Promise.all([fetchRepo(beepRepo), fetchRepo(unilangRepo)]);
  const fresh = {
    fetched_at: Date.now(),
    beep: beepIssues,
    unilang: unilangIssues,
  };

  if (env.FEEDBACK_BUCKET) {
    try {
      await env.FEEDBACK_BUCKET.put(cacheKey, JSON.stringify(fresh), {
        httpMetadata: { contentType: 'application/json' },
      });
    } catch {
      // ignore cache write error
    }
  }
  return fresh;
}

async function runAiTriage(env, rec, openIssues) {
  const apiKey = String(env.AI_API_KEY || '').trim();
  if (!apiKey) return null;

  const provider = String(env.AI_PROVIDER || 'gemini').trim().toLowerCase();
  const model = String(env.AI_MODEL || (provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini')).trim();

  const issueDigest = {
    beep: (openIssues?.beep || []).slice(0, 25).map((i) => ({ n: i.number, t: i.title })),
    unilang: (openIssues?.unilang || []).slice(0, 25).map((i) => ({ n: i.number, t: i.title })),
  };

  const systemPrompt = [
    'You are the triage router for two related open-source Kenshi modding projects:',
    '1. "beep": BEEP Kenshi Mod Manager Plus (mod load order manager, Steam Workshop links, conflict detector, Health Center, launcher, UI, updater).',
    '2. "unilang": Unilang (mod translation engine/extension integrated with BEEP: translation packs, missing string detection, glossary/MT).',
    '',
    'Analyze the incoming user feedback and return STRICT JSON only with these exact keys:',
    '{',
    '  "action": "create_issue" | "faq" | "duplicate" | "spam" | "needs_review",',
    '  "target_repo": "beep" | "unilang",',
    '  "clean_title": "concise normalized issue title (<= 90 chars, keep original language)",',
    '  "labels": ["bug" or "enhancement"],',
    '  "summary": "1-2 sentence maintainer triage note",',
    '  "faq_reply": "clear step-by-step self-service answer in the user locale ONLY when action is faq, else empty string",',
    '  "duplicate_issue_number": 0',
    '}',
    '',
    'Rules:',
    '- Mark "spam" ONLY for clear gibberish, ads, test posts ("test", "123", "asdf"), or abusive non-feedback.',
    '- Mark "duplicate" ONLY when the symptom clearly matches an existing open issue in the provided list (never guess on weak title overlap). Set duplicate_issue_number to that exact number.',
    '- Mark "faq" ONLY for obvious user configuration questions with a certain answer (e.g. picking Kenshi folder containing kenshi_x64.exe instead of Mods subfolder, clicking Save before Play, enabling LinkMods for Steam mods). Otherwise prefer "create_issue".',
    '- Route translation/Unilang/missing-string/glossary issues to target_repo="unilang", everything else to "beep".',
    '- Mark "needs_review" if the report is ambiguous or lacks enough info to be a public issue.',
  ].join('\n');

  const userPayload = JSON.stringify({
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
      const base = (env.AI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
      const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPayload }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 600,
            responseMimeType: 'application/json',
          },
        }),
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else {
      const base = (env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const resp = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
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

    const targetRepo = parsed.target_repo === 'unilang' ? 'unilang' : 'beep';
    let dupIssue = null;
    if (parsed.action === 'duplicate' && Number.isInteger(parsed.duplicate_issue_number)) {
      const pool = targetRepo === 'unilang' ? openIssues?.unilang || [] : openIssues?.beep || [];
      dupIssue = pool.find((i) => i.number === parsed.duplicate_issue_number) || null;
      if (!dupIssue) {
        // Never allow hallucinated duplicate numbers
        parsed.action = 'create_issue';
      }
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

function buildIssueBody(rec, triage) {
  const cat = CATEGORY_META[rec.category] || CATEGORY_META.other;
  const lines = [
    '## Description',
    rec.description || '_No additional description provided._',
    '',
    '## Environment',
    '| Field | Value |',
    '| :--- | :--- |',
    `| Feedback ID | \`${rec.id}\` |`,
    `| Category | ${cat.label} (\`${rec.category}\`) |`,
    `| App Version | \`${rec.app_version || 'unknown'}\` |`,
    `| Channel | \`${rec.channel || 'unknown'}\` |`,
    `| OS | \`${rec.os || 'unknown'}\` |`,
    `| Locale | \`${rec.locale || 'en'}\` |`,
  ];

  if (triage?.summary) {
    lines.push('', '## AI Triage Note', `> ${triage.summary}`);
  }

  if (rec.screenshots.length > 0) {
    lines.push('', '## Screenshots');
    rec.screenshots.forEach((shot, idx) => {
      lines.push(`![screenshot-${idx + 1}](${shot.url})`);
    });
  }

  if (rec.diagnostics) {
    lines.push(
      '',
      '<details>',
      '<summary>Sanitized Diagnostics</summary>',
      '',
      '```text',
      rec.diagnostics.slice(0, 6000),
      '```',
      '</details>'
    );
  }

  lines.push('', '> Submitted via BEEP Kenshi Mod Manager Plus in-app feedback.');
  return lines.join('\n');
}

async function createGitHubIssue(env, rec, triage) {
  const token = String(env.GITHUB_TOKEN || '').trim();
  if (!token) {
    return { ok: false, error: 'github_token_not_configured' };
  }

  const targetKey = triage?.target_repo || (rec.category === 'translation' ? 'unilang' : 'beep');
  const repo = targetKey === 'unilang'
    ? (env.UNILANG_REPO || 'lurmou/Unilang')
    : (env.BEEP_REPO || 'lurmou/BEEP-Kenshi-Mod-Manager-Plus');

  const cat = CATEGORY_META[rec.category] || CATEGORY_META.other;
  const titlePrefix = `[${cat.label}]`;
  const baseTitle = triage?.clean_title || rec.title;
  const issueTitle = (baseTitle.startsWith('[') ? baseTitle : `${titlePrefix} ${baseTitle}`).slice(0, 120);
  const body = buildIssueBody(rec, triage);
  const labels = Array.from(new Set([...(triage?.labels || cat.ghLabels)]));

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'BEEP-Feedback-Relay/1.0',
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
    if (resp.status === 422 && labels.length > 0) {
      // Retry without labels in case a label does not exist on the target repo
      resp = await postIssue(false);
    }
    if (!resp.ok) {
      const detail = (await resp.text()).slice(0, 240);
      return { ok: false, targetRepo: targetKey, error: `github_http_${resp.status}: ${detail}` };
    }
    const data = await resp.json();
    return {
      ok: true,
      targetRepo: targetKey,
      number: Number(data.number || 0),
      url: String(data.html_url || ''),
    };
  } catch (err) {
    return { ok: false, targetRepo: targetKey, error: String(err).slice(0, 200) };
  }
}

async function appendDuplicateComment(env, repoKey, issueNumber, rec) {
  const token = String(env.GITHUB_TOKEN || '').trim();
  if (!token || !issueNumber) return;
  const repo = repoKey === 'unilang'
    ? (env.UNILANG_REPO || 'lurmou/Unilang')
    : (env.BEEP_REPO || 'lurmou/BEEP-Kenshi-Mod-Manager-Plus');

  const parts = [
    `Additional in-app report \`${rec.id}\` matched this issue:`,
    `- **Version**: \`${rec.app_version || 'unknown'}\` (${rec.channel || 'unknown'}) · **OS**: \`${rec.os || 'unknown'}\` · **Locale**: \`${rec.locale || 'en'}\``,
  ];
  if (rec.description) {
    parts.push(`- **Notes**: ${rec.description.slice(0, 500)}`);
  }
  if (rec.screenshots.length > 0) {
    parts.push('', ...rec.screenshots.map((s, i) => `![screenshot-${i + 1}](${s.url})`));
  }

  try {
    await fetch(`https://api.github.com/repos/${repo}/issues/${issueNumber}/comments`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'BEEP-Feedback-Relay/1.0',
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({ body: parts.join('\n') }),
    });
  } catch {
    // Non-fatal
  }
}

async function saveReceipt(env, receipt) {
  if (!env.FEEDBACK_BUCKET) return;
  await env.FEEDBACK_BUCKET.put(`receipts/${receipt.id}.json`, JSON.stringify(receipt), {
    httpMetadata: { contentType: 'application/json' },
  });
}

async function handleSubmit(request, env) {
  const contentLen = parseInt(request.headers.get('content-length') || '0', 10);
  if (contentLen > MAX_BODY_BYTES) {
    return jsonResp(413, { ok: false, error: 'Payload too large (max 6 MB).' });
  }

  let payload;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return jsonResp(413, { ok: false, error: 'Payload too large (max 6 MB).' });
    }
    payload = JSON.parse(text);
  } catch {
    return jsonResp(400, { ok: false, error: 'Invalid JSON payload.' });
  }

  if (!payload || typeof payload !== 'object') {
    return jsonResp(400, { ok: false, error: 'Invalid payload.' });
  }

  // Honeypot anti-bot field
  if (payload.website && String(payload.website).trim() !== '') {
    return jsonResp(200, { ok: true, id: `FB-${Date.now()}`, status: 'filtered' });
  }

  const title = scrubSensitive(String(payload.title || '').trim()).slice(0, 120);
  const description = scrubSensitive(String(payload.description || '').trim()).slice(0, 4000);
  if (title.length < 2) {
    return jsonResp(400, { ok: false, error: 'Title must be at least 2 characters.' });
  }

  const rawCategory = String(payload.category || 'bug').trim().toLowerCase();
  const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : 'other';
  const app_version = scrubSensitive(String(payload.app_version || '').trim()).slice(0, 48);
  const channel = scrubSensitive(String(payload.channel || '').trim()).slice(0, 32);
  const os = scrubSensitive(String(payload.os || '').trim()).slice(0, 80);
  const locale = scrubSensitive(String(payload.locale || 'en').trim()).slice(0, 16);
  const diagnostics = scrubSensitive(String(payload.diagnostics || '').trim()).slice(0, 8000);
  const forceCreate = Boolean(payload.force_create);

  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  const rate = await checkAndRecordRateLimit(env, clientIp);
  if (!rate.allowed) {
    return jsonResp(429, { ok: false, error: 'Too many feedback submissions. Please try again in an hour.' });
  }

  const fbId = `FB-${Date.now().toString(36).toUpperCase()}-${randomHex(2).toUpperCase()}`;
  const screenshots = await saveScreenshots(env, payload.screenshots_b64);

  const rec = {
    id: fbId,
    category,
    title,
    description,
    app_version,
    channel,
    os,
    locale,
    diagnostics,
    screenshots,
    created_at: new Date().toISOString(),
  };

  let triage = null;
  if (!forceCreate && env.AI_API_KEY) {
    const openIssues = await fetchOpenIssuesCached(env);
    triage = await runAiTriage(env, rec, openIssues);
  }

  if (triage && triage.action === 'spam') {
    const receipt = { id: fbId, status: 'filtered', created_at: rec.created_at, title };
    await saveReceipt(env, receipt);
    return jsonResp(200, { ok: true, id: fbId, status: 'filtered' });
  }

  if (triage && triage.action === 'faq' && triage.faq_reply) {
    const receipt = {
      id: fbId,
      status: 'faq',
      created_at: rec.created_at,
      title,
      faq_reply: triage.faq_reply,
    };
    await saveReceipt(env, receipt);
    return jsonResp(200, {
      ok: true,
      id: fbId,
      status: 'faq',
      faq_reply: triage.faq_reply,
      can_force_submit: true,
    });
  }

  if (triage && triage.action === 'duplicate' && triage.duplicate_issue) {
    const dup = triage.duplicate_issue;
    await appendDuplicateComment(env, triage.target_repo, dup.number, rec);
    const receipt = {
      id: fbId,
      status: 'duplicate',
      target_repo: triage.target_repo,
      github_issue_number: dup.number,
      github_issue_url: dup.url,
      created_at: rec.created_at,
      title,
    };
    await saveReceipt(env, receipt);
    return jsonResp(200, {
      ok: true,
      id: fbId,
      status: 'duplicate',
      target_repo: triage.target_repo,
      github_issue_number: dup.number,
      github_issue_url: dup.url,
      summary: triage.summary,
    });
  }

  if (triage && triage.action === 'needs_review') {
    const receipt = {
      id: fbId,
      status: 'needs_review',
      target_repo: triage.target_repo,
      created_at: rec.created_at,
      title,
      description,
      screenshots,
      summary: triage.summary,
    };
    await saveReceipt(env, receipt);
    return jsonResp(200, {
      ok: true,
      id: fbId,
      status: 'needs_review',
      summary: triage.summary,
    });
  }

  const gh = await createGitHubIssue(env, rec, triage);
  const receipt = {
    id: fbId,
    status: gh.ok ? 'synced' : 'pending_sync',
    target_repo: gh.targetRepo || 'beep',
    github_issue_number: gh.number || 0,
    github_issue_url: gh.url || '',
    screenshots,
    created_at: rec.created_at,
    title,
    error: gh.ok ? '' : gh.error,
  };
  await saveReceipt(env, receipt);

  return jsonResp(200, {
    ok: true,
    id: fbId,
    status: receipt.status,
    target_repo: receipt.target_repo,
    github_issue_number: receipt.github_issue_number,
    github_issue_url: receipt.github_issue_url,
    screenshots: screenshots.map((s) => s.url),
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'GET' && path === '/health') {
      return jsonResp(200, {
        ok: true,
        service: 'beep-feedback-relay',
        public_base_url: env.PUBLIC_BASE_URL || '',
        ai_enabled: Boolean(env.AI_API_KEY),
        github_enabled: Boolean(env.GITHUB_TOKEN),
      });
    }

    if (request.method === 'GET' && path.startsWith('/img/')) {
      const fn = path.slice('/img/'.length);
      if (!/^fb_\d+_[a-f0-9]{8}\.(png|jpg|webp|gif)$/.test(fn) || !env.FEEDBACK_BUCKET) {
        return new Response('Not Found', { status: 404 });
      }
      const obj = await env.FEEDBACK_BUCKET.get(`screenshots/${fn}`);
      if (!obj) {
        return new Response('Not Found', { status: 404 });
      }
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
      const id = path.slice('/status/'.length);
      if (!/^FB-[A-Z0-9-]+$/i.test(id) || !env.FEEDBACK_BUCKET) {
        return jsonResp(404, { ok: false, error: 'Not found' });
      }
      const obj = await env.FEEDBACK_BUCKET.get(`receipts/${id}.json`);
      if (!obj) {
        return jsonResp(404, { ok: false, error: 'Not found' });
      }
      const data = await obj.json();
      return jsonResp(200, {
        ok: true,
        id: data.id,
        status: data.status,
        target_repo: data.target_repo || 'beep',
        github_issue_number: data.github_issue_number || 0,
        github_issue_url: data.github_issue_url || '',
        faq_reply: data.faq_reply || '',
        created_at: data.created_at || '',
      });
    }

    if (request.method === 'POST' && path === '/submit') {
      return handleSubmit(request, env);
    }

    return jsonResp(404, { ok: false, error: 'Not found' });
  },
};
