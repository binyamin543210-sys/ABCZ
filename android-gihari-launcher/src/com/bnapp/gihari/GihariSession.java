package com.bnapp.gihari;

import android.content.Context;
import android.os.Bundle;
import android.service.voice.VoiceInteractionSession;

/** לחיצה ארוכה על כפתור הצד/הבית (כשהאפליקציה היא העוזר הראשי): פותח את BNAPP עם ג'יחרי מאזין. */
public class GihariSession extends VoiceInteractionSession {
    public GihariSession(Context context) {
        super(context);
    }

    @Override
    public void onShow(Bundle args, int showFlags) {
        super.onShow(args, showFlags);
        boolean ok = false;
        try {
            startAssistantActivity(Launch.buildIntent());
            ok = true;
        } catch (Exception ignored) {
        }
        if (!ok) {
            Launch.openGihari(getContext());
        }
        try {
            hide();
        } catch (Exception ignored) {
        }
    }
}
