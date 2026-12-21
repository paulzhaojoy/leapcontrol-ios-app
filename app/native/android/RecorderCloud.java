package com.leapmore.app;

import android.content.Context;
import android.util.Base64;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Locale;
import java.util.TreeMap;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

/** Read-only cloud transport shared by the recorder and Android session renewal. */
final class RecorderCloud {
    static final String GLOBAL = "https://app-gw-global-master.leapmotor.com";
    static final String LIST = GLOBAL + "/app/app-global-service/v1/vehicle/";
    static final String CAR = "https://appgateway.leapmotor.com";
    static final String ACCOUNT = "https://appuser.leapmotor.cn/app-user";
    static final String VERSION = "1.22.98";
    private static final int RENEWAL_TIMEOUT_MS = 20_000;
    private static final SecureRandom RANDOM = new SecureRandom();

    static class Failure extends IOException {
        final String kind;
        final int httpStatus;
        final Integer businessCode;
        String renewalStage;
        String nativeStep;
        String nativeReason;
        JSObject details() {
            JSObject data = new JSObject();
            if (httpStatus != 0) data.put("httpStatus", httpStatus);
            if (businessCode != null) data.put("businessCode", businessCode);
            if (renewalStage != null) data.put("renewalStage", renewalStage);
            if (nativeStep != null) data.put("nativeStep", nativeStep);
            if (nativeReason != null) data.put("nativeReason", nativeReason);
            return data;
        }
        Failure(String kind) {
            this(kind, 0, null);
        }
        Failure(String kind, int httpStatus, Integer businessCode) {
            super(kind);
            this.kind = kind;
            this.httpStatus = httpStatus;
            this.businessCode = businessCode;
        }
    }

    static JSONObject json(Object... pairs) throws Exception {
        JSONObject obj = new JSONObject();
        for (int i = 0; i < pairs.length; i += 2)
            obj.put((String) pairs[i], pairs[i + 1]);
        return obj;
    }

    // Add phase information without changing the exception handled by existing callers.
    private static final class HttpObservation extends Exception {
        final String step;
        final int status;
        HttpObservation(String step, int status) {
            super(null, null, false, false);
            this.step = step;
            this.status = status;
        }
    }

    static JSONObject http(String method, String address, JSONObject headers, String body) throws Exception {
        return http(method, address, headers, body, 6_000);
    }

