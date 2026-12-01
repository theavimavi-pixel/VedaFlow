/* =========================================================================
   WHERE IS MY CODE? — QUICK CODE MAP
   =========================================================================
   API CLIENT             : public/assets/js/api-client.js
   SCRIPTURE ANALYSIS     : CORE FEATURE: SCRIPTURE ANALYSIS
   WEB VERIFICATION       : LIVE GOOGLE SEARCH CROSS-VERIFICATION
   AUDIO RECITATION       : TEXT-TO-SPEECH + BROWSER FALLBACK
   VOICE SEARCH           : WEB SPEECH API
   UI / THEME / BOOKMARKS : INITIALIZATION AND UI HELPERS

   Gemini credentials are stored only in the Cloudflare Worker secret store.
   ========================================================================= */

const USER_NAME_STORAGE = "arshabodh_user_name_v1";
const STORAGE_KEY = "arshabodh_saved_verses_v1";

// Models are selected only on the server. These labels identify request type.

let currentAnalysis = null;
let currentAudioUrl = null;
let loadingCycleInterval = null;
let webVerificationInFlight = false;
let webSearchTimerInterval = null;

const PRESET_VERSES = {
    gita_2_47: `कर्मण्येवाधिकारस्ते मा फलेषु कदाचन।\nमा कर्मफलहेतुर्भूर्मा ते सङ्गोऽस्त्वकर्मणि॥`,
    rigveda_1_1_1: `अग्निमीळे पुरोहितं यज्ञस्य देवमृत्विजम्।\nहोतारं रत्नधातमम्॥`,
    ramcharitmanas: `बंदउँ गुरु पद पदुम परागा। सुरुचि सुबास सरस अनुरागा॥\nअमिअ मूरिमय चूरन चारू। समन सकल भव रुज परिवारू॥`,
    isha_shanti: `ॐ पूर्णमदः पूर्णमिदं पूर्णात्पूर्णमुदच्यते।\nपूर्णस्य पूर्णमादाय पूर्णमेवावशिष्यते॥`,
    prakrit_gatha: `धम्मो मंगलमुक्किट्ठं, अहिंसा संजमो तवो।\nदेवा वि तं नमंसंति, जस्स धम्मे सया मणो॥`,
    gita_ref: `भगवद गीता अध्याय 4 श्लोक 7 और 8 का मूल श्लोक और प्रामाणिक अर्थ बताएं।`
};

const LOADING_MESSAGES = [
    "मूल ग्रंथ एवं भाषा की पहचान हो रही है...",
    "प्रामाणिक भाष्य और संदर्भ से सत्यापन हो रहा है...",
    "हिन्दी एवं अंग्रेज़ी व्याख्या तैयार की जा रही है..."
];

/* =========================================================================
   INITIALIZATION, THEME & GLOBAL SHORTCUTS
   ========================================================================= */
document.addEventListener("DOMContentLoaded", () => {
    syncThemeIcons();
    updateBookmarkBadge();
    initializeApiSecurity();

    // Close the bookmarks drawer when its backdrop is clicked.
    const bmModal = document.getElementById("bookmarksModal");
    if (bmModal) {
        bmModal.addEventListener("click", (event) => {
            if (event.target === bmModal) closeBookmarksModal();
        });
    }

    // Ctrl+Enter / Cmd+Enter shortcut inside main textarea
    const textarea = document.getElementById("scriptureInput");
    if (textarea) {
        textarea.addEventListener("keydown", (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                analyzeScripture();
            }
        });
    }

    // Global Escape key handler for all modals
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            if (bmModal && !bmModal.classList.contains("hidden"))
                closeBookmarksModal();
        }
    });
});

function syncThemeIcons() {
    const isDark = document.documentElement.classList.contains("dark");
    const sun = document.getElementById("sunIcon");
    const moon = document.getElementById("moonIcon");
    if (sun) sun.classList.toggle("hidden", !isDark);
    if (moon) moon.classList.toggle("hidden", isDark);
}

function toggleTheme() {
    const isDark = document.documentElement.classList.toggle("dark");
    localStorage.setItem("arshabodh_theme", isDark ? "dark" : "light");
    syncThemeIcons();
}

function scrollToTop() {
    window.scrollTo({ top: 0, behavior: "smooth" });
}

function changeUserName() {
    const current = localStorage.getItem(USER_NAME_STORAGE) || "";
    const next = prompt("अपना नाम लिखें (Enter your name):", current);
    if (next !== null) {
        const cleaned = next.trim().slice(0, 30);
        if (cleaned) {
            localStorage.setItem(USER_NAME_STORAGE, cleaned);
            const w = document.getElementById("who");
            if (w) w.textContent = "🙏 " + cleaned;
            showToast("नमस्ते, " + cleaned + " 🙏");
        }
    }
}

/* =========================================================================
   UI HELPERS (TOAST, PRESETS, CLIPBOARD, SAFE MARKDOWN)
   ========================================================================= */
