package com.leapmore.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public class LeapRecordingService extends Service {
    static final String CHANNEL = "leapmore-vehicle-recording";
    static final String RESUME_CHANNEL = "leapmore-recording-timeout";
    static final int RESUME_NOTIFICATION = 209;
    private static final String STOP = "com.leapmore.app.STOP_RECORDING";
    private static WeakReference<LeapRecorderPlugin> owner = new WeakReference<>(null);
    private static volatile LeapRecordingService running;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable tick = this::poll;
    private int delay = 60_000;
    private PowerManager.WakeLock wakeLock;
    private String reason = "service-destroyed";
    private volatile String scope = "";
    private RecordingDiagnostics diagnostics;

    private JSONObject latest;
    private final ArrayList<PluginCall> waiting = new ArrayList<>();
    private static final ExecutorService network = Executors.newSingleThreadExecutor();
    private volatile VehicleRecorderClient client;
    private boolean busy;
    private volatile boolean stopped;
    private String binding;
    private int foregroundType;
    private long cooldownUntil;
    private int failures;
    static SharedPreferences config(Context c) {
        return c.getSharedPreferences("vehicle-recorder", MODE_PRIVATE);
    }
    static boolean runningFor(String scope) {
        LeapRecordingService s = running;
        return s != null && !s.stopped && s.scope.equals(scope);
    }
    static boolean isRunning() {
        LeapRecordingService s = running;
        return s != null && !s.stopped;
    }
    static String runningType() {
        LeapRecordingService s = running;
        if (s == null || s.stopped || Build.VERSION.SDK_INT < 29) return null;
        if (s.foregroundType == ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) return "specialUse";
        if (s.foregroundType == ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC) return "dataSync";
        return null;
    }

    private void promote() {
        Notification status = notification();
        if (Build.VERSION.SDK_INT < 29) {
            startForeground(207, status);
            return;
        }
        if (Build.VERSION.SDK_INT >= 35) {
            ModernRecorder.promote(this, status);
        } else {
            startTypedForeground(status, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        }
    }
    // Keep the API 34 exception class out of the service loaded by older Android versions.
    @RequiresApi(35)
    private static final class ModernRecorder {
        static void promote(LeapRecordingService service, Notification status) {
            try {
                service.startTypedForeground(status, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } catch (android.app.InvalidForegroundServiceTypeException unsupported) {
                service.startTypedForeground(status, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            }
        }
    }
    @RequiresApi(29)
    void startTypedForeground(Notification status, int type) {
        startForeground(207, status, type);
        foregroundType = getForegroundServiceType();
    }
    static void attach(LeapRecorderPlugin p) {
        owner = new WeakReference<>(p);
    }
    static void detach(LeapRecorderPlugin plugin) {
        if (owner.get() == plugin) {
            owner.clear();
            if (running != null) running.waiting.clear();
        }
    }
    static void read(String scope, String queue, boolean refresh, PluginCall call) {
        LeapRecordingService service = running;
        if (!runningFor(scope) || !queue.equals(service.client.queue)) {
            call.resolve(new JSObject().put("owned", false));
            return;
        }
        try {
            long now = System.currentTimeMillis();
            if (!refresh || service.latest != null && now - service.latest.getLong("received") < 3000) {
                call.resolve(new JSObject().put("owned", true).put("report", service.latest));
                return;
            }
            if (now < service.cooldownUntil && now < config(service).getLong("probe." + scope, 0)) {
                call.reject("等待限流恢复", "rate");
                return;
            }
            service.waiting.add(call);
            if (!service.busy) {
                service.handler.removeCallbacks(service.tick);
                service.poll();
            }
        } catch (Exception e) {
            call.reject("无法读取原生采样");
        }
    }
    private void settle(String error) { settle(error, null); }
    private void settle(String error, JSObject details) {
        for (PluginCall call : waiting) {
            if (error.isEmpty())
                call.resolve(new JSObject().put("owned", true).put("report", latest));
            else
                call.reject("原生车况查询未成功", error, details);
        }
        waiting.clear();
    }
    static void stop(Context ctx, String reason) {
        SharedPreferences.Editor edit = config(ctx).edit().remove("binding");
        try {
            JSONObject prior = new JSONObject(config(ctx).getString("binding", "{}"));
            if (!reason.equals("scope-change") && prior.has("scope"))
                edit.putString("paused." + prior.getString("scope"), reason);
        } catch (Exception ignored) {
        }
        edit.commit();
        ctx.getSystemService(NotificationManager.class).cancel(RESUME_NOTIFICATION);
        if (running != null)
            running.end(reason);
        else
            ctx.stopService(new Intent(ctx, LeapRecordingService.class));
    }
    private synchronized void end(String why) {
        settle(why);
        reason = why;
        stopped = true;
        handler.removeCallbacks(tick);
        if (diagnostics != null)
            diagnostics.stop(reason);
        stopSelf();
    }

    @Override
    public synchronized int onStartCommand(Intent intent, int flags, int startId) {
        try {
            if (intent != null && STOP.equals(intent.getAction())) {
                stop(this, "notification");
                stopSelf();
                return START_NOT_STICKY;
            }
            String next = config(this).getString("binding", null);
            if (next == null || intent != null && !next.equals(intent.getStringExtra("binding"))) {
                if (running == null)
                    stopSelf(startId);
                return START_NOT_STICKY;
            }
            promote();
            if (next.equals(binding) && !stopped)
                return START_STICKY;
            if (diagnostics != null && !stopped)
                diagnostics.stop("scope-change");
            JSONObject params = new JSONObject(next);
            scope = params.getString("scope");
            if (!RecordingDiagnostics.valid(scope))
                throw new IllegalArgumentException();
            client = new VehicleRecorderClient(this, params);
            settle("scope-change");
            latest = null;
            binding = next;
            stopped = false;
            busy = false;
            failures = 0;
            delay = 60_000;
            cooldownUntil = config(this).getLong("rate." + scope, 0);
            diagnostics = new RecordingDiagnostics(this, scope, delay);
            reason = "service-destroyed";
            running = this;
            getSystemService(NotificationManager.class).cancel(RESUME_NOTIFICATION);
            if (wakeLock == null) {
                PowerManager power = getSystemService(PowerManager.class);
                wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LeapMore:VehicleRecording");
                wakeLock.acquire();
            }
            LeapRecorderPlugin plugin = owner.get();
            if (plugin != null)
                plugin.status(true, "", scope);
            schedule(250);
            return START_STICKY;
        } catch (Exception failure) {
            end("failed");
            return START_NOT_STICKY;
        }
    }
    private void schedule(int wait) {
        handler.removeCallbacks(tick);
        long earliest = config(this).getLong("probe." + scope, 0);
        long now = System.currentTimeMillis();
        handler.postDelayed(
            tick, cooldownUntil > now ? Math.max(wait, Math.min(120_000, earliest - now)) : wait);
    }

    private void poll() {
        if (busy || stopped)
            return;
        diagnostics.tick(delay);
        VehicleRecorderClient target = client;
        busy = true;
        network.execute(() -> {
            RecordingSample sample = null;
            String issue = "";
            JSObject details = null;
            try {
                sample = target.poll();
            } catch (RecorderCloud.Failure e) {
                issue = e.kind;
                details = e.details();
            } catch (Exception e) {
                issue = "network";
            }
            RecordingSample result = sample;
            String error = issue;
            JSObject facts = details;
            handler.post(() -> complete(target, result, error, facts));
        });
    }
    private void complete(VehicleRecorderClient target, RecordingSample sample, String error, JSObject details) {
        if (client != target || stopped || running != this)
            return;
        busy = false;
        if (!binding.equals(config(this).getString("binding", null))) {
            end("scope-change");
            return;
        }
        long now = System.currentTimeMillis();
        if (sample != null) {
            delay = target.delay(sample, now);
            if (now < cooldownUntil)
                delay = 120_000;
            persist(target, sample, scope, binding, delay, now);
            return;
        } else {
            diagnostics.result(error, now);
            settle(error, details);
            if (error.equals("revoked") || error.equals("binding") || error.equals("auth")) {
                stop(this, error);
                return;
            }
            if (error.equals("rate")) {
                cooldownUntil = now + 900_000;
                config(this).edit().putLong("rate." + scope, cooldownUntil).apply();
            }
            delay = now < cooldownUntil ? 120_000 : Math.min(120_000, 6000 << Math.min(++failures, 5));
        }
        if (now < cooldownUntil)
            config(this).edit().putLong("probe." + scope, now + 120_000).apply();
        schedule(delay);
    }
    private void persist(VehicleRecorderClient target, RecordingSample sample, String key, String expected,
        int interval, long received) {
        busy = true;
        network.execute(() -> {
            try {
                String outcome;
                synchronized (this) {
                    if (client != target || stopped
                        || !expected.equals(config(this).getString("binding", null)))
                        return;
                    synchronized (LeapVaultPlugin.class) {
                        String stored = LeapVaultPlugin.stored(this, "leapmotor-session");
                        JSONObject session = stored == null ? null : new JSONObject(stored);
                        if (session == null || !target.device.equals(session.optString("deviceId"))
                            || !target.account.equals(session.getJSONObject("account").optString("userId"))) {
                            handler.post(() -> {
                                if (client == target && !stopped)
                                    stop(this, "scope-change");
                            });
                            return;
                        }
                        try (LeapRecordingStore db = new LeapRecordingStore(this)) {
                            outcome = db.sample(target.queue, sample, interval, received);
                        }
                    }
                }
                JSONObject report = RecorderCloud.json("queue", target.queue, "payload", sample.payload,
                    "t03", sample.t03, "received", received, "delay", interval);
                handler.post(() -> {
                    if (client != target || stopped)
                        return;
                    latest = report;
                    failures = 0;
                    busy = false;
                    diagnostics.result(outcome, received);
                    settle("");
                    LeapRecorderPlugin plugin = owner.get();
                    if (plugin != null)
                        plugin.sample(key, report);
                    if (received < cooldownUntil)
                        config(this).edit().putLong("probe." + key, received + 120_000).apply();
                    schedule(interval);
                });
            } catch (Exception error) {
                handler.post(() -> {
                    if (client != target || stopped)
                        return;
                    diagnostics.result("write-failed", System.currentTimeMillis());
                    settle("storage");
                    handler.postDelayed(() -> {
                        if (client == target && !stopped)
                            persist(target, sample, key, expected, interval, received);
                    }, 5000);
                });
            }
        });
    }
    private Notification notification() {
        PendingIntent open = PendingIntent.getActivity(
            this, 207, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 208,
            new Intent(this, LeapRecordingService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel =
                new NotificationChannel(CHANNEL, "手机行程记录", NotificationManager.IMPORTANCE_LOW);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
            if (Build.VERSION.SDK_INT >= 35)
                getSystemService(NotificationManager.class).createNotificationChannel(
                    new NotificationChannel(RESUME_CHANNEL, "后台记录到时提醒", NotificationManager.IMPORTANCE_DEFAULT));
            builder = new Notification.Builder(this, CHANNEL);
        } else
            builder = new Notification.Builder(this);
        return builder.setSmallIcon(android.R.drawable.ic_popup_sync)
            .setContentTitle("LeapMore 正在后台查询车况")
            .setContentText("使用零跑云车况记录车辆行程")
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(new Notification.Action.Builder(null, "停止后台记录", stop).build())
            .build();
    }

    @Override
    @RequiresApi(35)
    public void onTimeout(int startId, int fgsType) {
        if (stopped || (fgsType & foregroundType) == 0)
            return;
        boolean remind = (fgsType & foregroundType & ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC) != 0
            && binding != null && binding.equals(config(this).getString("binding", null));
        end("timeout");
        if (!remind)
            return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled())
            return;
        PendingIntent open = PendingIntent.getActivity(this, RESUME_NOTIFICATION,
            new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        String title = "打开并继续记录";
        manager.notify(RESUME_NOTIFICATION, new Notification.Builder(this, RESUME_CHANNEL)
            .setSmallIcon(android.R.drawable.ic_popup_sync)
            .setContentTitle(title)
            .setContentText("后台记录已达 6 小时上限。点此打开 LeapMore，继续采集当前车辆的车况。")
            .setContentIntent(open)
            .setAutoCancel(true)
            .addAction(new Notification.Action.Builder(null, title, open).build())
            .build());
    }

    @Override
    public synchronized void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        settle(reason);
        stopped = true;
        if (diagnostics != null)
            diagnostics.stop(reason);
        if (wakeLock != null && wakeLock.isHeld())
            wakeLock.release();
        if (running == this)
            running = null;
        LeapRecorderPlugin plugin = owner.get();
        if (plugin != null)
            plugin.status(false, reason, scope);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
