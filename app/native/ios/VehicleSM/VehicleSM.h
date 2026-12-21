#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

typedef struct { uint8_t bytes[65]; } LMVehiclePoint;
bool lm_sm_peer(const uint8_t *der, size_t length, LMVehiclePoint *point);
bool lm_sm_exchange(const LMVehiclePoint *point, uint8_t public_key[65], uint8_t shared[32]);
void lm_sm_digest(const uint8_t *data, size_t length, uint8_t digest[32]);
bool lm_sm_crypt(bool encrypt, const void *key, const void *iv, const void *input,
                 size_t length, void *output, size_t capacity, size_t *written);
