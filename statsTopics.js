/* =====================================================================
   statsTopics.js – סטטיסטיקת זמן לפי נושא ולפי משימה (יום/שבוע/חודש/שנה)
   - קריאה בלבד: מחשב מקומית מתוך state.cache.events (Offline-First).
   - אין שום שאילתה/כתיבה ל-Firebase.
   - נטען אחרי app.js ומשתמש בפונקציות/state הגלובליים שלו.
   ===================================================================== */
(function () {
  "use strict";

  const TZ = "Asia/Jerusalem";
  const GENERAL = "כללי / ללא נושא";
  const LS_KEY = "bnapp_stats_topics_prefs";
  const MAX_EVENT_MINUTES = 7 * 1440; // הגנה מנתונים שגויים

  const ui = {
    ready: false,
    active: false,
    period: "day",   // day | week | month | year
    cal: "greg",     // greg | heb (רלוונטי לחודש/שנה)
    mode: "topics",  // topics | tasks
    refKey: null,
    lastOpenDay: null,
    search: "",
    version: 0,
    cache: new Map()
  };

  /* ---------- עזרי כלליים ---------- */
  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
      if (["day", "week", "month", "year"].includes(p.period)) ui.period = p.period;
      if (["greg", "heb"].includes(p.cal)) ui.cal = p.cal;
      if (["topics", "tasks"].includes(p.mode)) ui.mode = p.mode;
    } catch {}
  }
  function savePrefs() {
    try { localStorage.setItem(LS_KEY, JSON.stringify({ period: ui.period, cal: ui.cal, mode: ui.mode })); } catch {}
  }

  function todayKey() {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    } catch {
      return dateKeyFromDate(new Date());
    }
  }
  const isKey = (k) => typeof k === "string" && /^\d{4}-\d{2}-\d{2}$/.test(k);
  function addDays(dk, n) {
    const d = parseDateKey(dk); // צהריים מקומי – חסין למעברי שעון
    d.setDate(d.getDate() + n);
    return dateKeyFromDate(d);
  }

  function fmtDuration(mins) {
    mins = Math.max(0, Math.round(mins));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h && m) return `${h === 1 ? "שעה" : h + " שעות"} ו-${m} דק'`;
    if (h) return h === 1 ? "שעה אחת" : `${h} שעות`;
    return `${m} דק'`;
  }
  function fmtPct(p) {
    return (p >= 10 ? Math.round(p) : Math.round(p * 10) / 10) + "%";
  }
  const minToStr = (m) => {
    const x = ((Math.round(m) % 1440) + 1440) % 1440;
    return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
  };

  /* ---------- חישוב טווחי תאריכים ---------- */
  function hebParts(dk) {
    try {
      const parts = new Intl.DateTimeFormat("en-u-ca-hebrew", { year: "numeric", month: "numeric", day: "numeric" })
        .formatToParts(parseDateKey(dk));
      const o = {};
      parts.forEach((p) => { o[p.type] = p.value; });
      return { y: o.year || o.relatedYear || "", m: o.month || "" };
    } catch {
      return { y: "", m: "" };
    }
  }

  function buildRange(period, cal, refKey) {
    let start = refKey;
    let end = refKey;
    const ref = parseDateKey(refKey);

    if (period === "week") {
      start = addDays(refKey, -ref.getDay()); // ראשון
      end = addDays(start, 6);                // שבת
    } else if (period === "month" || period === "year") {
      if (cal === "heb") {
        const base = hebParts(refKey);
        const same = (dk) => {
          const p = hebParts(dk);
          return period === "year" ? p.y === base.y : p.y === base.y && p.m === base.m;
        };
        let guard = 0;
        while (guard++ < 400 && same(addDays(start, -1))) start = addDays(start, -1);
        guard = 0;
        while (guard++ < 400 && same(addDays(end, 1))) end = addDays(end, 1);
      } else {
        const y = ref.getFullYear();
        const m = ref.getMonth();
        if (period === "month") {
          start = dateKeyFromDate(new Date(y, m, 1, 12));
          end = dateKeyFromDate(new Date(y, m + 1, 0, 12));
        } else {
          start = dateKeyFromDate(new Date(y, 0, 1, 12));
          end = dateKeyFromDate(new Date(y, 11, 31, 12));
        }
      }
    }

    const dates = [];
    let cur = start;
    let guard = 0;
    while (guard++ < 400) {
      dates.push(cur);
      if (cur === end) break;
      cur = addDays(cur, 1);
    }
    return { start, end, dates };
  }

  function rangeLabel(period, cal, range) {
    const ref = parseDateKey(range.start);
    try {
      if (period === "day") {
        const w = new Intl.DateTimeFormat("he-IL", { weekday: "long" }).format(ref);
        return `${w}, ${formatShortDateHe(range.start)}`;
      }
      if (period === "week") return `${formatShortDateHe(range.start)} – ${formatShortDateHe(range.end)}`;
      if (period === "month") {
        return cal === "heb"
          ? new Intl.DateTimeFormat("he-u-ca-hebrew", { month: "long", year: "numeric" }).format(parseDateKey(range.start))
          : new Intl.DateTimeFormat("he-IL", { month: "long", year: "numeric" }).format(ref);
      }
      return cal === "heb"
        ? new Intl.DateTimeFormat("he-u-ca-hebrew", { year: "numeric" }).format(parseDateKey(range.start))
        : String(ref.getFullYear());
    } catch {
      return `${range.start} – ${range.end}`;
    }
  }

  /* ---------- חישוב זמן אירוע (כולל חציית חצות) ---------- */
  // מחזיר מערכת מקטעים: [{ off: הסטת ימים מתאריך האירוע, from, to (דקות ביום), mins, timed }]
  function eventSegments(ev, withTimes) {
    const s = parseMinutes(ev.startTime);
    const e = parseMinutes(ev.endTime);
    const dur = Number(ev.duration) > 0 ? Number(ev.duration) : 0;

    if (withTimes && s !== null) {
      let total = 0;
      if (e !== null && e !== s) total = e > s ? e - s : e + 1440 - s; // e<s = חוצה חצות
      else if (dur > 0) total = dur;
      if (total <= 0) return [];
      total = Math.min(total, MAX_EVENT_MINUTES);
      const segs = [];
      let off = 0;
      let from = s;
      let remaining = total;
      while (remaining > 0 && off < 8) {
        const room = 1440 - from;
        const take = Math.min(remaining, room);
        segs.push({ off, from, to: from + take, mins: take, timed: true });
        remaining -= take;
        off++;
        from = 0;
      }
      return segs;
    }
    // ללא שעת התחלה: רק אם הוגדר duration
    if (dur > 0) return [{ off: 0, from: null, to: null, mins: Math.min(dur, MAX_EVENT_MINUTES), timed: false }];
    return [];
  }

  /* ---------- מנוע החישוב ---------- */
  function compute(range, filter) {
    const user = state.currentUser;
    const events = (state.cache && state.cache.events) || {};
    const inRange = new Set(range.dates);
    const today = todayKey();
    const items = []; // { ev, id, dk, routine }

    const passOwner = (ev, dk) => {
      const o = (ev && ev.owner) || "shared";
      if (filter === "binyamin") return o === "binyamin";
      if (filter === "nana") return o === "nana";
      if (filter === "shared") return o === "shared";
      if (filter === "mine") return o === user;
      if (filter === "all") return true;
      try { return matchesQuickOwnerFilter(ev, filter, dk); } catch { return true; }
    };

    // איסוף: מתחילים יום אחד לפני הטווח כדי לתפוס אירועים שחוצים חצות לתוך הטווח
    let scanFrom = addDays(range.start, -1);
    const scanDates = [scanFrom, ...range.dates];
    scanDates.forEach((dk) => {
      const dayObj = events[dk];
      if (!dayObj) return;
      const seen = new Set();
      Object.entries(dayObj).forEach(([id, ev]) => {
        if (!ev || isDefaultEvent(ev)) return; // שגרה קבועה מחושבת בנפרד מהמפרט
        if (!passOwner(ev, dk)) return;
        try { if (shouldSuppressEventOnDate(ev, dk)) return; } catch {}
        const routine = isRoutineStatEvent(ev);
        if (!routine && !(ev.completed || ev.completedAt)) return; // רק מה שבוצע
        const sig = `${normalizeStatCategoryTitle(ev.title)}|${ev.owner || "shared"}|${ev.startTime || ""}|${ev.endTime || ""}|${ev.type || ""}`;
        if (seen.has(sig)) return;
        seen.add(sig);
        items.push({ ev, id: ev._id || id, dk, routine, auto: false });
      });
    });

    // משימות ללא תאריך שבוצעו בטווח (לפי completedAt) – נספרות רק אם יש duration
    const undated = events["undated"] || {};
    Object.entries(undated).forEach(([id, ev]) => {
      if (!ev || !(ev.completed || ev.completedAt) || !ev.completedAt) return;
      let cdk;
      try { cdk = dateKeyFromDate(new Date(ev.completedAt)); } catch { return; }
      if (!inRange.has(cdk)) return;
      if (!passOwner(ev, "undated")) return;
      items.push({ ev: { ...ev, startTime: null, endTime: null }, id: ev._id || id, dk: cdk, routine: false, auto: false });
    });

    // זיהוי נושא חכם – אותו מנגנון כמו המסך הקיים (עקביות בין הלשוניות)
    const resolver = buildSmartTitleResolver(items.filter((i) => !i.routine).map((i) => i.ev.title || ""));
    const goals = Object.values((state.goals && state.goals[user]) || {}).filter((g) => g && g.title);

    const topicOf = (ev) => {
      let label;
      if (isSelsEvent(ev)) label = "SELS";
      else if (ev.goalTitle) label = normalizeStatCategoryTitle(ev.goalTitle);
      else if (ev.statCategory) label = normalizeStatCategoryTitle(ev.statCategory);
      else {
        let g = null;
        const forced = (typeof forcedStatCategory === "function") ? forcedStatCategory(ev.title) : null;
        try { if (!forced) g = goals.find((x) => doesItemMatchGoal(ev, x.title)); } catch {}
        label = g ? normalizeStatCategoryTitle(g.title) : (forced || resolver(ev.title));
      }
      if (!label || !String(ev.title || "").trim() && !ev.goalTitle && !ev.statCategory) return GENERAL;
      if (label === "משימה") return GENERAL;
      return label;
    };

    const topics = new Map();
    let total = 0;
    const add = (topic, title, dk, seg, auto) => {
      if (!inRange.has(dk) || seg.mins <= 0) return;
      let t = topics.get(topic);
      if (!t) { t = { label: topic, mins: 0, tasks: new Map() }; topics.set(topic, t); }
      const tk = String(title || "").trim().toLowerCase() || "(ללא כותרת)";
      let task = t.tasks.get(tk);
      if (!task) { task = { title: String(title || "").trim() || "(ללא כותרת)", topic, mins: 0, count: 0, entries: [] }; t.tasks.set(tk, task); }
      task.mins += seg.mins;
      task.count += 1;
      task.entries.push({ dk, from: seg.from, to: seg.to, mins: seg.mins, timed: seg.timed, auto });
      t.mins += seg.mins;
      total += seg.mins;
    };

    items.forEach(({ ev, dk }) => {
      const topic = topicOf(ev);
      eventSegments(ev, true).forEach((seg) => add(topic, ev.title, addDays(dk, seg.off), seg, false));
    });

    // שגרה קבועה (שינה/עבודה/נסיעות...) – רק עד היום, כי עתיד עוד לא "הושקע"
    range.dates.forEach((dk) => {
      if (dk > today) return;
      const day = parseDateKey(dk).getDay();
      if (user === "nana" && day === 2) {
        if (filter !== "shared") add("שינה", "שינה", dk, { from: 0, to: 420, mins: 420, timed: true }, true);
        return;
      }
      let specs = [];
      try { specs = getDailyRoutineSpecsForDay(day, dk) || []; } catch {}
      specs.forEach((spec) => {
        const probe = { ...spec, type: "event", isDefault: true, dateKey: dk };
        if (!passOwner(probe, dk)) return;
        const sMin = Math.max(0, Math.min(1439, timeToMinutes(spec.startTime) || 0));
        const eMin = Math.max(sMin + 1, Math.min(1440, timeToMinutes(spec.endTime) || 0));
        add(spec.statCategory || normalizeStatCategoryTitle(spec.title), spec.title, dk,
          { from: sMin, to: eMin, mins: eMin - sMin, timed: true }, true);
      });
    });

    // המרה למבנה פלט ממוין
    const topicList = [];
    const taskList = [];
    topics.forEach((t) => {
      const tasks = Array.from(t.tasks.values()).sort((a, b) => b.mins - a.mins);
      tasks.forEach((task) => {
        task.entries.sort((a, b) => (a.dk === b.dk ? (a.from || 0) - (b.from || 0) : a.dk < b.dk ? -1 : 1));
        taskList.push(task);
      });
      topicList.push({ label: t.label, mins: t.mins, tasks });
    });
    topicList.sort((a, b) => b.mins - a.mins);
    taskList.sort((a, b) => b.mins - a.mins);
    return { total, topics: topicList, tasks: taskList };
  }

  function getStatsOwnerFilter() {
    return (state.ui && state.ui.statsOwnerFilter) || (state.ui && state.ui.calendarOwnerFilter) || "all";
  }

  function getResult(range) {
    const filter = getStatsOwnerFilter();
    const key = [ui.period, ui.cal, range.start, range.end, filter, state.currentUser, ui.version].join("|");
    if (ui.cache.has(key)) return ui.cache.get(key);
    let res;
    try {
      res = compute(range, filter);
    } catch (e) {
      console.warn("statsTopics compute error:", e);
      res = { total: 0, topics: [], tasks: [], error: true };
    }
    if (ui.cache.size > 40) ui.cache.clear();
    ui.cache.set(key, res);
    return res;
  }

  /* ---------- רינדור ---------- */
  const COLORS = ["#38bdf8", "#34d399", "#f472b6", "#a78bfa", "#fbbf24", "#fb7185", "#2dd4bf", "#818cf8"];
  const colorFor = (label, i) => (typeof GOAL_COLORS !== "undefined" && GOAL_COLORS[label]) || COLORS[i % COLORS.length];


  ui.view = "general"; // general = סקירה 24 שעות (הקיים) | topics = לפי נושא
  ui.custom = null;    // { from, to } בטווח מותאם

  function spanDates(a, b) {
    const dates = [];
    let cur = a;
    let g = 0;
    while (g++ < 1500) {
      dates.push(cur);
      if (cur === b) break;
      cur = addDays(cur, 1);
    }
    return dates;
  }

  function currentRange() {
    if (ui.period === "custom") {
      if (!ui.custom) {
        const f = $("completedFromDate") && $("completedFromDate").value;
        const t = $("completedToDate") && $("completedToDate").value;
        const a = isKey(f) ? f : todayKey();
        ui.custom = { from: a, to: isKey(t) && t >= a ? t : a };
      }
      return { start: ui.custom.from, end: ui.custom.to, dates: spanDates(ui.custom.from, ui.custom.to) };
    }
    if (!isKey(ui.refKey)) ui.refKey = todayKey();
    return buildRange(ui.period, ui.cal, ui.refKey);
  }

  function labelFor(range) {
    if (ui.period === "custom") {
      return range.start === range.end
        ? formatShortDateHe(range.start)
        : `${formatShortDateHe(range.start)} – ${formatShortDateHe(range.end)}`;
    }
    return rangeLabel(ui.period, ui.cal, range);
  }

  function syncRefFromCalendar() {
    const open = state.ui && state.ui.openDayKey;
    if (isKey(open) && open !== ui.lastOpenDay) {
      ui.refKey = open;
      ui.lastOpenDay = open;
    }
    if (!isKey(ui.refKey)) ui.refKey = todayKey();
  }

  // כותב את הטווח הנבחר לשדות התאריך של המסך הקיים – כך שני המסכים תמיד מציגים אותה תקופה
  function pushRangeToInputs(range) {
    const f = $("completedFromDate");
    const t = $("completedToDate");
    if (f && t) { f.value = range.start; t.value = range.end; }
    try { state.statsRange = ui.period === "custom" ? "custom" : ui.period; } catch {}
    try { if (typeof statsMarkManualDates === "function") statsMarkManualDates(); } catch {}
  }

  function readCustomFromInputs() {
    const f = $("completedFromDate") && $("completedFromDate").value;
    const t = $("completedToDate") && $("completedToDate").value;
    if (isKey(f)) ui.custom = { from: f, to: isKey(t) && t >= f ? t : f };
  }

  /* ---------- רינדור ---------- */
  function renderControls() {
    const sec = $("statsSection");
    if (!sec) return;
    const range = currentRange();
    const filter = getStatsOwnerFilter();
    const topics = ui.view === "topics";
    const mark = (attr, val) => sec.querySelectorAll(`[${attr}]`).forEach((b) => b.classList.toggle("active", b.getAttribute(attr) === val));
    mark("data-stv-view", ui.view);
    mark("data-stv-period", ui.period);
    mark("data-stv-mode", ui.mode);
    mark("data-stv-owner", filter);
    const lbl = $("stvRangeLabel");
    if (lbl) lbl.textContent = labelFor(range);
    const ownBtn = $("stvOwnerBtn");
    if (ownBtn) {
      ownBtn.textContent =
        filter === "binyamin" ? "👤 בנימין" :
        filter === "nana" ? "👤 ננה" :
        filter === "shared" ? "👥 משותף" :
        filter === "mine" ? (state.currentUser === "nana" ? "👤 ננה" : state.currentUser === "shared" ? "👥 משותף" : "👤 בנימין") :
        "👥 הכל";
    }
    const calBtn = $("stvCalToggle");
    if (calBtn) {
      calBtn.classList.toggle("hidden", !(ui.period === "month" || ui.period === "year"));
      calBtn.textContent = ui.cal === "heb" ? "🗓 עברי" : "🗓 לועזי";
    }
    const tb = $("stvTopicsBar");
    if (tb) tb.classList.toggle("hidden", !topics);
    const sr = $("stvSearch");
    if (sr) sr.classList.toggle("hidden", !(topics && ui.mode === "tasks"));
    const card = $("statsCustomDatesCard");
    if (card) card.classList.toggle("hidden", ui.period !== "custom");
  }

  function renderList() {
    if (ui.view !== "topics") return;
    try {
      const range = currentRange();
      const res = getResult(range);
      const sum = $("stvSummary");
      if (sum) sum.innerHTML = `<span>⏱️ סה״כ מתועד</span><strong>${esc(fmtDuration(res.total))}</strong>`;

      const q = ui.mode === "tasks" ? ui.search.trim().toLowerCase() : "";
      const list = $("stvList");
      if (!list) return;
      let html = "";
      if (ui.mode === "topics") {
        res.topics.forEach((t, i) => {
          const pct = res.total ? (t.mins / res.total) * 100 : 0;
          html += rowHtml("topic", i, formatStatCategoryDisplay(t.label), `${t.tasks.length} משימות`, t.mins, pct, colorFor(t.label, i));
        });
      } else {
        res.tasks.forEach((k, i) => {
          if (q && !k.title.toLowerCase().includes(q) && !k.topic.toLowerCase().includes(q)) return;
          const ti = res.topics.findIndex((t) => t.label === k.topic);
          const pct = res.total ? (k.mins / res.total) * 100 : 0;
          html += rowHtml("task", i, k.title, `${formatStatCategoryDisplay(k.topic)} • ${k.count}×`, k.mins, pct, colorFor(k.topic, Math.max(0, ti)));
        });
      }
      if (!html) html = `<div class="stv-empty">${res.error ? "שגיאה בחישוב הנתונים" : "אין זמן מתועד בתקופה זו"}</div>`;
      list.innerHTML = html;
    } catch (e) {
      console.warn("statsTopics render error:", e);
    }
  }

  function rowHtml(kind, idx, name, sub, mins, pct, color) {
    return `
      <button type="button" class="stv-row" data-stv-kind="${kind}" data-stv-idx="${idx}">
        <div class="stv-row-top">
          <span class="stv-name">${esc(name)}</span>
          <span class="stv-time">${esc(fmtDuration(mins))}</span>
          <span class="stv-pct">${fmtPct(pct)}</span>
        </div>
        <div class="stv-sub">${esc(sub)}</div>
        <div class="stv-bar"><div class="stv-bar-fill" style="width:${Math.max(1, Math.min(100, pct)).toFixed(1)}%;background:${color}"></div></div>
      </button>`;
  }

  /* ---------- Bottom Sheet פירוט ---------- */
  function entriesHtml(task) {
    return task.entries.map((en) => {
      const when = en.timed && en.from !== null ? `${minToStr(en.from)}–${minToStr(en.to)}` : "ללא שעה";
      return `<div class="stv-entry"><span>📅 ${esc(formatShortDateHe(en.dk))}</span><span>🕒 ${esc(when)}</span><span class="stv-entry-dur">${esc(fmtDuration(en.mins))}</span>${en.auto ? '<span class="stv-tag">שגרה</span>' : ""}</div>`;
    }).join("");
  }

  function openSheet(kind, idx) {
    const res = getResult(currentRange());
    const modal = $("statsTopicSheet");
    const body = $("statsTopicSheetBody");
    const title = $("statsTopicSheetTitle");
    const sub = $("statsTopicSheetSub");
    if (!modal || !body || !title || !sub) return;

    if (kind === "topic") {
      const t = res.topics[idx];
      if (!t) return;
      title.textContent = `🏷️ ${formatStatCategoryDisplay(t.label)}`;
      sub.textContent = `סה״כ ${fmtDuration(t.mins)} • ${t.tasks.length} משימות • ${labelFor(currentRange())}`;
      body.innerHTML = t.tasks.map((k) => `
        <details class="stv-task">
          <summary>
            <span class="stv-name">${esc(k.title)}</span>
            <span class="stv-time">${esc(fmtDuration(k.mins))}</span>
            <span class="stv-pct">${fmtPct(t.mins ? (k.mins / t.mins) * 100 : 0)}</span>
          </summary>
          <div class="stv-entries">${k.count > 1 ? `<div class="stv-sub">${k.count} פעמים</div>` : ""}${entriesHtml(k)}</div>
        </details>`).join("");
    } else {
      const k = res.tasks[idx];
      if (!k) return;
      title.textContent = `✅ ${k.title}`;
      sub.textContent = `סה״כ ${fmtDuration(k.mins)} • ${k.count} פעמים • ${formatStatCategoryDisplay(k.topic)}`;
      body.innerHTML = `<div class="stv-entries">${entriesHtml(k)}</div>`;
    }
    modal.classList.remove("hidden");
  }
  function closeSheet() {
    const m = $("statsTopicSheet");
    if (m) m.classList.add("hidden");
  }

  /* ---------- רענון מרוכז ---------- */
  function refresh() {
    try { if (ui.period !== "custom") pushRangeToInputs(currentRange()); } catch {}
    renderControls();
    if (ui.view === "topics") renderList();
    else if (ui.view === "money") renderMoney();
    else { try { if (typeof updateStats === "function") updateStats(); } catch (e) { console.warn(e); } }
  }

  /* ---------- כספים: סכום כולל ← לפי משתמש ← לפי נושא ← פירוט מלא ---------- */
  function renderMoney() {
    try {
      const sum = $("stvSummary");
      const list = $("stvList");
      if (!sum || !list) return;
      const fin = window.BNAPPFinance;
      if (!fin || typeof fin.statsMoneyHtml !== "function") {
        sum.innerHTML = "";
        list.innerHTML = '<div class="stv-empty">מודול הכספים עדיין נטען…</div>';
        return;
      }
      const range = currentRange();
      const r = fin.statsMoneyHtml(range.start, range.end, getStatsOwnerFilter());
      sum.innerHTML = r.summaryHtml;
      list.innerHTML = r.listHtml;
    } catch (e) {
      console.warn("statsTopics money render error:", e);
    }
  }
  function refreshMoney() { if (ui.ready && ui.view === "money") renderMoney(); }

  /* ---------- תפריטים צפים (תקופה / עוד) ---------- */
  function closePops() {
    ["stvPeriodPop", "stvMorePop"].forEach((id) => { const e = $(id); if (e) e.classList.add("hidden"); });
  }
  function togglePop(id) {
    const e = $(id);
    if (!e) return;
    const wasHidden = e.classList.contains("hidden");
    closePops();
    if (wasHidden) e.classList.remove("hidden");
  }
  function cycleOwner() {
    const order = ["all", "binyamin", "nana", "shared"];
    const curRaw = getStatsOwnerFilter();
    const cur = curRaw === "mine" ? (state.currentUser || "binyamin") : curRaw;
    const next = order[(Math.max(0, order.indexOf(cur)) + 1) % order.length];
    try {
      if (!state.ui) state.ui = {};
      state.ui.statsOwnerFilter = next;
    } catch {}
    ui.version++;
    refresh();
  }
  function quickRange(k) {
    const today = todayKey();
    if (k === "yesterday") { ui.period = "day"; ui.refKey = addDays(today, -1); }
    else if (k === "lastweek") { ui.period = "week"; ui.refKey = addDays(today, -7); }
    else if (k === "lastmonth") { ui.period = "month"; ui.refKey = addDays(buildRange("month", ui.cal, today).start, -1); }
    else return;
    savePrefs();
    refresh();
  }

  function setView(view) {
    const section = $("statsSection");
    if (!section) return;
    ui.view = view === "topics" ? "topics" : view === "money" ? "money" : "general";
    section.classList.toggle("stats-topics-mode", ui.view !== "general");
    closeSheet();
    refresh();
    if (ui.view === "general") {
      setTimeout(() => { try { if (typeof workFreeChart !== "undefined" && workFreeChart) { workFreeChart.resize(); workFreeChart.update(); } } catch {} }, 60);
    }
  }

  function shiftCustom(dir) {
    const r = currentRange();
    const span = r.dates.length;
    ui.custom = { from: addDays(r.start, dir * span), to: addDays(r.end, dir * span) };
    pushRangeToInputs({ start: ui.custom.from, end: ui.custom.to });
  }

  function init() {
    if (ui.ready) return;
    const sec = $("statsSection");
    if (!sec || !$("statsTopBar")) return;
    ui.ready = true;
    loadPrefs();

    sec.addEventListener("click", (e) => {
      const t = e.target;
      const popBtn = t.closest("#stvPeriodPop button, #stvMorePop button");
      if (popBtn && popBtn.id !== "stvCalToggle") setTimeout(closePops, 0);
      if (t.closest("#stvRangeLabel")) { togglePop("stvPeriodPop"); return; }
      if (t.closest("#stvMoreBtn")) { togglePop("stvMorePop"); return; }
      if (t.closest("#stvOwnerBtn")) { cycleOwner(); return; }
      const qk = t.closest("[data-stv-quick]");
      if (qk) { quickRange(qk.dataset.stvQuick); return; }
      const v = t.closest("[data-stv-view]");
      if (v) return setView(v.dataset.stvView);
      const p = t.closest("[data-stv-period]");
      if (p) {
        const np = p.dataset.stvPeriod;
        if (np === "custom" && ui.period !== "custom") {
          const r = currentRange();
          ui.custom = { from: r.start, to: r.end };
          pushRangeToInputs({ start: r.start, end: r.end });
        }
        ui.period = np;
        if (np !== "custom") savePrefs();
        return refresh();
      }
      const m = t.closest("[data-stv-mode]");
      if (m) { ui.mode = m.dataset.stvMode; savePrefs(); renderControls(); return renderList(); }
      if (t.closest("#stvCalToggle")) { ui.cal = ui.cal === "heb" ? "greg" : "heb"; savePrefs(); return refresh(); }
      const o = t.closest("[data-stv-owner]");
      if (o) {
        // מתג הבעלות הקיים של הלוח הוא מקור האמת (נשמר לכל האפליקציה)
        const real = document.querySelector(`#calendarOwnerFilter [data-owner-filter="${o.dataset.stvOwner}"]`);
        if (real) real.click();
        else { try { state.ui.calendarOwnerFilter = o.dataset.stvOwner; } catch {} }
        renderControls();
        return renderList();
      }
      if (t.closest("#stvPrev")) {
        if (ui.period === "custom") shiftCustom(-1); else ui.refKey = addDays(currentRange().start, -1);
        return refresh();
      }
      if (t.closest("#stvNext")) {
        if (ui.period === "custom") shiftCustom(1); else ui.refKey = addDays(currentRange().end, 1);
        return refresh();
      }
      if (t.closest("#stvToday")) {
        if (ui.period === "custom") { const d = todayKey(); ui.custom = { from: d, to: d }; pushRangeToInputs({ start: d, end: d }); }
        else ui.refKey = todayKey();
        return refresh();
      }
      if (t.closest("#stvGoals")) { const b = $("btnOpenGoals"); if (b) b.click(); return; }
      if (t.closest("#stvDailySummary")) {
        const r = currentRange();
        const today = todayKey();
        const targetDay = (ui.period === "day" && isKey(r.start))
          ? r.start
          : (r.start <= today && today <= r.end ? today : (isKey(r.end) ? r.end : today));
        if (typeof window.openDailySummaryModal === "function") {
          window.openDailySummaryModal(targetDay);
        }
        return;
      }
      const row = t.closest(".stv-row");
      if (row) openSheet(row.dataset.stvKind, Number(row.dataset.stvIdx));
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#stvPeriodPop, #stvMorePop, #stvRangeLabel, #stvMoreBtn")) closePops();
    });

    const search = $("stvSearch");
    if (search) search.addEventListener("input", () => { ui.search = search.value || ""; renderList(); });

    const sheet = $("statsTopicSheet");
    if (sheet) sheet.addEventListener("click", (e) => { if (e.target.closest("[data-close-stv-sheet]")) closeSheet(); });

    renderControls();
  }

  // נקרא בתחילת updateStats() בכל שינוי נתונים/טווח: מסנכרן טווח, מבטל מטמון ומרענן
  window.BNStatsTopics = {
    refreshMoney,
    onDataChanged() {
      ui.version++;
      try {
        syncRefFromCalendar();
        if (ui.period === "custom") readCustomFromInputs();
        else pushRangeToInputs(currentRange());
      } catch {}
      renderControls();
      renderList();
      if (ui.view === "money") renderMoney();
    },
    _compute: (period, cal, refKey, filter) => compute(buildRange(period, cal, refKey), filter || "all")
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
