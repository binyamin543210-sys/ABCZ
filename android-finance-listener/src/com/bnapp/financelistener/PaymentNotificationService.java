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

    private static String lastFingerprint = "";
    private static long lastFingerprintTime = 0L;

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        appendDiag(this, "🟢 השירות התחבר למערכת ההתראות");
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (!prefs.getBoolean(KEY_ENABLED, true)) return;

        String pkg = sbn.getPackageName();
        if (pkg == null || pkg.equals(getPackageName())) return;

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

        if (isStrictPkg) {
            // For GMS (Google Play Services) and SMS: require currency sign
            // For SMS also require a charge keyword so private messages are never sent
            if (!hasCurrency) return;
            if (!pkg.equals("com.google.android.gms") && !hasKeyword) return;
        } else if (isKnownPaymentApp) {
            if (!hasCurrency && !hasKeyword) return;
        } else {
            // Unknown app: ONLY accept if it has BOTH currency sign AND explicit charge keyword (e.g. a bank/card app with a new package name)
            if (!hasCurrency || !hasKeyword) return;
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

        sendToFirebase(this, title, primaryText, appName, owner, now, null);
    }

    private String getExtraString(Bundle extras, String key) {
        try {
            CharSequence cs = extras.getCharSequence(key);
            return cs != null ? cs.toString().trim() : "";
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
            HttpURLConnection conn = null;
            try {
                JSONObject json = new JSONObject();
                json.put("title", title);
                json.put("text", text);
                json.put("app", appName);
                json.put("owner", owner);
                json.put("receivedAt", receivedAt);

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
                String summary = (code >= 200 && code < 300 ? "✅ נשלח" : "⚠️ שגיאה " + code)
                        + " [" + appName + "] "
                        + (title.isEmpty() ? text : title + " — " + text);
                appendLog(appCtx, summary);
            } catch (Exception e) {
                Log.w(TAG, "Failed sending expense", e);
                appendLog(appCtx, "❌ שגיאת רשת: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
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
