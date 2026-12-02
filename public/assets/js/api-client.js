/* =========================================================================
   WHERE IS MY CODE? — API CLIENT MAP
   WHERE IS MY API?  — (search this phrase to jump to the API sections)
   =========================================================================
   1. initializeApiSecurity() : Load /api/config and set up Turnstile.
   2. getTurnstileToken()     : Get one single-use Turnstile token.
   3. ensureAIServiceReady()  : Check /api/health (is the Worker configured?).
   4. requestGemini()         : Send a task to the secure Worker proxy.

   IMPORTANT: Gemini credentials are Worker secrets, never browser data.
   ========================================================================= */
const AI_TASK = Object.freeze({ TEXT: "text", SPEECH: "speech" });
let turnstileWidgetId = null;
let turnstileSiteKey = "";
let turnstilePendingResolver = null;
let turnstilePendingRejecter = null;
let turnstileTokenQueue = Promise.resolve();
let securityInitializationPromise = null;
let healthCheckTimestamp = 0;
let cachedAIServiceReady = false;

/* =========================================================================
   SMALL HELPERS (you can ignore this section)
   ========================================================================= */

// Shows a toast if your page has showToast(), otherwise logs to the console.
function vfNotify(message) {
    if (typeof showToast === "function") showToast(message);
    else console.warn("[VedaFlow]", message);
}

// Reads a response without crashing on an empty or non-JSON body.
// (A cancelled request still throws AbortError so timeouts keep working.)
async function vfReadResponse(response) {
    let text = "";
    try {
        text = await response.text();
    }
    catch (error) {
        if (error && error.name === "AbortError") throw error;
    }
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    return { data, text };
}

// Pulls a readable message out of {error: "..."} / {error: {message}} / {message} / {detail}.
function vfErrorMessage(data, fallback) {
    const value = data && typeof data === "object" ? (data.error ?? data.message ?? data.detail) : undefined;
    if (typeof value === "string" && value.trim()) return value;
    if (value && typeof value.message === "string" && value.message.trim()) return value.message;
    return fallback;
}

// The browser only prints "403". This prints WHO said no, so you fix the right place.
function vfLogHttpFailure(label, response, body) {
    const data = body.data && typeof body.data === "object" ? body.data : {};
    let likelySource = "your Worker code (it sent this error on purpose)";
    if (data.cloudflare_error || response.headers.get("cf-mitigated")) {
        likelySource = "a Cloudflare security rule (dashboard > Security > Events)";
    }
    else if (!body.data && /^\s*</.test(body.text)) {
        likelySource = "an HTML block page from Cloudflare or your host, not your Worker";
    }
    const message = vfErrorMessage(data, data.title || body.text.slice(0, 200) || "(empty response)");
    console.warn(
        `[VedaFlow] ${label} -> HTTP ${response.status}. Likely source: ${likelySource}. Message: ${message}`,
        { rayId: data.ray_id || response.headers.get("cf-ray") || null, cloudflareErrorCode: data.error_code || null }
    );
}

// Adds the Turnstile script only if the page does not already have it.
function vfLoadTurnstileScript() {
    if (window.turnstile || document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]')) return;
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
}

// Turnstile needs a container element. Uses #turnstileWidget, or creates it.
function vfGetTurnstileContainer() {
    let container = document.getElementById("turnstileWidget");
    if (!container) {
        container = document.createElement("div");
        container.id = "turnstileWidget";
        // Only visible if Cloudflare asks the visitor to interact.
        container.style.cssText = "position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:9999;";
        document.body.appendChild(container);
    }
    return container;
}

// Takes (and clears) the waiting token request so it can only be settled once.
function vfTakePendingTurnstile() {
    const pending = { resolve: turnstilePendingResolver, reject: turnstilePendingRejecter };
    turnstilePendingResolver = null;
    turnstilePendingRejecter = null;
    return pending;
}

