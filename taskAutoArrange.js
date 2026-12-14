// =========================================================================
// BNAPP Smart Calendar Conflict Resolver + Task Placer (taskAutoArrange.js)
//
//  * Scans ALL timed items (events + tasks) in the real calendar cache (state.cache.events)
//  * Strict overlap rule: startA < endB && startB < endA  (touching 08:00-08:00 is NOT a conflict)
//    -> catches: full overlap, partial overlap, one inside the other (starts/ends inside)
//  * Owner aware: binyamin vs nana never conflict; shared conflicts with both; same owner conflicts
//  * Travel time attached to an item (travelToMinutes / travelFromMinutes) is real busy time
//  * Proposes a conflict-free slot for the item that should move (tasks move, fixed events don't),
//    and ASKS the user which one to move when it is not obvious (event vs event)
//  * NOTHING changes automatically: every card is approved / rejected individually
//
//  NOTE: `state` is a top-level `const` in app.js -> it is NOT `window.state`.
//        It is accessed by its bare name (shared global lexical scope).
// =========================================================================
(function () {
  "use strict";

  const HORIZON_DAYS = 30;
  const URGENCY_RANK = { today: 0, week: 1, month: 2, none: 3 };
  const URGENCY_DAYS = { today: 1, week: 7, month: 30, none: 14 };
  const DAY_NAMES_HE = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

  const $ = (id) => document.getElementById(id);

  function S() {
    try { return typeof state !== "undefined" ? state : null; } catch { return null; }
  }
  function call(fn, ...args) {
    try { return typeof fn === "function" ? fn(...args) : undefined; } catch { return undefined; }
  }
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function toMins(t) {
    if (!t || typeof t !== "string" || !t.includes(":")) return null;
    const [h, m] = t.split(":").map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
  }
  function fromMins(m) {
    const c = Math.max(0, Math.min(23 * 60 + 59, Math.round(Number(m) || 0)));
    return `${String(Math.floor(c / 60)).padStart(2, "0")}:${String(c % 60).padStart(2, "0")}`;
  }
  const overlaps = (aS, aE, bS, bE) => aS < bE && bS < aE;
  // time ranges must stay left-to-right inside RTL Hebrew text (isolate with LRI ... PDI)
  const rng = (a, b) => `\u2066${fromMins(a)}\u2013${fromMins(b)}\u2069`;

  function ownerLabel(o) {
    return o === "nana" ? "ננה" : o === "shared" ? "משותף" : "בנימין";
  }
  function ownersConflict(o1, o2) {
    o1 = o1 || "shared";
    o2 = o2 || "shared";
    return o1 === "shared" || o2 === "shared" || o1 === o2;
  }
  function ownerUsers(o) {
    return o === "nana" ? ["nana"] : o === "binyamin" ? ["binyamin"] : ["binyamin", "nana"];
  }
  function relevantTo(owner, scope) {
    return scope === "all" || (owner || "shared") === "shared" || owner === scope;
  }

  function dayLabel(dk) {
    if (!dk || dk === "undated") return "ללא תאריך";
    try {
      const d = call(parseDateKey, dk) || new Date(dk + "T12:00:00");
      return `יום ${DAY_NAMES_HE[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
    } catch { return dk; }
  }

  // ---------------------------------------------------------------- data
  function collectDay(st, dk) {
    const dayObj = st.cache?.events?.[dk] || {};
    const out = [];
    Object.entries(dayObj).forEach(([id, ev]) => {
      if (!ev) return;
      if (call(isDefaultEvent, ev)) return;
      if (call(isRoutineStatEvent, ev)) return;
      if (ev.completed || ev.completedAt) return;
      if (call(shouldHideRecurringParentOnDate, ev, id, dk, dayObj)) return;
      if (call(shouldSuppressEventOnDate, ev, dk)) return;
      const s = toMins(ev.startTime);
      if (s === null) return;
      let dur = Number(call(getEffectiveDurationMinutes, ev));
      if (!Number.isFinite(dur) || dur <= 0) dur = 60;
      const e = Math.min(1440, s + dur);
      out.push({
        key: `${dk}/${id}`,
        id,
        dk,
        title: ev.title || "(ללא כותרת)",
        owner: ev.owner || "shared",
        type: ev.type === "task" ? "task" : "event",
        urgency: ev.urgency || "none",
        start: s,
        end: e,
        dur: e - s,
        tTo: Number(ev.travelToMinutes) || 0,
        tFrom: Number(ev.travelFromMinutes) || 0
      });
    });
    return out;
  }

  function planDays(focusDk) {
    const now = new Date();
    const days = [];
    const seen = new Set();
    const add = (d) => {
      const dk = call(dateKeyFromDate, d);
      if (!dk || seen.has(dk)) return;
      seen.add(dk);
      days.push({ dk, date: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0) });
    };
    if (focusDk && focusDk !== "undated") {
      const fd = call(parseDateKey, focusDk);
      if (fd) add(fd);
    }
    for (let i = 0; i < HORIZON_DAYS; i++) add(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, 12, 0, 0));
    days.sort((a, b) => a.dk.localeCompare(b.dk));
    return days;
  }

  function buildModel(st, days) {
    const model = new Map();
    let total = 0;
    days.forEach((d) => {
      const list = collectDay(st, d.dk);
      total += list.length;
      model.set(d.dk, list);
    });
    return { model, total };
  }

  // -------------------------------------------------------------- conflicts
  function travelSegs(x) {
    const r = [];
    if (x.tTo > 0) r.push([x.start - x.tTo, x.start]);
    if (x.tFrom > 0) r.push([x.end, x.end + x.tFrom]);
    return r;
  }

  function pairConflict(a, b) {
    if (a.key === b.key) return null;
    if (!ownersConflict(a.owner, b.owner)) return null;
    if (overlaps(a.start, a.end, b.start, b.end)) {
      return { kind: "core", from: Math.max(a.start, b.start), to: Math.min(a.end, b.end) };
    }
    for (const [s, e] of travelSegs(a)) {
      if (overlaps(s, e, b.start, b.end)) return { kind: "travel", travelOf: a, from: Math.max(s, b.start), to: Math.min(e, b.end) };
    }
    for (const [s, e] of travelSegs(b)) {
      if (overlaps(s, e, a.start, a.end)) return { kind: "travel", travelOf: b, from: Math.max(s, a.start), to: Math.min(e, a.end) };
    }
    return null;
  }

  function describeConflict(a, b, c) {
    if (c.kind === "travel") {
      return `🚗 זמן הנסיעה של "${c.travelOf.title}" חופף ל-${c.travelOf === a ? `"${b.title}"` : `"${a.title}"`} (${rng(c.from, c.to)})`;
    }
    if (a.start === b.start && a.end === b.end) return `חפיפה מלאה – שניהם בדיוק באותה שעה (${rng(a.start, a.end)})`;
    const aInB = a.start >= b.start && a.end <= b.end;
    const bInA = b.start >= a.start && b.end <= a.end;
    if (aInB) return `"${a.title}" מתחיל ונגמר בתוך "${b.title}"`;
    if (bInA) return `"${b.title}" מתחיל ונגמר בתוך "${a.title}"`;
    const startsInside = (x, y) => x.start > y.start && x.start < y.end;
    if (startsInside(b, a)) return `"${b.title}" מתחיל בזמן ש-"${a.title}" עוד מתקיים (חפיפה ${rng(c.from, c.to)})`;
    return `"${a.title}" מתחיל בזמן ש-"${b.title}" עוד מתקיים (חפיפה ${rng(c.from, c.to)})`;
  }

  function findConflicts(model, scope, skipPairs, focusDk, onlyDk = null) {
    const out = [];
    for (const [dk, list] of model) {
      if (onlyDk && dk !== onlyDk) continue;
      const sorted = list.slice().sort((x, y) => x.start - y.start || x.end - y.end);
      for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) {
          const a = sorted[i], b = sorted[j];
          if (b.start >= a.end + Math.max(a.tFrom, 0) + 600) break; // sorted: nothing further can touch
          if (!relevantTo(a.owner, scope) && !relevantTo(b.owner, scope)) continue;
          const pk = [a.key, b.key].sort().join("|");
          if (skipPairs.has(pk)) continue;
          const c = pairConflict(a, b);
          if (c) out.push({ dk, a, b, c, pk });
        }
      }
    }
    out.sort((x, y) => {
      const fx = x.dk === focusDk ? 0 : 1, fy = y.dk === focusDk ? 0 : 1;
      return fx - fy || x.dk.localeCompare(y.dk) || x.a.start - y.a.start;
    });
    return out;
  }

  // ------------------------------------------------------------ slot search
  function dayWindow(day, mode, now) {
    const todayDk = call(dateKeyFromDate, now);
    if (day.dk < todayDk) return null;
    if (call(isSacredDay, day.date)) return null;
    const dow = day.date.getDay();
    let lo = mode === "place" ? 8 * 60 : 7 * 60;
    let hi = mode === "place" ? 22 * 60 + 30 : 23 * 60;
    if (dow === 6) return null;
    if (dow === 5) {
      let candle = 16 * 60 + 30;
      const c = call(getCandleTimeForDate, day.date);
      if (c && typeof c.getHours === "function") candle = c.getHours() * 60 + c.getMinutes();
      hi = Math.min(hi, candle - 90);
    }
    if (day.dk === todayDk) lo = Math.max(lo, Math.ceil((now.getHours() * 60 + now.getMinutes() + 10) / 5) * 5);
    return hi - lo >= 15 ? [lo, hi] : null;
  }

  function routineBlocks(day, owner, mode) {
    const blocks = [];
    ownerUsers(owner).forEach((u) => {
      const specs = call(getDailyRoutineSpecsForUser, day.date.getDay(), day.dk, u) || [];
      specs.forEach((sp) => {
        if (!sp) return;
        if (sp.owner === "binyamin" && u !== "binyamin") return;
        if (sp.owner === "nana" && u !== "nana") return;
        if (sp.statCategory === "זמן פנוי") return;
        // when RESOLVING a task the user already put during work hours, work is not a blocker
        if (mode === "resolve" && sp.statCategory === "עבודה") return;
        const s = toMins(sp.startTime), e = toMins(sp.endTime);
        if (s !== null && e !== null && e > s) blocks.push({ s, e, kind: "routine" });
      });
    });
    return blocks;
  }

  function otherBlocks(item, dk, model) {
    const blocks = [];
    (model.get(dk) || []).forEach((o) => {
      if (o.key === item.key) return;
      if (!ownersConflict(o.owner, item.owner)) return;
      blocks.push({ s: o.start, e: o.end, kind: "core" });
      travelSegs(o).forEach(([s, e]) => blocks.push({ s, e, kind: "travel" }));
    });
    return blocks;
  }

  function slotFree(item, s, blocks) {
    const e = s + item.dur;
    for (const b of blocks) {
      if (overlaps(s, e, b.s, b.e)) return false; // core of item vs everything
    }
    if (item.tTo > 0) {
      for (const b of blocks) if (b.kind !== "travel" && overlaps(s - item.tTo, s, b.s, b.e)) return false;
    }
    if (item.tFrom > 0) {
      for (const b of blocks) if (b.kind !== "travel" && overlaps(e, e + item.tFrom, b.s, b.e)) return false;
    }
    return true;
  }

  function findClosestSlotOnDay(item, day, win, blocks, mode, targetStart) {
    const lo = win[0] + item.tTo;
    const hi = win[1] - item.tFrom - item.dur;
    if (hi < lo) return null;
    let best = null;
    for (let s = lo; s <= hi; s += 5) {
      if (!slotFree(item, s, blocks)) continue;
      // במצב פתרון חפיפה: המרחק המינימלי מהשעה המקורית של המשימה (עדיפות קלה להצמדה מדויקת או לרבע שעה)
      const dist = mode === "place"
        ? s - lo + (s % 15 ? 2000 : 0)
        : Math.abs(s - targetStart) + (s % 15 ? 0.25 : 0);
      if (!best || dist < best.dist) best = { s, dist };
      if (mode === "place" && s % 15 === 0) break;
    }
    return best ? { dk: day.dk, start: best.s, end: best.s + item.dur } : null;
  }

  function findSlot(item, model, days, mode, startDk, maxDays, targetStart, now) {
    const startIdx = Math.max(0, days.findIndex((d) => d.dk >= startDk));
    let scanned = 0;
    for (let i = startIdx; i < days.length && scanned < maxDays; i++, scanned++) {
      const day = days[i];
      const win = dayWindow(day, mode, now);
      if (!win) continue;
      const evBlocks = otherBlocks(item, day.dk, model);
      const rBlocks = routineBlocks(day, item.owner, mode);
      const slot = findClosestSlotOnDay(item, day, win, evBlocks.concat(rBlocks), mode, targetStart);
      // בפתרון חפיפה: תמיד מעדיפים חלון פנוי באותו היום (במועד הקרוב ביותר לשעת המשימה המקורית)
      if (slot) return slot;

      // אם באותו היום לא נמצא חלון בגלל שגרת ערב/התארגנות – בודקים שוב באותו היום מול אירועים+שינה בלבד
      // לפני שגולשים ליום אחר
      if (mode === "resolve" && day.dk === item.dk) {
        const sleepOnly = rBlocks.filter((b) => b.s === 0);
        const relaxedSlot = findClosestSlotOnDay(item, day, win, evBlocks.concat(sleepOnly), mode, targetStart);
        if (relaxedSlot) return relaxedSlot;
      }
    }
    return null;
  }

  // --------------------------------------------------------------- proposals
  function itemInfo(it) {
    return { key: it.key, id: it.id, dk: it.dk, start: it.start, end: it.end, dur: it.dur, title: it.title, owner: it.owner, type: it.type };
  }

  function relocate(model, item, slot) {
    const old = model.get(item.dk);
    if (old) {
      const idx = old.findIndex((x) => x.key === item.key);
      if (idx >= 0) old.splice(idx, 1);
    }
    item.dk = slot.dk;
    item.start = slot.start;
    item.end = slot.end;
    if (!model.has(slot.dk)) model.set(slot.dk, []);
    model.get(slot.dk).push(item);
  }

  function pickDefaultMover(a, b, locked) {
    const ma = a.type === "task" && !locked.has(a.key);
    const mb = b.type === "task" && !locked.has(b.key);
    if (ma && mb) {
      const ra = URGENCY_RANK[a.urgency] ?? 3, rb = URGENCY_RANK[b.urgency] ?? 3;
      if (ra !== rb) return ra > rb ? "a" : "b"; // less urgent moves
      if (a.start !== b.start) return a.start > b.start ? "a" : "b"; // later one moves
      return "b";
    }
    if (ma) return "a";
    if (mb) return "b";
    return null;
  }

  function buildProposals(opts = {}) {
    const st = S();
    const result = { cards: [], stats: { items: 0, days: 0 }, scope: "all", dayOnly: false, focusDk: null };
    if (!st || !st.cache) return result;

    const now = new Date();
    const cu = st.currentUser || "binyamin";
    const scope = opts.scope || (cu === "shared" ? "all" : cu);
    result.scope = scope;
    const focusDk = opts.focusDateKey || null;
    const dayOnly = Boolean(opts.dayOnly && focusDk && focusDk !== "undated");
    result.dayOnly = dayOnly;
    result.focusDk = focusDk;

    const days = planDays(focusDk);
    const { model, total } = buildModel(st, days);
    result.stats = dayOnly
      ? { items: (model.get(focusDk) || []).length, days: 1 }
      : { items: total, days: days.length };

    const locked = new Set();
    const origin = new Map();
    const skipPairs = new Set();
    let n = 0;

    // -------- A. real conflicts (במצב חלונית יום: רק חפיפות של אותו היום!)
    for (let guard = 0; guard < 80; guard++) {
      const all = findConflicts(model, scope, skipPairs, focusDk, dayOnly ? focusDk : null);
      if (!all.length) break;
      const { a, b, c, pk } = all[0];
      skipPairs.add(pk);

      const aInfo = itemInfo(a), bInfo = itemInfo(b);
      const defaultMover = pickDefaultMover(a, b, locked);
      const slotFor = (it) => {
        if (locked.has(it.key)) return null;
        const startDk = it.dk < call(dateKeyFromDate, now) ? call(dateKeyFromDate, now) : it.dk;
        return findSlot(it, model, days, "resolve", startDk, HORIZON_DAYS, it.start, now);
      };
      const optA = slotFor(a), optB = slotFor(b);
      let mover = defaultMover;
      if (mover === "a" && !optA) mover = optB && b.type === "task" ? "b" : null;
      if (mover === "b" && !optB) mover = optA && a.type === "task" ? "a" : null;

      const card = {
        id: `c${++n}`,
        kind: "conflict",
        a: aInfo,
        b: bInfo,
        why: describeConflict(a, b, c),
        options: { a: optA, b: optB },
        mover,
        slot: mover ? (mover === "a" ? optA : optB) : null,
        askWhich: !defaultMover, // both fixed events -> user must choose
        decision: "pending",
        manual: false
      };
      if (mover) {
        const mv = mover === "a" ? a : b;
        if (!origin.has(mv.key)) origin.set(mv.key, itemInfo(mv));
        card.from = origin.get(mv.key);
        relocate(model, mv, card.slot);
        locked.add(mv.key);
      }
      result.cards.push(card);
    }

    // במצב פתיחה מתוך חלונית היום – מציגים אך ורק חפיפות של אותו היום, ללא שאר המשימות
    if (dayOnly) return result;

    // -------- B. placing tasks that have no time / no date
    const todayDk = call(dateKeyFromDate, now);
    const unplaced = [];
    const pushUnplaced = (dk, id, ev) => {
      if (!ev || ev.type !== "task") return;
      if (ev.completed || ev.completedAt || ev.reviewIgnored) return;
      if (call(isDefaultEvent, ev) || call(isRoutineStatEvent, ev)) return;
      if (ev.isRecurringParent || ev.isRecurringInstance || ev.parentId) return;
      if (ev.recurring && ev.recurring !== "none") return;
      const owner = ev.owner || "shared";
      if (!relevantTo(owner, scope)) return;
      if (dk !== "undated" && call(shouldSuppressEventOnDate, ev, dk)) return;
      let dur = Number(call(getEffectiveDurationMinutes, ev));
      if (!Number.isFinite(dur) || dur <= 0) dur = 45;
      dur = Math.max(15, Math.min(240, dur));
      unplaced.push({
        key: `${dk}/${id}`, id, dk, title: ev.title || "(ללא כותרת)", owner, type: "task",
        urgency: ev.urgency || "none", start: null, end: null, dur,
        tTo: Number(ev.travelToMinutes) || 0, tFrom: Number(ev.travelFromMinutes) || 0
      });
    };
    Object.entries(st.cache.events?.undated || {}).forEach(([id, ev]) => pushUnplaced("undated", id, ev));
    days.forEach((d) => {
      Object.entries(st.cache.events?.[d.dk] || {}).forEach(([id, ev]) => {
        if (ev && ev.type === "task" && !toMins(ev.startTime) && ev.startTime !== "00:00") pushUnplaced(d.dk, id, ev);
      });
    });
    unplaced.sort((x, y) => (URGENCY_RANK[x.urgency] ?? 3) - (URGENCY_RANK[y.urgency] ?? 3));

    unplaced.slice(0, 25).forEach((it) => {
      const pref = it.dk !== "undated" && it.dk >= todayDk ? it.dk : todayDk;
      const limit = URGENCY_DAYS[it.urgency] || 14;
      let slot = findSlot(it, model, days, "place", pref, limit, 0, now);
      let note = "";
      if (!slot) {
        slot = findSlot(it, model, days, "place", pref, HORIZON_DAYS, 0, now);
        note = " (אין חלון בטווח הדחיפות – הוצע המועד הקרוב ביותר)";
      }
      const urgTxt = it.urgency === "today" ? " • דחוף להיום" : it.urgency === "week" ? " • דחוף לשבוע" : it.urgency === "month" ? " • דחוף לחודש" : "";
      const card = {
        id: `c${++n}`,
        kind: "place",
        a: itemInfo(it),
        b: null,
        why: (it.dk === "undated" ? "משימה ללא תאריך – שיבוץ בחלון פנוי" : "משימה ללא שעה – שיבוץ בחלון פנוי") + urgTxt + note,
        options: { a: slot, b: null },
        mover: slot ? "a" : null,
        slot,
        from: itemInfo(it),
        askWhich: false,
        decision: "pending",
        manual: false
      };
      if (slot) {
        relocate(model, { ...it, dk: it.dk }, slot);
        // keep the model consistent for the next placement (unplaced items are not in the model yet)
      }
      result.cards.push(card);
    });

    return result;
  }

  // -------------------------------------------------------------------- UI
  let cur = { cards: [], stats: { items: 0, days: 0 }, scope: "all" };
  let scopeChoice = "mine"; // mine | all

  function curScope() {
    const st = S();
    const cu = st?.currentUser || "binyamin";
    if (scopeChoice === "all" || cu === "shared") return "all";
    return cu;
  }

  function slotText(s) {
    return s ? `${dayLabel(s.dk)} • ${rng(s.start, s.end)}` : "—";
  }
  function infoLine(i) {
    const time = i.start === null || i.start === undefined ? "ללא שעה" : rng(i.start, i.end);
    return `${i.type === "task" ? "📝" : "📅"} <strong>${esc(i.title)}</strong> <span class="aa-own aa-own-${esc(i.owner)}">${esc(ownerLabel(i.owner))}</span> <span class="aa-when">${esc(dayLabel(i.dk))} • ${esc(time)}</span>`;
  }

  function liveWarn(card) {
    const st = S();
    if (!st || !card.slot || !card.mover) return "";
    const mv = card.mover === "a" ? card.a : card.b;
    const others = collectDay(st, card.slot.dk).filter((o) => o.key !== mv.key);
    const me = { key: mv.key, owner: mv.owner, start: card.slot.start, end: card.slot.end, tTo: 0, tFrom: 0 };
    const mine = collectDay(st, mv.dk).find((x) => x.key === mv.key);
    if (mine) { me.tTo = mine.tTo; me.tFrom = mine.tFrom; }
    for (const o of others) {
      const c = pairConflict(me, o);
      if (c) return `⚠️ המועד הזה חופף ל-"${o.title}" (${rng(o.start, o.end)})`;
    }
    return "";
  }

  function renderCard(card, idx) {
    const cls = card.decision === "approved" ? "is-approved" : card.decision === "rejected" ? "is-rejected" : "";
    let body = "";
    if (card.kind === "conflict") {
      const canA = !!card.options.a, canB = !!card.options.b;
      const pick = (side, i) =>
        `<button type="button" class="aa-pick${card.mover === side ? " active" : ""}" data-aa-pick="${side}" data-aa-idx="${idx}" ${(side === "a" ? canA : canB) ? "" : "disabled"}>הזז את: ${esc(i.title)}</button>`;
      body = `
        <div class="aa-pair">
          <div class="aa-pair-row">${infoLine(card.a)}</div>
          <div class="aa-pair-vs">⚡ מתנגש עם</div>
          <div class="aa-pair-row">${infoLine(card.b)}</div>
        </div>
        <div class="aa-reason">💡 ${esc(card.why)}</div>
        ${card.askWhich && !card.mover ? `<div class="aa-q">❓ שניהם אירועים קבועים – מה להזיז? (או "דחה" כדי להשאיר כמו שזה)</div>` : ""}
        <div class="aa-pick-row">${pick("a", card.a)}${pick("b", card.b)}</div>`;
    } else {
      body = `<div class="aa-pair"><div class="aa-pair-row">${infoLine(card.a)}</div></div><div class="aa-reason">💡 ${esc(card.why)}</div>`;
    }

    let slotHtml = "";
    if (card.slot && card.mover) {
      const warn = liveWarn(card);
      slotHtml = `
        <div class="aa-slot">
          <div class="aa-slot-lbl">⬅️ מוצע:</div>
          <input type="date" class="aa-inp" data-aa-date="${idx}" value="${esc(card.slot.dk)}" />
          <input type="time" class="aa-inp" data-aa-time="${idx}" value="${esc(fromMins(card.slot.start))}" />
          <span class="aa-slot-end">עד ${esc(fromMins(card.slot.end))}${card.manual ? " (ידני)" : ""}</span>
        </div>
        ${warn ? `<div class="aa-warn">${esc(warn)}</div>` : ""}`;
    } else if (card.kind === "place" || card.mover === null) {
      slotHtml = `<div class="aa-warn">${card.askWhich ? "בחר איזה פריט להזיז כדי לראות מועד מוצע." : "לא נמצא חלון פנוי ב-30 הימים הקרובים."}</div>`;
    }

    const badge =
      card.decision === "approved" ? `<span class="aa-status-pill ok">✅ אושר לשמירה</span>`
      : card.decision === "rejected" ? `<span class="aa-status-pill no">✕ נדחה (ללא שינוי)</span>`
      : `<span class="aa-status-pill wait">⏳ ממתין להחלטה</span>`;
    const canApprove = !!(card.slot && card.mover);

    return `
      <div class="aa-card ${cls}" data-aa-idx="${idx}">
        <div class="aa-kind">${card.kind === "conflict" ? "🔴 חפיפה" : "🟢 שיבוץ"}</div>
        ${body}${slotHtml}
        <div class="aa-card-footer">
          ${badge}
          <div class="aa-card-btns">
            <button type="button" class="aa-btn approve${card.decision === "approved" ? " active" : ""}" data-aa-action="approve" data-aa-idx="${idx}" ${canApprove ? "" : "disabled"}>✅ אשר</button>
            <button type="button" class="aa-btn reject${card.decision === "rejected" ? " active" : ""}" data-aa-action="reject" data-aa-idx="${idx}">✕ דחה</button>
          </div>
        </div>
      </div>`;
  }

  function updateSummary() {
    const approved = cur.cards.filter((c) => c.decision === "approved").length;
    const rejected = cur.cards.filter((c) => c.decision === "rejected").length;
    const conflicts = cur.cards.filter((c) => c.kind === "conflict").length;
    const places = cur.cards.length - conflicts;
    const save = $("btnAutoArrangeSaveApproved");
    if (save) {
      save.disabled = approved === 0;
      save.textContent = approved ? `💾 שמור ביומן שינויים שאושרו (${approved})` : "💾 אשר לפחות שינוי אחד כדי לשמור";
    }
    const sub = $("autoArrangeSub");
    if (sub) {
      const scanned = cur.dayOnly && cur.focusDk
        ? `${dayLabel(cur.focusDk)} • נסרקו ${cur.stats.items} פריטים`
        : `נסרקו ${cur.stats.items} פריטים ב-${cur.stats.days} ימים`;
      sub.textContent = cur.cards.length
        ? cur.dayOnly
          ? `${scanned} • ${conflicts} חפיפות • אושרו ${approved}, נדחו ${rejected}`
          : `${scanned} • ${conflicts} חפיפות, ${places} משימות לשיבוץ • אושרו ${approved}, נדחו ${rejected}`
        : `${scanned} – לא נמצאו חפיפות.`;
    }
    $("aaScopeMine")?.classList.toggle("active", scopeChoice === "mine");
    $("aaScopeAll")?.classList.toggle("active", scopeChoice === "all");
  }

  function render() {
    const listEl = $("autoArrangeList");
    if (!listEl) return;
    if (!cur.cards.length) {
      const dayTxt = cur.dayOnly && cur.focusDk ? `ב-${dayLabel(cur.focusDk)}` : `ב-${cur.stats.days} הימים הקרובים`;
      listEl.innerHTML = `
        <div class="aa-empty">
          <div class="aa-empty-ico">🎉</div>
          <div class="aa-empty-title">אין חפיפות ${cur.dayOnly && cur.focusDk ? `ב-${esc(dayLabel(cur.focusDk))}` : "ביומן"}</div>
          <div class="aa-empty-sub">נסרקו ${cur.stats.items} אירועים ומשימות ${esc(dayTxt)}${cur.scope === "all" ? "" : " (שלך + משותפים)"} – הכל מסודר. אפשר להחליף ל"הכל" כדי לבדוק גם את ננה.</div>
        </div>`;
    } else {
      listEl.innerHTML = cur.cards.map(renderCard).join("");
    }
    updateSummary();
  }

  function rebuild(opts) {
    cur = buildProposals({ ...opts, scope: curScope() });
    render();
  }

  let lastOpts = {};
  function open(opts = {}) {
    const modal = $("autoArrangeModal");
    if (!modal) return;
    lastOpts = opts;
    try { rebuild(opts); } catch (e) {
      console.warn("auto-arrange build failed", e);
      cur = { cards: [], stats: { items: 0, days: 0 }, scope: "all" };
      render();
      call(showToast, "⚠️ שגיאה בסריקת היומן");
    }
    modal.classList.remove("hidden");
  }

  async function saveApproved() {
    const approved = cur.cards.filter((c) => c.decision === "approved" && c.slot && c.mover);
    if (!approved.length) return call(showToast, "לא אושרו שינויים");
    const save = $("btnAutoArrangeSaveApproved");
    if (save) { save.disabled = true; save.textContent = "⏳ שומר…"; }

    let saved = 0;
    for (const card of approved) {
      const mv = card.mover === "a" ? card.a : card.b;
      const src = card.from || mv;
      const warn = liveWarn(card);
      if (warn) {
        const msg = `${warn}\nלשמור את "${mv.title}" בכל זאת?`;
        const ok = typeof window.bnappConfirm === "function"
          ? await window.bnappConfirm(msg, { title: "חפיפה חדשה", confirmText: "שמור בכל זאת", danger: false })
          : window.confirm(msg);
        if (!ok) continue;
      }
      const item = call(findCachedItem, src.id, src.dk);
      if (!item) continue;
      try {
        if (typeof moveItemsToDate === "function") {
          await moveItemsToDate([item], card.slot.dk, fromMins(card.slot.start));
          saved++;
        }
      } catch (e) { console.warn("move failed", e); }
    }
    call(showToast, saved ? `✅ נשמרו ${saved} שינויים שאושרו` : "לא נשמרו שינויים", 3200);
    try { rebuild(lastOpts); } catch { /* keep modal as is */ }
  }

  function bind() {
    const modal = $("autoArrangeModal");
    if (!modal) return;

    $("btnTasksAutoArrange")?.addEventListener("click", () => open({}));
    $("btnDayAutoArrange")?.addEventListener("click", () => {
      const dk = S()?.ui?.openDayKey || null;
      open({ focusDateKey: dk, dayOnly: Boolean(dk) });
    });
    $("aaScopeMine")?.addEventListener("click", () => { scopeChoice = "mine"; rebuild(lastOpts); });
    $("aaScopeAll")?.addEventListener("click", () => { scopeChoice = "all"; rebuild(lastOpts); });

    $("autoArrangeList")?.addEventListener("click", (e) => {
      const act = e.target.closest("[data-aa-action]");
      const pick = e.target.closest("[data-aa-pick]");
      if (act) {
        const card = cur.cards[Number(act.dataset.aaIdx)];
        if (!card) return;
        const v = act.dataset.aaAction === "approve" ? "approved" : "rejected";
        card.decision = card.decision === v ? "pending" : v;
        render();
      } else if (pick) {
        const card = cur.cards[Number(pick.dataset.aaIdx)];
        if (!card) return;
        const side = pick.dataset.aaPick;
        if (card.options[side]) {
          card.mover = side;
          card.slot = { ...card.options[side] };
          card.manual = false;
          card.from = side === "a" ? card.a : card.b;
          card.decision = "pending";
          render();
        }
      }
    });

    $("autoArrangeList")?.addEventListener("change", (e) => {
      const d = e.target.closest("[data-aa-date]");
      const t = e.target.closest("[data-aa-time]");
      const idx = d ? Number(d.dataset.aaDate) : t ? Number(t.dataset.aaTime) : -1;
      const card = cur.cards[idx];
      if (!card || !card.slot || !card.mover) return;
      const mv = card.mover === "a" ? card.a : card.b;
      const row = e.target.closest(".aa-card");
      const dk = row?.querySelector("[data-aa-date]")?.value || card.slot.dk;
      const tm = toMins(row?.querySelector("[data-aa-time]")?.value);
      if (tm === null) return;
      card.slot = { dk, start: tm, end: Math.min(1440, tm + (mv.dur || 60)) };
      card.manual = true;
      card.decision = "pending";
      render();
    });

    $("btnAutoArrangeApproveAll")?.addEventListener("click", () => {
      cur.cards.forEach((c) => { if (c.slot && c.mover) c.decision = "approved"; });
      render();
    });
    $("btnAutoArrangeRejectAll")?.addEventListener("click", () => {
      cur.cards.forEach((c) => { c.decision = "rejected"; });
      render();
    });
    $("btnAutoArrangeSaveApproved")?.addEventListener("click", saveApproved);
    modal.querySelectorAll("[data-close-auto-arrange]").forEach((b) => b.addEventListener("click", () => modal.classList.add("hidden")));
  }

  window.BNAPPAutoArrange = { open, buildProposals, pairConflict, intervalsOverlap: overlaps, _ownersConflict: ownersConflict };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
