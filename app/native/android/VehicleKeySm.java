package com.leapmore.app;

import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import org.bouncycastle.asn1.ASN1ObjectIdentifier;
import org.bouncycastle.asn1.gm.GMNamedCurves;
import org.bouncycastle.asn1.gm.GMObjectIdentifiers;
import org.bouncycastle.asn1.x509.Certificate;
import org.bouncycastle.asn1.x9.X9ObjectIdentifiers;
import org.bouncycastle.crypto.InvalidCipherTextException;
import org.bouncycastle.crypto.agreement.SM2KeyExchange;
import org.bouncycastle.crypto.digests.SM3Digest;
import org.bouncycastle.crypto.engines.SM4Engine;
import org.bouncycastle.crypto.generators.ECKeyPairGenerator;
import org.bouncycastle.crypto.modes.CBCBlockCipher;
import org.bouncycastle.crypto.paddings.PaddedBufferedBlockCipher;
import org.bouncycastle.crypto.params.ECDomainParameters;
import org.bouncycastle.crypto.params.ECKeyGenerationParameters;
import org.bouncycastle.crypto.params.ECPrivateKeyParameters;
import org.bouncycastle.crypto.params.ECPublicKeyParameters;
import org.bouncycastle.crypto.params.KeyParameter;
import org.bouncycastle.crypto.params.ParametersWithID;
import org.bouncycastle.crypto.params.ParametersWithIV;
import org.bouncycastle.crypto.params.SM2KeyExchangePrivateParameters;
import org.bouncycastle.crypto.params.SM2KeyExchangePublicParameters;

final class VehicleKeySm {
    private static final ECDomainParameters DOMAIN = new ECDomainParameters(GMNamedCurves.getByOID(GMObjectIdentifiers.sm2p256v1));
    private static final byte[] AGREEMENT_ID = "1234567812345678".getBytes(StandardCharsets.US_ASCII);
    private static final String CERTIFICATE_START = "-----BEGIN CERTIFICATE-----";
    private static final String CERTIFICATE_END = "-----END CERTIFICATE-----";

    private VehicleKeySm() { }

    static ECPublicKeyParameters readPeerCertificate(String encoded) throws GeneralSecurityException {
        if (encoded.length() > 65_536) throw new GeneralSecurityException("Invalid SM2 certificate size");
        String body = encoded.trim();
        if (body.startsWith(CERTIFICATE_START) && body.endsWith(CERTIFICATE_END)) {
            body = body.substring(CERTIFICATE_START.length(), body.length() - CERTIFICATE_END.length());
        }
        try {
            var publicKey = Certificate.getInstance(Base64.decode(body, Base64.DEFAULT))
                .getSubjectPublicKeyInfo();
            var algorithm = publicKey.getAlgorithm();
            if (!X9ObjectIdentifiers.id_ecPublicKey.equals(algorithm.getAlgorithm())
                    || !GMObjectIdentifiers.sm2p256v1.equals(ASN1ObjectIdentifier.getInstance(algorithm.getParameters()))
                    || publicKey.getPublicKeyData().getPadBits() != 0) {
                throw new GeneralSecurityException("Expected an SM2 certificate");
            }
            // ECPublicKeyParameters also validates the point against the selected domain.
            return new ECPublicKeyParameters(DOMAIN.getCurve().decodePoint(publicKey.getPublicKeyData().getOctets()), DOMAIN);
        } catch (IllegalArgumentException | IllegalStateException ex) {
            throw new GeneralSecurityException("Invalid SM2 certificate", ex);
        }
    }

    record Exchange(byte[] publicPoint, byte[] shared) { }

    static Exchange newExchange(String certificate, SecureRandom random) throws GeneralSecurityException {
        var peer = readPeerCertificate(certificate);
        var generator = new ECKeyPairGenerator();
        generator.init(new ECKeyGenerationParameters(DOMAIN, random));
        var pair = generator.generateKeyPair();
        var privateKey = (ECPrivateKeyParameters) pair.getPrivate();
        var publicKey = (ECPublicKeyParameters) pair.getPublic();
        // Each side of this vehicle protocol supplies one point for both SM2 agreement roles.
        var exchange = new SM2KeyExchange();
        exchange.init(new ParametersWithID(new SM2KeyExchangePrivateParameters(true, privateKey, privateKey), AGREEMENT_ID));
        try {
            byte[] shared = exchange.calculateKey(256,
                new ParametersWithID(new SM2KeyExchangePublicParameters(peer, peer), AGREEMENT_ID));
            return new Exchange(publicKey.getQ().getEncoded(false), shared);
        } catch (IllegalArgumentException | IllegalStateException ex) {
            throw new GeneralSecurityException("SM2 key exchange failed", ex);
        }
    }

    static byte[] digest(byte[]... parts) {
        var digest = new SM3Digest();
        for (byte[] part : parts) digest.update(part, 0, part.length);
        byte[] hash = new byte[digest.getDigestSize()];
        digest.doFinal(hash, 0);
        return hash;
    }

    static byte[] crypt(boolean encrypt, byte[] input, byte[] key, byte[] iv) throws GeneralSecurityException {
        var cipher = new PaddedBufferedBlockCipher(CBCBlockCipher.newInstance(new SM4Engine()));
        cipher.init(encrypt, new ParametersWithIV(new KeyParameter(key), iv));
        byte[] output = new byte[cipher.getOutputSize(input.length)];
        try {
            int written = cipher.processBytes(input, 0, input.length, output, 0);
            return Arrays.copyOf(output, written + cipher.doFinal(output, written));
        } catch (InvalidCipherTextException | IllegalArgumentException ex) {
            throw new GeneralSecurityException("Invalid SM4 frame", ex);
        } finally {
            Arrays.fill(output, (byte) 0);
        }
    }
}
