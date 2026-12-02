/**
 * VedaFlow — Cloudflare Worker API
 *
 * Security model:
 * - Gemini credentials live only in Worker secrets.
 * - The browser can call only the fixed /api/generate endpoint.
 * - Model fallback chains ensure high availability across tiers.
 * - Turnstile is verified server-side before every Gemini request.
 * - No per-user/day/month usage quota is imposed by this application.
 */

const API_PREFIX = "/api/";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_TEXT_CHARACTERS = 60_000;

// Text fallback chain exactly as configured in ArshaBodh
const TEXT_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-pro-preview",
  "gemini-3.1-flash-lite",
  "gemini-3-flash-preview",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
  "gemini-2.0-flash-lite",
  "gemini-1.5-pro",
  "gemini-1.5-flash"
];

// TTS fallback chain exactly as configured in ArshaBodh
const TTS_MODELS = [
  "gemini-3.8-flash-tts",
  "gemini-3.8-flash-lite-tts",
  "gemini-3.1-flash-tts-preview",
  "gemini-2.5-pro-preview-tts",
  "gemini-2.5-flash-preview-tts"
];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (!url.pathname.startsWith(API_PREFIX)) {
      return env.ASSETS.fetch(request);
    }

    const requestId = crypto.randomUUID();
    const origin = request.headers.get("Origin");
    const allowedOrigin = env.ALLOWED_ORIGIN || "";

    if (request.method === "OPTIONS") {
      if (!isAllowedOrigin(origin, allowedOrigin, env, request)) {
        return json({ error: "Origin not allowed." }, 403);
      }
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (!isAllowedOrigin(origin, allowedOrigin, env, request)) {
      return json({ error: "Origin not allowed." }, 403);
    }

    if (request.method === "GET" && url.pathname === "/api/config") {
      return json({
        turnstileSiteKey: env.TURNSTILE_SITE_KEY && !env.TURNSTILE_SITE_KEY.includes("REPLACE-WITH")
          ? env.TURNSTILE_SITE_KEY
          : "",
        freeAccess: true,
        advertising: false,
        applicationUsageCaps: false,
        defaultModel: TEXT_MODELS[0],
        flashModelLabel: "Gemini 3.8 Flash",
      }, 200, origin);
    }

    if (request.method === "GET" && url.pathname === "/api/health") {
      const ready = Boolean(
        env.GEMINI_API_KEY &&
        env.TURNSTILE_SECRET &&
        env.TURNSTILE_SITE_KEY &&
        !env.TURNSTILE_SITE_KEY.includes("REPLACE-WITH") &&
        allowedOrigin &&
        !allowedOrigin.includes("REPLACE-WITH")
      );
      return json({
        ready,
        message: ready
          ? "AI सेवा उपलब्ध है।"
          : "सर्वर सेटअप अधूरा है। व्यवस्थापक को Gemini और Turnstile secrets configure करने होंगे।"
      }, ready ? 200 : 503, origin);
    }

    if (request.method !== "POST" || url.pathname !== "/api/generate") {
      return json({ error: "Not found." }, 404, origin);
    }

    if (!env.GEMINI_API_KEY || !env.TURNSTILE_SECRET || !env.TURNSTILE_SITE_KEY) {
      return json({ error: "AI सेवा अभी कॉन्फ़िगर नहीं है।" }, 503, origin);
    }

    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > MAX_REQUEST_BYTES) {
      return json({ error: "अनुरोध बहुत बड़ा है। कृपया छोटा पाठ भेजें।" }, 413, origin);
    }

    let body;
    try {
      const raw = await readRequestBody(request, MAX_REQUEST_BYTES);
      body = JSON.parse(raw);
    } catch (error) {
      if (error?.status === 413) {
        return json({ error: "अनुरोध बहुत बड़ा है। कृपया छोटा पाठ भेजें।" }, 413, origin);
      }
      return json({ error: "अनुरोध का प्रारूप सही नहीं है।" }, 400, origin);
    }

    const task = body?.task;
    const payload = body?.payload;
    if (!["text", "speech"].includes(task) || !isValidGeminiPayload(payload)) {
      return json({ error: "अनुरोध में आवश्यक जानकारी उपलब्ध नहीं है।" }, 400, origin);
    }

    // Paid Google Search grounding is deliberately blocked in this free-only build.
    if (payload.tools?.some((tool) => tool && typeof tool === "object" && tool.google_search)) {
      return json({
        error: "लाइव Google Search grounding इस free-only सेटअप में उपलब्ध नहीं है।"
      }, 403, origin);
    }

    const promptCharacters = countPromptCharacters(payload);
    if (promptCharacters > MAX_TEXT_CHARACTERS) {
      return json({ error: "पाठ बहुत लंबा है। कृपया इसे छोटा करके पुनः प्रयास करें।" }, 413, origin);
    }

    const turnstileToken = request.headers.get("X-Turnstile-Token");
    const verified = await verifyTurnstile(turnstileToken, request, env);
    if (!verified.success) {
      return json({ error: "सुरक्षा सत्यापन पूरा नहीं हुआ। कृपया पुनः प्रयास करें।" }, 403, origin);
    }

    // Determine model list based on task & custom environment overrides
    const modelCandidates = task === "speech"
      ? (env.GEMINI_TTS_MODEL ? [env.GEMINI_TTS_MODEL, ...TTS_MODELS] : TTS_MODELS)
      : (env.GEMINI_FLASH_MODEL ? [env.GEMINI_FLASH_MODEL, ...TEXT_MODELS] : TEXT_MODELS);

    let lastError = null;
    let successfulResponseData = null;

    for (const model of new Set(modelCandidates)) {
      const startedAt = Date.now();
      try {
        const upstream = await fetch(`${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": env.GEMINI_API_KEY
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(25_000)
        });

        const responseText = await upstream.text();
        let responseData;
        try {
          responseData = JSON.parse(responseText);
        } catch {
          responseData = null;
        }

        console.log(JSON.stringify({
          requestId,
          task,
          model,
          status: upstream.status,
          durationMs: Date.now() - startedAt
        }));

        if (upstream.ok && responseData) {
          successfulResponseData = responseData;
          break; // Model worked, exit fallback chain
        }

        // If model is 404 (unavailable/deprecated) or 429/500/503 (rate limited/busy), try next
        if (upstream.status === 404 || upstream.status === 429 || upstream.status >= 500) {
          lastError = { status: upstream.status, data: responseData };
          continue;
        }

        // If client error 400, return immediately
        const upstreamMessage = responseData?.error?.message || "";
        return json({
          error: upstreamMessage || "Gemini ने अनुरोध अस्वीकार किया। कृपया इनपुट जांचें।",
          requestId
        }, 400, origin);

      } catch (err) {
        lastError = { status: 502, err };
        continue;
      }
    }

    if (successfulResponseData) {
      return json(successfulResponseData, 200, origin);
    }

    let failureMessage = "AI सेवा अभी व्यस्त है। कृपया कुछ देर बाद पुनः प्रयास करें।";
    if (lastError?.status === 429) {
      failureMessage = "Gemini के निःशुल्क स्तर की वर्तमान quota/rate limit पूरी हो गई है। कुछ समय बाद पुनः प्रयास करें।";
    }

    return json({ error: failureMessage, requestId }, lastError?.status || 502, origin);
  }
};

function isAllowedOrigin(origin, allowedOrigin, env, request) {
  if (origin && allowedOrigin && origin === allowedOrigin) return true;
  if (origin && env.ENVIRONMENT === "development") {
    return origin === "http://localhost:8788" || origin === "http://127.0.0.1:8788";
  }

  if (!origin && request?.method === "GET") {
    const requestHost = new URL(request.url).host;
    if (allowedOrigin && !allowedOrigin.includes("REPLACE-WITH") &&
        new URL(allowedOrigin).host === requestHost) return true;
    if (env.ENVIRONMENT === "development" &&
        (requestHost === "localhost:8788" || requestHost === "127.0.0.1:8788")) return true;
  }
  return false;
}

async function readRequestBody(request, maxBytes) {
  if (!request.body) throw new Error("Missing request body");
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let result = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      const error = new Error("Request body too large");
      error.status = 413;
      throw error;
    }
    result += decoder.decode(value, { stream: true });
  }
  result += decoder.decode();
  return result;
}

function isValidGeminiPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  if (!Array.isArray(payload.contents) || payload.contents.length === 0) return false;
  if (payload.contents.length > 30) return false;
  return payload.contents.every((content) =>
    content && typeof content === "object" &&
    Array.isArray(content.parts) &&
    content.parts.length > 0 &&
    content.parts.length <= 30 &&
    content.parts.every((part) => part && typeof part === "object")
  );
}

function countPromptCharacters(payload) {
  let total = 0;
  for (const content of payload.contents || []) {
    for (const part of content.parts || []) {
      if (typeof part.text === "string") total += part.text.length;
    }
  }
  for (const part of payload.systemInstruction?.parts || []) {
    if (typeof part.text === "string") total += part.text.length;
  }
  return total;
}

async function verifyTurnstile(token, request, env) {
  if (!token) return { success: false };
  const data = { secret: env.TURNSTILE_SECRET, response: token };

  try {
    const response = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    });
    if (!response.ok) return { success: false };
    const result = await response.json();
    const requestHost = new URL(request.url).hostname;
    return { success: result.success === true && result.hostname === requestHost };
  } catch {
    return { success: false };
  }
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Turnstile-Token",
    "Vary": "Origin",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  };
}

function json(data, status = 200, origin = "") {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  if (origin) {
    for (const [key, value] of Object.entries(corsHeaders(origin))) headers.set(key, value);
  }
  return new Response(JSON.stringify(data), { status, headers });
}
