package com.leapmore.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.os.SystemClock;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.JSArray;
import com.getcapacitor.PluginCall;
import com.leapmore.app.VehicleKeyProtocol.Zone;
import java.lang.ref.WeakReference;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.Collections;
import java.util.UUID;
import org.json.JSONObject;

@SuppressLint("MissingPermission")
final class VehicleKeyConnection {
    private static final UUID SERVICE = UUID.fromString("0000fffe-0000-1000-8000-00805f9b34fb");
    private static final UUID DATA = UUID.fromString("0000fff2-0000-1000-8000-00805f9b34fb");
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static VehicleKeyConnection shared;
    static synchronized VehicleKeyConnection shared(Context context) {
        if (shared == null) shared = new VehicleKeyConnection(context.getApplicationContext());
        return shared;
    }

    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final SharedPreferences.OnSharedPreferenceChangeListener accountChanges;
    private WeakReference<VehicleBluetoothPlugin> plugin = new WeakReference<>(null);
    private final Runnable reconnect = this::restoreConnection;
    private final Runnable expireShare = this::checkAuthorization;
    private long shareExpiresAt;
    private Link active;
    private Credential configured;
    private boolean foreground;
    private boolean serviceRunning;
    private boolean serviceRequested;
    private int reconnectDelay = 5_000;

