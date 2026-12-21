package com.leapmore.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

// Static shortcuts always clear their first task. This invisible activity has
// no task affinity, so the existing MainActivity and its WebView stay intact.
public final class LauncherShortcutActivity extends Activity {
    static boolean isShortcut(Intent intent) {
        String url = intent.getDataString();
        return Intent.ACTION_VIEW.equals(intent.getAction()) && url != null &&
            url.matches("com\\.leapmore\\.app://widget/launcher\\?action=(unlock|climate|walk|find)");
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent shortcut = getIntent();
        if (state == null && (shortcut.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0 && isShortcut(shortcut)) {
            startActivity(new Intent(Intent.ACTION_VIEW, shortcut.getData(), this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP));
        }
        finish();
    }
}
