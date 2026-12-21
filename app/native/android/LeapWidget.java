package com.leapmore.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.RelativeSizeSpan;
import android.util.TypedValue;
import android.util.Log;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONObject;

public abstract class LeapWidget extends AppWidgetProvider {
    public static class Small extends LeapWidget { @Override protected int size() { return 2; } }
    public static class Medium extends LeapWidget { @Override protected int size() { return 4; } }
    public static class Large extends LeapWidget { @Override protected int size() { return 6; } }

    public static class WideMedium extends Medium {}
    public static class WideLarge extends Large {}

    protected abstract int size();

    private static LeapWidget[] providers() { return new LeapWidget[] { new Small(), new Medium(), new Large(), new WideMedium(), new WideLarge() }; }

    static void refreshAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (LeapWidget provider : providers()) {
            int[] ids = manager.getAppWidgetIds(new ComponentName(context, provider.getClass()));
            if (ids.length > 0) provider.onUpdate(context, manager, ids);
        }
    }

    static void publishPickerPreviews(Context context) {
        if (Build.VERSION.SDK_INT < 35) return;
        SharedPreferences storage = LeapWidgetPlugin.storage(context);
        int previewVersion = 9;
        if (storage.getInt("previewVersion", 0) == previewVersion) return;
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int category = AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN;
        try {
            JSONObject example = new JSONObject("""
                {"vehicleName":"我的 C10","range":"195 km","rangeLabel":"剩余续航","soc":"42%","state":"已驻车","canLocate":true,"charging":"未插枪",
                "chargeStatus":"unplugged","locked":"已锁","inside":"24℃","odometer":"12,345 km",
                "simulated":true,"canLock":true,"canControl":true}
                """);
            Card card = new Card(context, example, true);
            boolean published = true;
            for (LeapWidget provider : providers()) {
                ComponentName component = new ComponentName(context, provider.getClass());
                if (!manager.setWidgetPreview(component, category, card.render(provider.size(), false, 0, 0))) published = false;
            }
            if (published) storage.edit().putInt("previewVersion", previewVersion).apply();
        } catch (Exception ignored) {
            Log.w("LeapWidget", "Unable to publish widget picker previews");
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        SharedPreferences storage = LeapWidgetPlugin.storage(context);
        Card card = new Card(context, WidgetDirectReceiver.snapshot(storage), false);
        boolean stale = System.currentTimeMillis() - storage.getLong("at", 0) > 15 * 60_000;
        for (int id : ids) manager.updateAppWidget(id, renderForOptions(card, stale, manager.getAppWidgetOptions(id)));
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        SharedPreferences storage = LeapWidgetPlugin.storage(context);
        Card card = new Card(context, WidgetDirectReceiver.snapshot(storage), false);
        boolean stale = System.currentTimeMillis() - storage.getLong("at", 0) > 15 * 60_000;
        manager.updateAppWidget(id, renderForOptions(card, stale, options));
    }

    @SuppressWarnings("deprecation")
    private RemoteViews renderForOptions(Card card, boolean stale, Bundle options) {
        if (options == null) options = Bundle.EMPTY;
        if (Build.VERSION.SDK_INT >= 31) {
            ArrayList<SizeF> sizes = Build.VERSION.SDK_INT >= 33
                ? options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES, SizeF.class)
                : options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES);
            if (sizes != null) {
                Map<SizeF, RemoteViews> layouts = new LinkedHashMap<>();
                for (SizeF bounds : sizes) {
                    if (bounds == null || bounds.getWidth() <= 0 || bounds.getHeight() <= 0) continue;
                    layouts.computeIfAbsent(bounds, dim -> card.render(size(), stale, dim.getWidth(), dim.getHeight()));
                    if (layouts.size() == 16) break; // RemoteViews accepts at most 16 size variants.
                }
                if (!layouts.isEmpty()) return new RemoteViews(layouts);
            }
        }

        // Launchers without exact sizes report the width and height ranges for both orientations.
        int minWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH);
        int maxWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, minWidth);
        int minHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT);
        int maxHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, minHeight);
        RemoteViews portrait = card.render(size(), stale, minWidth, maxHeight);
        if (minWidth == maxWidth && minHeight == maxHeight) return portrait;
        return new RemoteViews(card.render(size(), stale, maxWidth, minHeight), portrait);
    }

    static final class Card {
        private final Context context;
        private final JSONObject snapshot;
        private final boolean preview;
        private final boolean dark;
        private final int ink;
        private final int muted;
        private final int accent;
        private final int divider;
        private final int power;
        private final Bitmap map;

        private static Bitmap decodeMap(JSONObject snapshot) {
            if (!snapshot.optBoolean("canLocate") || snapshot.optBoolean("simulated")) return null;
            String encoded = snapshot.optString("mapImage");
            if (encoded.isEmpty() || encoded.length() > 180000) return null;
            try {
                byte[] data = android.util.Base64.decode(encoded, android.util.Base64.DEFAULT);
                return android.graphics.BitmapFactory.decodeByteArray(data, 0, data.length);
            } catch (IllegalArgumentException ignored) { return null; }
        }

        Card(Context context, JSONObject snapshot, boolean preview) {
            this.context = context;
            this.snapshot = snapshot;
            this.map = decodeMap(snapshot);
            this.preview = preview;
            boolean systemDark = (context.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
            dark = "dark".equals(snapshot.optString("colorScheme", systemDark ? "dark" : "light"));
            ink = context.getColor(dark ? R.color.widget_ink_dark : R.color.widget_ink_light);
            muted = context.getColor(dark ? R.color.widget_muted_dark : R.color.widget_muted_light);
            accent = context.getColor(dark ? R.color.widget_accent_dark : R.color.widget_accent_light);
            divider = context.getColor(dark ? R.color.widget_divider_dark : R.color.widget_divider_light);
            power = context.getColor(dark ? R.color.widget_power_dark : R.color.widget_power_light);
        }

        private RemoteViews pending() {
            RemoteViews view = layout(R.layout.leap_widget_empty);
            background(view, R.id.widget_root, dark ? R.drawable.leap_widget_bg_dark : R.drawable.leap_widget_bg);
            background(view, R.id.widget_car, dark ? R.drawable.leap_widget_active_dark : R.drawable.leap_widget_active);
            icon(view, R.id.widget_car, R.drawable.leap_widget_icon_car, accent);
            text(view, R.id.widget_name, "LeapMore", ink);
            text(view, R.id.widget_prompt, "打开应用同步车况", muted);
            if (!preview) view.setOnClickPendingIntent(R.id.widget_root, openApp(context));
            return view;
        }

        RemoteViews render(int size, boolean stale, float width, float height) {
            String vehicle = snapshot.optString("vehicleName");
            if (vehicle.isEmpty()) return pending();
            // Launcher sizes are already dp. Scale only the text allowance, never the entire card.
            if (width <= 0) width = size == 2 ? 152 : 320;
            if (height <= 0) height = size == 6 ? 320 : 152;
            boolean small = size == 2 || width < 192;
            float fontScale = Math.max(1f, context.getResources().getConfiguration().fontScale);
            float heightBudget = height - 38 * (fontScale - 1);
            float widthBudget = width - 40 * (fontScale - 1);
            boolean compact = heightBudget < 128;
            boolean stacked = small && widthBudget < 142;
            boolean expanded = size == 6 && !small && height >= 206;
            boolean showMap = expanded && snapshot.optBoolean("canLocate");
            // Tall launcher grids need a full-width map rather than a long narrow strip.
            boolean mapBelow = showMap && heightBudget >= 358 && height > width;
            boolean detailsBelow = expanded && !mapBelow;
            boolean showMetrics = expanded ? heightBudget >= 238 :
                !small && widthBudget >= 260 && heightBudget >= 215;
            boolean compactMetrics = (expanded || showMetrics) && (heightBudget < 270 || widthBudget < 256);
            boolean tallReading = expanded && heightBudget >= 284 && widthBudget >= 268;
            boolean canControl = !stale && snapshot.optBoolean("canControl");
            boolean unlocked = "上锁".equals(snapshot.optString("lockAction"));
            boolean trunkOpen = snapshot.optBoolean("trunkOpen");
            boolean sentry = !stale && snapshot.optBoolean("sentry");
            int sentryInk = context.getColor(dark ? R.color.widget_sentry_dark : R.color.widget_sentry_light);
            String fuel = snapshot.optString("fuel");
            String soc = snapshot.optString("soc", "—");
            float readingWidth = small ? width - (stacked ? 16 : 76) : showMap ? (width - 36) / 2 : width - 110;
            float heightLimit = expanded ? (heightBudget - (showMetrics ? 150 : 104)) * .36f :
                (heightBudget - (compact ? 76 : 100)) * .66f;
            int rangeSize = Math.round(Math.max(17, Math.min(small ? 30 : 42, Math.min(heightLimit, readingWidth * .31f))));

            RemoteViews view = layout(R.layout.leap_widget);
            background(view, R.id.widget_root, dark ? R.drawable.leap_widget_bg_dark : R.drawable.leap_widget_bg);
            String feedback = stale ? "" : snapshot.optString("directFeedback");
            String status = stale ? "缓存车况" : feedback.isEmpty() ? snapshot.optString("state") : feedback;
            String compactStatus = stale || !feedback.isEmpty() ? status : sentry ? "哨兵模式" : "";
            text(view, R.id.widget_name, vehicle, ink);
            view.setTextViewTextSize(R.id.widget_name, TypedValue.COMPLEX_UNIT_SP, small ? 11 : showMetrics ? 15 : 13);
            view.setTextViewTextSize(R.id.widget_sentry, TypedValue.COMPLEX_UNIT_SP, small ? 9 : 11);
            view.setTextViewTextSize(R.id.widget_status, TypedValue.COMPLEX_UNIT_SP, small ? 9 : 11);
            int horizontalPadding = small ? widthBudget > 148 ? 10 : 6 : widthBudget > 260 ? 14 : 9;
            int verticalPadding = compact ? 3 : heightBudget < 154 ? 5 : tallReading ? 13 : 9;
            view.setViewPadding(R.id.widget_overview, dp(horizontalPadding), dp(compactMetrics ? 4 : verticalPadding),
                dp(horizontalPadding), dp(verticalPadding));
            visible(view, R.id.widget_header, !compact);
            view.setViewPadding(R.id.widget_header, 0, 0, 0, showMap ? dp(6) : 0);
            view.setInt(R.id.widget_actions_rule, "setBackgroundColor", divider);
            // Avoid shrinking any of the four controls below the launcher minimum.
            int inset = Math.max(0, Math.min(horizontalPadding, (int) ((width - (small ? 96 : 192)) / 2)));
            view.setViewPadding(R.id.widget_actions, dp(inset), dp(2), dp(inset), dp(2));
            text(view, R.id.widget_status, status, muted);
            boolean showStatus = !small || !sentry || !feedback.isEmpty();
            visible(view, R.id.widget_status, showStatus);
            visible(view, R.id.widget_status_dot, showStatus);
            view.setTextColor(R.id.widget_status_dot, "已驻车".equals(status) || "行驶中".equals(status) ? power : muted);
            visible(view, R.id.widget_sentry, sentry);
            view.setTextColor(R.id.widget_sentry, sentryInk);
            String range = snapshot.optString("range", "— km");
            String rangeLabel = snapshot.optString("rangeLabel", "剩余续航");
            text(view, R.id.widget_range, withSmallUnit(range, " km"), ink);
            view.setTextViewTextSize(R.id.widget_range, TypedValue.COMPLEX_UNIT_DIP, rangeSize);
            text(view, R.id.widget_range_label, compact ? vehicle : rangeLabel, muted);
            view.setTextViewTextSize(R.id.widget_range_label, TypedValue.COMPLEX_UNIT_SP, stacked ? 10 : 11);
            view.setContentDescription(R.id.widget_range, rangeLabel + " " + range + (stacked && !compactStatus.isEmpty() ? "，" + compactStatus : ""));
            text(view, R.id.widget_compact_soc, soc, ink);
            view.setContentDescription(R.id.widget_compact_soc, "电量 " + soc);
            visible(view, R.id.widget_compact_soc, stacked);
            // Move the same battery and charging details when the launcher changes the size.
            visible(view, R.id.widget_beside_range, !detailsBelow && !stacked);
            visible(view, R.id.widget_below_range, detailsBelow);
            view.removeAllViews(R.id.widget_beside_range);
            view.removeAllViews(R.id.widget_below_range);
            if (!stacked) {
                RemoteViews telemetry = layout(R.layout.leap_widget_telemetry);
                telemetry.setInt(R.id.widget_telemetry, "setGravity", detailsBelow ? android.view.Gravity.START : android.view.Gravity.END);
                text(telemetry, R.id.widget_soc, soc, ink);
                telemetry.setContentDescription(R.id.widget_soc, "电量 " + soc);
                telemetry.setTextViewTextSize(R.id.widget_soc, TypedValue.COMPLEX_UNIT_SP, small || compactMetrics ? 11 : 13);
                visible(telemetry, R.id.widget_battery, !small || widthBudget >= 151);
                telemetry.setImageViewBitmap(R.id.widget_battery, battery(soc));
                boolean showFuel = expanded && (!showMap || widthBudget >= 270) && !fuel.isEmpty();
                visible(telemetry, R.id.widget_fuel_icon, showFuel);
                visible(telemetry, R.id.widget_fuel, showFuel);
                if (showFuel) {
                    icon(telemetry, R.id.widget_fuel_icon, R.drawable.leap_widget_icon_fuel,
                        context.getColor(dark ? R.color.widget_fuel_dark : R.color.widget_fuel_light));
                    text(telemetry, R.id.widget_fuel, fuel, ink);
                    telemetry.setContentDescription(R.id.widget_fuel, "油量 " + fuel);
                }
                telemetry.addView(R.id.widget_charge_side, chargeRow(small, compact ? compactStatus : "", width));
                view.addView(detailsBelow ? R.id.widget_below_range : R.id.widget_beside_range, telemetry);
            }
            visible(view, R.id.widget_map, showMap && !mapBelow);
            visible(view, R.id.widget_map_below, mapBelow);
            view.removeAllViews(R.id.widget_map);
            view.removeAllViews(R.id.widget_map_below);
            if (showMap) {
                RemoteViews location = layout(R.layout.leap_widget_map);
                boolean demo = snapshot.optBoolean("simulated");
                visible(location, R.id.widget_roads, demo || map != null);
                if (map != null) location.setImageViewBitmap(R.id.widget_roads, map);
                else location.setImageViewResource(R.id.widget_roads, dark ? R.drawable.leap_widget_roads_dark : R.drawable.leap_widget_roads_light);
                visible(location, R.id.widget_map_pin, demo);
                background(location, R.id.widget_place, dark ? R.drawable.leap_widget_action_dark : R.drawable.leap_widget_action);
                text(location, R.id.widget_place_name, demo ? "世纪公园  ›" : map != null ? "高德地图  ›" : "车辆位置  ›", ink);
                visible(location, R.id.widget_place_description, map == null);
                text(location, R.id.widget_place_description, demo ? "演示位置" : "在 App 中查看", muted);
                if (!preview) location.setOnClickPendingIntent(R.id.widget_location, openLocation(context));
                view.addView(mapBelow ? R.id.widget_map_below : R.id.widget_map, location);
            }
            visible(view, R.id.widget_metrics, showMetrics);
            view.removeAllViews(R.id.widget_metrics);
            if (showMetrics) {
                String locked = snapshot.optString("locked");
                view.addView(R.id.widget_metrics, metric("车门", locked.equals("已锁") || locked.equals("未锁") ? locked : "—", compactMetrics));
                view.addView(R.id.widget_metrics, metric("车内温度", withSmallUnit(snapshot.optString("inside", "—℃"), "℃"), compactMetrics));
                String distance = snapshot.optString("odometer");
                if (!distance.isEmpty()) view.addView(R.id.widget_metrics, metric("总里程", withSmallUnit(distance, " km"), compactMetrics));
            }

            if (!preview) view.setOnClickPendingIntent(R.id.widget_root, openApp(context));
            view.removeAllViews(R.id.widget_actions);
            view.addView(R.id.widget_actions, action(small, unlocked ? "上锁" : "解锁", "lock",
                unlocked ? R.drawable.leap_widget_icon_lock : R.drawable.leap_widget_icon_unlock, !stale && snapshot.optBoolean("canLock"), unlocked));
            view.addView(R.id.widget_actions, action(small, "空调", "climate", R.drawable.leap_widget_icon_fan, canControl, snapshot.optBoolean("climateOn")));
            if (!small) {
                view.addView(R.id.widget_actions, action(small, "后备箱", "trunk",
                    trunkOpen ? R.drawable.leap_widget_icon_tailgate_open : R.drawable.leap_widget_icon_tailgate,
                    !stale && snapshot.optBoolean("canTrunk", canControl), trunkOpen));
                view.addView(R.id.widget_actions, action(small, "寻车", "find", R.drawable.leap_widget_icon_find,
                    !stale && snapshot.optBoolean("canFind", canControl), false));
            }
            return view;
        }

        private RemoteViews chargeRow(boolean small, String statusOverride, float width) {
            RemoteViews view = layout(R.layout.leap_widget_charge);
            String status = snapshot.optString("chargeStatus");
            boolean charging = "charging".equals(status);
            boolean highlighted = statusOverride.isEmpty() && (charging || "done".equals(status));
            int foreground = highlighted ? accent : muted;
            icon(view, R.id.widget_icon, charging ? R.drawable.leap_widget_icon_bolt : R.drawable.leap_widget_icon_plug, foreground);
            visible(view, R.id.widget_icon, !small && statusOverride.isEmpty());
            if (width > 0) view.setInt(R.id.widget_label, "setMaxWidth", dp(Math.round(width / 3)));
            String kw = snapshot.optString("power");
            String label = !charging || kw.isEmpty() ? snapshot.optString("charging", "状态未知") : kw;
            text(view, R.id.widget_label, statusOverride.isEmpty() ? label : statusOverride, foreground);
            return view;
        }

        private Bitmap battery(String value) {
            float fraction = 0;
            if (value.endsWith("%")) {
                try { fraction = Math.max(0, Math.min(1, Integer.parseInt(value.substring(0, value.length() - 1)) / 100f)); }
                catch (NumberFormatException ignored) { }
            }
            Bitmap image = Bitmap.createBitmap(80, 44, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(image);
            Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
            paint.setColor(muted);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(4);
            canvas.drawRoundRect(2, 3, 68, 41, 10, 10, paint);
            paint.setStyle(Paint.Style.FILL);
            canvas.drawRoundRect(74, 14, 80, 30, 3, 3, paint);
            paint.setColor(power);
            canvas.drawRoundRect(8, 9, 8 + 54 * fraction, 35, 4, 4, paint);
            return image;
        }

        private RemoteViews metric(String label, CharSequence value, boolean compact) {
            RemoteViews view = layout(R.layout.leap_widget_metric);
            if (compact) view.setTextViewTextSize(R.id.widget_label, TypedValue.COMPLEX_UNIT_SP, 10);
            text(view, R.id.widget_label, label, muted);
            text(view, R.id.widget_detail, value, ink);
            return view;
        }

        private RemoteViews action(boolean small, String label, String key, int image, boolean enabled, boolean selected) {
            RemoteViews view = layout(small ? R.layout.leap_widget_action_small : R.layout.leap_widget_action);
            background(view, R.id.widget_action, selected ?
                (dark ? R.drawable.leap_widget_active_dark : R.drawable.leap_widget_active) : android.R.color.transparent);
            int color = selected ? accent : ink;
            text(view, R.id.widget_label, label, color);
            icon(view, R.id.widget_icon, image, color);
            view.setFloat(R.id.widget_action, "setAlpha", enabled ? 1f : .52f);
            String vehicle = snapshot.optString("vehicle");
            if (enabled && !preview && !vehicle.isEmpty()) {
                JSONObject actions = snapshot.optJSONObject("directActions");
                String direct = actions == null ? "" : actions.optString(key);
                String target = snapshot.optString("directTarget");
                view.setOnClickPendingIntent(R.id.widget_action, direct.isEmpty() || target.isEmpty() ?
                    control(context, key, vehicle) : WidgetDirectReceiver.tap(context, key, direct, target));
            }
            return view;
        }

        private int dp(int value) {
            return Math.round(value * context.getResources().getDisplayMetrics().density);
        }

        private RemoteViews layout(int id) { return new RemoteViews(context.getPackageName(), id); }
    }

    private static void text(RemoteViews view, int id, CharSequence label, int color) {
        view.setTextViewText(id, label);
        view.setTextColor(id, color);
    }

    private static void icon(RemoteViews view, int id, int resource, int color) {
        view.setImageViewResource(id, resource);
        view.setInt(id, "setColorFilter", color);
    }

    private static void visible(RemoteViews view, int id, boolean show) {
        view.setViewVisibility(id, show ? View.VISIBLE : View.GONE);
    }

    private static void background(RemoteViews view, int id, int resource) {
        view.setInt(id, "setBackgroundResource", resource);
    }

    private static CharSequence withSmallUnit(String value, String unit) {
        if (!value.endsWith(unit)) return value;
        SpannableString label = new SpannableString(value);
        label.setSpan(new RelativeSizeSpan(value.endsWith("℃") ? .7f : .5f), value.length() - unit.length(), value.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        return label;
    }

    private static PendingIntent openApp(Context context) {
        Intent intent = new Intent(Intent.ACTION_MAIN, null, context, MainActivity.class);
        intent.addCategory(Intent.CATEGORY_LAUNCHER);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent openLocation(Context context) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("com.leapmore.app://widget/action?action=location"), context, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, 1, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent control(Context context, String action, String vehicle) {
        Intent intent = new Intent(context, WidgetControlActivity.class);
        intent.setData(Uri.parse("leap-widget://control/" + action + "/" + Uri.encode(vehicle)));
        intent.putExtra(WidgetControlActivity.ACTION, action);
        intent.putExtra(WidgetControlActivity.VEHICLE, vehicle);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE,
            android.app.ActivityOptions.makeCustomAnimation(context, 0, 0).toBundle());
    }
}
