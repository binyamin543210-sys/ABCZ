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
import java.util.Locale;

/** מסך הגדרות: אימון קול "הלו ג'יחרי", הפעלת האזנה, עוזר ראשי והרשאות. */
public class SettingsActivity extends Activity {
    private static final int REQ_PERMS = 41;
    private Switch wakeSwitch;
    private TextView statusView;
    private TextView diagView;
    private TextView multView;
    private boolean binding = false;
    private boolean pendingTrain = false;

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

        root.addView(text("1) \"הלו ג'יחרי\" – מזהה את הקול שלך", 16, true));
        root.addView(text("המיקרופון נשאר פתוח ברציפות (בלי הבהוב) והאפליקציה משווה למה שהקלטת. עובד לפי הקול והמבטא שלך – כולל הסלנג התימני. שלב ראשון: אימון של 5 הקלטות.", 12, false));
        root.addView(button("🎓 אמן על הקול שלי (5 פעמים \"הלו ג'יחרי\")", v -> startTraining()));
        wakeSwitch = new Switch(this);
        wakeSwitch.setText("הפעל האזנה ל\"הלו ג'יחרי\"");
        wakeSwitch.setTextSize(15);
        wakeSwitch.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        root.addView(wakeSwitch);

        multView = text("", 13, false);
        root.addView(multView);
        LinearLayout sens = new LinearLayout(this);
        sens.setOrientation(LinearLayout.HORIZONTAL);
        sens.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        Button more = button("➕ רגישות (תופס יותר)", v -> { Launch.setMult(this, Launch.getMult(this) + 0.1f); refresh(); });
        Button less = button("➖ רגישות (פחות הפעלות שווא)", v -> { Launch.setMult(this, Launch.getMult(this) - 0.1f); refresh(); });
        sens.addView(more, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        sens.addView(less, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        root.addView(sens);
        root.addView(button("🗑️ מחק אימון קול", v -> {
            stopService(new Intent(this, WakeWordService.class));
            WakeWordService.templatesFile(this).delete();
            Launch.setWakeEnabled(this, false);
            toast("האימון נמחק");
            refresh();
        }));
        root.addView(button("אפשר \"הצגה מעל אפליקציות\" (פתיחה אוטומטית כשהמסך כבוי)", v -> {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
            } catch (Exception e) {
                toast("לא ניתן לפתוח את ההגדרה");
            }
        }));
        root.addView(button("פטור מחיסכון בסוללה (מונע כיבוי ההאזנה)", v -> {
            try {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (Exception e) {
                toast("לא ניתן לפתוח את ההגדרה");
            }
        }));

        root.addView(text("2) לחיצה מיוחדת (0% סוללה)", 16, true));
        root.addView(text("הגדר את ג'יחרי כעוזר דיגיטלי ראשי: לחיצה ארוכה על כפתור הצד/הבית פותחת את ג'יחרי.", 12, false));
        root.addView(button("הגדר את ג'יחרי כעוזר דיגיטלי", v -> openAssistantSettings()));

        root.addView(text("3) אייקון \"ג'יחרי\"", 16, true));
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
        if (wakeSwitch != null) wakeSwitch.removeCallbacks(diagTicker);
    }

    private final Runnable diagTicker = new Runnable() {
        @Override
        public void run() {
            if (diagView != null) {
                StringBuilder sb = new StringBuilder("🔍 אבחון חי:\n");
                sb.append("מצב: ").append(WakeWordService.running ? WakeWordService.diagState : "השירות כבוי").append("\n");
                if (WakeWordService.trainMode) {
                    sb.append("אימון: ").append(WakeWordService.trainCount).append("/").append(WakeWordService.TRAIN_SAMPLES).append("\n");
                }
                sb.append(String.format(Locale.US, "עוצמת קול: %.0f dB | רעש רקע: %.0f dB\n", WakeWordService.diagLevelDb, WakeWordService.diagNoiseDb));
                sb.append("משפטים שנקלטו: ").append(WakeWordService.diagUtterances).append("\n");
                sb.append("אחרון: ").append(WakeWordService.diagLast.isEmpty() ? "—" : WakeWordService.diagLast).append("\n");
                sb.append("ציונים אחרונים (1.0 = בדיוק כמו האימון; צריך ≤ ")
                    .append(String.format(Locale.US, "%.1f", Launch.getMult(SettingsActivity.this))).append("): ")
                    .append(WakeWordService.diagScores.isEmpty() ? "—" : WakeWordService.diagScores).append("\n");
                sb.append("שגיאה: ").append(WakeWordService.diagError.isEmpty() ? "—" : WakeWordService.diagError);
                diagView.setText(sb.toString());
            }
            if (wakeSwitch != null) wakeSwitch.postDelayed(this, 500);
        }
    };

    private int templateCount() {
        return WakeEngine.loadTemplates(WakeWordService.templatesFile(this)).size();
    }

    private boolean ensurePermissions(boolean train) {
        ArrayList<String> need = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.RECORD_AUDIO);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            need.add("android.permission.POST_NOTIFICATIONS");
        }
        if (!need.isEmpty()) {
            pendingTrain = train;
            requestPermissions(need.toArray(new String[0]), REQ_PERMS);
            return false;
        }
        return true;
    }

    private void startTraining() {
        if (!ensurePermissions(true)) return;
        launchService(true);
        toast("אמור \"הלו ג'יחרי\" 5 פעמים בקול רגיל (צפצוף = התקבל)");
    }

    private void enableWake() {
        if (templateCount() < 3) {
            toast("קודם צריך אימון קול: לחץ \"אמן על הקול שלי\"");
            binding = true;
            wakeSwitch.setChecked(false);
            binding = false;
            return;
        }
        if (!ensurePermissions(false)) return;
        Launch.setWakeEnabled(this, true);
        launchService(false);
    }

    private void launchService(boolean train) {
        Intent i = new Intent(this, WakeWordService.class);
        i.putExtra(WakeWordService.EXTRA_TRAIN, train);
        try {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
        } catch (Exception e) {
            toast("לא ניתן להפעיל האזנה: " + e.getMessage());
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
            if (pendingTrain) startTraining(); else enableWake();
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
        wakeSwitch.setChecked(WakeWordService.running && !WakeWordService.trainMode);
        binding = false;
        multView.setText(String.format(Locale.US, "רגישות נוכחית: סף %.1f (1.1 = מחמיר מאוד, 2.0 = מתירני מאוד)", Launch.getMult(this)));
        boolean mic = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        boolean overlay = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this);
        int tc = templateCount();
        StringBuilder sb = new StringBuilder();
        sb.append("מצב נוכחי:\n");
        sb.append(tc >= 3 ? "✅ אימון קול: " + tc + " הקלטות\n" : "⚠️ אימון קול: טרם בוצע\n");
        sb.append(WakeWordService.running && !WakeWordService.trainMode ? "✅ האזנה ל\"הלו ג'יחרי\": פעילה\n" : "⚪ האזנה ל\"הלו ג'יחרי\": כבויה\n");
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
