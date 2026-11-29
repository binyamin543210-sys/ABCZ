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

  const DEDUP_WINDOW_MS = 3 * 60 * 1000; // 3 minutes window to merge duplicate alerts (e.g. Wallet + Card app)

  const state = {
    expenses: {}, // { [id]: Expense }
    viewYear: new Date().getFullYear(),
    viewMonth: new Date().getMonth(), // 0-11
    ownerFilter: (() => {
      try { return localStorage.getItem(LS_OWNER_FILTER_KEY) || "all"; } catch { return "all"; }
    })(),
    searchQuery: "",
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

  function isGenericAppTitle(title) {
    if (!title) return true;
    const t = title.trim().toLowerCase();
    const generics = [
      "google wallet", "wallet", "google pay", "gpay",
      "max", "מקס", "cal", "כאל", "isracard", "ישראכרט", "amex", "אמריקן אקספרס",
      "bit", "ביט", "paybox", "פייבוקס",
      "בנק הפועלים", "לאומי", "בנק לאומי", "דיסקונט", "מזרחי", "מזרחי טפחות", "פפר", "one zero",
      "אישור עסקה", "עסקה חדשה", "עדכון עסקה", "הודעת חיוב", "בוצעה עסקה", "רכישה חדשה", "תשלום אושר"
    ];
    return generics.some((g) => t === g || t.startsWith(g + " ") || t.includes("אושרה עסקה"));
  }

  function extractPurpose(title, text, appName) {
    const cleanTitle = String(title || "").replace(/\u200f|\u200e/g, "").trim();
    const cleanText = String(text || "").replace(/\u200f|\u200e/g, "").trim();
    const combined = `${cleanTitle} ${cleanText}`.trim();

    // 1) Explicit Hebrew merchant patterns: "בבית העסק X", "ב-X", "אצל X", "עבור X", "ל-X"
    const explicitPatterns = [
      /(?:בבית\s*העסק|בית\s*עסק|בעסק|אצל)\s*[:\-]?\s*([^\n.,•|]+?)(?:\s+(?:בסך|על\s*סך|בכרטיס|בתאריך|בשעה|ב-|₪|\d+\s*ש)|$)/i,
      /(?:עבור|למטרת)\s*[:\-]?\s*([^\n.,•|]+?)(?:\s+(?:בסך|בכרטיס|₪)|$)/i,
      /(?:₪|ש"ח|ש״ח|שח|שקל(?:ים)?|ILS|NIS|\$|€)\s+(?:ב-|ב|אצל|ל-|ל)([^\n.,•|\d][^\n.,•|]{1,45}?)(?:\s+(?:בכרטיס|באמצעות|בתאריך|בשעה|•)|$)/i,
      /(?:at|to|from)\s+([A-Za-z0-9\u0590-\u05FF&' .-]{2,45}?)(?:\s+(?:with|using|on|•|\|)|$)/i
    ];

    for (const re of explicitPatterns) {
      const m = combined.match(re);
      if (m && m[1]) {
        const candidate = cleanMerchantName(m[1]);
        if (candidate && candidate.length >= 2 && !/^\d+$/.test(candidate)) {
          return candidate;
        }
      }
    }

    // 2) Google Wallet style: title is merchant name (e.g. "רמי לוי" or "Aroma") and text has amount
    if (cleanTitle && !isGenericAppTitle(cleanTitle) && !extractAmountAndCurrency(cleanTitle)) {
      const candidate = cleanMerchantName(cleanTitle);
      if (candidate.length >= 2) return candidate;
    }

    // 3) Bit / PayBox style: "העברת 50 ₪ לדני כהן"
    const transferMatch = combined.match(/(?:העברת|שילמת|שלחת)\s+[\d,.]+\s*(?:₪|ש"ח|ש״ח|שח)?\s*ל-?([^\n.,•|]{2,40})/i);
    if (transferMatch && transferMatch[1]) {
      const candidate = cleanMerchantName(transferMatch[1]);
      if (candidate.length >= 2) return `תשלום ל-${candidate}`;
    }

    // 4) Fallback: app name or generic label
    const appClean = cleanMerchantName(appName);
    return appClean ? `קנייה (${appClean})` : "קנייה אוטומטית";
  }

  function parsePaymentNotification(payload) {
    if (!payload || typeof payload !== "object") return null;

    const title = String(payload.title || "").trim();
    const text = String(payload.text || payload.body || payload.message || "").trim();
    const appName = String(payload.app || payload.sourceApp || payload.package || "התראה").trim();
    const fullText = `${title}\n${text}`.trim();

    if (!fullText) return null;

    // Filter out non-expense notifications (OTP, refunds, incoming money, declined)
    for (const re of IGNORE_PATTERNS) {
      if (re.test(fullText)) {
        return { ignored: true, reason: "התראה שאינה הוצאה (אימות/החזר/דחייה)" };
      }
    }

    // Must look like a payment or contain currency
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

    const purpose = extractPurpose(title, text, appName);
    const owner =
      payload.owner === "nana" || payload.owner === "shared" || payload.owner === "binyamin"
        ? payload.owner
        : getActiveUser();

    return {
      ignored: false,
      expense: {
        date: parts.date,
        time: parts.time,
        amount: money.amount,
        currency: money.currency,
        purpose,
        sourceApp: appName,
        rawText: fullText.slice(0, 350),
        owner,
        createdAt: validTs
      }
    };
  }

  // Deduplication: check if same amount & currency already recorded within 3 minutes
  function findRecentDuplicate(parsedExpense) {
    const targetTs = Number(parsedExpense.createdAt || Date.now());
    for (const item of Object.values(state.expenses)) {
      if (!item) continue;
      const sameAmount = Math.abs(Number(item.amount) - Number(parsedExpense.amount)) < 0.005;
      const sameCur = (item.currency || "ILS") === (parsedExpense.currency || "ILS");
      if (!sameAmount || !sameCur) continue;

      const itemTs = Number(item.createdAt || item.updatedAt || 0);
      if (Math.abs(targetTs - itemTs) <= DEDUP_WINDOW_MS) {
        return item;
      }
    }
    return null;
  }

  async function ingestNotification(payload, { silent = false } = {}) {
    try {
      const parsed = parsePaymentNotification(payload);
      if (!parsed || parsed.ignored) {
        return { saved: false, ignored: true, reason: parsed?.reason || "לא זוהתה עסקה" };
      }

      const exp = parsed.expense;
      const dup = findRecentDuplicate(exp);
      if (dup) {
        // If existing purpose was generic and new one is specific, upgrade it without duplicating
        const existingIsGeneric = /^קנייה/.test(dup.purpose || "");
        const newIsBetter = exp.purpose && !/^קנייה/.test(exp.purpose);
        if (existingIsGeneric && newIsBetter) {
          await saveExpense({ ...dup, purpose: exp.purpose });
        }
        return { saved: false, duplicate: true, expense: dup };
      }

      const saved = await saveExpense(exp);
      if (!silent) {
        notifyToast(`💰 נקלטה קנייה: ${formatAmount(saved.amount, saved.currency)} • ${saved.purpose}`);
      }
      return { saved: true, expense: saved };
    } catch (e) {
      console.warn("ingestNotification error:", e);
      return { saved: false, error: e.message };
    }
  }

  // -------------------------
  // Firebase Listeners (Expenses + Auto Inbox)
  // -------------------------
  function attachFirebaseListeners() {
    if (state.listenersAttached) return;
    const db = getDb();
    if (!db) return;

    state.listenersAttached = true;

    // 1) Listen to expenses/
    try {
      db.ref("expenses").on(
        "value",
        (snap) => {
          const val = snap.val();
          if (val && typeof val === "object") {
            mergeExpenseMap(val);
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
  function getFilteredExpensesForMonth(year, monthIdx) {
    const prefix = `${year}-${String(monthIdx + 1).padStart(2, "0")}-`;
    const activeUser = getActiveUser();
    const q = state.searchQuery.trim().toLowerCase();

    return Object.values(state.expenses)
      .filter((item) => {
        if (!item || !item.date || !item.date.startsWith(prefix)) return false;

        if (state.ownerFilter === "mine" && activeUser !== "shared") {
          if (item.owner !== activeUser) return false;
        } else if (state.ownerFilter === "shared") {
          if (item.owner !== "shared") return false;
        }

        if (q) {
          const hay = `${item.purpose || ""} ${item.sourceApp || ""} ${item.rawText || ""} ${item.amount || ""}`.toLowerCase();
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
    const activeUser = getActiveUser();
    return Object.values(state.expenses)
      .filter((item) => {
        if (!item || item.date !== dateKey) return false;
        if (state.ownerFilter === "mine" && activeUser !== "shared") {
          return item.owner === activeUser;
        }
        if (state.ownerFilter === "shared") {
          return item.owner === "shared";
        }
        return true;
      })
      .sort((a, b) => String(b.time || "").localeCompare(String(a.time || "")));
  }

  // -------------------------
  // Rendering (Zero-Scroll Layout)
  // -------------------------
  function renderFinanceScreen() {
    const monthLbl = el("financeMonthLabel");
    const totalEl = el("financeMonthTotal");
    const countEl = el("financeMonthCount");
    const listEl = el("financeList");
    if (!listEl) return;

    if (monthLbl) {
      monthLbl.textContent = formatHebrewMonthLabel(state.viewYear, state.viewMonth);
    }

    const items = getFilteredExpensesForMonth(state.viewYear, state.viewMonth);

    // Sum by currency (primary ILS)
    let ilsTotal = 0;
    const otherTotals = {};
    for (const it of items) {
      const amt = Number(it.amount || 0);
      const cur = it.currency || "ILS";
      if (cur === "ILS") ilsTotal += amt;
      else otherTotals[cur] = (otherTotals[cur] || 0) + amt;
    }

    if (totalEl) {
      let totalStr = formatAmount(ilsTotal, "ILS");
      const extras = Object.entries(otherTotals).map(([c, v]) => formatAmount(v, c));
      if (extras.length) {
        totalStr = ilsTotal > 0 ? `${totalStr} + ${extras.join(" + ")}` : extras.join(" + ");
      }
      totalEl.textContent = totalStr;
    }

    if (countEl) {
      countEl.textContent =
        items.length === 0
          ? "אין קניות החודש"
          : items.length === 1
          ? "קנייה אחת החודש"
          : `${items.length} קניות החודש`;
    }

    // Sync owner filter buttons
    const ownerWrap = el("financeOwnerFilter");
    if (ownerWrap) {
      ownerWrap.querySelectorAll("[data-fin-owner]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.finOwner === state.ownerFilter);
      });
    }

    if (!items.length) {
      listEl.innerHTML = `
        <div class="finance-empty">
          <div class="finance-empty-ico">💳</div>
          <div class="finance-empty-title">עדיין אין קניות בחודש זה</div>
          <div class="finance-empty-sub">חבר את קליטת ההתראות האוטומטית בלחיצה על <strong>⚡ חיבור אוטומטי</strong> למעלה, וכל גיהוץ או תשלום ייכנס לכאן לבד עם תאריך, סכום מדויק ומטרה.</div>
        </div>
      `;
      return;
    }

    listEl.innerHTML = items
      .map((item) => {
        const dateText = formatDisplayDate(item.date);
        const timeText = item.time ? ` • ${item.time}` : "";
        const srcBadge = item.sourceApp && item.sourceApp !== "ידני"
          ? `<span class="fin-badge fin-badge-auto">⚡ ${escapeHtml(item.sourceApp)}</span>`
          : `<span class="fin-badge">✏️ ידני</span>`;
        const ownerBadge = `<span class="fin-badge fin-badge-owner">${escapeHtml(ownerLabel(item.owner))}</span>`;

        return `
          <div class="fin-item" data-fin-id="${escapeHtml(item.id)}">
            <div class="fin-item-main">
              <div class="fin-item-purpose">${escapeHtml(item.purpose)}</div>
              <div class="fin-item-meta">
                <span>📅 ${escapeHtml(dateText)}${escapeHtml(timeText)}</span>
                ${srcBadge}
                ${ownerBadge}
              </div>
            </div>
            <div class="fin-item-amount">${escapeHtml(formatAmount(item.amount, item.currency))}</div>
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll(".fin-item").forEach((row) => {
      row.addEventListener("click", () => {
        const id = row.dataset.finId;
        if (id && state.expenses[id]) {
          openEditModal(state.expenses[id]);
        }
      });
    });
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

    el("financeOwnerFilter")?.querySelectorAll("[data-fin-owner]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.ownerFilter = btn.dataset.finOwner || "all";
        try { localStorage.setItem(LS_OWNER_FILTER_KEY, state.ownerFilter); } catch {}
        renderAll();
      });
    });

    el("financeSearchInput")?.addEventListener("input", (e) => {
      state.searchQuery = e.target.value || "";
      renderFinanceScreen();
    });

    el("btnFinAddManual")?.addEventListener("click", () => openEditModal(null));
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
      if (!confirm("למחוק את הקנייה הזו?")) return;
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
    ingestNotification,
    parsePaymentNotification,
    openEditModal,
    openAutoSetupModal
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
