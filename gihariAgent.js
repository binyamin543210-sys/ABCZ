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
      "נסיעות: האפליקציה מוסיפה לבד זמן נסיעה לכל אירוע שיש לו יעד (כתובת, או עיר בכותרת/תיאור). נקודת המוצא: האירוע הקודם עם מיקום, אחרת מקום העבודה (מקוה ישראל, חולון) בשעות העבודה, אחרת הבית. ההתראה היחידה היא ליציאה להלוך.",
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

  // חיפוש חי בגוגל ואימות עובדות בזמן אמת דרך Gemini Google Search Grounding (ללא עלות במפתח הקיים)
  async function searchWeb({ query, url } = {}) {
    const key = getKey();
    if (!key) return { error: "חסר מפתח AI בהגדרות האפליקציה לביצוע חיפוש בגוגל" };
    const q = String(query || "").trim();
    const targetUrl = String(url || "").trim();
    if (!q && !targetUrl) return { error: "חסרה שאילתת חיפוש" };

    const now = GihariTools.ilNow();
    const dk = dateKeyFromDate(now);
    const hm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    let city = "חולון";
    try { city = state?.settings?.city || localStorage.getItem("bnapp_city") || "חולון"; } catch {}

    const sys = [
      "אתה מנוע החיפוש ואימות העובדות של ג'יחרי בישראל.",
      `התאריך היום: יום ${GihariTools.DAY_NAMES[now.getDay()]}, ${dk}, השעה ${hm} (Asia/Jerusalem). מיקום ברירת מחדל: ${city}, ישראל.`,
      "חפש בגוגל והחזר תשובה עובדתית, מדויקת, עדכנית ותמציתית בעברית (2 עד 4 משפטים ברורים עם מספרים, שעות ותאריכים מדויקים כשיש). בסס הכל על תוצאות החיפוש ואל תנחש."
    ].join("\n");

    const promptText = targetUrl
      ? `${q ? q + "\n" : "סכם ובדוק את התוכן בכתובת הבאה:\n"}כתובת לבדיקה: ${targetUrl}`
      : q;

    const sendSearch = async (toolsArr) => {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 16000) : null;
      try {
        return await fetch(`${API}${encodeURIComponent(getModel())}:generateContent`, {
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

    try {
      let res = await sendSearch(targetUrl ? [{ googleSearch: {} }, { urlContext: {} }] : [{ googleSearch: {} }]);
      if (!res.ok && targetUrl) {
        res = await sendSearch([{ urlContext: {} }]);
        if (!res.ok) res = await sendSearch([{ googleSearch: {} }]);
      }
      if (!res.ok) {
        let msg = "";
        try { msg = (await res.json())?.error?.message || ""; } catch {}
        return { error: msg || `שגיאת חיפוש (HTTP ${res.status})` };
      }
      const data = await res.json();
      const cand = data?.candidates?.[0] || {};
      const answer = (cand?.content?.parts || [])
        .filter((p) => p.text && !p.thought)
        .map((p) => p.text)
        .join(" ")
        .trim();
      const gm = cand?.groundingMetadata || {};
      const seenUrls = new Set();
      const sources = [];
      (gm.groundingChunks || []).forEach((ch) => {
        const w = ch?.web;
        if (!w || !w.uri || seenUrls.has(w.uri)) return;
        if (!/^https?:\/\//i.test(w.uri)) return;
        seenUrls.add(w.uri);
        sources.push({ title: String(w.title || w.uri).slice(0, 80), url: w.uri });
      });
      return {
        ok: true,
        query: q || targetUrl,
        answer: answer || "לא נמצאו תוצאות ברורות בחיפוש.",
        search_queries: Array.isArray(gm.webSearchQueries) ? gm.webSearchQueries.slice(0, 4) : [],
        sources: sources.slice(0, 4)
      };
    } catch (e) {
      return { error: e?.name === "AbortError" ? "החיפוש בגוגל לקח יותר מדי זמן" : "החיפוש בגוגל נכשל" };
    }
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
    // ג'יחרי / שאולי בשיחה הוא תמיד דמות גברית – כל המיפויים הם קולות גבריים טבעיים ב-Gemini
    const maleVoiceMap = {
      shlomi_shabat:    { voice: "Algieba",   style: "warm, calm, deep male Israeli Hebrew conversational tone" },
      ishay_levi:       { voice: "Orus",      style: "smooth, warm, charismatic male Israeli Hebrew conversational tone" },
      eyal_golan:       { voice: "Puck",      style: "clear, upbeat, friendly male Israeli Hebrew conversational tone" },
      haim_moshe:       { voice: "Charon",    style: "calm, clear, pleasant male Israeli Hebrew conversational tone" },
      jacky_mekaiten:   { voice: "Fenrir",    style: "lively, witty, cheerful male Israeli Hebrew conversational tone" },
      zion_golan:       { voice: "Sadachbia", style: "warm, lively, welcoming male Israeli Hebrew conversational tone" },
      zohar_argov:      { voice: "Orus",      style: "warm, charismatic, natural male Israeli Hebrew conversational tone" }
    };
    const shauliPreferred = { voice: "Orus", style: "witty, confident, natural Israeli male conversational tone, clear Hebrew" };
    const useShauliStyle = Boolean(window.ShauliTts && typeof window.ShauliTts.isEnabled === "function" && window.ShauliTts.isEnabled());
    const picked = useShauliStyle ? shauliPreferred : (maleVoiceMap[singerId] || maleVoiceMap.zohar_argov);

    try {
      return await callSingleGeminiTts("gemini-3.8-flash-lite-tts", clean, picked, key);
    } catch (e1) {
      console.warn("Primary TTS model fallback to gemini-3.8-flash-tts:", e1?.message || e1);
      try {
        return await callSingleGeminiTts("gemini-3.8-flash-tts", clean, picked, key);
      } catch (e2) {
        console.warn("Secondary TTS fallback to gemini-2.5-flash-preview-tts:", e2?.message || e2);
        return await callClassicGeminiTts("gemini-2.5-flash-preview-tts", clean, picked, key);
      }
    }
  }

  window.GihariAgent = {
    synthesizeSpeech,
    normalizeHebrewSpeechText,
    transcribe,
    searchWeb,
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
