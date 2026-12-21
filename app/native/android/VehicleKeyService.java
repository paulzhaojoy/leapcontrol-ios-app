package com.leapmore.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.bluetooth.BluetoothAdapter;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

public final class VehicleKeyService extends Service {
    private static final String CHANNEL = "vehicle-bluetooth-key";
    private static final int NOTIFICATION_ID = 3207;
    private VehicleKeyConnection connection;
    private final BroadcastReceiver radio = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { connection.radioChanged(); }
    };

    static void start(Context context) {
        Intent intent = new Intent(context, VehicleKeyService.class);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
        else context.startService(intent);
    }

    static void stop(Context context) { context.stopService(new Intent(context, VehicleKeyService.class)); }

    @Override public void onCreate() {
        super.onCreate();
        connection = VehicleKeyConnection.shared(this);
        IntentFilter filter = new IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(radio, filter, Context.RECEIVER_EXPORTED);
        else registerReceiver(radio, filter);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            Notification notification = notification();
            if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            else startForeground(NOTIFICATION_ID, notification);
            if (connection.serviceStarted()) return START_STICKY;
        } catch (RuntimeException ignored) {
            // A permission may have been revoked or the OS may have blocked service startup.
        }
        stopSelf(startId);
        return START_NOT_STICKY;
    }

    private Notification notification() {
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "蓝牙钥匙", NotificationManager.IMPORTANCE_LOW));
            builder = new Notification.Builder(this, CHANNEL);
        } else builder = new Notification.Builder(this);
        Intent launch = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return builder.setContentTitle("LeapMore 蓝牙钥匙")
            .setContentText("后台等待已授权车辆的蓝牙连接")
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth).setContentIntent(open).setOngoing(true).build();
    }

    @Override public void onDestroy() {
        unregisterReceiver(radio);
        connection.serviceStopped();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
