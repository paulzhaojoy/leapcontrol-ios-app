package com.leapmore.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import org.json.JSONObject;

@CapacitorPlugin(name = "LeapRecorder", permissions = {
    @Permission(alias = "notifications", strings = {Manifest.permission.POST_NOTIFICATIONS})
})
public class LeapRecorderPlugin extends Plugin {
    @Override
    public void load() {
        LeapRecordingService.attach(this);
    }
    @Override
    protected void handleOnResume() {
        LeapRecordingService.attach(this);
    }

    @Override
    protected void handleOnDestroy() {
        LeapRecordingService.detach(this);
    }

    @PluginMethod
    public void requestRecordingNotifications(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") == PermissionState.PROMPT)
                requestPermissionForAlias("notifications", call, "checkPermissions");
            else
                call.resolve();
        });
    }

    @PluginMethod
    public void reconcile(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                String raw = LeapRecordingService.config(getContext()).getString("binding", null);
                JSONObject expected = call.getObject("binding");
                if (raw != null && expected != null) {
                    expected.put("scope", call.getString("scope"));
                    JSONObject previous = new JSONObject(raw);
                    for (String field :
                        new String[] {"scope", "queue", "account", "device", "vehicle", "vin", "location"}) {
                        if (!java.util.Objects.equals(expected.opt(field), previous.opt(field))) {
                            LeapRecordingService.stop(getContext(), "scope-change");
                            break;
                        }
                    }
                }
                call.resolve();
            } catch (Exception e) {
                call.reject("无法核对记录车辆");
            }
        });
    }
    @PluginMethod
    public void start(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Context ctx = getContext();
            String scope = call.getString("scope", "");
            try {
                JSONObject b = call.getObject("binding");
                if (!RecordingDiagnostics.valid(scope) || b == null
                    || !RecordingDiagnostics.valid(b.optString("queue")))
                    throw new IllegalArgumentException();
                for (String key : new String[] {"account", "device", "vehicle", "vin"})
                    if (b.getString(key).isEmpty())
                        throw new IllegalArgumentException();
                String raw = b.put("scope", scope).toString();
                Intent intent = new Intent(ctx, LeapRecordingService.class).putExtra("binding", raw);
                if (!LeapRecordingService.config(ctx)
                         .edit()
                         .putString("binding", raw)
                         .putString("queue." + scope, b.getString("queue"))
                         .remove("paused." + scope)
                         .commit())
                    throw new IllegalStateException();
                if (Build.VERSION.SDK_INT >= 26)
                    ctx.startForegroundService(intent);
                else
                    ctx.startService(intent);
                call.resolve();
            } catch (Exception e) {
                new RecordingDiagnostics(ctx, scope, 60_000).stop("failed");
                call.reject("无法开启后台车况轮询");
            }
        });
    }
    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            LeapRecordingService.stop(
                getContext(), "scope-change".equals(call.getString("reason")) ? "scope-change" : "user");
            call.resolve();
        });
    }
    void sample(String scope, JSONObject report) {
        notifyListeners("sample", new JSObject().put("scope", scope).put("report", report));
    }
    @PluginMethod
    public void read(PluginCall call) {
        getActivity().runOnUiThread(
            ()
                -> LeapRecordingService.read(call.getString("scope", ""), call.getString("queue", ""),
                    call.getBoolean("refresh", false), call));
    }
    void status(boolean running, String reason, String scope) {
        notifyListeners(
            "status", new JSObject().put("running", running).put("reason", reason).put("scope", scope));
    }
    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        String scope = call.getString("scope", "");
        try (LeapRecordingStore db = new LeapRecordingStore(getContext())) {
            JSObject result = JSObject.fromJSONObject(
                db.stats(LeapRecordingService.config(getContext()).getString("queue." + scope, scope)));
            result.put("running", LeapRecordingService.runningFor(scope));
            result.put("paused", LeapRecordingService.config(getContext()).getString("paused." + scope, ""));
            result.put("sessions", RecordingDiagnostics.report(getContext(), scope));
            call.resolve(result);
        } catch (Exception e) {
            call.reject("无法读取后台记录状态");
        }
    }
    @PluginMethod
    public void stage(PluginCall call) {
        queue(call, "stage");
    }
    @PluginMethod
    public void batch(PluginCall call) {
        queue(call, "batch");
    }
    @PluginMethod
    public void ack(PluginCall call) {
        queue(call, "ack");
    }
    @PluginMethod
    public void clearScope(PluginCall call) {
        queue(call, "clear");
    }
    private void queue(PluginCall call, String op) {
        String scope = call.getString("scope", "");
        if (!RecordingDiagnostics.valid(scope)) {
            call.reject("车辆记录范围无效");
            return;
        }
        try (LeapRecordingStore db = new LeapRecordingStore(getContext())) {
            switch (op) {
                case "stage":
                    db.stage(scope, call.getArray("frames"));
                    break;
                case "batch":
                    call.resolve(JSObject.fromJSONObject(db.batch(scope)));
                    return;
                case "ack":
                    db.ack(scope, call.getData().getLong("cursor"));
                    break;
                case "clear":
                    db.clearScope(scope);
                    break;
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("无法读写后台采样队列");
        }
    }
    @PluginMethod
    public void clear(PluginCall call) {
        try (LeapRecordingStore db = new LeapRecordingStore(getContext())) {
            db.clear(call.getString("vehicle", ""));
            call.resolve();
        } catch (Exception e) {
            call.reject("无法清理旧版定位采样");
        }
    }
}
