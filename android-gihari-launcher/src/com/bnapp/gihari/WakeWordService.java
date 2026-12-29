package com.bnapp.gihari;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.ToneGenerator;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * "הלו ג'יחרי" – מנוע אישי: מיקרופון פתוח ברציפות (בלי הבהוב ובלי צפצופים), חיתוך משפטים קצרים,
 * והשוואה להקלטות האימון של המשתמש (MFCC + DTW) – ללא רשת, ללא עלות.
 */
public class WakeWordService extends Service {
    static final String ACTION_STOP = "com.bnapp.gihari.STOP_WAKE";
    static final String EXTRA_TRAIN = "train";
    static final int TRAIN_SAMPLES = 5;
    private static final String CH_LISTEN = "gihari_wake_listen";
    private static final String CH_CALL = "gihari_wake_call";
    private static final int NID_LISTEN = 7301;
    private static final int NID_CALL = 7302;
    private static final long PAUSE_AFTER_TRIGGER_MS = 45000L;

    static volatile boolean running = false;

    // ---- אבחון חי ----
    static volatile String diagState = "";
    static volatile String diagError = "";
    static volatile String diagLast = "";
    static volatile String diagScores = "";
    static volatile int diagUtterances = 0;
    static volatile int trainCount = 0;
    static volatile boolean trainMode = false;
    static volatile double diagNoiseDb = -90;
    static volatile double diagLevelDb = -90;
    static volatile double diagThreshold = 0;

    static File templatesFile(Context c) {
        return new File(c.getFilesDir(), "wake_templates.bin");
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private Thread audioThread;
    private volatile boolean loopActive = false;
    private volatile long pausedUntil = 0L;
    private volatile WakeEngine.Model model;
    private final List<float[][]> trainList = new ArrayList<>();
    private final ArrayList<String> recentScores = new ArrayList<>();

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
            return START_NOT_STOP();
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            Launch.setWakeEnabled(this, false);
            stopSelf();
            return START_NOT_STOP();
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
            diagError = "לא ניתן להפעיל שירות מיקרופון: " + e.getClass().getSimpleName();
            stopSelf();
            return START_NOT_STOP();
        }

