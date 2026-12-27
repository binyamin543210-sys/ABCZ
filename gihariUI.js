/* =====================================================================
   gihariUI.js – הממשק ומנוע הקול של ג'יחרי
   - מנוע השמעה חסין תקלות (WebAudio AudioContext + Gemini Dual-TTS + HTML5 Audio + Web Speech):
     פותר השמטות אודיו אסינכרוניות אחרי הקלטת מיקרופון וחסימות שקטות ב-Samsung WebView.
   - כפתור מיקרופון צף + Badge בעיות + תיבת אישור מעוצבת + הגדרות AI במסך ההגדרות.
   - נטען אחרי gihariTools.js ו-gihariAgent.js.
   ===================================================================== */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const LS_MUTED = "bnapp_gihari_tts_muted";
  const SILENT_WAV = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
  const IS_ANDROID_WEBVIEW =
    typeof window.AndroidBridge !== "undefined" ||
    /; wv\)/i.test(navigator.userAgent || "") ||
    (/Android/i.test(navigator.userAgent || "") && /Version\/\d/i.test(navigator.userAgent || ""));

  let busy = false;
  let rec = null;
let listening = false;
  let fab = null;
  let ttsAudio = null;
  let ttsObjUrl = null;
  let ttsAudioCtx = null;
  let ttsActiveSource = null;
  let ttsSeq = 0;
  let activeSpeakBtn = null;

  const isMuted = () => { try { return localStorage.getItem(LS_MUTED) === "1"; } catch { return false; } };
  const setMuted = (m) => {
    try { localStorage.setItem(LS_MUTED, m ? "1" : "0"); } catch {}
    if (m) stopSpeaking();
    renderMuteBtn();
  };

  function setActiveSpeakBtn(btn) {
    if (activeSpeakBtn) activeSpeakBtn.classList.remove("is-speaking");
    activeSpeakBtn = btn || null;
    if (activeSpeakBtn) activeSpeakBtn.classList.add("is-speaking");
  }

  function getAudioCtx() {
    if (ttsAudioCtx && ttsAudioCtx.state !== "closed") return ttsAudioCtx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try { ttsAudioCtx = new Ctx(); } catch { ttsAudioCtx = null; }
    return ttsAudioCtx;
  }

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

  // פתיחת נעילת AudioContext + HTMLAudioElement בזמן לחיצת המשתמש (נשאר פתוח לכל הסשן!)
  function unlockAudio() {
    try {
      const ctx = getAudioCtx();
      if (ctx) {
        if (ctx.state === "suspended") ctx.resume().catch(() => {});
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
      }
    } catch {}
    try {
      const a = getReplyAudio();
      if (a.paused && !ttsActiveSource) {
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
    setActiveSpeakBtn(null);
    if (ttsActiveSource) {
      try { ttsActiveSource.onended = null; ttsActiveSource.stop(0); } catch {}
      try { ttsActiveSource.disconnect(); } catch {}
      ttsActiveSource = null;
    }
    try { window.speechSynthesis?.cancel(); } catch {}
    try { window.ShauliTts?.stop(); } catch {}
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
    if (window.GihariAgent && typeof window.GihariAgent.normalizeHebrewSpeechText === "function") {
      return window.GihariAgent.normalizeHebrewSpeechText(raw);
    }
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

  // השמעת WAV דרך WebAudio API (עוקף ב-100% חסימות Autoplay אסינכרוניות ב-WebView ובכרום!)
  async function playWavViaWebAudio(blob, seq) {
    const ctx = getAudioCtx();
    if (!ctx || !blob || blob.size < 200 || seq !== ttsSeq) return false;
    try {
      if (ctx.state === "suspended") await ctx.resume();
      const arr = await blob.arrayBuffer();
      if (seq !== ttsSeq) return true;
      const audioBuf = await new Promise((resolve, reject) => {
        ctx.decodeAudioData(arr.slice(0), resolve, reject);
      });
      if (!audioBuf || seq !== ttsSeq) return true;
      return await new Promise((resolve) => {
        try {
          const src = ctx.createBufferSource();
          const gain = ctx.createGain();
          gain.gain.value = 1.22; // הגברה עדינה לבהירות מקסימלית ברמקול הטלפון
          src.buffer = audioBuf;
          src.connect(gain);
          gain.connect(ctx.destination);
          ttsActiveSource = src;
          src.onended = () => {
            if (ttsActiveSource === src) ttsActiveSource = null;
            try { src.disconnect(); gain.disconnect(); } catch {}
            resolve(true);
          };
          src.start(0);
        } catch {
          resolve(false);
        }
      });
    } catch (e) {
      console.warn("WebAudio decode/play fallback to HTMLAudio:", e?.message || e);
      return false;
    }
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

  // השמעת אודיו עברי בחלקים דרך HTML5 Audio עם גיבוי כפול של שרת TTS
  function playChunkedTranslateTts(clean, seq, preset) {
    return new Promise((resolve) => {
      const chunks = splitSpeechChunks(clean, 170);
      if (!chunks.length) { resolve(false); return; }
      const a = getReplyAudio();
      let idx = 0;
      let playedAny = false;

      const playChunkUrl = (q, variant) => {
        if (seq !== ttsSeq) { resolve(true); return; }
        const url = variant === 0
          ? `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=iw&client=tw-ob&q=${encodeURIComponent(q)}`
          : `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=he&client=gtx&q=${encodeURIComponent(q)}`;
        a.onended = () => { playedAny = true; next(); };
        a.onerror = () => {
          if (variant === 0) playChunkUrl(q, 1);
          else resolve(playedAny);
        };
        a.src = url;
        a.volume = 1.0;
        try {
          a.preservesPitch = true;
          a.defaultPlaybackRate = preset.rate;
          a.playbackRate = preset.rate;
        } catch {}
        const p = a.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            if (variant === 0) playChunkUrl(q, 1);
            else resolve(playedAny);
          });
        }
      };

      const next = () => {
        if (seq !== ttsSeq || idx >= chunks.length) { resolve(playedAny); return; }
        playChunkUrl(chunks[idx++], 0);
      };
      next();
    });
  }

  function findLocalHebrewVoice() {
    try {
      if (!("speechSynthesis" in window)) return null;
      const voices = window.speechSynthesis.getVoices() || [];
      const he = voices.filter((v) => v && v.lang && /^(he|iw)\b/i.test(v.lang.trim()));
      const nonFemale = he.filter((v) => !/hila|female|woman|אישה|נקבה/i.test(v.name || ""));
      return (
        he.find((v) => /avri|\bmale\b|גבר/i.test(v.name || "")) ||
        nonFemale.find((v) => /natural|wavenet|neural|microsoft|google/i.test(v.name || "")) ||
        nonFemale[0] ||
        he[0] ||
        null
      );
    } catch { return null; }
  }

  // Web Speech מקומי עם הגנת Timeout קשיחה כדי שלעולם לא ייתקע בלי onend
  function tryWebSpeechHebrew(clean, seq, preset) {
    return new Promise((resolve) => {
      const voice = findLocalHebrewVoice();
      if (!voice || !("speechSynthesis" in window)) { resolve(false); return; }
      let settled = false;
      let startedAt = 0;
      const maxMs = Math.min(15000, Math.max(3200, clean.length * 140));
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(startGuard);
        clearTimeout(maxGuard);
        resolve(ok);
      };
      const startGuard = setTimeout(() => {
        if (!startedAt) {
          try { window.speechSynthesis.cancel(); } catch {}
          done(false);
        }
      }, 800);
      const maxGuard = setTimeout(() => {
        try { window.speechSynthesis.cancel(); } catch {}
        done(startedAt > 0);
      }, maxMs);

      try {
        if (typeof window.speechSynthesis.resume === "function") window.speechSynthesis.resume();
        const u = new SpeechSynthesisUtterance(clean);
        u.voice = voice;
        u.lang = voice.lang || "he-IL";
        u.pitch = preset.pitch;
        u.rate = preset.rate;
        u.volume = 1.0;
        u.onstart = () => {
          if (seq !== ttsSeq) { try { window.speechSynthesis.cancel(); } catch {} done(true); return; }
          startedAt = Date.now();
        };
        u.onerror = () => done(false);
        u.onend = () => {
          const elapsed = startedAt ? (Date.now() - startedAt) : 0;
          if (clean.length > 4 && elapsed < 250) done(false);
          else done(true);
        };
        window.speechSynthesis.cancel();
        setTimeout(() => {
          if (seq !== ttsSeq) { done(true); return; }
          try { window.speechSynthesis.speak(u); } catch { done(false); }
        }, 50);
      } catch {
        done(false);
      }
    });
  }

  let _shauliWarnedThisSession = false;

  async function playAnyAudioBlob(blob, seq) {
    if (!blob || blob.size < 120 || seq !== ttsSeq) return false;
    let ok = await playWavViaWebAudio(blob, seq);
    if (!ok && seq === ttsSeq) ok = await playBlobAudio(blob, seq);
    return ok;
  }

  // מנוע ההקראה הראשי של ג'יחרי (שאולי בעדיפות עליונה עם פיצול UTF-8 חכם + גיבוי קול גברי ב-Gemini)
  async function speak(rawText, onDone, force = false, btnEl = null) {
    const finish = () => {
      setActiveSpeakBtn(null);
      if (typeof onDone === "function") { try { onDone(); } catch {} }
    };
    const clean = cleanForSpeech(rawText);
    if (!clean || (!force && isMuted())) { finish(); return; }

    stopSpeaking();
    const seq = ttsSeq;
    if (btnEl) setActiveSpeakBtn(btnEl);
    const preset = getSingerRateAndPitch();

    // 0) קול שאולי (שרת Tailscale אישי) – פיצול למשפטים בטוחים ב-UTF-8 + טעינה מקדימה + ניגון דרך WebAudio לעקיפת חסימות אנדרואיד
    if (window.ShauliTts?.isActive() && navigator.onLine !== false) {
      try {
        const shauliChunks = typeof window.ShauliTts.splitChunks === "function"
          ? window.ShauliTts.splitChunks(clean)
          : splitSpeechChunks(clean, 210);
        if (shauliChunks.length) {
          let nextPromise = window.ShauliTts.fetchAudioBlob(shauliChunks[0]);
          let allPlayed = true;
          for (let i = 0; i < shauliChunks.length; i++) {
            const shauliBlob = await nextPromise;
            if (seq !== ttsSeq) { finish(); return; }
            nextPromise = (i + 1 < shauliChunks.length)
              ? window.ShauliTts.fetchAudioBlob(shauliChunks[i + 1])
              : null;
            const okChunk = await playAnyAudioBlob(shauliBlob, seq);
            if (!okChunk && seq === ttsSeq) {
              allPlayed = false;
              if (nextPromise) nextPromise.catch(() => {});
              break;
            }
          }
          if (allPlayed || seq !== ttsSeq) { refreshModalVoiceStatusPill(false); finish(); return; }
        }
      } catch (e) {
        console.warn("Shauli TTS fallback:", e?.code || e?.status || e?.message || "error");
        refreshModalVoiceStatusPill(false);
        if (!_shauliWarnedThisSession) {
          _shauliWarnedThisSession = true;
          const reason = e?.status === 401
            ? "⚠️ טוקן שאולי שגוי/פג תוקף – בדוק בהגדרות > קול שאולי"
            : "⚠️ שרת שאולי לא זמין כרגע – מופעל קול גברי חלופי";
          try { if (typeof showToast === "function") showToast(reason, 3600); } catch {}
        }
      }
    } else if (!_shauliWarnedThisSession && window.ShauliTts && !window.ShauliTts.hasToken()) {
      try {
        if (localStorage.getItem("bnapp_shauli_enabled") === "1") {
          _shauliWarnedThisSession = true;
          if (typeof showToast === "function") showToast("ℹ️ להפעלת קול שאולי במכשיר זה, הדבק טוקן בהגדרות > קול שאולי", 3800);
        }
      } catch {}
    }

    if (seq !== ttsSeq) { finish(); return; }

    // 1) קול AI גברי טבעי בעברית (Gemini 3.8 Flash-Lite TTS -> 3.8 Flash TTS -> 2.5 Flash TTS) עם פיצול משפטים למהירות ומניעת נפילה לקול רובוטי נשי!
    if (window.GihariAgent?.hasKey() && navigator.onLine !== false && typeof window.GihariAgent.synthesizeSpeech === "function") {
      try {
        const aiChunks = splitSpeechChunks(clean, 240);
        if (aiChunks.length) {
          let nextAi = window.GihariAgent.synthesizeSpeech(aiChunks[0]);
          let okAllAi = true;
          for (let i = 0; i < aiChunks.length; i++) {
            const blob = await nextAi;
            if (seq !== ttsSeq) { finish(); return; }
            nextAi = (i + 1 < aiChunks.length)
              ? window.GihariAgent.synthesizeSpeech(aiChunks[i + 1])
              : null;
            const okAi = await playAnyAudioBlob(blob, seq);
            if (!okAi && seq === ttsSeq) {
              okAllAi = false;
              if (nextAi) nextAi.catch(() => {});
              break;
            }
          }
          if (okAllAi || seq !== ttsSeq) { finish(); return; }
        }
      } catch (e) {
        console.warn("Gihari Gemini male-TTS fallback:", e?.message || e);
      }
    }

    if (seq !== ttsSeq) { finish(); return; }

    // 2) גיבוי מקומי אחרון בהחלט (כשאין אינטרנט או אין מפתח AI): מעדיפים קול עברי גברי מקומי לפני translate_tts
    const malePreset = { pitch: Math.min(0.92, preset.pitch || 0.9), rate: preset.rate || 1.0 };
    const okLocal = await tryWebSpeechHebrew(clean, seq, malePreset);
    if (okLocal || seq !== ttsSeq) { finish(); return; }
    if (navigator.onLine !== false) {
      await playChunkedTranslateTts(clean, seq, malePreset);
    }
    finish();
  }

  // ---------- הודעות בצ'אט ----------
  function addMsg(kind, html, rawSpeakText) {
    const log = $("gihariLog");
    if (!log) return null;
    const div = document.createElement("div");
    div.className = "gihari-msg gihari-ui-msg gihari-ui-" + kind;
    let replayBtn = null;
    if (kind === "bot" && rawSpeakText) {
      const span = document.createElement("span");
      span.innerHTML = html;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "gihari-replay-btn";
      btn.title = "השמע / עצור הקראה";
      btn.textContent = "🔊";
      btn.onclick = (ev) => {
        ev.stopPropagation();
        unlockAudio();
        if (btn.classList.contains("is-speaking")) {
          stopSpeaking();
        } else {
          speak(rawSpeakText, null, true, btn);
        }
      };
      div.appendChild(span);
      div.appendChild(btn);
      replayBtn = btn;
    } else {
      div.innerHTML = html;
    }
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    return replayBtn;
  }

  function actionLine(a) {
    const r = a.result || {};
    if (r.error || r.cancelled || r.needs_decision) return "";
    const tv = (t) => (t && (t.travel_to_minutes || t.travel_back_minutes))
      ? ` • 🚗 ${t.travel_to_minutes || 0} דק׳ מ${t.travel_from || "המוצא"}${t.depart_alert_at ? ` (התראת יציאה ${t.depart_alert_at})` : ""}`
      : "";
    const addrBadge = (resObj) => resObj?.address
      ? ` • 📍 ${resObj.address}${resObj.address_source === "memory" ? " (מהזיכרון)" : resObj.address_source === "web_lookup" ? " (אותר ברשת)" : ""}`
      : "";
    const map = {
      create_item: `➕ נוצר ביומן: ${r.title || ""} ${r.date && r.date !== "undated" ? r.date : "(ללא תאריך)"} ${r.start || ""}${addrBadge(r)}${tv(r.travel)}`,
      update_item: `✏️ עודכן ביומן: ${r.title || ""} ${r.date || ""} ${r.start || ""}${tv(r.travel)}`,
      set_travel_places: `🏠 כתובות נסיעה עודכנו • עבודה: ${r.work || ""}`,
      remember_place: r.deleted
        ? `🗑 הוסר מקום מהזיכרון: ${r.deleted}`
        : (r.place_name && r.address ? `🧠 נשמרה כתובת קבועה: "${r.place_name}" ⬅️ ${r.address}` : ""),
      plan_travel: `🚗 זמני נסיעה חושבו מחדש (${r.updated_events || 0} אירועים)`,
      set_done: `✔ ${r.done ? "סומן כבוצע" : "בוטל סימון בוצע"}: ${r.title || ""}`,
      delete_item: `🗑 נמחק מהיומן: ${r.deleted || ""}`,
      set_alarm_reminder: r.cancelled ? `🔕 בוטלה התראה: ${r.title || ""}` : `⏰ נקבע שעון מעורר: ${r.title || ""} (${r.alarm_time || ""})`,
      set_day_status: `🏖️ סטטוס יום (${r.date || ""}): ${r.status === "vacation" ? "חופש" : r.status === "sick" ? "מחלה" : "רגיל"}`,
      manage_special_countdown: r.deleted ? `🗑 הוסר מספירה לאחור: ${r.deleted}` : (r.title ? `🎉 ספירה לאחור: ${r.title} (${r.date})` : ""),
      add_shopping_item: `🛒 קניות: ${r.item || ""} (כמות: ${r.qty || 1})`,
      update_shopping_item: r.deleted ? `🗑 הוסר מהקניות: ${r.deleted}` : `🛒 עודכן בקניות: ${r.item || ""} (כמות: ${r.qty || 1}${r.completed ? " • נקנה" : ""})`,
      delete_shopping_item: r.deleted_count !== undefined ? `🧹 נוקו ${r.deleted_count} מוצרים שנקנו` : `🗑 הוסר מהקניות: ${r.deleted || ""}`,
      add_expense: `💰 נוספה הוצאה לכספים: ₪${r.amount} • ${r.purpose || ""}`,
      update_expense: `✏️ עודכנה הוצאה בכספים: ₪${r.amount} • ${r.purpose || ""}`,
      delete_expense: r.merged_duplicates !== undefined ? `✨ מוזגו ${r.merged_duplicates} הוצאות כפולות` : `🗑 נמחקה הוצאה: ${r.deleted || ""} (₪${r.amount || ""})`,
      manage_weekly_goals: r.deleted ? `🗑 נמחקה מטרה: ${r.deleted}` : (r.title ? `🎯 מטרה עודכנה: ${r.title} (${r.weekly_hours} ש׳ בשבוע)` : ""),
      web_search: `🌐 חיפוש בגוגל: ${r.query || (a.args && a.args.query) || ""}`
    };
    return map[a.name] || "";
  }

  function buildSearchSourcesHtml(actions) {
    const links = [];
    const seen = new Set();
    (actions || []).forEach((a) => {
      if (a.name !== "web_search" || !Array.isArray(a.result?.sources)) return;
      a.result.sources.forEach((s) => {
        if (!s?.url || seen.has(s.url) || !/^https?:\/\//i.test(s.url)) return;
        seen.add(s.url);
        links.push(`<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent,#38bdf8);text-decoration:underline;margin-left:8px;font-size:0.78rem;">🔗 ${esc(s.title || "מקור")}</a>`);
      });
    });
    return links.length ? `<div style="margin-top:4px;line-height:1.5;">${links.slice(0, 4).join(" ")}</div>` : "";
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
    catch { res = { text: "משהו השתבש, נסה שוב.", actions: [] }; }
    thinking.remove();
    const lines = (res.actions || []).map(actionLine).filter(Boolean);
    const sourcesHtml = buildSearchSourcesHtml(res.actions);
    if (lines.length || sourcesHtml) addMsg("action", lines.map(esc).join("<br>") + sourcesHtml);
    updateUndoBtn();
    busy = false;
    setBusy(false);

    if (res.text) {
      const isQuestion = /\?\s*$/.test(res.text.trim()) && !res.error;
      const btn = addMsg("bot", esc(res.text), res.text);
      speak(res.text, () => {
        if (isQuestion && !$("gihariModal")?.classList.contains("hidden")) {
          setTimeout(() => listen(), 250);
        }
      }, false, btn);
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
    unlockAudio();
    try { if (recorder && recorder.state !== "inactive") recorder.stop(); } catch {}
  }

  async function recordListen(reason) {
    if (recorder && recorder.state !== "inactive") { stopRecording(); return; }
    if (!window.GihariAgent.hasKey()) {
      const msg = "זיהוי הקול של המכשיר לא זמין כאן (" + (reason || "לא נתמך") + "). הגדר מפתח AI חינמי בהגדרות כדי שאוכל לתמלל ולדבר, או הקלד.";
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
      addMsg("bot", "אין הרשאת מיקרופון. אשר גישה למיקרופון בהגדרות האפליקציה (" + esc(e?.name || "") + ").");
      return;
    }
    const chunks = [];
    try { recorder = new MediaRecorder(recStream); } catch { addMsg("bot", "לא ניתן להתחיל הקלטה."); recStream.getTracks().forEach((t) => t.stop()); return; }
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      clearTimeout(recTimer);
      recStream?.getTracks().forEach((t) => t.stop());
      setMic(false);
      // השהיה קצרצרה לשחרור ערוץ המיקרופון באנדרואיד והחזרת השמע לרמקול המדיה
      await new Promise((r) => setTimeout(r, 120));
      unlockAudio();
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      recorder = null;
      if (blob.size < 1500) { const m = "לא שמעתי כלום, נסה שוב."; const b = addMsg("bot", m, m); speak(m, null, false, b); return; }
      const thinking = document.createElement("div");
      thinking.className = "gihari-msg gihari-ui-msg gihari-ui-thinking";
      thinking.textContent = "מתמלל…";
      $("gihariLog")?.appendChild(thinking);
      try {
        const text = await window.GihariAgent.transcribe(blob);
        thinking.remove();
        if (text) submit(text);
        else { const m = "לא הבנתי, נסה שוב."; const b = addMsg("bot", m, m); speak(m, null, false, b); }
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

  // ---------- האזנה: שקט חכם שלא קוטע באמצע משפט ----------
  const SILENCE_NORMAL_MS = 1700;   // שקט אחרי משפט שנשמע שלם
  const SILENCE_PAUSE_MS = 3200;    // נשימה באמצע משפט (מילת קישור / קצר מדי) – מחכים יותר
  const NO_SPEECH_MS = 8000;        // לא נאמר כלום בכלל
  const MAX_LISTEN_MS = 30000;      // תקרה קשיחה – לעולם לא נתקעים על "מקשיב"
  const CONNECTORS = new Set(["ו", "ש", "אבל", "כי", "או", "אם", "את", "של", "על", "עם", "גם", "אז", "כדי", "בשביל", "ל", "ב", "מה", "איך", "מתי", "שאני", "אני", "ואז", "בין", "לפני", "אחרי", "עד", "מ", "כמו", "לא", "תוסיף", "תקבע", "תזיז", "תבדוק", "יש", "היה", "זה", "אבל"]);
  let L = null;

  const joinText = (a, b) => [a, b].map((s) => String(s || "").trim()).filter(Boolean).join(" ");

  function clearListenTimers() {
    if (!L) return;
    clearTimeout(L.silenceTimer); clearTimeout(L.maxTimer); clearTimeout(L.noSpeechTimer); clearTimeout(L.stopGuard);
    L.silenceTimer = L.maxTimer = L.noSpeechTimer = L.stopGuard = null;
  }

  function looksUnfinished(text) {
    const words = String(text || "").replace(/[.,!?؟]/g, " ").trim().split(/\s+/).filter(Boolean);
    if (words.length < 3) return true;
    const last = words[words.length - 1];
    return last.length <= 1 || CONNECTORS.has(last);
  }

  function finishListen(errCode) {
    if (!L || L.done) return;
    L.done = true;
    clearListenTimers();
    listening = false;
    setMic(false);
    const inp = $("gihariTextInput");
    const text = (L.acc || inp?.value || "").trim();
    const heard = L.heard;
    rec = null;
    L = null;
    if (inp) inp.value = "";
    if (errCode && errCode !== "no-speech" && errCode !== "aborted" && !text) { recordListen(errCode); return; }
    if (text) {
      // השהיה קצרצרה לשחרור ערוץ המיקרופון באנדרואיד והחזרת השמע לרמקול המדיה (מונע חסימת קול שאולי אחרי דיבור!)
      setTimeout(() => { unlockAudio(); submit(text); }, 120);
      return;
    }
    if (errCode !== "aborted") addMsg("bot", heard ? "לא הבנתי, נסה שוב." : "לא שמעתי כלום, נסה שוב.");
  }

  // "סיימתי" – עוצר את ההקלטה ושולח את מה שנצבר
  function finalizeListen() {
    if (!L || L.done) return;
    L.finalizing = true;
    clearTimeout(L.silenceTimer);
    try { rec?.stop(); } catch {}
    // גיבוי: אם onend לא הגיע
    L.stopGuard = setTimeout(() => finishListen(), 1500);
  }

  function armSilenceTimer() {
    if (!L) return;
    clearTimeout(L.silenceTimer);
    const text = joinText(L.acc, L.cur);
    L.silenceTimer = setTimeout(finalizeListen, looksUnfinished(text) ? SILENCE_PAUSE_MS : SILENCE_NORMAL_MS);
  }

  function startListenSession() {
    if (!L || L.done) return;
    try { rec?.abort(); } catch {}
    const me = new SR();
    rec = me;
    me.lang = "he-IL";
    me.interimResults = true;
    me.continuous = false;
    me.maxAlternatives = 1;
    let sessionFinal = "";
    me.onresult = (e) => {
      if (rec !== me || !L) return;
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) sessionFinal += t; else interim += t;
      }
      L.heard = true;
      L.cur = joinText(sessionFinal, interim);
      clearTimeout(L.noSpeechTimer);
      const inp = $("gihariTextInput");
      if (inp) inp.value = joinText(L.acc, L.cur);
      armSilenceTimer();
    };
    me.onerror = (e) => { if (rec === me && L) L.errCode = e?.error || "error"; };
    me.onend = () => {
      if (rec !== me || !L || L.done) return;
      // שומרים מה שנאמר בסשן הזה (גם אם נשאר רק interim)
      L.acc = joinText(L.acc, L.cur);
      L.cur = "";
      sessionFinal = "";
      if (L.finalizing) { finishListen(L.errCode); return; }
      const err = L.errCode;
      L.errCode = "";
      const fatal = err && err !== "no-speech" && err !== "aborted";
      if (fatal) { finishListen(err); return; }
      if (Date.now() - L.startedAt > MAX_LISTEN_MS) { finishListen(); return; }
      if (err === "no-speech" && !L.acc) { finishListen("no-speech"); return; }
      // הדפדפן סגר את ההאזנה מעצמו (נשימה/שקט קצר) – ממשיכים להאזין ומצטברים
      setTimeout(() => { if (L && !L.done && !L.finalizing) startListenSession(); }, 80);
    };
    try { me.start(); } catch { finishListen(); }
  }

  function listen() {
    if (busy) return;
    unlockAudio();
    if (recorder && recorder.state !== "inactive") { stopRecording(); return; }
    // לחיצה נוספת בזמן האזנה = "סיימתי" ושולחים (ולא התחלה מחדש)
    if (listening) { finalizeListen(); return; }
    stopSpeaking();
    if (!SR) { recordListen("הדפדפן לא תומך"); return; }
    L = { acc: "", cur: "", heard: false, finalizing: false, done: false, errCode: "", startedAt: Date.now() };
    listening = true;
    setMic(true);
    const mic = $("gihariMicBtn"); if (mic) mic.textContent = "⏹️ סיימתי";
    L.noSpeechTimer = setTimeout(() => { if (L && !L.heard) finalizeListen(); }, NO_SPEECH_MS);
    L.maxTimer = setTimeout(finalizeListen, MAX_LISTEN_MS);
    startListenSession();
  }

  function openShauliSettingsInApp() {
    stopAll();
    $("gihariModal")?.classList.add("hidden");
    $("btnHeaderSettings")?.click();
    setTimeout(() => {
      const card = $("settingsShauliCard");
      if (card) {
        card.open = true;
        try { card.scrollIntoView({ behavior: "smooth", block: "center" }); } catch {}
      }
    }, 120);
  }

  async function refreshModalVoiceStatusPill(runProbe = false) {
    const pill = $("gihariVoiceStatusPill");
    const st = window.ShauliTts;
    if (!pill || !st) return;
    if (!st.hasToken()) {
      pill.textContent = "🔑 חסר טוקן שאולי";
      pill.title = "לחץ להזנת טוקן שאולי בהגדרות (כרגע פועל קול גברי חלופי)";
      return;
    }
    if (!st.isEnabled()) {
      pill.textContent = "⏸️ שאולי מושהה";
      pill.title = "לחץ להפעלת קול שאולי בהגדרות";
      return;
    }
    if (runProbe) {
      pill.textContent = "🩺 בודק שאולי…";
      if (typeof st.resetCooldown === "function") st.resetCooldown();
      await st.checkHealth(2600);
    }
    const hs = typeof st.getLastHealthState === "function" ? st.getLastHealthState() : "unknown";
    if (hs === "online") {
      pill.textContent = "🎙️ שאולי מחובר ✅";
      pill.title = `שרת שאולי פעיל (${st.BASE_URL})`;
    } else if (hs === "offline") {
      pill.textContent = "⚠️ שרת שאולי כבוי";
      pill.title = `שרת שאולי (${st.BASE_URL}) כבוי או לא נגיש – לחץ להגדרות / בדיקה מחדש`;
    } else {
      pill.textContent = "🎙️ שאולי מוגדר";
      pill.title = "לחץ לבדיקת חיבור לשרת שאולי";
    }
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

    if (header && !$("gihariMuteBtn")) {
      const voicePill = document.createElement("button");
      voicePill.id = "gihariVoiceStatusPill";
      voicePill.type = "button";
      voicePill.className = "ghost-pill small";
      voicePill.style.marginRight = "auto";
      voicePill.style.marginLeft = "6px";
      voicePill.style.fontSize = "0.74rem";
      voicePill.onclick = async () => {
        if (!window.ShauliTts?.hasToken() || !window.ShauliTts?.isEnabled()) {
          openShauliSettingsInApp();
          return;
        }
        await refreshModalVoiceStatusPill(true);
        if (window.ShauliTts?.getLastHealthState?.() === "offline") {
          openShauliSettingsInApp();
        }
      };
      header.insertBefore(voicePill, header.lastElementChild);

      const muteBtn = document.createElement("button");
      muteBtn.id = "gihariMuteBtn";
      muteBtn.type = "button";
      muteBtn.className = "ghost-pill small";
      muteBtn.style.marginLeft = "8px";
      muteBtn.onclick = () => {
        unlockAudio();
        const next = !isMuted();
        setMuted(next);
        if (!next) speak("הקול שלי פעיל, אני שומע ומדבר.", null, true);
      };
      header.insertBefore(muteBtn, header.lastElementChild);
      renderMuteBtn();
      refreshModalVoiceStatusPill(false);
    }

    const row = document.createElement("div");
    row.className = "gihari-input-row";
    row.innerHTML =
      `<input id="gihariTextInput" type="text" dir="rtl" placeholder="דבר או הקלד פקודה…" autocomplete="off" />` +
      `<button id="gihariSendBtn" type="button" class="primary-pill small">שלח</button>` +
      `<button id="gihariUndoBtn" type="button" class="ghost-pill small hidden">↩️ בטל</button>`;
    log.parentNode.insertBefore(row, log);

    const chips = document.createElement("div");
    chips.className = "gihari-chips";
    [
      ["מה הלו\"ז להיום?", "מה הלו\"ז שלי להיום?"],
      ["סיכום כספים", "מה מצב הכספים וההוצאות שלנו החודש?"],
      ["בדוק בעיות", "בדוק אם יש בעיות ביומן או בכספים"],
      ["סדר לי את היום", "תסתכל על היום שלי ותציע איך לסדר אותו. אל תשנה כלום בלי לשאול."],
      ["🔎 חפש בגוגל", "__FOCUS_SEARCH__"],
      ["קניות", "מה יש ברשימת הקניות?"]
    ].forEach(([label, q]) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "ghost-pill small"; b.textContent = label;
      b.onclick = () => {
        unlockAudio();
        if (q === "__FOCUS_SEARCH__") {
          const inp = $("gihariTextInput");
          if (inp) { inp.value = "תחפש לי בגוגל "; inp.focus(); }
          return;
        }
        submit(q);
      };
      chips.appendChild(b);
    });
    row.parentNode.insertBefore(chips, row);

    $("gihariSendBtn").onclick = () => { unlockAudio(); const i = $("gihariTextInput"); const t = i.value; i.value = ""; submit(t); };
    $("gihariTextInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("gihariSendBtn").click(); } });
    $("gihariUndoBtn").onclick = async () => {
      unlockAudio();
      const r = await window.GihariTools.undoLast();
      addMsg("action", "↩️ " + esc(r.message));
      speak(r.message);
      updateUndoBtn();
    };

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

  // ---------- קול שאולי (שרת דיבור אישי – Tailscale HTTPS) ----------
  function updateShauliSettingsStatus(customMsg = null) {
    const st = window.ShauliTts;
    if (!st) return;
    const hasTok = st.hasToken();
    const active = st.isActive();
    const badge = $("shauliTtsBadge");
    if (badge) {
      badge.textContent = active ? "שאולי פעיל ✅" : (hasTok ? "מושהה" : "לא הוגדר");
      badge.classList.toggle("is-connected", active);
    }
    const tog = $("shauliEnabledToggle");
    if (tog) tog.checked = st.isEnabled();
    const persistCb = $("shauliPersistToggle");
    if (persistCb) persistCb.checked = st.isPersistEnabled();
    const statusEl = $("shauliTtsStatus");
    if (statusEl) {
      if (customMsg !== null) {
        statusEl.textContent = customMsg;
      } else if (active) {
        statusEl.textContent = st.isPersistEnabled()
          ? "✅ קול שאולי מחובר ומופעל (הטוקן שמור במכשיר זה בלבד, לא בענן)."
          : "✅ קול שאולי פעיל להפעלה הנוכחית בלבד (בזיכרון).";
      } else if (hasTok) {
        statusEl.textContent = "⏸️ יש טוקן שמור, אך קול שאולי כבוי כרגע – הפעל את המתג למעלה.";
      } else {
        statusEl.textContent = "הדבק את טוקן הגישה של שאולי ולחץ שמור. בזמן ניתוק יופעל קול גיבוי אוטומטית.";
      }
    }
  }

  function initShauliSettingsBox() {
    const card = $("settingsShauliCard");
    if (!card || card.dataset.bound || !window.ShauliTts) return;
    card.dataset.bound = "1";
    const inp = $("shauliTokenInput");
    const urlInp = $("shauliUrlInput");
    const persistCb = $("shauliPersistToggle");
    const enabledCb = $("shauliEnabledToggle");
    if (urlInp && typeof window.ShauliTts.getBaseUrl === "function") {
      urlInp.value = window.ShauliTts.getBaseUrl();
    }
    if (inp && window.ShauliTts.hasToken()) {
      inp.placeholder = "טוקן שמור (הדבק כאן כדי להחליף)";
    }
    updateShauliSettingsStatus();

    const saveUrlIfPresent = () => {
      if (urlInp && typeof window.ShauliTts.setBaseUrl === "function") {
        urlInp.value = window.ShauliTts.setBaseUrl(urlInp.value);
      }
    };
    urlInp?.addEventListener("change", () => {
      saveUrlIfPresent();
      updateShauliSettingsStatus(`🔗 כתובת שרת עודכנה: ${window.ShauliTts.BASE_URL}`);
    });

    enabledCb?.addEventListener("change", () => {
      window.ShauliTts.setEnabled(Boolean(enabledCb.checked));
      updateShauliSettingsStatus();
      try { showToast(enabledCb.checked ? "🎙️ קול שאולי הופעל" : "קול שאולי הושהה", 2000); } catch {}
    });

    persistCb?.addEventListener("change", () => {
      const curTok = (inp?.value || "").trim() || window.ShauliTts.getToken();
      if (curTok) {
        window.ShauliTts.setToken(curTok, { persist: Boolean(persistCb.checked) });
      } else {
        try { localStorage.setItem("bnapp_shauli_token_persist", persistCb.checked ? "1" : "0"); } catch {}
      }
      updateShauliSettingsStatus();
    });

    $("shauliTokenSave")?.addEventListener("click", () => {
      saveUrlIfPresent();
      const val = (inp?.value || "").trim();
      if (!val) {
        if (window.ShauliTts.hasToken()) {
          updateShauliSettingsStatus(`✅ כתובת השרת נשמרה (${window.ShauliTts.BASE_URL})`);
          try { showToast("✅ כתובת שרת שאולי נשמרה"); } catch {}
          return;
        }
        try { showToast("הדבק תחילה את טוקן הגישה של שאולי"); } catch {}
        return;
      }
      const persist = persistCb ? Boolean(persistCb.checked) : true;
      window.ShauliTts.setToken(val, { persist });
      if (inp) {
        inp.value = "";
        inp.placeholder = "טוקן שמור (הדבק כאן כדי להחליף)";
      }
      updateShauliSettingsStatus();
      try { showToast("✅ טוקן שאולי נשמר – לחץ 'בדוק קול שאולי' לשמוע!", 2800); } catch {}
    });

    $("shauliTokenClear")?.addEventListener("click", () => {
      window.ShauliTts.stop();
      window.ShauliTts.clearToken();
      if (inp) {
        inp.value = "";
        inp.placeholder = "הדבק טוקן גישה לשאולי (Bearer Token)";
      }
      updateShauliSettingsStatus("🗑️ הטוקן נמחק מהמכשיר.");
      try { showToast("טוקן שאולי נמחק", 2000); } catch {}
    });

    $("shauliHealthBtn")?.addEventListener("click", async () => {
      saveUrlIfPresent();
      updateShauliSettingsStatus("🩺 בודק זמינות שרת (/health)...");
      const res = await window.ShauliTts.checkHealth(4500);
      updateShauliSettingsStatus(res.ok ? `✅ ${res.message}` : `⚠️ ${res.message}`);
      refreshModalVoiceStatusPill(false);
    });

    $("shauliTestBtn")?.addEventListener("click", async () => {
      unlockAudio();
      saveUrlIfPresent();
      const typed = (inp?.value || "").trim();
      if (typed) {
        window.ShauliTts.setToken(typed, { persist: persistCb ? Boolean(persistCb.checked) : true });
        inp.value = "";
        inp.placeholder = "טוקן שמור (הדבק כאן כדי להחליף)";
      }
      if (!window.ShauliTts.hasToken()) {
        updateShauliSettingsStatus("⚠️ חסר טוקן גישה – הדבק טוקן ולחץ שמור.");
        try { showToast("הזן קודם טוקן גישה של שאולי"); } catch {}
        return;
      }
      updateShauliSettingsStatus("🎙️ שולח בקשת בדיקה לשרת שאולי...");
      const ok = await window.ShauliTts.speak(
        "אהלן, כאן שאולי. החיבור לאפליקציית התזכורות עובד מצוין!",
        {
          onEnded: () => updateShauliSettingsStatus("✅ קול שאולי פועל חלק!"),
          onError: (err) => {
            const msg = err?.userMessage || err?.message || "שגיאה בהשמעה";
            updateShauliSettingsStatus(`⚠️ ${msg}`);
          }
        }
      );
      if (ok) updateShauliSettingsStatus("✅ קול שאולי פועל חלק!");
    });

    $("shauliStopBtn")?.addEventListener("click", () => {
      window.ShauliTts.stop();
      stopSpeaking();
      updateShauliSettingsStatus("⏹️ השמעה הופסקה.");
    });
  }

  // ---------- אופי וסגנון דיבור מותאם אישית של ג'יחרי (Custom Prompt) ----------
  function updatePersonaSettingsStatus() {
    if (!window.GihariAgent) return;
    const p = window.GihariAgent.getCustomPersona();
    const ta = $("gihariPersonaInput");
    if (ta && document.activeElement !== ta) ta.value = p;
    const badge = $("gihariPersonaBadge");
    if (badge) {
      badge.textContent = p ? "מותאם אישית ✅" : "ברירת מחדל";
      badge.classList.toggle("is-connected", !!p);
    }
    const statusEl = $("gihariPersonaStatus");
    if (statusEl) {
      statusEl.textContent = p
        ? `✅ אופי מותאם פעיל (${p.length} תווים) – כל תשובה של ג'יחרי תעבור דרך הפרומפט הזה.`
        : "כרגע ג'יחרי מדבר בסגנון הרגיל. אפשר לכתוב כאן כל אופי וסגנון דיבור שתרצה.";
    }
  }

  function initPersonaSettingsBox() {
    const card = $("settingsGihariPersonaCard");
    if (!card || card.dataset.bound || !window.GihariAgent) return;
    card.dataset.bound = "1";
    const ta = $("gihariPersonaInput");
    updatePersonaSettingsStatus();

    const syncPersonaToCloud = (val) => {
      try {
        if (typeof window._saveGihariPersonaToFirebase === "function") {
          window._saveGihariPersonaToFirebase(val);
        }
      } catch {}
    };

    $("gihariPersonaSave")?.addEventListener("click", () => {
      const saved = window.GihariAgent.setCustomPersona(ta?.value || "");
      syncPersonaToCloud(saved);
      updatePersonaSettingsStatus();
      try { showToast(saved ? "🎭 אופי הדיבור של ג'יחרי נשמר!" : "אופי הדיבור אופס לברירת מחדל", 2500); } catch {}
    });

    $("gihariPersonaReset")?.addEventListener("click", () => {
      window.GihariAgent.setCustomPersona("");
      if (ta) ta.value = "";
      syncPersonaToCloud("");
      updatePersonaSettingsStatus();
      try { showToast("אופי הדיבור אופס לברירת מחדל", 2200); } catch {}
    });
  }

  // ---------- כתובות בית/עבודה לחישוב נסיעות ----------
  function updateTravelPlacesStatus() {
    const tr = window.BNTravel;
    if (!tr) return;
    const home = tr.getHomeAddr();
    const s = $("travelPlacesStatus");
    if (s) s.textContent = home ? `✅ בית: ${home} • עבודה: ${tr.getWork()}` : "⚠️ חסרה כתובת בית – בלעדיה אי אפשר לחשב נסיעות";
    const b = $("travelPlacesBadge");
    if (b) { b.textContent = home ? "מוגדר ✅" : "חסר בית"; b.classList.toggle("is-connected", !!home); }
  }

  function initTravelPlacesBox() {
    const card = $("settingsTravelPlacesCard");
    if (!card || card.dataset.bound || !window.BNTravel) return;
    card.dataset.bound = "1";
    const hi = $("travelHomeAddrInput"), wi = $("travelWorkAddrInput");
    if (hi) hi.value = window.BNTravel.getHome() || "";
    if (wi) wi.value = window.BNTravel.getWork() || "";
    updateTravelPlacesStatus();
    $("travelPlacesSave")?.addEventListener("click", async () => {
      window.BNTravel.setHome((hi?.value || "").trim());
      window.BNTravel.setWork((wi?.value || "").trim());
      updateTravelPlacesStatus();
      try { showToast("🚗 כתובות נשמרו – מחשב נסיעות…"); } catch {}
      const r = await window.BNTravel.autoPlanRange(14);
      try { showToast(`🚗 עודכנו ${r.changed || 0} אירועים עם זמני נסיעה`); } catch {}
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

  // ---------- תיבת אישור מעוצבת ----------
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
    if (L) { clearListenTimers(); L.done = true; L = null; }
    listening = false;
    const dead = rec; rec = null;
    try { dead?.abort(); } catch {}
    try { if (recorder) { recorder.onstop = null; stopRecording(); recStream?.getTracks().forEach((t) => t.stop()); recorder = null; } } catch {}
    stopSpeaking();
    setMic(false);
  }

  function updateUndoBtn() {
    $("gihariUndoBtn")?.classList.toggle("hidden", !window.GihariTools.canUndo());
  }

  // ---------- עטיפת הפונקציות הקיימות של app.js ----------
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
        refreshModalVoiceStatusPill(true);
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

  function openAndListen() {
    try { unlockAudio(); } catch {}
    try { if (typeof openGihariModal === "function") openGihariModal(); } catch {}
    setTimeout(() => {
      try { if (!listening) listen(); } catch {}
    }, 350);
  }

  function initGihariShortcutBtn() {
    const btn = $("btnPinGihariShortcut");
    if (!btn || btn._boundShortcut) return;
    btn._boundShortcut = true;
    btn.addEventListener("click", () => {
      try {
        if (window.AndroidBridge && typeof window.AndroidBridge.requestPinGihariShortcut === "function") {
          const ok = window.AndroidBridge.requestPinGihariShortcut();
          if (ok) return;
        }
      } catch {}
      try {
        if (typeof showToast === "function") {
          showToast("להצמדת קיצור \"ג'יחרי\" במסך הבית, התקן את BNAPP.apk v4.0.2 (או לחץ לחיצה ארוכה על אייקון האפליקציה)", 4500);
        } else {
          alert("להצמדת קיצור \"ג'יחרי\" במסך הבית, התקן את עדכון BNAPP.apk v4.0.2 שבראש מסך ההגדרות (ואז לחץ שוב כאן).");
        }
      } catch {}
    });
  }

  function checkAutoLaunchGihari() {
    try {
      const params = new URLSearchParams(window.location.search || "");
      if (params.get("action") === "gihari") {
        params.delete("action");
        const cleanQs = params.toString();
        const nextUrl = window.location.pathname + (cleanQs ? `?${cleanQs}` : "") + (window.location.hash || "");
        try { window.history.replaceState({}, "", nextUrl); } catch {}
        setTimeout(openAndListen, 600);
      }
    } catch {}
  }

  function init() {
    if ("speechSynthesis" in window) { try { window.speechSynthesis.getVoices(); } catch {} }
    wrapExisting();
    initSettingsAiBox();
    initShauliSettingsBox();
    initPersonaSettingsBox();
    initTravelPlacesBox();
    initGihariShortcutBtn();
    buildFab();
    checkAutoLaunchGihari();
    setTimeout(scanProblems, 4000);
    setInterval(scanProblems, 5 * 60 * 1000);
  }

  window.bnappConfirm = showCustomConfirm;
  window.openGihariFromShortcut = openAndListen;
  window.GihariUI = {
    confirm: showCustomConfirm,
    submit,
    speak,
    stopSpeaking,
    openAndListen,
    openAiSettings: openAiSettingsInApp,
    refreshPersonaUI: updatePersonaSettingsStatus
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(init, 0));
  else setTimeout(init, 0);
})();
