/* =====================================================================
   weeklySummary.js – סיכום השבוע שהיה (קופץ במוצ"ש לפני תכנון השבוע)
   - ביצועים: סטטיסטיקה, משימות שלא בוצעו, מטרות שלא הושגו
   - כספים: הוצאות השבוע, תקציב, קצב חודשי, יעד לשבוע הבא
   - רעיונות לשיפור (אוטומטיים לפי הנתונים)
   - קריאה בלבד: משתמש בפונקציות/state הגלובליים של app.js ו-BNAPPFinance
   ===================================================================== */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fin = () => window.BNAPPFinance || null;
  const fmt0 = (n) => `₪${Math.round(Number(n) || 0).toLocaleString("he-IL")}`;
  const hoursTxt = (mins) => `${(Math.max(0, mins) / 60).toFixed(1)} ש׳`;

  function weekKeys() {
    const today = new Date();
    const keys = [];
    for (let i = today.getDay(); i >= 0; i--) keys.push(dateKeyFromDate(addDaysToDate(today, -i)));
    return keys;
  }

  function build() {
    const keys = weekKeys();
    const user = state.currentUser === "nana" ? "nana" : "binyamin";
    const dates = keys.map((k) => dateFromKey(k));
    const stats = computeStatsForDatesList(dates, user);

    let done = 0;
    let total = 0;
    const undone = [];
    keys.forEach((dk) => {
      const dayObj = (state.cache.events && state.cache.events[dk]) || {};
      Object.entries(dayObj).forEach(([id, ev]) => {
        if (!ev || isDefaultEvent(ev)) return;
        try { if (isRoutineStatEvent(ev)) return; } catch {}
        if (!isEventRelevantForUser(ev, user)) return;
        try { if (shouldSuppressEventOnDate(ev, dk)) return; } catch {}
        try { if (shouldHideRecurringParentOnDate(ev, id, dk, dayObj)) return; } catch {}
        total += 1;
        if (ev.completed || ev.completedAt) done += 1;
        else undone.push({ title: ev.title || "(ללא כותרת)", dk, startTime: ev.startTime || "" });
      });
    });

    let undatedPending = 0;
    Object.values((state.cache.events && state.cache.events.undated) || {}).forEach((ev) => {
      if (ev && !(ev.completed || ev.completedAt) && isEventRelevantForUser(ev, user)) undatedPending += 1;
    });

    let goals = [];
    try { goals = computeTargetStatuses(stats) || []; } catch {}

    const ws = keys[0];
    const we = keys[keys.length - 1];
    let money = null;
    try { if (fin() && fin().weeklyMoney) money = fin().weeklyMoney(ws, we); } catch (e) { console.warn("weekly money", e); }

    return { keys, user, stats, done, total, undone, undatedPending, goals, ws, we, money };
  }

  function perfHtml(d) {
    const s = d.stats;
    const chips = [
      ["💼", "עבודה", s.workMinutes],
      ["😴", "שינה", s.sleepMinutes],
      ["🟢", "זמן פנוי", s.freeMinutes],
      ["🍽️", "אוכל ומקלחות", s.foodShowerMinutes],
      ["🚗", "נסיעות", s.travelMinutes || 0],
      ["🪥", "התארגנות", s.prepMinutes || 0]
    ];
    Object.entries(s.otherMap || {})
      .filter(([, m]) => m > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .forEach(([k, m]) => chips.push(["✨", k, m]));
    const chipsHtml = chips
      .map(([ic, name, m]) => `<div class="ws-chip"><span>${ic} ${esc(name)}</span><strong>${hoursTxt(m)}</strong></div>`)
      .join("");

    const pct = d.total ? Math.round((d.done / d.total) * 100) : 100;
    const undoneHtml = d.undone.slice(0, 8)
      .map((u) => `<div class="ws-row bad">⏳ <strong>${esc(u.title)}</strong> <small>${esc(formatShortDateHe(u.dk))}${u.startTime ? " • " + esc(u.startTime) : ""}</small></div>`)
      .join("");
    const moreUndone = d.undone.length > 8 ? `<div class="ws-more">ועוד ${d.undone.length - 8}…</div>` : "";
    const undatedLine = d.undatedPending ? `<div class="ws-row">📌 ${d.undatedPending} משימות ללא תאריך עדיין פתוחות</div>` : "";

    const goalsHtml = d.goals.length
      ? d.goals.map((g) => {
          const ok = g.status !== "low";
          return `<div class="ws-row ${ok ? "good" : "bad"}">${ok ? "✅ הושג" : "❌ לא הושג"}: <strong>${esc(g.title)}</strong> <small>${g.actualHours} מתוך ${g.targetHours} ש׳</small></div>`;
        }).join("")
      : `<div class="ws-row">עדיין לא הוגדרו מטרות שבועיות</div>`;

    return `
      <div class="ws-title">⏱️ איך הלך הזמן (${d.keys.length} ימים)</div>
      <div class="ws-chips">${chipsHtml}</div>
      <div class="ws-title">✅ ביצוע משימות ואירועים: ${d.done}/${d.total} (${pct}%)</div>
      ${undoneHtml || `<div class="ws-row good">🎉 הכל בוצע!</div>`}${moreUndone}${undatedLine}
      <div class="ws-title">🎯 מטרות</div>
      ${goalsHtml}`;
  }

  function moneyHtml(d) {
    const m = d.money;
    if (!m) return `<div class="ws-row">מודול הכספים עדיין נטען…</div>`;
    const f = fin();
    const info = m.info;
    const paceIcon = m.pace.level === "red" ? "🔴" : m.pace.level === "amber" ? "🟠" : "🟢";
    const paceTxt = m.pace.level === "red" ? "חריגה בקצב" : m.pace.level === "amber" ? "על הגבול" : "בקצב טוב";

    const persons = [["binyamin", "בנימין"], ["nana", "ננה"]]
      .map(([k, name]) => `<div class="ws-row">👤 ${name}: <strong dir="ltr">${fmt0(info.spent.personal[k])}</strong> מתוך ${fmt0(info.perPerson)} (${info.pct[k]}%)</div>`)
      .join("");
    const cats = m.cats.list.slice(0, 3)
      .map((c) => `<div class="ws-row">${c.icon} ${esc(c.label)}: <strong dir="ltr">${fmt0(c.total)}</strong> <small>${c.count} קניות</small></div>`)
      .join("") || `<div class="ws-row">לא היו הוצאות השבוע 🎉</div>`;
    const warns = m.warns.map((w) => `<div class="fin-warn fin-warn-${w.level}">${esc(w.text)}</div>`).join("");
    const pending = m.pending ? `<div class="fin-warn fin-warn-warn clickable" data-fin-open-first-question="1" title="לחץ לצפייה בפרטי העסקה">❓ ${m.pending} הודעות לא ברורות ממתינות לתשובה (לחץ לפרטים)</div>` : "";

    return `
      <div class="ws-title">💰 השבוע שהיה</div>
      <div class="ws-big">הוצאתם <strong dir="ltr">${fmt0(m.spent.total)}</strong> מתוך תקציב של ${fmt0(info.allowance)}</div>
      ${persons}
      <div class="ws-note">כולל חצי מההוצאות המשותפות לכל אחד • שכ"ד (${fmt0(f.BUDGET.rent)}) לא נספר</div>
      ${warns}${pending}
      <div class="ws-title">📅 החודש עד כה</div>
      <div class="ws-row">${paceIcon} <strong>${paceTxt}</strong> – ${fmt0(m.pace.varSpent)} מתוך ${fmt0(f.BUDGET.variable)} (נשארו ${fmt0(Math.max(0, m.pace.remaining))})</div>
      <div class="ws-row">🏆 ימים בעמידה בתקציב היומי (עד ${fmt0(m.pace.dailyBudgetCap)}): <strong>${m.pace.daysWithinBudget} מתוך ${m.pace.elapsedDays}</strong></div>
      <div class="ws-title">🏷️ הנושאים הגדולים השבוע</div>
      ${cats}
      <div class="ws-goalbox">
        🎯 <strong>היעד לשבוע הקרוב:</strong> לבזבז עד <strong dir="ltr">${fmt0(m.next.allowance)}</strong> ביחד
        (${fmt0(m.next.perPerson)} לבנימין ו-${fmt0(m.next.perPerson)} לננה)
      </div>`;
  }

  function ideasHtml(d) {
    const ideas = [];
    const s = d.stats;
    const days = Math.max(1, d.keys.length);

    d.goals.filter((g) => g.status === "low").slice(0, 2).forEach((g) => {
      const miss = Math.max(0, g.targetHours - g.actualHours).toFixed(1);
      ideas.push(`🎯 "${g.title}" לא הושג (${g.actualHours}/${g.targetHours} ש׳). חסרות ${miss} ש׳ – קבעו להן חלון קבוע ביומן כבר בתכנון השבוע.`);
    });
    if (d.undone.length >= 5) ideas.push(`📋 ${d.undone.length} משימות לא בוצעו. נסו לקבוע עד 3 משימות מרכזיות ליום ולהעביר את השאר מראש במקום לצבור.`);
    if (d.total && d.done / d.total >= 0.8) ideas.push(`👏 עמידה מצוינת במשימות (${Math.round((d.done / d.total) * 100)}%) – שמרו על אותו קצב.`);
    const freeH = s.freeMinutes / 60 / days;
    if (freeH > 6 && d.goals.some((g) => g.status === "low")) ideas.push(`🟢 יש בממוצע ${freeH.toFixed(1)} ש׳ זמן פנוי ביום – אפשר לנצל חלק למטרות שלא הושגו.`);
    const sleepH = s.sleepMinutes / 60 / days;
    if (sleepH && sleepH < 6.5) ideas.push(`😴 ממוצע שינה של ${sleepH.toFixed(1)} ש׳ בלבד – נסו להקדים את שעת השינה.`);

    const m = d.money;
    if (m) {
      const f = fin();
      const top = m.cats.list[0];
      if (top && m.cats.total > 0 && top.total / m.cats.total > 0.3) {
        ideas.push(`💡 ${top.icon} ${top.label} הוא ${Math.round((top.total / m.cats.total) * 100)}% מההוצאות (${fmt0(top.total)}) – קבעו לו תקרה שבועית.`);
      }
      const food = m.cats.list.find((c) => c.key === "food");
      if (food && food.total >= 250) ideas.push(`🍽️ הוצאתם ${fmt0(food.total)} על אוכל בחוץ. בישול בבית בחצי מהפעמים יחסוך בערך ${fmt0(food.total * 0.4)} בשבוע.`);
      m.small.slice(0, 2).forEach((g) => {
        ideas.push(`☕ "${g.name}" ${g.count} פעמים השבוע (${fmt0(g.total)}) – בקצב כזה זה ~${fmt0(g.monthly)} בחודש.`);
      });
      if (m.pace.level !== "green") ideas.push(`🚦 הקצב החודשי ${m.pace.level === "red" ? "חורג" : "על הגבול"} – לכן התקציב לשבוע הקרוב מחושב מחדש (${fmt0(m.next.allowance)}). עדיף להקדים קניות גדולות לשבוע שבו יש מרווח.`);
      if (m.pace.elapsedDays > 0) ideas.push(`🏆 ימים בעמידה בתקציב היומי (עד ${fmt0(m.pace.dailyBudgetCap)}): ${m.pace.daysWithinBudget} מתוך ${m.pace.elapsedDays} החודש – המשיכו כך!`);
      ideas.push(`🛒 לפני סופר: רשימה מסודרת + תקרה מוגדרת. קניות בלי רשימה בדרך כלל עולות 15–20% יותר.`);
      void f;
    }
    if (!ideas.length) ideas.push("✨ שבוע מאוזן – אין המלצות דחופות. אפשר להתקדם לתכנון השבוע.");
    return `<div class="ws-title">💡 רעיונות לשיפור</div>` + ideas.map((t) => `<div class="ws-idea">${esc(t)}</div>`).join("");
  }

  function setTab(name) {
    const map = { perf: "wsPanelPerf", money: "wsPanelMoney", ideas: "wsPanelIdeas" };
    Object.entries(map).forEach(([k, id]) => {
      const p = $(id);
      if (p) p.classList.toggle("hidden", k !== name);
    });
    document.querySelectorAll("[data-ws-tab]").forEach((b) => b.classList.toggle("active", b.dataset.wsTab === name));
  }

  function show(onDone) {
    const modal = $("weeklySummaryModal");
    if (!modal) { if (typeof onDone === "function") onDone(); return; }
    let d;
    try { d = build(); } catch (e) {
      console.warn("weekly summary build failed:", e);
      if (typeof onDone === "function") onDone();
      return;
    }
    try {
      $("wsPanelPerf").innerHTML = perfHtml(d);
      $("wsPanelMoney").innerHTML = moneyHtml(d);
      $("wsPanelIdeas").innerHTML = ideasHtml(d);
      const sub = $("wsSub");
      if (sub) sub.textContent = `${formatShortDateHe(d.ws)} – ${formatShortDateHe(d.we)}`;
    } catch (e) {
      console.warn("weekly summary render failed:", e);
      if (typeof onDone === "function") onDone();
      return;
    }

    setTab("perf");
    const finish = () => {
      if (finish.done) return;
      finish.done = true;
      modal.classList.add("hidden");
      if (typeof onDone === "function") onDone();
    };
    const cont = $("btnWeeklySummaryContinue");
    if (cont) cont.onclick = finish;
    modal.querySelectorAll("[data-close-weekly-summary]").forEach((b) => { b.onclick = finish; });
    modal.querySelectorAll("[data-ws-tab]").forEach((b) => { b.onclick = () => setTab(b.dataset.wsTab); });
    modal.classList.remove("hidden");
  }

  window.BNAPPWeekly = { show, _build: build };
})();
