package com.bnapp.gihari;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import java.util.ArrayList;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * "הלו ג'יחרי": האזנה רציפה ברקע בעזרת זיהוי הדיבור של גוגל (חינם, בלי ספריות).
 * מזהה את השם "ג'יחרי" בתוצאות החלקיות, מדליק מסך ופותח את BNAPP עם ג'יחרי מאזין.
 */
public class WakeWordService extends Service {
    static final String ACTION_STOP = "com.bnapp.gihari.STOP_WAKE";
    private static final String CH_LISTEN = "gihari_wake_listen";
    private static final String CH_CALL = "gihari_wake_call";
    private static final int NID_LISTEN = 7301;
    private static final int NID_CALL = 7302;
    private static final long PAUSE_AFTER_TRIGGER_MS = 45000L;

    static volatile boolean running = false;

    // ---- אבחון חי (מוצג במסך ההגדרות) ----
    static volatile String diagHeard = "";
    static volatile String diagError = "";
    static volatile String diagState = "";
    static volatile int diagCycles = 0;
    static volatile String diagEngine = "";

    static String errorName(int e) {
        switch (e) {
            case 1: return "שגיאת רשת (1)";
            case 2: return "רשת לא זמינה (2)";
            case 3: return "שגיאת אודיו (3)";
            case 4: return "שגיאת שרת (4)";
            case 5: return "שגיאת לקוח (5)";
            case 6: return "לא נשמע דיבור (6)";
            case 7: return "לא זוהה טקסט (7)";
            case 8: return "מזהה עסוק (8)";
            case 9: return "אין הרשאה (9)";
            case 10: return "יותר מדי בקשות (10)";
            case 11: return "השירות מנותק (11)";
            case 12: return "שפה לא נתמכת (12)";
            case 13: return "שפה לא זמינה (13)";
            default: return "שגיאה " + e;
        }
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable restartRunnable = new Runnable() {
        @Override public void run() { startListening(); }
    };
    private SpeechRecognizer recognizer;
    private boolean loopActive = false;
    private boolean preferOffline = false;
    private int errorStreak = 0;
    private long pausedUntil = 0L;
    private boolean triggeredThisSession = false;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            Launch.setWakeEnabled(this, false);
            stopLoop();
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            Launch.setWakeEnabled(this, false);
            stopSelf();
            return START_NOT_STICKY;
        }
        createChannels();
        Notification n = buildListeningNotification();
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NID_LISTEN, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            } else {
                startForeground(NID_LISTEN, n);
            }
        } catch (Exception e) {
            Launch.setWakeEnabled(this, false);
            stopSelf();
            return START_NOT_STICKY;
        }
        running = true;
        if (!loopActive) {
            loopActive = true;
            handler.post(this::startListening);
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        stopLoop();
        running = false;
        super.onDestroy();
    }

    private void stopLoop() {
        loopActive = false;
        running = false;
        handler.removeCallbacksAndMessages(null);
        destroyRecognizer();
    }

    private void destroyRecognizer() {
        try {
            if (recognizer != null) {
                recognizer.cancel();
                recognizer.destroy();
            }
        } catch (Exception ignored) {
        }
        recognizer = null;
    }

    private void scheduleRestart(long delayMs) {
        if (!loopActive) return;
        handler.removeCallbacks(restartRunnable);
        handler.postDelayed(restartRunnable, delayMs);
    }

    private void startListening() {
        if (!loopActive) return;
        long now = System.currentTimeMillis();
        if (now < pausedUntil) {
            diagState = "בהפסקה אחרי הפעלה";
            scheduleRestart(pausedUntil - now + 300);
            return;
        }
        destroyRecognizer();
        triggeredThisSession = false;
        diagCycles++;
        try {
            // קודם זיהוי הדיבור של גוגל במפורש (כשג'יחרי הוא העוזר הראשי ברירת המחדל היא שירות המעטפת שלנו),
            // ואם הוא לא נטען – חוזרים לברירת המחדל של המערכת.
            boolean useGoogle = Launch.isGoogleAppInstalled(this) && errorStreak < 4;
            if (useGoogle) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(this,
                    new ComponentName(Launch.GOOGLE_APP_PKG, Launch.GOOGLE_RECOGNIZER));
                diagEngine = "Google";
            } else if (SpeechRecognizer.isRecognitionAvailable(this)) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(this);
                diagEngine = "ברירת מחדל";
            }
            if (recognizer == null) {
                diagState = "אין שירות זיהוי דיבור זמין";
                scheduleRestart(10000);
                return;
            }
            recognizer.setRecognitionListener(listener);
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "he-IL");
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "he-IL");
            i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5);
            i.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
            if (preferOffline) i.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            diagState = "מאזין…";
            recognizer.startListening(i);
        } catch (Exception e) {
            diagError = "חריגה: " + e.getClass().getSimpleName();
            errorStreak++;
            scheduleRestart(3000);
        }
    }

    private final RecognitionListener listener = new RecognitionListener() {
        @Override public void onReadyForSpeech(Bundle params) { diagState = "מאזין… (מוכן)"; }
        @Override public void onBeginningOfSpeech() { errorStreak = 0; diagState = "שומע דיבור…"; }
        @Override public void onRmsChanged(float rmsdB) { }
        @Override public void onBufferReceived(byte[] buffer) { }
        @Override public void onEndOfSpeech() { }
        @Override public void onEvent(int eventType, Bundle params) { }

        @Override
        public void onPartialResults(Bundle partialResults) {
            checkMatches(partialResults);
        }

        @Override
        public void onResults(Bundle results) {
            checkMatches(results);
            errorStreak = 0;
            if (!triggeredThisSession) scheduleRestart(200);
        }

        @Override
        public void onError(int error) {
            if (triggeredThisSession) return;
            diagError = errorName(error);
            // 9 = אין הרשאה: לא מכבים את השירות בשקט – מציגים את השגיאה ומנסים שוב לאט (ואז מעבר למזהה ברירת המחדל)
            if (error == 12 || error == 13) {
                preferOffline = false;
            }
            long delay;
            if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                delay = 250;
            } else if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) {
                delay = 1500;
            } else {
                errorStreak++;
                delay = errorStreak > 6 ? 8000 : (errorStreak > 3 ? 3000 : 800);
            }
            scheduleRestart(delay);
        }
    };

    private void checkMatches(Bundle b) {
        if (b == null || triggeredThisSession) return;
        ArrayList<String> list = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (list == null || list.isEmpty()) return;
        diagHeard = list.get(0);
        Set<String> custom = Launch.getCustomWakePhrases(this);
        for (String s : list) {
            if (containsWakeWord(s, custom)) {
                triggeredThisSession = true;
                diagHeard = "✔ " + s;
                onWakeWord();
                return;
            }
        }
    }

    private static final String[] DIRECT_STEMS = new String[] {
        "גיחרי", "גיהרי", "גחרי", "גיכרי", "גכרי", "גיחארי", "גיהארי", "גיכארי",
        "גיחריי", "גיחלי", "גחלי", "גיכלי", "גיחתי", "גיכי", "גיחי", "גיקרי",
        "גקרי", "גיאחרי", "גיאכרי", "גיחורי", "גיחראי", "גחראי", "גיארי",
        "גיפרי", "גחלי", "גיהלי", "גייחרי", "גייכרי", "גייכי", "גייחי",
        "ציחרי", "ציכרי", "זיחרי", "זיכרי", "דיחרי", "דגיחרי", "שיחרי", "חיחרי",
        "gihari", "jihari", "giheri", "jichri", "gichri", "jichari", "gichari",
        "jikhri", "gikhri", "jeehari", "geehari", "gihri", "jihri", "gihary", "jihary"
    };

    // שכבה 2: קידומת ("הלו / אלו / היי / שלום / יא") + כל הטיה פונטית של "ג'יחרי" (כולל "הלו ג'י אחי", "הלו ג'יכי", "הלו ג'י ארי", "הלו ג'ירי", "הלו ג'יח"...)
    // מוגן מפני הפעלות שווא על "הלו", "הלו אחי", "הלו גבר", "הלו גיא", "הלו גיל", "הלו גל"!
    private static final Pattern PREFIX_FUZZY_RE = Pattern.compile(
        "(הלו|אלו|האלו|חלו|היי|שלום|יא|hello|halo)" +
        "(ד?[גזצ][ייאו]*([חכהקע]|א[חכהר]|י[חכהר]|רי)|[שחכ]י?[חכה]רי|י[חכה]רי)"
    );

    static String normalizePhrase(String raw) {
        if (raw == null) return "";
        return raw.toLowerCase(Locale.ROOT).replaceAll("[\\s'’`׳\"״\\-_.,!?]", "");
    }

    static boolean containsWakeWord(String raw) {
        return containsWakeWord(raw, null);
    }

    /** התאמה פונטית רחבה לסלנג התימני "הלו ג'יחרי" בכל ההטיות שגוגל מתמללת (+ ביטויים שנלמדו). */
    static boolean containsWakeWord(String raw, Set<String> customPhrases) {
        String t = normalizePhrase(raw);
        if (t.length() < 4) return false;
        for (String stem : DIRECT_STEMS) {
            if (t.contains(stem)) return true;
        }
        if (PREFIX_FUZZY_RE.matcher(t).find()) return true;
        if (customPhrases != null) {
            for (String cp : customPhrases) {
                String nc = normalizePhrase(cp);
                if (nc.length() >= 4 && t.contains(nc)) return true;
            }
        }
        return false;
    }

    private void onWakeWord() {
        pausedUntil = System.currentTimeMillis() + PAUSE_AFTER_TRIGGER_MS;
        destroyRecognizer();
        wakeScreen();
        boolean started = false;
        boolean canOverlay = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this);
        if (canOverlay) {
            started = Launch.openGihari(this);
        }
        if (!started) {
            postFullScreenNotification();
        }
        scheduleRestart(PAUSE_AFTER_TRIGGER_MS + 500);
    }

    @SuppressWarnings("deprecation")
    private void wakeScreen() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                PowerManager.WakeLock wl = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                    "bnappgihari:wake");
                wl.acquire(8000L);
            }
        } catch (Exception ignored) {
        }
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel listen = new NotificationChannel(CH_LISTEN, "האזנה ל\"הלו ג'יחרי\"", NotificationManager.IMPORTANCE_LOW);
        listen.setShowBadge(false);
        nm.createNotificationChannel(listen);
        NotificationChannel call = new NotificationChannel(CH_CALL, "פתיחת ג'יחרי", NotificationManager.IMPORTANCE_HIGH);
        nm.createNotificationChannel(call);
    }

    private Notification.Builder builder(String channel) {
        return Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, channel) : new Notification.Builder(this);
    }

    private Notification buildListeningNotification() {
        Intent stop = new Intent(this, WakeWordService.class).setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent openPi = PendingIntent.getActivity(this, 2, new Intent(this, SettingsActivity.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = builder(CH_LISTEN)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("ג'יחרי מאזין")
            .setContentText("אמור \"הלו ג'יחרי\" כדי להפעיל")
            .setContentIntent(openPi)
            .setOngoing(true)
            .addAction(new Notification.Action.Builder(null, "כבה האזנה", stopPi).build());
        return b.build();
    }

    private void postFullScreenNotification() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            PendingIntent pi = PendingIntent.getActivity(this, 3, Launch.buildIntent(),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Notification n = builder(CH_CALL)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("ג'יחרי")
                .setContentText("לחץ כדי לדבר עם ג'יחרי")
                .setCategory(Notification.CATEGORY_CALL)
                .setPriority(Notification.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .setFullScreenIntent(pi, true)
                .build();
            nm.notify(NID_CALL, n);
        } catch (Exception ignored) {
        }
    }
}