        boolean train = intent != null && intent.getBooleanExtra(EXTRA_TRAIN, false);
        if (train) {
            trainList.clear();
            trainCount = 0;
            trainMode = true;
            diagLast = "";
            diagState = "מצב אימון: אמור \"הלו ג'יחרי\" (1/" + TRAIN_SAMPLES + ")";
        } else {
            trainMode = false;
            reloadModel();
            if (model == null) {
                diagState = "אין אימון קול – לחץ \"אמן על הקול שלי\"";
            }
        }
        pausedUntil = 0L;
        running = true;
        if (audioThread == null || !audioThread.isAlive()) {
            loopActive = true;
            audioThread = new Thread(this::audioLoop, "gihari-wake-audio");
            audioThread.start();
        }
        return START_STICKY;
    }

    private static int START_NOT_STOP() {
        return START_NOT_STICKY;
    }

    private void reloadModel() {
        List<float[][]> t = WakeEngine.loadTemplates(templatesFile(this));
        model = t.size() >= 3 ? new WakeEngine.Model(t) : null;
        if (model != null) {
            diagThreshold = model.threshold(Launch.getMult(this));
        }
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
        try {
            if (audioThread != null) audioThread.interrupt();
        } catch (Exception ignored) {
        }
    }

    // ------------------------------------------------------------------ לולאת אודיו
    private void audioLoop() {
        final int sr = WakeEngine.SR;
        final short[] blk = new short[WakeEngine.HOP];
        while (loopActive) {
            long now = System.currentTimeMillis();
            if (now < pausedUntil) {
                diagState = "בהפסקה אחרי הפעלה (המיקרופון פנוי ל-BNAPP)";
                sleepQuiet(400);
                continue;
            }
            AudioRecord ar = null;
            try {
                int min = AudioRecord.getMinBufferSize(sr, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                int bs = Math.max(min, sr * 2);
                ar = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, sr,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bs);
                if (ar.getState() != AudioRecord.STATE_INITIALIZED) {
                    diagError = "לא ניתן לפתוח את המיקרופון (תפוס?)";
                    try { ar.release(); } catch (Exception ignored) {}
                    ar = null;
                    sleepQuiet(3000);
                    continue;
                }
                final WakeEngine.Segmenter seg = new WakeEngine.Segmenter(this::onUtterance);
                ar.startRecording();
                diagError = "";
                int zeroReads = 0;
                while (loopActive && System.currentTimeMillis() >= pausedUntil) {
                    int filled = 0;
                    while (filled < blk.length) {
                        int r = ar.read(blk, filled, blk.length - filled);
                        if (r < 0) { filled = -1; break; }
                        filled += r;
                    }
                    if (filled < 0) { diagError = "שגיאת קריאת מיקרופון"; break; }
                    seg.feed(blk);
                    diagNoiseDb = seg.floorDb;
                    diagLevelDb = seg.lastDb;
                    if (!trainMode) {
                        diagState = model == null ? "אין אימון קול – לחץ \"אמן על הקול שלי\"" : "מאזין ברציפות (מיקרופון פתוח)";
                    }
                    if (seg.lastDb < -88) { zeroReads++; } else { zeroReads = 0; }
                    if (zeroReads > 3000) { diagError = "המיקרופון חסום/שותק (אולי אפליקציה אחרת משתמשת בו)"; zeroReads = 0; }
                }
            } catch (Exception e) {
                diagError = "חריגת אודיו: " + e.getClass().getSimpleName();
                sleepQuiet(2000);
            } finally {
                if (ar != null) {
                    try { ar.stop(); } catch (Exception ignored) {}
                    try { ar.release(); } catch (Exception ignored) {}
                }
            }
        }
    }

    private void sleepQuiet(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) {}
    }

    // ------------------------------------------------------------------ משפט שנקלט
    private void onUtterance(short[] pcm, int len) {
        diagUtterances++;
        float[][] f = WakeEngine.features(pcm, len);
        double secs = len / (double) WakeEngine.SR;
        if (trainMode) {
            handleTraining(f, secs);
        } else {
            handleDetect(f, secs);
        }
    }

    private void handleTraining(float[][] f, double secs) {
        if (f.length < WakeEngine.MIN_FRAMES || f.length > 220) {
            diagLast = String.format(Locale.US, "נדחה: משך %.1f שנ' (צריך 0.5–2.2). אמור את הביטוי בבהירות.", secs);
            return;
        }
        if (trainList.size() >= 2) {
            WakeEngine.Model m = new WakeEngine.Model(new ArrayList<>(trainList));
            double sum = 0;
            for (float[][] t : trainList) sum += WakeEngine.dtw(f, t);
            double avg = sum / trainList.size();
            if (avg > Math.max(m.dRef * 1.9, 0.45)) {
                diagLast = String.format(Locale.US, "נדחה: לא דומה להקלטות הקודמות (%.2f). נסה שוב.", avg / m.dRef);
                return;
            }
        }
        trainList.add(f);
        trainCount = trainList.size();
        beep();
        if (trainCount >= TRAIN_SAMPLES) {
            try {
                WakeEngine.saveTemplates(templatesFile(this), trainList);
                trainMode = false;
                reloadModel();
                Launch.setWakeEnabled(this, true);
                diagLast = "✅ האימון הושלם! מעכשיו אמור \"הלו ג'יחרי\" ותראה את הציון.";
                diagState = "מאזין ברציפות (מיקרופון פתוח)";
            } catch (Exception e) {
                diagLast = "שמירת האימון נכשלה";
            }
        } else {
            diagLast = String.format(Locale.US, "✔ התקבלה הקלטה %d/%d (%.1f שנ')", trainCount, TRAIN_SAMPLES, secs);
            diagState = "מצב אימון: אמור שוב \"הלו ג'יחרי\" (" + (trainCount + 1) + "/" + TRAIN_SAMPLES + ")";
        }
    }

    private void handleDetect(float[][] f, double secs) {
        WakeEngine.Model m = model;
        if (m == null) return;
        double score = m.score(f);
        double thr = m.threshold(Launch.getMult(this));
        diagThreshold = thr;
        String sc = score >= 1e8 ? "אורך לא מתאים" : String.format(Locale.US, "%.2f", score / m.dRef);
        recentScores.add(String.format(Locale.US, "%s (%.1fs)", sc, secs));
        while (recentScores.size() > 5) recentScores.remove(0);
        StringBuilder sb = new StringBuilder();
        for (String s : recentScores) sb.append(s).append("  ");
        diagScores = sb.toString().trim();
        double ratioThr = Launch.getMult(this);
        if (score <= thr) {
            diagLast = String.format(Locale.US, "✔ זוהה! ציון %.2f ≤ סף %.2f", score / m.dRef, ratioThr);
            if (System.currentTimeMillis() >= pausedUntil) {
                pausedUntil = System.currentTimeMillis() + PAUSE_AFTER_TRIGGER_MS;
                handler.post(this::onWakeWord);
            }
        } else {
            diagLast = score >= 1e8 ? "נשמע דיבור אך האורך לא תואם" : String.format(Locale.US, "דיבור שלא תואם: ציון %.2f > סף %.2f", score / m.dRef, ratioThr);
        }
    }

    private void beep() {
        try {
            ToneGenerator tg = new ToneGenerator(AudioManager.STREAM_MUSIC, 70);
            tg.startTone(ToneGenerator.TONE_PROP_BEEP, 140);
            handler.postDelayed(tg::release, 400);
        } catch (Exception ignored) {
        }
    }

    // ------------------------------------------------------------------ הפעלה
    private void onWakeWord() {
        wakeScreen();
        boolean started = false;
        boolean canOverlay = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this);
        if (canOverlay) {
            started = Launch.openGihari(this);
        }
        if (!started) {
            postFullScreenNotification();
        }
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
