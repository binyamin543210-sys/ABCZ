/* BNTravel – ניהול וחישוב אוטומטי של זמן נסיעות (Nominatim + OSRM, Offline-First, ללא עלות) */
(function () {
  "use strict";

  const LS_CACHE = "bnapp_travel_pairs_v1";
  const LS_GEO = "bnapp_travel_geo_v1";
  const LS_HOME = "bnapp_travel_home_v1";
  const LS_PLACES = "bnapp_travel_places_v1";
  const LS_RECENT = "bnapp_travel_recent_v1";
  const LS_LEARNED = "bnapp_travel_learned_v1";
  const LS_VENUE_CACHE = "bnapp_travel_venue_cache_v1";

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
  function detectCityInText(addr) {
    let table = null;
    try { table = (typeof ISRAEL_CITIES_COORDS !== "undefined") ? ISRAEL_CITIES_COORDS : null; } catch { table = null; }
    const text = String(addr || "");
    if (table) {
      const names = Object.keys(table).sort((a, b) => b.length - a.length);
      for (const n of names) {
        if (text.includes(n)) return { name: n, pt: table[n] };
      }
    }
    if (typeof CITIES !== "undefined" && Array.isArray(CITIES)) {
      const sorted = CITIES.slice().sort((a, b) => b.length - a.length);
      for (const c of sorted) {
        if (text.includes(c)) return { name: c.replace(/-/g, " "), pt: table?.[c] || null };
      }
    }
    return null;
  }

  function cityCoordsFromText(addr) {
    return detectCityInText(addr)?.pt || null;
  }

  async function openMeteoCityGeocode(cityName) {
    if (!cityName) return null;
    try {
      const j = await fetchJson(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cityName)}&count=3&language=he&format=json`,
        4500
      );
      const il = (j?.results || []).find((r) => String(r.country_code || "").toUpperCase() === "IL") || j?.results?.[0];
      if (il && Number.isFinite(Number(il.latitude))) {
        return { lat: Number(il.latitude), lon: Number(il.longitude) };
      }
    } catch {}
    return null;
  }

  async function photonAddressGeocode(raw, expectedCity) {
    try {
      const j = await fetchJson(
        `https://photon.komoot.io/api/?q=${encodeURIComponent(raw)}&lat=31.973&lon=34.7925&limit=5`,
        5000
      );
      const feats = (j?.features || []).filter((f) => String(f?.properties?.countrycode || "").toUpperCase() === "IL");
      for (const f of feats) {
        const p = f?.properties || {};
        const coords = f?.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        if (expectedCity) {
          const hay = `${p.city || ""} ${p.district || ""} ${p.name || ""}`;
          if (!hay.includes(expectedCity)) continue; // מונע התאמה שגויה של שם רחוב לעיר אחרת!
        }
        return { lat: Number(coords[1]), lon: Number(coords[0]) };
      }
    } catch {}
    return null;
  }

  async function geocode(addr) {
    const key = norm(addr);
    const geo = readLS(LS_GEO, {});
    if (geo[key]) return geo[key];
    // שרשרת ניסוחים: כתובת מלאה ← עם פסיק לפני העיר ← בלי מספרי בית ← Photon מאומת עיר ← קואורדינטות עיר
    const raw = String(addr || "").trim();
    const detected = detectCityInText(raw);
    const cityName = detected?.name || "";
    const noNum = raw.replace(/[0-9]+[א-ת]?/g, " ").replace(/\s+/g, " ").trim();
    const lastPart = raw.includes(",") ? raw.split(",").pop().trim() : cityName;
    const withComma = (cityName && !raw.includes(",") && raw !== cityName)
      ? raw.replace(cityName, `, ${cityName}`).replace(/\s+,/g, ",").replace(/,\s*,/g, ",").trim()
      : "";
    const variants = Array.from(new Set([raw, withComma, noNum, lastPart].filter(Boolean)));
    let pt = null;
    for (const q of variants) {
      try { pt = await nominatim(q); } catch { pt = null; }
      if (pt) break;
    }
    if (!pt) pt = await photonAddressGeocode(raw, cityName);
    if (!pt) pt = detected?.pt || cityCoordsFromText(raw);
    if (!pt && (cityName || raw)) pt = await openMeteoCityGeocode(cityName || raw);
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
      // Fallback: מרחק אווירי x1.4 (עירוני 40 קמ"ש, בינעירוני >25 ק"מ ב-75 קמ"ש; לא נשמר קבוע)
      const km = haversineKm(a, b) * 1.4;
      const speedKmh = km > 25 ? 75 : 40;
      return { minutes: roundUp5((km / speedKmh) * 60), source: "approx" };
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

    let reqId = 0, debounce = null, titleDebounce = null, userClearedAddr = false;
    const titleInput = form.elements["title"];
    const ownerInput = form.elements["owner"];
    const lookupBtn = $("#travelLookupPlace");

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
      getLearnedPlaces().slice(0, 6).forEach((lp) => {
        if (!items.some((i) => norm(i.addr) === norm(lp.addr) || norm(i.label.replace(/^.\s*/, "")) === norm(lp.label))) {
          items.push({ label: "🧠 " + lp.label, addr: lp.addr });
        }
      });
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
    addrInput.oninput = () => {
      if (!(addrInput.value || "").trim()) userClearedAddr = true;
      recalc(false);
    };
    form.elements["startTime"].addEventListener("change", () => recalc(false));

    // השלמה אוטומטית חכמה מהכותרת (קודם מהזיכרון כמו "ציפורניים" -> "ישראל שמיט 5 חריש", ואם זה מקום מוכר – מחיפוש ברשת)
    async function tryAutoFillFromTitle(forceOnline = false) {
      const curAddr = (addrInput.value || "").trim();
      const titleVal = (titleInput?.value || "").trim();
      if (!forceOnline && (curAddr || userClearedAddr || titleVal.length < 3)) return;
      const queryForLookup = curAddr && forceOnline ? curAddr : titleVal;
      if (!queryForLookup) return;
      const ownerVal = ownerInput?.value || stateObj()?.currentUser || "binyamin";

      // 1) בדיקה מיידית בזיכרון הכתובות של המשתמש
      if (!curAddr) {
        const mem = lookupRememberedAddress(titleVal, ownerVal);
        if (mem && mem.addr) {
          addrInput.value = mem.addr;
          setNote(`🧠 כתובת מהזיכרון (${mem.label}): ${mem.addr}`);
          await recalc(true);
          return;
        }
      }

      // 2) חיפוש כתובת ברשת/גוגל (אוטומטית אם הכותרת נשמעת כמו מקום אמיתי, או ידנית בלחיצה על 🔎)
      if (!forceOnline && !looksLikeSearchableVenue(titleVal, form.elements["description"]?.value || "")) return;
      const myLookupReq = ++reqId;
      setNote(`🔍 מחפש כתובת ל״${queryForLookup}״…`);
      const found = await resolveVenueOnline(queryForLookup, { force: forceOnline });
      if (myLookupReq !== reqId) return;
      if (!found || !found.addr) {
        if (forceOnline) setNote("ℹ️ לא נמצאה כתובת מדויקת – ניתן להקליד עיר או רחוב");
        else setNote("");
        return;
      }
      if (!forceOnline && (addrInput.value || "").trim()) return;
      addrInput.value = found.addr;
      await recalc(true);
    }

    if (titleInput) {
      titleInput.addEventListener("input", () => {
        clearTimeout(titleDebounce);
        if ((addrInput.value || "").trim() || userClearedAddr) return;
        // מהזיכרון – מיידי; מרשת – אחרי השהיה קצרה בסיום הקלדה
        const t = (titleInput.value || "").trim();
        const mem = t.length >= 3 ? lookupRememberedAddress(t, ownerInput?.value) : null;
        if (mem?.addr) {
          titleDebounce = setTimeout(() => tryAutoFillFromTitle(false), 350);
        } else {
          titleDebounce = setTimeout(() => tryAutoFillFromTitle(false), 1100);
        }
      });
      titleInput.addEventListener("blur", () => {
        clearTimeout(titleDebounce);
        tryAutoFillFromTitle(false);
      });
    }
    if (lookupBtn) {
      lookupBtn.onclick = () => {
        userClearedAddr = false;
        tryAutoFillFromTitle(true);
      };
    }

    $("#travelSavePlace").onclick = () => {
      const a = (addrInput.value || "").trim();
      if (!a) return;
      const defaultName = (titleInput?.value || "").trim();
      const n = window.prompt("שם למיקום (למשל: ציפורניים, הורים, מספרה):", defaultName);
      if (n) {
        savePlace(n, a);
        rememberAddress(n, a, ownerInput?.value);
        renderChips();
      }
    };
    $("#travelHomeSave").onclick = () => {
      setHome($("#travelHomeInput").value);
      $("#travelHomeBox").classList.add("hidden");
      renderChips();
      if ((addrInput.value || "").trim()) recalc(true);
    };
    $("#travelClear").onclick = () => { userClearedAddr = true; addrInput.value = ""; setMin(0); setNote(""); };

    // --- אתחול ערכים ---
    ctx.apply = (ev) => {
      userClearedAddr = false;
      addrInput.value = ev ? getLocation(ev) : (addrInput.value || "");
      setMin(ev?.travelToMinutes || 0, { bump: false });
      setRound(ev ? ev.isRoundTrip !== false && (ev.isRoundTrip === true || ev.travelFromMinutes > 0) : true);
      setNote("");
      $("#travelHomeBox").classList.add("hidden");
      renderChips();
      if (!ev && !addrInput.value && (titleInput?.value || "").trim()) {
        setTimeout(() => tryAutoFillFromTitle(false), 100);
      }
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
    "גני תקווה", "אזור", "בית דגן", "מקווה ישראל", "מקוה ישראל", "עתלית", "חוף כרמל", "דור", "מגדיאל", "נתניה",
    "חריש", "פרדס חנה כרכור", "כרכור", "יהוד מונוסון", "נתב\"ג", "נתבג", "נמל התעופה בן גוריון"
  ];
  const CITY_RES = Array.from(new Set(CITIES))
    .sort((a, b) => b.length - a.length)
    .map((c) => ({ c, re: new RegExp(`(^|[\\s,(\\-–/])[בלמהו]{0,2}${c.replace(/[-\s]/g, "[\\s-]")}(?=$|[\\s,.)!?\\-–:;/])`) }));
  const REMOTE_RE = /(זום|zoom|אונליין|online|טלפונית|שיחת\s*וידאו|שיחת\s*טלפון|להתקשר\s*ל|טלפון\s*ל|וואטסאפ|whatsapp|teams|google\s*meet|וירטואלי)/i;

  // =====================================================================
  //  זיכרון כתובות חכם (למידה אוטומטית מכל אירוע/משימה + סנכרון Firebase)
  //  לדוגמה: "ציפורניים לננה" -> "ישראל שמיט 5 חריש" יזכור גם "ציפורניים"
  //  וגם חיפוש אוטומטי בגוגל/רשת כשיש שם של מקום אמיתי בלי כתובת!
  // =====================================================================
  const STOP_SOLO_PLACE_KEYS = new Set([
    "פגישה", "פגישת", "תור", "נסיעה", "לנסוע", "ללכת", "אירוע", "משימה", "סידור", "סידורים",
    "קניות", "רופא", "בדיקה", "בדיקת", "חתונה", "יום הולדת", "ארוחה", "ארוחת", "מסעדה", "קפה",
    "לימוד", "ללמוד", "שיעור", "אימון", "כושר", "ספורט", "עבודה", "בית", "הבית", "ננה", "בנימין",
    "לננה", "לבנימין", "משותף", "איסוף", "הקפצה", "ביקור", "קפיצה", "תזכורת", "שיחה"
  ]);

  const NON_TRAVEL_HOME_RE = /^(מקלחת|שינה|שטיפת\s*(ה)?כלים|לשטוף\s*(את\s*)?(ה)?כלים|כביסה|לתלות\s*כביסה|לקפל\s*כביסה|הפעלת\s*מכונה|לנקות|ניקיון|סידור\s*(ה)?בית|לסדר\s*(את\s*)?(ה)?(בית|חדר|ארון|מטבח)|בישול|הכנת\s*אוכל|להכין\s*אוכל|ארוחת\s*(בוקר|צהריים|ערב)|קקי|תשלום|לשלם|העברת\s*כסף|להעביר\s*כסף|כתיבת|לכתוב|לקרוא|קריאה|ללמוד\s*(גמרא|תורה|קודש)|לימוד\s*(גמרא|תורה|קודש)|מנוחה|שנ״צ|שנצ)(\s|$)/i;

  const VENUE_HINT_RE = /(קניון|איקאה|ikea|סינמה\s*סיטי|יס\s*פלאנט|בית\s*(ה)?חולים|מרכז\s*רפואי|איכילוב|שיבא|תל\s*השומר|בלינסון|בילינסון|אסף\s*הרופא|שמיר|וולפסון|קפלן|הדסה|שערי\s*צדק|רמב״ם|רמבם|סורוקה|מאיר|לניאדו|מעייני\s*הישועה|אסותא|קופת\s*חולים|מרפאת|מכון\s+|אולם\s+|גני\s*אירועים|מסעדת\s+|קפה\s+|פארק\s+|חוף\s+|נמל\s+|נתב״ג|נתב"ג|נתבג|טרמינל|תחנת\s*רכבת|סניף\s+|דואר\s+|משרד\s*הפנים|רשות\s*האוכלוסין|ביטוח\s*לאומי|משרד\s*הרישוי|מוסך\s+|מספרת\s+|סטודיו\s+|הולמס\s*פלייס|פרופיט|קאנטרי\s+|אצטדיון|היכל\s+|תיאטרון|מוזיאון|ספארי|גן\s*חיות|מלון\s+|צימר\s+|ישיבת\s+|בית\s*כנסת|אוניברסיטת|מכללת|נסיעה\s+ל|לנסוע\s+ל|להגיע\s+ל)/i;

  const GENERIC_VENUE_WORDS = new Set([
    "בית", "חולים", "החולים", "מרכז", "רפואי", "קניון", "קופת", "מרפאת", "מרפאה", "סניף",
    "מסעדת", "מסעדה", "קפה", "אולם", "אירועים", "גני", "פארק", "חוף", "מלון", "מוסך",
    "מספרת", "מספרה", "סטודיו", "מכון", "תחנת", "רכבת", "דואר", "בנק", "נסיעה", "לנסוע",
    "ללכת", "להגיע", "תור", "פגישה", "ביקור", "אצל", "של", "עם", "לננה", "לבנימין"
  ]);

  const ACTION_PREFIX_RE = /^\s*(תור\s+ל|תור\s+אצל|תור\s+ב|נסיעה\s+ל|נסיעה\s+אל|לנסוע\s+ל|לנסוע\s+אל|ללכת\s+ל|ללכת\s+אצל|להגיע\s+ל|לקפוץ\s+ל|ביקור\s+ב|ביקור\s+אצל|איסוף\s+מ|הקפצה\s+ל|פגישה\s+ב|פגישה\s+עם|פגישה\s+אצל)\s*/i;

  function stripPunctAndTime(raw) {
    return String(raw || "")
      .replace(/\b([01]?\d|2[0-3]):[0-5]\d\b/g, " ")
      .replace(/[()[\]{}"'״׳!?.,;:•|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function cleanPlacePhrase(raw) {
    return stripPunctAndTime(raw).replace(ACTION_PREFIX_RE, "").trim();
  }

  function stripOwnerWords(phrase) {
    return String(phrase || "")
      .replace(/\s+(לננה|של\s+ננה|עם\s+ננה|עבור\s+ננה|לבנימין|של\s+בנימין|עם\s+בנימין|עבור\s+בנימין|לנו|שלי|שלו|שלה)\s*$/i, "")
      .replace(/^(לננה|לבנימין)\s+/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isUsablePlaceAlias(k) {
    const clean = norm(k);
    if (!clean || clean.length < 3) return false;
    const words = clean.split(" ").filter(Boolean);
    if (words.length === 1 && STOP_SOLO_PLACE_KEYS.has(words[0])) return false;
    if (words.every((w) => STOP_SOLO_PLACE_KEYS.has(w))) return false;
    return true;
  }

  function extractPlaceKeys(title) {
    const rawClean = stripPunctAndTime(title);
    const full = cleanPlacePhrase(title);
    const core = stripOwnerWords(full);
    const out = [];
    for (const candidate of [rawClean, full, core]) {
      const n = norm(candidate);
      if (isUsablePlaceAlias(n) && !out.includes(n)) out.push(n);
    }
    return out;
  }

  function readLearnedMap() {
    const local = readLS(LS_LEARNED, {});
    const cloud = stateObj()?.settings?.learnedPlaces;
    const merged = { ...(local && typeof local === "object" ? local : {}) };
    if (cloud && typeof cloud === "object") {
      Object.entries(cloud).forEach(([id, item]) => {
        if (!item || !item.addr) return;
        if (!merged[id] || (Number(item.updatedAt) || 0) >= (Number(merged[id].updatedAt) || 0)) {
          merged[id] = item;
        }
      });
    }
    return merged;
  }

  function syncLearnedFromCloud(cloudObj) {
    if (!cloudObj || typeof cloudObj !== "object") return;
    const merged = readLearnedMap();
    writeLS(LS_LEARNED, merged);
  }

  function getLearnedPlaces() {
    return Object.values(readLearnedMap())
      .filter((x) => x && x.addr && x.label)
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }

  function makePlaceId(keyStr) {
    let h = 5381;
    const s = norm(keyStr);
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
    return "pl_" + (h >>> 0).toString(36);
  }

  /** לומד ושומר כתובת לאירוע/משימה (גם מקומית וגם בענן settings/learnedPlaces) */
  function rememberAddress(title, addr, owner) {
    const cleanAddr = String(addr || "").trim();
    const rawTitle = String(title || "").trim();
    if (!cleanAddr || !rawTitle || REMOTE_RE.test(rawTitle)) return null;
    // אם הכותרת זהה ממש לכתובת – אין מה ללמוד ככינוי
    if (norm(rawTitle) === norm(cleanAddr)) return null;
    const aliases = extractPlaceKeys(rawTitle);
    if (!aliases.length) return null;

    const primaryKey = aliases[aliases.length - 1]; // המפתח המזוקק (למשל "ציפורניים")
    const id = makePlaceId(primaryKey);
    const all = readLearnedMap();
    const prev = all[id];
    const mergedAliases = Array.from(new Set([...(Array.isArray(prev?.aliases) ? prev.aliases : []), ...aliases]));
    const label = cleanPlacePhrase(rawTitle) || rawTitle;
    const entry = {
      id,
      label: label.slice(0, 60),
      aliases: mergedAliases.slice(0, 8),
      addr: cleanAddr,
      owner: owner || stateObj()?.currentUser || "shared",
      updatedAt: Date.now()
    };
    all[id] = entry;
    writeLS(LS_LEARNED, all);
    const S = stateObj();
    if (S && S.settings) {
      S.settings.learnedPlaces = { ...(S.settings.learnedPlaces || {}), [id]: entry };
    }
    try {
      if (dbObj() && typeof set === "function" && typeof ref === "function") {
        set(ref(db, `settings/learnedPlaces/${id}`), entry).catch(() => {});
      }
    } catch {}
    return entry;
  }

  function forgetAddress(queryOrId) {
    const q = norm(queryOrId);
    if (!q) return null;
    const all = readLearnedMap();
    let target = all[queryOrId] || null;
    if (!target) {
      target = Object.values(all).find((it) =>
        it && (norm(it.label) === q || (it.aliases || []).some((a) => norm(a) === q) || norm(it.label).includes(q))
      ) || null;
    }
    if (!target) return null;
    delete all[target.id];
    writeLS(LS_LEARNED, all);
    const S = stateObj();
    if (S?.settings?.learnedPlaces) delete S.settings.learnedPlaces[target.id];
    try {
      if (dbObj() && typeof set === "function" && typeof ref === "function") {
        set(ref(db, `settings/learnedPlaces/${target.id}`), null).catch(() => {});
      }
    } catch {}
    return target;
  }

  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function phraseAppearsIn(hay, needle) {
    const h = norm(hay), n = norm(needle);
    if (!h || !n) return false;
    if (h === n) return true;
    const re = new RegExp(`(^|[\\s,(\\-–/])[בלמהו]?${escapeRe(n)}(?=$|[\\s,.)!?\\-–:;/])`, "i");
    return re.test(h);
  }

  /** מחפש כתובת שמורה בזיכרון (1. learnedPlaces, 2. צ'יפים שמורים, 3. היסטוריית אירועים ביומן) */
  function lookupRememberedAddress(title, owner) {
    const raw = String(title || "").trim();
    if (!raw || REMOTE_RE.test(raw)) return null;
    const qKeys = extractPlaceKeys(raw);
    const cleanFull = norm(cleanPlacePhrase(raw));
    const list = getLearnedPlaces();

    // א. התאמה מדויקת לכינוי שנלמד (עם עדיפות לאותו owner)
    let best = null;
    let bestScore = 0;
    for (const item of list) {
      const aliases = Array.isArray(item.aliases) ? item.aliases : [norm(item.label)];
      let sc = 0;
      for (const al of aliases) {
        if (!al) continue;
        if (qKeys.includes(al) || cleanFull === al) sc = Math.max(sc, 100 + al.length);
        else if (al.length >= 4 && phraseAppearsIn(cleanFull || raw, al)) sc = Math.max(sc, 70 + al.length);
      }
      if (sc > 0) {
        if (owner && item.owner && item.owner === owner) sc += 8;
        if (sc > bestScore) { bestScore = sc; best = item; }
      }
    }
    if (best) return { addr: best.addr, label: best.label, source: "learned" };

    // ב. צ'יפים שמורים ידנית (LS_PLACES, למשל "הורים")
    for (const p of getPlaces()) {
      if (!p?.name || !p?.addr) continue;
      if (phraseAppearsIn(cleanFull || raw, p.name)) {
        return { addr: p.addr, label: p.name, source: "saved_place" };
      }
    }

    // ג. סריקת היסטוריית אירועים קיימים ביומן שיש להם כתובת מפורשת
    if (qKeys.length) {
      const eventsByDay = stateObj()?.cache?.events || {};
      const dayKeys = Object.keys(eventsByDay).sort().reverse();
      for (const dk of dayKeys) {
        const dayObj = eventsByDay[dk] || {};
        for (const ev of Object.values(dayObj)) {
          if (!ev || ev.isDefault) continue;
          const evLoc = getLocation(ev);
          if (!evLoc || ev.travelAuto && !ev.address) continue;
          const evKeys = extractPlaceKeys(ev.title || "");
          if (evKeys.some((k) => qKeys.includes(k))) {
            return { addr: evLoc, label: ev.title || evLoc, source: "history" };
          }
        }
      }
    }
    return null;
  }

  function isDefinitelyNonTravelTask(title, desc) {
    const t = String(title || "").trim();
    const full = [t, desc].filter(Boolean).join(" ").trim();
    if (!t || REMOTE_RE.test(full)) return true;
    if (NON_TRAVEL_HOME_RE.test(t) && !VENUE_HINT_RE.test(full)) return true;
    return false;
  }

  function looksLikeSearchableVenue(title, desc) {
    const full = [title, desc].filter(Boolean).join(" ").trim();
    if (!full || isDefinitelyNonTravelTask(title, desc)) return false;
    if (VENUE_HINT_RE.test(full)) return true;
    // ביטוי כמו "אצל ד״ר כהן בחולון" או "פגישה ב<מקום>" עם עיר או 2+ מילים ייחודיות
    if (/(?:ב-|ב|אצל\s+|לנסוע\s+ל|נסיעה\s+ל)[א-ת0-9"״׳]{3,}\s+[א-ת]{3,}/.test(full)) {
      const cleaned = cleanPlacePhrase(title);
      if (cleaned.split(/\s+/).length >= 2 && !/^(ללמוד|לסדר|לנקות|להכין|לשלם|לבדוק|לכתוב|לקרוא)\b/.test(cleaned)) {
        return true;
      }
    }
    return false;
  }

  function distinctiveVenueTokens(q) {
    return cleanPlacePhrase(q)
      .replace(/[-\/]/g, " ")
      .split(/\s+/)
      .map((w) => w.replace(/^[בלמהו](?=[א-ת]{3,})/, "").toLowerCase())
      .filter((w) => w.length >= 3 && !GENERIC_VENUE_WORDS.has(w) && !CITIES.some((c) => c.replace(/-/g, " ") === w));
  }

  /** חיפוש מקום/עסק אמיתי בישראל (Photon מאומת שם ייחודי -> גיבוי חיפוש גוגל/רשת דרך GihariAgent) */
  async function resolveVenueOnline(rawQuery, { force = false } = {}) {
    const cleanQ = stripOwnerWords(cleanPlacePhrase(rawQuery)) || String(rawQuery || "").trim();
    if (!cleanQ || cleanQ.length < 2) return null;
    if (!force && isDefinitelyNonTravelTask(cleanQ, "")) return null;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return null;

    const cacheKey = norm(cleanQ);
    const vCache = readLS(LS_VENUE_CACHE, {});
    if (vCache[cacheKey] && (Date.now() - (vCache[cacheKey].ts || 0) < 30 * 86400 * 1000)) {
      return vCache[cacheKey].addr ? { addr: vCache[cacheKey].addr, source: "venue_cache" } : null;
    }

    const distTokens = distinctiveVenueTokens(cleanQ);
    const mentionedCity = detectCityInText(cleanQ)?.name || "";

    // 1) בדיקה ב-Photon ישראל – מתקבל רק עבור מוסד/עסק אמיתי (לא סתם רחוב/תחנת אוטובוס!) ורק אם השם הייחודי מופיע בתוצאה
    try {
      const j = await fetchJson(
        `https://photon.komoot.io/api/?q=${encodeURIComponent(cleanQ)}&lat=31.973&lon=34.7925&limit=6`,
        5000
      );
      const il = (j?.features || []).filter((f) => String(f?.properties?.countrycode || "").toUpperCase() === "IL");
      for (const f of il) {
        const p = f?.properties || {};
        if (p.osm_key === "highway" || p.osm_value === "bus_stop") continue; // לעולם לא להחזיר רחוב אקראי (כמו "רחוב איכילוב בפתח תקווה") או תחנת אוטובוס במקום מוסד!
        const pName = norm(p.name || "");
        const pCity = String(p.city || p.town || p.village || "").trim();
        if (mentionedCity && pCity && !pCity.includes(mentionedCity) && !pName.includes(norm(mentionedCity))) continue;
        const tokenMatched = distTokens.length === 0
          ? Boolean(pName && pName.includes(norm(cleanQ)))
          : distTokens.every((tk) => pName.includes(tk));
        if (!tokenMatched) continue;
        const parts = [
          p.name,
          p.street ? (p.housenumber ? `${p.street} ${p.housenumber}` : p.street) : "",
          pCity || mentionedCity
        ].filter(Boolean);
        const dedupParts = [];
        parts.forEach((pt) => { if (!dedupParts.some((x) => x.includes(pt))) dedupParts.push(pt); });
        const formatted = dedupParts.join(", ");
        if (formatted && (pCity || mentionedCity || p.street)) {
          const coords = f?.geometry?.coordinates;
          if (Array.isArray(coords) && coords.length >= 2) {
            const geo = readLS(LS_GEO, {});
            geo[norm(formatted)] = { lat: Number(coords[1]), lon: Number(coords[0]) };
            writeLS(LS_GEO, geo);
          }
          vCache[cacheKey] = { addr: formatted, ts: Date.now() };
          writeLS(LS_VENUE_CACHE, vCache);
          return { addr: formatted, source: "photon" };
        }
      }
    } catch {}

    // 1.5) חיפוש ב-Nominatim ישראל למוסדות/עסקים בלבד (לא רחובות!)
    try {
      const wait = Math.max(0, 1100 - (Date.now() - lastGeoAt));
      if (wait) await new Promise((r) => setTimeout(r, wait));
      lastGeoAt = Date.now();
      const nomArr = await fetchJson(
        `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&namedetails=1&limit=4&accept-language=he&countrycodes=il&q=${encodeURIComponent(cleanQ)}`,
        6000
      );
      if (Array.isArray(nomArr)) {
        for (const item of nomArr) {
          if (!item || item.category === "highway" || item.type === "bus_stop") continue;
          const ad = item.address || {};
          const nd = item.namedetails ? Object.values(item.namedetails).join(" ") : "";
          const hay = norm(`${item.name || ""} ${nd}`);
          const cityFound = String(ad.city || ad.town || ad.village || ad.municipality || "").trim();
          if (mentionedCity && cityFound && !cityFound.includes(mentionedCity) && !hay.includes(norm(mentionedCity))) continue;
          const tokenOk = distTokens.length === 0
            ? hay.includes(norm(cleanQ))
            : distTokens.every((tk) => hay.includes(tk));
          if (!tokenOk) continue;
          const road = String(ad.road || ad.pedestrian || "").trim();
          const num = String(ad.house_number || "").trim();
          const streetPart = road ? (num ? `${road} ${num}` : road) : "";
          const placeTitle = String(item.name || "").trim();
          const parts = [streetPart || placeTitle, cityFound || mentionedCity].filter(Boolean);
          const formatted = parts.join(", ");
          if (formatted && (cityFound || mentionedCity || streetPart)) {
            if (Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lon))) {
              const geo = readLS(LS_GEO, {});
              geo[norm(formatted)] = { lat: Number(item.lat), lon: Number(item.lon) };
              writeLS(LS_GEO, geo);
            }
            vCache[cacheKey] = { addr: formatted, ts: Date.now() };
            writeLS(LS_VENUE_CACHE, vCache);
            return { addr: formatted, name: placeTitle || cleanQ, source: "nominatim_venue" };
          }
        }
      }
    } catch {}

    // 2) חיפוש חי בגוגל/רשת + חילוץ כתובת מאומתת בישראל דרך GihariAgent (כולל קואורדינטות ויקיפדיה + Gemini)
    try {
      if (typeof window !== "undefined" && typeof window.GihariAgent?.resolvePlaceAddress === "function") {
        const resolved = await window.GihariAgent.resolvePlaceAddress(cleanQ);
        if (resolved && resolved.address) {
          if (resolved.coords && Number.isFinite(resolved.coords.lat) && Number.isFinite(resolved.coords.lon)) {
            const geo = readLS(LS_GEO, {});
            geo[norm(resolved.address)] = { lat: Number(resolved.coords.lat), lon: Number(resolved.coords.lon) };
            writeLS(LS_GEO, geo);
          }
          vCache[cacheKey] = { addr: resolved.address, ts: Date.now() };
          writeLS(LS_VENUE_CACHE, vCache);
          return { addr: resolved.address, name: resolved.name || cleanQ, source: "web_search" };
        }
      }
    } catch {}

    return null;
  }

  /** פותר כתובת לאירוע ללא כתובת: 1) זיכרון כתובות שנלמדו 2) מקום/עסק מחיפוש ברשת 3) עיר מפורשת בטקסט */
  async function resolvePlaceForEvent({ title, description = "", owner = null, allowOnline = true } = {}) {
    const t = String(title || "").trim();
    if (!t || isDefinitelyNonTravelTask(t, description)) return null;

    // 1) זיכרון כתובות ("ציפורניים" -> "ישראל שמיט 5 חריש")
    const mem = lookupRememberedAddress(t, owner);
    if (mem?.addr) return { addr: mem.addr, label: mem.label, source: "memory" };

    // 2) אם הכותרת מציינת מקום/מוסד/עסק ספציפי – נחפש את כתובתו המדויקת ברשת
    if (allowOnline && looksLikeSearchableVenue(t, description)) {
      const online = await resolveVenueOnline([t, description].filter(Boolean).join(" "));
      if (online?.addr) return { addr: online.addr, label: online.name || t, source: "web_lookup" };
    }

    // 3) עיר מפורשת בטקסט (למשל "חתונה בראשון לציון")
    const text = [t, description].filter(Boolean).join(" . ");
    for (const { c, re } of CITY_RES) {
      if (re.test(text)) return { addr: c.replace(/-/g, " "), label: c, source: "city_text" };
    }
    return null;
  }

  function getTitleAndDesc(ev) {
    return [ev?.title, ev?.description].filter(Boolean).join(" . ");
  }

  /** @returns {{addr:string, source:"location"|"memory"|"text"}|null} */
  function extractDestination(ev) {
    const loc = getLocation(ev);
    if (loc) return { addr: loc, source: "location" };
    const text = getTitleAndDesc(ev);
    if (!text || REMOTE_RE.test(text)) return null;
    const mem = lookupRememberedAddress(ev?.title || "", ev?.owner);
    if (mem?.addr) return { addr: mem.addr, source: "memory" };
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
      let dest = extractDestination(ev);
      let resolvedOnlineAddr = "";
      if (!dest && looksLikeSearchableVenue(ev.title, ev.description)) {
        try {
          const online = await resolveVenueOnline([ev.title, ev.description].filter(Boolean).join(" "));
          if (online?.addr) {
            dest = { addr: online.addr, source: "web_lookup" };
            resolvedOnlineAddr = online.addr;
          }
        } catch {}
      }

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
      const evForPlan = resolvedOnlineAddr ? { ...ev, location: resolvedOnlineAddr } : ev;
      try { plan = await computePlan(dk, evForPlan, ev._id || rawId); } catch { continue; }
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
      if (!getLocation(ev)) {
        patch.location = plan.dest.addr;
        if (resolvedOnlineAddr || plan.dest.source === "memory") patch.address = plan.dest.addr;
      }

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
    autoPlanDay, autoPlanRange, previewTravel, needsHome: () => _needsHome && !getHomeAddr(),
    rememberAddress, forgetAddress, getLearnedPlaces, lookupRememberedAddress,
    resolveVenueOnline, resolvePlaceForEvent, looksLikeSearchableVenue, syncLearnedFromCloud
  };
})();
