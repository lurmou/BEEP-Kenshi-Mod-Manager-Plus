# Universal In-App Feedback Gateway (Cloudflare Worker + R2)

Zero-server, globally accessible in-app feedback gateway shared across all registered repositories (`beep`, `unilang`, `plinth`, `limitbreak`, and future apps).

- Custom domain: `https://feedback.944695239.xyz` (no proxy needed in China, fast globally, reliable for GitHub Camo screenshot rendering)
- Single R2 bucket (`lurmou-feedback`): per-app isolated paths for screenshots (`/img/<app>/<file>`), receipts (`/status/<app>/<id>`), IP rate limits, and 15-minute open-issue caches
- Optional AI triage: filters spam, replies to obvious FAQ questions directly in-app (with user force-submit override), detects duplicate issues, and routes cross-repo bugs (e.g. BEEP ↔ Unilang)

## Deploy (3 steps)

`wrangler` is Cloudflare's official CLI (invoked via `npx wrangler`, no separate install required).

```bash
cd workers/feedback-relay

# 1. Authenticate Wrangler (if not already logged in) and create the R2 bucket (once)
npx wrangler login
npx wrangler r2 bucket create lurmou-feedback

# 2. Set Secrets
# One Fine-grained PAT with Issues (Read & Write) across your repos
npx wrangler secret put GITHUB_TOKEN

# Optional: Gemini (default) or OpenAI-compatible API key for AI triage & routing
npx wrangler secret put AI_API_KEY

# 3. Deploy (automatically binds custom domain feedback.944695239.xyz)
npx wrangler deploy
```

Verify with:

```bash
curl https://feedback.944695239.xyz/health
```

## Onboarding a New Repository

1. Add an entry to `BUILTIN_APPS` in `src/index.js` (or set `EXTRA_APPS_JSON` in Cloudflare Dashboard).
2. Grant the existing `GITHUB_TOKEN` Fine-grained PAT `Issues: Read and write` on the new repo in GitHub settings.
3. Run `npx wrangler deploy`, and send `"app": "<your-app-id>"` in `POST https://feedback.944695239.xyz/submit`.
