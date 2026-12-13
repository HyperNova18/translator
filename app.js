(function () {
  "use strict";

  // ---------- Helpers ----------
  const $ = (id) => document.getElementById(id);
  const els = {
    from: $("fromLang"), to: $("toLang"), input: $("input"), output: $("output"),
    detected: $("detected"), mic: $("mic"), micStatus: $("micStatus"), clear: $("clear"),
    count: $("count"), swap: $("swap"), quick: $("quick"), speak: $("speak"), copy: $("copy"),
    status: $("status"), go: $("go"), history: $("historyList"), historyEmpty: $("historyEmpty"),
    clearHistory: $("clearHistory"), toast: $("toast"), offline: $("offline"),
    smaller: $("smaller"), bigger: $("bigger"), theme: $("theme")
  };

  const LANGS = window.LANGUAGES;
  const byCode = new Map(LANGS.map((l) => [l[0], l]));

  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem("translator:" + key); return v === null ? fallback : JSON.parse(v); }
      catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem("translator:" + key, JSON.stringify(value)); } catch (e) { /* private mode */ }
    }
  };

  // Turn any language tag ("pt-BR", "zh-Hant", "iw", "tl") into one of our codes.
  function normalizeCode(code) {
    if (!code) return null;
    const c = String(code).trim();
    if (byCode.has(c)) return c;
    const lower = c.toLowerCase();
    const aliases = {
      iw: "he", tl: "fil", jv: "jw", nb: "no", nn: "no", zh: "zh-CN", "zh-cn": "zh-CN",
      "zh-sg": "zh-CN", "zh-hans": "zh-CN", "zh-tw": "zh-TW", "zh-hk": "zh-TW", "zh-hant": "zh-TW",
      "zh-mo": "zh-TW"
    };
    if (aliases[lower]) return aliases[lower];
    const base = lower.split(/[-_]/)[0];
    if (aliases[base]) return aliases[base];
    return byCode.has(base) ? base : null;
  }

  const langName = (code) => { const l = byCode.get(code); return l ? l[1] : code; };
  const langLabel = (code) => { const l = byCode.get(code); return l ? `${l[3]} ${l[1]}` : code; };
  const isRTL = (code) => window.RTL_LANGS.includes(code);
  const speechLocale = (code) => window.SPEECH_LOCALES[code] || code;

  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => els.toast.classList.remove("show"), 2000);
  }

  // ---------- State ----------
  const deviceLang = normalizeCode(navigator.language) || "en";
  const state = {
    from: store.get("from", "auto"),
    to: store.get("to", deviceLang === "en" ? "es" : "en"),
    detected: null,
    result: "",
    resultLang: null,
    history: store.get("history", []),
    recentTargets: store.get("recentTargets", [])
  };
  if (state.from !== "auto" && !byCode.has(state.from)) state.from = "auto";
  if (!byCode.has(state.to)) state.to = "en";

  // ---------- Language pickers ----------
  function fillSelect(select, withAuto) {
    const frag = document.createDocumentFragment();
    if (withAuto) {
      const o = document.createElement("option");
      o.value = "auto";
      o.textContent = "🔍 Find it for me (auto)";
      frag.appendChild(o);
    }
    LANGS.forEach(([code, name, native, flag]) => {
      const o = document.createElement("option");
      o.value = code;
      o.textContent = name === native ? `${flag} ${name}` : `${flag} ${name} — ${native}`;
      frag.appendChild(o);
    });
    select.appendChild(frag);
  }
  fillSelect(els.from, true);
  fillSelect(els.to, false);
  els.from.value = state.from;
  els.to.value = state.to;

  function renderQuick() {
    const picks = [];
    const add = (c) => { if (c && byCode.has(c) && !picks.includes(c)) picks.push(c); };
    add(state.to);
    state.recentTargets.forEach(add);
    [deviceLang, "en", "es", "fr", "hi", "zh-CN", "ar", "de", "ja"].forEach(add);
    els.quick.innerHTML = "";
    picks.slice(0, 6).forEach((code) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip" + (code === state.to ? " active" : "");
      b.textContent = langLabel(code);
      b.setAttribute("aria-pressed", code === state.to ? "true" : "false");
      b.addEventListener("click", () => setTarget(code));
      els.quick.appendChild(b);
    });
  }

  function setTarget(code) {
    state.to = code;
    els.to.value = code;
    store.set("to", code);
    state.recentTargets = [code, ...state.recentTargets.filter((c) => c !== code)].slice(0, 5);
    store.set("recentTargets", state.recentTargets);
    renderQuick();
    translateNow();
  }

  function setSource(code) {
    state.from = code;
    els.from.value = code;
    store.set("from", code);
    if (code !== "auto") showDetected(null);
    updateInputDir();
  }

  // ---------- Translation services ----------
  // Split long text into pieces small enough for a GET request.
  function chunkText(text, max) {
    if (text.length <= max) return [text];
    const parts = [];
    let rest = text;
    while (rest.length > max) {
      let cut = -1;
      const slice = rest.slice(0, max);
      for (const sep of ["\n", ". ", "! ", "? ", "。", "！", "？", "; ", ", ", " "]) {
        const i = slice.lastIndexOf(sep);
        if (i > max * 0.4) { cut = i + sep.length; break; }
      }
      if (cut <= 0) cut = max;
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest) parts.push(rest);
    return parts;
  }

  async function fetchJSON(url, signal, timeoutMs) {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (signal) signal.addEventListener("abort", onAbort);
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || 12000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    }
  }

  // Service 1: Google Translate (free web endpoint, auto-detects language)
  async function googleTranslate(text, from, to, signal) {
    let out = "";
    let detected = null;
    for (const piece of chunkText(text, 1400)) {
      const url = "https://translate.googleapis.com/translate_a/single?client=gtx&dt=t" +
        "&sl=" + encodeURIComponent(from) + "&tl=" + encodeURIComponent(to) +
        "&q=" + encodeURIComponent(piece);
      const data = await fetchJSON(url, signal);
      if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error("Unexpected reply");
      out += data[0].map((s) => (s && s[0]) || "").join("");
      if (!detected && typeof data[2] === "string") detected = data[2];
    }
    if (!out.trim()) throw new Error("Empty translation");
    return { text: out, detected: normalizeCode(detected) };
  }

  // Service 2: MyMemory (backup)
  async function myMemoryTranslate(text, from, to, signal) {
    const memCode = (c) => (c === "jw" ? "jv" : c === "fil" ? "tl" : c);
    let src = from;
    if (src === "auto") src = guessScriptLanguage(text) || state.detected || deviceLang;
    if (src === to) return { text: text, detected: src };
    let out = "";
    for (const piece of chunkText(text, 480)) {
      const url = "https://api.mymemory.translated.net/get?q=" + encodeURIComponent(piece) +
        "&langpair=" + encodeURIComponent(memCode(src) + "|" + memCode(to));
      const data = await fetchJSON(url, signal);
      if (!data || !data.responseData || Number(data.responseStatus) !== 200) {
        throw new Error((data && data.responseDetails) || "Backup service failed");
      }
      out += data.responseData.translatedText;
      if (/[\s.,!?;:]$/.test(piece) && !/\s$/.test(out)) out += " ";
    }
    return { text: out.trim(), detected: from === "auto" ? normalizeCode(src) : null };
  }

  // Rough guess from the writing system, used only by the backup service.
  function guessScriptLanguage(text) {
    const tests = [
      [/[぀-ヿ]/, "ja"], [/[가-힯]/, "ko"], [/[一-鿿]/, "zh-CN"],
      [/[؀-ۿ]/, "ar"], [/[֐-׿]/, "he"], [/[ऀ-ॿ]/, "hi"],
      [/[ঀ-৿]/, "bn"], [/[਀-੿]/, "pa"], [/[઀-૿]/, "gu"],
      [/[஀-௿]/, "ta"], [/[ఀ-౿]/, "te"], [/[ಀ-೿]/, "kn"],
      [/[ഀ-ൿ]/, "ml"], [/[฀-๿]/, "th"], [/[Ͱ-Ͽ]/, "el"],
      [/[Ѐ-ӿ]/, "ru"], [/[Ⴀ-ჿ]/, "ka"], [/[԰-֏]/, "hy"]
    ];
    for (const [re, code] of tests) if (re.test(text)) return code;
    return null;
  }

  async function translateText(text, from, to, signal) {
    try {
      return await googleTranslate(text, from, to, signal);
    } catch (err) {
      if (signal && signal.aborted) throw err;
      console.warn("Main service failed, trying backup:", err);
      return await myMemoryTranslate(text, from, to, signal);
    }
  }

  // ---------- Translate flow ----------
  let currentJob = null;
  let debounceTimer = null;

  function scheduleTranslate() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(translateNow, 650);
  }

  async function translateNow() {
    clearTimeout(debounceTimer);
    const text = els.input.value.trim();
    if (currentJob) currentJob.abort();

    if (!text) {
      currentJob = null;
      showResult("");
      showDetected(null);
      els.status.textContent = "";
      return;
    }
    if (!navigator.onLine) {
      showError("📡 No internet right now. Connect and try again.");
      return;
    }

    const job = new AbortController();
    currentJob = job;
    els.output.classList.add("loading");
    els.status.textContent = "Translating… ⏳";

    try {
      const res = await translateText(text, state.from, state.to, job.signal);
      if (job !== currentJob) return; // a newer request replaced this one
      if (state.from === "auto") showDetected(res.detected);
      showResult(res.text, state.to);
      els.status.textContent = "";
      if (state.from === "auto" && res.detected === state.to) {
        els.status.textContent = `This already looks like ${langName(state.to)}. Pick another “To” language above. 👆`;
        return;
      }
      saveHistory(text, res.text, state.from === "auto" ? res.detected : state.from, state.to);
    } catch (err) {
      if (job !== currentJob) return;
      console.error(err);
      showError("😕 Sorry, we couldn't translate that right now. Check your internet and tap Translate to try again.");
    } finally {
      if (job === currentJob) {
        els.output.classList.remove("loading");
        currentJob = null;
      }
    }
  }

  function showResult(text, lang) {
    state.result = text;
    state.resultLang = text ? lang : null;
    els.output.classList.remove("error", "loading");
    els.output.innerHTML = "";
    if (!text) {
      const p = document.createElement("span");
      p.className = "placeholder";
      p.textContent = "Your translation shows up here ✨";
      els.output.appendChild(p);
      els.output.removeAttribute("dir");
      els.output.removeAttribute("lang");
    } else {
      els.output.textContent = text;
      els.output.setAttribute("lang", lang);
      els.output.setAttribute("dir", isRTL(lang) ? "rtl" : "ltr");
    }
    els.speak.disabled = !text;
    els.copy.disabled = !text;
  }

  function showError(msg) {
    state.result = "";
    els.output.classList.remove("loading");
    els.output.classList.add("error");
    els.output.textContent = msg;
    els.output.removeAttribute("dir");
    els.speak.disabled = true;
    els.copy.disabled = true;
    els.status.textContent = "";
  }

  function showDetected(code) {
    state.detected = code || null;
    if (code && state.from === "auto") {
      els.detected.textContent = `We think this is ${langLabel(code)}`;
      els.detected.hidden = false;
    } else {
      els.detected.hidden = true;
    }
    updateInputDir();
  }

  function updateInputDir() {
    const code = state.from === "auto" ? state.detected : state.from;
    els.input.setAttribute("dir", code && isRTL(code) ? "rtl" : "auto");
  }

  // ---------- History ----------
  function saveHistory(src, dst, from, to) {
    const item = { src, dst, from: from || "auto", to, t: Date.now() };
    const h = state.history.filter((x) => !(x.src === src && x.to === to));
    h.unshift(item);
    state.history = h.slice(0, 8);
    store.set("history", state.history);
    renderHistory();
  }

  function renderHistory() {
    els.history.innerHTML = "";
    state.history.forEach((item) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      const langs = document.createElement("span");
      langs.className = "langs";
      langs.textContent = `${item.from === "auto" ? "🔍" : langLabel(item.from)} → ${langLabel(item.to)}`;
      const s = document.createElement("span");
      s.className = "src"; s.textContent = item.src;
      const d = document.createElement("span");
      d.className = "dst"; d.textContent = item.dst;
      b.append(langs, s, d);
      b.addEventListener("click", () => {
        els.input.value = item.src;
        updateCount();
        if (byCode.has(item.to)) { state.to = item.to; els.to.value = item.to; store.set("to", item.to); renderQuick(); }
        translateNow();
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
      li.appendChild(b);
      els.history.appendChild(li);
    });
    const empty = state.history.length === 0;
    els.historyEmpty.hidden = !empty;
    els.clearHistory.hidden = empty;
  }

  els.clearHistory.addEventListener("click", () => {
    state.history = [];
    store.set("history", []);
    renderHistory();
  });

  // ---------- Input ----------
  function updateCount() {
    const n = els.input.value.length;
    els.count.textContent = `${n} / 5000`;
    els.clear.hidden = n === 0;
  }

  els.input.addEventListener("input", () => { updateCount(); scheduleTranslate(); });
  els.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); translateNow(); }
  });
  els.go.addEventListener("click", translateNow);
  els.clear.addEventListener("click", () => {
    els.input.value = "";
    updateCount();
    translateNow();
    els.input.focus();
  });

  els.from.addEventListener("change", () => { setSource(els.from.value); translateNow(); });
  els.to.addEventListener("change", () => setTarget(els.to.value));

  els.swap.addEventListener("click", () => {
    const newTo = state.from === "auto" ? (state.detected || deviceLang) : state.from;
    const newFrom = state.to;
    const resultText = state.result;
    if (newTo === newFrom) { toast("Both sides are the same language"); return; }
    setSource(newFrom);
    state.to = newTo; els.to.value = newTo; store.set("to", newTo);
    renderQuick();
    if (resultText) els.input.value = resultText;
    updateCount();
    translateNow();
  });

  // ---------- Voice input ----------
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognizer = null;
  let listening = false;

  function stopListening() {
    if (recognizer) { try { recognizer.stop(); } catch (e) { /* already stopped */ } }
  }

  els.mic.addEventListener("click", () => {
    if (!Recognition) {
      els.micStatus.textContent = "🎤 Talking isn't supported in this browser. Try Chrome, Edge or Safari — or just type.";
      return;
    }
    if (listening) { stopListening(); return; }

    const lang = state.from !== "auto" ? state.from : (state.detected || deviceLang);
    recognizer = new Recognition();
    recognizer.lang = speechLocale(lang);
    recognizer.interimResults = true;
    recognizer.continuous = false;
    const before = els.input.value ? els.input.value.replace(/\s*$/, " ") : "";
    let heard = false;

    recognizer.onstart = () => {
      listening = true;
      els.mic.classList.add("listening");
      els.mic.querySelector(".btn-text").textContent = "Stop";
      els.micStatus.textContent = `👂 Listening in ${langName(lang)}… Wrong language? Choose it in “From”.`;
    };
    recognizer.onresult = (e) => {
      let text = "";
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      heard = true;
      els.input.value = (before + text).slice(0, 5000);
      updateCount();
    };
    recognizer.onerror = (e) => {
      const msgs = {
        "not-allowed": "🎤 Please allow the microphone (check the icon in the address bar).",
        "service-not-allowed": "🎤 Please allow the microphone (check the icon in the address bar).",
        "no-speech": "🤫 We didn't hear anything. Tap 🎤 and try again.",
        "audio-capture": "🎤 No microphone found.",
        "network": "📡 Voice needs the internet. Check your connection.",
        "language-not-supported": `🎤 Talking in ${langName(lang)} isn't supported here. Please type instead.`
      };
      if (e.error !== "aborted") els.micStatus.textContent = msgs[e.error] || "🎤 Something went wrong. Try again.";
    };
    recognizer.onend = () => {
      listening = false;
      els.mic.classList.remove("listening");
      els.mic.querySelector(".btn-text").textContent = "Talk";
      if (heard) { els.micStatus.textContent = ""; translateNow(); }
      else if (els.micStatus.textContent.startsWith("👂")) els.micStatus.textContent = "";
    };

    try { recognizer.start(); }
    catch (e) { els.micStatus.textContent = "🎤 Couldn't start the microphone. Try again."; }
  });

  // ---------- Read aloud ----------
  let audio = null;
  let speaking = false;

  function setSpeaking(on) {
    speaking = on;
    els.speak.querySelector(".btn-text").textContent = on ? "Stop" : "Listen";
  }

  function stopSpeaking() {
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (audio) { audio.pause(); audio = null; }
    setSpeaking(false);
  }

  function findVoice(lang) {
    if (!window.speechSynthesis) return null;
    const voices = speechSynthesis.getVoices();
    const want = speechLocale(lang).toLowerCase();
    const base = lang.split("-")[0].toLowerCase();
    return voices.find((v) => v.lang.toLowerCase().replace("_", "-") === want) ||
      voices.find((v) => v.lang.toLowerCase().split(/[-_]/)[0] === (base === "fil" ? "fil" : base)) ||
      (base === "fil" && voices.find((v) => v.lang.toLowerCase().startsWith("tl"))) || null;
  }

  // Online voice for languages the device has no voice for.
  function playOnline(text, lang) {
    const pieces = chunkText(text, 190);
    let i = 0;
    const next = () => {
      if (!speaking || i >= pieces.length) { setSpeaking(false); return; }
      audio = new Audio("https://translate.googleapis.com/translate_tts?client=gtx&ie=UTF-8&tl=" +
        encodeURIComponent(lang) + "&q=" + encodeURIComponent(pieces[i++]));
      audio.onended = next;
      audio.onerror = () => { setSpeaking(false); toast(`No voice for ${langName(lang)} yet 😕`); };
      audio.play().catch(() => { setSpeaking(false); toast("Couldn't play sound"); });
    };
    next();
  }

  els.speak.addEventListener("click", () => {
    if (speaking) { stopSpeaking(); return; }
    const text = state.result;
    const lang = state.resultLang;
    if (!text || !lang) return;
    setSpeaking(true);
    const voice = findVoice(lang);
    if (voice) {
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = 0.9;
      u.onend = () => setSpeaking(false);
      u.onerror = () => { setSpeaking(false); };
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
    } else {
      playOnline(text, lang);
    }
  });
  if (window.speechSynthesis) {
    speechSynthesis.getVoices(); // start loading voices early
    speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices();
  }

  // ---------- Copy ----------
  els.copy.addEventListener("click", async () => {
    const text = state.result;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (e2) { toast("Couldn't copy 😕"); ta.remove(); return; }
      ta.remove();
    }
    toast("Copied! ✅");
  });

  // ---------- Display settings ----------
  let scale = store.get("scale", 1);
  function applyScale() {
    scale = Math.min(1.6, Math.max(0.8, Math.round(scale * 10) / 10));
    document.documentElement.style.setProperty("--scale", scale);
    store.set("scale", scale);
  }
  els.bigger.addEventListener("click", () => { scale += 0.1; applyScale(); });
  els.smaller.addEventListener("click", () => { scale -= 0.1; applyScale(); });
  applyScale();

  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  let theme = store.get("theme", prefersDark ? "dark" : "light");
  function applyTheme() {
    document.documentElement.setAttribute("data-theme", theme);
    els.theme.textContent = theme === "dark" ? "☀️" : "🌙";
    store.set("theme", theme);
  }
  els.theme.addEventListener("click", () => { theme = theme === "dark" ? "light" : "dark"; applyTheme(); });
  applyTheme();

  // ---------- Online / offline ----------
  function updateOnline() { els.offline.hidden = navigator.onLine; }
  window.addEventListener("online", updateOnline);
  window.addEventListener("offline", updateOnline);
  updateOnline();

  // ---------- Start ----------
  renderQuick();
  renderHistory();
  updateCount();
  updateInputDir();
})();