let toastTimer = null;
function showToast(message) {
    const toast = document.getElementById("toastNotification");
    const msgEl = document.getElementById("toastMessage");
    if (!toast || !msgEl) return;
    msgEl.textContent = message;
    toast.classList.remove("hidden");
    toast.classList.add("flex");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        toast.classList.add("hidden");
        toast.classList.remove("flex");
    }, 3200);
}

function loadPreset(key) {
    const input = document.getElementById("scriptureInput");
    if (PRESET_VERSES[key]) {
        input.value = PRESET_VERSES[key];
        input.focus();
        showToast("प्रामाणिक श्लोक लोड हो गया — अब 'अर्थ और व्याख्या जानें' पर क्लिक करें");
    }
}

function clearInput() {
    const input = document.getElementById("scriptureInput");
    input.value = "";
    input.focus();
}

async function copyTextSafe(text, successMsg = "संपूर्ण विश्लेषण क्लिपबोर्ड पर कॉपी हो गया!") {
    if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            showToast(successMsg);
            return;
        }
        catch (_) { }
    }
    const tempTextArea = document.createElement("textarea");
    tempTextArea.value = text;
    tempTextArea.style.position = "fixed";
    tempTextArea.style.left = "-9999px";
    document.body.appendChild(tempTextArea);
    tempTextArea.select();
    try {
        document.execCommand("copy");
        showToast(successMsg);
    }
    catch (_) {
        showToast("कॉपी करने में समस्या आई।");
    }
    document.body.removeChild(tempTextArea);
}

function copyFullAnalysis() {
    if (!currentAnalysis) return;
    const d = currentAnalysis;
    const formatted = [
        `【वेदाफ्लो (VedaFlow) — प्रामाणिक शास्त्र विश्लेषण】`,
        `ग्रंथ: ${d.sourceScripture} (${d.sourceLocation})`,
        `भाषा: ${d.detectedLanguage}`,
        ``,
        `मूल पाठ:`,
        d.originalScript,
        d.transliteration,
        ``,
        `सटीक हिन्दी अनुवाद:`,
        d.translationHindi,
        ``,
        `Precise English Translation:`,
        d.translationEnglish,
        ``,
        `विस्तृत हिन्दी व्याख्या:`,
        d.detailedExplanationHindi,
        ``,
        `Detailed English Commentary:`,
        d.detailedExplanationEnglish,
        ``,
        `तत्त्व-सार (Essence):`,
        d.philosophicalEssenceHindi
    ].join("\n");
    copyTextSafe(formatted);
}

function escapeHtml(str) {
    if (typeof str !== "string") return "";
    return str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// XSS-Safe lightweight Markdown renderer (supports **bold**, *italic*, bullet lists, paragraphs)
function formatSafeMarkdown(raw) {
    if (!raw || typeof raw !== "string") return "";
    const lines = raw.replace(/\r\n/g, "\n").split("\n");
    let html = "";
    let inList = false;
    const formatInline = (text) => {
        let s = escapeHtml(text);
        s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
        s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>");
        return s;
    };
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
            if (inList) {
                html += "</ul>";
                inList = false;
            }
            continue;
        }
        const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/);
        if (bulletMatch) {
            if (!inList) {
                html += "<ul>";
                inList = true;
            }
            html += `<li>${formatInline(bulletMatch[1])}</li>`;
        }
        else {
            if (inList) {
                html += "</ul>";
                inList = false;
            }
            const cleanedHeading = trimmed.replace(/^#{1,4}\s+/, "");
            if (/^#{1,4}\s+/.test(trimmed)) {
                html += `<p><strong>${formatInline(cleanedHeading)}</strong></p>`;
            }
            else {
                html += `<p>${formatInline(trimmed)}</p>`;
            }
        }
    }
    if (inList) html += "</ul>";
    return html;
}

/* =========================================================================
   CORE FEATURE: SCRIPTURE ANALYSIS & STRUCTURED TRANSLATION
   ========================================================================= */
