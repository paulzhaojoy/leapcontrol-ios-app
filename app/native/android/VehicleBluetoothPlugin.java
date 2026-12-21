package com.leapmore.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "VehicleBluetooth")
public final class VehicleBluetoothPlugin extends Plugin {
    private VehicleKeyConnection connection;

    @Override public void load() { connection = VehicleKeyConnection.shared(getContext()); }
    @Override protected void handleOnResume() { connection.resume(this); }
    @Override protected void handleOnPause() { connection.pause(this); }
    @Override protected void handleOnDestroy() { connection.pause(this); }

    @PluginMethod public void enrollKey(PluginCall call) { connection.enrollKey(call); }
    @PluginMethod public void connectKey(PluginCall call) { connection.connectKey(call); }
    @PluginMethod public void getSession(PluginCall call) { connection.getSession(call); }
    @PluginMethod public void getPassiveKey(PluginCall call) { connection.getPassiveKey(call); }
    @PluginMethod public void setKeyZone(PluginCall call) { connection.setKeyZone(call); }
    @PluginMethod public void disableKey(PluginCall call) { connection.disableKey(call); }
    @PluginMethod public void setLock(PluginCall call) { connection.setLock(call); }
    @PluginMethod public void disconnectKey(PluginCall call) { connection.disconnectKey(call); }

    void publish(String event, JSObject data) { notifyListeners(event, data); }
}
