package com.leapmore.app;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.ContextWrapper;
import android.content.SharedPreferences;
import android.util.Base64;
import androidx.test.core.app.ApplicationProvider;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import com.leapmore.app.VehicleKeyProtocol.Zone;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class VehicleKeyProtocolTest {
    // P-256 generator point, used as a synthetic peer with private scalar 1.
    private static final String PEER = "BGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfU=";
    private static final String VIN = "TEST0000000000000";
    private static final String CARD = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    @Test public void remoteEnrollmentSurvivesReloadWithoutClaimingConnection() throws Exception {
        var base = (Context) ApplicationProvider.getApplicationContext();
        String testStore = "test-remote-enrollment-" + UUID.randomUUID();
        Context isolated = new ContextWrapper(base) {
            @Override public SharedPreferences getSharedPreferences(String name, int mode) {
                return base.getSharedPreferences(testStore, mode);
            }
        };
        try {
            var key = new VehicleKeyConnection.Credential(VIN, "driver", "phone", "12:34:56:78:9A:BC", PEER,
                CARD, "a;driver;phone;b;c;d", "AQID", true, 9, false, false, 0L, true, VehicleKeyProtocol.ECC, Zone.FAR, Zone.DEFAULT, null, false);
            key.validate();
            VehicleKeyConnection.Credential.save(isolated, key);
            String stored = base.getSharedPreferences(testStore, Context.MODE_PRIVATE)
                .getString(VehicleKeyConnection.Credential.STORE, "");
            assertFalse(stored.isEmpty());
            assertFalse(stored.contains(CARD));
            var restored = VehicleKeyConnection.Credential.read(isolated);
            assertNotNull(restored);
            assertTrue(restored.pending());
            assertTrue(restored.waitForVehicle());
            assertFalse(restored.automatic());
            assertEquals(Long.valueOf(0), restored.sharedUntil());
            assertTrue(restored.status().getBoolean("enabled"));
            assertFalse(restored.status().has("connected"));
            assertFalse(restored.status().has("authenticated"));
            assertFalse(restored.status().toString().contains(CARD));
            assertEquals(Zone.FAR, restored.zone());
            assertTrue(restored.status().getBoolean("zonePending"));
            var confirmed = restored.withMinor(8).confirmed(Zone.FAR);
            assertFalse(confirmed.status().getBoolean("zonePending"));
            var newerSelection = restored.confirmed(Zone.NEAR);
            assertEquals(Zone.NEAR, newerSelection.zone());
            assertEquals(Zone.FAR, newerSelection.appliedZone());
            assertTrue(newerSelection.status().getBoolean("zonePending"));
            assertFalse(confirmed.pending());
            assertFalse(confirmed.waitForVehicle());
            var legacy = confirmed.encode();
            legacy.remove("pending");
            legacy.remove("sharedUntil");
            legacy.remove("keyType");
            legacy.remove("zone");
            legacy.remove("appliedZone");
            var owner = VehicleKeyConnection.Credential.decode(legacy);
            assertFalse(owner.pending());
            assertNull(owner.sharedUntil());
            assertEquals(VehicleKeyProtocol.ECC, owner.keyType());
            assertEquals(Zone.DEFAULT, owner.zone());
            assertFalse(owner.status().getBoolean("zonePending"));
            assertTrue(VehicleKeyConnection.Credential.remove(isolated));
            assertNull(VehicleKeyConnection.Credential.read(isolated));
        } finally { base.deleteSharedPreferences(testStore); }
    }

    @Test public void remoteEnrollmentPreservesAutomaticModeAndRejectsInvalidMaterial() throws Exception {
        var key = new VehicleKeyConnection.Credential(VIN, "driver", "phone", "12:34:56:78:9A:BC", PEER,
            CARD, "a;driver;phone;b;c;d", "AQID", true, 9, true, false, 2_000_000_000_000L, true,
            VehicleKeyProtocol.ECC, Zone.DEFAULT, Zone.DEFAULT, null, false);
        var saved = VehicleKeyConnection.Credential.decode(key.encode());
        assertTrue(saved.autoUnlock());
        assertFalse(saved.autoLock());
        assertTrue(saved.confirmed(saved.zone()).waitForVehicle());
        assertEquals(key.sharedUntil(), saved.confirmed(saved.zone()).sharedUntil());
        var invalid = key.encode().put("proof", "");
        assertThrows(java.security.GeneralSecurityException.class,
            () -> VehicleKeyConnection.Credential.decode(invalid).validate());
    }

    @Test public void sensingZoneChangesOnlyTheDistanceInTheConfiguration() {
        for (boolean modern : new boolean[]{false, true}) {
            int minor = modern ? 9 : 8;
            byte[] original = VehicleKeyProtocol.configurationBody(true, true, modern, minor, 7);
            byte[] near = original.clone();
            near[12] = 4;
            assertArrayEquals(near, VehicleKeyProtocol.configurationBody(true, true, modern, minor, Zone.NEAR, 7));
            byte[] far = original.clone();
            far[12] = 7;
            assertArrayEquals(far, VehicleKeyProtocol.configurationBody(true, true, modern, minor, Zone.FAR, 7));
        }
    }

    @Test public void authenticatesAndEncodesBothManualCommands() throws Exception {
        try (var protocol = new VehicleKeyProtocol(VIN, PEER, CARD)) {
            byte[] authentication = protocol.authenticate("a;owner;phone;b;c;d", "AQID", "owner", "phone", true, 77);
            assertArrayEquals(new byte[]{(byte) 0xaa, (byte) 0xae}, Arrays.copyOf(authentication, 2));
            assertEquals(authentication.length - 4, ByteBuffer.wrap(authentication, 2, 2).order(ByteOrder.LITTLE_ENDIAN).getShort());
            assertArrayEquals(new byte[]{1, 9}, Arrays.copyOfRange(authentication, authentication.length - 2, authentication.length));

            var sha = MessageDigest.getInstance("SHA-256");
            sha.update(authentication, 4, 4);
            int cardIndex = ((sha.digest(new StringBuilder(VIN).reverse().toString().getBytes(StandardCharsets.US_ASCII))[0] & 255) / 16) * 5;
            sha.update(CARD.substring(cardIndex, cardIndex + 5).getBytes(StandardCharsets.US_ASCII));
            sha.update(authentication, 9, 32); // ECDH X with generator peer equals the transmitted public X.
            var hex = new StringBuilder();
            for (byte value : sha.digest()) hex.append(String.format(java.util.Locale.ROOT, "%02x", value & 255));
            var cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(hex.substring(0, 16).getBytes(StandardCharsets.US_ASCII), "AES"),
                new IvParameterSpec(hex.substring(48).getBytes(StandardCharsets.US_ASCII)));
            byte[] plain = cipher.doFinal(Base64.decode(Arrays.copyOfRange(authentication, 73, authentication.length - 2), Base64.DEFAULT));
            byte[] text = "77;a;owner;phone;b;c;d;69;1.00;04;21;1;0;0;0;".getBytes(StandardCharsets.UTF_8);
            assertArrayEquals(ByteBuffer.allocate(4 + text.length + 3).order(ByteOrder.LITTLE_ENDIAN)
                .putInt(text.length).put(text).put(new byte[]{1, 2, 3}).array(), plain);
            for (boolean lock : new boolean[]{false, true}) {
                byte[] command = protocol.command(lock, 0);
                assertEquals(command.length - 6, ByteBuffer.wrap(command, 2, 4).order(ByteOrder.LITTLE_ENDIAN).getInt());
                byte[] expected = new byte[10];
                expected[0] = (byte) (lock ? 14 : 7);
                expected[9] = (byte) (lock ? 2 : 1);
                assertArrayEquals(expected, cipher.doFinal(Base64.decode(Arrays.copyOfRange(command, 6, command.length), Base64.DEFAULT)));
            }
            byte[] configuration = protocol.configuration(true, false, true, 9, 0);
            byte[] decoded = cipher.doFinal(Base64.decode(Arrays.copyOfRange(configuration, 6, configuration.length), Base64.DEFAULT));
            byte[] body = {0, 0, 0, 0, 0, 0, 0, 0, 3, 69, 100, 0, 4, 21, 1, 0, 1, 0};
            assertEquals(VehicleKeyProtocol.crc(body), decoded[0]);
            assertArrayEquals(body, Arrays.copyOfRange(decoded, 1, decoded.length));
        }
    }

    @Test public void passiveModeUsesTheAdvertisedProtocolAndRequiresAConfigurationAck() {
        assertArrayEquals(new byte[]{0, 0, 0, 0, 0, 0, 0, 0, 3, 56, (byte) 200, 0, 8, 16, 0, 1},
            VehicleKeyProtocol.configurationBody(false, true, false, 8, 0));
        assertArrayEquals(new byte[]{0, 0, 0, 0, 0, 0, 0, 0, 3, 69, 100, 0, 4, 21, 0, 0, 0, 0},
            VehicleKeyProtocol.configurationBody(false, false, true, 9, 0));
        assertTrue(VehicleKeyProtocol.acceptsConfiguration("2;00;3"));
        assertTrue(VehicleKeyProtocol.acceptsConfiguration("2;0;3"));
        assertFalse(VehicleKeyProtocol.acceptsConfiguration("2;01;3"));
        assertFalse(VehicleKeyProtocol.acceptsConfiguration("2;00;1"));
        assertTrue(VehicleKeyProtocol.isConfigurationReply("2;01;3"));
        assertFalse(VehicleKeyProtocol.isConfigurationReply("2;00;1"));
        assertTrue(VehicleKeyProtocol.acceptsConfiguration("2;3;0"));
        assertTrue(VehicleKeyProtocol.acceptsConfiguration("2;3;00"));
        assertFalse(VehicleKeyProtocol.acceptsConfiguration("2;3;1"));
        assertFalse(VehicleKeyProtocol.acceptsConfiguration("0;2"));
        assertFalse(VehicleKeyProtocol.acceptsConfiguration("2;1;0"));
    }

    @Test public void buffersFragmentsAndConfirmsOnlyTheMatchingActiveAction() throws Exception {
        var decoder = new VehicleKeyProtocol.Decoder();
        var frames = new ArrayList<VehicleKeyProtocol.Frame>();
        decoder.append(new byte[]{0, (byte) 0xaa, (byte) 0xac, 0, 0, 0, 2, 3}, frames::add);
        assertTrue(frames.isEmpty());
        decoder.append(new byte[]{0, 0, 0, 0, 1, 2, (byte) 0xaa, (byte) 0xac, 0, 0, 0, 2, 3, 0, 0, 0, 0, 0, 1}, frames::add);
        assertEquals(2, frames.size());
        assertTrue(frames.get(0).confirms(true));
        assertFalse(frames.get(0).confirms(false));
        assertFalse(frames.get(1).confirms(false));
    }
}
