package com.bnapp.calendar;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.media.ToneGenerator;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.speech.tts.TextToSpeech;
import android.widget.RemoteViews;
import java.util.Locale;

public class AlarmService extends Service {
    public static final String ACTION_ALARM_STOPPED = "com.bnapp.calendar.ACTION_ALARM_STOPPED";
    public static final String ACTION_ALARM_SOUND_DONE = "com.bnapp.calendar.ACTION_ALARM_SOUND_DONE";

    public static final String SOUND_TYPE_NOTIFICATION = "notification";
    public static final String SOUND_TYPE_RINGTONE = "ringtone";
    public static final String SOUND_TYPE_GIHARI = "gihari_custom";

    private static final String CHANNEL_ID = "bnapp_alarm_channel_v4";
    private static final int FG_NOTIF_ID = 1001;

    private static MediaPlayer previewPlayer;
    private static Handler previewHandler;

    private Handler handler;
    private boolean isStopped = false;
    private boolean suppressStopBroadcast = false;
    private MediaPlayer mediaPlayer;
    private int repeatCount = 0;
    private TextToSpeech tts;
    private boolean ttsReady = false;

    public static String normalizeSoundType(String raw) {
        if (raw == null) return SOUND_TYPE_NOTIFICATION;
        String clean = raw.trim().toLowerCase(Locale.ROOT);
        if (SOUND_TYPE_GIHARI.equals(clean)) return SOUND_TYPE_GIHARI;
        if (SOUND_TYPE_RINGTONE.equals(clean)) return SOUND_TYPE_RINGTONE;
        return SOUND_TYPE_NOTIFICATION;
    }

    public static synchronized void stopPreviewSound() {
        try {
            if (previewHandler != null) {
                previewHandler.removeCallbacksAndMessages(null);
            }
        } catch (Exception ignored) {
        }
        try {
            if (previewPlayer != null) {
                try {
                    if (previewPlayer.isPlaying()) previewPlayer.stop();
                } catch (Exception ignored) {
                }
                previewPlayer.release();
                previewPlayer = null;
            }
        } catch (Exception ignored) {
            previewPlayer = null;
        }
    }

