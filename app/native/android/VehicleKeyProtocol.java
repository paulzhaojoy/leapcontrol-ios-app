package com.leapmore.app;

import android.util.Base64;
import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.AlgorithmParameters;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class VehicleKeyProtocol implements AutoCloseable {
    static final int ECC = 0;
    static final int SM = 1;
    enum Zone {
        DEFAULT("default"), NEAR("near"), FAR("far");

        final String value;
        Zone(String value) { this.value = value; }

        static Zone parse(String value) {
            for (Zone zone : values()) if (zone.value.equals(value)) return zone;
            return null;
        }

        int distance(boolean modernCar) {
            return switch (this) {
                case NEAR -> 4;
                case FAR -> 7;
                case DEFAULT -> modernCar ? 4 : 8;
            };
        }
    }
    private static final int MAX_FRAME = 65539;
    private static final byte START = (byte) 0xaa;
    private final int identifier = new SecureRandom().nextInt();
    private final byte[] publicKey = new byte[65];
    private final byte[] key;
    private final byte[] iv;
    private final int keyType;
    private boolean closed;

    VehicleKeyProtocol(String vin, String peerKey, String passwordCard) throws GeneralSecurityException {
        this(vin, peerKey, passwordCard, ECC);
    }

    VehicleKeyProtocol(String vin, String peerKey, String passwordCard, int keyType) throws GeneralSecurityException {
        if (!supports(keyType) || !passwordCard.matches("[\\x20-\\x7E]{80,4096}")) {
            throw new GeneralSecurityException("Invalid certificate");
        }
        this.keyType = keyType;
        byte[] shared;
        if (keyType == SM) {
            var sm = VehicleKeySm.newExchange(peerKey, new SecureRandom());
            System.arraycopy(sm.publicPoint(), 0, publicKey, 0, publicKey.length);
            shared = sm.shared();
        } else {
            shared = agreeEcc(peerKey);
        }
        byte[] selector = digest(buffer(4).putInt(identifier).array(),
            new StringBuilder(vin).reverse().toString().getBytes(StandardCharsets.US_ASCII));
        int cardOffset = ((selector[0] & 255) >>> 4) * 5;
        byte[] card = passwordCard.substring(cardOffset, cardOffset + 5).getBytes(StandardCharsets.US_ASCII);
        byte[] hash = null;
        try {
            hash = digest(card, shared);
            key = hexBytes(hash, 0);
            iv = hexBytes(hash, 24);
        } finally {
            Arrays.fill(shared, (byte) 0);
            Arrays.fill(selector, (byte) 0);
            Arrays.fill(card, (byte) 0);
            if (hash != null) Arrays.fill(hash, (byte) 0);
        }
    }

    static boolean supports(int keyType) {
        return keyType == ECC || keyType == SM;
    }

    private byte[] agreeEcc(String peerKey) throws GeneralSecurityException {
        if (peerKey.length() > 128) throw new GeneralSecurityException("Invalid certificate");
        byte[] peer = Base64.decode(peerKey, Base64.DEFAULT);
        if (peer.length != 65 || peer[0] != 4) {
            throw new GeneralSecurityException("Invalid certificate");
        }
        var curve = new ECGenParameterSpec("secp256r1");
        var parameters = AlgorithmParameters.getInstance("EC");
        parameters.init(curve);
        var x = new BigInteger(1, Arrays.copyOfRange(peer, 1, 33));
        var y = new BigInteger(1, Arrays.copyOfRange(peer, 33, 65));
        var factory = KeyFactory.getInstance("EC");
        var remote = factory.generatePublic(new ECPublicKeySpec(new ECPoint(x, y), parameters.getParameterSpec(ECParameterSpec.class)));
        var generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(curve);
        var local = generator.generateKeyPair();
        ECPoint point = ((ECPublicKey) local.getPublic()).getW();
        publicKey[0] = 4;
        coordinate(point.getAffineX(), 1);
        coordinate(point.getAffineY(), 33);
        var agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(local.getPrivate());
        agreement.doPhase(remote, true);
        return agreement.generateSecret();
    }

    private byte[] digest(byte[]... parts) throws GeneralSecurityException {
        if (keyType == SM) return VehicleKeySm.digest(parts);
        var digest = MessageDigest.getInstance("SHA-256");
        for (byte[] part : parts) digest.update(part);
        return digest.digest();
    }

    private void coordinate(BigInteger value, int offset) {
        byte[] bytes = value.toByteArray();
        int length = Math.min(bytes.length, 32);
        System.arraycopy(bytes, bytes.length - length, publicKey, offset + 32 - length, length);
    }

    private static byte[] hexBytes(byte[] hash, int offset) {
        byte[] alphabet = "0123456789abcdef".getBytes(StandardCharsets.US_ASCII);
        byte[] bytes = new byte[16];
        for (int i = 0; i < 8; i++) {
            int value = hash[offset + i] & 255;
            bytes[2 * i] = alphabet[value >>> 4];
            bytes[2 * i + 1] = alphabet[value & 15];
        }
        return bytes;
    }

    byte[] authenticate(String template, String signature, String account, String device, boolean modernCar, long seconds)
            throws GeneralSecurityException {
        return authenticate(template, signature, account, device, modernCar, false, false, 9, seconds);
    }

    byte[] authenticate(String template, String signature, String account, String device, boolean modernCar,
                        boolean passiveUnlock, boolean passiveLock, long seconds) throws GeneralSecurityException {
        return authenticate(template, signature, account, device, modernCar, passiveUnlock, passiveLock, 9, seconds);
    }

    byte[] authenticate(String template, String signature, String account, String device, boolean modernCar,
                        boolean passiveUnlock, boolean passiveLock, int minor, long seconds) throws GeneralSecurityException {
        return authenticate(template, signature, account, device, modernCar, passiveUnlock, passiveLock, Zone.DEFAULT, minor, seconds);
    }

    byte[] authenticate(String template, String signature, String account, String device, boolean modernCar,
                        boolean passiveUnlock, boolean passiveLock, Zone zone, long seconds) throws GeneralSecurityException {
        return authenticate(template, signature, account, device, modernCar, passiveUnlock, passiveLock, zone, 9, seconds);
    }

    byte[] authenticate(String template, String signature, String account, String device, boolean modernCar,
                        boolean passiveUnlock, boolean passiveLock, Zone zone, int minor, long seconds) throws GeneralSecurityException {
        return authenticate(template, signature, account, device, modernCar, passiveUnlock, passiveLock, zone, minor, null, seconds);
    }

    /// 校验云端按 VIN 下发的标定串并按感应区档位应用：距离基准;系数;解锁标定;闭锁标定。
    /// 默认档保留云端解锁标定，较近/较远档用官方档位值（04/07）。非法或缺失返回 null。
    static String calibrationText(String cloud, Zone zone) {
        if (cloud == null || cloud.isEmpty()) return null;
        String[] parts = cloud.split(";", -1);
        if (parts.length != 4) return null;
        try {
            int distance = Integer.parseInt(parts[0]);
            double coefficient = Double.parseDouble(parts[1]);
            int unlock = Integer.parseInt(parts[2]);
            int lock = Integer.parseInt(parts[3]);
            if (distance <= 0 || distance > 255 || coefficient <= 0 || coefficient * 100 > 65535
                    || unlock < 0 || unlock > 255 || lock < 0 || lock > 255) return null;
        } catch (NumberFormatException ignored) { return null; }
        String[] applied = parts.clone();
        if (zone == Zone.NEAR) applied[2] = "04";
        else if (zone == Zone.FAR) applied[2] = "07";
        return String.join(";", applied);
    }

    byte[] authenticate(String template, String signature, String account, String device, boolean modernCar,
                        boolean passiveUnlock, boolean passiveLock, Zone zone, int minor, String cloudCalibration,
                        long seconds) throws GeneralSecurityException {
        if (template.length() > 4096 || signature.length() > 4096) throw new GeneralSecurityException("Certificate too large");
        String[] fields = template.split(";", -1);
        if (fields.length < 6 || account.contains(";") || device.contains(";")) {
            throw new GeneralSecurityException("Invalid certificate identity");
        }
        // 官方 1.22.66 口径：保留完整 plainText，只替换账号与设备号。
        fields[1] = account;
        fields[2] = device;
        String appliedCalibration = calibrationText(cloudCalibration, zone);
        String calibration = appliedCalibration != null ? appliedCalibration
            : (modernCar ? "69;1.00;0" : "56;2.00;0")
                + zone.distance(modernCar) + (modernCar ? ";21" : ";16");
        StringBuilder text = new StringBuilder().append(seconds).append(';').append(String.join(";", fields))
            .append(';').append(calibration).append(';');
        if (minor >= 9) {
            text.append('1').append(';').append(flag(passiveLock)).append(';').append(flag(passiveUnlock)).append(";1;");
        } else {
            text.append(flag(passiveUnlock)).append(';').append(flag(passiveLock)).append(';');
        }
        byte[] body = text.toString().getBytes(StandardCharsets.UTF_8);
        byte[] proof = Base64.decode(signature, Base64.DEFAULT);
        if (proof.length == 0) throw new GeneralSecurityException("Missing certificate proof");
        byte[] plain = buffer(4 + body.length + proof.length).putInt(body.length).put(body).put(proof).array();
        byte[] encrypted = encrypt(plain);
        Arrays.fill(body, (byte) 0);
        Arrays.fill(proof, (byte) 0);
        int size = 4 + publicKey.length + encrypted.length + 2;
        if (size > 65535) throw new GeneralSecurityException("Certificate too large");
        return buffer(4 + size).put(START).put((byte) 0xae).putShort((short) size)
            .putInt(identifier).put(publicKey).put(encrypted).put((byte) 1).put((byte) 9).array();
    }

    byte[] command(boolean lock, long seconds) throws GeneralSecurityException {
        byte[] body = buffer(9).putLong(seconds).put((byte) (lock ? 2 : 1)).array();
        return businessFrame(body);
    }

    byte[] configuration(boolean unlock, boolean lock, boolean modernCar, int minor, long seconds)
            throws GeneralSecurityException {
        return configuration(unlock, lock, modernCar, minor, Zone.DEFAULT, seconds);
    }

    byte[] configuration(boolean unlock, boolean lock, boolean modernCar, int minor, Zone zone, long seconds)
            throws GeneralSecurityException {
        return businessFrame(configurationBody(unlock, lock, modernCar, minor, zone, seconds));
    }

    static byte[] configurationBody(boolean unlock, boolean lock, boolean modernCar, int minor, long seconds) {
        return configurationBody(unlock, lock, modernCar, minor, Zone.DEFAULT, seconds);
    }

    static byte[] configurationBody(boolean unlock, boolean lock, boolean modernCar, int minor, Zone zone, long seconds) {
        ByteBuffer body = buffer(minor < 9 ? 16 : 18).putLong(seconds).put((byte) 3);
        body.put((byte) (modernCar ? 69 : 56)).putShort((short) (modernCar ? 100 : 200))
            .put((byte) zone.distance(modernCar)).put((byte) (modernCar ? 21 : 16));
        if (minor < 9) body.put(flag(unlock)).put(flag(lock));
        else body.put((byte) 1).put(flag(lock)).put(flag(unlock)).put((byte) 1);
        return body.array();
    }

    private static byte flag(boolean value) { return (byte) (value ? 1 : 0); }

    // 实车配置回执为 `2;<结果码>;<命令号>`，配置命令号是 3，成功结果码是 `0`/`00`（如 `2;00;3`）。
    // 兼容早期文档口径 `2;3;0` / `2;3;00`。
    static boolean acceptsConfiguration(String response) {
        String[] fields = response.split(";", -1);
        if (fields.length < 3 || !fields[0].equals("2")) return false;
        if (fields[2].equals("3")) return fields[1].equals("0") || fields[1].equals("00");
        return fields[1].equals("3") && (fields[2].equals("0") || fields[2].equals("00"));
    }

    static boolean isConfigurationReply(String response) {
        String[] fields = response.split(";", -1);
        return fields.length >= 3 && fields[0].equals("2") &&
            (fields[2].equals("3") || fields[1].equals("3"));
    }

    private byte[] businessFrame(byte[] body) throws GeneralSecurityException {
        byte[] encrypted = encrypt(buffer(body.length + 1).put(crc(body)).put(body).array());
        return buffer(6 + encrypted.length).put(START).put((byte) 0xab).putInt(encrypted.length).put(encrypted).array();
    }

    private byte[] encrypt(byte[] plain) throws GeneralSecurityException {
        try { return Base64.encode(crypt(true, plain), Base64.NO_WRAP); }
        finally { Arrays.fill(plain, (byte) 0); }
    }

    String response(byte[] payload) throws GeneralSecurityException {
        byte[] plain = crypt(false, Base64.decode(payload, Base64.DEFAULT));
        try { return new String(plain, StandardCharsets.UTF_8); }
        finally { Arrays.fill(plain, (byte) 0); }
    }

    private byte[] crypt(boolean encrypt, byte[] input) throws GeneralSecurityException {
        if (closed) throw new GeneralSecurityException("Closed session");
        if (keyType == SM) return VehicleKeySm.crypt(encrypt, input, key, iv);
        Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
        cipher.init(encrypt ? Cipher.ENCRYPT_MODE : Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new IvParameterSpec(iv));
        return cipher.doFinal(input);
    }

    @Override public void close() {
        closed = true;
        Arrays.fill(key, (byte) 0);
        Arrays.fill(iv, (byte) 0);
    }

    private static ByteBuffer buffer(int capacity) {
        return ByteBuffer.allocate(capacity).order(ByteOrder.LITTLE_ENDIAN);
    }

    static byte crc(byte[] bytes) {
        int result = 0;
        for (byte next : bytes) {
            result ^= next & 255;
            for (int bit = 0; bit < 8; bit++) {
                result = ((result << 1) ^ ((result & 0x80) == 0 ? 0 : 0x07)) & 255;
            }
        }
        return (byte) result;
    }

    record Frame(int event, byte[] payload, byte[] raw) {
        boolean confirms(boolean lock) {
            return event == 2 && payload.length >= 3 && payload[1] == 1 && payload[2] == (lock ? 2 : 1);
        }
    }

    interface Receiver { void receive(Frame frame) throws GeneralSecurityException; }

    static final class Decoder {
        private final ByteBuffer pending = buffer(MAX_FRAME + 512);
        void append(byte[] bytes, Receiver receiver) throws GeneralSecurityException {
            if (bytes.length > 512 || bytes.length > pending.remaining()) throw new GeneralSecurityException("Invalid frame length");
            pending.put(bytes).flip();
            while (pending.remaining() >= 2) {
                int start = pending.position();
                int type = pending.get(start + 1) & 255;
                if (pending.get(start) != START || (type != 0xab && type != 0xac)) {
                    pending.position(start + 1);
                    continue;
                }
                int header = type == 0xab ? 6 : 10;
                if (pending.remaining() < header) break;
                // 两个官方实现口径不同：壹跑按 4 字节小端声明长度，lingpao 按 2 字节。
                // 事件帧只取低 2 字节即可兼容两者（拒绝帧 payload 恒 < 65535）；加密帧仍按 4 字节。
                int size = type == 0xab
                    ? pending.getInt(start + header - 4)
                    : ((pending.get(start + header - 4) & 255) | ((pending.get(start + header - 3) & 255) << 8));
                if (size <= 0 || size > MAX_FRAME - header) {
                    pending.position(start + 1);
                    continue;
                }
                if (pending.remaining() < header + size) break;
                // 事件类型位置两家口径不同：壹跑在 bytes[5]，lingpao 在 payload[0]（bytes[10]）。
                int event = -1;
                if (type == 0xac) {
                    int at5 = pending.get(start + 5) & 255;
                    int at10 = pending.get(start + header) & 255;
                    // 官方 AA AC 的 messageType 在 bytes[5]：1=错误应答、2=解闭锁、3=区域事件。
                    // payload[0] 是 CRC8，不能当事件类型；仅非 1/2/3 时回退到 lingpao 口径。
                    event = (at5 >= 1 && at5 <= 3) ? at5 : at10;
                }
                byte[] payload = new byte[size];
                pending.position(start + header);
                pending.get(payload);
                byte[] raw = new byte[header + size];
                pending.position(start);
                pending.get(raw);
                receiver.receive(new Frame(event, payload, raw));
            }
            pending.compact();
        }
    }
}