    private static JSONObject http(String method, String address, JSONObject headers, String body, int timeoutMs) throws Exception {
        URL url = new URL(address);
        String host = url.getHost().toLowerCase(Locale.ROOT);
        if (!"https".equals(url.getProtocol()) || url.getUserInfo() != null || url.getPort() != -1
            || !(host.endsWith(".leapmotor.com") || host.endsWith(".leapmotor.cn")))
            throw new IOException();
        HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
        String step = "prepare";
        int status = 0;
        try {
            conn.setUseCaches(false);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestMethod(method);
            for (java.util.Iterator<String> it = headers.keys(); it.hasNext();) {
                String k = it.next();
                conn.setRequestProperty(k, headers.getString(k));
            }
            if (body != null) {
                step = "send";
                conn.setDoOutput(true);
                try (java.io.OutputStream out = conn.getOutputStream()) {
                    out.write(bytes(body));
                }
            }
            step = "wait-headers";
            status = conn.getResponseCode();
            if (status == 401 || status == 403 || status == 429)
                throw new Failure(status == 401 ? "auth" : status == 403 ? "forbidden" : "rate", status, null);
            if (status < 200 || status >= 300)
                throw new Failure("service", status, null);
            step = "read-body";
            try (InputStream in = conn.getInputStream();
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) != -1) {
                    if (out.size() + n > 2_000_000)
                        throw new IOException();
                    out.write(chunk, 0, n);
                }
                step = "decode-json";
                return new JSONObject(out.toString("UTF-8"));
            }
        } catch (Exception error) {
            error.addSuppressed(new HttpObservation(step, status));
            throw error;
        } finally {
            conn.disconnect();
        }
    }

    static int code(JSONObject res) {
        return res.optInt("code", res.optInt("result", 200));
    }
    static JSONObject checked(JSONObject res) throws Exception {
        int code = code(res);
        if (code == 401 || code == 302002004 || code == 302010202 || code == 302010219)
            throw new Failure("auth", 200, code);
        if (code == 403)
            throw new Failure("forbidden");
        String message = res.optString("message");
        if (code == 429 || code == 1023 || message.contains("频繁") || message.contains("风控"))
            throw new Failure("rate");
        if (code == 302002002 || code == 302010205 || code == 39)
            throw new Failure("signature", 200, code);
        if (code != 0 && code != 200)
            throw new Failure("service", 200, code);
        return res.getJSONObject("data");
    }

    static byte[] bytes(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }
    static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte v : b)
            s.append(Character.forDigit(v >> 4 & 15, 16)).append(Character.forDigit(v & 15, 16));
        return s.toString();
    }
    static String digest(String alg, String s) throws Exception {
        return hex(MessageDigest.getInstance(alg).digest(bytes(s)));
    }
    private static String concat(JSONObject... objects) throws Exception {
        TreeMap<String, String> fields = new TreeMap<>();
        for (JSONObject obj : objects)
            for (java.util.Iterator<String> it = obj.keys(); it.hasNext();) {
                String k = it.next();
                fields.put(k, obj.getString(k));
            }
        StringBuilder out = new StringBuilder();
        for (String value : fields.values())
            out.append(value);
        return out.toString();
    }
    static String enc(String s) throws Exception {
        return URLEncoder.encode(s, "UTF-8");
    }
    private static String nonce() {
        return String.valueOf(1000000 + RANDOM.nextInt(8999999));
    }
    private static JSONObject core() throws Exception {
        return json("acceptLanguage", "zh-CN", "channel", "1", "deviceType", "android", "source", "leapmotor",
            "timestamp", String.valueOf(System.currentTimeMillis()), "version", VERSION);
    }
    private static void common(JSONObject h) throws Exception {
        h.put("x-region", "CN").put("x-subversion", "3.21.3-2").put("x-api-signature-version", "2.0");
    }
    static JSONObject headers(JSONObject s, JSONObject params, String vin, String type, boolean accountScope) throws Exception {
        JSONObject car = s.getJSONObject("car");
        JSONObject h = core().put("deviceId", s.getString("deviceId"));
        String key = car.getString("hkdfKeyHex");
        byte[] raw = new byte[key.length() / 2];
        for (int i = 0; i < raw.length; i++)
            raw[i] = (byte) Integer.parseInt(key.substring(i * 2, i * 2 + 2), 16);
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(raw, "HmacSHA256"));
        String sig = hex(mac.doFinal(bytes(concat(h, params))));
        common(h);
        h.put("token", car.getString("accessToken"))
            .put("userId", !accountScope && !car.optString("userId").isEmpty() ? car.getString("userId") : s.getJSONObject("account").getString("userId"))
            .put("sign", sig)
            .put("digest", sig)
            .put("Content-Type", "application/x-www-form-urlencoded");
        if (!vin.isEmpty())
            h.put("carvin", vin);
        if (!type.isEmpty())
            h.put("cartype", type);
        return h;
    }

    private static JSONObject refresh(JSONObject a, String device) throws Exception {
        String refresh = a.optString("refreshToken"), number = a.optString("accountNumber");
        if (refresh.isEmpty() || number.isEmpty())
            throw new Failure("auth");
        String time = String.valueOf(System.currentTimeMillis()), nonce = nonce(), id = a.getString("userId");
        String sign = digest("MD5",
            concat(json("accountId", id, "accountNumber", number, "deviceID", device, "nonce", nonce,
                "refreshtoken", refresh, "timespan", time)))
                          .substring(8, 24);
        JSONObject h = json("APPPlatform", "Android", "APPVersion", VERSION, "C-VERSIONS", "APP", "APPImei",
            device, "Content-Type", "application/json;charset=UTF-8", "XFX-CDN-CROSS-REFRESH-NODE", refresh);
        JSONObject reply = http("GET",
            ACCOUNT + "/appuseroperate/getnewtoken?timespan=" + time + "&nonce=" + nonce
                + "&deviceID=" + enc(device) + "&accountId=" + enc(id) + "&accountNumber=" + enc(number)
                + "&signStr=" + sign,
            h, null, RENEWAL_TIMEOUT_MS);
        if (code(reply) == 45) throw new Failure("auth", 200, 45);
        JSONObject data = checked(reply);
        String token = data.getString("token");
        if (token.isEmpty())
            throw new IOException();
        JSONObject next = new JSONObject(a.toString()).put("token", token);
        if (!data.optString("refreshToken").isEmpty())
            next.put("refreshToken", data.getString("refreshToken"));
        long ttl = data.optLong("tokenExpired", 21600);
        return next.put("expiresAt", System.currentTimeMillis() + 1000L * (ttl > 0 ? ttl : 21600));
    }
    private static long validTimestamp(double millis) {
        return millis > 0 && millis <= 9_007_199_254_740_991L ? (long)millis : 0;
    }

    // Used only to schedule renewal. The vehicle service decides whether the token is valid.
    private static long jwtExpiryMillis(String token) {
        String[] parts = token.split("\\.", -1);
        if (parts.length != 3) return 0;
        try {
            byte[] payload = Base64.decode(parts[1], Base64.URL_SAFE);
            JSONObject claims = new JSONObject(new String(payload, StandardCharsets.UTF_8));
            return validTimestamp(claims.optDouble("exp") * 1000);
        } catch (IllegalArgumentException | org.json.JSONException ignored) {
            return 0;
        }
    }

    private static Failure credentialFormatFailure(String reason) {
        Failure failure = new Failure("response");
        failure.nativeStep = "decode-credential";
        failure.nativeReason = reason;
        return failure;
    }

    private static byte[] decodeCredentialPart(Object part, String reason) throws Failure {
        if (!(part instanceof String) || !((String)part).matches("[A-Za-z0-9+/_-]+={0,2}"))
            throw credentialFormatFailure(reason);
        try {
            // Use one alphabet for the JWT signature (base64url) and the server parameters (standard base64).
            return Base64.decode(((String)part).replace('-', '+').replace('_', '/'), Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            throw credentialFormatFailure(reason);
        }
    }

    private static JSONObject exchange(JSONObject account, JSONObject previousCar) throws Exception {
        JSONObject h = core().put("nonce", nonce());
        JSONObject body = json("identifier", account.getString("userId"), "security",
            account.getString("token"), "identifierType", "1");
        String sig = digest("SHA-256", concat(h, body));
        common(h);
        h.put("Content-Type", "application/json; charset=utf-8");
        JSONObject reply = null;
        for (String variant : Arrays.asList(sig.toUpperCase(Locale.ROOT), sig, null)) {
            h.put("sign", variant).put("digest", variant);
            reply = http("POST", GLOBAL + "/base/base-user/account/v1/login", h, body.toString(), RENEWAL_TIMEOUT_MS);
            JSONObject data;
            try { data = checked(reply); }
            catch (Failure error) {
                if ("signature".equals(error.kind) && variant != null) continue;
                throw error;
            }
            Object rawToken = data.opt("accessToken");
            if (!(rawToken instanceof String)) throw credentialFormatFailure("credential-token-format");
            String token = (String)rawToken;
            String[] parts = token.split("\\.", -1);
            if (parts.length != 3) throw credentialFormatFailure("credential-token-format");
            byte[] signature = decodeCredentialPart(parts[2], "credential-token-format");
            JSONObject sp = data.optJSONObject("signParam");
            if (sp == null) throw credentialFormatFailure("credential-parameters");
            byte[] r2 = decodeCredentialPart(sp.opt("r2"), "credential-r2-format");
            byte[] r3 = decodeCredentialPart(sp.opt("r3"), "credential-r3-format");
            byte[] key = new byte[Math.min(signature.length, Math.min(r2.length, r3.length))];
            for (int i = 0; i < key.length; i++)
                key[i] = (byte) (signature[i] ^ r2[i] ^ r3[i]);
            String userId = data.isNull("accountId") ? "" : data.getString("accountId").trim();
            if (userId.isEmpty() && !previousCar.isNull("userId"))
                userId = previousCar.getString("userId").trim();
            long expiresAt = jwtExpiryMillis(token);
            if (expiresAt == 0) {
                long ttlMillis = validTimestamp(data.optDouble("tokenExpireTime") * 1000);
                if (ttlMillis > 0) expiresAt = validTimestamp(System.currentTimeMillis() + ttlMillis);
            }
            return json("accessToken", token, "userId", userId.isEmpty() ? null : userId, "hkdfKeyHex", hex(key), "refreshToken",
                data.opt("refreshToken"), "expiresAt", expiresAt);
        }
        checked(reply);
        throw new IOException();
    }

    // The lock spans renewal only. Login/logout can replace the vault while a network call is pending.
    static synchronized JSONObject session(Context ctx, String accountId, String device, String rejectedCar,
        boolean checkAccount, String rejectedAccount) throws Exception {
        String original = LeapVaultPlugin.stored(ctx, "leapmotor-session");
        if (original == null)
            throw new Failure("auth");
        JSONObject s = new JSONObject(original), a = s.getJSONObject("account"), car = s.getJSONObject("car");
        if (!device.equals(s.getString("deviceId")) || !accountId.equals(a.getString("userId")))
            throw new Failure("binding");
        long soon = System.currentTimeMillis() + 60_000;
        boolean forcedAccount = a.getString("token").equals(rejectedAccount);
        String carToken = car.getString("accessToken");
        // Older releases cached a TTL-derived deadline even when the token carried its own exp.
        long expiresAt = jwtExpiryMillis(carToken);
        if (expiresAt == 0) expiresAt = validTimestamp(car.optDouble("expiresAt"));
        if (!forcedAccount && !(checkAccount && a.optLong("expiresAt") <= soon)
            && (expiresAt <= 0 || expiresAt > soon) && !carToken.equals(rejectedCar))
            return s;
        boolean refreshDue = forcedAccount || a.optLong("expiresAt") <= soon;
        Failure refreshError = null;
        if (refreshDue) {
            JSONObject next = null;
            try { next = refresh(a, device); }
            catch (Exception e) {
                refreshError = atStage(e, "account");
                if ("rate".equals(refreshError.kind)) throw refreshError;
            }
            if (next != null) {
                a = next;
                original = savePart(ctx, original, "account", a);
            }
        }
        try { car = exchange(a, car); }
        catch (Exception e) {
            Failure failure = atStage(e, "exchange");
            if (!"vehicleAuth".equals(failure.kind)) throw failure;
            if (refreshDue) throw refreshError == null ? failure : refreshError;
            try { a = refresh(a, device); }
            catch (Exception refreshFailure) { throw atStage(refreshFailure, "account"); }
            original = savePart(ctx, original, "account", a);
            try { car = exchange(a, car); }
            catch (Exception exchangeFailure) { throw atStage(exchangeFailure, "exchange"); }
        }
        return new JSONObject(savePart(ctx, original, "car", car));
    }
    private static Failure atStage(Exception e, String stage) {
        HttpObservation observation = null;
        for (Throwable context : e.getSuppressed()) {
            if (context instanceof HttpObservation) observation = (HttpObservation)context;
        }
        Failure failure = e instanceof Failure ? (Failure)e
            : new Failure("transport", observation == null ? 0 : observation.status, null);
        if ("exchange".equals(stage) && "auth".equals(failure.kind))
            failure = new Failure("vehicleAuth", failure.httpStatus, failure.businessCode);
        if (failure.nativeStep == null) failure.nativeStep = observation != null ? observation.step
            : e instanceof Failure && failure.httpStatus != 0 ? "service-response" : "local-processing";
        if (failure.nativeReason == null) failure.nativeReason = e instanceof Failure ? "service-result"
            : e instanceof java.net.UnknownHostException ? "dns"
            : e instanceof javax.net.ssl.SSLException ? "tls"
            : e instanceof java.net.SocketTimeoutException ? "timeout"
            : e instanceof java.net.ConnectException || e instanceof java.net.NoRouteToHostException ? "connection"
            : e instanceof org.json.JSONException ? "json"
            : e instanceof IllegalArgumentException || e instanceof IndexOutOfBoundsException ? "invalid-format"
            : e instanceof IOException ? "io" : "other";
        failure.renewalStage = stage;
        return failure;
    }
    private static String savePart(Context ctx, String original, String field, JSONObject value)
        throws Exception {
        synchronized (LeapVaultPlugin.class) {
            String raw = LeapVaultPlugin.stored(ctx, "leapmotor-session");
            if (raw == null)
                throw new Failure("binding");
            JSONObject before = new JSONObject(original), latest = new JSONObject(raw);
            for (String k : Arrays.asList("deviceId", "account", "car")) {
                if (!before.getString(k).equals(latest.getString(k)))
                    throw new Failure("binding");
            }
            String next = latest.put(field, value).toString();
            if (!LeapVaultPlugin.replaceSession(ctx, raw, next))
                throw new IOException();
            return next;
        }
    }
}