    public static synchronized void playPreviewNotificationSound(Context context) {
        if (context == null) return;
        stopPreviewSound();
        try {
            AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (am != null && am.getRingerMode() != AudioManager.RINGER_MODE_NORMAL) return;

            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri == null) return;

            MediaPlayer mp = new MediaPlayer();
            if (Build.VERSION.SDK_INT >= 21) {
                int usage = (am != null && am.getStreamVolume(AudioManager.STREAM_NOTIFICATION) > 0)
                    ? AudioAttributes.USAGE_NOTIFICATION
                    : AudioAttributes.USAGE_ALARM;
                mp.setAudioAttributes(
                    new AudioAttributes.Builder()
                        .setUsage(usage)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                );
            } else {
                mp.setAudioStreamType(AudioManager.STREAM_NOTIFICATION);
            }
            mp.setDataSource(context.getApplicationContext(), uri);
            mp.setLooping(false);
            mp.setOnCompletionListener(player -> stopPreviewSound());
            mp.setOnErrorListener((player, what, extra) -> {
                stopPreviewSound();
                return true;
            });
            mp.prepare();
            mp.start();
            previewPlayer = mp;

            if (previewHandler == null) {
                previewHandler = new Handler(Looper.getMainLooper());
            }
            previewHandler.postDelayed(AlarmService::stopPreviewSound, 3500L);
        } catch (Exception ignored) {
            stopPreviewSound();
        }
    }

    public static synchronized void playPreviewRingtone(Context context, boolean loopLong) {
        if (context == null) return;
        stopPreviewSound();
        try {
            AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (am != null && am.getRingerMode() != AudioManager.RINGER_MODE_NORMAL) return;

            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri == null) return;

            MediaPlayer mp = new MediaPlayer();
            if (Build.VERSION.SDK_INT >= 21) {
                mp.setAudioAttributes(
                    new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                );
            } else {
                mp.setAudioStreamType(AudioManager.STREAM_ALARM);
            }
            mp.setDataSource(context.getApplicationContext(), uri);
            mp.setLooping(true);
            mp.setOnErrorListener((player, what, extra) -> {
                stopPreviewSound();
                return true;
            });
            mp.prepare();
            mp.start();
            previewPlayer = mp;

            if (previewHandler == null) {
                previewHandler = new Handler(Looper.getMainLooper());
            }
            long maxMs = loopLong ? 30000L : 6000L;
            previewHandler.postDelayed(AlarmService::stopPreviewSound, maxMs);
        } catch (Exception ignored) {
            stopPreviewSound();
        }
    }

    public static void stopServiceOnly(Context context) {
        if (context == null) return;
        try {
            Intent stopBroadcast = new Intent(ACTION_ALARM_STOPPED);
            stopBroadcast.setPackage(context.getPackageName());
            context.sendBroadcast(stopBroadcast);
        } catch (Exception ignored) {
        }
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancelAll();
            }
        } catch (Exception ignored) {
        }
        try {
            Intent svc = new Intent(context, AlarmService.class);
            context.stopService(svc);
        } catch (Exception ignored) {
        }
    }

    public static void stopService(Context context) {
        if (context == null) return;
        stopPreviewSound();
        stopServiceOnly(context);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        handler = new Handler(Looper.getMainLooper());
    }

    private void ensureTtsInitialized() {
        if (tts != null) return;
        try {
            tts = new TextToSpeech(getApplicationContext(), status -> {
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    int res = tts.setLanguage(new Locale("he", "IL"));
                    if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                        tts.setLanguage(new Locale("iw", "IL"));
                    }
                    tts.setPitch(0.82f);
                    tts.setSpeechRate(1.08f);
                    ttsReady = true;
                }
            });
        } catch (Exception ignored) {
        }
    }

    private void shutdownTtsNow() {
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Exception ignored) {
            }
            tts = null;
            ttsReady = false;
        }
    }

    private void stopActiveMediaPlayer() {
        if (mediaPlayer != null) {
            try {
                if (mediaPlayer.isPlaying()) mediaPlayer.stop();
            } catch (Exception ignored) {
            }
            try {
                mediaPlayer.release();
            } catch (Exception ignored) {
            }
            mediaPlayer = null;
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        SharedPreferences prefs = getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE);
        boolean enabled = prefs.getBoolean("notifications_enabled", true);
        if (!enabled) {
            stopSelf();
            return START_NOT_STICKY;
        }

        int snoozeMins = prefs.getInt("snooze_minutes", 10);
        if (snoozeMins <= 0) snoozeMins = 10;

        String prefSoundType = prefs.getString("alert_sound_type", SOUND_TYPE_NOTIFICATION);
        String intentSoundType = intent != null ? intent.getStringExtra("sound_type") : null;
        String soundType = (intentSoundType != null && !intentSoundType.trim().isEmpty())
            ? normalizeSoundType(intentSoundType)
            : normalizeSoundType(prefSoundType);

        String rawKey = intent != null ? intent.getStringExtra("key") : null;
        String rawTitle = intent != null ? intent.getStringExtra("title") : null;
        String rawBody = intent != null ? intent.getStringExtra("body") : null;

        final String key = (rawKey != null && !rawKey.isEmpty()) ? rawKey : "alarm";
        final String title = (rawTitle != null && !rawTitle.isEmpty()) ? rawTitle : "אירוע ביומן";
        final String body = (rawBody != null && !rawBody.isEmpty()) ? rawBody : title;
        final int finalSnooze = snoozeMins;

        stopActiveMediaPlayer();
        if (!SOUND_TYPE_GIHARI.equals(soundType)) {
            shutdownTtsNow();
        } else {
            ensureTtsInitialized();
        }

        createNotificationChannel();
        wakeScreenNow();

        Notification fgNotif = buildLuxuryNotification(key, title, body, finalSnooze, true, soundType);
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(FG_NOTIF_ID, fgNotif, 2);
            } else {
                startForeground(FG_NOTIF_ID, fgNotif);
            }
        } catch (Exception e1) {
            try {
                startForeground(FG_NOTIF_ID, fgNotif);
            } catch (Exception ignored) {
            }
        }

        try {
            Intent popup = new Intent(this, AlarmPopupActivity.class);
            popup.putExtra("key", key);
            popup.putExtra("title", title);
            popup.putExtra("body", body);
            popup.putExtra("sound_type", soundType);
            popup.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
            );
            startActivity(popup);
        } catch (Exception ignored) {
        }

        int ringerMode = AudioManager.RINGER_MODE_NORMAL;
        AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (am != null) {
            ringerMode = am.getRingerMode();
        }

        isStopped = false;
        suppressStopBroadcast = false;
        repeatCount = 0;
        if (handler != null) {
            handler.removeCallbacksAndMessages(null);
        }

        if (ringerMode == AudioManager.RINGER_MODE_SILENT) {
            handler.postDelayed(() -> finishSoundAndKeepNotification(key, title, body, finalSnooze, soundType), 8000L);
            return START_NOT_STICKY;
        }

        if (ringerMode == AudioManager.RINGER_MODE_VIBRATE) {
            if (SOUND_TYPE_NOTIFICATION.equals(soundType)) {
                triggerShortVibration();
                handler.postDelayed(() -> finishSoundAndKeepNotification(key, title, body, finalSnooze, soundType), 2000L);
            } else {
                triggerVibration();
                handler.postDelayed(() -> {
                    if (!isStopped) triggerVibration();
                }, 2500L);
                handler.postDelayed(() -> {
                    if (!isStopped) triggerVibration();
                }, 5000L);
                handler.postDelayed(() -> finishSoundAndKeepNotification(key, title, body, finalSnooze, soundType), 15000L);
            }
            return START_NOT_STICKY;
        }

        // מצב צלצול פעיל (RINGER_MODE_NORMAL) – מנגן לפי הבחירה בהגדרות:
        if (SOUND_TYPE_NOTIFICATION.equals(soundType)) {
            startSingleNotificationTone(key, title, body, finalSnooze, am);
            return START_NOT_STICKY;
        }

        if (SOUND_TYPE_RINGTONE.equals(soundType)) {
            startPhoneRingtoneLoop(key, title, body, finalSnooze);
            return START_NOT_STICKY;
        }

        startCalmIntroThenGihari(title);
        return START_NOT_STICKY;
    }

    private void startSingleNotificationTone(String key, String title, String body, int snoozeMins, AudioManager am) {
        if (isStopped) return;
        triggerShortVibration();

        boolean started = false;
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri != null) {
                MediaPlayer mp = new MediaPlayer();
                if (Build.VERSION.SDK_INT >= 21) {
                    int usage = (am != null && am.getStreamVolume(AudioManager.STREAM_NOTIFICATION) > 0)
                        ? AudioAttributes.USAGE_NOTIFICATION
                        : AudioAttributes.USAGE_ALARM;
                    mp.setAudioAttributes(
                        new AudioAttributes.Builder()
                            .setUsage(usage)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    );
                } else {
                    mp.setAudioStreamType(AudioManager.STREAM_NOTIFICATION);
                }
                mp.setDataSource(getApplicationContext(), uri);
                mp.setLooping(false);
                mp.setOnCompletionListener(player -> {
                    if (!isStopped) {
                        finishSoundAndKeepNotification(key, title, body, snoozeMins, SOUND_TYPE_NOTIFICATION);
                    }
                });
                mp.setOnErrorListener((player, what, extra) -> {
                    playShortFallbackGling();
                    if (handler != null) {
                        handler.postDelayed(
                            () -> finishSoundAndKeepNotification(key, title, body, snoozeMins, SOUND_TYPE_NOTIFICATION),
                            1200L
                        );
                    }
                    return true;
                });
                mp.prepare();
                mp.start();
                mediaPlayer = mp;
                started = true;
            }
        } catch (Exception ignored) {
            stopActiveMediaPlayer();
        }

        if (!started) {
            playShortFallbackGling();
        }

        if (handler != null) {
            handler.postDelayed(() -> {
                if (!isStopped) {
                    finishSoundAndKeepNotification(key, title, body, snoozeMins, SOUND_TYPE_NOTIFICATION);
                }
            }, 3500L);
        }
    }

    private void playShortFallbackGling() {
        try {
            ToneGenerator tg = new ToneGenerator(AudioManager.STREAM_NOTIFICATION, 80);
            tg.startTone(ToneGenerator.TONE_PROP_BEEP, 220);
            if (handler != null) {
                handler.postDelayed(tg::release, 350L);
            }
        } catch (Exception ignored) {
        }
    }

    private void startPhoneRingtoneLoop(String key, String title, String body, int snoozeMins) {
        if (isStopped) return;
        triggerVibration();
        scheduleRingtoneVibrationPulse();

        boolean started = false;
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri != null) {
                MediaPlayer mp = new MediaPlayer();
                if (Build.VERSION.SDK_INT >= 21) {
                    mp.setAudioAttributes(
                        new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ALARM)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    );
                } else {
                    mp.setAudioStreamType(AudioManager.STREAM_ALARM);
                }
                mp.setDataSource(getApplicationContext(), uri);
                mp.setLooping(true);
                mp.prepare();
                mp.start();
                mediaPlayer = mp;
                started = true;
            }
        } catch (Exception ignored) {
            stopActiveMediaPlayer();
        }

        if (!started) {
            playCalmChimeNote();
        }

        if (handler != null) {
            handler.postDelayed(() -> {
                if (!isStopped) {
                    finishSoundAndKeepNotification(key, title, body, snoozeMins, SOUND_TYPE_RINGTONE);
                }
            }, 30000L);
        }
    }

    private void scheduleRingtoneVibrationPulse() {
        if (handler == null || isStopped) return;
        handler.postDelayed(() -> {
            if (isStopped) return;
            triggerVibration();
            scheduleRingtoneVibrationPulse();
        }, 3500L);
    }

    private void finishSoundAndKeepNotification(String key, String title, String body, int snoozeMins, String soundType) {
        if (isStopped) return;
        stopActiveMediaPlayer();
        try {
            Intent done = new Intent(ACTION_ALARM_SOUND_DONE);
            done.setPackage(getPackageName());
            sendBroadcast(done);
        } catch (Exception ignored) {
        }
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                int persistentId = 2000 + (Math.abs(key.hashCode()) % 40000);
                Notification idleNotif = buildLuxuryNotification(key, title, body, snoozeMins, false, soundType);
                nm.notify(persistentId, idleNotif);
            }
        } catch (Exception ignored) {
        }
        suppressStopBroadcast = true;
        stopSelf();
    }

    private void startCalmIntroThenGihari(String title) {
        if (isStopped) return;
        playCalmChimeNote();
        triggerVibration();
        handler.postDelayed(() -> {
            if (!isStopped) playCalmChimeNote();
        }, 2600L);
        handler.postDelayed(() -> {
            if (!isStopped) {
                playCalmChimeNote();
                triggerVibration();
            }
        }, 5200L);
        handler.postDelayed(() -> {
            if (!isStopped) {
                runAlarmAndNarrationCycle(title);
            }
        }, 8000L);
    }

    private void runAlarmAndNarrationCycle(String title) {
        if (isStopped) return;
        if (repeatCount >= 3) {
            stopSelf();
            return;
        }
        repeatCount++;
        triggerVibration();
        String prefixed = "תזכורת מג'יחרי: " + title;
        speakGihariNarration(prefixed, () -> {
            if (isStopped) return;
            handler.postDelayed(() -> runAlarmAndNarrationCycle(title), 2200L);
        });
    }

    private void playCalmChimeNote() {
        if (isStopped) return;
        try {
            ToneGenerator tg = new ToneGenerator(AudioManager.STREAM_ALARM, 65);
            tg.startTone(ToneGenerator.TONE_PROP_ACK, 320);
            handler.postDelayed(tg::release, 450L);
        } catch (Exception ignored) {
        }
    }

    private float voicePitch() {
        SharedPreferences prefs = getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE);
        return prefs.getFloat("voice_pitch", 0.86f);
    }

    private float voiceSpeed() {
        SharedPreferences prefs = getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE);
        return prefs.getFloat("voice_speed", 1.06f);
    }

    private String voiceKey() {
        SharedPreferences prefs = getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE);
        String val = prefs.getString("voice_key", "zohar");
        if (val != null && !val.trim().isEmpty()) {
            return val.trim();
        }
        return "zohar";
    }

    private String introPhraseForKey(String key) {
        if ("margalit_tzanani".equals(key)) return "מלעונה, תעזבי הכל ותני בראש! הגיע הזמן ל:";
        if ("haim_moshe".equals(key)) return "כל נדריי וכל מילותיי, נשמה, הגיעה השעה ל:";
        if ("jacky_mekaiten".equals(key)) return "היידה כולם למחוא כפיים! המענטזת מזכירה שהגיע הזמן ל:";
        if ("ahuva_ozeri".equals(key)) return "צלצולי פעמונים בתוך הלב, נשמה טהורה, הגיע הזמן ל:";
        if ("ishay_levi".equals(key)) return "ריקדי אחותי, האחת שלי, הגיע בדיוק הזמן ל:";
        if ("eyal_golan".equals(key)) return "צליל מיתר שמתנגן, חברים, הגיע הזמן למשימה:";
        if ("shlomi_shabat".equals(key)) return "בגלל הרוח ובאהבה גדולה נשמה שלי, הגיע הזמן ל:";
        if ("zion_golan".equals(key)) return "אהלן וסהלן יא חביבי, אבא שמעון אומר שהגיע הזמן ל:";
        if ("sarit_hadad".equals(key)) return "יאללה לך הביתה מוטי, חגיגה ביומן! הגיע הזמן ל:";
        return "יא חביבי, הפרח בגני פורח והגיע הזמן למשימה שלך:";
    }

    private void speakGihariNarration(String text, Runnable onDone) {
        if (isStopped) return;
        String cleanTitle = text != null ? text.replace("תזכורת מג'יחרי: ", "").trim() : "משימה ביומן";
        String fullSpeech = introPhraseForKey(voiceKey()) + " " + cleanTitle;
        speakFallbackOfflineTts(fullSpeech, onDone);
    }

    @SuppressWarnings("deprecation")
    private void speakFallbackOfflineTts(String speech, Runnable onDone) {
        try {
            if (tts != null && ttsReady) {
                float p = Math.max(0.3f, Math.min(2.0f, voicePitch()));
                tts.setPitch(p);
                float r = Math.max(0.5f, Math.min(2.0f, voiceSpeed()));
                tts.setSpeechRate(r);
                if (Build.VERSION.SDK_INT >= 21) {
                    tts.speak(speech, TextToSpeech.QUEUE_FLUSH, null, "bnapp_utt");
                } else {
                    tts.speak(speech, TextToSpeech.QUEUE_FLUSH, null);
                }
            }
        } catch (Exception ignored) {
        }
        if (onDone != null && handler != null) {
            handler.postDelayed(onDone, 3000L);
        }
    }

    private void triggerShortVibration() {
        try {
            Vibrator vib = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (vib == null || !vib.hasVibrator()) return;
            long[] pattern = new long[]{0L, 160L, 80L, 160L};
            if (Build.VERSION.SDK_INT >= 26) {
                vib.vibrate(VibrationEffect.createWaveform(pattern, -1));
            } else {
                vib.vibrate(pattern, -1);
            }
        } catch (Exception ignored) {
        }
    }

    private void triggerVibration() {
        try {
            Vibrator vib = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (vib == null || !vib.hasVibrator()) return;
            long[] pattern = new long[]{0L, 280L, 160L, 340L};
            if (Build.VERSION.SDK_INT >= 26) {
                vib.vibrate(VibrationEffect.createWaveform(pattern, -1));
            } else {
                vib.vibrate(pattern, -1);
            }
        } catch (Exception ignored) {
        }
    }

    @SuppressWarnings("deprecation")
    private void wakeScreenNow() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                PowerManager.WakeLock wl = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK
                    | PowerManager.ACQUIRE_CAUSES_WAKEUP
                    | PowerManager.ON_AFTER_RELEASE,
                    "bnapp:alarm_screen_on"
                );
                wl.acquire(15000L);
            }
        } catch (Exception ignored) {
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "BNAPP שעון מעורר ותזכורות",
                NotificationManager.IMPORTANCE_HIGH
            );
            ch.setDescription("חלונית התראה עליונה של BNAPP עם השתק ונודניק");
            ch.enableVibration(false);
            ch.setSound(null, null);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);
        }
    }

    private Notification buildLuxuryNotification(
        String key,
        String title,
        String body,
        int snoozeMins,
        boolean ongoing,
        String soundType
    ) {
        String prefix = "⏰ ";
        int flags = Build.VERSION.SDK_INT >= 23
            ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : PendingIntent.FLAG_UPDATE_CURRENT;

        PendingIntent contentPi;
        if (ongoing) {
            Intent popup = new Intent(this, AlarmPopupActivity.class);
            popup.putExtra("key", key);
            popup.putExtra("title", title);
            popup.putExtra("body", body);
            popup.putExtra("sound_type", soundType);
            popup.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
            );
            contentPi = PendingIntent.getActivity(this, 10, popup, flags);
        } else {
            Intent openApp = new Intent(this, MainActivity.class);
            openApp.putExtra("from_alarm_notification", true);
            openApp.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            contentPi = PendingIntent.getActivity(this, 15, openApp, flags);
        }

        Intent stopIntent = new Intent(this, AlarmReceiver.class);
        stopIntent.setAction(AlarmReceiver.ACTION_STOP_ALARM);
        PendingIntent stopPi = PendingIntent.getBroadcast(this, 11, stopIntent, flags);

        Intent snoozeIntent = new Intent(this, AlarmReceiver.class);
        snoozeIntent.setAction(AlarmReceiver.ACTION_SNOOZE_ALARM);
        snoozeIntent.putExtra("key", key);
        snoozeIntent.putExtra("title", title);
        snoozeIntent.putExtra("body", body);
        snoozeIntent.putExtra("snooze_minutes", snoozeMins);
        PendingIntent snoozePi = PendingIntent.getBroadcast(this, 12, snoozeIntent, flags);

        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            builder = new Notification.Builder(this, CHANNEL_ID);
        } else {
            builder = new Notification.Builder(this);
            builder.setPriority(Notification.PRIORITY_MAX);
        }

        try {
            RemoteViews rv = new RemoteViews(getPackageName(), R.layout.notif_alarm);
            rv.setTextViewText(R.id.notif_title, prefix + title);
            String sub = (body != null && !body.equals(title)) ? body : "השתק או הפעל נודניק מהחלונית";
            rv.setTextViewText(R.id.notif_time, sub);
            if (Build.VERSION.SDK_INT >= 24) {
                builder.setCustomContentView(rv);
            }
        } catch (Exception ignored) {
        }

        String stopLabel = SOUND_TYPE_NOTIFICATION.equals(soundType) ? "✓ סגור" : "\uD83D\uDD07 השתק";

        builder.setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle(prefix + title)
            .setContentText(body)
            .setContentIntent(contentPi)
            .setAutoCancel(!ongoing)
            .setOngoing(ongoing)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(android.R.drawable.ic_lock_silent_mode, stopLabel, stopPi)
            .addAction(android.R.drawable.ic_popup_reminder, "\uD83D\uDE34 נודניק " + snoozeMins + " דק׳", snoozePi);

        if (Build.VERSION.SDK_INT >= 21) {
            builder.setCategory(ongoing ? Notification.CATEGORY_ALARM : Notification.CATEGORY_REMINDER);
            if (ongoing) {
                builder.setFullScreenIntent(contentPi, true);
            }
        }

        return builder.build();
    }

    @Override
    public void onDestroy() {
        isStopped = true;
        if (!suppressStopBroadcast) {
            try {
                Intent stopBroadcast = new Intent(ACTION_ALARM_STOPPED);
                stopBroadcast.setPackage(getPackageName());
                sendBroadcast(stopBroadcast);
            } catch (Exception ignored) {
            }
        }
        if (handler != null) {
            handler.removeCallbacksAndMessages(null);
        }
        stopActiveMediaPlayer();
        shutdownTtsNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
