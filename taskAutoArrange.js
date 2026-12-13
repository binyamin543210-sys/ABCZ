// =========================================================================
// BNAPP Smart Task Auto-Arrange Module (taskAutoArrange.js)
// - Proposes conflict-free scheduling for tasks (respecting events, routine,
//   travel blocks, Shabbat/holidays, and strict overlap: startA < endB && startB < endA)
// - NEVER mutates tasks automatically: shows old vs. new + reason and lets the
//   user approve or reject EACH task individually before saving to Firebase.
// =========================================================================
(function () {
  "use strict";

  const DAY_NAMES_HE = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
  const URGENCY_RANK = { today: 0, week: 1, month: 2, none: 3 };
  const URGENCY_LABEL = { today: "דחיפות: היום", week: "דחיפות: השבוע", month: "דחיפות: החודש", none: "" };

  const $ = (id) => document.getElementById(id);

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[c]));
  }

  // תנאי חפיפה תקין: חפיפה רק כשיש זמן משותף בפועל (> 0 דקות); צמודים (endA === startB) אינם חפיפה
  function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd && bStart < aEnd;
  }

  function toMins(t) {
    if (!t || typeof t !== "string" || !t.includes(":")) return null;
    const [h, m] = t.split(":").map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
  }

  function fromMins(m) {
    const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(Number(m) || 0)));
    return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
  }

  function ownerLabel(owner) {
    if (owner === "nana") return "ננה";
    if (owner === "shared") return "משותף";
    return "בנימין";
  }

  function itemDuration(ev) {
    const s = toMins(ev?.startTime);
    const e = toMins(ev?.endTime);
    if (s !== null && e !== null && e > s) return Math.max(15, Math.min(240, e - s));
    const d = Number(ev?.duration);
    if (Number.isFinite(d) && d > 0) return Math.max(15, Math.min(240, Math.round(d)));
    return 45;
  }

  function formatDateShort(dk) {
    if (!dk || dk === "undated") return "ללא תאריך";
    try {
      const d = typeof parseDateKey === "function" ? parseDateKey(dk) : new Date(dk + "T12:00:00");
      const dayName = DAY_NAMES_HE[d.getDay()] || "";
      const dd = String(d.getDate()).padStart(2, "0");
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      return `יום ${dayName} ${dd}/${mm}`;
    } catch {
      return dk;
    }
  }

  function getDayAllowedWindow(date, dk, nowDate) {
    const dow = date.getDay();
    let startMin = 8 * 60;
    let endMin = 22 * 60 + 30;

    try {
      if (typeof isSacredDay === "function" && isSacredDay(date)) return null;
    } catch {}

    if (dow === 5) {
      let candleMins = 16 * 60 + 30;
      try {
        const candle = typeof getCandleTimeForDate === "function" ? getCandleTimeForDate(date) : null;
        if (candle) candleMins = candle.getHours() * 60 + candle.getMinutes();
      } catch {}
      startMin = 8 * 60 + 30;
      endMin = Math.max(10 * 60, candleMins - 90);
    } else if (dow === 6) {
      return null;
    }

    const todayDk = typeof dateKeyFromDate === "function" ? dateKeyFromDate(nowDate) : "";
    if (dk === todayDk) {
      const nowMins = nowDate.getHours() * 60 + nowDate.getMinutes();
      const roundedNow = Math.ceil((nowMins + 10) / 15) * 15;
      startMin = Math.max(startMin, roundedNow);
    }

    if (endMin - startMin < 15) return null;
    return [startMin, endMin];
  }

  function buildBusyBlocksForDay(date, dk, user, excludeTaskIds = new Set()) {
    const blocks = [];
    const pushBlock = (start, end, label, kind, owner = "shared", id = null) => {
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
      blocks.push({ start: Math.max(0, start), end: Math.min(1440, end), label, kind, owner, id });
    };

    // 1. סדר יום (שינה / עבודה / אוכל ומקלחות)
    try {
      if (typeof getDailyRoutineSpecsForUser === "function") {
        getDailyRoutineSpecsForUser(date.getDay(), dk, user).forEach((spec) => {
          if (!spec || spec.statCategory === "זמן פנוי") return;
          if (spec.owner === "binyamin" && user !== "binyamin") return;
          const s = toMins(spec.startTime);
          const e = toMins(spec.endTime);
          if (s !== null && e !== null && e > s) {
            pushBlock(s, e, spec.title || spec.statCategory || "סדר יום", "routine", spec.owner || user);
          }
        });
      }
    } catch {}

    // 2. אירועים ומשימות קיימות (שאינם מועמדים להזזה)
    const dayObj = (window.state?.cache?.events && window.state.cache.events[dk]) || {};
    Object.entries(dayObj).forEach(([id, ev]) => {
      if (!ev || excludeTaskIds.has(`${dk}/${id}`)) return;
      if (typeof isDefaultEvent === "function" && isDefaultEvent(ev)) return;
      if (typeof isRoutineStatEvent === "function" && isRoutineStatEvent(ev)) return;
      if (ev.completed || ev.completedAt) return;
      if (typeof shouldHideRecurringParentOnDate === "function" && shouldHideRecurringParentOnDate(ev, id, dk, dayObj)) return;
      if (typeof isEventRelevantForUser === "function" && !isEventRelevantForUser(ev, user)) return;
      if (!ev.startTime) return;

      const s = toMins(ev.startTime);
      if (s === null) return;
      const e = toMins(ev.endTime) ?? (s + itemDuration(ev));
      if (e <= s) return;
      pushBlock(s, e, ev.title || "אירוע קיים", ev.type === "task" ? "task" : "event", ev.owner || "shared", id);
    });

    // 3. בלוקי נסיעות
    try {
      if (window.BNTravel && typeof window.BNTravel.getTravelBlocks === "function") {
        window.BNTravel.getTravelBlocks(dk, user).forEach((blk) => {
          if (excludeTaskIds.has(`${dk}/${blk.eventId}`)) return;
          pushBlock(blk.start, blk.end, blk.label || "זמן נסיעה", "travel", user, blk.eventId);
        });
      }
    } catch {}

    return blocks;
  }

  function findFirstConflict(startMin, endMin, blocks, ignoreId = null) {
    for (const blk of blocks) {
      if (ignoreId && blk.id && blk.id === ignoreId) continue;
      if (intervalsOverlap(startMin, endMin, blk.start, blk.end)) {
        return blk;
      }
    }
    return null;
  }

  function findBestFreeSlot(windowBounds, dur, blocks) {
    if (!windowBounds) return null;
    const [wStart, wEnd] = windowBounds;
    for (let m = wStart; m + dur <= wEnd; m += 15) {
      const hit = findFirstConflict(m, m + dur, blocks, null);
      if (!hit) return { start: m, end: m + dur };
    }
    // ניסיון עדין ברזולוציית 5 דקות (למשל הצמדה מדויקת לסיום אירוע ב-08:10 / 08:20)
    for (let m = wStart; m + dur <= wEnd; m += 5) {
      const hit = findFirstConflict(m, m + dur, blocks, null);
      if (!hit) return { start: m, end: m + dur };
    }
    return null;
  }

  function buildProposals({ focusDateKey = null, horizonDays = 7 } = {}) {
    const user = window.state?.currentUser || "binyamin";
    const allEvents = window.state?.cache?.events || {};
    const now = new Date();
    const todayDk = typeof dateKeyFromDate === "function" ? dateKeyFromDate(now) : "";
    const nowMins = now.getHours() * 60 + now.getMinutes();

    // בניית ימי אופק התכנון (ממוקד ביום הנבחר אם נפתח מ-Day Modal, + 7 ימים קדימה)
    const planDays = [];
    const seenDk = new Set();
    const addPlanDay = (dateObj) => {
      const dk = typeof dateKeyFromDate === "function" ? dateKeyFromDate(dateObj) : "";
      if (!dk || seenDk.has(dk)) return;
      seenDk.add(dk);
      planDays.push({
        dk,
        date: new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), 12, 0, 0),
        window: getDayAllowedWindow(dateObj, dk, now)
      });
    };

    if (focusDateKey && focusDateKey !== "undated") {
      try {
        const fd = typeof parseDateKey === "function" ? parseDateKey(focusDateKey) : new Date(focusDateKey + "T12:00:00");
        addPlanDay(fd);
      } catch {}
    }
    for (let i = 0; i < horizonDays; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, 12, 0, 0);
      addPlanDay(d);
    }

    const candidates = [];
    const candidateKeys = new Set();

    // א. איתור משימות מתוארכות בטווח עם חפיפה אמיתית (strict overlap) או ללא שעה
    planDays.forEach((pd) => {
      const dayObj = allEvents[pd.dk] || {};
      const dayBlocksFull = buildBusyBlocksForDay(pd.date, pd.dk, user, new Set());
      const seenTasksOnDay = [];

      Object.entries(dayObj).forEach(([id, ev]) => {
        if (!ev || ev.type !== "task") return;
        if (ev.completed || ev.completedAt || ev.reviewIgnored) return;
        if (typeof isDefaultEvent === "function" && isDefaultEvent(ev)) return;
        if (typeof isRoutineStatEvent === "function" && isRoutineStatEvent(ev)) return;
        if (ev.isRecurringParent || ev.isRecurringInstance || ev.parentId) return;
        if (ev.recurring && ev.recurring !== "none") return;
        if (typeof shouldHideRecurringParentOnDate === "function" && shouldHideRecurringParentOnDate(ev, id, pd.dk, dayObj)) return;
        if (typeof isEventRelevantForUser === "function" && !isEventRelevantForUser(ev, user)) return;

        const dur = itemDuration(ev);
        if (!ev.startTime) {
          candidateKeys.add(`${pd.dk}/${id}`);
          candidates.push({
            priority: 1,
            reason: "שיבוץ שעה פנויה למשימה ללא שעה",
            preferredDk: pd.dk,
            id,
            oldDk: pd.dk,
            ev,
            dur
          });
          return;
        }

        const s = toMins(ev.startTime);
        const e = toMins(ev.endTime) ?? (s + dur);
        // בדיקת חפיפה אמיתית (startA < endB && startB < endA) מול אירועים, סדר יום, נסיעות ומשימות קודמות
        const conflict = findFirstConflict(s, e, dayBlocksFull, id);
        if (conflict) {
          // אם החפיפה היא עם משימה אחרת שכבר סימנו להזזה, נשאיר את הראשונה במקומה ונזיז רק את השנייה
          const isTaskAlreadyKept = conflict.kind === "task" && seenTasksOnDay.includes(conflict.id);
          if (conflict.kind !== "task" || isTaskAlreadyKept) {
            candidateKeys.add(`${pd.dk}/${id}`);
            candidates.push({
              priority: 0,
              reason: `פתרון חפיפה עם "${conflict.label}" (${fromMins(conflict.start)}–${fromMins(conflict.end)})`,
              preferredDk: pd.dk,
              id,
              oldDk: pd.dk,
              ev,
              dur
            });
            return;
          }
        }
        seenTasksOnDay.push(id);
      });
    });

    // ב. משימות שעבר זמנן (14 ימים אחרונים, לא חוזרות, לא בוצעו)
    Object.keys(allEvents)
      .filter((dk) => dk !== "undated" && dk < todayDk)
      .sort()
      .slice(-14)
      .forEach((dk) => {
        const dayObj = allEvents[dk] || {};
        Object.entries(dayObj).forEach(([id, ev]) => {
          if (!ev || ev.type !== "task") return;
          if (ev.completed || ev.completedAt || ev.reviewIgnored) return;
          if (typeof isDefaultEvent === "function" && isDefaultEvent(ev)) return;
          if (typeof isRoutineStatEvent === "function" && isRoutineStatEvent(ev)) return;
          if (ev.isRecurringParent || ev.isRecurringInstance || ev.parentId) return;
          if (ev.recurring && ev.recurring !== "none") return;
          if (typeof isEventRelevantForUser === "function" && !isEventRelevantForUser(ev, user)) return;
          if (candidateKeys.has(`${dk}/${id}`)) return;
          candidateKeys.add(`${dk}/${id}`);
          candidates.push({
            priority: 2,
            reason: `משימה באיחור מ-${formatDateShort(dk)} – שיבוץ מחדש בחלון פנוי`,
            preferredDk: focusDateKey || todayDk,
            id,
            oldDk: dk,
            ev,
            dur: itemDuration(ev)
          });
        });
      });

    // ג. משימות ללא תאריך (undated) – ממוינות לפי דחיפות
    const undatedObj = allEvents["undated"] || {};
    Object.entries(undatedObj).forEach(([id, ev]) => {
      if (!ev || (ev.type || "task") !== "task") return;
      if (ev.completed || ev.completedAt || ev.reviewIgnored) return;
      if (typeof isEventRelevantForUser === "function" && !isEventRelevantForUser(ev, user)) return;
      const urg = ev.urgency || "none";
      const urgNote = URGENCY_LABEL[urg] ? ` (${URGENCY_LABEL[urg]})` : "";
      candidateKeys.add(`undated/${id}`);
      candidates.push({
        priority: 3 + (URGENCY_RANK[urg] ?? 3),
        reason: `שיבוץ משימה ללא תאריך בחלון פנוי${urgNote}`,
        preferredDk: focusDateKey || todayDk,
        id,
        oldDk: "undated",
        ev,
        dur: itemDuration(ev)
      });
    });

    candidates.sort((a, b) => a.priority - b.priority);

    // בניית ציר זמן תפוס לכל יום (בלי המועמדות שנזיז)
    const dayBusyMap = new Map();
    planDays.forEach((pd) => {
      dayBusyMap.set(pd.dk, buildBusyBlocksForDay(pd.date, pd.dk, user, candidateKeys));
    });

    const proposals = [];
    const maxProposals = 18;

    for (const cand of candidates) {
      if (proposals.length >= maxProposals) break;

      // סדר עדיפות ימים: היום המועדף קודם, ואחריו שאר ימי האופק
      const orderedDays = planDays.slice().sort((a, b) => {
        if (a.dk === cand.preferredDk) return -1;
        if (b.dk === cand.preferredDk) return 1;
        return a.dk.localeCompare(b.dk);
      });

      for (const pd of orderedDays) {
        if (!pd.window) continue;
        // משימה שמועדה היום אבל נדחתה מעבר לשעה הנוכחית – כבר מכוסה ב-pd.window
        if (pd.dk === todayDk && pd.window[0] < nowMins) continue;

        const blocks = dayBusyMap.get(pd.dk) || [];
        const slot = findBestFreeSlot(pd.window, cand.dur, blocks);
        if (!slot) continue;

        const newStart = fromMins(slot.start);
        const newEnd = fromMins(slot.end);

        // אם ההצעה זהה לחלוטין למצב הקיים – דלג
        if (cand.oldDk === pd.dk && cand.ev.startTime === newStart && cand.ev.endTime === newEnd) {
          break;
        }

        // שריון זמני במפת ההצעות כדי ששתי משימות מוצעות לא יחפפו זו לזו
        blocks.push({
          start: slot.start,
          end: slot.end,
          label: cand.ev.title || "משימה מוצעת",
          kind: "proposed",
          owner: cand.ev.owner || user,
          id: cand.id
        });

        proposals.push({
          key: `${cand.oldDk}/${cand.id}`,
          id: cand.id,
          oldDk: cand.oldDk,
          oldStartTime: cand.ev.startTime || null,
          oldEndTime: cand.ev.endTime || null,
          newDk: pd.dk,
          newStartTime: newStart,
          newEndTime: newEnd,
          dur: cand.dur,
          title: cand.ev.title || "(ללא כותרת)",
          owner: cand.ev.owner || user,
          reason: cand.reason,
          ev: cand.ev,
          decision: "pending" // "pending" | "approved" | "rejected"
        });
        break;
      }
    }

    return proposals;
  }

  let currentProposals = [];

  function updateModalSummary() {
    const approvedCount = currentProposals.filter((p) => p.decision === "approved").length;
    const rejectedCount = currentProposals.filter((p) => p.decision === "rejected").length;
    const pendingCount = currentProposals.length - approvedCount - rejectedCount;

    const saveBtn = $("btnAutoArrangeSaveApproved");
    if (saveBtn) {
      saveBtn.disabled = approvedCount === 0;
      saveBtn.textContent =
        approvedCount > 0
          ? `💾 שמור ביומן שינויים שאושרו (${approvedCount})`
          : "💾 בחר משימות לאישור כדי לשמור";
    }

    const sub = $("autoArrangeSub");
    if (sub) {
      sub.textContent = currentProposals.length
        ? `נמצאו ${currentProposals.length} הצעות ללא חפיפות • אושרו: ${approvedCount} • נדחו: ${rejectedCount} • ממתינות: ${pendingCount}`
        : "כל המשימות כבר מסודרות היטב ללא חפיפות!";
    }
  }

  function renderProposalsList() {
    const listEl = $("autoArrangeList");
    if (!listEl) return;

    if (!currentProposals.length) {
      listEl.innerHTML = `
        <div class="aa-empty">
          <div class="aa-empty-ico">🎉</div>
          <div class="aa-empty-title">היומן שלך מסודר ומאוזן!</div>
          <div class="aa-empty-sub">לא נמצאו חפיפות או משימות פתוחות שממתינות לשיבוץ.</div>
        </div>`;
      updateModalSummary();
      return;
    }

    listEl.innerHTML = currentProposals
      .map((p, idx) => {
        const oldLabel =
          p.oldDk === "undated"
            ? "ללא תאריך / ללא שעה"
            : `${formatDateShort(p.oldDk)}${p.oldStartTime ? ` • ${p.oldStartTime}${p.oldEndTime ? "–" + p.oldEndTime : ""}` : " • ללא שעה"}`;
        const newLabel = `${formatDateShort(p.newDk)} • ${p.newStartTime}–${p.newEndTime}`;
        const statusCls = p.decision === "approved" ? "is-approved" : p.decision === "rejected" ? "is-rejected" : "";
        const statusBadge =
          p.decision === "approved"
            ? `<span class="aa-status-pill ok">✅ אושר לשמירה</span>`
            : p.decision === "rejected"
              ? `<span class="aa-status-pill no">✕ נדחה (ללא שינוי)</span>`
              : `<span class="aa-status-pill wait">⏳ ממתין להחלטה</span>`;

        return `
          <div class="aa-card ${statusCls}" data-aa-idx="${idx}">
            <div class="aa-card-top">
              <div class="aa-card-title">📝 ${esc(p.title)}</div>
              <span class="badge badge-owner-${esc(p.owner)}">${esc(ownerLabel(p.owner))}</span>
            </div>
            <div class="aa-diff">
              <div class="aa-diff-old"><span class="aa-diff-lbl">קיים:</span> ${esc(oldLabel)}</div>
              <div class="aa-diff-arrow">⬅️</div>
              <div class="aa-diff-new"><span class="aa-diff-lbl">מוצע:</span> <strong>${esc(newLabel)}</strong></div>
            </div>
            <div class="aa-reason">💡 ${esc(p.reason)} • ⏱️ ${p.dur} דק׳</div>
            <div class="aa-card-footer">
              ${statusBadge}
              <div class="aa-card-btns">
                <button type="button" class="aa-btn approve${p.decision === "approved" ? " active" : ""}" data-aa-action="approve" data-aa-idx="${idx}">✅ אשר</button>
                <button type="button" class="aa-btn reject${p.decision === "rejected" ? " active" : ""}" data-aa-action="reject" data-aa-idx="${idx}">✕ דחה</button>
              </div>
            </div>
          </div>`;
      })
      .join("");

    updateModalSummary();
  }

  async function saveApprovedProposals() {
    const approved = currentProposals.filter((p) => p.decision === "approved");
    if (!approved.length) {
      if (typeof showToast === "function") showToast("לא נבחרו שינויים לאישור");
      return;
    }

    const saveBtn = $("btnAutoArrangeSaveApproved");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "⏳ שומר שינויים שאושרו...";
    }

    const multi = {};
    const now = Date.now();
    const clearRem = typeof getClearRemindedPayload === "function" ? getClearRemindedPayload() : {
      remindedAt: null,
      remindedAt_binyamin: null,
      remindedAt_nana: null,
      remindedAt_shared: null,
      notifiedAt: null,
      alreadyTriggered: null
    };

    let savedCount = 0;
    try {
      for (const p of approved) {
        const source = window.state?.cache?.events?.[p.oldDk]?.[p.id] || p.ev;
        if (!source) continue;

        const updatedObj = {
          ...source,
          _id: p.id,
          dateKey: p.newDk,
          startTime: p.newStartTime,
          endTime: p.newEndTime,
          duration: p.dur,
          reminderCustomTs: null,
          reminderDate: null,
          updatedAt: now,
          ...clearRem
        };
        if (!updatedObj.createdAt) updatedObj.createdAt = now;
        delete updatedObj.id;
        delete updatedObj.effectiveDuration;

        if (!window.state.cache.events[p.newDk]) window.state.cache.events[p.newDk] = {};
        window.state.cache.events[p.newDk][p.id] = updatedObj;
        if (p.oldDk !== p.newDk && window.state.cache.events[p.oldDk]) {
          delete window.state.cache.events[p.oldDk][p.id];
          try { if (typeof cancelDirectReminder === "function") cancelDirectReminder(`${p.oldDk}/${p.id}`); } catch {}
        }
        try {
          if (typeof clearLocalTriggeredReminder === "function") {
            clearLocalTriggeredReminder(`${p.oldDk}/${p.id}`);
            clearLocalTriggeredReminder(`${p.newDk}/${p.id}`);
          }
        } catch {}

        multi[`${p.newDk}/${p.id}`] = updatedObj;
        if (p.oldDk !== p.newDk) {
          multi[`${p.oldDk}/${p.id}`] = null;
        }

        try {
          if (typeof getEventReminderTimestamp === "function" && typeof scheduleDirectReminder === "function") {
            const rTs = getEventReminderTimestamp(updatedObj, p.newDk);
            if (rTs && rTs > Date.now()) {
              scheduleDirectReminder({ id: p.id, dateKey: p.newDk, ev: updatedObj, targetTs: rTs });
            }
          }
        } catch {}

        savedCount++;
      }

      if (Object.keys(multi).length > 0 && typeof db !== "undefined" && db && typeof update === "function" && typeof ref === "function") {
        await update(ref(db, "events"), multi);
      }

      $("autoArrangeModal")?.classList.add("hidden");
      try { if (typeof renderCalendar === "function") renderCalendar(); } catch {}
      try {
        if (typeof renderTasks === "function") {
          const activeFilter = document.querySelector("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated";
          renderTasks(activeFilter);
        }
      } catch {}
      try {
        if (!document.getElementById("dayModal")?.classList.contains("hidden") && window.state?.ui?.openDayKey) {
          if (typeof renderDayEvents === "function") renderDayEvents(window.state.ui.openDayKey);
        }
      } catch {}
      try { if (typeof updateStats === "function") updateStats(); } catch {}
      try { if (typeof syncWidgetDataAndPreview === "function") syncWidgetDataAndPreview(false); } catch {}

      if (typeof showToast === "function") {
        showToast(`✅ נשמרו ${savedCount} שינויים שאושרו ביומן!`, 3200);
      }
    } catch (e) {
      console.warn("Auto-arrange save failed:", e);
      if (typeof showToast === "function") {
        showToast("⚠️ שגיאה בשמירת השינויים – נסה שוב", 3000);
      }
      updateModalSummary();
    }
  }

  function openAutoArrangeModal(opts = {}) {
    const modal = $("autoArrangeModal");
    if (!modal) return;
    currentProposals = buildProposals(opts);
    renderProposalsList();
    modal.classList.remove("hidden");
  }

  function bindAutoArrangeUI() {
    const modal = $("autoArrangeModal");
    if (!modal) return;

    $("btnTasksAutoArrange")?.addEventListener("click", () => {
      openAutoArrangeModal({ horizonDays: 7 });
    });

    $("btnDayAutoArrange")?.addEventListener("click", () => {
      const dk = window.state?.ui?.openDayKey || null;
      openAutoArrangeModal({ focusDateKey: dk, horizonDays: 7 });
    });

    $("autoArrangeList")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-aa-action]");
      if (!btn) return;
      const idx = Number(btn.dataset.aaIdx);
      const act = btn.dataset.aaAction;
      const item = currentProposals[idx];
      if (!item) return;
      if (act === "approve") {
        item.decision = item.decision === "approved" ? "pending" : "approved";
      } else if (act === "reject") {
        item.decision = item.decision === "rejected" ? "pending" : "rejected";
      }
      renderProposalsList();
    });

    $("btnAutoArrangeApproveAll")?.addEventListener("click", () => {
      currentProposals.forEach((p) => { p.decision = "approved"; });
      renderProposalsList();
    });

    $("btnAutoArrangeRejectAll")?.addEventListener("click", () => {
      currentProposals.forEach((p) => { p.decision = "rejected"; });
      renderProposalsList();
    });

    $("btnAutoArrangeSaveApproved")?.addEventListener("click", saveApprovedProposals);

    modal.querySelectorAll("[data-close-auto-arrange]").forEach((b) => {
      b.addEventListener("click", () => modal.classList.add("hidden"));
    });
  }

  window.BNAPPAutoArrange = {
    open: openAutoArrangeModal,
    buildProposals,
    intervalsOverlap
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindAutoArrangeUI);
  } else {
    bindAutoArrangeUI();
  }
})();
