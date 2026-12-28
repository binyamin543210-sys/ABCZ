package com.bnapp.gihari;

import android.content.ComponentName;
import android.content.Intent;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.SpeechRecognizer;

/**
 * כשאפליקציה מוגדרת כעוזר ראשי, אנדרואיד מגדירה את שירות הזיהוי שלה כברירת מחדל לכל המכשיר.
 * כדי לא לשבור זיהוי דיבור באפליקציות אחרות (כולל BNAPP) – השירות רק מעביר הכל לזיהוי של גוגל.
 */
public class GihariRecognitionService extends RecognitionService {
    private SpeechRecognizer delegate;

    @Override
    protected void onStartListening(Intent recognizerIntent, final Callback callback) {
        try {
            destroyDelegate();
            if (Launch.isGoogleAppInstalled(this)) {
                delegate = SpeechRecognizer.createSpeechRecognizer(this,
                    new ComponentName(Launch.GOOGLE_APP_PKG, Launch.GOOGLE_RECOGNIZER));
            }
            if (delegate == null) {
                callback.error(SpeechRecognizer.ERROR_CLIENT);
                return;
            }
            delegate.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) { try { callback.readyForSpeech(params); } catch (Exception ignored) {} }
                @Override public void onBeginningOfSpeech() { try { callback.beginningOfSpeech(); } catch (Exception ignored) {} }
                @Override public void onRmsChanged(float rmsdB) { try { callback.rmsChanged(rmsdB); } catch (Exception ignored) {} }
                @Override public void onBufferReceived(byte[] buffer) { try { callback.bufferReceived(buffer); } catch (Exception ignored) {} }
                @Override public void onEndOfSpeech() { try { callback.endOfSpeech(); } catch (Exception ignored) {} }
                @Override public void onError(int error) { try { callback.error(error); } catch (Exception ignored) {} }
                @Override public void onResults(Bundle results) { try { callback.results(results); } catch (Exception ignored) {} }
                @Override public void onPartialResults(Bundle partialResults) { try { callback.partialResults(partialResults); } catch (Exception ignored) {} }
                @Override public void onEvent(int eventType, Bundle params) { }
            });
            delegate.startListening(recognizerIntent);
        } catch (Exception e) {
            try { callback.error(SpeechRecognizer.ERROR_CLIENT); } catch (Exception ignored) {}
        }
    }

    @Override
    protected void onCancel(Callback callback) {
        destroyDelegate();
    }

    @Override
    protected void onStopListening(Callback callback) {
        try { if (delegate != null) delegate.stopListening(); } catch (Exception ignored) {}
    }

    @Override
    public void onDestroy() {
        destroyDelegate();
        super.onDestroy();
    }

    private void destroyDelegate() {
        try {
            if (delegate != null) {
                delegate.cancel();
                delegate.destroy();
            }
        } catch (Exception ignored) {
        }
        delegate = null;
    }
}
