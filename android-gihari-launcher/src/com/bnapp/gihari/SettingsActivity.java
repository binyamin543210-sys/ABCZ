package com.bnapp.gihari;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;
import java.util.ArrayList;

/** מסך הגדרות: מילת השכמה "הלו ג'יחרי", הגדרה כעוזר ראשי והרשאות. */
public class SettingsActivity extends Activity {
    private static final int REQ_PERMS = 41;
    private Switch wakeSwitch;
    private TextView statusView;
    private TextView diagView;
    private boolean binding = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        int pad = dp(18);
        ScrollView scroll = new ScrollView(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(pad, dp(36), pad, pad);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        root.setBackgroundColor(Color.parseColor("#f8fafc"));
        scroll.addView(root);

        root.addView(text("🎙️ ג'יחרי – הפעלה מהירה", 22, true));
        root.addView(text("שלוש דרכים לקרוא לג'יחרי גם כשהמסך כבוי:", 14, false));

        root.addView(text("1) \"הלו ג'יחרי\" (האזנה ברקע)", 16, true));
        wakeSwitch = new Switch(this);
        wakeSwitch.setText("הפעל האזנה ל\"הלו ג'יחרי\"");
        wakeSwitch.setTextSize(15);
        wakeSwitch.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        root.addView(wakeSwitch);
        root.addView(text("מציגה התראה קבועה וצורכת מעט סוללה. אחרי הפעלה מחדש של הטלפון צריך להפעיל פעם אחת מחדש.", 12, false));
        root.addView(button("אפשר \"הצגה מעל אפליקציות\" (נדרש לפתיחה אוטומטית כשהמסך כבוי)", v -> {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
            } catch (Exception e) {
                toast("לא ניתן לפתוח את ההגדרה");
            }
        }));
        root.addView(button("פטור מחיסכון בסוללה (מונע מהמערכת לכבות את ההאזנה)", v -> {
            try {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (Exception e) {
                toast("לא ניתן לפתוח את ההגדרה");
            }
        }));

        root.addView(text("2) לחיצה מיוחדת (0% סוללה)", 16, true));
        root.addView(text("הגדר את ג'יחרי כעוזר דיגיטלי ראשי: אז לחיצה ארוכה על כפתור הצד/הבית פותחת את ג'יחרי.", 12, false));
        root.addView(button("הגדר את ג'יחרי כעוזר דיגיטלי", v -> openAssistantSettings()));

        root.addView(text("3) אייקון \"ג'יחרי\"", 16, true));
        root.addView(text("האייקון \"ג'יחרי\" במגירת האפליקציות פותח את BNAPP עם ג'יחרי מאזין. מתאים ל\"היי גוגל, פתח ג'יחרי\" ולכפתור צד (לחיצה כפולה → פתח אפליקציה).", 12, false));
        root.addView(button("🔔 בדיקה: פתח עכשיו את ג'יחרי", v -> {
            if (!Launch.openGihari(this)) toast("BNAPP לא נמצאה");
        }));

        statusView = text("", 13, false);
        statusView.setPadding(0, dp(14), 0, 0);
        root.addView(statusView);
        diagView = text("", 13, false);
        diagView.setBackgroundColor(Color.parseColor("#e2e8f0"));
        diagView.setPadding(dp(10), dp(10), dp(10), dp(10));
        root.addView(diagView);
        root.addView(button("➕ למד את מה ששמע עכשיו כמילת השכמה", v -> {
            String heard = WakeWordService.diagHeard.replace("✔", "").trim();
            if (heard.length() < 3) {
                toast("אמור קודם \"הלו ג'יחרי\" כדי שאשמע ואלמד");
                return;
            }
            Launch.addCustomWakePhrase(this, heard);
            toast("נלמד! מעכשיו גם \"" + heard + "\" יפעיל את ג'יחרי ✅");
        }));
        setContentView(scroll);

        wakeSwitch.setOnCheckedChangeListener((btn, checked) -> {
            if (binding) return;
            if (checked) enableWake(); else disableWake();
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
        diagTicker.run();
    }

    @Override
    protected void onPause() {
        super.onPause();
        wakeSwitch.removeCallbacks(diagTicker);
    }

    private final Runnable diagTicker = new Runnable() {
        @Override
        public void run() {
            if (diagView != null) {
                String heard = WakeWordService.diagHeard;
                diagView.setText("🔍 אבחון חי:\n"
                    + "מצב: " + (WakeWordService.running ? WakeWordService.diagState : "שירות כבוי") + "\n"
                    + "מנוע: " + WakeWordService.diagEngine + " | מחזורי האזנה: " + WakeWordService.diagCycles + "\n"
                    + "מה שמעתי: " + (heard.isEmpty() ? "—" : heard) + "\n"
                    + "שגיאה אחרונה: " + (WakeWordService.diagError.isEmpty() ? "—" : WakeWordService.diagError));
            }
            if (wakeSwitch != null) wakeSwitch.postDelayed(this, 700);
        }
    };

    private void enableWake() {
        ArrayList<String> need = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.RECORD_AUDIO);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            need.add("android.permission.POST_NOTIFICATIONS");
        }
        if (!need.isEmpty()) {
            requestPermissions(need.toArray(new String[0]), REQ_PERMS);
            return;
        }
        startWake();
    }

