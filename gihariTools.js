/* =====================================================================
   gihariTools.js – "הידיים והעיניים" של ג'יחרי (שליטה מלאה בכל האפליקציה)
   - כלים בטוחים לקריאה ועריכה של כל הפיצ'רים ב-BNAPP:
     יומן ואירועים, משימות (כולל ללא תאריך), תזכורות/שעון מעורר, חופש/מחלה,
     ספירה לאחור לאירועים מיוחדים, רשימות קניות (הוספה/כמויות/מחיקה/סימון),
     כספים (סיכום/חיפוש/הוספה/עדכון/מחיקה/מיזוג כפילויות), מטרות שבועיות,
     חישוב זמני נסיעה, תכנון כביסה וניווט בין מסכים.
   - כל שינוי נרשם ב-undoStack ותומך בביטול פעולה מיידי (Undo).
   - שומר ב-100% על נתיבי Firebase הקיימים ועל שעון ישראל (Asia/Jerusalem).
   ===================================================================== */
(function () {
  "use strict";

  const TZ = "Asia/Jerusalem";
  const DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
  const undoStack = [];

  // ---------- עזרי זמן ומשתמש (שעון ישראל) ----------
  function ilNow() {
    try { return new Date(new Date().toLocaleString("en-US", { timeZone: TZ })); } catch { return new Date(); }
  }
  function dkOf(d) { return dateKeyFromDate(d); }
  function resolveDate(s) {
    const now = ilNow();
    const raw = String(s || "").trim().toLowerCase();
    if (!raw || raw === "today" || raw === "היום") return now;
    if (raw === "tomorrow" || raw === "מחר") { now.setDate(now.getDate() + 1); return now; }
    if (raw === "yesterday" || raw === "אתמול") { now.setDate(now.getDate() - 1); return now; }
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    return null;
  }
  function validTime(t) { return /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(t || "")); }
  function pad(t) { const [h, m] = String(t).split(":"); return `${String(h).padStart(2, "0")}:${m}`; }
  function toMin(t) { const [h, m] = String(t).split(":").map(Number); return h * 60 + m; }
  function fromMin(n) { n = Math.max(0, Math.min(23 * 60 + 59, n)); return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`; }
  function userOf(owner) {
    const o = String(owner || "").trim().toLowerCase();
    if (o === "בנימין" || o === "binyamin") return "binyamin";
    if (o === "ננה" || o === "nana") return "nana";
    if (o === "משותף" || o === "shared") return "shared";
    return state.currentUser || "binyamin";
  }
  function deepClone(v) {
    if (v == null) return null;
    try { return JSON.parse(JSON.stringify(v)); } catch { return v; }
  }

  // ---------- מנגנון Undo אוניברסלי ----------
  function snapshotPaths(paths) {
    const snap = [];
    paths.forEach((p) => {
      const m = p.match(/^events\/([^/]+)\/([^/]+)$/);
      if (m) { snap.push({ path: p, value: deepClone(state.cache.events?.[m[1]]?.[m[2]] ?? null) }); return; }
      const s = p.match(/^shopping\/([^/]+)\/([^/]+)$/);
      if (s) { snap.push({ path: p, value: deepClone(state.cache.shopping?.[s[1]]?.[s[2]] ?? null) }); return; }
      snap.push({ path: p, value: null });
    });
    return snap;
  }

  function pushUndo(label, snapOrFn) {
    undoStack.push({
      label,
      snap: Array.isArray(snapOrFn) ? snapOrFn : null,
      fn: typeof snapOrFn === "function" ? snapOrFn : null,
      ts: Date.now()
    });
    if (undoStack.length > 20) undoStack.shift();
  }

  async function undoLast() {
    const u = undoStack.pop();
    if (!u) return { ok: false, message: "אין פעולה אחרונה לביטול" };
    try {
      if (u.fn) {
        await u.fn();
      } else if (u.snap) {
        for (const { path, value } of u.snap) {
          const evM = path.match(/^events\/([^/]+)\/([^/]+)$/);
          if (evM) {
            if (!state.cache.events[evM[1]]) state.cache.events[evM[1]] = {};
            if (value == null) delete state.cache.events[evM[1]][evM[2]];
            else state.cache.events[evM[1]][evM[2]] = deepClone(value);
          }
          const shM = path.match(/^shopping\/([^/]+)\/([^/]+)$/);
          if (shM) {
            if (!state.cache.shopping[shM[1]]) state.cache.shopping[shM[1]] = {};
            if (value == null) delete state.cache.shopping[shM[1]][shM[2]];
            else state.cache.shopping[shM[1]][shM[2]] = deepClone(value);
          }
          if (value == null) await remove(ref(db, path));
          else await set(ref(db, path), value);
        }
        refreshUi();
        try { renderShoppingList(); } catch {}
      }
      return { ok: true, message: `בוטל: ${u.label}` };
    } catch (e) {
      console.warn("Gihari undo error:", e);
      return { ok: false, message: "הביטול נכשל" };
    }
  }

  function refreshUi(dk) {
    try { renderCalendar(); } catch {}
    try { renderTasks(qs("#tasksSection .segmented-btn.active")?.dataset.filter || "undated"); } catch {}
    try { if (dk && !el("dayModal")?.classList.contains("hidden")) renderDayEvents(dk); } catch {}
    try { updateStats(); } catch {}
    try { if (typeof syncWidgetDataAndPreview === "function") syncWidgetDataAndPreview(false); } catch {}
  }

  // =========================================================================
  // 1. יומן, אירועים, משימות, תזכורות, חופש/מחלה וספירה לאחור
  // =========================================================================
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
        duration: ev.duration || 60,
        owner: ev.owner || "shared",
        done: !!(ev.completed || ev.completedAt),
        address: ev.address || "",
        urgency: ev.urgency || "none"
      });
    });
    out.sort((a, b) => (a.start || "99:99").localeCompare(b.start || "99:99"));
    return out;
  }

  // ---------- נסיעות כבלוקים תפוסים (נחשבות כמו משימה לכל דבר) ----------
  function travelBlocksForDay(dk, user) {
    try { return window.BNTravel?.getTravelBlocks ? window.BNTravel.getTravelBlocks(dk, user) : []; } catch { return []; }
  }
  function publicTravelBlocks(dk, user) {
    return travelBlocksForDay(dk, user).map((b) => ({ from: fromMin(b.start), to: fromMin(b.end), label: b.label, for_event: b.title }));
  }

  /** בודק התנגשות של פריט (ושל הנסיעות שלו) מול אירועים אחרים ומול נסיעות של אירועים אחרים */
  async function findScheduleConflicts(dk, item, selfId) {
    if (!item || !item.startTime || !dk || dk === "undated") return { conflicts: [], plan: null };
    const s = toMin(item.startTime);
    const e = item.endTime ? toMin(item.endTime) : s + (Number(item.duration) || 60);
    let plan = null;
    try {
      plan = await window.BNTravel?.previewTravel?.(dk, {
        title: item.title, description: item.description, address: item.address, location: item.address,
        startTime: item.startTime, endTime: fromMin(e), duration: item.duration, owner: item.owner
      }, selfId || null);
    } catch {}
    const toM = plan?.ok ? plan.toMin : 0;
    const fromM = plan?.ok ? plan.fromMin : 0;
    const mine = [{ a: s, b: e, label: "האירוע עצמו" }];
    if (toM > 0) mine.push({ a: s - toM, b: s, label: "הנסיעה אליו" });
    if (fromM > 0) mine.push({ a: e, b: e + fromM, label: "נסיעת החזור" });

    const user = item.owner === "shared" || !item.owner ? (state.currentUser || "binyamin") : item.owner;
    const conflicts = [];
    const overlap = (x, y) => x.a < y.b && y.a < x.b;

    listEventsForDay(dk, user).forEach((o) => {
      if (selfId && o.id === selfId) return;
      if (!o.start || o.done) return;
      const oa = toMin(o.start);
      const ob = o.end ? toMin(o.end) : oa + (Number(o.duration) || 60);
      const hit = mine.find((m) => overlap(m, { a: oa, b: ob }));
      if (hit) conflicts.push({ kind: "event", id: o.id, text: `${hit.label === "האירוע עצמו" ? "יש חפיפה עם" : hit.label + " חופפת ל"} "${o.title}" (${o.start}–${fromMin(ob)})` });
    });
    travelBlocksForDay(dk, user).forEach((b) => {
      if (selfId && b.eventId === selfId) return;
      const hit = mine.find((m) => overlap(m, { a: b.start, b: b.end }));
      if (hit) conflicts.push({ kind: "travel", text: `אתה בנסיעה: ${b.label} (${fromMin(b.start)}–${fromMin(b.end)})` });
    });
    // 📏 חוקים קשיחים (שבת/חג, מקלחת בבוקר וחוקים אישיים)
    try {
      const rv = window.GihariRules?.check(dk, s, e, item.title, user, item.urgency);
      (rv?.hard || []).forEach((h) => conflicts.push({ kind: "rule", text: h.text }));
    } catch {}
    return { conflicts, plan };
  }

  /** החלטה בקול: במקום חלון לחיצה, מחזיר לג'יחרי התנגשות + הצעות מנומקות שהוא מקריא ושואל */
  function conflictDecision(dk, item, chk, selfId, action) {
    const startTime = item.startTime;
    const dur = Number(item.duration) || (item.endTime ? toMin(item.endTime) - toMin(startTime) : 60);
    let proposals = null;
    try {
      proposals = window.GihariRules?.proposeForConflict({
        dk, selfId,
        item: { title: item.title, start: startTime, duration: dur, owner: item.owner, address: item.address, urgency: item.urgency },
        conflicts: chk.conflicts
      });
    } catch (e) { console.warn("proposeForConflict failed", e); }
    return {
      needs_decision: true,
      reason: chk.conflicts.some((c) => c.kind === "rule") ? "rule_violation" : "conflict",
      action,
      requested: { title: item.title, date: dk, start: startTime },
      conflicts: chk.conflicts.map((c) => c.text),
      proposals,
      instruction: "הקרא למשתמש בקצרה מה ההתנגשות/החוק, הצג עד 2 הצעות מתוך proposals.options (התחל ב-recommended) עם נימוק קצר, וסיים בשאלה proposals.closing_question. אל תקבע ואל תזיז כלום עד שהמשתמש מאשר. אם המשתמש מבקש לקבוע בכל זאת – קרא שוב עם force=true."
    };
  }

  function nextFreeSlotFor(dk, duration) {
    try {
      const d = resolveDate(dk);
      const { freeSlots } = computeLoadAndFreeSlots(d);
      const slot = freeSlots.find(([a, b]) => b - a >= (Number(duration) || 30));
      return slot ? { from: fromMin(slot[0]), to: fromMin(slot[1]) } : null;
    } catch { return null; }
  }

  async function confirmConflict(title, startTime, conflicts) {
    const hasTravel = conflicts.some((c) => c.kind === "travel");
    const lines = conflicts.slice(0, 3).map((c) => "• " + c.text).join("\n");
    const msg = `${hasTravel ? "⚠️ אתה בנסיעה בזמן הזה." : "⚠️ יש התנגשות ביומן."}\n${lines}\nלקבוע את "${title}" ב-${startTime} בכל זאת?`;
    return !!(await window.GihariUI?.confirm(msg, {
      title: hasTravel ? "אתה בנסיעה" : "התנגשות ביומן",
      icon: hasTravel ? "🚗" : "⚠️",
      confirmText: "קבע בכל זאת",
      cancelText: "ביטול",
      danger: false
    }));
  }

  async function travelSummaryFor(dk, id) {
    try {
      await window.BNTravel?.autoPlanDay?.(dk);
      const ev = state.cache.events?.[dk]?.[id];
      if (ev && (ev.travelToMinutes || ev.travelFromMinutes)) {
        return {
          travel_to_minutes: Number(ev.travelToMinutes) || 0,
          travel_back_minutes: Number(ev.travelFromMinutes) || 0,
          travel_from: ev.travelOrigin || "",
          destination: ev.location || ev.address || "",
          depart_alert_at: ev.reminderTime || ""
        };
      }
    } catch {}
    return null;
  }

  function getSchedule({ date, days = 1, owner }) {
    const base = resolveDate(date);
    if (!base) return { error: "תאריך לא תקין (YYYY-MM-DD)" };
    const user = owner ? (owner === "all" ? "all" : userOf(owner)) : state.currentUser;
    const n = Math.max(1, Math.min(14, Number(days) || 1));
    const statuses = typeof getSavedDayStatuses === "function" ? getSavedDayStatuses() : (state.settings?.dayStatuses || {});
    const res = [];
    for (let i = 0; i < n; i++) {
      const d = new Date(base); d.setDate(d.getDate() + i);
      const dk = dkOf(d);
      const dayInfo = { date: dk, weekday: DAY_NAMES[d.getDay()], items: listEventsForDay(dk, user), travel_blocks: publicTravelBlocks(dk, user === "all" ? null : user) };
      if (statuses[dk]) dayInfo.day_status = statuses[dk];
      if (state.cache.holidays?.[dk]) dayInfo.holiday = state.cache.holidays[dk];
      res.push(dayInfo);
    }
    return { days: res };
  }

  function findItems({ query, from_date, to_date, only_open }) {
    const q = String(query || "").trim().toLowerCase();
    const from = from_date ? resolveDate(from_date) : (() => { const d = ilNow(); d.setDate(d.getDate() - 14); return d; })();
    const to = to_date ? resolveDate(to_date) : (() => { const d = ilNow(); d.setDate(d.getDate() + 90); return d; })();
    const fk = from ? dkOf(from) : "0000-00-00";
    const tk = to ? dkOf(to) : "9999-99-99";
    const out = [];
    Object.keys(state.cache.events || {}).forEach((dk) => {
      if (dk !== "undated" && (dk < fk || dk > tk)) return;
      listEventsForDay(dk, "all").forEach((it) => {
        if (q && !it.title.toLowerCase().includes(q) && !String(it.address || "").toLowerCase().includes(q)) return;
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
        const ev = state.cache.events[dk]?.[it.id];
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
        free_slots: freeSlots.map(([s, e]) => ({ from: fromMin(s), to: fromMin(e) })),
        travel_blocks_already_excluded: publicTravelBlocks(dkOf(d), state.currentUser)
      };
    } catch { return { error: "לא הצלחתי לחשב חלונות פנויים" }; }
  }

  function getEv(id, date, queryFallback) {
    if (id && date && state.cache.events?.[date]?.[id]) return { dk: date, id, ev: state.cache.events[date][id] };
    if (id) {
      for (const dk of Object.keys(state.cache.events || {})) {
        if (state.cache.events[dk]?.[id]) return { dk, id, ev: state.cache.events[dk][id] };
      }
    }
    if (queryFallback) {
      const q = String(queryFallback).trim().toLowerCase();
      const targetDk = date && resolveDate(date) ? dkOf(resolveDate(date)) : null;
      const keys = targetDk ? [targetDk] : Object.keys(state.cache.events || {}).sort().reverse();
      for (const dk of keys) {
        for (const [eid, ev] of Object.entries(state.cache.events?.[dk] || {})) {
          if (!ev) continue;
          try { if (isDefaultEvent(ev)) continue; } catch {}
          if (String(ev.title || "").toLowerCase().includes(q)) return { dk, id: eid, ev };
        }
      }
    }
    return null;
  }

  async function createItem({ title, date, start_time, duration_minutes, type, owner, address, urgency, set_alarm, force }) {
    title = String(title || "").trim();
    if (!title) return { error: "חסרה כותרת" };
    const isUndated = String(date || "").toLowerCase() === "undated";
    const d = isUndated ? null : resolveDate(date);
    if (!isUndated && !d) return { error: "תאריך לא תקין (YYYY-MM-DD או undated)" };
    if (start_time && !validTime(start_time)) return { error: "שעה לא תקינה (HH:MM)" };
    const dk = isUndated ? "undated" : dkOf(d);
    const kind = isUndated || type === "task" ? "task" : "event";
    const dur = Math.max(5, Math.min(720, Number(duration_minutes) || (kind === "task" ? 30 : 60)));
    const effOwner = userOf(owner);

    // 🧠📍 זיכרון כתובות וחיפוש אוטומטי בגוגל/רשת כשלא הוזנה כתובת
    let effAddr = String(address || "").trim();
    let addrSource = effAddr ? "explicit" : "";
    if (effAddr) {
      try { window.BNTravel?.rememberAddress?.(title, effAddr, effOwner); } catch {}
    } else {
      try {
        const foundPlace = await window.BNTravel?.resolvePlaceForEvent?.({ title, owner: effOwner, allowOnline: true });
        if (foundPlace?.addr) {
          effAddr = foundPlace.addr;
          addrSource = foundPlace.source || "auto";
        }
      } catch {}
    }

    // 🚗 בדיקת התנגשות (גם מול זמני נסיעה) – שמירה רק באישור מפורש של המשתמש
    if (start_time && !isUndated && !force) {
      const st = pad(start_time);
      const chk = await findScheduleConflicts(dk, {
        title, address: effAddr, startTime: st, endTime: fromMin(toMin(st) + dur), duration: dur, owner: effOwner
      }, null);
      if (chk.conflicts.length) {
        if (window.GihariRules) return conflictDecision(dk, { title, address: effAddr, startTime: st, duration: dur, owner: effOwner, urgency }, chk, null, "create");
        const okGo = await confirmConflict(title, st, chk.conflicts);
        if (!okGo) return { cancelled: true, reason: "conflict", conflicts: chk.conflicts.map((c) => c.text), suggestion: nextFreeSlotFor(dk, dur), message: "המשתמש בחר לא לקבוע בגלל ההתנגשות" };
      }
    }

    const newRef = push(ref(db, `events/${dk}`));
    const id = newRef.key;
    const now = Date.now();
    const urg = ["today", "week", "month", "none"].includes(urgency) ? urgency : "none";
    const obj = {
      type: kind, owner: effOwner, title, description: "", dateKey: dk,
      address: effAddr, location: effAddr, urgency: urg, recurring: "none",
      duration: dur, _id: id, createdAt: now, updatedAt: now
    };
    if (start_time && !isUndated) {
      obj.startTime = pad(start_time);
      obj.endTime = fromMin(toMin(obj.startTime) + dur);
    }
    pushUndo(`יצירת "${title}"`, [{ path: `events/${dk}/${id}`, value: null }]);
    try {
      if (!state.cache.events[dk]) state.cache.events[dk] = {};
      state.cache.events[dk][id] = obj;
      await set(ref(db, `events/${dk}/${id}`), obj);
      if (set_alarm && obj.startTime && !isUndated && typeof scheduleDirectReminder === "function") {
        try {
          const [hh, mm] = obj.startTime.split(":").map(Number);
          const ts = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0).getTime();
          if (ts > Date.now()) scheduleDirectReminder({ id, dateKey: dk, ev: obj, targetTs: ts });
        } catch {}
      }
      const travel = obj.startTime ? await travelSummaryFor(dk, id) : null;
      refreshUi(dk);
      const res = { ok: true, id, date: dk, start: obj.startTime || null, title, type: kind };
      if (effAddr) {
        res.address = effAddr;
        if (addrSource && addrSource !== "explicit") res.address_source = addrSource;
      }
      if (travel) res.travel = travel;
      return res;
    } catch { return { error: "השמירה נכשלה" }; }
  }

  async function updateItem({ id, query, date, title, new_date, start_time, duration_minutes, owner, address, urgency, force }) {
    const f = getEv(id, date, query);
    if (!f) return { error: "לא נמצא פריט לעדכון – חפש אותו קודם עם find_items" };
    const { dk, id: realId, ev } = f;
    if (start_time && !validTime(start_time)) return { error: "שעה לא תקינה (HH:MM)" };
    const next = { ...ev, updatedAt: Date.now() };
    if (title) next.title = String(title).trim();
    if (owner) next.owner = userOf(owner);
    if (address != null) {
      next.address = String(address).trim();
      next.location = next.address;
      if (next.address && next.title) {
        try { window.BNTravel?.rememberAddress?.(next.title, next.address, next.owner); } catch {}
      }
    } else if (!String(next.address || next.location || "").trim() && next.title) {
      try {
        const foundPlace = await window.BNTravel?.resolvePlaceForEvent?.({ title: next.title, description: next.description || "", owner: next.owner, allowOnline: true });
        if (foundPlace?.addr) {
          next.address = foundPlace.addr;
          next.location = foundPlace.addr;
        }
      } catch {}
    }
    if (urgency && ["today", "week", "month", "none"].includes(urgency)) next.urgency = urgency;
    if (duration_minutes) next.duration = Math.max(5, Number(duration_minutes));
    if (start_time) {
      next.startTime = pad(start_time);
      next.endTime = fromMin(toMin(next.startTime) + (Number(next.duration) || 60));
    } else if (duration_minutes && next.startTime) {
      next.endTime = fromMin(toMin(next.startTime) + Number(next.duration));
    }
    let newDk = dk;
    if (new_date) {
      if (String(new_date).toLowerCase() === "undated") {
        newDk = "undated";
        next.dateKey = "undated";
        delete next.startTime;
        delete next.endTime;
      } else {
        const nd = resolveDate(new_date);
        if (!nd) return { error: "תאריך חדש לא תקין" };
        newDk = dkOf(nd);
        next.dateKey = newDk;
      }
    }
    const paths = [`events/${dk}/${realId}`];
    if (newDk !== dk) paths.push(`events/${newDk}/${realId}`);

    // 🚗 בדיקת התנגשות (כולל זמני נסיעה) כשזזים בזמן/תאריך – רק באישור מפורש של המשתמש
    const movedInTime = Boolean(start_time || new_date || duration_minutes);
    if (movedInTime && !force && next.startTime && newDk !== "undated") {
      const chk = await findScheduleConflicts(newDk, {
        title: next.title, description: next.description, address: next.address || next.location,
        startTime: next.startTime, endTime: next.endTime, duration: next.duration, owner: next.owner
      }, realId);
      if (chk.conflicts.length) {
        if (window.GihariRules) return conflictDecision(newDk, { title: next.title || ev.title, address: next.address || next.location, startTime: next.startTime, endTime: next.endTime, duration: next.duration, owner: next.owner, urgency: next.urgency }, chk, realId, "update");
        const okGo = await confirmConflict(next.title || ev.title, next.startTime, chk.conflicts);
        if (!okGo) return { cancelled: true, reason: "conflict", conflicts: chk.conflicts.map((c) => c.text), suggestion: nextFreeSlotFor(newDk, next.duration || 60), message: "המשתמש בחר לא להזיז בגלל ההתנגשות" };
      }
    }

    pushUndo(`עדכון "${ev.title}"`, snapshotPaths(paths));
    try {
      if (newDk !== dk) {
        if (!state.cache.events[newDk]) state.cache.events[newDk] = {};
        state.cache.events[newDk][realId] = next;
        delete state.cache.events[dk][realId];
        await set(ref(db, `events/${newDk}/${realId}`), next);
        await remove(ref(db, `events/${dk}/${realId}`));
      } else {
        state.cache.events[dk][realId] = next;
        await set(ref(db, `events/${dk}/${realId}`), next);
      }
      const travel = next.startTime && newDk !== "undated" ? await travelSummaryFor(newDk, realId) : null;
      refreshUi(newDk);
      const res = { ok: true, id: realId, date: newDk, start: next.startTime || null, title: next.title };
      if (travel) res.travel = travel;
      return res;
    } catch { return { error: "העדכון נכשל" }; }
  }

  async function setDone({ id, query, date, done }) {
    const f = getEv(id, date, query);
    if (!f) return { error: "לא נמצא פריט לסימון" };
    const { dk, id: realId, ev } = f;
    const nextDone = done !== false;
    pushUndo(`סימון "${ev.title}"`, snapshotPaths([`events/${dk}/${realId}`]));
    try {
      ev.completed = nextDone; ev.completedAt = nextDone ? Date.now() : null; ev.updatedAt = Date.now();
      await update(ref(db, `events/${dk}/${realId}`), { completed: nextDone, completedAt: ev.completedAt, updatedAt: ev.updatedAt });
      refreshUi(dk);
      return { ok: true, title: ev.title, done: nextDone };
    } catch { return { error: "הפעולה נכשלה" }; }
  }

  async function deleteItem({ id, query, date }) {
    const f = getEv(id, date, query);
    if (!f) return { error: "לא נמצא פריט למחיקה" };
    const { dk, id: realId, ev } = f;
    const okConfirm = await window.GihariUI?.confirm(`למחוק את "${ev.title}" (${dk})?`, { title: "מחיקה מהיומן", confirmText: "כן, מחק", danger: true });
    if (!okConfirm) return { cancelled: true, message: "המשתמש ביטל את המחיקה" };
    pushUndo(`מחיקת "${ev.title}"`, snapshotPaths([`events/${dk}/${realId}`]));
    try {
      delete state.cache.events[dk][realId];
      await remove(ref(db, `events/${dk}/${realId}`));
      refreshUi(dk);
      return { ok: true, deleted: ev.title };
    } catch { return { error: "המחיקה נכשלה" }; }
  }

  function setAlarmReminder({ id, query, date, time, cancel }) {
    const f = getEv(id, date, query);
    if (!f) return { error: "לא נמצא אירוע או משימה להתראה" };
    const { dk, id: realId, ev } = f;
    const key = `${dk}/${realId}`;
    if (cancel) {
      try { if (typeof cancelDirectReminder === "function") cancelDirectReminder(key); } catch {}
      return { ok: true, cancelled: true, title: ev.title };
    }
    const d = resolveDate(dk);
    if (!d) return { error: "לא ניתן לקבוע שעון מעורר למשימה ללא תאריך" };
    const hm = time && validTime(time) ? pad(time) : (ev.startTime || "");
    if (!hm) return { error: "חסרה שעה להתראה (HH:MM)" };
    const [hh, mm] = hm.split(":").map(Number);
    const ts = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0).getTime();
    if (ts <= Date.now()) return { error: "השעה להתראה כבר עברה" };
    try {
      if (typeof scheduleDirectReminder === "function") {
        scheduleDirectReminder({ id: realId, dateKey: dk, ev, targetTs: ts });
        return { ok: true, title: ev.title, date: dk, alarm_time: hm };
      }
    } catch {}
    return { error: "מנגנון השעון המעורר לא זמין" };
  }

  async function setDayVacationOrSick({ date, status }) {
    const d = resolveDate(date);
    if (!d) return { error: "תאריך לא תקין" };
    const dk = dkOf(d);
    const st = String(status || "").toLowerCase();
    if (!["vacation", "sick", "normal"].includes(st)) return { error: "סטטוס חייב להיות vacation / sick / normal" };
    if (typeof setDayStatus !== "function") return { error: "פונקציית סטטוס יום לא זמינה" };
    const allBefore = deepClone(typeof getSavedDayStatuses === "function" ? getSavedDayStatuses() : {});
    const owner = typeof getDayStatusWriteOwner === "function" ? getDayStatusWriteOwner() : (state.currentUser || "binyamin");
    const cur = allBefore?.[dk]?.[owner]?.status || null;
    if (st === "normal") {
      if (cur) await setDayStatus(dk, cur); // לחיצה נוספת מבטלת ומחזירה לרגיל
    } else if (cur !== st) {
      await setDayStatus(dk, st);
    }
    pushUndo(`סטטוס יום ${dk}`, async () => {
      state.settings.dayStatuses = allBefore;
      try { localStorage.setItem("bnapp_day_statuses", JSON.stringify(allBefore)); } catch {}
      await set(ref(db, `settings/dayStatuses/${dk}`), allBefore[dk] || null);
      refreshUi(dk);
    });
    return { ok: true, date: dk, status: st, owner };
  }

  async function manageSpecialCountdown({ action = "list", title, date, emoji, id }) {
    const getSaved = () => (typeof getSavedSpecialEvents === "function" ? getSavedSpecialEvents() : { ...(state.settings?.specialEvents || {}) });
    const current = getSaved();
    if (action === "list") {
      return { special_events: Object.entries(current).map(([k, v]) => ({ id: k, ...v })) };
    }
    if (action === "add") {
      const t = String(title || "").trim();
      const d = resolveDate(date);
      if (!t || !d) return { error: "חובה שם אירוע ותאריך תקין" };
      const dk = dkOf(d);
      const newId = "sp_" + Date.now();
      const before = deepClone(current);
      current[newId] = { title: t, dateKey: dk, emoji: emoji || "🎉" };
      state.settings.specialEvents = current;
      try { localStorage.setItem("bnapp_special_events", JSON.stringify(current)); } catch {}
      try { renderSpecialCountdownsBar(); } catch {}
      await update(ref(db, "settings/specialEvents"), { [newId]: current[newId] });
      pushUndo(`ספירה לאחור "${t}"`, async () => {
        state.settings.specialEvents = before;
        try { localStorage.setItem("bnapp_special_events", JSON.stringify(before)); } catch {}
        await set(ref(db, "settings/specialEvents"), before);
        try { renderSpecialCountdownsBar(); } catch {}
      });
      return { ok: true, id: newId, title: t, date: dk };
    }
    if (action === "delete") {
      const targetId = id || Object.keys(current).find((k) => String(current[k]?.title || "").includes(String(title || "").trim()));
      if (!targetId || !current[targetId]) return { error: "לא נמצא אירוע מיוחד למחיקה" };
      const removedTitle = current[targetId].title;
      const okConfirm = await window.GihariUI?.confirm(`למחוק את "${removedTitle}" מהספירה לאחור?`, { title: "מחיקת ספירה לאחור", confirmText: "כן, מחק", danger: true });
      if (!okConfirm) return { cancelled: true };
      const before = deepClone(current);
      delete current[targetId];
      state.settings.specialEvents = current;
      try { localStorage.setItem("bnapp_special_events", JSON.stringify(current)); } catch {}
      try { renderSpecialCountdownsBar(); } catch {}
      await set(ref(db, "settings/specialEvents"), current);
      pushUndo(`מחיקת "${removedTitle}"`, async () => {
        state.settings.specialEvents = before;
        try { localStorage.setItem("bnapp_special_events", JSON.stringify(before)); } catch {}
        await set(ref(db, "settings/specialEvents"), before);
        try { renderSpecialCountdownsBar(); } catch {}
      });
      return { ok: true, deleted: removedTitle };
    }
    return { error: "פעולה לא מוכרת" };
  }

  // =========================================================================
  // 2. רשימות קניות מלאות (הוספה, שינוי כמות, סימון כנקנה, מחיקה, כל הלשוניות)
  // =========================================================================
  function resolveShoppingListKey(listArg) {
    const names = typeof getSavedShoppingTabNames === "function"
      ? getSavedShoppingTabNames()
      : { default: "רגיל", shabbat: "קניות לשבת", pesach: "קניות לפסח", holiday: "קניות לחג" };
    if (!listArg) {
      return typeof getCurrentShoppingListKey === "function" ? getCurrentShoppingListKey() : "default";
    }
    const raw = String(listArg).trim().toLowerCase();
    if (names[raw] || ["default", "shabbat", "pesach", "holiday"].includes(raw)) return raw;
    for (const [k, label] of Object.entries(names)) {
      if (String(label).toLowerCase().includes(raw)) return k;
    }
    if (/שבת/.test(raw)) return "shabbat";
    if (/פסח/.test(raw)) return "pesach";
    if (/חג/.test(raw)) return "holiday";
    return "default";
  }

  function findShoppingEntry({ id, item, list }) {
    const preferredKey = resolveShoppingListKey(list);
    const allKeys = Array.from(new Set([preferredKey, ...Object.keys(state.cache.shopping || {}), "default", "shabbat", "pesach", "holiday"]));
    const q = String(item || "").trim().toLowerCase();

    if (id) {
      for (const lk of allKeys) {
        if (state.cache.shopping?.[lk]?.[id]) return { listKey: lk, id, obj: state.cache.shopping[lk][id] };
      }
    }
    if (q) {
      // קודם התאמה מדויקת, אחר כך הכלה
      for (const exact of [true, false]) {
        for (const lk of allKeys) {
          for (const [iid, it] of Object.entries(state.cache.shopping?.[lk] || {})) {
            if (!it) continue;
            const txt = String(it.text || "").trim().toLowerCase();
            if (exact ? txt === q : (txt.includes(q) || q.includes(txt))) {
              return { listKey: lk, id: iid, obj: it };
            }
          }
        }
      }
    }
    return null;
  }

  function getShopping({ include_completed = false } = {}) {
    const tabNames = typeof getSavedShoppingTabNames === "function" ? getSavedShoppingTabNames() : {};
    const out = {};
    const keys = Array.from(new Set([...Object.keys(tabNames), ...Object.keys(state.cache.shopping || {}), "default"]));
    keys.forEach((list) => {
      const items = Object.entries(state.cache.shopping?.[list] || {})
        .filter(([, it]) => it && (include_completed || !it.completed))
        .map(([id, it]) => ({ id, text: it.text, qty: Number(it.qty) || 1, dept: it.dept || "", completed: !!it.completed }));
      if (items.length || list === "default") {
        out[list] = { label: tabNames[list] || list, items };
      }
    });
    return { lists: out };
  }

  function addShopping({ item, qty, list }) {
    const text = String(item || "").trim();
    if (!text) return { error: "חסר שם מוצר" };
    const q = Math.max(1, Number(qty) || 1);
    const listKey = resolveShoppingListKey(list);
    try {
      if (!state.cache.shopping[listKey]) state.cache.shopping[listKey] = {};
      const existing = Object.entries(state.cache.shopping[listKey]).find(
        ([, it]) => it && !it.completed && String(it.text || "").trim().toLowerCase() === text.toLowerCase()
      );
      if (existing) {
        const [eid, eit] = existing;
        pushUndo(`הוספת "${text}" בקניות`, [{ path: `shopping/${listKey}/${eid}`, value: deepClone(eit) }]);
        const nextQty = (Number(eit.qty) || 1) + q;
        eit.qty = nextQty;
        update(ref(db, `shopping/${listKey}/${eid}`), { qty: nextQty });
        try { renderShoppingList(); } catch {}
        return { ok: true, id: eid, list: listKey, item: eit.text, qty: nextQty, updated_existing: true };
      }
      const newRef = push(ref(db, `shopping/${listKey}`));
      pushUndo(`קניות "${text}"`, [{ path: `shopping/${listKey}/${newRef.key}`, value: null }]);
      const it = { text, qty: q, dept: (typeof classifyShoppingDepartment === "function" ? classifyShoppingDepartment(text) : ""), completed: false };
      state.cache.shopping[listKey][newRef.key] = it;
      set(newRef, it);
      try { renderShoppingList(); } catch {}
      return { ok: true, id: newRef.key, list: listKey, item: text, qty: q };
    } catch { return { error: "ההוספה לרשימת הקניות נכשלה" }; }
  }

  async function updateShoppingItem({ id, item, list, qty, new_name, completed }) {
    const found = findShoppingEntry({ id, item, list });
    if (!found) return { error: `לא נמצא המוצר "${item || id || ""}" ברשימת הקניות` };
    const { listKey, id: realId, obj } = found;

    // אם הכמות שהתבקשה היא 0 או פחות – מוחקים את המוצר
    if (qty !== undefined && Number(qty) <= 0) {
      return deleteShoppingItem({ id: realId, list: listKey });
    }

    pushUndo(`עדכון "${obj.text}" בקניות`, [{ path: `shopping/${listKey}/${realId}`, value: deepClone(obj) }]);
    const patch = {};
    if (qty !== undefined && Number.isFinite(Number(qty))) {
      patch.qty = Math.max(1, Math.round(Number(qty)));
      obj.qty = patch.qty;
    }
    if (new_name && String(new_name).trim()) {
      patch.text = String(new_name).trim();
      obj.text = patch.text;
      if (typeof classifyShoppingDepartment === "function") {
        patch.dept = classifyShoppingDepartment(patch.text);
        obj.dept = patch.dept;
      }
    }
    if (completed !== undefined) {
      patch.completed = !!completed;
      obj.completed = patch.completed;
    }
    try {
      await update(ref(db, `shopping/${listKey}/${realId}`), patch);
      try { renderShoppingList(); } catch {}
      return { ok: true, id: realId, list: listKey, item: obj.text, qty: obj.qty, completed: !!obj.completed };
    } catch { return { error: "עדכון המוצר ברשימת הקניות נכשל" }; }
  }

  async function deleteShoppingItem({ id, item, list, clear_completed }) {
    if (clear_completed) {
      const listKey = resolveShoppingListKey(list);
      const entries = Object.entries(state.cache.shopping?.[listKey] || {}).filter(([, it]) => it && it.completed);
      if (!entries.length) return { ok: true, deleted_count: 0, message: "אין מוצרים מסומנים למחיקה" };
      const snap = entries.map(([eid, eit]) => ({ path: `shopping/${listKey}/${eid}`, value: deepClone(eit) }));
      pushUndo(`ניקוי ${entries.length} מוצרים שנקנו`, snap);
      for (const [eid] of entries) {
        delete state.cache.shopping[listKey][eid];
        await remove(ref(db, `shopping/${listKey}/${eid}`));
      }
      try { renderShoppingList(); } catch {}
      return { ok: true, deleted_count: entries.length, list: listKey };
    }

    const found = findShoppingEntry({ id, item, list });
    if (!found) return { error: `לא נמצא המוצר "${item || id || ""}" למחיקה מרשימת הקניות` };
    const { listKey, id: realId, obj } = found;
    const removedName = obj.text;
    pushUndo(`מחיקת "${removedName}" מהקניות`, [{ path: `shopping/${listKey}/${realId}`, value: deepClone(obj) }]);
    try {
      delete state.cache.shopping[listKey][realId];
      await remove(ref(db, `shopping/${listKey}/${realId}`));
      try { renderShoppingList(); } catch {}
      return { ok: true, deleted: removedName, list: listKey };
    } catch { return { error: "מחיקת המוצר מרשימת הקניות נכשלה" }; }
  }

  // =========================================================================
  // 3. כספים (BNAPPFinance – סיכום, חיפוש, הוספה, עריכה, מחיקה ומיזוג כפילויות)
  // =========================================================================
  function getFinanceSummary({ from_date, to_date, owner = "all" } = {}) {
    try {
      const f = window.BNAPPFinance;
      if (!f || typeof f.summarize !== "function") return { error: "מודול הכספים לא זמין כרגע" };
      const now = ilNow();
      const todayK = dkOf(now);
      const from = from_date && resolveDate(from_date) ? dkOf(resolveDate(from_date)) : (todayK.slice(0, 8) + "01");
      const to = to_date && resolveDate(to_date) ? dkOf(resolveDate(to_date)) : todayK;
      const scope = owner === "all" ? "all" : userOf(owner);
      const s = f.summarize(from, to, scope);
      const res = {
        from, to, scope,
        total_ils: Math.round(s.total * 100) / 100,
        count: s.count,
        by_owner: Object.fromEntries(Object.entries(s.byOwner || {}).map(([k, v]) => [k, Math.round(v.total)])),
        top_categories: (s.byCat || []).slice(0, 8).map((c) => ({ key: c.key, label: c.label, total: Math.round(c.total), count: c.count })),
        budget: f.BUDGET || null
      };
      try {
        const p = f.monthPace(todayK);
        res.pace = {
          level: p.level,
          variable_spent: Math.round(p.varSpent),
          variable_remaining: Math.round(p.remaining),
          daily_budget_cap: p.dailyBudgetCap,
          days_within_daily_budget: p.daysWithinBudget,
          elapsed_days: p.elapsedDays
        };
      } catch {}
      try {
        const pend = typeof f.pendingItems === "function" ? f.pendingItems().length : 0;
        const unk = typeof f.unknownItems === "function" ? f.unknownItems().length : 0;
        res.needs_attention = { pending_count: pend, unknown_merchant_count: unk };
      } catch {}
      return res;
    } catch (e) { return { error: "שגיאה בשליפת סיכום כספים" }; }
  }

  function listExpenses({ from_date, to_date, owner = "all", query = "", category = "", include_pending = true, limit = 25 } = {}) {
    const f = window.BNAPPFinance;
    if (!f || typeof f.listAll !== "function") return { error: "מודול הכספים לא זמין" };
    const from = from_date && resolveDate(from_date) ? dkOf(resolveDate(from_date)) : "";
    const to = to_date && resolveDate(to_date) ? dkOf(resolveDate(to_date)) : "";
    const scope = owner === "all" ? "all" : userOf(owner);
    const items = f.listAll({ from, to, owner: scope, query, category, includePending: include_pending });
    const max = Math.max(1, Math.min(60, Number(limit) || 25));
    return {
      count: items.length,
      expenses: items.slice(0, max).map((it) => ({
        id: it.id,
        date: it.date,
        time: it.time || "",
        amount: it.amount,
        currency: it.currency || "ILS",
        purpose: it.purpose,
        category: f.categoryOf ? f.categoryOf(it).key : (it.category || ""),
        category_label: f.categoryOf ? f.categoryOf(it).label : "",
        owner: it.owner || "binyamin",
        details: it.details || "",
        pending: !!it.pending,
        source: it.sourceApp || ""
      }))
    };
  }

  async function addExpenseTool({ amount, purpose, category, owner, date, time, details, currency }) {
    const f = window.BNAPPFinance;
    if (!f || typeof f.saveExpense !== "function") return { error: "מודול הכספים לא תומך בשמירה כרגע" };
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) return { error: "סכום ההוצאה חייב להיות מספר חיובי" };
    const d = date ? resolveDate(date) : ilNow();
    if (!d) return { error: "תאריך לא תקין" };
    const dk = dkOf(d);
    const now = ilNow();
    const hm = time && validTime(time) ? pad(time) : `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const validCats = ["groceries", "food", "car", "health", "shopping", "home", "fun", "other"];
    const cat = category && validCats.includes(category) ? category : "";
    const rec = await f.saveExpense({
      amount: amt,
      currency: ["ILS", "USD", "EUR"].includes(currency) ? currency : "ILS",
      purpose: String(purpose || "קנייה כללית").trim(),
      category: cat,
      owner: userOf(owner),
      date: dk,
      time: hm,
      details: details ? String(details).trim() : "",
      sourceApp: "ידני",
      pending: false,
      needsReview: false
    });
    pushUndo(`הוצאה "${rec.purpose}" (₪${rec.amount})`, async () => {
      await f.deleteExpense(rec.id);
    });
    return {
      ok: true,
      id: rec.id,
      amount: rec.amount,
      currency: rec.currency,
      purpose: rec.purpose,
      owner: rec.owner,
      date: rec.date,
      time: rec.time,
      category: f.categoryOf ? f.categoryOf(rec).label : rec.category
    };
  }

  function findExpenseForTool({ id, query, date }) {
    const f = window.BNAPPFinance;
    if (!f) return null;
    if (id && typeof f.getExpense === "function") {
      const hit = f.getExpense(id);
      if (hit) return hit;
    }
    if (typeof f.listAll === "function") {
      const dk = date && resolveDate(date) ? dkOf(resolveDate(date)) : "";
      const hits = f.listAll({ from: dk, to: dk, query: query || "", includePending: true });
      if (hits.length) return hits[0];
    }
    return null;
  }

  async function updateExpenseTool({ id, query, date, amount, purpose, category, owner, new_date, time, details, confirm_pending }) {
    const f = window.BNAPPFinance;
    if (!f || typeof f.saveExpense !== "function") return { error: "מודול הכספים לא זמין" };
    const existing = findExpenseForTool({ id, query, date });
    if (!existing) return { error: "לא נמצאה הוצאה לעדכון – חפש קודם עם list_expenses" };
    const before = deepClone(existing);
    const next = { ...existing };
    if (amount !== undefined && Number(amount) > 0) next.amount = Number(amount);
    if (purpose && String(purpose).trim()) { next.purpose = String(purpose).trim(); next.needsReview = false; }
    if (category) next.category = String(category).trim();
    if (owner) next.owner = userOf(owner);
    if (new_date) {
      const nd = resolveDate(new_date);
      if (!nd) return { error: "תאריך חדש לא תקין" };
      next.date = dkOf(nd);
    }
    if (time && validTime(time)) next.time = pad(time);
    if (details !== undefined) next.details = String(details);
    if (confirm_pending) { next.pending = false; next.autoIgnored = false; }

    const saved = await f.saveExpense(next);
    pushUndo(`עדכון הוצאה "${before.purpose}"`, async () => {
      await f.saveExpense(before);
    });
    return { ok: true, id: saved.id, purpose: saved.purpose, amount: saved.amount, owner: saved.owner, date: saved.date };
  }

  async function deleteExpenseTool({ id, query, date, merge_duplicates_only }) {
    const f = window.BNAPPFinance;
    if (!f) return { error: "מודול הכספים לא זמין" };
    if (merge_duplicates_only) {
      const merged = typeof f.dedupAutoExpenses === "function" ? f.dedupAutoExpenses() : 0;
      return { ok: true, merged_duplicates: merged };
    }
    const existing = findExpenseForTool({ id, query, date });
    if (!existing) return { error: "לא נמצאה הוצאה למחיקה – חפש קודם עם list_expenses" };
    const okConfirm = await window.GihariUI?.confirm(
      `למחוק את ההוצאה "${existing.purpose}" בסך ₪${existing.amount} (${existing.date})?`,
      { title: "מחיקת הוצאה מכספים", confirmText: "כן, מחק", danger: true }
    );
    if (!okConfirm) return { cancelled: true, message: "המשתמש ביטל את מחיקת ההוצאה" };
    const before = deepClone(existing);
    await f.deleteExpense(existing.id);
    pushUndo(`מחיקת הוצאה "${before.purpose}"`, async () => {
      await f.saveExpense(before);
    });
    return { ok: true, deleted: before.purpose, amount: before.amount };
  }

  // =========================================================================
  // 4. מטרות שבועיות, זמני נסיעות, תכנון כביסה וניווט באפליקציה
  // =========================================================================
  async function manageWeeklyGoals({ action = "list", owner, title, weekly_hours, id }) {
    const user = owner && (owner === "nana" || owner === "ננה") ? "nana" : (owner === "binyamin" || owner === "בנימין" ? "binyamin" : (state.currentUser === "nana" ? "nana" : "binyamin"));
    if (!state.goals) state.goals = { binyamin: {}, nana: {} };
    if (!state.goals[user]) state.goals[user] = {};

    if (action === "list") {
      const goals = Object.entries(state.goals[user] || {}).map(([gid, g]) => ({ id: gid, title: g.title, weekly_hours: g.weeklyHours }));
      return { owner: user, goals };
    }
    if (action === "set") {
      const t = String(title || "").trim();
      const hrs = Number(weekly_hours);
      if (!t || !Number.isFinite(hrs) || hrs <= 0) return { error: "חובה לציין שם מטרה ומספר שעות שבועי חיובי" };
      const before = deepClone(state.goals);
      const existingId = id || Object.keys(state.goals[user]).find((k) => String(state.goals[user][k]?.title || "").toLowerCase() === t.toLowerCase());
      const gid = existingId || String(Date.now());
      state.goals[user][gid] = { title: t, weeklyHours: hrs };
      await update(ref(db, "goals"), state.goals);
      try { renderGoals(); renderGoalsProgress(); updateStats(); } catch {}
      pushUndo(`מטרה "${t}"`, async () => {
        state.goals = before;
        await set(ref(db, "goals"), before);
        try { renderGoals(); renderGoalsProgress(); updateStats(); } catch {}
      });
      return { ok: true, owner: user, id: gid, title: t, weekly_hours: hrs };
    }
    if (action === "delete") {
      const gid = id || Object.keys(state.goals[user]).find((k) => String(state.goals[user][k]?.title || "").toLowerCase().includes(String(title || "").trim().toLowerCase()));
      if (!gid || !state.goals[user][gid]) return { error: "לא נמצאה מטרה למחיקה" };
      const removedTitle = state.goals[user][gid].title;
      const okConfirm = await window.GihariUI?.confirm(`למחוק את המטרה השבועית "${removedTitle}"?`, { title: "מחיקת מטרה", confirmText: "כן, מחק", danger: true });
      if (!okConfirm) return { cancelled: true };
      const before = deepClone(state.goals);
      delete state.goals[user][gid];
      await set(ref(db, "goals"), state.goals);
      try { renderGoals(); renderGoalsProgress(); updateStats(); } catch {}
      pushUndo(`מחיקת מטרה "${removedTitle}"`, async () => {
        state.goals = before;
        await set(ref(db, "goals"), before);
        try { renderGoals(); renderGoalsProgress(); updateStats(); } catch {}
      });
      return { ok: true, deleted: removedTitle };
    }
    return { error: "פעולה לא מוכרת (list / set / delete)" };
  }

  async function travelAndNavigation({ action, from_address, to_address, screen }) {
    if (action === "estimate_travel") {
      const tr = window.BNTravel;
      if (!tr || typeof tr.estimate !== "function") return { error: "מחשבון הנסיעות לא זמין" };
      const from = String(from_address || tr.getHome?.() || "").trim();
      const to = String(to_address || "").trim();
      if (!from || !to) return { error: "חסרה כתובת מוצא (או כתובת בית שמורה) וכתובת יעד" };
      const mins = await tr.estimate(from, to);
      return mins ? { ok: true, from, to, minutes: mins } : { error: "לא הצלחתי לחשב זמן נסיעה לכתובות האלו" };
    }
    if (action === "laundry_plan") {
      try {
        if (window.BNAPPLaundry && typeof window.BNAPPLaundry.ensurePlanNow === "function") {
          await window.BNAPPLaundry.ensurePlanNow();
          return { ok: true, message: "תכנון הכביסה השבועי נבדק/הופעל" };
        }
      } catch {}
      return { error: "מודול תכנון הכביסה לא זמין כרגע" };
    }
    if (action === "open_screen") {
      const map = {
        calendar: "calendarSection",
        tasks: "tasksSection",
        shopping: "shoppingSection",
        stats: "statsSection",
        finance: "financeSection",
        settings: "settingsSection"
      };
      if (screen === "daily_summary") {
        $("gihariModal")?.classList.add("hidden");
        document.getElementById("btnHeaderDailySummary")?.click();
        return { ok: true, opened: "daily_summary" };
      }
      const secId = map[screen];
      if (!secId) return { error: "מסך לא מוכר" };
      $("gihariModal")?.classList.add("hidden");
      if (secId === "settingsSection") {
        document.getElementById("btnHeaderSettings")?.click();
      } else {
        document.querySelector(`.bottom-nav [data-target="${secId}"]`)?.click();
      }
      return { ok: true, opened: screen };
    }
    return { error: "פעולה לא מוכרת" };
  }

  function $(id) { return document.getElementById(id); }

  // =========================================================================
  // 5. בדיקת בעיות כוללת באפליקציה (Watchdog: יומן + משימות + כספים)
  // =========================================================================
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
      // 🚗 התנגשות עם זמן נסיעה של אירוע אחר
      travelBlocksForDay(dk, state.currentUser).forEach((blk) => {
        items.forEach((it) => {
          if (it.id === blk.eventId) return;
          if (toMin(it.start) < blk.end && blk.start < toMin(it.end)) {
            problems.push({ kind: "travel_overlap", date: dk, text: `"${it.title}" ב-${dk} (${it.start}–${it.end}) נופל על ${blk.label} (${fromMin(blk.start)}–${fromMin(blk.end)})` });
          }
        });
      });
    }
    try {
      if (window.BNTravel?.needsHome?.()) problems.push({ kind: "travel_setup", date: todayK, text: "יש אירועים עם יעד אבל חסרה כתובת בית – הגדר אותה בהגדרות כדי שאחשב נסיעות" });
    } catch {}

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
    try {
      const f = window.BNAPPFinance;
      if (f) {
        const p = typeof f.monthPace === "function" ? f.monthPace(todayK) : null;
        if (p && p.level === "red") {
          problems.push({ kind: "finance_pace", date: todayK, text: `חריגה מקצב התקציב החודשי (הוצאו ₪${Math.round(p.varSpent)})` });
        }
        const unk = typeof f.unknownItems === "function" ? f.unknownItems().length : 0;
        if (unk > 0) {
          problems.push({ kind: "finance_review", date: todayK, text: `${unk} קניות בכספים עם חנות לא מזוהה שממתינות לשם` });
        }
      }
    } catch {}
    return { count: problems.length, problems: problems.slice(0, 18) };
  }

  // ---------- הגדרות כלים עבור Gemini (Function Calling) ----------
  const S = "STRING", N = "NUMBER", B = "BOOLEAN";
  const declarations = [
    // יומן ומשימות
    { name: "get_schedule", description: "שליפת אירועים, משימות, חגים וסטטוס חופש/מחלה ליום או למספר ימים (YYYY-MM-DD).",
      parameters: { type: "OBJECT", properties: { date: { type: S }, days: { type: N }, owner: { type: S, description: "binyamin / nana / shared / all" } } } },
    { name: "find_items", description: "חיפוש אירועים ומשימות ביומן לפי טקסט וטווח תאריכים. מחזיר id לעדכון/מחיקה.",
      parameters: { type: "OBJECT", properties: { query: { type: S }, from_date: { type: S }, to_date: { type: S }, only_open: { type: B } } } },
    { name: "get_undated_tasks", description: "שליפת משימות פתוחות ללא תאריך.", parameters: { type: "OBJECT", properties: {} } },
    { name: "suggest_slots", description: "הצעות שעות חכמות ומדורגות לפי חוקי השגרה (שבת, מקלחת, ארוחות, שינה, עבודה, עומס) וחוקים אישיים. השתמש בו כשהמשתמש שואל מתי כדאי לשים משימה/אירוע, או כשצריך חלופה. מחזיר 3 הצעות עם נימוק.",
      parameters: { type: "OBJECT", properties: { title: { type: S }, date: { type: S, description: "תאריך מועדף YYYY-MM-DD" }, start_time: { type: S, description: "שעה מועדפת HH:MM אם יש" }, duration_minutes: { type: N }, days_ahead: { type: N, description: "כמה ימים קדימה לחפש (ברירת מחדל 6)" }, owner: { type: S }, exclude_id: { type: S, description: "id של פריט קיים שמזיזים (כדי שלא יתנגש בעצמו)" }, urgency: { type: S }, address: { type: S } }, required: ["title"] } },
    { name: "manage_gihari_rules", description: "ניהול חוקים והעדפות אישיים שהמשתמש מלמד אותך (action: list / add / delete). ב-add תרגם משפט כמו 'אני לא עושה ספורט בימי שני' לשדות מובנים: kind=avoid_day, keyword='ספורט', days=[1]. kind: note / avoid_time / only_time / avoid_day. hard=true רק אם המשתמש אמר שזה אסור לחלוטין.",
      parameters: { type: "OBJECT", properties: { action: { type: S }, text: { type: S }, kind: { type: S }, keyword: { type: S }, days: { type: "ARRAY", items: { type: N }, description: "0=ראשון … 6=שבת" }, from: { type: S }, to: { type: S }, hard: { type: B }, id: { type: S } }, required: ["action"] } },
    { name: "get_free_slots", description: "שליפת חלונות זמן פנויים ועומס שעות ביום מסוים.",
      parameters: { type: "OBJECT", properties: { date: { type: S } } } },
    { name: "create_item", description: "יצירת אירוע או משימה ביומן (או משימה ללא תאריך אם date='undated'). הנסיעה לאירוע עם יעד (כתובת/עיר בכותרת/בתיאור) נוספת אוטומטית. אם יש התנגשות, הפרת חוק (שבת/חג וכד') או שהמשתמש בנסיעה – מוחזר needs_decision עם proposals: הקרא אותם בקול ושאל. אל תשתמש ב-force אלא אם המשתמש אישר במפורש לקבוע למרות ההתנגשות.",
      parameters: { type: "OBJECT", properties: { title: { type: S }, date: { type: S, description: "YYYY-MM-DD או undated" }, start_time: { type: S, description: "HH:MM" }, duration_minutes: { type: N }, type: { type: S, description: "event או task" }, owner: { type: S }, address: { type: S, description: "כתובת או עיר היעד" }, urgency: { type: S, description: "today / week / month / none" }, set_alarm: { type: B }, force: { type: B } }, required: ["title"] } },
    { name: "update_item", description: "עדכון, הזזה או דחייה של אירוע/משימה קיימים (לפי id או query). בהזזה בודק התנגשות וחוקים (כולל זמני נסיעה); אם יש בעיה מחזיר needs_decision עם proposals להקראה ושאלה.",
      parameters: { type: "OBJECT", properties: { id: { type: S }, query: { type: S }, date: { type: S }, title: { type: S }, new_date: { type: S }, start_time: { type: S }, duration_minutes: { type: N }, owner: { type: S }, address: { type: S }, urgency: { type: S }, force: { type: B } } } },
    { name: "set_done", description: "סימון משימה/אירוע כבוצע (done=true) או ביטול סימון (done=false).",
      parameters: { type: "OBJECT", properties: { id: { type: S }, query: { type: S }, date: { type: S }, done: { type: B } } } },
    { name: "delete_item", description: "מחיקת אירוע או משימה מהיומן (מציג תיבת אישור מעוצבת למשתמש).",
      parameters: { type: "OBJECT", properties: { id: { type: S }, query: { type: S }, date: { type: S } } } },
    { name: "set_alarm_reminder", description: "קביעה או ביטול של שעון מעורר / תזכורת קולית לאירוע או משימה.",
      parameters: { type: "OBJECT", properties: { id: { type: S }, query: { type: S }, date: { type: S }, time: { type: S, description: "HH:MM" }, cancel: { type: B } } } },
    { name: "set_day_status", description: "סימון תאריך כיום חופש (vacation), יום מחלה (sick), או חזרה לשגרה (normal).",
      parameters: { type: "OBJECT", properties: { date: { type: S }, status: { type: S, description: "vacation / sick / normal" } }, required: ["date", "status"] } },
    { name: "manage_special_countdown", description: "ניהול אירועים מיוחדים בספירה לאחור (action: list / add / delete).",
      parameters: { type: "OBJECT", properties: { action: { type: S }, title: { type: S }, date: { type: S }, emoji: { type: S }, id: { type: S } } } },

    // רשימות קניות (שליפה, הוספה, שינוי כמויות, סימון, מחיקה)
    { name: "get_shopping_list", description: "שליפת רשימות הקניות (רגיל, שבת, פסח, חג) כולל כמויות וסטטוס.",
      parameters: { type: "OBJECT", properties: { include_completed: { type: B } } } },
    { name: "add_shopping_item", description: "הוספת מוצר לרשימת הקניות (או הגדלת כמותו אם קיים). list אופציונלי: default / shabbat / pesach / holiday.",
      parameters: { type: "OBJECT", properties: { item: { type: S }, qty: { type: N }, list: { type: S } }, required: ["item"] } },
    { name: "update_shopping_item", description: "שינוי כמות (qty), שינוי שם (new_name), או סימון נקנה/לא נקנה (completed) של מוצר ברשימת הקניות.",
      parameters: { type: "OBJECT", properties: { id: { type: S }, item: { type: S, description: "שם המוצר בעברית" }, list: { type: S }, qty: { type: N, description: "הכמות החדשה המבוקשת" }, new_name: { type: S }, completed: { type: B } } } },
    { name: "delete_shopping_item", description: "מחיקת מוצר מרשימת הקניות לפי שם (item) או id, או מחיקת כל המסומנים עם clear_completed=true.",
      parameters: { type: "OBJECT", properties: { id: { type: S }, item: { type: S }, list: { type: S }, clear_completed: { type: B } } } },

    // כספים (שליפה, חיפוש, הוספה, עדכון, מחיקה ומיזוג כפילויות)
    { name: "get_finance_summary", description: "סיכום הוצאות כספים, תקציב וקצב חודשי (ניתן לסנן לפי from_date, to_date, owner).",
      parameters: { type: "OBJECT", properties: { from_date: { type: S }, to_date: { type: S }, owner: { type: S } } } },
    { name: "list_expenses", description: "שליפת וחיפוש הוצאות בחלונית כספים לפי תאריכים, חנות (query), משתמש (owner) או קטגוריה.",
      parameters: { type: "OBJECT", properties: { from_date: { type: S }, to_date: { type: S }, owner: { type: S }, query: { type: S }, category: { type: S, description: "groceries / food / car / health / shopping / home / fun / other" }, include_pending: { type: B }, limit: { type: N } } } },
    { name: "add_expense", description: "הוספת הוצאה חדשה לחלונית כספים (סכום, חנות/תיאור, משתמש binyamin/nana/shared, קטגוריה, תאריך ושעה).",
      parameters: { type: "OBJECT", properties: { amount: { type: N }, purpose: { type: S, description: "שם החנות או תיאור ההוצאה" }, owner: { type: S, description: "binyamin / nana / shared" }, category: { type: S, description: "groceries / food / car / health / shopping / home / fun / other" }, date: { type: S }, time: { type: S }, details: { type: S }, currency: { type: S } }, required: ["amount", "purpose"] } },
    { name: "update_expense", description: "עדכון הוצאה קיימת בחלונית כספים (סכום, חנות, קטגוריה, משתמש, תאריך או אישור ממתינה).",
      parameters: { type: "OBJECT", properties: { id: { type: S }, query: { type: S }, date: { type: S }, amount: { type: N }, purpose: { type: S }, category: { type: S }, owner: { type: S }, new_date: { type: S }, time: { type: S }, details: { type: S }, confirm_pending: { type: B } } } },
    { name: "delete_expense", description: "מחיקת הוצאה מחלונית כספים (עם אישור משתמש), או מיזוג אוטומטי של הוצאות כפולות עם merge_duplicates_only=true.",
      parameters: { type: "OBJECT", properties: { id: { type: S }, query: { type: S }, date: { type: S }, merge_duplicates_only: { type: B } } } },

    // מטרות, נסיעות, כביסה, ניווט ובדיקת בעיות
    { name: "manage_weekly_goals", description: "שליפה (list), הוספה/עדכון (set) או מחיקה (delete) של מטרות שעות שבועיות.",
      parameters: { type: "OBJECT", properties: { action: { type: S, description: "list / set / delete" }, owner: { type: S }, title: { type: S }, weekly_hours: { type: N }, id: { type: S } } } },
    { name: "travel_and_navigation", description: "חישוב זמן נסיעה (action='estimate_travel'), תכנון כביסה (action='laundry_plan'), או מעבר למסך באפליקציה (action='open_screen', screen='calendar'|'tasks'|'shopping'|'stats'|'finance'|'settings'|'daily_summary').",
      parameters: { type: "OBJECT", properties: { action: { type: S }, from_address: { type: S }, to_address: { type: S }, screen: { type: S } }, required: ["action"] } },
    { name: "set_travel_places", description: "הגדרת כתובת הבית וכתובת העבודה לחישוב נסיעות אוטומטי (ברירת מחדל לעבודה: מקוה ישראל, חולון). לאחר ההגדרה כל הנסיעות מחושבות מחדש.",
      parameters: { type: "OBJECT", properties: { home_address: { type: S }, work_address: { type: S } } } },
    { name: "remember_place", description: "שמירה, שליפה, חיפוש או מחיקה של כתובת קבועה לשם של אירוע/מקום/פעילות (למשל: place_name='ציפורניים לננה', address='ישראל שמיט 5 חריש'). בפעמים הבאות שייקבע אירוע/משימה בשם דומה ('ציפורניים') הכתובת והנסיעה יתווספו אוטומטית! action: 'save' | 'list' | 'delete' | 'lookup'.",
      parameters: { type: "OBJECT", properties: { action: { type: S, description: "save / list / delete / lookup" }, place_name: { type: S, description: "שם המקום או הפעילות (למשל 'ציפורניים לננה', 'מספרה', 'הורים')" }, address: { type: S, description: "הכתובת בישראל (רחוב ומספר, עיר)" }, owner: { type: S } }, required: ["action"] } },
    { name: "plan_travel", description: "חישוב מחדש של זמני נסיעה אוטומטיים לאירועים עם יעד בטווח ימים קרוב (נקודת מוצא: אירוע קודם / עבודה / בית). התראה תופעל רק ליציאה להלוך.",
      parameters: { type: "OBJECT", properties: { days: { type: N } } } },
    { name: "check_problems", description: "בדיקת בעיות ביומן ובכספים: חפיפות (כולל התנגשות עם זמני נסיעה), משימות באיחור, עומס יתר, וחריגות תקציב.",
      parameters: { type: "OBJECT", properties: { days: { type: N } } } },
    { name: "web_search", description: "חיפוש חי בגוגל ואימות מידע באינטרנט בזמן אמת (עובדות, שעות פתיחה, כתובות וטלפונים של עסקים, מזג אוויר, זמני היום/שבת/חגים, מחירים, חדשות, תאריכי אירועים/משחקים, או בדיקת קישור URL). הפעל בכל פעם שהמשתמש מבקש לחפש/לבדוק בגוגל או כשצריך לאמת מידע חיצוני.",
      parameters: { type: "OBJECT", properties: { query: { type: S, description: "שאילתת החיפוש הממוקדת לגוגל" }, url: { type: S, description: "אופציונלי: כתובת אתר ספציפית לבדיקה" } }, required: ["query"] } }
  ];

  async function setTravelPlaces({ home_address, work_address }) {
    const tr = window.BNTravel;
    if (!tr) return { error: "מודול הנסיעות לא זמין" };
    if (home_address && String(home_address).trim()) tr.setHome(String(home_address).trim());
    if (work_address && String(work_address).trim()) tr.setWork(String(work_address).trim());
    const r = await tr.autoPlanRange(14);
    return { ok: true, home: tr.getHomeAddr() || null, work: tr.getWork(), updated_events: r.changed || 0, needs_home: !tr.getHomeAddr() };
  }

  async function planTravel({ days }) {
    const tr = window.BNTravel;
    if (!tr) return { error: "מודול הנסיעות לא זמין" };
    if (!tr.getHomeAddr()) return { error: "חסרה כתובת בית", needs_home: true, hint: "בקש מהמשתמש את כתובת הבית וקרא ל-set_travel_places" };
    const r = await tr.autoPlanRange(Math.max(1, Math.min(30, Number(days) || 14)));
    return { ok: true, updated_events: r.changed || 0, home: tr.getHomeAddr(), work: tr.getWork() };
  }

  // ---------- חשיבה משותפת: הצעות שעות וחוקים אישיים ----------
  function suggestSlotsTool({ title, date, start_time, duration_minutes, days_ahead, owner, exclude_id, urgency, address }) {
    if (!window.GihariRules) return { error: "מנוע החוקים לא זמין" };
    const d = resolveDate(date);
    if (!d) return { error: "תאריך לא תקין (YYYY-MM-DD)" };
    const t = String(title || "").trim() || "משימה";
    const res = window.GihariRules.suggest({
      title: t, dk: dkOf(d), duration: Number(duration_minutes) || 45, targetTime: start_time && validTime(start_time) ? pad(start_time) : null,
      owner: owner ? userOf(owner) : null, excludeId: exclude_id || null, urgency, address,
      maxDays: Math.max(0, Math.min(14, days_ahead == null ? 6 : Number(days_ahead))), count: 3
    });
    return res.length
      ? { suggestions: res, note: "ההצעות כבר מדורגות לפי החוקים והשגרה. הצג 2 הכי טובות עם הנימוק, וסיים בשאלה: " + window.GihariRules.CLOSING_QUESTION }
      : { suggestions: [], note: "לא נמצא חלון מתאים בטווח. הצע למשתמש להרחיב את הטווח או לוותר על חוק." };
  }

  async function manageGihariRules({ action, text, kind, keyword, days, from, to, hard, id }) {
    const R = window.GihariRules;
    if (!R) return { error: "מנוע החוקים לא זמין" };
    const act = String(action || "list").toLowerCase();
    if (act === "list") return { rules: R.loadCustom().map((r) => ({ id: r.id, text: r.text, kind: r.kind || "note" })) };
    if (act === "delete") {
      const all = R.loadCustom();
      const target = all.find((r) => r.id === id) || all.find((r) => text && r.text.includes(String(text)));
      if (!target) return { error: "לא נמצא חוק למחיקה" };
      await R.deleteRule(target.id);
      return { ok: true, deleted: target.text };
    }
    if (act === "add") {
      const t = String(text || "").trim();
      if (!t) return { error: "חסר נוסח החוק" };
      const k = ["note", "avoid_time", "only_time", "avoid_day"].includes(kind) ? kind : "note";
      const rule = {
        id: "r" + Date.now().toString(36), text: t, kind: k, keyword: String(keyword || "").trim(),
        days: Array.isArray(days) ? days.map(Number).filter((n) => n >= 0 && n <= 6) : [],
        from: validTime(from) ? pad(from) : "", to: validTime(to) ? pad(to) : "", hard: hard === true, createdAt: Date.now()
      };
      await R.saveRule(rule);
      return { ok: true, id: rule.id, text: rule.text, enforced_by_code: k !== "note" };
    }
    return { error: "פעולה לא מוכרת (list / add / delete)" };
  }

  async function webSearchTool({ query, url }) {
    if (!window.GihariAgent || typeof window.GihariAgent.searchWeb !== "function") {
      return { error: "מנוע החיפוש בגוגל לא זמין" };
    }
    return await window.GihariAgent.searchWeb({ query, url });
  }

  async function rememberPlaceTool({ action, place_name, address, owner }) {
    const tr = window.BNTravel;
    if (!tr) return { error: "מודול הנסיעות לא זמין" };
    const act = String(action || "list").toLowerCase();
    if (act === "list") {
      const places = (tr.getLearnedPlaces?.() || []).map((p) => ({ name: p.label, address: p.addr, aliases: p.aliases, owner: p.owner }));
      return { count: places.length, places };
    }
    if (act === "delete") {
      const removed = tr.forgetAddress?.(place_name || address || "");
      if (!removed) return { error: "לא נמצא מקום שמור בשם הזה" };
      return { ok: true, deleted: removed.label, address: removed.addr };
    }
    if (act === "lookup") {
      const q = String(place_name || "").trim();
      if (!q) return { error: "חסר שם מקום לחיפוש" };
      const found = await tr.resolvePlaceForEvent?.({ title: q, owner: owner ? userOf(owner) : null, allowOnline: true });
      return found ? { ok: true, place_name: q, address: found.addr, source: found.source } : { ok: false, message: "לא נמצאה כתובת שמורה או ציבורית למקום הזה" };
    }
    if (act === "save") {
      const name = String(place_name || "").trim();
      let addr = String(address || "").trim();
      if (!name) return { error: "חסר שם המקום/הפעילות" };
      if (!addr) {
        const online = await tr.resolveVenueOnline?.(name, { force: true });
        if (online?.addr) addr = online.addr;
      }
      if (!addr) return { error: "חסרה כתובת לשמירה" };
      const saved = tr.rememberAddress?.(name, addr, owner ? userOf(owner) : null);
      try { tr.savePlace?.(name, addr); } catch {}
      const replanned = await tr.autoPlanRange?.(14);
      return { ok: true, place_name: saved?.label || name, address: addr, aliases: saved?.aliases || [name], updated_events: replanned?.changed || 0 };
    }
    return { error: "פעולה לא מוכרת (save / list / delete / lookup)" };
  }

  const handlers = {
    remember_place: rememberPlaceTool,
    web_search: webSearchTool,
    suggest_slots: suggestSlotsTool,
    manage_gihari_rules: manageGihariRules,
    get_schedule: getSchedule,
    find_items: findItems,
    get_undated_tasks: getUndatedTasks,
    get_free_slots: getFreeSlots,
    create_item: createItem,
    update_item: updateItem,
    set_done: setDone,
    delete_item: deleteItem,
    set_alarm_reminder: setAlarmReminder,
    set_day_status: setDayVacationOrSick,
    manage_special_countdown: manageSpecialCountdown,
    get_shopping_list: getShopping,
    add_shopping_item: addShopping,
    update_shopping_item: updateShoppingItem,
    delete_shopping_item: deleteShoppingItem,
    get_finance_summary: getFinanceSummary,
    list_expenses: listExpenses,
    add_expense: addExpenseTool,
    update_expense: updateExpenseTool,
    delete_expense: deleteExpenseTool,
    manage_weekly_goals: manageWeeklyGoals,
    travel_and_navigation: travelAndNavigation,
    set_travel_places: setTravelPlaces,
    plan_travel: planTravel,
    check_problems: checkProblems
  };

  async function run(name, args) {
    const fn = handlers[name];
    if (!fn) return { error: `כלי לא מוכר: ${name}` };
    try { return await fn(args || {}); } catch (e) { console.warn("Gihari tool error", name, e); return { error: "שגיאה בביצוע הכלי" }; }
  }

  window.GihariTools = { declarations, run, undoLast, canUndo: () => undoStack.length > 0, checkProblems, ilNow, DAY_NAMES };
})();
