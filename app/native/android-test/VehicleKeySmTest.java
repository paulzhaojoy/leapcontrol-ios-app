package com.leapmore.app;

import static org.junit.Assert.*;

import android.util.Base64;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import com.leapmore.app.VehicleKeyProtocol.Zone;
import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.Date;
import org.bouncycastle.asn1.ASN1Encodable;
import org.bouncycastle.asn1.ASN1Integer;
import org.bouncycastle.asn1.DERBitString;
import org.bouncycastle.asn1.DERSequence;
import org.bouncycastle.asn1.gm.GMNamedCurves;
import org.bouncycastle.asn1.gm.GMObjectIdentifiers;
import org.bouncycastle.asn1.x500.X500Name;
import org.bouncycastle.asn1.x509.AlgorithmIdentifier;
import org.bouncycastle.asn1.x509.SubjectPublicKeyInfo;
import org.bouncycastle.asn1.x509.Time;
import org.bouncycastle.asn1.x509.V3TBSCertificateGenerator;
import org.bouncycastle.asn1.x9.X9ObjectIdentifiers;
import org.bouncycastle.crypto.agreement.SM2KeyExchange;
import org.bouncycastle.crypto.params.ECDomainParameters;
import org.bouncycastle.crypto.params.ECPrivateKeyParameters;
import org.bouncycastle.crypto.params.ECPublicKeyParameters;
import org.bouncycastle.crypto.params.ParametersWithID;
import org.bouncycastle.crypto.params.SM2KeyExchangePrivateParameters;
import org.bouncycastle.crypto.params.SM2KeyExchangePublicParameters;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class VehicleKeySmTest {
    private static final String VIN = "TEST0000000000000";
    private static final String CARD = "12345".repeat(16);
    private static final ECDomainParameters DOMAIN = new ECDomainParameters(GMNamedCurves.getByName("sm2p256v1"));
    private static final BigInteger TEST_PEER_SCALAR = BigInteger.valueOf(7);
    private static final byte[] ID = "1234567812345678".getBytes(StandardCharsets.US_ASCII);

    private static String certificate(boolean sm) throws Exception {
        var subject = new X500Name("CN=Synthetic Vehicle");
        var signature = new AlgorithmIdentifier(GMObjectIdentifiers.sm2sign_with_sm3);
        var parameters = sm ? GMObjectIdentifiers.sm2p256v1 : X9ObjectIdentifiers.prime256v1;
        var point = DOMAIN.getG().multiply(TEST_PEER_SCALAR).getEncoded(false);
        var tbs = new V3TBSCertificateGenerator();
        tbs.setSerialNumber(new ASN1Integer(1L));
        tbs.setIssuer(subject);
        tbs.setSubject(subject);
        tbs.setSignature(signature);
        tbs.setStartDate(new Time(new Date(1_700_000_000_000L)));
        tbs.setEndDate(new Time(new Date(2_000_000_000_000L)));
        tbs.setSubjectPublicKeyInfo(new SubjectPublicKeyInfo(
            new AlgorithmIdentifier(X9ObjectIdentifiers.id_ecPublicKey, parameters), point));
        // The tests exercise parsing and the session with a synthetic peer, without any live credentials.
        var der = new DERSequence(new ASN1Encodable[]{
            tbs.generateTBSCertificate(), signature, new DERBitString(new byte[]{1})
        });
        return Base64.encodeToString(der.getEncoded(), Base64.NO_WRAP);
    }

    @Test public void smKeyEnrollmentKeepsTypeAndRejectsOtherCurves() throws Exception {
        String certificate = certificate(true);
        var pending = new VehicleKeyConnection.Credential(VIN, "driver", "phone", "12:34:56:78:9A:BC",
            certificate, CARD, "a;driver;phone;b;c;d", "AQID", true, 9,
            false, false, 0L, true, VehicleKeyProtocol.SM, Zone.DEFAULT, Zone.DEFAULT, null, false);
        pending.validate();
        var restored = VehicleKeyConnection.Credential.decode(pending.encode());
        assertEquals(VehicleKeyProtocol.SM, restored.withMinor(8).confirmed(Zone.DEFAULT).keyType());
        assertTrue(restored.waitForVehicle());
        assertThrows(GeneralSecurityException.class, () -> VehicleKeySm.readPeerCertificate(certificate(false)));
        assertThrows(GeneralSecurityException.class, () -> VehicleKeySm.readPeerCertificate("AQID"));
    }

    @Test public void smSessionAuthenticatesAgainstASyntheticResponder() throws Exception {
        try (var phone = new VehicleKeyProtocol(VIN, certificate(true), CARD, VehicleKeyProtocol.SM)) {
            byte[] frame = phone.authenticate("a;driver;phone;b;c;d", "AQID", "driver", "phone", true, 77);
            assertArrayEquals(new byte[]{(byte) 0xaa, (byte) 0xae}, Arrays.copyOf(frame, 2));
            assertEquals(frame.length - 4, ByteBuffer.wrap(frame, 2, 2).order(ByteOrder.LITTLE_ENDIAN).getShort());
            var phonePoint = DOMAIN.getCurve().decodePoint(Arrays.copyOfRange(frame, 8, 73));
            var phonePublic = new ECPublicKeyParameters(phonePoint, DOMAIN);
            var responder = new SM2KeyExchange();
            var responderPrivate = new ECPrivateKeyParameters(TEST_PEER_SCALAR, DOMAIN);
            responder.init(new ParametersWithID(new SM2KeyExchangePrivateParameters(false, responderPrivate, responderPrivate), ID));
            byte[] sessionSecret = responder.calculateKey(256,
                new ParametersWithID(new SM2KeyExchangePublicParameters(phonePublic, phonePublic), ID));
            byte[] digest = VehicleKeySm.digest("12345".getBytes(StandardCharsets.US_ASCII), sessionSecret);
            var hex = new StringBuilder();
            for (byte b : digest) hex.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
            byte[] key = hex.substring(0, 16).getBytes(StandardCharsets.US_ASCII);
            byte[] iv = hex.substring(48, 64).getBytes(StandardCharsets.US_ASCII);
            byte[] auth = VehicleKeySm.crypt(false, Base64.decode(Arrays.copyOfRange(frame, 73, frame.length - 2), Base64.DEFAULT), key, iv);
            var decoded = ByteBuffer.wrap(auth).order(ByteOrder.LITTLE_ENDIAN);
            byte[] request = new byte[decoded.getInt()];
            decoded.get(request);
            assertTrue(new String(request, StandardCharsets.UTF_8).startsWith("77;a;driver;phone;"));
            byte[] status = VehicleKeySm.crypt(true, "0;fixture;".getBytes(StandardCharsets.UTF_8), key, iv);
            assertEquals("0;fixture;", phone.response(Base64.encode(status, Base64.NO_WRAP)));
        }
    }
}
