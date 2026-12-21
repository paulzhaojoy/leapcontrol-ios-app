#include "VehicleSM.h"
#include <gmssl/mem.h>
#include <gmssl/oid.h>
#include <gmssl/sm2.h>
#include <gmssl/sm3.h>
#include <gmssl/sm4.h>
#include <gmssl/x509_cer.h>

bool lm_sm_peer(const uint8_t *der, size_t length, LMVehiclePoint *point) {
    X509_KEY parsed = {0};
    if (!der || !length || x509_cert_get_subject_public_key(der, length, &parsed) != 1 ||
        parsed.algor != OID_ec_public_key || parsed.algor_param != OID_sm2) return false;
    const SM2_Z256_POINT *peer = &parsed.u.sm2_key.public_key;
    return sm2_z256_point_is_at_infinity(peer) == 0 && sm2_z256_point_is_on_curve(peer) == 1 &&
        sm2_z256_point_to_uncompressed_octets(peer, point->bytes) == 1;
}

bool lm_sm_exchange(const LMVehiclePoint *point, uint8_t public_key[65], uint8_t shared[32]) {
    SM2_KEY local = {0}, peer = {0};
    // As on Android, the vehicle protocol uses a single point per side for both
    // agreement roles. Generate a new phone key for every connection.
    bool ok = sm2_z256_point_from_octets(&peer.public_key, point->bytes, 65) == 1 &&
        sm2_key_generate(&local) == 1 &&
        sm2_z256_point_to_uncompressed_octets(&local.public_key, public_key) == 1 &&
        sm2_key_exchange(1, &local, SM2_DEFAULT_ID, SM2_DEFAULT_ID_LENGTH,
            &peer, SM2_DEFAULT_ID, SM2_DEFAULT_ID_LENGTH, &local, point->bytes, NULL, 32, shared) == 1;
    gmssl_secure_clear(&local, sizeof(local));
    return ok;
}

void lm_sm_digest(const uint8_t *data, size_t length, uint8_t digest[32]) {
    SM3_CTX ctx;
    sm3_init(&ctx);
    sm3_update(&ctx, data, length);
    sm3_finish(&ctx, digest);
    gmssl_secure_clear(&ctx, sizeof(ctx));
}

bool lm_sm_crypt(bool encrypt, const void *key, const void *iv, const void *input,
                 size_t length, void *output, size_t capacity, size_t *written) {
    if (!input || !length || capacity < length || (encrypt && capacity - length < 16)) return false;
    SM4_KEY schedule;
    int result;
    if (encrypt) {
        sm4_set_encrypt_key(&schedule, key);
        result = sm4_cbc_padding_encrypt(&schedule, iv, input, length, output, written);
    } else {
        sm4_set_decrypt_key(&schedule, key);
        result = sm4_cbc_padding_decrypt(&schedule, iv, input, length, output, written);
    }
    gmssl_secure_clear(&schedule, sizeof(schedule));
    return result == 1;
}
