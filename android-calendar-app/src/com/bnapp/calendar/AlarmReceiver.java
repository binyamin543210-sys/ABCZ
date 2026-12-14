package com.bnapp.calendar;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.PowerManager;
import android.widget.Toast;
import java.util.Map;
import org.json.JSONObject;

public class AlarmReceiver extends BroadcastReceiver {
    public static final String ACTION_TRIGGER_ALARM = "com.bnapp.calendar.ACTION_TRIGGER_ALARM";
    public static final String ACTION_STOP_ALARM = "com.bnapp.calendar.ACTION_STOP_ALARM";
    public static final String ACTION_SNOOZE_ALARM = "com.bnapp.calendar.ACTION_SNOOZE_ALARM";

    public static void scheduleExactAlarm(Context context, String key, String title, String body, long targetTs) {
        if (context == null) return;
        String prefType = context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
            .getString("alert_sound_type", AlarmService.SOUND_TYPE_NOTIFICATION);
        scheduleExactAlarm(context, key, title, body, targetTs, prefType);
    }

    public static void scheduleExactAlarm(Context context, String key, String title, String body, long targetTs, String soundType) {
        if (context == null || key == null) return;
        try {
            String normType = AlarmService.normalizeSoundType(soundType);
            SharedPreferences prefs = context.getSharedPreferences("bnapp_alarms", Context.MODE_PRIVATE);
            JSONObject obj = new JSONObject();
            obj.put("key", key);
            obj.put("title", title != null ? title : "תזכורת ביומן");
            obj.put("body", body != null ? body : "הגיע זמן התזכורת");
            obj.put("targetTs", targetTs);
            obj.put("soundType", normType);
            prefs.edit().putString(key, obj.toString()).apply();
            scheduleInAlarmManager(context, key, title, body, targetTs, normType);
        } catch (Exception ignored) {
        }
    }

    public static void snoozeAlarm(Context context, String key, String title, String body, int snoozeMinutes) {
        if (context == null) return;
        AlarmService.stopService(context);
        int mins = snoozeMinutes > 0 ? snoozeMinutes : 10;
        long targetTs = System.currentTimeMillis() + (mins * 60000L);
        String snoozeKey = (key != null && !key.isEmpty())
            ? (key + "_snooze")
            : ("snooze_" + System.currentTimeMillis());
        String finalTitle = title != null ? title : "תזכורת ביומן";
        String finalBody = body != null ? body : "תזכורת חוזרת (נודניק)";
        scheduleExactAlarm(context, snoozeKey, finalTitle, finalBody, targetTs);
        try {
            Toast.makeText(
                context.getApplicationContext(),
                "\uD83D\uDE34 נודניק הופעל ל-" + mins + " דקות",
                Toast.LENGTH_SHORT
            ).show();
        } catch (Exception ignored) {
        }
    }

