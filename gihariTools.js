/* =====================================================================
   gihariTools.js – "הידיים והעיניים" של ג'יחרי
   - כלים בטוחים לקריאה/שינוי של נתוני האפליקציה (events / shopping).
   - ה-AI לא נוגע ב-Firebase ישירות – רק דרך הפונקציות כאן.
   - כל שינוי נרשם ב-undo stack (שחזור ערכים קודמים בנתיבים שנגעו).
   - לא משנה נתיבי Firebase קיימים: events/{dateKey}/{id}, shopping/{list}/{id}.
   - נטען אחרי app.js (משתמש ב-state, db, ref, set, update, remove, push ...).
   ===================================================================== */
(function () {
  "use strict";

  const TZ = "Asia/Jerusalem";
  const DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
  const undoStack = [];

  // ---------- עזרי זמן (שעון ישראל) ----------
  function ilNow() {
    try { return new Date(new Date().toLocaleString("en-US", { timeZone: TZ })); } catch { return new Date(); }
  }
  function dkOf(d) { return dateKeyFromDate(d); }
  function resolveDate(s) {
    // מקבל YYYY-MM-DD או "today"/"tomorrow"
    const now = ilNow();
    if (!s || s === "today") return now;
    if (s === "tomorrow") { now.setDate(now.getDate() + 1); return now; }
    const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    return null;
  }
  function validTime(t) { return /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(t || "")); }
  function pad(t) { const [h, m] = String(t).split(":"); return `${String(h).padStart(2, "0")}:${m}`; }
  function toMin(t) { const [h, m] = String(t).split(":").map(Number); return h * 60 + m; }
  function fromMin(n) { n = Math.max(0, Math.min(23 * 60 + 59, n)); return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`; }
  function userOf(owner) {
    const o = String(owner || "").toLowerCase();
    if (["binyamin", "nana", "shared"].includes(o)) return o;
    return state.currentUser || "binyamin";
  }

  // ---------- Undo ----------
  function snapshotPaths(paths) {
    // מצלם את הערך הנוכחי (מה-cache) של כל נתיב לפני שינוי
    const snap = [];
    paths.forEach((p) => {
      const m = p.match(/^events\/([^/]+)\/([^/]+)$/);
      if (m) { snap.push({ path: p, value: state.cache.events?.[m[1]]?.[m[2]] ?? null }); return; }
      const s = p.match(/^shopping\/([^/]+)\/([^/]+)$/);
      if (s) { snap.push({ path: p, value: state.cache.shopping?.[s[1]]?.[s[2]] ?? null }); return; }
      snap.push({ path: p, value: null });
    });
    return snap;
  }
  function pushUndo(label, snap) { undoStack.push({ label, snap, ts: Date.now() }); if (undoStack.length > 15) undoStack.shift(); }
  async function undoLast() {
    const u = undoStack.pop();
    if (!u) return { ok: false, message: "אין מה לבטל" };
    try {
      for (const { path, value } of u.snap) {
        if (value == null) await remove(ref(db, path));
        else await set(ref(db, path), value);
      }
      return { ok: true, message: `בוטל: ${u.label}` };
    } catch (e) { return { ok: false, message: "הביטול נכשל" }; }
  }

  // ---------- שליפה ----------
  function listEventsForDay(dk, user) {
    const day = state.cache.events?.[dk] || {};
    const out = [];
    Object.entries(day).forEach(([id, ev]) => {
      if (!ev) return;
      try { if (isDefaultEvent(ev)) return; } catch {}
      try { if (shouldSuppressEventOnDate(ev, dk)) return; } catch {}
      if (user && user !== "all" && !isEventRelevantForUser(ev, user)) return;
      out.push({
        id: ev._id || id,
        date: dk,
        type: ev.type || "event",
        title: ev.title || "",
        start: ev.startTime || "",
        end: ev.endTime || "",
        owner: ev.owner || "shared",
        done: !!(ev.completed || ev.completedAt),
        address: ev.address || "",
        urgency: ev.urgency || "none"
      });
    });
    out.sort((a, b) => (a.start || "99:99").localeCompare(b.start || "99:99"));
    return out;
  }

  function getSchedule({ date, days = 1, owner }) {
    const base = resolveDate(date);
    if (!base) return { error: "תאריך לא תקין (YYYY-MM-DD)" };
    const user = owner || state.currentUser;
    const n = Math.max(1, Math.min(14, Number(days) || 1));
    const res = [];
    for (let i = 0; i < n; i++) {
      const d = new Date(base); d.setDate(d.getDate() + i);
      const dk = dkOf(d);
      res.push({ date: dk, weekday: DAY_NAMES[d.getDay()], items: listEventsForDay(dk, user) });
    }
    return { days: res };
  }

  function findItems({ query, from_date, to_date, only_open }) {
    const q = String(query || "").trim().toLowerCase();
    const from = from_date ? resolveDate(from_date) : (() => { const d = ilNow(); d.setDate(d.getDate() - 7); return d; })();
    const to = to_date ? resolveDate(to_date) : (() => { const d = ilNow(); d.setDate(d.getDate() + 60); return d; })();
    const fk = dkOf(from), tk = dkOf(to);
    const out = [];
    Object.keys(state.cache.events || {}).forEach((dk) => {
      if (dk !== "undated" && (dk < fk || dk > tk)) return;
      listEventsForDay(dk, state.currentUser).forEach((it) => {
        if (q && !it.title.toLowerCase().includes(q)) return;
        if (only_open && it.done) return;
        out.push(it);
      });
    });
    out.sort((a, b) => (a.date + (a.start || "")).localeCompare(b.date + (b.start || "")));
    return { items: out.slice(0, 40) };
  }

  function getUndatedTasks() {
    const out = [];
    Object.keys(state.cache.events || {}).forEach((dk) => {
      listEventsForDay(dk, state.currentUser).forEach((it) => {
        const ev = state.cache.events[dk][it.id];
        if (it.type === "task" && (!ev?.dateKey || ev.dateKey === "undated" || dk === "undated") && !it.done) out.push(it);
      });
    });
    return { tasks: out.slice(0, 40) };
  }

  function getFreeSlots({ date }) {
    const d = resolveDate(date);
    if (!d) return { error: "תאריך לא תקין" };
    try {
      const { freeSlots, dailyLoadMinutes } = computeLoadAndFreeSlots(d);
      return {
        date: dkOf(d),
        load_hours: Math.round(dailyLoadMinutes / 6) / 10,
        free_slots: freeSlots.map(([s, e]) => ({ from: fromMin(s), to: fromMin(e) }))
      };
    } catch { return { error: "לא הצלחתי לחשב חלונות פנויים" }; }
  }

  function getShopping() {
    const out = {};
    Object.entries(state.cache.shopping || {}).forEach(([list, items]) => {
      out[list] = Object.entries(items || {})
        .filter(([, it]) => it && !it.completed)
        .map(([id, it]) => ({ id, text: it.text, qty: it.qty || 1 }));
    });
    return { lists: out };
  }

  function getFinanceSummary() {
    try {
      const f = window.BNAPPFinance;
      if (f && typeof f.summarize === "function") {
        const now = ilNow();
        const todayK = dkOf(now);
        const from = todayK.slice(0, 8) + "01";
        const s = f.summarize(from, todayK, "all");
        const res = {
          month_from: from, to: todayK, total_ils: Math.round(s.total), count: s.count,
          by_owner: Object.fromEntries(Object.entries(s.byOwner).map(([k, v]) => [k, Math.round(v.total)])),
          top_categories: (s.byCat || []).slice(0, 5)
        };
        try {
          const p = f.monthPace(todayK);
          res.pace = { level: p.level, variable_spent: Math.round(p.varSpent), variable_remaining: Math.round(p.remaining) };
        } catch {}
        return res;
      }
    } catch {}
    return { note: "סיכום כספים לא זמין כרגע" };
  }

  // ---------- בדיקת בעיות (Watchdog) ----------
  function checkProblems({ days = 3 } = {}) {
    const problems = [];
    const now = ilNow();
    const todayK = dkOf(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const n = Math.max(1, Math.min(14, Number(days) || 3));
    for (let i = 0; i < n; i++) {
      const d = new Date(now); d.setDate(d.getDate() + i);
      const dk = dkOf(d);
      const items = listEventsForDay(dk, state.currentUser).filter((x) => x.start && x.end && !x.done);
      for (let a = 0; a < items.length; a++) {
        for (let b = a + 1; b < items.length; b++) {
          if (toMin(items[a].start) < toMin(items[b].end) && toMin(items[b].start) < toMin(items[a].end)) {
            problems.push({ kind: "overlap", date: dk, text: `חפיפה ב-${dk}: "${items[a].title}" ו-"${items[b].title}"` });
          }
        }
      }
    }
    // משימות באיחור
    const pastKeys = Object.keys(state.cache.events || {}).filter((k) => k < todayK && k !== "undated").slice(-14);
    pastKeys.forEach((dk) => {
      listEventsForDay(dk, state.currentUser).forEach((it) => {
        if (it.type === "task" && !it.done) problems.push({ kind: "overdue", date: dk, text: `משימה באיחור: "${it.title}" מ-${dk}` });
      });
    });
    listEventsForDay(todayK, state.currentUser).forEach((it) => {
      if (it.type === "task" && !it.done && it.end && toMin(it.end) < nowMin) {
        problems.push({ kind: "overdue", date: todayK, text: `משימה שעבר זמנה היום: "${it.title}"` });
      }
    });
    try {
      const { dailyLoadMinutes } = computeLoadAndFreeSlots(now);
      if (dailyLoadMinutes > 600) problems.push({ kind: "load", date: todayK, text: `יום עמוס מאוד היום (${Math.round(dailyLoadMinutes / 60)} שעות)` });
    } catch {}
    return { count: problems.length, problems: problems.slice(0, 15) };
  }

  // ---------- ביצוע שינויים ----------
  async function createItem({ title, date, start_time, duration_minutes, type, owner, address }) {
    title = String(title || "").trim();
    if (!title) return { error: "חסרה כותרת" };
    const d = resolveDate(date);
    if (!d) return { error: "תאריך לא תקין (YYYY-MM-DD)" };
    if (start_time && !validTime(start_time)) return { error: "שעה לא תקינה (HH:MM)" };
    const dk = dkOf(d);
    const kind = type === "task" ? "task" : "event";
    const dur = Math.max(5, Math.min(720, Number(duration_minutes) || (kind === "task" ? 30 : 60)));
    const newRef = push(ref(db, `events/${dk}`));
    const id = newRef.key;
    const now = Date.now();
    const obj = {
      type: kind, owner: userOf(owner), title, description: "", dateKey: dk,
      address: address || "", urgency: "none", recurring: "none",
      duration: dur, _id: id, createdAt: now, updatedAt: now
    };
    if (start_time) { obj.startTime = pad(start_time); obj.endTime = fromMin(toMin(pad(start_time)) + dur); }
    pushUndo(`יצירת "${title}"`, [{ path: `events/${dk}/${id}`, value: null }]);
    try {
      if (!state.cache.events[dk]) state.cache.events[dk] = {};
      state.cache.events[dk][id] = obj;
      await set(ref(db, `events/${dk}/${id}`), obj);
      refreshUi(dk);
      return { ok: true, id, date: dk, start: obj.startTime || null, title };
    } catch (e) { return { error: "השמירה נכשלה" }; }
  }

  function getEv(id, date) {
    if (date && state.cache.events?.[date]?.[id]) return { dk: date, ev: state.cache.events[date][id] };
    for (const dk of Object.keys(state.cache.events || {})) {
      if (state.cache.events[dk]?.[id]) return { dk, ev: state.cache.events[dk][id] };
    }
    return null;
  }

  async function updateItem({ id, date, title, new_date, start_time, duration_minutes, owner, address }) {
    const f = getEv(id, date);
    if (!f) return { error: "לא נמצא פריט עם המזהה הזה" };
    const { dk, ev } = f;
    if (start_time && !validTime(start_time)) return { error: "שעה לא תקינה (HH:MM)" };
    const next = { ...ev, updatedAt: Date.now() };
    if (title) next.title = String(title).trim();
    if (owner) next.owner = userOf(owner);
    if (address != null) next.address = address;
    if (duration_minutes) next.duration = Math.max(5, Number(duration_minutes));
    if (start_time) {
      next.startTime = pad(start_time);
      next.endTime = fromMin(toMin(next.startTime) + (Number(next.duration) || 60));
    } else if (duration_minutes && next.startTime) {
      next.endTime = fromMin(toMin(next.startTime) + Number(next.duration));
    }
    let newDk = dk;
    if (new_date) {
      const nd = resolveDate(new_date);
      if (!nd) return { error: "תאריך חדש לא תקין" };
      newDk = dkOf(nd);
      next.dateKey = newDk;
    }
    const paths = [`events/${dk}/${id}`];
    if (newDk !== dk) paths.push(`events/${newDk}/${id}`);
    pushUndo(`עדכון "${ev.title}"`, snapshotPaths(paths));
    try {
      if (newDk !== dk) {
        if (!state.cache.events[newDk]) state.cache.events[newDk] = {};
        state.cache.events[newDk][id] = next;
        delete state.cache.events[dk][id];
        await set(ref(db, `events/${newDk}/${id}`), next);
        await remove(ref(db, `events/${dk}/${id}`));
      } else {
        state.cache.events[dk][id] = next;
        await set(ref(db, `events/${dk}/${id}`), next);
      }
      refreshUi(newDk);
      return { ok: true, id, date: newDk, start: next.startTime || null, title: next.title };
    } catch (e) { return { error: "העדכון נכשל" }; }
  }

  async function setDone({ id, date, done }) {
    const f = getEv(id, date);
    if (!f) return { error: "לא נמצא פריט" };
    const { dk, ev } = f;
    const nextDone = done !== false;
    pushUndo(`סימון "${ev.title}"`, snapshotPaths([`events/${dk}/${id}`]));
    try {
      ev.completed = nextDone; ev.completedAt = nextDone ? Date.now() : null; ev.updatedAt = Date.now();
      await update(ref(db, `events/${dk}/${id}`), { completed: nextDone, completedAt: ev.completedAt, updatedAt: ev.updatedAt });
      refreshUi(dk);
      return { ok: true, title: ev.title, done: nextDone };
    } catch { return { error: "הפעולה נכשלה" }; }
  }

  async function deleteItem({ id, date }) {
    const f = getEv(id, date);
    if (!f) return { error: "לא נמצא פריט" };
    const { dk, ev } = f;
    // מחיקה דורשת אישור מפורש מהמשתמש
    const okConfirm = await window.GihariUI?.confirm(`למחוק את "${ev.title}" (${dk})?`);
    if (!okConfirm) return { cancelled: true, message: "המשתמש ביטל את המחיקה" };
    pushUndo(`מחיקת "${ev.title}"`, snapshotPaths([`events/${dk}/${id}`]));
    try {
      delete state.cache.events[dk][id];
      await remove(ref(db, `events/${dk}/${id}`));
      refreshUi(dk);
      return { ok: true, deleted: ev.title };
    } catch { return { error: "המחיקה נכשלה" }; }
  }

  function addShopping({ item, qty }) {
    const text = String(item || "").trim();
    if (!text) return { error: "חסר שם מוצר" };
    const q = Math.max(1, Number(qty) || 1);
    const listKey = "default";
    const before = snapshotPaths([]);
    try {
      const existing = Object.entries(state.cache.shopping?.[listKey] || {}).find(([, it]) => it && !it.completed && (it.text || "").trim() === text);
      if (existing) {
        pushUndo(`קניות "${text}"`, [{ path: `shopping/${listKey}/${existing[0]}`, value: { ...existing[1] } }]);
        addOrIncrementShoppingItemKey(listKey, text, q);
      } else {
        const newRef = push(ref(db, `shopping/${listKey}`));
        pushUndo(`קניות "${text}"`, [{ path: `shopping/${listKey}/${newRef.key}`, value: null }]);
        const it = { text, qty: q, dept: (typeof classifyShoppingDepartment === "function" ? classifyShoppingDepartment(text) : ""), completed: false };
        if (!state.cache.shopping[listKey]) state.cache.shopping[listKey] = {};
        state.cache.shopping[listKey][newRef.key] = it;
        set(newRef, it);
        try { renderShoppingList(); } catch {}
      }
      return { ok: true, item: text, qty: q };
    } catch { return { error: "ההוספה לרשימת הקניות נכשלה" }; }
  }
  function addOrIncrementShoppingItemKey(listKey, text, q) {
    const entry = Object.entries(state.cache.shopping[listKey] || {}).find(([, it]) => it && !it.completed && (it.text || "").trim() === text);
    if (!entry) return;
    const next = (Number(entry[1].qty) || 1) + q;
    entry[1].qty = next;
    update(ref(db, `shopping/${listKey}/${entry[0]}`), { qty: next });
    try { renderShoppingList(); } catch {}
  }

  function refreshUi(dk) {
    try { renderCalendar(); } catch {}
    try { renderTasks(qs("#tasksSection .segmented-btn.active")?.dataset.filter || "undated"); } catch {}
    try { if (!el("dayModal")?.classList.contains("hidden")) renderDayEvents(dk); } catch {}
    try { updateStats(); } catch {}
  }

  // ---------- הגדרות כלים עבור Gemini (Function Calling) ----------
  const S = "STRING", N = "NUMBER", B = "BOOLEAN";
  const declarations = [
    { name: "get_schedule", description: "שליפת אירועים ומשימות ליום או למספר ימים. date בפורמט YYYY-MM-DD.",
      parameters: { type: "OBJECT", properties: { date: { type: S }, days: { type: N }, owner: { type: S, description: "binyamin / nana / shared / all" } } } },
    { name: "find_items", description: "חיפוש אירועים/משימות לפי טקסט וטווח תאריכים. מחזיר id לשימוש בעדכון/מחיקה.",
      parameters: { type: "OBJECT", properties: { query: { type: S }, from_date: { type: S }, to_date: { type: S }, only_open: { type: B } } } },
    { name: "get_undated_tasks", description: "משימות פתוחות ללא תאריך.", parameters: { type: "OBJECT", properties: {} } },
    { name: "get_free_slots", description: "חלונות זמן פנויים ועומס ביום מסוים.",
      parameters: { type: "OBJECT", properties: { date: { type: S } } } },
    { name: "get_shopping_list", description: "רשימת הקניות הפתוחה.", parameters: { type: "OBJECT", properties: {} } },
    { name: "get_finance_summary", description: "סיכום הוצאות החודש.", parameters: { type: "OBJECT", properties: {} } },
    { name: "check_problems", description: "בדיקת בעיות: חפיפות, משימות באיחור, עומס יתר.",
      parameters: { type: "OBJECT", properties: { days: { type: N } } } },
    { name: "create_item", description: "יצירת אירוע או משימה חדשים.",
      parameters: { type: "OBJECT", properties: { title: { type: S }, date: { type: S }, start_time: { type: S, description: "HH:MM" }, duration_minutes: { type: N }, type: { type: S, description: "event או task" }, owner: { type: S }, address: { type: S } }, required: ["title"] } },
    { name: "update_item", description: "עדכון/הזזה/דחייה של אירוע או משימה קיימים (חובה id מ-find_items/get_schedule).",
      parameters: { type: "OBJECT", properties: { id: { type: S }, date: { type: S, description: "התאריך הנוכחי של הפריט" }, title: { type: S }, new_date: { type: S }, start_time: { type: S }, duration_minutes: { type: N }, owner: { type: S }, address: { type: S } }, required: ["id"] } },
    { name: "set_done", description: "סימון משימה/אירוע כבוצע או לא בוצע.",
      parameters: { type: "OBJECT", properties: { id: { type: S }, date: { type: S }, done: { type: B } }, required: ["id"] } },
    { name: "delete_item", description: "מחיקת פריט (המשתמש יתבקש לאשר).",
      parameters: { type: "OBJECT", properties: { id: { type: S }, date: { type: S } }, required: ["id"] } },
    { name: "add_shopping_item", description: "הוספת מוצר לרשימת הקניות.",
      parameters: { type: "OBJECT", properties: { item: { type: S }, qty: { type: N } }, required: ["item"] } }
  ];

  const handlers = {
    get_schedule: getSchedule, find_items: findItems, get_undated_tasks: getUndatedTasks,
    get_free_slots: getFreeSlots, get_shopping_list: getShopping, get_finance_summary: getFinanceSummary,
    check_problems: checkProblems, create_item: createItem, update_item: updateItem,
    set_done: setDone, delete_item: deleteItem, add_shopping_item: addShopping
  };

  async function run(name, args) {
    const fn = handlers[name];
    if (!fn) return { error: `כלי לא מוכר: ${name}` };
    try { return await fn(args || {}); } catch (e) { console.warn("Gihari tool error", name, e); return { error: "שגיאה בביצוע הכלי" }; }
  }

  window.GihariTools = { declarations, run, undoLast, canUndo: () => undoStack.length > 0, checkProblems, ilNow, DAY_NAMES };
})();
