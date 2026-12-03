package com.bnapp.financelistener;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {

    private TextView statusText;
    private TextView logText;
    private TextView diagText;
    private Button btnBinyamin;
    private Button btnNana;
    private Button btnShared;
    private Button btnToggle;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.parseColor("#0F172A"));

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(20);
        root.setPadding(pad, dp(42), pad, dp(28));
        scroll.addView(root);

        // Header
        TextView title = new TextView(this);
        title.setText("💰 BNAPP כספים אוטומטי (v1.4)");
        title.setTextSize(21f);
        title.setTypeface(null, Typeface.BOLD);
        title.setTextColor(Color.WHITE);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("קולט אוטומטית התראות מ-Google Wallet, Samsung Wallet, כרטיסי אשראי, Bit, PayBox ובנקים — ושולח ל-BNAPP.");
        subtitle.setTextSize(13f);
        subtitle.setTextColor(Color.parseColor("#CBD5E1"));
        subtitle.setGravity(Gravity.CENTER);
        subtitle.setPadding(0, dp(8), 0, dp(16));
        root.addView(subtitle);

        // Status Card
        LinearLayout statusCard = makeCard();
        statusText = new TextView(this);
        statusText.setTextSize(15f);
        statusText.setTypeface(null, Typeface.BOLD);
        statusText.setGravity(Gravity.CENTER);
        statusCard.addView(statusText);

        Button btnPerm = makeButton("🔓 פתח הרשאת גישה להתראות", "#0284C7", "#FFFFFF");
        btnPerm.setOnClickListener(v -> {
            try {
                startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
            } catch (Exception e) {
                Toast.makeText(this, "פתח הגדרות ← גישה להתראות ואשר את BNAPP כספים", Toast.LENGTH_LONG).show();
            }
        });
        statusCard.addView(btnPerm);

        Button btnBattery = makeButton("🔋 בטל חיסכון בסוללה (חובה בגלקסי)", "#475569", "#FFFFFF");
        btnBattery.setOnClickListener(v -> {
            try {
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                i.setData(Uri.parse("package:" + getPackageName()));
                startActivity(i);
                Toast.makeText(this, "כנס ל'סוללה' ובחר 'ללא הגבלה'", Toast.LENGTH_LONG).show();
            } catch (Exception e) {
                Toast.makeText(this, "הגדרות ← יישומים ← BNAPP כספים ← סוללה ← ללא הגבלה", Toast.LENGTH_LONG).show();
            }
        });
        statusCard.addView(btnBattery);

        Button btnScan = makeButton("🔄 סרוק התראות פתוחות עכשיו", "#7c3aed", "#FFFFFF");
        btnScan.setOnClickListener(v -> {
            int n = PaymentNotificationService.scanActiveNow();
            if (n == -1) {
                Toast.makeText(this, "השירות לא מחובר. אשר גישה להתראות (כפתור למעלה) ופתח שוב", Toast.LENGTH_LONG).show();
            } else if (n < 0) {
                Toast.makeText(this, "שגיאה בקריאת ההתראות הפתוחות", Toast.LENGTH_LONG).show();
            } else {
                Toast.makeText(this, "נסרקו " + n + " התראות פתוחות. בדוק בטאב כספים", Toast.LENGTH_LONG).show();
            }
            refreshUI();
        });
        statusCard.addView(btnScan);

        btnToggle = makeButton("⏸️ השהה קליטה זמנית", "#334155", "#FFFFFF");
        btnToggle.setOnClickListener(v -> {
            SharedPreferences prefs = getSharedPreferences(PaymentNotificationService.PREFS_NAME, MODE_PRIVATE);
            boolean cur = prefs.getBoolean(PaymentNotificationService.KEY_ENABLED, true);
            prefs.edit().putBoolean(PaymentNotificationService.KEY_ENABLED, !cur).apply();
            refreshUI();
        });
        statusCard.addView(btnToggle);
        root.addView(statusCard);

        // Owner Card
        LinearLayout ownerCard = makeCard();
        TextView ownerLbl = new TextView(this);
        ownerLbl.setText("👤 לאיזה משתמש לשייך את הקניות מהטלפון הזה?");
        ownerLbl.setTextColor(Color.WHITE);
        ownerLbl.setTextSize(14f);
        ownerLbl.setTypeface(null, Typeface.BOLD);
        ownerLbl.setPadding(0, 0, 0, dp(10));
        ownerCard.addView(ownerLbl);

        LinearLayout ownerRow = new LinearLayout(this);
        ownerRow.setOrientation(LinearLayout.HORIZONTAL);
        btnBinyamin = makeOwnerChip("בנימין", "binyamin");
        btnNana = makeOwnerChip("ננה", "nana");
        btnShared = makeOwnerChip("משותף", "shared");
        ownerRow.addView(btnBinyamin);
        ownerRow.addView(btnNana);
        ownerRow.addView(btnShared);
        ownerCard.addView(ownerRow);
        root.addView(ownerCard);

        // Test & Log Card
        LinearLayout logCard = makeCard();
        Button btnTest = makeButton("🧪 שלח קנייה לדוגמה לבדיקה (₪12.34)", "#059669", "#FFFFFF");
        btnTest.setOnClickListener(v -> {
            SharedPreferences prefs = getSharedPreferences(PaymentNotificationService.PREFS_NAME, MODE_PRIVATE);
            String owner = prefs.getString(PaymentNotificationService.KEY_OWNER, "binyamin");
            Toast.makeText(this, "שולח בדיקה ל-BNAPP...", Toast.LENGTH_SHORT).show();
            PaymentNotificationService.sendToFirebase(
                    this,
                    "קפה ארומה (בדיקה)",
                    "בוצעה עסקה בסך 12.34 ₪",
                    "בדיקה",
                    owner,
                    System.currentTimeMillis(),
                    () -> runOnUiThread(() -> {
                        refreshUI();
                        Toast.makeText(this, "✅ נשלח! בדוק בטאב 💰 כספים ב-BNAPP", Toast.LENGTH_LONG).show();
                    })
            );
        });
        logCard.addView(btnTest);

        TextView logHeader = new TextView(this);
        logHeader.setText("📋 קליטות שנשלחו:");
        logHeader.setTextColor(Color.WHITE);
        logHeader.setTextSize(14f);
        logHeader.setTypeface(null, Typeface.BOLD);
        logHeader.setPadding(0, dp(14), 0, dp(6));
        logCard.addView(logHeader);

        logText = new TextView(this);
        logText.setTextColor(Color.parseColor("#CBD5E1"));
        logText.setTextSize(12.5f);
        logText.setLineSpacing(dp(4), 1f);
        logCard.addView(logText);

        TextView diagHeader = new TextView(this);
        diagHeader.setText("🔍 לוג אבחון (התראות תשלום שזוהו במכשיר):");
        diagHeader.setTextColor(Color.parseColor("#38BDF8"));
        diagHeader.setTextSize(13.5f);
        diagHeader.setTypeface(null, Typeface.BOLD);
        diagHeader.setPadding(0, dp(16), 0, dp(6));
        logCard.addView(diagHeader);

        diagText = new TextView(this);
        diagText.setTextColor(Color.parseColor("#94A3B8"));
        diagText.setTextSize(11.5f);
        diagText.setLineSpacing(dp(3), 1f);
        logCard.addView(diagText);

        Button btnCopyDiag = makeButton("📋 העתק לוג אבחון", "#1E40AF", "#FFFFFF");
        btnCopyDiag.setOnClickListener(v -> {
            SharedPreferences prefs = getSharedPreferences(PaymentNotificationService.PREFS_NAME, MODE_PRIVATE);
            String d = prefs.getString(PaymentNotificationService.KEY_DIAG_LOG, "");
            String l = prefs.getString(PaymentNotificationService.KEY_LOG, "");
            String all = "=== SENT ===\n" + l + "\n\n=== DIAG ===\n" + d;
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("BNAPP Finance Log", all));
                Toast.makeText(this, "✅ הלוג הועתק!", Toast.LENGTH_SHORT).show();
            }
        });
        logCard.addView(btnCopyDiag);

        root.addView(logCard);

        setContentView(scroll);
    }

    @Override
    protected void onResume() {
        super.onResume();
        try {
            if (Build.VERSION.SDK_INT >= 24 && isListenerEnabled()) {
                NotificationListenerService.requestRebind(new ComponentName(this, PaymentNotificationService.class));
            }
        } catch (Exception ignored) {}
        PaymentNotificationService.flushQueue(this);
        refreshUI();
    }

    private boolean isListenerEnabled() {
        String flat = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        if (flat == null || flat.isEmpty()) return false;
        ComponentName cn = new ComponentName(this, PaymentNotificationService.class);
        return flat.contains(cn.flattenToString()) || flat.contains(getPackageName());
    }

    private void refreshUI() {
        SharedPreferences prefs = getSharedPreferences(PaymentNotificationService.PREFS_NAME, MODE_PRIVATE);
        boolean permOk = isListenerEnabled();
        boolean enabled = prefs.getBoolean(PaymentNotificationService.KEY_ENABLED, true);
        String owner = prefs.getString(PaymentNotificationService.KEY_OWNER, "binyamin");

        if (!permOk) {
            statusText.setText("⚠️ נדרשת הרשאת גישה להתראות (לחץ למטה ואשר)");
            statusText.setTextColor(Color.parseColor("#FBBF24"));
        } else if (!enabled) {
            statusText.setText("⏸️ הקליטה האוטומטית מושהית כרגע");
            statusText.setTextColor(Color.parseColor("#94A3B8"));
        } else {
            long last = prefs.getLong("last_any", 0L);
            String lastTxt = last > 0
                    ? new SimpleDateFormat("dd/MM HH:mm", Locale.getDefault()).format(new Date(last))
                    : "עדיין לא התקבלה";
            statusText.setText("✅ מחובר ופעיל! כל קנייה נקלטת אוטומטית\n🔔 התראה אחרונה שהמכשיר ראה: " + lastTxt);
            statusText.setTextColor(Color.parseColor("#34D399"));
        }

        btnToggle.setText(enabled ? "⏸️ השהה קליטה זמנית" : "▶️ הפעל קליטה מחדש");

        styleChip(btnBinyamin, "binyamin".equals(owner));
        styleChip(btnNana, "nana".equals(owner));
        styleChip(btnShared, "shared".equals(owner));

        String log = prefs.getString(PaymentNotificationService.KEY_LOG, "");
        logText.setText(log.isEmpty() ? "עדיין לא נשלחו קניות." : log);

        String diag = prefs.getString(PaymentNotificationService.KEY_DIAG_LOG, "");
        diagText.setText(diag.isEmpty() ? "עדיין לא נקלטו התראות תשלום מהמכשיר." : diag);
    }

    private Button makeOwnerChip(String label, String value) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(13.5f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(42), 1f);
        lp.setMargins(dp(4), 0, dp(4), 0);
        b.setLayoutParams(lp);
        b.setOnClickListener(v -> {
            getSharedPreferences(PaymentNotificationService.PREFS_NAME, MODE_PRIVATE)
                    .edit().putString(PaymentNotificationService.KEY_OWNER, value).apply();
            refreshUI();
        });
        return b;
    }

    private void styleChip(Button b, boolean active) {
        GradientDrawable gd = new GradientDrawable();
        gd.setCornerRadius(dp(12));
        gd.setColor(Color.parseColor(active ? "#0284C7" : "#0F172A"));
        gd.setStroke(dp(1), Color.parseColor(active ? "#38BDF8" : "#334155"));
        b.setBackground(gd);
        b.setTextColor(active ? Color.WHITE : Color.parseColor("#CBD5E1"));
    }

    private LinearLayout makeCard() {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable gd = new GradientDrawable();
        gd.setCornerRadius(dp(16));
        gd.setColor(Color.parseColor("#1E293B"));
        gd.setStroke(dp(1), Color.parseColor("#334155"));
        card.setBackground(gd);
        int p = dp(16);
        card.setPadding(p, p, p, p);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        lp.setMargins(0, 0, 0, dp(14));
        card.setLayoutParams(lp);
        return card;
    }

    private Button makeButton(String label, String bgHex, String fgHex) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(14f);
        b.setTextColor(Color.parseColor(fgHex));
        GradientDrawable gd = new GradientDrawable();
        gd.setCornerRadius(dp(12));
        gd.setColor(Color.parseColor(bgHex));
        b.setBackground(gd);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(46)
        );
        lp.setMargins(0, dp(10), 0, 0);
        b.setLayoutParams(lp);
        return b;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
