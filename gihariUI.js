/* =====================================================================
   gihariUI.js – הממשק של ג'יחרי
   - כפתור מיקרופון צף (אזור האגודל) + Badge של בעיות שזוהו.
   - מנוע דיבור תלת-שכבתי בעברית (Gemini 3.8 TTS → Web Speech he/iw → HTML5 Audio TTS)
     עצמאי ממתג הצלצול של הטלפון, כך שג'יחרי תמיד מדבר חזרה בשיחה קולית.
   - שדרוג חלון ג'יחרי הקיים: צ'אט, הקלדה, מיקרופון דו-כיווני, ביטול פעולה, הגדרות AI.
   - נטען אחרי gihariTools.js ו-gihariAgent.js.
   ===================================================================== */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const LS_MUTED = "bnapp_gihari_tts_muted";
  const SILENT_WAV = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

  let busy = false;
  let rec = null;
  let fab = null;
  let ttsAudio = null;
  let ttsObjUrl = null;
  let ttsSeq = 0;

  const isMuted = () => { try { return localStorage.getItem(LS_MUTED) === "1"; } catch { return false; } };
  const setMuted = (m) => {
    try { localStorage.setItem(LS_MUTED, m ? "1" : "0"); } catch {}
    if (m) stopSpeaking();
    renderMuteBtn();
  };

  function getReplyAudio() {
    if (ttsAudio) return ttsAudio;
    const a = document.createElement("audio");
    a.id = "gihariReplyAudio";
    a.setAttribute("playsinline", "true");
    a.setAttribute("webkit-playsinline", "true");
    a.referrerPolicy = "no-referrer";
    a.preload = "auto";
    a.style.display = "none";
    document.body.appendChild(a);
    ttsAudio = a;
    return a;
  }

  // פתיחת נעילת אודיו של WebView/דפדפן בזמן לחיצת המשתמש
  function unlockAudio() {
    try {
      const a = getReplyAudio();
      if (a.paused) {
        a.src = SILENT_WAV;
        a.volume = 0.01;
        const p = a.play();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } catch {}
    try { if ("speechSynthesis" in window && typeof window.speechSynthesis.resume === "function") window.speechSynthesis.resume(); } catch {}
  }

  function revokeTtsUrl() {
    if (ttsObjUrl) {
      try { URL.revokeObjectURL(ttsObjUrl); } catch {}
      ttsObjUrl = null;
    }
  }

  function stopSpeaking() {
    ttsSeq++;
    try { window.speechSynthesis?.cancel(); } catch {}
    try {
      if (ttsAudio) {
        ttsAudio.onended = null;
        ttsAudio.onerror = null;
        ttsAudio.pause();
      }
    } catch {}
    revokeTtsUrl();
  }

  function cleanForSpeech(raw) {
    return String(raw || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, " ")
      .replace(/[*_`#~]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function splitSpeechChunks(text, maxLen) {
    const out = [];
    let rest = text;
    while (rest.length > maxLen) {
      let cut = -1;
      for (const sep of [". ", "? ", "! ", "، ", ", ", " - ", " "]) {
        const idx = rest.lastIndexOf(sep, maxLen);
        if (idx >= Math.floor(maxLen * 0.4)) { cut = idx + sep.length; break; }
      }
      if (cut <= 0) cut = maxLen;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
    return out.filter(Boolean);
  }

  function getSingerRateAndPitch() {
    try {
      if (typeof getGihariVoicePreset === "function") {
        const p = getGihariVoicePreset();
        return {
          pitch: Math.max(0.6, Math.min(1.5, Number(p?.pitch) || 1.0)),
          rate: Math.max(0.75, Math.min(1.35, Number(p?.rate) || 1.0))
        };
      }
    } catch {}
    return { pitch: 1.0, rate: 1.0 };
  }

  function findLocalHebrewVoice() {
    try {
      if (!("speechSynthesis" in window)) return null;
      const voices = window.speechSynthesis.getVoices() || [];
      const he = voices.filter((v) => v && v.lang && /^(he|iw)\b/i.test(v.lang.trim()));
      return (
        he.find((v) => /avri|hila|natural|wavenet|neural|google|microsoft/i.test(v.name || "")) ||
        he[0] ||
        null
      );
    } catch { return null; }
  }

  // שכבה 2: Web Speech API מקומי (רק אם באמת קיים קול עברי ולא מדלג בשקט כמו Samsung TTS ללא עברית)
  function tryWebSpeechHebrew(clean, seq, preset) {
    return new Promise((resolve) => {
      const voice = findLocalHebrewVoice();
      if (!voice || !("speechSynthesis" in window)) { resolve(false); return; }
      let settled = false;
      let startedAt = 0;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(startGuard);
        resolve(ok);
      };
      const startGuard = setTimeout(() => {
        if (!startedAt) {
          try { window.speechSynthesis.cancel(); } catch {}
          done(false);
        }
      }, 750);

      try {
        if (typeof window.speechSynthesis.resume === "function") window.speechSynthesis.resume();
        const u = new SpeechSynthesisUtterance(clean);
        u.voice = voice;
        u.lang = voice.lang || "he-IL";
        u.pitch = preset.pitch;
        u.rate = preset.rate;
        u.volume = 1.0;
        u.onstart = () => { if (seq !== ttsSeq) { try { window.speechSynthesis.cancel(); } catch {} done(true); return; } startedAt = Date.now(); };
        u.onerror = () => done(false);
        u.onend = () => {
          const elapsed = startedAt ? (Date.now() - startedAt) : 0;
          // אם טקסט עברי הסתיים בפחות מ-220ms – המנוע דילג עליו בשקט!
          if (clean.length > 4 && elapsed < 220) done(false);
          else done(true);
        };
        window.speechSynthesis.cancel();
        setTimeout(() => {
          if (seq !== ttsSeq) { done(true); return; }
          try { window.speechSynthesis.speak(u); } catch { done(false); }
        }, 40);
      } catch {
        done(false);
      }
    });
  }

  // שכבה 3: הקראת אודיו בעברית בחלקים (HTML5 Audio) – עובד בכל WebView גם בלי מנוע TTS בעברית במכשיר
  function playChunkedTranslateTts(clean, seq, preset) {
    return new Promise((resolve) => {
      const chunks = splitSpeechChunks(clean, 175);
      if (!chunks.length) { resolve(false); return; }
      const a = getReplyAudio();
      let idx = 0;
      const next = () => {
        if (seq !== ttsSeq || idx >= chunks.length) { resolve(true); return; }
        const q = chunks[idx++];
        a.onended = () => next();
        a.onerror = () => resolve(idx > 1);
        a.src = `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=iw&client=tw-ob&q=${encodeURIComponent(q)}`;
        a.volume = 1.0;
        try {
          a.preservesPitch = true;
          a.defaultPlaybackRate = preset.rate;
          a.playbackRate = preset.rate;
        } catch {}
        const p = a.play();
        if (p && typeof p.catch === "function") p.catch(() => resolve(false));
      };
      next();
    });
  }

  function playBlobAudio(blob, seq) {
    return new Promise((resolve) => {
      if (!blob || blob.size < 200 || seq !== ttsSeq) { resolve(false); return; }
      const a = getReplyAudio();
      revokeTtsUrl();
      ttsObjUrl = URL.createObjectURL(blob);
      a.onended = () => { revokeTtsUrl(); resolve(true); };
      a.onerror = () => { revokeTtsUrl(); resolve(false); };
      a.src = ttsObjUrl;
      a.volume = 1.0;
      try { a.defaultPlaybackRate = 1.0; a.playbackRate = 1.0; } catch {}
      const p = a.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => { revokeTtsUrl(); resolve(false); });
      }
    });
  }

  // מנוע דיבור ראשי של ג'יחרי: שכבה 1 (Gemini 3.8 TTS) → שכבה 2 (Web Speech עברי מאומת) → שכבה 3 (HTML5 Audio עברי)
  async function speak(rawText, onDone, force = false) {
    const finish = () => { if (typeof onDone === "function") { try { onDone(); } catch {} } };
    const clean = cleanForSpeech(rawText);
    if (!clean || (!force && isMuted())) { finish(); return; }

    stopSpeaking();
    const seq = ttsSeq;
    const preset = getSingerRateAndPitch();

    // שכבה 1: קול AI טבעי בעברית דרך Gemini 3.8 Flash-Lite TTS (ללא עלות ב-Free Tier)
    if (window.GihariAgent?.hasKey() && navigator.onLine !== false && typeof window.GihariAgent.synthesizeSpeech === "function") {
      try {
        const blob = await window.GihariAgent.synthesizeSpeech(clean);
        if (seq !== ttsSeq) { finish(); return; }
        const okAi = await playBlobAudio(blob, seq);
        if (okAi || seq !== ttsSeq) { finish(); return; }
      } catch (e) {
        console.warn("Gihari Gemini TTS fallback:", e?.message || e);
      }
    }

    if (seq !== ttsSeq) { finish(); return; }

    // שכבה 2: קול עברי מקומי במכשיר (אם מותקן ופועל באמת)
    const okLocal = await tryWebSpeechHebrew(clean, seq, preset);
    if (okLocal || seq !== ttsSeq) { finish(); return; }

    // שכבה 3: השמעת אודיו עברי דרך נגן HTML5
    if (navigator.onLine !== false) {
      await playChunkedTranslateTts(clean, seq, preset);
    }
    finish();
  }

  // ---------- הודעות בצ'אט ----------
  function addMsg(kind, html, rawSpeakText) {
    const log = $("gihariLog");
    if (!log) return;
    const div = document.createElement("div");
    div.className = "gihari-msg gihari-ui-msg gihari-ui-" + kind;
    if (kind === "bot" && rawSpeakText) {
      const span = document.createElement("span");
      span.innerHTML = html;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "gihari-replay-btn";
      btn.title = "השמע שוב";
      btn.textContent = "🔊";
      btn.onclick = (ev) => {
        ev.stopPropagation();
        unlockAudio();
        speak(rawSpeakText, null, true);
      };
      div.appendChild(span);
      div.appendChild(btn);
    } else {
      div.innerHTML = html;
    }
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
  }

  function actionLine(a) {
    const r = a.result || {};
    if (r.error || r.cancelled) return "";
    const map = {
      create_item: `➕ נוצר: ${r.title || ""} ${r.date || ""} ${r.start || ""}`,
      update_item: `✏️ עודכן: ${r.title || ""} ${r.date || ""} ${r.start || ""}`,
      set_done: `✔ ${r.done ? "סומן כבוצע" : "סימון בוצע בוטל"}: ${r.title || ""}`,
      delete_item: `🗑 נמחק: ${r.deleted || ""}`,
      add_shopping_item: `🛒 נוסף לקניות: ${r.item || ""}`
    };
    return map[a.name] || "";
  }

  async function submit(text) {
    text = String(text || "").trim();
    if (!text || busy) return;
    unlockAudio();
    stopSpeaking();
    busy = true;
    setBusy(true);
    addMsg("user", esc(text));
    const thinking = document.createElement("div");
    thinking.className = "gihari-msg gihari-ui-msg gihari-ui-thinking";
    thinking.textContent = "חושב…";
    $("gihariLog")?.appendChild(thinking);
    let res;
    try { res = await window.GihariAgent.handle(text); }
    catch (e) { res = { text: "משהו השתבש, נסה שוב.", actions: [] }; }
    thinking.remove();
    const lines = (res.actions || []).map(actionLine).filter(Boolean);
    if (lines.length) addMsg("action", lines.map(esc).join("<br>"));
    updateUndoBtn();
    busy = false;
    setBusy(false);

    if (res.text) {
      const isQuestion = /\?\s*$/.test(res.text.trim()) && !res.error;
      addMsg("bot", esc(res.text), res.text);
      speak(res.text, () => {
        // מצב שיחה דו-כיוונית: פותח מיקרופון אוטומטית רק אחרי שג'יחרי סיים לדבר את השאלה!
        if (isQuestion && !$("gihariModal")?.classList.contains("hidden")) {
          setTimeout(() => listen(), 250);
        }
      });
    }
  }

  function setBusy(b) {
    const send = $("gihariSendBtn"); if (send) send.disabled = b;
    const inp = $("gihariTextInput"); if (inp) inp.disabled = b;
  }

  // ---------- זיהוי דיבור ----------
  function setMic(listening) {
    const mic = $("gihariMicBtn");
    if (mic) { mic.textContent = listening ? "🎙️ מקשיב…" : "🎤 דבר"; mic.classList.toggle("gihari-listening", listening); }
    fab?.classList.toggle("gihari-listening", listening);
  }

  // ---------- גיבוי: הקלטה + תמלול דרך Gemini ----------
  let recorder = null;
  let recStream = null;
  let recTimer = null;

  function stopRecording() {
    try { if (recorder && recorder.state !== "inactive") recorder.stop(); } catch {}
  }

  async function recordListen(reason) {
    if (recorder && recorder.state !== "inactive") { stopRecording(); return; } // לחיצה שנייה = עצור
    if (!window.GihariAgent.hasKey()) {
      const msg = "זיהוי הקול של המכשיר לא זמין כאן (" + (reason || "לא נתמך") + "). הדבק מפתח AI בהגדרות של ג'יחרי כדי שאוכל לתמלל דרך Gemini, או הקלד.";
      addMsg("bot", esc(msg), msg);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      addMsg("bot", "המכשיר לא מאפשר הקלטה בדפדפן הזה. אפשר להקליד.");
      return;
    }
    try {
      recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      addMsg("bot", "אין הרשאת מיקרופון. אם הופיעה בקשת הרשאה – אשר אותה ולחץ שוב על 🎤. אחרת אשר מיקרופון בהגדרות האפליקציה (" + esc(e?.name || "") + ").");
      return;
    }
    const chunks = [];
    try { recorder = new MediaRecorder(recStream); } catch { addMsg("bot", "לא ניתן להתחיל הקלטה."); recStream.getTracks().forEach((t) => t.stop()); return; }
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      clearTimeout(recTimer);
      recStream?.getTracks().forEach((t) => t.stop());
      setMic(false);
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      recorder = null;
      if (blob.size < 1500) { addMsg("bot", "לא שמעתי כלום, נסה שוב."); return; }
      const thinking = document.createElement("div");
      thinking.className = "gihari-msg gihari-ui-msg gihari-ui-thinking";
      thinking.textContent = "מתמלל…";
      $("gihariLog")?.appendChild(thinking);
      try {
        const text = await window.GihariAgent.transcribe(blob);
        thinking.remove();
        if (text) submit(text); else { const m = "לא הבנתי, נסה שוב."; addMsg("bot", m, m); speak(m); }
      } catch (e) {
        thinking.remove();
        addMsg("bot", "התמלול נכשל (" + esc(e?.status || e?.message || "שגיאה") + "). אפשר להקליד.");
      }
    };
    recorder.start();
    setMic(true);
    const mic = $("gihariMicBtn"); if (mic) mic.textContent = "⏹️ לחץ לסיום";
    recTimer = setTimeout(stopRecording, 12000);
  }

  function listen() {
    if (busy) return;
    unlockAudio();
    if (recorder && recorder.state !== "inactive") { stopRecording(); return; }
    stopSpeaking();
    if (!SR) { recordListen("הדפדפן לא תומך"); return; }
    try { rec?.abort(); } catch {}
    rec = new SR();
    rec.lang = "he-IL";
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) finalText += t; else interim += t;
      }
      const inp = $("gihariTextInput");
      if (inp) inp.value = (finalText + interim).trim();
    };
    let errCode = "";
    rec.onerror = (e) => { errCode = e?.error || "error"; setMic(false); };
    rec.onend = () => {
      setMic(false);
      if (errCode && errCode !== "no-speech" && errCode !== "aborted") {
        // שגיאת זיהוי (הרשאה/רשת/שירות חסר) – עוברים להקלטה + תמלול Gemini
        recordListen(errCode);
        return;
      }
      if (errCode === "no-speech") { addMsg("bot", "לא שמעתי כלום, נסה שוב."); return; }
      const t = (finalText || $("gihariTextInput")?.value || "").trim();
      if ($("gihariTextInput")) $("gihariTextInput").value = "";
      if (t) submit(t);
    };
    try { rec.start(); setMic(true); } catch { setMic(false); }
  }

  function renderMuteBtn() {
    const b = $("gihariMuteBtn");
    if (!b) return;
    const m = isMuted();
    b.textContent = m ? "🔇 מושתק" : "🔊 קול פעיל";
    b.title = m ? "הפעל תשובות קוליות" : "השתק תשובות קוליות";
  }

  // ---------- בניית הממשק בתוך החלון הקיים ----------
  function enhanceModal() {
    const modal = $("gihariModal");
    if (!modal || modal.dataset.gihariUiReady) return;
    modal.dataset.gihariUiReady = "1";
    const content = modal.querySelector(".modal-content");
    const header = modal.querySelector(".modal-header");
    const log = $("gihariLog");
    if (!content || !log) return;

    content.classList.add("gihari-sheet");

    // כפתור הפעלה/השתקת דיבור בכותרת החלון
    if (header && !$("gihariMuteBtn")) {
      const muteBtn = document.createElement("button");
      muteBtn.id = "gihariMuteBtn";
      muteBtn.type = "button";
      muteBtn.className = "ghost-pill small";
      muteBtn.style.marginRight = "auto";
      muteBtn.style.marginLeft = "8px";
      muteBtn.onclick = () => {
        unlockAudio();
        const next = !isMuted();
        setMuted(next);
        if (!next) speak("הקול שלי פעיל, אני שומע ומדבר.", null, true);
      };
      header.insertBefore(muteBtn, header.lastElementChild);
      renderMuteBtn();
    }

    // שורת קלט
    const row = document.createElement("div");
    row.className = "gihari-input-row";
    row.innerHTML =
      `<input id="gihariTextInput" type="text" dir="rtl" placeholder="דבר או הקלד פקודה…" autocomplete="off" />` +
      `<button id="gihariSendBtn" type="button" class="primary-pill small">שלח</button>` +
      `<button id="gihariUndoBtn" type="button" class="ghost-pill small hidden">↩️ בטל</button>`;
    log.parentNode.insertBefore(row, log);

    // צ'יפים מהירים
    const chips = document.createElement("div");
    chips.className = "gihari-chips";
    [
      ["מה הלו\"ז להיום?", "מה הלו\"ז שלי להיום?"],
      ["מחר", "מה יש לי מחר?"],
      ["בדוק בעיות", "בדוק אם יש בעיות ביומן ב-3 הימים הקרובים"],
      ["סדר לי את היום", "תסתכל על היום שלי ותציע איך לסדר אותו. אל תשנה כלום בלי לשאול."],
      ["קניות", "מה יש ברשימת הקניות?"]
    ].forEach(([label, q]) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "ghost-pill small"; b.textContent = label;
      b.onclick = () => { unlockAudio(); submit(q); };
      chips.appendChild(b);
    });
    row.parentNode.insertBefore(chips, row);

    // אירועים
    $("gihariSendBtn").onclick = () => { unlockAudio(); const i = $("gihariTextInput"); const t = i.value; i.value = ""; submit(t); };
    $("gihariTextInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("gihariSendBtn").click(); } });
    $("gihariUndoBtn").onclick = async () => {
      unlockAudio();
      const r = await window.GihariTools.undoLast();
      addMsg("action", "↩️ " + esc(r.message));
      speak(r.message);
      updateUndoBtn();
    };

    // עצירת האזנה/דיבור בסגירה
    modal.querySelectorAll("[data-close-modal]").forEach((b) => b.addEventListener("click", stopAll));
  }

  // ---------- חיבור AI בהגדרות האפליקציה ----------
  function updateAiSettingsStatus() {
    const has = !!(window.GihariAgent && window.GihariAgent.hasKey());
    const s = $("gihariKeyStatus");
    if (s) s.textContent = has ? "✅ המפתח פעיל (שיחה, תמלול ודיבור AI מחוברים)" : "⚠️ טרם הוגדר מפתח – ג'יחרי יעבוד במצב פקודות בסיסיות בלבד";
    const badge = $("gihariKeyBadge");
    if (badge) {
      badge.textContent = has ? "מחובר ✅" : "לא מוגדר";
      badge.classList.toggle("is-connected", has);
    }
  }

  function initSettingsAiBox() {
    const card = $("settingsGihariAiCard");
    if (!card || card.dataset.bound) { updateAiSettingsStatus(); return; }
    card.dataset.bound = "1";
    updateAiSettingsStatus();
    $("gihariKeySave")?.addEventListener("click", () => {
      const inp = $("gihariKeyInput");
      const v = (inp?.value || "").trim();
      if (!v) return;
      window.GihariAgent.setKey(v);
      window.GihariAgent.resetChat();
      if (inp) inp.value = "";
      updateAiSettingsStatus();
      try { showToast("🔑 מפתח ה-AI נשמר בהצלחה"); } catch {}
    });
    $("gihariKeyClear")?.addEventListener("click", () => {
      window.GihariAgent.setKey("");
      window.GihariAgent.resetChat();
      updateAiSettingsStatus();
      try { showToast("המפתח הוסר"); } catch {}
    });
  }

  function openAiSettingsInApp() {
    stopAll();
    $("gihariModal")?.classList.add("hidden");
    $("btnHeaderSettings")?.click();
    setTimeout(() => {
      const card = $("settingsGihariAiCard");
      if (card) {
        card.open = true;
        try { card.scrollIntoView({ behavior: "smooth", block: "center" }); } catch {}
        $("gihariKeyInput")?.focus();
      }
    }, 120);
  }

  // ---------- תיבת אישור מעוצבת (במקום window.confirm של הדפדפן) ----------
  let confirmResolver = null;
  function showCustomConfirm(message, opts = {}) {
    const modal = $("bnappConfirmModal");
    if (!modal) return Promise.resolve(window.confirm(message));
    if (confirmResolver) { try { confirmResolver(false); } catch {} confirmResolver = null; }

    const isDelete = opts.danger !== undefined ? !!opts.danger : /למחוק|מחק|הסר/.test(String(message || ""));
    const iconEl = $("bnappConfirmIcon");
    const titleEl = $("bnappConfirmTitle");
    const textEl = $("bnappConfirmText");
    const okBtn = $("bnappConfirmOk");
    const cancelBtn = $("bnappConfirmCancel");

    if (iconEl) {
      iconEl.textContent = opts.icon || (isDelete ? "🗑️" : "✨");
      iconEl.classList.toggle("is-danger", isDelete);
    }
    if (titleEl) titleEl.textContent = opts.title || (isDelete ? "אישור מחיקה" : "אישור פעולה");
    if (textEl) textEl.textContent = String(message || "");
    if (okBtn) {
      okBtn.textContent = opts.confirmText || (isDelete ? "כן, מחק" : "אישור");
      okBtn.classList.toggle("bnapp-confirm-danger", isDelete);
    }
    if (cancelBtn) cancelBtn.textContent = opts.cancelText || "ביטול";

    modal.classList.remove("hidden");

    return new Promise((resolve) => {
      const finish = (val) => {
        modal.classList.add("hidden");
        document.removeEventListener("keydown", onKey);
        confirmResolver = null;
        resolve(val);
      };
      confirmResolver = finish;
      const onKey = (e) => { if (e.key === "Escape") finish(false); };
      document.addEventListener("keydown", onKey);
      if (okBtn) okBtn.onclick = () => finish(true);
      modal.querySelectorAll("[data-confirm-cancel]").forEach((el) => { el.onclick = () => finish(false); });
    });
  }

  function stopAll() {
    try { rec?.abort(); } catch {}
    try { if (recorder) { recorder.onstop = null; stopRecording(); recStream?.getTracks().forEach((t) => t.stop()); recorder = null; } } catch {}
    stopSpeaking();
    setMic(false);
  }

  function updateUndoBtn() {
    $("gihariUndoBtn")?.classList.toggle("hidden", !window.GihariTools.canUndo());
  }

  // ---------- עטיפת הפונקציות הקיימות של app.js (בלי למחוק אותן) ----------
  function compactGihariSummary() {
    const sum = $("gihariSummary");
    if (!sum) return;
    try {
      const { dailyLoadMinutes, freeSlots } = computeLoadAndFreeSlots(new Date());
      const hrs = Math.round((dailyLoadMinutes / 60) * 10) / 10;
      const loadLabel = dailyLoadMinutes < 180 ? "יום רגוע" : dailyLoadMinutes < 360 ? "עומס בינוני" : "יום עמוס";
      sum.innerHTML =
        `<div class="gihari-stat-strip">` +
          `<span class="gihari-stat-chip">⏱️ ${hrs} ש׳ היום</span>` +
          `<span class="gihari-stat-chip">📊 ${loadLabel}</span>` +
          `<span class="gihari-stat-chip">🟢 ${freeSlots.length} חלונות פנויים</span>` +
        `</div>`;
    } catch {}
  }

  function wrapExisting() {
    const origOpen = window.openGihariModal;
    if (typeof origOpen === "function" && !origOpen._gihariWrapped) {
      const w = function () {
        origOpen.apply(this, arguments);
        enhanceModal();
        compactGihariSummary();
        renderMuteBtn();
        const mic = $("gihariMicBtn");
        if (mic) mic.onclick = () => { unlockAudio(); listen(); };
        updateUndoBtn();
        if (!window.GihariAgent?.hasKey() && $("gihariLog") && !$("gihariLog").children.length) {
          const tip = document.createElement("div");
          tip.className = "gihari-msg gihari-ui-msg gihari-ui-action";
          tip.innerHTML = `💡 לחיבור שיחה חכמה וקול AI: <button type="button" class="ghost-pill small" id="btnJumpAiSettings" style="margin-right:6px;">🔑 הגדר מפתח בהגדרות</button>`;
          $("gihariLog").appendChild(tip);
          $("btnJumpAiSettings")?.addEventListener("click", openAiSettingsInApp);
        }
      };
      w._gihariWrapped = true;
      window.openGihariModal = w;
    }
    // כל פקודה קולית והקראה בחלון ג'יחרי עוברות דרך המנוע המשודרג
    window.handleGihariVoiceCommand = (text) => submit(text);
    window.gihariSpeak = (text) => speak(text);
  }

  // ---------- כפתור צף ----------
  function buildFab() {
    if ($("gihariFab")) return;
    fab = document.createElement("button");
    fab.id = "gihariFab";
    fab.type = "button";
    fab.className = "gihari-fab";
    fab.setAttribute("aria-label", "ג'יחרי");
    fab.innerHTML = `🎤<span id="gihariFabBadge" class="gihari-fab-badge hidden">0</span>`;
    fab.onclick = () => {
      unlockAudio();
      try { openGihariModal(); } catch {}
      setTimeout(() => listen(), 350);
    };
    document.body.appendChild(fab);
  }

  // ---------- Watchdog: בדיקה תקופתית של בעיות ----------
  function scanProblems() {
    try {
      if (!state?.cache?.events || !Object.keys(state.cache.events).length) return;
      const r = window.GihariTools.checkProblems({ days: 3 });
      const b = $("gihariFabBadge");
      if (b) { b.textContent = String(r.count); b.classList.toggle("hidden", !r.count); }
    } catch {}
  }

  function init() {
    if ("speechSynthesis" in window) { try { window.speechSynthesis.getVoices(); } catch {} }
    wrapExisting();
    initSettingsAiBox();
    buildFab();
    setTimeout(scanProblems, 4000);
    setInterval(scanProblems, 5 * 60 * 1000);
  }

  window.bnappConfirm = showCustomConfirm;
  window.GihariUI = {
    confirm: showCustomConfirm,
    submit,
    speak,
    stopSpeaking,
    openAiSettings: openAiSettingsInApp
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(init, 0));
  else setTimeout(init, 0);
})();