    private VehicleKeyConnection(Context context) {
        this.context = context;
        configured = Credential.read(context);
        accountChanges = (preferences, name) -> {
            if (name == null || "leapmotor-session".equals(name)) main.post(this::checkAuthorization);
        };
        context.getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE)
            .registerOnSharedPreferenceChangeListener(accountChanges);
    }

    void resume(VehicleBluetoothPlugin observer) {
        main.post(() -> {
            plugin = new WeakReference<>(observer);
            foreground = true;
            checkAuthorization();
            serviceRequested = false;
            ensureService();
        });
    }

    private void ensureService() {
        if (!foreground || serviceRunning || serviceRequested || configured == null
                || !configured.waitForVehicle() || !permitted()) return;
        // The service also listens for the adapter being switched on later.
        serviceRequested = true;
        try { VehicleKeyService.start(context); }
        catch (RuntimeException ignored) { /* Keep the enrollment and retry on resume. */ }
    }

    void pause(VehicleBluetoothPlugin observer) {
        main.post(() -> {
            if (plugin.get() == observer) suspend();
        });
    }

    boolean serviceStarted() {
        checkAuthorization();
        if (configured == null || !configured.waitForVehicle() || !permitted()) return false;
        serviceRunning = true;
        restoreConnection();
        publish("sessionChanged", new JSObject());
        return true;
    }

    void serviceStopped() {
        serviceRunning = false;
        main.removeCallbacks(reconnect);
        if (active != null && active.background()) active.close("后台蓝牙已停止。");
        publish("sessionChanged", new JSObject());
    }

    void radioChanged() {
        if (!radioReady() && active != null) active.close("手机蓝牙已关闭。");
        if (radioReady()) restoreConnection();
    }

    private void watchExpiry(long until) {
        main.removeCallbacks(expireShare);
        shareExpiresAt = until;
        if (until > 0) main.postDelayed(expireShare, Math.max(0, until - System.currentTimeMillis()));
    }

    private void checkAuthorization() {
        long until = configured == null ? 0 : accessUntil(configured);
        if (until < 0) { clearPassive(); return; }
        if (active != null && active.key != configured) {
            long pending = accessUntil(active.key);
            if (pending < 0) active.close("蓝牙钥匙授权已失效。");
            else until = pending;
        }
        watchExpiry(until);
    }

    private void publish(String event, JSObject data) {
        var observer = plugin.get();
        if (observer != null) observer.publish(event, data);
    }

    // Enrollment only stores a cloud-authorized credential. It never creates a connected session.
    void enrollKey(PluginCall call) {
        main.post(() -> {
            checkAuthorization();
            Credential key = Credential.fromCall(context, call);
            if (!canConfigure(call, key)) return;
            try {
                key.validate();
            } catch (GeneralSecurityException | IllegalArgumentException e) {
                call.reject("蓝牙钥匙证书无效。");
                return;
            }
            try {
                Credential.save(context, key);
            } catch (Exception e) {
                call.reject("无法安全保存蓝牙钥匙。");
                return;
            }
            if (active != null) active.close("蓝牙钥匙已更新。");
            main.removeCallbacks(reconnect);
            configured = key;
            watchExpiry(key.sharedUntil() == null ? 0 : key.sharedUntil());
            reconnectDelay = 5_000;
            serviceRequested = false;
            ensureService();
            call.resolve(key.status().put("running", serviceRunning));
            publish("sessionChanged", new JSObject());
            if (serviceRunning) restoreConnection();
        });
    }

    private boolean canConfigure(PluginCall call, Credential key) {
        if (!foreground || key == null || accessUntil(key) < 0 || !call.getString("sessionId", "").matches("[a-f0-9-]{36}")) {
            call.reject("当前账号没有匹配的蓝牙钥匙授权。");
        } else if (configured != null && !configured.matches(call)) {
            call.reject("请先关闭另一辆车在本机启用的蓝牙钥匙。");
        } else if (active != null && active.connecting != null) {
            call.reject("蓝牙钥匙设置正在进行。");
        } else return true;
        return false;
    }

    public void connectKey(PluginCall call) {
        main.post(() -> {
            if (!foreground || !permitted()) {
                call.reject("请开启蓝牙权限并保持应用在前台完成设置。");
                return;
            }
            checkAuthorization();
            String session = call.getString("sessionId", "");
            boolean update = Boolean.TRUE.equals(call.getBoolean("usePairedKey", false));
            Credential key = update && configured != null && configured.matches(call)
                ? configured.withMode(call) : null;
            if (!canConfigure(call, key)) return;
            try {
                BluetoothAdapter radio = adapter();
                BluetoothLeScanner scanner = radio == null || !radio.isEnabled() ? null : radio.getBluetoothLeScanner();
                if (scanner == null) { call.reject("请先开启手机蓝牙。"); return; }
                if (active != null) active.close("蓝牙连接已切换。");
                main.removeCallbacks(reconnect);
                active = new Link(call, scanner, key, session);
                active.scan();
            } catch (GeneralSecurityException | RuntimeException error) {
                if (active != null) active.close("蓝牙钥匙认证初始化失败。");
                else { call.reject("蓝牙钥匙认证初始化失败。"); retry(); }
            }
        });
    }

    void getPassiveKey(PluginCall call) {
        main.post(() -> {
            checkAuthorization();
            ensureService();
            var key = configured;
            call.resolve(key != null && key.matches(call) ? key.status().put("running", serviceRunning)
                : new JSObject().put("enabled", false));
        });
    }

    void setKeyZone(PluginCall call) {
        main.post(() -> {
            checkAuthorization();
            Zone zone = Zone.parse(call.getString("zone", ""));
            if (zone == null) {
                call.reject("无效的感应区档位。");
                return;
            }
            if (configured == null || !configured.matches(call)) {
                call.resolve(new JSObject().put("enabled", false));
                return;
            }
            if (configured.zone() != zone) {
                var updated = configured.withZone(zone);
                try { Credential.save(context, updated); }
                catch (Exception e) { call.reject("无法保存感应区设置。"); return; }
                configured = updated;
            }
            call.resolve(configured.status().put("running", serviceRunning));
        });
    }

    void disableKey(PluginCall call) {
        main.post(() -> {
            if (configured != null && configured.matches(call) && !clearPassive()) {
                call.reject("无法从本机安全存储中移除蓝牙钥匙。");
                return;
            }
            call.resolve(new JSObject().put("enabled", false));
        });
    }

    private boolean clearPassive() {
        watchExpiry(0);
        main.removeCallbacks(reconnect);
        serviceRequested = false;
        configured = null;
        boolean removed = Credential.remove(context);
        if (active != null) active.close("本机蓝牙钥匙已停用。");
        VehicleKeyService.stop(context);
        publish("sessionChanged", new JSObject());
        return removed;
    }

    private BluetoothAdapter adapter() {
        BluetoothManager manager = context.getSystemService(BluetoothManager.class);
        return manager == null ? null : manager.getAdapter();
    }

    private boolean radioReady() {
        try {
            if (Build.VERSION.SDK_INT >= 31 && !allowed(Manifest.permission.BLUETOOTH_CONNECT)) return false;
            BluetoothAdapter radio = adapter();
            return radio != null && radio.isEnabled();
        } catch (RuntimeException e) { return false; }
    }

    private void restoreConnection() {
        main.removeCallbacks(reconnect);
        if (!serviceRunning || active != null || configured == null || !configured.waitForVehicle()) return;
        checkAuthorization();
        if (configured == null || !permitted() || !radioReady()) return;
        try {
            if (configured.pending()) {
                // Discover only the cloud-provided address, and learn its advertised version once.
                BluetoothLeScanner scanner = adapter().getBluetoothLeScanner();
                if (scanner == null) { retry(); return; }
                active = new Link(null, scanner, configured, UUID.randomUUID().toString());
                active.scan();
                return;
            }
            BluetoothDevice device = adapter().getRemoteDevice(configured.address());
            active = new Link(null, null, configured, UUID.randomUUID().toString());
            active.openGatt(device, true);
        } catch (GeneralSecurityException | RuntimeException e) {
            if (active != null) active.close("正在重连车辆蓝牙。");
            else retry();
        }
    }

    private void retry() {
        main.removeCallbacks(reconnect);
        if (serviceRunning && configured != null && configured.waitForVehicle()) {
            main.postDelayed(reconnect, reconnectDelay);
            reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
        }
    }

    public void getSession(PluginCall call) {
        main.post(() -> {
            Link link = find(call, false);
            call.resolve(link != null ? link.status() : new JSObject());
        });
    }

    public void setLock(PluginCall call) {
        main.post(() -> {
            Link link = find(call, true);
            Boolean lock = call.getBoolean("locked");
            if (link == null || lock == null) {
                call.reject("蓝牙钥匙会话已失效。");
                return;
            }
            link.command(call, lock);
        });
    }

    public void disconnectKey(PluginCall call) {
        main.post(() -> {
            if (active != null && !active.background() && active.session.equals(call.getString("sessionId", ""))) active.close("蓝牙连接已关闭。");
            call.resolve();
        });
    }



    private void suspend() {
        foreground = false;
        if (active != null && !active.background()) active.close("蓝牙连接已关闭。");
    }

    private boolean permitted() {
        if (Build.VERSION.SDK_INT >= 31) return allowed(Manifest.permission.BLUETOOTH_SCAN) && allowed(Manifest.permission.BLUETOOTH_CONNECT);
        return allowed(Manifest.permission.ACCESS_FINE_LOCATION);
    }

    private boolean allowed(String permission) {
        return context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    // Bind enrollment to the same role and deadline even when a VIN is shared again.
    private long accessUntil(Credential key) {
        long until = currentGrant(context, key.account(), key.device(), key.vin(), key.sharedUntil() != null);
        return key.sharedUntil() == null || key.sharedUntil() == until ? until : -1;
    }

    private static long currentGrant(Context context, String account, String device, String vin, boolean shared) {
        try {
            var session = new JSONObject(LeapVaultPlugin.stored(context, "leapmotor-session"));
            return grantUntil(session, account, device, vin, shared, System.currentTimeMillis());
        } catch (Exception ignored) { return -1; }
    }

    // Zero means no deadline; -1 denies access.
    static long grantUntil(JSONObject session, String account, String device, String vin, boolean shared, long now) {
        try {
            if (!device.equals(session.optString("deviceId")) ||
                !account.equals(session.getJSONObject("account").optString("userId"))) return -1;
            var vehicles = session.getJSONArray("vehicles");
            for (int index = 0; index < vehicles.length(); index++) {
                JSONObject vehicle = vehicles.getJSONObject(index);
                if (!vin.equals(vehicle.optString("vin"))) continue;
                if (!shared) return vehicle.optBoolean("boundOwner") && !vehicle.optBoolean("shared") ? 0 : -1;
                if (!Boolean.TRUE.equals(vehicle.opt("shared")) || !Boolean.FALSE.equals(vehicle.opt("boundOwner"))
                    || !(vehicle.opt("shareExpiresAt") instanceof Number expiry)) return -1;
                long until = expiry.longValue();
                if (until != expiry.doubleValue() || (until != 0 && until <= now)) return -1;
                var rights = vehicle.getJSONArray("commandRights");
                for (int i = 0; i < rights.length(); i++) if ("110".equals(rights.opt(i))) return until;
                return -1;
            }
        } catch (Exception ignored) { /* A missing or replaced account cannot use this key. */ }
        return -1;
    }

    private Link find(PluginCall call, boolean requireSessionId) {
        checkAuthorization();
        var link = active;
        if (link == null || !foreground || !link.ready || !link.vin.equals(call.getString("vin"))
                || !link.account.equals(call.getString("accountId"))) return null;
        return !requireSessionId || link.session.equals(call.getString("sessionId")) ? link : null;
    }

    private final class Link extends BluetoothGattCallback {
        final String vin, account, device, session;
        private final BluetoothLeScanner scanner;
        private Credential key;
        private final boolean restoring;
        private boolean configurationSent, configurationConfirmed;
        private final VehicleKeyProtocol protocol;
        private final VehicleKeyProtocol.Decoder decoder = new VehicleKeyProtocol.Decoder();
        private PluginCall connecting;
        private PluginCall sending;
        private final ScanCallback scans = new ScanCallback() {
            @Override public void onScanResult(int type, ScanResult result) { main.post(() -> discovered(result)); }
            @Override public void onScanFailed(int code) { main.post(() -> {
                if (active == Link.this && scanning) close("蓝牙扫描失败，请稍后重试。");
            }); }
        };
        private BluetoothGatt gatt;
        private BluetoothGattCharacteristic characteristic;
        private Runnable timeout;
        private byte[] outgoing;
        private int written, chunkSize = 20;
        private boolean scanning, discovering, authStarted, authenticated, ready, confirmed, authRetried;
        private boolean target;
        private Boolean locked;
        private long lastCommand = -1500;

        Link(PluginCall call, BluetoothLeScanner scanner, Credential key, String session)
                throws GeneralSecurityException {
            this.connecting = call;
            this.scanner = scanner;
            this.key = key;
            this.vin = key.vin();
            this.account = key.account();
            this.device = key.device();
            this.session = session;
            restoring = call == null;
            protocol = new VehicleKeyProtocol(vin, key.publicKey(), key.card(), key.keyType());
        }

        boolean background() { return restoring || (ready && key.automatic()); }

        void scan() {
            scanning = true;
            var filter = new ScanFilter.Builder().setDeviceAddress(key.address()).setServiceUuid(new ParcelUuid(SERVICE)).build();
            scanner.startScan(Collections.singletonList(filter),
                new ScanSettings.Builder().setScanMode(restoring ? ScanSettings.SCAN_MODE_LOW_POWER : ScanSettings.SCAN_MODE_LOW_LATENCY).build(), scans);
            if (!restoring) after(20_000, () -> close("未发现本车的蓝牙信号，请靠近车辆后重试。"));
        }

        private void discovered(ScanResult result) {
            if (active != this || !scanning || (Build.VERSION.SDK_INT >= 26 && !result.isConnectable()) || !permitted()
                || !key.address().equals(result.getDevice().getAddress())) return;
            checkAuthorization();
            if (active != this) return;
            var record = result.getScanRecord();
            if (record != null && record.getServiceUuids() != null) {
                for (ParcelUuid uuid : record.getServiceUuids()) {
                    String value = uuid.toString();
                    if (value.matches("000001[0-9a-f]{2}-0000-1000-8000-00805f9b34fb")) {
                        if (!key.minorFromCloud()) key = key.withMinor(Integer.parseInt(value.substring(6, 8), 16));
                        break;
                    }
                }
            }
            stopScan();
            openGatt(result.getDevice(), false);
        }

        void openGatt(BluetoothDevice peripheral, boolean autoConnect) {
            try {
                gatt = peripheral.connectGatt(context, autoConnect, this, BluetoothDevice.TRANSPORT_LE);
                if (gatt == null) throw new IllegalStateException();
                if (!autoConnect) after(15_000, () -> close("蓝牙连接超时，请靠近车辆后重试。"));
            } catch (RuntimeException e) { close("无法连接车辆蓝牙。"); }
        }

        private void stopScan() {
            if (!scanning) return;
            scanning = false;
            try { scanner.stopScan(scans); }
            catch (RuntimeException ignored) { /* Permission may have changed while scanning. */ }
        }

        @Override public void onConnectionStateChange(BluetoothGatt source, int status, int state) {
            onGatt(source, () -> {
                if (status != BluetoothGatt.GATT_SUCCESS || state == BluetoothProfile.STATE_DISCONNECTED) {
                    close("车辆蓝牙已断开。");
                } else if (state == BluetoothProfile.STATE_CONNECTED && !discovering) {
                    if (gatt.requestMtu(200)) after(2500, this::discoverServices);
                    else discoverServices();
                }
            });
        }

        @Override public void onMtuChanged(BluetoothGatt source, int mtu, int status) {
            onGatt(source, () -> {
                if (status == BluetoothGatt.GATT_SUCCESS && mtu >= 23) chunkSize = Math.min(mtu - 3, 160);
                discoverServices();
            });
        }

        private void discoverServices() {
            if (discovering) return;
            discovering = true;
            if (!gatt.discoverServices()) { close("无法读取车端蓝牙服务。"); return; }
            after(10_000, () -> close("读取车端蓝牙服务超时。"));
        }

        @Override public void onServicesDiscovered(BluetoothGatt source, int status) {
            onGatt(source, () -> {
                var service = status == BluetoothGatt.GATT_SUCCESS ? gatt.getService(SERVICE) : null;
                characteristic = service == null ? null : service.getCharacteristic(DATA);
                var descriptor = characteristic == null ? null : characteristic.getDescriptor(CCCD);
                if (descriptor == null || !gatt.setCharacteristicNotification(characteristic, true)) {
                    close("车辆未提供可用的蓝牙钥匙通知。");
                    return;
                }
                int properties = characteristic.getProperties();
                byte[] enabled = (properties & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0
                    ? BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE : BluetoothGattDescriptor.ENABLE_INDICATION_VALUE;
                boolean accepted;
                if (Build.VERSION.SDK_INT >= 33) accepted = gatt.writeDescriptor(descriptor, enabled) == BluetoothStatusCodes.SUCCESS;
                else accepted = descriptor.setValue(enabled) && gatt.writeDescriptor(descriptor);
                if (!accepted) close("无法订阅车端蓝牙回执。");
                else after(8000, () -> close("订阅车端蓝牙回执超时。"));
            });
        }

        @Override public void onDescriptorWrite(BluetoothGatt source, BluetoothGattDescriptor descriptor, int status) {
            onGatt(source, () -> {
                if (!CCCD.equals(descriptor.getUuid()) || authStarted) return;
                if (status != BluetoothGatt.GATT_SUCCESS) { close("无法订阅车端蓝牙回执。"); return; }
                checkAuthorization();
                if (active != this) return;
                sendAuthentication();
            });
        }

        private void sendAuthentication() {
            try {
                byte[] packet = protocol.authenticate(key.template(), key.proof(), account, device, key.modernCar(),
                    restoring && key.autoUnlock(), restoring && key.autoLock(), configured.zone(), key.minor(), key.calibration(),
                    System.currentTimeMillis() / 1000);
                authStarted = true;
                after(12_000, () -> close("车端未确认蓝牙钥匙认证。"));
                write(packet);
            } catch (GeneralSecurityException | IllegalArgumentException e) { close("蓝牙钥匙证书无效。"); }
        }

        @Override public void onCharacteristicChanged(BluetoothGatt source, BluetoothGattCharacteristic value) {
            byte[] bytes = value.getValue();
            if (bytes != null) onCharacteristicChanged(source, value, bytes);
        }

        @Override public void onCharacteristicChanged(BluetoothGatt source, BluetoothGattCharacteristic value, byte[] bytes) {
            if (!DATA.equals(value.getUuid())) return;
            byte[] snapshot = bytes.clone();
            onGatt(source, () -> {
                if (!authStarted) return;
                try { decoder.append(snapshot, this::receive); }
                catch (GeneralSecurityException | IllegalArgumentException e) { close("车端蓝牙回执无法验证。"); }
            });
        }

        private void receive(VehicleKeyProtocol.Frame frame) throws GeneralSecurityException {
            if (active != this) return;
            if (frame.event() == -1) {
                String reply = protocol.response(frame.payload());
                // 官方按首字段分派：0=认证应答（实车为「0;2;2.0.0」，锁状态后可带协议版本），1=重连凭证。
                String[] fields = reply.split(";", -1);
                if (!authenticated && fields.length >= 2 && fields[0].equals("0") && !fields[1].isEmpty()) {
                    authenticated = true;
                    finish();
                } else if (configurationSent && !ready && VehicleKeyProtocol.acceptsConfiguration(reply)) {
                    configurationConfirmed = true;
                    finish();
                } else if (configurationSent && !ready && VehicleKeyProtocol.isConfigurationReply(reply)) {
                    rejectKey();
                }
            } else if (frame.event() == 1 && frame.payload().length != 0 && (!ready || sending != null)) {
                byte[] payload = frame.payload();
                Integer code = payload.length > 0 ? payload[payload.length - 1] & 255 : null;
                String detail = rejectionDetail(code, frame.raw());
                if (!ready) {
                    // code9=参数解析错误，多数是协议版本判定不符（1.8 发 2 字段 / 1.9 发 4 字段）。
                    // 首次默认 1.9；被拒后双向翻转到 1.8 重发一次，覆盖「车机实为 1.8」的情况。
                    if (code != null && code == 9 && !authRetried) {
                        authRetried = true;
                        int next = key.minor() >= 9 ? 8 : 9;
                        key = key.withMinor(next);
                        try { Credential.save(context, key); configured = key; } catch (Exception ignored) { }
                        sendAuthentication();
                        return;
                    }
                    rejectKey(detail);
                } else {
                    PluginCall rejected = sending;
                    sending = null;
                    rejected.reject("车辆拒绝了蓝牙指令" + detail + "。");
                    close("车辆拒绝了蓝牙指令" + detail + "。");
                }
            } else if (ready && frame.event() == 2 && frame.payload().length >= 3) {
                int action = frame.payload()[2];
                if (action != 1 && action != 2) return;
                locked = action == 2;
                if (sending != null && frame.confirms(target)) {
                    confirmed = true;
                    finish();
                } else publish("lockStateChanged", readback());
            }
        }

        private void rejectKey() { rejectKey(""); }

        private void rejectKey(String detail) {
            close(configurationSent ? "车辆拒绝了自动解闭锁设置。" : "车辆拒绝了蓝牙钥匙认证" + detail + "。");
            if (configured != null) clearPassive();
        }

        private static final String[] RESULT_DESCRIPTIONS = {
            "认证通过", "时间戳校验不通过", "验签不通过", "Token已失效", "Token验证不通过",
            "超时5秒未收到App数据", "命令码无效", "Token生成失败", "数据包格式异常",
            "参数解析错误", "参数无效", "数据解密失败", "ECDH密钥协商失败", "AES密钥生成失败",
            "数据包类型解析错误", "明文长度异常", "协议版本号低于1.7", "加密芯片无应答", "加密芯片应答错误",
        };

        private static String rejectionDetail(Integer code, byte[] raw) {
            StringBuilder hex = new StringBuilder();
            if (raw != null) for (byte b : raw) hex.append(String.format("%02X", b & 255));
            String bytes = "原始回执=" + hex;
            if (code == null) return "（无错误码，" + bytes + "）";
            String text = code < RESULT_DESCRIPTIONS.length ? RESULT_DESCRIPTIONS[code] : "未知错误码";
            return "（resultCode=" + code + "：" + text + "，" + bytes + "）";
        }

        void command(PluginCall call, boolean lock) {
            long now = SystemClock.elapsedRealtime();
            if (sending != null || now - lastCommand < 1500) {
                call.reject("上一条蓝牙指令尚未结束，请稍后重试。");
                return;
            }
            try {
                byte[] frame = protocol.command(lock, System.currentTimeMillis() / 1000);
                sending = call;
                target = lock;
                confirmed = false;
                lastCommand = now;
                after(6000, () -> close("车辆未确认蓝牙操作。"));
                write(frame);
            } catch (GeneralSecurityException | RuntimeException e) {
                if (sending == null) call.reject("蓝牙指令准备失败。");
                else close("车辆未确认蓝牙操作。");
            }
        }

        private void write(byte[] frame) {
            outgoing = frame;
            written = 0;
            writeChunk();
        }

        private void writeChunk() {
            int end = Math.min(written + chunkSize, outgoing.length);
            byte[] chunk = Arrays.copyOfRange(outgoing, written, end);
            int type = (characteristic.getProperties() & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0
                ? BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT : BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE;
            boolean accepted;
            if (Build.VERSION.SDK_INT >= 33) accepted = gatt.writeCharacteristic(characteristic, chunk, type) == BluetoothStatusCodes.SUCCESS;
            else {
                characteristic.setWriteType(type);
                accepted = characteristic.setValue(chunk) && gatt.writeCharacteristic(characteristic);
            }
            if (!accepted) { close("蓝牙写入失败。"); return; }
            written = end;
        }

        @Override public void onCharacteristicWrite(BluetoothGatt source, BluetoothGattCharacteristic value, int status) {
            onGatt(source, () -> {
                if (!DATA.equals(value.getUuid()) || outgoing == null) return;
                if (status != BluetoothGatt.GATT_SUCCESS) close("蓝牙写入失败。");
                else if (written < outgoing.length) writeChunk();
                else {
                    Arrays.fill(outgoing, (byte) 0);
                    outgoing = null;
                    try { finish(); }
                    catch (GeneralSecurityException e) { close("无法加密自动解闭锁设置。"); }
                }
            });
        }

        private void finish() throws GeneralSecurityException {
            if (outgoing != null) return;
            if (!ready && authenticated) {
                checkAuthorization();
                if (active != this) return;
                if (!configurationSent) {
                    configurationSent = true;
                    key = key.withZone(configured.zone());
                    byte[] frame = protocol.configuration(key.autoUnlock(), key.autoLock(), key.modernCar(), key.minor(), key.zone(),
                        System.currentTimeMillis() / 1000);
                    after(8000, () -> close("车辆未确认自动解闭锁设置，请靠近车辆重试。"));
                    write(frame);
                    return;
                }
                if (!configurationConfirmed) return;
                cancelTimeout();
                if (!restoring || key.pending() || key.zone() != configured.appliedZone()) {
                    try {
                        key = key.confirmed(configured.zone());
                        Credential.save(context, key);
                        configured = key;
                        if (key.automatic()) ensureService();
                        else if (!restoring || serviceRunning) VehicleKeyService.stop(context);
                    } catch (Exception e) { close("无法安全保存蓝牙钥匙。"); return; }
                }
                ready = true;
                reconnectDelay = 5_000;
                if (connecting != null) {
                    connecting.resolve(status());
                    connecting = null;
                }
                publish("sessionChanged", new JSObject());
            } else if (sending != null && confirmed) {
                cancelTimeout();
                sending.resolve(readback());
                sending = null;
            }
        }

        JSObject status() {
            return readback().put("connected", true).put("authenticated", true)
                .put("features", new JSArray(Collections.singletonList("key"))).put("passiveKey", key.status());
        }

        JSObject readback() {
            return new JSObject().put("sessionId", session).put("vin", vin).put("accountId", account)
                .put("locked", locked == null ? JSONObject.NULL : locked);
        }

        private void onGatt(BluetoothGatt source, Runnable action) {
            main.post(() -> {
                if (active != this || source != gatt) return;
                // Handler deadlines pause in deep sleep. Recheck the wall clock on wake.
                if (shareExpiresAt > 0 && System.currentTimeMillis() >= shareExpiresAt) {
                    checkAuthorization();
                    if (active != this) return;
                }
                try { action.run(); }
                catch (RuntimeException e) { close("车辆蓝牙连接失败。"); }
            });
        }

        private void cancelTimeout() {
            if (timeout != null) main.removeCallbacks(timeout);
            timeout = null;
        }

        private void after(long delay, Runnable action) {
            cancelTimeout();
            timeout = () -> { if (active == this) action.run(); };
            main.postDelayed(timeout, delay);
        }

        void close(String detail) {
            if (active != this) return;
            active = null;
            if (configured == null) watchExpiry(0);
            cancelTimeout();
            stopScan();
            if (gatt != null) try { gatt.close(); } catch (RuntimeException ignored) {}
            protocol.close();
            if (outgoing != null) Arrays.fill(outgoing, (byte) 0);
            if (connecting != null) connecting.reject(detail);
            if (sending != null) sending.reject("蓝牙指令结果未确认，请先核对车辆锁状态。");
            connecting = null;
            sending = null;
            if (!restoring && configurationSent && !ready && configured != null && !configured.pending()) clearPassive();
            else retry();
            publish("sessionChanged", new JSObject());
        }
    }

    record Credential(String vin, String account, String device, String address, String publicKey,
                              String card, String template, String proof, boolean modernCar, int minor,
                              boolean autoUnlock, boolean autoLock, Long sharedUntil, boolean pending, int keyType,
                              Zone zone, Zone appliedZone, String calibration, boolean minorFromCloud) {
        static final String STORE = "native-bluetooth-key";

        static Credential fromCall(Context context, PluginCall call) {
            String vin = call.getString("vin", "");
            String account = call.getString("accountId", "");
            String device = call.getString("deviceId", "");
            String address = call.getString("address", "");
            Integer type = call.getInt("keyType");
            Zone zone = Zone.parse(call.getString("zone", "default"));
            if (!vin.matches("[A-HJ-NPR-Z0-9]{17}") || !account.matches("[a-zA-Z0-9_-]{1,80}")
                || !device.matches("[a-zA-Z0-9_-]{1,128}") || !BluetoothAdapter.checkBluetoothAddress(address)
                || type == null || !VehicleKeyProtocol.supports(type) || zone == null) return null;
            boolean modern = Boolean.TRUE.equals(call.getBoolean("modernCar", false));
            Long sharedUntil = Boolean.TRUE.equals(call.getBoolean("sharedKey", false))
                ? currentGrant(context, account, device, vin, true) : null;
            if (sharedUntil != null && sharedUntil < 0) return null;
            // 云端下发的真实协议版本/标定优先；缺失时沿用 1.9 兜底，认证写死标定兜底。
            Integer cloudMinor = call.getInt("protocolMinor");
            int minor = cloudMinor != null && cloudMinor >= 0 && cloudMinor <= 255 ? cloudMinor : 9;
            String calibration = call.getString("calibrationText", "");
            if (calibration.isEmpty()) calibration = null;
            return new Credential(vin, account, device, address, call.getString("ecdhPublicKey", ""),
                call.getString("passwordCard", ""), call.getString("plainText", ""), call.getString("signResult", ""),
                modern, minor, Boolean.TRUE.equals(call.getBoolean("autoUnlock", false)),
                Boolean.TRUE.equals(call.getBoolean("autoLock", false)), sharedUntil, true, type, zone, Zone.DEFAULT,
                calibration, cloudMinor != null);
        }

        void validate() throws GeneralSecurityException {
            if (template.length() > 4096 || template.split(";", -1).length < 6 || proof.length() > 4096
                    || Base64.decode(proof, Base64.DEFAULT).length == 0) {
                throw new GeneralSecurityException("Invalid certificate");
            }
            // Validate the same material used by a live session, without transmitting anything.
            try (var ignored = new VehicleKeyProtocol(vin, publicKey, card, keyType)) { }
        }

        boolean matches(PluginCall call) {
            return account.equals(call.getString("accountId")) && vin.equals(call.getString("vin"));
        }
        boolean automatic() { return autoUnlock || autoLock; }
        boolean waitForVehicle() { return pending || automatic(); }
        Credential withMode(PluginCall call) {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar, minor,
                Boolean.TRUE.equals(call.getBoolean("autoUnlock", false)), Boolean.TRUE.equals(call.getBoolean("autoLock", false)),
                sharedUntil, pending, keyType, zone, appliedZone, calibration, minorFromCloud);
        }
        Credential withMinor(int value) {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar,
                value, autoUnlock, autoLock, sharedUntil, pending, keyType, zone, appliedZone, calibration, false);
        }
        Credential withZone(Zone value) {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar,
                minor, autoUnlock, autoLock, sharedUntil, pending, keyType, value, appliedZone, calibration, minorFromCloud);
        }
        Credential confirmed(Zone desiredZone) {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar,
                minor, autoUnlock, autoLock, sharedUntil, false, keyType, desiredZone, zone, calibration, minorFromCloud);
        }
        JSObject status() {
            return new JSObject().put("vin", vin).put("accountId", account).put("enabled", true).put("pending", pending)
                .put("autoUnlock", autoUnlock).put("autoLock", autoLock)
                .put("zone", zone.value).put("zonePending", zone != appliedZone);
        }

        static Credential read(Context context) {
            try {
                return decode(new JSONObject(LeapVaultPlugin.stored(context, STORE)));
            } catch (Exception ignored) { return null; }
        }
        static Credential decode(JSONObject json) throws org.json.JSONException {
            int type = json.has("keyType") ? json.getInt("keyType") : VehicleKeyProtocol.ECC;
            if (!VehicleKeyProtocol.supports(type)) throw new org.json.JSONException("Unsupported Bluetooth key type");
            Zone zone = Zone.parse(json.optString("zone", "default"));
            Zone applied = Zone.parse(json.optString("appliedZone", "default"));
            if (zone == null || applied == null) throw new org.json.JSONException("Unsupported sensing zone");
            String calibration = json.optString("calibration", "");
            if (calibration.isEmpty()) calibration = null;
            return new Credential(json.getString("vin"), json.getString("account"), json.getString("device"),
                json.getString("address"), json.getString("publicKey"), json.getString("card"), json.getString("template"),
                json.getString("proof"), json.getBoolean("modernCar"), json.getInt("minor"), json.getBoolean("autoUnlock"),
                json.getBoolean("autoLock"), json.has("sharedUntil") ? json.getLong("sharedUntil") : null,
                json.optBoolean("pending", false), type, zone, applied, calibration, json.optBoolean("minorFromCloud", false));
        }
        JSONObject encode() throws org.json.JSONException {
            var out = new JSONObject().put("vin", vin).put("account", account).put("device", device)
                .put("address", address).put("publicKey", publicKey).put("card", card).put("template", template)
                .put("proof", proof).put("modernCar", modernCar).put("minor", minor).put("pending", pending).put("keyType", keyType)
                .put("autoUnlock", autoUnlock).put("autoLock", autoLock).put("sharedUntil", sharedUntil)
                .put("zone", zone.value).put("appliedZone", appliedZone.value).put("minorFromCloud", minorFromCloud);
            if (calibration != null && !calibration.isEmpty()) out.put("calibration", calibration);
            return out;
        }
        static void save(Context context, Credential key) throws Exception {
            LeapVaultPlugin.store(context, STORE, key.encode().toString());
        }
        static boolean remove(Context context) {
            return context.getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE).edit().remove(STORE).commit();
        }
    }
}