async function analyzeScripture() {
    const rawInput = document.getElementById("scriptureInput").value.trim();
    if (!rawInput) {
        showToast("कृपया कोई श्लोक, चौपाई या ग्रंथ का संदर्भ लिखें।");
        document.getElementById("scriptureInput").focus();
        return;
    }

    // Confirm the server-side AI service is ready.
    const keyReady = await ensureAIServiceReady();
    if (!keyReady) return;

    const sourceLangHint = document.getElementById("sourceLangHint").value;
    const depthMode = document.getElementById("depthMode").value;

    setLoadingState(true);
    document.getElementById("webVerifyPanel").classList.add("hidden");
    document.getElementById("followupAnswers").innerHTML = "";
    resetAudioPlayer();

    const systemInstruction = `You are VedaFlow (वेदाफ्लो), an authoritative, deeply respectful scholar of Ancient Indian Literature, Sanatan Dharma scriptures, Sanskrit, Vedic Sanskrit, Prakrit (Ardhamagadhi, Maharashtri, Shauraseni), Pali, Awadhi, and Braj Bhasha.

STRICT SCHOLARLY INTEGRITY RULES (MANDATORY):
1. ZERO FABRICATION: Never invent a shloka, verse number, scripture name, or meaning. Accuracy and authenticity are paramount.
2. EXACT CANONICAL TEXT: If the user asks by reference (e.g., "Bhagavad Gita 2.47", "Rigveda 1.1.1", "Ramcharitmanas Sundarkand Doha 1"), retrieve the 100% exact, canonical verse in Devanagari script and accurate IAST transliteration.
3. CORRUPTED OR MISQUOTED INPUT: If the user pastes a verse with typos or popular misattribution, preserve honesty: note the discrepancy clearly in 'authenticityNote', provide the authentic canonical reading in 'originalScript' if clearly identifiable, and set 'authenticityStatus' transparently.
5. BILINGUAL EXCELLENCE:
   - Write 'translationHindi', 'detailedExplanationHindi', and 'philosophicalEssenceHindi' in pure, dignified, clear, grammatically accurate Hindi (शुद्ध एवं सुबोध हिन्दी).
   - Write 'translationEnglish', 'detailedExplanationEnglish', and 'philosophicalEssenceEnglish' in crisp, accurate scholarly English.
6. TRADITIONAL ALIGNMENT: Base commentary on authentic traditional understanding (e.g., Shankaracharya, Ramanujacharya, Madhvacharya, Sayana for Vedas, Goswami Tulsidas for Awadhi, or classical Prakrit commentaries) without injecting modern fabrications.
7. DEPTH ADAPTATION: Adjust explanation depth to match requested mode ('scholarly' = thorough bhashya-level depth; 'simple' = accessible and clear while 100% accurate; 'concise' = brief, direct, and precise).`;

    const userQuery = `Analyze, identify, translate, and explain the following ancient Indian text or scriptural reference:
"""
${rawInput}
"""
Source language hint from user: ${sourceLangHint}
Requested explanation depth: ${depthMode}

Return strictly valid JSON adhering to the schema.`;

    const responseSchema = {
        type: "OBJECT",
        properties: {
            isAuthentic: { type: "BOOLEAN" },
            authenticityStatus: { type: "STRING" },
            authenticityNote: { type: "STRING" },
            originalScript: { type: "STRING" },
            transliteration: { type: "STRING" },
            detectedLanguage: { type: "STRING" },
            meterOrStyle: { type: "STRING" },
            sourceScripture: { type: "STRING" },
            sourceLocation: { type: "STRING" },
            speakerAndContext: { type: "STRING" },
            translationHindi: { type: "STRING" },
            translationEnglish: { type: "STRING" },
            detailedExplanationHindi: { type: "STRING" },
            detailedExplanationEnglish: { type: "STRING" },
            philosophicalEssenceHindi: { type: "STRING" },
            philosophicalEssenceEnglish: { type: "STRING" },
            traditionalCommentatorsNote: { type: "STRING" }
        },
        required: [
            "isAuthentic",
            "authenticityStatus",
            "authenticityNote",
            "originalScript",
            "transliteration",
            "detectedLanguage",
            "sourceScripture",
            "sourceLocation",
            "translationHindi",
            "translationEnglish",
            "detailedExplanationHindi",
            "detailedExplanationEnglish",
            "philosophicalEssenceHindi",
            "philosophicalEssenceEnglish"
        ]
    };

    const payload = {
        contents: [{ parts: [{ text: userQuery }] }],
        systemInstruction: { parts: [{ text: systemInstruction }] },
        generationConfig: {
            temperature: 0.2,
            responseMimeType: "application/json",
            responseSchema: responseSchema
        }
    };

    try {
        const result = await requestGemini(AI_TASK.TEXT, payload);
        const textResponse = result?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!textResponse) {
            throw new Error("ग्रंथ का विश्लेषण प्राप्त नहीं हो सका। कृपया पुनः प्रयास करें।");
        }
        const cleanJson = textResponse.replace(/^```json\s*/i, "").replace(/\s*```$/i, "").trim();
        const parsedData = JSON.parse(cleanJson);
        parsedData._id = Date.now().toString();
        parsedData._userQuery = rawInput;
        currentAnalysis = parsedData;
        renderAnalysisResult(parsedData);
        setLoadingState(false);
        document.getElementById("resultSection").scrollIntoView({ behavior: "smooth", block: "start" });
    }
    catch (error) {
        setLoadingState(false);
        const errSection = document.getElementById("errorSection");
        const errMsgEl = document.getElementById("errorMessageText");
        errSection.classList.remove("hidden");
        if (error.status === 429) {
            errMsgEl.textContent = error.message || "Gemini की वर्तमान free-tier quota पूरी हो गई है। कुछ समय बाद पुनः प्रयास करें।";
        }
        else {
            errMsgEl.textContent = error.message || "विश्लेषण करने में अस्थायी त्रुटि आई। कृपया पुनः प्रयास करें।";
        }
    }
}

