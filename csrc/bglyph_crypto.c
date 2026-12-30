#if defined(__linux__) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif

#include <stdint.h>
#include <stddef.h>
#include <string.h>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <pthread.h>
#endif

#include "sodium.h"

/*
 * Global mutex serializing Argon2id key derivations so total concurrent KDF
 * memory consumption across threads is strictly bounded to <= 1 * max_mem_kib.
 */
#ifdef _WIN32
static INIT_ONCE g_kdf_once = INIT_ONCE_STATIC_INIT;
static CRITICAL_SECTION g_kdf_cs;

static BOOL CALLBACK init_kdf_cs_cb(PINIT_ONCE once, PVOID param, PVOID *ctx) {
    (void)once;
    (void)param;
    (void)ctx;
    InitializeCriticalSection(&g_kdf_cs);
    return TRUE;
}

static void bglyph_kdf_lock(void) {
    InitOnceExecuteOnce(&g_kdf_once, init_kdf_cs_cb, NULL, NULL);
    EnterCriticalSection(&g_kdf_cs);
}

static void bglyph_kdf_unlock(void) {
    LeaveCriticalSection(&g_kdf_cs);
}
#else
static pthread_mutex_t g_kdf_mutex = PTHREAD_MUTEX_INITIALIZER;

static void bglyph_kdf_lock(void) {
    (void)pthread_mutex_lock(&g_kdf_mutex);
}

static void bglyph_kdf_unlock(void) {
    (void)pthread_mutex_unlock(&g_kdf_mutex);
}
#endif

int32_t bglyph_crypto_init(void) {
    if (sodium_init() < 0) {
        return -1;
    }
    return 0;
}

int32_t bglyph_crypto_version(uint8_t *out_buf, size_t out_cap) {
    const char *ver = sodium_version_string();
    if (!ver || !out_buf || out_cap == 0) {
        return 0;
    }
    size_t len = strlen(ver);
    if (len > out_cap) {
        len = out_cap;
    }
    memcpy(out_buf, ver, len);
    return (int32_t)len;
}

void bglyph_crypto_memzero(uint8_t *buf_ptr, size_t buf_len) {
    if (buf_ptr != NULL && buf_len > 0) {
        sodium_memzero(buf_ptr, buf_len);
    }
}

int32_t bglyph_crypto_randombytes(uint8_t *out_ptr, size_t out_len) {
    if (sodium_init() < 0) {
        return -1;
    }
    if (out_len > 0 && out_ptr == NULL) {
        return -2;
    }
    if (out_len > 0) {
        randombytes_buf(out_ptr, out_len);
    }
    return 0;
}

int32_t bglyph_crypto_pwhash_argon2id13(
    const uint8_t *pass_ptr,
    size_t pass_len,
    const uint8_t *salt_ptr,
    size_t salt_len,
    uint64_t opslimit,
    uint64_t memlimit_bytes,
    uint8_t *out_key_ptr,
    size_t out_key_len
) {
    if (sodium_init() < 0) {
        return -1;
    }
    if (pass_ptr == NULL && pass_len > 0) {
        return -2;
    }
    if (salt_ptr == NULL || salt_len != crypto_pwhash_argon2id_SALTBYTES) {
        return -3;
    }
    if (out_key_ptr == NULL || out_key_len != crypto_aead_xchacha20poly1305_ietf_KEYBYTES) {
        return -4;
    }
    if (opslimit < crypto_pwhash_argon2id_OPSLIMIT_MIN ||
        opslimit > crypto_pwhash_argon2id_OPSLIMIT_MAX) {
        return -5;
    }
    if (memlimit_bytes < crypto_pwhash_argon2id_MEMLIMIT_MIN ||
        memlimit_bytes > (uint64_t)SIZE_MAX ||
        memlimit_bytes > (uint64_t)crypto_pwhash_argon2id_MEMLIMIT_MAX) {
        return -6;
    }

    bglyph_kdf_lock();
    int rc = crypto_pwhash(
        out_key_ptr,
        (unsigned long long)out_key_len,
        (const char *)(pass_ptr ? pass_ptr : (const uint8_t *)""),
        (unsigned long long)pass_len,
        salt_ptr,
        (unsigned long long)opslimit,
        (size_t)memlimit_bytes,
        crypto_pwhash_ALG_ARGON2ID13
    );
    bglyph_kdf_unlock();

    if (rc != 0) {
        sodium_memzero(out_key_ptr, out_key_len);
        return -7;
    }
    return 0;
}

