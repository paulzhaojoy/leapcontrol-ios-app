package com.leapmore.app;

import android.content.Context;
import java.net.URI;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONObject;

final class VehicleRecorderClient {
    final String account, device, id, vin, queue;
    private final Context context;
    private final String identityKey;
    private boolean useLoginIdentity = true;
    private final boolean allowLocation;
    private long checkedAt, probeAfter, routeUntil, reportAt, launchUntil, shortStopUntil;
    private boolean mayLocate, t03, standardRoute, routeForm, driving, launchHint, charging;
    private String type = "", route = "", checkedToken = "";

    VehicleRecorderClient(Context ctx, JSONObject binding) throws Exception {
        queue = binding.getString("queue");
        context = ctx;
        account = binding.getString("account");
        device = binding.getString("device");
        id = binding.getString("vehicle");
        vin = binding.getString("vin");
        allowLocation = binding.getBoolean("location");
        identityKey = "state-identity:" + RecorderCloud.digest("SHA-256", account + "\n" + vin.trim().toUpperCase(java.util.Locale.ROOT));
    }
    private static boolean allows(JSONObject v, String key, String code) {
        Object raw = v.opt(key);
        if (raw instanceof JSONArray) {
            JSONArray codes = (JSONArray) raw;
            for (int i = 0; i < codes.length(); i++)
                if (code.equals(codes.optString(i).trim()))
                    return true;
        } else if (raw instanceof String)
            for (String item : ((String) raw).split(","))
                if (code.equals(item.trim()))
                    return true;
        return false;
    }
    private void authorize(JSONObject s) throws Exception {
        JSONObject data = RecorderCloud.checked(RecorderCloud.http(
            "GET", RecorderCloud.LIST + "list", RecorderCloud.headers(s, new JSONObject(), "", "", true), null));
        boolean hasVehicleList = false;
        JSONObject selected = null;
        boolean shared = false;
        String selectedId = "";
        for (String group : Arrays.asList("sharedcars", "bindcars", "cars", "list", "vehicleList")) {
            JSONArray list = data.optJSONArray(group);
            if (list == null)
                continue;
            hasVehicleList = true;
            for (int i = 0; i < list.length(); i++) {
                JSONObject v = list.optJSONObject(i);
                if (v == null)
                    continue;
                String carVin = first(v, "vin", "carVin", "carvin"), carId = first(v, "carId", "id", "vin");
                if (!vin.equalsIgnoreCase(carVin))
                    continue;
                if (selected == null) {
                    selected = v;
                    selectedId = carId;
                    shared = group.equals("sharedcars");
                } else if (shared && group.equals("bindcars")) {
                    selected = v;
                    shared = false;
                }
            }
        }
        if (!hasVehicleList)
            throw new RecorderCloud.Failure("service");
        if (selected == null || !id.equals(selectedId))
            throw revoked();
        boolean modules = selected.opt("moduleRights") instanceof JSONArray
            || selected.opt("moduleRights") instanceof String;
        String key = modules                         ? "moduleRights"
            : !selected.isNull("viewPermissionList") ? "viewPermissionList"
            : !selected.isNull("carPermissionList")  ? "carPermissionList"
                                                     : "permissionList";
        if (shared && !allows(selected, key, modules ? "400" : "305"))
            throw revoked();
        mayLocate = allowLocation && (!shared || allows(selected, key, modules ? "300" : "310"));
        type = selected.optString("carType", "").trim().toUpperCase(java.util.Locale.ROOT);
        t03 = "T03".equals(type.isEmpty() ? first(selected, "seriesName", "carTypeCode", "series")
                                                .trim()
                                                .toUpperCase(java.util.Locale.ROOT)
                                          : type);
        checkedAt = System.currentTimeMillis();
        checkedToken = s.getJSONObject("car").getString("accessToken");
    }
    private RecorderCloud.Failure revoked() throws Exception {
        // Cold start can use the cached vehicle list before its first network reply.
        synchronized (LeapVaultPlugin.class) {
            String raw = LeapVaultPlugin.stored(context, "leapmotor-session");
            if (raw != null) {
                JSONObject saved = new JSONObject(raw);
                if (account.equals(saved.getJSONObject("account").optString("userId"))
                    && device.equals(saved.optString("deviceId"))) {
                    JSONArray vehicles = saved.optJSONArray("vehicles");
                    if (vehicles != null) {
                        for (int i = vehicles.length() - 1; i >= 0; i--) {
                            JSONObject item = vehicles.optJSONObject(i);
                            if (item != null && id.equals(item.optString("id"))
                                && vin.equalsIgnoreCase(item.optString("vin")))
                                vehicles.remove(i);
                        }
                        LeapVaultPlugin.replaceSession(context, raw, saved.toString());
                    }
                }
            }
        }
        return new RecorderCloud.Failure("revoked");
    }
    private static String first(JSONObject o, String... keys) {
        for (String k : keys)
            if (!o.isNull(k) && !o.optString(k).isEmpty())
                return o.optString(k);
        return "";
    }
    private JSONObject read(JSONObject s, String base, boolean form) throws Exception {
        JSONObject p = RecorderCloud.json("vin", vin),
                   h = RecorderCloud.headers(s, p, vin, t03 ? "T03" : type, useLoginIdentity);
        if (!form)
            h.put("Content-Type", "application/json");
        return RecorderCloud.http("POST", base + "/app/app-signal-service/signal/info/query", h,
            form ? "vin=" + RecorderCloud.enc(vin) : p.toString());
    }
    private RecordingSample parse(JSONObject reply) throws Exception {
        return RecordingSample.from(reply, vin, t03, mayLocate, System.currentTimeMillis());
    }
    private static boolean canTryRoute(RecorderCloud.Failure failure) {
        return failure.kind.equals("empty") || failure.kind.equals("service")
            && (Integer.valueOf(100).equals(failure.businessCode) || failure.httpStatus == 404);
    }
    private RecordingSample read(JSONObject s, boolean afterCredentialRenewal) throws Exception {
        long now = System.currentTimeMillis();
        if (now - checkedAt >= 60_000
            || !checkedToken.equals(s.getJSONObject("car").getString("accessToken")))
            authorize(s);
        if (routeUntil > now) {
            try { return parse(read(s, route, routeForm)); }
            catch (RecorderCloud.Failure e) {
                if (!canTryRoute(e) && !(t03 && afterCredentialRenewal && e.kind.equals("signature"))) throw e;
                routeUntil = 0;
                probeAfter = 0;
            }
        }
        try {
            RecordingSample result = parse(read(s, RecorderCloud.CAR, true));
            if (t03)
                standardRoute = true;
            return result;
        } catch (RecorderCloud.Failure e) {
            boolean retrySignature = t03 && afterCredentialRenewal && e.kind.equals("signature");
            if (now < probeAfter || !retrySignature && (!canTryRoute(e) || standardRoute && e.httpStatus != 404))
                throw e;
            JSONObject params = RecorderCloud.json("vin", vin);
            JSONObject data = RecorderCloud.checked(
                RecorderCloud.http("GET", RecorderCloud.LIST + "getCarRoute?vin=" + RecorderCloud.enc(vin),
                    RecorderCloud.headers(s, params, vin, t03 ? "T03" : type, true), null));
            if (!data.optString("vin", vin).trim().equalsIgnoreCase(vin))
                throw e;
            URI uri = new URI(data.optString("appRegion", ""));
            if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getRawUserInfo() != null
                || !uri.getHost().matches("(?i).+\\.leapmotor\\.(cn|com)")
                || (uri.getPort() != -1 && uri.getPort() != 443) || uri.getQuery() != null || uri.getFragment() != null
                || !Arrays.asList("", "/").contains(uri.getPath()))
                throw e;
            String base = "https://" + uri.getHost();
            for (boolean form : new boolean[] {false, true}) {
                if (form && (!t03 || base.equals(RecorderCloud.CAR)))
                    break;
                try {
                    RecordingSample result = parse(read(s, base, form));
                    route = base;
                    routeForm = form;
                    routeUntil = now + 3_600_000;
                    return result;
                } catch (RecorderCloud.Failure failure) {
                    if (!canTryRoute(failure))
                        throw failure;
                }
            }
            probeAfter = now + 3_600_000;
            throw e;
        }
    }
    RecordingSample poll() throws Exception {
        boolean selected = !"false".equals(LeapVaultPlugin.stored(context, identityKey));
        if (useLoginIdentity != selected) {
            useLoginIdentity = selected;
            routeUntil = probeAfter = 0;
            standardRoute = false;
        }
        JSONObject s = RecorderCloud.session(context, account, device, "", false, "");
        try {
            return read(s, false);
        } catch (RecorderCloud.Failure e) {
            if (!e.kind.equals("auth") && !e.kind.equals("signature"))
                throw e;
            JSONObject renewed = RecorderCloud.session(
                context, account, device, s.getJSONObject("car").getString("accessToken"), false, "");
            try { return read(renewed, true); }
            catch (RecorderCloud.Failure second) {
                if (!second.kind.equals("auth")) throw second;
                throw new RecorderCloud.Failure("vehicleAuth", second.httpStatus, second.businessCode);
            }
        }
    }
    int delay(RecordingSample sample, long now) {
        if (sample.at > reportAt && now - sample.at <= 90_000) {
            reportAt = sample.at;
            boolean moving = sample.moving();
            double gear = sample.value("1010", "gearStatus");
            boolean launch = !moving
                && (sample.value("1298", "driverDoorLockStatus") == 0 || sample.value("1258", "") == 1
                    || !Double.isNaN(gear) && gear != 0 && gear != 2);
            if (launch && !launchHint)
                launchUntil = now + 600_000;
            if (driving && !moving && (gear == 0 || gear == 2 || sample.value("1319", "speed") == 0))
                shortStopUntil = now + 300_000;
            driving = moving;
            launchHint = launch;
            charging = sample.value("1149", "chargeState") == 1
                || sample.plugged() && sample.value("1177", "batteryVoltage") > 0
                    && Math.abs(sample.value("1178", "batteryCurrent")) > 0;
        }
        return driving && now - reportAt <= 90_000 || launchHint && now < launchUntil
                || !charging && now < shortStopUntil
            ? 6000
            : 60_000;
    }
}
