/* =====================================================================
   gihariRules.js – "השכל" של ג'יחרי: חוקים קבועים, העדפות אישיות והצעות שעות חכמות
   - חוקים קשיחים (אסור) וחוקים רכים (ציון) לפי שגרת היום של בנימין וננה
   - חוקים אישיים שנוספים בקול/בטקסט (settings/gihariRules + localStorage)
   - suggest(): מדרג חלונות זמן פנויים לפי החוקים ומחזיר הצעות עם נימוק
   - proposeForConflict(): מציע 1-2 אפשרויות לפתרון התנגשות (כולל הזזת פריט קיים)
   ללא עלויות, Vanilla JS, שעון ישראל.
   ===================================================================== */
(function () {
  "use strict";

  const LS_KEY = "bnapp_gihari_rules";
  const TZ = "Asia/Jerusalem";
  const DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
  const CLOSING_QUESTION = "מה אתה חושב, זה סבבה ואני יכול להזיז משימות לפי מה שהצעתי?";

  // ---------- עזרים ----------
  const toMin = (t) => { const [h, m] = String(t || "0:0").split(":").map(Number); return (h || 0) * 60 + (m || 0); };
  const fromMin = (n) => { n = Math.max(0, Math.min(1439, Math.round(n))); return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`; };
  function ilNow() { try { return new Date(new Date().toLocaleString("en-US", { timeZone: TZ })); } catch { return new Date(); } }
  const dkOfDate = (d) => dateKeyFromDate(d);
  function addDays(dk, n) { const d = parseDateKey(dk); d.setDate(d.getDate() + n); return dkOfDate(d); }
  function stateObj() { try { return (typeof state !== "undefined" && state) ? state : null; } catch { return null; } }

  // ---------- זיהוי סוג פעילות לפי הכותרת ----------
  const KINDS = {
    shower: /מקלחת|להתקלח|התקלחות/,
    meal: /ארוחה|לאכול|אוכל|ארוחת|צהריים|ערב\s*משפחתי/,
    sport: /אימון|כושר|ריצה|ספורט|הליכה|שחייה|אופניים|יוגה|לרוץ/,
    study: /לימוד|ללמוד|שיעור|קריאה|לקרוא|גמרא|תורה|קודש|קורס|תרגול|סיכום/,
    errand: /בנק|דואר|סידור|סידורים|קניות|רופא|מוסך|טסט|מכולת|פארם|חנות|עירייה|ביטוח|תספורת|להסתפר|מספרה|קופת חולים/,
    call: /שיחה|טלפון|להתקשר|לחזור ל|וידאו|זום/,
    work: /עבודה|פגישת עבודה|לקוח|ישיבה|משרד|sels/i
  };
  const SHABBAT_OK = /(ארוחה|סעודה|תפילה|בית כנסת|קידוש|הבדלה|שיעור|אורחים|משפחה|ביקור|מנוחה|שבת|חג|טיול|ללמוד תורה)/;

  function kindOf(title) {
    const t = String(title || "");
    for (const [k, re] of Object.entries(KINDS)) if (re.test(t)) return k;
    return "generic";
  }

  // ---------- חוקים אישיים ----------
  function loadCustom() {
    const S = stateObj();
    const cloud = S?.settings?.gihariRules;
    let src = cloud;
    if (src === undefined) {
      try { src = JSON.parse(localStorage.getItem(LS_KEY) || "{}") || {}; } catch { src = {}; }
    }
    return Object.values(src || {}).filter((r) => r && r.id && r.text);
  }

  async function saveRule(rule) {
    const S = stateObj();
    const all = { ...(S?.settings?.gihariRules || {}) };
    all[rule.id] = rule;
    if (S) S.settings.gihariRules = all;
    try { localStorage.setItem(LS_KEY, JSON.stringify(all)); } catch {}
    try { await set(ref(db, `settings/gihariRules/${rule.id}`), rule); } catch (e) { console.warn("gihariRules save", e); }
  }

  async function deleteRule(id) {
    const S = stateObj();
    const all = { ...(S?.settings?.gihariRules || {}) };
    delete all[id];
    if (S) S.settings.gihariRules = all;
    try { localStorage.setItem(LS_KEY, JSON.stringify(all)); } catch {}
    try { await set(ref(db, `settings/gihariRules/${id}`), null); } catch (e) { console.warn("gihariRules delete", e); }
  }

  function customMatches(rule, title) {
    const kw = String(rule.keyword || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!kw.length) return true;
    const t = String(title || "").toLowerCase();
    return kw.some((k) => t.includes(k));
  }

  // ---------- בדיקת פריט מול כל החוקים ----------
  /** @returns {{hard:{text:string}[], notes:{text:string, delta:number}[]}} */
  function check(dk, startMin, endMin, title, owner, urgency) {
    const hard = [];
    const notes = [];
    const kind = kindOf(title);
    const d = parseDateKey(dk);
    const dow = d.getDay();
    let cls = null;
    try { cls = getDaySacredClassification(dk); } catch {}

    // שבת / חג – אסור לקבוע משימות ואירועים (חוץ מסעודות, תפילה, משפחה וכד')
    if (cls && (cls.isShabbat || cls.isChag) && !SHABBAT_OK.test(String(title || ""))) {
      hard.push({ text: cls.isShabbat ? "בשבת לא קובעים משימות" : "בחג לא קובעים משימות" });
    }
    if (dow === 5 && startMin >= 15 * 60) notes.push({ text: "ערב שבת – אחרי 15:00 מתכוננים לשבת", delta: -55 });

    if (kind === "shower") {
      if (startMin < 16 * 60) hard.push({ text: "מקלחת בבוקר/צהריים לא רלוונטית – הזמן הטבעי הוא ערב (בסביבות 18:30 או 22:00)" });
      else {
        const dist = Math.min(Math.abs(startMin - (18 * 60 + 30)), Math.abs(startMin - 22 * 60));
        if (dist <= 45) notes.push({ text: "זמן מקלחת טבעי", delta: 15 });
      }
    }
    if (kind === "meal") {
      const anchors = [10 * 60, 15 * 60, 20 * 60];
      const dist = Math.min(...anchors.map((a) => Math.abs(startMin - a)));
      if (dist <= 60) notes.push({ text: "במרווח של כ-5 שעות בין הארוחות", delta: Math.round(30 - dist / 4) });
      else notes.push({ text: "לא במרווח הטבעי של כ-5 שעות בין ארוחות", delta: -25 });
    }
    if (kind === "sport") {
      if (startMin >= 21 * 60 + 30) notes.push({ text: "ספורט מאוחר מדי בערב", delta: -40 });
      if (startMin < 18 * 60 + 30 && endMin > 17 * 60 + 30 && dow !== 5 && dow !== 6) notes.push({ text: "צמוד מדי לארוחת הערב", delta: -30 });
      if (startMin >= 19 * 60 && endMin <= 21 * 60 + 15) notes.push({ text: "שעת ספורט נוחה בערב", delta: 10 });
    }
    if (kind === "study") {
      if (startMin >= 19 * 60 + 30 && endMin <= 22 * 60) notes.push({ text: "שעת לימוד שקטה בערב", delta: 15 });
      if (startMin < 7 * 60) notes.push({ text: "מוקדם מדי ללימוד", delta: -20 });
    }
    if (kind === "errand") {
      if (startMin < 9 * 60 || endMin > 19 * 60) notes.push({ text: "סידורים נעשים בשעות היום (9:00–19:00)", delta: -40 });
      if (dow === 5 && startMin >= 9 * 60 && endMin <= 13 * 60) notes.push({ text: "שישי בבוקר מתאים לסידורים", delta: 20 });
      if (dow === 5 && startMin >= 13 * 60) notes.push({ text: "שישי אחר הצהריים מאוחר לסידורים", delta: -50 });
    }
    if (kind === "call") {
      if (startMin < 9 * 60 || endMin > 20 * 60 + 30) notes.push({ text: "שעה לא נוחה לשיחה", delta: -40 });
    }
    if (kind === "generic" || kind === "study" || kind === "errand") {
      if (endMin > 22 * 60 + 30) notes.push({ text: "מאוחר מדי בלילה", delta: -25 });
      if (startMin < 7 * 60) notes.push({ text: "מוקדם מדי בבוקר", delta: -20 });
    }
    if (urgency === "today" && startMin > 12 * 60) notes.push({ text: "דחוף – עדיף מוקדם יותר", delta: -8 });

    // חוקים אישיים (מובנים)
    loadCustom().forEach((r) => {
      if (!r.kind || r.kind === "note") return;
      if (!customMatches(r, title)) return;
      const days = Array.isArray(r.days) ? r.days.map(Number) : [];
      if (days.length && !days.includes(dow)) return;
      const from = r.from ? toMin(r.from) : 0;
      const to = r.to ? toMin(r.to) : 24 * 60;
      const overlaps = startMin < to && endMin > from;
      let violated = false;
      if (r.kind === "avoid_time") violated = overlaps;
      else if (r.kind === "only_time") violated = !(startMin >= from && endMin <= to);
      else if (r.kind === "avoid_day") violated = true;
      if (!violated) return;
      if (r.hard) hard.push({ text: r.text });
      else notes.push({ text: r.text, delta: -45 });
    });

    return { hard, notes };
  }

  // ---------- זמנים תפוסים ביום (אירועים, נסיעות, שגרה) ----------
  function relevantOwner(ev, user) {
    const o = ev.owner || "shared";
    return o === "shared" || o === user;
  }

  function busyFor(dk, user, excludeId, kind, extraBusy) {
    const busy = [];
    const S = stateObj();
    const dayObj = S?.cache?.events?.[dk] || {};
    let travelBlocksOnly = [];
    Object.entries(dayObj).forEach(([id, ev]) => {
      try {
        if (!ev || isDefaultEvent(ev) || !ev.startTime) return;
        if ((ev._id || id) === excludeId || id === excludeId) return;
        if (ev.completed || ev.completedAt) return;
        if (!relevantOwner(ev, user)) return;
        if (shouldSuppressEventOnDate(ev, dk)) return;
        if (shouldHideRecurringParentOnDate(ev, id, dk, dayObj)) return;
        const s = toMin(ev.startTime);
        const dur = getEffectiveDurationMinutes(ev) || 60;
        busy.push([s, s + dur, ev.title || "אירוע"]);
      } catch {}
    });
    try {
      (window.BNTravel?.getTravelBlocks?.(dk, user) || []).forEach((b) => {
        if (excludeId && b.eventId === excludeId) return;
        busy.push([b.start, b.end, b.label || "נסיעה"]);
      });
    } catch { travelBlocksOnly = []; }
    try {
      const dow = parseDateKey(dk).getDay();
      getDailyRoutineSpecsForUser(dow, dk, user).forEach((sp) => {
        if (sp.owner !== "shared" && sp.owner !== user) return;
        if (sp.key === "def_work" && kind === "work") return;
        busy.push([toMin(sp.startTime), toMin(sp.endTime), sp.title]);
      });
    } catch {}
    (extraBusy || []).forEach((b) => busy.push(b));
    return busy;
  }

  function dayLoadHours(dk, user) {
    let min = 0;
    const dayObj = stateObj()?.cache?.events?.[dk] || {};
    Object.values(dayObj).forEach((ev) => {
      try {
        if (!ev || isDefaultEvent(ev) || !ev.startTime || ev.completed || ev.completedAt) return;
        if (!relevantOwner(ev, user)) return;
        min += getEffectiveDurationMinutes(ev) || 60;
      } catch {}
    });
    return min / 60;
  }

  // ---------- מנוע ההצעות ----------
  /**
   * @param {{title:string,duration?:number,dk:string,targetTime?:string,owner?:string,excludeId?:string,
   *          urgency?:string,address?:string,maxDays?:number,count?:number,extraBusy?:Array}} o
   */
  function suggest(o) {
    const user = (o.owner === "nana" || o.owner === "binyamin") ? o.owner : (stateObj()?.currentUser === "nana" ? "nana" : "binyamin");
    const dur = Math.max(10, Math.min(600, Number(o.duration) || 45));
    const kind = kindOf(o.title);
    const target = o.targetTime ? toMin(o.targetTime) : null;
    const buf = o.address ? 20 : 10;
    const count = o.count || 3;
    const maxDays = o.maxDays == null ? 6 : o.maxDays;
    const now = ilNow();
    const todayKey = dkOfDate(now);
    const all = [];

    for (let off = 0; off <= maxDays; off++) {
      const dk = addDays(o.dk, off);
      if (dk < todayKey) continue;
      const busy = busyFor(dk, user, o.excludeId, kind, off === 0 ? o.extraBusy : (o.extraBusy || []).filter((b) => b.dk === dk));
      const load = dayLoadHours(dk, user);
      let lo = 6 * 60 + 30;
      if (dk === todayKey) lo = Math.max(lo, Math.ceil((now.getHours() * 60 + now.getMinutes() + 20) / 5) * 5);
      const hi = 23 * 60;
      for (let t = lo; t + dur <= hi; t += 5) {
        const e = t + dur;
        if (busy.some(([bs, be]) => t < be && bs < e)) continue;
        const v = check(dk, t, e, o.title, user, o.urgency);
        if (v.hard.length) continue;
        let score = 60 - off * (o.dayPenalty == null ? 7 : o.dayPenalty) - load * 2;
        const why = [];
        if (target != null) score -= Math.abs(t - target) / 5;
        // רווח נשימה סביב הפריט
        const tight = busy.some(([bs, be]) => (t - be >= 0 && t - be < buf) || (bs - e >= 0 && bs - e < buf));
        if (tight) { score -= 8; }
        else score += 4;
        v.notes.forEach((n) => { score += n.delta; if (n.delta > 0) why.push(n.text); });
        if (off === 0 && o.dk !== todayKey) { /* יום מבוקש */ }
        // נימוקי "למה כן" ונימוקים שליליים קצרים
        const negs = v.notes.filter((n) => n.delta < 0).map((n) => n.text);
        all.push({ dk, start: t, end: e, score, why, negs, off });
      }
    }
    all.sort((a, b) => b.score - a.score);
    const picked = [];
    for (const c of all) {
      if (picked.length >= count) break;
      if (picked.every((p) => p.dk !== c.dk || Math.abs(p.start - c.start) >= 60)) picked.push(c);
    }
    return picked.map((c) => {
      const d = parseDateKey(c.dk);
      const reasons = c.why.slice(0, 2);
      if (!reasons.length) reasons.push(c.off === 0 ? "חלון פנוי מתאים באותו יום" : "חלון פנוי שלא נוגע בשגרה");
      return {
        date: c.dk, weekday: DAYS[d.getDay()], start: fromMin(c.start), end: fromMin(c.end),
        score: Math.round(c.score), why: reasons, caveats: c.negs.slice(0, 1), day_offset: c.off
      };
    });
  }

  // ---------- הצעות לפתרון התנגשות ----------
  function getEv(id) {
    const ev = stateObj()?.cache?.events;
    for (const dk of Object.keys(ev || {})) if (ev[dk]?.[id]) return { dk, ev: ev[dk][id] };
    return null;
  }

  function sayTime(s) { return s.date ? `${s.weekday} ${s.start}` : s.start; }

  /**
   * @param {{dk:string,item:{title:string,start:string,duration:number,owner?:string,address?:string,urgency?:string},conflicts:Array,selfId?:string}} p
   */
  function proposeForConflict(p) {
    const { dk, item, conflicts, selfId } = p;
    const dur = Number(item.duration) || 60;
    const s0 = toMin(item.start);
    const options = [];

    // א. הפריט החדש במקום אחר
    suggest({ title: item.title, duration: dur, dk, targetTime: item.start, owner: item.owner, excludeId: selfId, urgency: item.urgency, address: item.address, maxDays: 6, count: 2, dayPenalty: 16 })
      .forEach((s) => options.push({
        kind: "new_elsewhere",
        place: { date: s.date, start: s.start, end: s.end }, why: s.why, caveats: s.caveats,
        say: `לקבוע את "${item.title}" ב-${sayTime(s)}${s.date !== dk ? ` (${s.date})` : ""}`
      }));

    // ב. להזיז את הפריט הקיים ולקבוע את החדש בזמן המבוקש
    const evConf = (conflicts || []).filter((c) => c.kind === "event" && c.id);
    const otherBlockers = (conflicts || []).filter((c) => c.kind !== "event");
    if (evConf.length === 1 && !otherBlockers.length) {
      const found = getEv(evConf[0].id);
      if (found) {
        const ex = found.ev;
        const exDur = getEffectiveDurationMinutes(ex) || 60;
        const hasLoc = Boolean(String(ex.location || ex.address || "").trim());
        const fixedish = (ex.type !== "task" && hasLoc) || ex.urgency === "today";
        const alt = suggest({
          title: ex.title, duration: exDur, dk: found.dk, targetTime: ex.startTime, owner: ex.owner,
          excludeId: ex._id || evConf[0].id, urgency: ex.urgency, address: ex.location || ex.address, maxDays: 4, count: 1, dayPenalty: 16,
          extraBusy: [[s0, s0 + dur, item.title]]
        })[0];
        if (alt) {
          options.push({
            kind: "move_existing", flexible: !fixedish,
            existing: { id: ex._id || evConf[0].id, title: ex.title, date: found.dk, start: ex.startTime },
            existing_to: { date: alt.date, start: alt.start, end: alt.end },
            new_item_at: { date: dk, start: item.start },
            why: alt.why, caveats: fixedish ? ["לפריט הקיים יש מיקום/דחיפות – כדאי לוודא איתך"] : [],
            say: `להזיז את "${ex.title}" ל-${sayTime(alt)} ולקבוע את "${item.title}" ב-${item.start} כמו שביקשת`
          });
        }
      }
    }

    // המלצה: אם הזזת הקיים נוחה וההצעה הטובה ביותר רחוקה מהשעה המבוקשת – מעדיפים הזזה; אחרת שעה חלופית
    let recommended = 0;
    const mv = options.findIndex((o) => o.kind === "move_existing" && o.flexible);
    const firstNew = options.find((o) => o.kind === "new_elsewhere");
    if (mv >= 0) {
      const far = !firstNew || firstNew.place.date !== dk || Math.abs(toMin(firstNew.place.start) - s0) > 90;
      if (far) recommended = mv;
    }
    return { options, recommended, closing_question: CLOSING_QUESTION };
  }

  // ---------- בלוק קבוע ל-System Prompt ----------
  function promptBlock() {
    const custom = loadCustom();
    const lines = [
      "חוקי הברזל והידע שלך על בנימין וננה (חובה לפעול לפיהם ולהזכיר אותם כשהם רלוונטיים):",
      "• שבת וחג: אסור לקבוע משימות ואירועים (חוץ מסעודות, תפילה, משפחה ושיעורים).",
      "• ערב שבת (שישי): אחרי 15:00 מתכוננים לשבת – לא מעמיסים. שישי בבוקר מתאים לסידורים.",
      "• מקלחת בבוקר/צהריים לא רלוונטית. מקלחות בסביבות 18:30, ובימי תורנות של בנימין ב-22:00.",
      "• אוכל: ארוחה בערך כל 5 שעות (סביב 10:00, 15:00, 20:00). לא להזיז ארוחה לשעות עבודה.",
      "• שינה: לא קובעים כלום בין 23:00 ל-06:30. עבודה כמעט תמיד 07:50–16:30 (ביום שלישי 08:30–16:30) ואז נסיעה הביתה, הכנת אוכל, ארוחה, כלים ומקלחות עד 19:00.",
      "• ספורט: לא מאוחר מ-21:30 ולא צמוד לארוחת הערב. לימוד: ערב שקט 19:30–22:00. סידורים: 9:00–19:00. שיחות: 9:00–20:30.",
      "• בין פריטים משאירים רווח נשימה, ולא מעמיסים יום שכבר עמוס."
    ];
    if (custom.length) {
      lines.push("חוקים והעדפות אישיים שהמשתמש לימד אותך:");
      custom.slice(0, 20).forEach((r) => lines.push("• " + r.text));
    }
    return lines.join("\n");
  }

  window.GihariRules = {
    check, suggest, proposeForConflict, promptBlock, loadCustom, saveRule, deleteRule, kindOf,
    CLOSING_QUESTION
  };
})();
