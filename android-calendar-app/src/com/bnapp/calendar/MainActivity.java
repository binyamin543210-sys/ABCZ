package com.bnapp.calendar;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.app.NotificationManager;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.util.Collections;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String APP_URL = "https://binyamin543210-sys.github.io/ABCZ/?native=1";
    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        try {
            Window window = getWindow();
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.setStatusBarColor(Color.parseColor("#0284c7"));
            window.setNavigationBarColor(Color.parseColor("#0f172a"));
        } catch (Exception ignored) {
        }

        requestRequiredPermissions();

        if (getIntent() != null && getIntent().getBooleanExtra("from_alarm_notification", false)) {
            AlarmService.stopService(this);
        }

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);

        webView.addJavascriptInterface(new WebAppBridge(this), "AndroidBridge");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                callback.invoke(origin, true, false);
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 102);
                    request.deny();
                    return;
                }
                request.grant(request.getResources());
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String url = uri.toString();
                if (url.toLowerCase().contains(".apk")) {
                    try {
                        Intent dl = new Intent(Intent.ACTION_VIEW, uri);
                        dl.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(dl);
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                if (url.startsWith("https://binyamin543210-sys.github.io")) {
                    return false;
                }
                try {
                    Intent ext = new Intent(Intent.ACTION_VIEW, uri);
                    startActivity(ext);
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (view == null) return;
                try {
                    view.evaluateJavascript(
                        "(function(){try{return localStorage.getItem('bnapp_alert_sound_type')||'';}catch(e){return '';}})()",
                        val -> {
                            try {
                                if (val == null) return;
                                String clean = val.replace("\"", "").trim();
                                if ("notification".equals(clean) || "ringtone".equals(clean) || "gihari_custom".equals(clean)) {
                                    getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                                        .edit()
                                        .putString("alert_sound_type", clean)
                                        .commit();
                                }
                            } catch (Exception ignored) {
                            }
                        }
                    );
                } catch (Exception ignored) {
                }
            }
        });

        registerGihariDynamicShortcut();

        boolean openGihari = isGihariLaunchIntent(getIntent());
        boolean openAddTask = getIntent() != null && getIntent().getBooleanExtra("open_add_task", false);
        if (openGihari) {
            wakeScreenForVoice();
        }
        long ts = System.currentTimeMillis();
        if (openGihari) {
            webView.loadUrl("https://binyamin543210-sys.github.io/ABCZ/?native=1&action=gihari&t=" + ts);
        } else if (openAddTask) {
            webView.loadUrl("https://binyamin543210-sys.github.io/ABCZ/?native=1&action=add_task&t=" + ts);
        } else {
            webView.loadUrl("https://binyamin543210-sys.github.io/ABCZ/?native=1&t=" + ts);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getBooleanExtra("from_alarm_notification", false)) {
            AlarmService.stopService(this);
        }
        if (isGihariLaunchIntent(intent) && webView != null) {
            wakeScreenForVoice();
            webView.evaluateJavascript(
                "if (window.GihariUI && window.GihariUI.openAndListen) { window.GihariUI.openAndListen(); } else { window.location.href = 'https://binyamin543210-sys.github.io/ABCZ/?native=1&action=gihari&t=' + Date.now(); }",
                null
            );
            return;
        }
        if (intent != null && intent.getBooleanExtra("open_add_task", false) && webView != null) {
            webView.evaluateJavascript(
                "if (window.openQuickAddFromWidget) { window.openQuickAddFromWidget(); } else { window.location.href = 'https://binyamin543210-sys.github.io/ABCZ/?native=1&action=add_task'; }",
                null
            );
        }
    }

    private static boolean isGihariLaunchIntent(Intent intent) {
        if (intent == null) return false;
        if (intent.getBooleanExtra("open_gihari", false)) return true;
        if ("com.bnapp.calendar.ACTION_GIHARI".equals(intent.getAction())) return true;
        Uri data = intent.getData();
        return data != null && "gihari".equalsIgnoreCase(data.getQueryParameter("action"));
    }

    @SuppressWarnings("deprecation")
    private void wakeScreenForVoice() {
        try {
            if (Build.VERSION.SDK_INT >= 27) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            } else {
                getWindow().addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                );
            }
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            if (Build.VERSION.SDK_INT >= 26) {
                KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                if (km != null && km.isKeyguardLocked()) {
                    km.requestDismissKeyguard(this, null);
                }
            }
        } catch (Exception ignored) {
        }
    }

    private static Icon buildGihariShortcutIcon() {
        int size = 192;
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bmp);
        Paint bg = new Paint(Paint.ANTI_ALIAS_FLAG);
        bg.setShader(new LinearGradient(0, 0, size, size, Color.parseColor("#6366f1"), Color.parseColor("#0284c7"), Shader.TileMode.CLAMP));
        c.drawCircle(size / 2f, size / 2f, size / 2f, bg);

        Paint fg = new Paint(Paint.ANTI_ALIAS_FLAG);
        fg.setColor(Color.WHITE);
        fg.setStyle(Paint.Style.FILL);
        c.drawRoundRect(new RectF(76f, 44f, 116f, 108f), 20f, 20f, fg);

        Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        stroke.setColor(Color.WHITE);
        stroke.setStyle(Paint.Style.STROKE);
        stroke.setStrokeWidth(10f);
        stroke.setStrokeCap(Paint.Cap.ROUND);
        c.drawArc(new RectF(58f, 62f, 134f, 126f), 0f, 180f, false, stroke);
        c.drawLine(96f, 126f, 96f, 148f, stroke);
        c.drawLine(74f, 148f, 118f, 148f, stroke);

        if (Build.VERSION.SDK_INT >= 26) {
            return Icon.createWithAdaptiveBitmap(bmp);
        }
        return Icon.createWithBitmap(bmp);
    }

    private static ShortcutInfo buildGihariShortcutInfo(Context ctx) {
        Intent launch = new Intent(ctx, MainActivity.class);
        launch.setAction(Intent.ACTION_VIEW);
        launch.setData(Uri.parse("https://binyamin543210-sys.github.io/ABCZ/?native=1&action=gihari"));
        launch.putExtra("open_gihari", true);
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return new ShortcutInfo.Builder(ctx, "gihari_voice")
            .setShortLabel("ג'יחרי")
            .setLongLabel("דבר עם ג'יחרי")
            .setIcon(buildGihariShortcutIcon())
            .setIntent(launch)
            .build();
    }

    private void registerGihariDynamicShortcut() {
        try {
            if (Build.VERSION.SDK_INT >= 25) {
                ShortcutManager sm = getSystemService(ShortcutManager.class);
                if (sm != null) {
                    sm.setDynamicShortcuts(Collections.singletonList(buildGihariShortcutInfo(this)));
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void requestRequiredPermissions() {
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                if (checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 101);
                }
            }
        } catch (Exception ignored) {
        }

        try {
            if (Build.VERSION.SDK_INT >= 34) {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                SharedPreferences prefs = getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE);
                if (nm != null && !nm.canUseFullScreenIntent() && !prefs.getBoolean("asked_fsi", false)) {
                    prefs.edit().putBoolean("asked_fsi", true).apply();
                    Toast.makeText(this, "אשר 'התראות במסך מלא' כדי שהתראה תדליק את המסך", Toast.LENGTH_LONG).show();
                    Intent fsi = new Intent(
                        "android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT",
                        Uri.parse("package:" + getPackageName())
                    );
                    startActivity(fsi);
                }
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    public static class WebAppBridge {
        private final Context context;

        public WebAppBridge(Context context) {
            this.context = context.getApplicationContext();
        }

        @JavascriptInterface
        public boolean isNativeApp() {
            return true;
        }

        @JavascriptInterface
        public int getNativeVersionCode() {
            return 43;
        }

        @JavascriptInterface
        public String getNativeVersionName() {
            return "4.0.2";
        }

        @JavascriptInterface
        public int getRingerMode() {
            try {
                AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
                if (am != null) return am.getRingerMode();
            } catch (Exception ignored) {
            }
            return AudioManager.RINGER_MODE_NORMAL;
        }

        @JavascriptInterface
        public void setAlertSoundType(String type) {
            String normalized = AlarmService.normalizeSoundType(type);
            context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                .edit()
                .putString("alert_sound_type", normalized)
                .commit();
        }

        @JavascriptInterface
        public void setNotificationSoundType(String type) {
            setAlertSoundType(type);
        }

        @JavascriptInterface
        public String getAlertSoundType() {
            String saved = context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                .getString("alert_sound_type", AlarmService.SOUND_TYPE_NOTIFICATION);
            return AlarmService.normalizeSoundType(saved);
        }

        @JavascriptInterface
        public void playSystemNotificationSound() {
            AlarmService.playPreviewNotificationSound(context);
        }

        @JavascriptInterface
        public void playSystemRingtone(boolean loop) {
            AlarmService.playPreviewRingtone(context, loop);
        }

        @JavascriptInterface
        public void stopSystemSoundPreview() {
            AlarmService.stopPreviewSound();
        }

        @JavascriptInterface
        public void setSnoozeMinutes(int minutes) {
            int mins = minutes > 0 ? minutes : 10;
            context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                .edit()
                .putInt("snooze_minutes", mins)
                .apply();
        }

        @JavascriptInterface
        public void setVoicePresetKey(String key) {
            if (key == null || key.trim().isEmpty()) return;
            context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                .edit()
                .putString("voice_key", key.trim())
                .apply();
        }

        @JavascriptInterface
        public void setVoiceStyle(float pitch, float speed, boolean yemenite) {
            context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                .edit()
                .putFloat("voice_pitch", pitch)
                .putFloat("voice_speed", speed)
                .putBoolean("voice_yemenite", yemenite)
                .apply();
        }

        @JavascriptInterface
        public int getSnoozeMinutes() {
            return context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                .getInt("snooze_minutes", 10);
        }

        @JavascriptInterface
        public void snoozeAlarmNow(String key, String title, String body, int minutes) {
            AlarmReceiver.snoozeAlarm(context, key, title, body, minutes);
        }

        @JavascriptInterface
        public void scheduleAlarm(String key, String title, String body, long targetTs) {
            AlarmReceiver.scheduleExactAlarm(context, key, title, body, targetTs);
        }

        @JavascriptInterface
        public void scheduleAlarmWithType(String key, String title, String body, long targetTs, String soundType) {
            String normalized = AlarmService.normalizeSoundType(soundType);
            context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                .edit()
                .putString("alert_sound_type", normalized)
                .commit();
            AlarmReceiver.scheduleExactAlarm(context, key, title, body, targetTs, normalized);
        }

        @JavascriptInterface
        public void cancelAlarm(String key) {
            AlarmReceiver.cancelAlarm(context, key);
        }

        @JavascriptInterface
        public void triggerAlarmNow(String key, String title, String body) {
            AlarmReceiver.scheduleExactAlarm(context, key, title, body, System.currentTimeMillis() + 300L);
        }

        @JavascriptInterface
        public void stopAlarm() {
            AlarmService.stopService(context);
        }

        @JavascriptInterface
        public void stopAlarmServiceOnly() {
            AlarmService.stopServiceOnly(context);
        }

        @JavascriptInterface
        public void setNotificationsEnabled(boolean enabled) {
            context.getSharedPreferences("bnapp_prefs", Context.MODE_PRIVATE)
                .edit()
                .putBoolean("notifications_enabled", enabled)
                .apply();
            if (!enabled) {
                AlarmService.stopService(context);
            }
        }

        @JavascriptInterface
        public void updateWidgetData(String json) {
            if (json == null) return;
            try {
                JSONObject obj = new JSONObject(json);
                SharedPreferences.Editor ed = context.getSharedPreferences("bnapp_widget", Context.MODE_PRIVATE).edit();
                if (obj.has("day")) ed.putString("day", obj.optString("day", ""));
                if (obj.has("date")) ed.putString("date", obj.optString("date", ""));
                if (obj.has("location")) ed.putString("location", obj.optString("location", ""));
                if (obj.has("temp")) ed.putString("temp", obj.optString("temp", ""));
                if (obj.has("weatherEmoji")) ed.putString("weatherEmoji", obj.optString("weatherEmoji", ""));
                if (obj.has("weatherLabel")) ed.putString("weatherLabel", obj.optString("weatherLabel", ""));
                if (obj.has("nextTitle")) ed.putString("nextTitle", obj.optString("nextTitle", ""));
                if (obj.has("nextTime")) ed.putString("nextTime", obj.optString("nextTime", ""));
                if (obj.has("nextIcon")) ed.putString("nextIcon", obj.optString("nextIcon", ""));
                ed.apply();
                BnappWidgetProvider.updateAllWidgets(context);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public boolean requestPinWidget() {
            try {
                if (Build.VERSION.SDK_INT >= 26) {
                    AppWidgetManager mgr = AppWidgetManager.getInstance(context);
                    ComponentName cn = new ComponentName(context, BnappWidgetProvider.class);
                    if (mgr != null && mgr.isRequestPinAppWidgetSupported()) {
                        boolean ok = mgr.requestPinAppWidget(cn, null, null);
                        if (ok) {
                            Toast.makeText(context, "בחר 'הוסף' כדי להצמיד את הווידג'ט למסך הבית ✨", Toast.LENGTH_LONG).show();
                        }
                        return ok;
                    }
                }
            } catch (Exception ignored) {
            }
            return false;
        }

        @JavascriptInterface
        public boolean requestPinGihariShortcut() {
            try {
                if (Build.VERSION.SDK_INT >= 26) {
                    ShortcutManager sm = context.getSystemService(ShortcutManager.class);
                    if (sm != null && sm.isRequestPinShortcutSupported()) {
                        boolean ok = sm.requestPinShortcut(buildGihariShortcutInfo(context), null);
                        if (ok) {
                            Toast.makeText(context, "בחר 'הוסף' כדי להצמיד את קיצור \"ג'יחרי\" למסך הבית 🎙️", Toast.LENGTH_LONG).show();
                        }
                        return ok;
                    }
                }
            } catch (Exception ignored) {
            }
            return false;
        }
    }
}
