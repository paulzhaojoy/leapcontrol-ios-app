package com.leapmore.app;

import static org.junit.Assert.*;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.SystemClock;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.net.URLConnection;
import java.net.URLStreamHandler;
import java.security.cert.Certificate;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Assume;
import org.junit.BeforeClass;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class VehicleRecorderTest {
    private static final String scope = "00000000000000000000000000000001";
    private static final String vin = "TEST-RECORDER";
    private static final AtomicInteger renewals = new AtomicInteger();
    private static final AtomicInteger exchanges = new AtomicInteger();
    private static boolean rejectListSignature;
    private static boolean rejectStateSignature;
    private static boolean rejectAllSignatures, primarySignature, refuseRenewal, state401;
    private static boolean rejectExchange;
    private static boolean rejectExchange401;
    private static Object exchangeUserId = "vehicle-user";
    private static Object exchangeTtl;
    private static String exchangeToken = "a.b.AQID";
    private static String exchangeR2 = "AQID", exchangeR3 = "AQID";
    private static boolean checkTimeouts;
    private static boolean mileage = true;
    private static String carType = "T03";
    private static volatile long reported;
    private static volatile int listReads;
    private static int routeReads;

    @BeforeClass
    public static void interceptCloud() {
        URL.setURLStreamHandlerFactory(protocol -> !"https".equals(protocol) ? null : new URLStreamHandler() {
            @Override
            protected URLConnection openConnection(URL url) {
                return new HttpsURLConnection(url) {
                    @Override
                    public int getResponseCode() {
                        if (checkTimeouts) {
                            String path = url.getPath();
                            int expected = path.endsWith("/getnewtoken") || path.endsWith("/login") ? 20_000 : 6_000;
                            assertEquals(expected, getConnectTimeout());
                            assertEquals(expected, getReadTimeout());
                        }
                        if (rejectExchange401 && url.getPath().endsWith("/login")) {
                            exchanges.incrementAndGet();
                            return 401;
                        }
                        return state401 && url.getPath().endsWith("/query") ? 401 : 200;
                    }
                    @Override
                    public OutputStream getOutputStream() {
                        return new ByteArrayOutputStream();
                    }
                    @Override
                    public InputStream getInputStream() {
                        try {
                            return new ByteArrayInputStream(RecorderCloud.bytes(
                                response(url, getRequestProperty("token")).toString()));
                        } catch (Exception e) {
                            throw new AssertionError(e);
                        }
                    }
                    @Override
                    public String getCipherSuite() {
                        return "fixture";
                    }
                    @Override
                    public Certificate[] getLocalCertificates() {
                        return null;
                    }
                    @Override
                    public Certificate[] getServerCertificates() {
                        return null;
                    }
                    @Override
                    public void disconnect() {}
                    @Override
                    public boolean usingProxy() {
                        return false;
                    }
                    @Override
                    public void connect() {}
                };
            }
        });
    }
    private static JSONObject response(URL url, String token) throws Exception {
        String path = url.getPath();
        if (path.endsWith("/getnewtoken")) {
            renewals.incrementAndGet();
            if (refuseRenewal) return RecorderCloud.json("code", 45);
            return RecorderCloud.json(
                "code", 0, "data", RecorderCloud.json("token", "renewed", "refreshToken", "rotated"));
        }
        if (path.endsWith("/login")) {
            exchanges.incrementAndGet();
            return rejectExchange ? RecorderCloud.json("code", 500)
                                  : RecorderCloud.json("code", 0, "data",
                                      RecorderCloud.json("accessToken", exchangeToken, "tokenExpireTime", exchangeTtl, "accountId", exchangeUserId, "signParam",
                                          RecorderCloud.json("r2", exchangeR2, "r3", exchangeR3)));
        }
        if (path.endsWith("/list")) {
            listReads++;
            if (rejectListSignature && "old".equals(token))
                return RecorderCloud.json("code", 302010205);
            return RecorderCloud.json("code", 0, "data",
                RecorderCloud.json("sharedcars",
                    new JSONArray().put(RecorderCloud.json("carId", "car", "vin", vin, "carType", carType,
                        "moduleRights", mileage ? "400" : "300"))));
        }
        if (path.endsWith("/getCarRoute")) {
            routeReads++;
            return RecorderCloud.json("code", 0, "data",
                RecorderCloud.json("vin", vin, "appRegion", "https://fixture.leapmotor.cn"));
        }
        if (path.endsWith("/query") && (rejectAllSignatures || rejectStateSignature && "old".equals(token)))
            return RecorderCloud.json("code", 302010205);
        if (path.endsWith("/query") && url.getHost().equals("appgateway.leapmotor.com"))
            return RecorderCloud.json("code", primarySignature ? 302010205 : 100);
        if (path.endsWith("/query") && carType.equals("C10"))
            return RecorderCloud.json("code", 0, "data", RecorderCloud.json("vin", vin,
                "signalMap", RecorderCloud.json("sts", reported, "1204", 74)));
        if (path.endsWith("/query") && url.getHost().equals("fixture.leapmotor.cn"))
            return RecorderCloud.json("code", 0, "data",
                RecorderCloud.json("vin", vin, "collectTimeMs", reported, "signal",
                    RecorderCloud.json("gearStatus", 3, "speed", 45, "totalMileage", 1234, "latitude", 31.2,
                        "longitude", 121.2, "unknownLocation", "private")));
        throw new AssertionError("unexpected fixture route");
    }
    private static JSONObject session(boolean expire) throws Exception {
        long expiry = System.currentTimeMillis() + (expire ? -120_000 : 3_600_000);
        return RecorderCloud.json("deviceId", "device", "account",
            RecorderCloud.json("userId", "account", "expiresAt", expiry, "accountNumber", "fixture", "token",
                "old", "refreshToken", "initial"),
            "car", RecorderCloud.json("accessToken", "old", "expiresAt", expiry, "hkdfKeyHex", "010203"));
    }
    @Test
    public void renewalAcceptsStandardBase64ParametersWithUrlSafeToken() throws Exception {
        Context c = testContext();
        seed(c, session(false));
        exchangeToken = "a.b.-___";
        exchangeR2 = "+//A";
        exchangeR3 = "/+7d";
        try {
            JSONObject renewed = RecorderCloud.session(c, "account", "device", "old", false, "");
            assertEquals("ffeee2", renewed.getJSONObject("car").getString("hkdfKeyHex"));
        } finally {
            exchangeToken = "a.b.AQID";
            exchangeR2 = exchangeR3 = "AQID";
        }
    }

    @Test
    public void malformedCredentialReportsDecodingStageAndPreservesExistingToken() throws Exception {
        Context c = testContext();
        seed(c, session(false));
        exchangeR2 = "!!!";
        try {
            RecorderCloud.session(c, "account", "device", "old", false, "");
            fail("expected credential format failure");
        } catch (RecorderCloud.Failure expected) {
            assertEquals("response", expected.kind);
            assertEquals("exchange", expected.renewalStage);
            assertEquals("decode-credential", expected.nativeStep);
            assertEquals("credential-r2-format", expected.nativeReason);
            JSONObject saved = new JSONObject(LeapVaultPlugin.stored(c, "leapmotor-session"));
            assertEquals("old", saved.getJSONObject("car").getString("accessToken"));
        } finally {
            exchangeR2 = "AQID";
        }
    }

    @Test
    public void renewalKeepsOnlyTheBoundSessionsLastVehicleUserId() throws Exception {
        Context c = testContext();
        try {
            for (Object missing : new Object[] {null, JSONObject.NULL, "", "  "}) {
                exchangeUserId = missing;
                JSONObject saved = session(false);
                saved.getJSONObject("car").put("userId", "previous-user").put("expiresAt", 1);
                seed(c, saved);
                JSONObject renewed = RecorderCloud.session(c, "account", "device", "", false, "");
                assertEquals("previous-user", renewed.getJSONObject("car").getString("userId"));
                assertEquals("a.b.AQID", renewed.getJSONObject("car").getString("accessToken"));
                assertEquals("previous-user", new JSONObject(LeapVaultPlugin.stored(c, "leapmotor-session"))
                    .getJSONObject("car").getString("userId"));
            }

            exchangeUserId = "new-user";
            JSONObject updated = RecorderCloud.session(c, "account", "device", "a.b.AQID", false, "");
            assertEquals("new-user", updated.getJSONObject("car").getString("userId"));

            exchangeUserId = null;
            JSONObject other = session(false);
            other.getJSONObject("account").put("userId", "other-account");
            other.getJSONObject("car").put("expiresAt", 1);
            seed(c, other);
            try {
                RecorderCloud.session(c, "account", "device", "", false, "");
                fail("expected stale binding to be rejected");
            } catch (RecorderCloud.Failure expected) {
                assertEquals("binding", expected.kind);
            }
            JSONObject firstRenewal = RecorderCloud.session(c, "other-account", "device", "", false, "");
            assertFalse(firstRenewal.getJSONObject("car").has("userId"));
        } finally {
            exchangeUserId = "vehicle-user";
        }
    }

    @Test
    public void onlyRenewalRequestsUseTheLongerTimeout() throws Exception {
        Context c = testContext();
        seed(c, session(true));
        exchanges.set(0);
        renewals.set(0);
        checkTimeouts = true;
        try {
            reported = System.currentTimeMillis();
            assertEquals(reported, new VehicleRecorderClient(c, binding()).poll().at);
            assertEquals(1, renewals.get());
            assertEquals(1, exchanges.get());
        } finally {
            checkTimeouts = false;
        }
    }

    @Test
    public void vehicleTtlFallsBackToUnknownAndRemainsUsable() throws Exception {
        Context c = testContext();
        try {
            Object[][] cases = {
                {null, 0}, {JSONObject.NULL, 0}, {0, 0}, {-1, 0}, {"unknown", 0}, {true, 0},
                {"1e300", 0}, {0.0001, 0}, {3, 3000}, {0.5, 500}, {"120", 120_000}
            };
            for (Object[] entry : cases) {
                exchangeTtl = entry[0];
                seed(c, session(false));
                exchanges.set(0);
                long before = System.currentTimeMillis();
                JSONObject actual = RecorderCloud.session(c, "account", "device", "old", false, "");
                long after = System.currentTimeMillis();
                long expiry = actual.getJSONObject("car").getLong("expiresAt");
                long duration = (Integer)entry[1];
                if (duration > 0) {
                    assertTrue(expiry >= before + duration && expiry <= after + duration);
                } else {
                    assertEquals(0, expiry);
                    RecorderCloud.session(c, "account", "device", "", false, "");
                    assertEquals(1, exchanges.get());
                }
            }
        } finally {
            exchangeTtl = null;
        }
    }

    private static String fixtureToken(long exp) throws Exception {
        byte[] payload = RecorderCloud.bytes(RecorderCloud.json("exp", exp).toString());
        return "e30." + android.util.Base64.encodeToString(payload,
            android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP | android.util.Base64.NO_PADDING) + ".AQID";
    }

    @Test
    public void jwtExpiryOverridesExchangedTtlAndOldCachedDeadlines() throws Exception {
        Context c = testContext();
        long nowSeconds = System.currentTimeMillis() / 1000;
        try {
            exchangeToken = fixtureToken(nowSeconds + 3600);
            exchangeTtl = 3;
            seed(c, session(false));
            JSONObject renewed = RecorderCloud.session(c, "account", "device", "old", false, "");
            assertEquals((nowSeconds + 3600) * 1000, renewed.getJSONObject("car").getLong("expiresAt"));

            renewed.getJSONObject("car").put("expiresAt", 1);
            seed(c, renewed);
            exchanges.set(0);
            RecorderCloud.session(c, "account", "device", "", false, "");
            assertEquals(0, exchanges.get());

            renewed.getJSONObject("car").put("accessToken", fixtureToken(nowSeconds - 60))
                .put("expiresAt", (nowSeconds + 7200) * 1000);
            seed(c, renewed);
            RecorderCloud.session(c, "account", "device", "", false, "");
            assertEquals(1, exchanges.get());
        } finally {
            exchangeToken = "a.b.AQID";
            exchangeTtl = null;
        }
    }

    private static JSONObject binding() throws Exception {
        return RecorderCloud.json("scope", scope, "queue", scope, "device", "device", "account", "account",
            "vehicle", "car", "vin", vin, "location", true);
    }
    private static Context testContext() {
        Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        return new android.content.ContextWrapper(app) {
            @Override
            public android.content.SharedPreferences getSharedPreferences(String name, int mode) {
                return app.getSharedPreferences("recorder-test-" + name, mode);
            }
            @Override
            public java.io.File getDatabasePath(String name) {
                return app.getDatabasePath("recorder-test-" + name);
            }
        };
    }
    private static void seed(Context c, JSONObject session) throws Exception {
        LeapVaultPlugin.store(c, "leapmotor-session", session.toString());
    }

    @Test
    public void rotatedAccountSurvivesFailedCarExchange() throws Exception {
        Context c = testContext();
        seed(c, session(true));
        renewals.set(0);
        rejectExchange = true;
        try {
            RecorderCloud.session(c, "account", "device", "", false, "");
            fail("expected exchange failure");
        } catch (RecorderCloud.Failure expected) {
            assertEquals("service", expected.kind);
        } finally {
            rejectExchange = false;
        }
        JSONObject saved = new JSONObject(LeapVaultPlugin.stored(c, "leapmotor-session"));
        assertEquals("rotated", saved.getJSONObject("account").getString("refreshToken"));
        assertEquals("a.b.AQID",
            RecorderCloud.session(c, "account", "device", "old", false, "")
                .getJSONObject("car")
                .getString("accessToken"));
        assertEquals(1, renewals.get());
    }

    @Test
    public void exchange401AfterAccountRenewalPreservesAccountAndReportsVehicleFailure() throws Exception {
        Context c = testContext();
        rejectExchange401 = true;
        try {
            for (boolean refreshDue : new boolean[] {false, true}) {
                seed(c, session(refreshDue));
                renewals.set(0);
                exchanges.set(0);
                try {
                    RecorderCloud.session(c, "account", "device", "old", false, "");
                    fail("expected the vehicle exchange rejection");
                } catch (RecorderCloud.Failure expected) {
                    assertEquals("vehicleAuth", expected.kind);
                    assertEquals("exchange", expected.renewalStage);
                    assertEquals(401, expected.httpStatus);
                }
                assertEquals(1, renewals.get());
                assertEquals(refreshDue ? 1 : 2, exchanges.get());
                JSONObject saved = new JSONObject(LeapVaultPlugin.stored(c, "leapmotor-session"));
                assertEquals("renewed", saved.getJSONObject("account").getString("token"));
            }
            seed(c, session(true));
            refuseRenewal = true;
            try {
                RecorderCloud.session(c, "account", "device", "old", false, "");
                fail("expected the account renewal rejection");
            } catch (RecorderCloud.Failure expected) {
                assertEquals("auth", expected.kind);
                assertEquals("account", expected.renewalStage);
                assertEquals(Integer.valueOf(45), expected.businessCode);
            }
        } finally {
            rejectExchange401 = false;
            refuseRenewal = false;
        }
    }

    @Test
    public void lateRejectionCannotRotateFreshCredentialsAgain() throws Exception {
        Context c = testContext();
        seed(c, session(true));
        renewals.set(0);
        java.util.concurrent.ExecutorService threads = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            java.util.concurrent.Callable<String> obtain = ()
                -> RecorderCloud.session(c, "account", "device", "old", false, "")
                       .getJSONObject("car")
                       .getString("accessToken");
            java.util.concurrent.Future<String> a = threads.submit(obtain), b = threads.submit(obtain);
            assertEquals("a.b.AQID", a.get());
            assertEquals(a.get(), b.get());
            assertEquals(1, renewals.get());
        } finally {
            threads.shutdownNow();
        }
    }

    @Test
    public void signatureRejectionRenewsBeforeRetestingVehicleAccessOrRoute() throws Exception {
        Context c = testContext();
        reported = System.currentTimeMillis();
        for (boolean listFailure : new boolean[] {true, false}) {
            seed(c, session(false));
            exchanges.set(0);
            routeReads = 0;
            rejectListSignature = listFailure;
            rejectStateSignature = !listFailure;
            try {
                assertEquals(reported, new VehicleRecorderClient(c, binding()).poll().at);
                assertEquals(1, exchanges.get());
                assertEquals(1, routeReads);
            } finally {
                rejectListSignature = false;
                rejectStateSignature = false;
            }
        }
    }

    @Test
    public void repeatedSignatureRejectionStopsAfterOneRenewal() throws Exception {
        Context c = testContext();
        seed(c, session(false));
        exchanges.set(0);
        routeReads = 0;
        rejectAllSignatures = true;
        try {
            new VehicleRecorderClient(c, binding()).poll();
            fail("expected signature failure");
        } catch (RecorderCloud.Failure expected) {
            assertEquals("signature", expected.kind);
            assertEquals(Integer.valueOf(302010205), expected.businessCode);
            assertEquals(1, exchanges.get());
            assertEquals(1, routeReads);
        } finally {
            rejectAllSignatures = false;
        }
    }

    @Test
    public void refresh45AndT03PrimaryRejectionRecoverOnTheRegionalRoute() throws Exception {
        Context c = testContext();
        JSONObject saved = session(false);
        saved.getJSONObject("account").put("expiresAt", 0);
        seed(c, saved);
        reported = System.currentTimeMillis();
        exchanges.set(0);
        renewals.set(0);
        routeReads = 0;
        primarySignature = refuseRenewal = true;
        try {
            VehicleRecorderClient client = new VehicleRecorderClient(c, binding());
            assertEquals(reported, client.poll().at);
            assertEquals(reported, client.poll().at);
            assertEquals(1, renewals.get());
            assertEquals(1, exchanges.get());
            assertEquals(1, routeReads);
            JSONObject next = new JSONObject(LeapVaultPlugin.stored(c, "leapmotor-session"));
            assertEquals("vehicle-user", RecorderCloud.headers(next, new JSONObject(), vin, "T03", false).getString("userId"));
            assertEquals("account", RecorderCloud.headers(next, new JSONObject(), vin, "T03", true).getString("userId"));
        } finally {
            primarySignature = refuseRenewal = false;
        }
    }

    @Test
    public void repeatedState401LeavesRecorderAbleToReadNextPoll() throws Exception {
        Context c = testContext();
        seed(c, session(false));
        reported = System.currentTimeMillis();
        exchanges.set(0);
        VehicleRecorderClient client = new VehicleRecorderClient(c, binding());
        state401 = true;
        try {
            client.poll();
            fail("expected state request rejection");
        } catch (RecorderCloud.Failure e) {
            assertEquals("vehicleAuth", e.kind);
            assertEquals(401, e.httpStatus);
        } finally {
            state401 = false;
        }
        assertEquals(reported, client.poll().at);
        assertEquals(1, exchanges.get());
    }

    @Test
    public void c10CanReadRegionalStateAndReuseItsRoute() throws Exception {
        Context c = testContext();
        seed(c, session(false));
        reported = System.currentTimeMillis();
        routeReads = 0;
        carType = "C10";
        try {
            VehicleRecorderClient client = new VehicleRecorderClient(c, binding());
            assertEquals(74, client.poll().value("1204", ""), 0);
            assertEquals(74, client.poll().value("1204", ""), 0);
            assertEquals(1, routeReads);
        } finally {
            carType = "T03";
        }
    }

    @Test
    public void standardReportUsesVehicleClockAndOnlyAuthorizedCoordinates() throws Exception {
        long now = System.currentTimeMillis();
        JSONObject raw =
            RecorderCloud.json("sts", now - 6000, "1010", 3, "1318", 5101, "3", 31.2, "2", 121.2);
        JSONObject reply = RecorderCloud.json(
            "code", 0, "data", RecorderCloud.json("vin", vin, "collectTimeMs", now, "signalMap", raw));
        RecordingSample allowed = RecordingSample.from(reply, vin, false, true, now);
        assertEquals(now - 6000, allowed.at);
        assertTrue(allowed.moving());
        assertEquals(31.2, allowed.signal.getDouble("3"), 0);
        assertFalse(RecordingSample.from(reply, vin, false, false, now).signal.has("3"));
        raw.remove("sts");
        assertEquals(0, RecordingSample.from(reply, vin, false, true, now).at);
        try {
            RecordingSample.from(reply, "other", false, true, now);
            fail("expected a VIN mismatch");
        } catch (RecorderCloud.Failure e) {
            assertEquals("mismatch", e.kind);
        }
    }

    @Test
    public void sharedT03RouteRedactionAndReplay() throws Exception {
        Context c = testContext();
        seed(c, session(false));
        mileage = true;
        reported = System.currentTimeMillis();
        VehicleRecorderClient client = new VehicleRecorderClient(c, binding());
        RecordingSample sample = client.poll();
        assertTrue(sample.moving());
        assertEquals(reported, sample.at);
        assertEquals(6000, client.delay(sample, reported));
        assertFalse(sample.payload.toString().contains("latitude"));
        assertFalse(sample.payload.toString().contains("longitude"));
        assertFalse(sample.payload.toString().contains("private"));
        try (LeapRecordingStore db = new LeapRecordingStore(c)) {
            db.clearScope(scope);
            db.sample(scope, sample, 6000, reported);
            db.sample(scope, sample, 6000, reported + 6000);
        }
        try (LeapRecordingStore reopened = new LeapRecordingStore(c)) {
            JSONObject batch = reopened.batch(scope);
            assertEquals(1, batch.getJSONArray("rows").length());
            reopened.ack("00000000000000000000000000000002", batch.getLong("cursor"));
            assertEquals(1, reopened.batch(scope).getJSONArray("rows").length());
            reopened.ack(scope, batch.getLong("cursor"));
            reopened.sample(scope, sample, 6000, reported + 12000);
            assertEquals(0, reopened.batch(scope).getJSONArray("rows").length());
        }
        mileage = false;
        try {
            new VehicleRecorderClient(c, binding()).poll();
            fail("expected revoked grant");
        } catch (RecorderCloud.Failure e) {
            assertEquals("revoked", e.kind);
        } finally {
            mileage = true;
        }
    }

    @Test
    @androidx.test.filters.SdkSuppress(minSdkVersion = 35)
    public void serviceRestoresBindingWithoutActivityOrBridge() throws Exception {
        Context c = InstrumentationRegistry.getInstrumentation().getTargetContext();
        // This lifecycle test is only intended for a fresh test installation.
        Assume.assumeTrue(LeapVaultPlugin.stored(c, "leapmotor-session") == null
            && !LeapRecordingService.isRunning() && !LeapRecordingService.config(c).contains("binding"));
        String raw = binding().toString();
        reported = System.currentTimeMillis();
        listReads = 0;
        InstrumentationRegistry.getInstrumentation().getUiAutomation().grantRuntimePermission(
            c.getPackageName(), android.Manifest.permission.POST_NOTIFICATIONS);
        seed(c, session(false));
        InstrumentationRegistry.getInstrumentation().getUiAutomation().adoptShellPermissionIdentity();
        try {
            LeapRecordingService.config(c).edit().putString("binding", raw).commit();
            Intent service = new Intent(c, LeapRecordingService.class).putExtra("binding", raw);
            c.startForegroundService(service);
            await(() -> LeapRecordingService.runningFor(scope) && stats(c).optInt("pending") > 0);
            // A system sticky restart delivers a null Intent. Exercise that entry directly without a UI
            // owner.
            java.lang.reflect.Field field = LeapRecordingService.class.getDeclaredField("running");
            field.setAccessible(true);
            LeapRecordingService instance = (LeapRecordingService) field.get(null);
            assertEquals("specialUse", LeapRecordingService.runningType());
            assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE, instance.getForegroundServiceType());
            InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
                assertEquals(android.app.Service.START_STICKY, instance.onStartCommand(null, 0, 2));
                instance.onTaskRemoved(new Intent(c, MainActivity.class));
                instance.onTimeout(2, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            });
            reported = System.currentTimeMillis();
            await(() -> stats(c).optLong("lastReport") == reported);
            assertEquals(raw, LeapRecordingService.config(c).getString("binding", ""));
            assertNull(timeoutReminder(c));
            int pending = stats(c).getInt("pending");
            assertTrue(pending >= 2);
            // Exercise the same promotion used on devices which only accept dataSync.
            Notification active = java.util.Arrays.stream(c.getSystemService(NotificationManager.class).getActiveNotifications())
                .filter(entry -> entry.getId() == 207).findFirst().get().getNotification();
            InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
                instance.startTypedForeground(active, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                assertEquals("dataSync", LeapRecordingService.runningType());
                instance.onTimeout(2, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            });
            await(() -> !LeapRecordingService.isRunning());
            assertEquals(raw, LeapRecordingService.config(c).getString("binding", ""));
            assertEquals(pending, stats(c).getInt("pending"));
            await(() -> timeoutReminder(c) != null);
            Notification reminder = timeoutReminder(c);
            assertEquals("打开并继续记录", reminder.extras.getString(Notification.EXTRA_TITLE));
            assertEquals(LeapRecordingService.RESUME_CHANNEL, reminder.getChannelId());
            assertTrue((reminder.flags & Notification.FLAG_AUTO_CANCEL) != 0);
            PendingIntent openApp = PendingIntent.getActivity(c, LeapRecordingService.RESUME_NOTIFICATION,
                new Intent(c, MainActivity.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_NO_CREATE);
            assertNotNull(openApp);
            assertEquals(openApp, reminder.contentIntent);
            assertEquals(openApp, reminder.actions[0].actionIntent);
            c.startForegroundService(service);
            await(() -> listReads >= 2 && LeapRecordingService.runningFor(scope));
            await(() -> timeoutReminder(c) == null);
            LeapRecordingService resumed = (LeapRecordingService) field.get(null);
            c.startService(
                new Intent(c, LeapRecordingService.class).setAction("com.leapmore.app.STOP_RECORDING"));
            await(() -> !LeapRecordingService.config(c).contains("binding"));
            // A late system callback must preserve a user's stop.
            InstrumentationRegistry.getInstrumentation().runOnMainSync(
                () -> resumed.onTimeout(3, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC));
            assertEquals("notification", LeapRecordingService.config(c).getString("paused." + scope, ""));
            assertNull(timeoutReminder(c));
        } finally {
            c.stopService(new Intent(c, LeapRecordingService.class));
            c.getSharedPreferences("leapmore.vault", 0).edit().remove("leapmotor-session").commit();
            LeapRecordingService.config(c).edit().remove("binding").remove("paused." + scope).commit();
            try (LeapRecordingStore db = new LeapRecordingStore(c)) {
                db.clearScope(scope);
            }
            InstrumentationRegistry.getInstrumentation().getUiAutomation().dropShellPermissionIdentity();
        }
    }
    private static Notification timeoutReminder(Context c) {
        for (android.service.notification.StatusBarNotification entry :
            c.getSystemService(NotificationManager.class).getActiveNotifications()) {
            if (entry.getId() == LeapRecordingService.RESUME_NOTIFICATION)
                return entry.getNotification();
        }
        return null;
    }
    private static JSONObject stats(Context c) throws Exception {
        try (LeapRecordingStore db = new LeapRecordingStore(c)) {
            return db.stats(scope);
        }
    }
    interface Check {
        boolean done() throws Exception;
    }
    private static void await(Check check) throws Exception {
        long end = SystemClock.elapsedRealtime() + 8000;
        while (!check.done() && SystemClock.elapsedRealtime() < end)
            SystemClock.sleep(50);
        assertTrue(check.done());
    }
}
