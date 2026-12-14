package com.bnapp.calendar;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.Window;
import android.view.WindowManager;
import android.widget.TextView;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public class AlarmPopupActivity extends Activity {
    private int secondsLeft = 8;
    private String alarmKey = "alarm";
    private String alarmTitle = "תזכורת ביומן";
    private String alarmBody = "";
    private String soundType = AlarmService.SOUND_TYPE_NOTIFICATION;
    private Handler handler;

    private final BroadcastReceiver stopReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String act = intent.getAction();
            if (AlarmService.ACTION_ALARM_STOPPED.equals(act)) {
                finish();
            } else if (AlarmService.ACTION_ALARM_SOUND_DONE.equals(act)) {
                TextView statusTv = findViewById(R.id.popup_status);
                if (statusTv != null) {
                    statusTv.setText("התזכורת ממתינה לאישור");
                }
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            requestWindowFeature(Window.FEATURE_NO_TITLE);
            Window window = getWindow();
            if (window != null) {
                if (Build.VERSION.SDK_INT >= 27) {
                    setShowWhenLocked(true);
                    setTurnScreenOn(true);
                }
                window.addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_ALLOW_LOCK_WHILE_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                );
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.gravity = Gravity.TOP;
                lp.width = WindowManager.LayoutParams.MATCH_PARENT;
                lp.height = WindowManager.LayoutParams.WRAP_CONTENT;
                lp.y = 16;
                window.setAttributes(lp);
            }
        } catch (Exception ignored) {
        }

        setContentView(R.layout.alarm_popup);
        handler = new Handler(Looper.getMainLooper());

        try {
            IntentFilter filter = new IntentFilter();
            filter.addAction(AlarmService.ACTION_ALARM_STOPPED);
            filter.addAction(AlarmService.ACTION_ALARM_SOUND_DONE);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(stopReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(stopReceiver, filter);
            }
        } catch (Exception ignored) {
        }

        bindIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        bindIntent(intent);
    }

    private void bindIntent(Intent intent) {
        SharedPreferences prefs = getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE);
        soundType = AlarmService.normalizeSoundType(
            prefs.getString("alert_sound_type", AlarmService.SOUND_TYPE_NOTIFICATION)
        );

        if (intent != null) {
            String k = intent.getStringExtra("key");
            String t = intent.getStringExtra("title");
            String b = intent.getStringExtra("body");
            String st = intent.getStringExtra("sound_type");
            if (k != null && !k.isEmpty()) alarmKey = k;
            if (t != null && !t.isEmpty()) alarmTitle = t;
            if (b != null) alarmBody = b;
            if (st != null && !st.isEmpty()) {
                soundType = AlarmService.normalizeSoundType(st);
            }
        }

        int snoozeMins = prefs.getInt("snooze_minutes", 10);
        if (snoozeMins <= 0) snoozeMins = 10;
        final int finalSnoozeMins = snoozeMins;

        TextView titleTv = findViewById(R.id.popup_title);
        TextView timeTv = findViewById(R.id.popup_time);
        TextView clockTv = findViewById(R.id.popup_clock);
        TextView statusTv = findViewById(R.id.popup_status);
        TextView muteBtn = findViewById(R.id.btn_popup_mute);
        TextView snoozeBtn = findViewById(R.id.btn_popup_snooze);
        TextView openBtn = findViewById(R.id.btn_popup_open);

        if (titleTv != null) {
            titleTv.setText(alarmTitle);
        }
        if (timeTv != null) {
            String sub = (alarmBody != null && !alarmBody.isEmpty() && !alarmBody.equals(alarmTitle))
                ? alarmBody
                : "הגיע זמן התזכורת";
            timeTv.setText(sub);
        }
        if (clockTv != null) {
            SimpleDateFormat sdf = new SimpleDateFormat("HH:mm", Locale.getDefault());
            clockTv.setText(sdf.format(new Date()));
        }
        if (snoozeBtn != null) {
            snoozeBtn.setText("\uD83D\uDE34  נודניק " + finalSnoozeMins + " דק'");
        }

        if (muteBtn != null) {
            if (AlarmService.SOUND_TYPE_NOTIFICATION.equals(soundType)) {
                muteBtn.setText("סגור");
            } else {
                muteBtn.setText("\uD83D\uDD07 השתק");
            }
            muteBtn.setOnClickListener(v -> {
                AlarmService.stopService(this);
                finish();
            });
        }
        if (snoozeBtn != null) {
            snoozeBtn.setOnClickListener(v -> {
                AlarmReceiver.snoozeAlarm(this, alarmKey, alarmTitle, alarmBody, finalSnoozeMins);
                finish();
            });
        }
        if (openBtn != null) {
            openBtn.setOnClickListener(v -> {
                AlarmService.stopService(this);
                try {
                    Intent open = new Intent(this, MainActivity.class);
                    open.putExtra("from_alarm_notification", true);
                    open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                    startActivity(open);
                } catch (Exception ignored) {
                }
                finish();
            });
        }

        if (handler != null) {
            handler.removeCallbacksAndMessages(null);
        }

        int ringerMode = AudioManager.RINGER_MODE_NORMAL;
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am != null) ringerMode = am.getRingerMode();
        } catch (Exception ignored) {
        }

        if (statusTv != null) {
            if (ringerMode == AudioManager.RINGER_MODE_SILENT) {
                statusTv.setText("מצב שקט - ללא צליל");
            } else if (ringerMode == AudioManager.RINGER_MODE_VIBRATE) {
                statusTv.setText("מצב רטט בלבד");
            } else if (AlarmService.SOUND_TYPE_NOTIFICATION.equals(soundType)) {
                statusTv.setText("התראת הודעה קצרה");
            } else if (AlarmService.SOUND_TYPE_RINGTONE.equals(soundType)) {
                statusTv.setText("צלצול טלפון פעיל...");
            } else {
                secondsLeft = 8;
                updateStatusCountdown(statusTv);
            }
        }
    }

    private void updateStatusCountdown(TextView statusTv) {
        if (statusTv == null || isFinishing()) return;
        if (!AlarmService.SOUND_TYPE_GIHARI.equals(soundType)) return;
        if (secondsLeft > 0) {
            statusTv.setText("\uD83C\uDFB6 צלצול רגוע... ג'יחרי ידבר בעוד " + secondsLeft + " שנ'");
            secondsLeft--;
            if (handler != null) {
                handler.postDelayed(() -> updateStatusCountdown(statusTv), 1000L);
            }
        } else {
            statusTv.setText("\uD83C\uDF99\uFE0F ג'יחרי מקריא את התזכורת...");
        }
    }

    @Override
    protected void onDestroy() {
        if (handler != null) {
            handler.removeCallbacksAndMessages(null);
        }
        try {
            unregisterReceiver(stopReceiver);
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }
}
