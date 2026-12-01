# VedaFlow — Production deployment package

This package keeps the existing single-page HTML/CSS/JavaScript experience and moves Gemini requests to a Cloudflare Worker. The browser never receives the Gemini API key.

## What this version does

- Free visitor access; no ads, subscriptions, payments, or registration.
- No application-imposed daily/monthly per-user usage quota.
- Gemini text analysis, follow-up answers, and TTS requests are proxied through the Worker.
- Gemini API key is stored only as a Cloudflare Worker secret.
- Cloudflare Turnstile is required before Gemini requests to reduce automated abuse of the public API proxy.
- Existing theme, bookmarks, intro, language controls, scripture presets, voice input, and visual-only 60-second web-search timer are retained.
- The 60-second display-only timer code is retained. It is not triggered in this free-only configuration because live Google Search verification is unavailable; if a free-compatible search provider is added later, the timer will not cancel or stop that request.
- No automatic multi-model retry chain: this avoids multiplying API requests and unexpected quota use.
- Live Google Search grounding is intentionally disabled in this free-only build: Google's current Gemini free-tier pricing marks Search grounding unavailable for Gemini 3.8 Flash and Gemini 3.5 Flash-Lite. The UI explains this instead of silently attempting a paid feature; the Worker also rejects any attempt to call the paid grounding tool.
- Static files are served directly by Cloudflare's asset network; only `/api/*` requests invoke the Worker.

## Important free-tier limitation

VedaFlow does not impose a per-user usage cap. Google still controls free-tier model availability, requests-per-minute/day, token quotas, and service capacity. A 429/403/503 from Google can temporarily prevent responses. The free tier must be available to your Google AI Studio project and billing must remain disabled if you do not want paid usage. Do not attach a billing account for this free-only deployment. Google states that content submitted on the Free tier may be used to improve its products; the website displays a notice to visitors not to submit personal or sensitive information.

Cloudflare's Workers Free plan currently allows **100,000 Worker requests per day across the account**. Because this configuration sends only `/api/*` requests through the Worker, static page/CSS/JavaScript delivery does not consume that Worker invocation allowance. The 100,000/day figure is a platform-wide allowance, not a per-user limit; it can still pause AI API access for everyone if exhausted. See Cloudflare's [Workers limits documentation](https://developers.cloudflare.com/workers/platform/limits/).

Text analysis uses only `gemini-3.8-flash`. The model is fixed in the Worker; visitors cannot select another text model. Speech synthesis uses `gemini-3.8-flash-tts` when available, with the browser speech fallback described below. Google controls Free Tier quotas, rate limits, model availability, and project eligibility; these can change.

- **Text:** `gemini-3.8-flash` (fixed in the Worker).
- **Speech:** `GEMINI_TTS_MODEL = "gemini-3.8-flash-tts"`.



## 1. Create the required accounts/settings

1. Create a Cloudflare account and open Workers & Pages.
2. Create a Cloudflare Turnstile widget for the final website hostname (for example `vedaflow.example`). Choose the managed widget mode.
3. Copy the Turnstile **site key** and **secret key**.
4. In Google AI Studio, create a Gemini API key in a project that is eligible for the Gemini API free tier. Keep billing disabled for the free-only setup.
5. Do not paste the Gemini key into `index.html`, GitHub, or any client-side settings.

## 2. Configure `wrangler.toml`

Replace:

`ALLOWED_ORIGIN = "https://REPLACE-WITH-YOUR-DOMAIN"`

with the exact website origin, including `https://` and without a trailing slash.

The package uses `gemini-3.8-flash` as its only text-generation model. Confirm this model is available to your Google AI Studio project and that your intended billing configuration is correct.

## 3. Install Wrangler and authenticate

Install Node.js LTS, then run from this folder:

```bash
npm install
npx wrangler login
```

## 4. Add secrets (never commit these)

Run these commands and paste values only into the terminal prompts:

```bash
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put TURNSTILE_SECRET
```

`TURNSTILE_SITE_KEY` is public and is configured as a Worker variable. Add it in Cloudflare Worker Settings → Variables and Secrets, or add it under `[vars]` in `wrangler.toml`:

`TURNSTILE_SITE_KEY` is already present in `wrangler.toml`; replace its placeholder with your public Turnstile site key. It is safe to expose this public site key. Keep the secret key in Worker secrets only.

Do not add `GEMINI_API_KEY` or `TURNSTILE_SECRET` to `[vars]` or source files.

## 5. Deploy

```bash
npm run deploy
```

This compiles Tailwind into a minified local CSS file and then deploys the Worker + static site.

Cloudflare will provide a `workers.dev` URL. For production, attach your custom domain in the Worker settings and ensure `ALLOWED_ORIGIN` exactly matches that domain. The Turnstile widget must also allow that hostname. For testing on `workers.dev`, add that exact hostname to the Turnstile widget and set `ALLOWED_ORIGIN` to the matching `https://...workers.dev` origin.

## 6. Verify before public launch

Open:

- `https://YOUR-DOMAIN/api/health` — should return `{"ready":true,...}`.
- `https://YOUR-DOMAIN/` — app should load.

Then test all features:

- Gita/Rigveda presets and a custom verse analysis.
- Hindi, English, and bilingual output.
- Follow-up questions.
- Confirm that the web-verification panel clearly explains the free-tier limitation. Live Google Search grounding is disabled in this no-API-spend version.
- Voice input (browser permission required).
- Gemini TTS; if the free-tier project/model does not support it, confirm browser speech fallback.
- Bookmarks, theme, intro, mobile layout, and keyboard shortcut.
- The 60-second verification timer must continue counting visually and must not stop the request.

Do not launch publicly until `/api/health` says `ready: true`, the domain/origin is correct, Turnstile verification succeeds, and you have confirmed the Gemini project is on the free tier with billing disabled.

## Security notes

- Request metadata logs include request ID, task, model, HTTP status, and latency. Prompts and API keys are not logged.
- The Worker rejects requests from origins other than `ALLOWED_ORIGIN`.
- Turnstile is verified server-side; a public site key alone is not trusted.
- Text generation is fixed to `gemini-3.8-flash`; the Worker does not accept a visitor-selected model or arbitrary model name.

## Project layout

```text
vedaflow-production/
├── public/
│   ├── index.html       # Existing UI
│   └── assets/js/
│       ├── api-client.js # API security + backend client
│       └── app.js        # Main application features
├── src/
│   ├── index.js         # Cloudflare Worker + Gemini proxy
│   └── tailwind.css     # Tailwind build entry
├── wrangler.toml        # Deployment configuration
└── README.md            # Setup and launch guide
```
