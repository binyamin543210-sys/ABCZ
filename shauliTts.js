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

  const BASE_URL = "https://desktop-k05qst8.taild405f3.ts.net:8443";
  const SPEECH_URL = `${BASE_URL}/v1/audio/speech`;
  const HEALTH_URL = `${BASE_URL}/health`;

  const LS_TOKEN = "bnapp_shauli_token_local";
  const LS_PERSIST = "bnapp_shauli_token_persist";
  const LS_ENABLED = "bnapp_shauli_enabled";
  const MAX_INPUT_CHARS = 600;

  let memToken = "";
  let retryAfterUntil = 0;
  let activeAudio = null;
  let activeObjectUrl = null;
  let activeAbortCtrl = null;
  let playSeq = 0;

  // טעינה ראשונית מהמכשיר רק אם המשתמש בחר לשמור מקומית
  try {
    if (localStorage.getItem(LS_PERSIST) === "1") {
      memToken = String(localStorage.getItem(LS_TOKEN) || "").trim();
    }
  } catch {}

  function isPersistEnabled() {
    try {
      const v = localStorage.getItem(LS_PERSIST);
      return v === null ? true : v === "1";
    } catch {
      return false;
    }
  }

  function getToken() {
    if (memToken) return memToken;
    try {
      if (localStorage.getItem(LS_PERSIST) === "1") {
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

    if (txt.length > MAX_INPUT_CHARS) {
      const sliced = txt.slice(0, MAX_INPUT_CHARS - 1);
      const lastCut = Math.max(sliced.lastIndexOf("."), sliced.lastIndexOf(","), sliced.lastIndexOf(" "));
      txt = (lastCut > 200 ? sliced.slice(0, lastCut) : sliced).trim();
    }
    return txt;
  }

  function friendlyHttpError(status, code, msg) {
    if (status === 400) return `שגיאה 400: טקסט או פורמט לא תקינים${code ? ` (${code})` : ""}`;
    if (status === 401) return "שגיאה 401: טוקן הגישה של שאולי שגוי או חסר";
    if (status === 403) return "שגיאה 403: מקור הבקשה (Origin) לא מורשה בשרת שאולי";
    if (status === 429) return "שגיאה 429: חריגה ממכסת 30 בקשות בדקה – נסה שוב בעוד כמה שניות";
    if (status === 503) return "שגיאה 503: שרת שאולי אינו זמין כרגע (מופעל קול גיבוי)";
    return msg || code || `שגיאת שרת (HTTP ${status})`;
  }

  async function checkHealth() {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
    try {
      const res = await fetch(HEALTH_URL, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!res.ok) {
        return { ok: false, status: res.status, message: `השרת החזיר HTTP ${res.status}` };
      }
      return { ok: true, status: res.status, message: "שרת שאולי זמין ומחובר ✅" };
    } catch (e) {
      const isTimeout = e && e.name === "AbortError";
      return {
        ok: false,
        status: 0,
        message: isTimeout ? "תם הזמן הקצוב לבדיקת /health" : "לא ניתן להגיע לשרת שאולי (בדוק אינטרנט/CORS)"
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function fetchAudioBlob(rawText, { signal = null, timeoutMs = 45000, format = "mp3" } = {}) {
    const token = getToken();
    if (!token) {
      const err = new Error("missing_token");
      err.code = "missing_token";
      err.userMessage = "חסר טוקן גישה לשאולי – הזן אותו בהגדרות";
      throw err;
    }

    if (retryAfterUntil && Date.now() < retryAfterUntil) {
      const waitSec = Math.ceil((retryAfterUntil - Date.now()) / 1000);
      const err = new Error("rate_limited");
      err.status = 429;
      err.userMessage = `ממתין ${waitSec} שניות עקב מגבלת קצב (429)`;
      throw err;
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
      const response = await fetch(SPEECH_URL, {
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

      const audio = await response.blob();
      if (!audio || !audio.type || !audio.type.startsWith("audio/") || !audio.size) {
        const err = new Error("invalid_audio");
        err.code = "invalid_audio";
        err.userMessage = "התקבל קובץ שמע לא תקין משרת שאולי";
        throw err;
      }
      return audio;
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
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    activeAbortCtrl = ctrl;

    try {
      const blob = await fetchAudioBlob(rawText, {
        signal: ctrl ? ctrl.signal : null,
        timeoutMs
      });
      if (mySeq !== playSeq) return false;
      activeAbortCtrl = null;

      const url = URL.createObjectURL(blob);
      activeObjectUrl = url;
      const audio = new Audio();
      audio.setAttribute("playsinline", "true");
      audio.setAttribute("webkit-playsinline", "true");
      audio.volume = 1.0;
      activeAudio = audio;

      return await new Promise((resolve) => {
        let settled = false;
        const finish = (ok, errObj = null) => {
          if (settled) return;
          settled = true;
          if (activeObjectUrl === url) {
            try { URL.revokeObjectURL(url); } catch {}
            activeObjectUrl = null;
          } else {
            try { URL.revokeObjectURL(url); } catch {}
          }
          if (activeAudio === audio) activeAudio = null;
          if (ok) {
            if (typeof onEnded === "function") { try { onEnded(); } catch {} }
          } else {
            if (typeof onError === "function") { try { onError(errObj); } catch {} }
          }
          resolve(ok);
        };

        audio.onended = () => finish(true);
        audio.onerror = () => finish(false, new Error("audio_playback_failed"));
        audio.src = url;
        const p = audio.play();
        if (p && typeof p.catch === "function") {
          p.catch((e) => finish(false, e));
        }
      });
    } catch (e) {
      if (mySeq === playSeq) {
        cleanupActivePlayback();
        if (typeof onError === "function") { try { onError(e); } catch {} }
      }
      return false;
    }
  }

  window.ShauliTts = {
    BASE_URL,
    SPEECH_URL,
    HEALTH_URL,
    isActive,
    isEnabled,
    setEnabled,
    hasToken,
    getToken,
    setToken,
    clearToken,
    isPersistEnabled,
    prepareShauliText,
    numberToHebrewWords,
    timeToHebrewWords,
    checkHealth,
    fetchAudioBlob,
    speak,
    stop
  };
})();
