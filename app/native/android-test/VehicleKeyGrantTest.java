package com.leapmore.app;

import static org.junit.Assert.assertEquals;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class VehicleKeyGrantTest {
    private static final long NOW = 1_800_000_000_000L;

    private static JSONObject session(JSONObject vehicle) throws Exception {
        return new JSONObject().put("account", new JSONObject().put("userId", "driver"))
            .put("deviceId", "phone").put("vehicles", new JSONArray().put(vehicle));
    }

    private static long access(JSONObject session, boolean shared) {
        return VehicleKeyConnection.grantUntil(session, "driver", "phone", "test-vin", shared, NOW);
    }

    @Test public void sharedDriverRequiresCurrentDoorAccess() throws Exception {
        var vehicle = new JSONObject().put("vin", "test-vin").put("boundOwner", false).put("shared", true)
            .put("commandRights", new JSONArray().put("110"));
        var session = session(vehicle);
        assertEquals(-1, access(session, true));
        vehicle.put("shareExpiresAt", NOW + 1);
        assertEquals(NOW + 1, access(session, true));
        assertEquals(-1, access(session, false));
        vehicle.put("shareExpiresAt", NOW);
        assertEquals(-1, access(session, true));
        vehicle.put("shareExpiresAt", 0);
        assertEquals(0, access(session, true));
        vehicle.put("commandRights", new JSONArray().put("170"));
        assertEquals(-1, access(session, true));
        session.put("vehicles", new JSONArray());
        assertEquals(-1, access(session, true));
    }

    @Test public void ownerAndSharedEnrollmentsDoNotTransfer() throws Exception {
        var vehicle = new JSONObject().put("vin", "test-vin").put("boundOwner", true).put("shared", false);
        var session = session(vehicle);
        assertEquals(0, access(session, false));
        assertEquals(-1, access(session, true));
        vehicle.put("boundOwner", false).put("shared", true).put("shareExpiresAt", 0)
            .put("commandRights", new JSONArray().put("110"));
        assertEquals(-1, access(session, false));
        assertEquals(0, access(session, true));
        assertEquals(-1, VehicleKeyConnection.grantUntil(session, "other", "phone", "test-vin", true, NOW));
        assertEquals(-1, VehicleKeyConnection.grantUntil(session, "driver", "other", "test-vin", true, NOW));
        assertEquals(-1, VehicleKeyConnection.grantUntil(session, "driver", "phone", "other", true, NOW));
    }
}