function setLoadingState(isLoading) {
    const btn = document.getElementById("analyzeBtn");
    const loadingEl = document.getElementById("loadingSection");
    const resultEl = document.getElementById("resultSection");
    const errorEl = document.getElementById("errorSection");
    btn.disabled = isLoading;
    if (isLoading) {
        errorEl.classList.add("hidden");
        resultEl.classList.add("hidden");
        loadingEl.classList.remove("hidden");
        let idx = 0;
        const statusText = document.getElementById("loadingStatusText");
        statusText.textContent = LOADING_MESSAGES[0];
        clearInterval(loadingCycleInterval);
        loadingCycleInterval = setInterval(() => {
            idx = (idx + 1) % LOADING_MESSAGES.length;
            statusText.textContent = LOADING_MESSAGES[idx];
        }, 1800);
    }
    else {
        clearInterval(loadingCycleInterval);
        loadingEl.classList.add("hidden");
    }
}

/* =========================================================================
   RENDERING ANALYSIS RESULTS
   ========================================================================= */
function renderAnalysisResult(data) {
    const resultEl = document.getElementById("resultSection");
    resultEl.classList.remove("hidden");

    const badgeEl = document.getElementById("authenticityBadge");
    if (data.isAuthentic) {
        badgeEl.className = "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30";
        badgeEl.innerHTML = `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg> ${escapeHtml(data.authenticityStatus || "प्रामाणिक पाठ")}`;
    }
    else {
        badgeEl.className = "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30";
        badgeEl.innerHTML = `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01M12 3l9 16H3L12 3z"/></svg> ${escapeHtml(data.authenticityStatus || "सत्यापन आवश्यक")}`;
    }

    document.getElementById("detectedLangBadge").textContent = data.detectedLanguage || "प्राचीन भारतीय भाषा";

    const meterEl = document.getElementById("meterBadge");
    if (data.meterOrStyle && data.meterOrStyle.trim() && data.meterOrStyle.toLowerCase() !== "n/a") {
        meterEl.textContent = `छन्द / शैली: ${data.meterOrStyle}`;
        meterEl.classList.remove("hidden");
    }
    else {
        meterEl.classList.add("hidden");
    }

    document.getElementById("sourceScriptureTitle").textContent = data.sourceScripture || "स्रोत विश्लेषण";
    document.getElementById("sourceLocationSubtitle").textContent = data.sourceLocation || "";
    document.getElementById("originalVerseText").textContent = data.originalScript || "";
    document.getElementById("transliterationText").textContent = data.transliteration || "";
    document.getElementById("authenticityNoteText").textContent = data.authenticityNote || "";
    document.getElementById("translationHindiText").textContent = data.translationHindi || "";
    document.getElementById("translationEnglishText").textContent = data.translationEnglish || "";


    const speakerEl = document.getElementById("speakerContextPill");
    if (data.speakerAndContext && data.speakerAndContext.trim() && data.speakerAndContext.toLowerCase() !== "n/a") {
        speakerEl.textContent = data.speakerAndContext;
        speakerEl.classList.remove("hidden");
    }
    else {
        speakerEl.classList.add("hidden");
    }

    document.getElementById("detailedExplanationHindi").innerHTML = formatSafeMarkdown(data.detailedExplanationHindi || "");
    document.getElementById("detailedExplanationEnglish").innerHTML = formatSafeMarkdown(data.detailedExplanationEnglish || "");

    const commBox = document.getElementById("commentatorsBox");
    if (data.traditionalCommentatorsNote && data.traditionalCommentatorsNote.trim()) {
        document.getElementById("commentatorsText").innerHTML = formatSafeMarkdown(data.traditionalCommentatorsNote);
        commBox.classList.remove("hidden");
    }
    else {
        commBox.classList.add("hidden");
    }

    document.getElementById("essenceHindiText").textContent = data.philosophicalEssenceHindi || "";
    document.getElementById("essenceEnglishText").textContent = data.philosophicalEssenceEnglish || "";

    applyLanguageViewFilter();
    updateBookmarkCurrentButton();
}

function applyLanguageViewFilter() {
    const mode = document.getElementById("outputLang").value;
    const hindiEls = document.querySelectorAll(".lang-hindi");
    const englishEls = document.querySelectorAll(".lang-english");
    const transGrid = document.getElementById("translationsGrid");
    hindiEls.forEach(el => el.classList.toggle("hidden", mode === "english"));
    englishEls.forEach(el => el.classList.toggle("hidden", mode === "hindi"));
    if (mode === "bilingual") {
        transGrid.classList.add("md:grid-cols-2");
    }
    else {
        transGrid.classList.remove("md:grid-cols-2");
    }
}

/* =========================================================================
   VISUAL-ONLY 60-SECOND SEARCH TIMER
   ========================================================================= */
