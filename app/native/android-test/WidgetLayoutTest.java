package com.leapmore.app;

import static org.junit.Assert.*;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.RemoteViews;
import android.widget.TextView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileOutputStream;
import java.util.concurrent.FutureTask;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class WidgetLayoutTest {
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();

    private int dp(int size) {
        return Math.round(context.getResources().getDisplayMetrics().density * size);
    }

    private Rect bounds(View root, int id) {
        View child = root.findViewById(id);
        Rect rect = new Rect();
        child.getDrawingRect(rect);
        ((ViewGroup) root).offsetDescendantRectToMyCoords(child, rect);
        return rect;
    }

    private View render(int size, int width, int height, String theme, boolean canLocate) throws Exception {
        return render(size, width, height, theme, canLocate, false);
    }

    private View render(int size, int width, int height, String theme, boolean canLocate, boolean empty) throws Exception {
        FutureTask<View> task = new FutureTask<>(() -> draw(size, width, height, theme, canLocate, empty));
        InstrumentationRegistry.getInstrumentation().runOnMainSync(task);
        return task.get();
    }

    private View draw(int size, int width, int height, String theme, boolean canLocate, boolean empty) throws Exception {
        JSONObject data = empty ? new JSONObject() : new JSONObject("""
            {"vehicleName":"我的 C10","range":"195 km","rangeLabel":"剩余续航","soc":"42%","state":"已驻车",
             "charging":"未插枪","chargeStatus":"unplugged","locked":"已锁","inside":"24℃",
             "odometer":"12,345 km","simulated":true,"canLock":true,"canControl":true}
            """);
        data.put("colorScheme", theme).put("canLocate", canLocate);
        if ("snapshot".equals(theme)) {
            Bitmap bitmap = Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888);
            bitmap.eraseColor(0xff2875bb);
            java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.JPEG, 85, bytes);
            data.put("simulated", false).put("mapImage", android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP));
        }
        RemoteViews remote = new LeapWidget.Card(context, data, true).render(size, false, width, height);
        View view = remote.apply(context, new FrameLayout(context));
        view.measure(View.MeasureSpec.makeMeasureSpec(dp(width), View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(dp(height), View.MeasureSpec.EXACTLY));
        view.layout(0, 0, dp(width), dp(height));
        if ("true".equals(InstrumentationRegistry.getArguments().getString("widgetSnapshots"))) {
            File png = new File(context.getCacheDir(), "widget-" + theme + (empty ? "-empty-" : "-") + width + "x" + height + ".png");
            try (FileOutputStream stream = new FileOutputStream(png)) {
                Bitmap bitmap = Bitmap.createBitmap(view.getWidth(), view.getHeight(), Bitmap.Config.ARGB_8888);
                view.draw(new Canvas(bitmap));
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream);
            }
        }
        return view;
    }

    @Test
    public void emptyWidgetInvitesSyncWithoutVehicleActions() throws Exception {
        for (String theme : new String[] {"light", "dark"}) {
            View view = render(2, 156, 156, theme, false, true);
            TextView prompt = view.findViewById(R.id.widget_prompt);
            assertEquals("打开应用同步车况", prompt.getText().toString());
            assertEquals(0, prompt.getLayout().getEllipsisCount(0));
            assertNull(view.findViewById(R.id.widget_actions));
            assertNull(view.findViewById(R.id.widget_map));
        }
    }

    @Test
    public void launcherSizesKeepRangeAndControlsVisible() throws Exception {
        for (String theme : new String[] {"light", "dark"}) {
            for (int[] spec : new int[][] {{2, 156, 156}, {4, 322, 156}, {4, 368, 156}, {6, 230, 230}, {6, 300, 240}, {6, 322, 330}, {6, 368, 330}}) {
                View view = render(spec[0], spec[1], spec[2], theme, true);
                assertNull(view.findViewById(R.id.widget_car));
                TextView range = view.findViewById(R.id.widget_range);
                assertEquals("195 km", range.getText().toString());
                assertEquals(0, range.getLayout().getEllipsisCount(0));
                assertTrue(range.getHeight() >= range.getLayout().getHeight());
                assertEquals(spec[0] == 6, view.findViewById(R.id.widget_map).getVisibility() == View.VISIBLE);
                if (spec[0] == 6) {
                    Rect map = bounds(view, R.id.widget_map);
                    Rect reading = bounds(view, R.id.widget_range);
                    Rect battery = bounds(view, R.id.widget_battery);
                    Rect plug = bounds(view, R.id.widget_charge_side);
                    assertTrue("map on the right", map.left >= reading.right);
                    assertTrue("battery below range", battery.top >= reading.bottom);
                    assertTrue("plug below battery", plug.top >= battery.bottom);
                    assertTrue("map visible", map.height() > dp(85));
                }
                ViewGroup controls = view.findViewById(R.id.widget_actions);
                assertEquals(spec[0] == 2 ? 2 : 4, controls.getChildCount());
                for (int i = 0; i < controls.getChildCount(); i++) {
                    View button = controls.getChildAt(i);
                    assertTrue(button.getWidth() >= dp(48) - 1);
                    assertTrue(button.getHeight() >= dp(48) - 1);
                }
            }
        }
    }

    @Test
    public void tallMediumUsesExtraSpaceForMetrics() throws Exception {
        assertEquals(View.VISIBLE, render(4, 368, 254, "light", true).findViewById(R.id.widget_metrics).getVisibility());
        assertEquals(View.GONE, render(4, 368, 156, "light", true).findViewById(R.id.widget_metrics).getVisibility());
    }

    @Test
    public void tallLauncherPlacesMapAcrossFullWidth() throws Exception {
        View view = render(6, 368, 520, "light", true);
        Rect map = bounds(view, R.id.widget_location);
        assertTrue(map.top >= bounds(view, R.id.widget_range).bottom);
        assertTrue(map.width() > dp(320));
        assertTrue(map.height() > dp(160));
    }

    @Test
    public void realMapUsesSnapshotWithoutDemoPin() throws Exception {
        View view = render(6, 330, 280, "snapshot", true);
        android.widget.ImageView roads = view.findViewById(R.id.widget_roads);
        assertEquals(View.VISIBLE, roads.getVisibility());
        assertTrue(roads.getDrawable() instanceof android.graphics.drawable.BitmapDrawable);
        assertEquals(256, ((android.graphics.drawable.BitmapDrawable) roads.getDrawable()).getBitmap().getWidth());
        assertEquals(View.GONE, view.findViewById(R.id.widget_map_pin).getVisibility());
        assertEquals(View.GONE, render(6, 330, 280, "snapshot", false).findViewById(R.id.widget_map).getVisibility());
    }

    @Test
    public void compactOrUnauthorizedCardsOmitMap() throws Exception {
        for (int height : new int[] {205, 320}) {
            View view = render(6, 296, height, "light", height < 250);
            assertEquals(View.GONE, view.findViewById(R.id.widget_map).getVisibility());
        }
    }
}
