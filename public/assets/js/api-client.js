/* =========================================================================
   WHERE IS MY CODE? — API CLIENT MAP
   =========================================================================
   1. initializeApiSecurity() : Load server config and Turnstile protection.
   2. ensureAIServiceReady()  : Check whether the Worker is configured.
   3. requestGemini()         : Send a task to the secure Worker proxy.

   IMPORTANT: Gemini credentials are Worker secrets, never browser data.
   ========================================================================= */
const AI_TASK = Object.freeze({ TEXT: "text", SPEECH: "speech" });
let turnstileWidgetId = null;
let turnstileSiteKey = "";
let turnstilePendingResolver = null;
let turnstilePendingRejecter = null;
let securityInitializationPromise = null;
let healthCheckTimestamp = 0;
let cachedAIServiceReady = false;

/* =========================================================================
   API SECURITY & SERVER STATUS
   ========================================================================= */
async function initializeApiSecurity() {
    if (turnstileWidgetId !== null) return true;
    if (securityInitializationPromise) return securityInitializationPromise;

    securityInitializationPromise = (async () => {
        try {
            const response = await fetch("/api/config", { headers: { "Accept": "application/json" } });
            const config = await response.json();
            configureModelSelector(config);
            if (!response.ok || !config.turnstileSiteKey) {
                console.warn("VedaFlow security configuration is incomplete.");
                return false;
            }

            turnstileSiteKey = config.turnstileSiteKey;
            await waitForTurnstile();
            if (!window.turnstile) return false;

            turnstileWidgetId = window.turnstile.render("#turnstileWidget", {
                sitekey: turnstileSiteKey,
                size: "invisible",
                execution: "execute",
                appearance: "interaction-only",
                callback: (token) => {
                    const resolve = turnstilePendingResolver;
                    turnstilePendingResolver = null;
                    turnstilePendingRejecter = null;
                    if (resolve) resolve(token);
                },
                "expired-callback": () => {
                    const reject = turnstilePendingRejecter;
                    turnstilePendingResolver = null;
                    turnstilePendingRejecter = null;
                    if (reject) reject(new Error("सुरक्षा सत्यापन समाप्त हो गया। कृपया पुनः प्रयास करें।"));
                },
                "error-callback": () => {
                    const reject = turnstilePendingRejecter;
                    turnstilePendingResolver = null;
                    turnstilePendingRejecter = null;
                    if (reject) reject(new Error("सुरक्षा सत्यापन पूरा नहीं हो सका। कृपया पुनः प्रयास करें।"));
                }
            });
            return true;
        }
        catch (error) {
            console.warn("VedaFlow security initialization failed:", error);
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

function configureModelSelector() {
    const selector = document.getElementById("modelPreference");
    const note = document.getElementById("modelPreferenceNote");
    if (selector) {
        selector.innerHTML = '<option value="flash" selected>Gemini 3.8 Flash</option>';
        selector.disabled = true;
    }
    if (note) note.textContent = "केवल Gemini 3.8 Flash मॉडल समर्थित है।";
}

function waitForTurnstile(timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
        const started = Date.now();
        const check = () => {
            if (window.turnstile) return resolve();
            if (Date.now() - started >= timeoutMs) return reject(new Error("Security verification did not load."));
            setTimeout(check, 100);
        };
        check();
    });
}

async function getTurnstileToken() {
    if (!turnstileSiteKey || turnstileWidgetId === null || !window.turnstile) {
        await initializeApiSecurity();
    }
    if (!turnstileSiteKey || turnstileWidgetId === null || !window.turnstile) {
        throw new Error("सुरक्षा सेवा अभी तैयार नहीं है। कृपया कुछ क्षण बाद पुनः प्रयास करें।");
    }

    return new Promise((resolve, reject) => {
        turnstilePendingResolver = resolve;
        turnstilePendingRejecter = reject;
        const timeout = setTimeout(() => {
            turnstilePendingResolver = null;
            turnstilePendingRejecter = null;
            reject(new Error("सुरक्षा सत्यापन में समय लग रहा है। कृपया पुनः प्रयास करें।"));
        }, 120000);
        const finish = (callback) => (value) => {
            clearTimeout(timeout);
            callback(value);
        };
        turnstilePendingResolver = finish(resolve);
        turnstilePendingRejecter = finish(reject);
        try {
            window.turnstile.reset(turnstileWidgetId);
            window.turnstile.execute(turnstileWidgetId);
        }
        catch (error) {
            clearTimeout(timeout);
            turnstilePendingResolver = null;
            turnstilePendingRejecter = null;
            reject(error);
        }
    });
}

async function ensureAIServiceReady() {
    if (Date.now() - healthCheckTimestamp < 30000) return cachedAIServiceReady;

    try {
        const response = await fetch("/api/health", { headers: { "Accept": "application/json" } });
        const status = await response.json().catch(() => ({}));
        healthCheckTimestamp = Date.now();
        cachedAIServiceReady = Boolean(response.ok && status.ready);
        if (!cachedAIServiceReady) {
            showToast(status.message || "AI सेवा अभी कॉन्फ़िगर नहीं है। कृपया बाद में प्रयास करें।");
        }
        return cachedAIServiceReady;
    }
    catch (_) {
        healthCheckTimestamp = Date.now();
        cachedAIServiceReady = false;
        showToast("सर्वर से संपर्क नहीं हो पा रहा। कृपया इंटरनेट कनेक्शन जांचें।");
        return false;
    }
}


/* =========================================================================
   API SYSTEM — BACKEND REQUEST CLIENT
   ========================================================================= */
async function requestGemini(task, payload) {
    const token = await getTurnstileToken();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120000);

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

        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            const message = result?.error || `AI सेवा में त्रुटि (${response.status})`;
            const error = new Error(message);
            error.status = response.status;
            error.isAuthError = response.status === 401 || response.status === 403;
            throw error;
        }
        return result;
    }
    catch (error) {
        if (error.name === "AbortError") {
            throw new Error("उत्तर तैयार होने में अधिक समय लगा। कृपया पुनः प्रयास करें।");
        }
        throw error;
    }
    finally {
        clearTimeout(timeoutId);
        if (window.turnstile && turnstileWidgetId !== null) {
            try { window.turnstile.reset(turnstileWidgetId); } catch (_) { }
        }
    }
}

