package com.leapmore.app;

import android.app.KeyguardManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.widget.Toast;
import org.json.JSONObject;

public final class WidgetDirectReceiver extends BroadcastReceiver {
    static PendingIntent tap(Context context, String slot, String action, String target) {
        Intent intent = new Intent(context, WidgetDirectReceiver.class);
        intent.setData(Uri.parse("leap-widget://direct/" + slot + "/" + action + "/" + Uri.encode(target)));
        intent.putExtra("slot", slot).putExtra("action", action).putExtra("target", target);
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    static JSONObject snapshot(SharedPreferences prefs) {
        try {
            long at = prefs.getLong("at", 0);
            if (at > 0 && at == prefs.getLong("direct-result-at", 0)) {
                return new JSONObject(prefs.getString("direct-result", "{}"));
            }
            return new JSONObject(prefs.getString("snapshot", "{}"));
        } catch (Exception e) { return new JSONObject(); }
    }

    static boolean canRun(Context context, String slot, String action, String target) {
        if (slot == null || action == null || target == null) return false;
        KeyguardManager keyguard = context.getSystemService(KeyguardManager.class);
        if (keyguard == null || keyguard.isKeyguardLocked()) return false;
        SharedPreferences prefs = LeapWidgetPlugin.storage(context);
        long age = System.currentTimeMillis() - prefs.getLong("at", 0);
        if (age < 0 || age > 900_000) return false;
        JSONObject snapshot = snapshot(prefs);
        JSONObject actions = snapshot.optJSONObject("directActions");
        return target.equals(snapshot.optString("directTarget")) && actions != null && !action.isEmpty() &&
            action.equals(actions.optString(slot));
    }

    @Override public void onReceive(Context context, Intent intent) {
        String slot = intent.getStringExtra("slot");
        String action = intent.getStringExtra("action");
        String target = intent.getStringExtra("target");
        if (!canRun(context, slot, action, target)) {
            Toast.makeText(context, "请解锁设备或刷新桌面卡片后重试", Toast.LENGTH_SHORT).show();
            return;
        }
        SharedPreferences prefs = LeapWidgetPlugin.storage(context);
        long at = prefs.getLong("at", 0);
        PendingResult pending = goAsync();
        DirectQuickControl.runWidget(context, action, slot, target, (message, effect) -> {
            try {
                Toast.makeText(context, message, Toast.LENGTH_SHORT).show();
                if (at != prefs.getLong("at", 0) || !canRun(context, slot, action, target)) return;
                JSONObject next = snapshot(prefs);
                next.put("directFeedback", message);
                if (!effect.isEmpty()) {
                    JSONObject change = new JSONObject(effect);
                    JSONObject fields = change.getJSONObject("summary");
                    for (var keys = fields.keys(); keys.hasNext();) {
                        String key = keys.next();
                        next.put(key, fields.get(key));
                    }
                    next.getJSONObject("directActions").put(slot, change.getString("next"));
                }
                prefs.edit().putLong("direct-result-at", at).putString("direct-result", next.toString()).apply();
                LeapWidget.refreshAll(context);
            } catch (Exception ignored) {
                // A launcher update failure does not change the vehicle receipt.
            } finally { pending.finish(); }
        });
    }
}
