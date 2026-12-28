package com.bnapp.gihari;

import android.app.Activity;
import android.os.Bundle;
import android.widget.Toast;

/** לחיצה על אייקון "ג'יחרי": פותח את BNAPP עם ג'יחרי מאזין ונסגר מיד. */
public class LauncherActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (!Launch.openGihari(this)) {
            Toast.makeText(this, "אפליקציית BNAPP לא נמצאה – התקן אותה קודם", Toast.LENGTH_LONG).show();
        }
        finish();
    }
}
