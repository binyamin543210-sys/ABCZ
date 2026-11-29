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
    public static final String KEY_ENABLED = "enabled";

    public static final String WEBHOOK_URL =
            "https://bnapp-ddcbf-default-rtdb.europe-west1.firebasedatabase.app/expensesInbox.json";

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    // Known Israeli payment, wallet, credit card & banking apps
    private static final Set<String> PAYMENT_PACKAGES = new HashSet<>(Arrays.asList(
            "com.google.android.apps.walletnfcrel", // Google Wallet
            "com.google.android.apps.nbu.paisa.user", // Google Pay
            "com.samsung.android.spay", // Samsung Wallet / Pay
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

    // SMS / Messaging packages (allowed ONLY when text explicitly looks like a payment charge)
    private static final Set<String> SMS_PACKAGES = new HashSet<>(Arrays.asList(
            "com.google.android.apps.messaging",
            "com.samsung.android.messaging"
    ));

    private static final Pattern CURRENCY_PATTERN = Pattern.compile(
            "(₪|ש\"ח|ש״ח|שח\\b|שקל|\\bILS\\b|\\bNIS\\b|\\$|€)",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern CHARGE_KEYWORD_PATTERN = Pattern.compile(
            "(עסקה|רכישה|קנייה|קניה|חיוב|חויב|תשלום|שולם|שילמת|העברת|בוצע|אושרה|paid|spent|purchase|charged|transaction)",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern IGNORE_PATTERN = Pattern.compile(
            "(קוד\\s*(אימות|אישור|חד\\s*פעמי|סודי)|סיסמה\\s*חד\\s*פעמית|\\bOTP\\b|verification\\s*code|נדחתה|נכשלה|declined|failed|קיבלת|התקבל|הועבר אליך|זיכוי|החזר|refund)",
            Pattern.CASE_INSENSITIVE
    );

    private static String lastFingerprint = "";
    private static long lastFingerprintTime = 0L;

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

        CharSequence titleCs = extras.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence textCs = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (textCs == null || textCs.length() == 0) {
            textCs = extras.getCharSequence(Notification.EXTRA_TEXT);
        }

        String title = titleCs != null ? titleCs.toString().trim() : "";
        String text = textCs != null ? textCs.toString().trim() : "";
        String combined = (title + " " + text).trim();
        if (combined.isEmpty()) return;

        // Filter out OTP / declined / refunds locally on device
        if (IGNORE_PATTERN.matcher(combined).find()) return;

        boolean isKnownPaymentApp = PAYMENT_PACKAGES.contains(pkg)
                || pkg.toLowerCase(Locale.US).contains("wallet")
                || pkg.toLowerCase(Locale.US).contains("isracard")
                || pkg.toLowerCase(Locale.US).contains("paybox")
                || pkg.toLowerCase(Locale.US).contains("leumi")
                || pkg.toLowerCase(Locale.US).contains("hapoalim")
                || pkg.toLowerCase(Locale.US).contains("discount")
                || pkg.toLowerCase(Locale.US).contains("mizrahi");

        boolean isSmsApp = SMS_PACKAGES.contains(pkg);

        if (isKnownPaymentApp) {
            if (!CURRENCY_PATTERN.matcher(combined).find() && !CHARGE_KEYWORD_PATTERN.matcher(combined).find()) {
                return;
            }
        } else if (isSmsApp) {
            // SMS must have BOTH a currency sign AND a charge keyword so private SMS are never sent
            if (!CURRENCY_PATTERN.matcher(combined).find() || !CHARGE_KEYWORD_PATTERN.matcher(combined).find()) {
                return;
            }
        } else {
            return;
        }

        // Prevent rapid duplicate fire for same notification update
        long now = System.currentTimeMillis();
        String fp = pkg + "|" + title + "|" + text;
        if (fp.equals(lastFingerprint) && (now - lastFingerprintTime) < 15000L) {
            return;
        }
        lastFingerprint = fp;
        lastFingerprintTime = now;

        String appName = resolveAppName(pkg);
        String owner = prefs.getString(KEY_OWNER, "binyamin");

        sendToFirebase(this, title, text, appName, owner, now, null);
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
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String time = new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date());
            String entry = time + " • " + (line.length() > 110 ? line.substring(0, 110) + "…" : line);
            String prev = prefs.getString(KEY_LOG, "");
            String[] parts = prev.isEmpty() ? new String[0] : prev.split("\n");
            StringBuilder sb = new StringBuilder(entry);
            int limit = Math.min(parts.length, 7);
            for (int i = 0; i < limit; i++) {
                sb.append("\n").append(parts[i]);
            }
            prefs.edit().putString(KEY_LOG, sb.toString()).apply();
        } catch (Exception ignored) {}
    }
}