function startWebSearchTimer() {
    const timerEl = document.getElementById("webSearchTimer");
    if (!timerEl) return;

    if (webSearchTimerInterval) {
        clearInterval(webSearchTimerInterval);
        webSearchTimerInterval = null;
    }

    let secondsLeft = 60;
    timerEl.textContent = `⏱ ${secondsLeft}s`;
    timerEl.classList.remove("hidden");

    webSearchTimerInterval = setInterval(() => {
        secondsLeft -= 1;
        if (secondsLeft <= 0) {
            clearInterval(webSearchTimerInterval);
            webSearchTimerInterval = null;
            timerEl.textContent = "⏱ 0s";
            setTimeout(() => timerEl.classList.add("hidden"), 900);
            return;
        }
        timerEl.textContent = `⏱ ${secondsLeft}s`;
    }, 1000);
}

/* =========================================================================
   LIVE WEB CROSS-VERIFICATION (groundingChunks + SAFE URLS)
   ========================================================================= */
async function crossVerifyWithSearch() {
    if (!currentAnalysis) return;

    // Google Search grounding is not included in the Gemini free-tier API.
    // Do not send a request that could require a paid feature.
    const panel = document.getElementById("webVerifyPanel");
    const contentEl = document.getElementById("webVerifyContent");
    const sourcesEl = document.getElementById("webVerifySources");

    panel.classList.remove("hidden");
    sourcesEl.innerHTML = "";
    contentEl.innerHTML = `<p>लाइव Google Search सत्यापन Gemini API के Free Tier में उपलब्ध नहीं है। इस वेबसाइट को बिना API खर्च के चलाने के लिए यह सुविधा अभी बंद रखी गई है। श्लोक विश्लेषण, अनुवर्ती प्रश्न और उपलब्ध ध्वनि सुविधाएँ सामान्य रूप से काम करेंगी।</p>`;
}

/* =========================================================================
   FOLLOW-UP DOUBT RESOLUTION (शंका समाधान)
   ========================================================================= */
async function askFollowup() {
    if (!currentAnalysis) return;
    const inputEl = document.getElementById("followupInput");
    const question = inputEl.value.trim();
    if (!question) {
        showToast("कृपया अपना प्रश्न लिखें।");
        return;
    }

    const keyReady = await ensureAIServiceReady();
    if (!keyReady) return;

    const btn = document.getElementById("followupBtn");
    const container = document.getElementById("followupAnswers");
    btn.disabled = true;

    const qaCard = document.createElement("div");
    qaCard.className = "rounded-2xl bg-parchment-50 dark:bg-parchment-950/70 border border-parchment-200 dark:border-parchment-800 p-4 space-y-2 animate-fade-up";
    qaCard.innerHTML = `
                <p class="text-xs sm:text-sm font-bold text-saffron-700 dark:text-gold-400">प्रश्न: ${escapeHtml(question)}</p>
                <p class="text-xs sm:text-sm text-parchment-800/70 dark:text-parchment-300/70 italic">उत्तर तैयार किया जा रहा है...</p>
            `;
    container.prepend(qaCard);
    inputEl.value = "";

    const langPref = document.getElementById("outputLang").value;
    const prompt = `Context Verse:
Scripture: ${currentAnalysis.sourceScripture} (${currentAnalysis.sourceLocation})
Original Text: ${currentAnalysis.originalScript}
Translation: ${currentAnalysis.translationEnglish}

User Follow-up Question: "${question}"

Answer accurately, concisely, and strictly according to authentic Indian scriptural tradition without fabricating details. Language preference: ${langPref === 'hindi' ? 'Hindi' : langPref === 'english' ? 'English' : 'Hindi and English (matching the question language primarily)'}.`;

    const payload = {
        contents: [{ parts: [{ text: prompt }] }],
        systemInstruction: {
            parts: [{ text: "You are VedaFlow, a traditional scholar of Indian scriptures. Provide accurate, well-grounded answers with zero fabrication." }]
        }
    };

    try {
        const result = await requestGemini(AI_TASK.TEXT, payload);
        const answer = result?.candidates?.[0]?.content?.parts?.[0]?.text || "उत्तर प्राप्त नहीं हो सका।";
        qaCard.innerHTML = `
                    <p class="text-xs sm:text-sm font-bold text-saffron-700 dark:text-gold-400">प्रश्न: ${escapeHtml(question)}</p>
                    <div class="md-body font-devanagari text-sm sm:text-[15px] leading-relaxed text-parchment-900 dark:text-parchment-100">${formatSafeMarkdown(answer)}</div>
                `;
    }
    catch (err) {
        qaCard.innerHTML = `
                    <p class="text-xs sm:text-sm font-bold text-saffron-700 dark:text-gold-400">प्रश्न: ${escapeHtml(question)}</p>
                    <p class="text-xs text-red-600 dark:text-red-400">${escapeHtml(err.message || "उत्तर लोड करने में समस्या आई। कृपया पुनः प्रयास करें।")}</p>
                `;
    }
    finally {
        btn.disabled = false;
    }
}