int32_t bglyph_crypto_aead_xchacha20poly1305_seal(
    const uint8_t *key_ptr,
    size_t key_len,
    const uint8_t *nonce_ptr,
    size_t nonce_len,
    const uint8_t *aad_ptr,
    size_t aad_len,
    const uint8_t *plain_ptr,
    size_t plain_len,
    uint8_t *out_ct_ptr,
    size_t out_ct_len
) {
    if (sodium_init() < 0) {
        return -1;
    }
    if (key_ptr == NULL || key_len != crypto_aead_xchacha20poly1305_ietf_KEYBYTES) {
        return -2;
    }
    if (nonce_ptr == NULL || nonce_len != crypto_aead_xchacha20poly1305_ietf_NPUBBYTES) {
        return -3;
    }
    if ((aad_len > 0 && aad_ptr == NULL) || (plain_len > 0 && plain_ptr == NULL)) {
        return -4;
    }
    if (plain_len > SIZE_MAX - crypto_aead_xchacha20poly1305_ietf_ABYTES) {
        return -5;
    }
    size_t expected_ct_len = plain_len + crypto_aead_xchacha20poly1305_ietf_ABYTES;
    if (out_ct_ptr == NULL || out_ct_len != expected_ct_len) {
        return -6;
    }

    unsigned long long written = 0;
    int rc = crypto_aead_xchacha20poly1305_ietf_encrypt(
        out_ct_ptr,
        &written,
        plain_ptr,
        (unsigned long long)plain_len,
        aad_ptr,
        (unsigned long long)aad_len,
        NULL,
        nonce_ptr,
        key_ptr
    );
    if (rc != 0 || written != (unsigned long long)expected_ct_len) {
        sodium_memzero(out_ct_ptr, out_ct_len);
        return -7;
    }
    return 0;
}

int32_t bglyph_crypto_aead_xchacha20poly1305_open(
    const uint8_t *key_ptr,
    size_t key_len,
    const uint8_t *nonce_ptr,
    size_t nonce_len,
    const uint8_t *aad_ptr,
    size_t aad_len,
    const uint8_t *ct_ptr,
    size_t ct_len,
    uint8_t *out_plain_ptr,
    size_t out_plain_len
) {
    if (sodium_init() < 0) {
        return -1;
    }
    if (key_ptr == NULL || key_len != crypto_aead_xchacha20poly1305_ietf_KEYBYTES) {
        return -2;
    }
    if (nonce_ptr == NULL || nonce_len != crypto_aead_xchacha20poly1305_ietf_NPUBBYTES) {
        return -3;
    }
    if (aad_len > 0 && aad_ptr == NULL) {
        return -4;
    }
    if (ct_ptr == NULL || ct_len < crypto_aead_xchacha20poly1305_ietf_ABYTES) {
        return -5;
    }
    size_t expected_plain_len = ct_len - crypto_aead_xchacha20poly1305_ietf_ABYTES;
    if ((expected_plain_len > 0 && out_plain_ptr == NULL) || out_plain_len != expected_plain_len) {
        return -6;
    }

    unsigned long long written = 0;
    int rc = crypto_aead_xchacha20poly1305_ietf_decrypt(
        out_plain_ptr,
        &written,
        NULL,
        ct_ptr,
        (unsigned long long)ct_len,
        aad_ptr,
        (unsigned long long)aad_len,
        nonce_ptr,
        key_ptr
    );
    if (rc != 0 || written != (unsigned long long)expected_plain_len) {
        if (out_plain_ptr != NULL && out_plain_len > 0) {
            sodium_memzero(out_plain_ptr, out_plain_len);
        }
        return -10; /* Authentication failed or ciphertext corrupted */
    }
    return 0;
}
