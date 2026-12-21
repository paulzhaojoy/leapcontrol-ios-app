package com.leapmore.app;

import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import org.json.JSONObject;

/** Retain only telemetry understood by the app. Never journal an entire cloud response. */
final class RecordingSample {
    private static final Set<String> SIGNALS = keys(
        "100003 1204 1318 1319 3260 2188 1010 1298 1281 2646 2653 2660 2667 644 645 865 866 1693 1694 1695 1696 1938 2183 2184 1941 1816 49 50 1349 1177 1178 1182 1200 1149 1197 47 48 1724 2100 2101 2118 2119 1879 1880 3727 3728 12276 12277 10707 10708 10709 11182 11183 11184 1258 3235 3256 3257 3258 3259 3261 3262 3636 1186");
    private static final Set<String> NAMED = keys(T03Signals.names);
    private static final Set<String> T03_TELEMETRY = keys(T03Signals.telemetry);
    private static final Set<String> SWITCHES = keys(T03Signals.switches);
    private static final Set<String> LOCATION = keys("2 3 3725 3724 2190 2191 latitude longitude");
    private static Set<String> keys(String text) {
        return new HashSet<>(Arrays.asList(text.split(" ")));
    }
    final JSONObject payload, signal;
    final long at;
    final boolean t03, named;
    private RecordingSample(JSONObject data, JSONObject raw, long at, boolean t03, boolean named)
        throws Exception {
        this.payload = RecorderCloud.json("data", data);
        this.signal = raw;
        this.at = at;
        this.t03 = t03;
        this.named = named;
    }
    private static long timestamp(Object value, boolean t03, long now) {
        if (value == null || value == JSONObject.NULL)
            return 0;
        String s = String.valueOf(value).trim();
        long time = 0;
        try {
            double v = Double.parseDouble(s);
            time = (long) (v < 10_000_000_000L ? v * 1000 : v);
        } catch (NumberFormatException e) {
            if (t03
                && s.matches(
                    "\\d{4}-\\d\\d-\\d\\d[ T]\\d\\d:\\d\\d:\\d\\d(?:\\.\\d+)?(?:Z|[+-]\\d\\d:\\d\\d)?")) {
                String date = s.substring(0, 19).replace('T', ' ');
                String tail = s.substring(19);
                String zone = tail.replaceFirst("^\\.\\d+", "");
                String fraction = tail.substring(0, tail.length() - zone.length());
                try {
                    SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ROOT);
                    format.setTimeZone(TimeZone.getTimeZone(
                        zone.equals("Z") ? "GMT" : "GMT" + (zone.isEmpty() ? "+08:00" : zone)));
                    format.setLenient(false);
                    time = format.parse(date).getTime()
                        + (fraction.isEmpty()
                                ? 0
                                : Integer.parseInt((fraction.substring(1) + "000").substring(0, 3)));
                } catch (Exception ignored) {
                    return 0;
                }
            }
        }
        return time >= 1_000_000_000_000L && time <= now + 60_000 ? time : 0;
    }

    static RecordingSample from(JSONObject response, String vin, boolean t03, boolean location, long now)
        throws Exception {
        JSONObject data = RecorderCloud.checked(response), source = data.optJSONObject("signalMap");
        if (t03 && (source == null || source.length() == 0))
            source = data.optJSONObject("signal");
        if (t03 && (source == null || source.length() == 0))
            source = data;
        if (source == null)
            throw new RecorderCloud.Failure("empty");
        for (JSONObject obj : Arrays.asList(data, source)) {
            String returned = obj.optString("vin", "");
            if (!returned.isEmpty() && !vin.equalsIgnoreCase(returned.trim()))
                throw new RecorderCloud.Failure("mismatch");
        }
        JSONObject safe = new JSONObject();
        boolean named = false;
        if (t03)
            for (String alias : NAMED)
                if (source.has(alias)) {
                    named = true;
                    break;
                }
        boolean telemetry = false;
        for (java.util.Iterator<String> it = source.keys(); it.hasNext();) {
            String key = it.next();
            if (named && !NAMED.contains(key))
                continue;
            if (LOCATION.contains(key) && !location)
                continue;
            if (!SIGNALS.contains(key) && !LOCATION.contains(key) && !(named && NAMED.contains(key)))
                continue;
            Object v = source.opt(key);
            if (SWITCHES.contains(key)
                && ("true".equalsIgnoreCase(String.valueOf(v))
                    || "false".equalsIgnoreCase(String.valueOf(v)))) {
                v = Boolean.parseBoolean(String.valueOf(v)) ? 1 : 0;
            }
            double n;
            try {
                n = Double.parseDouble(String.valueOf(v).trim());
            } catch (NumberFormatException invalid) {
                continue;
            }
            if (!Double.isFinite(n))
                continue;
            safe.put(key, n);
            telemetry |= !t03 || named || T03_TELEMETRY.contains(key);
        }
        if (!telemetry)
            throw new RecorderCloud.Failure("empty");
        for (String key : new String[] {"isLeftRearSeatFold", "isRightRearSeatFold"}) {
            if (source.has(key) || data.has(key)) {
                String value = source.optString(key, data.optString(key));
                if (value.equals("true") || value.equals("1")) safe.put(key, 1);
                if (value.equals("false") || value.equals("0")) safe.put(key, 0);
            }
        }
        JSONObject mapped = RecorderCloud.json("vin", vin, "signalMap", safe);
        long sts = timestamp(source.opt("sts"), t03, now);
        if (sts == 0)
            sts = timestamp(data.opt("sts"), t03, now);
        long collected = 0;
        for (JSONObject obj : Arrays.asList(data, source)) {
            collected = timestamp(obj.opt("collectTimeMs"), t03, now);
            if (collected == 0)
                collected = timestamp(obj.opt("collectTime"), t03, now);
            if (collected > 0 || !t03)
                break;
        }
        if (collected > 0)
            mapped.put("collectTimeMs", collected);
        if (sts > 0)
            mapped.put("sts", sts);
        else if (!data.isNull("sts") || !source.isNull("sts"))
            mapped.put("sts", 0);
        long at = sts > 0 ? sts : t03 && mapped.isNull("sts") ? collected : 0;
        return new RecordingSample(mapped, safe, at, t03, named);
    }
    double value(String id, String alias) {
        Object value = signal.opt(named ? alias : id);
        if (value instanceof Boolean)
            return (Boolean) value ? 1 : 0;
        try {
            return Double.parseDouble(String.valueOf(value));
        } catch (NumberFormatException e) {
            return Double.NaN;
        }
    }
    boolean plugged() {
        double conn = value("1149", "chargeState");
        return value("47", "") == 1 || value("1197", "dcInputFastCharge") == 1 || conn >= 1 && conn <= 4;
    }
    boolean moving() {
        double gear = value("1010", "gearStatus");
        return gear == 1 || gear == 3 || value("1319", "speed") > 0;
    }
}
