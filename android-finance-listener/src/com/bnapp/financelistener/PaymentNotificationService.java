package com.bnapp.financelistener;

import android.app.Notification;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Date;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

public class PaymentNotificationService extends NotificationListenerService {

    private static final String TAG = "BNAPPFinanceSvc";
    public static final String PREFS_NAME = "bnapp_fin_prefs";
    public static final String KEY_OWNER = "owner";
    public static final String KEY_LOG = "recent_log";
    public static final String KEY_DIAG_LOG = "diag_log";
    public static final String KEY_ENABLED = "enabled";

    public static final String WEBHOOK_URL =
            "https://bnapp-ddcbf-default-rtdb.europe-west1.firebasedatabase.app/expensesInbox.json";

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    // Known payment, wallet, credit card & Israeli banking apps
    private static final Set<String> PAYMENT_PACKAGES = new HashSet<>(Arrays.asList(
            "com.google.android.apps.walletnfcrel", // Google Wallet
            "com.google.android.apps.nbu.paisa.user", // Google Pay
            "com.google.android.gms", // Google Play Services (Tap & Pay / Wallet notifications!)
            "com.samsung.android.spay", // Samsung Wallet / Pay
            "com.samsung.android.samsungpass", // Samsung Pass / Wallet
            "com.max.app", // Max
            "com.leumicard.app", // Max legacy
            "com.cal.cal4u", // Cal
            "il.co.cal.cal4u", // Cal alt
            "com.isracard.isracard", // Isracard
            "il.co.isracard.isracard", // Isracard alt
            "com.bnhp.payments.app", // Bit
            "com.payboxapp", // PayBox
            "com.ideomobile.hapoalim", // Bank Hapoalim
            "com.leumi.leumiwallet", // Bank Leumi
            "com.bankleumi.leumi", // Bank Leumi alt
            "com.ideomobile.discount", // Discount Bank
            "com.mizrahi.tefahot", // Mizrahi Tefahot
            "com.fibi.app", // First International Bank
            "com.pepper.app", // Pepper
            "com.onezero.app" // One Zero
    ));

    // Packages that send lots of non-payment notifications (require currency + not ignored)
    private static final Set<String> STRICT_CURRENCY_PACKAGES = new HashSet<>(Arrays.asList(
            "com.google.android.gms",
            "com.google.android.apps.messaging",
            "com.samsung.android.messaging"
    ));

