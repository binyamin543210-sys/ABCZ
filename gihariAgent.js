/* =====================================================================
   gihariAgent.js – "המוח" של ג'יחרי
   - Gemini API (REST, Function Calling) עם מפתח חינמי מ-Google AI Studio.
   - המפתח נשמר מקומית במכשיר בלבד (localStorage) – לא נשלח ל-Firebase.
   - מנוע גיבוי Offline לפקודות נפוצות בעברית כשאין מפתח/רשת.
   - נטען אחרי gihariTools.js.
   ===================================================================== */
(function () {
  "use strict";

  const LS_KEY = "bnapp_gihari_ai_key";
  const LS_MODEL = "bnapp_gihari_ai_model";
  const DEFAULT_MODEL = "gemini-3.5-flash-lite";
  const API = "https://generativelanguage.googleapis.com/v1beta/models/";
  const MAX_STEPS = 6;
  const MAX_HISTORY = 24;

  let history = []; // תוכן השיחה (פורמט Gemini)

  const getKey = () => { try { return localStorage.getItem(LS_KEY) || ""; } catch { return ""; } };
  const setKey = (k) => { try { localStorage.setItem(LS_KEY, String(k || "").trim()); } catch {} };
  const getModel = () => { try { return localStorage.getItem(LS_MODEL) || DEFAULT_MODEL; } catch { return DEFAULT_MODEL; } };

  function systemPrompt() {
    const now = GihariTools.ilNow();
    const dk = dateKeyFromDate(now);
    const hm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    let heb = "";
    try { heb = new Hebcal.HDate(now).toString("h"); } catch {}
    const who = state.currentUser === "nana" ? "ננה" : "בנימין";
    return [
      "אתה ג'יחרי – העוזר האישי הקולי של בנימין וננה באפליקציית היומן BNAPP.",
      "דבר בעברית קצרה, חמה וברורה (משפט-שניים), כי התשובה מוקראת בקול. בלי אימוג'ים ובלי markdown.",
      `המשתמש הפעיל כרגע: ${who} (${state.currentUser}). אזור זמן: Asia/Jerusalem.`,
      `היום ${GihariTools.DAY_NAMES[now.getDay()]}, ${dk}, השעה ${hm}${heb ? `, ${heb}` : ""}.`,
      "השתמש בכלים כדי לשלוף נתונים אמיתיים ולבצע שינויים – אל תמציא נתונים.",
      "לפני עדכון/מחיקה/סימון של פריט קיים, אתר אותו עם find_items או get_schedule וקבל id.",
      "תאריכים לכלים בפורמט YYYY-MM-DD. אם המשתמש אומר 'מחר'/'ביום שלישי' חשב את התאריך המדויק.",
      "אם חסר פרט הכרחי (למשל שעה לאירוע חדש בלי שעה שניתן להסיק), שאל שאלה קצרה אחת במקום לנחש.",
      "אל תפעיל מחיקה בלי שהמשתמש ביקש במפורש. אחרי ביצוע פעולה – אשר בקצרה מה נעשה.",
      "אם נשאלת על דברים שמחוץ לאפליקציה (מיילים/הודעות) – הסבר בנימוס שזה יתווסף בעתיד."
    ].join("\n");
  }

  async function callGemini(contents) {
    const key = getKey();
    const res = await fetch(`${API}${encodeURIComponent(getModel())}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt() }] },
        contents,
        tools: [{ functionDeclarations: GihariTools.declarations }],
        generationConfig: { temperature: 0.3 }
      })
    });
    if (!res.ok) {
      let msg = "";
      try { msg = (await res.json())?.error?.message || ""; } catch {}
      const err = new Error(msg || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  // מחזיר { text, actions:[{name,args,result}] }
  async function askAI(userText) {
    history.push({ role: "user", parts: [{ text: userText }] });
    const actions = [];
    for (let step = 0; step < MAX_STEPS; step++) {
      const data = await callGemini(history);
      const content = data?.candidates?.[0]?.content;
      if (!content || !Array.isArray(content.parts)) {
        throw new Error(data?.promptFeedback?.blockReason ? "הבקשה נחסמה" : "תשובה ריקה מהמודל");
      }
      history.push(content); // חשוב: מחזירים את התוכן כמות שהוא (כולל חתימות מחשבה)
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
    // חייב להתחיל בהודעת משתמש טקסטואלית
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
      return r.count ? `מצאתי ${r.count} בעיות. ${r.problems.slice(0, 3).map((p) => p.text).join(". ")}` : "לא מצאתי בעיות ביומן. הכל נראה טוב.";
    }
    if (/לו"?ז|לוז|מה יש|מה יש לי|אירועים|משימות/.test(t) && !/תוסיף|הוסף/.test(t)) {
      const dk = relDate(t);
      const items = (await GihariTools.run("get_schedule", { date: dk, days: 1 })).days?.[0]?.items || [];
      if (!items.length) return "אין שום דבר ביומן לאותו יום.";
      return items.slice(0, 8).map((i) => `${i.start ? i.start + " " : ""}${i.title}`).join(". ");
    }
    const shop = t.match(/(?:תוסיף|תוסיפי|הוסף)\s+(.+?)\s+(?:לקניות|לרשימת הקניות)/);
    if (shop) { const r = await GihariTools.run("add_shopping_item", { item: shop[1] }); return r.ok ? `הוספתי ${shop[1]} לקניות.` : "לא הצלחתי להוסיף."; }
    if (/בטל|תבטל/.test(t)) { const r = await GihariTools.undoLast(); return r.message; }
    return null;
  }

  function friendlyError(e) {
    if (e?.status === 400 && /API key/i.test(e.message)) return "מפתח ה-AI לא תקין. בדוק אותו בהגדרות של ג'יחרי.";
    if (e?.status === 401 || e?.status === 403) return "אין הרשאה עם המפתח הנוכחי. בדוק אותו בהגדרות של ג'יחרי.";
    if (e?.status === 404) return "המודל לא נמצא. נסה לשנות את שם המודל בהגדרות של ג'יחרי.";
    if (e?.status === 429) return "הגעת למכסה החינמית כרגע. נסה שוב בעוד דקה.";
    return "הייתה בעיה בחיבור ל-AI.";
  }

  // נקודת כניסה יחידה: טקסט → תשובה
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
    return { text: getKey() ? "אין חיבור לאינטרנט כרגע, ואני יודע לענות רק על פקודות פשוטות." : "כדי שאבין הכל, הדבק מפתח AI בחינם בהגדרות של ג'יחרי. בינתיים אני מבין פקודות פשוטות.", actions: [] };
  }

  // תמלול אודיו דרך Gemini (גיבוי כש-SpeechRecognition לא עובד, למשל ב-WebView)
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

  window.GihariAgent = { transcribe, handle, getKey, setKey, getModel, resetChat: () => { history = []; }, hasKey: () => !!getKey() };
})();