/* =========================================================================
   AUDIO RECITATION + MOBILE SAFARI SAFE PLAY & BROWSER FALLBACK
   ========================================================================= */
function resetAudioPlayer() {
    const container = document.getElementById("audioPlayerContainer");
    const audioEl = document.getElementById("recitationAudio");
    if (window.speechSynthesis) {
        try { window.speechSynthesis.cancel(); } catch (_) { }
    }
    audioEl.pause();
    if (currentAudioUrl) {
        URL.revokeObjectURL(currentAudioUrl);
        currentAudioUrl = null;
    }
    audioEl.src = "";
    container.classList.add("hidden");
    document.getElementById("ttsBtnLabel").textContent = "उच्चारण सुनें";
}

function speakWithBrowserFallback(text) {
    if (!("speechSynthesis" in window)) return false;
    try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = "hi-IN";
        utter.rate = 0.85;
        window.speechSynthesis.speak(utter);
        return true;
    }
    catch (_) {
        return false;
    }
}

async function playRecitation() {
    if (!currentAnalysis) return;
    const audioEl = document.getElementById("recitationAudio");
    const container = document.getElementById("audioPlayerContainer");
    const btn = document.getElementById("ttsBtn");
    const label = document.getElementById("ttsBtnLabel");

    if (currentAudioUrl) {
        container.classList.remove("hidden");
        audioEl.play().catch(() => showToast("ऑडियो तैयार है — कृपया नीचे Play बटन दबाएँ।"));
        return;
    }

    const keyReady = await ensureAIServiceReady();
    if (!keyReady) return;

    btn.disabled = true;
    label.textContent = "ध्वनि बन रही है...";

    // Gemini 3.8 TTS treats text as a verbatim transcript; keep only the verse in text
    // and pass recitation style via speech_metadata (with plain-text fallback).
    const baseSpeechConfig = {
        responseModalities: ["AUDIO"],
        speechConfig: {
            voiceConfig: {
                prebuiltVoiceConfig: { voiceName: "Schedar" }
            }
        }
    };
    const payloadWithMeta = {
        contents: [{
            parts: [{
                text: currentAnalysis.originalScript,
                speech_metadata: {
                    style: "serene, clear, respectful, measured classical recitation"
                }
            }]
        }],
        generationConfig: baseSpeechConfig
    };
    const payloadPlain = {
        contents: [{ parts: [{ text: currentAnalysis.originalScript }] }],
        generationConfig: baseSpeechConfig
    };

    try {
        let result;
        try {
            result = await requestGemini(AI_TASK.SPEECH, payloadWithMeta);
        }
        catch (metaErr) {
            if (metaErr.status === 400 && !metaErr.isAuthError) {
                result = await requestGemini(AI_TASK.SPEECH, payloadPlain);
            }
            else {
                throw metaErr;
            }
        }

        const part = result?.candidates?.[0]?.content?.parts?.[0];
        const audioData = part?.inlineData?.data;
        const mimeType = part?.inlineData?.mimeType || "audio/L16;rate=24000";
        if (!audioData) {
            throw new Error("Audio data unavailable");
        }

        const rateMatch = mimeType.match(/rate=(\d+)/);
        const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
        const pcmBuffer = base64ToArrayBuffer(audioData);
        const pcm16 = new Int16Array(pcmBuffer);
        const wavBlob = pcmToWav(pcm16, sampleRate);
        currentAudioUrl = URL.createObjectURL(wavBlob);
        audioEl.src = currentAudioUrl;
        container.classList.remove("hidden");
        label.textContent = "पुनः सुनें";
        audioEl.play().catch(() => {
            showToast("ध्वनि तैयार है — कृपया नीचे Play (▶) बटन दबाएँ।");
        });
    }
    catch (_) {
        if (speakWithBrowserFallback(currentAnalysis.originalScript)) {
            showToast("ब्राउज़र ध्वनि उच्चारण चालू किया गया।");
            label.textContent = "पुनः सुनें";
        }
        else {
            showToast("ध्वनि उच्चारण तैयार करने में त्रुटि आई।");
            label.textContent = "उच्चारण सुनें";
        }
    }
    finally {
        btn.disabled = false;
    }
}

function base64ToArrayBuffer(base64) {
    const binaryString = atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
}

function pcmToWav(pcm16Data, sampleRate) {
    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
    const blockAlign = numChannels * (bitsPerSample / 8);
    const dataSize = pcm16Data.length * 2;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);
    const writeString = (offset, str) => {
        for (let i = 0; i < str.length; i++) {
            view.setUint8(offset + i, str.charCodeAt(i));
        }
    };
    writeString(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeString(36, "data");
    view.setUint32(40, dataSize, true);
    let offset = 44;
    for (let i = 0; i < pcm16Data.length; i++, offset += 2) {
        view.setInt16(offset, pcm16Data[i], true);
    }
    return new Blob([buffer], { type: "audio/wav" });
}