    private static final Pattern CURRENCY_PATTERN = Pattern.compile(
            "(₪|ש\"ח|ש״ח|ש'ח|שח\\b|שקל|\\bILS\\b|\\bNIS\\b|\\$|€)",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern CHARGE_KEYWORD_PATTERN = Pattern.compile(
            "(עסקה|רכישה|קנייה|קניה|חיוב|חויב|תשלום|שולם|שילמת|העברת|בוצע|אושרה|ויזה|מאסטרקארד|אמריקן|ישראכרט|כרטיס|paid|spent|purchase|charged|transaction|wallet|visa|mastercard)",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern IGNORE_PATTERN = Pattern.compile(
            "(קוד\\s*(אימות|אישור|חד\\s*פעמי|סודי)|סיסמה\\s*חד\\s*פעמית|\\bOTP\\b|verification\\s*code|נדחתה|נכשלה|declined|failed|קיבלת|התקבל|הועבר אליך|זיכוי|החזר|refund)",
            Pattern.CASE_INSENSITIVE
    );

    // פרסומות / שיווק – נחסמות במכשיר אלא אם יש סימן חיוב חד-משמעי
    private static final Pattern AD_PATTERN = Pattern.compile(
            "(https?://|www\\.|bit\\.ly|להסרה|הסר(ה|ו)?\\s*מ|השב\\s*הסר|unsubscribe|מבצע|הטבה|הטבות|קופון|הנחה|הנחות|עד\\s*גמר\\s*המלאי|סוף\\s*עונה|משלוח\\s*חינם|מועדון\\s*לקוחות|\\d+\\s*%|החל\\s*מ-?|רק\\s*ב-?\\s*\\d)",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern STRONG_PATTERN = Pattern.compile(
            "(אושרה\\s*עסקה|עסקה\\s*אושרה|בוצעה\\s*עסקה|בוצעה\\s*רכישה|חויב|חיוב\\s*(בסך|על\\s*סך|בכרטיס)|שילמת|העברת\\s*(\\d|₪)|בוצע\\s*תשלום|תשלום\\s*(בסך|בוצע|אושר)|רכישה\\s*בסך|charged|you\\s*paid|payment\\s*of|purchase\\s*of|[*•]+\\s*\\d{4}|עסקה\\s*בסך)",
            Pattern.CASE_INSENSITIVE
    );

    private static String lastFingerprint = "";
    private static long lastFingerprintTime = 0L;

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        appendDiag(this, "🟢 השירות התחבר למערכת ההתראות");
        instance = this;
        flushQueue(this);
        try { scanActiveNow(); } catch (Exception ignored) {}
    }

    @Override
    public void onListenerDisconnected() {
        super.onListenerDisconnected();
        appendDiag(this, "🔴 השירות התנתק – מנסה להתחבר מחדש");
        instance = null;
        try {
            if (android.os.Build.VERSION.SDK_INT >= 24) {
                NotificationListenerService.requestRebind(new android.content.ComponentName(this, PaymentNotificationService.class));
            }
        } catch (Exception ignored) {}
    }

    private static PaymentNotificationService instance;

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        handleNotification(sbn);
    }

    // סורק התראות שכבר פתוחות במכשיר (למשל כאלה שהתקבלו בזמן שההאזנה לא פעלה)
    public static int scanActiveNow() {
        PaymentNotificationService svc = instance;
        if (svc == null) return -1;
        int n = 0;
        try {
            StatusBarNotification[] arr = svc.getActiveNotifications();
            if (arr != null) {
                for (StatusBarNotification s : arr) {
                    svc.handleNotification(s);
                    n++;
                }
            }
        } catch (Exception e) {
            return -2;
        }
        return n;
    }

    private boolean isHandled(SharedPreferences prefs, String key) {
        String all = prefs.getString("handled_keys", "");
        return ("\n" + all + "\n").contains("\n" + key + "\n");
    }

    private void markHandled(SharedPreferences prefs, String key) {
        String all = prefs.getString("handled_keys", "");
        String[] parts = all.isEmpty() ? new String[0] : all.split("\n");
        StringBuilder sb = new StringBuilder();
        int start = Math.max(0, parts.length - 59);
        for (int i = start; i < parts.length; i++) sb.append(parts[i]).append("\n");
        sb.append(key);
        prefs.edit().putString("handled_keys", sb.toString()).apply();
    }

    private void handleNotification(StatusBarNotification sbn) {
        if (sbn == null) return;

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (!prefs.getBoolean(KEY_ENABLED, true)) return;

        String pkg = sbn.getPackageName();
        if (pkg == null || pkg.equals(getPackageName())) return;
        try { prefs.edit().putLong("last_any", System.currentTimeMillis()).apply(); } catch (Exception ignored) {}

        Notification notif = sbn.getNotification();
        if (notif == null) return;

        Bundle extras = notif.extras;
        if (extras == null) return;

        String title = getExtraString(extras, Notification.EXTRA_TITLE);
        String bigText = getExtraString(extras, Notification.EXTRA_BIG_TEXT);
        String regularText = getExtraString(extras, Notification.EXTRA_TEXT);
        String subText = getExtraString(extras, Notification.EXTRA_SUB_TEXT);
        String summaryText = getExtraString(extras, Notification.EXTRA_SUMMARY_TEXT);

        StringBuilder linesSb = new StringBuilder();
        CharSequence[] textLines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
        if (textLines != null) {
            for (CharSequence line : textLines) {
                if (line != null && line.length() > 0) {
                    if (linesSb.length() > 0) linesSb.append(" | ");
                    linesSb.append(line.toString().trim());
                }
            }
        }

        String primaryText = !bigText.isEmpty() ? bigText : regularText;
        if (primaryText.isEmpty()) primaryText = linesSb.toString();
        if (!subText.isEmpty() && !primaryText.contains(subText)) {
            primaryText = primaryText.isEmpty() ? subText : primaryText + " • " + subText;
        }
        if (!summaryText.isEmpty() && !primaryText.contains(summaryText) && CURRENCY_PATTERN.matcher(summaryText).find()) {
            primaryText = primaryText.isEmpty() ? summaryText : primaryText + " • " + summaryText;
        }

        String combined = (title + " " + primaryText).trim();
        if (combined.isEmpty()) return;

        boolean hasCurrency = CURRENCY_PATTERN.matcher(combined).find();
        boolean hasKeyword = CHARGE_KEYWORD_PATTERN.matcher(combined).find();
        String pkgLower = pkg.toLowerCase(Locale.US);

        boolean isKnownPaymentApp = PAYMENT_PACKAGES.contains(pkg)
                || pkgLower.contains("wallet")
                || pkgLower.contains("spay")
                || pkgLower.contains("isracard")
                || pkgLower.contains("paybox")
                || pkgLower.contains("cal4u")
                || pkgLower.contains("leumi")
                || pkgLower.contains("hapoalim")
                || pkgLower.contains("discount")
                || pkgLower.contains("mizrahi")
                || pkgLower.contains("bank");

        boolean isStrictPkg = STRICT_CURRENCY_PACKAGES.contains(pkg);

        // Record local diagnostic entry for any payment-related app or notification with currency
        if (isKnownPaymentApp || hasCurrency) {
            String shortComb = combined.length() > 70 ? combined.substring(0, 70) + "…" : combined;
            appendDiag(this, "👀 [" + pkg + "] " + shortComb);
        }

        // Filter out OTP / declined / refunds locally on device
        if (IGNORE_PATTERN.matcher(combined).find()) {
            if (isKnownPaymentApp || hasCurrency) {
                appendDiag(this, "⛔ סונן (אימות/החזר/דחייה): " + pkg);
            }
            return;
        }

        boolean strong = STRONG_PATTERN.matcher(combined).find();
        boolean isAd = AD_PATTERN.matcher(combined).find();
        boolean isSms = pkg.equals("com.google.android.apps.messaging") || pkg.equals("com.samsung.android.messaging");

        // פרסומת בלי סימן חיוב חד-משמעי – לא נשלחת בכלל
        if (isAd && !strong && !pkg.equals("com.google.android.gms") && !pkgLower.contains("wallet")) {
            if (isKnownPaymentApp || hasCurrency) {
                appendDiag(this, "🚫 פרסומת נחסמה: " + pkg);
            }
            return;
        }

        if (pkg.equals("com.google.android.gms")) {
            // Google Wallet / Tap & Pay: חייב סימן מטבע
            if (!hasCurrency) return;
        } else if (isSms) {
            // SMS: חייב מטבע + מילת חיוב. אם האפליקציה לא בטוחה – היא תישאל בסיכום היומי וילמד מהתשובה
            if (!hasCurrency || !hasKeyword) return;
        } else if (isKnownPaymentApp) {
            if (!hasCurrency && !hasKeyword) return;
        } else {
            // אפליקציות לא מוכרות (חנויות וכד') לא נקלטות – בתי עסק לא שולחים התראת חיוב
            return;
        }

        // Prevent rapid duplicate fire for same notification update
        long now = System.currentTimeMillis();
        String fp = pkg + "|" + title + "|" + primaryText;
        if (fp.equals(lastFingerprint) && (now - lastFingerprintTime) < 15000L) {
            return;
        }
        lastFingerprint = fp;
        lastFingerprintTime = now;

        String appName = resolveAppName(pkg);
        if (pkg.equals("com.google.android.gms")) {
            appName = "Google Wallet";
        }
        String owner = prefs.getString(KEY_OWNER, "binyamin");

        String hk = pkg + "|" + sbn.getPostTime() + "|" + fp.hashCode();
        if (isHandled(prefs, hk)) return;
        markHandled(prefs, hk);
        long ts = sbn.getPostTime() > 0 ? sbn.getPostTime() : now;
        sendToFirebase(this, title, primaryText, appName, owner, ts, null);
    }

    private String getExtraString(Bundle extras, String key) {
        try {
            CharSequence cs = extras.getCharSequence(key);
            return cs != null ? cs.toString().replaceAll("[\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]", "").trim() : "";
        } catch (Exception e) {
            return "";
        }
    }

    private String resolveAppName(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            CharSequence label = pm.getApplicationLabel(ai);
            if (label != null && label.length() > 0) return label.toString();
        } catch (Exception ignored) {}
        return pkg;
    }

