package com.bnapp.calendar;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.widget.RemoteViews;
import java.util.Calendar;

public class BnappWidgetProvider extends AppWidgetProvider {
    public static final String ACTION_WIDGET_REFRESH = "com.bnapp.calendar.ACTION_WIDGET_REFRESH";

    private static final String[] HEB_DAYS = new String[]{
        "יום ראשון", "יום שני", "יום שלישי", "יום רביעי", "יום חמישי", "יום שישי", "שבת"
    };

    private static final String[] HEB_MONTHS = new String[]{
        "בינואר", "בפברואר", "במרץ", "באפריל", "במאי", "ביוני",
        "ביולי", "באוגוסט", "בספטמבר", "באוקטובר", "בנובמבר", "בדצמבר"
    };

    public static void updateAllWidgets(Context context) {
        if (context == null) return;
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(context);
            ComponentName cn = new ComponentName(context, BnappWidgetProvider.class);
            int[] ids = mgr.getAppWidgetIds(cn);
            if (ids != null && ids.length > 0) {
                for (int id : ids) {
                    updateSingleWidget(context, mgr, id);
                }
            }
        } catch (Exception ignored) {
        }
    }

    private static void updateSingleWidget(Context context, AppWidgetManager mgr, int appWidgetId) {
        String defaultIcon = "\uD83D\uDCCC";
        String defaultNextTitle = "אין משימות קרובות ✨";
        String defaultEmoji = "☀️";
        try {
            SharedPreferences prefs = context.getSharedPreferences("bnapp_widget", Context.MODE_PRIVATE);
            Calendar cal = Calendar.getInstance();
            int dow = cal.get(Calendar.DAY_OF_WEEK) - 1;
            if (dow < 0 || dow >= HEB_DAYS.length) dow = 0;
            String fallbackDay = HEB_DAYS[dow];
            int dom = cal.get(Calendar.DAY_OF_MONTH);
            int monthIdx = Math.max(0, Math.min(11, cal.get(Calendar.MONTH)));
            String fallbackDate = dom + " " + HEB_MONTHS[monthIdx];

            String day = prefs.getString("day", fallbackDay);
            String date = prefs.getString("date", fallbackDate);
            String location = prefs.getString("location", "\uD83D\uDCCD ירושלים");
            String temp = prefs.getString("temp", "22°");
            String weatherEmoji = prefs.getString("weatherEmoji", defaultEmoji);
            String weatherLabel = prefs.getString("weatherLabel", "נעים ובהיר");
            String nextTitle = prefs.getString("nextTitle", defaultNextTitle);
            String nextTime = prefs.getString("nextTime", "הכל פנוי להיום");
            String nextIcon = prefs.getString("nextIcon", defaultIcon);

            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_bnapp);
            views.setTextViewText(R.id.w_day, (day != null && !day.isEmpty()) ? day : fallbackDay);
            views.setTextViewText(R.id.w_date, (date != null && !date.isEmpty()) ? date : fallbackDate);
            views.setTextViewText(R.id.w_location, (location != null && !location.isEmpty()) ? location : "\uD83D\uDCCD ישראל");
            views.setTextViewText(R.id.w_temp, (temp != null && !temp.isEmpty()) ? temp : "--°");
            views.setTextViewText(R.id.w_weather_emoji, (weatherEmoji != null && !weatherEmoji.isEmpty()) ? weatherEmoji : defaultEmoji);
            views.setTextViewText(R.id.w_weather_label, weatherLabel != null ? weatherLabel : "");
            views.setTextViewText(R.id.w_next_title, (nextTitle != null && !nextTitle.isEmpty()) ? nextTitle : defaultNextTitle);
            views.setTextViewText(R.id.w_next_time, (nextTime != null && !nextTime.isEmpty()) ? nextTime : "");
            views.setTextViewText(R.id.w_next_icon, (nextIcon != null && !nextIcon.isEmpty()) ? nextIcon : defaultIcon);

            int flags = Build.VERSION.SDK_INT >= 23
                ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
                : PendingIntent.FLAG_UPDATE_CURRENT;

            Intent openIntent = new Intent(context, MainActivity.class);
            openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent openPi = PendingIntent.getActivity(context, 301, openIntent, flags);
            views.setOnClickPendingIntent(R.id.widget_root, openPi);
            views.setOnClickPendingIntent(R.id.w_next_box, openPi);

            Intent addIntent = new Intent(context, MainActivity.class);
            addIntent.putExtra("open_add_task", true);
            addIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent addPi = PendingIntent.getActivity(context, 302, addIntent, flags);
            views.setOnClickPendingIntent(R.id.w_add, addPi);

            mgr.updateAppWidget(appWidgetId, views);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        if (appWidgetIds == null) return;
        for (int id : appWidgetIds) {
            updateSingleWidget(context, appWidgetManager, id);
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (intent != null && ACTION_WIDGET_REFRESH.equals(intent.getAction())) {
            updateAllWidgets(context);
        }
    }
}
