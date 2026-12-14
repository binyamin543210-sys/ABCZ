// =========================================================================
// BNAPP Finance Module (finance.js)
// Offline-First + Firebase RTDB Sync + Automatic Payment Notification Parser
// =========================================================================
(function () {
  "use strict";

  const LS_KEY = "bnapp_expenses_v1";
  const LS_OWNER_FILTER_KEY = "bnapp_finance_owner_filter";
  const RTDB_BASE_URL = "https://bnapp-ddcbf-default-rtdb.europe-west1.firebasedatabase.app";
  const INBOX_WEBHOOK_URL = `${RTDB_BASE_URL}/expensesInbox.json`;

  const DEDUP_WINDOW_MS = 15 * 60 * 1000; // חלון 15 דקות למיזוג התראות כפולות (למשל Google/Samsung Wallet + אפליקציית אשראי/SMS)

  const state = {
    expenses: {}, // { [id]: Expense }
    viewYear: new Date().getFullYear(),
    viewMonth: new Date().getMonth(), // 0-11
    ownerFilter: (() => {
      try { return localStorage.getItem(LS_OWNER_FILTER_KEY) || "all"; } catch { return "all"; }
    })(),
    searchQuery: "",
    catFilter: "",
    editingId: null,
    listenersAttached: false,
    processingInboxKeys: new Set()
  };

  // -------------------------
  // Helpers (Israel timezone)
  // -------------------------
  function el(id) {
    return document.getElementById(id);
  }

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "exp_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
  }

  function getIsraelDateParts(d = new Date()) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jerusalem",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      }).formatToParts(d);
      const get = (t) => parts.find((p) => p.type === t)?.value || "";
      const hour = get("hour") === "24" ? "00" : get("hour");
      return {
        date: `${get("year")}-${get("month")}-${get("day")}`,
        time: `${hour}:${get("minute")}`,
        year: Number(get("year")),
        month: Number(get("month")) - 1
      };
    } catch {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      return { date: `${y}-${m}-${day}`, time: `${hh}:${mm}`, year: y, month: d.getMonth() };
    }
  }

  function getActiveUser() {
    const sel = el("userSelect");
    const v = sel ? sel.value : "binyamin";
    return v === "nana" || v === "shared" ? v : "binyamin";
  }

  function formatAmount(amount, currency = "ILS") {
    const n = Number(amount);
    if (!Number.isFinite(n)) return "₪0.00";
    const symbol = currency === "USD" ? "$" : currency === "EUR" ? "€" : "₪";
    const formatted = n.toLocaleString("he-IL", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return `${symbol}${formatted}`;
  }

  function formatHebrewMonthLabel(year, monthIdx) {
    try {
      return new Intl.DateTimeFormat("he-IL", {
        month: "long",
        year: "numeric"
      }).format(new Date(year, monthIdx, 1));
    } catch {
      return `${monthIdx + 1}/${year}`;
    }
  }

  function formatDisplayDate(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || "";
    const [y, m, d] = dateStr.split("-").map(Number);
    const todayStr = getIsraelDateParts().date;
    if (dateStr === todayStr) return "היום";
    const yesterday = new Date(Date.now() - 86400000);
    if (dateStr === getIsraelDateParts(yesterday).date) return "אתמול";
    try {
      return new Intl.DateTimeFormat("he-IL", {
        weekday: "short",
        day: "numeric",
        month: "numeric"
      }).format(new Date(y, m - 1, d));
    } catch {
      return `${d}/${m}`;
    }
  }

  function ownerLabel(owner) {
    if (owner === "nana") return "ננה";
    if (owner === "shared") return "משותף";
    return "בנימין";
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function notifyToast(msg) {
    try {
      if (typeof window.showToast === "function") {
        window.showToast(msg);
        return;
      }
      const t = el("toast");
      if (!t) return;
      t.textContent = msg;
      t.classList.remove("hidden");
      clearTimeout(notifyToast._timer);
      notifyToast._timer = setTimeout(() => t.classList.add("hidden"), 2600);
    } catch {}
  }

  // -------------------------
  // Categories (auto-detected from merchant; can be overridden per expense)
  // -------------------------
  const CATS = [
    { key: "groceries", icon: "🛒", label: "סופר ומכולת", color: "#22c55e",
      re: /(רמי\s*לוי|שופרסל|יוחננוף|מגה|ויקטורי|סופר|אושר\s*עד|טיב\s*טעם|חצי\s*חינם|מינימרקט|מכולת|יינות\s*ביתן|קשת\s*טעמים|סיטי\s*מרקט|שוק|osher\s*ad|shufersal|rami\s*levy|victory|yohananof|supermarket)/i },
    { key: "food", icon: "🍽️", label: "אוכל בחוץ", color: "#f97316",
      re: /(מסעדה|קפה|ארומה|קופי|פיצה|מקדונלד|בורגר|סושי|שווארמה|פלאפל|בייגל|גלידה|וולט|תן\s*ביס|דומינו|פאפא|מאפה|מאפיי|קונדיטוריה|אגדיר|hamaafe|bakery|wolt|10bis|cafe|coffee|pizza|restaurant|burger|aroma|mcdonald)/i },
    { key: "car", icon: "🚗", label: "דלק ורכב", color: "#3b82f6",
      re: /(דלק|פז|סונול|דור\s*אלון|חניה|פנגו|סלופארק|כביש\s*6|רב[\s-]*קו|רכבת|אגד|מוסך|טסט|ביטוח\s*רכב|gett|uber|paz|sonol|delek|pango|cellopark)/i },
    { key: "health", icon: "💊", label: "בריאות", color: "#ef4444",
      re: /(סופר[\s-]*פארם|בית\s*מרקחת|פארם|מכבי|כללית|מאוחדת|לאומית\s*שירותי|רופא|מרפאה|שיניים|אופטיק|super[\s-]*pharm|pharm)/i },
    { key: "shopping", icon: "🛍️", label: "קניות וביגוד", color: "#a855f7",
      re: /(קסטרו|זארה|zara|h&m|פוקס|fox|טרמינל|עלי\s*אקספרס|aliexpress|amazon|אמזון|שילב|גולף|איקאה|ikea|הום\s*סנטר|בגדים|נעליים|shein|temu|קניון|אייס|ace\b)/i },
    { key: "home", icon: "🏠", label: "בית וחשבונות", color: "#14b8a6",
      re: /(חברת\s*חשמל|חשמל|מים|ארנונה|גז|אינטרנט|סלקום|פרטנר|הוט|בזק|פלאפון|גולן\s*טלקום|נטפליקס|netflix|spotify|ביטוח|שכירות|ועד\s*בית|בית\s*ספר|גן)/i },
    { key: "fun", icon: "🎉", label: "בילוי", color: "#ec4899",
      re: /(קולנוע|סינמה|סרט|הצגה|פארק|ג'ימבורי|פאב|מופע|כרטיסים|בולינג|cinema|ticket|escape)/i },
    { key: "other", icon: "📌", label: "אחר", color: "#94a3b8", re: null }
  ];
  const CAT_BY_KEY = {};
  CATS.forEach((c) => { CAT_BY_KEY[c.key] = c; });

  function categoryOf(item) {
    if (item && item.category && CAT_BY_KEY[item.category]) return CAT_BY_KEY[item.category];
    const purpose = String(item?.purpose || "");
    for (const c of CATS) if (c.re && c.re.test(purpose)) return c;
    const raw = String(item?.rawText || "");
    for (const c of CATS) if (c.re && c.re.test(raw)) return c;
    return CAT_BY_KEY.other;
  }

  function fmtDM(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || "";
    const [, m, d] = dateStr.split("-").map(Number);
    return `${d}/${m}`;
  }

  function rangeText(from, to) {
    return from === to ? formatDisplayDate(from) : `${fmtDM(from)} – ${fmtDM(to)}`;
  }

  function listInRange(from, to) {
    return Object.values(state.expenses)
      .filter((it) => it && it.date && !it.pending && it.date >= from && it.date <= to)
      .sort((a, b) => {
        const c = String(b.date).localeCompare(String(a.date));
        if (c) return c;
        const t = String(b.time || "").localeCompare(String(a.time || ""));
        return t || Number(b.createdAt || 0) - Number(a.createdAt || 0);
      });
  }

  function resolveOwnerScope(ownerFilter) {
    if (!ownerFilter || ownerFilter === "all") return "all";
    if (ownerFilter === "mine") return getActiveUser();
    if (ownerFilter === "binyamin" || ownerFilter === "nana" || ownerFilter === "shared") return ownerFilter;
    return "all";
  }

  function summarize(from, to, ownerFilter = "all") {
    const scope = resolveOwnerScope(ownerFilter);
    const items = listInRange(from, to).filter((it) => {
      if (scope === "all") return true;
      return (it.owner || "binyamin") === scope;
    });
    const out = {
      from, to, scope, items, count: items.length, total: 0, foreign: {},
      byOwner: { binyamin: { total: 0, count: 0 }, nana: { total: 0, count: 0 }, shared: { total: 0, count: 0 } },
      byCat: []
    };
    const catMap = {};
    for (const it of items) {
      const amt = Number(it.amount) || 0;
      const cur = it.currency || "ILS";
      if (cur !== "ILS") {
        out.foreign[cur] = (out.foreign[cur] || 0) + amt;
        continue;
      }
      out.total += amt;
      const ow = out.byOwner[it.owner] ? it.owner : "binyamin";
      out.byOwner[ow].total += amt;
      out.byOwner[ow].count += 1;
      const c = categoryOf(it);
      if (!catMap[c.key]) catMap[c.key] = { key: c.key, icon: c.icon, label: c.label, color: c.color, total: 0, count: 0 };
      catMap[c.key].total += amt;
      catMap[c.key].count += 1;
    }
    out.byCat = Object.values(catMap).sort((a, b) => b.total - a.total);
    return out;
  }

  function foreignText(foreign) {
    const parts = Object.entries(foreign || {}).map(([c, v]) => formatAmount(v, c));
    return parts.length ? `+ ${parts.join(" + ")}` : "";
  }

  function openAttrs(from, to, cat, ownerScope = "all") {
    return `data-fin-open="1" data-from="${escapeHtml(from)}" data-to="${escapeHtml(to)}"${cat ? ` data-cat="${escapeHtml(cat)}"` : ""}${ownerScope && ownerScope !== "all" ? ` data-owner="${escapeHtml(ownerScope)}"` : ""}`;
  }

  function barRow(icon, label, amount, count, pct, color, attrs) {
    return `
      <div class="fin-stat-row${attrs ? " clickable" : ""}" ${attrs || ""}>
        <div class="fin-stat-top">
          <span class="fin-stat-name">${icon} ${escapeHtml(label)}</span>
          <span class="fin-stat-count">${count ? count + " קניות" : ""}</span>
          <span class="fin-stat-amt">${escapeHtml(formatAmount(amount, "ILS"))}</span>
        </div>
        <div class="fin-stat-bar"><div class="fin-stat-bar-fill" style="width:${Math.max(0, Math.min(100, pct)).toFixed(1)}%;background:${color};"></div></div>
      </div>`;
  }

  // תוכן לשונית "כספים" במסך הסטטיסטיקות (סכום כולל ← לפי משתמש ← לפי נושא ← פירוט מלא)
  function statsMoneyHtml(from, to, ownerFilter = "all") {
    const s = summarize(from, to, ownerFilter);
    const scope = s.scope;
    const extra = foreignText(s.foreign);
    const titlePrefix = scope === "all" ? "💰 סה״כ הוצאות" : `💰 הוצאות ${ownerLabel(scope)}`;
    const summaryHtml = `<span>${escapeHtml(titlePrefix)} • ${s.count} קניות</span><strong dir="ltr">${escapeHtml(formatAmount(s.total, "ILS"))}${extra ? " " + escapeHtml(extra) : ""}</strong>`;

    if (!s.count) {
      const emptyWho = scope === "all" ? "" : ` עבור ${ownerLabel(scope)}`;
      return { summaryHtml, listHtml: `<div class="stv-empty">אין הוצאות${escapeHtml(emptyWho)} בתקופה זו 🎉</div>` };
    }

    let html = "";
    if (scope === "all") {
      const owners = [
        ["binyamin", "👤", "בנימין", "#38bdf8"],
        ["nana", "👤", "ננה", "#f472b6"],
        ["shared", "👥", "משותף", "#fbbf24"]
      ];
      html += `<div class="fin-stat-title">👥 לפי משתמש</div>`;
      owners.forEach(([k, ic, name, color]) => {
        const o = s.byOwner[k];
        html += barRow(ic, name, o.total, o.count, s.total ? (o.total / s.total) * 100 : 0, color, openAttrs(from, to, "", k));
      });
    }

    html += `<div class="fin-stat-title">🏷️ לפי נושא <small>(לחץ לפירוט)</small></div>`;
    s.byCat.forEach((c) => {
      html += barRow(c.icon, c.label, c.total, c.count, s.total ? (c.total / s.total) * 100 : 0, c.color, openAttrs(from, to, c.key, scope));
    });

    html += `<button type="button" class="fin-full-btn" ${openAttrs(from, to, "", scope)}>📋 פירוט מלא (${s.count})</button>`;
    return { summaryHtml, listHtml: html };
  }

  // כרטיס כספים בסיכום היומי
  function dailyCardCore(dateKey) {
    const s = summarize(dateKey, dateKey);
    const extra = foreignText(s.foreign);
    const head = `
      <div class="fin-day-head">
        <span>💰 הוצאות היום</span>
        <strong dir="ltr">${escapeHtml(formatAmount(s.total, "ILS"))}${extra ? " " + escapeHtml(extra) : ""}</strong>
      </div>`;
    if (!s.count) {
      return `<div class="fin-day-card">${head}<div class="fin-day-empty">אין הוצאות היום 🎉</div></div>`;
    }
    const users = [["binyamin", "👤 בנימין"], ["nana", "👤 ננה"], ["shared", "👥 משותף"]]
      .map(([k, label]) => `<div class="fin-day-user"><span>${label}</span><span dir="ltr">${escapeHtml(formatAmount(s.byOwner[k].total, "ILS"))}</span></div>`)
      .join("");
    const cats = s.byCat
      .map((c) => `<span class="fin-day-chip" ${openAttrs(dateKey, dateKey, c.key)}>${c.icon} ${escapeHtml(c.label)} <strong dir="ltr">${escapeHtml(formatAmount(c.total, "ILS"))}</strong></span>`)
      .join("");
    return `
      <div class="fin-day-card">
        ${head}
        <div class="fin-day-users">${users}</div>
        <div class="fin-day-chips">${cats}</div>
        <button type="button" class="fin-full-btn small" ${openAttrs(dateKey, dateKey, "")}>📋 פירוט מלא (${s.count})</button>
      </div>`;
  }

  // -------------------------
  // Detail sheet (פירוט מלא / לפי נושא) – גלילה פנימית בלבד
  // -------------------------
  const detail = { from: null, to: null, cat: "", owner: "all" };

  function openDetail(from, to, cat, owner = "all") {
    detail.from = from;
    detail.to = to;
    detail.cat = cat || "";
    detail.owner = owner || "all";
    renderDetail();
    el("financeDetailSheet")?.classList.remove("hidden");
  }

  function renderDetail() {
    const list = el("finDetailList");
    if (!list || !detail.from) return;
    const cat = detail.cat ? CAT_BY_KEY[detail.cat] : null;

    const titleEl = el("finDetailTitle");
    if (titleEl) titleEl.textContent = cat ? `${cat.icon} ${cat.label}` : "📋 פירוט הוצאות";

    el("finDetailOwners")?.querySelectorAll("[data-fin-det-owner]").forEach((b) => {
      b.classList.toggle("active", b.dataset.finDetOwner === detail.owner);
    });

    const items = listInRange(detail.from, detail.to).filter((it) => {
      if (cat && categoryOf(it).key !== cat.key) return false;
      if (detail.owner !== "all" && (it.owner || "binyamin") !== detail.owner) return false;
      return true;
    });

    let total = 0;
    const foreign = {};
    items.forEach((it) => {
      const cur = it.currency || "ILS";
      if (cur === "ILS") total += Number(it.amount) || 0;
      else foreign[cur] = (foreign[cur] || 0) + (Number(it.amount) || 0);
    });
    const extra = foreignText(foreign);
    const sub = el("finDetailSub");
    if (sub) sub.textContent = `${rangeText(detail.from, detail.to)} • ${items.length} קניות • ${formatAmount(total, "ILS")}${extra ? " " + extra : ""}`;

    if (!items.length) {
      list.innerHTML = `<div class="finance-empty"><div class="finance-empty-title">אין הוצאות להצגה</div></div>`;
      return;
    }

    let html = "";
    let lastDate = "";
    items.forEach((it) => {
      if (it.date !== lastDate) {
        lastDate = it.date;
        const dayTotal = items
          .filter((x) => x.date === it.date && (x.currency || "ILS") === "ILS")
          .reduce((a, x) => a + (Number(x.amount) || 0), 0);
        html += `<div class="fin-detail-day"><span>📅 ${escapeHtml(formatDisplayDate(it.date))} (${escapeHtml(fmtDM(it.date))})</span><span dir="ltr">${escapeHtml(formatAmount(dayTotal, "ILS"))}</span></div>`;
      }
      const c = categoryOf(it);
      html += `
        <div class="fin-item" data-fin-id="${escapeHtml(it.id)}">
          <div class="fin-item-main">
            <div class="fin-item-purpose">${c.icon} ${escapeHtml(it.purpose)}</div>
            <div class="fin-item-meta">
              <span>🕒 ${escapeHtml(it.time || "")}</span>
              <span class="fin-badge">${escapeHtml(c.label)}</span>
              ${it.details ? `<span class="fin-badge fin-badge-auto">💳 ${escapeHtml(it.details)}</span>` : ""}
              <span class="fin-badge fin-badge-owner">${escapeHtml(ownerLabel(it.owner))}</span>
            </div>
          </div>
          <div class="fin-item-amount">${escapeHtml(formatAmount(it.amount, it.currency))}</div>
        </div>`;
    });
    list.innerHTML = html;
    list.querySelectorAll(".fin-item").forEach((row) => {
      row.addEventListener("click", () => {
        const id = row.dataset.finId;
        if (id && state.expenses[id]) openEditModal(state.expenses[id]);
      });
    });
  }

  // -------------------------
  // Firebase DB Handle
  // -------------------------
  function getDb() {
    try {
      if (window.firebase && firebase.apps && firebase.apps.length && firebase.database) {
        return firebase.database();
      }
    } catch {}
    return null;
  }

  // -------------------------
  // Local Storage (Offline-First)
  // -------------------------
  function loadLocal() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        state.expenses = parsed;
      }
    } catch (e) {
      console.warn("Finance loadLocal error:", e);
    }
  }

  function saveLocal() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(state.expenses));
    } catch (e) {
      console.warn("Finance saveLocal error:", e);
    }
  }

  function mergeExpenseMap(remoteObj) {
    if (!remoteObj || typeof remoteObj !== "object") return;
    let changed = false;
    const merged = { ...state.expenses };

    for (const [id, remoteItem] of Object.entries(remoteObj)) {
      if (!remoteItem || typeof remoteItem !== "object") continue;
      const localItem = merged[id];
      const remoteUpdated = Number(remoteItem.updatedAt || remoteItem.createdAt || 0);
      const localUpdated = localItem ? Number(localItem.updatedAt || localItem.createdAt || 0) : -1;

      if (!localItem || remoteUpdated >= localUpdated) {
        merged[id] = { ...remoteItem, id };
        changed = true;
      }
    }

    // Remove locally deleted items only if remote explicitly removed them and local item is older than 5s
    const now = Date.now();
    for (const [id, localItem] of Object.entries(state.expenses)) {
      if (!(id in remoteObj)) {
        const age = now - Number(localItem.updatedAt || localItem.createdAt || 0);
        if (age > 10000) {
          delete merged[id];
          changed = true;
        }
      }
    }

    if (changed) {
      state.expenses = merged;
      saveLocal();
      renderAll();
      clearTimeout(mergeExpenseMap._dedupTimer);
      mergeExpenseMap._dedupTimer = setTimeout(() => { try { dedupAutoExpenses(); } catch {} }, 600);
    }
  }

  // -------------------------
  // CRUD Operations
  // -------------------------
  async function saveExpense(item) {
    const now = Date.now();
    const id = item.id || uuid();
    const existing = state.expenses[id];
    const amountNum = Math.round(Number(item.amount) * 100) / 100;

    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      throw new Error("סכום לא תקין");
    }

    const parts = getIsraelDateParts(new Date(now));
    const record = {
      id,
      date: item.date && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : parts.date,
      time: item.time && /^\d{2}:\d{2}$/.test(item.time) ? item.time : parts.time,
      amount: amountNum,
      currency: item.currency || "ILS",
      purpose: String(item.purpose || "קנייה כללית").trim() || "קנייה כללית",
      category: item.category !== undefined ? String(item.category || "") : String(existing?.category || ""),
      details: item.details !== undefined ? String(item.details || "") : String(existing?.details || ""),
      pending: item.pending !== undefined ? !!item.pending : !!existing?.pending,
      needsReview: item.needsReview !== undefined ? !!item.needsReview : !!existing?.needsReview,
      fixed: item.fixed !== undefined ? !!item.fixed : !!existing?.fixed,
      autoIgnored: item.autoIgnored !== undefined ? !!item.autoIgnored : !!existing?.autoIgnored,
      sig: item.sig !== undefined ? String(item.sig || "") : String(existing?.sig || ""),
      retroV: item.retroV !== undefined ? item.retroV : (existing?.retroV || 0),
      sourceApp: String(item.sourceApp || "ידני").trim(),
      rawText: item.rawText ? String(item.rawText).slice(0, 350) : (existing?.rawText || ""),
      owner: item.owner || existing?.owner || getActiveUser(),
      createdAt: existing?.createdAt || item.createdAt || now,
      updatedAt: now
    };

    state.expenses[id] = record;
    saveLocal();
    renderAll();

    try {
      const db = getDb();
      if (db) {
        await db.ref(`expenses/${id}`).set(record);
      }
    } catch (e) {
      console.warn("Finance Firebase save failed (kept locally):", e);
    }

    return record;
  }

  async function deleteExpense(id) {
    if (!id || !state.expenses[id]) return;
    if (String(id).startsWith("rent_")) addRentSkipped(id);
    delete state.expenses[id];
    saveLocal();
    renderAll();

    try {
      const db = getDb();
      if (db) {
        await db.ref(`expenses/${id}`).remove();
      }
    } catch (e) {
      console.warn("Finance Firebase delete failed:", e);
    }
  }

  // -------------------------
  // Smart Payment Notification Parser (Hebrew + English)
  // -------------------------
  const IGNORE_PATTERNS = [
    /קוד\s*(אימות|אישור|חד\s*פעמי|סודי)/i,
    /סיסמה\s*חד\s*פעמית/i,
    /\b(otp|verification\s*code|passcode|2fa)\b/i,
    /(נדחתה|נדחה|נכשלה|נכשל|declined|failed|rejected)/i,
    /(התקבל|קיבלת|הועבר אליך|זיכוי|החזר|received\s+from|refund|credited)/i,
    /(יתרה|יתרתך|מבצע|הטבה|הנחה|קופון|תזכורת\s*תשלום)/i
  ];

  const PAYMENT_HINT_PATTERNS = [
    /(עסקה|רכישה|קנייה|קניה|חיוב|חויב|תשלום|שולם|שילמת|העברת|בוצע|אושרה)/i,
    /(paid|spent|purchase|transaction|charged|payment|wallet|visa|mastercard|isracard|amex|diners)/i,
    /(₪|ש"ח|ש״ח|שח|שקל|ils|nis|\$|€)/i
  ];

  function extractAmountAndCurrency(fullText) {
    const text = String(fullText || "").replace(/\u200f|\u200e|\u00a0/g, " ");

    const patterns = [
      // ₪ 123.45 or ₪1,234.50
      { re: /₪\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?/, cur: "ILS" },
      // 123.45 ₪ / ש"ח / ש״ח / שח / שקלים / NIS / ILS
      { re: /([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?\s*(?:₪|ש"ח|ש״ח|ש'ח|שח\b|שקלים|שקל|NIS\b|ILS\b)/i, cur: "ILS" },
      // ILS 123.45 / NIS 123.45
      { re: /\b(?:ILS|NIS)\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?/i, cur: "ILS" },
      // $12.99 or 12.99 USD
      { re: /\$\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?/, cur: "USD" },
      { re: /([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?\s*(?:\$|USD\b|דולר)/i, cur: "USD" },
      // €15.00 or 15.00 EUR
      { re: /€\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?/, cur: "EUR" },
      { re: /([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?\s*(?:€|EUR\b|אירו|יורו)/i, cur: "EUR" },
      // Fallback: "בסך 120.50" or "סכום 120"
      { re: /(?:בסך|סכום|על\s*סך|בגובה)\s*(?:של\s*)?([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?/i, cur: "ILS" }
    ];

    for (const p of patterns) {
      const m = text.match(p.re);
      if (m) {
        const whole = m[1].replace(/,/g, "");
        const frac = m[2] ? `.${m[2]}` : "";
        const val = Number(`${whole}${frac}`);
        if (Number.isFinite(val) && val > 0 && val < 1000000) {
          return { amount: Math.round(val * 100) / 100, currency: p.cur };
        }
      }
    }
    return null;
  }

  // ===== זיהוי חנות / כרטיס / פרסומות / למידה =====
  const UNKNOWN_MERCHANT = "לא ידוע";
  const CARD_BRANDS = "ויזה|מאסטרקארד|מאסטרקרד|אמריקן\\s*אקספרס|דיינרס|visa|mastercard|master\\s*card|amex|diners|isracard|ישראכרט|max|מקס|cal|כאל|bit|ביט|paybox|פייבוקס|google\\s*wallet|samsung\\s*wallet|google\\s*pay|wallet|ארנק";

  // מילים שמעידות על פרסומת/שיווק (נחסמות אלא אם יש גם סימן חיוב חד-משמעי)
  const AD_PATTERNS = [
    /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:co\.il|com|il|net)\b|bit\.ly|goo\.gl/i,
    /(להסרה|הסר(?:ה|ו)?\s*מ|השב\s*הסר|לביטול\s*קבלת|unsubscribe|opt[\s-]*out)/i,
    /(מבצע|מבצעים|הטבה|הטבות|קופון|הנחה|הנחות|במקום\s*₪?\s*\d|החל\s*מ-?|רק\s*ב-?\s*\d|עד\s*גמר\s*המלאי|סוף\s*עונה|\bsale\b|% off|\d+\s*%|משלוח\s*חינם|הצטרפ|מועדון\s*לקוחות|לחצו|היכנסו|הזמנה\s*מראש|קנו\s|קנה\s|מחכים?\s*לכם)/i
  ];

  // סימנים חד-משמעיים לחיוב אמיתי
  const STRONG_CHARGE = /(אושרה\s*עסקה|עסקה\s*אושרה|בוצעה\s*עסקה|בוצעה\s*רכישה|חויב|חויבת|חיוב\s*(?:בסך|על\s*סך|בכרטיס|ב-)|שילמת|העברת\s*(?:\d|₪)|בוצע\s*תשלום|תשלום\s*(?:בסך|בוצע|אושר)|רכישה\s*בסך|charged|you\s*paid|payment\s*of|purchase\s*of|(?:ויזה|מאסטרקארד|אמריקן\s*אקספרס|visa|mastercard|amex)\s*[*•-]?\s*\d{4}|[*•]+\s*\d{4}|עסקה\s*בסך|כרטיס\s*(?:\S+\s*){0,2}(?:המסתיים|מסתיים))/i;

  const PAYMENT_APP_RE = /(wallet|ארנק|google\s*pay|samsung\s*pay|isracard|ישראכרט|paybox|פייבוקס|בנק|bank|leumi|hapoalim|discount|mizrahi|pepper|one\s*zero|(?:^|\s)(?:max|מקס|cal|כאל|bit|ביט)(?:\s|$))/i;

  function isPaymentAppName(app) {
    return PAYMENT_APP_RE.test(String(app || ""));
  }

  function isCardLike(s) {
    const t = String(s || "").replace(/\u200f|\u200e/g, "").trim();
    if (!t) return false;
    if (/^(?:כרטיס|card)(?:\s|$)/i.test(t)) return true;
    if (new RegExp(`^(?:${CARD_BRANDS})(?:\\s*[*•-]?\\s*\\d{3,4})?$`, "i").test(t)) return true;
    if (new RegExp(`^(?:${CARD_BRANDS})\\s+(?:בהצדעה|גולד|פלטינום|קלאסיק|classic|gold|platinum|credit|debit|אשראי)`, "i").test(t)) return true;
    return false;
  }

  const GENERIC_WORD_RE = /^(עסקה|רכישה|קנייה|קניה|חיוב|תשלום|אישור\s*עסקה|עסקה\s*חדשה|עדכון\s*עסקה|הודעת\s*חיוב|בוצעה\s*עסקה|אושרה\s*עסקה|רכישה\s*חדשה|תשלום\s*אושר|התראה|הודעה)(?:\s|$|:|!)/;

  function isGenericTitle(title) {
    const t = String(title || "").trim();
    if (!t) return true;
    return isCardLike(t) || GENERIC_WORD_RE.test(t) || /אושרה\s*עסקה|בוצעה\s*עסקה/.test(t);
  }

  // סימוני כיווניות שגוגל/מקס מוסיפים לטקסט (RLM/LRM/RLE/PDF וכו') – מסירים כדי שהזיהוי יעבוד
  const BIDI_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
  function stripBidi(s) {
    return String(s == null ? "" : s).replace(BIDI_RE, "");
  }

  function cleanMerchantName(raw) {
    if (!raw) return "";
    let s = String(raw)
      .replace(/\u200f|\u200e/g, "")
      .replace(/[•·|]+.*$/g, "")
      .replace(/\(?\s*\*+\s*\d{4}\s*\)?/g, "")
      .replace(/בכרטיס.*$/i, "")
      .replace(/באמצעות\s*כרטיס.*$/i, "")
      .replace(/בסך\s*[\d,.]+.*$/i, "")
      .replace(/על\s*סך.*$/i, "")
      .replace(/בתאריך.*$/i, "")
      .replace(/בשעה.*$/i, "")
      .replace(/עם\s*(ויזה|מאסטרקארד|אמריקן|ישראכרט|מקס|כאל|visa|mastercard).*$/i, "")
      .replace(/\s+/g, " ")
      .trim();

    s = s.replace(/^[\s\-:–—.,"']+/, "").replace(/[\s\-:–—.,"']+$/, "").trim();
    if (s.length > 60) s = s.slice(0, 60).trim();
    return s;
  }

  function merchantCandidateOk(c) {
    if (!c) return false;
    const t = c.trim();
    if (t.length < 2 || t.length > 60) return false;
    if (/^[\d.,\s₪$€]+$/.test(t)) return false;
    if (isCardLike(t) || GENERIC_WORD_RE.test(t)) return false;
    if (/^(?:בסך|סכום|סך|your|the|a|an)(?:\s|$)/i.test(t)) return false;
    return true;
  }

  function extractMerchantDetails(title, text, appName) {
    const cleanTitle = stripBidi(title).trim();
    const cleanText = stripBidi(text).trim();
    const combined = `${cleanTitle} ${cleanText}`.trim();

    // ---- פירוט: כרטיס / פלטפורמה ----
    const parts = [];
    const addPart = (p) => {
      const v = String(p || "").trim();
      if (!v) return;
      if (parts.some((x) => x.toLowerCase().includes(v.toLowerCase()) || v.toLowerCase().includes(x.toLowerCase()))) return;
      parts.push(v);
    };
    if (cleanTitle && (isCardLike(cleanTitle) || isGenericTitle(cleanTitle))) addPart(cleanTitle);
    const cardInText = cleanText.match(/(?:ב)?כרטיס\s+([^\n.,•|]{2,30}?)(?=\s+(?:בסך|ב-|בתאריך|בשעה|אצל|₪|ש"ח)|[.,•|\n]|$)/);
    if (cardInText) addPart(`כרטיס ${cleanMerchantName(cardInText[1])}`);
    const brandInText = combined.match(new RegExp(`(${CARD_BRANDS})\\s*[*•-]?\\s*(\\d{4})`, "i"));
    if (brandInText) addPart(`${brandInText[1]} *${brandInText[2]}`);
    else {
      const last4 = combined.match(/\*\s*(\d{4})|(?:המסתיים|מסתיים)\s*ב?[-\s]*(\d{4})/);
      if (last4) addPart(`*${last4[1] || last4[2]}`);
    }
    const app = String(appName || "").trim();
    if (app && !/^(התראה|בדיקה)$/.test(app)) addPart(app);
    const details = parts.join(" • ");

    // Bit: "ההעברה שביצעת לליאורה בסך 200.00 ש"ח..."
    const bitTo = combined.match(/ההעברה\s*שביצעת\s*ל-?\s*([^\n]+?)\s*בסך/);
    if (bitTo && bitTo[1]) {
      const rec = cleanMerchantName(bitTo[1]);
      if (/^(בנימין|נוי|ננה)(\s|$)/.test(rec)) return { purpose: `העברה ל-${rec}`, details, internal: true };
      if (merchantCandidateOk(rec)) return { purpose: `העברה ל-${rec}`, details };
    }

    // ---- שם החנות ----
    const explicitPatterns = [
      /(?:בבית\s*העסק|בית\s*עסק|בעסק|אצל)\s*[:\-]?\s*([^\n.,•|]+?)(?:\s+(?:בסך|על\s*סך|בכרטיס|בתאריך|בשעה|ב-|₪|\d+\s*ש)|$)/i,
      /(?:עסקה|רכישה|חיוב|קנייה|תשלום)\s+(?:ב-|ב(?!סך|סכום)|אצל|ל-)\s*([^\n.,•|\d₪$€][^\n.,•|]{1,45}?)(?:\s+(?:בסך|על\s*סך|בכרטיס|באמצעות|בתאריך|בשעה|₪|\d)|[.,•|\n]|$)/i,
      /(?:עבור|למטרת)\s*[:\-]?\s*([^\n.,•|]+?)(?:\s+(?:בסך|בכרטיס|₪)|$)/i,
      /(?:₪|ש"ח|ש״ח|שח|שקל(?:ים)?|ILS|NIS|\$|€)\s+(?:ב-|ב|אצל|ל-|ל)([^\n.,•|\d][^\n.,•|]{1,45}?)(?:\s+(?:בכרטיס|באמצעות|בתאריך|בשעה|•)|$)/i,
      /(?:\bat|\bfrom)\s+([A-Za-z0-9\u0590-\u05FF&' .-]{2,45}?)(?:\s+(?:with|using|on|•|\|)|$)/i
    ];
    for (const src of [cleanText, combined]) {
      for (const re of explicitPatterns) {
        const m = src.match(re);
        if (m && m[1]) {
          const cand = cleanMerchantName(m[1]);
          if (merchantCandidateOk(cand)) return { purpose: cand, details };
        }
      }
    }

    // כותרת ההתראה היא שם החנות (Google Wallet וכד')
    if (cleanTitle && !isGenericTitle(cleanTitle) && !extractAmountAndCurrency(cleanTitle)) {
      const cand = cleanMerchantName(cleanTitle);
      if (merchantCandidateOk(cand)) return { purpose: cand, details };
    }

    // "שם החנות: סכום" בתחילת הטקסט
    const lead = cleanText.match(/^([^\n\d₪$€:•|]{2,40}?)\s*[:\-–•|]\s*(?:₪|\$|€)?\s*\d/);
    if (lead && lead[1]) {
      const cand = cleanMerchantName(lead[1]);
      if (merchantCandidateOk(cand)) return { purpose: cand, details };
    }

    // Bit / PayBox: "העברת 50 ₪ לדני כהן"
    const transferMatch = combined.match(/(?:העברת|שילמת|שלחת)\s+[\d,.]+\s*(?:₪|ש"ח|ש״ח|שח)?\s*ל-?([^\n.,•|]{2,40})/i);
    if (transferMatch && transferMatch[1]) {
      const cand = cleanMerchantName(transferMatch[1]);
      if (merchantCandidateOk(cand)) return { purpose: `תשלום ל-${cand}`, details };
    }

    return { purpose: UNKNOWN_MERCHANT, details };
  }

  // ----- למידה: פרסומות / חיובים אמיתיים (נשמר מקומית + ב-financeLearn ב-Firebase) -----
  const LEARN_KEY = "bnapp_fin_learn_v1";

  function fnvHash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36);
  }

  function makeSignature(app, title, text) {
    const norm = `${app || ""}|${title || ""}|${text || ""}`
      .toLowerCase()
      .replace(/[0-9]+(?:[.,][0-9]+)?/g, "#")
      .replace(/[^\u0590-\u05ffa-z#| ]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 90);
    return "s" + fnvHash(norm);
  }

  function getLearn() {
    try {
      const raw = JSON.parse(localStorage.getItem(LEARN_KEY) || "{}");
      return { allow: raw.allow || {}, ignore: raw.ignore || {} };
    } catch {
      return { allow: {}, ignore: {} };
    }
  }

  function setLearn(learn) {
    try { localStorage.setItem(LEARN_KEY, JSON.stringify(learn)); } catch {}
  }

  async function learnDecision(kind, sig) {
    if (!sig) return;
    const learn = getLearn();
    const other = kind === "allow" ? "ignore" : "allow";
    learn[kind][sig] = Date.now();
    delete learn[other][sig];
    setLearn(learn);
    try {
      const db = getDb();
      if (db) {
        await db.ref(`financeLearn/${kind}/${sig}`).set(Date.now());
        await db.ref(`financeLearn/${other}/${sig}`).remove();
      }
    } catch (e) {
      console.warn("learn sync failed:", e);
    }
  }

  function mergeRemoteLearn(remote) {
    if (!remote || typeof remote !== "object") return;
    const learn = getLearn();
    ["allow", "ignore"].forEach((k) => {
      Object.entries(remote[k] || {}).forEach(([sig, ts]) => {
        const other = k === "allow" ? "ignore" : "allow";
        const localOther = Number(learn[other][sig] || 0);
        if (Number(ts) >= localOther) {
          learn[k][sig] = Number(ts) || Date.now();
          delete learn[other][sig];
        }
      });
    });
    setLearn(learn);
  }

  function parsePaymentNotification(payload) {
    if (!payload || typeof payload !== "object") return null;

    const title = stripBidi(payload.title).trim();
    const text = stripBidi(payload.text || payload.body || payload.message).trim();
    const appName = stripBidi(payload.app || payload.sourceApp || payload.package || "התראה").trim();
    const fullText = `${title}\n${text}`.trim();

    if (!fullText) return null;

    const sig = makeSignature(appName, title, text);
    const learn = getLearn();
    if (learn.ignore[sig]) {
      return { ignored: true, reason: "נלמד בעבר: זו לא הוצאה" };
    }

    // אימות / החזר / דחייה / הכנסה
    for (const re of IGNORE_PATTERNS) {
      if (re.test(fullText)) {
        return { ignored: true, reason: "התראה שאינה הוצאה (אימות/החזר/דחייה)" };
      }
    }

    const strongCharge = STRONG_CHARGE.test(fullText);
    const isAd = AD_PATTERNS.some((re) => re.test(fullText));
    if (isAd && !strongCharge && !/wallet|ארנק|google\s*pay/i.test(appName)) {
      return { ignored: true, reason: "נראית כפרסומת" };
    }

    const hasHint = PAYMENT_HINT_PATTERNS.some((re) => re.test(fullText));
    if (!hasHint) {
      return { ignored: true, reason: "לא זוהה סכום תשלום" };
    }

    const money = extractAmountAndCurrency(fullText);
    if (!money) {
      return { ignored: true, reason: "לא נמצא סכום תקין" };
    }

    const ts = Number(payload.receivedAt || payload.timestamp || Date.now());
    const validTs = Number.isFinite(ts) && ts > 1600000000000 ? ts : Date.now();
    const parts = getIsraelDateParts(new Date(validTs));

    const md = extractMerchantDetails(title, text, appName);
    if (md.internal) return { ignored: true, reason: "העברה בין בני הזוג" };
    const owner =
      payload.owner === "nana" || payload.owner === "shared" || payload.owner === "binyamin"
        ? payload.owner
        : getActiveUser();

    const certain = strongCharge || learn.allow[sig] || (isPaymentAppName(appName) && /(₪|ש"ח|ש״ח|\$|€)/.test(fullText));

    return {
      ignored: false,
      expense: {
        date: parts.date,
        time: parts.time,
        amount: money.amount,
        currency: money.currency,
        purpose: md.purpose,
        details: md.details,
        needsReview: md.purpose === UNKNOWN_MERCHANT,
        pending: !certain,
        sig,
        sourceApp: appName,
        rawText: fullText.slice(0, 350),
        owner,
        createdAt: validTs
      }
    };
  }

  // עזרי זיהוי ומיזוג כפילויות (אותו סכום+מטבע+משתמש בתוך 15 דקות ממקורות התראה אוטומטיים / ריצת שני מכשירים במקביל)
  function hhmmToMinutes(t) {
    const m = String(t || "").match(/^(\d{1,2}):(\d{2})$/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }

  function normMerchantKey(p) {
    return stripBidi(String(p || ""))
      .toLowerCase()
      .replace(/["'״׳.,\-_/\\()[\]*•]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isGenericOrUnknownPurpose(p) {
    const clean = stripBidi(String(p || "")).trim();
    if (!clean || clean === UNKNOWN_MERCHANT || clean === "קנייה כללית" || clean === "קנייה אוטומטית" || /^קנייה(\s|\(|$)/.test(clean)) {
      return true;
    }
    try { if (isCardLike(clean) || isGenericTitle(clean)) return true; } catch {}
    return false;
  }

  function areMerchantsCompatible(p1, p2) {
    if (isGenericOrUnknownPurpose(p1) || isGenericOrUnknownPurpose(p2)) return true;
    const k1 = normMerchantKey(p1);
    const k2 = normMerchantKey(p2);
    if (!k1 || !k2) return true;
    return k1 === k2 || k1.includes(k2) || k2.includes(k1);
  }

  function isAutoSource(item) {
    const src = String(item?.sourceApp || "").trim();
    return !item?.fixed && src !== "ידני" && src !== "קבוע";
  }

  function areDuplicateExpenses(a, b) {
    if (!a || !b || a.fixed || b.fixed) return false;
    if (!isAutoSource(a) && !isAutoSource(b)) return false;
    const sameAmount = Math.abs(Number(a.amount) - Number(b.amount)) < 0.005;
    const sameCur = (a.currency || "ILS") === (b.currency || "ILS");
    if (!sameAmount || !sameCur) return false;

    const ownerA = a.owner || "binyamin";
    const ownerB = b.owner || "binyamin";
    if (ownerA !== ownerB) return false;

    if (!areMerchantsCompatible(a.purpose, b.purpose)) return false;

    let closeInTime = false;
    const tsA = Number(a.createdAt || 0);
    const tsB = Number(b.createdAt || 0);
    if (tsA > 0 && tsB > 0 && Math.abs(tsA - tsB) <= DEDUP_WINDOW_MS) {
      closeInTime = true;
    }
    if (!closeInTime && a.date && b.date && a.date === b.date) {
      const mA = hhmmToMinutes(a.time);
      const mB = hhmmToMinutes(b.time);
      if (mA !== null && mB !== null && Math.abs(mA - mB) <= 15) {
        closeInTime = true;
      }
    }
    return closeInTime;
  }

  function buildDeterministicAutoId(exp) {
    const dk = String(exp.date || "").replace(/-/g, "") || "00000000";
    const ow = exp.owner || "binyamin";
    const cents = Math.round(Number(exp.amount || 0) * 100);
    const mins = hhmmToMinutes(exp.time);
    const slot = mins !== null ? Math.floor(mins / 15) : Math.floor(Number(exp.createdAt || Date.now()) / DEDUP_WINDOW_MS);
    return `exp_auto_${dk}_${ow}_${cents}_${slot}`;
  }

  function findRecentDuplicate(parsedExpense) {
    for (const item of Object.values(state.expenses)) {
      if (!item) continue;
      if (areDuplicateExpenses(item, parsedExpense)) return item;
    }
    return null;
  }

  // מיזוג וניקוי אוטומטי של רשומות התראה כפולות שכבר נשמרו (למשל משני מקורות או משני מכשירים במקביל)
  function dedupAutoExpenses() {
    const list = Object.values(state.expenses).filter((it) => it && !it.fixed && isAutoSource(it));
    if (list.length < 2) return 0;

    // עדיפות לרשומה עשירה יותר: לא ממתינה, עם שם חנות מזוהה, עם קטגוריה ידנית, וישנה יותר
    list.sort((a, b) => {
      const score = (x) =>
        (x.pending ? 0 : 100) +
        (isGenericOrUnknownPurpose(x.purpose) ? 0 : 50) +
        (x.category ? 20 : 0) +
        (x.details ? 5 : 0);
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
      return Number(a.createdAt || 0) - Number(b.createdAt || 0);
    });

    const removedIds = new Set();
    const fbUpdates = {};
    let mergedCount = 0;

    for (let i = 0; i < list.length; i++) {
      const primary = list[i];
      if (!primary || removedIds.has(primary.id)) continue;

      for (let j = i + 1; j < list.length; j++) {
        const dup = list[j];
        if (!dup || removedIds.has(dup.id) || dup.id === primary.id) continue;
        if (!areDuplicateExpenses(primary, dup)) continue;

        const nextPrimary = { ...primary };
        let primaryChanged = false;
        if (isGenericOrUnknownPurpose(nextPrimary.purpose) && !isGenericOrUnknownPurpose(dup.purpose)) {
          nextPrimary.purpose = dup.purpose;
          nextPrimary.needsReview = false;
          primaryChanged = true;
        }
        if (nextPrimary.pending && !dup.pending) {
          nextPrimary.pending = false;
          primaryChanged = true;
        }
        if (!nextPrimary.category && dup.category) {
          nextPrimary.category = dup.category;
          primaryChanged = true;
        }
        if (dup.details && !String(nextPrimary.details || "").includes(dup.details)) {
          nextPrimary.details = nextPrimary.details ? `${nextPrimary.details} • ${dup.details}` : dup.details;
          primaryChanged = true;
        }
        if (primaryChanged) {
          nextPrimary.updatedAt = Date.now();
          state.expenses[primary.id] = nextPrimary;
          fbUpdates[`expenses/${primary.id}`] = nextPrimary;
          list[i] = nextPrimary;
        }

        delete state.expenses[dup.id];
        fbUpdates[`expenses/${dup.id}`] = null;
        removedIds.add(dup.id);
        mergedCount++;
      }
    }

    if (mergedCount > 0) {
      saveLocal();
      const db = getDb();
      if (db) {
        db.ref().update(fbUpdates).catch((e) => console.warn("dedupAutoExpenses sync failed:", e));
      }
      renderAll();
    }
    return mergedCount;
  }

  const IGNORED_LOG_KEY = "bnapp_fin_ignored_log";
  function logIgnored(payload, reason) {
    try {
      const arr = JSON.parse(localStorage.getItem(IGNORED_LOG_KEY) || "[]");
      arr.unshift({
        t: Date.now(),
        app: stripBidi(payload && (payload.app || payload.sourceApp)).slice(0, 30),
        title: stripBidi(payload && payload.title).slice(0, 40),
        text: stripBidi(payload && payload.text).replace(/\s+/g, " ").slice(0, 140),
        reason: reason || ""
      });
      localStorage.setItem(IGNORED_LOG_KEY, JSON.stringify(arr.slice(0, 15)));
    } catch {}
  }
  function getIgnoredLog() {
    try { return JSON.parse(localStorage.getItem(IGNORED_LOG_KEY) || "[]"); } catch { return []; }
  }

  async function ingestNotification(payload, { silent = false } = {}) {
    try {
      const parsed = parsePaymentNotification(payload);
      if (!parsed || parsed.ignored) {
        if (!silent) logIgnored(payload, parsed?.reason || "לא זוהתה עסקה");
        return { saved: false, ignored: true, reason: parsed?.reason || "לא זוהתה עסקה" };
      }

      const exp = parsed.expense;
      const dup = findRecentDuplicate(exp);
      if (dup) {
        // שדרוג רשומה קיימת בלי לשכפל: חנות ידועה / אישור חיוב / פירוט כרטיס
        const patch = {};
        if (isGenericOrUnknownPurpose(dup.purpose) && !isGenericOrUnknownPurpose(exp.purpose)) {
          patch.purpose = exp.purpose;
          patch.needsReview = false;
        }
        if (dup.pending && !exp.pending) patch.pending = false;
        if (exp.details && !String(dup.details || "").includes(exp.details)) {
          patch.details = dup.details ? `${dup.details} • ${exp.details}` : exp.details;
        }
        if (Object.keys(patch).length) await saveExpense({ ...dup, ...patch });
        return { saved: false, duplicate: true, expense: dup };
      }

      // מזהה דטרמיניסטי לקליטה אוטומטית כדי ששני מכשירים שקוראים את ה-Inbox במקביל לא ייצרו שתי רשומות
      const autoId = buildDeterministicAutoId(exp);
      const saved = await saveExpense({ ...exp, id: state.expenses[autoId] ? undefined : autoId });
      if (!silent) {
        if (saved.pending) {
          notifyToast("❓ התקבלה הודעה לא ברורה – תישאלו עליה בסיכום היומי");
        } else {
          notifyToast(`💰 נקלטה קנייה: ${formatAmount(saved.amount, saved.currency)} • ${saved.purpose}`);
          try { budgetWarnToast(saved); } catch {}
        }
      }
      return { saved: true, expense: saved };
    } catch (e) {
      console.warn("ingestNotification error:", e);
      return { saved: false, error: e.message };
    }
  }

  // =========================================================
  // תקציב חודשי: 10,000 ₪ (מתוכם 4,200 שכ"ד קבוע בצ'ק ב-10 לחודש)
  // =========================================================
  const BUDGET = { total: 10000, rent: 4200, rentDay: 10 };
  BUDGET.variable = BUDGET.total - BUDGET.rent;

  const fmt0 = (n) => `₪${Math.round(Number(n) || 0).toLocaleString("he-IL")}`;

  function keyToUTC(dk) {
    const [y, m, d] = String(dk).split("-").map(Number);
    return Date.UTC(y, (m || 1) - 1, d || 1);
  }
  function utcToKey(ms) {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  }
  function addDaysKey(dk, n) { return utcToKey(keyToUTC(dk) + n * 86400000); }
  function dowOf(dk) { return new Date(keyToUTC(dk)).getUTCDay(); }
  function weekStartOf(dk) { return addDaysKey(dk, -dowOf(dk)); }
  function monthStartOf(dk) { return String(dk).slice(0, 8) + "01"; }
  function monthEndOf(dk) {
    const [y, m] = String(dk).split("-").map(Number);
    return utcToKey(Date.UTC(y, m, 0));
  }
  function daysBetween(a, b) { return Math.round((keyToUTC(b) - keyToUTC(a)) / 86400000); }

  function isCounted(it) { return !!(it && it.date && !it.pending); }

  // סכום הוצאות משתנות (בלי שכ"ד קבוע, שקלים בלבד) בטווח; "אישי" = שלי + חצי מהמשותף
  function sumVariable(from, to) {
    const r = { binyamin: 0, nana: 0, shared: 0, total: 0, count: 0 };
    for (const it of Object.values(state.expenses)) {
      if (!isCounted(it) || it.fixed) continue;
      if ((it.currency || "ILS") !== "ILS") continue;
      if (it.date < from || it.date > to) continue;
      const amt = Number(it.amount) || 0;
      const ow = ["binyamin", "nana", "shared"].includes(it.owner) ? it.owner : "binyamin";
      r[ow] += amt;
      r.total += amt;
      r.count += 1;
    }
    r.personal = { binyamin: r.binyamin + r.shared / 2, nana: r.nana + r.shared / 2 };
    return r;
  }

  // תקציב לשבוע שמתחיל ב-ws (ראשון): החודש נקבע לפי אמצע השבוע, ומה שנשאר מהחודש מחולק לשבועות שנותרו
  function allowanceForWeek(ws) {
    const mid = addDaysKey(ws, 3);
    const mStart = monthStartOf(mid);
    const mEnd = monthEndOf(mid);
    const effStart = ws > mStart ? ws : mStart;
    const spentBefore = effStart > mStart ? sumVariable(mStart, addDaysKey(effStart, -1)).total : 0;
    const remaining = Math.max(0, BUDGET.variable - spentBefore);
    const daysLeft = Math.max(1, daysBetween(effStart, mEnd) + 1);
    const weeksLeft = Math.max(1, daysLeft / 7);
    return Math.round(remaining / weeksLeft);
  }

  function pctOf(v, base) { return base > 0 ? Math.round((v / base) * 100) : (v > 0 ? 999 : 0); }

  function weekInfo(dk) {
    const ws = weekStartOf(dk);
    const we = addDaysKey(ws, 6);
    const upto = dk < we ? dk : we;
    const allowance = allowanceForWeek(ws);
    const per = allowance / 2;
    const spent = sumVariable(ws, upto);
    const day = sumVariable(dk, dk);
    return {
      ws, we, upto, allowance, perPerson: per, spent, day,
      pct: { binyamin: pctOf(spent.personal.binyamin, per), nana: pctOf(spent.personal.nana, per), total: pctOf(spent.total, allowance) },
      dayPct: { binyamin: pctOf(day.personal.binyamin, per), nana: pctOf(day.personal.nana, per) }
    };
  }

  function nextWeekPlan(satKey) {
    const ns = addDaysKey(satKey, 1);
    const allowance = allowanceForWeek(ns);
    return { ws: ns, allowance, perPerson: allowance / 2 };
  }

  const DAILY_CAP_LS_KEY = "bnapp_daily_budget_cap";
  const FX_APPROX_ILS = { ILS: 1, USD: 3.65, EUR: 3.95 };

  function getDailyBudgetCap(daysInMonth = 30) {
    try {
      const custom = Number(localStorage.getItem(DAILY_CAP_LS_KEY));
      if (Number.isFinite(custom) && custom > 0) return Math.round(custom);
    } catch {}
    const dim = Math.max(28, Number(daysInMonth) || 30);
    return Math.round(BUDGET.variable / dim);
  }

  function setDailyBudgetCap(amount) {
    const n = Number(amount);
    try {
      if (Number.isFinite(n) && n > 0) localStorage.setItem(DAILY_CAP_LS_KEY, String(Math.round(n)));
      else localStorage.removeItem(DAILY_CAP_LS_KEY);
    } catch {}
    renderAll();
  }

  function normalizeLocalDateKey(it) {
    if (!it) return "";
    const raw = String(it.date || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    if (it.createdAt && Number.isFinite(Number(it.createdAt))) {
      return getIsraelDateParts(new Date(Number(it.createdAt))).date;
    }
    if (raw) {
      const parsed = new Date(raw);
      if (!Number.isNaN(parsed.getTime())) return getIsraelDateParts(parsed).date;
    }
    return "";
  }

  function amountInIlsApprox(it) {
    const amt = Number(it?.amount) || 0;
    if (!Number.isFinite(amt) || amt <= 0) return 0;
    const cur = String(it?.currency || "ILS").toUpperCase();
    return amt * (FX_APPROX_ILS[cur] || 1);
  }

  function sumDailyExpensesForBudget(dateKey) {
    let total = 0;
    let count = 0;
    for (const it of Object.values(state.expenses)) {
      if (!isCounted(it) || it.autoIgnored || it.fixed) continue;
      if (normalizeLocalDateKey(it) !== dateKey) continue;
      const ils = amountInIlsApprox(it);
      if (ils > 0) {
        total += ils;
        count += 1;
      }
    }
    return { total: Math.round(total * 100) / 100, count };
  }

  function monthPace(dk) {
    const todayLocal = getIsraelDateParts().date;
    const mStart = monthStartOf(dk);
    const mEnd = monthEndOf(dk);
    const dim = Number(mEnd.slice(8, 10));
    const effectiveEnd = mStart > todayLocal ? "" : (dk < todayLocal ? dk : todayLocal);
    const elapsedDays = effectiveEnd ? Number(effectiveEnd.slice(8, 10)) : 0;
    const dayNum = Math.max(1, elapsedDays || Number(String(dk).slice(8, 10)));
    const sp = effectiveEnd ? sumVariable(mStart, effectiveEnd) : { total: 0, count: 0 };
    const allowedByNow = Math.max(BUDGET.variable * (dayNum / dim), BUDGET.variable * 0.15);
    const ratio = allowedByNow > 0 ? sp.total / allowedByNow : 0;
    let level = "green";
    if (sp.total > BUDGET.variable || ratio > 1.1) level = "red";
    else if (ratio > 0.95) level = "amber";

    const dailyBudgetCap = getDailyBudgetCap(dim);
    const dailyTotals = {};
    if (effectiveEnd) {
      for (const it of Object.values(state.expenses)) {
        if (!isCounted(it) || it.autoIgnored || it.fixed) continue;
        const localDay = normalizeLocalDateKey(it);
        if (!localDay || localDay < mStart || localDay > effectiveEnd) continue;
        dailyTotals[localDay] = (dailyTotals[localDay] || 0) + amountInIlsApprox(it);
      }
    }

    let daysWithinBudget = 0;
    for (let i = 0; i < elapsedDays; i++) {
      const k = addDaysKey(mStart, i);
      const daySpent = Math.round((dailyTotals[k] || 0) * 100) / 100;
      if (daySpent <= dailyBudgetCap) {
        daysWithinBudget += 1;
      }
    }

    return {
      level,
      ratio,
      dayNum,
      dim,
      elapsedDays,
      dailyBudgetCap,
      daysWithinBudget,
      todaySpent: effectiveEnd ? Math.round((dailyTotals[effectiveEnd] || 0) * 100) / 100 : 0,
      varSpent: sp.total,
      allowedByNow,
      remaining: BUDGET.variable - sp.total
    };
  }

  function paceChipHtml(p) {
    const icon = p.level === "red" ? "🔴" : p.level === "amber" ? "🟠" : "🟢";
    const label = p.level === "red" ? "חריגה בקצב" : p.level === "amber" ? "על הגבול" : "בקצב טוב";
    return `<span class="fin-pace fin-pace-${p.level}">${icon} ${label}</span>`;
  }

  function budgetWarnings(info) {
    const out = [];
    [["binyamin", "בנימין"], ["nana", "ננה"]].forEach(([k, name]) => {
      const p = info.spent.personal[k];
      const per = info.perPerson;
      const wp = info.pct[k];
      const dp = info.dayPct[k];
      if (wp >= 100) {
        out.push({ level: "danger", text: `🚨 ${name}: חרגת מהתקציב השבועי (${fmt0(p)} מתוך ${fmt0(per)})` });
      } else if (wp >= 80) {
        out.push({ level: "warn", text: `⚠️ ${name}: ניצלת ${wp}% מהתקציב השבועי – נשארו רק ${fmt0(per - p)} עד סוף השבוע` });
      }
      if (dp >= 50 && wp < 100) {
        out.push({ level: "warn", text: `⚠️ ${name}: היום הוצאת ${fmt0(info.day.personal[k])} – ${dp}% מהתקציב האישי לכל השבוע!` });
      }
    });
    return out;
  }

  function budgetWarnToast(saved) {
    if (!saved || saved.fixed || (saved.currency || "ILS") !== "ILS") return;
    const info = weekInfo(saved.date);
    const owners = saved.owner === "shared" ? ["binyamin", "nana"] : [saved.owner === "nana" ? "nana" : "binyamin"];
    owners.forEach((k) => {
      const wp = info.pct[k];
      const level = wp >= 100 ? 100 : wp >= 80 ? 80 : 0;
      if (!level) return;
      const key = `bnapp_budget_warned_${info.ws}_${k}_${level}`;
      try {
        if (localStorage.getItem(key)) return;
        localStorage.setItem(key, "1");
      } catch {}
      const name = k === "nana" ? "ננה" : "בנימין";
      notifyToast(level === 100 ? `🚨 ${name} חרגת מהתקציב השבועי!` : `⚠️ ${name}: ניצלת ${wp}% מהתקציב השבועי`);
    });
  }

  function budgetBlockHtml(dateKey) {
    const info = weekInfo(dateKey);
    const pace = monthPace(dateKey);
    const warns = budgetWarnings(info);
    const rows = [["binyamin", "בנימין"], ["nana", "ננה"]]
      .map(([k, name]) => {
        const pct = info.pct[k];
        const color = pct >= 100 ? "#ef4444" : pct >= 80 ? "#f59e0b" : "#22c55e";
        return `
          <div class="fin-budget-row">
            <div class="fin-budget-row-top"><span>${name}</span><span dir="ltr">${fmt0(info.spent.personal[k])} / ${fmt0(info.perPerson)} (${Math.min(pct, 999)}%)</span></div>
            <div class="fin-stat-bar light"><div class="fin-stat-bar-fill" style="width:${Math.min(100, pct)}%;background:${color};"></div></div>
          </div>`;
      }).join("");
    const warnHtml = warns.map((w) => `<div class="fin-warn fin-warn-${w.level}">${escapeHtml(w.text)}</div>`).join("");
    const monthWarn = pace.level === "red"
      ? `<div class="fin-warn fin-warn-danger">🚨 החודש הוצאתם ${fmt0(pace.varSpent)} מתוך ${fmt0(BUDGET.variable)} (הקצב המותר עד היום: ${fmt0(pace.allowedByNow)})</div>`
      : "";
    return `
      <div class="fin-budget-box">
        <div class="fin-budget-title">🎯 תקציב השבוע: <strong dir="ltr">${fmt0(info.spent.total)} / ${fmt0(info.allowance)}</strong> ${paceChipHtml(pace)}</div>
        ${rows}
        <div class="fin-budget-note">📅 ימים בעמידה בתקציב היומי (עד ${fmt0(pace.dailyBudgetCap)}): <strong>${pace.daysWithinBudget}/${pace.elapsedDays}</strong> • שכ"ד לא נספר</div>
        ${warnHtml}${monthWarn}
      </div>`;
  }

  function budgetLineHtml(refKey) {
    const p = monthPace(refKey);
    const pct = Math.max(0, Math.min(100, Math.round((p.varSpent / BUDGET.variable) * 100)));
    const color = p.level === "red" ? "#ef4444" : p.level === "amber" ? "#f59e0b" : "#22c55e";
    const mark = Math.max(0, Math.min(100, Math.round((p.allowedByNow / BUDGET.variable) * 100)));
    return `
      <div class="fin2-bud-top">${paceChipHtml(p)}<span class="fin2-bud-txt"><strong dir="ltr">${fmt0(p.varSpent)}</strong> / ${fmt0(BUDGET.variable)}</span></div>
      <div class="fin2-bud-bar"><i style="width:${pct}%;background:${color};"></i><b style="inset-inline-start:${mark}%"></b></div>
      <div class="fin2-bud-sub">
        <span class="fin2-bud-rem">נשארו <strong dir="ltr">${fmt0(Math.max(0, p.remaining))}</strong></span>
        <span class="fin2-bud-days">📅 ימים בעמידה בתקציב היומי (עד <span dir="ltr">${fmt0(p.dailyBudgetCap)}</span>): <strong dir="ltr">${p.daysWithinBudget}/${p.elapsedDays}</strong></span>
      </div>`;
  }

  // ---- נתונים לסיכום שבועי ----
  function categoryTotalsVariable(from, to) {
    const map = {};
    let total = 0;
    for (const it of Object.values(state.expenses)) {
      if (!isCounted(it) || it.fixed || (it.currency || "ILS") !== "ILS") continue;
      if (it.date < from || it.date > to) continue;
      const c = categoryOf(it);
      const amt = Number(it.amount) || 0;
      if (!map[c.key]) map[c.key] = { key: c.key, icon: c.icon, label: c.label, total: 0, count: 0 };
      map[c.key].total += amt;
      map[c.key].count += 1;
      total += amt;
    }
    return { list: Object.values(map).sort((a, b) => b.total - a.total), total };
  }

  function smallSpenders(from, to) {
    const groups = {};
    for (const it of Object.values(state.expenses)) {
      if (!isCounted(it) || it.fixed || (it.currency || "ILS") !== "ILS") continue;
      if (it.date < from || it.date > to) continue;
      const amt = Number(it.amount) || 0;
      if (amt > 80 || !it.purpose || it.purpose === UNKNOWN_MERCHANT) continue;
      const k = it.purpose.trim().toLowerCase();
      if (!groups[k]) groups[k] = { name: it.purpose.trim(), count: 0, total: 0 };
      groups[k].count += 1;
      groups[k].total += amt;
    }
    const span = Math.max(1, daysBetween(from, to) + 1);
    return Object.values(groups)
      .filter((g) => g.count >= 3)
      .map((g) => ({ ...g, monthly: (g.total / span) * 30 }))
      .sort((a, b) => b.total - a.total);
  }

  function weeklyMoney(ws, we) {
    const info = weekInfo(we);
    return {
      info,
      spent: sumVariable(ws, we),
      cats: categoryTotalsVariable(ws, we),
      small: smallSpenders(ws, we),
      pace: monthPace(we),
      next: nextWeekPlan(we),
      warns: budgetWarnings(info),
      pending: pendingItems().length
    };
  }

  // =========================================================
  // שאלות לסיכום היומי: הודעות לא ברורות + חנות לא ידועה
  // =========================================================
  function pendingItems() {
    return Object.values(state.expenses)
      .filter((it) => it && it.pending && !it.autoIgnored)
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }
  function unknownItems() {
    return Object.values(state.expenses)
      .filter((it) => it && !it.pending && it.needsReview)
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }

  let rvOpenState = false;
  let rvShowAll = false;

  function formatExactTimestampIsrael(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return "";
    try {
      return new Intl.DateTimeFormat("he-IL", {
        timeZone: "Asia/Jerusalem",
        weekday: "short",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
      }).format(new Date(n));
    } catch {
      return new Date(n).toLocaleString("he-IL");
    }
  }

  function formatFullHebrewDate(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || "לא צוין";
    const [y, m, d] = dateStr.split("-").map(Number);
    try {
      return new Intl.DateTimeFormat("he-IL", {
        weekday: "long",
        day: "2-digit",
        month: "2-digit",
        year: "numeric"
      }).format(new Date(y, m - 1, d));
    } catch {
      return `${d}/${m}/${y}`;
    }
  }

  function describeSourceOrigin(sourceApp) {
    const src = String(sourceApp || "").trim();
    if (!src || src === "ידני") return "✍️ הזנה ידנית";
    if (src === "קבוע") return "🔁 חיוב קבוע אוטומטי";
    if (src === "בדיקה") return "🧪 הודעת בדיקה";
    if (src === "התראה") return "🔔 התראת מערכת";
    return `📱 התראה מאפליקציה (${src})`;
  }

  function openQuestionDetailModal(id, dayKeyContext = null) {
    const exp = id ? state.expenses[id] : null;
    const modal = el("financeQuestionDetailModal");
    const body = el("finQDetailBody");
    const actions = el("finQDetailActions");
    if (!exp || !modal || !body || !actions) return;

    const cat = categoryOf(exp);
    const isAutoCat = !exp.category;
    const statusText = exp.pending
      ? "❓ ממתין לאישור האם מדובר בהוצאה"
      : exp.needsReview
        ? "🏷️ נדרש זיהוי / סיווג שם בית העסק"
        : "✅ עסקה מאושרת";
    const titleEl = el("finQDetailTitle");
    const statusEl = el("finQDetailStatus");
    if (titleEl) titleEl.textContent = `🧾 ${formatAmount(exp.amount, exp.currency)} • ${stripBidi(exp.purpose || UNKNOWN_MERCHANT)}`;
    if (statusEl) statusEl.textContent = statusText;

    const exactDate = formatFullHebrewDate(exp.date);
    const exactTime = exp.time || (exp.createdAt ? getIsraelDateParts(new Date(exp.createdAt)).time : "לא צוינה");
    const capturedAt = exp.createdAt ? formatExactTimestampIsrael(exp.createdAt) : "";
    const updatedAtStr = exp.updatedAt && exp.updatedAt !== exp.createdAt ? formatExactTimestampIsrael(exp.updatedAt) : "";
    const detailsText = stripBidi(exp.details || "").trim();
    const rawText = stripBidi(exp.rawText || "").trim();

    const rows = [
      ["💰 סכום ומטבע", `<strong dir="ltr">${escapeHtml(formatAmount(exp.amount, exp.currency))}</strong> (${escapeHtml(exp.currency || "ILS")})`],
      ["🏪 בית עסק / תיאור", escapeHtml(stripBidi(exp.purpose || UNKNOWN_MERCHANT))],
      ["📅 תאריך ושעה מדויקים", `${escapeHtml(exactDate)} • 🕒 <strong dir="ltr">${escapeHtml(exactTime)}</strong>`],
      ["👤 שייך למשתמש / משלם", `<span class="fin-badge fin-badge-owner">${escapeHtml(ownerLabel(exp.owner))}</span>`],
      ["📡 מקור הזיהוי", escapeHtml(describeSourceOrigin(exp.sourceApp))],
      ["🏷️ קטגוריה משוערת", `${cat.icon} ${escapeHtml(cat.label)} <small>(${isAutoCat ? "הערכה אוטומטית" : "נבחר ידנית"})</small>`]
    ];
    if (detailsText) rows.push(["💳 פירוט / כרטיס", escapeHtml(detailsText)]);
    if (capturedAt) rows.push(["⏱️ זמן קליטה מדויק", `<span dir="ltr">${escapeHtml(capturedAt)}</span>`]);
    if (updatedAtStr) rows.push(["🔄 עודכן לאחרונה", `<span dir="ltr">${escapeHtml(updatedAtStr)}</span>`]);
    if (exp.fixed) rows.push(["📌 סוג חיוב", "הוצאה קבועה (לא נספרת בתקציב המשתנה)"]);

    const extraMeta = [
      exp.id ? `מזהה: ${exp.id}` : "",
      exp.sig ? `תבנית: ${exp.sig}` : ""
    ].filter(Boolean).join(" • ");

    body.innerHTML = `
      <div class="fin-qdetail-grid">
        ${rows.map(([k, v]) => `
          <div class="fin-qdetail-row">
            <div class="fin-qdetail-k">${k}</div>
            <div class="fin-qdetail-v">${v}</div>
          </div>`).join("")}
      </div>
      ${rawText ? `
        <div class="fin-qdetail-raw-wrap">
          <div class="fin-qdetail-k">📝 טקסט המקור המלא שזוהה</div>
          <div class="fin-raw-box fin-qdetail-raw">${escapeHtml(rawText)}</div>
        </div>` : ""}
      ${extraMeta ? `<div class="fin-qdetail-meta">${escapeHtml(extraMeta)}</div>` : ""}
    `;

    const initMerchant = exp.purpose && exp.purpose !== UNKNOWN_MERCHANT ? stripBidi(exp.purpose) : "";
    actions.innerHTML = `
      <div class="fin-qdetail-input-row">
        <input id="finQDetailMerchantInput" class="fin-review-input" type="text" list="finMerchantList" placeholder="שם בית העסק / תיאור..." value="${escapeHtml(initMerchant)}" />
      </div>
      <div class="fin-qdetail-btns">
        ${exp.pending
          ? `<button type="button" id="btnFinQApprove" class="primary-pill small">✅ אשר כהוצאה</button>
             <button type="button" id="btnFinQReject" class="ghost-pill small fin-del-btn">🚫 לא הוצאה</button>`
          : `<button type="button" id="btnFinQSaveName" class="primary-pill small">💾 שמור סיווג</button>`}
        <button type="button" id="btnFinQOpenEdit" class="ghost-pill small">✏️ עריכה מלאה</button>
      </div>
    `;

    const refreshIfDailyOpen = () => {
      if (dayKeyContext && typeof window.renderDailySummaryModal === "function") {
        try { window.renderDailySummaryModal(dayKeyContext); } catch {}
      }
    };

    const closeQ = () => modal.classList.add("hidden");

    el("btnFinQApprove")?.addEventListener("click", async () => {
      const name = (el("finQDetailMerchantInput")?.value || "").trim();
      await saveExpense({
        ...exp,
        pending: false,
        purpose: name || exp.purpose || UNKNOWN_MERCHANT,
        needsReview: !name && (!exp.purpose || exp.purpose === UNKNOWN_MERCHANT)
      });
      await learnDecision("allow", exp.sig);
      closeQ();
      refreshIfDailyOpen();
      notifyToast("✅ נרשם כהוצאה – ואלמד מזה להבא");
    });

    el("btnFinQReject")?.addEventListener("click", async () => {
      await deleteExpense(id);
      await learnDecision("ignore", exp.sig);
      closeQ();
      refreshIfDailyOpen();
      notifyToast("🚫 נמחק – הודעות כאלה יתעלמו להבא");
    });

    el("btnFinQSaveName")?.addEventListener("click", async () => {
      const name = (el("finQDetailMerchantInput")?.value || "").trim();
      if (!name) { notifyToast("כתוב את שם בית העסק"); return; }
      await saveExpense({ ...exp, purpose: name, needsReview: false });
      closeQ();
      refreshIfDailyOpen();
      notifyToast("💾 שם בית העסק נשמר");
    });

    el("btnFinQOpenEdit")?.addEventListener("click", () => {
      closeQ();
      openEditModal(state.expenses[id] || exp);
    });

    modal.classList.remove("hidden");
  }

  function updateMerchantDatalist() {
    const dl = el("finMerchantList");
    if (!dl) return;
    const seen = new Set();
    const names = [];
    Object.values(state.expenses).forEach((it) => {
      const n = stripBidi(it && it.purpose).trim();
      if (!n || n === UNKNOWN_MERCHANT || (it && it.fixed) || n.length > 40) return;
      const k = n.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      names.push(n);
    });
    dl.innerHTML = names.slice(0, 80).map((n) => `<option value="${escapeHtml(n)}"></option>`).join("");
  }

  function reviewBoxHtml(limit = 3, opts = {}) {
    const pend = pendingItems();
    const unk = unknownItems();
    const total = pend.length + unk.length;
    if (!total) return "";
    const open = opts.open !== undefined ? opts.open : rvOpenState;
    const effLimit = rvShowAll ? total : limit;
    const rows = [];
    pend.slice(0, effLimit).forEach((it) => {
      const snippet = stripBidi(it.rawText).replace(/\s+/g, " ").slice(0, 70);
      rows.push(`
        <div class="fin-rv2-row fin-rv2-clickable" data-fin-rid="${escapeHtml(it.id)}" title="לחץ לצפייה בפרטים המלאים של העסקה">
          <span class="fin-rv2-amt" dir="ltr">${escapeHtml(formatAmount(it.amount, it.currency))}</span>
          <span class="fin-rv2-txt" title="${escapeHtml(snippet)}">${escapeHtml(snippet)}</span>
          <span class="fin-rv2-q">הוצאה? <span class="fin-rv2-info-ico" aria-hidden="true">ℹ️</span></span>
          <input class="fin-review-input fin-rv2-input" type="text" list="finMerchantList" placeholder="חנות" />
          <button type="button" class="fin-rv2-btn yes" data-fin-pending-yes="${escapeHtml(it.id)}" title="כן, הוצאה">✓</button>
          <button type="button" class="fin-rv2-btn no" data-fin-pending-no="${escapeHtml(it.id)}" title="פרסומת / לא הוצאה">✕</button>
        </div>`);
    });
    unk.slice(0, Math.max(0, effLimit - pend.length)).forEach((it) => {
      const det = stripBidi(it.details || it.sourceApp || "");
      rows.push(`
        <div class="fin-rv2-row fin-rv2-clickable" data-fin-rid="${escapeHtml(it.id)}" title="לחץ לצפייה בפרטים המלאים של העסקה">
          <span class="fin-rv2-amt" dir="ltr">${escapeHtml(formatAmount(it.amount, it.currency))}</span>
          <span class="fin-rv2-txt" title="${escapeHtml(det)}">${escapeHtml(det)}</span>
          <span class="fin-rv2-q">איפה? <span class="fin-rv2-info-ico" aria-hidden="true">ℹ️</span></span>
          <input class="fin-review-input fin-rv2-input" type="text" list="finMerchantList" placeholder="שם החנות" />
          <button type="button" class="fin-rv2-btn yes" data-fin-name-save="${escapeHtml(it.id)}" title="שמור">✓</button>
        </div>`);
    });
    const more = total > effLimit
      ? `<button type="button" class="fin-review-more fin-review-more-btn" data-fin-rv-expand="1">ועוד ${total - effLimit} ממתינות… (לחץ להצגת כולן)</button>`
      : "";
    return `<details class="fin-rv2"${open ? " open" : ""}><summary>❓ ${total} ${total === 1 ? "קנייה דורשת" : "קניות דורשות"} תשובה <small class="fin-rv2-hint">(לחץ על שורה לפרטים מלאים)</small></summary>${rows.join("")}${more}</details>`;
  }

  async function handleReviewClick(e) {
    const t = e.target;
    if (!t || !t.closest) return false;
    const yes = t.closest("[data-fin-pending-yes]");
    const no = t.closest("[data-fin-pending-no]");
    const save = t.closest("[data-fin-name-save]");
    if (!yes && !no && !save) return false;

    const btn = yes || no || save;
    const id = btn.dataset.finPendingYes || btn.dataset.finPendingNo || btn.dataset.finNameSave;
    const exp = state.expenses[id];
    const row = btn.closest(".fin-rv2-row") || btn.closest(".fin-review-row");
    const dayHost = btn.closest("[data-fin-day]");
    const name = (row?.querySelector(".fin-review-input")?.value || "").trim();
    if (!exp) return true;

    try {
      if (yes) {
        await saveExpense({ ...exp, pending: false, purpose: name || exp.purpose || UNKNOWN_MERCHANT, needsReview: !name && (!exp.purpose || exp.purpose === UNKNOWN_MERCHANT) });
        await learnDecision("allow", exp.sig);
        notifyToast("✅ נרשם כהוצאה – ואלמד מזה להבא");
      } else if (no) {
        await deleteExpense(id);
        await learnDecision("ignore", exp.sig);
        notifyToast("🚫 נמחק – הודעות כאלה יתעלמו להבא");
      } else if (save) {
        if (!name) { notifyToast("כתוב את שם החנות"); return true; }
        await saveExpense({ ...exp, purpose: name, needsReview: false });
        notifyToast("💾 נשמר");
      }
    } catch (err) {
      console.warn("review action failed:", err);
    }

    const dk = dayHost?.dataset.finDay;
    if (dk && typeof window.renderDailySummaryModal === "function") {
      try { window.renderDailySummaryModal(dk); } catch {}
    }
    return true;
  }

  // =========================================================
  // שכר דירה קבוע: רשומה אוטומטית ב-10 לחודש (לא נספרת בתקציב המשתנה)
  // =========================================================
  const RENT_SKIP_KEY = "bnapp_rent_skipped";
  function getRentSkipped() {
    try { return new Set(JSON.parse(localStorage.getItem(RENT_SKIP_KEY) || "[]")); } catch { return new Set(); }
  }
  function addRentSkipped(id) {
    try {
      const s = getRentSkipped();
      s.add(id);
      localStorage.setItem(RENT_SKIP_KEY, JSON.stringify(Array.from(s)));
    } catch {}
  }

  function ensureRentRecord() {
    try {
      const today = getIsraelDateParts().date;
      if (Number(today.slice(8, 10)) < BUDGET.rentDay) return;
      const mk = today.slice(0, 7);
      const id = `rent_${mk}`;
      if (state.expenses[id] || getRentSkipped().has(id)) return;
      saveExpense({
        id,
        amount: BUDGET.rent,
        date: `${mk}-${String(BUDGET.rentDay).padStart(2, "0")}`,
        time: "09:00",
        purpose: "שכר דירה (צ'ק)",
        category: "home",
        details: "חיוב קבוע חודשי",
        sourceApp: "קבוע",
        owner: "shared",
        fixed: true
      });
    } catch (e) {
      console.warn("ensureRentRecord failed:", e);
    }
  }

  // =========================================================
  // תיקון רטרואקטיבי של חיובים ישנים: שם חנות / פרסומות שנקלטו בטעות
  // =========================================================
  function retroFixExpenses() {
    try {
      const updates = {};
      let changed = false;
      for (const [id, it] of Object.entries(state.expenses)) {
        if (!it || it.fixed || (it.retroV || 0) >= 3 || !it.rawText) continue;
        if (/^(ידני|קבוע|בדיקה)$/.test(String(it.sourceApp || ""))) continue;
        const raw = stripBidi(it.rawText);
        const nl = raw.indexOf("\n");
        const title = nl >= 0 ? raw.slice(0, nl) : "";
        const text = nl >= 0 ? raw.slice(nl + 1) : raw;

        let rec = null;
        const parsed = parsePaymentNotification({ title, text, app: it.sourceApp, owner: it.owner, receivedAt: it.createdAt });
        if (parsed && parsed.ignored && !/נלמד/.test(parsed.reason || "")) {
          // נקלט בעבר אבל היום ברור שזו לא הוצאה (פרסומת/סיכום/העברה פנימית) – מוסתר ונשאל במקום למחוק
          rec = { ...it, pending: true, autoIgnored: true, needsReview: false, retroV: 3, updatedAt: Date.now() };
        } else {
          const p = stripBidi(it.purpose || "");
          const bad = !p || /^קנייה( \(|$)/.test(p) || p === "קנייה אוטומטית" || isCardLike(p) || isGenericTitle(p) || p !== (it.purpose || "") || /הושלמה|^\d{1,2}\/\d{1,2}/.test(p);
          if (bad) {
            const md = extractMerchantDetails(title, text, it.sourceApp);
            const oldDetail = (isCardLike(p) || isGenericTitle(p)) ? p : "";
            const details = [md.details, oldDetail && !md.details.includes(oldDetail) ? oldDetail : ""].filter(Boolean).join(" • ");
            rec = {
              ...it,
              purpose: md.purpose,
              details: details || stripBidi(it.details || ""),
              needsReview: md.purpose === UNKNOWN_MERCHANT,
              retroV: 3,
              updatedAt: Date.now()
            };
          } else if (stripBidi(it.details || "") !== (it.details || "")) {
            rec = { ...it, details: stripBidi(it.details), retroV: 3, updatedAt: Date.now() };
          } else {
            rec = { ...it, retroV: 3 };
          }
        }
        state.expenses[id] = rec;
        updates[`expenses/${id}`] = rec;
        changed = true;
      }
      if (changed) {
        saveLocal();
        const db = getDb();
        if (db) db.ref().update(updates).catch((e) => console.warn("retro sync failed", e));
        renderAll();
      }
      dedupAutoExpenses();
    } catch (e) {
      console.warn("retroFixExpenses failed:", e);
    }
  }

  function dailyCardHtml(dateKey) {
    let core = "";
    try { core = dailyCardCore(dateKey); } catch (e) { console.warn(e); }
    let budget = "";
    try { budget = budgetBlockHtml(dateKey); } catch (e) { console.warn(e); }
    let review = "";
    try { review = reviewBoxHtml(5, { open: true }); } catch (e) { console.warn(e); }
    return `<div data-fin-day="${escapeHtml(dateKey)}">${core}${budget}${review}</div>`;
  }

  // -------------------------
  // Firebase Listeners (Expenses + Auto Inbox)
  // -------------------------
  function attachFirebaseListeners() {
    if (state.listenersAttached) return;
    const db = getDb();
    if (!db) return;

    state.listenersAttached = true;

    try {
      db.ref("financeLearn").on("value", (snap) => mergeRemoteLearn(snap.val()), (err) => console.warn("learn listener error:", err));
    } catch (e) {
      console.warn("learn subscribe error:", e);
    }

    // 1) Listen to expenses/
    try {
      db.ref("expenses").on(
        "value",
        (snap) => {
          const val = snap.val();
          if (val && typeof val === "object") {
            mergeExpenseMap(val);
          }
          if (!state.firstRemoteDone) {
            state.firstRemoteDone = true;
            setTimeout(() => { retroFixExpenses(); ensureRentRecord(); }, 800);
          }
        },
        (err) => console.warn("Finance expenses listener error:", err)
      );
    } catch (e) {
      console.warn("Finance expenses subscribe error:", e);
    }

    // 2) Listen to expensesInbox/ for automatic incoming notifications from MacroDroid / Routines
    try {
      db.ref("expensesInbox").on(
        "value",
        async (snap) => {
          const inbox = snap.val();
          if (!inbox || typeof inbox !== "object") return;

          for (const [pushKey, payload] of Object.entries(inbox)) {
            if (state.processingInboxKeys.has(pushKey)) continue;
            state.processingInboxKeys.add(pushKey);
            try {
              await ingestNotification(payload, { silent: false });
              await db.ref(`expensesInbox/${pushKey}`).remove();
            } catch (err) {
              console.warn("Failed processing inbox item:", pushKey, err);
            } finally {
              state.processingInboxKeys.delete(pushKey);
            }
          }
        },
        (err) => console.warn("Finance inbox listener error:", err)
      );
    } catch (e) {
      console.warn("Finance inbox subscribe error:", e);
    }
  }

  // -------------------------
  // URL Deep-Link Support (?addExpense=1&amount=...&purpose=...)
  // -------------------------
  function checkUrlDeepLink() {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("addExpense") === "1") {
        const amount = Number(params.get("amount"));
        const purpose = params.get("purpose") || params.get("note") || "";
        const text = params.get("text") || "";
        const title = params.get("title") || "";
        const app = params.get("app") || "אוטומטי";

        if (Number.isFinite(amount) && amount > 0) {
          saveExpense({
            amount,
            purpose: purpose || "קנייה אוטומטית",
            sourceApp: app,
            rawText: text
          }).then((saved) => {
            notifyToast(`💰 נקלטה קנייה: ${formatAmount(saved.amount, saved.currency)} • ${saved.purpose}`);
          });
        } else if (text || title) {
          ingestNotification({ title, text, app });
        }

        // Clean query params from URL without reloading
        const cleanUrl = window.location.pathname + window.location.hash;
        window.history.replaceState({}, document.title, cleanUrl);
      }
    } catch (e) {
      console.warn("Finance deep-link check failed:", e);
    }
  }

  // -------------------------
  // Filtering & Aggregation
  // -------------------------
  function ownerMatches(item) {
    const f = state.ownerFilter;
    if (!f || f === "all") return true;
    if (f === "mine") {
      const u = getActiveUser();
      return u === "shared" ? true : item.owner === u;
    }
    return (item.owner || "binyamin") === f;
  }

  function getFilteredExpensesForMonth(year, monthIdx) {
    const prefix = `${year}-${String(monthIdx + 1).padStart(2, "0")}-`;
    const q = state.searchQuery.trim().toLowerCase();

    return Object.values(state.expenses)
      .filter((item) => {
        if (!item || !item.date || item.pending || !item.date.startsWith(prefix)) return false;
        if (!ownerMatches(item)) return false;
        if (state.catFilter && categoryOf(item).key !== state.catFilter) return false;
        if (q) {
          const hay = `${item.purpose || ""} ${item.details || ""} ${item.sourceApp || ""} ${item.rawText || ""} ${item.amount || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const dateCmp = String(b.date || "").localeCompare(String(a.date || ""));
        if (dateCmp !== 0) return dateCmp;
        const timeCmp = String(b.time || "").localeCompare(String(a.time || ""));
        if (timeCmp !== 0) return timeCmp;
        return Number(b.createdAt || 0) - Number(a.createdAt || 0);
      });
  }

  function getExpensesForDate(dateKey) {
    return Object.values(state.expenses)
      .filter((item) => item && !item.pending && item.date === dateKey && ownerMatches(item))
      .sort((a, b) => String(b.time || "").localeCompare(String(a.time || "")));
  }

  // -------------------------
  // Rendering – דף כספים (מסך אחד, גלילה רק ברשימה)
  // -------------------------
  function dayHeaderText(dateStr) {
    return `${formatDisplayDate(dateStr)} • ${fmtDM(dateStr)}`;
  }

  function renderFinanceScreen() {
    const listEl = el("financeList");
    if (!listEl) return;
    const y = state.viewYear;
    const m = state.viewMonth;

    const monthLbl = el("financeMonthLabel");
    if (monthLbl) monthLbl.textContent = formatHebrewMonthLabel(y, m);

    const prefix = `${y}-${String(m + 1).padStart(2, "0")}-`;

    // סכומי החודש לפי משתמש ולפי נושא (לא מושפעים מהסינון – משמשים ככפתורי הסינון עצמם)
    const monthAll = Object.values(state.expenses).filter((it) => it && it.date && !it.pending && it.date.startsWith(prefix));
    const ownerTotals = { binyamin: 0, nana: 0, shared: 0 };
    const catTotals = {};
    let allTotal = 0;
    monthAll.forEach((it) => {
      if ((it.currency || "ILS") !== "ILS") return;
      const amt = Number(it.amount) || 0;
      const ow = ownerTotals[it.owner] !== undefined ? it.owner : "binyamin";
      ownerTotals[ow] += amt;
      allTotal += amt;
      const c = categoryOf(it);
      catTotals[c.key] = (catTotals[c.key] || 0) + amt;
    });

    const curOwner = state.ownerFilter === "mine" ? getActiveUser() : (state.ownerFilter || "all");
    const pillsEl = el("financeOwnerFilter");
    if (pillsEl) {
      const defs = [
        ["all", "הכל", allTotal],
        ["binyamin", "בנימין", ownerTotals.binyamin],
        ["nana", "ננה", ownerTotals.nana],
        ["shared", "משותף", ownerTotals.shared]
      ];
      pillsEl.innerHTML = defs
        .map(([k, label, val]) => `<button type="button" data-fin-owner="${k}" class="fin2-pill${k === curOwner ? " active" : ""}"><span>${label}</span><strong dir="ltr">${escapeHtml(fmt0(val))}</strong></button>`)
        .join("");
    }

    const chipsEl = el("financeCatChips");
    if (chipsEl) {
      const present = CATS.filter((c) => catTotals[c.key] > 0);
      if (state.catFilter && !present.some((c) => c.key === state.catFilter)) state.catFilter = "";
      chipsEl.innerHTML = present.length
        ? `<button type="button" data-fin-cat="" class="fin2-chip${!state.catFilter ? " active" : ""}">הכל</button>` +
          present.map((c) => `<button type="button" data-fin-cat="${c.key}" class="fin2-chip${state.catFilter === c.key ? " active" : ""}">${c.icon} ${escapeHtml(c.label)}</button>`).join("")
        : "";
      chipsEl.classList.toggle("hidden", !present.length);
    }

    const items = getFilteredExpensesForMonth(y, m);

    let ilsTotal = 0;
    const otherTotals = {};
    const dayTotals = {};
    items.forEach((it) => {
      const amt = Number(it.amount || 0);
      const cur = it.currency || "ILS";
      if (cur === "ILS") {
        ilsTotal += amt;
        dayTotals[it.date] = (dayTotals[it.date] || 0) + amt;
      } else {
        otherTotals[cur] = (otherTotals[cur] || 0) + amt;
      }
    });

    const totalEl = el("financeMonthTotal");
    if (totalEl) {
      let totalStr = formatAmount(ilsTotal, "ILS");
      const extras = Object.entries(otherTotals).map(([c, v]) => formatAmount(v, c));
      if (extras.length) totalStr = ilsTotal > 0 ? `${totalStr} + ${extras.join(" + ")}` : extras.join(" + ");
      totalEl.textContent = totalStr;
    }
    const countEl = el("financeMonthCount");
    if (countEl) {
      const who = curOwner === "all" ? "" : ` • ${ownerLabel(curOwner)}`;
      const cat = state.catFilter && CAT_BY_KEY[state.catFilter] ? ` • ${CAT_BY_KEY[state.catFilter].label}` : "";
      countEl.textContent = (items.length === 0 ? "אין קניות" : items.length === 1 ? "קנייה אחת" : `${items.length} קניות`) + who + cat;
    }

    const budgetEl = el("financeBudgetLine");
    if (budgetEl) {
      const nowP = getIsraelDateParts();
      const isCurrent = y === nowP.year && m === nowP.month;
      const ref = isCurrent ? nowP.date : monthEndOf(`${y}-${String(m + 1).padStart(2, "0")}-01`);
      try { budgetEl.innerHTML = budgetLineHtml(ref); } catch (e) { budgetEl.innerHTML = ""; }
    }

    const pendEl = el("financePendingBox");
    if (pendEl) {
      try { pendEl.innerHTML = reviewBoxHtml(5); } catch (e) { pendEl.innerHTML = ""; }
    }
    try { updateMerchantDatalist(); } catch {}

    if (!items.length) {
      listEl.innerHTML = `
        <div class="finance-empty">
          <div class="finance-empty-ico">💳</div>
          <div class="finance-empty-title">אין קניות להצגה</div>
          <div class="finance-empty-sub">רכישות נקלטות לבד מההתראות. אפשר גם להוסיף ידנית עם ＋.</div>
        </div>`;
      return;
    }

    let html = "";
    let curDate = "";
    items.forEach((it) => {
      if (it.date !== curDate) {
        curDate = it.date;
        html += `<div class="fin2-day"><span>${escapeHtml(dayHeaderText(curDate))}</span><strong dir="ltr">${escapeHtml(fmt0(dayTotals[curDate] || 0))}</strong></div>`;
      }
      const c = categoryOf(it);
      const name = stripBidi(it.purpose).trim() || UNKNOWN_MERCHANT;
      const det = stripBidi(it.details).trim();
      html += `
        <div class="fin2-item" data-fin-id="${escapeHtml(it.id)}">
          <span class="fin2-cat" style="background:${c.color}26;border-color:${c.color}80;">${c.icon}</span>
          <div class="fin2-main">
            <div class="fin2-name${name === UNKNOWN_MERCHANT ? " unknown" : ""}">${escapeHtml(name)}</div>
            <div class="fin2-sub">${escapeHtml(ownerLabel(it.owner))}${it.time ? ` · 🕒 ${escapeHtml(it.time)}` : ""}${det ? ` · 💳 ${escapeHtml(det)}` : ""}</div>
          </div>
          <div class="fin2-amt" dir="ltr">${escapeHtml(formatAmount(it.amount, it.currency))}</div>
        </div>`;
    });
    listEl.innerHTML = html;
  }

  function renderDaySummary(dateKey) {
    const strip = el("dayFinanceStrip");
    if (!strip) return;
    if (!dateKey) {
      strip.classList.add("hidden");
      return;
    }

    const dayItems = getExpensesForDate(dateKey);
    if (!dayItems.length) {
      strip.classList.add("hidden");
      strip.innerHTML = "";
      return;
    }

    const totalIls = dayItems
      .filter((x) => (x.currency || "ILS") === "ILS")
      .reduce((acc, x) => acc + Number(x.amount || 0), 0);

    const previewNames = dayItems
      .slice(0, 2)
      .map((x) => x.purpose)
      .join(", ");
    const more = dayItems.length > 2 ? ` (+${dayItems.length - 2})` : "";

    strip.classList.remove("hidden");
    strip.innerHTML = `
      <div class="day-fin-left">
        <span class="day-fin-ico">💰</span>
        <div class="day-fin-info">
          <div class="day-fin-title">קניות ביום זה (${dayItems.length})</div>
          <div class="day-fin-sub">${escapeHtml(previewNames)}${escapeHtml(more)}</div>
        </div>
      </div>
      <div class="day-fin-total">${escapeHtml(formatAmount(totalIls, "ILS"))}</div>
    `;

    strip.onclick = () => {
      const [y, m] = dateKey.split("-").map(Number);
      state.viewYear = y;
      state.viewMonth = m - 1;
      el("dayModal")?.classList.add("hidden");
      if (typeof window.switchScreen === "function") {
        window.switchScreen("financeSection");
      } else {
        document.querySelector('[data-target="financeSection"]')?.click();
      }
      renderFinanceScreen();
    };
  }

  function renderAll() {
    renderFinanceScreen();
    try { window.BNStatsTopics?.refreshMoney?.(); } catch {}
    try {
      if (!el("financeDetailSheet")?.classList.contains("hidden")) renderDetail();
    } catch {}
    try {
      if (window.state?.ui?.openDayKey) {
        renderDaySummary(window.state.ui.openDayKey);
      }
    } catch {}
  }

  // -------------------------
  // Modals: Edit Expense & Auto-Setup Guide
  // -------------------------
  function openEditModal(existing = null) {
    const modal = el("financeEditModal");
    if (!modal) return;

    state.editingId = existing ? existing.id : null;
    const parts = getIsraelDateParts();

    el("finEditTitle").textContent = existing ? "עריכת קנייה" : "הוספת קנייה";
    el("finAmountInput").value = existing ? existing.amount : "";
    el("finPurposeInput").value = existing ? existing.purpose : "";
    const catSel = el("finCategoryInput");
    if (catSel) {
      if (!catSel.options.length) {
        catSel.innerHTML =
          `<option value="">🤖 אוטומטי (לפי בית העסק)</option>` +
          CATS.map((c) => `<option value="${c.key}">${c.icon} ${c.label}</option>`).join("");
      }
      catSel.value = existing && existing.category && CAT_BY_KEY[existing.category] ? existing.category : "";
    }
    el("finDateInput").value = existing ? existing.date : parts.date;
    el("finTimeInput").value = existing ? (existing.time || parts.time) : parts.time;
    el("finOwnerInput").value = existing ? (existing.owner || getActiveUser()) : getActiveUser();

    const rawWrap = el("finRawTextWrap");
    const rawBox = el("finRawTextBox");
    if (rawWrap && rawBox) {
      if (existing && existing.rawText) {
        rawBox.textContent = existing.rawText;
        rawWrap.classList.remove("hidden");
      } else {
        rawWrap.classList.add("hidden");
      }
    }

    const delBtn = el("btnFinDelete");
    if (delBtn) delBtn.classList.toggle("hidden", !existing);

    modal.classList.remove("hidden");
    setTimeout(() => {
      if (!existing) el("finAmountInput")?.focus();
    }, 60);
  }

  function closeEditModal() {
    el("financeEditModal")?.classList.add("hidden");
    state.editingId = null;
  }

  function openAutoSetupModal() {
    const modal = el("financeAutoSetupModal");
    if (!modal) return;

    const urlInput = el("finWebhookUrl");
    const jsonBox = el("finMacroJson");
    const activeOwner = getActiveUser();

    if (urlInput) urlInput.value = INBOX_WEBHOOK_URL;
    if (jsonBox) {
      jsonBox.value = JSON.stringify(
        {
          title: "[not_title]",
          text: "[not_text]",
          app: "[not_app_name]",
          owner: activeOwner
        },
        null,
        2
      );
    }

    const ignoredBox = el("finIgnoredLog");
    if (ignoredBox) {
      const log = getIgnoredLog();
      ignoredBox.innerHTML = log.length
        ? log.map((r) => `<div class="fin-ign-row"><div class="fin-ign-top"><strong>${escapeHtml(r.app || "?")}</strong> · ${escapeHtml(new Date(r.t).toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }))} · <em>${escapeHtml(r.reason)}</em></div><div class="fin-ign-txt">${escapeHtml(r.title)} — ${escapeHtml(r.text)}</div></div>`).join("")
        : `<div class="fin-ign-txt">עדיין לא נדחו הודעות 👍</div>`;
    }

    const testResult = el("finTestResult");
    if (testResult) {
      testResult.classList.add("hidden");
      testResult.textContent = "";
    }

    modal.classList.remove("hidden");
  }

  function closeAutoSetupModal() {
    el("financeAutoSetupModal")?.classList.add("hidden");
  }

  async function copyToClipboard(text, label) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      notifyToast(`✅ ${label} הועתק`);
    } catch {
      notifyToast("⚠️ לא ניתן להעתיק אוטומטית — סמן והעתק ידנית");
    }
  }

  // -------------------------
  // Excel export (.xlsx אמיתי, בלי ספריות חיצוניות): סיכום חודשי + לפי נושא + פירוט עסקאות
  // -------------------------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function zipStore(files) {
    const enc = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    const u16 = (v) => [v & 255, (v >>> 8) & 255];
    const u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    files.forEach((f) => {
      const name = enc.encode(f.name);
      const data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
      const crc = crc32(data);
      const header = new Uint8Array([
        0x50, 0x4b, 0x03, 0x04, ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21),
        ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)
      ]);
      chunks.push(header, name, data);
      central.push({ name, crc, size: data.length, offset });
      offset += header.length + name.length + data.length;
    });
    const cdStart = offset;
    central.forEach((c) => {
      const rec = new Uint8Array([
        0x50, 0x4b, 0x01, 0x02, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21),
        ...u32(c.crc), ...u32(c.size), ...u32(c.size), ...u16(c.name.length), ...u16(0), ...u16(0),
        ...u16(0), ...u16(0), ...u32(0), ...u32(c.offset)
      ]);
      chunks.push(rec, c.name);
      offset += rec.length + c.name.length;
    });
    const cdSize = offset - cdStart;
    chunks.push(new Uint8Array([
      0x50, 0x4b, 0x05, 0x06, ...u16(0), ...u16(0), ...u16(central.length), ...u16(central.length),
      ...u32(cdSize), ...u32(cdStart), ...u16(0)
    ]));
    return new Blob(chunks, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }

  function xmlEsc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
  }

  function colName(i) {
    let s = "";
    let n = i + 1;
    while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }

  // cell: string | number | {v, s (style), f (formula)}
  function sheetXml(rows, widths) {
    const cols = widths && widths.length
      ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`
      : "";
    const body = rows.map((row, r) => {
      const cells = row.map((cell, c) => {
        const ref = `${colName(c)}${r + 1}`;
        const obj = cell && typeof cell === "object" ? cell : { v: cell };
        const style = obj.s ? ` s="${obj.s}"` : "";
        if (obj.f) return `<c r="${ref}"${style}><f>${xmlEsc(obj.f)}</f><v>${Number(obj.v) || 0}</v></c>`;
        if (typeof obj.v === "number" && Number.isFinite(obj.v)) return `<c r="${ref}"${style}><v>${obj.v}</v></c>`;
        if (obj.v === "" || obj.v == null) return `<c r="${ref}"${style}/>`;
        return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(obj.v)}</t></is></c>`;
      }).join("");
      return `<row r="${r + 1}">${cells}</row>`;
    }).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<sheetViews><sheetView rightToLeft="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
      `<sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${body}</sheetData></worksheet>`;
  }

  function buildExcelBlob() {
    const H = 1;   // כותרת מודגשת
    const N = 2;   // מספר 0.00
    const NB = 3;  // מספר מודגש 0.00
    const B = 4;   // טקסט מודגש

    const all = Object.values(state.expenses).filter((it) => it && it.date && !it.pending)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.time || "").localeCompare(String(a.time || "")));

    // --- גיליון 1: סיכום חודשי ---
    const catHeaders = CATS.map((c) => `${c.icon} ${c.label}`);
    const months = {};
    all.forEach((it) => {
      if ((it.currency || "ILS") !== "ILS") return;
      const m = String(it.date).slice(0, 7);
      if (!months[m]) months[m] = { total: 0, count: 0, own: { binyamin: 0, nana: 0, shared: 0 }, cats: {} };
      const amt = Number(it.amount) || 0;
      const ow = months[m].own[it.owner] !== undefined ? it.owner : "binyamin";
      months[m].total += amt;
      months[m].count += 1;
      months[m].own[ow] += amt;
      const ck = categoryOf(it).key;
      months[m].cats[ck] = (months[m].cats[ck] || 0) + amt;
    });
    const monthKeys = Object.keys(months).sort().reverse();
    const sum1 = [[
      { v: "חודש", s: H }, { v: "סה״כ ₪", s: H }, { v: "בנימין", s: H }, { v: "ננה", s: H }, { v: "משותף", s: H },
      ...catHeaders.map((h) => ({ v: h, s: H })), { v: "מס׳ קניות", s: H }
    ]];
    monthKeys.forEach((m) => {
      const d = months[m];
      sum1.push([
        m, { v: Math.round(d.total * 100) / 100, s: N },
        { v: Math.round(d.own.binyamin * 100) / 100, s: N }, { v: Math.round(d.own.nana * 100) / 100, s: N }, { v: Math.round(d.own.shared * 100) / 100, s: N },
        ...CATS.map((c) => ({ v: Math.round((d.cats[c.key] || 0) * 100) / 100, s: N })), d.count
      ]);
    });
    if (monthKeys.length) {
      const last = monthKeys.length + 1;
      const totRow = [{ v: "סה״כ כללי", s: B }];
      const ncols = 4 + CATS.length + 1;
      for (let c = 1; c <= ncols; c++) {
        const col = colName(c);
        let val = 0;
        for (let r = 1; r < sum1.length; r++) {
          const cell = sum1[r][c];
          val += Number(cell && typeof cell === "object" ? cell.v : cell) || 0;
        }
        totRow.push({ v: Math.round(val * 100) / 100, s: c === ncols ? B : NB, f: `SUM(${col}2:${col}${last})` });
      }
      sum1.push(totRow);
    }
    const w1 = [14, 14, 12, 12, 12, ...CATS.map(() => 16), 11];

    // --- גיליון 2: לפי נושא (כל התקופה) ---
    const catTotals = {};
    let grand = 0;
    all.forEach((it) => {
      if ((it.currency || "ILS") !== "ILS") return;
      const c = categoryOf(it);
      if (!catTotals[c.key]) catTotals[c.key] = { c, total: 0, count: 0 };
      const amt = Number(it.amount) || 0;
      catTotals[c.key].total += amt;
      catTotals[c.key].count += 1;
      grand += amt;
    });
    const sum2 = [[{ v: "נושא", s: H }, { v: "סה״כ ₪", s: H }, { v: "מס׳ קניות", s: H }, { v: "אחוז מכלל ההוצאות", s: H }]];
    Object.values(catTotals).sort((a, b) => b.total - a.total).forEach(({ c, total, count }) => {
      sum2.push([`${c.icon} ${c.label}`, { v: Math.round(total * 100) / 100, s: N }, count, { v: grand ? Math.round((total / grand) * 1000) / 10 : 0, s: N }]);
    });

    // --- גיליון 3: פירוט כל העסקאות ---
    const det = [[
      { v: "תאריך", s: H }, { v: "שעה", s: H }, { v: "סכום", s: H }, { v: "מטבע", s: H },
      { v: "מטרה / בית עסק", s: H }, { v: "נושא", s: H }, { v: "משתמש", s: H }, { v: "מקור", s: H }, { v: "פירוט / כרטיס", s: H }
    ]];
    all.forEach((it) => {
      const c = categoryOf(it);
      det.push([it.date, it.time || "", { v: Number(it.amount) || 0, s: N }, it.currency || "ILS", it.purpose || "", `${c.icon} ${c.label}`, ownerLabel(it.owner), it.sourceApp || "", it.details || ""]);
    });
    if (all.length) {
      det.push([{ v: "סה״כ ₪ (שקלים בלבד)", s: B }, "", { v: Math.round(grand * 100) / 100, s: NB, f: `SUMIF(D2:D${all.length + 1},"ILS",C2:C${all.length + 1})` }]);
    }
    const w3 = [12, 8, 12, 8, 30, 20, 10, 18, 30];

    const sheets = [
      { name: "סיכום חודשי", xml: sheetXml(sum1, w1) },
      { name: "לפי נושא", xml: sheetXml(sum2, [24, 14, 12, 20]) },
      { name: "פירוט עסקאות", xml: sheetXml(det, w3) }
    ];

    const files = [
      { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
      { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
      { name: "xl/workbook.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>` },
      { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
      { name: "xl/styles.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFBAE6FD"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>` }
    ];
    sheets.forEach((s, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: s.xml }));
    return zipStore(files);
  }

  async function exportExcel() {
    try {
      if (!Object.keys(state.expenses).length) {
        notifyToast("אין עדיין הוצאות לייצוא");
        return;
      }
      const blob = buildExcelBlob();
      const fname = `BNAPP-כספים-${getIsraelDateParts().date}.xlsx`;

      try {
        const file = new File([blob], fname, { type: blob.type });
        if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
          await navigator.share({ files: [file], title: "BNAPP כספים" });
          return;
        }
      } catch (e) {
        if (e && e.name === "AbortError") return;
        console.warn("Excel share failed, falling back to download:", e);
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      notifyToast("📊 קובץ האקסל נוצר");
    } catch (e) {
      console.warn("Excel export failed:", e);
      notifyToast("⚠️ שגיאה ביצירת קובץ האקסל");
    }
  }

  // -------------------------
  // Event Binding
  // -------------------------
  function bindUI() {
    el("btnFinPrevMonth")?.addEventListener("click", () => {
      state.viewMonth -= 1;
      if (state.viewMonth < 0) {
        state.viewMonth = 11;
        state.viewYear -= 1;
      }
      renderFinanceScreen();
    });

    el("btnFinNextMonth")?.addEventListener("click", () => {
      state.viewMonth += 1;
      if (state.viewMonth > 11) {
        state.viewMonth = 0;
        state.viewYear += 1;
      }
      renderFinanceScreen();
    });

    el("financeOwnerFilter")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-fin-owner]");
      if (!btn) return;
      state.ownerFilter = btn.dataset.finOwner || "all";
      try { localStorage.setItem(LS_OWNER_FILTER_KEY, state.ownerFilter); } catch {}
      renderAll();
    });

    el("financeCatChips")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-fin-cat]");
      if (!btn) return;
      state.catFilter = btn.dataset.finCat || "";
      renderFinanceScreen();
    });

    el("financeList")?.addEventListener("click", (e) => {
      const row = e.target.closest(".fin2-item");
      if (!row) return;
      const id = row.dataset.finId;
      if (id && state.expenses[id]) openEditModal(state.expenses[id]);
    });

    el("btnFinSearchToggle")?.addEventListener("click", () => {
      const wrap = el("financeSearchWrap");
      if (!wrap) return;
      const willShow = wrap.classList.contains("hidden");
      wrap.classList.toggle("hidden", !willShow);
      if (willShow) el("financeSearchInput")?.focus();
      else { state.searchQuery = ""; const inp = el("financeSearchInput"); if (inp) inp.value = ""; renderFinanceScreen(); }
    });

    // זוכר אם תיבת השאלות פתוחה (לא בסיכום היומי)
    document.addEventListener("toggle", (e) => {
      const t = e.target;
      if (t && t.classList && t.classList.contains("fin-rv2") && !t.closest("[data-fin-day]")) rvOpenState = t.open;
    }, true);

    el("financeSearchInput")?.addEventListener("input", (e) => {
      state.searchQuery = e.target.value || "";
      renderFinanceScreen();
    });

    // Detail sheet (פירוט מלא / לפי נושא) + לחיצה על שאלה לפתיחת פרטי העסקה המלאים
    document.addEventListener("click", (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      if (t.closest("[data-close-fin-qdetail]")) {
        el("financeQuestionDetailModal")?.classList.add("hidden");
        return;
      }
      if (t.closest("[data-fin-rv-expand]")) {
        rvShowAll = true;
        rvOpenState = true;
        renderFinanceScreen();
        return;
      }
      if (t.closest("[data-fin-pending-yes],[data-fin-pending-no],[data-fin-name-save]")) {
        handleReviewClick(e);
        return;
      }
      if (t.closest("[data-fin-open-first-question]")) {
        const first = pendingItems()[0] || unknownItems()[0];
        if (first) openQuestionDetailModal(first.id);
        return;
      }
      const qRow = t.closest(".fin-rv2-row[data-fin-rid]");
      if (qRow && !t.closest("input, button, select, textarea")) {
        const rid = qRow.dataset.finRid;
        const dayHost = qRow.closest("[data-fin-day]");
        if (rid) openQuestionDetailModal(rid, dayHost?.dataset.finDay || null);
        return;
      }
      const opener = t.closest("[data-fin-open]");
      if (opener) {
        openDetail(opener.dataset.from, opener.dataset.to, opener.dataset.cat || "", opener.dataset.owner || "all");
        return;
      }
      if (t.closest("[data-close-fin-detail]")) {
        el("financeDetailSheet")?.classList.add("hidden");
        return;
      }
      const own = t.closest("[data-fin-det-owner]");
      if (own) {
        detail.owner = own.dataset.finDetOwner || "all";
        renderDetail();
      }
    });

    el("btnFinAddManual")?.addEventListener("click", () => openEditModal(null));
    el("btnFinExport")?.addEventListener("click", () => exportExcel());
    el("btnFinAutoSetup")?.addEventListener("click", () => openAutoSetupModal());

    // Edit modal handlers
    el("financeEditForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const amount = Number(el("finAmountInput").value);
        const purpose = el("finPurposeInput").value.trim();
        const date = el("finDateInput").value;
        const time = el("finTimeInput").value;
        const owner = el("finOwnerInput").value;

        if (!Number.isFinite(amount) || amount <= 0) {
          notifyToast("⚠️ יש להזין סכום גדול מ-0");
          return;
        }

        const existing = state.editingId ? state.expenses[state.editingId] : null;
        await saveExpense({
          id: state.editingId || undefined,
          amount,
          purpose: purpose || "קנייה כללית",
          category: el("finCategoryInput") ? el("finCategoryInput").value : undefined,
          needsReview: purpose && purpose !== UNKNOWN_MERCHANT ? false : undefined,
          date,
          time,
          owner,
          sourceApp: existing?.sourceApp || "ידני",
          currency: existing?.currency || "ILS"
        });
        closeEditModal();
        notifyToast(existing ? "✅ הקנייה עודכנה" : "✅ הקנייה נשמרה");
      } catch (err) {
        notifyToast("⚠️ שגיאה בשמירה: " + err.message);
      }
    });

    el("btnFinDelete")?.addEventListener("click", async () => {
      if (!state.editingId) return;
      const ok = typeof window.bnappConfirm === "function"
        ? await window.bnappConfirm("למחוק את הקנייה הזו מהרשימה?", { title: "מחיקת קנייה", confirmText: "כן, מחק", danger: true })
        : confirm("למחוק את הקנייה הזו?");
      if (!ok) return;
      await deleteExpense(state.editingId);
      closeEditModal();
      notifyToast("🗑️ הקנייה נמחקה");
    });

    document.querySelectorAll("[data-close-fin-edit]").forEach((b) => {
      b.addEventListener("click", closeEditModal);
    });

    // Auto setup modal handlers
    document.querySelectorAll("[data-close-fin-auto]").forEach((b) => {
      b.addEventListener("click", closeAutoSetupModal);
    });

    el("btnCopyFinUrl")?.addEventListener("click", () => {
      copyToClipboard(INBOX_WEBHOOK_URL, "כתובת ה-Webhook");
    });

    el("btnCopyFinJson")?.addEventListener("click", () => {
      const val = el("finMacroJson")?.value || "";
      copyToClipboard(val, "תבנית ה-JSON");
    });

    el("btnRunFinTest")?.addEventListener("click", async () => {
      const sampleText = (el("finTestInput")?.value || "").trim();
      const resBox = el("finTestResult");
      if (!sampleText) {
        notifyToast("הדבק טקסט של התראה לבדיקה");
        return;
      }
      const parsed = parsePaymentNotification({
        title: "",
        text: sampleText,
        app: "בדיקה"
      });
      if (!resBox) return;
      resBox.classList.remove("hidden");
      if (!parsed || parsed.ignored) {
        resBox.className = "fin-test-result fin-test-err";
        resBox.textContent = `❌ לא נקלט: ${parsed?.reason || "לא זוהה סכום"}`;
        return;
      }
      const exp = parsed.expense;
      resBox.className = "fin-test-result fin-test-ok";
      resBox.innerHTML = `
        <div>✅ <strong>פוענח בהצלחה!</strong></div>
        <div>סכום: <strong>${escapeHtml(formatAmount(exp.amount, exp.currency))}</strong> • מטרה: <strong>${escapeHtml(exp.purpose)}</strong> • תאריך: <strong>${escapeHtml(exp.date)}</strong></div>
        <button type="button" id="btnSaveTestExpense" class="primary-pill small" style="margin-top:6px;">שמור קנייה זו בכספים</button>
      `;
      el("btnSaveTestExpense")?.addEventListener("click", async () => {
        await ingestNotification({ title: "", text: sampleText, app: "בדיקה" });
        closeAutoSetupModal();
      });
    });
  }

  // -------------------------
  // Init
  // -------------------------
  function init() {
    const nowParts = getIsraelDateParts();
    state.viewYear = nowParts.year;
    state.viewMonth = nowParts.month;

    loadLocal();
    bindUI();
    renderFinanceScreen();
    retroFixExpenses();
    setTimeout(ensureRentRecord, 7000);
    checkUrlDeepLink();

    // Attach Firebase listeners once Firebase app is initialized by app.js
    attachFirebaseListeners();
    setTimeout(attachFirebaseListeners, 600);
    setTimeout(attachFirebaseListeners, 2000);
  }

  // Public API for app.js & AndroidBridge
  window.BNAPPFinance = {
    init,
    onScreenShown: () => {
      attachFirebaseListeners();
      renderFinanceScreen();
    },
    onUserChange: () => renderAll(),
    renderDaySummary,
    summarize,
    getIgnoredLog,
    stripBidi,
    weekInfo,
    monthPace,
    nextWeekPlan,
    weeklyMoney,
    budgetBlockHtml,
    reviewBoxHtml,
    pendingItems,
    unknownItems,
    BUDGET,
    fmt0,
    exportExcel,
    buildExcelBlob,
    categoryOf,
    openDetail,
    statsMoneyHtml,
    dailyCardHtml,
    ingestNotification,
    parsePaymentNotification,
    openEditModal,
    openQuestionDetailModal,
    openAutoSetupModal,
    getDailyBudgetCap,
    setDailyBudgetCap,
    sumDailyExpensesForBudget,
    // ממשק מלא עבור ג'יחרי (קריאה, חיפוש, הוספה, עדכון, מחיקה ומיזוג כפילויות)
    CATS,
    saveExpense,
    deleteExpense,
    dedupAutoExpenses,
    getExpense: (id) => (id && state.expenses[id] ? { ...state.expenses[id] } : null),
    listAll: ({ from, to, owner = "all", query = "", category = "", includePending = false } = {}) => {
      const q = String(query || "").trim().toLowerCase();
      const scope = resolveOwnerScope(owner);
      return Object.values(state.expenses)
        .filter((it) => {
          if (!it || !it.date) return false;
          if (!includePending && it.pending) return false;
          if (from && it.date < from) return false;
          if (to && it.date > to) return false;
          if (scope !== "all" && (it.owner || "binyamin") !== scope) return false;
          const cat = categoryOf(it);
          if (category && cat.key !== category && it.category !== category) return false;
          if (q) {
            const hay = `${it.purpose || ""} ${it.details || ""} ${cat.label || ""}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .sort((a, b) => String(b.date + (b.time || "")).localeCompare(String(a.date + (a.time || ""))));
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