/* =========================================================================
   VOICE SEARCH (WEB SPEECH API — HINDI & ENGLISH)
   ========================================================================= */
let activeSpeechRecognition = null;
let activeVoiceBtnId = null;
let activeVoiceLabelId = null;
let activeVoiceTargetId = null;
let voiceBaseText = "";

function resetVoiceUI() {
    if (activeVoiceBtnId) {
        const btn = document.getElementById(activeVoiceBtnId);
        if (btn) btn.classList.remove("voice-listening");
    }
    if (activeVoiceLabelId) {
        const lbl = document.getElementById(activeVoiceLabelId);
        if (lbl) lbl.textContent = "बोलकर लिखें";
    }
    const bar = document.getElementById("voiceStatusBar");
    if (bar) bar.classList.add("hidden");
    activeVoiceBtnId = null;
    activeVoiceLabelId = null;
    activeVoiceTargetId = null;
}

function stopVoiceSearch() {
    if (activeSpeechRecognition) {
        try { activeSpeechRecognition.stop(); } catch (_) { }
        activeSpeechRecognition = null;
    }
    resetVoiceUI();
}

function toggleVoiceSearch(targetInputId, btnId, labelId) {
    // If already listening on the same button, stop it
    if (activeSpeechRecognition && activeVoiceBtnId === btnId) {
        stopVoiceSearch();
        return;
    }
    // If listening on another input, stop that first
    if (activeSpeechRecognition) {
        stopVoiceSearch();
    }

    const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognitionAPI) {
        showToast("आपका ब्राउज़र वॉइस सर्च सपोर्ट नहीं करता। कृपया Chrome या Edge उपयोग करें।");
        return;
    }

    const targetEl = document.getElementById(targetInputId);
    const btnEl = document.getElementById(btnId);
    const labelEl = labelId ? document.getElementById(labelId) : null;
    const statusBar = document.getElementById("voiceStatusBar");
    const statusText = document.getElementById("voiceStatusText");
    if (!targetEl || !btnEl) return;

    const langSelect = document.getElementById("voiceLangSelect");
    const chosenLang = langSelect ? langSelect.value : "hi-IN";

    const recognition = new SpeechRecognitionAPI();
    recognition.lang = chosenLang;
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    activeSpeechRecognition = recognition;
    activeVoiceBtnId = btnId;
    activeVoiceLabelId = labelId;
    activeVoiceTargetId = targetInputId;
    voiceBaseText = targetEl.value.trim();

    recognition.onstart = () => {
        btnEl.classList.add("voice-listening");
        if (labelEl) labelEl.textContent = "सुन रहा हूँ...";
        if (statusBar && targetInputId === "scriptureInput") {
            statusBar.classList.remove("hidden");
            if (statusText) {
                statusText.textContent = chosenLang === "hi-IN"
                    ? "सुन रहा हूँ... कृपया श्लोक या ग्रंथ का नाम बोलें"
                    : "Listening... Speak a verse or scripture reference";
            }
        }
        showToast("🎤 बोलना शुरू करें...");
    };

    let finalTranscript = "";
    recognition.onresult = (event) => {
        let interimTranscript = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
            const transcript = event.results[i][0].transcript;
            if (event.results[i].isFinal) {
                finalTranscript += transcript + " ";
            } else {
                interimTranscript += transcript;
            }
        }
        const combined = (finalTranscript + interimTranscript).trim();
        targetEl.value = voiceBaseText ? (voiceBaseText + " " + combined) : combined;
    };

    recognition.onerror = (event) => {
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
            showToast("माइक्रोफ़ोन की अनुमति (Mic Permission) नहीं मिली। कृपया ब्राउज़र में Allow करें।");
        } else if (event.error === "no-speech") {
            showToast("कोई आवाज़ सुनाई नहीं दी। कृपया फिर से बोलें।");
        } else if (event.error !== "aborted") {
            showToast("वॉइस सर्च में त्रुटि आई। कृपया पुनः प्रयास करें।");
        }
        activeSpeechRecognition = null;
        resetVoiceUI();
    };

    recognition.onend = () => {
        const hadSpeech = finalTranscript.trim().length > 0;
        const finishedTarget = activeVoiceTargetId;
        activeSpeechRecognition = null;
        resetVoiceUI();
        if (hadSpeech) {
            if (finishedTarget === "scriptureInput") {
                showToast("✅ बोलकर टेक्स्ट लिख दिया गया — अब 'अर्थ और व्याख्या जानें' दबाएँ!");
            } else {
                showToast("✅ प्रश्न लिख दिया गया — अब 'पूछें' दबाएँ!");
            }
        }
    };

    try {
        recognition.start();
    } catch (_) {
        activeSpeechRecognition = null;
        resetVoiceUI();
        showToast("माइक्रोफ़ोन शुरू नहीं हो सका। कृपया पुनः प्रयास करें।");
    }
}

