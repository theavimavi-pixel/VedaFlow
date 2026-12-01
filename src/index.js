/**
 * VedaFlow — Cloudflare Worker API
 *
 * Security model:
 * - Gemini credentials live only in Worker secrets.
 * - The browser can call only the fixed /api/generate endpoint.
 * - Model names are configured server-side, never supplied by visitors.
 * - Turnstile is verified server-side before every Gemini request.
 * - No per-user/day/month usage quota is imposed by this application.
 */

const API_PREFIX = "/api/";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_TEXT_CHARACTERS = 60_000;
const DEFAULT_FLASH_MODEL = "gemini-3.8-flash";
const DEFAULT_TTS_MODEL = "gemini-3.8-flash-tts";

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
        defaultModel: "flash",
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
    const modelTier = "flash";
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


    const model = task === "speech"
      ? (env.GEMINI_TTS_MODEL || DEFAULT_TTS_MODEL)
      : DEFAULT_FLASH_MODEL;

    const startedAt = Date.now();
    let upstream;
    try {
      upstream = await fetch(`${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": env.GEMINI_API_KEY
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(110_000)
      });
    } catch (error) {
      console.log(JSON.stringify({ requestId, task, model, status: "network_error", durationMs: Date.now() - startedAt }));
      const message = error?.name === "TimeoutError"
        ? "Gemini सेवा से उत्तर आने में अधिक समय लगा। कृपया पुनः प्रयास करें।"
        : "Gemini सेवा से संपर्क नहीं हो सका। कृपया कुछ देर बाद पुनः प्रयास करें।";
      return json({ error: message, requestId }, 502, origin);
    }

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
      modelTier: task === "text" ? modelTier : "speech",
      model,
      status: upstream.status,
      durationMs: Date.now() - startedAt
    }));

    if (!upstream.ok) {
      const status = upstream.status;
      const upstreamMessage = responseData?.error?.message || "";
      let message = "AI उत्तर तैयार नहीं हो सका। कृपया पुनः प्रयास करें।";

      if (status === 429) {
        message = "Gemini के निःशुल्क स्तर की वर्तमान quota/rate limit पूरी हो गई है। कुछ समय बाद पुनः प्रयास करें।";
      } else if (status === 403) {
        message = "इस Gemini मॉडल या प्रोजेक्ट को अभी अनुमति नहीं मिली है। Google AI Studio में free-tier model access जांचें।";
      } else if (status === 404) {
        message = "कॉन्फ़िगर किया गया Gemini मॉडल उपलब्ध नहीं है। व्यवस्थापक को Worker model setting जांचनी होगी।";
      } else if (status >= 500) {
        message = "Gemini सेवा अभी व्यस्त है। कृपया कुछ देर बाद पुनः प्रयास करें।";
      } else if (status === 400 && upstreamMessage) {
        message = "Gemini ने अनुरोध अस्वीकार किया। कृपया इनपुट जांचें और पुनः प्रयास करें।";
      }

      return json({ error: message, requestId }, status >= 400 && status < 600 ? status : 502, origin);
    }

    if (!responseData) {
      return json({ error: "Gemini से अमान्य उत्तर प्राप्त हुआ।", requestId }, 502, origin);
    }

    return json(responseData, 200, origin);
  }
};

function isAllowedOrigin(origin, allowedOrigin, env, request) {
  if (origin && allowedOrigin && origin === allowedOrigin) return true;
  if (origin && env.ENVIRONMENT === "development") {
    return origin === "http://localhost:8788" || origin === "http://127.0.0.1:8788";
  }

  // Same-origin GET fetches may omit the Origin header. Accept only an
  // explicitly same-origin browser request whose host matches configuration.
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
  const form = new FormData();
  form.set("secret", env.TURNSTILE_SECRET);
  form.set("response", token);
  const remoteIp = request.headers.get("CF-Connecting-IP");
  if (remoteIp) form.set("remoteip", remoteIp);

  try {
    const response = await fetch(TURNSTILE_VERIFY_URL, { method: "POST", body: form });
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