    private static void scheduleInAlarmManager(Context context, String key, String title, String body, long targetTs, String soundType) {
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;

            String normType = AlarmService.normalizeSoundType(soundType);

            Intent triggerIntent = new Intent(context, AlarmReceiver.class);
            triggerIntent.setAction(ACTION_TRIGGER_ALARM);
            triggerIntent.putExtra("key", key);
            triggerIntent.putExtra("title", title != null ? title : "תזכורת ביומן");
            triggerIntent.putExtra("body", body != null ? body : "הגיע זמן התזכורת");
            triggerIntent.putExtra("sound_type", normType);

            int reqCode = key.hashCode();
            int flags = Build.VERSION.SDK_INT >= 23
                ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
                : PendingIntent.FLAG_UPDATE_CURRENT;
            PendingIntent triggerPi = PendingIntent.getBroadcast(context, reqCode, triggerIntent, flags);

            long triggerAt = Math.max(System.currentTimeMillis() + 200L, targetTs);

            Intent showIntent = new Intent(context, AlarmPopupActivity.class);
            showIntent.putExtra("key", key);
            showIntent.putExtra("title", title);
            showIntent.putExtra("body", body);
            showIntent.putExtra("sound_type", normType);
            PendingIntent showPi = PendingIntent.getActivity(context, reqCode ^ 0x5a5a, showIntent, flags);

            try {
                AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(triggerAt, showPi);
                am.setAlarmClock(info, triggerPi);
            } catch (SecurityException se) {
                if (Build.VERSION.SDK_INT >= 23) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, triggerPi);
                } else {
                    am.setExact(AlarmManager.RTC_WAKEUP, triggerAt, triggerPi);
                }
            }
        } catch (Exception ignored) {
        }
    }

    public static void cancelAlarm(Context context, String key) {
        if (context == null || key == null) return;
        try {
            SharedPreferences prefs = context.getSharedPreferences("bnapp_alarms", Context.MODE_PRIVATE);
            prefs.edit().remove(key).apply();
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            Intent triggerIntent = new Intent(context, AlarmReceiver.class);
            triggerIntent.setAction(ACTION_TRIGGER_ALARM);
            int reqCode = key.hashCode();
            int flags = Build.VERSION.SDK_INT >= 23
                ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
                : PendingIntent.FLAG_UPDATE_CURRENT;
            PendingIntent pi = PendingIntent.getBroadcast(context, reqCode, triggerIntent, flags);
            am.cancel(pi);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();

        if (ACTION_STOP_ALARM.equals(action)) {
            AlarmService.stopService(context);
            return;
        }

        if (ACTION_SNOOZE_ALARM.equals(action)) {
            SharedPreferences prefs = context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE);
            int defSnooze = prefs.getInt("snooze_minutes", 10);
            int mins = intent.getIntExtra("snooze_minutes", defSnooze);
            String key = intent.getStringExtra("key");
            String title = intent.getStringExtra("title");
            String body = intent.getStringExtra("body");
            snoozeAlarm(context, key, title, body, mins);
            return;
        }

        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            restoreAlarmsAfterBoot(context);
            BnappWidgetProvider.updateAllWidgets(context);
            return;
        }

        if (ACTION_TRIGGER_ALARM.equals(action)) {
            try {
                PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    PowerManager.WakeLock wl = pm.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP,
                        "bnapp:alarm_wakelock"
                    );
                    wl.acquire(45000L);
                }
            } catch (Exception ignored) {
            }

            String key = intent.getStringExtra("key");
            String title = intent.getStringExtra("title");
            String body = intent.getStringExtra("body");
            String prefType = context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                .getString("alert_sound_type", "");
            String intentType = intent.getStringExtra("sound_type");
            String effectiveType = (prefType != null && !prefType.trim().isEmpty())
                ? AlarmService.normalizeSoundType(prefType)
                : AlarmService.normalizeSoundType(intentType);

            if (key != null) {
                context.getSharedPreferences("bnapp_alarms", Context.MODE_PRIVATE)
                    .edit()
                    .remove(key)
                    .apply();
            }

            Intent svc = new Intent(context, AlarmService.class);
            svc.putExtra("key", key != null ? key : "alarm");
            svc.putExtra("title", title != null ? title : "תזכורת ביומן");
            svc.putExtra("body", body != null ? body : "הגיע זמן התזכורת");
            svc.putExtra("sound_type", effectiveType);
            try {
                if (Build.VERSION.SDK_INT >= 26) {
                    context.startForegroundService(svc);
                } else {
                    context.startService(svc);
                }
            } catch (Exception ignored) {
            }
        }
    }

    private void restoreAlarmsAfterBoot(Context context) {
        try {
            SharedPreferences prefs = context.getSharedPreferences("bnapp_alarms", Context.MODE_PRIVATE);
            String defaultSoundType = context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                .getString("alert_sound_type", AlarmService.SOUND_TYPE_NOTIFICATION);
            Map<String, ?> all = prefs.getAll();
            long now = System.currentTimeMillis();
            for (Map.Entry<String, ?> entry : all.entrySet()) {
                Object val = entry.getValue();
                if (val instanceof String) {
                    JSONObject obj = new JSONObject((String) val);
                    long targetTs = obj.optLong("targetTs", 0L);
                    String key = obj.optString("key", entry.getKey());
                    String title = obj.optString("title", "תזכורת ביומן");
                    String body = obj.optString("body", "הגיע זמן התזכורת");
                    String st = obj.optString("soundType", defaultSoundType);
                    if (targetTs > now - 60000L) {
                        scheduleInAlarmManager(context, key, title, body, targetTs, st);
                    } else {
                        prefs.edit().remove(key).apply();
                    }
                }
            }
        } catch (Exception ignored) {
        }
    }
}