/* =========================================================================
   BOOKMARKS / SAVED STUDY COLLECTION (LOCALSTORAGE)
   ========================================================================= */
function getSavedBookmarks() {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    }
    catch {
        return [];
    }
}

function saveBookmarksArray(list) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    updateBookmarkBadge();
}

function updateBookmarkBadge() {
    const badge = document.getElementById("bookmarkCountBadge");
    if (badge) badge.textContent = getSavedBookmarks().length;
}

function isCurrentBookmarked() {
    if (!currentAnalysis) return false;
    return getSavedBookmarks().some(item => item.originalScript === currentAnalysis.originalScript);
}

function updateBookmarkCurrentButton() {
    const saved = isCurrentBookmarked();
    const icon = document.getElementById("bookmarkStarIcon");
    const label = document.getElementById("bookmarkBtnText");
    if (!icon || !label) return;
    if (saved) {
        icon.setAttribute("fill", "currentColor");
        label.textContent = "सहेजा गया";
    }
    else {
        icon.setAttribute("fill", "none");
        label.textContent = "सहेजें";
    }
}

function toggleBookmarkCurrent() {
    if (!currentAnalysis) return;
    let list = getSavedBookmarks();
    const existsIdx = list.findIndex(item => item.originalScript === currentAnalysis.originalScript);
    if (existsIdx > -1) {
        list.splice(existsIdx, 1);
        saveBookmarksArray(list);
        showToast("संग्रह से हटाया गया।");
    }
    else {
        list.unshift(currentAnalysis);
        if (list.length > 40) list = list.slice(0, 40);
        saveBookmarksArray(list);
        showToast("श्लोक आपके अध्ययन संग्रह में सहेजा गया!");
    }
    updateBookmarkCurrentButton();
}

function openBookmarksModal() {
    const modal = document.getElementById("bookmarksModal");
    const container = document.getElementById("bookmarksListContainer");
    const list = getSavedBookmarks();
    if (list.length === 0) {
        container.innerHTML = `
                    <div class="text-center py-10 space-y-2">
                        <p class="font-devanagari text-base font-semibold text-parchment-800 dark:text-parchment-200">अभी कोई श्लोक सहेजा नहीं गया है।</p>
                        <p class="text-xs text-parchment-800/60 dark:text-parchment-300/60">किसी भी श्लोक का विश्लेषण करने के बाद 'सहेजें' बटन दबाकर अपना संग्रह बनाएं।</p>
                    </div>
                `;
    }
    else {
        container.innerHTML = list.map((item, idx) => `
                    <div class="rounded-2xl bg-white dark:bg-parchment-950/80 border border-parchment-200 dark:border-parchment-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:border-saffron-500/40 transition-colors">
                        <div class="space-y-1 cursor-pointer flex-1" onclick="loadSavedVerse(${idx})">
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="text-xs font-bold text-saffron-700 dark:text-gold-400">${escapeHtml(item.sourceScripture || "ग्रंथ")}</span>
                                <span class="text-[11px] text-parchment-800/60 dark:text-parchment-300/60">${escapeHtml(item.sourceLocation || "")}</span>
                            </div>
                            <p class="font-devanagari text-sm font-medium text-parchment-900 dark:text-parchment-100 line-clamp-2">${escapeHtml(item.originalScript)}</p>
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                            <button onclick="loadSavedVerse(${idx})" class="px-3 py-1.5 rounded-xl bg-saffron-500/10 hover:bg-saffron-500/20 text-saffron-700 dark:text-gold-400 text-xs font-semibold">खोलें</button>
                            <button onclick="deleteSavedVerse(${idx})" class="p-1.5 rounded-xl text-red-600/80 hover:bg-red-500/10 transition-colors" aria-label="Delete">
                                <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                                    <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                </svg>
                            </button>
                        </div>
                    </div>
                `).join("");
    }
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function closeBookmarksModal() {
    const modal = document.getElementById("bookmarksModal");
    modal.classList.add("hidden");
    modal.classList.remove("flex");
}

function loadSavedVerse(index) {
    const list = getSavedBookmarks();
    if (list[index]) {
        currentAnalysis = list[index];
        resetAudioPlayer();
        document.getElementById("webVerifyPanel").classList.add("hidden");
        document.getElementById("followupAnswers").innerHTML = "";
        document.getElementById("scriptureInput").value = currentAnalysis.originalScript;
        renderAnalysisResult(currentAnalysis);
        closeBookmarksModal();
        document.getElementById("resultSection").scrollIntoView({ behavior: "smooth" });
    }
}

function deleteSavedVerse(index) {
    const list = getSavedBookmarks();
    list.splice(index, 1);
    saveBookmarksArray(list);
    updateBookmarkCurrentButton();
    openBookmarksModal();
    showToast("संग्रह से हटाया गया।");
}
