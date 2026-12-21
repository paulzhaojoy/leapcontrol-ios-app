import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.Security;
import java.util.Arrays;
import java.util.Base64;
import java.util.HexFormat;
import javax.crypto.Cipher;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.bouncycastle.asn1.gm.GMNamedCurves;
import org.bouncycastle.crypto.agreement.SM2KeyExchange;
import org.bouncycastle.crypto.params.*;
import org.bouncycastle.jce.provider.BouncyCastleProvider;

// Independent responder for the same synthetic vehicle as Android's VehicleKeySmTest.
public class Peer {
    public static void main(String[] args) throws Exception {
        Security.addProvider(new BouncyCastleProvider());
        var auth = Base64.getDecoder().decode(args[0]);
        var domain = new ECDomainParameters(GMNamedCurves.getByName("sm2p256v1"));
        var local = new ECPrivateKeyParameters(BigInteger.valueOf(7), domain);
        var phone = new ECPublicKeyParameters(domain.getCurve().decodePoint(Arrays.copyOfRange(auth, 8, 73)), domain);
        var id = "1234567812345678".getBytes(StandardCharsets.US_ASCII);
        var responder = new SM2KeyExchange();
        responder.init(new ParametersWithID(new SM2KeyExchangePrivateParameters(false, local, local), id));
        var shared = responder.calculateKey(256, new ParametersWithID(new SM2KeyExchangePublicParameters(phone, phone), id));
        var digest = MessageDigest.getInstance("SM3", "BC");
        digest.update(auth, 4, 4);
        var selector = digest.digest(new StringBuilder("TEST0000000000000").reverse().toString().getBytes(StandardCharsets.US_ASCII));
        digest.update(String.format(java.util.Locale.ROOT, "%05d", (selector[0] & 255) >> 4).getBytes(StandardCharsets.US_ASCII));
        var hex = HexFormat.of().formatHex(digest.digest(shared));
        var key = new SecretKeySpec(hex.substring(0, 16).getBytes(StandardCharsets.US_ASCII), "SM4");
        var iv = new IvParameterSpec(hex.substring(48).getBytes(StandardCharsets.US_ASCII));
        var cipher = Cipher.getInstance("SM4/CBC/PKCS7Padding", "BC");
        cipher.init(Cipher.DECRYPT_MODE, key, iv);
        var text = "77;a;driver;phone;b;c;d;69;1.00;04;21;1;0;0;0;".getBytes(StandardCharsets.US_ASCII);
        var expected = ByteBuffer.allocate(text.length + 7).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(text.length).put(text).put(new byte[]{1,2,3}).array();
        var actual = cipher.doFinal(Base64.getDecoder().decode(Arrays.copyOfRange(auth, 73, auth.length - 2)));
        if (!Arrays.equals(actual, expected)) throw new AssertionError("Incorrect authentication");
        var config = Base64.getDecoder().decode(args[1]);
        var settings = cipher.doFinal(Base64.getDecoder().decode(Arrays.copyOfRange(config, 6, config.length)));
        if (settings.length != 19 || settings[9] != 3 || settings[13] != 7) throw new AssertionError("Incorrect zone");
        cipher.init(Cipher.ENCRYPT_MODE, key, iv);
        System.out.print(Base64.getEncoder().encodeToString(cipher.doFinal("0;fixture;".getBytes(StandardCharsets.US_ASCII))));
    }
}
