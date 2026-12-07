/* =====================================================================
   gihariUI.js – הממשק של ג'יחרי
   - כפתור מיקרופון צף (אזור האגודל) + Badge של בעיות שזוהו.
   - שדרוג חלון ג'יחרי הקיים: צ'אט, הקלדה, מיקרופון דו-כיווני, ביטול פעולה, הגדרות AI.
   - נטען אחרי gihariTools.js ו-gihariAgent.js.
   ===================================================================== */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  let busy = false;
  let rec = null;
  let fab = null;

  // ---------- הודעות בצ'אט ----------
  function addMsg(kind, html) {
    const log = $("gihariLog");
    if (!log) return;
    const div = document.createElement("div");
    div.className = "gihari-msg gihari-ui-msg gihari-ui-" + kind;
    div.innerHTML = html;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
  }

  function speak(text) {
    try { if (typeof gihariSpeak === "function") gihariSpeak(String(text).replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "")); } catch {}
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
    if (res.text) { addMsg("bot", esc(res.text)); speak(res.text); }
    updateUndoBtn();
    busy = false;
    setBusy(false);
    // מצב שיחה: אם ג'יחרי שאל שאלה – מאזין שוב
    if (res.text && /\?\s*$/.test(res.text.trim()) && !res.error) setTimeout(() => listen(), 1800);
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
      addMsg("bot", "זיהוי הקול של המכשיר לא זמין כאן (" + esc(reason || "לא נתמך") + "). הדבק מפתח AI בהגדרות של ג'יחרי כדי שאוכל לתמלל דרך Gemini, או הקלד.");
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
        if (text) submit(text); else addMsg("bot", "לא הבנתי, נסה שוב.");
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
    if (recorder && recorder.state !== "inactive") { stopRecording(); return; }
    if (!SR) { recordListen("הדפדפן לא תומך"); return; }
    try { window.speechSynthesis?.cancel(); } catch {}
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

  // ---------- בניית הממשק בתוך החלון הקיים ----------
  function enhanceModal() {
    const modal = $("gihariModal");
    if (!modal || modal.dataset.gihariUiReady) return;
    modal.dataset.gihariUiReady = "1";
    const content = modal.querySelector(".modal-content");
    const log = $("gihariLog");
    if (!content || !log) return;

    content.classList.add("gihari-sheet");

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
      b.onclick = () => submit(q);
      chips.appendChild(b);
    });
    row.parentNode.insertBefore(chips, row);

    // הגדרות AI
    const det = document.createElement("details");
    det.className = "gihari-ai-settings";
    det.innerHTML =
      `<summary>⚙️ חיבור AI (חינמי)</summary>` +
      `<div class="small-text" style="margin:6px 0;">מפתח חינמי מ-aistudio.google.com/apikey. נשמר רק במכשיר הזה.</div>` +
      `<input id="gihariKeyInput" type="password" dir="ltr" placeholder="Gemini API key" autocomplete="off" />` +
      `<div style="display:flex;gap:6px;margin-top:6px;"><button id="gihariKeySave" type="button" class="primary-pill small">שמור</button>` +
      `<button id="gihariKeyClear" type="button" class="ghost-pill small">מחק מפתח</button></div>` +
      `<div id="gihariKeyStatus" class="small-text" style="margin-top:4px;"></div>`;
    content.appendChild(det);

    const status = () => { const s = $("gihariKeyStatus"); if (s) s.textContent = window.GihariAgent.hasKey() ? "✅ מחובר ל-AI" : "⚠️ לא מחובר – פקודות פשוטות בלבד"; };
    status();
    $("gihariKeySave").onclick = () => { const v = $("gihariKeyInput").value.trim(); if (v) { window.GihariAgent.setKey(v); window.GihariAgent.resetChat(); $("gihariKeyInput").value = ""; status(); showToast("🔑 המפתח נשמר"); } };
    $("gihariKeyClear").onclick = () => { window.GihariAgent.setKey(""); window.GihariAgent.resetChat(); status(); };

    // אירועים
    $("gihariSendBtn").onclick = () => { const i = $("gihariTextInput"); const t = i.value; i.value = ""; submit(t); };
    $("gihariTextInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("gihariSendBtn").click(); } });
    $("gihariUndoBtn").onclick = async () => {
      const r = await window.GihariTools.undoLast();
      addMsg("action", "↩️ " + esc(r.message));
      updateUndoBtn();
    };

    // עצירת האזנה/דיבור בסגירה
    modal.querySelectorAll("[data-close-modal]").forEach((b) => b.addEventListener("click", stopAll));
  }

  function stopAll() {
    try { rec?.abort(); } catch {}
    try { if (recorder) { recorder.onstop = null; stopRecording(); recStream?.getTracks().forEach((t) => t.stop()); recorder = null; } } catch {}
    try { window.speechSynthesis?.cancel(); } catch {}
    setMic(false);
  }

  function updateUndoBtn() {
    $("gihariUndoBtn")?.classList.toggle("hidden", !window.GihariTools.canUndo());
  }

  // ---------- עטיפת הפונקציות הקיימות של app.js (בלי למחוק אותן) ----------
  function wrapExisting() {
    const origOpen = window.openGihariModal;
    if (typeof origOpen === "function" && !origOpen._gihariWrapped) {
      const w = function () {
        origOpen.apply(this, arguments);
        enhanceModal();
        const mic = $("gihariMicBtn");
        if (mic) mic.onclick = () => listen();
        updateUndoBtn();
      };
      w._gihariWrapped = true;
      window.openGihariModal = w;
    }
    // כל פקודה קולית ישנה עוברת עכשיו דרך הסוכן
    window.handleGihariVoiceCommand = (text) => submit(text);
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
    wrapExisting();
    buildFab();
    setTimeout(scanProblems, 4000);
    setInterval(scanProblems, 5 * 60 * 1000);
  }

  window.GihariUI = {
    confirm: (msg) => Promise.resolve(window.confirm(msg)),
    submit
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(init, 0));
  else setTimeout(init, 0);
})();
