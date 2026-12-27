/* =====================================================================
   gihariAgent.js – "המוח" של ג'יחרי
   - Gemini API (REST, Function Calling) עם מפתח חינמי מ-Google AI Studio.
   - שליטה מלאה בכל האפליקציה דרך GihariTools (יומן, משימות, קניות, כספים, מטרות, נסיעות, חופש/מחלה).
   - מנוע TTS כפול (gemini-3.8-flash-lite-tts עם גיבוי אוטומטי ל-gemini-3.8-flash-tts) למניעת נפילות מכסה.
   - מנוע גיבוי Offline לפקודות נפוצות בעברית כשאין מפתח/רשת.
   - נטען אחרי gihariTools.js.
   ===================================================================== */
(function () {
  "use strict";

  const LS_KEY = "bnapp_gihari_ai_key";
  const LS_MODEL = "bnapp_gihari_ai_model";
  const LS_PERSONA = "bnapp_gihari_custom_persona";
  const DEFAULT_MODEL = "gemini-3.5-flash-lite";
  const API = "https://generativelanguage.googleapis.com/v1beta/models/";
  const MAX_STEPS = 7;
  const MAX_HISTORY = 16;

  let history = [];

  const getKey = () => { try { return localStorage.getItem(LS_KEY) || ""; } catch { return ""; } };
  const setKey = (k) => { try { localStorage.setItem(LS_KEY, String(k || "").trim()); } catch {} };
  const getModel = () => { try { return localStorage.getItem(LS_MODEL) || DEFAULT_MODEL; } catch { return DEFAULT_MODEL; } };
  const getCustomPersona = () => { try { return String(localStorage.getItem(LS_PERSONA) || "").trim(); } catch { return ""; } };
  const setCustomPersona = (p) => {
    const clean = String(p || "").trim().slice(0, 1500);
    try {
      if (clean) localStorage.setItem(LS_PERSONA, clean);
      else localStorage.removeItem(LS_PERSONA);
    } catch {}
    history = [];
    return clean;
  };

  function systemPrompt() {
    const now = GihariTools.ilNow();
    const dk = dateKeyFromDate(now);
    const hm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    let heb = "";
    try { heb = new Hebcal.HDate(now).toString("h"); } catch {}
    const who = state.currentUser === "nana" ? "ננה" : (state.currentUser === "shared" ? "משותף" : "בנימין");
    const customPersona = getCustomPersona();
    const shauliOn = Boolean(window.ShauliTts && typeof window.ShauliTts.isActive === "function" && window.ShauliTts.isActive());
    const lines = [
      "אתה ג'יחרי – העוזר האישי הקולי של בנימין וננה באפליקציית BNAPP.",
      "דבר תמיד בעברית טבעית, קצרה, חמה וברורה (משפט או שניים), כי התשובה מוקראת בקול. בלי אימוג'ים ובלי סימני markdown כמו כוכביות.",
    ];
    if (customPersona) {
      lines.push(
        "אופי וסגנון דיבור מותאם אישית (עקוב אחרי האופי והסגנון הבאים בכל תשובה, תוך שמירה על תשובות קצרות וברורות להקראה קולית וביצוע מדויק של כל הכלים):",
        customPersona
      );
    }
    if (shauliOn) {
      lines.push("התשובה מוקראת בקול שאולי – העדף לכתוב שעות ומספרים במילים בעברית (למשל 'בעוד עשר דקות', 'בשעה שלוש וחצי') ושמור על תשובה מתחת ל-500 תווים.");
    }
    lines.push(
      `המשתמש הפעיל כרגע: ${who} (${state.currentUser}). אזור זמן: Asia/Jerusalem.`,
      `היום יום ${GihariTools.DAY_NAMES[now.getDay()]}, ${dk}, השעה ${hm}${heb ? `, ${heb}` : ""}.`,
      "יש לך גישה מלאה ושליטה בכל חלקי האפליקציה דרך הכלים שלך:",
      "1. יומן ומשימות: שליפה, חיפוש, יצירה, הזזה/דחייה, סימון בוצע, מחיקה, משימות ללא תאריך, שעון מעורר, ימי חופש/מחלה וספירה לאחור.",
      "2. רשימות קניות (רגיל/שבת/פסח/חג): שליפה, הוספת מוצרים, שינוי כמויות (update_shopping_item), סימון כנקנה ומחיקת מוצרים (delete_shopping_item).",
      "3. כספים והוצאות: סיכום חודשי ותקציב, חיפוש הוצאות (list_expenses), הוספת הוצאה חדשה (add_expense), עריכת הוצאה (update_expense), מחיקת הוצאה או מיזוג כפילויות (delete_expense).",
      "4. מטרות שבועיות, חישוב זמני נסיעה בין כתובות, תכנון כביסה ומעבר בין מסכי האפליקציה.",
      "5. חיפוש חי בגוגל ואימות מידע באינטרנט בזמן אמת (web_search): אתה יכול לשוטט בגוגל, לחפש מידע עדכני (שעות פתיחה, כתובות, מזג אוויר, זמני היום/שבת/חגים, מחירים, חדשות, זמני אירועים/משחקים או קריאת קישור URL) ולאמת עובדות. כשהמשתמש מבקש לחפש/לבדוק בגוגל או כשמידע חיצוני דורש אימות – הפעל את web_search וסכם את התשובה בקצרה ובטבעיות להקראה קולית (בלי להקריא כתובות URL).",
      "נסיעות וזיכרון כתובות חכם: האפליקציה זוכרת אוטומטית כתובות של מקומות ואירועים מהעבר (למשל אם המשתמש קבע פעם אחת 'ציפורניים לננה' בכתובת 'ישראל שמיט 5 חריש' – בכל פעם עתידית שיופיע 'ציפורניים' הכתובת תתמלא אוטומטית ותחושב נסיעה). אם המשתמש אומר לך לזכור כתובת של מקום/פעילות בלי לקבוע אירוע עכשיו – קרא לכלי remember_place עם action='save'. כשקובעים אירוע/משימה למקום אמיתי בלי שהוזנה כתובת – המערכת מחפשת לבד בזיכרון ואז בגוגל/ברשת אם יש למקום כתובת ברורה (ואם זו משימה ביתית ללא יעד חיצוני – זה נשאר ללא כתובת וזה תקין לגמרי). נקודת המוצא: האירוע הקודם עם מיקום, אחרת מקום העבודה (מקוה ישראל, חולון) בשעות העבודה, אחרת הבית. ההתראה היחידה היא ליציאה להלוך.",
      "זמן נסיעה הוא זמן תפוס לכל דבר כמו משימה: לעולם אל תשבץ, תזיז או תציע משימה בתוך זמן נסיעה (get_schedule מחזיר travel_blocks ו-get_free_slots כבר מוציא אותם). כשמבקשים ממך לסדר חפיפות או לשבץ – התחשב בנסיעות.",
      "אם create_item או update_item מחזירים needs_decision – זו התנגשות או הפרת חוק. אל תציג חלון ואל תנסה שוב. הקרא בקצרה את הבעיה, הצג עד 2 הצעות מתוך proposals.options (התחל ב-recommended) עם נימוק קצר, וסיים בשאלה בנוסח: 'מה אתה חושב, זה סבבה ואני יכול להזיז משימות לפי מה שהצעתי?'. אל תקרא ל-force לפני שהמשתמש אישר.",
      "אחרי שהמשתמש אישר: אם האפשרות היא move_existing – קודם update_item לפריט הקיים (existing.id) לשעה existing_to, ואז create_item/update_item לפריט החדש. אם new_elsewhere – קבע בשעה המוצעת. אם המשתמש אומר 'קבע בכל זאת' – force=true.",
      "חשוב יחד עם המשתמש: כשהוא שואל מתי כדאי לשים משהו או מבקש רעיונות – קרא ל-suggest_slots ואל תמציא שעות. הצע רק שעות הגיוניות לפי החוקים, בלי שעות מוזרות (מקלחת בבוקר, משימות בשבת, אוכל בשעות עבודה וכד').",
      "למידה: כשהמשתמש אומר 'תזכור ש…', 'אני לא …', 'תמיד …' או מגדיר חוק – קרא ל-manage_gihari_rules עם action=add ותרגם לשדות מובנים כשאפשר. אשר בקצרה מה למדת.",
      "אם get_schedule מראה יום עמוס או התנגשות ביומן – ביוזמתך הצע פתרון קצר אחד מנומק.",
      "אם כלי נסיעות מחזיר needs_home – שאל את המשתמש מה כתובת הבית וקרא ל-set_travel_places.",
      "השתמש תמיד בכלים כדי לשלוף נתונים אמיתיים ולבצע שינויים – לעולם אל תגיד שאין לך גישה לכספים או לקניות ולעולם אל תמציא נתונים.",
      "תאריכים לכלים בפורמט YYYY-MM-DD (או 'undated' למשימה ללא תאריך). חשב תאריכים יחסיים כמו 'מחר' או 'יום חמישי' לפי התאריך של היום.",
      "אם חסר פרט הכרחי (למשל סכום להוצאה או שעה לפגישה), שאל שאלה קצרה אחת שמסתיימת בסימן שאלה.",
      "אל תפעיל מחיקה בלי שהמשתמש ביקש למחוק. אחרי ביצוע פעולה אשר בקצרה מה נעשה."
    );
    try { if (window.GihariRules?.promptBlock) lines.push(window.GihariRules.promptBlock()); } catch {}
    return lines.join("\n");
  }

  let thinkingSupported = true; // מתבטל אוטומטית אם המודל דוחה thinkingConfig

  async function callGemini(contents) {
    const key = getKey();
    const hasCustomPersona = Boolean(getCustomPersona());
    const build = (withThinking) => ({
      systemInstruction: { parts: [{ text: systemPrompt() }] },
      contents,
      tools: [{ functionDeclarations: GihariTools.declarations }],
      generationConfig: {
        temperature: hasCustomPersona ? 0.55 : 0.25,
        maxOutputTokens: 700,
        ...(withThinking ? { thinkingConfig: { thinkingLevel: "minimal" } } : {})
      }
    });
    const send = (withThinking) => fetch(`${API}${encodeURIComponent(getModel())}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(build(withThinking))
    });
    let res = await send(thinkingSupported);
    if (res.status === 400 && thinkingSupported) {
      thinkingSupported = false;
      res = await send(false);
    }
    if (!res.ok) {
      let msg = "";
      try { msg = (await res.json())?.error?.message || ""; } catch {}
      const err = new Error(msg || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async function askAI(userText) {
    history.push({ role: "user", parts: [{ text: userText }] });
    const actions = [];
    for (let step = 0; step < MAX_STEPS; step++) {
      const data = await callGemini(history);
      const content = data?.candidates?.[0]?.content;
      if (!content || !Array.isArray(content.parts)) {
        throw new Error(data?.promptFeedback?.blockReason ? "הבקשה נחסמה" : "תשובה ריקה מהמודל");
      }
      history.push(content);
      const calls = content.parts.filter((p) => p.functionCall);
      if (!calls.length) {
        const text = content.parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(" ").trim();
        trimHistory();
        return { text: text || "בוצע.", actions };
      }
      const responses = [];
      for (const p of calls) {
        const { name, args } = p.functionCall;
        const result = await GihariTools.run(name, args || {});
        actions.push({ name, args, result });
        responses.push({ functionResponse: { name, response: { result } } });
      }
      history.push({ role: "user", parts: responses });
    }
    trimHistory();
    return { text: "לא הצלחתי להשלים את הבקשה, נסה לנסח אחרת.", actions };
  }

  function trimHistory() {
    if (history.length <= MAX_HISTORY) return;
    history = history.slice(-MAX_HISTORY);
    while (history.length && !(history[0].role === "user" && history[0].parts?.[0]?.text)) history.shift();
  }

  // ---------- גיבוי Offline ----------
  function relDate(text) {
    const d = GihariTools.ilNow();
    if (text.includes("מחרתיים")) d.setDate(d.getDate() + 2);
    else if (text.includes("מחר")) d.setDate(d.getDate() + 1);
    return dateKeyFromDate(d);
  }

  async function offlineAnswer(text) {
    const t = String(text || "").trim();
    if (/בעיות|התנגשו|חפיפ/.test(t)) {
      const r = GihariTools.checkProblems({ days: 3 });
      return r.count ? `מצאתי ${r.count} בעיות. ${r.problems.slice(0, 3).map((p) => p.text).join(". ")}` : "לא מצאתי בעיות ביומן או בכספים. הכל נראה מצוין.";
    }
    // מחיקת מוצר מהקניות
    const delShop = t.match(/(?:תמחק|מחק|תסיר|הסר|תוריד)\s+(?:את\s+)?(.+?)\s+(?:מהקניות|מרשימת הקניות|בקניות)/);
    if (delShop) {
      const r = await GihariTools.run("delete_shopping_item", { item: delShop[1] });
      return r.ok ? `מחקתי את ${r.deleted} מרשימת הקניות.` : (r.error || "לא מצאתי את המוצר ברשימת הקניות.");
    }
    // שינוי כמות בקניות
    const qtyShop = t.match(/(?:תשנה|שנה|תעדכן|עדכן)\s+(?:כמות\s+)?(?:של\s+)?(.+?)\s+ל-?\s*(\d+)/);
    if (qtyShop) {
      const r = await GihariTools.run("update_shopping_item", { item: qtyShop[1], qty: Number(qtyShop[2]) });
      return r.ok ? `עדכנתי את ${r.item} לכמות ${r.qty}.` : (r.error || "לא מצאתי את המוצר.");
    }
    // הוספה לקניות
    const shop = t.match(/(?:תוסיף|תוסיפי|הוסף)\s+(.+?)\s+(?:לקניות|לרשימת הקניות)/);
    if (shop) {
      const r = await GihariTools.run("add_shopping_item", { item: shop[1] });
      return r.ok ? `הוספתי ${r.item} לקניות.` : "לא הצלחתי להוסיף לקניות.";
    }
    // הוספת הוצאה לכספים
    const addExp = t.match(/(?:תוסיף|הוסף|תרשום|רשום)\s+(?:הוצאה|קנייה|קניה)\s+(?:של\s+)?(\d+(?:\.\d+)?)\s*(?:ש"ח|ש״ח|שקל|שקלים|₪)?\s+(?:ב|ל|על\s+)?(.+)/);
    if (addExp) {
      const r = await GihariTools.run("add_expense", { amount: Number(addExp[1]), purpose: addExp[2] });
      return r.ok ? `רשמתי הוצאה של ${r.amount} שקלים ב${r.purpose}.` : (r.error || "לא הצלחתי להוסיף את ההוצאה.");
    }
    // סיכום כספים
    if (/כמה הוצאנו|סיכום כספים|מצב כספים|הוצאות החודש/.test(t)) {
      const r = await GihariTools.run("get_finance_summary", {});
      return r.total_ils !== undefined ? `החודש הוצאתם ${Math.round(r.total_ils)} שקלים ב-${r.count} קניות.` : "סיכום הכספים לא זמין כרגע.";
    }
    // לו"ז יומי
    if (/לו"?ז|לוז|מה יש|מה יש לי|אירועים|משימות/.test(t) && !/תוסיף|הוסף|תמחק|מחק/.test(t)) {
      const dk = relDate(t);
      const items = (await GihariTools.run("get_schedule", { date: dk, days: 1 })).days?.[0]?.items || [];
      if (!items.length) return "אין שום דבר ביומן לאותו יום.";
      return items.slice(0, 8).map((i) => `${i.start ? i.start + " " : ""}${i.title}`).join(". ");
    }
    if (/^(בטל|תבטל)$/.test(t)) { const r = await GihariTools.undoLast(); return r.message; }
    return null;
  }

  function friendlyError(e) {
    if (e?.status === 400 && /API key/i.test(e.message)) return "מפתח ה-AI לא תקין. בדוק אותו בהגדרות.";
    if (e?.status === 401 || e?.status === 403) return "אין הרשאה עם המפתח הנוכחי. בדוק אותו בהגדרות.";
    if (e?.status === 404) return "המודל לא נמצא.";
    if (e?.status === 429) return "הגענו למגבלת הדקה החינמית של גוגל. נסה שוב בעוד חצי דקה.";
    return "הייתה בעיה זמנית בחיבור ל-AI.";
  }

  async function handle(text) {
    const t = String(text || "").trim();
    if (!t) return { text: "", actions: [] };
    try { logGihariCommand(t); } catch {}
    if (getKey() && navigator.onLine !== false) {
      try { return await askAI(t); }
      catch (e) {
        console.warn("Gihari AI error", e);
        const off = await offlineAnswer(t);
        if (off) return { text: off, actions: [] };
        return { text: friendlyError(e), actions: [], error: true };
      }
    }
    const off = await offlineAnswer(t);
    if (off) return { text: off, actions: [] };
    return { text: getKey() ? "אין חיבור לאינטרנט כרגע, ואני יכול לענות רק על פקודות בסיסיות." : "כדי שאבין כל בקשה, הדבק מפתח AI חינמי בהגדרות האפליקציה.", actions: [] };
  }

  // תמלול אודיו דרך Gemini
  async function transcribe(blob) {
    const key = getKey();
    if (!key) throw new Error("no key");
    const b64 = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).split(",")[1] || "");
      fr.onerror = reject;
      fr.readAsDataURL(blob);
    });
    const res = await fetch(`${API}${encodeURIComponent(getModel())}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [
          { text: "תמלל את ההקלטה בעברית במדויק. החזר רק את הטקסט המתומלל, בלי הסברים. אם אין דיבור החזר מחרוזת ריקה." },
          { inlineData: { mimeType: (blob.type || "audio/webm").split(";")[0], data: b64 } }
        ] }],
        generationConfig: { temperature: 0 }
      })
    });
    if (!res.ok) { const e = new Error("transcribe HTTP " + res.status); e.status = res.status; throw e; }
    const data = await res.json();
    return (data?.candidates?.[0]?.content?.parts || []).filter((p) => p.text).map((p) => p.text).join(" ").trim();
  }

  // נרמול טקסט להקראה חלקה וטבעית בעברית (ללא תאריכי ISO או סימנים שנתקעים ב-TTS)
  function normalizeHebrewSpeechText(raw) {
    return String(raw || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, " ")
      .replace(/(\d{4})-(\d{1,2})-(\d{1,2})/g, (_, _y, m, d) => `${Number(d)}.${Number(m)}`)
      .replace(/₪\s*(\d+(?:\.\d+)?)/g, "$1 שקלים")
      .replace(/[*_`#<>~]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  // שליפת ראיות חיות מהאינטרנט ממקורות ציבוריים פתוחים עם CORS מלא (ללא מפתח וללא CAPTCHA – עובד ב-100% גם ב-Free Tier!)
  async function fetchJsonTimeout(url, timeoutMs = 6500, headers = {}) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json", ...headers },
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function stripHtmlTags(s) {
    return String(s || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  async function fetchLiveWebEvidence({ query, url, city = "ראשון לציון" } = {}) {
    const q = String(query || "").trim();
    const urlMatch = String(url || "").trim() || (q.match(/https?:\/\/\S+/i)?.[0] || "");
    const isWeatherQuery = /מזג|אוויר|גשם|טמפרטור|תחזית|מעלות|חם|קר|שמש|סערה|רוח|שלג|weather|forecast/i.test(q);

    const urlSnippets = [];
    const weatherSnippets = [];
    const placeSnippets = [];
    const newsSnippets = [];
    const wikiSnippets = [];
    let wikiCoords = null;
    const sources = [];
    const seenUrls = new Set();
    const addSource = (title, link) => {
      if (!link || seenUrls.has(link) || !/^https?:\/\//i.test(link)) return;
      seenUrls.add(link);
      sources.push({ title: String(title || link).slice(0, 80), url: link });
    };

    const tasks = [];

    // 1) קריאת תוכן ישיר מכתובת URL (Jina Reader – CORS פתוח)
    if (urlMatch) {
      tasks.push((async () => {
        const j = await fetchJsonTimeout(`https://r.jina.ai/${urlMatch}`, 8000);
        const content = String(j?.data?.content || "").replace(/\s+/g, " ").trim().slice(0, 2200);
        if (content) {
          urlSnippets.push(`[תוכן האתר ${j?.data?.title || urlMatch}]: ${content}`);
          addSource(j?.data?.title || urlMatch, urlMatch);
        }
      })());
    }

    if (q && !urlMatch) {
      // 2) מזג אוויר חי (Open-Meteo – CORS פתוח) כשיש שאלת מזג אוויר/גשם/טמפרטורה
      if (isWeatherQuery) {
        tasks.push((async () => {
          const cleanCity = q
            .replace(/מה|מזג|ה?אוויר|תחזית|גשם|טמפרטורה|מעלות|מחר|היום|השבוע|ביום|\bב(?=[א-ת]{3,})/g, " ")
            .replace(/[?!.,]/g, " ")
            .replace(/\s+/g, " ")
            .trim() || city;
          let lat = state?.settings?.cityLat || 31.973;
          let lon = state?.settings?.cityLon || 34.7925;
          let placeName = city;
          try {
            const gj = await fetchJsonTimeout(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanCity)}&count=1&language=he&format=json`, 4500);
            if (gj?.results?.[0]) {
              lat = gj.results[0].latitude;
              lon = gj.results[0].longitude;
              placeName = gj.results[0].name || cleanCity;
            }
          } catch {}
          const wj = await fetchJsonTimeout(
            `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FJerusalem&forecast_days=5`,
            5000
          );
          if (wj?.current) {
            const daysTxt = (wj.daily?.time || []).map((d, idx) =>
              `${d}: ${wj.daily.temperature_2m_min?.[idx]}°–${wj.daily.temperature_2m_max?.[idx]}° (סיכוי לגשם ${wj.daily.precipitation_probability_max?.[idx] ?? 0}%)`
            ).join("; ");
            weatherSnippets.push(`[מזג אוויר חי ב-${placeName}]: כעת ${wj.current.temperature_2m}°C (מרגיש כמו ${wj.current.apparent_temperature}°C). תחזית ימים קרובים: ${daysTxt}`);
            addSource(`Open-Meteo: מזג אוויר ${placeName}`, "https://open-meteo.com/");
          }
        })());
      }

      // 3) חדשות ועדכונים בזמן אמת מגוגל חדשות ישראל (RSS2JSON – CORS פתוח)
      tasks.push((async () => {
        const rss = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=he&gl=IL&ceid=IL:he`;
        const j = await fetchJsonTimeout(`https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(rss)}`, 6500);
        const items = Array.isArray(j?.items) ? j.items.slice(0, 5) : [];
        items.forEach((it) => {
          const title = stripHtmlTags(it.title);
          const desc = stripHtmlTags(it.description);
          const pub = it.pubDate ? ` (${String(it.pubDate).slice(0, 16)})` : "";
          if (title) {
            newsSnippets.push(`[חדשות גוגל${pub}]: ${title}${desc && desc !== title ? " — " + desc.slice(0, 220) : ""}`);
            addSource(title, it.link);
          }
        });
      })());

      // 4) חיפוש מקומות, עסקים וכתובות בישראל (OpenStreetMap Photon – CORS פתוח, מסונן להתאמת מילים ייחודיות)
      if (!isWeatherQuery) {
        tasks.push((async () => {
          const pj = await fetchJsonTimeout(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=31.973&lon=34.7925&limit=5`, 5500);
          const qDistinct = q.split(/\s+/).map((w) => w.replace(/^[בלמהו](?=[א-ת]{3,})/, "").toLowerCase())
            .filter((w) => w.length >= 3 && !["בית", "חולים", "החולים", "מרכז", "רפואי", "קניון", "סניף", "מסעדת", "מסעדה", "כתובת", "איפה"].includes(w));
          (pj?.features || []).forEach((f) => {
            const p = f?.properties || {};
            if (!p.name && !p.street) return;
            if (p.osm_key === "highway" && qDistinct.length > 0 && !q.includes("רחוב")) return;
            const hay = `${p.name || ""} ${p.street || ""} ${p.city || ""}`.toLowerCase();
            if (qDistinct.length > 0 && !qDistinct.some((tk) => hay.includes(tk))) return;
            const addr = [p.name, p.street && !/^\d+$/.test(String(p.street)) && (p.housenumber ? `${p.street} ${p.housenumber}` : p.street), p.city, p.country].filter(Boolean).join(", ");
            if (addr && placeSnippets.length < 3) placeSnippets.push(`[מיקום/כתובת]: ${addr}`);
          });
        })());

        // 5) ויקיפדיה העברית + תקציר מלא וקואורדינטות של הערך המוביל + DuckDuckGo Instant Answer
        tasks.push((async () => {
          const sUrl = `https://he.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=3&utf8=1&format=json&origin=*`;
          const sj = await fetchJsonTimeout(sUrl, 7500);
          const hits = sj?.query?.search || [];
          if (hits[0]?.title) {
            const exUrl = `https://he.wikipedia.org/w/api.php?action=query&redirects=1&prop=extracts|coordinates&exintro=1&explaintext=1&titles=${encodeURIComponent(hits[0].title)}&format=json&origin=*`;
            const ej = await fetchJsonTimeout(exUrl, 7500);
            const firstPage = Object.values(ej?.query?.pages || {})[0];
            const extract = String(firstPage?.extract || "").replace(/\s+/g, " ").trim().slice(0, 900);
            if (extract) wikiSnippets.push(`[ויקיפדיה תקציר – ${hits[0].title}]: ${extract}`);
            const co = firstPage?.coordinates?.[0];
            if (co && Number.isFinite(Number(co.lat)) && Number.isFinite(Number(co.lon))) {
              wikiCoords = { lat: Number(co.lat), lon: Number(co.lon), title: hits[0].title };
            }
          }
          for (const h of hits.slice(0, 3)) {
            const sn = stripHtmlTags(h.snippet);
            const link = `https://he.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, "_"))}`;
            if (sn) wikiSnippets.push(`[ויקיפדיה – ${h.title}]: ${sn}`);
            addSource(`ויקיפדיה: ${h.title}`, link);
          }
        })());

        tasks.push((async () => {
          const dj = await fetchJsonTimeout(`https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1`, 5000);
          if (dj?.Answer) wikiSnippets.unshift(`[תשובה ישירה]: ${stripHtmlTags(dj.Answer)}`);
          if (dj?.AbstractText) {
            wikiSnippets.push(`[תקציר מאומת]: ${dj.AbstractText.slice(0, 600)}`);
            if (dj.AbstractURL) addSource(dj.Heading || dj.AbstractSource || "מקור", dj.AbstractURL);
          }
        })());
      }
    }

    await Promise.allSettled(tasks);
    const isPlaceQuery = /כתובת|רחוב|איפה|מיקום|סניף|דואר|בנק|קופת חולים|חנות|מסעדה|קניון|מוסך/i.test(q);
    const snippets = urlMatch
      ? [...urlSnippets, ...newsSnippets, ...wikiSnippets]
      : isWeatherQuery
        ? [...weatherSnippets, ...newsSnippets]
        : isPlaceQuery
          ? [...placeSnippets, ...wikiSnippets.slice(0, 1), ...newsSnippets, ...wikiSnippets.slice(1)]
          : [...wikiSnippets.slice(0, 1), ...newsSnippets.slice(0, 4), ...placeSnippets.slice(0, 2), ...wikiSnippets.slice(1)];
    return { snippets, sources: sources.slice(0, 4), wikiCoords };
  }

  // חיפוש חי בגוגל ואימות עובדות בזמן אמת:
  // שכבה 1: Gemini Google Search Grounding (קודם מודלים שתומכים ב-500 חיפושים ביום בחינם ב-Free Tier: gemini-2.5-flash / 2.5-flash-lite)
  // שכבה 2: שליפה חיה ממקורות אינטרנט פתוחים (חדשות גוגל ישראל, ויקיפדיה, מזג אוויר, כתובות וקריאת URL) + סיכום ב-Gemini Free Tier!
  async function searchWeb({ query, url } = {}) {
    const key = getKey();
    const q = String(query || "").trim();
    const targetUrl = String(url || "").trim();
    if (!q && !targetUrl) return { error: "חסרה שאילתת חיפוש" };

    const now = GihariTools.ilNow();
    const dk = dateKeyFromDate(now);
    const hm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    let city = "ראשון לציון";
    try { city = state?.settings?.city || localStorage.getItem("bnapp_city") || "ראשון לציון"; } catch {}

    const sys = [
      "אתה מנוע החיפוש ואימות העובדות של ג'יחרי בישראל.",
      `התאריך היום: יום ${GihariTools.DAY_NAMES[now.getDay()]}, ${dk}, השעה ${hm} (Asia/Jerusalem). מיקום ברירת מחדל: ${city}, ישראל.`,
      "החזר תשובה עובדתית, מדויקת, עדכנית ותמציתית בעברית (2 עד 4 משפטים ברורים עם מספרים, שעות ותאריכים מדויקים כשיש). בסס הכל על המידע מהחיפוש ואל תנחש."
    ].join("\n");

    const promptText = targetUrl
      ? `${q ? q + "\n" : "סכם ובדוק את התוכן בכתובת הבאה:\n"}כתובת לבדיקה: ${targetUrl}`
      : q;

    // שכבה 1: ניסיון חיפוש גוגל מובנה (gemini-2.5-flash ו-gemini-2.5-flash-lite כוללים 500 חיפושים חינם ביום ב-Free Tier!)
    if (key) {
      const searchModels = Array.from(new Set(["gemini-2.5-flash", "gemini-2.5-flash-lite", getModel()]));
      const sendGrounded = async (mdl, toolsArr) => {
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 11000) : null;
        try {
          return await fetch(`${API}${encodeURIComponent(mdl)}:generateContent`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": key },
            signal: ctrl ? ctrl.signal : undefined,
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: sys }] },
              contents: [{ role: "user", parts: [{ text: promptText }] }],
              tools: toolsArr,
              generationConfig: { temperature: 0.1, maxOutputTokens: 550 }
            })
          });
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      for (const mdl of searchModels) {
        try {
          const toolsArr = targetUrl ? [{ url_context: {} }] : [{ google_search: {} }];
          const res = await sendGrounded(mdl, toolsArr);
          if (!res.ok) continue;
          const data = await res.json();
          const cand = data?.candidates?.[0] || {};
          const answer = (cand?.content?.parts || [])
            .filter((p) => p.text && !p.thought)
            .map((p) => p.text)
            .join(" ")
            .trim();
          if (!answer) continue;
          const gm = cand?.groundingMetadata || {};
          const seenUrls = new Set();
          const sources = [];
          (gm.groundingChunks || []).forEach((ch) => {
            const w = ch?.web;
            if (!w || !w.uri || seenUrls.has(w.uri) || !/^https?:\/\//i.test(w.uri)) return;
            seenUrls.add(w.uri);
            sources.push({ title: String(w.title || w.uri).slice(0, 80), url: w.uri });
          });
          return {
            ok: true,
            mode: `gemini_grounding:${mdl}`,
            query: q || targetUrl,
            answer,
            search_queries: Array.isArray(gm.webSearchQueries) ? gm.webSearchQueries.slice(0, 4) : [],
            sources: sources.slice(0, 4)
          };
        } catch {}
      }
    }

    // שכבה 2 (תמיד עובדת ב-100%, גם במפתח Free Tier שבו Google Search Grounding חסום!): שליפה חיה מהרשת + סיכום ב-Gemini
    try {
      const live = await fetchLiveWebEvidence({ query: q, url: targetUrl, city });
      if (!live.snippets.length && !key) {
        return { error: "לא נמצאו תוצאות חיפוש לשאילתה הזו" };
      }
      if (key) {
        const evidenceText = live.snippets.length
          ? `תוצאות חיות שנשלפו כעת מהאינטרנט עבור "${q || targetUrl}":\n${live.snippets.slice(0, 12).join("\n")}\n\nענה בעברית קצרה וברורה על השאלה: ${promptText}`
          : `ענה בעברית קצרה, מדויקת וזהירה על השאלה הבאה (ציין אם פרט כלשהו דורש בדיקה נוספת): ${promptText}`;
        const res = await fetch(`${API}${encodeURIComponent(getModel())}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: sys }] },
            contents: [{ role: "user", parts: [{ text: evidenceText }] }],
            generationConfig: { temperature: 0.15, maxOutputTokens: 500 }
          })
        });
        if (res.ok) {
          const data = await res.json();
          const answer = (data?.candidates?.[0]?.content?.parts || [])
            .filter((p) => p.text && !p.thought)
            .map((p) => p.text)
            .join(" ")
            .trim();
          if (answer) {
            return {
              ok: true,
              mode: "live_web_evidence",
              query: q || targetUrl,
              answer,
              sources: live.sources
            };
          }
        }
      }
      if (live.snippets.length) {
        return {
          ok: true,
          mode: "direct_snippets",
          query: q || targetUrl,
          answer: live.snippets.slice(0, 3).join(". "),
          sources: live.sources
        };
      }
      return { error: "לא נמצאו תוצאות רלוונטיות בחיפוש" };
    } catch {
      return { error: "החיפוש באינטרנט נכשל כרגע, נסה שוב" };
    }
  }

  // איתור כתובת פיזית מדויקת בישראל לשם של מקום/מוסד/עסק (למשל "בית חולים איכילוב" -> "ויצמן 6, תל אביב")
  // מחזיר { address, name } רק כשיש כתובת ודאית וחד-משמעית בישראל, או null כשלא בטוח / אין מקום פיזי.
  async function resolvePlaceAddress(placeQuery) {
    const q = String(placeQuery || "").trim();
    if (!q || q.length < 2) return null;

    let city = "ראשון לציון";
    try { city = state?.settings?.city || localStorage.getItem("bnapp_city") || "ראשון לציון"; } catch {}

    let live = { snippets: [] };
    try {
      live = await fetchLiveWebEvidence({ query: q, city });
    } catch {}

    const key = getKey();
    if (key) {
      const prompt = [
        `מצא את הכתובת הפיזית המדויקת בישראל (רחוב ומספר אם ידוע, ועיר) עבור המקום/היעד: "${q}".`,
        live.snippets.length ? `ראיות חיות מהאינטרנט:\n${live.snippets.slice(0, 8).join("\n")}` : "",
        `עיר המגורים של המשתמש (להעדפה רק אם צוין מוסד מקומי בעירו): ${city}.`,
        "חוקים קשיחים:",
        "1. אם זו משימה כללית/ביתית ללא מקום ספציפי (למשל 'ללמוד', 'כביסה', 'פגישה עם דני', 'קניות בסופר' בלי שם סניף) או רשת עם עשרות סניפים ללא עיר – החזר {\"found\":false}.",
        "2. אם זה מקום/מוסד/קניון/בית חולים/אולם/עסק מזוהה בישראל עם כתובת ברורה – החזר JSON בלבד בפורמט: {\"found\":true,\"address\":\"רחוב ומספר, עיר\",\"name\":\"שם המקום\"}.",
        "החזר אך ורק אובייקט JSON תקין בשורה אחת, בלי הסברים ובלי סימני קוד."
      ].filter(Boolean).join("\n");

      try {
        const res = await fetch(`${API}${encodeURIComponent(getModel())}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0, maxOutputTokens: 160 }
          })
        });
        if (res.ok) {
          const data = await res.json();
          const txt = (data?.candidates?.[0]?.content?.parts || [])
            .filter((p) => p.text && !p.thought)
            .map((p) => p.text)
            .join(" ")
            .trim();
          const jsonMatch = txt.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            if (parsed?.found && parsed.address && String(parsed.address).trim().length >= 3) {
              return { address: String(parsed.address).trim(), name: String(parsed.name || q).trim() };
            }
            if (parsed && parsed.found === false) return null;
          }
        }
      } catch {}
    }

    // גיבוי ללא מפתח AI: 1) חילוץ רחוב ועיר מתוך תקציר ויקיפדיה העברית, 2) קואורדינטות ויקיפדיה בישראל + Reverse Geocoding!
    const wikiLine = (live.snippets || []).find((s) => s.startsWith("[ויקיפדיה תקציר"));
    const qTokens = q.split(/\s+/).map((w) => w.replace(/^[בלמהו](?=[א-ת]{3,})/, "").toLowerCase())
      .filter((w) => w.length >= 3 && !["בית", "חולים", "החולים", "מרכז", "רפואי", "קניון", "סניף", "מסעדת", "מסעדה", "נסיעה", "תור", "פגישה"].includes(w));
    const wikiTextLower = `${wikiLine || ""} ${live.wikiCoords?.title || ""}`.toLowerCase();
    const wikiRelevant = !qTokens.length || qTokens.some((tk) => wikiTextLower.includes(tk));
    if (wikiLine && wikiRelevant) {
      const streetMatch = wikiLine.match(/(?:ברחוב|ברחובות|בין הרחובות)\s+([א-ת"״׳'\-\s]{2,24}?)(?:(?:\s+(\d{1,3}))?\s+(?:ב|ש?בעיר\s+)|,\s*[^.]{0,65}?\s+ב)([א-ת\-\s]{3,18}?)(?=[,.;)]|\s+(?:ו|הוא|היא|אשר))/);
      if (streetMatch) {
        const st = streetMatch[1].trim();
        const num = streetMatch[2] ? ` ${streetMatch[2]}` : "";
        const ct = streetMatch[3].trim();
        return { address: `${st}${num}, ${ct}`, name: live.wikiCoords?.title || q, coords: live.wikiCoords || null };
      }
    }
    const wc = live.wikiCoords;
    if (wc && wikiRelevant && wc.lat >= 29.4 && wc.lat <= 33.4 && wc.lon >= 34.2 && wc.lon <= 35.9) {
      try {
        const rev = await fetchJsonTimeout(`https://photon.komoot.io/reverse?lat=${wc.lat}&lon=${wc.lon}`, 5500);
        const p = rev?.features?.find((f) => String(f?.properties?.countrycode || "").toUpperCase() === "IL")?.properties
          || rev?.features?.[0]?.properties || {};
        const rawSt = String(p.street || "").trim();
        const validSt = rawSt && !/^\d+$/.test(rawSt) ? (p.housenumber ? `${rawSt} ${p.housenumber}` : rawSt) : "";
        const placeName = String(p.name || wc.title || q).trim();
        const ct = String(p.city || p.town || p.village || p.district || "").trim();
        const formatted = [validSt || placeName, ct].filter(Boolean).join(", ");
        if (formatted) {
          return { address: formatted, name: wc.title || q, coords: { lat: wc.lat, lon: wc.lon } };
        }
      } catch {
        return { address: wc.title || q, name: wc.title || q, coords: { lat: wc.lat, lon: wc.lon } };
      }
    }
    return null;
  }

  // עטיפת PCM16 מונו (24kHz) לקובץ WAV תקין עם RIFF header של 44 בתים
  function pcm16ToWavBlob(pcmBytes, sampleRate = 24000) {
    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const dataSize = pcmBytes.byteLength;
    const buf = new ArrayBuffer(44 + dataSize);
    const v = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, "RIFF");
    v.setUint32(4, 36 + dataSize, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, numChannels, true);
    v.setUint32(24, sampleRate, true);
    v.setUint32(28, byteRate, true);
    v.setUint16(32, blockAlign, true);
    v.setUint16(34, bitsPerSample, true);
    writeStr(36, "data");
    v.setUint32(40, dataSize, true);
    new Uint8Array(buf, 44).set(pcmBytes);
    return new Blob([buf], { type: "audio/wav" });
  }

  async function callSingleGeminiTts(modelName, clean, picked, key) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 14000) : null;
    try {
      const res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        signal: ctrl ? ctrl.signal : undefined,
        body: JSON.stringify({
          model: modelName,
          store: false,
          input: [{
            type: "user_input",
            content: [{
              type: "text",
              text: clean,
              annotations: [{ type: "speech_metadata", style: picked.style }]
            }]
          }],
          response_format: { type: "audio" },
          generation_config: { speech_config: [{ voice: picked.voice }] }
        })
      });
      if (!res.ok) {
        const err = new Error(`${modelName} HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      let b64 = data?.output_audio?.data || "";
      let mime = data?.output_audio?.mime_type || "audio/wav";
      if (!b64 && Array.isArray(data?.steps)) {
        for (const st of data.steps) {
          if (st?.type !== "model_output" || !Array.isArray(st.content)) continue;
          for (const c of st.content) {
            if (c?.type === "audio" && c.data) { b64 = c.data; mime = c.mime_type || mime; }
          }
        }
      }
      if (!b64) throw new Error("empty tts audio");
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (/audio\/l16|pcm/i.test(mime)) return pcm16ToWavBlob(bytes, 24000);
      return new Blob([bytes], { type: mime });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // גיבוי שלישי חינמי ב-generateContent TTS (תמיד קול גברי Orus/Charon כדי שלעולם לא ייפול לקול רובוטי נשי!)
  async function callClassicGeminiTts(modelName, clean, picked, key) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 14000) : null;
    try {
      const res = await fetch(`${API}${encodeURIComponent(modelName)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        signal: ctrl ? ctrl.signal : undefined,
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: clean }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: picked.voice || "Orus" }
              }
            }
          }
        })
      });
      if (!res.ok) {
        const err = new Error(`${modelName} HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      const inline = data?.candidates?.[0]?.content?.parts?.find((p) => p?.inlineData?.data)?.inlineData;
      if (!inline?.data) throw new Error("empty classic tts audio");
      const bin = atob(inline.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const mime = String(inline.mimeType || "").toLowerCase();
      if (mime.includes("wav") || mime.includes("mpeg") || mime.includes("mp3")) {
        return new Blob([bytes], { type: inline.mimeType });
      }
      const rateMatch = mime.match(/rate=(\d+)/);
      const rate = rateMatch ? Number(rateMatch[1]) : 24000;
      return pcm16ToWavBlob(bytes, rate || 24000);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // יצירת דיבור גברי טבעי בעברית עם גיבוי משולש בין מודלי TTS חינמיים (לעולם לא קול אישה לג'יחרי!)
  async function synthesizeSpeech(text) {
    const key = getKey();
    const clean = normalizeHebrewSpeechText(text);
    if (!key || !clean) throw new Error("no tts input");

    let singerId = "zohar_argov";
    try { if (typeof getGihariVoiceKey === "function") singerId = getGihariVoiceKey(); } catch {}
    // ג'יחרי / שאולי בשיחה הוא תמיד דמות גברית – כל הקולות שנבחרים הם קולות גבריים טבעיים ב-Gemini (ללא מילות מגדר ב-style לפי הנחיות Gemini 3.8 TTS)
    const maleVoiceMap = {
      shlomi_shabat:    { voice: "Algieba",   style: "warm, calm, smooth conversational tone" },
      ishay_levi:       { voice: "Orus",      style: "smooth, warm, charismatic conversational tone" },
      eyal_golan:       { voice: "Puck",      style: "clear, upbeat, friendly conversational tone" },
      haim_moshe:       { voice: "Charon",    style: "calm, clear, pleasant conversational tone" },
      jacky_mekaiten:   { voice: "Fenrir",    style: "lively, witty, cheerful conversational tone" },
      zion_golan:       { voice: "Sadachbia", style: "warm, lively, welcoming conversational tone" },
      zohar_argov:      { voice: "Orus",      style: "warm, charismatic, natural conversational tone" }
    };
    const shauliPreferred = { voice: "Orus", style: "witty, confident, natural conversational tone, brisk clear pacing" };
    const useShauliStyle = Boolean(window.ShauliTts && typeof window.ShauliTts.isEnabled === "function" && window.ShauliTts.isEnabled());
    const picked = useShauliStyle ? shauliPreferred : (maleVoiceMap[singerId] || maleVoiceMap.zohar_argov);

    const attempts = [
      () => callSingleGeminiTts("gemini-3.8-flash-lite-tts", clean, picked, key),
      () => callSingleGeminiTts("gemini-3.8-flash-tts", clean, picked, key),
      () => callClassicGeminiTts("gemini-3.1-flash-tts-preview", clean, picked, key),
      () => callClassicGeminiTts("gemini-3.8-flash-lite-tts", clean, picked, key)
    ];
    let lastErr = null;
    for (const fn of attempts) {
      try {
        return await fn();
      } catch (e) {
        lastErr = e;
        console.warn("Gemini TTS tier fallback:", e?.message || e);
      }
    }
    throw lastErr || new Error("all gemini tts tiers failed");
  }

  window.GihariAgent = {
    synthesizeSpeech,
    normalizeHebrewSpeechText,
    transcribe,
    searchWeb,
    fetchLiveWebEvidence,
    resolvePlaceAddress,
    handle,
    getKey,
    setKey,
    getModel,
    getCustomPersona,
    setCustomPersona,
    resetChat: () => { history = []; },
    hasKey: () => !!getKey()
  };
})();