// Optional hook: define your own onconfigureModelSelector(config) to build the
// model selector from /api/config. This default does nothing, and it never
// replaces a real one that your page already defined.
if (typeof window.onconfigureModelSelector !== "function") {
    window.onconfigureModelSelector = async function onconfigureModelSelector(config) { };
}
function vfRunModelSelectorHook(config) {
    try {
        const result = window.onconfigureModelSelector(config);
        if (result && typeof result.catch === "function") {
            result.catch((error) => console.warn("[VedaFlow] model selector hook failed:", error));
        }
    }
    catch (error) {
        console.warn("[VedaFlow] model selector hook failed:", error);
    }
}

/* =========================================================================
   WHERE IS MY API? (1/2) — API SECURITY & SERVER STATUS
   ========================================================================= */

// Waits until the Turnstile script is ready. Gives up after timeoutMs instead of looping forever.
async function waitForTurnstile(timeoutMs = 15000) {
    vfLoadTurnstileScript();
    const startedAt = Date.now();
    while (!window.turnstile) {
        if (Date.now() - startedAt > timeoutMs) return false;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return true;
}

async function initializeApiSecurity() {
    if (turnstileWidgetId !== null) return true;
    if (securityInitializationPromise) return securityInitializationPromise;

    securityInitializationPromise = (async () => {
        try {
            // Step 1: public settings from the Worker.
            const response = await fetch("/api/config", {
                headers: { "Accept": "application/json" },
                cache: "no-store"
            });
            const body = await vfReadResponse(response);

            if (!response.ok) {
                vfLogHttpFailure("GET /api/config", response, body);
                return false;
            }

            const config = body.data;
            if (config && typeof config === "object") vfRunModelSelectorHook(config);
            if (!config || !config.turnstileSiteKey) {
                console.warn(
                    "[VedaFlow] /api/config answered OK but has no turnstileSiteKey. " +
                    "Check the Turnstile site key setting in your Worker.",
                    config
                );
                return false;
            }

            // Step 2: load Turnstile and create the (hidden) widget.
            turnstileSiteKey = config.turnstileSiteKey;
            if (!(await waitForTurnstile())) {
                console.warn(
                    "[VedaFlow] The Turnstile script did not load " +
                    "(ad blocker, tracking prevention, CSP rule, or no internet)."
                );
                return false;
            }

            const widgetId = window.turnstile.render(vfGetTurnstileContainer(), {
                sitekey: turnstileSiteKey,
                execution: "execute",
                appearance: "interaction-only",
                callback: (token) => {
                    const { resolve } = vfTakePendingTurnstile();
                    if (resolve) resolve(token);
                },
                "expired-callback": () => {
                    const { reject } = vfTakePendingTurnstile();
                    if (reject) reject(new Error("सुरक्षा सत्यापन समाप्त हो गया। कृपया पुनः प्रयास करें।"));
                },
                "error-callback": (errorCode) => {
                    console.warn("[VedaFlow] Turnstile error code:", errorCode);
                    const { reject } = vfTakePendingTurnstile();
                    if (reject) reject(new Error("सुरक्षा सत्यापन पूरा नहीं हो सका। कृपया पुनः प्रयास करें।"));
                }
            });

            // render() returns nothing when it fails (wrong site key, domain not allowed, ...).
            if (!widgetId) {
                console.warn("[VedaFlow] Turnstile could not create the widget. Check the site key and its allowed domains.");
                return false;
            }
            turnstileWidgetId = widgetId;
            return true;
        }
        catch (error) {
            console.warn("[VedaFlow] security initialization failed:", error);
            return false;
        }
    })();

    try {
        return await securityInitializationPromise;
    }
    finally {
        securityInitializationPromise = null;
    }
}

// One token at a time: the widget can only run one challenge, so callers wait in line.
function getTurnstileToken() {
    const next = turnstileTokenQueue.then(vfRequestTurnstileToken);
    turnstileTokenQueue = next.catch(() => { });
    return next;
}

async function vfRequestTurnstileToken() {
    if (!turnstileSiteKey || turnstileWidgetId === null || !window.turnstile) {
        await initializeApiSecurity();
    }
    if (!turnstileSiteKey || turnstileWidgetId === null || !window.turnstile) {
        throw new Error("सुरक्षा सेवा अभी तैयार नहीं है। कृपया कुछ क्षण बाद पुनः प्रयास करें।");
    }

    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            vfTakePendingTurnstile();
            reject(new Error("सुरक्षा सत्यापन में समय लग रहा है। कृपया पुनः प्रयास करें।"));
        }, 120000);

        turnstilePendingResolver = (token) => { clearTimeout(timeout); resolve(token); };
        turnstilePendingRejecter = (error) => { clearTimeout(timeout); reject(error); };

        try {
            window.turnstile.reset(turnstileWidgetId);
            window.turnstile.execute(turnstileWidgetId);
        }
        catch (error) {
            clearTimeout(timeout);
            vfTakePendingTurnstile();
            reject(error);
        }
    });
}

