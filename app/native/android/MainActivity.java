package com.leapmore.app;

import android.os.Bundle;
import android.content.ComponentName;
import android.content.Intent;
import android.service.quicksettings.TileService;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private Intent tileSettings(Intent intent) {
        if (!TileService.ACTION_QS_TILE_PREFERENCES.equals(intent.getAction())) return intent;
        ComponentName service = intent.getParcelableExtra(Intent.EXTRA_COMPONENT_NAME);
        return VehicleTile.settings(this, service == null ? null : VehicleTile.Action.byClass(service.getClassName()));
    }

    @Override
    protected void onNewIntent(Intent intent) { super.onNewIntent(tileSettings(intent)); }

    @Override
    public void onCreate(Bundle state) {
        Intent launch = tileSettings(getIntent());
        boolean shortcut = LauncherShortcutActivity.isShortcut(launch);
        // Capacitor caches its initial URI for the lifetime of the bridge.
        // Deliver shortcuts once via the retained appUrlOpen event instead.
        setIntent(shortcut ? new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN) : launch);
        registerPlugin(LeapVaultPlugin.class);
        registerPlugin(LeapAuthPlugin.class);
        registerPlugin(LeapWidgetPlugin.class);
        registerPlugin(LeapSettingsPlugin.class);
        registerPlugin(VehicleBluetoothPlugin.class);
        registerPlugin(LeapCheckInPlugin.class);
        registerPlugin(LeapRecorderPlugin.class);
        super.onCreate(state);
        if (shortcut && state == null && (launch.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
            super.onNewIntent(launch);
        }
        getWindow().getDecorView().post(() -> LeapWidget.publishPickerPreviews(this));
    }
}
