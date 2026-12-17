# BEEP Feedback Relay (Cloudflare Worker + R2)

Zero-server, globally accessible in-app feedback relay for **BEEP Kenshi Mod Manager Plus**.

- Custom domain: `https://beep-feedback.944695239.xyz` (no proxy needed in China, fast globally, and reliable for GitHub Camo screenshot rendering)
- Single R2 bucket (`beep-feedback`): stores screenshots (`/img/<file>`), feedback receipts (`/status/<id>`), rolling-hour IP rate-limit counters, and 15-minute open-issue caches
- Optional AI triage: filters spam, replies to obvious FAQ questions directly in-app (with a user "still submit" override), detects duplicate issues, and routes translation/Unilang bugs to `lurmou/Unilang`

## Deploy (3 steps)

Prerequisite: `944695239.xyz` is managed in your Cloudflare account.

```bash
cd workers/feedback-relay

# 1. Authenticate Wrangler and create the R2 bucket (once)
npx wrangler login
npx wrangler r2 bucket create beep-feedback

# 2. Set Secrets
# Fine-grained PAT with Issues (Read & Write) on BEEP-Kenshi-Mod-Manager-Plus and Unilang
npx wrangler secret put GITHUB_TOKEN

# Optional: Gemini (default) or OpenAI-compatible API key for AI triage & routing
npx wrangler secret put AI_API_KEY

# 3. Deploy (automatically binds custom domain beep-feedback.944695239.xyz)
npx wrangler deploy
```

Verify with:

```bash
curl https://beep-feedback.944695239.xyz/health
```