async function ensureAIServiceReady() {
    if (Date.now() - healthCheckTimestamp < 30000) return cachedAIServiceReady;

    try {
        const response = await fetch("/api/health", {
            headers: { "Accept": "application/json" },
            cache: "no-store"
        });
        const body = await vfReadResponse(response);
        healthCheckTimestamp = Date.now();
        cachedAIServiceReady = Boolean(response.ok && body.data && body.data.ready);

        if (!cachedAIServiceReady) {
            if (!response.ok) vfLogHttpFailure("GET /api/health", response, body);
            const workerMessage = body.data && typeof body.data.message === "string" ? body.data.message : "";
            if (response.status === 403) {
                vfNotify("सर्वर ने अनुरोध अस्वीकार कर दिया (403)। कृपया थोड़ी देर बाद प्रयास करें।");
            }
            else {
                vfNotify(workerMessage || "AI सेवा अभी कॉन्फ़िगर नहीं है। कृपया बाद में प्रयास करें।");
            }
        }
        return cachedAIServiceReady;
    }
    catch (error) {
        console.warn("[VedaFlow] /api/health could not be reached:", error);
        healthCheckTimestamp = Date.now();
        cachedAIServiceReady = false;
        vfNotify("सर्वर से संपर्क नहीं हो पा रहा। कृपया इंटरनेट कनेक्शन जांचें।");
        return false;
    }
}

/* =========================================================================
   WHERE IS MY API? (2/2) — API SYSTEM: BACKEND REQUEST CLIENT
   =========================================================================
   requestGemini(task, payload, options?)
   options.timeoutMs : how long to wait for the answer (default 120000 = 2 min)
   options.signal    : an AbortSignal, if your page wants to cancel the request
   There is no automatic retry here: a slow answer is simply waited for.
   ========================================================================= */
async function requestGemini(task, payload, options = {}) {
    const token = await getTurnstileToken();
    const controller = new AbortController();
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 120000;
    let timedOut = false;
    const timeoutId = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);

    if (options.signal) {
        if (options.signal.aborted) controller.abort();
        else options.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }

    try {
        const response = await fetch("/api/generate", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-Turnstile-Token": token
            },
            body: JSON.stringify({
                task,
                payload,
                modelTier: "flash"
            }),
            signal: controller.signal
        });

        const body = await vfReadResponse(response);
        if (!response.ok) {
            const isAuthError = response.status === 401 || response.status === 403;
            if (isAuthError) vfLogHttpFailure("POST /api/generate", response, body);
            const error = new Error(vfErrorMessage(body.data, `AI सेवा में त्रुटि (${response.status})`));
            error.status = response.status;
            error.isAuthError = isAuthError;
            throw error;
        }
        return body.data || {};
    }
    catch (error) {
        if (error && error.name === "AbortError") {
            if (timedOut) throw new Error("उत्तर तैयार होने में अधिक समय लगा। कृपया पुनः प्रयास करें।");
            throw error; // cancelled on purpose by your page: pass it on unchanged
        }
        throw error;
    }
    finally {
        clearTimeout(timeoutId);
        // Start fresh for the next call, but never cancel a token another request is waiting for.
        if (!turnstilePendingResolver && window.turnstile && turnstileWidgetId !== null) {
            try { window.turnstile.reset(turnstileWidgetId); } catch (_) { }
        }
    }
}
