// BNAPP – תכנון כביסה שבועי חכם
// 3 פעמים בשבוע, 60 דק' כל פעם (3 שעות במצטבר), לא באותו יום. האירוע שייך לננה.
// העדפה: א׳ ג׳ ה׳. אחר כך ו׳ (עד שעתיים לפני כניסת שבת), ב׳/ד׳, ובמוצאי שבת (שעתיים אחרי צאת שבת).
// ההצעה מופיעה לננה (במוצאי שבת – בתוך חלון "שבת בבית?" של תכנון שבוע). אם אין תגובה תוך שעה וחצי –
// היא עוברת לבנימין. אם גם הוא לא מגיב תוך שעה וחצי – נקבעת אוטומטית.
// נתיב חדש ב-Firebase בלבד: settings/laundryPlans/{weekStartKey}. אירועים נכתבים ל-events/{dateKey}/{id}.
// דורש את app.js (state, db, ref, update, parseMinutes, getDailyRoutineSpecsForDay ...).
(function () {
  "use strict";

  const PLAN_PATH = "settings/laundryPlans";
  const SESSIONS_PER_WEEK = 3;
  const SESSION_MIN = 60;
  const EARLIEST_START = 7 * 60 + 30;   // אחרי השינה
  const LATEST_END = 23 * 60 + 30;      // עד השינה
  const SHABBAT_BUFFER_MIN = 120;       // שעתיים לפני/אחרי שבת
  const STAGE_TIMEOUT_MS = 90 * 60 * 1000; // שעה וחצי לכל שלב
  const STAGES = ["nana", "binyamin", "auto"];
  const STAGE_NAMES = { nana: "ננה", binyamin: "בנימין" };
  const DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
  const DAY_BASE_SCORE = { 0: 0, 2: 0, 4: 0, 5: 1, 1: 2, 3: 2, 6: 3 };

  let plans = {};
  let plansLoaded = false;
  let busy = false;

  // ---------- עזרי זמן ----------
  function nowIL() {
    try {
      return new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Jerusalem" }));
    } catch (e) { return new Date(); }
  }
  function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function sundayOf(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - x.getDay()); return x; }
  function minsOfDate(d) { return d.getHours() * 60 + d.getMinutes(); }
  function uid() {
    try { if (crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    return "id" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  // תחילת השבוע המתוכנן: במוצאי שבת (אחרי צאת שבת) → ראשון הבא, אחרת השבוע הנוכחי.
  async function getPlanningWeekStart() {
    const now = nowIL();
    let start = sundayOf(now);
    if (now.getDay() === 6) {
      let afterHavdalah = now.getHours() >= 19;
      try {
        const sh = await ensureShabbatForWeek(addDays(now, -1));
        if (sh && sh.havdalah) afterHavdalah = new Date() >= sh.havdalah;
      } catch (e) {}
      if (afterHavdalah) start = addDays(start, 7);
    }
    return start;
  }

  // ---------- חלונות פנויים (מנקודת המבט של ננה, שאליה שייכת הכביסה) ----------
  function isLaundryEvent(ev) {
    return !!ev && /כביסה/.test(String(ev.title || ""));
  }

  function getBusyIntervals(date) {
    const dk = dateKeyFromDate(date);
    const out = [];
    const push = (s, e) => {
      if (s === null || s === undefined) return;
      if (e === null || e === undefined) e = s + 60;
      else if (e <= s) e = 1440;
      out.push([s, Math.min(e, 1440)]);
    };
    try {
      getDailyRoutineSpecsForDay(date.getDay(), dk).forEach((sp) => {
        if (sp.owner !== "binyamin") push(parseMinutes(sp.startTime), parseMinutes(sp.endTime));
      });
    } catch (e) {}
    if (date.getDay() === 5) push(13 * 60 + 30, 15 * 60 + 30); // הכנת אוכל לשבת (שבת בבית)
    const dayEvents = (state.cache.events && state.cache.events[dk]) || {};
    Object.values(dayEvents).forEach((ev) => {
      if (!ev || !ev.startTime) return;
      if (typeof isDefaultEvent === "function" && isDefaultEvent(ev)) return;
      if (ev.statCategory === "זמן פנוי") return;
      if (typeof isEventRelevantForUser === "function" && !isEventRelevantForUser(ev, "nana")) return;
      push(parseMinutes(ev.startTime), parseMinutes(ev.endTime));
    });
    return out;
  }

  function freeWindows(lo, hi, busyList) {
    const merged = busyList.slice().sort((a, b) => a[0] - b[0]);
    const wins = [];
    let cur = lo;
    for (const [s, e] of merged) {
      if (e <= cur) continue;
      if (s > cur) wins.push([cur, Math.min(s, hi)]);
      cur = Math.max(cur, e);
      if (cur >= hi) break;
    }
    if (cur < hi) wins.push([cur, hi]);
    return wins.filter(([a, b]) => b - a >= SESSION_MIN);
  }

  async function dayBounds(date, now) {
    const dow = date.getDay();
    let lo = EARLIEST_START;
    let hi = LATEST_END;
    if (dow === 5 || dow === 6) {
      let sh = null;
      try { sh = await ensureShabbatForWeek(dow === 5 ? date : addDays(date, -1)); } catch (e) {}
      if (dow === 5) {
        const candle = sh && sh.candle ? minsOfDate(sh.candle) : 16 * 60 + 30;
        hi = Math.min(hi, candle - SHABBAT_BUFFER_MIN);
      } else {
        const hav = sh && sh.havdalah ? minsOfDate(sh.havdalah) : 19 * 60 + 30;
        lo = Math.max(lo, hav + SHABBAT_BUFFER_MIN);
      }
    } else if (typeof getDaySacredClassification === "function") {
      try { if (getDaySacredClassification(date).isNoWorkDay) return null; } catch (e) {}
    }
    if (dateKeyFromDate(date) === dateKeyFromDate(now)) lo = Math.max(lo, Math.ceil((minsOfDate(now) + 30) / 15) * 15);
    return hi - lo >= SESSION_MIN ? [lo, hi] : null;
  }

  function prefStart(dow) { return dow === 5 ? 9 * 60 : 19 * 60 + 15; }

  function startInWindow(win, dow) {
    if (dow === 6) return win[0];
    const raw = Math.max(win[0], Math.min(prefStart(dow), win[1] - SESSION_MIN));
    const rounded = Math.round(raw / 15) * 15;
    return rounded >= win[0] && rounded + SESSION_MIN <= win[1] ? rounded : raw;
  }

  function combos(arr, k) {
    if (k === 0) return [[]];
    if (arr.length < k) return [];
    return combos(arr.slice(1), k - 1).map((r) => [arr[0], ...r]).concat(combos(arr.slice(1), k));
  }

  async function buildProposal(weekStart) {
    const now = nowIL();
    const todayKey = dateKeyFromDate(now);
    const existingDays = [];
    const candidates = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(weekStart, i);
      const dk = dateKeyFromDate(d);
      if (dk < todayKey) continue;
      const dayEvents = (state.cache.events && state.cache.events[dk]) || {};
      if (Object.values(dayEvents).some(isLaundryEvent)) { existingDays.push(d.getDay()); continue; }
      const bounds = await dayBounds(d, now);
      if (!bounds) continue;
      const wins = freeWindows(bounds[0], bounds[1], getBusyIntervals(d));
      if (!wins.length) continue;
      const dow = d.getDay();
      const starts = wins.map((w) => startInWindow(w, dow));
      starts.sort((a, b) => Math.abs(a - prefStart(dow)) - Math.abs(b - prefStart(dow)));
      candidates.push({ dow, dateKey: dk, startMin: starts[0] });
    }
    const need = Math.max(0, SESSIONS_PER_WEEK - existingDays.length);
    if (!need || !candidates.length) return { sessions: [], existing: existingDays.length };

    const penalty = (days) => {
      let p = 0;
      for (let i = 0; i < days.length; i++) {
        p += DAY_BASE_SCORE[days[i]] ?? 3;
        for (let j = i + 1; j < days.length; j++) if (Math.abs(days[i] - days[j]) < 2) p += 5;
      }
      return p;
    };
    let sets = [];
    for (let k = Math.min(need, candidates.length); k >= 1 && !sets.length; k--) sets = combos(candidates, k);
    let best = null;
    for (const set of sets) {
      const score = penalty(set.map((c) => c.dow).concat(existingDays)) - set.length * 10;
      if (!best || score < best.score) best = { score, set };
    }
    const sessions = best.set
      .slice()
      .sort((a, b) => a.dateKey.localeCompare(b.dateKey))
      .map((c) => ({
        id: uid(),
        dateKey: c.dateKey,
        startTime: minutesToTime(c.startMin),
        endTime: minutesToTime(c.startMin + SESSION_MIN)
      }));
    return { sessions, existing: existingDays.length };
  }

  // ---------- כתיבה ל-Firebase ----------
  async function createLaundryEvents(weekKey, sessions) {
    const nowIso = new Date().toISOString();
    const updates = {};
    sessions.forEach((s, i) => {
      const id = `laundry_${weekKey}_${i + 1}`;
      const ev = {
        _id: id,
        type: "event",
        owner: "nana",
        title: "🧺 כביסה",
        startTime: s.startTime,
        endTime: s.endTime,
        dateKey: s.dateKey,
        statCategory: "תחזוקת בית",
        createdAt: nowIso,
        updatedAt: nowIso
      };
      updates[`events/${s.dateKey}/${id}`] = ev;
      if (!state.cache.events[s.dateKey]) state.cache.events[s.dateKey] = {};
      state.cache.events[s.dateKey][id] = ev;
    });
    await update(ref(db), updates);
  }

  async function confirmPlan(weekKey, sessions, by) {
    try {
      await createLaundryEvents(weekKey, sessions);
      await update(ref(db, `${PLAN_PATH}/${weekKey}`), {
        status: "confirmed",
        sessions,
        decidedBy: by,
        updatedAt: Date.now()
      });
      showToast("🧺 הכביסה נקבעה");
      try { if (typeof renderAll === "function") renderAll(); } catch (e) {}
      return true;
    } catch (e) {
      console.warn("laundry confirm failed", e);
      showToast("שגיאה בשמירת הכביסה, ננסה שוב");
      return false;
    }
  }

  async function advanceStage(weekKey, plan) {
    const idx = STAGES.indexOf(plan.stage);
    const next = STAGES[idx + 1];
    if (!next) return;
    try {
      const res = await db.ref(`${PLAN_PATH}/${weekKey}`).transaction((cur) => {
        if (!cur || cur.status !== "pending" || cur.stage !== plan.stage) return undefined;
        cur.stage = next;
        cur.stageStartedAt = Date.now();
        cur.updatedAt = Date.now();
        return cur;
      });
      if (res && res.committed && next === "auto") {
        await confirmPlan(weekKey, res.snapshot.val().sessions || [], "auto");
      }
    } catch (e) { console.warn("laundry advance failed", e); }
  }

  // force=true: נקרא מתוך חלון "תכנון שבוע" של מוצאי שבת.
  // בשבת עצמה (בלי force) לא יוצרים הצעה – היא נוצרת רק כשחלון התכנון נפתח; בשאר הימים – השלמה אוטומטית.
  async function ensurePlanForWeek(force) {
    if (busy || !db || !plansLoaded || !state.eventsLoaded) return;
    busy = true;
    try {
      if (nowIL().getDay() === 6 && force !== true) return;
      const ws = await getPlanningWeekStart();
      const weekKey = dateKeyFromDate(ws);
      const plan = plans[weekKey];
      if (!plan) {
        const proposal = await buildProposal(ws);
        if (!proposal.sessions.length) return;
        const now = Date.now();
        const fresh = {
          weekStart: weekKey,
          status: "pending",
          stage: "nana",
          stageStartedAt: now,
          createdAt: now,
          updatedAt: now,
          sessions: proposal.sessions
        };
        const res = await db.ref(`${PLAN_PATH}/${weekKey}`).transaction((cur) => (cur ? undefined : fresh));
        if (res && res.snapshot) plans[weekKey] = res.snapshot.val() || plans[weekKey];
        return;
      }
      if (plan.status === "pending" && Date.now() - (plan.stageStartedAt || 0) > STAGE_TIMEOUT_MS) {
        await advanceStage(weekKey, plan);
      }
    } catch (e) {
      console.warn("laundry planner error", e);
    } finally {
      busy = false;
      maybeShowModal();
    }
  }

  async function ensurePlanNow() {
    // ממתין לטעינת הנתונים (עד ~6 שניות) ואז יוצר הצעה אם אין
    for (let i = 0; i < 12 && !(plansLoaded && state.eventsLoaded); i++) await new Promise((r) => setTimeout(r, 500));
    while (busy) await new Promise((r) => setTimeout(r, 200));
    await ensurePlanForWeek(true);
  }

  // ---------- ממשק ----------
  function injectStyle() {
    if (document.getElementById("laundryPlannerStyle")) return;
    const st = document.createElement("style");
    st.id = "laundryPlannerStyle";
    st.textContent = `
      #laundryPlanOverlay{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99999;display:flex;align-items:flex-end;justify-content:center;direction:rtl}
      #laundryPlanSheet{background:#fff;color:#1f2937;width:100%;max-width:480px;border-radius:20px 20px 0 0;padding:18px 16px calc(18px + env(safe-area-inset-bottom));box-shadow:0 -8px 30px rgba(0,0,0,.25);font-family:inherit}
      .lp-box h3{margin:0 0 4px;font-size:1.1rem}
      .lp-box .lp-sub{margin:0 0 10px;font-size:.85rem;opacity:.7}
      .lp-box{direction:rtl;text-align:right}
      .lp-embed{border-top:1px solid rgba(127,127,127,.35);margin-top:10px;padding-top:10px}
      .lp-row{display:flex;gap:8px;align-items:center;margin-bottom:8px;background:rgba(127,127,127,.15);border-radius:12px;padding:8px}
      .lp-row select,.lp-row input{font:inherit;padding:7px;border-radius:8px;border:1px solid #d1d5db;background:#fff;color:#111}
      .lp-row select{flex:1;min-width:0}
      .lp-end{font-size:.8rem;opacity:.7;white-space:nowrap}
      .lp-actions{display:flex;gap:8px;margin-top:10px}
      .lp-actions button{flex:1;padding:12px 8px;border:0;border-radius:12px;font:inherit;font-weight:700;cursor:pointer}
      .lp-ok{background:#16a34a;color:#fff}
      .lp-skip{background:#e5e7eb;color:#374151}
      .lp-later{background:transparent;color:inherit;opacity:.7;flex:0 0 auto!important;padding:12px 10px!important}
    `;
    document.head.appendChild(st);
  }

  function closeModal() {
    const o = document.getElementById("laundryPlanOverlay");
    if (o) o.remove();
  }

  function getPendingPlanForCurrentUser() {
    const cu = state.currentUser;
    const entry = Object.entries(plans).find(([, p]) => p && p.status === "pending" && p.stage === cu);
    return entry ? { weekKey: entry[0], plan: entry[1] } : null;
  }

  function isShabbatHomeModalOpen() {
    const m = document.getElementById("shabbatHomeModal");
    return !!(m && !m.classList.contains("hidden"));
  }

  function maybeShowModal() {
    try {
      if (document.getElementById("laundryPlanOverlay")) return;
      if (isShabbatHomeModalOpen()) return; // ננה רואה את זה בתוך חלון "שבת בבית?"
      const found = getPendingPlanForCurrentUser();
      if (!found) return;
      const dismissKey = `laundryDismiss_${found.weekKey}_${found.plan.stage}`;
      if (sessionStorage.getItem(dismissKey)) return;
      injectStyle();
      const overlay = document.createElement("div");
      overlay.id = "laundryPlanOverlay";
      overlay.innerHTML = '<div id="laundryPlanSheet" role="dialog" aria-modal="true"><div class="lp-box"></div></div>';
      document.body.appendChild(overlay);
      mountEditor(overlay.querySelector(".lp-box"), found.weekKey, found.plan, {
        dismissKey,
        onFinish: closeModal
      });
    } catch (e) { console.warn("laundry modal error", e); }
  }

  // נטען לתוך חלון "שבת בבית?" (תכנון שבוע במוצאי שבת)
  function mountEmbedded(container) {
    try {
      if (!container) return;
      container.innerHTML = "";
      const found = getPendingPlanForCurrentUser();
      if (!found) return;
      injectStyle();
      container.classList.add("lp-embed");
      const box = document.createElement("div");
      box.className = "lp-box";
      container.appendChild(box);
      mountEditor(box, found.weekKey, found.plan, {
        dismissKey: null,
        onFinish: () => { container.innerHTML = ""; }
      });
    } catch (e) { console.warn("laundry embed error", e); }
  }

  function mountEditor(root, weekKey, plan, opts) {
    const ws = parseDateKey(weekKey);
    const dayOptions = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(ws, i);
      dayOptions.push({ key: dateKeyFromDate(d), label: `יום ${DAY_NAMES[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}` });
    }
    const rows = (plan.sessions || []).map((s, i) => `
      <div class="lp-row" data-i="${i}">
        <select class="lp-day">${dayOptions.map((o) => `<option value="${o.key}"${o.key === s.dateKey ? " selected" : ""}>${o.label}</option>`).join("")}</select>
        <input class="lp-time" type="time" step="900" value="${s.startTime}">
        <span class="lp-end"></span>
      </div>`).join("");
    const next = STAGES[STAGES.indexOf(plan.stage) + 1];
    const skipLabel = next === "auto" ? "לא מתאים – קבע אוטומטית" : `לא מתאים – שאל את ${STAGE_NAMES[next] || ""}`;
    root.innerHTML = `
      <h3>🧺 כביסה השבוע (ננה)</h3>
      <p class="lp-sub">${SESSIONS_PER_WEEK} כביסות של ${SESSION_MIN} דק' (3 שעות במצטבר). אפשר לשנות יום/שעה ואז לאשר. ${plan.stage === "binyamin" ? "ננה לא הגיבה – תורך." : ""}</p>
      ${rows || '<p class="lp-sub">לא נמצא זמן פנוי השבוע.</p>'}
      <div class="lp-actions">
        <button class="lp-ok" type="button">✅ אשר כביסה</button>
        <button class="lp-skip" type="button">${skipLabel}</button>
        ${opts.dismissKey ? '<button class="lp-later" type="button">אחר כך</button>' : ""}
      </div>`;

    const refreshEnds = () => {
      root.querySelectorAll(".lp-row").forEach((row) => {
        const t = parseMinutes(row.querySelector(".lp-time").value);
        row.querySelector(".lp-end").textContent = t === null ? "" : `עד ${minutesToTime(t + SESSION_MIN)}`;
      });
    };
    refreshEnds();
    root.addEventListener("input", refreshEnds);

    const later = root.querySelector(".lp-later");
    if (later) later.onclick = () => { sessionStorage.setItem(opts.dismissKey, "1"); opts.onFinish(); };
    root.querySelector(".lp-skip").onclick = async () => { opts.onFinish(); await advanceStage(weekKey, plan); };
    root.querySelector(".lp-ok").onclick = async () => {
      const sessions = Array.from(root.querySelectorAll(".lp-row")).map((row, i) => {
        const startMin = parseMinutes(row.querySelector(".lp-time").value);
        const st = startMin === null ? 1155 : startMin;
        return {
          id: (plan.sessions[i] && plan.sessions[i].id) || uid(),
          dateKey: row.querySelector(".lp-day").value,
          startTime: minutesToTime(st),
          endTime: minutesToTime(st + SESSION_MIN)
        };
      });
      if (!sessions.length) { opts.onFinish(); return; }
      if (new Set(sessions.map((s) => s.dateKey)).size < sessions.length) {
        showToast("אין לשים שתי כביסות באותו יום");
        return;
      }
      const clash = sessions.some((s) => {
        const a = parseMinutes(s.startTime), b = a + SESSION_MIN;
        return getBusyIntervals(parseDateKey(s.dateKey)).some(([x, y]) => a < y && x < b);
      });
      if (clash && !window.confirm("יש חפיפה עם אירוע אחר. לשמור בכל זאת?")) return;
      opts.onFinish();
      await confirmPlan(weekKey, sessions, state.currentUser);
    };
  }

  // ---------- אתחול ----------
  function init() {
    window.BNAPPLaundry = { ensurePlanNow, mountEmbedded };
    if (!db) return;
    try {
      db.ref(PLAN_PATH).on("value", (snap) => {
        plans = snap.val() || {};
        plansLoaded = true;
        maybeShowModal();
        ensurePlanForWeek();
      }, (err) => console.warn("laundry plans listener", err));
    } catch (e) { console.warn("laundry init failed", e); }
    setInterval(() => ensurePlanForWeek(), 60 * 1000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) ensurePlanForWeek(); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
