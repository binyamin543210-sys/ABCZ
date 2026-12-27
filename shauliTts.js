/* =====================================================================
   shauliTts.js – חיבור קול "שאולי" (VoxCPM2 / Tailscale Funnel HTTPS)
   - ממשק תואם OpenAI Speech: POST /v1/audio/speech, GET /health
   - אבטחה: הטוקן נשלח אך ורק בכותרת Authorization לכתובת השרת הקבועה,
     לעולם לא נשמר ב-GitHub/Firebase ולעולם לא נכתב ללוגים.
   - המרת שעות ומספרים למילים בעברית טבעית + מגבלת 600 תווים UTF-8.
   - ניקוי מובטח של ObjectURL (URL.revokeObjectURL) בסיום/שגיאה/עצירה.
   - גיבוי אוטומטי ושקוף במקרה של 429 / 503 / ניתוק רשת.
   ===================================================================== */
(function () {
  "use strict";

  const DEFAULT_BASE_URL = "https://desktop-k05qst8.taild405f3.ts.net:8443";
  const LS_URL = "bnapp_shauli_base_url";
  const LS_TOKEN = "bnapp_shauli_token_local";
  const LS_PERSIST = "bnapp_shauli_token_persist";
  const LS_ENABLED = "bnapp_shauli_enabled";
  const MAX_INPUT_CHARS = 600;
  const MAX_UTF8_BYTES = 540; // מרווח בטוח מתחת למגבלת 600 בתים ב-UTF-8 של השרת (עברית = 2 בתים לאות)

  let memToken = "";
  let retryAfterUntil = 0;
  let offlineCooldownUntil = 0;
  let lastHealthyAt = 0;
  let lastHealthState = "unknown"; // "unknown" | "online" | "offline"
  let activeAudio = null;
  let activeObjectUrl = null;
  let activeAbortCtrl = null;
  let playSeq = 0;

  function normalizeBaseUrl(raw) {
    const clean = String(raw || "").trim().replace(/\/+$/, "");
    if (!clean) return DEFAULT_BASE_URL;
    if (!/^https?:\/\//i.test(clean)) return `https://${clean}`;
    return clean;
  }

  function getBaseUrl() {
    try {
      const saved = String(localStorage.getItem(LS_URL) || "").trim();
      if (saved) return normalizeBaseUrl(saved);
    } catch {}
    return DEFAULT_BASE_URL;
  }

  function setBaseUrl(rawUrl) {
    const raw = String(rawUrl || "").trim();
    offlineCooldownUntil = 0;
    lastHealthyAt = 0;
    lastHealthState = "unknown";
    try {
      if (!raw || normalizeBaseUrl(raw) === DEFAULT_BASE_URL) {
        localStorage.removeItem(LS_URL);
      } else {
        localStorage.setItem(LS_URL, normalizeBaseUrl(raw));
      }
    } catch {}
    return getBaseUrl();
  }

  const getSpeechUrl = () => `${getBaseUrl()}/v1/audio/speech`;
  const getHealthUrl = () => `${getBaseUrl()}/health`;

  function isPersistEnabled() {
    try {
      const v = localStorage.getItem(LS_PERSIST);
      return v === null ? true : v === "1";
    } catch {
      return false;
    }
  }

  // טעינה ראשונית מהמכשיר בכל מצב שבו שמירה מקומית מופעלת (כולל ברירת מחדל)
  try {
    if (isPersistEnabled()) {
      memToken = String(localStorage.getItem(LS_TOKEN) || "").trim();
    }
  } catch {}

  function getToken() {
    if (memToken) return memToken;
    try {
      if (isPersistEnabled()) {
        memToken = String(localStorage.getItem(LS_TOKEN) || "").trim();
      }
    } catch {}
    return memToken;
  }

  function hasToken() {
    return Boolean(getToken());
  }

  function setToken(rawToken, { persist = isPersistEnabled() } = {}) {
    const clean = String(rawToken || "").trim();
    memToken = clean;
    try {
      localStorage.setItem(LS_PERSIST, persist ? "1" : "0");
      if (persist && clean) {
        localStorage.setItem(LS_TOKEN, clean);
      } else {
        localStorage.removeItem(LS_TOKEN);
      }
    } catch {}
    if (clean) {
      setEnabled(true);
    }
  }

  function clearToken() {
    memToken = "";
    try {
      localStorage.removeItem(LS_TOKEN);
    } catch {}
  }

  function isEnabled() {
    try {
      const v = localStorage.getItem(LS_ENABLED);
      if (v === "0") return false;
      if (v === "1") return true;
      return hasToken();
    } catch {
      return hasToken();
    }
  }

  function setEnabled(flag) {
    try {
      localStorage.setItem(LS_ENABLED, flag ? "1" : "0");
    } catch {}
  }

  function isActive() {
    return isEnabled() && hasToken();
  }

  // ---------- המרת מספרים ושעות למילים בעברית (להקראה טבעית ב-VoxCPM2) ----------
  const UNITS_F = ["אפס", "אחת", "שתיים", "שלוש", "ארבע", "חמש", "שש", "שבע", "שמונה", "תשע"];
  const TEENS_F = [
    "עשר", "אחת עשרה", "שתים עשרה", "שלוש עשרה", "ארבע עשרה",
    "חמש עשרה", "שש עשרה", "שבע עשרה", "שמונה עשרה", "תשע עשרה"
  ];
  const TENS = ["", "עשר", "עשרים", "שלושים", "ארבעים", "חמישים", "שישים", "שבעים", "שמונים", "תשעים"];
  const HUNDREDS = ["", "מאה", "מאתיים", "שלוש מאות", "ארבע מאות", "חמש מאות", "שש מאות", "שבע מאות", "שמונה מאות", "תשע מאות"];

  function numberToHebrewWords(n) {
    const num = Math.floor(Number(n));
    if (!Number.isFinite(num) || num < 0) return String(n);
    if (num < 10) return UNITS_F[num];
    if (num < 20) return TEENS_F[num - 10];
    if (num < 100) {
      const t = Math.floor(num / 10);
      const u = num % 10;
      return u === 0 ? TENS[t] : `${TENS[t]} ו${UNITS_F[u]}`;
    }
    if (num < 1000) {
      const h = Math.floor(num / 100);
      const rem = num % 100;
      if (rem === 0) return HUNDREDS[h];
      const remWords = numberToHebrewWords(rem);
      return rem < 10 || rem === 10 || rem % 10 === 0
        ? `${HUNDREDS[h]} ו${remWords}`
        : `${HUNDREDS[h]} ${remWords}`;
    }
    return String(num);
  }

  function timeToHebrewWords(hh, mm) {
    const hNum = Number(hh);
    const mNum = Number(mm);
    if (Number.isNaN(hNum) || Number.isNaN(mNum) || hNum < 0 || hNum > 23 || mNum < 0 || mNum > 59) {
      return `${hh}:${mm}`;
    }
    const h12 = hNum === 0 ? 12 : (hNum > 12 ? hNum - 12 : hNum);
    const hWord = hNum === 0 ? "חצות" : numberToHebrewWords(h12);
    const period =
      hNum === 0 ? ""
      : hNum < 6 ? " לפנות בוקר"
      : hNum < 12 ? " בבוקר"
      : hNum < 17 ? " בצהריים"
      : hNum < 21 ? " בערב"
      : " בלילה";

    if (mNum === 0) return `${hWord}${period}`;
    if (mNum === 15) return `${hWord} ורבע${period}`;
    if (mNum === 30) return `${hWord} וחצי${period}`;
    if (mNum === 45) {
      const nextH = (hNum + 1) % 24;
      const next12 = nextH === 0 ? 12 : (nextH > 12 ? nextH - 12 : nextH);
      const nextWord = nextH === 0 ? "חצות" : numberToHebrewWords(next12);
      return `רבע ל${nextWord}${period}`;
    }
    const mWord = mNum === 1 ? "דקה" : numberToHebrewWords(mNum);
    return `${hWord} ו${mWord} דקות${period}`;
  }

  function utf8ByteLength(str) {
    try {
      if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str).length;
    } catch {}
    return encodeURIComponent(String(str || "")).replace(/%[A-F\d]{2}/gi, "U").length;
  }

  function trimToUtf8Bytes(txt, maxBytes) {
    let s = String(txt || "").trim();
    if (utf8ByteLength(s) <= maxBytes && s.length <= MAX_INPUT_CHARS) return s;
    let hi = Math.min(s.length, MAX_INPUT_CHARS - 1);
    while (hi > 40 && utf8ByteLength(s.slice(0, hi)) > maxBytes) {
      hi -= 16;
    }
    while (hi > 0 && utf8ByteLength(s.slice(0, hi)) > maxBytes) {
      hi--;
    }
    const sliced = s.slice(0, hi);
    const lastCut = Math.max(sliced.lastIndexOf("."), sliced.lastIndexOf("?"), sliced.lastIndexOf("!"), sliced.lastIndexOf(","), sliced.lastIndexOf(" "));
    return (lastCut > Math.floor(hi * 0.45) ? sliced.slice(0, lastCut + 1) : sliced).trim();
  }

  function prepareShauliText(raw) {
    let txt = String(raw || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, " ")
      .replace(/[*_`#<>~•|]/g, " ")
      // שעות בפורמט HH:MM
      .replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_, hh, mm) => timeToHebrewWords(hh, mm))
      // תאריכי ISO YYYY-MM-DD
      .replace(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (_, _y, m, d) => `${numberToHebrewWords(Number(d))} ב${numberToHebrewWords(Number(m))}`)
      // סכומים בשקלים ₪120 או 120₪
      .replace(/₪\s*(\d{1,3})(?:\.\d+)?/g, (_, n) => `${numberToHebrewWords(Number(n))} שקלים`)
      .replace(/(\d{1,3})(?:\.\d+)?\s*₪/g, (_, n) => `${numberToHebrewWords(Number(n))} שקלים`)
      // מספרים שלמים 0-999
      .replace(/\b(\d{1,3})\b/g, (_, n) => numberToHebrewWords(Number(n)))
      .replace(/\s+/g, " ")
      .trim();

    return trimToUtf8Bytes(txt, MAX_UTF8_BYTES);
  }

  // פיצול תשובות ארוכות למשפטים קצרים ובטוחים ב-UTF-8 כדי ששאולי לא ייכשל ב-400 ולא יחתוך סוף תשובה
  function splitChunks(rawText, maxChunkBytes = 460) {
    const base = String(rawText || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!base) return [];

    // מכינים תחילה ללא חיתוך כדי למדוד בתים אמיתיים אחרי המרת מספרים ושעות למילים
    const expanded = base
      .replace(/[*_`#<>~•|]/g, " ")
      .replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_, hh, mm) => timeToHebrewWords(hh, mm))
      .replace(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (_, _y, m, d) => `${numberToHebrewWords(Number(d))} ב${numberToHebrewWords(Number(m))}`)
      .replace(/₪\s*(\d{1,3})(?:\.\d+)?/g, (_, n) => `${numberToHebrewWords(Number(n))} שקלים`)
      .replace(/(\d{1,3})(?:\.\d+)?\s*₪/g, (_, n) => `${numberToHebrewWords(Number(n))} שקלים`)
      .replace(/\b(\d{1,3})\b/g, (_, n) => numberToHebrewWords(Number(n)))
      .replace(/\s+/g, " ")
      .trim();

    if (!expanded) return [];
    if (utf8ByteLength(expanded) <= maxChunkBytes) return [expanded];

    const out = [];
    let rest = expanded;
    while (rest) {
      if (utf8ByteLength(rest) <= maxChunkBytes) {
        out.push(rest);
        break;
      }
      // מוצאים נקודת חיתוך טבעית (סוף משפט / פסיק / רווח) בתוך תקרת הבתים
      let maxChars = Math.min(rest.length, Math.floor(maxChunkBytes / 2));
      while (maxChars < rest.length && utf8ByteLength(rest.slice(0, maxChars + 1)) <= maxChunkBytes) {
        maxChars++;
      }
      let cut = -1;
      for (const sep of [". ", "? ", "! ", "؟ ", "، ", ", ", " – ", " - ", ": ", " "]) {
        const idx = rest.lastIndexOf(sep, maxChars);
        if (idx >= Math.floor(maxChars * 0.35)) {
          cut = idx + sep.length;
          break;
        }
      }
      if (cut <= 0) cut = Math.max(1, maxChars);
      const piece = rest.slice(0, cut).trim();
      if (piece) out.push(piece);
      rest = rest.slice(cut).trim();
    }
    return out.filter(Boolean);
  }

  function friendlyHttpError(status, code, msg) {
    if (status === 400) return `שגיאה 400: טקסט או פורמט לא תקינים${code ? ` (${code})` : ""}`;
    if (status === 401) return "שגיאה 401: טוקן הגישה של שאולי שגוי או חסר";
    if (status === 403) return "שגיאה 403: מקור הבקשה (Origin) לא מורשה בשרת שאולי";
    if (status === 429) return "שגיאה 429: חריגה ממכסת 30 בקשות בדקה – נסה שוב בעוד כמה שניות";
    if (status === 503) return "שגיאה 503: שרת שאולי אינו זמין כרגע (מופעל קול גיבוי)";
    return msg || code || `שגיאת שרת (HTTP ${status})`;
  }

  async function checkHealth(timeoutMs = 3500) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    const healthUrl = getHealthUrl();
    try {
      const res = await fetch(healthUrl, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!res.ok) {
        lastHealthState = "offline";
        return { ok: false, status: res.status, url: getBaseUrl(), message: `שרת שאולי החזיר HTTP ${res.status}` };
      }
      lastHealthyAt = Date.now();
      offlineCooldownUntil = 0;
      lastHealthState = "online";
      return { ok: true, status: res.status, url: getBaseUrl(), message: "שרת שאולי זמין ומחובר ✅" };
    } catch (e) {
      lastHealthState = "offline";
      const isTimeout = e && e.name === "AbortError";
      return {
        ok: false,
        status: 0,
        url: getBaseUrl(),
        message: isTimeout
          ? `שרת שאולי (${getBaseUrl()}) לא הגיב תוך ${(timeoutMs / 1000).toFixed(1)} שנ׳ – בדוק שהמחשב דולק ו-Tailscale Funnel פועל`
          : `שרת שאולי (${getBaseUrl()}) כבוי או לא נגיש כרגע – הפעל את שרת שאולי במחשב`
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function fetchAudioBlob(rawText, { signal = null, timeoutMs = 15000, format = "mp3", skipFastProbe = false } = {}) {
    const token = getToken();
    if (!token) {
      const err = new Error("missing_token");
      err.code = "missing_token";
      err.userMessage = "חסר טוקן גישה לשאולי – הזן אותו בהגדרות";
      throw err;
    }

    // Circuit-breaker: אם השרת נמצא כבוי ב-25 השניות האחרונות – לא תוקעים את ג'יחרי בהמתנה לשרת כבוי!
    if (!skipFastProbe && offlineCooldownUntil && Date.now() < offlineCooldownUntil) {
      const err = new Error("server_offline_cooldown");
      err.code = "server_offline";
      err.userMessage = `שרת שאולי (${getBaseUrl()}) כבוי כרגע – מופעל קול גברי חלופי`;
      throw err;
    }

    if (retryAfterUntil && Date.now() < retryAfterUntil) {
      const waitSec = Math.ceil((retryAfterUntil - Date.now()) / 1000);
      const err = new Error("rate_limited");
      err.status = 429;
      err.userMessage = `ממתין ${waitSec} שניות עקב מגבלת קצב (429)`;
      throw err;
    }

    // בדיקת זמינות מהירה (2.6 שנ׳) אם השרת לא אומת ב-90 השניות האחרונות – מונע תקיעה של 30-45 שניות כשהמחשב של שאולי כבוי
    if (!skipFastProbe && (!lastHealthyAt || Date.now() - lastHealthyAt > 90000)) {
      const h = await checkHealth(2600);
      if (!h.ok) {
        offlineCooldownUntil = Date.now() + 25000;
        const err = new Error("server_offline");
        err.code = "server_offline";
        err.userMessage = h.message;
        throw err;
      }
    }

    const input = prepareShauliText(rawText);
    if (!input) {
      const err = new Error("empty_input");
      err.code = "empty_input";
      throw err;
    }

    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const onExtAbort = () => { try { ctrl?.abort(); } catch {} };
    if (signal) {
      if (signal.aborted) {
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      }
      signal.addEventListener("abort", onExtAbort, { once: true });
    }
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;

    try {
      const response = await fetch(getSpeechUrl(), {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          input,
          voice: "shauli",
          response_format: format === "wav" ? "wav" : "mp3"
        }),
        signal: ctrl ? ctrl.signal : undefined
      });

      if (!response.ok) {
        if (response.status === 429) {
          const ra = Number(response.headers.get("Retry-After") || 10);
          retryAfterUntil = Date.now() + (Number.isFinite(ra) && ra > 0 ? ra : 10) * 1000;
        } else if (response.status >= 502) {
          lastHealthState = "offline";
          offlineCooldownUntil = Date.now() + 25000;
        }
        const data = await response.json().catch(() => null);
        const code = data?.error?.code || "";
        const msg = data?.error?.message || "";
        const err = new Error(code || `HTTP ${response.status}`);
        err.status = response.status;
        err.code = code;
        err.userMessage = friendlyHttpError(response.status, code, msg);
        throw err;
      }

      const rawBlob = await response.blob();
      const mime = String(rawBlob?.type || "").toLowerCase();
      const looksTextErr = mime.includes("json") || mime.includes("html") || mime.startsWith("text/");
      if (!rawBlob || rawBlob.size < 120 || looksTextErr) {
        const err = new Error("invalid_audio");
        err.code = "invalid_audio";
        err.userMessage = "התקבל קובץ שמע לא תקין משרת שאולי";
        throw err;
      }
      lastHealthyAt = Date.now();
      lastHealthState = "online";
      offlineCooldownUntil = 0;
      if (mime.startsWith("audio/")) return rawBlob;
      return new Blob([rawBlob], { type: format === "wav" ? "audio/wav" : "audio/mpeg" });
    } catch (e) {
      if (e && e.name !== "AbortError" && !e.status) {
        lastHealthState = "offline";
        offlineCooldownUntil = Date.now() + 25000;
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onExtAbort);
    }
  }

  function cleanupActivePlayback() {
    if (activeAbortCtrl) {
      try { activeAbortCtrl.abort(); } catch {}
      activeAbortCtrl = null;
    }
    if (activeAudio) {
      try {
        activeAudio.onended = null;
        activeAudio.onerror = null;
        activeAudio.pause();
        activeAudio.removeAttribute("src");
        activeAudio.load();
      } catch {}
      activeAudio = null;
    }
    if (activeObjectUrl) {
      try { URL.revokeObjectURL(activeObjectUrl); } catch {}
      activeObjectUrl = null;
    }
  }

  function stop() {
    playSeq++;
    cleanupActivePlayback();
  }

  async function speak(rawText, { onEnded = null, onError = null, timeoutMs = 45000 } = {}) {
    stop();
    const mySeq = playSeq;
    const chunks = splitChunks(rawText);
    if (!chunks.length) {
      if (typeof onEnded === "function") { try { onEnded(); } catch {} }
      return true;
    }
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    activeAbortCtrl = ctrl;

    try {
      let nextPromise = fetchAudioBlob(chunks[0], { signal: ctrl ? ctrl.signal : null, timeoutMs });
      for (let i = 0; i < chunks.length; i++) {
        const blob = await nextPromise;
        if (mySeq !== playSeq) return false;
        nextPromise = (i + 1 < chunks.length)
          ? fetchAudioBlob(chunks[i + 1], { signal: ctrl ? ctrl.signal : null, timeoutMs })
          : null;

        const url = URL.createObjectURL(blob);
        activeObjectUrl = url;
        const audio = new Audio();
        audio.setAttribute("playsinline", "true");
        audio.setAttribute("webkit-playsinline", "true");
        audio.volume = 1.0;
        activeAudio = audio;

        const okChunk = await new Promise((resolve) => {
          let settled = false;
          const finishChunk = (ok, errObj = null) => {
            if (settled) return;
            settled = true;
            if (activeObjectUrl === url) {
              try { URL.revokeObjectURL(url); } catch {}
              activeObjectUrl = null;
            } else {
              try { URL.revokeObjectURL(url); } catch {}
            }
            if (activeAudio === audio) activeAudio = null;
            if (!ok && errObj && i === 0) {
              if (typeof onError === "function") { try { onError(errObj); } catch {} }
            }
            resolve(ok);
          };
          audio.onended = () => finishChunk(true);
          audio.onerror = () => finishChunk(false, new Error("audio_playback_failed"));
          audio.src = url;
          const p = audio.play();
          if (p && typeof p.catch === "function") {
            p.catch((e) => finishChunk(false, e));
          }
        });

        if (!okChunk || mySeq !== playSeq) {
          if (nextPromise) nextPromise.catch(() => {});
          return false;
        }
      }
      activeAbortCtrl = null;
      if (typeof onEnded === "function") { try { onEnded(); } catch {} }
      return true;
    } catch (e) {
      if (mySeq === playSeq) {
        cleanupActivePlayback();
        if (typeof onError === "function") { try { onError(e); } catch {} }
      }
      return false;
    }
  }

  window.ShauliTts = {
    DEFAULT_BASE_URL,
    get BASE_URL() { return getBaseUrl(); },
    get SPEECH_URL() { return getSpeechUrl(); },
    get HEALTH_URL() { return getHealthUrl(); },
    getBaseUrl,
    setBaseUrl,
    getLastHealthState: () => lastHealthState,
    resetCooldown: () => { offlineCooldownUntil = 0; },
    isActive,
    isEnabled,
    setEnabled,
    hasToken,
    getToken,
    setToken,
    clearToken,
    isPersistEnabled,
    prepareShauliText,
    splitChunks,
    numberToHebrewWords,
    timeToHebrewWords,
    checkHealth,
    fetchAudioBlob,
    speak,
    stop
  };
})();