    private static final String KEY_QUEUE = "send_queue";

    private static boolean postJson(JSONObject json) {
        HttpURLConnection conn = null;
        try {
            byte[] body = json.toString().getBytes(StandardCharsets.UTF_8);
            URL url = new URL(WEBHOOK_URL);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body);
            }
            int code = conn.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static synchronized void enqueue(Context ctx, JSONObject json) {
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            org.json.JSONArray arr = new org.json.JSONArray(prefs.getString(KEY_QUEUE, "[]"));
            if (arr.length() >= 50) return;
            arr.put(json);
            prefs.edit().putString(KEY_QUEUE, arr.toString()).apply();
        } catch (Exception ignored) {}
    }

    // נקרא מתוך ה-EXECUTOR (אותו תהליך) – שולח הודעות שנשמרו כשלא הייתה רשת
    private static synchronized void flushQueueSync(Context ctx) {
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            org.json.JSONArray arr = new org.json.JSONArray(prefs.getString(KEY_QUEUE, "[]"));
            if (arr.length() == 0) return;
            org.json.JSONArray left = new org.json.JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                if (!postJson(o)) left.put(o);
            }
            prefs.edit().putString(KEY_QUEUE, left.toString()).apply();
            int sent = arr.length() - left.length();
            if (sent > 0) appendLog(ctx, "🔁 נשלחו " + sent + " הודעות שהמתינו לרשת");
        } catch (Exception ignored) {}
    }

    public static void flushQueue(Context ctx) {
        final Context appCtx = ctx.getApplicationContext();
        EXECUTOR.execute(() -> flushQueueSync(appCtx));
    }

    public static void sendToFirebase(
            Context ctx,
            String title,
            String text,
            String appName,
            String owner,
            long receivedAt,
            Runnable onDone
    ) {
        final Context appCtx = ctx.getApplicationContext();
        EXECUTOR.execute(() -> {
            try {
                JSONObject json = new JSONObject();
                json.put("title", title);
                json.put("text", text);
                json.put("app", appName);
                json.put("owner", owner);
                json.put("receivedAt", receivedAt);

                boolean ok = postJson(json);
                String summary = (ok ? "✅ נשלח" : "⏳ אין רשת – נשמר ויישלח מאוחר יותר")
                        + " [" + appName + "] "
                        + (title.isEmpty() ? text : title + " — " + text);
                appendLog(appCtx, summary);
                if (ok) flushQueueSync(appCtx);
                else enqueue(appCtx, json);
            } catch (Exception e) {
                Log.w(TAG, "Failed sending expense", e);
                appendLog(appCtx, "❌ שגיאה: " + e.getMessage());
            } finally {
                if (onDone != null) onDone.run();
            }
        });
    }

    public static void appendLog(Context ctx, String line) {
        appendRingPref(ctx, KEY_LOG, line, 8);
    }

    public static void appendDiag(Context ctx, String line) {
        appendRingPref(ctx, KEY_DIAG_LOG, line, 12);
    }

    private static void appendRingPref(Context ctx, String key, String line, int maxLines) {
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String time = new SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(new Date());
            String entry = time + " • " + (line.length() > 120 ? line.substring(0, 120) + "…" : line);
            String prev = prefs.getString(key, "");
            String[] parts = prev.isEmpty() ? new String[0] : prev.split("\n");
            StringBuilder sb = new StringBuilder(entry);
            int limit = Math.min(parts.length, maxLines - 1);
            for (int i = 0; i < limit; i++) {
                sb.append("\n").append(parts[i]);
            }
            prefs.edit().putString(key, sb.toString()).apply();
        } catch (Exception ignored) {}
    }
}
