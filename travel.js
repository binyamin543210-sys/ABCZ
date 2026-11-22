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
  async function geocode(addr) {
    const key = norm(addr);
    const geo = readLS(LS_GEO, {});
    if (geo[key]) return geo[key];
    // כבוד למגבלת Nominatim: בקשה לשנייה
    const wait = Math.max(0, 1100 - (Date.now() - lastGeoAt));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    lastGeoAt = Date.now();
    const data = await fetchJson(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=he&countrycodes=il&q=${encodeURIComponent(addr)}`
    );
    if (!Array.isArray(data) || !data[0]) throw new Error("not found");
    const pt = { lat: Number(data[0].lat), lon: Number(data[0].lon) };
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

  window.BNTravel = {
    PRESETS, initForm, buildFields, estimate, findOrigin, getHome, setHome, getPlaces, savePlace, fmt, learn,
    getLocation,
    totalMinutes: (ev) => (Number(ev?.travelToMinutes) || 0) + (Number(ev?.travelFromMinutes) || 0)
  };
})();