    private void startWake() {
        Launch.setWakeEnabled(this, true);
        Intent i = new Intent(this, WakeWordService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
        } catch (Exception e) {
            toast("לא ניתן להפעיל האזנה: " + e.getMessage());
            Launch.setWakeEnabled(this, false);
        }
        wakeSwitch.postDelayed(this::refresh, 600);
    }

    private void disableWake() {
        Launch.setWakeEnabled(this, false);
        startService(new Intent(this, WakeWordService.class).setAction(WakeWordService.ACTION_STOP));
        wakeSwitch.postDelayed(this::refresh, 400);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_PERMS) return;
        boolean micOk = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        if (micOk) {
            startWake();
        } else {
            toast("נדרשת הרשאת מיקרופון");
            refresh();
        }
    }

    private void openAssistantSettings() {
        String[] actions = new String[] {
            "android.settings.VOICE_INPUT_SETTINGS",
            Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS,
            Settings.ACTION_SETTINGS
        };
        for (String a : actions) {
            try {
                startActivity(new Intent(a));
                toast("בחר \"אפליקציית עוזר דיגיטלי\" ← ג'יחרי");
                return;
            } catch (Exception ignored) {
            }
        }
        toast("פתח: הגדרות ← אפליקציות ← בחירת אפליקציות ברירת מחדל ← עוזר דיגיטלי");
    }

    private boolean isDefaultAssistant() {
        try {
            String v = Settings.Secure.getString(getContentResolver(), "assistant");
            return v != null && v.contains(getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    private void refresh() {
        binding = true;
        wakeSwitch.setChecked(Launch.wakeEnabled(this) && WakeWordService.running);
        binding = false;
        boolean mic = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        boolean overlay = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this);
        StringBuilder sb = new StringBuilder();
        sb.append("מצב נוכחי:\n");
        sb.append(WakeWordService.running ? "✅ האזנה ל\"הלו ג'יחרי\": פעילה\n" : "⚪ האזנה ל\"הלו ג'יחרי\": כבויה\n");
        sb.append(isDefaultAssistant() ? "✅ עוזר דיגיטלי ראשי: ג'יחרי\n" : "⚪ עוזר דיגיטלי ראשי: לא מוגדר\n");
        sb.append(overlay ? "✅ הצגה מעל אפליקציות: מאושר\n" : "⚠️ הצגה מעל אפליקציות: חסר (פתיחה כשהמסך כבוי תיעשה דרך התראה)\n");
        sb.append(mic ? "✅ מיקרופון: מאושר\n" : "⚪ מיקרופון: טרם אושר\n");
        sb.append(Launch.isBnappInstalled(this) ? "✅ BNAPP מותקנת" : "❌ BNAPP לא מותקנת");
        statusView.setText(sb.toString());
    }

    private TextView text(String s, int sp, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(Color.parseColor("#0f172a"));
        t.setGravity(Gravity.START);
        t.setPadding(0, dp(bold ? 14 : 4), 0, dp(4));
        if (bold) t.setTypeface(t.getTypeface(), android.graphics.Typeface.BOLD);
        return t;
    }

    private Button button(String label, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setOnClickListener(l);
        return b;
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_LONG).show();
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
