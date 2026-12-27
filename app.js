// BNAPP V3.5.2 – לוגיקה ראשית
// דורש:
// - firebase-config.js (db)
// - Chart.js (global Chart)
// - hebcal.noloc.min.js (global Hebcal) - עם fallback אם לא נטען

function hasNativeAndroidBridge() {
  return typeof window.AndroidBridge !== "undefined" && window.AndroidBridge !== null;
}

function hasNativeSoundEngine() {
  return hasNativeAndroidBridge() && typeof window.AndroidBridge.setAlertSoundType === "function";
}

function getNativeApkVersionLabel() {
  if (!hasNativeAndroidBridge()) return "";
  try {
    if (typeof window.AndroidBridge.getNativeVersionName === "function") {
      return String(window.AndroidBridge.getNativeVersionName() || "4.0.1");
    }
    if (typeof window.AndroidBridge.getNativeVersionCode === "function") {
      return `build ${window.AndroidBridge.getNativeVersionCode()}`;
    }
  } catch {}
  return "3.9.1 (ישן)";
}

function isUpdatedNativeApk() {
  return hasNativeSoundEngine();
}

const APP_SESSION_OPENED_AT = Date.now();

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("./sw.js?v=v417").then((reg) => {
    try { reg.update(); } catch (e) {}
    try {
      reg.addEventListener("updatefound", () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener("statechange", () => {
          if (nw.state === "installed" && navigator.serviceWorker.controller) {
            try {
              if (typeof showPwaUpdateBanner === "function") showPwaUpdateBanner();
            } catch {}
          }
        });
      });
    } catch {}
    setTimeout(() => {
      try {
        if (typeof postToServiceWorker === "function") {
          postToServiceWorker({ type: "GET_SW_FIRED_REMINDERS" });
        }
      } catch {}
    }, 300);
  }).catch(() => {});

  navigator.serviceWorker.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || !msg.type) return;
    if (msg.type === "MUTE_ALARM_NOW") {
      if (typeof stopAlarmLoop === "function") stopAlarmLoop();
      el("luxuryTopAlarmBanner")?.classList.add("hidden");
      return;
    }
    if (msg.type === "SNOOZE_ALARM_FROM_SW") {
      if (typeof stopAlarmLoop === "function") stopAlarmLoop();
      el("luxuryTopAlarmBanner")?.classList.add("hidden");
      el("reminderAlertModal")?.classList.add("hidden");
      const mins = Number(msg.snoozeMinutes) || (typeof getSnoozeMinutes === "function" ? getSnoozeMinutes() : 10);
      showToast(`😴 נודניק הופעל ל-${mins} דקות`);
      return;
    }
    if (msg.type === "SW_REMINDER_FIRED" && msg.key) {
      if (typeof window._onSwReminderFired === "function") {
        window._onSwReminderFired(msg);
      }
    }
    if (msg.type === "SW_FIRED_REMINDERS_SYNC" && msg.items) {
      if (typeof window._onSwFiredRemindersSync === "function") {
        window._onSwFiredRemindersSync(msg.items);
      }
    }
  });
}

const firebaseConfig = {
  apiKey: "AIzaSyCa808qwjJ8bayhjkTqZ8P9fRhfgi19xtY",
  authDomain: "bnapp-ddcbf.firebaseapp.com",
  databaseURL: "https://bnapp-ddcbf-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "bnapp-ddcbf",
  storageBucket: "bnapp-ddcbf.firebasedatabase.app",
  messagingSenderId: "523128255450",
  appId: "1:523128255450:web:d29cdda3f21435f96686e3",
  measurementId: "G-61DKZ1B5L2"
};

const firebaseApp = (window.firebase && firebase.apps && firebase.apps.length)
  ? firebase.app()
  : (window.firebase ? firebase.initializeApp(firebaseConfig) : null);

const db = firebaseApp && firebase.database ? firebase.database() : null;

const ref = (dbInst, path) => dbInst ? dbInst.ref(path) : null;
const onValue = (refObj, cb) => refObj ? refObj.on("value", cb) : null;
const set = (refObj, val) => refObj ? refObj.set(val) : Promise.resolve();
const push = (refObj) => refObj ? refObj.push() : { key: String(Date.now()) };
const update = (refObj, val) => refObj ? refObj.update(val) : Promise.resolve();
const remove = (refObj) => refObj ? refObj.remove() : Promise.resolve();

let messaging = null;
try {
  if (firebaseApp && firebase.messaging && (location.protocol === "https:" || location.hostname === "localhost")) {
    messaging = firebase.messaging();
  }
} catch (e) {
  console.warn("FCM not available:", e);
}

const onMessage = (msgInst, cb) => (msgInst && typeof msgInst.onMessage === "function") ? msgInst.onMessage(cb) : null;
const getToken = (msgInst, opts) => (msgInst && typeof msgInst.getToken === "function") ? msgInst.getToken(opts) : Promise.resolve(null);

// ===============================
// FCM – foreground messages (in-app toast)
// ===============================
if (messaging && typeof onMessage === "function") {
  onMessage(messaging, (payload) => {
    try {
      const title = payload.notification?.title || "BNAPP";
      const body =
        payload.notification?.body ||
        payload.data?.body ||
        "יש התראה חדשה";

      // מציג טוסט קטן בתוך האפליקציה
      showToast(`${title}: ${body}`);
    } catch (e) {
      console.warn("Failed to handle foreground FCM message", e);
    }
  });
}


const state = {
  currentUser: "binyamin",
  currentDate: new Date(),
  statsRange: "day",

  settings: {
    city: null,
    cityLat: null,
    cityLon: null,
    cityTz: null,
    specialEvents: {},
    dayStatuses: {},
    shoppingFavorites: null
  },

  cache: {
    events: {},
    shopping: {},
    holidays: {},
    holidaysLoadedYear: null,
    shabbat: {},
    lastStatsBreakdown: {}
  },

  ui: {
    darkMode: false,
    notificationsGranted: false,
    statsManualRange: false,
    openStatsTabs: { tabCompletedEvents: true },
    calendarOwnerFilter: (() => { try { return localStorage.getItem("bnapp_cal_owner_filter") || "all"; } catch { return "all"; } })(),
    tasksOwnerFilter: (() => { try { return localStorage.getItem("bnapp_tasks_owner_filter") || "all"; } catch { return "all"; } })(),
    shoppingSortByDept: true
  },

  // מטרות שבועיות – מנוהלות מדף סטטיסטיקות
  goals: {
    binyamin: {},
    nana: {}
  }
};

const GOAL_COLORS = {
  "SELS": "#0ea5e9",          // כחול מעלית SELS 🛗
  "🛗 SELS": "#0ea5e9",
  "שינה": "#60a5fa",          // תכלת
  "התארגנות": "#38bdf8",      // תכלת-טורקיז
  "נסיעות": "#6366f1",        // אינדיגו
  "נסיעה לעבודה": "#6366f1",  // אינדיגו
  "נסיעה לבית": "#6366f1",    // אינדיגו
  "עבודה": "#ef4444",         // אדום
  "אוכל ומקלחות": "#f59e0b",  // כתום
  "אוכל ומקלחת": "#f59e0b",   // כתום
  "אוכל + מקלחת": "#f59e0b",  // כתום
  "זמן פנוי": "#22c55e",      // ירוק
  "פגישות": "#8b5cf6",        // סגול
  "תחזוקת בית": "#06b6d4",    // טורקיז
  "כושר ובריאות": "#10b981",  // אמרלד
  "כושר": "#10b981",          // אמרלד
  "בריאות": "#84cc16",        // ליים
  "שדרוג לוח שנה": "#a78bfa", // סגול בהיר
  "לימודים והתפתחות": "#ec4899", // ורוד
  "זוגיות ובילוי": "#f43f5e", // רוז
  "כספים ובירוקרטיה": "#eab308", // זהב
  "נסיעות ורכב": "#6366f1"    // אינדיגו
};

let editingGoalId = null;

const el = (id) => document.getElementById(id);
const qs = (sel, root = document) => root.querySelector(sel);
const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function matchesQuickOwnerFilter(ev, filterMode = "all", dateKey = "") {
  if (!ev) return false;
  const titleTrim = (ev.title || "").trim();

  // הסתרת אירועי "יום חופש לננה" דיפולטיביים אם נשארו בזיכרון
  if (isDefaultEvent(ev) && (titleTrim === "🌴 יום חופש לננה" || titleTrim === "יום חופש לננה" || titleTrim === "חופש לננה")) {
    return false;
  }

  // בדיקת אירועי סדר יום קבועים (שינה, התארגנות, נסיעה לעבודה, עבודה, נסיעה לבית, אוכל ומקלחות)
  if (isDefaultEvent(ev)) {
    const dk = dateKey || ev.dateKey || "";
    const isTue = dk && dk !== "undated" && /^\d{4}-\d{2}-\d{2}$/.test(dk) && parseDateKey(dk).getDay() === 2;
    const isEveningBlock = ev.statCategory === "אוכל ומקלחות";
    if ((isTue && !isEveningBlock) || ev.owner === "binyamin") {
      // ביום שלישי: כל הגדרות סדר היום הקבועות הן של בנימין בלבד!
      if (state.currentUser === "nana") return false;
      if (filterMode === "shared") return false;
      return true;
    }
    if (ev.owner === "nana" && state.currentUser !== "nana" && filterMode === "mine") return false;
    return true;
  }

  if (!filterMode || filterMode === "all") return true;
  const owner = ev.owner || "shared";
  if (filterMode === "mine") return owner === state.currentUser || owner === "shared";
  if (filterMode === "shared") return owner === "shared";
  return true;
}

function parseMinutes(t) {
  if (!t || typeof t !== "string" || !t.includes(":")) return null;
  const [h, m] = t.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

function minutesToTime(totalMins) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(Number(totalMins) || 0)));
  const h = String(Math.floor(clamped / 60)).padStart(2, "0");
  const m = String(clamped % 60).padStart(2, "0");
  return `${h}:${m}`;
}

function getEventTimeBoundsForSort(ev) {
  const s = parseMinutes(ev?.startTime);
  if (s === null) return null;
  let e = parseMinutes(ev?.endTime);
  if (e === null) {
    const dur = Number(ev?.duration) > 0 ? Number(ev.duration) : 60;
    e = s + dur;
  } else if (e <= s) {
    e += 1440;
  }
  return { start: s, end: e, duration: e - s };
}

function compareEventsByTimeAndContainment(a, b) {
  const ta = getEventTimeBoundsForSort(a);
  const tb = getEventTimeBoundsForSort(b);

  if (ta && !tb) return -1;
  if (!ta && tb) return 1;
  if (!ta && !tb) return 0;

  // משימה שמסתיימת מוקדם יותר (למשל 08:15-08:45 בתוך 08:00-09:00) מוצגת קודם ברשימה!
  if (ta.end !== tb.end) {
    return ta.end - tb.end;
  }
  // אם שתיהן מסתיימות באותה שעה – זו שהתחילה מאוחר יותר (הממוקדת/קצרה יותר) מוצגת קודם
  if (ta.start !== tb.start) {
    return tb.start - ta.start;
  }
  return 0;
}

function addMinutesToTimeStr(timeStr, minsToAdd) {
  if (!timeStr) return "";
  const [h, m] = timeStr.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return "";
  let total = h * 60 + m + Number(minsToAdd || 60);
  if (total >= 24 * 60) total = 23 * 60 + 59;
  if (total < 0) total = 0;
  const nh = String(Math.floor(total / 60)).padStart(2, "0");
  const nm = String(total % 60).padStart(2, "0");
  return `${nh}:${nm}`;
}
const DEFAULT_ROUTINE_TITLES = new Set([
  "שינה",
  "התארגנות",
  "נסיעה לעבודה",
  "עבודה",
  "נסיעה לבית",
  "אוכל ומקלחות",
  "אוכל ומקלחת",
  "אוכל + מקלחת",
  "יום חופש לננה",
  "🌴 יום חופש לננה",
  "חופש לננה"
]);

function isDefaultEvent(ev) {
  if (!ev) return false;

  // תופס גם true וגם "true" וגם 1
  if (
    ev.isDefault === true ||
    ev.isDefault === "true" ||
    ev.isDefault === 1 ||
    ev.isDefault === "1"
  ) return true;

  // גיבוי לדאטה ישן וחדש
  const t = (ev.title || "").trim();
  const owner = ev.owner || "";

  if (ev.type === "event" && (owner === "shared" || owner === "binyamin" || owner === "nana")) {
    if (DEFAULT_ROUTINE_TITLES.has(t)) return true;
  }

  return false;
}
function getHebcal() {
  return window.Hebcal || null; // global מהסקריפט
}
function hasHebcal() {
  return !!window.Hebcal;
}
function toHebrewNumeral(num) {
  const ones = ["", "א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט"];
  const tens = ["", "י", "כ", "ל", "מ", "נ", "ס", "ע", "פ", "צ"];
  const hundreds = ["", "ק", "ר", "ש", "ת"];

  if (num <= 0) return "";

  // חריגים הלכתיים
  if (num === 15) return "ט״ו";
  if (num === 16) return "ט״ז";

  let result = "";

  if (num >= 100) {
    const h = Math.floor(num / 100);
    result += hundreds[h] || "";
    num %= 100;
  }

  if (num >= 10) {
    const t = Math.floor(num / 10);
    result += tens[t] || "";
    num %= 10;
  }

  if (num > 0) {
    result += ones[num];
  }

  // גרש / גרשיים
  if (result.length === 1) {
    result += "׳";
  } else if (result.length > 1) {
    result = result.slice(0, -1) + "״" + result.slice(-1);
  }

  return result;
}
function dateKeyFromDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseDateKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setHours(12, 0, 0, 0); // מונע סטיית יום
  return dt;
}

function formatHebrewDate(date) {
  // fallback: Intl (עובד בדפדפנים מודרניים)
  try {
    const H = getHebcal();
    if (H && H.HDate) {
      const hd = new H.HDate(date);
      return hd.renderGematriya();
    }
  } catch {}
  try {
    // מחזיר כמו "כ״ה בכסלו תשפ״ו" – נחתוך רק יום
    const s = new Intl.DateTimeFormat("he-u-ca-hebrew", { day: "numeric" }).format(date);
    return s || "";
  } catch {
    return "";
  }
}

function getHebrewMonthYearLabel(date) {
  try {
    return new Intl.DateTimeFormat("he-u-ca-hebrew", { month: "long", year: "numeric" }).format(date);
  } catch {
    return "";
  }
}

function getCity() {
  return state.settings.city || localStorage.getItem("bnapp_city") || "ירושלים";
}

const ISRAEL_CITIES_COORDS = {
  "ירושלים": { lat: 31.7683, lon: 35.2137 },
  "תל אביב": { lat: 32.0853, lon: 34.7818 },
  "תל אביב יפו": { lat: 32.0853, lon: 34.7818 },
  "ת\"א": { lat: 32.0853, lon: 34.7818 },
  "חיפה": { lat: 32.7940, lon: 34.9896 },
  "ראשון לציון": { lat: 31.9730, lon: 34.7925 },
  "ראשל\"צ": { lat: 31.9730, lon: 34.7925 },
  "פתח תקווה": { lat: 32.0840, lon: 34.8878 },
  "פתח תקוה": { lat: 32.0840, lon: 34.8878 },
  "פ\"ת": { lat: 32.0840, lon: 34.8878 },
  "אשדוד": { lat: 31.8044, lon: 34.6553 },
  "נתניה": { lat: 32.3215, lon: 34.8532 },
  "באר שבע": { lat: 31.2518, lon: 34.7913 },
  "ב\"ש": { lat: 31.2518, lon: 34.7913 },
  "בני ברק": { lat: 32.0807, lon: 34.8338 },
  "חולון": { lat: 32.0158, lon: 34.7874 },
  "רמת גן": { lat: 32.0684, lon: 34.8248 },
  "אשקלון": { lat: 31.6688, lon: 34.5743 },
  "רחובות": { lat: 31.8928, lon: 34.8113 },
  "בת ים": { lat: 32.0132, lon: 34.7480 },
  "בית שמש": { lat: 31.7470, lon: 34.9881 },
  "כפר סבא": { lat: 32.1750, lon: 34.9069 },
  "הרצליה": { lat: 32.1663, lon: 34.8436 },
  "חדרה": { lat: 32.4340, lon: 34.9197 },
  "מודיעין": { lat: 31.8969, lon: 35.0104 },
  "מודיעין מכבים רעות": { lat: 31.8969, lon: 35.0104 },
  "נצרת": { lat: 32.6996, lon: 35.3035 },
  "לוד": { lat: 31.9510, lon: 34.8881 },
  "רמלה": { lat: 31.9292, lon: 34.8656 },
  "רעננה": { lat: 32.1848, lon: 34.8713 },
  "גבעתיים": { lat: 32.0722, lon: 34.8089 },
  "רהט": { lat: 31.3955, lon: 34.7569 },
  "נהריה": { lat: 33.0059, lon: 35.0941 },
  "אילת": { lat: 29.5577, lon: 34.9519 },
  "עכו": { lat: 32.9278, lon: 35.0818 },
  "אלעד": { lat: 32.0519, lon: 34.9512 },
  "ראש העין": { lat: 32.0956, lon: 34.9566 },
  "קריית אתא": { lat: 32.8115, lon: 35.1132 },
  "קרית אתא": { lat: 32.8115, lon: 35.1132 },
  "קריית גת": { lat: 31.6111, lon: 34.7685 },
  "קרית גת": { lat: 31.6111, lon: 34.7685 },
  "קריית מוצקין": { lat: 32.8371, lon: 35.0776 },
  "קריית ביאליק": { lat: 32.8275, lon: 35.0889 },
  "קריית ים": { lat: 32.8493, lon: 35.0697 },
  "קריית שמונה": { lat: 33.2073, lon: 35.5702 },
  "כרמיאל": { lat: 32.9199, lon: 35.2901 },
  "טבריה": { lat: 32.7922, lon: 35.5312 },
  "צפת": { lat: 32.9646, lon: 35.4960 },
  "עפולה": { lat: 32.6078, lon: 35.2897 },
  "נס ציונה": { lat: 31.9293, lon: 34.7987 },
  "יבנה": { lat: 31.8781, lon: 34.7398 },
  "אור יהודה": { lat: 32.0292, lon: 34.8579 },
  "רמת השרון": { lat: 32.1461, lon: 34.8395 },
  "הוד השרון": { lat: 32.1524, lon: 34.8947 },
  "גבעת שמואל": { lat: 32.0782, lon: 34.8476 },
  "קריית אונו": { lat: 32.0636, lon: 34.8553 },
  "מעלה אדומים": { lat: 31.7774, lon: 35.2990 },
  "אריאל": { lat: 32.1040, lon: 35.1845 },
  "דימונה": { lat: 31.0708, lon: 35.0333 },
  "שדרות": { lat: 31.5250, lon: 34.5969 },
  "נתיבות": { lat: 31.4231, lon: 34.5892 },
  "אופקים": { lat: 31.3141, lon: 34.6203 },
  "ערד": { lat: 31.2588, lon: 35.2128 },
  "מגדל העמק": { lat: 32.6770, lon: 35.2405 },
  "יוקנעם": { lat: 32.6593, lon: 35.1100 },
  "יקנעם": { lat: 32.6593, lon: 35.1100 },
  "פרדס חנה": { lat: 32.4718, lon: 34.9706 },
  "זכרון יעקב": { lat: 32.5708, lon: 34.9517 },
  "באר יעקב": { lat: 31.9404, lon: 34.8363 },
  "שוהם": { lat: 31.9986, lon: 34.9456 },
  "מבשרת ציון": { lat: 31.8017, lon: 35.1566 },
  "גדרה": { lat: 31.8146, lon: 34.7798 },
  "גן יבנה": { lat: 31.7873, lon: 34.7063 },
  "חריש": { lat: 32.4589, lon: 35.0442 },
  "יהוד": { lat: 32.0332, lon: 34.8881 },
  "יהוד מונוסון": { lat: 32.0332, lon: 34.8881 },
  "קריית מלאכי": { lat: 31.7314, lon: 34.7444 },
  "קרית מלאכי": { lat: 31.7314, lon: 34.7444 },
  "בנימינה": { lat: 32.5213, lon: 34.9482 },
  "פרדס חנה כרכור": { lat: 32.4718, lon: 34.9706 },
  "כרכור": { lat: 32.4718, lon: 34.9706 },
  "מזכרת בתיה": { lat: 31.8535, lon: 34.8461 },
  "גני תקווה": { lat: 32.0601, lon: 34.8726 },
  "אזור": { lat: 32.0247, lon: 34.8054 },
  "סביון": { lat: 32.0489, lon: 34.8768 },
  "תל מונד": { lat: 32.2504, lon: 34.9182 },
  "אבן יהודה": { lat: 32.2709, lon: 34.8887 },
  "כפר יונה": { lat: 32.3170, lon: 34.9355 },
  "כוכב יאיר": { lat: 32.2266, lon: 34.9781 },
  "עתלית": { lat: 32.6873, lon: 34.9383 },
  "נשר": { lat: 32.7706, lon: 35.0394 },
  "טירת כרמל": { lat: 32.7602, lon: 34.9718 },
  "נוף הגליל": { lat: 32.7076, lon: 35.3237 },
  "מודיעין עילית": { lat: 31.9333, lon: 35.0419 },
  "ביתר עילית": { lat: 31.6980, lon: 35.1157 },
  "גבעת זאב": { lat: 31.8608, lon: 35.1683 },
  "קריית עקרון": { lat: 31.8601, lon: 34.8224 },
  "בית דגן": { lat: 32.0022, lon: 34.8295 },
  "מקוה ישראל": { lat: 32.0275, lon: 34.7822 },
  "מקווה ישראל": { lat: 32.0275, lon: 34.7822 },
  "קיסריה": { lat: 32.5189, lon: 34.9045 },
  "אור עקיבא": { lat: 32.5065, lon: 34.9200 },
  "נתב\"ג": { lat: 32.0055, lon: 34.8854 },
  "נתבג": { lat: 32.0055, lon: 34.8854 },
  "נמל התעופה בן גוריון": { lat: 32.0055, lon: 34.8854 }
};

// --- Open-Meteo helpers (מזג אוויר בלי API KEY) ---
// מחזיר קואורדינטות לעיר בלי לכתוב ל-Firebase (כדי שהמאזין לא ידרוס את העיר החדשה באמצע השמירה)
async function lookupCityCoords(name) {
  const raw = (name || "").trim();
  const base = raw.split(",")[0].replace(/-/g, " ").replace(/\s+/g, " ").trim();

  // 1) בדיקה מיידית במילון ערי ישראל (עובד תמיד בעברית ובלי תלות ברשת)
  if (ISRAEL_CITIES_COORDS[base]) {
    const c = ISRAEL_CITIES_COORDS[base];
    return { lat: c.lat, lon: c.lon, tz: "Asia/Jerusalem", label: base };
  }
  const matchKey = Object.keys(ISRAEL_CITIES_COORDS).find(
    (k) => k === base || k.includes(base) || base.includes(k)
  );
  if (matchKey) {
    const c = ISRAEL_CITIES_COORDS[matchKey];
    return { lat: c.lat, lon: c.lon, tz: "Asia/Jerusalem", label: raw };
  }

  // 2) חיפוש ב-Open-Meteo Geocoding
  const variants = Array.from(new Set([raw, base].filter(Boolean)));
  for (const q of variants) {
    for (const lang of ["he", "en"]) {
      try {
        const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=${lang}&format=json`;
        const resp = await fetch(url);
        const data = await resp.json();
        const results = data.results || [];
        if (!results.length) continue;
        const r = results.find((x) => x.country_code === "IL") || results[0];
        return {
          lat: r.latitude,
          lon: r.longitude,
          tz: r.timezone || "Asia/Jerusalem",
          label: r.name || base
        };
      } catch (e) {
        console.warn("geocode attempt failed", q, lang, e);
      }
    }
  }

  // 3) גיבוי דרך OpenStreetMap Nominatim (תומך מעולה בעברית וכתובות בישראל)
  try {
    const nomUrl = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(raw)}&accept-language=he&limit=3`;
    const resp = await fetch(nomUrl);
    const arr = await resp.json();
    if (Array.isArray(arr) && arr.length > 0) {
      const best = arr[0];
      return {
        lat: Number(best.lat),
        lon: Number(best.lon),
        tz: "Asia/Jerusalem",
        label: raw
      };
    }
  } catch (e) {
    console.warn("Nominatim geocode fallback failed", e);
  }

  // 4) גם אם לא נמצאו קואורדינטות מדויקות – שומרים את שם העיר שהמשתמש בחר עם מרכז ישראל
  return {
    lat: 32.0853,
    lon: 34.7818,
    tz: "Asia/Jerusalem",
    label: raw
  };
}

async function geocodeCity(name) {
  const r = await lookupCityCoords(name);
  state.settings.cityLat = r.lat;
  state.settings.cityLon = r.lon;
  state.settings.cityTz = r.tz;
  return r;
}

async function ensureCityCoords() {
  if (state.settings.cityLat && state.settings.cityLon && state.settings.cityTz) return;
  await geocodeCity(getCity());
  try {
    await update(ref(db, "settings"), {
      cityLat: state.settings.cityLat,
      cityLon: state.settings.cityLon,
      cityTz: state.settings.cityTz
    });
  } catch (e) {
    console.warn("Failed saving city coords", e);
  }
}

function mapOpenMeteoWeather(code) {
  if (code === 0) return { label: "שמים בהירים", emoji: "☀️" };
  if ([1, 2, 3].includes(code)) return { label: "מעונן חלקית", emoji: "🌤️" };
  if ([45, 48].includes(code)) return { label: "ערפל", emoji: "🌫️" };
  if ([51, 53, 55].includes(code)) return { label: "טיפטוף", emoji: "🌦️" };
  if ([61, 63, 65].includes(code)) return { label: "גשם", emoji: "🌧️" };
  if ([71, 73, 75, 77].includes(code)) return { label: "שלג", emoji: "❄️" };
  if ([80, 81, 82].includes(code)) return { label: "ממטרים", emoji: "🌧️" };
  if ([95, 96, 99].includes(code)) return { label: "סופות רעמים", emoji: "⛈️" };
  return { label: "מזג אוויר", emoji: "🌦️" };
}

function hebrewHolidayForDate(date) {
  try {
    const H = getHebcal();
    if (!H || !H.holidays) return null;
    const events = H.holidays(date, { il: true });
    if (!events || !events.length) return null;
    const e = events[0];
    return e.render ? e.render("he") : (e.desc || null);
  } catch {
    return null;
  }
}

function isSameDay(d1, d2) {
  return d1.getFullYear() === d2.getFullYear() &&
         d1.getMonth() === d2.getMonth() &&
         d1.getDate() === d2.getDate();
}
const isShabbat = (date) => date.getDay() === 6;
const isFriday  = (date) => date.getDay() === 5;

// סדר ערב קבוע (א׳–ה׳): הכנת אוכל, קקי, סידור בית, ארוחה, כלים, מקלחות
const EVENING_ROUTINE_SPECS = [
  { key: "def_cook", title: "הכנת אוכל", startTime: "16:50", endTime: "17:30", owner: "nana", statCategory: "אוכל ומקלחות" },
  { key: "def_poop", title: "קקי", startTime: "16:50", endTime: "17:10", owner: "binyamin", statCategory: "אוכל ומקלחות" },
  { key: "def_tidy", title: "סידור בית לארוחה", startTime: "17:10", endTime: "17:30", owner: "binyamin", statCategory: "אוכל ומקלחות" },
  { key: "def_meal", title: "ארוחה", startTime: "17:30", endTime: "18:00", owner: "shared", statCategory: "אוכל ומקלחות" },
  { key: "def_dishes", title: "שטיפת כלים", startTime: "18:00", endTime: "18:30", owner: "shared", statCategory: "תחזוקת בית" },
  { key: "def_shower_nana", title: "מקלחת ננה", startTime: "18:30", endTime: "18:40", owner: "nana", statCategory: "אוכל ומקלחות" },
  { key: "def_shower_binyamin", title: "מקלחת בנימין", startTime: "18:40", endTime: "19:00", owner: "binyamin", statCategory: "אוכל ומקלחות" }
];

function getBaseDailyRoutineSpecsForDay(dayOrDate, maybeDateOrKey) {
  let day = typeof dayOrDate === "number" ? dayOrDate : 0;
  let dk = null;
  if (dayOrDate instanceof Date) {
    day = dayOrDate.getDay();
    dk = dateKeyFromDate(dayOrDate);
  } else if (typeof dayOrDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dayOrDate)) {
    dk = dayOrDate;
    day = parseDateKey(dayOrDate).getDay();
  }
  if (maybeDateOrKey instanceof Date) {
    dk = dateKeyFromDate(maybeDateOrKey);
  } else if (typeof maybeDateOrKey === "string" && /^\d{4}-\d{2}-\d{2}$/.test(maybeDateOrKey)) {
    dk = maybeDateOrKey;
  }

  // בערב חג, בחג עצמו (שכמו שבת), ביום שישי ובשבת לא עובדים!
  if (dk && typeof getDaySacredClassification === "function") {
    const cls = getDaySacredClassification(dk);
    if (cls.isNoWorkDay) {
      return [
        { key: "def_sleep", title: "שינה", startTime: "00:00", endTime: "07:00", owner: "shared", statCategory: "שינה" }
      ];
    }
  }

  // בימים ב, ה (Monday = 1, Thursday = 4)
  if (day === 1 || day === 4) {
    return [
      { key: "def_sleep", title: "שינה", startTime: "00:00", endTime: "06:30", owner: "shared", statCategory: "שינה" },
      { key: "def_prep", title: "התארגנות", startTime: "06:30", endTime: "07:00", owner: "shared", statCategory: "התארגנות" },
      { key: "def_drive_work", title: "נסיעה לעבודה", startTime: "07:00", endTime: "07:30", owner: "shared", statCategory: "נסיעות" },
      { key: "def_work", title: "עבודה", startTime: "07:30", endTime: "16:30", owner: "shared", statCategory: "עבודה" },
      { key: "def_drive_home", title: "נסיעה לבית", startTime: "16:30", endTime: "16:50", owner: "shared", statCategory: "נסיעות" },
      ...EVENING_ROUTINE_SPECS.map((s) => ({ ...s }))
    ];
  }
  // בימים א, ד (Sunday = 0, Wednesday = 3)
  if (day === 0 || day === 3) {
    return [
      { key: "def_sleep", title: "שינה", startTime: "00:00", endTime: "06:45", owner: "shared", statCategory: "שינה" },
      { key: "def_prep", title: "התארגנות", startTime: "06:45", endTime: "07:15", owner: "shared", statCategory: "התארגנות" },
      { key: "def_drive_work", title: "נסיעה לעבודה", startTime: "07:15", endTime: "07:50", owner: "shared", statCategory: "נסיעות" },
      { key: "def_work", title: "עבודה", startTime: "07:50", endTime: "16:30", owner: "shared", statCategory: "עבודה" },
      { key: "def_drive_home", title: "נסיעה לבית", startTime: "16:30", endTime: "16:50", owner: "shared", statCategory: "נסיעות" },
      ...EVENING_ROUTINE_SPECS.map((s) => ({ ...s }))
    ];
  }
  // ביום ג (Tuesday = 2) – ההגדרות רק לבנימין!
  if (day === 2) {
    return [
      { key: "def_sleep", title: "שינה", startTime: "00:00", endTime: "07:45", owner: "binyamin", statCategory: "שינה" },
      { key: "def_prep", title: "התארגנות", startTime: "07:45", endTime: "08:15", owner: "binyamin", statCategory: "התארגנות" },
      { key: "def_drive_work", title: "נסיעה לעבודה", startTime: "08:15", endTime: "08:30", owner: "binyamin", statCategory: "נסיעות" },
      { key: "def_work", title: "עבודה", startTime: "08:30", endTime: "16:30", owner: "binyamin", statCategory: "עבודה" },
      { key: "def_drive_home", title: "נסיעה לבית", startTime: "16:30", endTime: "16:50", owner: "binyamin", statCategory: "נסיעות" },
      ...EVENING_ROUTINE_SPECS.map((s) => ({ ...s }))
    ];
  }
  // שישי ושבת (5, 6)
  return [
    { key: "def_sleep", title: "שינה", startTime: "00:00", endTime: "07:00", owner: "shared", statCategory: "שינה" }
  ];
}

// ===== סימון "🛡️ תורן" ליום (של בנימין בלבד) – דגל עצמאי, לא משנה חופש/מחלה =====
// נשמר מקומית (bnapp_duty_days) ובענן settings/dutyDays/{dateKey} = true
function getSavedDutyDays() {
  let local = {};
  try {
    const raw = localStorage.getItem("bnapp_duty_days");
    if (raw) local = JSON.parse(raw) || {};
  } catch {}
  return { ...local, ...(state?.settings?.dutyDays || {}) };
}

function hasDutyFlagOnDate(dk) {
  try { return !!getSavedDutyDays()[dk]; } catch { return false; }
}

// האם יש לבנימין תורנות בתאריך הזה: סימון יומי, או אירוע/משימה בשם "תורן/תורנות" – אז המקלחת שלו עוברת ל-22:00
function hasBinyaminDutyOnDate(dk) {
  try {
    if (hasDutyFlagOnDate(dk)) return true;
    const dayObj = state?.cache?.events?.[dk];
    if (!dayObj) return false;
    return Object.entries(dayObj).some(([id, ev]) => {
      if (!ev || isDefaultEvent(ev)) return false;
      if ((ev.owner || "shared") !== "binyamin") return false;
      if (!/תורן|תורנות/.test(String(ev.title || ""))) return false;
      try { if (shouldSuppressEventOnDate(ev, dk)) return false; } catch {}
      try { if (shouldHideRecurringParentOnDate(ev, id, dk, dayObj)) return false; } catch {}
      return true;
    });
  } catch { return false; }
}

// =========================================================
// 🚿🍽️ הזזה חכמה של מקלחת/ארוחה כשיש אירוע באותו זמן (לכל אדם בנפרד)
// - אירוע שחופף לעבודה/שינה וכו' לא מזיז אותן: הסטטיסטיקה מורידה מהשגרה את הזמן החופף (ציר זמן)
// - מקלחת: עדיפות ל-22:00, אחרת הזמן הפנוי הקרוב ביותר אליו
// - ארוחה: עוגנים 15:00 ו-20:00 (ארוחה ראשונה ב-10:00 + כל 5 שעות), אחרת הקרוב ביותר
// - אם הפער מהמועדף גדול מדי – נשאלת שאלה עם כמה אפשרויות (נשמר ב-settings/routineOverrides)
// =========================================================
const MOVABLE_ROUTINE_KEYS = new Set(["def_meal", "def_shower_nana", "def_shower_binyamin"]);
const ROUTINE_SHIFT_RULES = {
  def_meal: { ideals: [15 * 60, 20 * 60], lo: 12 * 60 + 30, hi: 21 * 60 + 30, ignoreWork: false },
  def_shower_nana: { ideals: [22 * 60], lo: 6 * 60, hi: 23 * 60 + 50, ignoreWork: false },
  def_shower_binyamin: { ideals: [22 * 60], lo: 6 * 60, hi: 23 * 60 + 50, ignoreWork: false }
};
const ROUTINE_ASK_THRESHOLD_MIN = 60; // רחוק יותר מזה מהזמן המועדף = לא בטוח → שואלים
const routinePendingAsks = new Map();

function getRoutineOverrides() {
  let local = {};
  try { local = JSON.parse(localStorage.getItem("bnapp_routine_overrides") || "{}") || {}; } catch {}
  const cloud = state?.settings?.routineOverrides || {};
  const out = { ...local };
  Object.keys(cloud).forEach((dk) => { out[dk] = { ...(out[dk] || {}), ...(cloud[dk] || {}) }; });
  return out;
}

function collectRoutineBlockers(dk, owners, specs, specKey) {
  const trigger = [];
  const fixed = [];
  const dayObj = state?.cache?.events?.[dk] || {};
  Object.entries(dayObj).forEach(([id, ev]) => {
    try {
      if (!ev || isDefaultEvent(ev) || !ev.startTime) return;
      if (/תורן|תורנות/.test(String(ev.title || ""))) return;
      if (!owners.has(ev.owner || "shared")) return;
      if (shouldSuppressEventOnDate(ev, dk)) return;
      if (shouldHideRecurringParentOnDate(ev, id, dk, dayObj)) return;
      const s = Math.max(0, Math.min(1439, timeToMinutes(ev.startTime)));
      const d = getEffectiveDurationMinutes(ev) || 60;
      trigger.push([s, Math.min(1440, s + Math.max(5, d))]);
    } catch {}
  });
  try {
    if (window.BNTravel?.getTravelBlocks) {
      owners.forEach((o) => {
        window.BNTravel.getTravelBlocks(dk, o).forEach((b) => {
          const s = Math.max(0, b.start), e = Math.min(1440, b.end);
          if (e > s) trigger.push([s, e]);
        });
      });
    }
  } catch {}
  const rule = ROUTINE_SHIFT_RULES[specKey] || {};
  (specs || []).forEach((sp) => {
    if (sp.key === specKey || !owners.has(sp.owner)) return;
    if (sp.key === "def_work" && rule.ignoreWork) return;
    fixed.push([timeToMinutes(sp.startTime), timeToMinutes(sp.endTime)]);
  });
  return { trigger, all: trigger.concat(fixed) };
}

function routineOverlaps(a0, a1, list) {
  return list.some(([b0, b1]) => a0 < b1 && b0 < a1);
}

function shiftRoutineSpecs(specs, dk, viewer) {
  if (!dk || !state?.cache?.events) return specs;
  const todayKey = dateKeyFromDate(new Date());
  const overrides = getRoutineOverrides()[dk] || {};
  const result = specs.map((s) => ({ ...s }));
  const order = ["def_meal", "def_shower_nana", "def_shower_binyamin"];

  order.forEach((key) => {
    const idx = result.findIndex((s) => s.key === key);
    if (idx < 0) return;
    const sp = result[idx];
    if (sp.manual) return; // המשתמש קבע שעה ידנית ליום הזה – לא נוגעים
    const rule = ROUTINE_SHIFT_RULES[key];
    const owners = new Set([sp.owner]);
    if (viewer && viewer !== "shared") { owners.add(viewer); owners.add("shared"); }
    if (sp.owner !== "shared" && viewer && viewer !== sp.owner) return; // מקלחת של אדם אחר לא רלוונטית לצופה
    const s0 = timeToMinutes(sp.startTime);
    const dur = Math.max(5, timeToMinutes(sp.endTime) - s0);
    const others = result.filter((r) => r.key !== key);
    const { trigger, all } = collectRoutineBlockers(dk, owners, others, key);
    const askKey = `${dk}|${key}`;

    if (!routineOverlaps(s0, s0 + dur, trigger)) { routinePendingAsks.delete(askKey); return; }

    // בחירה קודמת של המשתמש (אם עדיין פנויה)
    const ov = overrides[key];
    if (ov && /^\d{2}:\d{2}$/.test(ov)) {
      const o0 = timeToMinutes(ov);
      if (!routineOverlaps(o0, o0 + dur, all)) {
        routinePendingAsks.delete(askKey);
        result[idx] = { ...sp, startTime: ov, endTime: minutesToTime(o0 + dur) };
        return;
      }
    }

    const cands = [];
    for (let t = rule.lo; t + dur <= rule.hi; t += 5) {
      if (routineOverlaps(t, t + dur, all)) continue;
      const score = Math.min(...rule.ideals.map((i) => Math.abs(t - i)));
      cands.push({ t, score, orig: Math.abs(t - s0) });
    }
    if (!cands.length) { routinePendingAsks.delete(askKey); return; } // אין מקום – נשאר, הסטטיסטיקה תפחית חפיפה
    cands.sort((a, b) => a.score - b.score || a.orig - b.orig);
    const best = cands[0];
    result[idx] = { ...sp, startTime: minutesToTime(best.t), endTime: minutesToTime(best.t + dur) };

    const unsure = best.score > ROUTINE_ASK_THRESHOLD_MIN;
    const askable = !viewer && dk >= todayKey && (sp.owner === "shared" || sp.owner === state.currentUser);
    if (unsure && askable) {
      const picked = [best];
      for (const c of cands) {
        if (picked.length >= 3) break;
        if (picked.every((p) => Math.abs(p.t - c.t) >= 45)) picked.push(c);
      }
      routinePendingAsks.set(askKey, {
        dk, key, title: sp.title, dur,
        options: picked.map((p) => minutesToTime(p.t)).sort()
      });
    } else {
      routinePendingAsks.delete(askKey);
    }
  });
  return result;
}

function getRoutineManual() {
  let local = {};
  try { local = JSON.parse(localStorage.getItem("bnapp_routine_manual") || "{}") || {}; } catch {}
  const cloud = state?.settings?.routineManual;
  return cloud && typeof cloud === "object" ? { ...local, ...cloud } : local;
}

async function saveRoutineManualDay(dk, dayObj) {
  const all = { ...getRoutineManual() };
  if (dayObj && Object.keys(dayObj).length) all[dk] = dayObj; else delete all[dk];
  state.settings.routineManual = all;
  try { localStorage.setItem("bnapp_routine_manual", JSON.stringify(all)); } catch {}
  try { await set(ref(db, `settings/routineManual/${dk}`), dayObj && Object.keys(dayObj).length ? dayObj : null); }
  catch (e) { console.warn("routineManual save failed", e); }
  try { await ensureDefaultDayEvents(parseDateKey(dk)); } catch {}
  try { renderCalendar(); } catch {}
  try { if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey) renderDayEvents(state.ui.openDayKey); } catch {}
  try { updateStats(); } catch {}
}

const ROUTINE_ICONS = { def_sleep: "😴", def_prep: "🧴", def_drive_work: "🚗", def_work: "💼", def_drive_home: "🚗", def_cook: "🍳", def_poop: "🚽", def_tidy: "🧹", def_meal: "🍽️", def_dishes: "🧽", def_shower_nana: "🚿", def_shower_binyamin: "🚿" };

function openRoutineEditor(dk) {
  try {
    if (document.getElementById("routineEditorSheet")) return;
    const d = parseDateKey(dk);
    const specs = getDailyRoutineSpecsForDay(d.getDay(), dk)
      .filter((s) => s.owner === "shared" || s.owner === state.currentUser);
    const wrap = document.createElement("div");
    wrap.id = "routineEditorSheet";
    wrap.style.cssText = "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center;direction:rtl;";
    const sheet = document.createElement("div");
    sheet.style.cssText = "width:100%;max-width:480px;max-height:82vh;display:flex;flex-direction:column;background:var(--card-bg,#1f2937);color:var(--text,#fff);border-radius:20px 20px 0 0;padding:16px 14px calc(14px + env(safe-area-inset-bottom));box-shadow:0 -8px 30px rgba(0,0,0,.4);";
    const head = document.createElement("div");
    head.style.cssText = "font-weight:700;margin-bottom:8px;";
    head.textContent = `⚙️ שגרת היום – ${formatDateHeShort(dk)}`;
    const list = document.createElement("div");
    list.style.cssText = "overflow-y:auto;flex:1;";
    const manualNow = getRoutineManual()[dk] || {};
    const rows = specs.map((s) => {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;align-items:center;gap:6px;margin:6px 0;";
      const lbl = document.createElement("div");
      lbl.style.cssText = "flex:1;font-size:.9rem;";
      lbl.textContent = `${ROUTINE_ICONS[s.key] || "•"} ${s.title}${manualNow[s.key] ? " ✎" : ""}`;
      const a = document.createElement("input"); a.type = "time"; a.value = s.startTime;
      const sep = document.createElement("span"); sep.textContent = "–";
      const b = document.createElement("input"); b.type = "time"; b.value = s.endTime;
      row.append(lbl, a, sep, b);
      list.appendChild(row);
      return { s, a, b };
    });
    const msg = document.createElement("div");
    msg.style.cssText = "color:#f87171;font-size:.8rem;min-height:1em;margin-top:4px;";
    const btns = document.createElement("div");
    btns.style.cssText = "display:flex;gap:8px;margin-top:10px;";
    const save = document.createElement("button");
    save.type = "button"; save.className = "primary-pill"; save.style.flex = "1"; save.textContent = "שמור";
    const reset = document.createElement("button");
    reset.type = "button"; reset.className = "ghost-pill"; reset.textContent = "↺ איפוס יום";
    const cancel = document.createElement("button");
    cancel.type = "button"; cancel.className = "ghost-pill"; cancel.textContent = "סגור";
    btns.append(save, reset, cancel);
    sheet.append(head, list, msg, btns);
    wrap.appendChild(sheet);
    document.body.appendChild(wrap);
    const close = () => wrap.remove();
    cancel.onclick = close;
    wrap.addEventListener("click", (e) => { if (e.target === wrap) close(); });
    reset.onclick = async () => { close(); await saveRoutineManualDay(dk, null); showToast("שגרת היום אופסה", 2200); };
    save.onclick = async () => {
      const next = { ...manualNow };
      for (const { s, a, b } of rows) {
        if (!a.value || !b.value) { msg.textContent = `חסרה שעה ב"${s.title}"`; return; }
        if (timeToMinutes(b.value) <= timeToMinutes(a.value)) { msg.textContent = `ב"${s.title}" שעת הסיום חייבת להיות אחרי ההתחלה`; return; }
        if (a.value !== s.startTime || b.value !== s.endTime) next[s.key] = { startTime: a.value, endTime: b.value };
      }
      close();
      await saveRoutineManualDay(dk, next);
      showToast("שגרת היום עודכנה", 2200);
    };
  } catch (e) { console.warn("openRoutineEditor failed", e); }
}

async function saveRoutineOverride(dk, key, time) {
  try {
    const all = getRoutineOverrides();
    all[dk] = { ...(all[dk] || {}), [key]: time };
    state.settings.routineOverrides = all;
    try { localStorage.setItem("bnapp_routine_overrides", JSON.stringify(all)); } catch {}
    try { await set(ref(db, `settings/routineOverrides/${dk}/${key}`), time); } catch (e) { console.warn("routineOverride save failed", e); }
    routinePendingAsks.delete(`${dk}|${key}`);
    await ensureDefaultDayEvents(parseDateKey(dk));
    try { renderCalendar(); } catch {}
    try { if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey) renderDayEvents(state.ui.openDayKey); } catch {}
    try { updateStats(); } catch {}
  } catch (e) { console.warn("saveRoutineOverride", e); }
}

let _routineAskTimer = null;
let _routineAskOpen = false;
function scheduleRoutineAskPrompt() {
  clearTimeout(_routineAskTimer);
  _routineAskTimer = setTimeout(showRoutineAskIfNeeded, 900);
}

function showRoutineAskIfNeeded() {
  try {
    if (_routineAskOpen || document.hidden || !routinePendingAsks.size) return;
    let asked = {};
    try { asked = JSON.parse(localStorage.getItem("bnapp_routine_asked") || "{}") || {}; } catch {}
    const entry = Array.from(routinePendingAsks.values()).find((a) => !asked[`${a.dk}|${a.key}|${a.options.join(",")}`]);
    if (!entry) return;
    const sig = `${entry.dk}|${entry.key}|${entry.options.join(",")}`;
    _routineAskOpen = true;
    const wrap = document.createElement("div");
    wrap.style.cssText = "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center;direction:rtl;";
    const sheet = document.createElement("div");
    sheet.style.cssText = "width:100%;max-width:480px;background:var(--card-bg,#1f2937);color:var(--text,#fff);border-radius:20px 20px 0 0;padding:18px 16px calc(18px + env(safe-area-inset-bottom));box-shadow:0 -8px 30px rgba(0,0,0,.4);";
    const title = document.createElement("div");
    title.style.cssText = "font-weight:700;margin-bottom:6px;";
    title.textContent = `⏰ ${entry.title} – ${formatDateHeShort(entry.dk)}`;
    const sub = document.createElement("div");
    sub.style.cssText = "font-size:.85rem;opacity:.8;margin-bottom:12px;";
    sub.textContent = "יש אירוע באותו זמן. באיזו שעה להעביר?";
    sheet.append(title, sub);
    const close = (mark) => {
      if (mark) { asked[sig] = 1; try { localStorage.setItem("bnapp_routine_asked", JSON.stringify(asked)); } catch {} }
      wrap.remove();
      _routineAskOpen = false;
      scheduleRoutineAskPrompt();
    };
    entry.options.forEach((t) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "primary-pill";
      b.style.cssText = "width:100%;margin:4px 0;padding:12px;";
      b.textContent = t;
      b.onclick = async () => { close(true); await saveRoutineOverride(entry.dk, entry.key, t); };
      sheet.appendChild(b);
    });
    const skip = document.createElement("button");
    skip.type = "button";
    skip.className = "ghost-pill";
    skip.style.cssText = "width:100%;margin:4px 0;padding:10px;";
    skip.textContent = "השאר את ההצעה האוטומטית";
    skip.onclick = () => close(true);
    sheet.appendChild(skip);
    wrap.appendChild(sheet);
    document.body.appendChild(wrap);
  } catch (e) { _routineAskOpen = false; console.warn("routine ask failed", e); }
}

function getDailyRoutineSpecsForDay(dayOrDate, maybeDateOrKey, viewer) {
  const specs = getBaseDailyRoutineSpecsForDay(dayOrDate, maybeDateOrKey);
  const isKey = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  let dk = null;
  if (dayOrDate instanceof Date) dk = dateKeyFromDate(dayOrDate);
  else if (isKey(dayOrDate)) dk = dayOrDate;
  if (maybeDateOrKey instanceof Date) dk = dateKeyFromDate(maybeDateOrKey);
  else if (isKey(maybeDateOrKey)) dk = maybeDateOrKey;
  if (!dk) return specs;
  const dutyBase = hasBinyaminDutyOnDate(dk)
    ? specs.map((s) => (s.key === "def_shower_binyamin" ? { ...s, startTime: "22:00", endTime: "22:20" } : s))
    : specs;
  // שליטה ידנית ביום ספציפי (עבודה/שינה/מקלחת וכו') – גוברת על כל חישוב אוטומטי
  const manualDay = getRoutineManual()[dk] || {};
  const base = dutyBase.map((s) => {
    const m = manualDay[s.key];
    if (m && /^\d{2}:\d{2}$/.test(m.startTime || "") && /^\d{2}:\d{2}$/.test(m.endTime || "")
        && timeToMinutes(m.endTime) > timeToMinutes(m.startTime)) {
      return { ...s, startTime: m.startTime, endTime: m.endTime, manual: true };
    }
    return s;
  });
  try { return shiftRoutineSpecs(base, dk, viewer || null); } catch (e) { console.warn("shiftRoutineSpecs failed", e); return base; }
}

async function ensureDefaultDayEvents(date) {
  const dateKey = dateKeyFromDate(date);
  const day = date.getDay();
  const specs = getDailyRoutineSpecsForDay(day, dateKey);

  if (!state.cache.events[dateKey]) state.cache.events[dateKey] = {};
  const existing = state.cache.events[dateKey];
  const dbUpdates = {};

  // הסרת אירועי ברירת מחדל ישנים שלא תואמים למפרט החדש של אותו יום
  const specKeys = new Set(specs.map((s) => s.key));
  for (const [id, ev] of Object.entries(existing)) {
    if (!ev || !isDefaultEvent(ev)) continue;
    if (!specKeys.has(id)) {
      delete existing[id];
      dbUpdates[`events/${dateKey}/${id}`] = null;
    }
  }

  for (const spec of specs) {
    const cur = existing[spec.key];
    const desired = {
      _id: spec.key,
      type: "event",
      owner: spec.owner,
      title: spec.title,
      startTime: spec.startTime,
      endTime: spec.endTime,
      statCategory: spec.statCategory,
      dateKey,
      isDefault: true
    };
    if (
      !cur ||
      cur.title !== desired.title ||
      cur.statCategory !== desired.statCategory ||
      cur.startTime !== desired.startTime ||
      cur.endTime !== desired.endTime ||
      cur.owner !== desired.owner ||
      cur.isDefault !== true
    ) {
      existing[spec.key] = desired;
      dbUpdates[`events/${dateKey}/${spec.key}`] = desired;
    }
  }

  if (Object.keys(dbUpdates).length > 0) {
    try {
      await update(ref(db), dbUpdates);
    } catch {}
  }
  try { if (routinePendingAsks.size) scheduleRoutineAskPrompt(); } catch {}
}
// --- יצירת אירועי ברירת מחדל לכל ימי החודש המוצג ---
async function preloadDefaultEventsForVisibleMonth() {
  if (!state.eventsLoaded || state._preloadingDefaults) return;
  state._preloadingDefaults = true;
  try {
    const year = state.currentDate.getFullYear();
    const month = state.currentDate.getMonth();

    const firstDay = new Date(year, month, 1);
    const lastDay  = new Date(year, month + 1, 0);

    for (let d = new Date(firstDay); d <= lastDay; d.setDate(d.getDate() + 1)) {
      await ensureDefaultDayEvents(new Date(d));
    }
  } finally {
    state._preloadingDefaults = false;
  }
}
// ===============================
// Shabbat times – smart monthly cache
// ===============================
// --- זמני שבת – cache לפי יום שישי ---
async function ensureShabbatForWeek(fridayDate) {
  const fridayKey = dateKeyFromDate(fridayDate);
  if (state.cache.shabbat[fridayKey]) return state.cache.shabbat[fridayKey];
  if (!state.settings.cityLat || !state.settings.cityLon || !state.settings.cityTz) return null;

  const y = fridayDate.getFullYear();
  const m = String(fridayDate.getMonth() + 1).padStart(2, "0");
  const d = String(fridayDate.getDate()).padStart(2, "0");

// שבת = יום אחרי שישי
const saturday = new Date(fridayDate);
saturday.setDate(saturday.getDate() + 1);

const y2 = saturday.getFullYear();
const m2 = String(saturday.getMonth() + 1).padStart(2, "0");
const d2 = String(saturday.getDate()).padStart(2, "0");

const url =
  "https://www.hebcal.com/hebcal?v=1&cfg=json&c=on&M=on&i=on" +
  `&latitude=${encodeURIComponent(state.settings.cityLat)}` +
  `&longitude=${encodeURIComponent(state.settings.cityLon)}` +
  `&tzid=${encodeURIComponent(state.settings.cityTz)}` +
  `&start=${y}-${m}-${d}` +
  `&end=${y2}-${m2}-${d2}`;
  

  try {
    const resp = await fetch(url);
    const data = await resp.json();
  const itemCandles = (data.items || []).find(
  (it) => it.category === "candles" && it.date.startsWith(`${y}-${m}-${d}`)
);

const itemHavdalah = (data.items || []).find(
  (it) => it.category === "havdalah" && it.date.startsWith(`${y2}-${m2}-${d2}`)
);
    const result = {
      candle: itemCandles ? new Date(itemCandles.date) : null,
      havdalah: itemHavdalah ? new Date(itemHavdalah.date) : null
    };
    state.cache.shabbat[fridayKey] = result;
    return result;
  } catch (e) {
    console.error("Failed loading shabbat times", e);
    return null;
  }
}
// --- טעינה חכמה של זמני שבת לחודש המוצג בלבד ---
function preloadShabbatForVisibleMonth() {
  const year = state.currentDate.getFullYear();
  const month = state.currentDate.getMonth();

  const firstDay = new Date(year, month, 1);
  const lastDay  = new Date(year, month + 1, 0);

  for (let d = new Date(firstDay); d <= lastDay; d.setDate(d.getDate() + 1)) {
    if (d.getDay() === 5) { // 5 = יום שישי
      ensureShabbatForWeek(new Date(d));
    }
  }
}

function formatTimeHM(date) {
  if (!date) return "";
  const h = String(date.getHours()).padStart(2, "0");
  const m = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

// מילון חגים ומועדים בישראל (2025-2027) לגיבוי מיידי ומדויק גם ללא רשת
const STATIC_ISRAEL_HOLIDAYS = {
  // 2025
  "2025-03-14": { name: "פורים", names: ["פורים"], yomtov: false, cholhamoed: false, erevChag: false },
  "2025-04-12": { name: "ערב פסח", names: ["ערב פסח"], yomtov: false, cholhamoed: false, erevChag: true },
  "2025-04-13": { name: "פסח א׳", names: ["פסח א׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2025-04-14": { name: "חול המועד פסח", names: ["פסח ב׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2025-04-15": { name: "חול המועד פסח", names: ["פסח ג׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2025-04-16": { name: "חול המועד פסח", names: ["פסח ד׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2025-04-17": { name: "חול המועד פסח", names: ["פסח ה׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2025-04-18": { name: "חוה״מ פסח (ערב שביעי של פסח)", names: ["פסח ו׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: true },
  "2025-04-19": { name: "שביעי של פסח", names: ["שביעי של פסח"], yomtov: true, cholhamoed: false, erevChag: false },
  "2025-05-01": { name: "יום העצמאות", names: ["יום העצמאות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2025-06-01": { name: "ערב שבועות", names: ["ערב שבועות"], yomtov: false, cholhamoed: false, erevChag: true },
  "2025-06-02": { name: "שבועות", names: ["שבועות"], yomtov: true, cholhamoed: false, erevChag: false },
  "2025-09-22": { name: "ערב ראש השנה", names: ["ערב ראש השנה"], yomtov: false, cholhamoed: false, erevChag: true },
  "2025-09-23": { name: "ראש השנה א׳", names: ["ראש השנה א׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2025-09-24": { name: "ראש השנה ב׳", names: ["ראש השנה ב׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2025-10-01": { name: "ערב יום כיפור", names: ["ערב יום כיפור"], yomtov: false, cholhamoed: false, erevChag: true },
  "2025-10-02": { name: "יום כיפור", names: ["יום כיפור"], yomtov: true, cholhamoed: false, erevChag: false },
  "2025-10-06": { name: "ערב סוכות", names: ["ערב סוכות"], yomtov: false, cholhamoed: false, erevChag: true },
  "2025-10-07": { name: "סוכות א׳", names: ["סוכות א׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2025-10-08": { name: "חול המועד סוכות", names: ["סוכות ב׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2025-10-09": { name: "חול המועד סוכות", names: ["סוכות ג׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2025-10-10": { name: "חול המועד סוכות", names: ["סוכות ד׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2025-10-11": { name: "חול המועד סוכות", names: ["סוכות ה׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2025-10-12": { name: "חול המועד סוכות", names: ["סוכות ו׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2025-10-13": { name: "הושענא רבה (חוה״מ / ערב חג)", names: ["הושענא רבה"], yomtov: false, cholhamoed: true, erevChag: true },
  "2025-10-14": { name: "שמיני עצרת / שמחת תורה", names: ["שמיני עצרת", "שמחת תורה"], yomtov: true, cholhamoed: false, erevChag: false },
  "2025-12-15": { name: "חנוכה (נר א׳)", names: ["חנוכה: א׳ נר"], yomtov: false, cholhamoed: false, erevChag: false },
  "2025-12-16": { name: "חנוכה (נר ב׳)", names: ["חנוכה: ב׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2025-12-17": { name: "חנוכה (נר ג׳)", names: ["חנוכה: ג׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2025-12-18": { name: "חנוכה (נר ד׳)", names: ["חנוכה: ד׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2025-12-19": { name: "חנוכה (נר ה׳)", names: ["חנוכה: ה׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2025-12-20": { name: "חנוכה (נר ו׳)", names: ["חנוכה: ו׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2025-12-21": { name: "חנוכה (נר ז׳)", names: ["חנוכה: ז׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2025-12-22": { name: "חנוכה (נר ח׳)", names: ["חנוכה: ח׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  // 2026
  "2026-03-03": { name: "פורים", names: ["פורים"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-03-04": { name: "שושן פורים", names: ["שושן פורים"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-04-01": { name: "ערב פסח", names: ["ערב פסח"], yomtov: false, cholhamoed: false, erevChag: true },
  "2026-04-02": { name: "פסח א׳", names: ["פסח א׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2026-04-03": { name: "חול המועד פסח", names: ["פסח ב׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2026-04-04": { name: "חול המועד פסח", names: ["פסח ג׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2026-04-05": { name: "חול המועד פסח", names: ["פסח ד׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2026-04-06": { name: "חול המועד פסח", names: ["פסח ה׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2026-04-07": { name: "חוה״מ פסח (ערב שביעי של פסח)", names: ["פסח ו׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: true },
  "2026-04-08": { name: "שביעי של פסח", names: ["שביעי של פסח"], yomtov: true, cholhamoed: false, erevChag: false },
  "2026-04-14": { name: "יום השואה", names: ["יום השואה"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-04-21": { name: "יום הזיכרון", names: ["יום הזיכרון"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-04-22": { name: "יום העצמאות", names: ["יום העצמאות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-05-05": { name: "ל״ג בעומר", names: ["ל״ג בעומר"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-05-15": { name: "יום ירושלים", names: ["יום ירושלים"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-05-21": { name: "ערב שבועות", names: ["ערב שבועות"], yomtov: false, cholhamoed: false, erevChag: true },
  "2026-05-22": { name: "שבועות", names: ["שבועות"], yomtov: true, cholhamoed: false, erevChag: false },
  "2026-07-23": { name: "תשעה באב", names: ["תשעה באב"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-07-29": { name: "ט״ו באב", names: ["ט״ו באב"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-09-11": { name: "ערב ראש השנה", names: ["ערב ראש השנה"], yomtov: false, cholhamoed: false, erevChag: true },
  "2026-09-12": { name: "ראש השנה א׳", names: ["ראש השנה א׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2026-09-13": { name: "ראש השנה ב׳", names: ["ראש השנה ב׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2026-09-20": { name: "ערב יום כיפור", names: ["ערב יום כיפור"], yomtov: false, cholhamoed: false, erevChag: true },
  "2026-09-21": { name: "יום כיפור", names: ["יום כיפור"], yomtov: true, cholhamoed: false, erevChag: false },
  "2026-09-25": { name: "ערב סוכות", names: ["ערב סוכות"], yomtov: false, cholhamoed: false, erevChag: true },
  "2026-09-26": { name: "סוכות א׳", names: ["סוכות א׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2026-09-27": { name: "חול המועד סוכות", names: ["סוכות ב׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2026-09-28": { name: "חול המועד סוכות", names: ["סוכות ג׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2026-09-29": { name: "חול המועד סוכות", names: ["סוכות ד׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2026-09-30": { name: "חול המועד סוכות", names: ["סוכות ה׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2026-10-01": { name: "חול המועד סוכות", names: ["סוכות ו׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2026-10-02": { name: "הושענא רבה (חוה״מ / ערב חג)", names: ["הושענא רבה"], yomtov: false, cholhamoed: true, erevChag: true },
  "2026-10-03": { name: "שמיני עצרת / שמחת תורה", names: ["שמיני עצרת", "שמחת תורה"], yomtov: true, cholhamoed: false, erevChag: false },
  "2026-12-05": { name: "חנוכה (נר א׳)", names: ["חנוכה: א׳ נר"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-12-06": { name: "חנוכה (נר ב׳)", names: ["חנוכה: ב׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-12-07": { name: "חנוכה (נר ג׳)", names: ["חנוכה: ג׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-12-08": { name: "חנוכה (נר ד׳)", names: ["חנוכה: ד׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-12-09": { name: "חנוכה (נר ה׳)", names: ["חנוכה: ה׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-12-10": { name: "חנוכה (נר ו׳)", names: ["חנוכה: ו׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-12-11": { name: "חנוכה (נר ז׳)", names: ["חנוכה: ז׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2026-12-12": { name: "חנוכה (נר ח׳)", names: ["חנוכה: ח׳ נרות"], yomtov: false, cholhamoed: false, erevChag: false },
  // 2027
  "2027-03-23": { name: "פורים", names: ["פורים"], yomtov: false, cholhamoed: false, erevChag: false },
  "2027-04-21": { name: "ערב פסח", names: ["ערב פסח"], yomtov: false, cholhamoed: false, erevChag: true },
  "2027-04-22": { name: "פסח א׳", names: ["פסח א׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2027-04-23": { name: "חול המועד פסח", names: ["פסח ב׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2027-04-24": { name: "חול המועד פסח", names: ["פסח ג׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2027-04-25": { name: "חול המועד פסח", names: ["פסח ד׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2027-04-26": { name: "חול המועד פסח", names: ["פסח ה׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2027-04-27": { name: "חוה״מ פסח (ערב שביעי של פסח)", names: ["פסח ו׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: true },
  "2027-04-28": { name: "שביעי של פסח", names: ["שביעי של פסח"], yomtov: true, cholhamoed: false, erevChag: false },
  "2027-05-12": { name: "יום העצמאות", names: ["יום העצמאות"], yomtov: false, cholhamoed: false, erevChag: false },
  "2027-06-10": { name: "ערב שבועות", names: ["ערב שבועות"], yomtov: false, cholhamoed: false, erevChag: true },
  "2027-06-11": { name: "שבועות", names: ["שבועות"], yomtov: true, cholhamoed: false, erevChag: false },
  "2027-10-01": { name: "ערב ראש השנה", names: ["ערב ראש השנה"], yomtov: false, cholhamoed: false, erevChag: true },
  "2027-10-02": { name: "ראש השנה א׳", names: ["ראש השנה א׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2027-10-03": { name: "ראש השנה ב׳", names: ["ראש השנה ב׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2027-10-10": { name: "ערב יום כיפור", names: ["ערב יום כיפור"], yomtov: false, cholhamoed: false, erevChag: true },
  "2027-10-11": { name: "יום כיפור", names: ["יום כיפור"], yomtov: true, cholhamoed: false, erevChag: false },
  "2027-10-15": { name: "ערב סוכות", names: ["ערב סוכות"], yomtov: false, cholhamoed: false, erevChag: true },
  "2027-10-16": { name: "סוכות א׳", names: ["סוכות א׳"], yomtov: true, cholhamoed: false, erevChag: false },
  "2027-10-17": { name: "חול המועד סוכות", names: ["סוכות ב׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2027-10-18": { name: "חול המועד סוכות", names: ["סוכות ג׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2027-10-19": { name: "חול המועד סוכות", names: ["סוכות ד׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2027-10-20": { name: "חול המועד סוכות", names: ["סוכות ה׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2027-10-21": { name: "חול המועד סוכות", names: ["סוכות ו׳ (חול המועד)"], yomtov: false, cholhamoed: true, erevChag: false },
  "2027-10-22": { name: "הושענא רבה (חוה״מ / ערב חג)", names: ["הושענא רבה"], yomtov: false, cholhamoed: true, erevChag: true },
  "2027-10-23": { name: "שמיני עצרת / שמחת תורה", names: ["שמיני עצרת", "שמחת תורה"], yomtov: true, cholhamoed: false, erevChag: false }
};

function classifyHolidayFlagsFromText(nameStr) {
  const txt = String(nameStr || "").trim();
  if (!txt) return { yomtov: false, cholhamoed: false, erevChag: false };
  const isErev = /^ערב\s+(ראש השנה|יום כיפור|סוכות|פסח|שבועות|שמחת תורה|שמיני עצרת)|הושענא רבה/i.test(txt);
  const isChm = /חול המועד|חוה["״׳']?מ|CH''M|Chol ha-Moed|הושענא רבה/i.test(txt) || /^(סוכות|פסח)\s+[בגדהו]['׳]?(\s|$)/.test(txt);
  const isYt = !isErev && !isChm && /(ראש השנה|יום כיפור|סוכות א|שמיני עצרת|שמחת תורה|פסח א|שביעי של פסח|שבועות)/i.test(txt);
  return { yomtov: isYt, cholhamoed: isChm, erevChag: isErev };
}

function ensureYearHolidays(year) {
  const apiData = state.cache.hebYears?.[year];
  const marker = apiData ? `api-${year}` : `local-${year}`;
  if (state.cache.holidaysLoadedYear === marker) return;
  state.cache.holidaysLoadedYear = marker;
  state.cache.holidays = {}; // reset for year

  // תחילה מזינים את מילון החגים המובנה לאותה שנה
  Object.entries(STATIC_ISRAEL_HOLIDAYS).forEach(([dk, st]) => {
    if (dk.startsWith(`${year}-`)) {
      state.cache.holidays[dk] = {
        name: st.name,
        names: st.names || [st.name],
        yomtov: !!st.yomtov,
        cholhamoed: !!st.cholhamoed,
        erevChag: !!st.erevChag
      };
    }
  });

  if (apiData) {
    Object.entries(apiData.byDate).forEach(([key, info]) => {
      if (info.names && info.names.length) {
        const st = STATIC_ISRAEL_HOLIDAYS[key];
        state.cache.holidays[key] = {
          name: info.displayName || st?.name || info.names[0],
          names: info.names,
          yomtov: !!(info.yomtov || st?.yomtov),
          cholhamoed: !!(info.cholhamoed || st?.cholhamoed),
          erevChag: !!(info.erevChag || st?.erevChag)
        };
      }
    });
    return;
  }

  // גיבוי מקומי עד שנתוני החגים המלאים נטענים
  for (let d = new Date(year, 0, 1); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
    const key = dateKeyFromDate(d);
    if (state.cache.holidays[key]) continue;
    const name = hebrewHolidayForDate(new Date(d));
    if (name) {
      const flags = classifyHolidayFlagsFromText(name);
      state.cache.holidays[key] = { name, names: [name], ...flags };
    }
  }
  ensureHolidayYearData(year).then((ok) => {
    if (ok) {
      state.cache.holidaysLoadedYear = null;
      try { renderCalendar(); } catch {}
      try { scheduleDailySummaryAlarm(); } catch {}
    }
  });
}

// ===============================
// כל החגים והמועדים + כניסת/יציאת שבת וחג (Hebcal, ישראל)
// ===============================
function pickHolidayDisplayName(items) {
  const rank = (it) => {
    if (it.yomtov) return 0;
    if (it.subcat === "cholhamoed") return 1;
    if (it.category === "holiday" && it.subcat !== "fast") return 2;
    if (it.subcat === "fast") return 3;
    return 4;
  };
  const sorted = [...items].sort((a, b) => rank(a) - rank(b));
  return sorted[0]?.hebrew || sorted[0]?.title || "";
}

function parseHebcalItemsToYear(items) {
  const byDate = {};
  const ensure = (dk) => (byDate[dk] = byDate[dk] || {
    names: [],
    yomtov: false,
    cholhamoed: false,
    erevChag: false,
    candle: null,
    havdalah: null,
    _items: []
  });
  (items || []).forEach((it) => {
    if (!it || !it.date) return;
    const dk = String(it.date).slice(0, 10);
    if (it.category === "candles") {
      ensure(dk).candle = new Date(it.date);
    } else if (it.category === "havdalah") {
      ensure(dk).havdalah = new Date(it.date);
    } else if (it.category === "holiday" || it.category === "roshchodesh") {
      const obj = ensure(dk);
      const name = it.hebrew || it.title;
      const fullStr = `${it.hebrew || ""} ${it.title || ""}`;
      if (name && !obj.names.includes(name)) obj.names.push(name);
      if (it.yomtov) obj.yomtov = true;
      const flags = classifyHolidayFlagsFromText(fullStr);
      if (it.subcat === "cholhamoed" || flags.cholhamoed) obj.cholhamoed = true;
      if (flags.erevChag) obj.erevChag = true;
      if (flags.yomtov) obj.yomtov = true;
      obj._items.push(it);
    }
  });

  // מיזוג עם מילון החגים המובנה + זיהוי אוטומטי של ערב חג (יום לפני יום טוב)
  Object.entries(STATIC_ISRAEL_HOLIDAYS).forEach(([dk, st]) => {
    if (byDate[dk]) {
      if (st.yomtov) byDate[dk].yomtov = true;
      if (st.cholhamoed) byDate[dk].cholhamoed = true;
      if (st.erevChag) byDate[dk].erevChag = true;
      if (st.name && !byDate[dk].names.length) byDate[dk].names.push(st.name);
    }
  });

  Object.entries(byDate).forEach(([dk, obj]) => {
    if (obj._items) {
      obj.displayName = pickHolidayDisplayName(obj._items) || obj.names[0] || "";
      delete obj._items;
    }
    const nextDk = dateKeyFromDate(addDaysToDate(parseDateKey(dk), 1));
    if (!obj.yomtov && byDate[nextDk]?.yomtov) {
      obj.erevChag = true;
    }
    // אם מדובר בחול המועד (שאינו ערב חג ואינו שישי/שבת) – אין לרשום זמני כניסת ויציאת חג
    const dObj = parseDateKey(dk);
    const dayOfWeek = dObj.getDay();
    if (obj.cholhamoed && !obj.yomtov && dayOfWeek !== 5 && dayOfWeek !== 6) {
      obj.candle = null;
      obj.havdalah = null;
    }
  });
  return { byDate };
}

async function ensureHolidayYearData(year) {
  if (!state.cache.hebYears) state.cache.hebYears = {};
  if (!state.cache.hebYearsLoading) state.cache.hebYearsLoading = {};
  if (state.cache.hebYears[year]) return true;
  if (state.cache.hebYearsLoading[year]) return state.cache.hebYearsLoading[year];

  const lat = state.settings.cityLat;
  const lon = state.settings.cityLon;
  const tz = state.settings.cityTz;
  const geoKey = lat && lon ? `${lat},${lon}` : "nogeo";
  const lsKey = `bnapp_hebyear_v2_${year}_${geoKey}`;

  const p = (async () => {
    let items = null;
    try {
      const raw = localStorage.getItem(lsKey);
      if (raw) items = JSON.parse(raw);
    } catch {}

    if (!items) {
      let url =
        `https://www.hebcal.com/hebcal?v=1&cfg=json&year=${year}` +
        `&maj=on&min=on&mod=on&nx=on&mf=on&i=on&lg=he-x-NoNikud`;
      if (lat && lon && tz) {
        url +=
          `&c=on&M=on&latitude=${encodeURIComponent(lat)}` +
          `&longitude=${encodeURIComponent(lon)}&tzid=${encodeURIComponent(tz)}`;
      }
      try {
        const resp = await fetch(url);
        const data = await resp.json();
        items = Array.isArray(data.items) ? data.items : null;
        if (items) {
          try { localStorage.setItem(lsKey, JSON.stringify(items)); } catch {}
        }
      } catch (e) {
        console.warn("Hebcal year load failed", e);
      }
    }

    if (!items || !items.length) return false;
    state.cache.hebYears[year] = parseHebcalItemsToYear(items);
    return true;
  })();

  state.cache.hebYearsLoading[year] = p;
  const ok = await p;
  delete state.cache.hebYearsLoading[year];
  return ok;
}

function getHolidayInfo(dk) {
  const key = String(dk || "").slice(0, 10);
  const y = Number(key.slice(0, 4));
  const fromApi = state.cache.hebYears?.[y]?.byDate?.[key] || null;
  const fromStatic = STATIC_ISRAEL_HOLIDAYS[key] || null;
  const fromCache = state.cache.holidays?.[key] || null;
  if (!fromApi && !fromStatic && !fromCache) return null;
  return {
    name: fromApi?.displayName || fromStatic?.name || fromCache?.name || fromApi?.names?.[0] || "",
    displayName: fromApi?.displayName || fromStatic?.name || fromCache?.name || "",
    names: fromApi?.names?.length ? fromApi.names : (fromStatic?.names || fromCache?.names || []),
    yomtov: Boolean(fromApi?.yomtov || fromStatic?.yomtov || fromCache?.yomtov),
    cholhamoed: Boolean(fromApi?.cholhamoed || fromStatic?.cholhamoed || fromCache?.cholhamoed),
    erevChag: Boolean(fromApi?.erevChag || fromStatic?.erevChag || fromCache?.erevChag),
    candle: fromApi?.candle || null,
    havdalah: fromApi?.havdalah || null
  };
}

function addDaysToDate(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

// ===================================================
// ניהול ימי חופש וימי מחלה (🏖️ חופש / 🤒 מחלה) לפי תאריך ולפי בעלים
// מבנה: settings/dayStatuses/{dateKey}/{binyamin|nana|shared} = {status, updatedAt}
// תאימות לאחור: רשומה ישנה {status, updatedAt} (ללא בעלים) נחשבת של בנימין
// ===================================================
const DAY_STATUS_OWNER_NAMES = { binyamin: "בנימין", nana: "נוי", shared: "משותף" };

function getSavedDayStatuses() {
  let local = {};
  try {
    const raw = localStorage.getItem("bnapp_day_statuses");
    if (raw) local = JSON.parse(raw) || {};
  } catch {}
  return {
    ...local,
    ...(state.settings.dayStatuses || {})
  };
}

// ממיר רשומה (חדשה או ישנה) למבנה אחיד {binyamin, nana, shared}
function normalizeDayStatusEntry(entry) {
  const out = {};
  if (!entry) return out;
  if (typeof entry === "string") {
    if (entry === "vacation" || entry === "sick") out.binyamin = { status: entry };
    return out;
  }
  if (typeof entry !== "object") return out;
  if (entry.status === "vacation" || entry.status === "sick") {
    // רשומה ישנה (ללא בעלים) = של בנימין
    out.binyamin = { status: entry.status, updatedAt: entry.updatedAt || 0 };
    return out;
  }
  ["binyamin", "nana", "shared"].forEach((o) => {
    const v = entry[o];
    const s = v && typeof v === "object" ? v.status : v;
    if (s === "vacation" || s === "sick") {
      out[o] = { status: s, updatedAt: (v && v.updatedAt) || 0 };
    }
  });
  return out;
}

function _dayStatusKey(dateOrKey) {
  if (!dateOrKey || dateOrKey === "undated") return null;
  return dateOrKey instanceof Date ? dateKeyFromDate(dateOrKey) : String(dateOrKey).slice(0, 10);
}

// סטטוס חופש/מחלה שרלוונטי למשתמש (האישי שלו, ואם אין – המשותף). משמש לביטול משימות/שגרה/סטטיסטיקה
function getDayStatus(dateOrKey, viewer) {
  const dk = _dayStatusKey(dateOrKey);
  if (!dk) return null;
  const who = viewer || state.currentUser || "binyamin";
  const norm = normalizeDayStatusEntry(getSavedDayStatuses()[dk]);
  if (who === "binyamin" || who === "nana") {
    return norm[who]?.status || norm.shared?.status || null;
  }
  return norm.shared?.status || null;
}

// הבעלים שאליו יישמר סימון חדש לפי הציפ הפעיל והמשתמש הנוכחי
function getDayStatusWriteOwner() {
  const chip = state.ui?.calendarOwnerFilter || "all";
  const cu = state.currentUser || "binyamin";
  if (chip === "shared" || cu === "shared") return "shared";
  return cu === "nana" ? "nana" : "binyamin";
}

// רשימת הסימונים להצגה לפי הציפ: משותף = רק משותף | רק שלי = שלי + משותף | הכל = כולם
function getDayStatusDisplayList(dateOrKey) {
  const dk = _dayStatusKey(dateOrKey);
  if (!dk) return [];
  const norm = normalizeDayStatusEntry(getSavedDayStatuses()[dk]);
  const chip = state.ui?.calendarOwnerFilter || "all";
  const cu = state.currentUser || "binyamin";
  const mine = cu === "binyamin" || cu === "nana" ? cu : null;
  const other = mine === "binyamin" ? "nana" : "binyamin";
  let owners;
  if (chip === "shared") owners = ["shared"];
  else if (chip === "mine") owners = mine ? [mine, "shared"] : ["shared"];
  else owners = mine ? [mine, "shared", other] : ["shared", "binyamin", "nana"];
  return owners
    .filter((o) => norm[o])
    .map((o) => ({ owner: o, status: norm[o].status }));
}

async function setDayStatus(dateKey, statusType) {
  if (!dateKey || dateKey === "undated") return;
  const owner = getDayStatusWriteOwner();
  const all = getSavedDayStatuses();
  const norm = normalizeDayStatusEntry(all[dateKey]);
  const current = norm[owner]?.status || null;
  const nextStatus = current === statusType ? null : statusType;

  if (nextStatus) {
    norm[owner] = { status: nextStatus, updatedAt: Date.now() };
  } else {
    delete norm[owner];
  }

  if (Object.keys(norm).length) all[dateKey] = norm;
  else delete all[dateKey];

  state.settings.dayStatuses = all;
  try {
    localStorage.setItem("bnapp_day_statuses", JSON.stringify(all));
  } catch {}

  const dObj = parseDateKey(dateKey);
  await ensureDefaultDayEvents(dObj);

  renderCalendar();
  renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
  if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey === dateKey) {
    refreshDayModalStatusUI(dObj);
    renderDayEvents(dateKey);
    updateDayRolloverButton(dateKey);
  }
  try { updateStats(); } catch {}
  try { syncWidgetDataAndPreview(false); } catch {}

  const ownerTxt = owner === "shared" ? "משותף" : DAY_STATUS_OWNER_NAMES[owner];
  if (nextStatus === "vacation") {
    showToast(`🏖️ היום הוגדר כיום חופש (${ownerTxt}) – משימות עבודה ו'לצאת' בוטלו (נשארו אירועים מיוחדים ו'להניח')`, 3800);
  } else if (nextStatus === "sick") {
    showToast(`🤒 היום הוגדר כיום מחלה (${ownerTxt}) – רפואה שלמה! משימות עבודה ו'לצאת' בוטלו`, 3800);
  } else {
    showToast("📅 היום חזר למצב רגיל – סדר היום והמשימות הקבועות חזרו", 2800);
  }

  try {
    // כתיבה של כל צומת היום (כולל המרת רשומה ישנה למבנה החדש)
    await set(ref(db, `settings/dayStatuses/${dateKey}`), norm && Object.keys(norm).length ? norm : null);
  } catch (e) {
    console.warn("Failed saving dayStatus to Firebase", e);
  }
}

// סימון/ביטול תורנות (של בנימין) ליום מסוים
async function toggleDutyDay(dateKey) {
  if (!dateKey || dateKey === "undated") return;
  const all = { ...getSavedDutyDays() };
  const next = !all[dateKey];
  if (next) all[dateKey] = true;
  else delete all[dateKey];

  state.settings.dutyDays = all;
  try { localStorage.setItem("bnapp_duty_days", JSON.stringify(all)); } catch {}

  const dObj = parseDateKey(dateKey);
  try { await ensureDefaultDayEvents(dObj); } catch (e) { console.warn("duty: ensureDefaultDayEvents", e); }

  renderCalendar();
  if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey === dateKey) {
    refreshDayModalStatusUI(dObj);
    renderDayEvents(dateKey);
  }
  try { updateStats(); } catch {}
  showToast(next ? "🛡️ היום סומן כתורנות (בנימין) – המקלחת עברה ל-22:00" : "🛡️ סימון התורנות בוטל", 3200);

  try {
    await set(ref(db, `settings/dutyDays/${dateKey}`), next ? true : null);
  } catch (e) {
    console.warn("Failed saving dutyDay to Firebase", e);
  }
}

// שגרה יומית מותאמת למשתמש: ביום חופש/מחלה שרלוונטי אליו נשארת רק השינה
function getDailyRoutineSpecsForUser(day, dk, user) {
  const specs = getDailyRoutineSpecsForDay(day, dk, user);
  if (dk && getDayStatus(dk, user)) {
    return specs.filter((s) => s.key === "def_sleep");
  }
  return specs;
}

// סיווג מדויק של כל תאריך: יום שישי, שבת, ערב חג, חג (שכמו שבת), חול המועד, חופש או מחלה + צבע הרקע שלו
function getDaySacredClassification(dateOrKey) {
  if (!dateOrKey || dateOrKey === "undated") {
    return {
      isFriday: false,
      isShabbat: false,
      isErevChag: false,
      isChag: false,
      isCholHamoed: false,
      dayStatus: null,
      isVacationDay: false,
      isSickDay: false,
      isNoWorkDay: false,
      isNoTefillinDay: false,
      bgClass: ""
    };
  }
  const d = dateOrKey instanceof Date ? dateOrKey : parseDateKey(String(dateOrKey));
  const dk = dateOrKey instanceof Date ? dateKeyFromDate(d) : String(dateOrKey).slice(0, 10);
  const day = d.getDay();
  const info = getHolidayInfo(dk);
  const nextDk = dateKeyFromDate(addDaysToDate(d, 1));
  const nextInfo = getHolidayInfo(nextDk);

  const isChag = Boolean(info?.yomtov);
  const isCholHamoed = Boolean(!isChag && info?.cholhamoed);
  const isErevChag = Boolean(!isChag && (info?.erevChag || nextInfo?.yomtov));
  const isFridayDay = day === 5;
  const isShabbatDay = day === 6;

  const dayStatus = getDayStatus(dk);
  const isVacationDay = dayStatus === "vacation";
  const isSickDay = dayStatus === "sick";

  // לא עובדים בערב חג, בחג עצמו, ביום שישי, בשבת, ביום חופש וביום מחלה
  // (חופש/מחלה אינם חלק מכאן – הם אישיים לכל משתמש ומטופלים בנפרד, כדי שלא יימחקו אירועי שגרה משותפים מה-DB)
  const isNoWorkDay = Boolean(isFridayDay || isShabbatDay || isErevChag || isChag);
  // לא מניחים תפילין בשבת, בחג (יום טוב) ובחול המועד (ביום חופש/מחלה כן מניחים תפילין!)
  const isNoTefillinDay = Boolean(isShabbatDay || isChag || isCholHamoed);

  let bgClass = "";
  if (isChag) bgClass = "day-bg-chag";
  else if (isCholHamoed) bgClass = "day-bg-chol-hamoed";
  else if (isErevChag) bgClass = "day-bg-erev-chag";
  else if (isShabbatDay) bgClass = "day-bg-shabbat";
  else if (isFridayDay) bgClass = "day-bg-friday";
  const displayStatuses = getDayStatusDisplayList(dk);
  if (!bgClass && displayStatuses.length) {
    bgClass = displayStatuses[0].status === "vacation" ? "day-bg-vacation" : "day-bg-sick";
  }

  return {
    displayStatuses,
    isFriday: isFridayDay,
    isShabbat: isShabbatDay,
    isErevChag,
    isChag,
    isCholHamoed,
    dayStatus,
    isVacationDay,
    isSickDay,
    holidayInfo: info,
    isNoWorkDay,
    isNoTefillinDay,
    bgClass
  };
}

// בדיקה קבועה לפי לוח השנה העברי בלבד (שבת/חג/חול המועד) – עבור יצירת/ניקוי מופעים ב-DB
function shouldSuppressEventBySacredCalendar(ev, dateKey) {
  if (!ev || !dateKey || dateKey === "undated") return false;
  const cls = getDaySacredClassification(dateKey);
  const title = String(ev.title || "").trim();
  if (!title) return false;

  if (cls.isErevChag || cls.isChag || cls.isShabbat) {
    if (isDefaultEvent(ev) && ev.statCategory !== "שינה") return true;
    if (/(^|\s)לצאת(\s|$)|^לצאת|לצאת ל|יציאה לעבודה|נסיעה לעבודה|נסיעה לבית|^עבודה$/i.test(title)) {
      return true;
    }
  }

  if (cls.isNoTefillinDay) {
    if (/(^|\s)להניח(\s|$)|^להניח|תפילין/i.test(title)) {
      return true;
    }
  }

  return false;
}

// בדיקה האם משימה או אירוע אינם רלוונטיים ביום זה (כולל ימי חופש / מחלה, ערב חג, חג, שבת וחול המועד)
function shouldSuppressEventOnDate(ev, dateKey) {
  if (!ev || !dateKey || dateKey === "undated") return false;
  if (shouldSuppressEventBySacredCalendar(ev, dateKey)) return true;

  const cls = getDaySacredClassification(dateKey);
  const title = String(ev.title || "").trim();
  if (!title) return false;

  // ביום חופש או מחלה:
  // מתבטלות המשימות הקבועות של לצאת/לעבוד וכו', ונשארות רק משימות ואירועים מיוחדים שנקבעו לאותו יום + "להניח" (תפילין)
  if (cls.isVacationDay || cls.isSickDay) {
    if (isDefaultEvent(ev) && ev.statCategory !== "שינה") return true;

    const isTefillinTask = /(^|\s)להניח(\s|$)|^להניח|תפילין/i.test(title);
    if (isTefillinTask) {
      return false; // "להניח" נשארת ביום חופש/מחלה (אלא אם זה שבת/חג/חוה"מ שכבר טופל למעלה)
    }

    // ביטול משימות קבועות/חוזרות או משימות עבודה ויציאה לעבודה באותו יום
    const isWorkOrCommuteTitle =
      /(^|\s)לצאת(\s|$)|^לצאת|לצאת ל|יציאה לעבודה|נסיעה לעבודה|נסיעה לבית|^עבודה$|לעבוד|משמרת|התארגנות/i.test(title);
    const isRecurringFixed = Boolean(
      ev.isRecurringInstance ||
      ev.isRecurringParent ||
      ev.parentId ||
      (ev.recurring && ev.recurring !== "none")
    );

    if (isWorkOrCommuteTitle || isRecurringFixed) {
      return true;
    }
  }

  return false;
}

// יום קדוש = שבת או יום טוב (חג שבו אסור במלאכה)
function isSacredDay(date) {
  if (date.getDay() === 6) return true;
  return !!getHolidayInfo(dateKeyFromDate(date))?.yomtov;
}

function getCandleTimeForDate(date) {
  const dk = dateKeyFromDate(date);
  const cls = getDaySacredClassification(dk);
  // בחול המועד (שאינו יום שישי) אין צורך לרשום זמני כניסת ויציאת חג כי מותר לבצע מלאכות
  if (cls.isCholHamoed && !cls.isFriday) return null;
  const info = getHolidayInfo(dk);
  if (info?.candle && (cls.isFriday || cls.isErevChag)) return info.candle;
  if (date.getDay() === 5) return state.cache.shabbat?.[dk]?.candle || null;
  return null;
}

function getHavdalahForDate(date) {
  const dk = dateKeyFromDate(date);
  const cls = getDaySacredClassification(dk);
  // בחול המועד (שאינו שבת) אין צורך לרשום זמני כניסה ויציאה
  if (cls.isCholHamoed && !cls.isShabbat) return null;
  const info = getHolidayInfo(dk);
  if (info?.havdalah && (cls.isShabbat || cls.isChag)) return info.havdalah;
  if (date.getDay() === 6) {
    const fri = addDaysToDate(date, -1);
    return state.cache.shabbat?.[dateKeyFromDate(fri)]?.havdalah || null;
  }
  return null;
}

// מתי קופץ הסיכום היומי ביום מסוים?
//  - יום רגיל: לפי השעה שהוגדרה
//  - ערב שבת/חג: שעה לפני כניסת השבת/החג
//  - שבת/יום טוב אחרון בבלוק: 21:30 (או 10 דקות אחרי צאת השבת אם מאוחר יותר)
//  - שבת/חג באמצע בלוק: אין סיכום
function getSummaryTimingForDate(date) {
  const sacred = isSacredDay(date);
  const tomorrowSacred = isSacredDay(addDaysToDate(date, 1));

  if (sacred) {
    if (tomorrowSacred) return { mode: "none", time: null };
    let mins = 21 * 60 + 30;
    const hav = getHavdalahForDate(date);
    if (hav) mins = Math.max(mins, hav.getHours() * 60 + hav.getMinutes() + 10);
    return { mode: "motzash", time: minutesToTime(Math.min(mins, 23 * 60 + 30)) };
  }

  if (tomorrowSacred) {
    const candle = getCandleTimeForDate(date);
    const base = candle ? candle.getHours() * 60 + candle.getMinutes() : 17 * 60 + 30;
    return { mode: "erev", time: minutesToTime(Math.max(12 * 60, base - 60)), candle };
  }

  return { mode: "normal", time: getDailySummaryTime() };
}
// ---------- דיבור של ג'יחרי באמצעות Web Speech API (window.speechSynthesis • he-IL) ----------
// 10 זמרי מזרחית קלאסיים מתוך singersProfiles.js
const DEFAULT_SINGERS_PROFILES = [
  {
    id: "zohar_argov",
    name: "זוהר ארגוב",
    pitch: 0.80,
    rate: 0.90,
    introPhrase: "יא חביבי, הפרח בגני פורח והגיע הזמן למשימה שלך:"
  },
  {
    id: "margalit_tzanani",
    name: "מרגלית צנעני",
    pitch: 1.15,
    rate: 1.12,
    introPhrase: "מלעונה, תעזבי הכל ותני בראש! הגיע הזמן ל:"
  },
  {
    id: "haim_moshe",
    name: "חיים משה",
    pitch: 0.92,
    rate: 0.95,
    introPhrase: "כל נדריי וכל מילותיי, נשמה, הגיעה השעה ל:"
  },
  {
    id: "jacky_mekaiten",
    name: "ג'קי מקייטן",
    pitch: 0.85,
    rate: 1.08,
    introPhrase: "היידה כולם למחוא כפיים! המענטזת מזכירה שהגיע הזמן ל:"
  },
  {
    id: "ahuva_ozeri",
    name: "אהובה עוזרי",
    pitch: 1.28,
    rate: 0.88,
    introPhrase: "צלצולי פעמונים בתוך הלב, נשמה טהורה, הגיע הזמן ל:"
  },
  {
    id: "ishay_levi",
    name: "ישי לוי",
    pitch: 0.78,
    rate: 0.92,
    introPhrase: "ריקדי אחותי, האחת שלי, הגיע בדיוק הזמן ל:"
  },
  {
    id: "eyal_golan",
    name: "אייל גולן",
    pitch: 1.05,
    rate: 1.04,
    introPhrase: "צליל מיתר שמתנגן, חברים, הגיע הזמן למשימה:"
  },
  {
    id: "shlomi_shabat",
    name: "שלומי שבת",
    pitch: 0.72,
    rate: 0.86,
    introPhrase: "בגלל הרוח ובאהבה גדולה נשמה שלי, הגיע הזמן ל:"
  },
  {
    id: "zion_golan",
    name: "ציון גולן",
    pitch: 0.96,
    rate: 1.10,
    introPhrase: "אהלן וסהלן יא חביבי, אבא שמעון אומר שהגיע הזמן ל:"
  },
  {
    id: "sarit_hadad",
    name: "שרית חדד",
    pitch: 1.24,
    rate: 1.15,
    introPhrase: "יאללה לך הביתה מוטי, חגיגה ביומן! הגיע הזמן ל:"
  }
];

function getSingersProfilesList() {
  return (typeof window !== "undefined" && Array.isArray(window.SINGERS_PROFILES) && window.SINGERS_PROFILES.length)
    ? window.SINGERS_PROFILES
    : DEFAULT_SINGERS_PROFILES;
}

const GIHARI_VOICE_PRESETS = {};
getSingersProfilesList().forEach((s) => {
  GIHARI_VOICE_PRESETS[s.id] = {
    ...s,
    label: `🎤 ${s.name}`,
    artist: s.name
  };
});

// תאימות לאחור למפתחות קודמים אם נשמרו ב-localStorage
const LEGACY_SINGER_ID_MAP = {
  zohar: "zohar_argov",
  margalit: "margalit_tzanani",
  ahuva: "ahuva_ozeri",
  daklon: "haim_moshe",
  teimani: "zion_golan",
  classic: "eyal_golan",
  grandpa: "shlomi_shabat",
  chipmunk: "sarit_hadad"
};

let gihariVoice = null;
function loadVoices() {
  if (!("speechSynthesis" in window)) return;
  const voices = speechSynthesis.getVoices() || [];
  const heVoices = voices.filter((v) => v.lang && v.lang.toLowerCase().startsWith("he"));
  gihariVoice =
    heVoices.find((v) => /avri|male|natural|wavenet|neural|carmit|asaf/i.test(v.name)) ||
    heVoices.find((v) => /google|microsoft|enhanced/i.test(v.name)) ||
    heVoices[0] ||
    null;
}
if ("speechSynthesis" in window) window.speechSynthesis.onvoiceschanged = loadVoices;

const GIHARI_VOICE_PREVIEW_TEXT = "בדיקת סאונד גיחרי אחת שתיים אחת שתיים";

function resolveSingerId(rawKey) {
  if (!rawKey) return "zohar_argov";
  const mapped = LEGACY_SINGER_ID_MAP[rawKey] || rawKey;
  return GIHARI_VOICE_PRESETS[mapped] ? mapped : "zohar_argov";
}

function getGihariVoiceKey() {
  try {
    const raw = state?.settings?.gihariVoice || localStorage.getItem("bnapp_gihari_voice");
    return resolveSingerId(raw);
  } catch {}
  return "zohar_argov";
}

function getGihariVoicePreset(overrideKey = null) {
  const key = overrideKey ? resolveSingerId(overrideKey) : getGihariVoiceKey();
  return GIHARI_VOICE_PRESETS[key] || GIHARI_VOICE_PRESETS.zohar_argov;
}

function applyGihariFlavor(text, flavor, isPreview = false) {
  if (!text) return "";
  if (isPreview) return String(text);
  if (!flavor || flavor === "none") return String(text);
  const out = String(text).replace(/ג(?!['׳])/g, "ג'");
  const singer = getGihariVoicePreset(flavor);
  if (singer && singer.introPhrase && !out.startsWith(singer.introPhrase)) {
    return `${singer.introPhrase} ${out}`;
  }
  return out;
}

function pushGihariVoiceToNative() {
  if (!hasNativeAndroidBridge()) return;
  const key = getGihariVoiceKey();
  const p = getGihariVoicePreset(key);
  try {
    if (typeof window.AndroidBridge.setVoicePresetKey === "function") {
      window.AndroidBridge.setVoicePresetKey(key);
    }
    if (typeof window.AndroidBridge.setVoiceStyle === "function") {
      window.AndroidBridge.setVoiceStyle(p.pitch, p.rate, true);
    }
  } catch {}
}

// מרכיב את משפט ההתראה המדויק: [introPhrase] + [שם המשימה]
function getCoolGihariAlertLine(titleText, voiceKeyOverride = null) {
  const clean = (titleText || "אירוע ביומן").trim();
  const preset = getGihariVoicePreset(voiceKeyOverride);
  if (clean.startsWith(preset.introPhrase)) return clean;
  return `${preset.introPhrase} ${clean}`;
}

let _isVoicePlaying = false;
let _voiceFallbackTimer = null;

function playAudioTtsFallback(spokenText, preset, finishPlayback) {
  try {
    const audio = typeof getBgAudioPlayer === "function" ? getBgAudioPlayer() : new Audio();
    const cleanQ = String(spokenText || "").slice(0, 190);
    const ttsUrl = `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=iw&client=tw-ob&q=${encodeURIComponent(cleanQ)}`;
    audio.onended = () => finishPlayback();
    audio.onerror = () => finishPlayback();
    audio.src = ttsUrl;
    try {
      audio.preservesPitch = false;
      audio.mozPreservesPitch = false;
      audio.webkitPreservesPitch = false;
      const rate = Math.max(0.7, Math.min(1.4, Number(preset?.rate) || 1.0));
      audio.defaultPlaybackRate = rate;
      audio.playbackRate = rate;
    } catch {}
    audio.volume = 1.0;
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => finishPlayback());
    }
  } catch {
    finishPlayback();
  }
}

// מנוע הקראה: מנסה תחילה את window.speechSynthesis (he-IL), ואם המכשיר/WebView חוסם או חסר קול עברי – עובר אוטומטית להקראת אודיו חיה
function playGihariVoiceWithPreset(rawText, presetKey = null, opts = {}) {
  const effectiveKey = presetKey ? resolveSingerId(presetKey) : getGihariVoiceKey();
  const preset = getGihariVoicePreset(effectiveKey);
  const isPreview = Boolean(opts.isPreview);
  const onEnded = typeof opts.onEnded === "function" ? opts.onEnded : null;

  let spokenText;
  if (isPreview) {
    const sampleTask = rawText && rawText !== GIHARI_VOICE_PREVIEW_TEXT ? rawText : GIHARI_VOICE_PREVIEW_TEXT;
    spokenText = `${preset.introPhrase} ${sampleTask}`;
  } else {
    const cleanTask = String(opts.taskTitle || rawText || "משימה ביומן").trim();
    spokenText = cleanTask.startsWith(preset.introPhrase)
      ? cleanTask
      : `${preset.introPhrase} ${cleanTask}`;
  }

  if (!isPreview && typeof getEffectiveSoundMode === "function" && getEffectiveSoundMode() !== "ring") {
    if (onEnded) onEnded();
    return;
  }
  // כשנבחר "צליל הודעה" או "צלצול טלפון רגיל" – ג'יחרי לא מדבר בהתראות כלל!
  if (!isPreview && typeof getAlertSoundType === "function" && getAlertSoundType() !== "gihari_custom") {
    if (onEnded) onEnded();
    return;
  }

  if (_voiceFallbackTimer) {
    clearTimeout(_voiceFallbackTimer);
    _voiceFallbackTimer = null;
  }

  _isVoicePlaying = true;
  let finished = false;
  const finishPlayback = () => {
    if (finished) return;
    finished = true;
    if (_voiceFallbackTimer) {
      clearTimeout(_voiceFallbackTimer);
      _voiceFallbackTimer = null;
    }
    _isVoicePlaying = false;
    if (onEnded) onEnded();
  };

  // עדיפות ראשונה בתזכורות קוליות: קול שאולי (Tailscale HTTPS) אם מופעל ויש טוקן, עם גיבוי אוטומטי מלא למנוע המובנה
  if (!isPreview && window.ShauliTts && typeof window.ShauliTts.isActive === "function" && window.ShauliTts.isActive() && navigator.onLine !== false) {
    const cleanTaskOnly = String(opts.taskTitle || rawText || "משימה ביומן").trim();
    const shauliLine = `תזכורת, ${cleanTaskOnly}`;
    window.ShauliTts.speak(shauliLine, {
      onEnded: () => finishPlayback(),
      onError: () => {
        if (finished || !_isVoicePlaying) return;
        playAudioTtsFallback(spokenText, preset, finishPlayback);
      }
    });
    return true;
  }

  // אם קיים גשר אנדרואיד עם פונקציית TTS מובנית
  if (hasNativeAndroidBridge() && typeof window.AndroidBridge.speakHebrew === "function") {
    try {
      window.AndroidBridge.speakHebrew(spokenText, Number(preset.pitch) || 1.0, Number(preset.rate) || 1.0);
      setTimeout(finishPlayback, 4500);
      return null;
    } catch {}
  }

  try {
    if ("speechSynthesis" in window) {
      loadVoices();
      const startSpeechNow = () => {
        if (finished || !_isVoicePlaying) return;
        try {
          if (typeof window.speechSynthesis.resume === "function") {
            window.speechSynthesis.resume();
          }
          const utter = new SpeechSynthesisUtterance(spokenText);
          utter.lang = "he-IL";
          utter.pitch = Number(preset.pitch) || 1.0;
          utter.rate = Number(preset.rate) || 1.0;
          utter.volume = 1.0;
          if (gihariVoice) {
            utter.voice = gihariVoice;
          }
          let startedSpeaking = false;
          utter.onstart = () => {
            startedSpeaking = true;
            if (_voiceFallbackTimer) {
              clearTimeout(_voiceFallbackTimer);
              _voiceFallbackTimer = null;
            }
          };
          utter.onend = () => finishPlayback();
          utter.onerror = () => {
            if (!startedSpeaking && _isVoicePlaying && !finished) {
              playAudioTtsFallback(spokenText, preset, finishPlayback);
            } else {
              finishPlayback();
            }
          };

          // אם תוך 850ms מנוע ה-TTS של המכשיר לא התחיל לדבר (נפוץ ב-Samsung TTS ללא עברית או ב-WebView אחרי טיימר) – עוברים אוטומטית לנגן האודיו!
          _voiceFallbackTimer = setTimeout(() => {
            if (!startedSpeaking && !window.speechSynthesis.speaking && _isVoicePlaying && !finished) {
              try { window.speechSynthesis.cancel(); } catch {}
              playAudioTtsFallback(spokenText, preset, finishPlayback);
            }
          }, 850);

          window.speechSynthesis.speak(utter);
        } catch {
          playAudioTtsFallback(spokenText, preset, finishPlayback);
        }
      };

      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
        setTimeout(startSpeechNow, 60);
      } else {
        startSpeechNow();
      }
      return true;
    }
  } catch (e) {
    console.warn("speechSynthesis error:", e);
  }

  playAudioTtsFallback(spokenText, preset, finishPlayback);
  return null;
}

function stopGihariVoicePreview() {
  _isVoicePlaying = false;
  if (_voiceFallbackTimer) {
    clearTimeout(_voiceFallbackTimer);
    _voiceFallbackTimer = null;
  }
  try {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  } catch {}
  try { window.ShauliTts?.stop(); } catch {}
  try {
    if (_bgAudioEl && !_isAlarmRinging) {
      _bgAudioEl.pause();
    }
  } catch {}
  if (hasNativeAndroidBridge() && !_isAlarmRinging) {
    try {
      if (typeof window.AndroidBridge.stopSystemSoundPreview === "function") {
        window.AndroidBridge.stopSystemSoundPreview();
      }
    } catch {}
  }
}

function gihariSpeak(text) {
  if (!text) return;
  if (typeof getEffectiveSoundMode === "function" && getEffectiveSoundMode() !== "ring") return;
  playGihariVoiceWithPreset(text, getGihariVoiceKey(), { isPreview: false, taskTitle: text });
}

// כפתור "השמע דוגמה" – מקריא משפט לדוגמה עם הפרופיל שנבחר באמצעות window.speechSynthesis (he-IL)
function previewGihariVoice(key) {
  const effectiveKey = key ? resolveSingerId(key) : getGihariVoiceKey();
  const preset = getGihariVoicePreset(effectiveKey);
  playGihariVoiceWithPreset(GIHARI_VOICE_PREVIEW_TEXT, effectiveKey, { isPreview: true });
  showToast(`🎙️ ${preset.name}: "${preset.introPhrase} ${GIHARI_VOICE_PREVIEW_TEXT}"`, 3500);
}

async function selectSingerProfile(rawKey, playSample = false) {
  const key = resolveSingerId(rawKey);
  state.settings.gihariVoice = key;
  try { localStorage.setItem("bnapp_gihari_voice", key); } catch {}
  renderGihariVoiceSelector();
  pushGihariVoiceToNative();
  if (playSample) {
    previewGihariVoice(key);
  }
  try { await update(ref(db, "settings"), { gihariVoice: key }); } catch {}
}

function renderGihariVoiceSelector() {
  const current = getGihariVoiceKey();
  const currentPreset = getGihariVoicePreset(current);
  const profiles = getSingersProfilesList();

  const selectEl = el("gihariSingerSelect");
  if (selectEl) {
    selectEl.innerHTML = profiles
      .map(
        (s) =>
          `<option value="${s.id}"${s.id === current ? " selected" : ""}>🎤 ${s.name} (pitch: ${s.pitch}, rate: ${s.rate})</option>`
      )
      .join("");
    selectEl.value = current;
    selectEl.onchange = () => {
      selectSingerProfile(selectEl.value, true);
    };
  }

  const introPreviewEl = el("gihariSingerIntroPreview");
  if (introPreviewEl && currentPreset) {
    introPreviewEl.textContent = `💬 משפט פתיח (${currentPreset.name}): "${currentPreset.introPhrase} [שם המשימה]"`;
  }

  const box = el("gihariVoiceSelector");
  if (box) {
    box.innerHTML = profiles
      .map(
        (s) =>
          `<button type="button" class="ghost-pill${s.id === current ? " active" : ""}" data-voice="${s.id}">🎤 ${s.name}</button>`
      )
      .join("");
    box.querySelectorAll("[data-voice]").forEach((btn) => {
      btn.onclick = () => {
        selectSingerProfile(btn.dataset.voice, true);
      };
    });
  }

  const prev = el("btnGihariVoicePreview");
  if (prev) prev.onclick = () => previewGihariVoice(getGihariVoiceKey());
  const stopBtn = el("btnGihariVoiceStop");
  if (stopBtn) {
    stopBtn.onclick = () => {
      stopGihariVoicePreview();
      stopAlarmLoop();
    };
  }
}

function wrapGihariHumor(html) {
  const families = [
    ["סגור אחי, עליי. 😎", "לגמרי, מטפל בזה בשקט. 🧘‍♂️", "קיבלתי, ממשיך לעבוד. 😉"],
    ["אם זה לא יעבוד, תקלל אותי בצדק. 😂", "שנייה, בודק… 🤖", "אל תספר לאף אחד שאני יותר מסודר ממך. 🤫"],
    ["וואלה בלי העזרה שלי היית הולך לאיבוד ביומן. 🔥", "הפעם אני מסדר. 😏", "בפעם הבאה תביא גם בורקס. 😜"],
    ["לוגיסטית זו הייתה בקשה חכמה. 📊", "שיקללתי דחיפות, עומס ומשך. 🧠", "התאמתי את זה בין העומס שלך. 💡"]
  ];
  const fam = families[Math.floor(Math.random() * families.length)];
  const line = fam[Math.floor(Math.random() * fam.length)];
  return `${line}<br>${html}`;
}

function showToast(text = "בוצע", durationMs = 2500) {
  const t = el("toast");
  if (!t) return;
  t.textContent = text;
  t.classList.remove("hidden");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => t.classList.add("hidden"), durationMs);
}

const CUSTOM_BG_VARS = ["--bg-grad", "--accent", "--accent-2", "--accent-soft", "--glow-a", "--glow-b"];

function clearCustomBgVars() {
  CUSTOM_BG_VARS.forEach((v) => document.body.style.removeProperty(v));
}

function applyBackground(bg) {
  // הסרת כל bg-* בלי לגעת בשאר המחלקות (dark וכו')
  Array.from(document.body.classList).forEach((cls) => {
    if (cls.startsWith("bg-")) document.body.classList.remove(cls);
  });
  clearCustomBgVars();

  // הוספת הרקע החדש
  document.body.classList.add("bg-" + bg);

  // שמירה
  localStorage.setItem("appBackground", bg);

  // סימון כפתור פעיל
  document.querySelectorAll("#bgSelector button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.bg === String(bg));
  });
}

// צבע מותאם אישית – כל גוון שהמשתמש בוחר (נבנה ממנו גרדיאנט וצבעי הדגשה)
function applyCustomBackground(hex) {
  if (!hex) return;
  Array.from(document.body.classList).forEach((cls) => {
    if (cls.startsWith("bg-")) document.body.classList.remove(cls);
  });
  document.body.classList.add("bg-custom");
  const s = document.body.style;
  s.setProperty("--bg-grad", `linear-gradient(160deg, ${hex} 0%, color-mix(in srgb, ${hex} 58%, #000) 55%, color-mix(in srgb, ${hex} 24%, #000) 100%)`);
  s.setProperty("--accent", `color-mix(in srgb, ${hex} 80%, #000)`);
  s.setProperty("--accent-2", `color-mix(in srgb, ${hex} 55%, #7c3aed)`);
  s.setProperty("--accent-soft", `color-mix(in srgb, ${hex} 18%, transparent)`);
  s.setProperty("--glow-a", `color-mix(in srgb, ${hex} 40%, transparent)`);
  s.setProperty("--glow-b", `color-mix(in srgb, ${hex} 28%, transparent)`);
  try {
    localStorage.setItem("appBackground", "custom");
    localStorage.setItem("appBackgroundHex", hex);
  } catch {}
  document.querySelectorAll("#bgSelector button").forEach((btn) => btn.classList.remove("active"));
}


const savedBg = localStorage.getItem("appBackground");
const savedBgHex = localStorage.getItem("appBackgroundHex");
if (savedBg === "custom" && savedBgHex) applyCustomBackground(savedBgHex);
else applyBackground(savedBg || "1");

// ===============================
// סוג כתב (נשמר במכשיר)
// ===============================
function applyFont(font) {
  const f = font || "heebo";
  document.body.setAttribute("data-font", f);
  try { localStorage.setItem("appFont", f); } catch {}
  document.querySelectorAll("#fontSelector button").forEach((b) => {
    b.classList.toggle("active", b.dataset.font === f);
  });
  const fontNameEl = document.getElementById("fontCurrentName");
  const activeFontBtn = document.querySelector("#fontSelector button.active");
  if (fontNameEl && activeFontBtn) fontNameEl.textContent = activeFontBtn.textContent.trim();
}
applyFont(localStorage.getItem("appFont"));
const fontSelectorEl = document.getElementById("fontSelector");
if (fontSelectorEl) {
  fontSelectorEl.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b && b.dataset.font) applyFont(b.dataset.font);
  });
}

// ===============================
// BG SELECTOR – FIX (REAL)
// ===============================
const bgSelector = document.getElementById("bgSelector");

if (bgSelector) {
  bgSelector.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;

    const bg = btn.dataset.bg;
    if (!bg) return;

    applyBackground(bg);
  });
}


// ===============================
// חלוניות בחירה (רקע / כתב) – נפתחות רק בלחיצה על ✏️ בהגדרות
// ===============================
(function initPickerModals() {
  const bind = (btnId, modalId) => {
    const btn = document.getElementById(btnId);
    const modal = document.getElementById(modalId);
    if (!btn || !modal) return;
    btn.addEventListener("click", () => modal.classList.remove("hidden"));
    modal.querySelectorAll("[data-close-picker]").forEach((x) =>
      x.addEventListener("click", () => modal.classList.add("hidden"))
    );
  };
  bind("btnEditBg", "bgPickerModal");
  bind("btnEditFont", "fontPickerModal");

  // בחירת ערכה / כתב סוגרת את החלונית
  const closeSoon = (modalId) => setTimeout(() => document.getElementById(modalId)?.classList.add("hidden"), 180);
  document.getElementById("bgSelector")?.addEventListener("click", (e) => {
    if (e.target.closest("button")) closeSoon("bgPickerModal");
  });
  document.getElementById("fontSelector")?.addEventListener("click", (e) => {
    if (e.target.closest("button")) closeSoon("fontPickerModal");
  });

  const colorInput = document.getElementById("customBgColor");
  if (colorInput) {
    const savedHex = localStorage.getItem("appBackgroundHex");
    if (savedHex) colorInput.value = savedHex;
    colorInput.addEventListener("input", () => applyCustomBackground(colorInput.value));
  }
})();

const btnDisableNotif = document.getElementById("btnDisableNotifications");

if (btnDisableNotif) {
  btnDisableNotif.onclick = () => {
    localStorage.setItem("notificationsEnabled", "false");
    state.ui.notificationsGranted = false;
    if (hasNativeAndroidBridge()) {
      try { window.AndroidBridge.setNotificationsEnabled(false); } catch (e) {}
    }
    if (typeof stopAlarmLoop === "function") stopAlarmLoop();
    if (typeof stopKeepAliveAudio === "function") stopKeepAliveAudio();
    showToast("🔕 התראות כובו – לא יופעלו התראות עד להפעלה מחדש", 3500);
  };
}


// =========================
// Conflict detection helpers
// =========================

function timeToMinutes(t) {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function isEndBeforeStart(start, end) {
  if (!start || !end) return false;
  return timeToMinutes(end) <= timeToMinutes(start);
}

function getEventRangeMinutes(ev) {
  if (!ev || !ev.startTime) return null;
  const start = timeToMinutes(ev.startTime);
  if (!Number.isFinite(start)) return null;
  let end = ev.endTime ? timeToMinutes(ev.endTime) : null;
  if (!Number.isFinite(end)) {
    const dur = Number(ev.duration);
    end = start + (Number.isFinite(dur) && dur > 0 ? dur : 30);
  }
  return { start, end };
}

function eventsOverlap(a, b) {
  const ra = getEventRangeMinutes(a);
  const rb = getEventRangeMinutes(b);
  if (!ra || !rb) return false;

  // חפיפה קיימת רק כשיש זמן משותף בפועל (> 0 דקות); אירועים צמודים (endA === startB) אינם חופפים
  return ra.start < rb.end && rb.start < ra.end;
}

function isRelevantByOwner(existingOwner, newOwner) {
  if (existingOwner === "shared" || newOwner === "shared") return true;
  return existingOwner === newOwner;
}

function findConflicts(dateKey, newEvent, excludeId = null) {
  const dayEvents = state.cache.events[dateKey] || {};
  const conflicts = [];

  Object.entries(dayEvents).forEach(([id, ev]) => {
    if (!ev) return;
    if (excludeId && id === excludeId) return;
    if (isDefaultEvent(ev)) return;
    if (ev.completed || ev.completedAt) return;
    if (typeof shouldHideRecurringParentOnDate === "function" && shouldHideRecurringParentOnDate(ev, id, dateKey, dayEvents)) return;
    if (!isRelevantByOwner(ev.owner, newEvent.owner)) return;
    if (!eventsOverlap(ev, newEvent)) return;

    conflicts.push({ id, ...ev });
  });

  return conflicts;
}

// =========================
// Calendar render
// =========================
function isSelsText(str) {
  return /sels/i.test(String(str || ""));
}

function isSelsEvent(ev) {
  if (!ev) return false;
  return /sels/i.test(`${ev.title || ""} ${ev.description || ""} ${ev.goalTitle || ""}`);
}

function shouldHideRecurringParentOnDate(ev, id, dateKey, dayEventsObj) {
  if (!ev) return false;
  if (shouldSuppressEventOnDate(ev, dateKey)) return true;
  if (!ev.isRecurringParent) return false;
  const eventsOnDay = dayEventsObj || state.cache.events?.[dateKey] || {};
  if (eventsOnDay[`${id}_${dateKey}`]) return true;
  if (Array.isArray(ev.excludedDates) && ev.excludedDates.includes(dateKey)) return true;
  return false;
}

// מנוע זיהוי אייקונים חכמים ומשעשעים למשימות ואירועים בלוח השנה
function getSmartFunnyEventIcon(ev) {
  if (!ev) return "📌";
  const text = `${ev.title || ""} ${ev.description || ""} ${ev.goalTitle || ""}`.toLowerCase();

  // 0. קטגוריית SELS -> אייקון של מעלית 🛗
  if (/sels/i.test(text)) {
    return "🛗";
  }

  // 1. ניקיון, שטיפה, ספונג'ה, אבק, סדר -> מנקה אתיופית עם מטאטא 😂
  if (/(ניקיון|לנקות|נקיון|שטיפה|לשטוף|ספונג|אבק|לטאטא|שואב|לשאוב|אקונומיקה|חלונות|שירותים|מנקה|קרצוף|פאנלים|לסדר את הבית|סידור הבית)/i.test(text)) {
    return "👩🏿‍🦱🧹";
  }
  // 2. כביסה, קיפול, גיהוץ
  if (/(כביסה|מכונת כביסה|לקפל|קיפול|מייבש|לגהץ|גיהוץ|אטבים)/i.test(text)) {
    return "👩🏿‍🦱🧺";
  }
  // 3. כלים ומדיח
  if (/(כלים|מדיח|כיור)/i.test(text)) {
    return "🧽";
  }
  // 4. זבל ואשפה
  if (/(זבל|אשפה|להוריד את הפח|פח זבל|מיחזור|בקבוקים)/i.test(text)) {
    return "🗑️";
  }
  // 5. שיפוצניק / משימות הנדימן לגברים (לתלות, להדביק, לקדוח, לתקן, להרכיב וכו')
  if (/(לתלות|להדביק|לקדוח|להרכיב|לפרק|לתקן|תיקון|שיפוץ|מדף|תמונה|ברגים|בורג|דיבל|מקדחה|פטיש|מברגה|אינסטלצ|סתימה|נזילה|ברז|חשמל|נורה|מנורה|מזגן|פילטר|לצבוע|צביעה|שפכטל|סיליקון|ארון|שידה|איקאה|הנדימן)/i.test(text)) {
    return "👷🏾‍♂️🛠️";
  }
  // 6. שיחות וטלפונים (שיחה עם X, להתקשר, טלפון, לצלצל)
  if (/(שיחה|להתקשר|טלפון|לצלצל|לחזור ל|לדבר עם|פלאפון|חיוג)/i.test(text)) {
    return "📞";
  }
  // 7. הודעות, וואטסאפ, מיילים
  if (/(וואטסאפ|ווצאפ|whatsapp|הודעה|לשלוח|סמס|מייל|אימייל)/i.test(text)) {
    return "💬";
  }
  // 8. קניות וסופר
  if (/(סופר|קניות|לקנות|רמי לוי|שופרסל|יוחננוף|אושר עד|ויקטורי|קרפור|מכולת|ירקן|קצב|מאפייה|חלב|לחם)/i.test(text)) {
    return "🛒";
  }
  // 9. שופינג, קניון, חבילות ודואר
  if (/(חבילה|דואר|משלוח|איסוף)/i.test(text)) {
    return "📦";
  }
  if (/(שופינג|קניון|בגדים|זארה|שיין|shein|עליאקספרס|אמזון|נעליים)/i.test(text)) {
    return "🛍️";
  }
  // 10. כסף, תשלומים, בנק, חשבונות ובירוקרטיה -> כסף עף 💸
  if (/(לשלם|תשלום|בנק|העברה|ביט|פייבוקס|ארנונה|חשבונית|מס הכנסה|ביטוח|משכנתא|שכירות|כסף|משכורת|רואה חשבון|דוח|קנס|טופס|חוזה|אגרה)/i.test(text)) {
    return "💸";
  }
  // 11. כושר, אימון וספורט
  if (/(אימון|כושר|חדר כושר|מכון|ריצה|לרוץ|הליכה|פילאטיס|יוגה|שחייה|כדורגל|כדורסל|משקולות|ספורט|חיטוב)/i.test(text)) {
    return ev.owner === "nana" ? "🧘🏻‍♀️" : "🏋️‍♂️";
  }
  // 12. טיפוח, לק, תספורת, מספרה
  if (/(לק|ציפורניים|מניקור|פדיקור|גבות|שעווה|לייזר|קוסמטיקאית|פן|החלקה|איפור)/i.test(text)) {
    return "💅";
  }
  if (/(תספורת|ספר|מספרה|זקן|דירוג)/i.test(text)) {
    return ev.owner === "nana" ? "💇‍♀️" : "💈";
  }
  // 13. רופא, שיניים, בדיקות, תרופות
  if (/(שיניים|שיננית|אורתודנט|סתימה בשן)/i.test(text)) {
    return "🦷";
  }
  if (/(רופא|תור ל|מרפאה|בדיקה|בדיקת דם|קופת חולים|בית חולים|אולטרסאונד|פיזיותרפיה|בית מרקחת|תרופה|כדור|מרשם)/i.test(text)) {
    return "🩺";
  }
  // 14. רכב, מוסך, טסט, דלק
  if (/(דלק|לתדלק|תחנת דלק)/i.test(text)) {
    return "⛽";
  }
  if (/(רכב|אוטו|מוסך|טסט|טיפול לרכב|שטיפת רכב|פנצ'ר|צמיגים|חניה)/i.test(text)) {
    return "🚗";
  }
  // 15. טיסות, חופשות, מלון
  if (/(טיסה|נתב"ג|דרכון|חו"ל)/i.test(text)) {
    return "✈️";
  }
  if (/(חופשה|מלון|צימר|נופש|אילת|ים המלח|בריכה|ים)/i.test(text)) {
    return "🏖️";
  }
  // 16. בישולים, אוכל, מסעדות ודייטים
  if (/(לבשל|בישול|להכין אוכל|אפייה|לאפות|עוגה|חלות|סירים|מטבח)/i.test(text)) {
    return "👩🏽‍🍳";
  }
  if (/(דייט|מסעדה|בית קפה|סושי|פיצה|המבורגר|על האש|מנגל|בראנץ|ארוחת ערב|קפה)/i.test(text)) {
    return "🥂";
  }
  // 17. אירועים, חתונות, ימי הולדת, מתנות
  if (/(יום הולדת|יומולדת|מזל טוב)/i.test(text)) {
    return "🎂";
  }
  if (/(חתונה|חינה|אירוסין|בר מצווה|בת מצווה|ברית|אירוע|מסיבה)/i.test(text)) {
    return "💃";
  }
  if (/(מתנה|פרחים|זר)/i.test(text)) {
    return "🎁";
  }
  // 18. תפילה, תורה, לימודים, מקווה
  if (/(תפילה|בית כנסת|מניין|שחרית|מנחה|ערבית|תהילים|שיעור תורה|כולל|רב)/i.test(text)) {
    return "🕍";
  }
  if (/(מקווה|הפרשת חלה|נרות שבת)/i.test(text)) {
    return "🕯️";
  }
  if (/(לימוד|ללמוד|שיעור|מבחן|קורס|הרצאה|עבודה סמינריונית)/i.test(text)) {
    return "📚";
  }
  // 19. עבודה, פגישות, זום
  if (/(פגישה|ישיבה|זום|zoom|משרד|לקוח|פרויקט|מצגת|ראיון|משמרת)/i.test(text)) {
    return "💼";
  }
  // 20. משפחה, הורים
  if (/(אמא|אבא|הורים|סבתא|סבא|משפחה|אחים|ארוחת שישי|שבת אצל)/i.test(text)) {
    return "👨‍👩‍👧";
  }
  // 21. זוגיות, אהבה, סרט, ספא
  if (/(סרט|קולנוע|נטפליקס)/i.test(text)) {
    return "🍿";
  }
  if (/(מסאז|עיסוי|ספא)/i.test(text)) {
    return "💆‍♂️";
  }
  if (/(זוגי|אהבה|רומנטי)/i.test(text)) {
    return "❤️";
  }
  if (/(שנ"צ|שנצ|לישון|מנוחה|תנומה)/i.test(text)) {
    return "😴";
  }

  return ev.type === "task" ? "📌" : "🗓️";
}

function renderCalendar() {
  const grid = el("calendarGrid");
  if (!grid) return;
  grid.innerHTML = "";

  const currentMonthDate = state.currentDate;
  const year = currentMonthDate.getFullYear();
  const month = currentMonthDate.getMonth();

  ensureYearHolidays(year);

  preloadShabbatForVisibleMonth();

  preloadDefaultEventsForVisibleMonth();

  const firstDayOfMonth = new Date(year, month, 1);
  const startDay = firstDayOfMonth.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();
  const today = new Date();

  el("gregMonthLabel").textContent = firstDayOfMonth.toLocaleDateString("he-IL", { month: "long", year: "numeric" });
  el("hebrewMonthLabel").textContent = getHebrewMonthYearLabel(firstDayOfMonth) || "";

// חישוב כמה תאים באמת צריך (4–6 שבועות)
const totalCells = Math.ceil((startDay + daysInMonth) / 7) * 7;
  for (let cellIndex = 0; cellIndex < totalCells; cellIndex++) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "day-cell";

    let dayNum;
    let cellDate;
    let outside = false;

    if (cellIndex < startDay) {
      dayNum = prevMonthDays - startDay + cellIndex + 1;
      cellDate = new Date(year, month - 1, dayNum);
      outside = true;
    } else if (cellIndex >= startDay + daysInMonth) {
      dayNum = cellIndex - startDay - daysInMonth + 1;
      cellDate = new Date(year, month + 1, dayNum);
      outside = true;
    } else {
      dayNum = cellIndex - startDay + 1;
      cellDate = new Date(year, month, dayNum);
    }

    const dateKey = dateKeyFromDate(cellDate);
    const heb = formatHebrewDate(cellDate);
    const holiday = state.cache.holidays[dateKey];
    const events = state.cache.events[dateKey] || {};

    const realEvents = Object.entries(events)
      .filter(
        ([eid, ev]) =>
          ev &&
          !isDefaultEvent(ev) &&
          !shouldHideRecurringParentOnDate(ev, eid, dateKey, events) &&
          matchesQuickOwnerFilter(ev, state.ui.calendarOwnerFilter || "all", dateKey)
      )
      .map(([, ev]) => ev)
      .sort(compareEventsByTimeAndContainment);
    
    const header = document.createElement("div");
    header.className = "day-header";

    const dayNumEl = document.createElement("div");
    dayNumEl.className = "day-num";
    dayNumEl.textContent = dayNum;

    const hebEl = document.createElement("div");
    hebEl.className = "day-hebrew";
    const hebDay = hasHebcal()
      ? new window.Hebcal.HDate(cellDate).getDate()
      : null;

    hebEl.textContent = hebDay ? toHebrewNumeral(hebDay) : "";

    header.appendChild(dayNumEl);
    header.appendChild(hebEl);
    cell.appendChild(header);

    // סיווג היום וצביעת רקע התא בצבע מיוחד (שישי / שבת / ערב חג / חג / חול המועד)
    const dayCls = getDaySacredClassification(cellDate);
    if (dayCls.bgClass) {
      cell.classList.add(dayCls.bgClass);
    }

    // כניסת/יציאת שבת וחג – שורה קומפקטית שתמיד נכנסת בתוך התא (לפני שם החג)
    const sacredDay = isSacredDay(cellDate);
    if (sacredDay) cell.classList.add("day-sacred");

    let shabbatLabel = null;
    let fridayForTimes = null;
    if (isFriday(cellDate)) {
      shabbatLabel = "ערב שבת";
      fridayForTimes = new Date(cellDate);
    } else if (isShabbat(cellDate)) {
      shabbatLabel = "שבת";
      fridayForTimes = new Date(cellDate);
      fridayForTimes.setDate(fridayForTimes.getDate() - 1);
    }

    const timesStack = document.createElement("div");
    timesStack.className = "day-times-stack";
    const refreshTimesStack = () => {
      timesStack.innerHTML = "";
      // בחול המועד (שאינו שישי או שבת) לא מציגים זמני כניסה ויציאה כי מותר לבצע מלאכות
      if (dayCls.isCholHamoed && !dayCls.isFriday && !dayCls.isShabbat) {
        timesStack.style.display = "none";
        return;
      }
      const candleT = getCandleTimeForDate(cellDate);
      const havT = getHavdalahForDate(cellDate);
      if (candleT) {
        const p = document.createElement("div");
        p.className = "day-time-pill entry";
        p.textContent = `🕯️ ${formatTimeHM(candleT)}`;
        p.title = "כניסת שבת/חג";
        timesStack.appendChild(p);
      }
      if (havT) {
        const p = document.createElement("div");
        p.className = "day-time-pill exit";
        p.textContent = `✨ ${formatTimeHM(havT)}`;
        p.title = "יציאת שבת/חג";
        timesStack.appendChild(p);
      }
      timesStack.style.display = timesStack.childElementCount ? "flex" : "none";
    };
    refreshTimesStack();
    cell.appendChild(timesStack);

    if (fridayForTimes && !timesStack.childElementCount) {
      ensureShabbatForWeek(fridayForTimes).then(() => refreshTimesStack());
    }

    if (holiday || dayCls.isErevChag) {
      const holidayEl = document.createElement("div");
      const hName = holiday ? holiday.name : "ערב חג";
      holidayEl.className =
        "day-holiday" +
        (dayCls.isChag ? " yomtov" : "") +
        (dayCls.isCholHamoed ? " chol-hamoed" : "") +
        (dayCls.isErevChag ? " erev-chag" : "");
      holidayEl.textContent = hName;
      cell.title = holiday?.names ? holiday.names.join(" • ") : hName;
      cell.appendChild(holidayEl);
    }

    (dayCls.displayStatuses || []).forEach((st) => {
      const statusEl = document.createElement("div");
      statusEl.className = "day-holiday " + (st.status === "vacation" ? "day-status-pill-vacation" : "day-status-pill-sick");
      const isMine = st.owner === state.currentUser;
      const ownerSuffix = isMine ? "" : ` (${DAY_STATUS_OWNER_NAMES[st.owner] || ""})`;
      statusEl.textContent = (st.status === "vacation" ? "🏖️ חופש" : "🤒 מחלה") + ownerSuffix;
      cell.appendChild(statusEl);
    });

    if (hasDutyFlagOnDate(dateKey)) {
      const dutyEl = document.createElement("div");
      dutyEl.className = "day-holiday day-status-pill-duty";
      dutyEl.textContent = state.currentUser === "nana" ? "🛡️ תורן (בנימין)" : "🛡️ תורן";
      cell.appendChild(dutyEl);
    }

    const pointsRow = document.createElement("div");
    pointsRow.className = "day-points";

    const maxVisibleIcons = (shabbatLabel || sacredDay || holiday) ? 2 : 3;
    realEvents.slice(0, maxVisibleIcons).forEach((ev) => {
      const badge = document.createElement("div");
      badge.className = "cal-smart-icon-badge";
      if (ev.type === "task") badge.classList.add("task");
      if (ev.completed || ev.completedAt) badge.classList.add("done");
      badge.classList.add(`owner-${ev.owner || "shared"}`);
      badge.title = `${ev.title || "אירוע"}${ev.startTime ? " (" + ev.startTime + ")" : ""}`;
      badge.textContent = getSmartFunnyEventIcon(ev);
      pointsRow.appendChild(badge);
    });

    if (realEvents.length > maxVisibleIcons) {
      const moreBadge = document.createElement("div");
      moreBadge.className = "cal-icon-more";
      moreBadge.textContent = `+${realEvents.length - maxVisibleIcons}`;
      pointsRow.appendChild(moreBadge);
    }

    if (realEvents.length > 0) {
      cell.appendChild(pointsRow);

      // אפשרות 4: פס מד-עומס צבעוני וזוהר בתחתית הקובייה לפי צבעי המשתמשים
      const glowStrip = document.createElement("div");
      glowStrip.className = "day-glow-strip";
      realEvents.forEach((ev) => {
        const seg = document.createElement("span");
        seg.className = `day-glow-seg owner-${ev.owner || "shared"}${ev.completed || ev.completedAt ? " done" : ""}`;
        glowStrip.appendChild(seg);
      });
      cell.appendChild(glowStrip);
    }
    if (realEvents.length >= 2) cell.classList.add("day-border-glow");
    if (outside) cell.classList.add("outside");
    if (isSameDay(cellDate, today)) cell.classList.add("day-cell-today");

    cell.addEventListener("click", () => openDayModal(cellDate));
    grid.appendChild(cell);
  }

  renderSpecialCountdownsBar();
}

// =========================
// Special Couple Countdowns Capsule
// =========================
function getSavedSpecialEvents() {
  let local = {};
  try {
    const raw = localStorage.getItem("bnapp_special_events");
    if (raw) local = JSON.parse(raw) || {};
  } catch {}
  return {
    ...local,
    ...(state.settings.specialEvents || {})
  };
}

function renderSpecialCountdownsBar() {
  const bar = el("specialCountdownsBar");
  if (!bar) return;

  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const todayKey = dateKeyFromDate(now);

  const items = [];
  const saved = getSavedSpecialEvents();
  Object.entries(saved).forEach(([id, item]) => {
    if (!item || !item.dateKey || !item.title) return;
    const d = parseDateKey(item.dateKey);
    d.setHours(0, 0, 0, 0);
    const diffDays = Math.round((d.getTime() - now.getTime()) / 86400000);
    if (diffDays >= 0 && diffDays <= 365) {
      items.push({
        id,
        title: item.title,
        dateKey: item.dateKey,
        emoji: item.emoji || "🎉",
        diffDays,
        isCustomSpecial: true
      });
    }
  });

  // זיהוי חכם של אירועים מיוחדים מתוך היומן (יום הולדת, יום נישואין, חופשה, טיסה וכו')
  const SPECIAL_KEYWORDS = ["יום הולדת", "יומולדת", "יום נישואין", "נישואין", "חופשה", "טיסה", "מלון", "צימר", "חתונה"];
  Object.entries(state.cache.events || {}).forEach(([dk, dayMap]) => {
    if (!dk || dk === "undated" || dk < todayKey) return;
    const d = parseDateKey(dk);
    d.setHours(0, 0, 0, 0);
    const diffDays = Math.round((d.getTime() - now.getTime()) / 86400000);
    if (diffDays < 0 || diffDays > 180) return;

    Object.entries(dayMap || {}).forEach(([id, ev]) => {
      if (!ev || isDefaultEvent(ev)) return;
      const t = (ev.title || "").trim();
      if (!SPECIAL_KEYWORDS.some((kw) => t.includes(kw))) return;
      if (items.some((x) => x.title === t && x.dateKey === dk)) return;
      let emoji = "🎉";
      if (t.includes("הולדת") || t.includes("יומולדת")) emoji = "🎂";
      else if (t.includes("נישואין")) emoji = "💍";
      else if (t.includes("חופשה") || t.includes("טיסה") || t.includes("מלון") || t.includes("צימר")) emoji = "✈️";
      items.push({
        id,
        title: t,
        dateKey: dk,
        emoji,
        diffDays,
        isCustomSpecial: false
      });
    });
  });

  items.sort((a, b) => a.diffDays - b.diffDays);

  const pillsHtml = items
    .slice(0, 4)
    .map((it) => {
      const daysTxt =
        it.diffDays === 0
          ? "היום! 🥳"
          : it.diffDays === 1
            ? "מחר! ✨"
            : `בעוד ${it.diffDays} ימים`;
      return `
        <button type="button" class="countdown-capsule" onclick="openSpecialEventsModal()" title="${formatShortDateHe(it.dateKey)}">
          <span class="cd-emoji">${it.emoji}</span>
          <span class="cd-title">${it.title}</span>
          <span class="cd-days">${daysTxt}</span>
        </button>
      `;
    })
    .join("");

  bar.innerHTML = `
    ${pillsHtml || `<button type="button" class="countdown-capsule empty" onclick="openSpecialEventsModal()">🎉 + הוסף ספירה לאחור לאירוע מיוחד</button>`}
    ${items.length ? `<button type="button" class="countdown-add-btn" onclick="openSpecialEventsModal()" title="נהל אירועים מיוחדים">+🎉</button>` : ""}
  `;
}

function openSpecialEventsModal() {
  const modal = el("specialEventsModal");
  if (!modal) return;
  modal.classList.remove("hidden");

  const dateIn = el("specialEventDate");
  if (dateIn && !dateIn.value) {
    dateIn.value = dateKeyFromDate(new Date());
  }

  let selectedEmoji = qs("#specialEmojiPicker button.active")?.dataset.emoji || "💍";
  qsa("#specialEmojiPicker button").forEach((btn) => {
    btn.onclick = () => {
      qsa("#specialEmojiPicker button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      selectedEmoji = btn.dataset.emoji || "🎉";
    };
  });

  const renderSpecialList = () => {
    const listEl = el("specialEventsList");
    if (!listEl) return;
    const saved = getSavedSpecialEvents();
    const entries = Object.entries(saved).sort((a, b) =>
      (a[1]?.dateKey || "").localeCompare(b[1]?.dateKey || "")
    );
    if (!entries.length) {
      listEl.innerHTML = `<div class="stats-empty-tab">עדיין לא הוגדרו אירועים מיוחדים לספירה לאחור</div>`;
      return;
    }
    listEl.innerHTML = entries
      .map(
        ([id, item]) => `
        <div class="task-item" style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;">
          <div>
            <div class="task-title">${item.emoji || "🎉"} ${item.title}</div>
            <div class="task-meta">📅 ${formatShortDateHe(item.dateKey)}</div>
          </div>
          <button type="button" class="ghost-pill small" data-del-special="${id}">🗑</button>
        </div>
      `
      )
      .join("");

    listEl.querySelectorAll("[data-del-special]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.delSpecial;
        const current = getSavedSpecialEvents();
        delete current[id];
        state.settings.specialEvents = current;
        try {
          localStorage.setItem("bnapp_special_events", JSON.stringify(current));
        } catch {}
        renderSpecialList();
        renderSpecialCountdownsBar();
        try {
          await set(ref(db, "settings/specialEvents"), current);
        } catch {}
      };
    });
  };

  renderSpecialList();

  if (el("btnAddSpecialEvent")) {
    el("btnAddSpecialEvent").onclick = async () => {
      const title = (el("specialEventTitle")?.value || "").trim();
      const dateKey = el("specialEventDate")?.value || "";
      const emoji = qs("#specialEmojiPicker button.active")?.dataset.emoji || selectedEmoji || "🎉";
      if (!title || !dateKey) {
        showToast("נא להזין שם אירוע ותאריך");
        return;
      }
      const id = "sp_" + Date.now();
      const current = getSavedSpecialEvents();
      current[id] = { title, dateKey, emoji };
      state.settings.specialEvents = current;
      try {
        localStorage.setItem("bnapp_special_events", JSON.stringify(current));
      } catch {}
      if (el("specialEventTitle")) el("specialEventTitle").value = "";
      renderSpecialList();
      renderSpecialCountdownsBar();
      showToast("🎉 נוסף לספירה לאחור!");
      try {
        await update(ref(db, "settings/specialEvents"), { [id]: { title, dateKey, emoji } });
      } catch {}
    };
  }

  qsa("[data-close-special]", modal).forEach((b) => {
    b.onclick = () => modal.classList.add("hidden");
  });
}

// =========================
// Rollover Missed Tasks/Events from Past Days to Today
// =========================
function getPastUncompletedItemsForUser(typeFilter = "all") {
  const todayKey = dateKeyFromDate(new Date());
  const results = [];
  Object.entries(state.cache.events || {}).forEach(([dk, dayMap]) => {
    if (!dk || dk === "undated" || dk >= todayKey) return;
    Object.entries(dayMap || {}).forEach(([id, ev]) => {
      if (!ev) return;
      if (isDefaultEvent(ev) || isRoutineStatEvent(ev)) return;
      if (shouldSuppressEventOnDate(ev, dk)) return;
      if (ev.completed || ev.completedAt) return;
      if (ev.isRecurringParent && ev.recurring && ev.recurring !== "none") return;
      if (!isEventRelevantForUser(ev, state.currentUser)) return;
      if (typeFilter === "task" && ev.type !== "task") return;
      if (typeFilter === "event" && ev.type === "task") return;
      results.push({ ...ev, _id: ev._id || id, dateKey: dk });
    });
  });
  return results;
}

function updateRolloverMissedButton() {
  const btn = el("btnRolloverMissedTasks");
  if (!btn) return;
  const pastMissed = getPastUncompletedItemsForUser("all");
  btn.classList.remove("hidden");
  if (pastMissed.length > 0) {
    btn.disabled = false;
    btn.classList.add("has-items");
    btn.textContent = `⏭️ העבר ${pastMissed.length} שחלפו להיום`;
    btn.onclick = () => rolloverPastUncompletedToToday("all");
  } else {
    btn.disabled = true;
    btn.classList.remove("has-items");
    btn.textContent = "✅ אין משימות שחלפו";
    btn.onclick = null;
  }
}

function getTomorrowKey() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return dateKeyFromDate(d);
}

function markRecurringParentExcludedDate(seriesIdOrInstanceId, excludedDk, multiMap) {
  if (!seriesIdOrInstanceId || !excludedDk) return;
  const baseId = String(seriesIdOrInstanceId).replace(/_\d{4}-\d{2}-\d{2}$/, "");
  if (!baseId) return;
  Object.entries(state.cache.events || {}).forEach(([pDk, dayItems]) => {
    const parentObj = dayItems?.[baseId];
    if (parentObj && (parentObj.isRecurringParent || (parentObj.recurring && parentObj.recurring !== "none"))) {
      const prevEx = Array.isArray(parentObj.excludedDates) ? parentObj.excludedDates : [];
      if (!prevEx.includes(excludedDk)) {
        parentObj.excludedDates = [...prevEx, excludedDk];
        if (multiMap) {
          multiMap[`${pDk}/${baseId}/excludedDates`] = parentObj.excludedDates;
        }
      }
    }
  });
}

// העברת רשימת פריטים לתאריך חדש (אופציונלית גם שעה חדשה) – שומר משך ומעדכן הכל מיד
async function moveItemsToDate(items, toDk, newStartTime) {
  let moved = 0;
  if (!state.cache.events[toDk]) state.cache.events[toDk] = {};
  const multi = {};

  for (const item of items) {
    const id = item._id || item.id;
    const oldDk = item.dateKey;
    if (!id || !oldDk) continue;
    if (oldDk === toDk && !newStartTime) continue;

    const source = state.cache.events?.[oldDk]?.[id] || item;
    const updatedObj = { ...source, _id: id, dateKey: toDk };
    delete updatedObj.effectiveDuration;
    delete updatedObj.id;

    if (newStartTime) {
      const dur = getEffectiveDurationMinutes(source);
      updatedObj.startTime = newStartTime;
      updatedObj.endTime = addMinutesToTimeStr(newStartTime, dur);
    }
    // תזכורת ישנה כבר לא רלוונטית
    updatedObj.reminderCustomTs = null;
    updatedObj.reminderDate = null;
    Object.assign(updatedObj, getClearRemindedPayload());
    clearLocalTriggeredReminder(`${oldDk}/${id}`);
    clearLocalTriggeredReminder(`${toDk}/${id}`);

    if (oldDk !== toDk && (source.isRecurringInstance || source.parentId || /_\d{4}-\d{2}-\d{2}$/.test(String(id)))) {
      markRecurringParentExcludedDate(source.parentId || id, oldDk, multi);
      updatedObj.isRecurringInstance = null;
      updatedObj.isRecurringParent = null;
      updatedObj.parentId = null;
      updatedObj.recurring = "none";
    } else {
      updatedObj.isRecurringInstance = source.isRecurringInstance || null;
    }

    state.cache.events[toDk][id] = updatedObj;
    if (oldDk !== toDk && state.cache.events[oldDk]) {
      delete state.cache.events[oldDk][id];
      cancelDirectReminder(`${oldDk}/${id}`);
    }

    multi[`${toDk}/${id}`] = updatedObj;
    if (oldDk !== toDk) multi[`${oldDk}/${id}`] = null;
    moved++;
  }

  renderCalendar();
  renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
  if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey) {
    renderDayEvents(state.ui.openDayKey);
    updateDayRolloverButton(state.ui.openDayKey);
  }
  try { updateStats(); } catch {}
  if (!el("dailySummaryModal")?.classList.contains("hidden")) {
    try { renderDailySummaryModal(state.ui.summaryDayKey); } catch {}
  }

  try {
    if (Object.keys(multi).length) await update(ref(db, "events"), multi);
  } catch (e) {
    console.warn("move error:", e);
  }
  return moved;
}

function findCachedItem(id, dk) {
  const ev = state.cache.events?.[dk]?.[id];
  return ev ? { ...ev, _id: ev._id || id, dateKey: dk } : null;
}

// העברה של פריט אחד ליום שאחריו (אם היום שאחריו כבר עבר – להיום)
async function moveItemToNextDay(id, dk) {
  const item = findCachedItem(id, dk);
  if (!item) return;
  const todayKey = dateKeyFromDate(new Date());
  let target;
  if (!dk || dk === "undated") target = getTomorrowKey();
  else {
    const d = parseDateKey(dk);
    d.setDate(d.getDate() + 1);
    target = dateKeyFromDate(d);
    if (target < todayKey) target = todayKey;
  }
  await moveItemsToDate([item], target);
  showToast(`⏭️ "${item.title || "פריט"}" הועבר ל-${formatShortDateHe(target)}`);
}

function postponeItemById(id, dk) {
  const item = findCachedItem(id, dk);
  if (item) openPostponeModal(item);
}

function getUncompletedItemsOfDay(dk) {
  const res = [];
  Object.entries(state.cache.events?.[dk] || {}).forEach(([id, ev]) => {
    if (!ev || isDefaultEvent(ev) || isRoutineStatEvent(ev)) return;
    if (shouldSuppressEventOnDate(ev, dk)) return;
    if (ev.completed || ev.completedAt) return;
    if (ev.isRecurringParent && ev.recurring && ev.recurring !== "none") return;
    if (ev.isRecurringInstance) return; // מופע חוזר – יופיע שוב ממילא
    if (!isEventRelevantForUser(ev, state.currentUser)) return;
    res.push({ ...ev, _id: ev._id || id, dateKey: dk });
  });
  return res;
}

function updateDayRolloverButton(dk) {
  const btn = el("btnDayRollover");
  if (!btn) return;
  const todayKey = dateKeyFromDate(new Date());
  const items = getUncompletedItemsOfDay(dk);
  if (dk > todayKey || !items.length) {
    btn.classList.add("hidden");
    btn.onclick = null;
    return;
  }
  const toDk = dk < todayKey ? todayKey : getTomorrowKey();
  const label = dk < todayKey ? "להיום" : "למחר";
  btn.classList.remove("hidden");
  btn.textContent = `⏭️ העבר ${items.length} שלא בוצעו ${label}`;
  btn.onclick = () => {
    openRolloverSelectModal({
      items: getUncompletedItemsOfDay(dk),
      targetDateKey: toDk,
      targetLabel: label,
      titleText: `⏭️ העברת משימות שלא בוצעו ${label}`
    });
  };
}

function openRolloverSelectModal({ items, targetDateKey, targetLabel = "להיום", titleText = "⏭️ העברת משימות שחלפו להיום" }) {
  const modal = el("rolloverSelectModal");
  if (!modal) return;

  const close = () => modal.classList.add("hidden");
  qsa("[data-close-rollover]", modal).forEach((b) => (b.onclick = close));
  const bd = qs(".modal-backdrop", modal);
  if (bd) bd.onclick = close;

  let currentItems = [...(items || [])];
  if (!currentItems.length) {
    showToast("אין משימות שחלפו להעברה");
    close();
    return;
  }

  const titleEl = el("rolloverModalTitle");
  const subEl = el("rolloverModalSub");
  const listEl = el("rolloverModalList");
  const selectAllChk = el("rolloverSelectAllChk");
  const btnMoveSelected = el("btnRolloverMoveSelected");
  const btnMoveAll = el("btnRolloverMoveAll");

  if (titleEl) titleEl.textContent = titleText;

  const ownerBadgeText = (owner) =>
    owner === "shared" ? "משותף 👥" : owner === "nana" ? "ננה 💖" : "בנימין 💙";

  const renderList = () => {
    if (!currentItems.length) {
      close();
      showToast(`✅ כל המשימות שנבחרו הועברו ${targetLabel}!`);
      return;
    }

    if (subEl) subEl.textContent = `${currentItems.length} פריטים זמינים להעברה`;
    if (btnMoveAll) btnMoveAll.textContent = `⏭️ העבר הכל ${targetLabel} (${currentItems.length})`;

    listEl.innerHTML = currentItems
      .map((it, idx) => {
        const timeStr = it.startTime
          ? `🕒 ${it.startTime}${it.endTime ? "–" + it.endTime : ""}`
          : "ללא שעה";
        const typeIco = it.type === "task" ? "📝" : "📅";
        return `
          <div class="rollover-item-row" data-idx="${idx}">
            <label class="rollover-item-label">
              <input type="checkbox" class="rollover-item-chk" data-idx="${idx}" checked />
              <div class="rollover-item-info">
                <div class="rollover-item-title">${typeIco} ${it.title || "(ללא כותרת)"}</div>
                <div class="rollover-item-meta">📅 ${formatShortDateHe(it.dateKey)} • ${timeStr} • ${ownerBadgeText(it.owner)}</div>
              </div>
            </label>
            <button type="button" class="ghost-pill small rollover-single-btn" data-single-idx="${idx}">
              ⏭️ העבר
            </button>
          </div>
        `;
      })
      .join("");

    const syncSelectedCount = () => {
      const checkedBoxes = qsa(".rollover-item-chk:checked", listEl);
      const count = checkedBoxes.length;
      if (btnMoveSelected) {
        btnMoveSelected.disabled = count === 0;
        btnMoveSelected.textContent = `☑️ העבר נבחרות ${targetLabel} (${count})`;
      }
      if (selectAllChk) {
        selectAllChk.checked = count === currentItems.length && currentItems.length > 0;
      }
    };

    qsa(".rollover-item-chk", listEl).forEach((chk) => {
      chk.onchange = syncSelectedCount;
    });

    qsa(".rollover-single-btn", listEl).forEach((btn) => {
      btn.onclick = async () => {
        const idx = Number(btn.dataset.singleIdx);
        const item = currentItems[idx];
        if (!item) return;
        await moveItemsToDate([item], targetDateKey);
        currentItems.splice(idx, 1);
        showToast(`⏭️ "${item.title || "משימה"}" הועברה ${targetLabel}`);
        renderList();
      };
    });

    if (selectAllChk) {
      selectAllChk.checked = true;
      selectAllChk.onchange = () => {
        const val = selectAllChk.checked;
        qsa(".rollover-item-chk", listEl).forEach((chk) => {
          chk.checked = val;
        });
        syncSelectedCount();
      };
    }

    syncSelectedCount();
  };

  if (btnMoveSelected) {
    btnMoveSelected.onclick = async () => {
      const selectedIndices = qsa(".rollover-item-chk:checked", listEl).map((c) => Number(c.dataset.idx));
      const toMove = selectedIndices.map((i) => currentItems[i]).filter(Boolean);
      if (!toMove.length) {
        showToast("בחר לפחות משימה אחת להעברה");
        return;
      }
      const n = await moveItemsToDate(toMove, targetDateKey);
      close();
      showToast(`⏭️ הועברו ${n} פריטים ${targetLabel}!`);
    };
  }

  if (btnMoveAll) {
    btnMoveAll.onclick = async () => {
      if (!currentItems.length) return;
      const n = await moveItemsToDate(currentItems, targetDateKey);
      close();
      showToast(`⏭️ הועברו כל ${n} הפריטים ${targetLabel}!`);
    };
  }

  renderList();
  modal.classList.remove("hidden");
}

async function rolloverPastUncompletedToToday(typeFilter = "all") {
  const items = getPastUncompletedItemsForUser(typeFilter);
  if (!items.length) {
    showToast("אין פריטים שחלפו להעברה להיום");
    return;
  }
  openRolloverSelectModal({
    items,
    targetDateKey: dateKeyFromDate(new Date()),
    targetLabel: "להיום",
    titleText: "⏭️ בחירת משימות שחלפו להעברה להיום"
  });
}

// =========================
// Tasks
// =========================
function formatRecurrenceLabelHe(ev) {
  if (!ev) return "חוזר";
  const r = ev.recurring || "none";
  if (r === "daily") return "🔄 כל יום";
  if (r === "weekly") return "🔄 כל שבוע";
  if (r === "monthly_greg") return "🔄 כל חודש";
  if (r === "yearly_greg") return "🔄 כל שנה";
  if (r === "custom") {
    const rule = parseCustomRecurrenceRule({
      weekdays: ev.recurringWeekdays || [],
      monthDaysStr: Array.isArray(ev.recurringMonthDays) ? ev.recurringMonthDays.join(",") : (ev.recurringMonthDays || ""),
      freeText: ev.recurringCustomText || ""
    });
    return describeCustomRecurrenceRule(rule) || "🔄 מותאם אישית";
  }
  return "🔄 סדרה חוזרת";
}

function renderRoutineScheduleList(list) {
  const ownerFilter = state.ui.tasksOwnerFilter || "all";
  const groups = [
    {
      title: "📅 ימים ב׳, ה׳ (שני וחמישי)",
      owner: "shared",
      ownerBadge: "משותף 👥",
      items: getDailyRoutineSpecsForDay(1),
      freeNote: "18:30 – 00:00 • 🟢 זמן פנוי (5.5 ש׳)"
    },
    {
      title: "📅 ימים א׳, ד׳ (ראשון ורביעי)",
      owner: "shared",
      ownerBadge: "משותף 👥",
      items: getDailyRoutineSpecsForDay(0),
      freeNote: "18:30 – 00:00 • 🟢 זמן פנוי (5.5 ש׳)"
    },
    {
      title: "📅 יום ג׳ (שלישי) – בנימין בלבד",
      owner: "binyamin",
      ownerBadge: "בנימין 💙 (לננה חופש)",
      items: getDailyRoutineSpecsForDay(2),
      freeNote: "18:30 – 00:00 • 🟢 זמן פנוי (5.5 ש׳)"
    },
    {
      title: "📅 שישי ושבת",
      owner: "shared",
      ownerBadge: "משותף 👥",
      items: getDailyRoutineSpecsForDay(5),
      freeNote: "07:00 – 00:00 • 🟢 זמן פנוי"
    }
  ];

  const intro = document.createElement("div");
  intro.className = "task-item routine-intro-card";
  intro.innerHTML = `
    <div class="task-item-header">
      <div class="task-title">🗓️ סדר יום קבוע (מבוצע אוטומטית)</div>
      <span class="badge badge-auto-done">✔ אוטומטי בסטטיסטיקות</span>
    </div>
    <div class="task-meta">
      אירועי סדר היום הקבועים אינם דורשים סימון "בוצע" — הם מתעדכנים אוטומטית ונכנסים ישירות לחישוב 24 השעות בדף הסטטיסטיקות (כולל שינה, התארגנות, נסיעות, עבודה ואוכל ומקלחות).
    </div>
  `;
  list.appendChild(intro);

  groups.forEach((grp) => {
    if (ownerFilter === "mine" && grp.owner === "binyamin" && state.currentUser === "nana") return;
    if (ownerFilter === "shared" && grp.owner !== "shared") return;

    const card = document.createElement("div");
    card.className = "task-item routine-group-card";

    const header = document.createElement("div");
    header.className = "task-item-header";
    header.innerHTML = `
      <div class="task-title">${grp.title}</div>
      <span class="badge badge-owner-${grp.owner}">${grp.ownerBadge}</span>
    `;
    card.appendChild(header);

    const rowsWrap = document.createElement("div");
    rowsWrap.className = "routine-rows-wrap";

    grp.items.forEach((spec) => {
      const sMin = parseMinutes(spec.startTime) || 0;
      const eMin = parseMinutes(spec.endTime) || 0;
      const durMins = Math.max(0, eMin - sMin);
      const durTxt = formatMinutesReadable(durMins);
      const catColor = GOAL_COLORS[spec.statCategory] || "#60a5fa";

      const row = document.createElement("div");
      row.className = "routine-row-item";
      row.innerHTML = `
        <div class="routine-row-main">
          <span class="routine-dot" style="background:${catColor}"></span>
          <strong class="routine-row-title">${spec.title}</strong>
          <span class="routine-row-cat">(${spec.statCategory})</span>
        </div>
        <div class="routine-row-time">
          <span>🕒 ${spec.startTime} – ${spec.endTime}</span>
          <span class="routine-row-dur">${durTxt}</span>
          <span class="routine-auto-tag">✔ אוטומטי</span>
        </div>
      `;
      rowsWrap.appendChild(row);
    });

    const freeRow = document.createElement("div");
    freeRow.className = "routine-row-item routine-row-free";
    freeRow.innerHTML = `
      <div class="routine-row-main">
        <span class="routine-dot" style="background:${GOAL_COLORS["זמן פנוי"]}"></span>
        <strong class="routine-row-title">${grp.freeNote}</strong>
      </div>
      <div class="routine-row-time">
        <span class="routine-auto-tag">מתקזז עם משימות שבוצעו</span>
      </div>
    `;
    rowsWrap.appendChild(freeRow);

    card.appendChild(rowsWrap);
    list.appendChild(card);
  });
}

function renderTasks(filter = "undated") {
  updateRolloverMissedButton();
  const list = el("tasksList");
  if (!list) return;
  list.innerHTML = "";

  if (filter === "routine") {
    renderRoutineScheduleList(list);
    return;
  }

  const allTasks = [];
  const recurringSeriesMap = new Map(); // מפתח ייחודי לכל סדרה חוזרת -> רק אב אחד בדיוק לכל סדרה!
  const todayKey = dateKeyFromDate(new Date());

  Object.entries(state.cache.events).forEach(([dateKey, items]) => {
    Object.entries(items || {}).forEach(([id, ev]) => {
      if (!ev || isDefaultEvent(ev)) return;

      // סינון מהיר לפי משתמש (הכל / רק שלי / משותף)
      if (!matchesQuickOwnerFilter(ev, state.ui.tasksOwnerFilter || "all", dateKey)) return;

      // פריט נחשב חוזר אך ורק אם הוגדר כחוזר (recurring !== "none" או סומן כחלק מסדרה חוזרת)
      const hasRecurringRule = Boolean(ev.recurring && ev.recurring !== "none");
      const isRecurringItem = Boolean(
        hasRecurringRule ||
        ev.isRecurringParent === true ||
        ev.isRecurringInstance === true ||
        ev.parentId
      );

      // הסתרת משימות לא רלוונטיות ביום ספציפי (למשל "לצאת" בערב חג/חג/שבת ו-"להניח" בחג/חול המועד/שבת)
      if (!isRecurringItem && dateKey && dateKey !== "undated" && shouldSuppressEventOnDate(ev, dateKey)) {
        return;
      }

      if (isRecurringItem) {
        const normTitle = (ev.title || "").trim();
        const itemType = ev.type || "event";
        const baseParentId = ev.parentId || (ev.isRecurringParent ? (ev._id || id) : String(ev._id || id).replace(/_\d{4}-\d{2}-\d{2}$/, ""));
        // קיבוץ לפי כותרת+סוג (או מזהה אב אם אין כותרת) כדי שלעולם לא יופיעו כפילויות של אותה משימה/אירוע חוזר!
        const seriesKey = normTitle ? `${itemType}|title:${normTitle}` : `${itemType}|id:${baseParentId}`;

        const candidate = {
          id,
          dateKey,
          ...ev,
          isRecurringParent: true,
          isRecurringInstance: false,
          __recurringEvent: itemType === "event",
          __seriesParentId: baseParentId
        };

        const existing = recurringSeriesMap.get(seriesKey);
        if (!existing) {
          recurringSeriesMap.set(seriesKey, candidate);
        } else {
          // נעדיף תמיד את רשומת האב המקורית (isRecurringParent === true && !isRecurringInstance)
          const candIsTrueParent = ev.isRecurringParent === true && !ev.isRecurringInstance;
          const existIsTrueParent = existing._rawIsTrueParent === true;
          if (candIsTrueParent && !existIsTrueParent) {
            candidate._rawIsTrueParent = true;
            recurringSeriesMap.set(seriesKey, candidate);
          } else if (!existIsTrueParent && !candIsTrueParent) {
            // אם שניהם מופעים (כי האב המקורי נמחק בעבר) – נשמור רק אחד (הקרוב ביותר מהיום והלאה)
            const candFuture = !ev.completed && dateKey >= todayKey;
            const existFuture = !existing.completed && existing.dateKey >= todayKey;
            if (candFuture && (!existFuture || dateKey < existing.dateKey)) {
              recurringSeriesMap.set(seriesKey, candidate);
            }
          }
        }
        if (ev.isRecurringParent === true && !ev.isRecurringInstance) {
          recurringSeriesMap.get(seriesKey)._rawIsTrueParent = true;
        }
        return;
      }

      // ⛔ למשימות/אירועים רגילים (שאינם חוזרים): לא מציגים פריטים שכבר בוצעו
      if (ev.completed === true) return;

      if (ev.type === "task") {
        allTasks.push({ id, dateKey, ...ev, isRecurringParent: false });
        return;
      }

      if (ev.type === "event") {
        allTasks.push({ id, dateKey, ...ev, isRecurringParent: false });
      }
    });
  });

  // הוספת האב היחיד של כל סדרה חוזרת לרשימה
  recurringSeriesMap.forEach((parentItem) => {
    delete parentItem._rawIsTrueParent;
    allTasks.push(parentItem);
  });

  const urgencyRank = {
    today: 0,
    week: 1,
    month: 2,
    none: 3
  };

  allTasks.sort((a, b) => {
    const aHasDate = a.dateKey && a.dateKey !== "undated";
    const bHasDate = b.dateKey && b.dateKey !== "undated";

    if (aHasDate && bHasDate) {
      if (a.dateKey !== b.dateKey) return a.dateKey.localeCompare(b.dateKey);
      return compareEventsByTimeAndContainment(a, b);
    }

    if (aHasDate && !bHasDate) return -1;
    if (!aHasDate && bHasDate) return 1;

    const ua = urgencyRank[a.urgency || "none"];
    const ub = urgencyRank[b.urgency || "none"];
    return ua - ub;
  });

  const filtered = allTasks.filter((task) => {
    const hasDate = task.dateKey && task.dateKey !== "undated";
    const isRecurringParent = task.isRecurringParent === true;

    switch (filter) {
      case "undated":
        return task.type === "task" && !hasDate && !isRecurringParent;

      case "dated":
        return task.type === "task" && hasDate && !isRecurringParent;

      case "recurring":
        return task.type === "task" && isRecurringParent;

      case "dated-events":
        return (
          task.type === "event" &&
          hasDate &&
          !isRecurringParent &&
          !isDefaultEvent(task)
        );

      case "recurring-events":
        return task.type === "event" && isRecurringParent;

      default:
        return false;
    }
  });

  if (!filtered.length) {
    const emptyEl = document.createElement("div");
    emptyEl.className = "task-meta";
    emptyEl.style.textAlign = "center";
    emptyEl.style.padding = "18px 10px";
    emptyEl.textContent = "אין פריטים בקטגוריה זו כרגע ✨";
    list.appendChild(emptyEl);
    return;
  }

  filtered.forEach((task) => {
    const item = document.createElement("div");
    item.className = "task-item";

    const header = document.createElement("div");
    header.className = "task-item-header";

    const title = document.createElement("div");
    title.className = "task-title";
    const smartIcon = !isDefaultEvent(task) ? getSmartFunnyEventIcon(task) : "";
    const rawTitle = task.title || "(ללא כותרת)";
    title.textContent = smartIcon && !rawTitle.startsWith(smartIcon) ? `${smartIcon} ${rawTitle}` : rawTitle;
    if (task.__recurringEvent) {
      title.textContent += " (אירוע חוזר)";
    } else if (task.isRecurringParent && task.type === "task") {
      title.textContent += " (משימה חוזרת)";
    }

    const ownerBadge = document.createElement("span");
    ownerBadge.className = "badge";
    ownerBadge.textContent = task.owner === "shared" ? "משותף" : task.owner === "binyamin" ? "בנימין" : "ננה";
    ownerBadge.classList.add(`badge-owner-${task.owner || "shared"}`);

    header.appendChild(title);
    header.appendChild(ownerBadge);

    const meta = document.createElement("div");
    meta.className = "task-meta";
    const parts = [];
    if (task.dateKey && task.dateKey !== "undated") {
      const d = parseDateKey(task.dateKey);
      parts.push(d.toLocaleDateString("he-IL", { weekday: "short", day: "2-digit", month: "2-digit" }));
    } else {
      parts.push("ללא תאריך");
    }
    if (task.startTime) {
      parts.push(`🕒 ${task.startTime}${task.endTime ? "–" + task.endTime : ""}`);
    }
    if (task.isRecurringParent) {
      parts.push(formatRecurrenceLabelHe(task));
      if (task.__instancesCount && task.__instancesCount > 1) {
        parts.push(`${task.__instancesCount} מופעים בלוח`);
      }
    }
    if (task.duration) parts.push(`${task.duration} דק'`);
    if (task.urgency && task.urgency !== "none") {
      const map = { today: "היום", week: "השבוע", month: "החודש", none: "לא דחוף" };
      parts.push(`דחיפות: ${map[task.urgency] || task.urgency}`);
    }
    const remLabel = formatReminderLabel(task);
    if (remLabel) parts.push(remLabel);
    meta.textContent = parts.join(" • ");

    const actions = document.createElement("div");
    actions.className = "task-actions";

    const isRecTab = filter === "recurring" || filter === "recurring-events";
    const delBtn = document.createElement("button");
    delBtn.className = "ghost-pill small";
    delBtn.textContent = isRecTab ? "🗑 מחק הכל" : "🗑 מחיקה";
    delBtn.onclick = () => deleteTaskSmart(task);
    actions.appendChild(delBtn);

    const doneBtn = document.createElement("button");
    doneBtn.className = "ghost-pill small";
    doneBtn.textContent = task.completed ? "↩ בטל בוצע" : "✔ בוצע";
    doneBtn.onclick = () => toggleTaskDone(task);

    const postponeBtn = document.createElement("button");
    postponeBtn.className = "ghost-pill small";
    postponeBtn.textContent = "📅 דחיה";
    postponeBtn.onclick = () => openPostponeModal(task);

    const editBtn = document.createElement("button");
    editBtn.className = "ghost-pill small";
    editBtn.textContent = "עריכה";
    editBtn.onclick = () => openEditModal({ dateKey: task.dateKey, id: task._id || task.id });

    actions.appendChild(doneBtn);
    actions.appendChild(postponeBtn);
    actions.appendChild(editBtn);

    item.appendChild(header);
    item.appendChild(meta);
    item.appendChild(actions);

    list.appendChild(item);
  });
}

function toggleTaskDone(task) {
  const id = task._id || task.id;
  if (!id || !task.dateKey) return;

  const isDone = !!(task.completed || task.completedAt);
  const nextDone = !isDone;
  const nextCompletedAt = nextDone ? Date.now() : null;

  if (state.cache.events?.[task.dateKey]?.[id]) {
    state.cache.events[task.dateKey][id].completed = nextDone;
    state.cache.events[task.dateKey][id].completedAt = nextCompletedAt;
  }

  update(ref(db, `events/${task.dateKey}/${id}`), {
    completed: nextDone,
    completedAt: nextCompletedAt
  });

  renderCalendar();
  renderTasks(qs("#tasksSection .segmented-btn.active")?.dataset.filter || "undated");
  if (!el("dayModal")?.classList.contains("hidden")) {
    renderDayEvents(task.dateKey);
    updateDayRolloverButton(task.dateKey);
  }
  try { updateStats(); } catch (e) { console.warn("updateStats error:", e); }
  if (!el("dailySummaryModal")?.classList.contains("hidden")) {
    try { renderDailySummaryModal(state.ui.summaryDayKey); } catch {}
  }
  if (!el("goalsModal")?.classList.contains("hidden")) {
    try { renderGoalsProgress(); } catch {}
  }

  showToast(isDone ? "בוטל סימון בוצע" : "סומן כבוצע ✔");
}
// =========================
// Day modal
// =========================
function hasEventsOnDate(dateKey) {
  const events = state.cache.events[dateKey] || {};
  return Object.values(events).some(ev => !isDefaultEvent(ev));
}

function refreshDayModalStatusUI(date) {
  const dateKey = dateKeyFromDate(date);
  const cls = getDaySacredClassification(date);
  const hName = cls.holidayInfo?.name || "";

  const dsList = cls.displayStatuses || [];
  const writeOwner = getDayStatusWriteOwner();
  const ownStatus = dsList.find((s) => s.owner === writeOwner)?.status || null;
  const ownerLbl = DAY_STATUS_OWNER_NAMES[writeOwner] || "";
  const btnVac = el("btnDayStatusVacation");
  const btnSick = el("btnDayStatusSick");
  if (btnVac) {
    btnVac.classList.toggle("active", ownStatus === "vacation");
    btnVac.textContent = ownStatus === "vacation" ? "🏖️ חופש ✓" : "🏖️ חופש";
    btnVac.title = `הגדר/בטל יום חופש (${ownerLbl})`;
    btnVac.onclick = () => setDayStatus(dateKey, "vacation");
  }
  if (btnSick) {
    btnSick.classList.toggle("active", ownStatus === "sick");
    btnSick.textContent = ownStatus === "sick" ? "🤒 מחלה ✓" : "🤒 מחלה";
    btnSick.title = `הגדר/בטל יום מחלה (${ownerLbl})`;
    btnSick.onclick = () => setDayStatus(dateKey, "sick");
  }
  // 🛡️ תורן – רק עבור בנימין (במצב שבו הכתיבה היא של בנימין)
  const btnDuty = el("btnDayStatusDuty");
  if (btnDuty) {
    const dutyOn = hasDutyFlagOnDate(dateKey);
    btnDuty.classList.toggle("hidden", writeOwner !== "binyamin");
    btnDuty.classList.toggle("active", dutyOn);
    btnDuty.textContent = dutyOn ? "🛡️ תורן ✓" : "🛡️ תורן";
    btnDuty.title = "סמן/בטל תורנות (בנימין) – המקלחת עוברת ל-22:00";
    btnDuty.onclick = () => toggleDutyDay(dateKey);
  }

  // ⚙️ שליטה בשעות השגרה של היום (עבודה/שינה/מקלחת וכו')
  const btnRoutine = el("btnDayRoutineEdit");
  if (btnRoutine) btnRoutine.onclick = () => openRoutineEditor(dateKey);

  const badgeEl = el("dayModalHolidayBadge");
  if (badgeEl) {
    badgeEl.className = "day-modal-holiday-badge hidden";
    const dsTxt = dsList
      .map((s) => `${s.status === "vacation" ? "🏖️ חופש" : "🤒 מחלה"} (${DAY_STATUS_OWNER_NAMES[s.owner]})`)
      .join(" • ");
    if (dsList.length) {
      const first = dsList[0].status;
      badgeEl.textContent = `${dsTxt}${hName ? " • " + hName : ""} • משימות עבודה ו"לצאת" מבוטלות לבעלים (נשארו משימות מיוחדות ו"להניח")`;
      badgeEl.className = "day-modal-holiday-badge " + (first === "vacation" ? "badge-vacation" : "badge-sick");
    } else if (cls.isChag) {
      badgeEl.textContent = `🍷 ${hName || "חג (יום טוב)"} • כמו שבת (ללא עבודה, ללא לצאת וללא להניח תפילין)`;
      badgeEl.className = "day-modal-holiday-badge badge-chag";
    } else if (cls.isErevChag) {
      badgeEl.textContent = `🌅 ${hName || "ערב חג"} • לא עובדים (ללא משימת לצאת)`;
      badgeEl.className = "day-modal-holiday-badge badge-erev-chag";
    } else if (cls.isCholHamoed) {
      badgeEl.textContent = `🌿 ${hName || "חול המועד"} • מותר במלאכה (ללא זמני כניסה/יציאה וללא תפילין)`;
      badgeEl.className = "day-modal-holiday-badge badge-chol-hamoed";
    } else if (cls.isShabbat) {
      badgeEl.textContent = `✨ שבת קודש${hName ? " • " + hName : ""}`;
      badgeEl.className = "day-modal-holiday-badge badge-shabbat";
    } else if (cls.isFriday) {
      badgeEl.textContent = `🕯️ יום שישי – ערב שבת${hName ? " • " + hName : ""}`;
      badgeEl.className = "day-modal-holiday-badge badge-friday";
    } else if (hName) {
      badgeEl.textContent = `🎉 ${hName}`;
      badgeEl.className = "day-modal-holiday-badge";
    }
  }
}

function openDayModal(date) {
  const modal = el("dayModal");
  if (!modal) return;
  modal.classList.remove("hidden");

 // יום בשבוע + תאריך לועזי מלא
el("dayModalGreg").textContent =
  date.toLocaleDateString("he-IL", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });

// תאריך עברי מלא (יום + חודש + שנה)
try {
  if (hasHebcal()) {
    const hd = new window.Hebcal.HDate(date);
    el("dayModalHeb").textContent = hd.renderGematriya();
  } else {
    el("dayModalHeb").textContent =
      new Intl.DateTimeFormat("he-u-ca-hebrew", {
        day: "numeric",
        month: "long",
        year: "numeric"
      }).format(date);
  }
} catch {
  el("dayModalHeb").textContent = "";
}

  const dateKey = dateKeyFromDate(date);
  state.ui.openDayKey = dateKey;

  try { window.BNAPPFinance?.renderDaySummary(dateKey); } catch {}

  refreshDayModalStatusUI(date);

  ensureDefaultDayEvents(date).then(() => {
    renderDayEvents(dateKey);
    updateDayRolloverButton(dateKey);
  });
  updateDayRolloverButton(dateKey);


  const weatherCard = el("dayWeatherContainer");
  if (weatherCard) {
    if (!hasEventsOnDate(dateKey)) fetchWeatherForDate(date, true);
    else weatherCard.classList.add("hidden");
  }

  el("btnAddFromDay").onclick = () => openEditModal({ dateKey });
  el("btnToggleDayWeather").onclick = () => fetchWeatherForDate(date, false);

  qsa("[data-close-modal]", modal).forEach((btn) => (btn.onclick = () => modal.classList.add("hidden")));
  const bd = qs(".modal-backdrop", modal);
  if (bd) bd.onclick = () => modal.classList.add("hidden");
}

function renderDayEvents(dateKey) {
  const container = el("dayEventsContainer");
  if (!container) return;
  container.innerHTML = "";

  const events = state.cache.events[dateKey] || {};

  const allFiltered = Object.entries(events)
    .filter(
      ([id, ev]) =>
        ev &&
        !shouldHideRecurringParentOnDate(ev, id, dateKey, events) &&
        matchesQuickOwnerFilter(ev, state.ui.calendarOwnerFilter || "all", dateKey)
    )
    .map(([id, ev]) => ({ id, ...ev }));

  const customList = allFiltered.filter((ev) => !isDefaultEvent(ev)).sort(compareEventsByTimeAndContainment);
  const routineList = allFiltered.filter((ev) => isDefaultEvent(ev)).sort(compareEventsByTimeAndContainment);
  const list = [...customList, ...routineList];

  let routineHeaderAdded = false;
  list.forEach((ev) => {
    const isRoutineDef = isDefaultEvent(ev);
    if (isRoutineDef && !routineHeaderAdded) {
      routineHeaderAdded = true;
      const divider = document.createElement("div");
      divider.className = "day-routine-divider";
      divider.innerHTML = `<span>🗓️ סדר יום קבוע</span><span class="routine-auto-tag">✔ מבוצע אוטומטית ונכנס לסטטיסטיקות</span>`;
      container.appendChild(divider);
    }

    const card = document.createElement("div");
    card.className = "card" + (isRoutineDef ? " routine-day-card" : "");
    if (ev.owner) card.classList.add(`owner-${ev.owner}`);

    const header = document.createElement("div");
    header.className = "task-item-header";

    const title = document.createElement("div");
    title.className = "task-title";
    const rawTitle = ev.title || "(ללא כותרת)";
    const smartIcon = !isRoutineDef ? getSmartFunnyEventIcon(ev) : "";
    title.textContent = smartIcon && !rawTitle.startsWith(smartIcon) ? `${smartIcon} ${rawTitle}` : rawTitle;

    const ownerBadge = document.createElement("span");
    ownerBadge.className = "badge";
    ownerBadge.classList.add(`badge-owner-${ev.owner || "shared"}`);
    ownerBadge.textContent = ev.owner === "shared" ? "משותף" : ev.owner === "binyamin" ? "בנימין" : "ננה";

    header.appendChild(title);
    header.appendChild(ownerBadge);

    const meta = document.createElement("div");
    meta.className = "task-meta";
    const parts = [];
    if (ev.startTime) {
      let timeText = ev.startTime;
      if (ev.endTime) timeText += ` - ${ev.endTime}`;
      parts.push(timeText);
    }
    if (ev.duration) parts.push(`${ev.duration} דק'`);
    if (isRoutineDef) {
      parts.push(`קטגוריה: ${normalizeStatCategoryTitle(ev.title)}`);
      parts.push("✔ מבוצע אוטומטית");
    } else {
      parts.push(ev.type === "task" ? "משימה" : "אירוע");
    }
    const remLabel = formatReminderLabel(ev);
    if (remLabel) parts.push(remLabel);
    meta.textContent = parts.join(" • ");

    const desc = document.createElement("div");
    desc.className = "task-meta";
    desc.textContent = ev.description || "";

    card.appendChild(header);
    card.appendChild(meta);
    if (ev.description) card.appendChild(desc);

    if (!isRoutineDef) {
      const actions = document.createElement("div");
      actions.className = "task-actions";

      const doneBtn = document.createElement("button");
      doneBtn.className = "ghost-pill small";
      doneBtn.textContent = (ev.completed || ev.completedAt) ? "↩ בטל בוצע" : "✔ בוצע";

      doneBtn.onclick = () => {
        toggleTaskDone({
          ...ev,
          dateKey,
          id: ev._id || ev.id
        });
      };

      actions.appendChild(doneBtn);

      const postponeBtn = document.createElement("button");
      postponeBtn.className = "ghost-pill small";
      postponeBtn.textContent = "📅 דחיה";
      postponeBtn.onclick = () => openPostponeModal({ ...ev, dateKey, _id: ev._id || ev.id, id: ev._id || ev.id });
      actions.appendChild(postponeBtn);

      const editBtn = document.createElement("button");
      editBtn.className = "ghost-pill small";
      editBtn.textContent = "עריכה";
      editBtn.onclick = () => {
        if (ev.isAuto) {
          openEditModal({
            type: "task",
            title: ev.title,
            startTime: ev.startTime,
            endTime: ev.endTime,
            dateKey
          });
        } else {
          openEditModal({ dateKey, id: ev._id || ev.id });
        }
      };

      const delBtn = document.createElement("button");
      delBtn.className = "ghost-pill small";
      delBtn.textContent = "מחיקה";
      delBtn.onclick = () => deleteTaskSmart({ ...ev, dateKey });

      const wazeBtn = document.createElement("button");
      wazeBtn.className = "ghost-pill small";
      wazeBtn.textContent = "Waze";
      if (ev.address) wazeBtn.onclick = () => window.open(`https://waze.com/ul?q=${encodeURIComponent(ev.address)}`, "_blank");
      else wazeBtn.disabled = true;

      actions.appendChild(editBtn);
      actions.appendChild(delBtn);
      actions.appendChild(wazeBtn);
      card.appendChild(actions);
    }

    const tTo = Number(ev.travelToMinutes) || 0;
    const tFrom = Number(ev.travelFromMinutes) || 0;
    const mkTravel = (mins, cls, txt) => {
      const d = document.createElement("div");
      d.className = `travel-block ${cls}`;
      d.textContent = `🚗 ${mins} דק׳ ${txt}`;
      return d;
    };
    if (!isRoutineDef && tTo > 0) container.appendChild(mkTravel(tTo, "travel-before", ev.location ? `← ${ev.location}` : ""));
    container.appendChild(card);
    if (!isRoutineDef && tFrom > 0) container.appendChild(mkTravel(tFrom, "travel-after", "חזור"));
  });
}


// =========================
// Custom Recurrence Parser (ימים בשבוע / תאריכים בחודש / מלל חופשי)
// =========================
const HEB_WEEKDAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

function parseCustomRecurrenceRule({ weekdays = [], monthDaysStr = "", freeText = "" } = {}) {
  const wdSet = new Set((weekdays || []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6));
  const mdSet = new Set();
  let weekInterval = 1;
  let dayInterval = 1;

  // 1) פירוק ימים בחודש מהשדה הייעודי (למשל "1, 15")
  String(monthDaysStr || "")
    .split(/[^0-9]+/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 31)
    .forEach((n) => mdSet.add(n));

  // 2) פירוק מלל חופשי בעברית (כל קומבינציה אפשרית!)
  const txt = String(freeText || "").trim();
  if (txt) {
    if (/אמצע\s*שבוע|ראשון\s*עד\s*חמישי|א['׳]?\s*-\s*ה['׳]?/.test(txt)) {
      [0, 1, 2, 3, 4].forEach((d) => wdSet.add(d));
    }
    if (/ראשון|יום\s*א(?![א-ת])|ימי\s*א(?![א-ת])/.test(txt)) wdSet.add(0);
    if (/שני|יום\s*ב(?![א-ת])|ימי\s*ב(?![א-ת])/.test(txt)) wdSet.add(1);
    if (/שלישי|יום\s*ג(?![א-ת])|ימי\s*ג(?![א-ת])/.test(txt)) wdSet.add(2);
    if (/רביעי|יום\s*ד(?![א-ת])|ימי\s*ד(?![א-ת])/.test(txt)) wdSet.add(3);
    if (/חמישי|יום\s*ה(?![א-ת])|ימי\s*ה(?![א-ת])/.test(txt)) wdSet.add(4);
    if (/שישי|יום\s*ו(?![א-ת])|ימי\s*ו(?![א-ת])/.test(txt)) wdSet.add(5);
    if (/שבת|יום\s*ש(?![א-ת])/.test(txt)) wdSet.add(6);

    if (/שבועיים|פעמיים\s*בחודש/.test(txt)) weekInterval = 2;
    const weekIntMatch = txt.match(/כל\s*(\d+)\s*שבועות/);
    if (weekIntMatch) weekInterval = Math.max(1, Number(weekIntMatch[1]));

    if (/כל\s*יומיים/.test(txt)) dayInterval = 2;
    const dayIntMatch = txt.match(/כל\s*(\d+)\s*ימים/);
    if (dayIntMatch) dayInterval = Math.max(1, Number(dayIntMatch[1]));

    // זיהוי מספרי ימים בחודש מתוך המלל החופשי (למשל: "כל 1 לחודש", "1 ו-15 לחודש", "ב-10 בחודש")
    if (/חודש/.test(txt)) {
      const nums = txt.match(/\b([1-9]|[12][0-9]|3[01])\b/g) || [];
      nums.forEach((nStr) => {
        const n = Number(nStr);
        if (n >= 1 && n <= 31) mdSet.add(n);
      });
    } else {
      const explicitMonthMatches = txt.matchAll(/(?:כל|ב-?)\s*([1-9]|[12][0-9]|3[01])\s*(?:ל|ב)?חודש/g);
      for (const m of explicitMonthMatches) {
        const n = Number(m[1]);
        if (n >= 1 && n <= 31) mdSet.add(n);
      }
    }
  }

  return {
    weekdays: Array.from(wdSet).sort((a, b) => a - b),
    monthDays: Array.from(mdSet).sort((a, b) => a - b),
    weekInterval,
    dayInterval
  };
}

function describeCustomRecurrenceRule(rule) {
  if (!rule) return "";
  const parts = [];
  if (rule.weekdays && rule.weekdays.length) {
    const names = rule.weekdays.map((d) => `יום ${HEB_WEEKDAY_NAMES[d]}`).join(", ");
    parts.push(rule.weekInterval > 1 ? `כל ${rule.weekInterval} שבועות ב-${names}` : `בכל ${names}`);
  }
  if (rule.monthDays && rule.monthDays.length) {
    parts.push(`בכל ${rule.monthDays.join(", ")} לחודש`);
  }
  if (!parts.length && rule.dayInterval > 1) {
    parts.push(`כל ${rule.dayInterval} ימים`);
  }
  return parts.length ? `🔄 יחזור: ${parts.join(" • וגם ")}` : "💡 בחר ימים בשבוע, תאריך בחודש, או הקלד במלל חופשי";
}

function doesDateMatchCustomRecurrence(d, start, rule) {
  if (!rule) return false;
  const hasWd = rule.weekdays && rule.weekdays.length > 0;
  const hasMd = rule.monthDays && rule.monthDays.length > 0;

  let matched = false;
  if (hasWd && rule.weekdays.includes(d.getDay())) {
    if (rule.weekInterval > 1) {
      const diffDays = Math.round((d.getTime() - start.getTime()) / 86400000);
      const diffWeeks = Math.floor(diffDays / 7);
      if (diffWeeks % rule.weekInterval === 0) matched = true;
    } else {
      matched = true;
    }
  }
  if (hasMd && rule.monthDays.includes(d.getDate())) {
    matched = true;
  }
  if (!hasWd && !hasMd && rule.dayInterval > 1) {
    const diffDays = Math.round((d.getTime() - start.getTime()) / 86400000);
    if (diffDays >= 0 && diffDays % rule.dayInterval === 0) matched = true;
  }
  return matched;
}

// =========================
// Edit modal + CRUD
// =========================
function openEditModal({ dateKey, id, title, startTime, endTime, type, owner, goalTitle } = {}) {
  const modal = el("editModal");
  const form = el("editForm");
  if (!modal || !form) return;

  modal.classList.remove("hidden");
  form.reset();

  let dk = dateKey || dateKeyFromDate(state.currentDate);
  if (id && (!state.cache.events?.[dk] || !state.cache.events[dk][id])) {
    const foundBucket = Object.keys(state.cache.events || {}).find((k) => state.cache.events[k]?.[id]);
    if (foundBucket) dk = foundBucket;
  }

  form.elements["date"].value = dk;
  form.elements["owner"].value = owner || (state.currentUser === "shared" ? "shared" : state.currentUser);

  form.dataset.editDateKey = dk || "";
  form.dataset.editId = id || "";

  // מילוי רשימת המטרות של המשתמש לשיוך ישיר לסטטיסטיקה השבועית
  const goalSelect = el("editGoalSelect");
  const populateGoalSelect = (forOwner, selectedGoal = "") => {
    if (!goalSelect) return;
    const effOwner = forOwner === "shared" ? state.currentUser : (forOwner || state.currentUser);
    const userGoals = Object.values(state.goals?.[effOwner] || {});
    goalSelect.innerHTML = `<option value="">ללא מטרה</option>` +
      userGoals
        .filter((g) => g && g.title)
        .map((g) => `<option value="${g.title.replace(/"/g, "&quot;")}">🎯 ${g.title} (${g.weeklyHours} ש׳/שבוע)</option>`)
        .join("");
    if (selectedGoal) {
      goalSelect.value = selectedGoal;
    }
  };
  populateGoalSelect(form.elements["owner"].value, goalTitle || title || "");
  form.elements["owner"].onchange = () => populateGoalSelect(form.elements["owner"].value, goalSelect?.value || "");

  // מילוי מוקדם (למשל משיבוץ מטרה)
  if (!id) {
    if (title) form.elements["title"].value = title;
    if (startTime) form.elements["startTime"].value = startTime;
    if (endTime) form.elements["endTime"].value = endTime;
    if (type) form.elements["type"].value = type;
    if (owner) form.elements["owner"].value = owner;
  }

  // איפוס בורר חזרה מותאמת אישית
  const recSelect = el("editRecurringSelect");
  const customRecBox = el("customRecurringBox");
  const wdBtns = qsa("#customRecWeekdays .weekday-pill");
  const mdayInput = el("customRecMonthDays");
  const freeTxtInput = el("customRecFreeText");
  const previewEl = el("customRecurringPreview");

  wdBtns.forEach((b) => b.classList.remove("active"));
  if (mdayInput) mdayInput.value = "";
  if (freeTxtInput) freeTxtInput.value = "";

  // אם עריכה - למלא
  if (id && dk && state.cache.events[dk] && state.cache.events[dk][id]) {
    const ev = state.cache.events[dk][id];
    form.elements["type"].value = ev.type || "event";
    form.elements["owner"].value = ev.owner || state.currentUser;
    populateGoalSelect(ev.owner || state.currentUser, ev.goalTitle || "");
    form.elements["title"].value = ev.title || "";
    form.elements["description"].value = ev.description || "";
    form.elements["date"].value = ev.dateKey || dk;
    form.elements["startTime"].value = ev.startTime || "";
    form.elements["endTime"].value = ev.endTime || "";
    form.elements["duration"].value = ev.duration != null ? String(ev.duration) : "";
    form.elements["address"].value = ev.address || "";
    form.elements["reminderMinutes"].value = ev.reminderMinutes != null ? String(ev.reminderMinutes) : "";
    if (form.elements["reminderDate"]) form.elements["reminderDate"].value = ev.reminderDate || "";
    if (form.elements["reminderTime"]) form.elements["reminderTime"].value = ev.reminderTime || "";
    form.elements["recurring"].value = ev.recurring || "none";
    form.elements["urgency"].value = ev.urgency || "none";

    if (Array.isArray(ev.recurringWeekdays)) {
      wdBtns.forEach((b) => {
        if (ev.recurringWeekdays.includes(Number(b.dataset.wd))) b.classList.add("active");
      });
    }
    if (mdayInput && ev.recurringMonthDays) {
      mdayInput.value = Array.isArray(ev.recurringMonthDays) ? ev.recurringMonthDays.join(", ") : String(ev.recurringMonthDays);
    }
    if (freeTxtInput && ev.recurringCustomText) {
      freeTxtInput.value = ev.recurringCustomText;
    }
  }

  // 🚗 מיקום ונסיעה
  try {
    const existingEv = id && dk && state.cache.events[dk] ? state.cache.events[dk][id] : null;
    window.BNTravel?.initForm(form, {
      selfId: id || null,
      ev: existingEv,
      getDayEvents: () => state.cache.events?.[form.elements["date"].value] || null
    });
  } catch (e) { console.warn("travel init failed", e); }

  const updateCustomRecUI = () => {
    const isCustom = recSelect && recSelect.value === "custom";
    if (customRecBox) customRecBox.classList.toggle("hidden", !isCustom);
    if (isCustom && previewEl) {
      const selectedWds = wdBtns.filter((b) => b.classList.contains("active")).map((b) => Number(b.dataset.wd));
      const rule = parseCustomRecurrenceRule({
        weekdays: selectedWds,
        monthDaysStr: mdayInput?.value || "",
        freeText: freeTxtInput?.value || ""
      });
      previewEl.textContent = describeCustomRecurrenceRule(rule);
    }
  };

  if (recSelect) {
    recSelect.onchange = updateCustomRecUI;
  }
  wdBtns.forEach((btn) => {
    btn.onclick = () => {
      btn.classList.toggle("active");
      if (recSelect && recSelect.value !== "custom") recSelect.value = "custom";
      updateCustomRecUI();
    };
  });
  qsa("[data-mday-chip]").forEach((chip) => {
    chip.onclick = () => {
      const num = chip.dataset.mdayChip;
      if (!mdayInput) return;
      const cur = mdayInput.value
        .split(/[^0-9]+/)
        .filter(Boolean);
      if (cur.includes(num)) {
        mdayInput.value = cur.filter((x) => x !== num).join(", ");
      } else {
        cur.push(num);
        mdayInput.value = cur.join(", ");
      }
      if (recSelect && recSelect.value !== "custom") recSelect.value = "custom";
      updateCustomRecUI();
    };
  });
  if (mdayInput) mdayInput.oninput = updateCustomRecUI;
  if (freeTxtInput) freeTxtInput.oninput = updateCustomRecUI;
  updateCustomRecUI();

  // כפתורי בחירה מהירה של תזכורת בטופס עריכה
  form.dataset.remInMinutes = "";
  const presetBtns = qsa("#editReminderPresets button");
  const remMinInput = form.elements["reminderMinutes"];
  const remDateInput = form.elements["reminderDate"];
  const remTimeInput = form.elements["reminderTime"];
  const syncPresetHighlight = () => {
    const val = remMinInput ? remMinInput.value : "";
    presetBtns.forEach((b) => {
      if (b.dataset.remMin !== undefined) {
        b.classList.toggle("active", b.dataset.remMin === val && val !== "");
      }
    });
  };
  syncPresetHighlight();
  presetBtns.forEach((b) => {
    b.onclick = () => {
      if (b.dataset.remIn) {
        const minsFromNow = Number(b.dataset.remIn);
        form.dataset.remInMinutes = String(minsFromNow);
        const dt = new Date(Date.now() + minsFromNow * 60000);
        if (remDateInput) remDateInput.value = dateKeyFromDate(dt);
        if (remTimeInput) remTimeInput.value = formatTimeHM(dt);
        if (remMinInput) remMinInput.value = "";
        presetBtns.forEach((btn) => btn.classList.remove("active"));
        b.classList.add("active");
      } else {
        form.dataset.remInMinutes = "";
        if (remMinInput) remMinInput.value = b.dataset.remMin;
        if (remDateInput) remDateInput.value = "";
        if (remTimeInput) remTimeInput.value = "";
        syncPresetHighlight();
      }
    };
  });
  if (remMinInput) {
    remMinInput.oninput = () => {
      form.dataset.remInMinutes = "";
      syncPresetHighlight();
    };
  }
  if (remTimeInput) {
    remTimeInput.oninput = () => {
      form.dataset.remInMinutes = "";
    };
  }

  qsa("[data-close-modal]", modal).forEach((btn) => (btn.onclick = () => modal.classList.add("hidden")));
  const bd = qs(".modal-backdrop", modal);
  if (bd) bd.onclick = () => modal.classList.add("hidden");

  // =========================
  // גלגלת שעות מהירה + חישוב אוטומטי של שעת סיום ומשך
  // =========================
  const startInput = form.elements["startTime"];
  const endInput = form.elements["endTime"];
  const durInput = form.elements["duration"];

  const getActiveQuickDur = () => {
    const activeBtn = qs("#editQuickDurations button.active");
    return activeBtn ? Number(activeBtn.dataset.quickDur || 60) : 60;
  };

  // סימון כפתור המשך לפי האירוע הקיים (או שעה כברירת מחדל)
  {
    let curDur = 60;
    if (startInput.value && endInput.value && !isEndBeforeStart(startInput.value, endInput.value)) {
      curDur = timeToMinutes(endInput.value) - timeToMinutes(startInput.value);
    }
    const durBtns = qsa("#editQuickDurations button");
    const match = durBtns.find((b) => Number(b.dataset.quickDur) === curDur);
    durBtns.forEach((b) => b.classList.toggle("active", match ? b === match : Number(b.dataset.quickDur) === 60));
  }

  const applyStartAndDuration = (startStr, durMins) => {
    if (!startStr) return;
    startInput.value = startStr;
    const endStr = addMinutesToTimeStr(startStr, durMins);
    if (endStr) endInput.value = endStr;
    if (durInput) durInput.value = String(durMins);
    qsa("#editQuickStartTimes button").forEach((b) => {
      b.classList.toggle("active", b.dataset.quickStart === startStr);
    });
  };

  qsa("#editQuickStartTimes button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.quickStart === startInput.value);
    btn.onclick = () => {
      const startStr = btn.dataset.quickStart;
      applyStartAndDuration(startStr, getActiveQuickDur());
    };
  });

  qsa("#editQuickDurations button").forEach((btn) => {
    btn.onclick = () => {
      qsa("#editQuickDurations button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const durMins = Number(btn.dataset.quickDur || 60);
      if (!startInput.value) {
        const now = new Date();
        const nextHour = String(Math.min(22, now.getHours() + 1)).padStart(2, "0") + ":00";
        startInput.value = nextHour;
      }
      applyStartAndDuration(startInput.value, durMins);
    };
  });

  function validateTimesLive() {
    const start = startInput.value;
    const end = endInput.value;

    if (start && (!end || isEndBeforeStart(start, end))) {
      // בחירה אוטומטית של שעת סיום לפי המשך הפעיל (ברירת מחדל שעה קדימה)
      const autoEnd = addMinutesToTimeStr(start, getActiveQuickDur());
      if (autoEnd) endInput.value = autoEnd;
    }
  }

  startInput.onchange = validateTimesLive;
  endInput.onchange = () => {
    const start = startInput.value;
    const end = endInput.value;
    if (start && end && isEndBeforeStart(start, end)) {
      showToast("⛔ שעת סיום חייבת להיות אחרי שעת התחלה");
      endInput.value = addMinutesToTimeStr(start, 60);
    }
  };
}

async function saveEditedEventCleanly({ existingId, prevDk, dateKey, eventObj, toastMsg }) {
  let prevObj = (prevDk && state.cache.events?.[prevDk]?.[existingId]) || state.cache.events?.[dateKey]?.[existingId] || null;
  let actualOldDk = prevDk;
  if (!prevObj) {
    for (const [k, dayBucket] of Object.entries(state.cache.events || {})) {
      if (dayBucket && dayBucket[existingId]) {
        prevObj = dayBucket[existingId];
        if (!actualOldDk) actualOldDk = k;
        break;
      }
    }
  }
  prevObj = prevObj || {};

  const otherBucketsWithId = Object.keys(state.cache.events || {}).filter(
    (k) => k !== dateKey && state.cache.events[k]?.[existingId]
  );
  const dateChanged = Boolean((actualOldDk && actualOldDk !== dateKey) || otherBucketsWithId.length > 0);
  const wasRecurringInstance = Boolean(
    prevObj.isRecurringInstance ||
    prevObj.parentId ||
    /_\d{4}-\d{2}-\d{2}$/.test(String(existingId))
  );

  // אם עורכים מופע בודד של משימה/אירוע חוזר ומעבירים אותו ליום אחר (למשל מהיום למחר) –
  // מנתקים את המופע הספציפי הזה מהחזרה כדי שיעבור רק ליום החדש ולא יישאר ביום הקודם או ייצור סדרה חדשה!
  let effectiveRecurring = eventObj.recurring || "none";
  if (wasRecurringInstance && dateChanged) {
    effectiveRecurring = "none";
  }
  const isRecNow = Boolean(effectiveRecurring && effectiveRecurring !== "none");
  const baseSeriesId = prevObj.parentId || String(existingId).replace(/_\d{4}-\d{2}-\d{2}$/, "");

  const dbMulti = {};

  // מחיקה מוחלטת מכל יום קודם שבו הפריט הופיע
  const oldKeysToRemove = new Set(otherBucketsWithId);
  if (actualOldDk && actualOldDk !== dateKey) oldKeysToRemove.add(actualOldDk);
  if (prevDk && prevDk !== dateKey) oldKeysToRemove.add(prevDk);

  oldKeysToRemove.forEach((oldK) => {
    if (state.cache.events?.[oldK]?.[existingId]) {
      delete state.cache.events[oldK][existingId];
    }
    dbMulti[`${oldK}/${existingId}`] = null;
    cancelDirectReminder(`${oldK}/${existingId}`);

    // אם זה היה מופע של סדרה חוזרת – נסמן על האב שהתאריך הישן הוחרג כדי שהאב לא יצוץ ביום הישן
    if (wasRecurringInstance) {
      markRecurringParentExcludedDate(baseSeriesId, oldK, dbMulti);
    }
    // אם זה היה אב חוזר שהוזז לתאריך אחר – נמחק גם את המופע התואם של היום הישן אם קיים
    const pairedInstId = `${existingId}_${oldK}`;
    if (state.cache.events?.[oldK]?.[pairedInstId]) {
      delete state.cache.events[oldK][pairedInstId];
      dbMulti[`${oldK}/${pairedInstId}`] = null;
      cancelDirectReminder(`${oldK}/${pairedInstId}`);
    }
  });

  if (!state.cache.events[dateKey]) state.cache.events[dateKey] = {};
  const updatedExisting = {
    ...eventObj,
    dateKey,
    recurring: effectiveRecurring,
    _id: existingId,
    parentId: isRecNow ? null : (dateChanged ? null : (prevObj.parentId || null)),
    isRecurringInstance: isRecNow ? null : (dateChanged ? null : (prevObj.isRecurringInstance || null)),
    isRecurringParent: isRecNow ? true : null
  };
  if (Array.isArray(prevObj.excludedDates) && isRecNow) {
    updatedExisting.excludedDates = prevObj.excludedDates;
  }

  state.cache.events[dateKey][existingId] = updatedExisting;
  dbMulti[`${dateKey}/${existingId}`] = updatedExisting;

  el("editModal")?.classList.add("hidden");
  renderCalendar();
  renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
  if (!el("dayModal")?.classList.contains("hidden")) {
    const activeDayKey = state.ui.openDayKey || dateKey;
    renderDayEvents(activeDayKey);
    updateDayRolloverButton(activeDayKey);
  }

  const rTs = getEventReminderTimestamp(updatedExisting, dateKey);
  if (rTs && rTs > Date.now()) {
    scheduleDirectReminder({ id: existingId, dateKey, ev: updatedExisting, targetTs: rTs });
    showToast(`🔔 עודכן! תזכורת ב-${formatTimeHM(new Date(rTs))}`, 3500);
  } else {
    cancelDirectReminder(`${dateKey}/${existingId}`);
    showToast(toastMsg || "עודכן", 2500);
  }

  await update(ref(db, "events"), dbMulti);
  if (isRecNow) {
    await materializeRecurringTask({ ...updatedExisting, __cleanSeriesId: baseSeriesId });
    renderCalendar();
    renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
    if (!el("dayModal")?.classList.contains("hidden")) {
      const activeDayKey = state.ui.openDayKey || dateKey;
      renderDayEvents(activeDayKey);
      updateDayRolloverButton(activeDayKey);
    }
  }
  try { updateStats(); } catch {}
}

async function handleEditFormSubmit(ev) {
  ev.preventDefault();
  const form = ev.target;

  const data = Object.fromEntries(new FormData(form).entries());

  const remMinRaw = data.reminderMinutes !== undefined && data.reminderMinutes !== "" ? Number(data.reminderMinutes) : null;
  const remDateVal = (data.reminderDate || "").trim() || null;
  const remTimeVal = (data.reminderTime || "").trim() || null;

  let reminderCustomTs = null;
  if (form.dataset.remInMinutes) {
    reminderCustomTs = Date.now() + Number(form.dataset.remInMinutes) * 60000;
  } else if (remTimeVal) {
    const baseDk = remDateVal || (data.date && data.date !== "undated" ? data.date : dateKeyFromDate(new Date()));
    const dObj = parseDateKey(baseDk);
    const [rh, rm] = remTimeVal.split(":").map(Number);
    dObj.setHours(rh || 0, rm || 0, 0, 0);
    reminderCustomTs = dObj.getTime();
    if (reminderCustomTs < Date.now() && Date.now() - reminderCustomTs < 60000) {
      reminderCustomTs = Date.now() + 15000;
    }
  } else if (remMinRaw != null && !data.startTime) {
    // אם לא הוזנה שעת התחלה (למשל משימה) והוזנו דקות תזכורת -> תזכורת בעוד X דקות מעכשיו!
    reminderCustomTs = Date.now() + remMinRaw * 60000;
  } else if (data.startTime && data.date && data.date !== "undated") {
    const dObj = parseDateKey(data.date);
    const [sh, sm] = data.startTime.split(":").map(Number);
    dObj.setHours(sh || 0, sm || 0, 0, 0);
    const startTs = dObj.getTime();
    const minsBefore = remMinRaw != null ? remMinRaw : 0;
    const calcTs = startTs - minsBefore * 60000;
    // אם זמן ה-"לפני" כבר עבר אבל שעת האירוע עצמה עוד לפנינו -> נתזכר בשעת האירוע!
    if (calcTs < Date.now() && startTs > Date.now() - 30000) {
      reminderCustomTs = startTs;
    } else {
      reminderCustomTs = calcTs;
    }
  }

  const selectedWds = qsa("#customRecWeekdays .weekday-pill.active").map((b) => Number(b.dataset.wd));
  const customRule = parseCustomRecurrenceRule({
    weekdays: selectedWds,
    monthDaysStr: data.recurringMonthDays || "",
    freeText: data.recurringCustomText || ""
  });

  const eventObj = {
    type: data.type,
    owner: data.owner,
    title: (data.title || "").trim(),
    description: data.description || "",
    dateKey: data.date || "undated",
    startTime: data.startTime || null,
    endTime: data.endTime || null,
    duration: data.duration ? Number(data.duration) : null,
    address: data.address || "",
    reminderMinutes: remMinRaw,
    reminderDate: remDateVal,
    reminderTime: remTimeVal,
    reminderCustomTs: reminderCustomTs,
    remindedAt: null,
    remindedAt_binyamin: null,
    remindedAt_nana: null,
    remindedAt_shared: null,
    notifiedAt: null,
    notifiedAt_binyamin: null,
    notifiedAt_nana: null,
    notifiedAt_shared: null,
    alreadyTriggered: null,
    notifiedForTs: null,
    recurring: data.recurring || "none",
    recurringWeekdays: data.recurring === "custom" ? customRule.weekdays : null,
    recurringMonthDays: data.recurring === "custom" ? customRule.monthDays : null,
    recurringCustomText: data.recurring === "custom" ? (data.recurringCustomText || "").trim() : null,
    goalTitle: (data.goalTitle || "").trim() || null,
    goalId: resolveGoalIdByTitle(data.owner, data.goalTitle),
    urgency: data.urgency || "none"
  };

  // 🚗 שדות נסיעה (צמודים לאירוע, ללא אירועים נפרדים)
  let cancelPrevTravelId = null;
  try {
    const tf = window.BNTravel?.buildFields(
      { ...data, startTime: data.startTime },
      state.cache.events?.[eventObj.dateKey] || null,
      form.dataset.editId || null
    );
    if (tf) {
      cancelPrevTravelId = tf._cancelPrevId;
      eventObj.location = tf.location;
      eventObj.travelToMinutes = tf.travelToMinutes;
      eventObj.travelFromMinutes = tf.travelFromMinutes;
      eventObj.isRoundTrip = tf.isRoundTrip;
    }
    const savedAddr = String(eventObj.address || eventObj.location || "").trim();
    if (eventObj.title && savedAddr) {
      window.BNTravel?.rememberAddress?.(eventObj.title, savedAddr, eventObj.owner);
    }
  } catch (e) { console.warn("travel fields failed", e); }
  if (cancelPrevTravelId && eventObj.dateKey && eventObj.dateKey !== "undated") {
    // ביטול "חזור" באירוע הקודם כדי לא לספור פעמיים
    try {
      const pk = eventObj.dateKey;
      const prev = state.cache.events?.[pk]?.[cancelPrevTravelId];
      if (prev && (prev.travelFromMinutes || prev.isRoundTrip)) {
        prev.travelFromMinutes = 0;
        prev.isRoundTrip = false;
        update(ref(db, `events/${pk}/${cancelPrevTravelId}`), { travelFromMinutes: 0, isRoundTrip: false }).catch(() => {});
      }
    } catch (e) { console.warn("cancel prev return failed", e); }
  }

  if ((remMinRaw != null || reminderCustomTs) && "Notification" in window && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }

// =========================
  // Time sanity check
  // =========================
  if (eventObj.startTime && eventObj.endTime) {
    const s = timeToMinutes(eventObj.startTime);
    const e = timeToMinutes(eventObj.endTime);

    if (e <= s) {
      showToast("⛔ שעת סיום חייבת להיות אחרי שעת התחלה");
      return;
    }
  }
  
  const dateKey = eventObj.dateKey || "undated";
  const existingId = form.dataset.editId || null;

// =========================
  // Conflict check (before save)
  // =========================

  if (eventObj.startTime && eventObj.dateKey && eventObj.dateKey !== "undated") {
    const conflicts = findConflicts(
      eventObj.dateKey,
      eventObj,
      existingId
    );

    if (conflicts.length > 0) {
      openConflictModal({
        newEvent: eventObj,
        conflicts,
        form
      });
      return; // ⛔ עוצר שמירה רגילה
    }
  }
  
if (existingId) {
  const prevDk = form.dataset.editDateKey || dateKey;
  await saveEditedEventCleanly({
    existingId,
    prevDk,
    dateKey,
    eventObj
  });
} else {
  const newRef = push(ref(db, `events/${dateKey}`));
  const newId = newRef.key || String(Date.now());
  const fullObj = { ...eventObj, _id: newId };
  if (!state.cache.events[dateKey]) state.cache.events[dateKey] = {};
  state.cache.events[dateKey][newId] = fullObj;
  el("editModal").classList.add("hidden");
  renderCalendar();
  renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
  if (!el("dayModal")?.classList.contains("hidden")) {
    const activeDayKey = state.ui.openDayKey || dateKey;
    renderDayEvents(activeDayKey);
    updateDayRolloverButton(activeDayKey);
  }
  const rTs = getEventReminderTimestamp(fullObj, dateKey);
  if (rTs && rTs > Date.now()) {
    scheduleDirectReminder({ id: newId, dateKey, ev: fullObj, targetTs: rTs });
    showToast(`🔔 נשמר! תזכורת ב-${formatTimeHM(new Date(rTs))}`, 3500);
  } else {
    showToast("נשמר", 2500);
  }
  await set(newRef, fullObj);

  if (eventObj.recurring && eventObj.recurring !== "none") {
    const parentTask = { ...fullObj, parentId: null, isRecurringParent: true };
    state.cache.events[dateKey][newId] = parentTask;
    await update(newRef, parentTask);
    await materializeRecurringTask(parentTask);
  }
}
}
function openWazeFromForm() {
  const form = el("editForm");
  if (!form) return;
  const address = form.elements["address"].value;
  if (!address) return;
  window.open(`https://waze.com/ul?q=${encodeURIComponent(address)}`, "_blank");
}

// =========================
// Conflict resolution modal
// =========================
function openConflictModal({ newEvent, conflicts, form }) {
  const modal = el("conflictModal");
  const text = el("conflictText");

  const first = conflicts[0];

  text.innerHTML = `
    יש התנגשות עם:<br>
    <b>${first.title}</b><br>
    ${first.startTime}${first.endTime ? " - " + first.endTime : ""}
  `;

  modal.classList.remove("hidden");

  el("conflictEditExisting").onclick = () => {
    modal.classList.add("hidden");
    openEditModal({
      dateKey: first.dateKey,
      id: first._id || first.id
    });
  };

  el("conflictEditNew").onclick = () => {
    modal.classList.add("hidden");
  };

  el("conflictKeepBoth").onclick = async () => {
    modal.classList.add("hidden");

    const dateKey = newEvent.dateKey;
    const isRec = Boolean(newEvent.recurring && newEvent.recurring !== "none");
    const existingEditId = form?.dataset?.editId || null;

    if (existingEditId) {
      const prevDk = form?.dataset?.editDateKey || dateKey;
      await saveEditedEventCleanly({
        existingId: existingEditId,
        prevDk,
        dateKey,
        eventObj: newEvent,
        toastMsg: "עודכן למרות ההתנגשות"
      });
      return;
    }

    const newRef = push(ref(db, `events/${dateKey}`));
    const newId = newRef.key || String(Date.now());
    const fullObj = {
      ...newEvent,
      _id: newId,
      parentId: null,
      isRecurringParent: isRec ? true : null
    };
    if (!state.cache.events[dateKey]) state.cache.events[dateKey] = {};
    state.cache.events[dateKey][newId] = fullObj;
    el("editModal").classList.add("hidden");
    const rTs = getEventReminderTimestamp(fullObj, dateKey);
    if (rTs && rTs > Date.now()) {
      scheduleDirectReminder({ id: newId, dateKey, ev: fullObj, targetTs: rTs });
      showToast(`🔔 נשמר! תזכורת ב-${formatTimeHM(new Date(rTs))}`, 3500);
    } else {
      showToast("נשמר למרות ההתנגשות", 2500);
    }
    await set(newRef, fullObj);
    if (isRec) {
      await materializeRecurringTask(fullObj);
    }
    renderCalendar();
    renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
    if (!el("dayModal")?.classList.contains("hidden")) {
      const activeDayKey = state.ui.openDayKey || dateKey;
      renderDayEvents(activeDayKey);
      updateDayRolloverButton(activeDayKey);
    }
  };

  qsa("[data-close-conflict]", modal).forEach(
    b => b.onclick = () => modal.classList.add("hidden")
  );
}
// =========================
// Weather
// =========================
async function fetchWeatherForDate(date, autoShowIfEmpty) {
  const card = el("dayWeatherContainer");
  if (!card) return;

  try {
    await ensureCityCoords();
  } catch (e) {
    console.error("City geocode failed", e);
    el("dayWeatherTemp").textContent = "שגיאה בזיהוי עיר";
    el("dayWeatherDesc").textContent = "";
    el("dayWeatherExtra").textContent = "";
    card.classList.remove("hidden");
    return;
  }

  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const dayStr = `${y}-${m}-${d}`;

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${state.settings.cityLat}` +
    `&longitude=${state.settings.cityLon}` +
    `&hourly=temperature_2m,precipitation_probability,weather_code` +
    `&timezone=${encodeURIComponent(state.settings.cityTz || "auto")}` +
    `&start_date=${dayStr}&end_date=${dayStr}`;

  try {
    const resp = await fetch(url);
    const data = await resp.json();
    if (!data.hourly || !data.hourly.temperature_2m || !data.hourly.temperature_2m.length) {
      if (autoShowIfEmpty) card.classList.add("hidden");
      return;
    }

    const idx = data.hourly.time.findIndex((t) => t.endsWith("12:00"));
    const i = idx >= 0 ? idx : 0;

    const temp = Math.round(data.hourly.temperature_2m[i]);
    const code = data.hourly.weather_code[i];
    const rain = data.hourly.precipitation_probability[i];

    const mapped = mapOpenMeteoWeather(code);

    el("dayWeatherEmoji").textContent = mapped.emoji;
    el("dayWeatherTemp").textContent = `${temp}°C`;
    el("dayWeatherDesc").textContent = `${mapped.emoji} ${mapped.label}`;
    el("dayWeatherExtra").textContent = rain != null ? `סיכוי למשקעים: ${rain}%` : "";
    card.classList.remove("hidden");
  } catch (err) {
    console.error(err);
    if (!autoShowIfEmpty) {
      el("dayWeatherTemp").textContent = "שגיאה בטעינת מזג האוויר";
      el("dayWeatherDesc").textContent = "";
      el("dayWeatherExtra").textContent = "";
      card.classList.remove("hidden");
    }
  }
}

// =========================
// Nav + filters + shopping
// =========================
const SCREEN_TITLES = {
  calendarSection: "",
  tasksSection: "✅ משימות ואירועים",
  shoppingSection: "🛒 רשימת קניות",
  statsSection: "📊 סטטיסטיקות",
  financeSection: "💰 כספים",
  settingsSection: "⚙️ הגדרות"
};

function setActiveScreenMeta(targetId) {
  document.body.dataset.screen = targetId;
  const t = document.getElementById("screenTitle");
  if (t) t.textContent = SCREEN_TITLES[targetId] || "";
}

function switchScreen(targetId) {
  if (!targetId || !el(targetId)) return;
  const btns = qsa(".bottom-nav .nav-btn");
  btns.forEach((b) => b.classList.toggle("active", b.dataset.target === targetId));
  const settingsHeaderBtn = el("btnHeaderSettings");
  if (settingsHeaderBtn) {
    settingsHeaderBtn.classList.toggle("active", targetId === "settingsSection");
  }
  try { sessionStorage.setItem("bnapp_active_screen", targetId); } catch {}
  qsa(".screen").forEach((s) => s.classList.remove("active"));
  el(targetId)?.classList.add("active");
  setActiveScreenMeta(targetId);

  if (targetId === "statsSection") {
    try { updateStats(); } catch (e) { console.warn("updateStats error:", e); }
    setTimeout(() => {
      try {
        if (workFreeChart) {
          workFreeChart.resize();
          workFreeChart.update();
        }
      } catch {}
    }, 60);
  } else if (targetId === "financeSection") {
    try { window.BNAPPFinance?.onScreenShown(); } catch (e) { console.warn("finance render error:", e); }
  }
}
window.switchScreen = switchScreen;

function initBottomNav() {
  const btns = qsa(".bottom-nav .nav-btn");
  let initialScreen = "calendarSection";
  try {
    const savedScreen = sessionStorage.getItem("bnapp_active_screen");
    if (savedScreen && el(savedScreen)) {
      initialScreen = savedScreen;
    }
  } catch {}

  switchScreen(initialScreen);

  btns.forEach((btn) => {
    btn.addEventListener("click", () => {
      switchScreen(btn.dataset.target);
    });
  });

  const settingsHeaderBtn = el("btnHeaderSettings");
  if (settingsHeaderBtn) {
    settingsHeaderBtn.addEventListener("click", () => {
      if (document.body.dataset.screen === "settingsSection") {
        switchScreen("calendarSection");
      } else {
        switchScreen("settingsSection");
      }
    });
  }
}

function initTasksFilters() {
  const btns = qsa("#tasksTypeSegmented .segmented-btn");
  btns.forEach((btn) => {
    btn.addEventListener("click", () => {
      btns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      renderTasks(btn.dataset.filter);
    });
  });

  // מתגי סינון מהיר בלוח השנה (הכל | רק שלי | משותף) – נשמר גם אחרי סגירת האפליקציה
  const calOwnerBtns = qsa("#calendarOwnerFilter .owner-filter-btn");
  calOwnerBtns.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.ownerFilter === (state.ui.calendarOwnerFilter || "all"));
    btn.onclick = () => {
      calOwnerBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.ui.calendarOwnerFilter = btn.dataset.ownerFilter || "all";
      try { localStorage.setItem("bnapp_cal_owner_filter", state.ui.calendarOwnerFilter); } catch {}
      renderCalendar();
      if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey) {
        renderDayEvents(state.ui.openDayKey);
      }
    };
  });

  // מתגי סינון מהיר בדף משימות (הכל | רק שלי | משותף) – נשמר גם אחרי סגירת האפליקציה
  const taskOwnerBtns = qsa("#tasksOwnerFilter .owner-filter-btn");
  taskOwnerBtns.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.ownerFilter === (state.ui.tasksOwnerFilter || "all"));
    btn.onclick = () => {
      taskOwnerBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.ui.tasksOwnerFilter = btn.dataset.ownerFilter || "all";
      try { localStorage.setItem("bnapp_tasks_owner_filter", state.ui.tasksOwnerFilter); } catch {}
      renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
    };
  });
}

const DEFAULT_SHOPPING_TAB_NAMES = {
  default: "רגיל",
  shabbat: "קניות לשבת",
  pesach: "קניות לפסח",
  holiday: "קניות לחג"
};

const DEFAULT_SHOPPING_FAVORITES = [
  "חלב",
  "לחם",
  "ביצים",
  "גבינה צהובה",
  "קוטג׳",
  "מלפפונים",
  "עגבניות",
  "חזה עוף",
  "נייר טואלט"
];

const SHOPPING_DEPARTMENTS = [
  {
    name: "🥒 ירקות ופירות",
    keywords: [
      "עגבנ", "מלפפון", "בצל", "תפוח", "גזר", "חסה", "פלפל", "גמבה", "אבוקדו",
      "לימון", "בננה", "פטריות", "כוסברה", "פטרוזיליה", "שום", "תפוז", "אבטיח",
      "ענבים", "תות", "בטטה", "קישוא", "חציל", "כרוב", "כרובית", "ברוקולי",
      "סלרי", "שמיר", "נענע", "מנגו", "אפרסק", "אגס", "שזיף", "קלמנטינה", "ירקות", "פירות"
    ]
  },
  {
    name: "🥛 חלב וביצים",
    keywords: [
      "חלב", "גבינ", "קוטג", "יוגורט", "חמאה", "שמנת", "ביצ", "מעדן", "לבנה",
      "שוקו", "מילקי", "צהובה", "בולגרית", "מוצרלה", "ריקוטה", "פרמזן", "קפיר", "אשל", "גיל"
    ]
  },
  {
    name: "🍞 לחם ומאפים",
    keywords: [
      "לחם", "פית", "פיתה", "לחמנ", "חלה", "חלות", "בגט", "טורטיה", "קרואסון",
      "מאפה", "בורקס", "עוגה", "בייגלה"
    ]
  },
  {
    name: "🥩 בשר, עוף ודגים",
    keywords: [
      "עוף", "חזה", "בשר", "בקר", "טחון", "סטייק", "שניצל", "נקניק", "סלמון",
      "דג", "טונה", "פרגית", "פרגיות", "כנפיים", "קבב", "המבורגר", "אנטריקוט", "הודו", "פסטרמה"
    ]
  },
  {
    name: "🥫 מזווה ויבשים",
    keywords: [
      "אורז", "פסטה", "פתיתים", "קוסקוס", "שמן", "קמח", "סוכר", "מלח", "תבלין",
      "רסק", "שימורים", "זיתים", "חומוס", "טחינה", "עדשים", "שעועית", "דבש",
      "ריבה", "קורנפלקס", "שיבולת שועל", "קטשופ", "מיונז", "חרדל", "סויה", "טריאקי", "מרק", "אבקת אפייה"
    ]
  },
  {
    name: "❄️ קפואים",
    keywords: [
      "קפוא", "גליד", "צ'יפס", "ציפס", "פיצה", "מלאווח", "ג'חנון", "אפונה", "תירס קפוא", "שניצל תירס"
    ]
  },
  {
    name: "🧴 ניקיון וטואלטיקה",
    keywords: [
      "נייר טואלט", "סבון", "שמפו", "מרכך", "משחת שיניים", "אקונומיקה", "כביסה",
      "מגבונים", "סקוטש", "שקיות אשפה", "זבל", "נוזל כלים", "פיירי", "דאודורנט",
      "נייר סופג", "אלומיניום", "ניילון נצמד", "סמרטוט", "נוזל רצפות"
    ]
  },
  {
    name: "🍫 חטיפים ומתוקים",
    keywords: [
      "שוקולד", "במבה", "ביסלי", "חטיף", "עוגיות", "וופל", "פיצוחים", "גרעינים",
      "שקדים", "אגוזים", "סוכריות", "מסטיק", "בייגלה", "תפוצ'יפס", "דוריטוס", "מרשמלו"
    ]
  },
  {
    name: "🥤 שתייה ויין",
    keywords: [
      "מים", "קולה", "זירו", "סודה", "מיץ", "בירה", "יין", "תירוש", "קפה",
      "נס קפה", "תה", "אספרסו", "קפסולות", "תרכיז", "פיוז טי", "ספרייט", "פאנטה", "XL", "אקסל"
    ]
  }
];

function classifyShoppingDepartment(text) {
  const clean = (text || "").trim().toLowerCase();
  for (const dept of SHOPPING_DEPARTMENTS) {
    if (dept.keywords.some((kw) => clean.includes(kw))) {
      return dept.name;
    }
  }
  return "📦 כללי";
}

function getSavedShoppingFavorites() {
  if (Array.isArray(state.settings.shoppingFavorites) && state.settings.shoppingFavorites.length) {
    return state.settings.shoppingFavorites;
  }
  try {
    const raw = localStorage.getItem("bnapp_shopping_favorites");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length) return parsed;
    }
  } catch {}
  return [...DEFAULT_SHOPPING_FAVORITES];
}

async function saveShoppingFavoritesList(favs) {
  state.settings.shoppingFavorites = favs;
  try {
    localStorage.setItem("bnapp_shopping_favorites", JSON.stringify(favs));
  } catch {}
  renderShoppingFavoritesBar();
  try {
    await update(ref(db, "settings"), { shoppingFavorites: favs });
  } catch {}
}

function renderShoppingFavoritesBar() {
  const bar = el("shoppingFavoritesBar");
  if (!bar) return;
  const favs = getSavedShoppingFavorites();
  bar.innerHTML = favs
    .map(
      (fav, idx) => `
      <span class="fav-chip">
        <button type="button" class="fav-chip-add" data-fav-name="${fav.replace(/"/g, "&quot;")}">+ ${fav}</button>
        <button type="button" class="fav-chip-del" data-fav-idx="${idx}" title="הסר מהקבועים">×</button>
      </span>
    `
    )
    .join("");

  bar.querySelectorAll(".fav-chip-add").forEach((btn) => {
    btn.onclick = () => {
      const name = btn.dataset.favName;
      if (name) addOrIncrementShoppingItem(name, 1);
    };
  });

  bar.querySelectorAll(".fav-chip-del").forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const idx = Number(btn.dataset.favIdx);
      const next = getSavedShoppingFavorites().filter((_, i) => i !== idx);
      saveShoppingFavoritesList(next);
    };
  });
}

function getSavedShoppingTabNames() {
  let localNames = {};
  try {
    const raw = localStorage.getItem("bnapp_shopping_tab_names");
    if (raw) localNames = JSON.parse(raw) || {};
  } catch {}
  return {
    ...DEFAULT_SHOPPING_TAB_NAMES,
    ...localNames,
    ...(state.settings.shoppingTabNames || {})
  };
}

function applyShoppingTabNames() {
  const names = getSavedShoppingTabNames();
  const listTabs = qsa("#shoppingSection .segmented-btn");
  listTabs.forEach((btn) => {
    const key = btn.dataset.list;
    if (key && names[key]) {
      btn.textContent = names[key];
    }
  });
}

function openShoppingTabRenameBar() {
  const bar = el("shoppingRenameBar");
  const input = el("shoppingTabNameInput");
  if (!bar || !input) return;
  const currentKey = getCurrentShoppingListKey();
  const names = getSavedShoppingTabNames();
  input.value = names[currentKey] || "";
  bar.classList.remove("hidden");
  setTimeout(() => {
    input.focus();
    input.select();
  }, 50);
}

async function saveShoppingTabName() {
  const bar = el("shoppingRenameBar");
  const input = el("shoppingTabNameInput");
  if (!input) return;
  const newName = (input.value || "").trim();
  if (!newName) {
    showToast("נא להזין שם ללשונית");
    return;
  }
  const currentKey = getCurrentShoppingListKey();
  const updated = {
    ...getSavedShoppingTabNames(),
    [currentKey]: newName
  };
  state.settings.shoppingTabNames = updated;
  try {
    localStorage.setItem("bnapp_shopping_tab_names", JSON.stringify(updated));
  } catch {}
  applyShoppingTabNames();
  if (bar) bar.classList.add("hidden");
  showToast(`✏️ שם הלשונית עודכן ל-"${newName}"`);
  try {
    await update(ref(db, "settings/shoppingTabNames"), { [currentKey]: newName });
  } catch (e) {
    console.warn("Failed to sync shopping tab name to Firebase", e);
  }
}

function initShopping() {
  applyShoppingTabNames();
  renderShoppingFavoritesBar();

  const listTabs = qsa("#shoppingSection .segmented-btn");
  listTabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      listTabs.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      renderShoppingList();
      const bar = el("shoppingRenameBar");
      if (bar && !bar.classList.contains("hidden")) {
        const names = getSavedShoppingTabNames();
        const input = el("shoppingTabNameInput");
        if (input) input.value = names[btn.dataset.list] || btn.textContent;
      }
    });
  });

  if (el("btnRenameShoppingTab")) {
    el("btnRenameShoppingTab").onclick = () => {
      const bar = el("shoppingRenameBar");
      if (bar && !bar.classList.contains("hidden")) {
        bar.classList.add("hidden");
      } else {
        openShoppingTabRenameBar();
      }
    };
  }
  if (el("btnSaveShoppingTabName")) {
    el("btnSaveShoppingTabName").onclick = saveShoppingTabName;
  }
  if (el("btnCancelShoppingTabName")) {
    el("btnCancelShoppingTabName").onclick = () => {
      el("shoppingRenameBar")?.classList.add("hidden");
    };
  }
  if (el("shoppingTabNameInput")) {
    el("shoppingTabNameInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        saveShoppingTabName();
      }
    });
  }
  if (el("shoppingInput")) {
    el("shoppingInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addShoppingItem();
      }
    });
  }
  if (el("btnAddShopping")) {
    el("btnAddShopping").onclick = addShoppingItem;
  }

  if (el("btnAddShoppingFav")) {
    el("btnAddShoppingFav").onclick = () => {
      const input = el("shoppingInput");
      const val = (input?.value || "").trim();
      if (!val) {
        showToast("הקלד שם מוצר בשורת ההוספה ולחץ על '+ קבוע'");
        input?.focus();
        return;
      }
      const favs = getSavedShoppingFavorites();
      if (!favs.includes(val)) {
        favs.push(val);
        saveShoppingFavoritesList(favs);
        showToast(`⭐ "${val}" נוסף למוצרים הקבועים!`);
      } else {
        showToast("המוצר כבר נמצא בקבועים");
      }
      if (input) input.value = "";
    };
  }

  if (el("btnToggleShoppingDepts")) {
    el("btnToggleShoppingDepts").onclick = () => {
      state.ui.shoppingSortByDept = !state.ui.shoppingSortByDept;
      el("btnToggleShoppingDepts").classList.toggle("active", state.ui.shoppingSortByDept);
      el("btnToggleShoppingDepts").textContent = state.ui.shoppingSortByDept
        ? "🗂️ מיין לפי מחלקות בסופר"
        : "📋 תצוגת רשימה רגילה";
      renderShoppingList();
    };
  }

  if (el("btnClearCompletedShopping")) {
    el("btnClearCompletedShopping").onclick = async () => {
      const listKey = getCurrentShoppingListKey();
      const itemsObj = state.cache.shopping[listKey] || {};
      const completedIds = Object.entries(itemsObj)
        .filter(([, it]) => it && it.completed)
        .map(([id]) => id);

      if (!completedIds.length) {
        showToast("אין פריטים שסומנו ב-✔ למחיקה");
        return;
      }
      for (const id of completedIds) {
        if (state.cache.shopping[listKey]) delete state.cache.shopping[listKey][id];
        try {
          await remove(ref(db, `shopping/${listKey}/${id}`));
        } catch {}
      }
      renderShoppingList();
      showToast(`🧹 נוקו ${completedIds.length} פריטים שנקנו!`);
    };
  }
}

function getCurrentShoppingListKey() {
  const active = qs("#shoppingSection .segmented-btn.active");
  return active ? (active.dataset.list || "default") : "default";
}

function addOrIncrementShoppingItem(rawText, defaultQty = 1) {
  let text = (rawText || "").trim();
  if (!text) return;

  let qty = Math.max(1, Number(defaultQty) || 1);
  // זיהוי כמות מתוך הטקסט (למשל "חלב x3" או "חלב 3")
  const matchQty = text.match(/^(.*?)\s+[xX×*]?\s*(\d+)$/);
  if (matchQty && matchQty[1].trim()) {
    text = matchQty[1].trim();
    qty = Math.max(1, parseInt(matchQty[2], 10));
  }

  const listKey = getCurrentShoppingListKey();
  const itemsObj = state.cache.shopping[listKey] || {};

  // אם המוצר כבר קיים ברשימה ועדיין לא סומן כנקנה -> נגדיל את הכמות שלו!
  const existingEntry = Object.entries(itemsObj).find(
    ([, it]) => it && !it.completed && (it.text || "").trim() === text
  );

  if (existingEntry) {
    const [existingId, existingItem] = existingEntry;
    const nextQty = (Number(existingItem.qty) || 1) + qty;
    if (state.cache.shopping[listKey]?.[existingId]) {
      state.cache.shopping[listKey][existingId].qty = nextQty;
    }
    renderShoppingList();
    update(ref(db, `shopping/${listKey}/${existingId}`), { qty: nextQty });
    showToast(`🛒 עודכנה כמות: ${text} (x${nextQty})`);
    return;
  }

  const newRef = push(ref(db, `shopping/${listKey}`));
  const newItem = {
    text,
    qty,
    dept: classifyShoppingDepartment(text),
    completed: false
  };
  if (!state.cache.shopping[listKey]) state.cache.shopping[listKey] = {};
  if (newRef.key) state.cache.shopping[listKey][newRef.key] = newItem;
  renderShoppingList();
  set(newRef, newItem);
}

function addShoppingItem() {
  const input = el("shoppingInput");
  const qtyInput = el("shoppingQtyInput");
  const text = (input?.value || "").trim();
  if (!text) return;
  const qty = Math.max(1, Number(qtyInput?.value) || 1);
  addOrIncrementShoppingItem(text, qty);
  if (input) input.value = "";
  if (qtyInput) qtyInput.value = "1";
}

function renderShoppingList() {
  const ul = el("shoppingList");
  if (!ul) return;
  ul.innerHTML = "";

  const listKey = getCurrentShoppingListKey();
  const itemsObj = state.cache.shopping[listKey] || {};
  const entries = Object.entries(itemsObj).map(([id, item]) => ({
    id,
    ...item,
    qty: Math.max(1, Number(item?.qty) || 1),
    dept: item?.dept || classifyShoppingDepartment(item?.text || "")
  }));

  if (!entries.length) {
    ul.innerHTML = `<li class="stats-empty-tab">הרשימה ריקה – הוסף מוצרים או לחץ על הקבועים למעלה ⭐</li>`;
    return;
  }

  const createShoppingItemLi = (entry) => {
    const { id, text, qty, completed } = entry;
    const li = document.createElement("li");
    li.className = "shopping-item";
    if (completed) li.classList.add("completed");

    const labelWrap = document.createElement("div");
    labelWrap.className = "shopping-item-main";

    const label = document.createElement("span");
    label.className = "shopping-item-title";
    label.textContent = text;
    labelWrap.appendChild(label);

    const qtyBox = document.createElement("div");
    qtyBox.className = "shopping-qty-controls";

    const minusBtn = document.createElement("button");
    minusBtn.type = "button";
    minusBtn.className = "qty-step-btn";
    minusBtn.textContent = "−";
    minusBtn.onclick = () => {
      const next = Math.max(1, qty - 1);
      update(ref(db, `shopping/${listKey}/${id}`), { qty: next });
    };

    const qtyBadge = document.createElement("span");
    qtyBadge.className = "shopping-qty-badge";
    qtyBadge.textContent = `x${qty}`;

    const plusBtn = document.createElement("button");
    plusBtn.type = "button";
    plusBtn.className = "qty-step-btn";
    plusBtn.textContent = "+";
    plusBtn.onclick = () => {
      const next = qty + 1;
      update(ref(db, `shopping/${listKey}/${id}`), { qty: next });
    };

    qtyBox.appendChild(minusBtn);
    qtyBox.appendChild(qtyBadge);
    qtyBox.appendChild(plusBtn);

    const actionsBox = document.createElement("div");
    actionsBox.className = "shopping-item-actions";

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "ghost-pill small";
    toggleBtn.textContent = completed ? "בטל ✔" : "✔";
    toggleBtn.onclick = () =>
      update(ref(db, `shopping/${listKey}/${id}`), { completed: !completed });

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "ghost-pill small";
    deleteBtn.textContent = "🗑";
    deleteBtn.onclick = async () => {
      await remove(ref(db, `shopping/${listKey}/${id}`));
      showToast("נמחק");
    };

    actionsBox.appendChild(qtyBox);
    actionsBox.appendChild(toggleBtn);
    actionsBox.appendChild(deleteBtn);

    li.appendChild(labelWrap);
    li.appendChild(actionsBox);
    return li;
  };

  if (!state.ui.shoppingSortByDept) {
    entries
      .sort((a, b) => Number(Boolean(a.completed)) - Number(Boolean(b.completed)))
      .forEach((entry) => ul.appendChild(createShoppingItemLi(entry)));
    return;
  }

  // קיבוץ אוטומטי לפי מחלקות בסופר
  const deptGroups = {};
  entries.forEach((entry) => {
    const d = entry.dept || "📦 כללי";
    if (!deptGroups[d]) deptGroups[d] = [];
    deptGroups[d].push(entry);
  });

  Object.entries(deptGroups).forEach(([deptName, groupItems]) => {
    const headerLi = document.createElement("li");
    headerLi.className = "shopping-dept-header";
    headerLi.innerHTML = `<span>${deptName}</span><span class="dept-count">${groupItems.length}</span>`;
    ul.appendChild(headerLi);

    groupItems
      .sort((a, b) => Number(Boolean(a.completed)) - Number(Boolean(b.completed)))
      .forEach((entry) => ul.appendChild(createShoppingItemLi(entry)));
  });
}

// =========================
// Firebase listeners
// =========================
async function migrateDefaultsOnce() {
  const all = state.cache.events || {};
  const shouldWriteDb = !state._migratedDefaultsDbOnce;
  state._migratedDefaultsDbOnce = true;
  const dbUpdates = {};

  for (const [dk, items] of Object.entries(all)) {
    if (!dk || dk === "undated" || !/^\d{4}-\d{2}-\d{2}$/.test(dk)) continue;
    const day = parseDateKey(dk).getDay();
    const specs = getDailyRoutineSpecsForDay(day, dk);
    const specKeys = new Set(specs.map((s) => s.key));

    for (const [id, ev] of Object.entries(items || {})) {
      if (!ev) continue;
      if (isDefaultEvent(ev) && !specKeys.has(id)) {
        delete items[id];
        if (shouldWriteDb) {
          dbUpdates[`${dk}/${id}`] = null;
        }
        continue;
      }
      // ניקוי אוטומטי של מופעים חוזרים ("לצאת" בערב חג/חג/שבת, "להניח" בחג/חול המועד/שבת) שנוצרו בעבר
      if ((ev.isRecurringInstance || ev.parentId) && shouldSuppressEventBySacredCalendar(ev, dk)) {
        delete items[id];
        if (shouldWriteDb) {
          dbUpdates[`${dk}/${id}`] = null;
        }
      }
    }

    for (const spec of specs) {
      const cur = items[spec.key];
      const desired = {
        _id: spec.key,
        type: "event",
        owner: spec.owner,
        title: spec.title,
        startTime: spec.startTime,
        endTime: spec.endTime,
        statCategory: spec.statCategory,
        dateKey: dk,
        isDefault: true
      };
      if (
        !cur ||
        cur.title !== desired.title ||
        cur.startTime !== desired.startTime ||
        cur.endTime !== desired.endTime ||
        cur.owner !== desired.owner ||
        cur.isDefault !== true
      ) {
        items[spec.key] = desired;
        if (shouldWriteDb) {
          dbUpdates[`${dk}/${spec.key}`] = desired;
        }
      }
    }
  }

  if (shouldWriteDb && Object.keys(dbUpdates).length > 0) {
    update(ref(db, "events"), dbUpdates).catch(() => {});
  }
}

function initFirebaseListeners() {
  onValue(ref(db, "events"), (snap) => {
    state.cache.events = snap.val() || {};
    state.eventsLoaded = true;
    migrateDefaultsOnce();
    renderCalendar();
    if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey) {
      renderDayEvents(state.ui.openDayKey);
    }
    renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
    try { updateStats(); } catch (e) { console.warn("updateStats error:", e); }
    checkDueReminders();
    try { syncWidgetDataAndPreview(); } catch {}
  });

  onValue(ref(db, "goals"), (snap) => {
    state.goals = snap.val() || {};
    updateStats();
  });

  onValue(ref(db, "shopping"), (snap) => {
    state.cache.shopping = snap.val() || {};
    renderShoppingList();
  });

  onValue(ref(db, "settings"), (snap) => {
    const settings = snap.val() || {};
    const coordsChanged =
      settings.cityLat !== state.settings.cityLat || settings.cityLon !== state.settings.cityLon;
    state.settings.city = settings.city || localStorage.getItem("bnapp_city") || null;
    if (settings.city) {
      try { localStorage.setItem("bnapp_city", settings.city); } catch {}
    }
    state.settings.cityLat = settings.cityLat || null;
    state.settings.cityLon = settings.cityLon || null;
    state.settings.cityTz = settings.cityTz || null;
    if (coordsChanged) {
      state.cache.shabbat = {};
      state.cache.hebYears = {};
      state.cache.holidaysLoadedYear = null;
      try { renderCalendar(); } catch {}
      try { ensureHolidayYearData(new Date().getFullYear()).then(() => scheduleDailySummaryAlarm()); } catch {}
    }
    if (settings.dailySummaryTime) {
      state.settings.dailySummaryTime = settings.dailySummaryTime;
      try { localStorage.setItem("bnapp_daily_summary_time", settings.dailySummaryTime); } catch {}
      const tIn = el("settingsSummaryTime");
      if (tIn && document.activeElement !== tIn) tIn.value = settings.dailySummaryTime;
      try { scheduleDailySummaryAlarm(); } catch {}
    }
    if (settings.shoppingTabNames) {
      state.settings.shoppingTabNames = settings.shoppingTabNames;
      try {
        localStorage.setItem(
          "bnapp_shopping_tab_names",
          JSON.stringify({
            ...getSavedShoppingTabNames(),
            ...settings.shoppingTabNames
          })
        );
      } catch {}
      applyShoppingTabNames();
    }
    if (settings.specialEvents) {
      state.settings.specialEvents = settings.specialEvents;
      try {
        localStorage.setItem("bnapp_special_events", JSON.stringify(settings.specialEvents));
      } catch {}
      renderSpecialCountdownsBar();
    }
    state.settings.gihariRules = (settings.gihariRules && typeof settings.gihariRules === "object") ? settings.gihariRules : {};
    try { localStorage.setItem("bnapp_gihari_rules", JSON.stringify(state.settings.gihariRules)); } catch {}
    if (settings.learnedPlaces && typeof settings.learnedPlaces === "object") {
      state.settings.learnedPlaces = settings.learnedPlaces;
      try { window.BNTravel?.syncLearnedFromCloud?.(settings.learnedPlaces); } catch {}
    }
    if (settings.routineManual && typeof settings.routineManual === "object") {
      state.settings.routineManual = settings.routineManual;
      try { localStorage.setItem("bnapp_routine_manual", JSON.stringify(settings.routineManual)); } catch {}
    } else if (state.settings.routineManual && Object.keys(state.settings.routineManual).length) {
      state.settings.routineManual = {};
      try { localStorage.removeItem("bnapp_routine_manual"); } catch {}
    }
    if (settings.routineOverrides && typeof settings.routineOverrides === "object") {
      state.settings.routineOverrides = settings.routineOverrides;
      try { localStorage.setItem("bnapp_routine_overrides", JSON.stringify(settings.routineOverrides)); } catch {}
    }
    if (settings.dutyDays && typeof settings.dutyDays === "object") {
      state.settings.dutyDays = settings.dutyDays;
      try { localStorage.setItem("bnapp_duty_days", JSON.stringify(settings.dutyDays)); } catch {}
      try { renderCalendar(); } catch {}
      if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey) {
        try { refreshDayModalStatusUI(parseDateKey(state.ui.openDayKey)); } catch {}
      }
    } else if (state.settings.dutyDays && Object.keys(state.settings.dutyDays).length) {
      // כל סימוני התורנות נמחקו בענן
      state.settings.dutyDays = {};
      try { localStorage.removeItem("bnapp_duty_days"); } catch {}
      try { renderCalendar(); } catch {}
    }
    if (settings.dayStatuses && typeof settings.dayStatuses === "object") {
      state.settings.dayStatuses = settings.dayStatuses;
      try {
        localStorage.setItem("bnapp_day_statuses", JSON.stringify(settings.dayStatuses));
      } catch {}
      try { renderCalendar(); } catch {}
      if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey) {
        try {
          refreshDayModalStatusUI(parseDateKey(state.ui.openDayKey));
          renderDayEvents(state.ui.openDayKey);
        } catch {}
      }
    }
    if (Array.isArray(settings.shoppingFavorites)) {
      state.settings.shoppingFavorites = settings.shoppingFavorites;
      try {
        localStorage.setItem("bnapp_shopping_favorites", JSON.stringify(settings.shoppingFavorites));
      } catch {}
      renderShoppingFavoritesBar();
    }

    if (settings.snoozeMinutes && Number(settings.snoozeMinutes) > 0) {
      const sMins = Math.max(1, Math.min(180, Math.round(Number(settings.snoozeMinutes))));
      state.settings.snoozeMinutes = sMins;
      try { localStorage.setItem("bnapp_snooze_minutes", String(sMins)); } catch {}
      try { syncSnoozeUI(); } catch {}
    }

    if (settings.gihariVoice) {
      const resolvedSinger = resolveSingerId(settings.gihariVoice);
      state.settings.gihariVoice = resolvedSinger;
      try { localStorage.setItem("bnapp_gihari_voice", resolvedSinger); } catch {}
      try { renderGihariVoiceSelector(); pushGihariVoiceToNative(); } catch {}
    }

    if (settings.alarmChime && ALARM_CHIME_PRESETS[settings.alarmChime]) {
      state.settings.alarmChime = settings.alarmChime;
      try { localStorage.setItem("bnapp_alarm_chime", settings.alarmChime); } catch {}
      try { renderGihariChimeSelector(); } catch {}
    }

    if (settings.alertSoundType && ["notification", "ringtone", "gihari_custom"].includes(settings.alertSoundType)) {
      state.settings.alertSoundType = settings.alertSoundType;
      try { localStorage.setItem("bnapp_alert_sound_type", settings.alertSoundType); } catch {}
      try { syncAlertSoundTypeUI(); } catch {}
      try { pushAlertSoundTypeToNative(settings.alertSoundType); } catch {}
    }

    if (typeof settings.gihariCustomPersona === "string") {
      try {
        if (window.GihariAgent && typeof window.GihariAgent.setCustomPersona === "function") {
          if (window.GihariAgent.getCustomPersona() !== settings.gihariCustomPersona.trim()) {
            window.GihariAgent.setCustomPersona(settings.gihariCustomPersona);
          }
        }
        if (window.GihariUI && typeof window.GihariUI.refreshPersonaUI === "function") {
          window.GihariUI.refreshPersonaUI();
        }
      } catch {}
    }

    state.targets = settings.targets || state.targets;

    el("cityLabel").textContent = state.settings.city || "לא נבחרה";
    const cityIn = el("settingsCityInput");
    if (cityIn && document.activeElement !== cityIn) cityIn.value = state.settings.city || "";
    try { syncWidgetDataAndPreview(coordsChanged); } catch {}
  });
  window._saveGihariPersonaToFirebase = async (personaText) => {
    try {
      await update(ref(db, "settings"), { gihariCustomPersona: String(personaText || "").trim() });
    } catch {}
  };

  if (el("targetSleep")) {
    el("targetSleep").value = state.targets?.["שינה"]?.hours ?? 8;
  }
  if (el("targetWork")) {
    el("targetWork").value = state.targets?.["עבודה"]?.hours ?? 8;
  }
}

async function persistCitySettings(city, coords) {
  state.settings.city = city || null;
  try {
    if (city) localStorage.setItem("bnapp_city", city);
  } catch {}
  state.settings.cityLat = coords ? coords.lat : null;
  state.settings.cityLon = coords ? coords.lon : null;
  state.settings.cityTz = coords ? coords.tz : null;
    state.cache.shabbat = {}; // זמני שבת יחושבו מחדש לפי המיקום החדש
  state.cache.hebYears = {};
  state.cache.holidaysLoadedYear = null;
  el("cityLabel").textContent = city || "לא נבחרה";
  if (el("settingsCityInput")) el("settingsCityInput").value = city || "";
  // כתיבה אטומית אחת – כדי שהמאזין לא יחזיר את העיר הישנה באמצע
  await update(ref(db, "settings"), {
    city: state.settings.city,
    cityLat: state.settings.cityLat,
    cityLon: state.settings.cityLon,
    cityTz: state.settings.cityTz
  });
  renderCalendar();
}

async function saveCitySettings() {
  const city = (el("settingsCityInput").value || "").trim();
  if (!city) {
    showToast("נא להזין שם עיר");
    return;
  }
  const btn = el("btnSaveCity");
  if (btn) { btn.disabled = true; btn.textContent = "..."; }
  try {
    const coords = await lookupCityCoords(city);
    await persistCitySettings(city, coords);
    showToast(`📍 המיקום עודכן ל-${city}`);
  } catch (e) {
    console.error("Failed to save city settings", e);
    showToast("⛔ לא נמצאה עיר בשם הזה – נסה שם אחר (למשל: תל אביב)");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "שמור"; }
  }
}

function useGpsLocation() {
  if (!navigator.geolocation) {
    showToast("המכשיר לא תומך באיתור מיקום");
    return;
  }
  showToast("🛰️ מאתר מיקום...");
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const coords = {
        lat: Number(pos.coords.latitude.toFixed(4)),
        lon: Number(pos.coords.longitude.toFixed(4)),
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Jerusalem"
      };
      let label = "המיקום שלי";
      try {
        const resp = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=json&lat=${coords.lat}&lon=${coords.lon}&accept-language=he&zoom=10`
        );
        const data = await resp.json();
        const a = data.address || {};
        label = a.city || a.town || a.village || a.municipality || label;
      } catch {}
      try {
        await persistCitySettings(label, coords);
        showToast(`📍 המיקום עודכן ל-${label}`);
      } catch {
        showToast("שגיאה בשמירת המיקום");
      }
    },
    () => showToast("⛔ לא ניתנה הרשאת מיקום"),
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 }
  );
}

// =========================
// Theme + notifications
// =========================
function applyTheme(dark) {
  state.ui.darkMode = !!dark;
  document.body.classList.toggle("dark", state.ui.darkMode);
  try { localStorage.setItem("bnappDarkMode", state.ui.darkMode ? "1" : "0"); } catch {}
}
function toggleTheme() { applyTheme(!state.ui.darkMode); }

function initTheme() {
  let dark = false;
  try {
    const saved = localStorage.getItem("bnappDarkMode");
    if (saved === "1") dark = true;
    else if (saved === "0") dark = false;
    else if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) dark = true;
  } catch {
    if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) dark = true;
  }
  applyTheme(dark);
}

async function requestNotifications() {
  getSharedAudioCtx();
  playConfirmTick();

  if (!("Notification" in window)) {
    showToast("הדפדפן לא תומך בהתראות מערכת – התראות קוליות וחלונות קופצים יפעלו באפליקציה");
    triggerReminderAlert({
      id: "test",
      dateKey: dateKeyFromDate(new Date()),
      ev: { title: "בדיקת התראה (ללא תמיכת דפדפן)", startTime: formatTimeHM(new Date()) }
    });
    return;
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    state.ui.notificationsGranted = false;
    showToast("התראות מערכת נחסמו בהגדרות הדפדפן – חלון קופץ וצליל עדיין יפעלו");
    return;
  }

  localStorage.setItem("notificationsEnabled", "true");
  state.ui.notificationsGranted = true;

  // נשלח מיד התראת בדיקה כדי שהמשתמש יראה וישמע שהכל פועל!
  await showSystemNotification(
    "🔔 התראות BNAPP הופעלו בהצלחה!",
    "מעכשיו תקבל תזכורות עם צליל, רטט והתראה בזמן אמת",
    "bnapp-enabled-test"
  );
  showToast("🔔 התראות הופעלו! נשלחה התראת בדיקה", 3500);

  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const token = await getToken(messaging, {
      vapidKey: "BFzkYCDuV_Ij_b3PQtswrDNnPe4xTVUbxYBJKkLx7YEkERrgOSOYC6KeZ1kNUuABeQV1GZ_xYIVnbU27Rseozss",
      serviceWorkerRegistration: registration || undefined
    });

    if (token) {
      await set(ref(db, "notificationTokens/" + token), {
        user: state.currentUser,
        createdAt: Date.now(),
        userAgent: navigator.userAgent
      });
      console.log("FCM TOKEN:", token);
    }
  } catch (err) {
    console.warn("FCM token registration skipped:", err);
  }
}

function testNotificationNow() {
  getSharedAudioCtx();
  triggerReminderAlert({
    id: "test-manual",
    dateKey: dateKeyFromDate(new Date()),
    ev: {
      title: "בדיקת התראה 🔔 הכל עובד מצוין!",
      startTime: formatTimeHM(new Date())
    }
  });
}

function formatReminderLabel(ev) {
  if (!ev) return "";
  if (ev.reminderTime) {
    const dPart = ev.reminderDate ? ` (${ev.reminderDate.slice(8, 10)}/${ev.reminderDate.slice(5, 7)})` : "";
    return `🔔 תזכורת ב-${ev.reminderTime}${dPart}`;
  }
  if (ev.reminderCustomTs) {
    const dt = new Date(ev.reminderCustomTs);
    return `🔔 תזכורת ב-${formatTimeHM(dt)}`;
  }
  if (ev.reminderMinutes !== null && ev.reminderMinutes !== undefined && ev.reminderMinutes !== "") {
    const mins = Number(ev.reminderMinutes);
    if (!Number.isNaN(mins) && mins >= 0) {
      if (mins === 0) return "🔔 תזכורת בזמן האירוע";
      if (mins === 60) return "🔔 תזכורת שעה לפני";
      return `🔔 תזכורת ${mins} דק׳ לפני`;
    }
  }
  return "";
}

function hasExplicitReminderSet(ev) {
  if (!ev) return false;
  return (
    ev.reminderCustomTs != null ||
    ev.reminderTime != null ||
    (ev.reminderMinutes !== null && ev.reminderMinutes !== undefined && ev.reminderMinutes !== "")
  );
}

function getEventReminderTimestamp(ev, fallbackDateKey) {
  if (!ev) return null;
  if (isDefaultEvent(ev) && !hasExplicitReminderSet(ev)) return null;

  if (ev.reminderCustomTs && Number.isFinite(Number(ev.reminderCustomTs))) {
    return Number(ev.reminderCustomTs);
  }
  const dk = (ev.dateKey && ev.dateKey !== "undated") ? ev.dateKey : fallbackDateKey;
  if (ev.reminderTime) {
    const targetDk = ev.reminderDate || (dk && dk !== "undated" ? dk : dateKeyFromDate(new Date()));
    const d = parseDateKey(targetDk);
    const [h, m] = ev.reminderTime.split(":").map(Number);
    d.setHours(Number.isFinite(h) ? h : 0, Number.isFinite(m) ? m : 0, 0, 0);
    return d.getTime();
  }
  if (ev.reminderMinutes !== null && ev.reminderMinutes !== undefined && ev.reminderMinutes !== "") {
    const mins = Number(ev.reminderMinutes);
    if (!Number.isNaN(mins) && mins >= 0 && dk && dk !== "undated") {
      const [h, m] = (ev.startTime || "09:00").split(":").map(Number);
      const d = parseDateKey(dk);
      d.setHours(Number.isFinite(h) ? h : 9, Number.isFinite(m) ? m : 0, 0, 0);
      return d.getTime() - mins * 60000;
    }
  }
  if (!isDefaultEvent(ev) && ev.startTime && dk && dk !== "undated") {
    const [h, m] = ev.startTime.split(":").map(Number);
    if (Number.isFinite(h) && Number.isFinite(m)) {
      const d = parseDateKey(dk);
      d.setHours(h, m, 0, 0);
      return d.getTime();
    }
  }
  return null;
}

function areNotificationsEnabled() {
  return localStorage.getItem("notificationsEnabled") !== "false";
}

// זיהוי מצב השמע של הטלפון / האפליקציה:
// "ring" = צלצול רגוע 8 שניות ואז ג'יחרי מדבר
// "vibrate" = רטט בלבד (ללא צלצול וללא דיבור)
// "silent" = שקט (ללא התראה כלל)
function getEffectiveSoundMode() {
  if (!areNotificationsEnabled()) return "silent";

  // 1) בדיקה מול גשר אנדרואיד מקורי (AudioManager.getRingerMode: 0=SILENT, 1=VIBRATE, 2=NORMAL)
  if (hasNativeAndroidBridge()) {
    try {
      if (typeof window.AndroidBridge.getRingerMode === "function") {
        const nativeMode = window.AndroidBridge.getRingerMode();
        if (nativeMode === 0 || nativeMode === "0" || nativeMode === "silent" || nativeMode === "SILENT") {
          return "silent";
        }
        if (nativeMode === 1 || nativeMode === "1" || nativeMode === "vibrate" || nativeMode === "VIBRATE") {
          return "vibrate";
        }
      } else if (window.AndroidBridge.ringerMode !== undefined) {
        const rm = window.AndroidBridge.ringerMode;
        if (rm === 0 || rm === "silent") return "silent";
        if (rm === 1 || rm === "vibrate") return "vibrate";
      }
    } catch {}
  }

  // 2) בדיקת מצב שמע שנבחר באפליקציה
  try {
    const savedMode = localStorage.getItem("bnapp_sound_mode");
    if (savedMode === "silent" || savedMode === "vibrate" || savedMode === "ring") {
      return savedMode;
    }
  } catch {}

  return "ring";
}

function setAppSoundMode(mode) {
  const validMode = mode === "silent" || mode === "vibrate" ? mode : "ring";
  try {
    localStorage.setItem("bnapp_sound_mode", validMode);
    if (validMode === "silent") {
      localStorage.setItem("notificationsEnabled", "false");
      if (hasNativeAndroidBridge()) {
        try { window.AndroidBridge.setNotificationsEnabled(false); } catch {}
      }
      stopAlarmLoop();
    } else {
      localStorage.setItem("notificationsEnabled", "true");
      if (hasNativeAndroidBridge()) {
        try { window.AndroidBridge.setNotificationsEnabled(true); } catch {}
      }
    }
  } catch {}
  syncSoundModeButtons();
}

function syncSoundModeButtons() {
  const mode = getEffectiveSoundMode();
  qsa("#soundModeSelector [data-sound-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.soundMode === mode);
  });
}

// ======================================================
// סוג צליל התראה: צליל הודעה רגיל / צלצול טלפון / ג'יחרי הקיים
// ======================================================
const ALERT_SOUND_TYPE_LS_KEY = "bnapp_alert_sound_type";
const ALERT_SOUND_TYPE_META = {
  notification: {
    label: "💬 צליל הודעה רגיל של הטלפון",
    file: "./sounds/phone-notification.wav",
    badge: "💬 צליל הודעה רגיל של הטלפון (Notification / SMS)"
  },
  ringtone: {
    label: "📞 צלצול טלפון רגיל (Ringtone)",
    file: "./sounds/phone-ringtone.wav",
    badge: "📞 צלצול טלפון רגיל (Ringtone)"
  },
  gihari_custom: {
    label: "🎙️ צלצול פתיחה + ג'יחרי",
    file: null,
    badge: "🎶 צלצול פתיחה + הקראת ג'יחרי"
  }
};

function getAlertSoundType() {
  const fromState = state.settings?.alertSoundType;
  if (fromState && ALERT_SOUND_TYPE_META[fromState]) return fromState;
  try {
    const saved = localStorage.getItem(ALERT_SOUND_TYPE_LS_KEY);
    if (saved && ALERT_SOUND_TYPE_META[saved]) return saved;
  } catch {}
  return "gihari_custom";
}

function pushAlertSoundTypeToNative(type) {
  if (!hasNativeAndroidBridge()) return;
  const valid = ALERT_SOUND_TYPE_META[type] ? type : getAlertSoundType();
  try {
    if (typeof window.AndroidBridge.setAlertSoundType === "function") {
      window.AndroidBridge.setAlertSoundType(valid);
    } else if (typeof window.AndroidBridge.setNotificationSoundType === "function") {
      window.AndroidBridge.setNotificationSoundType(valid);
    }
  } catch {}
}

function scheduleNativeAndroidAlarm(key, title, body, targetTs) {
  if (!hasNativeAndroidBridge() || !key || !targetTs) return;
  const curType = getAlertSoundType();
  pushAlertSoundTypeToNative(curType);
  try {
    window.AndroidBridge.setNotificationsEnabled(true);
    const tsRounded = Math.round(Number(targetTs));
    if (typeof window.AndroidBridge.scheduleAlarmWithType === "function") {
      window.AndroidBridge.scheduleAlarmWithType(String(key), String(title), String(body), tsRounded, curType);
    } else {
      window.AndroidBridge.scheduleAlarm(String(key), String(title), String(body), tsRounded);
    }
  } catch {}
}

function cancelAllNativeAlarmVariants(dateKey, id, explicitKey = null, { stopServiceOnly = false } = {}) {
  if (!hasNativeAndroidBridge()) return;
  try {
    if (typeof window.AndroidBridge.cancelAlarm === "function") {
      const keys = new Set();
      if (explicitKey) {
        keys.add(String(explicitKey));
        keys.add(`${explicitKey}_snooze`);
      }
      if (dateKey && id) {
        keys.add(`${dateKey}/${id}`);
        keys.add(`${dateKey}/${id}_snooze`);
        keys.add(`${dateKey}-${id}`);
        keys.add(`${dateKey}-${id}_custom`);
        keys.add(`${dateKey}-${id}_snooze`);
      }
      keys.forEach((k) => {
        try { window.AndroidBridge.cancelAlarm(k); } catch {}
      });
    }
    if (stopServiceOnly && typeof window.AndroidBridge.stopAlarmServiceOnly === "function") {
      window.AndroidBridge.stopAlarmServiceOnly();
    } else {
      window.AndroidBridge.stopAlarm();
    }
  } catch {}
}

function syncAlertSoundTypeUI() {
  const cur = getAlertSoundType();
  qsa("#alertSoundTypeSelector [data-alert-sound-type]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.alertSoundType === cur);
  });
  const chimeCard = el("gihariChimeCard");
  if (chimeCard) {
    chimeCard.classList.toggle("is-secondary-sound", cur !== "gihari_custom");
  }
  qsa(".gihari-voice-card").forEach((card) => {
    card.classList.toggle("is-secondary-sound", cur !== "gihari_custom");
  });
  const isNative = hasNativeAndroidBridge();
  const nativeSoundReady = hasNativeSoundEngine();
  const apkVer = getNativeApkVersionLabel();
  const upgradeNotice = el("nativeSoundApkUpgradeNotice");
  if (upgradeNotice) {
    const needsApkUpgrade = isNative && !nativeSoundReady;
    upgradeNotice.classList.toggle("hidden", !needsApkUpgrade);
    upgradeNotice.style.display = needsApkUpgrade ? "block" : "none";
  }
  const hint = el("alertSoundTypeHint");
  if (hint) {
    const suffix = nativeSoundReady
      ? ` • ✅ מנוע אנדרואיד v${apkVer} פעיל (ללא ג'יחרי גם במסך כבוי)`
      : isNative
        ? ` • ⚠️ מותקן APK ישן (${apkVer}) – לחץ על הכפתור למטה להתקנת v4.0.1`
        : "";
    hint.textContent =
      (cur === "notification"
        ? "פעיל כעת: 💬 צליל הודעה רגיל (גלינג קצר בלבד, ללא ג'יחרי)"
        : cur === "ringtone"
          ? "פעיל כעת: 📞 צלצול טלפון רגיל (ללא ג'יחרי)"
          : "פעיל כעת: 🎙️ צלצול פתיחה (8 שניות) + הקראת זמר של ג'יחרי") + suffix;
  }
}

function playSynthPhoneFallback(type) {
  try {
    const ctx = getSharedAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (type === "notification") {
      [
        { t: 0.0, dur: 0.22, f: 783.99 },
        { t: 0.15, dur: 0.45, f: 1046.5 }
      ].forEach((n) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(n.f, now + n.t);
        g.gain.setValueAtTime(0.001, now + n.t);
        g.gain.linearRampToValueAtTime(0.22, now + n.t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.001, now + n.t + n.dur);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now + n.t);
        osc.stop(now + n.t + n.dur + 0.02);
      });
      setTimeout(releaseAudioFocusIfIdle, 850);
      return;
    }
    if (type === "ringtone") {
      const notes = [659.25, 783.99, 987.77, 1318.51, 987.77, 1318.51];
      notes.forEach((f, i) => {
        const st = now + i * 0.18;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(f, st);
        g.gain.setValueAtTime(0.001, st);
        g.gain.linearRampToValueAtTime(0.18, st + 0.015);
        g.gain.exponentialRampToValueAtTime(0.001, st + 0.16);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(st);
        osc.stop(st + 0.17);
      });
      setTimeout(releaseAudioFocusIfIdle, 1400);
    }
  } catch {}
}

function playSystemToneAudio(type, { loop = false, onEnded = null } = {}) {
  const meta = ALERT_SOUND_TYPE_META[type];
  if (!meta || !meta.file) return false;

  // אם אנחנו בתוך APK עם תמיכה בצלילי מערכת מקוריים (RingtoneManager) – ננגן את צליל המערכת האמיתי
  if (hasNativeAndroidBridge()) {
    try {
      if (type === "notification" && typeof window.AndroidBridge.playSystemNotificationSound === "function") {
        window.AndroidBridge.playSystemNotificationSound();
        return true;
      }
      if (type === "ringtone" && typeof window.AndroidBridge.playSystemRingtone === "function") {
        window.AndroidBridge.playSystemRingtone(Boolean(loop));
        return true;
      }
    } catch {}
  }

  try {
    const audio = getBgAudioPlayer();
    audio.onended = () => {
      if (typeof onEnded === "function") onEnded();
      else if (!loop) releaseAudioFocusIfIdle();
    };
    audio.onerror = () => {
      playSynthPhoneFallback(type);
    };
    audio.loop = Boolean(loop);
    audio.src = meta.file;
    audio.defaultPlaybackRate = 1.0;
    audio.playbackRate = 1.0;
    audio.volume = 0.95;
    audio.play().catch(() => {
      playSynthPhoneFallback(type);
    });
    return true;
  } catch {
    playSynthPhoneFallback(type);
    return true;
  }
}

function previewAlertSoundType(typeOverride = null) {
  const type = typeOverride && ALERT_SOUND_TYPE_META[typeOverride] ? typeOverride : getAlertSoundType();
  const meta = ALERT_SOUND_TYPE_META[type];
  stopGihariVoicePreview();
  showToast(`🔊 משמיע דוגמה: ${meta.label}`, 2600);
  if (type === "gihari_custom") {
    previewAlarmChime(getSelectedAlarmChimeKey());
    return;
  }
  playSystemToneAudio(type, { loop: false });
}

async function setAlertSoundType(type, { preview = true } = {}) {
  const valid = ALERT_SOUND_TYPE_META[type] ? type : "gihari_custom";
  state.settings.alertSoundType = valid;
  try { localStorage.setItem(ALERT_SOUND_TYPE_LS_KEY, valid); } catch {}
  syncAlertSoundTypeUI();
  pushAlertSoundTypeToNative(valid);
  if (preview) previewAlertSoundType(valid);
  try { await update(ref(db, "settings"), { alertSoundType: valid }); } catch {}
}

function initAlertSoundTypeSelector() {
  qsa("#alertSoundTypeSelector [data-alert-sound-type]").forEach((btn) => {
    btn.onclick = () => {
      const t = btn.dataset.alertSoundType;
      setAlertSoundType(t, { preview: true });
    };
  });
  const prevBtn = el("btnAlertSoundTypePreview");
  if (prevBtn) prevBtn.onclick = () => previewAlertSoundType();
  const stopBtn = el("btnAlertSoundTypeStop");
  if (stopBtn) {
    stopBtn.onclick = () => {
      stopGihariVoicePreview();
      stopAlarmLoop();
      showToast("⏹️ השמעת הדוגמה הופסקה", 1800);
    };
  }
  syncAlertSoundTypeUI();
  pushAlertSoundTypeToNative(getAlertSoundType());
}

function getSharedAudioCtx() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!window._bnappAudioCtx) {
      window._bnappAudioCtx = new AudioCtx();
    }
    if (window._bnappAudioCtx.state === "suspended") {
      window._bnappAudioCtx.resume().catch(() => {});
    }
    return window._bnappAudioCtx;
  } catch {
    return null;
  }
}

// ======================================================
// PERSISTENT HTML5 <AUDIO> ENGINE FOR BACKGROUND & SCREEN-OFF
// ======================================================
let _keepAliveWavUrl = null;
let _alarmMelodyWavUrl = null;
let _bgAudioEl = null;
let _isAlarmRinging = false;
let _alarmMuted = false;
let _alarmCycleIndex = 0;
let _currentAlarmTitle = "";

function getKeepAliveWavUrl() {
  if (_keepAliveWavUrl) return _keepAliveWavUrl;
  const sampleRate = 22050;
  const durationSec = 3;
  const numSamples = sampleRate * durationSec;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);

  // תדר 30Hz בעוצמה 14 מתוך 32767 – בלתי נשמע לחלוטין לאוזן, אך מונע מאנדרואיד להרדים את הכרטיסייה כשהמסך כבוי!
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const val = Math.sin(2 * Math.PI * 30 * t);
    view.setInt16(44 + i * 2, Math.floor(val * 14), true);
  }
  const blob = new Blob([buffer], { type: "audio/wav" });
  _keepAliveWavUrl = URL.createObjectURL(blob);
  return _keepAliveWavUrl;
}

// ===================================================
// 12 סוגי צלצולים לבחירה (8 שניות לפני שג'יחרי מתחיל לדבר)
// ===================================================
const ALARM_CHIME_PRESETS = {
  zen_harp: {
    label: "🎐 פעמוני זן ונבל",
    desc: "צליל נבל ופעמוני רוח מרגיעים",
    wave: "sine",
    harmonics: [1, 0.22, 0.08],
    decay: 2.0,
    notes: [261.63, 329.63, 392.00, 493.88, 523.25, 392.00, 329.63, 523.25]
  },
  yemen_oud: {
    label: "🪕 עוד תימני אסלי",
    desc: "פריטת עוד מזרחית חמה בסולם חיג'אז",
    wave: "triangle",
    harmonics: [1, 0.45, 0.25],
    decay: 3.4,
    notes: [220.00, 233.08, 277.18, 293.66, 329.63, 349.23, 277.18, 220.00, 277.18, 329.63, 293.66, 220.00]
  },
  zohar_guitar: {
    label: "🎸 סולו גיטרה של המלך (זוהר)",
    desc: "ריף גיטרה ים-תיכוני מרגש בסגנון הפרח בגני",
    wave: "sawtooth",
    harmonics: [0.85, 0.4, 0.2],
    decay: 2.8,
    notes: [329.63, 349.23, 415.30, 440.00, 493.88, 440.00, 415.30, 349.23, 329.63, 415.30, 440.00, 329.63]
  },
  ahuva_bulbul: {
    label: "🎶 בולבול טרנג (אהובה עוזרי)",
    desc: "צליל מיתרים נוסטלגי ומרגש עם וויברטו",
    wave: "triangle",
    harmonics: [0.9, 0.5, 0.3],
    decay: 2.3,
    vibrato: true,
    notes: [293.66, 349.23, 392.00, 440.00, 466.16, 440.00, 392.00, 349.23, 392.00, 293.66]
  },
  darbuka_hafla: {
    label: "🥁 חפלה תימנית ופח זיתים",
    desc: "קצב שמח ומקפיץ של פח תימני ודרבוקה",
    wave: "triangle",
    harmonics: [1, 0.35, 0.15],
    decay: 4.5,
    percussive: true,
    notes: [146.83, 293.66, 220.00, 146.83, 329.63, 293.66, 146.83, 349.23, 329.63, 293.66, 220.00, 293.66, 146.83, 293.66, 329.63, 293.66]
  },
  crystal_bells: {
    label: "🔔 פעמוני קריסטל יוקרתיים",
    desc: "פעמוני בדולח צלולים וזוהרים",
    wave: "sine",
    harmonics: [1, 0.35, 0.2],
    decay: 1.8,
    notes: [523.25, 659.25, 783.99, 1046.50, 783.99, 659.25, 1046.50, 1318.51]
  },
  warm_marimba: {
    label: "🪵 מרימבה חמה (בוקר טרופי)",
    desc: "הקשות עץ חמות ונעימות כמו בשעון יוקרתי",
    wave: "sine",
    harmonics: [1, 0.12, 0.03],
    decay: 4.2,
    notes: [261.63, 329.63, 392.00, 523.25, 392.00, 329.63, 293.66, 349.23, 440.00, 587.33, 440.00, 523.25]
  },
  morning_piano: {
    label: "🎹 פסנתר בוקר קלאסי",
    desc: "אקורדים מלטפים של פסנתר כנף",
    wave: "triangle",
    harmonics: [0.95, 0.3, 0.1],
    decay: 2.2,
    notes: [261.63, 329.63, 392.00, 493.88, 440.00, 349.23, 392.00, 523.25]
  },
  royal_fanfare: {
    label: "🎺 תרועת המלך החגיגית",
    desc: "חצוצרות מלכותיות שקוראות לך להתעורר",
    wave: "sawtooth",
    harmonics: [0.8, 0.5, 0.25],
    decay: 2.5,
    notes: [261.63, 261.63, 392.00, 523.25, 392.00, 523.25, 659.25, 523.25, 659.25, 783.99]
  },
  cosmic_synth: {
    label: "🌌 סינתיסייזר חללי (Ambient)",
    desc: "גלי סאונד עתידניים ומרחפים",
    wave: "sine",
    harmonics: [0.85, 0.4, 0.15],
    decay: 1.4,
    vibrato: true,
    notes: [220.00, 277.18, 329.63, 440.00, 329.63, 493.88, 440.00, 659.25]
  },
  retro_arcade: {
    label: "🕹️ רטרו ארקייד (8-Bit)",
    desc: "מנגינת גיימינג נוסטלגית ומגניבה",
    wave: "square",
    harmonics: [0.7, 0.25, 0.1],
    decay: 3.8,
    notes: [330, 392, 659, 523, 587, 784, 523, 392, 330, 440, 494, 523, 659, 784, 659, 523]
  },
  tropical_kalimba: {
    label: "🌴 קלימבה אפריקאית",
    desc: "תיבת נגינה קסומה ומרגיעה",
    wave: "sine",
    harmonics: [1, 0.28, 0.05],
    decay: 3.2,
    notes: [349.23, 440.00, 523.25, 698.46, 587.33, 523.25, 440.00, 523.25, 698.46, 880.00]
  }
};

const _alarmMelodyWavCache = {};

function getSelectedAlarmChimeKey() {
  const k = state.settings?.alarmChime || localStorage.getItem("bnapp_alarm_chime") || "zen_harp";
  return ALARM_CHIME_PRESETS[k] ? k : "zen_harp";
}

function getAlarmChimePreset(keyOverride = null) {
  const k = keyOverride && ALARM_CHIME_PRESETS[keyOverride] ? keyOverride : getSelectedAlarmChimeKey();
  return ALARM_CHIME_PRESETS[k] || ALARM_CHIME_PRESETS.zen_harp;
}

// מנגינת צלצול מותאמת אישית במשך 8 שניות מלאות (לפני שג'יחרי מתחיל לדבר)
function getAlarmMelodyWavUrl(chimeKeyOverride = null) {
  const chimeKey = chimeKeyOverride && ALARM_CHIME_PRESETS[chimeKeyOverride]
    ? chimeKeyOverride
    : getSelectedAlarmChimeKey();
  if (_alarmMelodyWavCache[chimeKey]) return _alarmMelodyWavCache[chimeKey];

  const preset = getAlarmChimePreset(chimeKey);
  const sampleRate = 22050;
  const notes = preset.notes || [261.63, 329.63, 392.00, 493.88, 523.25, 392.00];
  const totalSec = 8.0;
  const noteDur = totalSec / notes.length;
  const numSamples = Math.floor(sampleRate * totalSec);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);

  const [h1, h2, h3] = preset.harmonics || [0.78, 0.16, 0.06];
  const decayRate = preset.decay || 2.1;

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const noteIdx = Math.min(notes.length - 1, Math.floor(t / noteDur));
    const localT = t - noteIdx * noteDur;
    let freq = notes[noteIdx];
    if (preset.vibrato) {
      freq *= 1 + 0.008 * Math.sin(2 * Math.PI * 6.0 * localT);
    }
    const attack = Math.min(1, localT / (preset.percussive ? 0.015 : 0.05));
    const decay = Math.exp(-localT * decayRate);
    const env = attack * decay;
    let sample =
      (Math.sin(2 * Math.PI * freq * localT) * h1 +
        Math.sin(4 * Math.PI * freq * localT) * h2 +
        Math.sin(6 * Math.PI * freq * localT) * h3) *
      env;
    if (preset.percussive && localT < 0.04) {
      sample += Math.sin(2 * Math.PI * 110 * localT) * (1 - localT / 0.04) * 0.35;
    }
    const pcm = Math.max(-32767, Math.min(32767, Math.floor(sample * 13500)));
    view.setInt16(44 + i * 2, pcm, true);
  }
  const blob = new Blob([buffer], { type: "audio/wav" });
  _alarmMelodyWavCache[chimeKey] = URL.createObjectURL(blob);
  _alarmMelodyWavUrl = _alarmMelodyWavCache[chimeKey];
  return _alarmMelodyWavCache[chimeKey];
}

function getBgAudioPlayer() {
  if (_bgAudioEl) return _bgAudioEl;
  const audio = document.createElement("audio");
  audio.id = "bnappBgAudio";
  audio.setAttribute("playsinline", "true");
  audio.setAttribute("webkit-playsinline", "true");
  audio.referrerPolicy = "no-referrer";
  audio.preload = "none";
  audio.style.display = "none";
  document.body.appendChild(audio);

  _bgAudioEl = audio;
  return _bgAudioEl;
}

function hasActivePendingReminders() {
  const now = Date.now();
  return Object.values(directReminders).some((r) => r && !r.fired && r.targetTs > now - 5000);
}

// שחרור מלא של ערוץ השמע (Audio Focus) כאשר לא מושמעת התראה פעילה,
// כדי שעוצמת המוזיקה בטלפון (Spotify / YouTube / Apple Music) תישאר רגילה ב-100%!
function releaseAudioFocusIfIdle() {
  if (_isAlarmRinging || _isVoicePlaying) return;
  try {
    if (_bgAudioEl) {
      _bgAudioEl.onended = null;
      _bgAudioEl.onerror = null;
      _bgAudioEl.loop = false;
      _bgAudioEl.pause();
      _bgAudioEl.removeAttribute("src");
      try { _bgAudioEl.load(); } catch {}
    }
    if (window._bnappAudioCtx && window._bnappAudioCtx.state === "running") {
      window._bnappAudioCtx.suspend().catch(() => {});
    }
    if ("mediaSession" in navigator) {
      try {
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.playbackState = "none";
      } catch {}
    }
  } catch {}
}

function startBackgroundKeepAliveAudio() {
  // מבוטל בכוונה: לא מפעילים אודיו שקט ברקע כדי לא להנמיך את המוזיקה בטלפון כל עוד אין התראה!
}

function stopKeepAliveAudio() {
  releaseAudioFocusIfIdle();
}

function warmUpSpeechEngine() {
  // מופעל רק בעת התראה אמיתית כדי לא לתפוס Audio Focus סתם
}

// צליל אישור קצר בעת לחיצה על הגדרת תזכורת – משחרר מיד את ערוץ השמע בסיום
function playConfirmTick() {
  if (getEffectiveSoundMode() !== "ring") return;
  try {
    const ctx = getSharedAudioCtx();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 660;
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.13);
    setTimeout(releaseAudioFocusIfIdle, 250);
  } catch {}
}

function playReminderSound(chimeKeyOverride = null, maxDurationSec = 8.0) {
  const mode = getEffectiveSoundMode();
  if (mode === "silent") return;
  if (mode === "vibrate") {
    try {
      if (navigator.vibrate) navigator.vibrate([350, 180, 350, 180, 500]);
    } catch {}
    return;
  }
  if (!chimeKeyOverride) {
    const soundType = getAlertSoundType();
    if (soundType === "notification" || soundType === "ringtone") {
      playSystemToneAudio(soundType, { loop: false });
      return;
    }
  }
  try {
    const ctx = getSharedAudioCtx();
    if (!ctx) return;
    const preset = getAlarmChimePreset(chimeKeyOverride);
    const notes = preset.notes || [261.63, 329.63, 392.00, 493.88, 523.25, 392.00];
    const stepDur = maxDurationSec / notes.length;
    notes.forEach((freq, i) => {
      const startAt = ctx.currentTime + i * stepDur;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = preset.wave || "sine";
      osc.frequency.setValueAtTime(freq, startAt);
      if (preset.vibrato) {
        osc.frequency.linearRampToValueAtTime(freq * 1.012, startAt + stepDur * 0.5);
        osc.frequency.linearRampToValueAtTime(freq, startAt + stepDur * 0.9);
      }
      gain.gain.setValueAtTime(0.001, startAt);
      gain.gain.linearRampToValueAtTime(0.14, startAt + Math.min(0.06, stepDur * 0.2));
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + stepDur * 0.92);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(startAt + stepDur * 0.95);
    });
    setTimeout(releaseAudioFocusIfIdle, Math.ceil(maxDurationSec * 1000) + 250);
  } catch (e) {
    console.warn("Audio reminder failed:", e);
  }
}

function previewAlarmChime(chimeKeyOverride = null) {
  const key = chimeKeyOverride && ALARM_CHIME_PRESETS[chimeKeyOverride]
    ? chimeKeyOverride
    : getSelectedAlarmChimeKey();
  const preset = getAlarmChimePreset(key);
  stopGihariVoicePreview();
  showToast(`🔔 משמיע דוגמת צלצול: ${preset.label}`, 3000);
  try {
    const audio = getBgAudioPlayer();
    const wavUrl = getAlarmMelodyWavUrl(key);
    audio.onended = () => releaseAudioFocusIfIdle();
    audio.onerror = () => {};
    audio.src = wavUrl;
    audio.defaultPlaybackRate = 1.0;
    audio.playbackRate = 1.0;
    audio.volume = 0.9;
    audio.play().catch(() => {
      playReminderSound(key, 4.0);
    });
  } catch {
    playReminderSound(key, 4.0);
  }
}

function renderGihariChimeSelector() {
  const box = el("gihariChimeSelector");
  if (!box) return;
  const cur = getSelectedAlarmChimeKey();
  box.innerHTML = Object.entries(ALARM_CHIME_PRESETS)
    .map(
      ([k, p]) => `
      <button type="button" class="voice-preset-btn chime-preset-btn${k === cur ? " active" : ""}" data-chime="${k}">
        <span class="vp-label">${p.label}</span>
        <span class="vp-desc">${p.desc}</span>
      </button>`
    )
    .join("");
  box.querySelectorAll("[data-chime]").forEach((btn) => {
    btn.onclick = async () => {
      const k = btn.dataset.chime;
      if (!ALARM_CHIME_PRESETS[k]) return;
      state.settings.alarmChime = k;
      try { localStorage.setItem("bnapp_alarm_chime", k); } catch {}
      renderGihariChimeSelector();
      previewAlarmChime(k);
      try { await update(ref(db, "settings"), { alarmChime: k }); } catch {}
    };
  });
  const prevBtn = el("btnGihariChimePreview");
  if (prevBtn) {
    prevBtn.onclick = () => previewAlarmChime(getSelectedAlarmChimeKey());
  }
  const stopBtn = el("btnGihariChimeStop");
  if (stopBtn) {
    stopBtn.onclick = () => {
      stopGihariVoicePreview();
      showToast("⏹️ השמעת הצלצול הופסקה", 1800);
    };
  }
}

function speakGihariLoud(text) {
  if (getEffectiveSoundMode() !== "ring" || !text || _alarmMuted) return;
  if (getAlertSoundType() !== "gihari_custom") return;
  try {
    if ("speechSynthesis" in window) {
      speechSynthesis.cancel();
      speechSynthesis.resume();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "he-IL";
      // הקול נבחר בהגדרות (עמוק/גבוה/תימני וכו')
      const _vp = getGihariVoicePreset();
      utter.rate = _vp.rate;
      utter.pitch = _vp.pitch;
      utter.volume = 1.0;
      if (gihariVoice) utter.voice = gihariVoice;
      speechSynthesis.speak(utter);
    }
  } catch {}
}

function getSnoozeMinutes() {
  const fromState = Number(state.settings?.snoozeMinutes);
  if (fromState > 0 && fromState <= 180) return Math.round(fromState);
  try {
    const saved = Number(localStorage.getItem("bnapp_snooze_minutes"));
    if (saved > 0 && saved <= 180) return Math.round(saved);
  } catch {}
  if (hasNativeAndroidBridge() && typeof window.AndroidBridge.getSnoozeMinutes === "function") {
    try {
      const nVal = Number(window.AndroidBridge.getSnoozeMinutes());
      if (nVal > 0 && nVal <= 180) return Math.round(nVal);
    } catch {}
  }
  return 10;
}

function syncSnoozeUI() {
  const mins = getSnoozeMinutes();
  const input = el("settingsSnoozeMinutes");
  if (input && document.activeElement !== input) {
    input.value = String(mins);
  }
  qsa("#snoozePresetChips [data-snooze-preset]").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.snoozePreset) === mins);
  });
  const modalSnoozeBtn = el("btnReminderSnooze");
  if (modalSnoozeBtn) {
    modalSnoozeBtn.textContent = `⏰ הזכר לי שוב בעוד ${mins} דקות`;
  }
  const luxSnoozeBtn = el("btnLuxAlarmSnooze");
  if (luxSnoozeBtn) {
    luxSnoozeBtn.textContent = `😴 נודניק (${mins} דק׳)`;
  }
  if (hasNativeAndroidBridge() && typeof window.AndroidBridge.setSnoozeMinutes === "function") {
    try { window.AndroidBridge.setSnoozeMinutes(mins); } catch {}
  }
  postToServiceWorker({
    type: "SET_SNOOZE_MINUTES",
    snoozeMinutes: mins
  });
}

async function saveSnoozeMinutes(overrideMins = null) {
  const input = el("settingsSnoozeMinutes");
  const raw = overrideMins != null ? Number(overrideMins) : Number(input?.value || 10);
  if (isNaN(raw) || raw < 1 || raw > 180) {
    showToast("נא לבחור זמן נודניק בין 1 ל-180 דקות");
    return;
  }
  const mins = Math.round(raw);
  state.settings.snoozeMinutes = mins;
  try {
    localStorage.setItem("bnapp_snooze_minutes", String(mins));
  } catch {}
  syncSnoozeUI();
  try {
    await update(ref(db, "settings"), { snoozeMinutes: mins });
  } catch (e) {
    console.warn("Failed saving snoozeMinutes to Firebase", e);
  }
  showToast(`😴 זמן ברירת המחדל לנודניק עודכן ל-${mins} דקות`);
}

function updateReminderStageBadge(text) {
  const badge = el("reminderAlertStageBadge");
  if (badge) badge.textContent = text;
  const luxStatus = el("luxAlarmStatus");
  if (luxStatus) luxStatus.textContent = text;
}

// מפעיל לולאת שעון מעורר רגועה (8 שניות צלצול רגוע ורק לאחר מכן ג'יחרי מדבר אם לא הושתק!)
function startAlarmLoop(titleText = "אירוע ביומן") {
  const soundMode = getEffectiveSoundMode();
  stopAlarmLoop();

  // אם הטלפון על שקט -> ללא התראה קולית או רטט כלל
  if (soundMode === "silent") {
    updateReminderStageBadge("🔕 מצב שקט פעיל – ללא קול וללא רטט");
    return;
  }

  _isAlarmRinging = true;
  _alarmMuted = false;
  _alarmCycleIndex = 0;
  _currentAlarmTitle = titleText;

  const muteBtn = el("btnReminderMuteNow");
  if (muteBtn) {
    muteBtn.classList.remove("muted");
    muteBtn.textContent = "🔇 השתק התראה עכשיו";
  }

  // אם הטלפון על רטט -> התראה ברטט בלבד ללא צלצול וללא דיבור של ג'יחרי!
  if (soundMode === "vibrate") {
    updateReminderStageBadge("📳 מצב רטט – התראה ברטט בלבד (ללא קול)");
    const triggerVibratePulse = () => {
      if (!_isAlarmRinging || _alarmMuted) return;
      try {
        if (navigator.vibrate) navigator.vibrate([400, 180, 400, 180, 600]);
      } catch {}
    };
    triggerVibratePulse();
    let vibCount = 1;
    window._alarmLoopTimer = setInterval(() => {
      if (!_isAlarmRinging || _alarmMuted || vibCount >= 3) {
        clearInterval(window._alarmLoopTimer);
        window._alarmLoopTimer = null;
        return;
      }
      vibCount++;
      triggerVibratePulse();
    }, 3200);
    return;
  }

  // מצב צלצול רגיל ("ring"):
  // בדיקת סוג הצליל שנבחר בהגדרות:
  // 1) "notification" -> צליל הודעה רגיל של הטלפון (קצר ונקי)
  // 2) "ringtone" -> צלצול טלפון רגיל (חוזר עד להשתקה / נודניק)
  // 3) "gihari_custom" -> 8 שניות צלצול פתיחה ואז ג'יחרי מדבר בקול הזמר שנבחר
  const alertSoundType = getAlertSoundType();
  if (alertSoundType === "notification") {
    // גלינג קצר של הודעה בלבד – ללא לופ וללא דיבור של ג'יחרי!
    try { if ("speechSynthesis" in window) speechSynthesis.cancel(); } catch {}
    if (hasNativeAndroidBridge()) {
      try { window.AndroidBridge.stopAlarm(); } catch {}
    }
    updateReminderStageBadge("💬 צליל הודעה רגיל (גלינג קצר – ללא הקראה)");
    try { if (navigator.vibrate) navigator.vibrate([180, 90, 180]); } catch {}
    playSystemToneAudio("notification", {
      loop: false,
      onEnded: () => {
        _isAlarmRinging = false;
        releaseAudioFocusIfIdle();
      }
    });
    window._alarmStepTimer = setTimeout(() => {
      _isAlarmRinging = false;
      releaseAudioFocusIfIdle();
    }, 1500);
    return;
  }

  if (alertSoundType === "ringtone") {
    // צלצול טלפון רגיל ממושך (עד 30 שניות או עד השתקה/נודניק) – ללא דיבור של ג'יחרי!
    try { if ("speechSynthesis" in window) speechSynthesis.cancel(); } catch {}
    if (hasNativeAndroidBridge()) {
      try { window.AndroidBridge.stopAlarm(); } catch {}
    }
    updateReminderStageBadge("📞 צלצול טלפון רגיל (ללא הקראה)");
    try { if (navigator.vibrate) navigator.vibrate([450, 250, 450, 250, 450]); } catch {}
    playSystemToneAudio("ringtone", { loop: true });
    window._alarmStepTimer = setTimeout(() => {
      if (_isAlarmRinging && !_alarmMuted) {
        stopAlarmLoop();
      }
    }, 30000);
    return;
  }

  // שלב 1: במשך 8 שניות מלאות מושמע הצלצול שנבחר בהגדרות.
  // שלב 2: רק לאחר 8 שניות, אם ההתראה לא הושתקה, ג'יחרי מתחיל לדבר בקול הזמר שנבחר!
  const speechText = getCoolGihariAlertLine(titleText);
  const selectedChimeKey = getSelectedAlarmChimeKey();
  const selectedChimePreset = getAlarmChimePreset(selectedChimeKey);
  const selectedVoiceKey = getGihariVoiceKey();
  const selectedVoicePreset = getGihariVoicePreset(selectedVoiceKey);
  const alarmUrl = getAlarmMelodyWavUrl(selectedChimeKey);
  const audio = getBgAudioPlayer();

  audio.loop = false;
  audio.volume = 0.85;

  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: `🔔 תזכורת: ${titleText}`,
        artist: `${selectedVoicePreset.label} – BNAPP`,
        album: "BNAPP"
      });
      navigator.mediaSession.playbackState = "playing";
      navigator.mediaSession.setActionHandler("pause", () => stopAlarmLoop());
      navigator.mediaSession.setActionHandler("stop", () => stopAlarmLoop());
    } catch {}
  }

  const startCalm8SecChimePhase = () => {
    if (!_isAlarmRinging || _alarmMuted || getEffectiveSoundMode() !== "ring") return;
    if (getAlertSoundType() !== "gihari_custom") return;
    if (_alarmCycleIndex >= 3) {
      stopAlarmLoop();
      return;
    }
    _alarmCycleIndex++;

    const curChimeKey = getSelectedAlarmChimeKey();
    const curChimePreset = getAlarmChimePreset(curChimeKey);
    const curAlarmUrl = getAlarmMelodyWavUrl(curChimeKey);

    let secsLeft = 8;
    updateReminderStageBadge(`🎶 ${curChimePreset.label}... ג'יחרי ידבר בעוד ${secsLeft} שניות (אם לא יושתק)`);
    if (window._alarmCountdownInterval) clearInterval(window._alarmCountdownInterval);
    window._alarmCountdownInterval = setInterval(() => {
      if (!_isAlarmRinging || _alarmMuted || getAlertSoundType() !== "gihari_custom") {
        clearInterval(window._alarmCountdownInterval);
        window._alarmCountdownInterval = null;
        return;
      }
      secsLeft = Math.max(0, secsLeft - 1);
      if (secsLeft > 0) {
        updateReminderStageBadge(`🎶 ${curChimePreset.label}... ג'יחרי ידבר בעוד ${secsLeft} שניות (אם לא יושתק)`);
      }
    }, 1000);

    playReminderSound(curChimeKey, 8.0);
    try {
      if (navigator.vibrate) navigator.vibrate([250, 150, 250]);
    } catch {}

    audio.onended = null;
    audio.onerror = null;
    audio.onloadedmetadata = null;
    audio.onplay = null;
    audio.src = curAlarmUrl;
    try {
      audio.preservesPitch = true;
      audio.defaultPlaybackRate = 1.0;
      audio.playbackRate = 1.0;
    } catch {}
    audio.volume = 0.85;
    audio.play().catch(() => {});

    // טיימר קשיח של 8 שניות מלאות לפני שג'יחרי מתחיל לדבר!
    if (window._alarmStepTimer) clearTimeout(window._alarmStepTimer);
    window._alarmStepTimer = setTimeout(() => {
      if (window._alarmCountdownInterval) {
        clearInterval(window._alarmCountdownInterval);
        window._alarmCountdownInterval = null;
      }
      if (!_isAlarmRinging || _alarmMuted || getEffectiveSoundMode() !== "ring") return;
      if (getAlertSoundType() !== "gihari_custom") return;
      startGihariVoicePhase();
    }, 8000);
  };

  const startGihariVoicePhase = () => {
    if (!_isAlarmRinging || _alarmMuted || getEffectiveSoundMode() !== "ring") return;
    if (getAlertSoundType() !== "gihari_custom") return;
    try { audio.pause(); } catch {}
    const activeVoiceKey = getGihariVoiceKey();
    const activeVoicePreset = getGihariVoicePreset(activeVoiceKey);
    const activeSpeechText = getCoolGihariAlertLine(titleText, activeVoiceKey);
    updateReminderStageBadge(`🎙️ ${activeVoicePreset.name} מקריא: "${activeSpeechText}"`);

    // מפעיל הקראה ב-window.speechSynthesis (he-IL): [introPhrase] + [שם המשימה]
    playGihariVoiceWithPreset(titleText, activeVoiceKey, {
      isPreview: false,
      taskTitle: titleText,
      onEnded: () => {
        if (!_isAlarmRinging || _alarmMuted) return;
        window._alarmStepTimer = setTimeout(() => startCalm8SecChimePhase(), 1500);
      }
    });
  };

  startCalm8SecChimePhase();
}

function stopAlarmLoop() {
  _isAlarmRinging = false;
  _isVoicePlaying = false;
  _alarmMuted = true;
  if (hasNativeAndroidBridge()) {
    try { window.AndroidBridge.stopAlarm(); } catch (e) {}
  }
  if (window._alarmLoopTimer) {
    clearInterval(window._alarmLoopTimer);
    window._alarmLoopTimer = null;
  }
  if (window._alarmCountdownInterval) {
    clearInterval(window._alarmCountdownInterval);
    window._alarmCountdownInterval = null;
  }
  if (window._alarmStepTimer) {
    clearTimeout(window._alarmStepTimer);
    window._alarmStepTimer = null;
  }
  try {
    if (navigator.vibrate) navigator.vibrate(0);
  } catch {}
  try {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  } catch {}
  try { window.ShauliTts?.stop(); } catch {}

  const muteBtn = el("btnReminderMuteNow");
  if (muteBtn) {
    muteBtn.classList.add("muted");
    muteBtn.textContent = "🔇 ההתראה הושתקה";
  }
  updateReminderStageBadge("🔇 ההתראה הושתקה");

  releaseAudioFocusIfIdle();
}

async function postToServiceWorker(message) {
  try {
    if (!("serviceWorker" in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const target = (reg && (reg.active || reg.waiting || reg.installing)) || navigator.serviceWorker.controller;
    if (target && typeof target.postMessage === "function") {
      target.postMessage(message);
    }
  } catch (e) {}
}

async function showSystemNotification(title, body, tagKey) {
  const soundMode = getEffectiveSoundMode();
  if (!areNotificationsEnabled() || soundMode === "silent") return;
  const tag = tagKey || `bnapp-rem-${Date.now()}`;
  const snoozeMins = getSnoozeMinutes();
  try {
    postToServiceWorker({
      type: "TRIGGER_SW_NOTIFICATION_NOW",
      key: tag,
      title,
      body,
      soundMode,
      snoozeMinutes: snoozeMins
    });
  } catch {}

  try {
    if ("Notification" in window && Notification.permission === "granted") {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && typeof reg.showNotification === "function") {
          await reg.showNotification(title, {
            body,
            icon: "./icon-192.png",
            badge: "./icon-192.png",
            vibrate: soundMode === "vibrate" ? [350, 180, 350, 180, 500] : [250, 150, 250],
            requireInteraction: true,
            renotify: true,
            tag,
            actions: [
              { action: "mute", title: "🔇 השתק" },
              { action: "snooze", title: `😴 נודניק (${snoozeMins} דק׳)` }
            ],
            data: {
              url: "./",
              key: tag,
              title,
              body,
              soundMode,
              snoozeMinutes: snoozeMins
            }
          });
          return;
        }
      }
      new Notification(title, { body, tag });
    }
  } catch {}
}

// ======================================================
// DIRECT REMINDER SCHEDULER + LIVE VISUAL COUNTDOWN BAR
// ======================================================
const directReminders = {};
const directTimeouts = {};
let activeWakeLock = null;
const TRIGGERED_REMINDERS_LS_KEY = "bnapp_triggered_reminders_v1";

function loadTriggeredRemindersMap() {
  try {
    const raw = localStorage.getItem(TRIGGERED_REMINDERS_LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
    const clean = {};
    let pruned = false;
    Object.entries(parsed).forEach(([k, v]) => {
      const ts = Number(v?.notifiedAt || v?.remindTs || 0);
      if (v && v.alreadyTriggered && (!ts || ts >= cutoff)) {
        clean[k] = v;
      } else {
        pruned = true;
      }
    });
    if (pruned) {
      try { localStorage.setItem(TRIGGERED_REMINDERS_LS_KEY, JSON.stringify(clean)); } catch {}
    }
    return clean;
  } catch {
    return {};
  }
}

function saveTriggeredRemindersMap(map) {
  try {
    localStorage.setItem(TRIGGERED_REMINDERS_LS_KEY, JSON.stringify(map || {}));
  } catch {}
}

function recordLocalTriggeredReminder(key, remindTs = null, notifiedAt = Date.now()) {
  if (!key) return;
  const map = loadTriggeredRemindersMap();
  map[key] = {
    alreadyTriggered: true,
    notifiedAt: Number(notifiedAt) || Date.now(),
    remindTs: remindTs ? Number(remindTs) : null
  };
  saveTriggeredRemindersMap(map);
}

function clearLocalTriggeredReminder(key) {
  if (!key) return;
  const map = loadTriggeredRemindersMap();
  if (key in map) {
    delete map[key];
    saveTriggeredRemindersMap(map);
  }
}

function wasLocalReminderTriggered(key, remindTs = null) {
  if (!key) return false;
  const map = loadTriggeredRemindersMap();
  const entry = map[key];
  if (!entry || !entry.alreadyTriggered) return false;
  if (remindTs && entry.remindTs) {
    // אם המשתמש הגדיר תזכורת חדשה במועד שונה (מעל דקה הפרש) – מאפשרים לה לקפוץ
    if (Math.abs(Number(remindTs) - Number(entry.remindTs)) >= 60000 && Number(remindTs) > Number(entry.notifiedAt || 0)) {
      return false;
    }
  }
  return true;
}

async function ensureWakeLockForShortReminder() {
  try {
    if ("wakeLock" in navigator && !activeWakeLock) {
      activeWakeLock = await navigator.wakeLock.request("screen");
      activeWakeLock.addEventListener("release", () => {
        activeWakeLock = null;
      });
    }
  } catch {}
}

function saveDirectRemindersToStorage() {
  try {
    localStorage.setItem("bnapp_direct_reminders", JSON.stringify(directReminders));
  } catch {}
}

// בודק האם האירוע שייך למשתמש הפעיל כרגע במכשיר (בנימין / ננה / משותף)
function shouldRemindCurrentUser(ev) {
  if (!ev) return true;
  const owner = ev.owner || "shared";
  const currentUser = state.currentUser || "binyamin";
  if (owner === "shared") return true;
  return owner === currentUser;
}

function wasEventRemindedForCurrentUser(ev, key = null, remindTs = null) {
  if (key && wasLocalReminderTriggered(key, remindTs)) return true;
  if (!ev) return false;

  // אם הוגדרה תזכורת עתידית חדשה שונה מ-notifiedForTs, אל תחסום אותה
  if (remindTs && ev.notifiedForTs && Number(remindTs) - Number(ev.notifiedForTs) >= 60000 && Number(remindTs) > Number(ev.notifiedAt || 0)) {
    return false;
  }

  const currentUser = state.currentUser || "binyamin";
  const owner = ev.owner || "shared";

  if (ev[`notifiedAt_${currentUser}`] || ev[`remindedAt_${currentUser}`]) {
    return true;
  }

  if (owner === "shared") {
    const otherUser = currentUser === "nana" ? "binyamin" : (currentUser === "binyamin" ? "nana" : null);
    const triggeredOnlyByOther = Boolean(
      otherUser &&
      !ev[`notifiedAt_${currentUser}`] &&
      !ev[`remindedAt_${currentUser}`] &&
      (ev[`notifiedAt_${otherUser}`] || ev[`remindedAt_${otherUser}`])
    );
    if (!triggeredOnlyByOther && (ev.alreadyTriggered === true || ev.notifiedAt || ev.remindedAt)) {
      return true;
    }
    return false;
  }

  return Boolean(ev.alreadyTriggered === true || ev.notifiedAt || ev.remindedAt);
}

function getRemindedUpdatePayload(ev, now, remindTs = null) {
  const currentUser = state.currentUser || "binyamin";
  const owner = ev?.owner || "shared";
  const base = {
    alreadyTriggered: true,
    notifiedAt: now,
    notifiedForTs: remindTs ? Number(remindTs) : (ev?.reminderCustomTs || now),
    [`notifiedAt_${currentUser}`]: now,
    [`remindedAt_${currentUser}`]: now
  };
  if (owner === "shared") {
    return base;
  }
  return {
    ...base,
    remindedAt: now
  };
}

function getClearRemindedPayload() {
  return {
    remindedAt: null,
    remindedAt_binyamin: null,
    remindedAt_nana: null,
    remindedAt_shared: null,
    notifiedAt: null,
    notifiedAt_binyamin: null,
    notifiedAt_nana: null,
    notifiedAt_shared: null,
    alreadyTriggered: null,
    notifiedForTs: null
  };
}

function syncRemindersForCurrentUser() {
  Object.keys(directReminders).forEach((key) => {
    const rem = directReminders[key];
    if (!rem) return;
    const cachedEv = state.cache.events?.[rem.dateKey]?.[rem.id];
    const owner = cachedEv?.owner || rem.owner || "shared";
    if (!shouldRemindCurrentUser({ owner })) {
      cancelDirectReminder(key);
    }
  });
  checkDueReminders();
  renderActiveRemindersBar();
}

function loadDirectRemindersFromStorage() {
  try {
    const raw = localStorage.getItem("bnapp_direct_reminders");
    if (!raw) return;
    const parsed = JSON.parse(raw);
    const now = Date.now();
    let dirty = false;
    Object.entries(parsed || {}).forEach(([key, rem]) => {
      if (!rem || rem.fired) {
        dirty = true;
        return;
      }
      if (!shouldRemindCurrentUser({ owner: rem.owner || "shared" })) return;
      if (wasLocalReminderTriggered(key, rem.targetTs)) {
        dirty = true;
        return;
      }
      // התראה שזמנה כבר חלף לפני פתיחת האפליקציה (הופעלה בזמן אמת ב-SW / Push / Android Alarm) –
      // מסמנים אותה כהופעלה ולא מקפיצים אותה שוב בכניסה לאפליקציה!
      if (Number(rem.targetTs) <= APP_SESSION_OPENED_AT - 2000) {
        recordLocalTriggeredReminder(key, rem.targetTs, Number(rem.targetTs) || now);
        dirty = true;
        return;
      }
      directReminders[key] = rem;
      armDirectTimeout(key);
    });
    if (dirty) saveDirectRemindersToStorage();
    renderActiveRemindersBar();
    if (hasActivePendingReminders()) {
      startBackgroundKeepAliveAudio();
    }
  } catch {}
}

function armDirectTimeout(key) {
  const rem = directReminders[key];
  if (!rem || rem.fired) return;
  if (directTimeouts[key]) clearTimeout(directTimeouts[key]);

  const delay = Math.max(0, rem.targetTs - Date.now());
  if (delay <= 60 * 60 * 1000) {
    ensureWakeLockForShortReminder();
    startBackgroundKeepAliveAudio();
  }
  directTimeouts[key] = setTimeout(() => {
    fireDirectReminder(key);
  }, delay);
}

function scheduleDirectReminder({ id, dateKey, ev, targetTs }) {
  if (!id || !targetTs) return;
  const dk = dateKey || "undated";
  const key = `${dk}/${id}`;

  // אם האירוע שייך למשתמש השני (למשל אירוע של ננה כשבנימין מחובר במכשיר שלו) –
  // לא מפעילים שעון במכשיר הזה, אלא רק שומרים בענן כדי שהמכשיר של המשתמש השני יקבל את ההתראה!
  if (ev && !shouldRemindCurrentUser(ev)) {
    cancelDirectReminder(key);
    return;
  }

  // תזכורת חדשה במועד עתידי מאפסת רישום הפעלה מקומי ישן
  if (Number(targetTs) > Date.now()) {
    clearLocalTriggeredReminder(key);
  }

  // הגדרת תזכורת חדשה מפעילה אוטומטית את מצב ההתראות אם היה כבוי
  localStorage.setItem("notificationsEnabled", "true");

  const title = ev?.title || "אירוע / משימה";
  const startTime = ev?.startTime || "";
  const owner = ev?.owner || "shared";
  const timeInfo = startTime ? `שעה: ${startTime}` : `שעת תזכורת: ${formatTimeHM(new Date(targetTs))}`;

  getSharedAudioCtx();
  playConfirmTick();

  // אם אנחנו בתוך אפליקציית האנדרואיד המותקנת (BNAPP.apk) – רושמים שעון מעורר אמיתי עם סוג הצליל הנבחר!
  if (hasNativeAndroidBridge()) {
    scheduleNativeAndroidAlarm(key, title, `${title} • ${timeInfo}`, targetTs);
  }

  directReminders[key] = {
    key,
    id,
    dateKey: dk,
    title,
    startTime,
    owner,
    targetTs: Number(targetTs),
    scheduledAt: Date.now(),
    fired: false
  };

  saveDirectRemindersToStorage();
  armDirectTimeout(key);
  startBackgroundKeepAliveAudio();
  renderActiveRemindersBar();

  if (!hasNativeAndroidBridge()) {
    postToServiceWorker({
      type: "SCHEDULE_SW_NOTIFICATION",
      key,
      title: `⏰ תזכורת BNAPP: ${title}`,
      body: `${title} • ${timeInfo}`,
      targetTs: Number(targetTs),
      soundMode: getEffectiveSoundMode(),
      alertSoundType: typeof getAlertSoundType === "function" ? getAlertSoundType() : "notification",
      snoozeMinutes: getSnoozeMinutes()
    });
  }
}

function cancelDirectReminder(key) {
  if (hasNativeAndroidBridge()) {
    cancelAllNativeAlarmVariants(null, null, key, { stopServiceOnly: true });
  }
  if (directTimeouts[key]) {
    clearTimeout(directTimeouts[key]);
    delete directTimeouts[key];
  }
  if (directReminders[key]) {
    delete directReminders[key];
    saveDirectRemindersToStorage();
  }
  postToServiceWorker({
    type: "CANCEL_SW_NOTIFICATION",
    key
  });
  if (!hasActivePendingReminders() && !_isAlarmRinging) {
    stopKeepAliveAudio();
  }
  renderActiveRemindersBar();
}

function fireDirectReminder(key) {
  const rem = directReminders[key];
  if (!rem || rem.fired) return;
  rem.fired = true;

  // ביטול מיידי של ה-AlarmManager וה-SW המקבילים (כולל מפתח עם לוכסן "/") כדי שלעולם לא יופעל ג'יחרי כפול ברקע!
  if (hasNativeAndroidBridge()) {
    cancelAllNativeAlarmVariants(rem.dateKey, rem.id, key, { stopServiceOnly: true });
  }
  postToServiceWorker({ type: "CANCEL_SW_NOTIFICATION", key });

  if (directTimeouts[key]) {
    clearTimeout(directTimeouts[key]);
    delete directTimeouts[key];
  }
  delete directReminders[key];
  saveDirectRemindersToStorage();
  renderActiveRemindersBar();

  const { id, dateKey, title, startTime, owner, targetTs } = rem;
  const cachedEv = state.cache.events?.[dateKey]?.[id];
  const effectiveEv = cachedEv || { title, startTime, owner: owner || "shared", _id: id, dateKey };

  // מניעת קפיצה כפולה: אם האירוע כבר בוצע או כבר הופעלה עבורו התראה במועדה – לא מקפיצים שוב!
  if (id !== "test" && id !== "test-manual") {
    if (cachedEv?.completed === true) return;
    if (wasEventRemindedForCurrentUser(cachedEv, key, targetTs)) return;
    if (!shouldRemindCurrentUser(effectiveEv) || shouldSuppressEventOnDate(effectiveEv, dateKey)) {
      return;
    }
  }

  const now = Date.now();
  if (id !== "test" && id !== "test-manual") {
    recordLocalTriggeredReminder(key, targetTs || now, now);
  }
  const remPayload = getRemindedUpdatePayload(effectiveEv, now, targetTs || now);
  if (cachedEv) {
    Object.assign(cachedEv, remPayload);
  }
  if (id && dateKey && id !== "test" && id !== "test-manual") {
    update(ref(db, `events/${dateKey}/${id}`), remPayload).catch(() => {});
  }

  triggerReminderAlert({
    id,
    dateKey,
    ev: effectiveEv
  });
}

window._onSwReminderFired = (msg) => {
  if (!msg || !msg.key) return;
  const now = Date.now();
  const key = msg.key;
  if (directReminders[key]) {
    fireDirectReminder(key);
    return;
  }
  // אם ההתראה כבר קפצה ב-Service Worker בזמן אמת – רושמים אותה כ-alreadyTriggered כדי שלא תקפוץ שוב בכניסה
  recordLocalTriggeredReminder(key, msg.targetTs || now, msg.notifiedAt || now);
  const parts = String(key).split("/");
  if (parts.length === 2) {
    const [dk, id] = parts;
    const cachedEv = state.cache.events?.[dk]?.[id];
    const remPayload = getRemindedUpdatePayload(cachedEv || { owner: "shared" }, msg.notifiedAt || now, msg.targetTs || now);
    if (cachedEv) Object.assign(cachedEv, remPayload);
    if (dk && id && id !== "test" && id !== "test-manual") {
      update(ref(db, `events/${dk}/${id}`), remPayload).catch(() => {});
    }
  }
};

window._onSwFiredRemindersSync = (items) => {
  if (!items || typeof items !== "object") return;
  Object.entries(items).forEach(([key, info]) => {
    if (!key || !info) return;
    const notifiedAt = Number(info.notifiedAt || Date.now());
    const targetTs = Number(info.targetTs || notifiedAt);
    recordLocalTriggeredReminder(key, targetTs, notifiedAt);
    if (directReminders[key]) {
      cancelDirectReminder(key);
    }
    const parts = String(key).split("/");
    if (parts.length === 2) {
      const [dk, id] = parts;
      const cachedEv = state.cache.events?.[dk]?.[id];
      if (cachedEv && !wasEventRemindedForCurrentUser(cachedEv, null, targetTs)) {
        const remPayload = getRemindedUpdatePayload(cachedEv, notifiedAt, targetTs);
        Object.assign(cachedEv, remPayload);
        update(ref(db, `events/${dk}/${id}`), remPayload).catch(() => {});
      }
    }
  });
};

function formatCountdownMMSS(msRemaining) {
  const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function renderActiveRemindersBar() {
  // ביטול הצגת סרגל הספירה לאחור על המסך (ההתראות ממשיכות לפעול ברקע כרגיל)
  const bar = el("activeRemindersBar");
  if (!bar) return;
  bar.classList.add("hidden");
  bar.innerHTML = "";
}

function tickDirectReminders() {
  const now = Date.now();
  Object.keys(directReminders).forEach((key) => {
    const rem = directReminders[key];
    if (!rem || rem.fired) return;
    if (now >= rem.targetTs) {
      fireDirectReminder(key);
    }
  });
  renderActiveRemindersBar();
  checkDueReminders();
}

function triggerReminderAlert(item) {
  const soundMode = getEffectiveSoundMode();
  if (!areNotificationsEnabled() || soundMode === "silent") {
    if (item && (item.id === "test" || item.id === "test-manual")) {
      showToast("🔕 הטלפון/אפליקציה במצב שקט – ללא התראה (ניתן לשנות לצלצול או רטט בהגדרות)", 4000);
    }
    return;
  }
  const { id, dateKey, ev } = item;
  if (id !== "test" && id !== "test-manual" && ev && !shouldRemindCurrentUser(ev)) {
    return;
  }
  const titleText = ev?.alertTitle || ev?.title || "אירוע / משימה";
  const timeInfo = ev?.startTime ? `שעה: ${ev.startTime}` : (ev?.reminderTime ? `שעת תזכורת: ${ev.reminderTime}` : "");
  const notifBody = timeInfo ? `${titleText} • ${timeInfo}` : titleText;
  const snoozeMins = getSnoozeMinutes();

  // כשהאפליקציה פתוחה על המסך – מבטלים את כל וריאציות ה-AlarmManager המקבילות (כולל לוכסן "/") ועוצרים סאונד כפול
  if (hasNativeAndroidBridge()) {
    cancelAllNativeAlarmVariants(dateKey, id);
    if (getAlertSoundType() !== "gihari_custom") {
      [350, 1200, 2500].forEach((ms) => {
        setTimeout(() => {
          try {
            if (typeof window.AndroidBridge.stopAlarmServiceOnly === "function") {
              window.AndroidBridge.stopAlarmServiceOnly();
            } else if (!hasNativeSoundEngine()) {
              window.AndroidBridge.stopAlarm();
            }
          } catch {}
        }, ms);
      });
    }
  }

  // מפעיל את ההתראה לפי סוג הצליל שנבחר (הודעה = גלינג קצר בלבד; צלצול = צלצול טלפון; ג'יחרי = 8 שניות + הקראה)
  startAlarmLoop(titleText);

  // בדפדפן ווב רגיל (ללא גשר אנדרואיד) – מציגים גם התראת מערכת
  if (!hasNativeAndroidBridge()) {
    showSystemNotification(`⏰ תזכורת: ${titleText}`, notifBody, `${dateKey}-${id}-${Date.now()}`);
  }

  const executeSnoozeAction = async () => {
    stopAlarmLoop();
    el("reminderAlertModal")?.classList.add("hidden");
    el("luxuryTopAlarmBanner")?.classList.add("hidden");

    const mins = getSnoozeMinutes();
    const snoozeTs = Date.now() + mins * 60 * 1000;
    const snoozeDate = new Date(snoozeTs);
    const targetId = id || "snooze";
    const targetDk = dateKey || dateKeyFromDate(new Date());

    if (hasNativeAndroidBridge() && typeof window.AndroidBridge.snoozeAlarmNow === "function") {
      try {
        window.AndroidBridge.snoozeAlarmNow(`${targetDk}/${targetId}`, titleText, notifBody, mins);
      } catch {}
    }

    scheduleDirectReminder({
      id: targetId,
      dateKey: targetDk,
      ev: ev || { title: titleText },
      targetTs: snoozeTs
    });

    const clearRem = getClearRemindedPayload();
    if (state.cache.events[targetDk]?.[targetId]) {
      Object.assign(state.cache.events[targetDk][targetId], {
        reminderCustomTs: snoozeTs,
        reminderDate: dateKeyFromDate(snoozeDate),
        reminderTime: formatTimeHM(snoozeDate),
        ...clearRem
      });
    }
    showToast(`😴 נודניק הופעל – נזכיר שוב בעוד ${mins} דקות`);
    if (targetId !== "test" && targetId !== "test-manual") {
      await update(ref(db, `events/${targetDk}/${targetId}`), {
        reminderCustomTs: snoozeTs,
        reminderDate: dateKeyFromDate(snoozeDate),
        reminderTime: formatTimeHM(snoozeDate),
        ...clearRem
      });
    }
  };

  // חלונית התראה עליונה יוקרתית (בחלק העליון של המסך עם השתק ונודניק בלחיצה אחת)
  const topBanner = el("luxuryTopAlarmBanner");
  if (topBanner) {
    if (el("luxAlarmTitle")) el("luxAlarmTitle").textContent = titleText;
    if (el("luxAlarmMeta")) el("luxAlarmMeta").textContent = timeInfo || "הגיע זמן התזכורת";
    if (el("luxAlarmClock")) el("luxAlarmClock").textContent = formatTimeHM(new Date());
    if (el("btnLuxAlarmSnooze")) {
      el("btnLuxAlarmSnooze").textContent = `😴 נודניק (${snoozeMins} דק׳)`;
      el("btnLuxAlarmSnooze").onclick = executeSnoozeAction;
    }
    if (el("btnLuxAlarmMute")) {
      el("btnLuxAlarmMute").onclick = () => {
        stopAlarmLoop();
        topBanner.classList.add("hidden");
        el("reminderAlertModal")?.classList.add("hidden");
        showToast("🔇 ההתראה הושתקה", 2000);
      };
    }
    topBanner.classList.remove("hidden");
  }

  // חלון התראה קופץ בתוך האפליקציה (נשאר פעיל כרגיל כשנמצאים בתוך האפליקציה!)
  const modal = el("reminderAlertModal");
  if (modal) {
    el("reminderAlertTitle").textContent = titleText;
    el("reminderAlertMeta").textContent = timeInfo || "הגיע זמן התזכורת שהגדרת!";
    if (el("btnReminderSnooze")) {
      el("btnReminderSnooze").textContent = `⏰ הזכר לי שוב בעוד ${snoozeMins} דקות`;
    }
    modal.classList.remove("hidden");

    const muteNowBtn = el("btnReminderMuteNow");
    if (muteNowBtn) {
      muteNowBtn.onclick = () => {
        stopAlarmLoop();
        topBanner?.classList.add("hidden");
        showToast("🔇 השמע הושתק", 2000);
      };
    }

    const backdrop = el("reminderAlertBackdrop") || modal.querySelector(".modal-backdrop");
    if (backdrop) {
      backdrop.onclick = () => {
        stopAlarmLoop();
        topBanner?.classList.add("hidden");
        modal.classList.add("hidden");
      };
    }

    el("btnReminderDone").onclick = () => {
      stopAlarmLoop();
      topBanner?.classList.add("hidden");
      modal.classList.add("hidden");
      if (id && id !== "test" && id !== "test-manual") {
        toggleTaskDone({ ...ev, id, _id: id, dateKey });
      }
    };

    el("btnReminderSnooze").onclick = executeSnoozeAction;

    el("btnReminderDismiss").onclick = () => {
      stopAlarmLoop();
      topBanner?.classList.add("hidden");
      modal.classList.add("hidden");
    };
  } else {
    showToast(`🔔 תזכורת: ${titleText}`, 6000);
  }
}

function checkDueReminders() {
  if (!areNotificationsEnabled()) return;
  if (!state.eventsLoaded) return;
  const now = Date.now();
  const allEvents = state.cache.events || {};

  Object.entries(allEvents).forEach(([dateKey, dayItems]) => {
    Object.entries(dayItems || {}).forEach(([id, ev]) => {
      if (!ev || ev.completed === true) return;
      if (shouldSuppressEventOnDate(ev, dateKey)) return;

      const key = `${dateKey}/${id}`;

      // בדיקת שיוך למשתמש (ננה / בנימין / משותף):
      if (!shouldRemindCurrentUser(ev)) {
        if (directReminders[key]) {
          cancelDirectReminder(key);
        }
        return;
      }

      const hasExplicitReminder = hasExplicitReminderSet(ev);
      if (isDefaultEvent(ev) && !hasExplicitReminder) return;

      const remindTs = getEventReminderTimestamp(ev, dateKey);
      if (!remindTs) return;

      if (wasEventRemindedForCurrentUser(ev, key, remindTs)) {
        if (directReminders[key]) {
          cancelDirectReminder(key);
        }
        return;
      }

      // אם התזכורת בעתיד הקרוב (עד 12 שעות קדימה) ועדיין לא בסרגל הספירה לאחור – נחבר אותה!
      if (remindTs > now && remindTs - now <= 12 * 60 * 60 * 1000 && hasExplicitReminder) {
        if (!directReminders[key] || directReminders[key].targetTs !== remindTs) {
          const title = ev.title || "אירוע / משימה";
          const startTime = ev.startTime || "";
          const timeInfo = startTime ? `שעה: ${startTime}` : `שעת תזכורת: ${formatTimeHM(new Date(remindTs))}`;
          directReminders[key] = {
            key,
            id,
            dateKey,
            title,
            startTime,
            owner: ev.owner || "shared",
            targetTs: remindTs,
            scheduledAt: now,
            fired: false
          };
          saveDirectRemindersToStorage();
          armDirectTimeout(key);
          renderActiveRemindersBar();
          if (hasNativeAndroidBridge()) {
            scheduleNativeAndroidAlarm(
              String(key),
              String(title),
              `${title} • ${timeInfo}`,
              remindTs
            );
          }
        }
        return;
      }

      // עבור תזכורת מפורשת: עד 30 דקות אחורה; עבור שעת התחלה רגילה: עד 5 דקות אחורה
      const maxWindowMs = hasExplicitReminder ? 30 * 60 * 1000 : 5 * 60 * 1000;

      if (now >= remindTs && now - remindTs < maxWindowMs) {
        // מניעת הקפצה כפולה בכניסה לאפליקציה:
        // התראה שמועדה חלף לפני פתיחת האפליקציה (כבר הופעלה בזמן אמת דרך Push / SW / Android Alarm)
        // תסומן כ-alreadyTriggered ולא תקפוץ מחדש!
        if (remindTs < APP_SESSION_OPENED_AT - 5000) {
          recordLocalTriggeredReminder(key, remindTs, remindTs);
          const pastPayload = getRemindedUpdatePayload(ev, remindTs, remindTs);
          Object.assign(ev, pastPayload);
          if (directReminders[key]) {
            delete directReminders[key];
            saveDirectRemindersToStorage();
            renderActiveRemindersBar();
          }
          update(ref(db, `events/${dateKey}/${id}`), pastPayload).catch(() => {});
          return;
        }

        recordLocalTriggeredReminder(key, remindTs, now);
        const remPayload = getRemindedUpdatePayload(ev, now, remindTs);
        Object.assign(ev, remPayload);
        if (directReminders[key]) {
          delete directReminders[key];
          saveDirectRemindersToStorage();
          renderActiveRemindersBar();
        }
        update(ref(db, `events/${dateKey}/${id}`), remPayload).catch(() => {});
        triggerReminderAlert({ id, dateKey, ev });
      }
    });
  });

  try {
    checkDailySummaryDue();
  } catch (e) {
    console.warn("checkDailySummaryDue error", e);
  }
}

function openQuickReminderModal(task) {
  const modal = el("reminderModal");
  if (!modal || !task) return;

  getSharedAudioCtx();

  const id = task._id || task.id;
  const dateKey = task.dateKey || dateKeyFromDate(state.currentDate);

  el("reminderModalItemTitle").textContent = `${task.title || "(ללא כותרת)"}${task.startTime ? " • " + task.startTime : ""}`;
  el("quickReminderMinutes").value = "";
  el("quickReminderDate").value = task.reminderDate || (dateKey !== "undated" ? dateKey : dateKeyFromDate(new Date()));
  el("quickReminderTime").value = task.reminderTime || "";

  modal.classList.remove("hidden");

  qsa("[data-close-reminder]", modal).forEach((b) => {
    b.onclick = () => modal.classList.add("hidden");
  });

  const saveReminderFields = async (fields, toastMsg, directTargetTs) => {
    getSharedAudioCtx();
    playConfirmTick();

    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }

    const clearRem = getClearRemindedPayload();
    clearLocalTriggeredReminder(`${dateKey}/${id}`);
    if (!state.cache.events[dateKey]) state.cache.events[dateKey] = {};
    if (state.cache.events[dateKey][id]) {
      Object.assign(state.cache.events[dateKey][id], fields, clearRem);
    }

    const updatedEv = state.cache.events[dateKey]?.[id] || { ...task, ...fields };
    const effectiveTs = directTargetTs || getEventReminderTimestamp(updatedEv, dateKey);

    if (effectiveTs && effectiveTs > Date.now()) {
      scheduleDirectReminder({
        id,
        dateKey,
        ev: updatedEv,
        targetTs: effectiveTs
      });
    } else if (fields.reminderCustomTs === null && fields.reminderMinutes === null && fields.reminderTime === null) {
      cancelDirectReminder(`${dateKey}/${id}`);
    }

    modal.classList.add("hidden");
    showToast(toastMsg || "🔔 תזכורת נשמרה", 3500);
    renderTasks(qs("#tasksSection .segmented-btn.active")?.dataset.filter || "undated");
    if (!el("dayModal")?.classList.contains("hidden")) {
      renderDayEvents(dateKey);
    }
    await update(ref(db, `events/${dateKey}/${id}`), {
      ...fields,
      ...clearRem
    });
  };

  qsa("[data-quick-rem]", modal).forEach((btn) => {
    btn.onclick = () => {
      const mode = btn.dataset.quickRem;
      if (mode === "now") {
        modal.classList.add("hidden");
        triggerReminderAlert({ id, dateKey, ev: task });
        return;
      }
      if (mode === "sec10") {
        const targetTs = Date.now() + 10 * 1000;
        const dt = new Date(targetTs);
        saveReminderFields({
          reminderCustomTs: targetTs,
          reminderDate: dateKeyFromDate(dt),
          reminderTime: formatTimeHM(dt),
          reminderMinutes: null
        }, "🔔 התראה תופעל בעוד 10 שניות!", targetTs);
        return;
      }
      if (mode.startsWith("in")) {
        const addMins = Number(mode.replace("in", ""));
        const targetTs = Date.now() + addMins * 60000;
        const dt = new Date(targetTs);
        saveReminderFields({
          reminderCustomTs: targetTs,
          reminderDate: dateKeyFromDate(dt),
          reminderTime: formatTimeHM(dt),
          reminderMinutes: null
        }, `🔔 תזכורת בעוד ${addMins} דק׳ (ראה ספירה לאחור למעלה)`, targetTs);
      } else if (mode.startsWith("before")) {
        const beforeMins = Number(mode.replace("before", ""));
        let calcTs = null;
        if (task.startTime && dateKey && dateKey !== "undated") {
          const [h, m] = task.startTime.split(":").map(Number);
          const d = parseDateKey(dateKey);
          d.setHours(Number.isFinite(h) ? h : 9, Number.isFinite(m) ? m : 0, 0, 0);
          calcTs = d.getTime() - beforeMins * 60000;
        }
        // אם שעת ההתחלה של האירוע היום כבר עברה, נתזכר בעוד beforeMins דקות מעכשיו!
        if (!calcTs || calcTs <= Date.now()) {
          const fallbackMins = beforeMins > 0 ? beforeMins : 1;
          const targetTs = Date.now() + fallbackMins * 60000;
          const dt = new Date(targetTs);
          saveReminderFields({
            reminderCustomTs: targetTs,
            reminderDate: dateKeyFromDate(dt),
            reminderTime: formatTimeHM(dt),
            reminderMinutes: beforeMins
          }, `🔔 שעת האירוע חלפה – תזכורת הוגדרה לעוד ${fallbackMins} דק׳ מעכשיו!`, targetTs);
        } else {
          saveReminderFields({
            reminderMinutes: beforeMins,
            reminderCustomTs: calcTs,
            reminderDate: dateKey,
            reminderTime: formatTimeHM(new Date(calcTs))
          }, `🔔 תזכורת ${beforeMins === 0 ? "בזמן האירוע" : beforeMins + " דק׳ לפני"}`, calcTs);
        }
      }
    };
  });

  el("btnSaveQuickReminder").onclick = () => {
    const minsVal = el("quickReminderMinutes").value.trim();
    const dateVal = el("quickReminderDate").value;
    const timeVal = el("quickReminderTime").value;

    // אם המשתמש הזין מספר דקות בתיבת "הזכר לי בעוד X דקות מעכשיו" -> תמיד בעוד X דקות מעכשיו!
    if (minsVal !== "") {
      const mNum = Number(minsVal);
      if (!Number.isNaN(mNum) && mNum > 0) {
        const targetTs = Date.now() + mNum * 60000;
        const dt = new Date(targetTs);
        saveReminderFields({
          reminderMinutes: mNum,
          reminderCustomTs: targetTs,
          reminderDate: dateKeyFromDate(dt),
          reminderTime: formatTimeHM(dt)
        }, `🔔 תזכורת בעוד ${mNum} דק׳ (ספירה לאחור פעילה למעלה)`, targetTs);
        return;
      }
    }

    if (timeVal) {
      const baseDk = dateVal || (dateKey !== "undated" ? dateKey : dateKeyFromDate(new Date()));
      const dObj = parseDateKey(baseDk);
      const [h, m] = timeVal.split(":").map(Number);
      dObj.setHours(h || 0, m || 0, 0, 0);
      let targetTs = dObj.getTime();
      // אם בחר את השעה של הדקה הנוכחית שרק התחילה, נתזכר בעוד 10 שניות
      if (targetTs <= Date.now() && Date.now() - targetTs < 60000) {
        targetTs = Date.now() + 10000;
      }
      saveReminderFields({
        reminderCustomTs: targetTs,
        reminderDate: baseDk,
        reminderTime: timeVal,
        reminderMinutes: null
      }, `🔔 תזכורת הוגדרה ל-${timeVal}`, targetTs);
    } else {
      showToast("בחר זמן לתזכורת או הזן דקות מעכשיו");
    }
  };

  el("btnClearQuickReminder").onclick = () => {
    saveReminderFields({
      reminderMinutes: null,
      reminderCustomTs: null,
      reminderDate: null,
      reminderTime: null
    }, "🔕 התזכורת בוטלה", null);
  };
}

// =========================
// Gihari
// =========================
function initGihari() {
  el("btnGihari").onclick = () => openGihariModal();
  el("btnGihariSuggestNow").onclick = () => gihariSuggestNow();
  el("btnGihariPlaceTasks").onclick = () => gihariPlaceUndatedTasks();
}

function openGihariModal() {
  const modal = el("gihariModal");
  if (!modal) return;
  modal.classList.remove("hidden");

  qsa("[data-close-modal]", modal).forEach((btn) => (btn.onclick = () => modal.classList.add("hidden")));
  qs(".modal-backdrop", modal)?.addEventListener("click", () => modal.classList.add("hidden"));

  const summaryEl = el("gihariSummary");
  const { dailyLoadMinutes, freeSlots } = computeLoadAndFreeSlots(new Date());
  const loadLabel = dailyLoadMinutes < 180 ? "יום קל" : dailyLoadMinutes < 360 ? "יום בינוני" : "יום עמוס";

  summaryEl.innerHTML =
    `<p>עומס יומי: <strong>${Math.round(dailyLoadMinutes / 60)} שעות</strong></p>` +
    `<p>זמני עומס: <strong>${loadLabel}</strong></p>` +
    `<p>חלונות פנויים: <strong>${freeSlots.length}</strong></p>`;

  el("gihariLog").innerHTML = "";

  const micBtn = el("gihariMicBtn");
  if (micBtn) {
    micBtn.onclick = () => {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) { alert("הדפדפן לא תומך בזיהוי דיבור"); return; }
      const rec = new SR();
      rec.lang = "he-IL";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.start();

      micBtn.disabled = true;
      micBtn.textContent = "מקשיב...";

      rec.onresult = (e) => {
        micBtn.disabled = false;
        micBtn.textContent = "🎤 דבר";
        const text = (e.results[0][0].transcript || "").trim();
        handleGihariVoiceCommand(text);
      };
      rec.onerror = () => { micBtn.disabled = false; micBtn.textContent = "🎤 דבר"; };
      rec.onend   = () => { micBtn.disabled = false; micBtn.textContent = "🎤 דבר"; };
    };
  }
}

function appendGihariLog(html) {
  const enhanced = wrapGihariHumor(html);
  const log = el("gihariLog");
  const msg = document.createElement("div");
  msg.className = "gihari-msg";
  msg.innerHTML = enhanced;
  log.appendChild(msg);

  let plain = enhanced.replace(/<[^>]+>/g, "");
  plain = plain.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
  gihariSpeak(plain);
}

function logGihariCommand(text) {
  try {
    const newRef = push(ref(db, "gihariLogs"));
    set(newRef, { text, ts: Date.now() });
  } catch (e) {
    console.warn("failed to log gihari command", e);
  }
}

function computeLoadAndFreeSlots(date) {
  const dateKey = dateKeyFromDate(date);
  const events = state.cache.events[dateKey] || {};
  const busySegments = [];

  Object.values(events).forEach((ev) => {
    if (ev.owner && ev.owner !== state.currentUser && ev.owner !== "shared") return;
    if (!ev.startTime || !ev.endTime) return;
    const [sh, sm] = ev.startTime.split(":").map(Number);
    const [eh, em] = ev.endTime.split(":").map(Number);
    busySegments.push([sh * 60 + sm, eh * 60 + em]);
    // 🚗 זמן נסיעה נחשב זמן תפוס (הלוך לפני האירוע, חזור אחריו)
    const tTo = Number(ev.travelToMinutes) || 0;
    const tFrom = Number(ev.travelFromMinutes) || 0;
    if (tTo > 0) busySegments.push([Math.max(0, sh * 60 + sm - tTo), sh * 60 + sm]);
    if (tFrom > 0) busySegments.push([eh * 60 + em, Math.min(1440, eh * 60 + em + tFrom)]);
  });

  busySegments.sort((a, b) => a[0] - b[0]);

  const merged = [];
  busySegments.forEach((seg) => {
    if (!merged.length) merged.push(seg);
    else {
      const last = merged[merged.length - 1];
      if (seg[0] <= last[1]) last[1] = Math.max(last[1], seg[1]);
      else merged.push(seg);
    }
  });

  let totalBusy = 0;
  merged.forEach((seg) => (totalBusy += seg[1] - seg[0]));

  const freeSlots = [];
  const dayStart = 8 * 60;
  const dayEnd = 22 * 60;
  let cursor = dayStart;
  merged.forEach((seg) => {
    if (seg[0] - cursor >= 30) freeSlots.push([cursor, seg[0]]);
    cursor = Math.max(cursor, seg[1]);
  });
  if (dayEnd - cursor >= 30) freeSlots.push([cursor, dayEnd]);

  return { dailyLoadMinutes: totalBusy, freeSlots };
}

function gihariSuggestNow() {
  const now = new Date();
  const dateKey = dateKeyFromDate(now);
  const tasksToday = [];

  const items = state.cache.events[dateKey] || {};
  Object.entries(items).forEach(([id, ev]) => {
    if (ev.type !== "task") return;
    tasksToday.push({ id, dateKey, ...ev });
  });

  if (!tasksToday.length) {
    appendGihariLog("אין משימות להיום. תהנה מהזמן הפנוי שלך 🙌");
    return;
  }

  const urgencyScore = { today: 3, week: 2, month: 1, none: 0 };
  tasksToday.sort((a, b) => (urgencyScore[b.urgency] || 0) - (urgencyScore[a.urgency] || 0));

  const top = tasksToday[0];
  appendGihariLog(`<p>משימה הבאה: <strong>${top.title}</strong>.</p>`);
}

function showPwaUpdateBanner() {
  const banner = el("pwaUpdateBanner");
  if (!banner) return;
  banner.classList.remove("hidden");
  const btnNow = el("btnPwaUpdateNow");
  if (btnNow) {
    btnNow.onclick = () => {
      banner.classList.add("hidden");
      window.location.reload();
    };
  }
  const btnDismiss = el("btnPwaUpdateDismiss");
  if (btnDismiss) {
    btnDismiss.onclick = () => banner.classList.add("hidden");
  }
}

function gihariPlaceUndatedTasks() {
  if (window.BNAPPAutoArrange && typeof window.BNAPPAutoArrange.open === "function") {
    el("gihariModal")?.classList.add("hidden");
    window.BNAPPAutoArrange.open({ horizonDays: 14 });
    return;
  }
  appendGihariLog("מנוע הסידור האוטומטי טוען... נסה שוב בעוד רגע.");
}

// =========================
// =========================
// Stats engine
// =========================

function moveTaskToDate(task, newDateKey) {
  const id = task._id || task.id;
  if (!id || !task.dateKey || !newDateKey) return;

  const oldRef = ref(db, `events/${task.dateKey}/${id}`);
  const newRef = ref(db, `events/${newDateKey}/${id}`);

  // מעתיק לתאריך חדש
  set(newRef, {
    ...task,
    dateKey: newDateKey
  });

  // מוחק מהישן
  remove(oldRef);

  showToast("המשימה נדחתה");
}

const ROUTINE_STAT_TITLES = [
  "שינה",
  "התארגנות",
  "נסיעות",
  "נסיעה לעבודה",
  "נסיעה לבית",
  "עבודה",
  "אוכל ומקלחות",
  "אוכל ומקלחת",
  "אוכל + מקלחת",
  "זמן פנוי"
];

const SMART_EVENT_DOMAINS = [
  {
    category: "SELS",
    keywords: ["sels"]
  },
  {
    category: "פגישות",
    keywords: [
      "לדבר עם", "לדבר ", "להתקשר", "טלפון", "שיחה", "שיחת", "פגישה", "פגישת",
      "להיפגש", "זום", "zoom", "ראיון", "דיון", "ייעוץ", "לחזור ל", "לצלצל", "ווצאפ"
    ]
  },
  {
    category: "תחזוקת בית",
    keywords: [
      "לנקות", "ניקיון", "ניקוי", "מקרר", "כביסה", "כלים", "לסדר", "סידור",
      "שטיפה", "לשטוף", "אבק", "זבל", "אשפה", "קניות", "סופר", "ללכת לקניות",
      "לבשל", "בישול", "אפייה", "לאפות", "תיקון", "לתקן", "גינה", "קניית",
      "מצעים", "גיהוץ", "לגהץ", "מטבח", "סלון", "ארון"
    ]
  },
  {
    category: "בריאות",
    keywords: [
      "רופא", "מרפאה", "בדיקה", "בדיקת", "תור ל", "שיניים", "פיזיותרפיה",
      "תרופות", "בית מרקחת", "קופת חולים", "מומחה", "בדיקות דם"
    ]
  },
  {
    category: "כושר",
    keywords: [
      "אימון", "חדר כושר", "כושר", "ריצה", "לרוץ", "הליכה", "ספורט", "יוגה",
      "פילאטיס", "שחייה", "כדורגל", "טניס", "אופניים", "כדורסל"
    ]
  },
  {
    category: "עבודה",
    keywords: [
      "עובדים בשישי", "עובד בשישי", "עבודה", "לעבוד", "משמרת", "ישיבת צוות", "משרד"
    ]
  },
  {
    category: "לימודים והתפתחות",
    keywords: [
      "ללמוד", "לימודים", "קורס", "שיעור", "מבחן", "לקרוא", "קריאה", "ספר",
      "תרגול", "הרצאה", "מחקר"
    ]
  },
  {
    category: "זוגיות ובילוי",
    keywords: [
      "דייט", "מסעדה", "סרט", "טיול", "מסיבה", "חברים", "משפחה", "הורים",
      "בית קפה", "קפה עם", "הופעה", "חופשה", "אירוח", "באולינג", "בילוי"
    ]
  },
  {
    category: "כספים ובירוקרטיה",
    keywords: [
      "בנק", "תשלום", "לשלם", "חשבון", "חשבונות", "ארנונה", "חשמל", "מים",
      "ביטוח", "רואה חשבון", "דואר", "טפסים", "משכנתא", "חוזה", "עירייה"
    ]
  },
  {
    category: "נסיעות ורכב",
    keywords: [
      "נסיעה", "לנסוע", "להסיע", "איסוף", "לאסוף", "מוסך", "טסט", "דלק",
      "לתדלק", "שטיפת רכב", "רכבת", "אוטובוס"
    ]
  }
];

function isRoutineStatEvent(ev) {
  if (!ev) return false;
  if (isDefaultEvent(ev)) return true;
  const t = (ev.title || "").trim();
  return ROUTINE_STAT_TITLES.includes(t);
}

function normalizeStatCategoryTitle(rawTitle) {
  const t = (rawTitle || "").trim();
  if (!t) return "משימה";
  if (/sels/i.test(t)) {
    return "SELS";
  }
  if (t === "אוכל + מקלחת" || t === "אוכל ומקלחת" || t === "אוכל ומקלחות" || t === "אוכל" || t === "מקלחת") {
    return "אוכל ומקלחות";
  }
  if (/^(קקי|ארוחה|ארוחה משותפת|הכנת אוכל|מקלחת בנימין|מקלחת ננה|מקלחות)$/.test(t)) {
    return "אוכל ומקלחות";
  }
  if (/^שטיפת כלים( משותפת)?$/.test(t)) {
    return "תחזוקת בית";
  }
  if (/משימות\s*לוח\s*שנה/.test(t)) {
    return "שדרוג לוח שנה";
  }
  if (t === "נסיעה לעבודה" || t === "נסיעה לבית" || t === "נסיעות") {
    return "נסיעות";
  }
  return t;
}

// כללי סיווג מפורשים של המשתמש – גוברים על התאמת מטרה אוטומטית
const FORCED_STAT_RULES = [
  { re: /(ליאורה|להעביר\s*כסף|העברת\s*כסף)/, category: "תחזוקת בית" },
  { re: /(שטיפת\s*(ה)?כלים|לשטוף\s*(את\s*)?(ה)?כלים)/, category: "תחזוקת בית" },
  { re: /(עובדים\s*ב?שישי|עובד\s*ב?שישי|עבודה\s*עד|עד\s*מאוחר\s*ב?עבודה)/, category: "עבודה" }
];

function forcedStatCategory(rawTitle) {
  const t = String(rawTitle || "");
  if (!t) return null;
  for (const r of FORCED_STAT_RULES) if (r.re.test(t)) return r.category;
  return null;
}

function formatStatCategoryDisplay(catLabel) {
  if (catLabel === "SELS") return "🛗 SELS";
  return catLabel;
}

function detectSmartDomainCategory(rawTitle) {
  if (/sels/i.test(String(rawTitle || ""))) return "SELS";
  const forcedCat = forcedStatCategory(rawTitle);
  if (forcedCat) return forcedCat;
  const clean = normalizeStatCategoryTitle(rawTitle);
  if (ROUTINE_STAT_TITLES.includes(clean)) return clean;
  const lower = clean.toLowerCase();
  for (const dom of SMART_EVENT_DOMAINS) {
    if (dom.keywords.some((kw) => lower.includes(kw))) {
      return dom.category;
    }
  }
  return null;
}

function buildSmartTitleResolver(allCompletedRawTitles) {
  // סופרים מילים ראשונות עבור אירועים שלא התאימו לקטגוריה מובנית, כדי למצוא מכנה משותף
  const STOP_WORDS = new Set(["את", "של", "עם", "על", "אל", "או", "גם", "כל", "זה"]);
  const firstWordCounts = {};

  allCompletedRawTitles.forEach((raw) => {
    const clean = normalizeStatCategoryTitle(raw);
    if (ROUTINE_STAT_TITLES.includes(clean)) return;
    if (detectSmartDomainCategory(clean)) return;
    const firstWord = clean.split(/\s+/)[0] || "";
    if (firstWord.length >= 3 && !STOP_WORDS.has(firstWord)) {
      firstWordCounts[firstWord] = (firstWordCounts[firstWord] || 0) + 1;
    }
  });

  return (rawTitle) => {
    const clean = normalizeStatCategoryTitle(rawTitle);
    if (ROUTINE_STAT_TITLES.includes(clean)) return clean;

    const domainCat = detectSmartDomainCategory(clean);
    if (domainCat) return domainCat;

    const firstWord = clean.split(/\s+/)[0] || "";
    if (firstWord.length >= 3 && (firstWordCounts[firstWord] || 0) >= 2) {
      return firstWord;
    }

    // אם אין מכנה משותף עם שום אירוע אחר – מוצג בנפרד בשמו המלא!
    return clean;
  };
}

function isEventRelevantForUser(ev, user) {
  if (!ev) return false;
  const owner = ev.owner || "shared";
  if (owner === "shared") return true;
  return owner === user;
}

function isEventRelevantForStats(ev, user) {
  if (!ev) return false;
  const owner = ev.owner || "shared";
  const sf = state.ui?.statsOwnerFilter;
  if (sf === "binyamin") return owner === "binyamin";
  if (sf === "nana") return owner === "nana";
  if (sf === "shared") return owner === "shared";
  if (sf === "mine") return owner === user;
  if (sf === "all") return true;
  return isEventRelevantForUser(ev, user);
}

function getEffectiveDurationMinutes(ev) {
  if (!ev) return 60;
  if (ev.startTime && ev.endTime) {
    const s = timeToMinutes(ev.startTime);
    const e = timeToMinutes(ev.endTime);
    if (e > s) return e - s;
  }
  if (ev.duration && Number(ev.duration) > 0) {
    return Number(ev.duration);
  }
  return 60; // ברירת מחדל: שעה אחת (60 דקות)
}

function getStatsDates(range) {
  const fromInput = el("completedFromDate");
  const toInput = el("completedToDate");

  if (fromInput && toInput && (!fromInput.value || !toInput.value)) {
    statsApplyPresetDates(range || state.statsRange || "day", true);
  }

  const fromVal = fromInput?.value;
  const toVal = toInput?.value;

  if (fromVal && toVal) {
    const start = parseDateKey(fromVal);
    const end = parseDateKey(toVal);
    start.setHours(12, 0, 0, 0);
    end.setHours(12, 0, 0, 0);
    if (start <= end) {
      const dates = [];
      const cur = new Date(start);
      let safety = 0;
      while (cur <= end && safety < 1500) {
        dates.push(new Date(cur));
        cur.setDate(cur.getDate() + 1);
        safety++;
      }
      if (dates.length > 0) return dates;
    }
  }

  // Fallback calculation if inputs are missing
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const dates = [];

  if (range === "day") {
    dates.push(new Date(now));
  } else if (range === "week") {
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      dates.push(d);
    }
  } else if (range === "2weeks") {
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      dates.push(d);
    }
  } else if (range === "month") {
    const y = now.getFullYear();
    const m = now.getMonth();
    const days = new Date(y, m + 1, 0).getDate();
    for (let d = 1; d <= days; d++) {
      dates.push(new Date(y, m, d, 12, 0, 0, 0));
    }
  } else if (range === "year") {
    const y = now.getFullYear();
    for (let m = 0; m < 12; m++) {
      const days = new Date(y, m + 1, 0).getDate();
      for (let d = 1; d <= days; d++) {
        dates.push(new Date(y, m, d, 12, 0, 0, 0));
      }
    }
  } else {
    dates.push(new Date(now));
  }

  return dates;
}

function computeStatsForDatesList(dates, user) {
  const totalDays = Math.max(1, dates.length);
  const totalHours = totalDays * 24;

  let sleepMinutes = 0;
  let prepMinutes = 0;
  let travelMinutes = 0;
  let extraTravelMinutes = 0;
  let workMinutes = 0;
  let foodShowerMinutes = 0;
  let freeMinutes = 0;
  const otherMap = {};
  const categoryBreakdown = {};

  const undatedEvents = state.cache.events?.["undated"] || {};

  // שלב 1: איסוף כל הכותרות של אירועים/משימות שבוצעו בטווח לצורך זיהוי מכנה משותף חכם
  const allCompletedTitles = [];
  dates.forEach((date) => {
    const dk = dateKeyFromDate(date);
    const dayEventsObj = state.cache.events?.[dk] || {};
    Object.values(dayEventsObj).forEach((ev) => {
      if (!ev || isDefaultEvent(ev) || !isEventRelevantForStats(ev, user)) return;
      if (!isRoutineStatEvent(ev) && !ev.completed && !ev.completedAt) return;
      allCompletedTitles.push(ev.title || "");
    });
  });
  Object.values(undatedEvents).forEach((ev) => {
    if (!ev || (!ev.completed && !ev.completedAt) || !isEventRelevantForStats(ev, user)) return;
    allCompletedTitles.push(ev.title || "");
  });

  const resolveCategory = buildSmartTitleResolver(allCompletedTitles);

  const addBreakdownItem = (catLabel, ev, durMins, isAutoRoutine = false) => {
    if (!categoryBreakdown[catLabel]) categoryBreakdown[catLabel] = [];
    categoryBreakdown[catLabel].push({
      _id: ev._id || ev.id,
      title: ev.title || "(ללא כותרת)",
      dateKey: ev.dateKey || "undated",
      startTime: ev.startTime || null,
      endTime: ev.endTime || null,
      owner: ev.owner || "shared",
      type: ev.type || "event",
      effectiveDuration: durMins,
      isAutoRoutine
    });
  };

  dates.forEach((date) => {
    const dk = dateKeyFromDate(date);
    const day = date.getDay();
    const dayTimeline = new Array(1440).fill("זמן פנוי");

    const isNanaTuesdayOff = user === "nana" && day === 2;
    if (isNanaTuesdayOff) {
      // ביום שלישי ההגדרות הקבועות הן של בנימין בלבד; לננה שינה 00:00-07:00 ושאר היום זמן פנוי
      for (let m = 0; m < 420; m++) dayTimeline[m] = "שינה";
      addBreakdownItem("שינה", { _id: "def_sleep", title: "שינה", dateKey: dk, startTime: "00:00", endTime: "07:00", owner: "nana", type: "event" }, 420, true);
    } else {
      const routineSpecs = getDailyRoutineSpecsForUser(day, dk, user);
      routineSpecs.forEach((spec) => {
        if (spec.owner === "binyamin" && user !== "binyamin") return;
        const sMin = Math.max(0, Math.min(1439, timeToMinutes(spec.startTime)));
        const eMin = Math.max(sMin + 1, Math.min(1440, timeToMinutes(spec.endTime)));
        const cat = spec.statCategory || normalizeStatCategoryTitle(spec.title);
        for (let m = sMin; m < eMin; m++) {
          dayTimeline[m] = cat;
        }
        addBreakdownItem(
          cat,
          {
            _id: spec.key,
            title: spec.title,
            dateKey: dk,
            startTime: spec.startTime,
            endTime: spec.endTime,
            owner: spec.owner,
            type: "event"
          },
          eMin - sMin,
          true
        );
      });
    }

    const dayEventsObj = state.cache.events?.[dk] || {};
    const dayItems = Object.entries(dayEventsObj).map(([id, ev]) => ({
      ...ev,
      _id: ev._id || id,
      dateKey: dk
    }));

    // הוספת משימות ללא תאריך שסומנו כבוצעו ביום זה
    Object.entries(undatedEvents).forEach(([id, ev]) => {
      if (!ev || (!ev.completed && !ev.completedAt)) return;
      if (ev.completedAt) {
        const compDk = dateKeyFromDate(new Date(ev.completedAt));
        if (compDk === dk) {
          dayItems.push({ ...ev, _id: ev._id || id, dateKey: "undated" });
        }
      }
    });

    const seen = new Set();
    const untimedCompleted = [];
    const userGoalsList = Object.values(state.goals?.[user] || {}).filter((g) => g && g.title);

    dayItems.forEach((ev) => {
      if (!ev) return;
      if (!isEventRelevantForUser(ev, user)) return;
      if (isDefaultEvent(ev)) return;
      if (ev.dateKey && ev.dateKey !== "undated" && shouldSuppressEventOnDate(ev, ev.dateKey)) return;

      const isRoutine = isRoutineStatEvent(ev);
      const isDone = Boolean(ev.completed || ev.completedAt);

      // רק משימות ואירועים שסומנו כבוצעו נכנסים לעוגה (למעט אירועי שגרה)
      if (!isRoutine && !isDone) return;

      const rawClean = normalizeStatCategoryTitle(ev.title);
      let matchedGoalTitle = ev.goalTitle || null;
      const forcedCat = !ev.goalTitle ? forcedStatCategory(ev.title) : null;
      if (!matchedGoalTitle && !forcedCat && userGoalsList.length > 0 && typeof doesItemMatchGoal === "function") {
        const foundGoal = userGoalsList.find((g) => doesItemMatchGoal(ev, g.title));
        if (foundGoal) matchedGoalTitle = foundGoal.title;
      }
      const label = isSelsEvent(ev)
        ? "SELS"
        : matchedGoalTitle
          ? normalizeStatCategoryTitle(matchedGoalTitle)
          : (forcedCat || resolveCategory(ev.title));
      const sig = `${rawClean}|${ev.owner || "shared"}|${ev.startTime || ""}|${ev.endTime || ""}|${ev.type || ""}`;
      if (seen.has(sig)) return;
      seen.add(sig);

      let dur = getEffectiveDurationMinutes(ev);
      if (dur <= 0) dur = 60;

      if (!isRoutine) {
        addBreakdownItem(label, ev, dur, false);
      }

      if (ev.startTime) {
        const startMin = Math.max(0, Math.min(1439, timeToMinutes(ev.startTime)));
        const endMin = Math.max(startMin + 1, Math.min(1440, startMin + dur));
        for (let m = startMin; m < endMin; m++) {
          dayTimeline[m] = label;
        }
      } else {
        untimedCompleted.push({ label, dur });
      }
    });

    // 🚗 זמני נסיעה של אירועים (travelToMinutes/travelFromMinutes) -> קטגוריית "נסיעות"
    // חפיפה עם אירוע שמצריך נוכחות פיזית (יש לו מיקום) לא נספרת; חפיפה עם אירוע לא-פיזי (שיחה וכד') נספרת במלואה.
    try {
      const travelEvents = [];
      const physicalBusy = new Uint8Array(1440);
      dayItems.forEach((ev) => {
        if (!ev || isDefaultEvent(ev) || !isEventRelevantForStats(ev, user)) return;
        if (ev.dateKey && ev.dateKey !== "undated" && shouldSuppressEventOnDate(ev, ev.dateKey)) return;
        if (!(ev.completed || ev.completedAt)) return;
        // משימה/אירוע בלי שעת התחלה: אין מיקום על ציר הזמן – הנסיעה נספרת כסכום דקות
        if (!ev.startTime) {
          const untimedTravel = (Number(ev.travelToMinutes) || 0) + (Number(ev.travelFromMinutes) || 0);
          if (untimedTravel > 0) {
            extraTravelMinutes += untimedTravel;
            addBreakdownItem("נסיעות", { ...ev, title: `נסיעה: ${ev.title || ""}` }, untimedTravel, false);
          }
          return;
        }
        let d = getEffectiveDurationMinutes(ev);
        if (d <= 0) d = 60;
        const s = Math.max(0, Math.min(1439, timeToMinutes(ev.startTime)));
        const e = Math.max(s + 1, Math.min(1440, s + d));
        if (String(ev.location || ev.address || "").trim()) {
          for (let m = s; m < e; m++) physicalBusy[m] = 1;
        }
        if ((Number(ev.travelToMinutes) || 0) + (Number(ev.travelFromMinutes) || 0) > 0) travelEvents.push({ ev, s, e });
      });
      const overwritable = new Set(["זמן פנוי", "נסיעות", "התארגנות", "עבודה", "אוכל ומקלחות", "אוכל ומקלחת", "שינה"]);
      travelEvents.forEach(({ ev, s, e }) => {
        const segs = [
          [s - (Number(ev.travelToMinutes) || 0), s],
          [e, e + (Number(ev.travelFromMinutes) || 0)]
        ];
        let counted = 0;
        segs.forEach(([a, b]) => {
          for (let m = Math.max(0, a); m < Math.min(1440, b); m++) {
            if (physicalBusy[m]) continue;
            if (overwritable.has(dayTimeline[m])) dayTimeline[m] = "נסיעות";
            else extraTravelMinutes++;
            counted++;
          }
        });
        if (counted > 0) addBreakdownItem("נסיעות", { ...ev, title: `נסיעה: ${ev.title || ""}` }, counted, false);
      });
    } catch (err) { console.warn("travel stats failed", err); }

    // משימות/אירועים שבוצעו ללא שעת התחלה מקזזים מזמן פנוי (או משאר היום אם נגמר הזמן הפנוי)
    untimedCompleted.forEach(({ label, dur }) => {
      let remaining = dur;
      const replaceOrder = ["זמן פנוי", "עבודה", "אוכל ומקלחות", "נסיעות", "התארגנות", "שינה"];
      for (const targetCat of replaceOrder) {
        if (remaining <= 0) break;
        for (let m = 1439; m >= 0 && remaining > 0; m--) {
          if (dayTimeline[m] === targetCat) {
            dayTimeline[m] = label;
            remaining--;
          }
        }
      }
    });

    for (let m = 0; m < 1440; m++) {
      const cat = dayTimeline[m];
      if (cat === "שינה") sleepMinutes++;
      else if (cat === "התארגנות") prepMinutes++;
      else if (cat === "נסיעות") travelMinutes++;
      else if (cat === "עבודה") workMinutes++;
      else if (cat === "אוכל ומקלחות" || cat === "אוכל ומקלחת") foodShowerMinutes++;
      else if (cat === "זמן פנוי") freeMinutes++;
      else otherMap[cat] = (otherMap[cat] || 0) + 1;
    }
  });

  travelMinutes += extraTravelMinutes;
  const fromKey = dateKeyFromDate(dates[0]);
  const toKey = dateKeyFromDate(dates[dates.length - 1]);

  return {
    dates,
    fromKey,
    toKey,
    totalDays,
    totalHours,
    sleepMinutes,
    prepMinutes,
    travelMinutes,
    workMinutes,
    foodShowerMinutes,
    freeMinutes,
    otherMap,
    categoryBreakdown
  };
}

function computeStats({ user, range }) {
  const dates = getStatsDates(range);
  return computeStatsForDatesList(dates, user);
}

// ===== Single Source of Truth: חישוב התקדמות מטרה (מסך סטטיסטיקה + מסך פירוט) =====
// יעד הושג רק כש-pct >= 100. שעות "בוצעו" נספרות אך ורק ממשימות/אירועים שסומנו כבוצעו.
function computeGoalProgress(g, dates, owner, stats) {
  const weeks = Math.max(1 / 7, (dates.length || 1) / 7);
  const targetHours = Number(((Number(g.weeklyHours) || 0) * weeks).toFixed(1));
  const completedItems = [];
  const uncompletedItems = [];
  const seen = new Set();
  const goalId = g._id || g.id || null;

  const pushItem = (ev, id, dk) => {
    const durMins = Math.max(15, getEffectiveDurationMinutes(ev) || 60);
    const item = { ...ev, _id: id, dateKey: dk, durMins, durHours: durMins / 60 };
    if (ev.completed || ev.completedAt) completedItems.push(item);
    else uncompletedItems.push(item);
  };

  dates.forEach((d) => {
    const dk = dateKeyFromDate(d);
    const dayEvents = state.cache.events?.[dk] || {};
    Object.entries(dayEvents).forEach(([id, ev]) => {
      if (!ev) return;
      if (shouldHideRecurringParentOnDate(ev, id, dk, dayEvents)) return;
      if (!isEventRelevantForUser(ev, owner)) return;
      if (isDefaultEvent(ev)) return;
      if (!doesItemMatchGoal(ev, g.title, goalId)) return;
      const key = `${dk}/${id}`;
      if (seen.has(key)) return;
      seen.add(key);
      pushItem(ev, id, dk);
    });
  });

  const rangeKeys = new Set(dates.map((d) => dateKeyFromDate(d)));
  Object.entries(state.cache.events?.undated || {}).forEach(([id, ev]) => {
    if (!ev || !isEventRelevantForUser(ev, owner)) return;
    if (!doesItemMatchGoal(ev, g.title, goalId)) return;
    const isDone = Boolean(ev.completed || ev.completedAt);
    if (isDone) {
      // משימה ללא תאריך נספרת רק אם הושלמה בטווח הנבחר
      if (!ev.completedAt || !rangeKeys.has(dateKeyFromDate(new Date(ev.completedAt)))) return;
    }
    pushItem(ev, id, "undated");
  });

  const normGoal = normalizeStatCategoryTitle(g.title);
  let doneHours = completedItems.reduce((acc, it) => acc + it.durHours, 0);
  // קטגוריות מערכת (שינה/עבודה/...) מחושבות מהשגרה היומית – לא ממשימות
  if (stats) {
    if (normGoal === "שינה") doneHours = stats.sleepMinutes / 60;
    else if (normGoal === "התארגנות") doneHours = (stats.prepMinutes || 0) / 60;
    else if (normGoal === "נסיעות") doneHours = (stats.travelMinutes || 0) / 60;
    else if (normGoal === "עבודה") doneHours = stats.workMinutes / 60;
    else if (normGoal === "אוכל ומקלחות" || normGoal === "אוכל ומקלחת") doneHours = stats.foodShowerMinutes / 60;
    else if (normGoal === "זמן פנוי") doneHours = stats.freeMinutes / 60;
  }

  const uncompletedHours = uncompletedItems.reduce((acc, it) => acc + it.durHours, 0);
  const rawPct = targetHours > 0 ? (doneHours / targetHours) * 100 : 0;
  const pct = Math.min(100, Math.round(rawPct));
  const achieved = targetHours > 0 && rawPct >= 100 - 1e-6;
  const missingHours = Math.max(0, Number((targetHours - doneHours).toFixed(1)));

  return { targetHours, doneHours, uncompletedHours, completedItems, uncompletedItems, pct, achieved, missingHours };
}

function computeTargetStatuses(stats) {
  const results = [];
  const owner = state.currentUser;
  const dates = stats.dates && stats.dates.length ? stats.dates : getStatsDates(state.statsRange || "week");
  const userGoals = state.goals?.[owner] || {};

  Object.entries(userGoals).forEach(([goalId, g0]) => {
    if (!g0 || !g0.title || !g0.weeklyHours) return;
    const g = { ...g0, _id: goalId };
    const p = computeGoalProgress(g, dates, owner, stats);
    const diff = p.doneHours - p.targetHours;
    results.push({
      title: g.title,
      actualHours: Number(p.doneHours.toFixed(1)),
      targetHours: p.targetHours,
      weeklyHours: g.weeklyHours,
      pct: p.pct,
      diff,
      status: p.achieved ? (diff > 0.25 ? "high" : "ok") : "low"
    });
  });

  return results;
}

function formatShortDateHe(dk) {
  if (!dk || dk === "undated") return "ללא תאריך";
  const parts = String(dk).split("-");
  if (parts.length !== 3) return String(dk);
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatDateHeShort(dk) {
  return formatShortDateHe(dk);
}

function dateFromKey(dk) {
  if (!dk || dk === "undated") return new Date();
  return parseDateKey(dk);
}

function formatMinutesReadable(mins) {
  const m = Math.round(Number(mins) || 0);
  if (m <= 0) return "0 דק׳";
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h === 0) return `${rem} דק׳`;
  if (rem === 0) return `${h} ש׳`;
  return `${h} ש׳ ו-${rem} דק׳`;
}

function formatHoursClean(hours) {
  const rounded = Math.round(hours * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(1).replace(/\.0$/, "");
}

function getCategorizedStatsItems(dates, user) {
  const completedEvents = [];
  const completedTasks = [];
  const missedEvents = [];
  const missedTasks = [];

  if (!dates || !dates.length) {
    return { completedEvents, completedTasks, missedEvents, missedTasks };
  }

  const now = new Date();
  const todayKey = dateKeyFromDate(now);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const fromKey = dateKeyFromDate(dates[0]);
  const toKey = dateKeyFromDate(dates[dates.length - 1]);
  const fromTs = parseDateKey(fromKey).setHours(0, 0, 0, 0);
  const toTs = parseDateKey(toKey).setHours(23, 59, 59, 999);

  const seenIds = new Set();

  dates.forEach((date) => {
    const dk = dateKeyFromDate(date);
    const dayEvents = state.cache.events?.[dk] || {};

    Object.entries(dayEvents).forEach(([id, ev]) => {
      if (!ev) return;
      if (!isEventRelevantForStats(ev, user)) return;
      if (isRoutineStatEvent(ev)) return;

      // אם זה אב של סדרה חוזרת ויש לו מופע באותו יום (או שהיום הוחרג), נדלג על האב כדי לא לספור פעמיים
      if (shouldHideRecurringParentOnDate(ev, id, dk, dayEvents)) {
        return;
      }

      const uniqueKey = `${dk}|${id}`;
      if (seenIds.has(uniqueKey)) return;
      seenIds.add(uniqueKey);

      const item = {
        ...ev,
        _id: ev._id || id,
        dateKey: dk,
        effectiveDuration: getEffectiveDurationMinutes(ev)
      };

      const isDone = Boolean(ev.completed || ev.completedAt);
      const isTask = ev.type === "task";

      if (isDone) {
        if (isTask) completedTasks.push(item);
        else completedEvents.push(item);
      } else {
        // בדיקה אם האירוע/משימה כבר חלפו ללא ביצוע
        let hasPassed = false;
        if (dk < todayKey) {
          hasPassed = true;
        } else if (dk === todayKey) {
          if (ev.startTime) {
            const startMin = timeToMinutes(ev.startTime);
            const endMin = ev.endTime
              ? timeToMinutes(ev.endTime)
              : startMin + getEffectiveDurationMinutes(ev);
            hasPassed = endMin <= nowMinutes || startMin <= nowMinutes;
          } else {
            hasPassed = true;
          }
        }

        if (hasPassed) {
          if (isTask) missedTasks.push(item);
          else missedEvents.push(item);
        }
      }
    });
  });

  // משימות ללא תאריך ("undated") של המשתמש
  const undatedEvents = state.cache.events?.["undated"] || {};
  Object.entries(undatedEvents).forEach(([id, ev]) => {
    if (!ev) return;
    if (!isEventRelevantForUser(ev, user)) return;
    if (isRoutineStatEvent(ev)) return;

    const isDone = Boolean(ev.completed || ev.completedAt);
    const isTask = (ev.type || "task") === "task";
    const item = {
      ...ev,
      _id: ev._id || id,
      dateKey: "undated",
      effectiveDuration: getEffectiveDurationMinutes(ev)
    };

    if (isDone) {
      const compTs = ev.completedAt || 0;
      if (!compTs || (compTs >= fromTs && compTs <= toTs)) {
        if (isTask) completedTasks.push(item);
        else completedEvents.push(item);
      }
    }
  });

  const sortByDateAndTime = (a, b) => {
    const da = a.dateKey || "";
    const db = b.dateKey || "";
    if (da !== db) return db.localeCompare(da);
    return compareEventsByTimeAndContainment(a, b);
  };

  completedEvents.sort(sortByDateAndTime);
  completedTasks.sort(sortByDateAndTime);
  missedEvents.sort(sortByDateAndTime);
  missedTasks.sort(sortByDateAndTime);

  return {
    completedEvents,
    completedTasks,
    missedEvents,
    missedTasks
  };
}

function openStatCategoryBreakdown(categoryLabel) {
  const modal = el("statCategoryBreakdownModal");
  if (!modal) return;

  const titleEl = el("statCategoryBreakdownTitle");
  const subEl = el("statCategoryBreakdownSub");
  const listEl = el("statCategoryBreakdownList");

  const items = state.cache.lastStatsBreakdown?.[categoryLabel] || [];
  const totalMins = items.reduce((acc, it) => acc + (Number(it.effectiveDuration) || 60), 0);
  const totalHours = formatHoursClean(totalMins / 60);

  if (titleEl) titleEl.textContent = `📊 פירוט קטגוריה: ${formatStatCategoryDisplay(categoryLabel)}`;
  if (subEl) {
    if (ROUTINE_STAT_TITLES.includes(categoryLabel)) {
      subEl.textContent = `קטגוריית שגרה אוטומטית מתוך 24 שעות היממה`;
    } else {
      subEl.textContent = `${items.length} פריטים שבוצעו בקטגוריה זו • סה״כ ${totalHours} שעות`;
    }
  }

  const ownerLabel = (owner) =>
    owner === "shared" ? "משותף 👥" : owner === "nana" ? "נוי 💖" : "בנימין 💙";

  if (listEl) {
    if (!items.length) {
      listEl.innerHTML = `<div class="stats-empty-tab">זוהי קטגוריית בסיס יומית (ללא משימות ידניות נוספות).</div>`;
    } else {
      listEl.innerHTML = items
        .map((i) => {
          const durHours = formatHoursClean((i.effectiveDuration || 60) / 60);
          const timeStr =
            i.startTime && i.endTime
              ? `🕒 ${i.startTime}–${i.endTime} (${durHours} ש׳)`
              : `🕒 משך: ${durHours} ש׳`;
          const safeId = String(i._id || "").replace(/'/g, "\\'");
          const safeDk = String(i.dateKey || "").replace(/'/g, "\\'");

          return `
            <div class="stat-card stat-card-done">
              <div class="stat-card-top">
                <div class="stat-title">${i.title}</div>
                <span class="stat-owner-badge">${ownerLabel(i.owner)}</span>
              </div>
              <div class="stat-card-meta-row">
                <span>📅 ${formatShortDateHe(i.dateKey)}</span>
                <span>${timeStr}</span>
              </div>
              <div class="stat-card-actions">
                ${i.isAutoRoutine
                  ? `<span class="routine-auto-tag">✔ מבוצע אוטומטית (סדר יום קבוע)</span>`
                  : `<button type="button" class="ghost-pill small"
                      onclick="toggleTaskDone({ _id: '${safeId}', dateKey: '${safeDk}', completed: true }); document.getElementById('statCategoryBreakdownModal').classList.add('hidden');">
                      ↩ בטל בוצע
                    </button>`
                }
              </div>
            </div>
          `;
        })
        .join("");
    }
  }

  modal.classList.remove("hidden");
  qsa("[data-close-cat-breakdown]", modal).forEach((b) => {
    b.onclick = () => modal.classList.add("hidden");
  });
}

function renderStatsInsightsBar(stats, categorized) {
  const bar = el("statsInsightsBar");
  if (!bar) return;

  const doneCount = categorized.completedEvents.length + categorized.completedTasks.length;
  const missedCount = categorized.missedEvents.length + categorized.missedTasks.length;
  const totalActionable = doneCount + missedCount;
  const scorePct = totalActionable > 0 ? Math.round((doneCount / totalActionable) * 100) : 100;

  // חישוב השוואה חכמה מול התקופה הקודמת באותו אורך ימים
  const prevDates = [];
  if (stats.dates && stats.dates.length) {
    const firstDate = new Date(stats.dates[0]);
    for (let i = stats.totalDays; i >= 1; i--) {
      const d = new Date(firstDate);
      d.setDate(firstDate.getDate() - i);
      prevDates.push(d);
    }
  }

  let trendText = "";
  if (prevDates.length) {
    const prevStats = computeStatsForDatesList(prevDates, state.currentUser);
    const prevCat = getCategorizedStatsItems(prevDates, state.currentUser);
    const prevDone = prevCat.completedEvents.length + prevCat.completedTasks.length;

    const curTaskMins = Object.values(stats.otherMap).reduce((a, b) => a + b, 0);
    const prevTaskMins = Object.values(prevStats.otherMap).reduce((a, b) => a + b, 0);
    const diffTaskHours = (curTaskMins - prevTaskMins) / 60;
    const diffFreeHours = (stats.freeMinutes - prevStats.freeMinutes) / 60;

    const periodWordMap = {
      day: "אתמול",
      yesterday: "שלשום",
      week: "השבוע שלפני",
      lastweek: "השבוע שלפניו",
      "2weeks": "השבועיים שלפני",
      month: "התקופה המקבילה הקודמת",
      lastmonth: "החודש שלפניו",
      year: "השנה הקודמת"
    };
    const periodWord = periodWordMap[state.statsRange] || "התקופה הקודמת";

    if (Math.abs(diffTaskHours) >= 0.5) {
      const moreOrLess = diffTaskHours > 0 ? "יותר" : "פחות";
      trendText = `📈 מול ${periodWord}: השקעת ${formatHoursClean(Math.abs(diffTaskHours))} ש׳ ${moreOrLess} במשימות ואירועים (${doneCount} לעומת ${prevDone})`;
    } else if (Math.abs(diffFreeHours) >= 0.5) {
      const moreOrLess = diffFreeHours > 0 ? "יותר" : "פחות";
      trendText = `📈 מול ${periodWord}: היו לך ${formatHoursClean(Math.abs(diffFreeHours))} ש׳ ${moreOrLess} זמן פנוי`;
    } else {
      trendText = `📈 מול ${periodWord}: קצב יציב ומאוזן (${doneCount} משימות ואירועים שבוצעו)`;
    }
  }

  bar.innerHTML = `
    <div class="stats-insight-row">
      <div class="stats-score-badge">
        <span>🔥 ציון עמידה ביעדים: <strong>${scorePct}%</strong></span>
        <span class="stats-score-sub">(${doneCount} בוצעו מתוך ${totalActionable})</span>
      </div>
      <div class="stats-score-bar-track">
        <div class="stats-score-bar-fill" style="width:${scorePct}%"></div>
      </div>
      ${trendText ? `<div class="stats-trend-line">${trendText}</div>` : ""}
    </div>
  `;
}

function updateStats() {
  try { window.BNStatsTopics?.onDataChanged?.(); } catch {} // סטטיסטיקת "לפי נושא" (statsTopics.js)
  const currentRange = state.statsRange || "day";
  const stats = computeStats({
    user: state.currentUser,
    range: currentRange
  });

  state.cache.lastStatsBreakdown = stats.categoryBreakdown || {};

  const categorized = getCategorizedStatsItems(stats.dates, state.currentUser);
  renderStatsInsightsBar(stats, categorized);

  const userName = state.currentUser === "nana" ? "נוי (ננה)" : "בנימין";
  const rangeInfoEl = el("statsRangeInfo");
  if (rangeInfoEl) {
    const dateLabel =
      stats.fromKey === stats.toKey
        ? formatShortDateHe(stats.fromKey)
        : `${formatShortDateHe(stats.fromKey)} – ${formatShortDateHe(stats.toKey)}`;
    rangeInfoEl.innerHTML = `
      <span>👤 סטטיסטיקה: <strong>${userName}</strong></span>
      <span>📅 ${dateLabel} (${stats.totalDays} ${stats.totalDays === 1 ? "יום" : "ימים"} • <strong>${stats.totalHours} שעות = 100%</strong>)</span>
    `;
  }

  const centerEl = el("statsChartCenter");
  if (centerEl) {
    centerEl.innerHTML = `
      <div class="stats-center-hours">${stats.totalHours} ש׳</div>
      <div class="stats-center-sub">100% (${stats.totalDays === 1 ? "יממה" : stats.totalDays + " ימים"})</div>
    `;
  }

  const canvas = el("workFreeChart");
  if (!canvas || !window.Chart) return;

  const sleepHours = stats.sleepMinutes / 60;
  const prepHours = (stats.prepMinutes || 0) / 60;
  const travelHours = (stats.travelMinutes || 0) / 60;
  const workHours = stats.workMinutes / 60;
  const foodShowerHours = stats.foodShowerMinutes / 60;
  const freeHours = stats.freeMinutes / 60;

  const otherEntries = Object.entries(stats.otherMap)
    .filter(([, mins]) => mins > 0)
    .sort((a, b) => b[1] - a[1]);

  const baseItems = [
    { label: "עבודה", hours: workHours },
    { label: "שינה", hours: sleepHours },
    { label: "זמן פנוי", hours: freeHours },
    { label: "אוכל ומקלחות", hours: foodShowerHours },
    { label: "נסיעות", hours: travelHours },
    { label: "התארגנות", hours: prepHours },
    ...otherEntries.map(([label, mins]) => ({ label, hours: mins / 60 }))
  ].filter((item) => item.hours > 0.001);

  const labels = baseItems.map((i) => i.label);
  const data = baseItems.map((i) => Number(i.hours.toFixed(2)));
  const total = data.reduce((a, b) => a + b, 0) || stats.totalHours;

  const fallbackPalette = [
    "#10b981", // ירוק אמרלד
    "#ec4899", // ורוד
    "#06b6d4", // טורקיז
    "#8b5cf6", // סגול
    "#f43f5e", // קורל
    "#eab308", // זהב
    "#14b8a6", // טיל
    "#6366f1"  // אינדיגו
  ];
  let fallbackIndex = 0;
  const colors = labels.map((l) => {
    if (GOAL_COLORS[l]) return GOAL_COLORS[l];
    const c = fallbackPalette[fallbackIndex % fallbackPalette.length];
    fallbackIndex++;
    return c;
  });

  // ---- מקרא צבעים לחיץ (פתיחת חלונית פירוט קטגוריה בלחיצה!) ----
  const legendEl = el("statsLegend");
  if (legendEl) {
    legendEl.innerHTML = labels
      .map((label, idx) => {
        const hours = baseItems[idx].hours || 0;
        const pct = total > 0 ? ((hours / total) * 100).toFixed(1) : "0.0";
        const color = colors[idx];
        const countInCat = (state.cache.lastStatsBreakdown?.[label] || []).length;
        const countBadge = countInCat > 0 ? ` <span class="cat-count-tag">(${countInCat}) 🔍</span>` : "";
        const safeLabel = label.replace(/"/g, "&quot;");
        const displayLabel = formatStatCategoryDisplay(label);
        return `
          <div class="stats-legend-item clickable-legend" data-cat-label="${safeLabel}" title="לחץ לפירוט הקטגוריה">
            <span class="stats-legend-dot" style="background:${color};"></span>
            <span class="stats-legend-text">
              <strong>${displayLabel}${countBadge}</strong>
              <span class="stats-legend-val">${formatHoursClean(hours)} ש׳ (${pct}%)</span>
            </span>
          </div>
        `;
      })
      .join("");

    legendEl.querySelectorAll(".clickable-legend").forEach((row) => {
      row.onclick = () => {
        const cat = row.dataset.catLabel;
        if (cat) openStatCategoryBreakdown(cat);
      };
    });
  }

  // ---- סיכום יעדים ומטרות שבועיות בתוך הסטטיסטיקה ----
  const summaryEl = el("statsSummary");
  if (summaryEl) {
    const targetStatuses = computeTargetStatuses(stats);
    if (!targetStatuses.length) {
      summaryEl.innerHTML = `
        <div class="stats-goals-inline-empty" onclick="document.getElementById('btnOpenGoals')?.click()">
          🎯 עדיין לא הוגדרו מטרות שבועיות לסטטיסטיקה – <strong>לחץ כאן להגדרת מטרות</strong>
        </div>
      `;
    } else {
      summaryEl.innerHTML = `
        <div class="stats-goals-inline-header" onclick="document.getElementById('btnOpenGoals')?.click()">
          <span>🎯 עמידה במטרות בטווח הנבחר (לחץ לפירוט ושיפור)</span>
          <span class="stats-goals-inline-link">ניהול מטרות ⬅️</span>
        </div>
        <div class="stats-goals-inline-grid">
          ${targetStatuses
            .map((t) => {
              const diff = Math.abs(t.diff).toFixed(1);
              const statusTxt =
                t.status === "high"
                  ? `🏆 מעל היעד (+${diff} ש׳)`
                  : t.status === "low"
                    ? `❌ לא הושג`
                    : `✅ היעד הושג!`;
              const barColor =
                t.status === "low"
                  ? "linear-gradient(90deg,#f59e0b,#ef4444)"
                  : "linear-gradient(90deg,#10b981,#22c55e)";
              return `
                <div class="stats-goal-card-inline" onclick="document.getElementById('btnOpenGoals')?.click()">
                  <div class="stats-goal-card-top">
                    <strong>🎯 ${t.title}</strong>
                    <span class="stats-goal-card-hours">${t.actualHours} / ${t.targetHours} ש׳ (${t.pct}%)</span>
                  </div>
                  <div class="goal-progress-track" style="height:6px;margin:4px 0;">
                    <div class="goal-progress-fill" style="width:${t.pct}%;background:${barColor};"></div>
                  </div>
                  <div class="stats-goal-card-status">${statusTxt}</div>
                </div>
              `;
            })
            .join("")}
        </div>
      `;
    }
  }

  const ctx = canvas.getContext("2d");
  if (!workFreeChart) {
    workFreeChart = new Chart(ctx, {
      type: "doughnut",
      data: {
        labels,
        datasets: [
          {
            data,
            backgroundColor: colors,
            borderWidth: 2,
            borderColor: "rgba(15, 23, 42, 0.75)"
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "66%",
        onClick: (evt, activeEls) => {
          if (activeEls && activeEls.length > 0) {
            const idx = activeEls[0].index;
            const clickedLabel = workFreeChart.data.labels[idx];
            if (clickedLabel) openStatCategoryBreakdown(clickedLabel);
          }
        },
        plugins: {
          legend: {
            display: false
          },
          tooltip: {
            callbacks: {
              label: (context) => {
                const val = Number(context.raw) || 0;
                const dataset = context.chart.data.datasets[0].data || [];
                const sum = dataset.reduce((a, b) => a + b, 0);
                const pct = sum > 0 ? ((val / sum) * 100).toFixed(1) : "0.0";
                return `${context.label}: ${formatHoursClean(val)} ש׳ (${pct}%)`;
              }
            }
          }
        }
      }
    });
  } else {
    workFreeChart.data.labels = labels;
    workFreeChart.data.datasets[0].data = data;
    workFreeChart.data.datasets[0].backgroundColor = colors;
    workFreeChart.update();
  }

  renderCompletedCards(stats.dates, categorized);
}

function renderCompletedCards(datesOverride, categorizedOverride) {
  const container = el("statsCompleted");
  if (!container) return;

  const dates = datesOverride || getStatsDates(state.statsRange || "day");
  const {
    completedEvents,
    completedTasks,
    missedEvents,
    missedTasks
  } = categorizedOverride || getCategorizedStatsItems(dates, state.currentUser);

  if (!state.ui.openStatsTabs) {
    state.ui.openStatsTabs = {};
  }

  const todayKey = dateKeyFromDate(new Date());
  const ownerLabel = (owner) =>
    owner === "shared" ? "משותף 👥" : owner === "nana" ? "נוי 💖" : "בנימין 💙";

  const makeCardsHtml = (items, isCompletedList, itemTypeFilter) => {
    if (!items.length) {
      return `<div class="stats-empty-tab">אין פריטים בקטגוריה זו בטווח הנבחר</div>`;
    }
    const hasPastItems = !isCompletedList && items.some((x) => x.dateKey && x.dateKey < todayKey);
    const rolloverBarHtml = hasPastItems
      ? `<div style="display:flex;justify-content:flex-end;margin-bottom:4px;">
           <button type="button" class="primary-pill small" onclick="rolloverPastUncompletedToToday('${itemTypeFilter}')">
             ⏭️ העבר הכל להיום
           </button>
         </div>`
      : "";

    return (
      rolloverBarHtml +
      items
        .map((i) => {
          const durHours = formatHoursClean((i.effectiveDuration || 60) / 60);
          const timeStr =
            i.startTime && i.endTime
              ? `🕒 ${i.startTime}–${i.endTime} (${durHours} ש׳)`
              : i.startTime
                ? `🕒 ${i.startTime} (${durHours} ש׳)`
                : `🕒 משך מחושב: ${durHours} ש׳`;
          const safeId = String(i._id || i.id || "").replace(/'/g, "\\'");
          const safeDk = String(i.dateKey || "").replace(/'/g, "\\'");

          return `
            <div class="stat-card ${isCompletedList ? "stat-card-done" : "stat-card-missed"}">
              <div class="stat-card-top">
                <div class="stat-title">${i.title || "(ללא כותרת)"}</div>
                <span class="stat-owner-badge">${ownerLabel(i.owner)}</span>
              </div>
              <div class="stat-card-meta-row">
                <span>📅 ${formatShortDateHe(i.dateKey)}</span>
                <span>${timeStr}</span>
              </div>
              <div class="stat-card-actions">
                ${isCompletedList ? "" : `
                <button type="button" class="ghost-pill small" onclick="moveItemToNextDay('${safeId}', '${safeDk}')">⏭️ ליום הבא</button>
                <button type="button" class="ghost-pill small" onclick="postponeItemById('${safeId}', '${safeDk}')">📅 דחיה</button>`}
                <button type="button" class="ghost-pill small ${isCompletedList ? "" : "stat-mark-done-btn"}"
                  onclick="toggleTaskDone({ _id: '${safeId}', dateKey: '${safeDk}', completed: ${isCompletedList ? "true" : "false"} })">
                  ${isCompletedList ? "↩ בטל בוצע" : "✔ סמן כבוצע"}
                </button>
              </div>
            </div>
          `;
        })
        .join("")
    );
  };

  const sections = [
    {
      id: "tabCompletedEvents",
      title: "אירועים שבוצעו",
      items: completedEvents,
      icon: "📅",
      isCompleted: true,
      typeFilter: "event",
      badgeClass: "stat-tab-done"
    },
    {
      id: "tabCompletedTasks",
      title: "משימות שבוצעו",
      items: completedTasks,
      icon: "✔",
      isCompleted: true,
      typeFilter: "task",
      badgeClass: "stat-tab-done"
    },
    {
      id: "tabMissedEvents",
      title: "אירועים שחלפו ללא ביצוע",
      items: missedEvents,
      icon: "⏳",
      isCompleted: false,
      typeFilter: "event",
      badgeClass: "stat-tab-missed"
    },
    {
      id: "tabMissedTasks",
      title: "משימות שחלפו ללא ביצוע",
      items: missedTasks,
      icon: "⚠️",
      isCompleted: false,
      typeFilter: "task",
      badgeClass: "stat-tab-missed"
    }
  ];

  container.innerHTML = sections
    .map((sec) => {
      const isOpen = Boolean(state.ui.openStatsTabs[sec.id]);
      return `
        <div class="completed-section ${sec.badgeClass}">
          <button type="button" class="completed-header" data-toggle-id="${sec.id}">
            <span class="completed-header-title">${sec.icon} ${sec.title}</span>
            <span class="completed-header-right">
              <span class="completed-count-pill">${sec.items.length}</span>
              <span class="completed-chevron">${isOpen ? "▲" : "▼"}</span>
            </span>
          </button>
          <div id="${sec.id}" class="completed-body ${isOpen ? "" : "hidden"}">
            <div class="cards-grid">
              ${makeCardsHtml(sec.items, sec.isCompleted, sec.typeFilter)}
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll(".completed-header").forEach((h) => {
    h.onclick = () => {
      const id = h.dataset.toggleId;
      toggleCompletedSection(id);
    };
  });
}

function toggleCompletedSection(id) {
  const bodyEl = document.getElementById(id);
  if (!bodyEl) return;
  const isNowHidden = bodyEl.classList.toggle("hidden");
  if (!state.ui.openStatsTabs) state.ui.openStatsTabs = {};
  state.ui.openStatsTabs[id] = !isNowHidden;
  const btn = document.querySelector(`.completed-header[data-toggle-id="${id}"] .completed-chevron`);
  if (btn) btn.textContent = isNowHidden ? "▼" : "▲";
}

// ===============================
// Voice Command Handler (תמציתי)
// ===============================
async function handleGihariVoiceCommand(text) {
  logGihariCommand(text);

  if (text.includes("תוסיף לי")) {
    createEventFromGihari(text);
    return;
  }

  appendGihariLog("שמעתי, אבל לא בטוח מה לעשות. תגיד למשל: 'תוסיף לי אירוע למחר בשעה 17'.");
}

function parseCommandTargetDate(text) {
  const d = new Date();
  if (text.includes("מחרתיים")) d.setDate(d.getDate() + 2);
  else if (text.includes("מחר")) d.setDate(d.getDate() + 1);
  else if (text.includes("שבוע הבא")) d.setDate(d.getDate() + 7);

  const m = text.match(/([0-9]{1,2})\/([0-9]{1,2})\/([0-9]{2,4})/);
  if (m) {
    const dd = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10) - 1;
    const yy = m[3].length === 2 ? 2000 + parseInt(m[3], 10) : parseInt(m[3], 10);
    return new Date(yy, mo, dd);
  }
  return d;
}

function parseCommandHour(text) {
  const mNum = text.match(/בשעה\s*([0-9]{1,2})/);
  if (!mNum) return 17;
  let h = parseInt(mNum[1], 10);
  if ((text.includes("אחר הצהריים") || text.includes("בערב")) && h < 12) h += 12;
  return h;
}

function createEventFromGihari(text) {
  const targetDate = parseCommandTargetDate(text);
  const hour = parseCommandHour(text);
  const startH = String(hour).padStart(2, "0");
  const startM = "00";
  const endHour = Math.min(hour + 2, 23);
  const endH = String(endHour).padStart(2, "0");

  let title = "אירוע";
  let address = "";
  const addIdx = text.indexOf("תוסיף לי");
  if (addIdx >= 0) {
    let after = text.slice(addIdx + "תוסיף לי".length).trim();
    const beIdx = after.indexOf(" ב");
    if (beIdx >= 0) {
      title = after.slice(0, beIdx).trim();
      address = after.slice(beIdx + 1).trim();
    } else title = after.trim();
  }

  const dk = dateKeyFromDate(targetDate);
  const newRef = push(ref(db, `events/${dk}`));
  set(newRef, {
    type: "event",
    owner: state.currentUser,
    title,
    description: "",
    dateKey: dk,
    startTime: `${startH}:${startM}`,
    endTime: `${endH}:${startM}`,
    duration: (endHour - hour) * 60,
    address,
    urgency: "none",
    recurring: "none",
    _id: newRef.key
  });

  appendGihariLog(`קבעתי לך אירוע <strong>${title}</strong> ב-${dk} בשעה ${startH}:${startM}.`);
}

// ===============================
// Postpone modal helpers
// ===============================
let _postponeTask = null;

function openPostponeModal(task) {
  _postponeTask = task;
  const modal = el("postponeModal");
  if (!modal) return;
  modal.classList.remove("hidden");

  const titleEl = el("postponeTaskTitle");
  if (titleEl) {
    titleEl.textContent = task?.title ? `📌 ${task.title}` : "";
  }

  // ברירת מחדל: מחר באותה שעה
  const tomorrowKey = getTomorrowKey();
  if (el("postponeDateInput")) el("postponeDateInput").value = tomorrowKey;
  if (el("postponeTimeInput")) el("postponeTimeInput").value = task.startTime || "";

  document.querySelectorAll("[data-close-postpone]").forEach((b) => {
    b.onclick = () => modal.classList.add("hidden");
  });

  const btnTomorrowQuick = el("btnPostponeTomorrowQuick");
  if (btnTomorrowQuick) {
    btnTomorrowQuick.onclick = async () => {
      if (!_postponeTask) return;
      const targetTomorrow = (_postponeTask.dateKey && _postponeTask.dateKey !== "undated")
        ? getNextDayKey(_postponeTask.dateKey)
        : getTomorrowKey();
      const finalTarget = targetTomorrow < dateKeyFromDate(new Date()) ? getTomorrowKey() : targetTomorrow;
      const time = el("postponeTimeInput")?.value || _postponeTask.startTime || null;
      modal.classList.add("hidden");
      await moveItemsToDate([_postponeTask], finalTarget, time);
      showToast(`⏭️ נדחה למחר (${formatShortDateHe(finalTarget)})${time ? " " + time : ""}`);
    };
  }

  el("postponeOk").onclick = async () => {
    const date = el("postponeDateInput").value;
    const time = el("postponeTimeInput").value || null;
    if (!date) return;
    modal.classList.add("hidden");
    await moveItemsToDate([_postponeTask], date, time);
    showToast(`📅 נדחה ל-${formatShortDateHe(date)}${time ? " " + time : ""}`);
  };
}
async function deleteTaskSmart(task) {
  const id = task._id || task.id;
  if (!id || !task.dateKey) return;

  const isRecSeries = Boolean(
    task.isRecurringParent ||
    task.__isOrphanSeries ||
    task.__isMultiDateSeries ||
    (task.recurring && task.recurring !== "none" && !task.isRecurringInstance)
  );

  // אם מוחקים סדרה חוזרת (או כרטיס מחלונית משימות חוזרות / אירועים חוזרים) – מוחקים את כל המופעים שלה מהלוח!
  if (isRecSeries) {
    const seriesParentId = task.__seriesParentId || task.parentId || String(id).replace(/_\d{4}-\d{2}-\d{2}$/, "");
    const targetTitle = (task.title || "").trim();
    const targetType = task.type || "event";
    const removals = {};

    Object.entries(state.cache.events).forEach(([dk, items]) => {
      Object.entries(items || {}).forEach(([cid, ev]) => {
        if (!ev || isDefaultEvent(ev)) return;
        const evBaseId = ev.parentId || String(ev._id || cid).replace(/_\d{4}-\d{2}-\d{2}$/, "");
        const sameSeriesId = seriesParentId && (
          cid === seriesParentId ||
          ev.parentId === seriesParentId ||
          evBaseId === seriesParentId ||
          String(cid).startsWith(seriesParentId + "_")
        );
        const sameTitleAndType =
          targetTitle &&
          (ev.title || "").trim() === targetTitle &&
          (ev.type || "event") === targetType &&
          (ev.isRecurringInstance || ev.isRecurringParent || (ev.recurring && ev.recurring !== "none") || task.__isMultiDateSeries);

        if (sameSeriesId || sameTitleAndType) {
          delete items[cid];
          removals[`${dk}/${cid}`] = null;
        }
      });
    });

    if (state.cache.events[task.dateKey]?.[id]) {
      delete state.cache.events[task.dateKey][id];
    }
    removals[`${task.dateKey}/${id}`] = null;

    renderCalendar();
    renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
    if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey) {
      renderDayEvents(state.ui.openDayKey);
    }
    try { updateStats(); } catch {}

    await update(ref(db, "events"), removals);
    showToast("🗑 כל מופעי הסדרה החוזרת נמחקו");
  } else {
    // מחיקה רגילה של מופע בודד
    const singleRemovals = {};
    if (state.cache.events[task.dateKey]?.[id]) {
      delete state.cache.events[task.dateKey][id];
    }
    singleRemovals[`${task.dateKey}/${id}`] = null;
    cancelDirectReminder(`${task.dateKey}/${id}`);

    if (task.isRecurringInstance || task.parentId || /_\d{4}-\d{2}-\d{2}$/.test(String(id))) {
      markRecurringParentExcludedDate(task.parentId || id, task.dateKey, singleRemovals);
    }

    renderCalendar();
    renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
    if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey) {
      renderDayEvents(state.ui.openDayKey);
      updateDayRolloverButton(state.ui.openDayKey);
    }
    try { updateStats(); } catch {}

    await update(ref(db, "events"), singleRemovals);
    showToast("נמחק");
  }

  // סגירת חלונית עריכה אם פתוחה
  el("editModal")?.classList.add("hidden");
}
// ===============================
// Recurring materializer
async function materializeRecurringTask(task) {
  if (!task || !task.dateKey || task.dateKey === "undated" || !task._id) return;

  const baseSeriesId = task.__cleanSeriesId || task.parentId || String(task._id).replace(/_\d{4}-\d{2}-\d{2}$/, "");
  const cleanTask = { ...task };
  delete cleanTask.__cleanSeriesId;
  delete cleanTask.__isOrphanSeries;
  delete cleanTask.__isMultiDateSeries;
  delete cleanTask.__instancesCount;
  delete cleanTask.__seriesParentId;
  delete cleanTask.__recurringEvent;

  const start = parseDateKey(cleanTask.dateKey);
  const end = new Date(start);
  end.setFullYear(end.getFullYear() + 1);

  const customRule =
    cleanTask.recurring === "custom"
      ? parseCustomRecurrenceRule({
          weekdays: cleanTask.recurringWeekdays || [],
          monthDaysStr: Array.isArray(cleanTask.recurringMonthDays)
            ? cleanTask.recurringMonthDays.join(",")
            : cleanTask.recurringMonthDays || "",
          freeText: cleanTask.recurringCustomText || ""
        })
      : null;

  const multi = {};

  // ניקוי מופעים ישנים של אותה סדרה לפני יצירה מחדש (למשל בעת עריכת ימים/שעות של משימה חוזרת)
  Object.entries(state.cache.events || {}).forEach(([dk, items]) => {
    Object.entries(items || {}).forEach(([cid, ev]) => {
      if (!ev || cid === cleanTask._id) return;
      if (
        ev.parentId === cleanTask._id ||
        ev.parentId === baseSeriesId ||
        String(cid).startsWith(baseSeriesId + "_")
      ) {
        delete items[cid];
        multi[`${dk}/${cid}`] = null;
      }
    });
  });

  for (let d = new Date(start); d < end; d.setDate(d.getDate() + 1)) {
    const dk = dateKeyFromDate(d);
    if (shouldSuppressEventBySacredCalendar(cleanTask, dk)) continue;

    // daily = כל יום, ללא סינון
    if (cleanTask.recurring === "weekly" && d.getDay() !== start.getDay()) continue;
    if (cleanTask.recurring === "monthly_greg" && d.getDate() !== start.getDate()) continue;
    if (
      cleanTask.recurring === "yearly_greg" &&
      (d.getDate() !== start.getDate() || d.getMonth() !== start.getMonth())
    ) continue;
    if (cleanTask.recurring === "custom") {
      if (!doesDateMatchCustomRecurrence(d, start, customRule)) continue;
    }

    const id = `${baseSeriesId}_${dk}`;
    const inst = {
      ...cleanTask,
      _id: id,
      parentId: cleanTask._id,
      isRecurringParent: null,
      isRecurringInstance: true,
      dateKey: dk
    };
    multi[`${dk}/${id}`] = inst;
    if (!state.cache.events[dk]) state.cache.events[dk] = {};
    state.cache.events[dk][id] = inst;
  }
  // כתיבה אחת מרוכזת – מהיר גם לחזרה יומית (365 מופעים)
  if (Object.keys(multi).length > 0) {
    await update(ref(db, "events"), multi);
  }
}
// ===============================
// =========================
// Stats
// =========================
let workFreeChart, tasksChart;


const doughnutCenterTextPlugin = {
  id: "centerText",
  afterDraw(chart, args, options) {
    const { ctx } = chart;
    const centerX = chart.getDatasetMeta(0).data[0].x;
    const centerY = chart.getDatasetMeta(0).data[0].y;

    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 20px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(options.text, centerX, centerY);
    ctx.restore();
  }
};
function getNextDayKey(dk) {
  if (!dk || dk === "undated") return getTomorrowKey();
  const d = parseDateKey(dk);
  d.setDate(d.getDate() + 1);
  return dateKeyFromDate(d);
}

function openGoalsModal(opts = {}) {
  const modal = el("goalsModal");
  if (!modal) return;

  const showMotzashBanner = Boolean(opts && opts.showMotzashBanner);

  // סגירה ב־X או רקע – מחברים תחילה כדי שתמיד יעבוד גם אם יש שגיאה בנתונים!
  const closeGoals = () => modal.classList.add("hidden");
  modal.querySelectorAll("[data-close-goals], .modal-header .icon-btn").forEach((b) => {
    b.onclick = closeGoals;
  });
  const backdrop = modal.querySelector(".modal-backdrop");
  if (backdrop) backdrop.onclick = closeGoals;

  modal.classList.remove("hidden");

  // קובע בעלים לפי המשתמש הנוכחי
  const ownerSelect = el("goalOwner");
  if (ownerSelect) {
    ownerSelect.value = state.currentUser;
    ownerSelect.onchange = () => {
      try { renderGoals(); } catch (e) { console.warn(e); }
      try { renderGoalsProgress(showMotzashBanner); } catch (e) { console.warn(e); }
    };
  }

  try {
    renderGoals();
  } catch (e) {
    console.warn("renderGoals error:", e);
  }
  try {
    renderGoalsProgress(showMotzashBanner);
  } catch (e) {
    console.warn("renderGoalsProgress error:", e);
  }
}

function resolveGoalIdByTitle(owner, title) {
  const t = String(title || "").trim();
  if (!t) return null;
  const pools = [state.goals?.[owner], state.goals?.[state.currentUser]];
  for (const pool of pools) {
    for (const [id, g] of Object.entries(pool || {})) {
      if (g && String(g.title || "").trim() === t) return id;
    }
  }
  return null;
}

// התאמה למטרה: קודם לפי goalId/goalTitle מפורש (מדויק), ורק אחר כך התאמת טקסט למשימות ישנות
function doesItemMatchGoal(ev, goalTitle, goalId) {
  if (!ev || !ev.title || !goalTitle) return false;
  if (goalId && ev.goalId) return ev.goalId === goalId;
  if (ev.goalTitle) return String(ev.goalTitle).trim() === String(goalTitle).trim();
  if (/sels/i.test(goalTitle) && isSelsEvent(ev)) {
    return true;
  }
  const normEv = normalizeStatCategoryTitle(ev.title).toLowerCase();
  const normGoal = normalizeStatCategoryTitle(goalTitle).toLowerCase();
  if (!normEv || !normGoal) return false;
  if (normEv === normGoal || normEv.includes(normGoal) || normGoal.includes(normEv)) {
    return true;
  }
  const smartEv = (detectSmartDomainCategory(ev.title) || "").toLowerCase();
  const smartGoal = (detectSmartDomainCategory(goalTitle) || "").toLowerCase();
  if (smartEv && (smartEv === normGoal || (smartGoal && smartEv === smartGoal))) {
    return true;
  }
  return false;
}

function findBestFreeSlotToday(user) {
  const todayKey = dateKeyFromDate(new Date());
  const dayEvents = Object.values(state.cache.events?.[todayKey] || {}).filter(
    (ev) => ev && isEventRelevantForUser(ev, user) && !isDefaultEvent(ev) && ev.startTime
  );
  const busy = new Array(1440).fill(false);
  dayEvents.forEach((ev) => {
    const st = Math.max(0, Math.min(1439, timeToMinutes(ev.startTime)));
    const dur = Math.max(30, getEffectiveDurationMinutes(ev) || 60);
    const et = Math.min(1440, st + dur);
    for (let m = st; m < et; m++) busy[m] = true;
  });

  const now = new Date();
  const minStart = Math.max(18 * 60, (now.getHours() + 1) * 60);
  for (let m = minStart; m <= 22 * 60; m += 30) {
    let free = true;
    for (let k = m; k < m + 60 && k < 1440; k++) {
      if (busy[k]) { free = false; break; }
    }
    if (free) return minutesToTime(m);
  }
  return "19:00";
}

function renderGoalsProgress(showMotzashBanner = false) {
  const container = el("goalsProgress");
  if (!container) return;

  const owner = el("goalOwner")?.value || state.currentUser;
  const userLabel = owner === "binyamin" ? "בנימין" : "נוי";
  const goalsObj = state.goals?.[owner] || {};
  const goalEntries = Object.entries(goalsObj);

  const motzashHtml = showMotzashBanner
    ? `
      <div class="motzash-goals-banner">
        <div class="motzash-goals-title">✨ שבוע טוב ומבורך!</div>
        <div class="motzash-goals-sub">זה הזמן לקבוע ביומן משבצות קבועות לעמידה במטרות השבועיות שלכם:</div>
      </div>
    `
    : "";

  // חישוב לפי טווח הסטטיסטיקות (או 7 ימים אחרונים אם נמצאים על יום בודד כדי להשוות ליעד שבועי)
  let dates = getStatsDates(state.statsRange || "week");
  let isWeeklyContext = false;
  if (!dates || dates.length <= 1) {
    dates = [];
    const now = new Date();
    now.setHours(12, 0, 0, 0);
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      dates.push(d);
    }
    isWeeklyContext = true;
  }

  const weeks = Math.max(1 / 7, dates.length / 7);
  const stats = computeStatsForDatesList(dates, owner);
  const todayKey = dateKeyFromDate(new Date());

  if (!goalEntries.length) {
    container.innerHTML = `
      ${motzashHtml}
      <div class="goals-empty-box">
        <div class="goals-empty-title">🎯 עדיין לא הוגדרו מטרות שבועיות עבור ${userLabel}</div>
        <div class="goals-empty-sub">בחרו מטרה מהירה להוספה בלחיצה או פתחו את "ניהול והוספת מטרות" למטה:</div>
        <div class="goals-preset-chips">
          <button type="button" class="chip" onclick="window.quickAddPresetGoal('SELS', 4)">🛗 SELS (4 ש׳/שבוע)</button>
          <button type="button" class="chip" onclick="window.quickAddPresetGoal('אימון כושר', 3)">💪 אימון כושר (3 ש׳/שבוע)</button>
          <button type="button" class="chip" onclick="window.quickAddPresetGoal('לימודים וקריאה', 4)">📚 לימודים וקריאה (4 ש׳/שבוע)</button>
          <button type="button" class="chip" onclick="window.quickAddPresetGoal('זמן זוגי איכותי', 5)">💑 זמן זוגי (5 ש׳/שבוע)</button>
          <button type="button" class="chip" onclick="window.quickAddPresetGoal('ספורט והליכה', 2.5)">🏃 ספורט והליכה (2.5 ש׳/שבוע)</button>
        </div>
      </div>
    `;
    const detailsEl = el("goalsManageDetails");
    if (detailsEl) detailsEl.open = true;
    return;
  }

  let totalGoalsCount = goalEntries.length;
  let achievedGoalsCount = 0;

  const cardsHtml = goalEntries.map(([goalId, g]) => {
    const prog = computeGoalProgress({ ...g, _id: goalId }, dates, owner, stats);
    const { targetHours, doneHours, uncompletedHours, completedItems, uncompletedItems, pct, missingHours } = prog;
    const achieved = prog.achieved;

    if (achieved) achievedGoalsCount++;

    let statusBadge = `<span class="goal-status-badge low">❌ לא הושג (${pct}%)</span>`;
    let barColor = "linear-gradient(90deg, #f59e0b, #ef4444)";
    if (achieved) {
      statusBadge = `<span class="goal-status-badge ok">🏆 היעד הושג! (${pct}%)</span>`;
      barColor = "linear-gradient(90deg, #10b981, #22c55e)";
    } else if (pct >= 50) {
      barColor = "linear-gradient(90deg, #3b82f6, #06b6d4)";
    }

    // בניית המלצות חכמות ומעשיות לשיפור
    const bestSlot = findBestFreeSlotToday(owner);
    const potentialPct = targetHours > 0
      ? Math.min(100, Math.round(((doneHours + uncompletedHours) / targetHours) * 100))
      : 100;

    let tipsHtml = "";
    if (achieved) {
      tipsHtml = `
        <div class="goal-rec-item">✨ כל הכבוד! עמדתם ביעד של <strong>"${g.title}"</strong> (${doneHours.toFixed(1)} מתוך ${targetHours} ש׳).</div>
        <div class="goal-rec-item">🚀 <strong>טיפ לצמיחה:</strong> אם תרצו לאתגר את עצמכם בשבוע הבא, נסו להעלות את היעד השבועי ב-30 דקות.</div>
      `;
    } else {
      const sessionsNeeded = Math.max(1, Math.ceil((missingHours * 60) / 45));
      if (uncompletedItems.length > 0) {
        tipsHtml += `
          <div class="goal-rec-item">
            📌 יש לכם <strong>${uncompletedItems.length} משימות שהוגדרו למטרה זו ולא בוצעו</strong> (${uncompletedHours.toFixed(1)} ש׳). השלמה שלהן תקפיץ אתכם מ-<strong>${pct}% ל-${potentialPct}%</strong> מהיעד!
          </div>
        `;
      }
      tipsHtml += `
        <div class="goal-rec-item">
          💡 <strong>איך להשלים את הפער (${missingHours} ש׳):</strong> פרקו את הזמן החסר ל-<strong>${sessionsNeeded} מפגשים קצרים של 45 דק׳</strong> במקום לחכות לבלוק זמן ארוך.
        </div>
        <div class="goal-rec-item">
          ⏰ <strong>הזמן הפנוי הטוב ביותר היום:</strong> סביב השעה <strong>${bestSlot}</strong> הלו"ז שלכם פנוי – מומלץ לשבץ שם משימת "${g.title}" עכשיו.
        </div>
      `;
    }

    const completedListHtml = completedItems.length
      ? completedItems.map((it) => `
          <div class="goal-mini-item done">
            <span>✔ <strong>${it.title}</strong> <small>(${it.dateKey !== "undated" ? formatDateHeShort(it.dateKey) : "ללא תאריך"}${it.startTime ? " • " + it.startTime : ""} • ${formatMinutesReadable(it.durMins)})</small></span>
          </div>
        `).join("")
      : `<div class="goal-mini-empty">עדיין לא סומנו משימות שבוצעו למטרה זו בטווח הנבחר</div>`;

    const uncompletedListHtml = uncompletedItems.length
      ? uncompletedItems.map((it) => `
          <div class="goal-mini-item missed">
            <div class="goal-mini-info">
              <span>⏳ <strong>${it.title}</strong> <small>(${it.dateKey !== "undated" ? formatDateHeShort(it.dateKey) : "ללא תאריך"}${it.startTime ? " • " + it.startTime : ""} • ${formatMinutesReadable(it.durMins)})</small></span>
            </div>
            <div class="goal-mini-actions">
              <button type="button" class="ghost-pill small" onclick="window.completeGoalItemInline('${it.dateKey}','${it._id}')">✔ בוצע</button>
              <button type="button" class="ghost-pill small" onclick="window.moveGoalItemInline('${it.dateKey}','${it._id}')">⏭️ ${it.dateKey < todayKey ? "להיום" : "למחר"}</button>
            </div>
          </div>
        `).join("")
      : `<div class="goal-mini-empty">אין משימות פתוחות שלא בוצעו למטרה זו 🎉</div>`;

    const safeTitle = String(g.title).replace(/'/g, "\\'");

    return `
      <div class="goal-card-box">
        <div class="goal-card-top">
          <div>
            <div class="goal-card-title">🎯 ${g.title}</div>
            <div class="goal-card-sub">בוצעו <strong>${doneHours.toFixed(1)} ש׳</strong> מתוך יעד של <strong>${targetHours} ש׳</strong> (${g.weeklyHours} ש׳/שבוע)</div>
          </div>
          ${statusBadge}
        </div>

        <div class="goal-progress-track">
          <div class="goal-progress-fill" style="width:${pct}%; background:${barColor};"></div>
        </div>

        <div class="goal-lists-grid">
          <div class="goal-list-col done-col">
            <div class="goal-list-header">✅ בוצעו (${completedItems.length})</div>
            ${completedListHtml}
          </div>
          <div class="goal-list-col missed-col">
            <div class="goal-list-header">❌ לא בוצעו (${uncompletedItems.length})</div>
            ${uncompletedListHtml}
          </div>
        </div>

        <div class="goal-rec-box">
          <div class="goal-rec-title">💡 מה כדאי לעשות כדי לשפר את השגת המטרה:</div>
          ${tipsHtml}
          <div class="goal-rec-actions">
            <button type="button" class="primary-pill small" onclick="window.quickScheduleGoal('${safeTitle}', '${bestSlot}', '${owner}')">
              ➕ שבץ "${g.title}" להיום (${bestSlot})
            </button>
            ${uncompletedItems.length > 0 ? `
              <button type="button" class="ghost-pill small" onclick="window.rolloverAllGoalUncompleted('${safeTitle}', '${owner}')">
                ⏭️ העבר ${uncompletedItems.length} שלא בוצעו להיום/מחר
              </button>
            ` : ""}
          </div>
        </div>
      </div>
    `;
  }).join("");

  const rangeLabel = isWeeklyContext
    ? "7 ימים אחרונים (השוואה ליעד שבועי)"
    : `${formatDateHeShort(dateKeyFromDate(dates[0]))} – ${formatDateHeShort(dateKeyFromDate(dates[dates.length - 1]))}`;

  container.innerHTML = `
    ${motzashHtml}
    <div class="goals-summary-banner">
      <div>
        <div class="goals-summary-title">📊 מעקב מטרות – ${userLabel}</div>
        <div class="goals-summary-sub">טווח בדיקה: ${rangeLabel}</div>
      </div>
      <div class="goals-summary-score">
        <strong>${achievedGoalsCount}/${totalGoalsCount}</strong> מטרות הושגו
      </div>
    </div>
    ${cardsHtml}
  `;
}

async function quickAddPresetGoal(title, weeklyHours) {
  const owner = el("goalOwner")?.value || state.currentUser;
  if (!state.goals[owner]) state.goals[owner] = {};
  const id = Date.now();
  state.goals[owner][id] = { title, weeklyHours: Number(weeklyHours) };
  await update(ref(db, "goals"), state.goals);
  renderGoals();
  renderGoalsProgress();
  try { updateStats(); } catch {}
  showToast(`🎯 המטרה "${title}" נוספה!`);
}

async function completeGoalItemInline(dateKey, id) {
  const ev = state.cache.events?.[dateKey]?.[id];
  if (!ev) return;
  const nowTs = Date.now();
  ev.completed = true;
  ev.completedAt = nowTs;
  await update(ref(db, `events/${dateKey}/${id}`), { completed: true, completedAt: nowTs });
  showToast("✔ סומן כבוצע! המטרות והסטטיסטיקה עודכנו");
  renderGoalsProgress();
  try { updateStats(); } catch {}
  renderCalendar();
  renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
}

async function moveGoalItemInline(dateKey, id) {
  const todayKey = dateKeyFromDate(new Date());
  const targetKey = dateKey < todayKey ? todayKey : getNextDayKey(todayKey);
  await moveItemsToDate([{ dateKey, id }], targetKey);
  renderGoalsProgress();
  try { updateStats(); } catch {}
}

async function rolloverAllGoalUncompleted(goalTitle, owner) {
  const dates = getStatsDates(state.statsRange || "week");
  const checkDates = dates && dates.length > 1 ? dates : (() => {
    const arr = [];
    const now = new Date();
    now.setHours(12, 0, 0, 0);
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      arr.push(d);
    }
    return arr;
  })();

  const todayKey = dateKeyFromDate(new Date());
  const toToday = [];
  const toTomorrow = [];

  checkDates.forEach((d) => {
    const dk = dateKeyFromDate(d);
    const dayEvents = state.cache.events?.[dk] || {};
    Object.entries(dayEvents).forEach(([id, ev]) => {
      if (!ev || ev.completed || ev.completedAt) return;
      if (shouldHideRecurringParentOnDate(ev, id, dk, dayEvents)) return;
      if (!isEventRelevantForUser(ev, owner)) return;
      if (!doesItemMatchGoal(ev, goalTitle)) return;
      if (dk < todayKey) toToday.push({ dateKey: dk, id });
      else if (dk === todayKey) toTomorrow.push({ dateKey: dk, id });
    });
  });

  if (toToday.length) await moveItemsToDate(toToday, todayKey);
  if (toTomorrow.length) await moveItemsToDate(toTomorrow, getNextDayKey(todayKey));
  renderGoalsProgress();
  try { updateStats(); } catch {}
}

function quickScheduleGoal(goalTitle, startTime, owner) {
  el("goalsModal")?.classList.add("hidden");
  const todayKey = dateKeyFromDate(new Date());
  const st = startTime || "19:00";
  const endMins = Math.min(23 * 60 + 59, timeToMinutes(st) + 45);
  openEditModal({
    dateKey: todayKey,
    type: "task",
    title: goalTitle,
    startTime: st,
    endTime: minutesToTime(endMins),
    owner: owner || state.currentUser
  });
}

// =========================
// Daily Summary Notification & Modal (21:00 default, configurable)
// =========================
function getDailySummaryTime() {
  return (
    state.settings?.dailySummaryTime ||
    localStorage.getItem("bnapp_daily_summary_time") ||
    "21:00"
  );
}

async function saveDailySummaryTime() {
  const input = el("settingsSummaryTime");
  const val = (input?.value || "21:00").trim();
  if (!/^\d{2}:\d{2}$/.test(val)) {
    showToast("נא לבחור שעה תקינה");
    return;
  }
  state.settings.dailySummaryTime = val;
  try {
    localStorage.setItem("bnapp_daily_summary_time", val);
    // איפוס הדגל של היום כדי שאם בחרו שעה עתידית היום זה יקפוץ בשעה החדשה
    const todayKey = dateKeyFromDate(new Date());
    localStorage.removeItem(`bnapp_daily_summary_fired_${todayKey}`);
  } catch {}
  scheduleDailySummaryAlarm();
  try {
    await update(ref(db, "settings"), { dailySummaryTime: val });
  } catch (e) {
    console.warn("Failed saving dailySummaryTime to Firebase", e);
  }
  showToast(`🕘 שעת הסיכום היומי עודכנה ל-${val}`);
}

function scheduleDailySummaryAlarm() {
  const now = new Date();
  let target = null;
  for (let off = 0; off <= 10 && !target; off++) {
    const day = addDaysToDate(now, off);
    const timing = getSummaryTimingForDate(day);
    if (!timing.time) continue;
    const [hh, mm] = timing.time.split(":").map(Number);
    if (isNaN(hh) || isNaN(mm)) continue;
    const cand = new Date(day);
    cand.setHours(hh, mm, 0, 0);
    if (cand.getTime() > now.getTime()) target = cand;
  }
  if (!target) return;

  if (hasNativeAndroidBridge()) {
    scheduleNativeAndroidAlarm(
      "daily_summary_alarm",
      "📊 הסיכום היומי שלכם מוכן!",
      "לחצו לצפייה בסטטיסטיקה היומית ולטיפול במשימות שלא בוצעו",
      target.getTime()
    );
  }
}

function checkDailySummaryDue() {
  const now = new Date();
  const todayKey = dateKeyFromDate(now);
  const timing = getSummaryTimingForDate(now);
  // שבת/חג באמצע בלוק – אין סיכום
  if (!timing.time) return;

  const [hh, mm] = timing.time.split(":").map(Number);
  if (isNaN(hh) || isNaN(mm)) return;

  const firedKey = `bnapp_daily_summary_fired_${todayKey}`;
  if (localStorage.getItem(firedKey) === "1") return;

  const target = new Date(now);
  target.setHours(hh, mm, 0, 0);
  const diffMs = now.getTime() - target.getTime();
  let maxWindowMs = 2 * 60 * 60 * 1000;

  // ערב שבת/חג: לעולם לא קופץ אחרי כניסת השבת/החג
  if (timing.mode === "erev") {
    if (timing.candle) {
      if (now.getTime() >= timing.candle.getTime()) return;
      maxWindowMs = Math.min(maxWindowMs, timing.candle.getTime() - target.getTime());
    } else if (now.getHours() * 60 + now.getMinutes() >= 17 * 60 + 30) {
      return;
    }
  }

  // אם הגיעה שעת הסיכום היומי (ועד חלון קצר אחריה אם פתחו את האפליקציה קצת אחרי)
  if (diffMs >= 0 && diffMs <= maxWindowMs) {
    try {
      localStorage.setItem(firedKey, "1");
    } catch {}

    // במוצאי שבת: אחרי הסיכום היומי קופץ תכנון השבוע
    if (timing.mode === "motzash" && now.getDay() === 6) {
      const planKey = `bnapp_weekly_planning_fired_${todayKey}`;
      if (localStorage.getItem(planKey) !== "1") {
        try { localStorage.setItem(planKey, "1"); } catch {}
        state.ui.pendingPlanning = true;
      }
    }

    playReminderSound();
    showSystemNotification(
      `📊 סיכום יומי (${timing.time}) – בנימין & נוי`,
      timing.mode === "motzash" && now.getDay() === 6
        ? "בואו לסכם את היום ואז לתכנן את השבוע החדש!"
        : "בואו לראות את הסטטיסטיקה של היום ולטפל במשימות שלא בוצעו!",
      `daily-summary-${todayKey}`
    );
    openDailySummaryModal(todayKey);
    // קובעים מראש את ההתראה הבאה
    setTimeout(scheduleDailySummaryAlarm, 2000);
  }
}

// =========================
// תכנון שבוע במוצאי שבת: קורה מיד אחרי הסיכום היומי של 21:30 (ראה checkDailySummaryDue)
// =========================
async function scheduleMotzeiShabbatGoalsAlarm() {
  // ההתראה הנפרדת בוטלה: תכנון השבוע נפתח אחרי הסיכום היומי של מוצאי שבת
  if (hasNativeAndroidBridge()) {
    try { window.AndroidBridge.cancelAlarm("weekly_goals_motzash"); } catch {}
  }
}

function checkMotzeiShabbatGoalsPrompt() {
  // נשאר ריק בכוונה – תכנון השבוע מופעל מתוך checkDailySummaryDue
}

// =========================
// תכנון שבוע (מוצ"ש): האם עושים שבת בבית? -> משימות הכנה אוטומטיות ליום שישי
// =========================
function getUpcomingFridayDate() {
  const now = new Date();
  const d = new Date(now);
  d.setHours(12, 0, 0, 0);
  const day = now.getDay();
  const diff = day === 5 ? 0 : (5 - day + 7) % 7;
  d.setDate(now.getDate() + diff);
  return d;
}

async function createShabbatAtHomeTasks(fridayDate) {
  const fridayKey = dateKeyFromDate(fridayDate);
  let candle = null;
  try {
    const info = await ensureShabbatForWeek(fridayDate);
    candle = info?.candle || null;
  } catch {}

  // משימה לבנימין: חצי שעה, שעה לפני כניסת שבת (ברירת מחדל 17:30 אם אין זמני שבת)
  let candleMins = candle ? candle.getHours() * 60 + candle.getMinutes() : 17 * 60 + 30;
  const binStart = Math.max(0, candleMins - 60);
  const binEnd = binStart + 30;

  const specs = [
    {
      owner: "nana",
      title: "הכנת אוכל לשבת",
      startTime: "13:30",
      endTime: "15:30",
      duration: 120
    },
    {
      owner: "binyamin",
      title: "הכנות לכניסת שבת",
      startTime: minutesToTime(binStart),
      endTime: minutesToTime(binEnd),
      duration: 30
    }
  ];

  let created = 0;
  for (const spec of specs) {
    const dayObj = state.cache.events?.[fridayKey] || {};
    const exists = Object.values(dayObj).some(
      (e) => e && (e.title || "").trim() === spec.title && e.owner === spec.owner
    );
    if (exists) continue;

    const newRef = push(ref(db, `events/${fridayKey}`));
    const newId = newRef.key || String(Date.now() + created);
    const obj = {
      type: "task",
      owner: spec.owner,
      title: spec.title,
      description: "נוצר אוטומטית בתכנון שבוע (שבת בבית)",
      dateKey: fridayKey,
      startTime: spec.startTime,
      endTime: spec.endTime,
      duration: spec.duration,
      address: "",
      reminderMinutes: 0,
      reminderDate: null,
      reminderTime: null,
      reminderCustomTs: null,
      remindedAt: null,
      remindedAt_binyamin: null,
      remindedAt_nana: null,
      remindedAt_shared: null,
      recurring: "none",
      goalTitle: null,
      urgency: "none",
      _id: newId
    };
    if (!state.cache.events[fridayKey]) state.cache.events[fridayKey] = {};
    state.cache.events[fridayKey][newId] = obj;
    try { await set(newRef, obj); } catch (e) { console.warn("shabbat task save failed", e); }

    const rTs = getEventReminderTimestamp(obj, fridayKey);
    if (rTs && rTs > Date.now() && shouldRemindCurrentUser(obj)) {
      scheduleDirectReminder({ id: newId, dateKey: fridayKey, ev: obj, targetTs: rTs });
    }
    created++;
  }

  renderCalendar();
  renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
  try { updateStats(); } catch {}
  return { created, binStart, usedFallback: !candle };
}

async function openShabbatHomePrompt(onDone) {
  const modal = el("shabbatHomeModal");
  if (!modal) { if (onDone) onDone(); return; }

  const friday = getUpcomingFridayDate();
  const fridayKey = dateKeyFromDate(friday);
  let candle = null;
  try { candle = (await ensureShabbatForWeek(friday))?.candle || null; } catch {}

  const candleTxt = candle ? formatTimeHM(candle) : "לא ידוע (יוגדר 17:30)";
  const binStartTxt = candle
    ? minutesToTime(Math.max(0, candle.getHours() * 60 + candle.getMinutes() - 60))
    : "16:30";
  const preview = el("shabbatHomePreview");
  if (preview) {
    preview.innerHTML =
      `📅 יום שישי ${formatShortDateHe(fridayKey)} • כניסת שבת: <strong>${candleTxt}</strong><br>` +
      `💖 ננה: הכנת אוכל לשבת 13:30–15:30<br>` +
      `💙 בנימין: הכנות לכניסת שבת ${binStartTxt} (חצי שעה)`;
  }

  const finish = () => {
    if (finish._done) return;
    finish._done = true;
    modal.classList.add("hidden");
    if (typeof onDone === "function") onDone();
  };

  el("btnShabbatHomeYes").onclick = async () => {
    el("btnShabbatHomeYes").disabled = true;
    const res = await createShabbatAtHomeTasks(friday);
    el("btnShabbatHomeYes").disabled = false;
    showToast(res.created ? `🕯️ נוספו ${res.created} משימות ליום שישי!` : "המשימות כבר קיימות ביום שישי", 3500);
    finish();
  };
  el("btnShabbatHomeNo").onclick = () => {
    showToast("בסדר, שבת לא בבית 🙂");
    finish();
  };
  qsa("[data-close-shabbat-home]", modal).forEach((b) => (b.onclick = finish));

  try { if (window.BNAPPLaundry) window.BNAPPLaundry.mountEmbedded(el("laundryEmbed")); } catch (e) { console.warn("laundry embed", e); }
  modal.classList.remove("hidden");
}

function openDailySummaryModal(dateKey = dateKeyFromDate(new Date())) {
  const modal = el("dailySummaryModal");
  if (!modal) return;

  // איפוס מונה ההתקדמות בכל פתיחה חדשה של הסיכום היומי
  state.ui._summaryWizardHandled = 0;
  state.ui._summaryIgnoredSession = new Set();

  const closeSummary = () => modal.classList.add("hidden");
  qsa("[data-close-daily-summary], [data-close-summary], .modal-header .icon-btn", modal).forEach((b) => {
    b.onclick = closeSummary;
  });
  const backdrop = modal.querySelector(".modal-backdrop");
  if (backdrop) backdrop.onclick = closeSummary;

  modal.classList.remove("hidden");

  // כשהסיכום היומי נסגר במוצאי שבת – מתחיל תכנון השבוע
  if (!state.ui._summaryObserver && typeof MutationObserver !== "undefined") {
    state.ui._summaryObserver = new MutationObserver(() => {
      if (modal.classList.contains("hidden") && state.ui.pendingPlanning) {
        state.ui.pendingPlanning = false;
        setTimeout(() => startWeeklyPlanningFlow(), 350);
      }
    });
    state.ui._summaryObserver.observe(modal, { attributes: true, attributeFilter: ["class"] });
  }
  try {
    renderDailySummaryModal(dateKey);
  } catch (e) {
    console.warn("renderDailySummaryModal error:", e);
  }
}

function renderDailySummaryModal(dateKey = dateKeyFromDate(new Date())) {
  const body = el("dailySummaryBody");
  const titleEl = el("dailySummaryTitle");
  if (!body) return;

  const user = state.currentUser;
  const userName = user === "binyamin" ? "בנימין" : "נוי";
  if (titleEl) {
    titleEl.textContent = `📊 סיכום יומי – ${userName} (${formatDateHeShort(dateKey)})`;
  }

  const dayDate = dateFromKey(dateKey);
  const stats = computeStatsForDatesList([dayDate], user);

  const dayEventsObj = state.cache.events?.[dateKey] || {};
  const completedToday = [];
  const uncompletedToday = [];
  const reviewQueueToday = [];

  Object.entries(dayEventsObj).forEach(([id, ev]) => {
    if (!ev) return;
    if (shouldHideRecurringParentOnDate(ev, id, dateKey, dayEventsObj)) return;
    if (!isEventRelevantForUser(ev, user)) return;
    if (isDefaultEvent(ev) || isRoutineStatEvent(ev)) return;

    const item = { ...ev, _id: id, dateKey };
    if (ev.completed || ev.completedAt) {
      completedToday.push(item);
    } else {
      uncompletedToday.push(item);
      if (!state.ui._summaryIgnoredSession?.has(`${dateKey}/${id}`)) {
        reviewQueueToday.push(item);
      }
    }
  });

  reviewQueueToday.sort((a, b) => (a.startTime || "99:99").localeCompare(b.startTime || "99:99"));

  // משימות ללא תאריך שבוצעו ביום הזה נספרות ליום שבו בוצעו
  Object.entries(state.cache.events?.["undated"] || {}).forEach(([id, ev]) => {
    if (!ev || !ev.completedAt) return;
    if (!isEventRelevantForUser(ev, user)) return;
    if (dateKeyFromDate(new Date(ev.completedAt)) === dateKey) {
      completedToday.push({ ...ev, _id: ev._id || id, dateKey: "undated" });
    }
  });

  state.ui.summaryDayKey = dateKey;

  const totalActionable = completedToday.length + uncompletedToday.length;
  const scorePct = totalActionable > 0
    ? Math.round((completedToday.length / totalActionable) * 100)
    : 100;

  const customCatsHtml = Object.entries(stats.otherMap || {})
    .map(([cat, mins]) => `<span class="summary-stat-pill custom">${cat === "SELS" ? "🛗" : "✨"} ${cat}: <strong>${formatMinutesReadable(mins)}</strong></span>`)
    .join("");

  // מעבר אחת-אחת על המשימות שלא בוצעו באותו יום
  const handledSoFar = Number(state.ui._summaryWizardHandled || 0);
  const totalWizardSteps = handledSoFar + reviewQueueToday.length;
  const currentStepNum = handledSoFar + 1;
  const currentItem = reviewQueueToday[0] || null;
  const nextDayKey = getNextDayKey(dateKey);

  let stepByStepHtml = "";
  if (currentItem) {
    const icon = (typeof getSmartFunnyEventIcon === "function" && getSmartFunnyEventIcon(currentItem)) || (currentItem.type === "task" ? "📝" : "📅");
    const timeLabel = currentItem.startTime
      ? `🕒 ${currentItem.startTime}${currentItem.endTime ? "–" + currentItem.endTime : ""}`
      : "ללא שעה מוגדרת";
    const ownerLabel = currentItem.owner === "shared" ? "משותף 👥" : userName;
    const progressPct = totalWizardSteps > 0 ? Math.round(((currentStepNum - 1) / totalWizardSteps) * 100) : 0;
    const safeId = escHtml(currentItem._id);
    const safeDk = escHtml(dateKey);

    stepByStepHtml = `
      <div class="summary-step-card">
        <div class="summary-step-top">
          <span class="summary-step-badge">משימה ${currentStepNum} מתוך ${totalWizardSteps}</span>
          <span class="summary-step-rem">נותרו ${reviewQueueToday.length} לבחירה</span>
        </div>
        <div class="summary-step-progress-track">
          <div class="summary-step-progress-fill" style="width:${progressPct}%;"></div>
        </div>
        <div class="summary-step-item-box">
          <div class="summary-step-item-title">${icon} ${escHtml(currentItem.title || "(ללא כותרת)")}</div>
          <div class="summary-step-item-meta">${timeLabel} • ${ownerLabel}</div>
        </div>
        <div class="summary-step-question">מה תרצה לעשות עם המשימה הזו?</div>
        <div class="summary-step-actions-grid">
          <button type="button" class="summary-choice-btn choice-done" onclick="window.handleDailySummaryStepAction('${safeDk}','${safeId}','done')">
            ✔ בוצע
          </button>
          <button type="button" class="summary-choice-btn choice-tomorrow" onclick="window.handleDailySummaryStepAction('${safeDk}','${safeId}','tomorrow')">
            ⏭️ להעביר למחר
          </button>
          <button type="button" class="summary-choice-btn choice-other-date" onclick="window.toggleDailySummaryStepDatePicker()">
            📅 לתאריך אחר
          </button>
          <button type="button" class="summary-choice-btn choice-ignore" onclick="window.handleDailySummaryStepAction('${safeDk}','${safeId}','ignore')">
            🙈 להתעלם
          </button>
        </div>
        <div id="summaryStepDatePickerRow" class="summary-step-date-row hidden">
          <input type="date" id="summaryStepCustomDate" value="${escHtml(nextDayKey)}" class="summary-step-date-input" />
          <button type="button" class="primary-pill small" onclick="window.handleDailySummaryStepAction('${safeDk}','${safeId}','customDate')">אישור העברה</button>
        </div>
      </div>
    `;
  } else {
    stepByStepHtml = `<div class="goal-mini-empty">🎉 מדהים! עברת על כל המשימות שלא בוצעו להיום!</div>`;
  }

  const completedHtml = completedToday.length
    ? completedToday.map((it) => `
        <div class="goal-mini-item done">
          <span>✔ <strong>${escHtml(it.title)}</strong> ${it.startTime ? `<small>(${escHtml(it.startTime)})</small>` : ""}</span>
        </div>
      `).join("")
    : `<div class="goal-mini-empty">עדיין לא סומנו משימות שבוצעו היום</div>`;

  let finCardHtml = "";
  try { finCardHtml = window.BNAPPFinance?.dailyCardHtml?.(dateKey) || ""; } catch (e) { console.warn("finance daily card error", e); }

  body.innerHTML = `
    <div class="daily-summary-score-card">
      <div>
        <div class="daily-summary-score-title">מד עמידה במשימות היום</div>
        <div class="daily-summary-score-sub">בוצעו ${completedToday.length} מתוך ${totalActionable} משימות ואירועים</div>
      </div>
      <div class="daily-summary-score-badge">${scorePct}%</div>
    </div>

    ${finCardHtml}

    <div class="daily-summary-section">
      <div class="daily-summary-sec-title">⏳ משימות שלא נעשו היום – מעבר אחת-אחת (${reviewQueueToday.length}):</div>
      ${stepByStepHtml}
    </div>

    <div class="daily-summary-24h-box">
      <div class="daily-summary-sec-title">🕒 פילוח 24 שעות היממה (${userName}):</div>
      <div class="summary-stat-pills">
        <span class="summary-stat-pill">💼 עבודה: <strong>${formatMinutesReadable(stats.workMinutes)}</strong></span>
        <span class="summary-stat-pill">🟢 זמן פנוי: <strong>${formatMinutesReadable(stats.freeMinutes)}</strong></span>
        <span class="summary-stat-pill">🍽️ אוכל ומקלחות: <strong>${formatMinutesReadable(stats.foodShowerMinutes)}</strong></span>
        <span class="summary-stat-pill">🚗 נסיעות: <strong>${formatMinutesReadable(stats.travelMinutes || 0)}</strong></span>
        <span class="summary-stat-pill">🪥 התארגנות: <strong>${formatMinutesReadable(stats.prepMinutes || 0)}</strong></span>
        <span class="summary-stat-pill">😴 שינה: <strong>${formatMinutesReadable(stats.sleepMinutes)}</strong></span>
        ${customCatsHtml}
      </div>
    </div>

    <div class="daily-summary-section">
      <div class="daily-summary-sec-title">✅ מה בוצע היום (${completedToday.length}):</div>
      <div class="daily-summary-list">${completedHtml}</div>
    </div>
  `;
}

function isSummaryIgnoredLocal(dateKey, id) {
  try {
    const m = JSON.parse(localStorage.getItem("bnapp_summary_ignored") || "{}");
    return !!m[`${dateKey}/${id}`];
  } catch { return false; }
}

function markSummaryIgnoredLocal(dateKey, id) {
  try {
    const m = JSON.parse(localStorage.getItem("bnapp_summary_ignored") || "{}");
    m[`${dateKey}/${id}`] = Date.now();
    const keys = Object.keys(m);
    if (keys.length > 500) keys.sort((a, b) => m[a] - m[b]).slice(0, keys.length - 500).forEach((k) => delete m[k]);
    localStorage.setItem("bnapp_summary_ignored", JSON.stringify(m));
  } catch {}
}

function toggleDailySummaryStepDatePicker() {
  const row = el("summaryStepDatePickerRow");
  if (!row) return;
  row.classList.toggle("hidden");
  if (!row.classList.contains("hidden")) {
    el("summaryStepCustomDate")?.focus();
  }
}

async function handleDailySummaryStepAction(dateKey, id, action) {
  const ev = state.cache.events?.[dateKey]?.[id];
  if (!ev) {
    renderDailySummaryModal(dateKey);
    return;
  }

  if (action === "done") {
    state.ui._summaryWizardHandled = Number(state.ui._summaryWizardHandled || 0) + 1;
    await completeDailySummaryItem(dateKey, id);
    return;
  }

  if (action === "tomorrow") {
    state.ui._summaryWizardHandled = Number(state.ui._summaryWizardHandled || 0) + 1;
    await moveDailySummaryItemToTomorrow(dateKey, id);
    showToast("⏭️ הועבר למחר!");
    return;
  }

  if (action === "customDate") {
    const targetDate = el("summaryStepCustomDate")?.value;
    if (!targetDate) {
      showToast("נא לבחור תאריך להעברה");
      return;
    }
    state.ui._summaryWizardHandled = Number(state.ui._summaryWizardHandled || 0) + 1;
    await moveItemsToDate([{ ...ev, _id: id, dateKey }], targetDate);
    showToast(`📅 הועבר ל-${formatShortDateHe(targetDate)}`);
    renderDailySummaryModal(dateKey);
    try { updateStats(); } catch {}
    return;
  }

  if (action === "ignore") {
    state.ui._summaryWizardHandled = Number(state.ui._summaryWizardHandled || 0) + 1;
    if (!state.ui._summaryIgnoredSession) state.ui._summaryIgnoredSession = new Set(); state.ui._summaryIgnoredSession.add(`${dateKey}/${id}`); /* התעלמות זמנית לסשן בלבד */
    try {
      /* אין שמירה בענן – התעלמות זמנית בלבד */
    } catch {}
    showToast("🙈 התעלמנו ועברנו למשימה הבאה");
    renderDailySummaryModal(dateKey);
    try { updateStats(); } catch {}
  }
}

async function completeDailySummaryItem(dateKey, id) {
  const ev = state.cache.events?.[dateKey]?.[id];
  if (!ev) return;
  const nowTs = Date.now();
  ev.completed = true;
  ev.completedAt = nowTs;
  await update(ref(db, `events/${dateKey}/${id}`), { completed: true, completedAt: nowTs });
  showToast("✔ סומן כבוצע!");
  renderDailySummaryModal(dateKey);
  renderCalendar();
  renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated");
  try { updateStats(); } catch {}
}

async function moveDailySummaryItemToTomorrow(dateKey, id) {
  const nextKey = getNextDayKey(dateKey);
  await moveItemsToDate([{ dateKey, id }], nextKey);
  renderDailySummaryModal(dateKey);
  try { updateStats(); } catch {}
}

async function rolloverAllTodayToTomorrow(dateKey) {
  const items = getUncompletedItemsOfDay(dateKey);
  if (!items.length) return;
  const nextKey = getNextDayKey(dateKey);
  await moveItemsToDate(items, nextKey);
  renderDailySummaryModal(dateKey);
  try { updateStats(); } catch {}
}

   
   
// =========================
// Delete confirmation modal
// =========================
function openDeleteConfirm({ text, onConfirm }) {
  const modal = el("deleteConfirmModal");
  if (!modal) return;

  el("confirmText").textContent = text;
  modal.classList.remove("hidden");

  el("confirmCancel").onclick = () => {
    modal.classList.add("hidden");
  };

  el("confirmOk").onclick = () => {
    modal.classList.add("hidden");
    onConfirm(); // 👈 רק כאן מתבצעת פעולה
  };

  modal.querySelector(".modal-backdrop").onclick = () => {
    modal.classList.add("hidden");
  };
}


// =========================
// Render goals (per user)
// =========================
function renderGoals() {
  const box = el("goalsList");
  if (!box) return;

  box.innerHTML = "";

  const owner = state.currentUser;
  const goals = state.goals?.[owner] || {};

  Object.entries(goals).forEach(([id, g]) => {
    const div = document.createElement("div");
    div.className = "task-item";

    div.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div>
          <div class="task-title">${g.title}</div>
          <div class="task-meta">${g.weeklyHours} ש׳ / שבוע</div>
        </div>
        <div style="display:flex; gap:6px;">
          <button class="ghost-pill small edit-goal">✏️</button>
          <button class="ghost-pill small delete-goal">🗑</button>
        </div>
      </div>
    `;

    // ✏️ עריכת שעות
div.querySelector(".edit-goal").onclick = () => {
  editingGoalId = id;

  el("goalTitle").value = g.title;
  el("goalHours").value = g.weeklyHours;
  el("goalOwner").value = owner;

  el("btnAddGoal").textContent = "שמור שינויים";
  const detailsEl = el("goalsManageDetails");
  if (detailsEl) detailsEl.open = true;
  el("goalsModal").classList.remove("hidden");
};

    // 🗑 מחיקה
    div.querySelector(".delete-goal").onclick = () => {
      openDeleteConfirm({
        text: `למחוק את המטרה "${g.title}"?`,
        onConfirm: () => {
          delete state.goals[owner][id];
          update(ref(db, "goals"), state.goals);
          renderGoals();
          renderGoalsProgress();
          updateStats();
        }
      });
    };

    box.appendChild(div);
  });
}
// =========================
// Stats date range helpers (auto vs manual)
// =========================
function statsMarkManualDates() {
  localStorage.setItem("bnapp_stats_manualDates", "1");

  const from = el("completedFromDate")?.value || "";
  const to = el("completedToDate")?.value || "";
  localStorage.setItem("bnapp_stats_from", from);
  localStorage.setItem("bnapp_stats_to", to);
}

function statsApplyPresetDates(range, force = false) {
  if (!force && localStorage.getItem("bnapp_stats_manualDates") === "1") return;

  const fromInput = el("completedFromDate");
  const toInput = el("completedToDate");
  if (!fromInput || !toInput) return;

  const now = new Date();
  now.setHours(12, 0, 0, 0);

  let fromDate = new Date(now);
  let toDate = new Date(now);

  if (range === "day") {
    fromDate = new Date(now);
    toDate = new Date(now);
  } else if (range === "week") {
    toDate = new Date(now);
    fromDate = new Date(now);
    fromDate.setDate(fromDate.getDate() - 6);
  } else if (range === "2weeks") {
    toDate = new Date(now);
    fromDate = new Date(now);
    fromDate.setDate(fromDate.getDate() - 13);
  } else if (range === "month") {
    const y = now.getFullYear();
    const m = now.getMonth();
    fromDate = new Date(y, m, 1, 12, 0, 0, 0);
    toDate = new Date(y, m + 1, 0, 12, 0, 0, 0);
  } else if (range === "year") {
    const y = now.getFullYear();
    fromDate = new Date(y, 0, 1, 12, 0, 0, 0);
    toDate = new Date(y, 11, 31, 12, 0, 0, 0);
  } else if (range === "yesterday") {
    fromDate = new Date(now);
    fromDate.setDate(now.getDate() - 1);
    toDate = new Date(fromDate);
  } else if (range === "lastweek") {
    // שבוע קודם מלא: ראשון עד שבת
    const thisSunday = new Date(now);
    thisSunday.setDate(now.getDate() - now.getDay());
    fromDate = new Date(thisSunday);
    fromDate.setDate(thisSunday.getDate() - 7);
    toDate = new Date(thisSunday);
    toDate.setDate(thisSunday.getDate() - 1);
  } else if (range === "lastmonth") {
    const y = now.getFullYear();
    const m = now.getMonth();
    fromDate = new Date(y, m - 1, 1, 12, 0, 0, 0);
    toDate = new Date(y, m, 0, 12, 0, 0, 0);
  }

  fromInput.value = dateKeyFromDate(fromDate);
  toInput.value = dateKeyFromDate(toDate);

  localStorage.setItem("bnapp_stats_from", fromInput.value);
  localStorage.setItem("bnapp_stats_to", toInput.value);
}

// =========================
// App init
// =========================
function initApp() {

// 🔥 טעינת משתמש שמור
const savedUser = localStorage.getItem("bnapp_currentUser");
if (savedUser) {
  state.currentUser = savedUser;
}
  
  loadVoices();
  initTheme();
  initBottomNav();
  initTasksFilters();
  initShopping();
  initFirebaseListeners();

  el("btnOpenGoals").onclick = openGoalsModal;
  el("btnAddGoal").onclick = () => {
    const title = el("goalTitle").value.trim();
    const hours = Number(el("goalHours").value);
    const owner = el("goalOwner").value;

    if (!title || isNaN(hours) || hours <= 0 || !owner) return;

    if (!state.goals[owner]) {
      state.goals[owner] = {};
    }

    if (editingGoalId) {
      state.goals[owner][editingGoalId] = {
        ...state.goals[owner][editingGoalId],
        title,
        weeklyHours: hours
      };
    } else {
      const id = Date.now();
      state.goals[owner][id] = {
        title,
        weeklyHours: hours
      };
    }

    update(ref(db, "goals"), state.goals);

    editingGoalId = null;
    el("goalTitle").value = "";
    el("goalHours").value = "";
    el("btnAddGoal").textContent = "הוסף מטרה";

    renderGoals();
    renderGoalsProgress();
    showToast("🎯 המטרה נשמרה בהצלחה!");
    try { updateStats(); } catch (e) { console.warn("updateStats error:", e); }
  };

  // =========================
  // Stats range selector & custom dates
  // =========================
  const rangeButtons = document.querySelectorAll("#statsRangeSelector .segmented-btn, #statsPastSelector .segmented-btn");
  const fromInput = el("completedFromDate");
  const toInput = el("completedToDate");
  const customDatesCard = el("statsCustomDatesCard");
  const btnToggleDates = el("btnToggleCustomDates");

  // Initialize default range to "day" (24h = 100%)
  localStorage.removeItem("bnapp_stats_manualDates");
  statsApplyPresetDates(state.statsRange || "day", true);

  rangeButtons.forEach((btn) => {
    btn.onclick = () => {
      rangeButtons.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");

      state.statsRange = btn.dataset.range;
      localStorage.removeItem("bnapp_stats_manualDates");
      statsApplyPresetDates(state.statsRange, true);
      updateStats();
    };
  });

  if (btnToggleDates && customDatesCard) {
    btnToggleDates.onclick = () => {
      customDatesCard.classList.toggle("hidden");
    };
  }

  if (el("btnCloseCustomDates") && customDatesCard) {
    el("btnCloseCustomDates").onclick = () => {
      customDatesCard.classList.add("hidden");
    };
  }

  if (el("btnStatsToday") && fromInput && toInput) {
    el("btnStatsToday").onclick = () => {
      const todayStr = dateKeyFromDate(new Date());
      fromInput.value = todayStr;
      toInput.value = todayStr;
      state.statsRange = "day";
      rangeButtons.forEach((b) => b.classList.toggle("active", b.dataset.range === "day"));
      statsMarkManualDates();
      updateStats();
    };
  }

  if (el("btnStatsYesterday") && fromInput && toInput) {
    el("btnStatsYesterday").onclick = () => {
      const y = new Date();
      y.setDate(y.getDate() - 1);
      const yStr = dateKeyFromDate(y);
      fromInput.value = yStr;
      toInput.value = yStr;
      state.statsRange = "day";
      rangeButtons.forEach((b) => b.classList.toggle("active", b.dataset.range === "day"));
      statsMarkManualDates();
      updateStats();
    };
  }

  if (fromInput) {
    fromInput.onchange = () => {
      if (toInput && toInput.value && fromInput.value > toInput.value) {
        toInput.value = fromInput.value;
      }
      statsMarkManualDates();
      updateStats();
    };
  }

  if (toInput) {
    toInput.onchange = () => {
      if (fromInput && fromInput.value && toInput.value < fromInput.value) {
        fromInput.value = toInput.value;
      }
      statsMarkManualDates();
      updateStats();
    };
  }

  
  initGihari();


  // user select -> state.currentUser
const userSel = el("userSelect");
if (userSel) {
  // טעינה ראשונית מה־state
  userSel.value = state.currentUser;

  userSel.onchange = () => {
    state.currentUser = userSel.value || "binyamin";
    if (state.ui) {
      state.ui.statsOwnerFilter = state.currentUser;
    }

    // 🔥 שמירה קבועה
    localStorage.setItem("bnapp_currentUser", state.currentUser);

    syncRemindersForCurrentUser();
    renderCalendar();
    if (!el("dayModal")?.classList.contains("hidden") && state.ui.openDayKey) {
      renderDayEvents(state.ui.openDayKey);
    }
    renderTasks(
      qs("#tasksSection .segmented-btn.active")?.dataset.filter || "undated"
    );
    updateStats();
    try { window.BNAPPFinance?.onUserChange(); } catch {}
  };
}
  el("btnPrevMonth").onclick = () => { state.currentDate.setMonth(state.currentDate.getMonth() - 1); renderCalendar(); };
  el("btnNextMonth").onclick = () => { state.currentDate.setMonth(state.currentDate.getMonth() + 1); renderCalendar(); };
  el("btnToday").onclick = () => { state.currentDate = new Date(); renderCalendar(); };
  el("btnFabAdd").onclick = () => openEditModal({});
  el("btnAddTask").onclick = () => openEditModal({});

  el("btnCity").onclick = () => switchScreen("settingsSection");
  el("btnSaveCity").onclick = saveCitySettings;
  if (el("btnUseGps")) {
    el("btnUseGps").onclick = useGpsLocation;
  }
  if (el("settingsSummaryTime")) {
    el("settingsSummaryTime").value = getDailySummaryTime();
  }
  if (el("btnSaveSummaryTime")) {
    el("btnSaveSummaryTime").onclick = saveDailySummaryTime;
  }
  if (el("btnShowSummaryNow")) {
    el("btnShowSummaryNow").onclick = () => openDailySummaryModal();
  }
  if (el("btnHeaderDailySummary")) {
    el("btnHeaderDailySummary").onclick = () => {
      try { openDailySummaryModal(dateKeyFromDate(new Date())); } catch (e) { console.warn("open summary error", e); }
    };
  }
  if (el("btnOpenDailySummaryFromStats")) {
    el("btnOpenDailySummaryFromStats").onclick = () => {
      const targetDay = el("completedToDate")?.value || dateKeyFromDate(new Date());
      openDailySummaryModal(targetDay);
    };
  }

  // הגדרת זמן ברירת מחדל לנודניק בהגדרות היומן
  syncSnoozeUI();
  if (el("btnSaveSnoozeMinutes")) {
    el("btnSaveSnoozeMinutes").onclick = () => saveSnoozeMinutes();
  }
  qsa("#snoozePresetChips [data-snooze-preset]").forEach((btn) => {
    btn.onclick = () => {
      const mins = Number(btn.dataset.snoozePreset);
      if (mins > 0) saveSnoozeMinutes(mins);
    };
  });

  // ווידג'ט יוקרתי למסך הבית ובראש היומן (תצוגה חיה + כפתור + להוספה מהירה + עדכון אוטומטי)
  if (el("btnWidgetQuickAdd")) {
    el("btnWidgetQuickAdd").onclick = (e) => {
      e.stopPropagation();
      openQuickAddFromWidget();
    };
  }
  if (el("btnCalWidgetQuickAdd")) {
    el("btnCalWidgetQuickAdd").onclick = (e) => {
      e.stopPropagation();
      openQuickAddFromWidget();
    };
  }
  if (el("btnToggleTopCalWidget")) {
    el("btnToggleTopCalWidget").onclick = () => {
      const nextState = !isTopCalWidgetEnabled();
      setTopCalWidgetEnabled(nextState);
      showToast(nextState ? "✨ הווידג'ט היוקרתי מופיע כעת בראש היומן!" : "הווידג'ט בראש היומן הוסתר");
    };
  }
  if (el("btnRefreshWidgetPreview")) {
    el("btnRefreshWidgetPreview").onclick = () => {
      syncWidgetDataAndPreview(true);
      showToast("🌤️ נתוני הווידג'ט רועננו!");
    };
  }
  if (el("btnInstallHomeWidget")) {
    el("btnInstallHomeWidget").onclick = handleInstallHomeWidget;
  }
  if (el("btnLiveAutoUpdate")) {
    el("btnLiveAutoUpdate").onclick = forceLiveAutoUpdateNow;
  }
  if (el("btnSettingsForceUpdate")) {
    el("btnSettingsForceUpdate").onclick = forceLiveAutoUpdateNow;
  }
  syncTopCalWidgetVisibility();
  syncWidgetDataAndPreview(true);
  setInterval(() => syncWidgetDataAndPreview(false), 60000);

  // בדיקה האם נפתח מכפתור ה-"+" של הווידג'ט במסך הבית (?action=add_task)
  try {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get("action") === "add_task") {
      setTimeout(() => {
        openQuickAddFromWidget();
        try {
          urlParams.delete("action");
          const cleanSearch = urlParams.toString();
          const cleanUrl = window.location.pathname + (cleanSearch ? `?${cleanSearch}` : "");
          window.history.replaceState({}, "", cleanUrl);
        } catch {}
      }, 350);
    }
  } catch {}

  scheduleDailySummaryAlarm();
  scheduleMotzeiShabbatGoalsAlarm();

  // קול ג'יחרי + צלצול התראה + סוג צליל מערכת (בחירה בהגדרות) + תכנון שבוע ידני
  renderGihariVoiceSelector();
  renderGihariChimeSelector();
  initAlertSoundTypeSelector();
  pushGihariVoiceToNative();
  if (el("btnStartWeeklyPlanning")) {
    el("btnStartWeeklyPlanning").onclick = () => startWeeklyPlanningFlow();
  }

  // טעינת כל החגים וזמני כניסת/יציאת שבת וחג לשנה הנוכחית והבאה (ואז חישוב מחדש של הסיכום היומי)
  (async () => {
    const y = new Date().getFullYear();
    const a = await ensureHolidayYearData(y);
    const b = await ensureHolidayYearData(y + 1);
    if (a || b) {
      state.cache.holidaysLoadedYear = null;
      try { renderCalendar(); } catch {}
      try { scheduleDailySummaryAlarm(); } catch {}
    }
  })();
  // מאזין גלובלי לסגירת כל מודאל בלחיצה על כפתור ה-X או על הרקע הכהה
  document.addEventListener("click", (e) => {
    const closeTrigger = e.target.closest(
      ".modal-backdrop, .modal-header .icon-btn, [data-close-modal], [data-close-day], [data-close-edit], [data-close-postpone], [data-close-picker], [data-close-conflict], [data-close-goals], [data-close-summary], [data-close-daily-summary], [data-close-reminder], [data-close-special], [data-close-cat-breakdown], [data-close-rollover]"
    );
    if (closeTrigger) {
      const parentModal = closeTrigger.closest(".modal");
      if (parentModal) {
        if (parentModal.id === "reminderAlertModal") {
          stopAlarmLoop();
        }
        parentModal.classList.add("hidden");
      }
    }
  });

  el("btnThemeToggle").onclick = toggleTheme;
  el("btnRequestNotifications").onclick = async () => {
    setAppSoundMode("ring");
    await requestNotifications();
  };
  if (el("btnTestNotificationNow")) {
    el("btnTestNotificationNow").onclick = testNotificationNow;
  }
  if (el("btnDisableNotifications")) {
    el("btnDisableNotifications").onclick = () => {
      setAppSoundMode("silent");
      showToast("🔕 התראות הושתקו (מצב שקט)");
    };
  }
  qsa("#soundModeSelector [data-sound-mode]").forEach((btn) => {
    btn.onclick = () => {
      const mode = btn.dataset.soundMode;
      setAppSoundMode(mode);
      if (mode === "ring") {
        playConfirmTick();
        showToast("🔊 מצב צלצול: 8 שניות צלצול רגוע ואז ג'יחרי מדבר");
      } else if (mode === "vibrate") {
        try { if (navigator.vibrate) navigator.vibrate([220, 120, 220]); } catch {}
        showToast("📳 מצב רטט: התראות ברטט בלבד ללא קול");
      } else {
        showToast("🔕 מצב שקט: ללא התראות קוליות וללא רטט");
      }
    };
  });
  syncSoundModeButtons();
  if (hasNativeAndroidBridge() || window.location.search.includes("native=1")) {
    const promo = el("apkInstallPromo");
    if (promo) promo.style.display = "none";
  }
  el("btnOpenWaze").onclick = openWazeFromForm;

  el("editForm").addEventListener("submit", handleEditFormSubmit);

  renderCalendar();
  renderTasks();
  renderShoppingList();
  try { updateStats(); } catch (e) { console.warn("updateStats error:", e); }

  loadDirectRemindersFromStorage();
  setInterval(tickDirectReminders, 1000);
  setTimeout(tickDirectReminders, 500);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) tickDirectReminders();
  });
  window.addEventListener("focus", tickDirectReminders);
  window.addEventListener("pageshow", tickDirectReminders);

  // ===== expose functions for inline HTML handlers =====
  window.toggleCompletedSection = toggleCompletedSection;
  window.toggleTaskDone = toggleTaskDone;
  window.openSpecialEventsModal = openSpecialEventsModal;
  window.openStatCategoryBreakdown = openStatCategoryBreakdown;
  window.rolloverPastUncompletedToToday = rolloverPastUncompletedToToday;
  window.moveItemToNextDay = moveItemToNextDay;
  window.postponeItemById = postponeItemById;
  window.quickAddPresetGoal = quickAddPresetGoal;
  window.completeGoalItemInline = completeGoalItemInline;
  window.moveGoalItemInline = moveGoalItemInline;
  window.rolloverAllGoalUncompleted = rolloverAllGoalUncompleted;
  window.quickScheduleGoal = quickScheduleGoal;
  window.openDailySummaryModal = openDailySummaryModal;
  window.completeDailySummaryItem = completeDailySummaryItem;
  window.moveDailySummaryItemToTomorrow = moveDailySummaryItemToTomorrow;
  window.rolloverAllTodayToTomorrow = rolloverAllTodayToTomorrow;
  window.handleDailySummaryStepAction = handleDailySummaryStepAction;
  window.toggleDailySummaryStepDatePicker = toggleDailySummaryStepDatePicker;
  window.openQuickAddFromWidget = openQuickAddFromWidget;
  window.openShabbatHomePrompt = openShabbatHomePrompt;
}

// ===================================================
// ווידג'ט יוקרתי למסך הבית (יום, מזג אוויר, מיקום, משימה קרובה וכפתור +)
// ===================================================
let _widgetWeatherCache = {
  ts: 0,
  cityKey: "",
  temp: "22°",
  emoji: "☀️",
  label: "נעים ובהיר"
};

function openQuickAddFromWidget() {
  const todayKey = dateKeyFromDate(new Date());
  openEditModal({
    dateKey: todayKey,
    type: "task",
    owner: state.currentUser || "binyamin"
  });
}

function isTopCalWidgetEnabled() {
  try {
    return localStorage.getItem("bnapp_show_top_cal_widget") !== "0";
  } catch {
    return true;
  }
}

function setTopCalWidgetEnabled(enabled) {
  try {
    localStorage.setItem("bnapp_show_top_cal_widget", enabled ? "1" : "0");
  } catch {}
  syncTopCalWidgetVisibility();
}

function syncTopCalWidgetVisibility() {
  const enabled = isTopCalWidgetEnabled();
  const topWidget = el("topCalendarLuxuryWidget");
  if (topWidget) {
    topWidget.classList.toggle("hidden", !enabled);
  }
  const toggleBtn = el("btnToggleTopCalWidget");
  if (toggleBtn) {
    toggleBtn.textContent = enabled
      ? "✨ ווידג'ט יוקרתי בראש היומן: פעיל ✅ (לחץ להסתרה)"
      : "✨ הפעל ווידג'ט יוקרתי בראש היומן";
    toggleBtn.className = enabled ? "primary-pill full-width" : "ghost-pill full-width";
  }
}

async function forceLiveAutoUpdateNow() {
  showToast("⚡ מסנכרן ומעדכן את כל השינויים אוטומטית...", 2500);
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const r of regs) {
        try { await r.update(); } catch {}
      }
    }
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {}
  setTimeout(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("v", String(Date.now()));
    window.location.replace(url.toString());
  }, 500);
}

function handleInstallHomeWidget() {
  setTopCalWidgetEnabled(true);
  syncWidgetDataAndPreview(false);
  if (hasNativeAndroidBridge() && typeof window.AndroidBridge.requestPinWidget === "function") {
    try {
      const pinned = window.AndroidBridge.requestPinWidget();
      if (pinned) {
        showToast("📲 אשר את חלונית ההוספה כדי להצמיד את הווידג'ט למסך הבית!");
        return;
      }
    } catch (e) {
      console.warn("requestPinWidget error:", e);
    }
  }
  const helpBox = el("widgetInstallHelpBox");
  if (helpBox) {
    helpBox.classList.remove("hidden");
    helpBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  showToast("✨ הווידג'ט היוקרתי הופעל בראש היומן! (למסך הבית בטלפון – ראה הנחיות למטה)", 4000);
}

function findClosestUpcomingEventForWidget() {
  const now = new Date();
  const todayKey = dateKeyFromDate(now);
  const tomorrowDate = new Date(now);
  tomorrowDate.setDate(now.getDate() + 1);
  const tomorrowKey = dateKeyFromDate(tomorrowDate);
  const nowMins = now.getHours() * 60 + now.getMinutes();

  const collectForDay = (dk, isToday) => {
    const dayObj = state.cache.events?.[dk] || {};
    const list = [];
    Object.entries(dayObj).forEach(([id, ev]) => {
      if (!ev || isDefaultEvent(ev) || isRoutineStatEvent(ev)) return;
      if (ev.completed || ev.completedAt) return;
      if (shouldHideRecurringParentOnDate(ev, id, dk, dayObj)) return;
      if (!isEventRelevantForUser(ev, state.currentUser)) return;

      let startMins = 23 * 60 + 59;
      if (ev.startTime) {
        const parsed = timeToMinutes(ev.startTime);
        if (Number.isFinite(parsed)) startMins = parsed;
      }
      if (isToday && ev.startTime && startMins + 30 < nowMins) {
        return;
      }
      list.push({
        ...ev,
        _id: id,
        dateKey: dk,
        _sortMins: startMins,
        _isToday: isToday
      });
    });
    list.sort((a, b) => a._sortMins - b._sortMins);
    return list;
  };

  const todayItems = collectForDay(todayKey, true);
  if (todayItems.length > 0) return todayItems[0];

  const tomorrowItems = collectForDay(tomorrowKey, false);
  if (tomorrowItems.length > 0) return tomorrowItems[0];

  // בדיקת משימות ללא תאריך אם אין משימות להיום או למחר
  const undatedObj = state.cache.events?.["undated"] || {};
  for (const [id, ev] of Object.entries(undatedObj)) {
    if (!ev || ev.completed || ev.completedAt) continue;
    if (!isEventRelevantForUser(ev, state.currentUser)) continue;
    return { ...ev, _id: id, dateKey: "undated", _isUndated: true };
  }

  return null;
}

async function fetchWidgetWeatherIfNeeded(forceRefresh = false) {
  try {
    await ensureCityCoords();
  } catch {
    return _widgetWeatherCache;
  }
  const lat = state.settings.cityLat || 31.7683;
  const lon = state.settings.cityLon || 35.2137;
  const cityKey = `${lat},${lon}`;
  const now = Date.now();

  if (!forceRefresh && _widgetWeatherCache.cityKey === cityKey && now - _widgetWeatherCache.ts < 15 * 60 * 1000) {
    return _widgetWeatherCache;
  }

  const todayStr = dateKeyFromDate(new Date());
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}` +
    `&longitude=${lon}` +
    `&hourly=temperature_2m,weather_code` +
    `&timezone=${encodeURIComponent(state.settings.cityTz || "auto")}` +
    `&start_date=${todayStr}&end_date=${todayStr}`;

  try {
    const resp = await fetch(url);
    const data = await resp.json();
    if (data && data.hourly && Array.isArray(data.hourly.temperature_2m) && data.hourly.temperature_2m.length) {
      const curHour = String(new Date().getHours()).padStart(2, "0") + ":00";
      const idx = data.hourly.time.findIndex((t) => t.endsWith(curHour));
      const i = idx >= 0 ? idx : Math.min(12, data.hourly.temperature_2m.length - 1);
      const tempNum = Math.round(data.hourly.temperature_2m[i]);
      const code = data.hourly.weather_code[i];
      const mapped = mapOpenMeteoWeather(code);
      _widgetWeatherCache = {
        ts: now,
        cityKey,
        temp: `${tempNum}°`,
        emoji: mapped.emoji || "☀️",
        label: mapped.label || "נעים"
      };
    }
  } catch {}
  return _widgetWeatherCache;
}

async function syncWidgetDataAndPreview(forceWeather = false) {
  const now = new Date();
  const hebDays = ["יום ראשון", "יום שני", "יום שלישי", "יום רביעי", "יום חמישי", "יום שישי", "שבת"];
  const dayName = hebDays[now.getDay()] || "היום";
  const gregDateStr = now.toLocaleDateString("he-IL", { day: "numeric", month: "long" });
  let hebDateStr = "";
  try {
    hebDateStr = formatHebrewDate(now) || "";
  } catch {}
  const dateLine = hebDateStr ? `${gregDateStr} • ${hebDateStr}` : gregDateStr;
  const city = state.settings.city || localStorage.getItem("bnapp_city") || "ירושלים";
  const locText = `📍 ${city}`;

  const nextEv = findClosestUpcomingEventForWidget();
  let nextIcon = "✨";
  let nextTitle = "אין משימות או אירועים קרובים";
  let nextTime = "הכל פנוי! לחץ על + להוספה";

  if (nextEv) {
    nextIcon = getSmartFunnyEventIcon(nextEv) || (nextEv.type === "task" ? "📝" : "📅");
    nextTitle = nextEv.title || "משימה קרובה";
    const dayPrefix = nextEv._isToday ? "היום" : (nextEv._isUndated ? "ללא תאריך" : "מחר");
    const timePart = nextEv.startTime
      ? `🕒 ${nextEv.startTime}${nextEv.endTime ? "–" + nextEv.endTime : ""}`
      : (nextEv.type === "task" ? "משימה פתוחה" : "כל היום");
    nextTime = `${dayPrefix} • ${timePart}`;
  }

  // עדכון מיידי של הווידג'ט בהגדרות ובראש היומן
  const bindWidgetSet = (prefix) => {
    if (el(`${prefix}Day`)) el(`${prefix}Day`).textContent = dayName;
    if (el(`${prefix}Date`)) el(`${prefix}Date`).textContent = dateLine;
    if (el(`${prefix}Location`)) el(`${prefix}Location`).textContent = locText;
    if (el(`${prefix}WeatherEmoji`)) el(`${prefix}WeatherEmoji`).textContent = _widgetWeatherCache.emoji;
    if (el(`${prefix}Temp`)) el(`${prefix}Temp`).textContent = _widgetWeatherCache.temp;
    if (el(`${prefix}WeatherDesc`)) el(`${prefix}WeatherDesc`).textContent = _widgetWeatherCache.label;
    if (el(`${prefix}NextIcon`)) el(`${prefix}NextIcon`).textContent = nextIcon;
    if (el(`${prefix}NextTitle`)) el(`${prefix}NextTitle`).textContent = nextTitle;
    if (el(`${prefix}NextTime`)) el(`${prefix}NextTime`).textContent = nextTime;

    const nextBox = el(`${prefix}NextBox`);
    if (nextBox) {
      nextBox.onclick = () => {
        if (nextEv && nextEv._id && nextEv.dateKey) {
          openEditModal({ id: nextEv._id, dateKey: nextEv.dateKey });
        } else {
          openQuickAddFromWidget();
        }
      };
    }
  };

  bindWidgetSet("widgetPreview");
  bindWidgetSet("calWidget");

  const pushToAndroidWidget = () => {
    if (hasNativeAndroidBridge() && typeof window.AndroidBridge.updateWidgetData === "function") {
      try {
        window.AndroidBridge.updateWidgetData(
          JSON.stringify({
            day: dayName,
            date: dateLine,
            location: locText,
            temp: _widgetWeatherCache.temp,
            weatherEmoji: _widgetWeatherCache.emoji,
            weatherLabel: _widgetWeatherCache.label,
            nextTitle,
            nextTime,
            nextIcon
          })
        );
      } catch {}
    }
  };

  pushToAndroidWidget();

  const w = await fetchWidgetWeatherIfNeeded(forceWeather);
  if (w) {
    ["widgetPreview", "calWidget"].forEach((prefix) => {
      if (el(`${prefix}WeatherEmoji`)) el(`${prefix}WeatherEmoji`).textContent = w.emoji;
      if (el(`${prefix}Temp`)) el(`${prefix}Temp`).textContent = w.temp;
      if (el(`${prefix}WeatherDesc`)) el(`${prefix}WeatherDesc`).textContent = w.label;
    });
    pushToAndroidWidget();
  }
}

// ===================================================
// בדיקת משימות שלא בוצעו: בוצע / העבר לתאריך אחר / התעלם
// ===================================================
function escHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// משימות (לא אירועים) שלא בוצעו בימים הנתונים ושעוד לא טופלו/הוזנחו
function getUnfinishedTasksForReview(dateKeys) {
  const res = [];
  (dateKeys || []).forEach((dk) => {
    const dayObj = state.cache.events?.[dk] || {};
    Object.entries(dayObj).forEach(([id, ev]) => {
      if (!ev || ev.type !== "task") return;
      if (isDefaultEvent(ev) || isRoutineStatEvent(ev)) return;
      if (shouldSuppressEventOnDate(ev, dk)) return;
      if (ev.completed || ev.completedAt || ev.reviewIgnored) return;
      // משימות חוזרות לא נשאלות (הן מופיעות מחדש מעצמן)
      if (ev.isRecurringParent || ev.isRecurringInstance || ev.parentId) return;
      if (ev.recurring && ev.recurring !== "none") return;
      if (!isEventRelevantForUser(ev, state.currentUser)) return;
      res.push({ ...ev, _id: ev._id || id, dateKey: dk });
    });
  });
  res.sort((a, b) => (a.dateKey || "").localeCompare(b.dateKey || "") || (a.startTime || "").localeCompare(b.startTime || ""));
  return res;
}

function buildUnfinishedRowHtml(it, defaultMoveKey) {
  const ownerTxt = it.owner === "shared" ? "משותף" : it.owner === "nana" ? "ננה" : "בנימין";
  const icon = (typeof getSmartFunnyEventIcon === "function" && getSmartFunnyEventIcon(it)) || "📝";
  const timeTxt = it.startTime ? `🕒 ${it.startTime}${it.endTime ? "–" + it.endTime : ""}` : "ללא שעה";
  return `
    <div class="unf-row" data-dk="${escHtml(it.dateKey)}" data-id="${escHtml(it._id)}">
      <div class="unf-title">${icon} ${escHtml(it.title || "(ללא כותרת)")}</div>
      <div class="unf-meta">📅 ${formatShortDateHe(it.dateKey)} • ${timeTxt} • ${ownerTxt}</div>
      <div class="unf-actions">
        <button type="button" class="ghost-pill small" data-unf="done">✔ בוצע</button>
        <input type="date" class="unf-date" value="${escHtml(defaultMoveKey || getTomorrowKey())}" />
        <button type="button" class="ghost-pill small" data-unf="move">📅 העבר</button>
        <button type="button" class="ghost-pill small" data-unf="ignore">🙈 התעלם</button>
      </div>
    </div>`;
}

async function reviewMarkDone(dk, id) {
  const ev = state.cache.events?.[dk]?.[id];
  if (!ev) return;
  const nowTs = Date.now();
  ev.completed = true;
  ev.completedAt = nowTs;
  try { await update(ref(db, `events/${dk}/${id}`), { completed: true, completedAt: nowTs }); } catch {}
}

async function reviewMarkIgnored(dk, id) {
  const ev = state.cache.events?.[dk]?.[id];
  if (!ev) return;
  ev.reviewIgnored = true;
  try { await update(ref(db, `events/${dk}/${id}`), { reviewIgnored: true }); } catch {}
}

function refreshAfterReviewChange() {
  try { renderCalendar(); } catch {}
  try { renderTasks(qs("#tasksTypeSegmented .segmented-btn.active")?.dataset.filter || "undated"); } catch {}
  try { updateStats(); } catch {}
  try { syncWidgetDataAndPreview(false); } catch {}
}

function bindUnfinishedActions(container, onChange) {
  if (!container) return;
  container.onclick = async (e) => {
    const btn = e.target.closest("[data-unf]");
    if (!btn) return;
    const row = btn.closest(".unf-row");
    if (!row) return;
    const dk = row.dataset.dk;
    const id = row.dataset.id;
    const act = btn.dataset.unf;
    const item = findCachedItem(id, dk);
    if (!item) {
      row.remove();
      if (onChange) onChange();
      return;
    }
    btn.disabled = true;
    if (act === "done") {
      await reviewMarkDone(dk, id);
      showToast("✔ סומן כבוצע");
    } else if (act === "ignore") {
      await reviewMarkIgnored(dk, id);
      showToast("🙈 בסדר, מתעלמים");
    } else if (act === "move") {
      const target = row.querySelector(".unf-date")?.value;
      if (!target) {
        showToast("בחר תאריך להעברה");
        btn.disabled = false;
        return;
      }
      await moveItemsToDate([item], target);
      showToast(`📅 הועבר ל-${formatShortDateHe(target)}`);
    }
    refreshAfterReviewChange();
    row.remove();
    if (onChange) onChange();
  };
}

function openUnfinishedReviewModal({ title, subtitle, dateKeys, defaultMoveKey, onClose }) {
  const modal = el("unfinishedReviewModal");
  const items = getUnfinishedTasksForReview(dateKeys);
  if (!modal || !items.length) {
    if (typeof onClose === "function") onClose();
    return;
  }

  const listEl = el("unfReviewList");
  const subEl = el("unfReviewSub");
  const moveKey = defaultMoveKey || getTomorrowKey();
  if (el("unfReviewTitle")) el("unfReviewTitle").textContent = title || "⚠️ משימות שלא בוצעו";
  if (el("unfAllMoveDate")) el("unfAllMoveDate").value = moveKey;

  let closed = false;
  const closeAll = () => {
    if (closed) return;
    closed = true;
    modal.classList.add("hidden");
    if (typeof onClose === "function") onClose();
  };

  const render = () => {
    const remaining = getUnfinishedTasksForReview(dateKeys);
    if (subEl) subEl.textContent = `${subtitle || ""} (${remaining.length} משימות)`;
    if (listEl) {
      listEl.innerHTML = remaining.length
        ? remaining.map((it) => buildUnfinishedRowHtml(it, moveKey)).join("")
        : `<div class="goal-mini-empty">🎉 הכל טופל!</div>`;
      bindUnfinishedActions(listEl, () => {
        if (!getUnfinishedTasksForReview(dateKeys).length) render();
      });
    }
  };

  const runBulk = async (kind) => {
    const remaining = getUnfinishedTasksForReview(dateKeys);
    if (!remaining.length) return;
    if (kind === "done") {
      for (const it of remaining) await reviewMarkDone(it.dateKey, it._id);
      showToast(`✔ ${remaining.length} משימות סומנו כבוצעו`);
    } else if (kind === "ignore") {
      for (const it of remaining) await reviewMarkIgnored(it.dateKey, it._id);
      showToast("🙈 מתעלמים מכל המשימות");
    } else if (kind === "move") {
      const target = el("unfAllMoveDate")?.value;
      if (!target) { showToast("בחר תאריך להעברה"); return; }
      await moveItemsToDate(remaining, target);
      showToast(`📅 ${remaining.length} משימות הועברו ל-${formatShortDateHe(target)}`);
    }
    refreshAfterReviewChange();
    render();
  };

  if (el("btnUnfAllDone")) el("btnUnfAllDone").onclick = () => runBulk("done");
  if (el("btnUnfAllIgnore")) el("btnUnfAllIgnore").onclick = () => runBulk("ignore");
  if (el("btnUnfAllMove")) el("btnUnfAllMove").onclick = () => runBulk("move");
  if (el("btnUnfReviewFinish")) el("btnUnfReviewFinish").onclick = closeAll;
  qsa("[data-close-unfinished]", modal).forEach((b) => (b.onclick = closeAll));

  render();
  modal.classList.remove("hidden");
}

// ===================================================
// הצעות לניצול זמן פנוי (תכנון שבוע): שילוב משימות לא מתוארכות בימים פנויים
// ===================================================
function getPlanningTimeline(date, user) {
  const busy = new Array(1440).fill(false);
  const day = date.getDay();
  const dk = dateKeyFromDate(date);
  const fill = (s, e) => {
    for (let m = Math.max(0, s); m < Math.min(1440, e); m++) busy[m] = true;
  };

  if (user === "nana" && day === 2) {
    fill(0, 420);
  } else {
    getDailyRoutineSpecsForUser(day, dk, user).forEach((spec) => {
      if (spec.owner === "binyamin" && user !== "binyamin") return;
      fill(timeToMinutes(spec.startTime), timeToMinutes(spec.endTime));
    });
  }

  const dayObj = state.cache.events?.[dk] || {};
  Object.entries(dayObj).forEach(([id, ev]) => {
    if (!ev || isDefaultEvent(ev) || isRoutineStatEvent(ev)) return;
    if (shouldHideRecurringParentOnDate(ev, id, dk, dayObj)) return;
    if (!isEventRelevantForUser(ev, user)) return;
    if (!ev.startTime) return;
    const s = timeToMinutes(ev.startTime);
    fill(s, s + getEffectiveDurationMinutes(ev));
  });
  return busy;
}

function getPlanningWindows(date, user) {
  const day = date.getDay();
  if (day === 5) {
    const candle = getCandleTimeForDate(date);
    const candleMins = candle ? candle.getHours() * 60 + candle.getMinutes() : 16 * 60 + 30;
    return [[9 * 60, Math.max(10 * 60, candleMins - 120)]];
  }
  if (user === "nana" && day === 2) return [[9 * 60, 21 * 60 + 30]];
  return [[18 * 60 + 45, 22 * 60 + 30]];
}

function computeWeekFreeInfo(startDate, user) {
  const days = [];
  let freeTotal = 0;
  for (let i = 0; i < 7; i++) {
    const date = addDaysToDate(startDate, i);
    const busy = getPlanningTimeline(date, user);
    const free = busy.filter((b) => !b).length;
    freeTotal += free;
    days.push({ date, dk: dateKeyFromDate(date), busy, free, sacred: isSacredDay(date) });
  }
  return { days, avgPct: Math.round((freeTotal / (7 * 1440)) * 100) };
}

function findSlotInWindows(busy, windows, dur) {
  for (const [ws, we] of windows) {
    for (let m = ws; m + dur <= we; m += 15) {
      let ok = true;
      for (let k = m; k < m + dur && k < 1440; k++) {
        if (busy[k]) { ok = false; break; }
      }
      if (ok) return m;
    }
  }
  return null;
}

function buildFreeTimeSuggestions(startDate) {
  const user = state.currentUser;
  const info = computeWeekFreeInfo(startDate, user);
  if (info.avgPct <= 30) return { info, suggestions: [] };

  const urgencyRank = { today: 0, week: 1, month: 2, none: 3 };
  const tasks = Object.entries(state.cache.events?.["undated"] || {})
    .filter(([, ev]) => ev && (ev.type || "task") === "task" && !ev.completed && !ev.completedAt && !ev.reviewIgnored && isEventRelevantForUser(ev, user))
    .map(([id, ev]) => ({ ...ev, _id: ev._id || id, dateKey: "undated" }))
    .sort((a, b) => (urgencyRank[a.urgency || "none"] ?? 3) - (urgencyRank[b.urgency || "none"] ?? 3))
    .slice(0, 8);

  const suggestions = [];
  const usedPerDay = {};
  tasks.forEach((task) => {
    const dur = Math.max(20, Math.min(90, Number(task.duration) || 45));
    let best = null;
    info.days.forEach((d) => {
      if (d.sacred) return;
      const windows = getPlanningWindows(d.date, user);
      const start = findSlotInWindows(d.busy, windows, dur);
      if (start == null) return;
      const load = usedPerDay[d.dk] || 0;
      const score = d.free - load * 120;
      if (!best || score > best.score) best = { d, start, score };
    });
    if (best) {
      for (let m = best.start; m < best.start + dur; m++) best.d.busy[m] = true;
      best.d.free -= dur;
      usedPerDay[best.d.dk] = (usedPerDay[best.d.dk] || 0) + 1;
      suggestions.push({ task, dk: best.d.dk, date: best.d.date, startTime: minutesToTime(best.start), endTime: minutesToTime(best.start + dur), dur });
    }
  });
  return { info, suggestions };
}

function openFreeTimeSuggestionsModal(onDone) {
  const modal = el("freeTimeSuggestModal");
  const start = addDaysToDate(new Date(), 1);
  let result;
  try {
    result = buildFreeTimeSuggestions(start);
  } catch (e) {
    console.warn("free time suggestions error", e);
    result = { suggestions: [] };
  }
  if (!modal || !result.suggestions.length) {
    if (typeof onDone === "function") onDone();
    return;
  }

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    modal.classList.add("hidden");
    if (typeof onDone === "function") onDone();
  };

  const dayNames = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
  if (el("freeTimeSuggestSub")) {
    el("freeTimeSuggestSub").textContent = `בשבוע הקרוב צפוי זמן פנוי של ${result.info.avgPct}%. הנה הצעה לשלב משימות שעוד אין להן תאריך:`;
  }
  const listEl = el("freeTimeSuggestList");
  listEl.innerHTML = result.suggestions
    .map(
      (s, i) => `
      <label class="ft-row">
        <input type="checkbox" data-ft-idx="${i}" checked />
        <div class="ft-info">
          <div class="ft-title">📝 ${escHtml(s.task.title || "משימה")}</div>
          <div class="ft-meta">יום ${dayNames[s.date.getDay()]} ${formatShortDateHe(s.dk)} • 🕒 ${s.startTime}–${s.endTime}</div>
        </div>
      </label>`
    )
    .join("");

  el("btnFreeTimeApply").onclick = async () => {
    const chosen = qsa("[data-ft-idx]", listEl).filter((c) => c.checked).map((c) => result.suggestions[Number(c.dataset.ftIdx)]);
    let n = 0;
    for (const s of chosen) {
      const item = findCachedItem(s.task._id, "undated");
      if (!item) continue;
      if (state.cache.events?.undated?.[s.task._id]) {
        state.cache.events.undated[s.task._id].duration = s.dur;
      }
      await moveItemsToDate([item], s.dk, s.startTime);
      n++;
    }
    showToast(n ? `🧩 ${n} משימות שובצו ביומן!` : "לא נבחרו משימות");
    close();
  };
  el("btnFreeTimeSkip").onclick = close;
  qsa("[data-close-freetime]", modal).forEach((b) => (b.onclick = close));
  modal.classList.remove("hidden");
}

// ===================================================
// תכנון שבוע (מוצאי שבת, אחרי הסיכום היומי):
// 1) משימות שלא בוצעו בשבוע  2) שבת בבית?  3) ניצול זמן פנוי  4) מטרות
// ===================================================
async function startWeeklyPlanningFlow() {
  if (state.ui._planningRunning) return;
  state.ui._planningRunning = true;
  try {
    const today = new Date();
    const weekKeys = [];
    for (let i = today.getDay(); i >= 0; i--) {
      weekKeys.push(dateKeyFromDate(addDaysToDate(today, -i)));
    }
    try {
      await new Promise((resolve) => {
        if (window.BNAPPWeekly && typeof window.BNAPPWeekly.show === "function") window.BNAPPWeekly.show(resolve);
        else resolve();
      });
    } catch (e) { console.warn("weekly summary", e); }
    await new Promise((resolve) =>
      openUnfinishedReviewModal({
        title: "📋 סיכום שבועי – משימות שלא בוצעו",
        subtitle: "מה לעשות עם המשימות שלא בוצעו השבוע? סמן כבוצע, העבר לתאריך אחר או התעלם",
        dateKeys: weekKeys,
        defaultMoveKey: getTomorrowKey(),
        onClose: resolve
      })
    );
    try { if (window.BNAPPLaundry) await window.BNAPPLaundry.ensurePlanNow(); } catch (e) { console.warn("laundry plan", e); }
    await new Promise((resolve) => openShabbatHomePrompt(resolve));
    await new Promise((resolve) => openFreeTimeSuggestionsModal(resolve));
    openGoalsModal({ showMotzashBanner: true });
  } catch (e) {
    console.warn("weekly planning flow error", e);
  } finally {
    state.ui._planningRunning = false;
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initApp);
} else {
  initApp();
}





                                
