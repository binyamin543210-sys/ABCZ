/* BNTravel – ניהול וחישוב אוטומטי של זמן נסיעות (Nominatim + OSRM, Offline-First, ללא עלות) */
(function () {
  "use strict";

  const LS_CACHE = "bnapp_travel_pairs_v1";
  const LS_GEO = "bnapp_travel_geo_v1";
  const LS_HOME = "bnapp_travel_home_v1";
  const LS_PLACES = "bnapp_travel_places_v1";
  const LS_RECENT = "bnapp_travel_recent_v1";

  // קפיצות: רבע שעה עד שעה, ואז חצי שעה עד שעתיים
  const PRESETS = [15, 30, 45, 60, 90, 120];
  const MAX_MIN = 600;
  const PREV_EVENT_WINDOW_MIN = 90;

  const OSRM_SERVERS = [
    "https://router.project-osrm.org",
    "https://routing.openstreetmap.de/routed-car"
  ];

  // ---------- אחסון מקומי ----------
  const readLS = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch { return d; } };
  const writeLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

  const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
  const pairKey = (a, b) => `${norm(a)}=>${norm(b)}`;

  function getHome() { return String(readLS(LS_HOME, "") || ""); }
  function setHome(addr) { writeLS(LS_HOME, String(addr || "").trim()); }
  function getPlaces() { const p = readLS(LS_PLACES, []); return Array.isArray(p) ? p : []; }
  function savePlace(name, addr) {
    name = String(name || "").trim(); addr = String(addr || "").trim();
    if (!name || !addr) return;
    const list = getPlaces().filter((p) => norm(p.name) !== norm(name));
    list.unshift({ name, addr });
    writeLS(LS_PLACES, list.slice(0, 12));
  }
  function getRecent() { const r = readLS(LS_RECENT, []); return Array.isArray(r) ? r : []; }
  function pushRecent(addr) {
    addr = String(addr || "").trim();
    if (!addr) return;
    const list = getRecent().filter((a) => norm(a) !== norm(addr));
    list.unshift(addr);
    writeLS(LS_RECENT, list.slice(0, 6));
  }

  // ---------- מטמון זוגות ----------
  function getCachedMinutes(from, to) {
    const c = readLS(LS_CACHE, {});
    const hit = c[pairKey(from, to)] || c[pairKey(to, from)];
    return hit && Number(hit.min) > 0 ? Number(hit.min) : null;
  }
  function putCache(from, to, min, manual) {
    min = Math.round(Number(min));
    if (!from || !to || !(min > 0)) return;
    const c = readLS(LS_CACHE, {});
    c[pairKey(from, to)] = { min, manual: !!manual, ts: Date.now() };
    // ניקוי עדין אם גדל מדי
    const keys = Object.keys(c);
    if (keys.length > 300) keys.sort((a, b) => c[a].ts - c[b].ts).slice(0, 50).forEach((k) => delete c[k]);
    writeLS(LS_CACHE, c);
  }
  // "למידה": תיקון ידני מעדכן את הזיכרון
  function learn(from, to, min) { putCache(from, to, min, true); }

  // ---------- רשת ----------
  async function fetchJson(url, timeoutMs = 6000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally { clearTimeout(t); }
  }

  let lastGeoAt = 0;
  async function nominatim(q) {
    const wait = Math.max(0, 1100 - (Date.now() - lastGeoAt));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    lastGeoAt = Date.now();
    const data = await fetchJson(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=he&countrycodes=il&q=${encodeURIComponent(q)}`
    );
    if (!Array.isArray(data) || !data[0]) return null;
    return { lat: Number(data[0].lat), lon: Number(data[0].lon) };
  }

  /** קואורדינטות עיר מהטבלה המובנית של האפליקציה (גיבוי כשאין תוצאה לכתובת מלאה) */
  function cityCoordsFromText(addr) {
    let table = null;
    try { table = (typeof ISRAEL_CITIES_COORDS !== "undefined") ? ISRAEL_CITIES_COORDS : null; } catch { table = null; }
    if (!table) return null;
    const text = String(addr || "");
    const names = Object.keys(table).sort((a, b) => b.length - a.length);
    for (const n of names) if (text.includes(n)) return table[n];
    return null;
  }

  async function geocode(addr) {
    const key = norm(addr);
    const geo = readLS(LS_GEO, {});
    if (geo[key]) return geo[key];
    // שרשרת ניסוחים: כתובת מלאה ← בלי מספרי בית/סימנים ← החלק האחרון (עיר)
    const raw = String(addr || "").trim();
    const noNum = raw.replace(/[0-9]+[א-ת]?/g, " ").replace(/\s+/g, " ").trim();
    const lastPart = raw.split(",").pop().trim();
    const variants = Array.from(new Set([raw, noNum, lastPart].filter(Boolean)));
    let pt = null;
    for (const q of variants) {
      try { pt = await nominatim(q); } catch { pt = null; }
      if (pt) break;
    }
    if (!pt) pt = cityCoordsFromText(raw);
    if (!pt) throw new Error("not found");
    geo[key] = pt;
    writeLS(LS_GEO, geo);
    return pt;
  }

  function haversineKm(a, b) {
    const R = 6371, rad = (x) => (x * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const roundUp5 = (m) => Math.max(5, Math.ceil(m / 5) * 5);

  /** @returns {{minutes:number, source:"cache"|"osrm"|"approx"}|null} */
  async function estimate(from, to) {
    if (!from || !to || norm(from) === norm(to)) return null;
    const cached = getCachedMinutes(from, to);
    if (cached) return { minutes: cached, source: "cache" };
    if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
    try {
      const [a, b] = [await geocode(from), await geocode(to)];
      for (const base of OSRM_SERVERS) {
        try {
          const j = await fetchJson(`${base}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`);
          const sec = j?.routes?.[0]?.duration;
          if (sec > 0) {
            const minutes = roundUp5(sec / 60);
            putCache(from, to, minutes, false);
            return { minutes, source: "osrm" };
          }
        } catch {}
      }
      // Fallback: מרחק אווירי x1.4 ב-40 קמ"ש (לא נשמר קבוע)
      const km = haversineKm(a, b) * 1.4;
      return { minutes: roundUp5((km / 40) * 60), source: "approx" };
    } catch {
      return null;
    }
  }

  // ---------- נקודת מוצא חכמה ----------
  const toMin = (t) => { const [h, m] = String(t || "").split(":").map(Number); return (h || 0) * 60 + (m || 0); };
  function eventEndMin(ev) {
    if (ev.endTime) return toMin(ev.endTime);
    if (ev.startTime && ev.duration) return toMin(ev.startTime) + Number(ev.duration);
    return null;
  }
  function getLocation(ev) { return String(ev?.location || ev?.address || "").trim(); }

  /** מחזיר {addr, label, prevId} - האירוע הקודם (פחות מ-90 דק') או הבית */
  function findOrigin(dayEvents, startTime, selfId) {
    const home = getHome();
    if (startTime && dayEvents) {
      const s = toMin(startTime);
      let best = null;
      Object.entries(dayEvents).forEach(([id, ev]) => {
        if (!ev || id === selfId || ev._id === selfId || ev.isRecurringParent) return;
        if (!getLocation(ev) || !ev.startTime) return;
        const e = eventEndMin(ev);
        if (e == null || e > s) return;
        if (s - e >= PREV_EVENT_WINDOW_MIN) return;
        if (!best || e > best.e) best = { e, id: ev._id || id, ev };
      });
      if (best) return { addr: getLocation(best.ev), label: best.ev.title || "אירוע קודם", prevId: best.id };
    }
    return { addr: home, label: "בית", prevId: null };
  }

  // ---------- עזרים לתצוגה ----------
  function fmt(min) {
    min = Math.round(Number(min) || 0);
    if (min <= 0) return "ללא";
    const h = Math.floor(min / 60), m = min % 60;
    if (h === 0) return `${m} דק׳`;
    if (m === 0) return h === 1 ? "שעה" : h === 2 ? "שעתיים" : `${h} שעות`;
    if (h === 1 && m === 15) return "שעה ורבע";
    if (h === 1 && m === 30) return "שעה וחצי";
    return `${h}:${String(m).padStart(2, "0")} ש׳`;
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---------- חיבור לטופס ----------
  // ctx: { getDayEvents():obj, selfId, isNew }
  function initForm(form, ctx) {
    const root = form.querySelector("#travelBox");
    if (!root) return;
    const $ = (s) => root.querySelector(s);
    const addrInput = form.elements["address"];
    const hidMin = form.elements["travelToMinutes"];
    const hidRound = form.elements["isRoundTrip"];
    const hidAuto = form.elements["travelAutoFrom"];
    const stepNum = $("#travelNum");
    const stepLbl = $("#travelNumLbl");
    const note = $("#travelNote");
    const roundSw = $("#travelRoundSw");
    const chipsRow = $("#travelPlaceChips");
    const presetRow = $("#travelPresetRow");

    let reqId = 0, debounce = null;

    const getMin = () => Number(hidMin.value) || 0;
    function setMin(v, { bump = true } = {}) {
      v = Math.max(0, Math.min(MAX_MIN, Math.round(Number(v) || 0)));
      hidMin.value = v ? String(v) : "";
      stepNum.value = v ? String(v) : "";
      stepLbl.textContent = fmt(v);
      presetRow.querySelectorAll("[data-tmin]").forEach((b) => b.classList.toggle("active", Number(b.dataset.tmin) === v));
      root.classList.toggle("has-travel", v > 0);
      if (bump) { stepNum.classList.remove("bump"); void stepNum.offsetWidth; stepNum.classList.add("bump"); }
    }
    function setRound(on) {
      hidRound.value = on ? "1" : "0";
      roundSw.classList.toggle("on", !!on);
      roundSw.setAttribute("aria-checked", on ? "true" : "false");
    }
    function setNote(txt) { note.textContent = txt || ""; note.classList.toggle("hidden", !txt); }

    function renderChips() {
      const home = getHome();
      const items = [];
      items.push({ label: "🏠 בית", addr: home, isHome: true });
      getPlaces().forEach((p) => items.push({ label: "📍 " + p.name, addr: p.addr }));
      getRecent().forEach((a) => {
        if (!items.some((i) => norm(i.addr) === norm(a))) items.push({ label: "🕘 " + (a.length > 16 ? a.slice(0, 15) + "…" : a), addr: a });
      });
      chipsRow.innerHTML = items
        .map((i, idx) => `<button type="button" class="ghost-pill small travel-chip${i.isHome && !i.addr ? " dim" : ""}" data-idx="${idx}">${esc(i.label)}</button>`)
        .join("");
      chipsRow.querySelectorAll("[data-idx]").forEach((b) => {
        b.onclick = () => {
          const it = items[Number(b.dataset.idx)];
          if (it.isHome && !it.addr) { openHomeEditor(); return; }
          addrInput.value = it.addr;
          recalc(true);
        };
      });
    }

    function openHomeEditor() {
      const box = $("#travelHomeBox");
      box.classList.remove("hidden");
      const inp = $("#travelHomeInput");
      inp.value = getHome();
      inp.focus();
    }

    async function recalc(immediate) {
      clearTimeout(debounce);
      const run = async () => {
        const dest = (addrInput.value || "").trim();
        const myReq = ++reqId;
        if (!dest) { setNote(""); hidAuto.value = ""; return; }
        const origin = findOrigin(ctx.getDayEvents && ctx.getDayEvents(), form.elements["startTime"].value, ctx.selfId);
        hidAuto.value = origin.prevId || "";
        if (!origin.addr) {
          setNote("🏠 הגדר כתובת בית (צ׳יפ ״בית״) לחישוב אוטומטי, או בחר זמן ידנית");
          return;
        }
        setNote("⏳ מחשב זמן נסיעה…");
        const r = await estimate(origin.addr, dest);
        if (myReq !== reqId) return;
        if (!r) { setNote("📴 לא ניתן לחשב כרגע – בחר זמן בקליק"); return; }
        setMin(r.minutes);
        const from = origin.prevId ? `מ״${origin.label}״` : "מהבית";
        const tag = r.source === "cache" ? "מהזיכרון" : r.source === "osrm" ? "חושב" : "הערכה (~)";
        setNote(`🚗 ${tag}: ${r.minutes} דק׳ ${from}`);
        if (r.source !== "approx" && origin.prevId == null) {/* ok */}
        // חישוב שקט של הבית->יעד כשהמוצא הוא אירוע קודם (לחזור)
        if (origin.prevId && getHome()) estimate(getHome(), dest).catch(() => {});
      };
      if (immediate) await run(); else debounce = setTimeout(run, 900);
    }

    // --- אירועים ---
    presetRow.querySelectorAll("[data-tmin]").forEach((b) => {
      b.onclick = () => { setMin(Number(b.dataset.tmin)); setNote("✋ זמן ידני"); };
    });
    $("#travelMinus").onclick = () => { setMin(getMin() - (getMin() > 60 ? 15 : 5)); setNote("✋ זמן ידני"); };
    $("#travelPlus").onclick = () => { setMin(getMin() + (getMin() >= 60 ? 15 : 5)); setNote("✋ זמן ידני"); };
    stepNum.oninput = () => { setMin(stepNum.value, { bump: false }); setNote("✋ זמן ידני"); };
    stepNum.onblur = () => setMin(getMin(), { bump: false });
    roundSw.onclick = () => setRound(hidRound.value !== "1");
    roundSw.onkeydown = (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); roundSw.click(); } };
    addrInput.oninput = () => recalc(false);
    form.elements["startTime"].addEventListener("change", () => recalc(false));
    $("#travelSavePlace").onclick = () => {
      const a = (addrInput.value || "").trim();
      if (!a) return;
      const n = window.prompt("שם למיקום (למשל: עבודה, הורים):", "");
      if (n) { savePlace(n, a); renderChips(); }
    };
    $("#travelHomeSave").onclick = () => {
      setHome($("#travelHomeInput").value);
      $("#travelHomeBox").classList.add("hidden");
      renderChips();
      if ((addrInput.value || "").trim()) recalc(true);
    };
    $("#travelClear").onclick = () => { setMin(0); setNote(""); };

    // --- אתחול ערכים ---
    ctx.apply = (ev) => {
      addrInput.value = ev ? getLocation(ev) : (addrInput.value || "");
      setMin(ev?.travelToMinutes || 0, { bump: false });
      setRound(ev ? ev.isRoundTrip !== false && (ev.isRoundTrip === true || ev.travelFromMinutes > 0) : true);
      setNote("");
      $("#travelHomeBox").classList.add("hidden");
      renderChips();
    };
    ctx.apply(ctx.ev || null);
  }

  /**
   * נקרא בשמירה: מחזיר את שדות הנסיעה לאובייקט האירוע.
   * ומחזיר prevId אם יש לבטל "חזור" באירוע הקודם.
   */
  function buildFields(data, dayEvents, selfId) {
    const location = String(data.address || "").trim();
    const toMin_ = Math.max(0, Math.min(MAX_MIN, Math.round(Number(data.travelToMinutes) || 0)));
    let isRound = data.isRoundTrip === "1" || data.isRoundTrip === true;
    const out = { location, travelToMinutes: toMin_, travelFromMinutes: 0, isRoundTrip: false, _cancelPrevId: null };
    if (!toMin_) return out;
    const origin = findOrigin(dayEvents, data.startTime, selfId);
    if (origin.addr && location) learn(origin.addr, location, toMin_);
    pushRecent(location);
    if (isRound) {
      const home = getHome();
      let back = home && location ? getCachedMinutes(location, home) : null;
      out.isRoundTrip = true;
      out.travelFromMinutes = back || toMin_;
    }
    if (origin.prevId) out._cancelPrevId = origin.prevId;
    return out;
  }

  // =====================================================================
  //  תכנון נסיעות אוטומטי: זיהוי יעד (כתובת/כותרת/תיאור), נקודת מוצא חכמה
  //  (אירוע קודם ← עבודה בשעות העבודה ← בית), בלוקי נסיעה והתראת יציאה בלבד
  // =====================================================================
  const LS_WORK = "bnapp_travel_work_v1";
  const DEFAULT_WORK = "מקוה ישראל, חולון";
  const MAX_AUTO_MIN = 180;          // מעבר לזה כנראה שגיאת איתור כתובת – לא נרשם אוטומטית
  const CHAIN_GAP_MIN = 180;         // אירוע קודם/הבא עם מיקום בטווח הזה = שרשור נסיעות
  const DEPART_BUFFER_MIN = 5;       // התראת יציאה 5 דקות לפני זמן הנסיעה

  const getWork = () => String(readLS(LS_WORK, "") || DEFAULT_WORK);
  const setWork = (a) => writeLS(LS_WORK, String(a || "").trim());
  function getHomeAddr() {
    let h = getHome();
    if (!h) {
      try { h = (stateObj()?.settings?.city) || localStorage.getItem("bnapp_city") || ""; } catch { h = ""; }
    }
    return String(h || "").trim();
  }

  const CITIES = [
    "תל אביב", "תל-אביב", "ירושלים", "חיפה", "ראשון לציון", "פתח תקווה", "אשדוד", "נתניה", "באר שבע", "בני ברק",
    "חולון", "רמת גן", "אשקלון", "רחובות", "בת ים", "בית שמש", "כפר סבא", "הרצליה", "חדרה", "מודיעין",
    "לוד", "רמלה", "רעננה", "נס ציונה", "יבנה", "גבעתיים", "הוד השרון", "רמת השרון", "קריית אונו", "אור יהודה",
    "יהוד", "גבעת שמואל", "קריית גת", "קריית מלאכי", "קריית שמונה", "קריית אתא", "קריית ביאליק", "קריית מוצקין", "קריית ים", "קריית ביאליק",
    "עכו", "נהריה", "כרמיאל", "טבריה", "צפת", "עפולה", "נצרת", "נצרת עילית", "נוף הגליל", "בית שאן", "אילת", "דימונה", "ערד", "אופקים",
    "נתיבות", "שדרות", "קיסריה", "זכרון יעקב", "פרדס חנה", "בנימינה", "אור עקיבא", "טירת כרמל", "נשר", "יקנעם",
    "מגדל העמק", "רמת ישי", "קדימה", "צורן", "תל מונד", "כוכב יאיר", "אבן יהודה", "כפר יונה", "פרדסיה", "טייבה", "טירה",
    "קלנסווה", "אלעד", "ראש העין", "שוהם", "מזכרת בתיה", "גדרה", "גן יבנה", "קריית עקרון", "באר יעקב", "נס ציונה",
    "מבשרת ציון", "מעלה אדומים", "אריאל", "מודיעין עילית", "ביתר עילית", "גבעת זאב", "אילות", "רהט", "תל השומר", "סביון",
    "גני תקווה", "אזור", "בית דגן", "מקווה ישראל", "מקוה ישראל", "עתלית", "חוף כרמל", "דור", "מגדיאל", "נתניה"
  ];
  const CITY_RES = Array.from(new Set(CITIES))
    .sort((a, b) => b.length - a.length)
    .map((c) => ({ c, re: new RegExp(`(^|[\\s,(\\-–/])[בלמהו]{0,2}${c.replace(/[-\s]/g, "[\\s-]")}(?=$|[\\s,.)!?\\-–:;/])`) }));
  const REMOTE_RE = /(זום|zoom|אונליין|online|טלפונית|שיחת\s*וידאו|שיחת\s*טלפון|teams|google\s*meet|וירטואלי)/i;

  function getTitleAndDesc(ev) {
    return [ev?.title, ev?.description].filter(Boolean).join(" . ");
  }

  /** @returns {{addr:string, source:"location"|"text"}|null} */
  function extractDestination(ev) {
    const loc = getLocation(ev);
    if (loc) return { addr: loc, source: "location" };
    const text = getTitleAndDesc(ev);
    if (!text || REMOTE_RE.test(text)) return null;
    for (const { c, re } of CITY_RES) {
      if (re.test(text)) return { addr: c.replace(/-/g, " "), source: "text" };
    }
    return null;
  }

  function stateObj() {
    try { return (typeof state !== "undefined" && state) ? state : null; } catch { return null; }
  }
  function dbObj() {
    try { return (typeof db !== "undefined" && db) ? db : null; } catch { return null; }
  }
  function ownerUser(ev) {
    const o = ev?.owner;
    if (o === "nana" || o === "binyamin") return o;
    return stateObj()?.currentUser === "nana" ? "nana" : "binyamin";
  }
  function relevantToCurrentUser(ev) {
    try { return typeof isEventRelevantForUser === "function" ? isEventRelevantForUser(ev, stateObj()?.currentUser || "binyamin") : true; } catch { return true; }
  }
  function isDefaultEv(ev) {
    try { return typeof isDefaultEvent === "function" ? isDefaultEvent(ev) : false; } catch { return false; }
  }

  /** חלון העבודה של היום עבור המשתמש (לפי סדר היום הקבוע; חופש/מחלה/שישי/שבת = ללא עבודה) */
  function workWindow(dk, ev) {
    try {
      if (typeof getDailyRoutineSpecsForUser !== "function" || typeof parseDateKey !== "function") return null;
      const d = parseDateKey(dk);
      const user = ownerUser(ev);
      const spec = getDailyRoutineSpecsForUser(d.getDay(), dk, user).find(
        (s) => s.key === "def_work" && (s.owner === "shared" || s.owner === user)
      );
      if (!spec) return null;
      return { start: toMin(spec.startTime), end: toMin(spec.endTime) };
    } catch { return null; }
  }

  function dayEntriesWithDest(dk, selfId) {
    const day = stateObj()?.cache?.events?.[dk] || {};
    const out = [];
    Object.entries(day).forEach(([id, ev]) => {
      if (!ev || id === selfId || ev._id === selfId || ev.isRecurringParent) return;
      if (!ev.startTime || isDefaultEv(ev)) return;
      if (ev.completed || ev.completedAt) return;
      if (!relevantToCurrentUser(ev)) return;
      const dest = extractDestination(ev);
      if (!dest) return;
      const s = toMin(ev.startTime);
      const e = eventEndMin(ev) ?? (s + 60);
      out.push({ id: ev._id || id, ev, dest, s, e });
    });
    return out;
  }

  /**
   * מחשב תוכנית נסיעה לאירוע (בלי לכתוב כלום):
   * מוצא = אירוע קודם עם מיקום (עד 3 שעות) ← עבודה (אם האירוע בשעות העבודה) ← בית.
   * חזור = רק אם אין אירוע הבא עם מיקום ב-3 שעות הקרובות (אז הנסיעה הבאה יוצאת מכאן).
   */
  async function computePlan(dk, ev, selfId) {
    const dest = extractDestination(ev);
    if (!dest) return { reason: "no_destination" };
    if (!ev.startTime) return { reason: "no_time" };
    const s = toMin(ev.startTime);
    const e = eventEndMin(ev) ?? (s + (Number(ev.duration) || 60));
    const others = dayEntriesWithDest(dk, selfId);
    const ww = workWindow(dk, ev);

    let prev = null;
    others.forEach((o) => { if (o.e <= s && s - o.e < CHAIN_GAP_MIN && (!prev || o.e > prev.e)) prev = o; });
    let next = null;
    others.forEach((o) => { if (o.s >= e && o.s - e < CHAIN_GAP_MIN && (!next || o.s < next.s)) next = o; });

    let origin;
    if (prev) origin = { addr: prev.dest.addr, label: prev.ev.title || "אירוע קודם", prevId: prev.id };
    else if (ww && s >= ww.start && s < ww.end) origin = { addr: getWork(), label: "העבודה", prevId: null };
    else origin = { addr: getHomeAddr(), label: "הבית", prevId: null };

    if (!origin.addr) return { reason: "needs_home", dest, origin };

    let toMinutes = 0;
    if (norm(origin.addr) !== norm(dest.addr)) {
      const r = await estimate(origin.addr, dest.addr);
      if (!r) return { reason: "estimate_failed", dest, origin };
      toMinutes = r.minutes;
      if (toMinutes > MAX_AUTO_MIN) return { reason: "too_far", minutes: toMinutes, dest, origin };
      if (toMinutes <= 5) toMinutes = 0;
    }

    let fromMinutes = 0;
    if (!next && e < 22 * 60) {
      const backAddr = (ww && e >= ww.start && e < ww.end) ? getWork() : getHomeAddr();
      if (backAddr && norm(backAddr) !== norm(dest.addr)) {
        const r2 = await estimate(dest.addr, backAddr);
        if (r2 && r2.minutes > 5 && r2.minutes <= MAX_AUTO_MIN) fromMinutes = r2.minutes;
      }
    }
    return { ok: true, dest, origin, toMin: toMinutes, fromMin: fromMinutes, next: !!next, startMin: s, endMin: e };
  }

  /** בלוקי נסיעה ביום (לחסימת זמנים ובדיקת התנגשויות) */
  function getTravelBlocks(dk, user) {
    const day = stateObj()?.cache?.events?.[dk] || {};
    const blocks = [];
    Object.entries(day).forEach(([id, ev]) => {
      if (!ev || !ev.startTime || isDefaultEv(ev) || ev.isRecurringParent) return;
      if (ev.completed || ev.completedAt) return;
      if (user && user !== "all") {
        try { if (typeof isEventRelevantForUser === "function" && !isEventRelevantForUser(ev, user)) return; } catch {}
      }
      const to = Number(ev.travelToMinutes) || 0;
      const from = Number(ev.travelFromMinutes) || 0;
      if (!to && !from) return;
      const s = toMin(ev.startTime);
      const e = eventEndMin(ev) ?? (s + (Number(ev.duration) || 60));
      const dest = getLocation(ev) || "";
      if (to > 0) blocks.push({ start: s - to, end: s, kind: "to", eventId: ev._id || id, title: ev.title || "", label: `נסיעה ל${dest || ev.title || "אירוע"}` });
      if (from > 0) blocks.push({ start: e, end: e + from, kind: "from", eventId: ev._id || id, title: ev.title || "", label: `נסיעה חזור מ${dest || ev.title || "אירוע"}` });
    });
    return blocks.sort((a, b) => a.start - b.start);
  }

  let _needsHome = false;
  let _planRunning = false;
  const pad2 = (n) => String(n).padStart(2, "0");

  function clearReminderFields() {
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

  function hasExplicitReminder(ev) {
    return ev.reminderCustomTs != null || ev.reminderTime != null ||
      (ev.reminderMinutes !== null && ev.reminderMinutes !== undefined && ev.reminderMinutes !== "");
  }

  /** מתכנן ומשמר נסיעות לכל אירועי היום; מחזיר כמה אירועים עודכנו */
  async function autoPlanDay(dk) {
    const S = stateObj();
    const day = S?.cache?.events?.[dk];
    if (!day || !dbObj()) return { changed: 0 };
    let changed = 0;
    const entries = Object.entries(day)
      .filter(([, ev]) => ev && ev.startTime && !ev.isRecurringParent && !isDefaultEv(ev) && !(ev.completed || ev.completedAt) && relevantToCurrentUser(ev))
      .sort((a, b) => toMin(a[1].startTime) - toMin(b[1].startTime));

    for (const [rawId, ev] of entries) {
      const id = ev._id || rawId;
      const manual = (Number(ev.travelToMinutes) > 0 || Number(ev.travelFromMinutes) > 0) && !ev.travelAuto;
      if (manual) continue;
      const dest = extractDestination(ev);

      // יעד נעלם (נמחק מהכותרת/כתובת) – מנקים נסיעה אוטומטית ישנה
      if (!dest) {
        if (ev.travelAuto) {
          const patch = { travelToMinutes: 0, travelFromMinutes: 0, isRoundTrip: false, travelAuto: false, travelSig: null, travelOrigin: null };
          if (ev.travelReminderAuto) Object.assign(patch, { reminderCustomTs: null, reminderTime: null, reminderDate: null, reminderMinutes: null, travelReminderAuto: false, alertTitle: null }, clearReminderFields());
          Object.assign(ev, patch);
          try { await update(ref(db, `events/${dk}/${rawId}`), patch); changed++; } catch {}
        }
        continue;
      }

      let plan;
      try { plan = await computePlan(dk, ev, ev._id || rawId); } catch { continue; }
      if (!plan.ok) {
        if (plan.reason === "needs_home") _needsHome = true;
        continue;
      }

      const sig = [dk, ev.startTime, ev.endTime || ev.duration || "", plan.dest.addr, plan.origin.addr, plan.next ? "n" : "r"].join("|");
      if (ev.travelSig === sig) continue;

      const patch = {
        travelToMinutes: plan.toMin,
        travelFromMinutes: plan.fromMin,
        isRoundTrip: plan.fromMin > 0,
        travelAuto: true,
        travelSig: sig,
        travelOrigin: plan.origin.label
      };
      if (!getLocation(ev) && plan.dest.source === "text") patch.location = plan.dest.addr;

      // התראה אחת בלבד: ליציאה לנסיעת ההלוך (בלי התראה בתחילת האירוע ובלי התראת חזרה)
      if (plan.toMin > 0 && (!hasExplicitReminder(ev) || ev.travelReminderAuto)) {
        const d = parseDateKey(dk);
        const startTs = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(plan.startMin / 60), plan.startMin % 60, 0, 0).getTime();
        const depTs = startTs - (plan.toMin + DEPART_BUFFER_MIN) * 60000;
        const dep = new Date(depTs);
        const prevDepTs = Number(ev.reminderCustomTs) || 0;
        const alreadyFired = Boolean(
          ev.alreadyTriggered ||
          ev.notifiedAt ||
          ev.remindedAt ||
          ev.remindedAt_binyamin ||
          ev.remindedAt_nana ||
          ev.remindedAt_shared
        );
        // מאפסים דגל התראה רק אם שעת היציאה החדשה היא בעתיד וזזה בדקה לפחות מהקודמת
        const shouldResetTriggered = depTs > Date.now() && (!alreadyFired || Math.abs(depTs - prevDepTs) >= 60000);
        Object.assign(patch, {
          reminderCustomTs: depTs,
          reminderDate: dk,
          reminderTime: `${pad2(dep.getHours())}:${pad2(dep.getMinutes())}`,
          reminderMinutes: null,
          travelReminderAuto: true,
          alertTitle: `הגיע הזמן לצאת ל${plan.dest.addr}, ${ev.title || "לאירוע"}`
        }, shouldResetTriggered ? clearReminderFields() : {});
      } else if (plan.toMin === 0 && ev.travelReminderAuto) {
        Object.assign(patch, { reminderCustomTs: null, reminderTime: null, reminderDate: null, reminderMinutes: null, travelReminderAuto: false, alertTitle: null }, clearReminderFields());
      }

      Object.assign(ev, patch);
      try { await update(ref(db, `events/${dk}/${rawId}`), patch); changed++; } catch (e) { console.warn("travel plan save failed", e); }
    }

    if (changed) {
      try { renderCalendar(); } catch {}
      try { if (!document.getElementById("dayModal")?.classList.contains("hidden")) renderDayEvents(dk); } catch {}
    }
    return { changed };
  }

  async function autoPlanRange(days = 14) {
    if (_planRunning) return { changed: 0, busy: true };
    _planRunning = true;
    let total = 0;
    try {
      const base = new Date();
      for (let i = 0; i < days; i++) {
        const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
        const dk = typeof dateKeyFromDate === "function" ? dateKeyFromDate(d) : null;
        if (!dk) continue;
        const r = await autoPlanDay(dk);
        total += r.changed || 0;
      }
    } catch (e) { console.warn("autoPlanRange failed", e); }
    finally { _planRunning = false; }
    return { changed: total, needsHome: _needsHome };
  }

  /** תצוגה מקדימה לפני שמירה (לג'יחרי) – לא כותב כלום */
  async function previewTravel(dk, evLike, selfId) {
    try { return await computePlan(dk, evLike, selfId || null); } catch { return { reason: "error" }; }
  }

  function startAutoPlanner() {
    setTimeout(() => autoPlanRange(14), 9000);
    setInterval(() => autoPlanRange(14), 5 * 60 * 1000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) setTimeout(() => autoPlanRange(14), 1500); });
  }
  if (typeof window !== "undefined") startAutoPlanner();

  window.BNTravel = {
    PRESETS, initForm, buildFields, estimate, findOrigin, getHome, setHome, getPlaces, savePlace, fmt, learn,
    getLocation,
    totalMinutes: (ev) => (Number(ev?.travelToMinutes) || 0) + (Number(ev?.travelFromMinutes) || 0),
    getWork, setWork, getHomeAddr, extractDestination, getTravelBlocks,
    autoPlanDay, autoPlanRange, previewTravel, needsHome: () => _needsHome && !getHomeAddr()
  };
})();
