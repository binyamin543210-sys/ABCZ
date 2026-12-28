package com.bnapp.gihari;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

/** עזרים משותפים: פתיחת BNAPP עם ג'יחרי במצב האזנה + העדפות. */
final class Launch {
    static final String BNAPP_PKG = "com.bnapp.calendar";
    static final String BNAPP_ACTIVITY = "com.bnapp.calendar.MainActivity";
    static final String GOOGLE_APP_PKG = "com.google.android.googlequicksearchbox";
    static final String GOOGLE_RECOGNIZER = "com.google.android.voicesearch.serviceapi.GoogleRecognitionService";

    private Launch() {}

    static Intent buildIntent() {
        Intent i = new Intent();
        i.setComponent(new ComponentName(BNAPP_PKG, BNAPP_ACTIVITY));
        i.putExtra("open_gihari", true);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return i;
    }

    static boolean openGihari(Context ctx) {
        try {
            ctx.startActivity(buildIntent());
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static boolean isBnappInstalled(Context ctx) {
        try {
            ctx.getPackageManager().getPackageInfo(BNAPP_PKG, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static boolean isGoogleAppInstalled(Context ctx) {
        try {
            ctx.getPackageManager().getPackageInfo(GOOGLE_APP_PKG, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences("gihari_prefs", Context.MODE_PRIVATE);
    }

    static boolean wakeEnabled(Context ctx) {
        return prefs(ctx).getBoolean("wake_enabled", false);
    }

    static void setWakeEnabled(Context ctx, boolean on) {
        prefs(ctx).edit().putBoolean("wake_enabled", on).apply();
    }
}
