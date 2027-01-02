/*!
 * BloodyGlyphantom Reference Browser Unlocker (bgat-unlocker.js)
 * SPDX-License-Identifier: Zlib
 *
 * Zero-dependency, 100% client-side reader and passphrase unlocker for
 * BloodyGlyphantom BGAT v1 and BGAT v2 attachments embedded inside static
 * TrueType (.ttf) and W3C WOFF 2.0 (.woff2) font files.
 *
 * Compatible with:
 *   - Classic <script src="./bgat-unlocker.js"></script> (including offline file://)
 *   - Web Workers and modern ES bundlers / CommonJS / Node.js 18+
 *
 * Cryptographic & container specifications match BloodyGlyphantom (bglyph):
 *   - Passphrase normalization: Unicode NFC UTF-8 (1..1024 bytes; preserves spaces, case, width)
 *   - KDF: Argon2id v1.3 (RFC 9106 / libsodium crypto_pwhash_ALG_ARGON2ID13)
 *   - AEAD: XChaCha20-Poly1305 IETF (libsodium crypto_aead_xchacha20poly1305_ietf)
 *   - Integrity: Inner BGP2 frame SHA-256 + canonical BGAT v2 AAD
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.BgatUnlocker = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_LIMITS = Object.freeze({
    maxFontTables: 256,
    maxAttachments: 256,
    maxIndexBytes: 1024 * 1024, // 1 MiB
    maxSingleBytes: 64 * 1024 * 1024, // 64 MiB plaintext
    maxTotalBytes: 256 * 1024 * 1024, // 256 MiB plaintext
    maxWoff2DecompressedBytes: 512 * 1024 * 1024, // 512 MiB
    maxKdfOps: 6, // hard cap 16
    maxKdfMemKib: 262144 // 256 MiB (hard cap 524288 = 512 MiB)
  });

  const INNER_HEADER_FIXED_BYTES = 46; // 4 ("BGP2") + 2 (name_len) + 8 (plain_len) + 32 (sha256)
  const AEAD_TAG_BYTES = 16;
  const MIN_CIPHERTEXT_BYTES = 63; // 46 + 1 + 0 + 16
  const MAX_CIPHERTEXT_OVERHEAD_BYTES = 317; // 46 + 255 + 16
  const MAX_PASSPHRASE_UTF8_BYTES = 1024;

  const MESSAGES = {
    EMPTY_PASSPHRASE: {
      en: "Passphrase must not be empty.",
      ja: "パスフレーズが空です。保護項目には 1 文字以上のパスフレーズを入力してください。"
    },
    PASSPHRASE_TOO_LONG: {
      en: "Passphrase exceeds the 1,024 UTF-8 byte limit after Unicode NFC normalization.",
      ja: "パスフレーズが上限（Unicode NFC 正規化後 1,024 UTF-8 バイト）を超えています。"
    },
    PASSPHRASE_REQUIRED: {
      en: "A passphrase is required to unlock this protected attachment.",
      ja: "この保護添付を解錠するにはパスフレーズの入力が必要です。"
    },
    ATTACHMENT_AUTH_FAILED: {
      en: "Incorrect passphrase or corrupted attachment data.",
      ja: "パスフレーズが違うか、データが破損しています。"
    },
    ATTACHMENT_DIGEST_MISMATCH: {
      en: "Attachment SHA-256 digest mismatch (corrupted font payload).",
      ja: "添付データの SHA-256 ハッシュが一致しません（データ破損の可能性があります）。"
    },
    KDF_LIMIT_EXCEEDED: {
      en: "Font KDF cost parameters exceed configured safety limits.",
      ja: "フォント内の鍵導出（KDF）コスト設定が安全上限を超えています。"
    },
    UNSUPPORTED_KDF_PARAMS: {
      en: "Unsupported KDF algorithm or parallelism in BGAT v2 entry.",
      ja: "未対応の鍵導出方式または並列度パラメータです。"
    },
    UNSUPPORTED_AEAD_PARAMS: {
      en: "Unsupported AEAD cipher or nonce length in BGAT v2 entry.",
      ja: "未対応の認証付き暗号方式またはナンス長です。"
    },
    UNSUPPORTED_BGAT_VERSION: {
      en: "Unsupported BGAT attachment table version.",
      ja: "未対応の BGAT 添付テーブルバージョンです。"
    },
    UNKNOWN_BGAT_FORMAT: {
      en: "Font contains an unrecognized BGAT table header.",
      ja: "本ツール形式ではない未知の BGAT テーブルです。"
    },
    CORRUPT_BGAT_TABLE: {
      en: "Corrupt BGAT attachment table structure.",
      ja: "BGAT 添付テーブルの構造が破損しています。"
    },
    CORRUPT_FONT_CONTAINER: {
      en: "Corrupt or truncated font container (.ttf / .woff2).",
      ja: "フォントファイル（.ttf / .woff2）が破損または途中で切れています。"
    },
    UNSUPPORTED_FONT_FORMAT: {
      en: "Unsupported font container format (expected static TrueType .ttf or WOFF 2.0 .woff2).",
      ja: "未対応のフォント形式です（静的 TrueType .ttf または WOFF 2.0 .woff2 を指定してください）。"
    },
    ATTACHMENT_LIMIT_EXCEEDED: {
      en: "Font or attachment exceeds configured byte/count safety limits.",
      ja: "フォントまたは添付データのサイズが安全上限を超えています。"
    },
    UNKNOWN_ATTACHMENT_ID: {
      en: "Requested attachment ID was not found in this font.",
      ja: "指定された添付 ID はこのフォント内に存在しません。"
    },
    NO_ATTACHMENTS_PRESENT: {
      en: "This font does not contain a BGAT attachment table.",
      ja: "このフォントには添付ファイル（BGAT テーブル）が含まれていません。"
    },
    INVALID_ATTACHMENT_NAME: {
      en: "Invalid or unsafe stored attachment filename.",
      ja: "格納ファイル名が不正または安全ではありません。"
    },
    DUPLICATE_ATTACHMENT_NAME: {
      en: "Attachment filenames collide under case-insensitive or Unicode NFC comparison.",
      ja: "復号後の添付ファイル名が重複（衝突）しています。"
    }
  };

  class BgatError extends Error {
    constructor(code, detail, attachmentId) {
      const entry = MESSAGES[code] || { en: code, ja: code };
      const suffix = detail ? " (" + detail + ")" : "";
      super(entry.en + suffix);
      this.name = "BgatError";
      this.code = code;
      this.attachmentId = attachmentId || "";
      this.messageEn = entry.en + suffix;
      this.messageJa = entry.ja + suffix;
    }

    localized(lang) {
      return lang === "ja" ? this.messageJa : this.messageEn;
    }
  }

  function resolveLimits(custom) {
    const lim = Object.assign({}, DEFAULT_LIMITS, custom || {});
    lim.maxKdfOps = Math.min(Math.max(1, lim.maxKdfOps | 0), 16);
    lim.maxKdfMemKib = Math.min(Math.max(8192, lim.maxKdfMemKib | 0), 524288);
    return lim;
  }

  function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new BgatError("CORRUPT_FONT_CONTAINER", "expected ArrayBuffer or Uint8Array");
  }

  function zeroize(buf) {
    if (buf && typeof buf.fill === "function") {
      buf.fill(0);
    }
  }

  function bytesToHex(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      out += (b < 16 ? "0" : "") + b.toString(16);
    }
    return out;
  }

  function hexToBytesStrictLower(hex, expectedBytes) {
    if (typeof hex !== "string" || hex.length !== expectedBytes * 2) return null;
    const out = new Uint8Array(expectedBytes);
    for (let i = 0; i < expectedBytes; i++) {
      const c0 = hex.charCodeAt(i * 2);
      const c1 = hex.charCodeAt(i * 2 + 1);
      const hi = c0 >= 48 && c0 <= 57 ? c0 - 48 : c0 >= 97 && c0 <= 102 ? c0 - 87 : -1;
      const lo = c1 >= 48 && c1 <= 57 ? c1 - 48 : c1 >= 97 && c1 <= 102 ? c1 - 87 : -1;
      if (hi < 0 || lo < 0) return null;
      out[i] = (hi << 4) | lo;
    }
    return out;
  }

  function isValidLowerHex64(s) {
    if (typeof s !== "string" || s.length !== 64) return false;
    for (let i = 0; i < 64; i++) {
      const c = s.charCodeAt(i);
      const ok = (c >= 48 && c <= 57) || (c >= 97 && c <= 102);
      if (!ok) return false;
    }
    return true;
  }

  function ctEqual(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a[i] ^ b[i];
    }
    return diff === 0;
  }

  const utf8Encoder = new TextEncoder();
  const utf8DecoderStrict = new TextDecoder("utf-8", { fatal: true });

  function decodeUtf8Strict(bytes, errCode, detail) {
    try {
      return utf8DecoderStrict.decode(bytes);
    } catch (_e) {
      throw new BgatError(errCode || "CORRUPT_BGAT_TABLE", detail || "invalid UTF-8");
    }
  }

  // ============================================================================
  // 1. Pure-JS SHA-256 (works offline & on file:// without crypto.subtle)
  // ============================================================================
  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function sha256Bytes(data) {
    let h0 = 0x6a09e667 | 0;
    let h1 = 0xbb67ae85 | 0;
    let h2 = 0x3c6ef372 | 0;
    let h3 = 0xa54ff53a | 0;
    let h4 = 0x510e527f | 0;
    let h5 = 0x9b05688c | 0;
    let h6 = 0x1f83d9ab | 0;
    let h7 = 0x5be0cd19 | 0;

    const len = data.length;
    const bitLenHi = Math.floor(len / 0x20000000) >>> 0;
    const bitLenLo = (len << 3) >>> 0;
    const padLen = ((len + 9 + 63) & ~63);
    const w = new Uint32Array(64);
    const tail = new Uint8Array(128);
    const fullEnd = len & ~63;

    function processBlock(buf, off) {
      for (let i = 0; i < 16; i++) {
        const j = off + (i << 2);
        w[i] = ((buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const v15 = w[i - 15];
        const v2 = w[i - 2];
        const s0 = (((v15 >>> 7) | (v15 << 25)) ^ ((v15 >>> 18) | (v15 << 14)) ^ (v15 >>> 3)) >>> 0;
        const s1 = (((v2 >>> 17) | (v2 << 15)) ^ ((v2 >>> 19) | (v2 << 13)) ^ (v2 >>> 10)) >>> 0;
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) >>> 0;
        const ch = ((e & f) ^ (~e & g)) >>> 0;
        const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
        const S0 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) >>> 0;
        const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        const t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0;
        d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
    }

    for (let off = 0; off < fullEnd; off += 64) {
      processBlock(data, off);
    }

    const rem = len - fullEnd;
    if (rem > 0) tail.set(data.subarray(fullEnd, len), 0);
    tail[rem] = 0x80;
    const tailTotal = padLen - fullEnd;
    const dv = new DataView(tail.buffer);
    dv.setUint32(tailTotal - 8, bitLenHi, false);
    dv.setUint32(tailTotal - 4, bitLenLo, false);
    processBlock(tail, 0);
    if (tailTotal === 128) processBlock(tail, 64);

    const out = new Uint8Array(32);
    const odv = new DataView(out.buffer);
    odv.setUint32(0, h0 >>> 0, false);
    odv.setUint32(4, h1 >>> 0, false);
    odv.setUint32(8, h2 >>> 0, false);
    odv.setUint32(12, h3 >>> 0, false);
    odv.setUint32(16, h4 >>> 0, false);
    odv.setUint32(20, h5 >>> 0, false);
    odv.setUint32(24, h6 >>> 0, false);
    odv.setUint32(28, h7 >>> 0, false);
    return out;
  }

  // ============================================================================
  // 2. Pure-JS BLAKE2b & Zero-Allocation Uint32Array Argon2id v1.3 (RFC 9106)
  // ============================================================================
  const BLAKE2B_IV = new Uint32Array([
    0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85,
    0xfe94f82b, 0x3c6ef372, 0x5f1d36f1, 0xa54ff53a,
    0xade682d1, 0x510e527f, 0x2b3e6c1f, 0x9b05688c,
    0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19
  ]);

  const BLAKE2B_SIGMA = new Uint8Array([
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
    11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4,
    7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8,
    9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13,
    2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9,
    12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11,
    13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10,
    6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5,
    10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0,
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3
  ]);

  function blake2bCompress(h, block, t0, t1, last) {
    const v = new Uint32Array(32);
    const m = new Uint32Array(32);
    v.set(h, 0);
    v.set(BLAKE2B_IV, 16);
    v[24] = (v[24] ^ t0) >>> 0;
    v[25] = (v[25] ^ t1) >>> 0;
    if (last) {
      v[28] = ~v[28] >>> 0;
      v[29] = ~v[29] >>> 0;
    }
    for (let i = 0; i < 32; i++) {
      const o = i << 2;
      m[i] = (block[o] | (block[o + 1] << 8) | (block[o + 2] << 16) | (block[o + 3] << 24)) >>> 0;
    }

    function b2G(a, b, c, d, ix, iy) {
      const a2 = a << 1, b2 = b << 1, c2 = c << 1, d2 = d << 1;
      let sum = v[a2] + v[b2] + m[ix << 1];
      v[a2] = sum >>> 0;
      v[a2 + 1] = (v[a2 + 1] + v[b2 + 1] + m[(ix << 1) + 1] + Math.floor(sum / 4294967296)) >>> 0;

      let tLo = (v[d2] ^ v[a2]) >>> 0;
      let tHi = (v[d2 + 1] ^ v[a2 + 1]) >>> 0;
      v[d2] = tHi;
      v[d2 + 1] = tLo;

      sum = v[c2] + v[d2];
      v[c2] = sum >>> 0;
      v[c2 + 1] = (v[c2 + 1] + v[d2 + 1] + Math.floor(sum / 4294967296)) >>> 0;

      tLo = (v[b2] ^ v[c2]) >>> 0;
      tHi = (v[b2 + 1] ^ v[c2 + 1]) >>> 0;
      v[b2] = ((tLo >>> 24) | (tHi << 8)) >>> 0;
      v[b2 + 1] = ((tHi >>> 24) | (tLo << 8)) >>> 0;

      sum = v[a2] + v[b2] + m[iy << 1];
      v[a2] = sum >>> 0;
      v[a2 + 1] = (v[a2 + 1] + v[b2 + 1] + m[(iy << 1) + 1] + Math.floor(sum / 4294967296)) >>> 0;

      tLo = (v[d2] ^ v[a2]) >>> 0;
      tHi = (v[d2 + 1] ^ v[a2 + 1]) >>> 0;
      v[d2] = ((tLo >>> 16) | (tHi << 16)) >>> 0;
      v[d2 + 1] = ((tHi >>> 16) | (tLo << 16)) >>> 0;

      sum = v[c2] + v[d2];
      v[c2] = sum >>> 0;
      v[c2 + 1] = (v[c2 + 1] + v[d2 + 1] + Math.floor(sum / 4294967296)) >>> 0;

      tLo = (v[b2] ^ v[c2]) >>> 0;
      tHi = (v[b2 + 1] ^ v[c2 + 1]) >>> 0;
      v[b2] = ((tLo << 1) | (tHi >>> 31)) >>> 0;
      v[b2 + 1] = ((tHi << 1) | (tLo >>> 31)) >>> 0;
    }

    for (let r = 0; r < 12; r++) {
      const s = r << 4;
      b2G(0, 4, 8, 12, BLAKE2B_SIGMA[s], BLAKE2B_SIGMA[s + 1]);
      b2G(1, 5, 9, 13, BLAKE2B_SIGMA[s + 2], BLAKE2B_SIGMA[s + 3]);
      b2G(2, 6, 10, 14, BLAKE2B_SIGMA[s + 4], BLAKE2B_SIGMA[s + 5]);
      b2G(3, 7, 11, 15, BLAKE2B_SIGMA[s + 6], BLAKE2B_SIGMA[s + 7]);
      b2G(0, 5, 10, 15, BLAKE2B_SIGMA[s + 8], BLAKE2B_SIGMA[s + 9]);
      b2G(1, 6, 11, 12, BLAKE2B_SIGMA[s + 10], BLAKE2B_SIGMA[s + 11]);
      b2G(2, 7, 8, 13, BLAKE2B_SIGMA[s + 12], BLAKE2B_SIGMA[s + 13]);
      b2G(3, 4, 9, 14, BLAKE2B_SIGMA[s + 14], BLAKE2B_SIGMA[s + 15]);
    }

    for (let i = 0; i < 16; i++) {
      h[i] = (h[i] ^ v[i] ^ v[i + 16]) >>> 0;
    }
  }

  function blake2bHash(input, outLen) {
    const h = new Uint32Array(BLAKE2B_IV);
    h[0] = (h[0] ^ (0x01010000 | outLen)) >>> 0;
    const block = new Uint8Array(128);
    let pos = 0;
    let total = 0;
    if (input.length === 0) {
      blake2bCompress(h, block, 0, 0, true);
    } else {
      while (input.length - pos > 128) {
        block.set(input.subarray(pos, pos + 128));
        total += 128;
        blake2bCompress(h, block, total >>> 0, Math.floor(total / 4294967296) >>> 0, false);
        pos += 128;
      }
      const rem = input.length - pos;
      block.fill(0);
      block.set(input.subarray(pos, input.length), 0);
      total += rem;
      blake2bCompress(h, block, total >>> 0, Math.floor(total / 4294967296) >>> 0, true);
    }
    const full = new Uint8Array(64);
    const dv = new DataView(full.buffer);
    for (let i = 0; i < 16; i++) {
      dv.setUint32(i << 2, h[i], true);
    }
    const out = full.slice(0, outLen);
    zeroize(full);
    zeroize(block);
    return out;
  }

  function blake2bLong(input, outLen) {
    const seed = new Uint8Array(4 + input.length);
    new DataView(seed.buffer).setUint32(0, outLen >>> 0, true);
    seed.set(input, 4);
    if (outLen <= 64) {
      const res = blake2bHash(seed, outLen);
      zeroize(seed);
      return res;
    }
    const out = new Uint8Array(outLen);
    let v = blake2bHash(seed, 64);
    zeroize(seed);
    out.set(v.subarray(0, 32), 0);
    let written = 32;
    let toProduce = outLen - 32;
    while (toProduce > 64) {
      const next = blake2bHash(v, 64);
      zeroize(v);
      v = next;
      out.set(v.subarray(0, 32), written);
      written += 32;
      toProduce -= 32;
    }
    const tail = blake2bHash(v, toProduce);
    zeroize(v);
    out.set(tail, written);
    zeroize(tail);
    return out;
  }

  // Exact upper 32 bits of unsigned 32x32 -> 64 multiplication
  function mul32Hi(a, b) {
    const a0 = a & 0xffff;
    const a1 = a >>> 16;
    const b0 = b & 0xffff;
    const b1 = b >>> 16;
    const p0 = a0 * b0;
    const p1 = a0 * b1 + a1 * b0;
    const p2 = a1 * b1;
    const mid = (p0 >>> 16) + (p1 & 0xffff);
    return (p2 + Math.floor(p1 / 65536) + (mid >>> 16)) >>> 0;
  }

  function argon2GBlaMkaRound(r, i0, i1, i2, i3, i4, i5, i6, i7, i8, i9, i10, i11, i12, i13, i14, i15) {
    function gStep(a, b, c, d) {
      let xLo = r[a], xHi = r[a + 1];
      let yLo = r[b], yHi = r[b + 1];
      let xyLo = Math.imul(xLo, yLo) >>> 0;
      let xyHi = mul32Hi(xLo, yLo);
      let twoLo = (xyLo << 1) >>> 0;
      let twoHi = ((xyHi << 1) | (xyLo >>> 31)) >>> 0;
      let sLo = xLo + yLo + twoLo;
      xLo = sLo >>> 0;
      xHi = (xHi + yHi + twoHi + Math.floor(sLo / 4294967296)) >>> 0;
      r[a] = xLo; r[a + 1] = xHi;

      let dLo = (r[d] ^ xLo) >>> 0;
      let dHi = (r[d + 1] ^ xHi) >>> 0;
      // ROTR64(..., 32)
      let t = dLo; dLo = dHi; dHi = t;
      r[d] = dLo; r[d + 1] = dHi;

      let cLo = r[c], cHi = r[c + 1];
      xyLo = Math.imul(cLo, dLo) >>> 0;
      xyHi = mul32Hi(cLo, dLo);
      twoLo = (xyLo << 1) >>> 0;
      twoHi = ((xyHi << 1) | (xyLo >>> 31)) >>> 0;
      sLo = cLo + dLo + twoLo;
      cLo = sLo >>> 0;
      cHi = (cHi + dHi + twoHi + Math.floor(sLo / 4294967296)) >>> 0;
      r[c] = cLo; r[c + 1] = cHi;

      let bLo = (r[b] ^ cLo) >>> 0;
      let bHi = (r[b + 1] ^ cHi) >>> 0;
      // ROTR64(..., 24)
      let nbLo = ((bLo >>> 24) | (bHi << 8)) >>> 0;
      let nbHi = ((bHi >>> 24) | (bLo << 8)) >>> 0;
      bLo = nbLo; bHi = nbHi;
      r[b] = bLo; r[b + 1] = bHi;

      xyLo = Math.imul(xLo, bLo) >>> 0;
      xyHi = mul32Hi(xLo, bLo);
      twoLo = (xyLo << 1) >>> 0;
      twoHi = ((xyHi << 1) | (xyLo >>> 31)) >>> 0;
      sLo = xLo + bLo + twoLo;
      xLo = sLo >>> 0;
      xHi = (xHi + bHi + twoHi + Math.floor(sLo / 4294967296)) >>> 0;
      r[a] = xLo; r[a + 1] = xHi;

      dLo = (dLo ^ xLo) >>> 0;
      dHi = (dHi ^ xHi) >>> 0;
      // ROTR64(..., 16)
      let ndLo = ((dLo >>> 16) | (dHi << 16)) >>> 0;
      let ndHi = ((dHi >>> 16) | (dLo << 16)) >>> 0;
      dLo = ndLo; dHi = ndHi;
      r[d] = dLo; r[d + 1] = dHi;

      xyLo = Math.imul(cLo, dLo) >>> 0;
      xyHi = mul32Hi(cLo, dLo);
      twoLo = (xyLo << 1) >>> 0;
      twoHi = ((xyHi << 1) | (xyLo >>> 31)) >>> 0;
      sLo = cLo + dLo + twoLo;
      cLo = sLo >>> 0;
      cHi = (cHi + dHi + twoHi + Math.floor(sLo / 4294967296)) >>> 0;
      r[c] = cLo; r[c + 1] = cHi;

      bLo = (bLo ^ cLo) >>> 0;
      bHi = (bHi ^ cHi) >>> 0;
      // ROTR64(..., 63) == ROTL64(..., 1)
      r[b] = ((bLo << 1) | (bHi >>> 31)) >>> 0;
      r[b + 1] = ((bHi << 1) | (bLo >>> 31)) >>> 0;
    }

    gStep(i0, i4, i8, i12);
    gStep(i1, i5, i9, i13);
    gStep(i2, i6, i10, i14);
    gStep(i3, i7, i11, i15);
    gStep(i0, i5, i10, i15);
    gStep(i1, i6, i11, i12);
    gStep(i2, i7, i8, i13);
    gStep(i3, i4, i9, i14);
  }

  // Each Argon2 1024-byte block is 256 uint32 words (128 little-endian uint64 pairs: [lo0, hi0, lo1, hi1, ...]).
  function argon2FillBlock(memA, prevOff, memB, refOff, outMem, nextOff, withXor, scratchR, scratchTmp) {
    for (let k = 0; k < 256; k++) {
      const x = (memA[prevOff + k] ^ memB[refOff + k]) >>> 0;
      scratchR[k] = x;
      scratchTmp[k] = withXor ? ((x ^ outMem[nextOff + k]) >>> 0) : x;
    }
    for (let i = 0; i < 8; i++) {
      const b = i * 32;
      argon2GBlaMkaRound(
        scratchR,
        b, b + 2, b + 4, b + 6, b + 8, b + 10, b + 12, b + 14,
        b + 16, b + 18, b + 20, b + 22, b + 24, b + 26, b + 28, b + 30
      );
    }
    for (let i = 0; i < 8; i++) {
      const b = i * 4;
      argon2GBlaMkaRound(
        scratchR,
        b, b + 2, b + 32, b + 34, b + 64, b + 66, b + 96, b + 98,
        b + 128, b + 130, b + 160, b + 162, b + 192, b + 194, b + 224, b + 226
      );
    }
    for (let k = 0; k < 256; k++) {
      outMem[nextOff + k] = (scratchTmp[k] ^ scratchR[k]) >>> 0;
    }
  }

  function argon2IndexAlpha(pass, slice, index, segmentLength, laneLength, pseudoRand32) {
    let refAreaSize;
    if (pass === 0) {
      if (slice === 0) {
        refAreaSize = index - 1;
      } else {
        refAreaSize = slice * segmentLength + index - 1;
      }
    } else {
      refAreaSize = laneLength - segmentLength + index - 1;
    }
    refAreaSize = refAreaSize >>> 0;
    let rel = mul32Hi(pseudoRand32 >>> 0, pseudoRand32 >>> 0);
    rel = (refAreaSize - 1 - mul32Hi(refAreaSize, rel)) >>> 0;
    let startPos = 0;
    if (pass !== 0) {
      startPos = slice === 3 ? 0 : (slice + 1) * segmentLength;
    }
    return (startPos + rel) % laneLength;
  }

  function deriveArgon2id13Key(passBytes, saltBytes, ops, memKib) {
    // lanes = parallelism = 1 (validated upfront by validateKdfParams)
    const lanes = 1;
    const outLen = 32;
    const segmentLength = Math.floor(memKib / (lanes * 4));
    const memoryBlocks = segmentLength * 4 * lanes;
    const laneLength = segmentLength * 4;

    // Initial prehash H_0 (64 bytes) + 8 bytes for block index & lane
    const h0InputLen = 40 + passBytes.length + saltBytes.length;
    const h0Input = new Uint8Array(h0InputLen);
    const dv = new DataView(h0Input.buffer);
    let p = 0;
    dv.setUint32(p, lanes, true); p += 4;
    dv.setUint32(p, outLen, true); p += 4;
    dv.setUint32(p, memKib >>> 0, true); p += 4;
    dv.setUint32(p, ops >>> 0, true); p += 4;
    dv.setUint32(p, 0x13, true); p += 4; // ARGON2_VERSION_13
    dv.setUint32(p, 2, true); p += 4; // Argon2_id = 2
    dv.setUint32(p, passBytes.length >>> 0, true); p += 4;
    h0Input.set(passBytes, p); p += passBytes.length;
    dv.setUint32(p, saltBytes.length >>> 0, true); p += 4;
    h0Input.set(saltBytes, p); p += saltBytes.length;
    dv.setUint32(p, 0, true); p += 4; // secretlen = 0
    dv.setUint32(p, 0, true); p += 4; // adlen = 0

    const prehashSeed = new Uint8Array(72);
    const h0 = blake2bHash(h0Input, 64);
    zeroize(h0Input);
    prehashSeed.set(h0, 0);
    zeroize(h0);
    const seedDv = new DataView(prehashSeed.buffer);

    const mem = new Uint32Array(memoryBlocks * 256);
    try {
      // Block 0 & Block 1 of lane 0
      for (let bIdx = 0; bIdx < 2; bIdx++) {
        seedDv.setUint32(64, bIdx, true);
        seedDv.setUint32(68, 0, true);
        const blkBytes = blake2bLong(prehashSeed, 1024);
        const bdv = new DataView(blkBytes.buffer);
        const base = bIdx * 256;
        for (let w = 0; w < 256; w++) {
          mem[base + w] = bdv.getUint32(w << 2, true);
        }
        zeroize(blkBytes);
      }
      zeroize(prehashSeed);

      const scratchR = new Uint32Array(256);
      const scratchTmp = new Uint32Array(256);
      const zeroBlock = new Uint32Array(256);
      const inputBlock = new Uint32Array(256);
      const addrTmpBlock = new Uint32Array(256);
      const addrBlock = new Uint32Array(256);

      for (let pass = 0; pass < ops; pass++) {
        const withXor = pass !== 0;
        for (let slice = 0; slice < 4; slice++) {
          const dataIndependent = pass === 0 && slice < 2;
          if (dataIndependent) {
            inputBlock.fill(0);
            inputBlock[0] = pass >>> 0;
            inputBlock[2] = 0; // lane = 0
            inputBlock[4] = slice >>> 0;
            inputBlock[6] = memoryBlocks >>> 0;
            inputBlock[8] = ops >>> 0;
            inputBlock[10] = 2; // Argon2_id
          }

          const startIndex = pass === 0 && slice === 0 ? 2 : 0;
          let currBlockIdx = slice * segmentLength + startIndex;
          let prevBlockIdx = currBlockIdx === 0 ? laneLength - 1 : currBlockIdx - 1;

          if (dataIndependent && startIndex > 0) {
            // Advance counter for block 0..startIndex within address block 1
            inputBlock[12] = 1;
            addrTmpBlock.fill(0);
            addrBlock.fill(0);
            argon2FillBlock(zeroBlock, 0, inputBlock, 0, addrTmpBlock, 0, true, scratchR, scratchTmp);
            argon2FillBlock(zeroBlock, 0, addrTmpBlock, 0, addrBlock, 0, true, scratchR, scratchTmp);
          }

          for (let i = startIndex; i < segmentLength; i++, currBlockIdx++, prevBlockIdx++) {
            if (currBlockIdx === 1) prevBlockIdx = 0;
            let pseudoRand32;
            if (dataIndependent) {
              if (i % 128 === 0) {
                inputBlock[12] = (inputBlock[12] + 1) >>> 0;
                addrTmpBlock.fill(0);
                addrBlock.fill(0);
                argon2FillBlock(zeroBlock, 0, inputBlock, 0, addrTmpBlock, 0, true, scratchR, scratchTmp);
                argon2FillBlock(zeroBlock, 0, addrTmpBlock, 0, addrBlock, 0, true, scratchR, scratchTmp);
              }
              pseudoRand32 = addrBlock[(i % 128) * 2];
            } else {
              pseudoRand32 = mem[prevBlockIdx * 256];
            }

            const refIndex = argon2IndexAlpha(pass, slice, i, segmentLength, laneLength, pseudoRand32);
            argon2FillBlock(
              mem,
              prevBlockIdx * 256,
              mem,
              refIndex * 256,
              mem,
              currBlockIdx * 256,
              withXor,
              scratchR,
              scratchTmp
            );
          }
        }
      }

      zeroize(scratchR);
      zeroize(scratchTmp);
      zeroize(addrTmpBlock);
      zeroize(addrBlock);

      const finalBlockBytes = new Uint8Array(1024);
      const fdv = new DataView(finalBlockBytes.buffer);
      const lastOff = (laneLength - 1) * 256;
      for (let w = 0; w < 256; w++) {
        fdv.setUint32(w << 2, mem[lastOff + w], true);
      }
      const key = blake2bLong(finalBlockBytes, outLen);
      zeroize(finalBlockBytes);
      return key;
    } finally {
      zeroize(mem);
    }
  }

  // ============================================================================
  // 3. Pure-JS XChaCha20-Poly1305 IETF AEAD (RFC 8439 + XChaCha20)
  // ============================================================================
  function rotl32(v, n) {
    return ((v << n) | (v >>> (32 - n))) >>> 0;
  }

  function chachaQuarterRound(x, a, b, c, d) {
    x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl32(x[d] ^ x[a], 16);
    x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl32(x[b] ^ x[c], 12);
    x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl32(x[d] ^ x[a], 8);
    x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl32(x[b] ^ x[c], 7);
  }

  function hchacha20(key32, nonce16) {
    const x = new Uint32Array(16);
    const kdv = new DataView(key32.buffer, key32.byteOffset, 32);
    const ndv = new DataView(nonce16.buffer, nonce16.byteOffset, 16);
    x[0] = 0x61707865; x[1] = 0x3320646e; x[2] = 0x79622d32; x[3] = 0x6b206574;
    for (let i = 0; i < 8; i++) x[4 + i] = kdv.getUint32(i << 2, true);
    for (let i = 0; i < 4; i++) x[12 + i] = ndv.getUint32(i << 2, true);
    for (let r = 0; r < 10; r++) {
      chachaQuarterRound(x, 0, 4, 8, 12);
      chachaQuarterRound(x, 1, 5, 9, 13);
      chachaQuarterRound(x, 2, 6, 10, 14);
      chachaQuarterRound(x, 3, 7, 11, 15);
      chachaQuarterRound(x, 0, 5, 10, 15);
      chachaQuarterRound(x, 1, 6, 11, 12);
      chachaQuarterRound(x, 2, 7, 8, 13);
      chachaQuarterRound(x, 3, 4, 9, 14);
    }
    const out = new Uint8Array(32);
    const odv = new DataView(out.buffer);
    odv.setUint32(0, x[0], true); odv.setUint32(4, x[1], true);
    odv.setUint32(8, x[2], true); odv.setUint32(12, x[3], true);
    odv.setUint32(16, x[12], true); odv.setUint32(20, x[13], true);
    odv.setUint32(24, x[14], true); odv.setUint32(28, x[15], true);
    zeroize(x);
    return out;
  }

  function chacha20IetfBlock(key32, counter, nonce12, outBytes64) {
    const st = new Uint32Array(16);
    const wk = new Uint32Array(16);
    const kdv = new DataView(key32.buffer, key32.byteOffset, 32);
    const ndv = new DataView(nonce12.buffer, nonce12.byteOffset, 12);
    st[0] = 0x61707865; st[1] = 0x3320646e; st[2] = 0x79622d32; st[3] = 0x6b206574;
    for (let i = 0; i < 8; i++) st[4 + i] = kdv.getUint32(i << 2, true);
    st[12] = counter >>> 0;
    st[13] = ndv.getUint32(0, true);
    st[14] = ndv.getUint32(4, true);
    st[15] = ndv.getUint32(8, true);
    wk.set(st);
    for (let r = 0; r < 10; r++) {
      chachaQuarterRound(wk, 0, 4, 8, 12);
      chachaQuarterRound(wk, 1, 5, 9, 13);
      chachaQuarterRound(wk, 2, 6, 10, 14);
      chachaQuarterRound(wk, 3, 7, 11, 15);
      chachaQuarterRound(wk, 0, 5, 10, 15);
      chachaQuarterRound(wk, 1, 6, 11, 12);
      chachaQuarterRound(wk, 2, 7, 8, 13);
      chachaQuarterRound(wk, 3, 4, 9, 14);
    }
    const odv = new DataView(outBytes64.buffer, outBytes64.byteOffset, 64);
    for (let i = 0; i < 16; i++) {
      odv.setUint32(i << 2, (wk[i] + st[i]) >>> 0, true);
    }
    zeroize(st);
    zeroize(wk);
  }

  function chacha20IetfXor(key32, initialCounter, nonce12, src) {
    const out = new Uint8Array(src.length);
    const block = new Uint8Array(64);
    let counter = initialCounter >>> 0;
    for (let pos = 0; pos < src.length; pos += 64) {
      chacha20IetfBlock(key32, counter, nonce12, block);
      counter = (counter + 1) >>> 0;
      const take = Math.min(64, src.length - pos);
      for (let i = 0; i < take; i++) {
        out[pos + i] = src[pos + i] ^ block[i];
      }
    }
    zeroize(block);
    return out;
  }

  // RFC 8439 Section 2.5 Poly1305 (exact BigInt modular field 2^130 - 5)
  const POLY1305_P = (1n << 130n) - 5n;
  const POLY1305_CLAMP = 0x0ffffffc0ffffffc0ffffffc0fffffffn;

  function loadLeBigInt(bytes, off, len) {
    let v = 0n;
    for (let i = len - 1; i >= 0; i--) {
      v = (v << 8n) | BigInt(bytes[off + i]);
    }
    return v;
  }

  function poly1305MacAead(otk32, aad, ciphertext) {
    const r = loadLeBigInt(otk32, 0, 16) & POLY1305_CLAMP;
    const s = loadLeBigInt(otk32, 16, 16);
    let acc = 0n;

    function feedPadded16(buf) {
      const fullEnd = buf.length & ~15;
      for (let off = 0; off < fullEnd; off += 16) {
        const n = loadLeBigInt(buf, off, 16) | (1n << 128n);
        acc = ((acc + n) * r) % POLY1305_P;
      }
      const rem = buf.length - fullEnd;
      if (rem > 0) {
        const tmp = new Uint8Array(16);
        tmp.set(buf.subarray(fullEnd, buf.length), 0);
        const n = loadLeBigInt(tmp, 0, 16) | (1n << 128n);
        acc = ((acc + n) * r) % POLY1305_P;
      }
    }

    feedPadded16(aad);
    feedPadded16(ciphertext);

    const lensBlock = new Uint8Array(16);
    const ldv = new DataView(lensBlock.buffer);
    ldv.setUint32(0, aad.length >>> 0, true);
    ldv.setUint32(4, Math.floor(aad.length / 4294967296) >>> 0, true);
    ldv.setUint32(8, ciphertext.length >>> 0, true);
    ldv.setUint32(12, Math.floor(ciphertext.length / 4294967296) >>> 0, true);
    const nLen = loadLeBigInt(lensBlock, 0, 16) | (1n << 128n);
    acc = ((acc + nLen) * r) % POLY1305_P;

    let tagInt = (acc + s) & ((1n << 128n) - 1n);
    const tag = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
      tag[i] = Number(tagInt & 0xffn);
      tagInt >>= 8n;
    }
    return tag;
  }

  function xchacha20Poly1305Open(key32, nonce24, aad, ciphertextWithTag) {
    if (ciphertextWithTag.length < AEAD_TAG_BYTES) return null;
    const subKey = hchacha20(key32, nonce24.subarray(0, 16));
    const ietfNonce = new Uint8Array(12);
    ietfNonce.set(nonce24.subarray(16, 24), 4);

    try {
      const block0 = new Uint8Array(64);
      chacha20IetfBlock(subKey, 0, ietfNonce, block0);
      const bodyLen = ciphertextWithTag.length - AEAD_TAG_BYTES;
      const cBody = ciphertextWithTag.subarray(0, bodyLen);
      const expectedTag = ciphertextWithTag.subarray(bodyLen, ciphertextWithTag.length);
      const computedTag = poly1305MacAead(block0.subarray(0, 32), aad, cBody);
      zeroize(block0);
      const ok = ctEqual(computedTag, expectedTag);
      zeroize(computedTag);
      if (!ok) return null;
      return chacha20IetfXor(subKey, 1, ietfNonce, cBody);
    } finally {
      zeroize(subKey);
      zeroize(ietfNonce);
    }
  }

  // ============================================================================
  // 4. Canonical BGAT v2 AAD & Passphrase Rules (matching src/crypto_ffi.blood)
  // ============================================================================
  function encodeBgatV2Aad(attachmentId, kdf, aead) {
    const idBytes = utf8Encoder.encode(attachmentId);
    const kdfAlgBytes = utf8Encoder.encode(kdf.alg);
    const aeadAlgBytes = utf8Encoder.encode(aead.alg);
    const total =
      8 +
      2 + idBytes.length +
      1 +
      2 + kdfAlgBytes.length + 12 + 16 +
      2 + aeadAlgBytes.length + 24;
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    let p = 0;
    // "BGAT\x00\x02\x00\x01"
    out[p++] = 0x42; out[p++] = 0x47; out[p++] = 0x41; out[p++] = 0x54;
    out[p++] = 0x00; out[p++] = 0x02; out[p++] = 0x00; out[p++] = 0x01;
    dv.setUint16(p, idBytes.length, false); p += 2;
    out.set(idBytes, p); p += idBytes.length;
    out[p++] = 0x01; // protection = "passphrase"
    dv.setUint16(p, kdfAlgBytes.length, false); p += 2;
    out.set(kdfAlgBytes, p); p += kdfAlgBytes.length;
    dv.setUint32(p, kdf.ops >>> 0, false); p += 4;
    dv.setUint32(p, kdf.memKib >>> 0, false); p += 4;
    dv.setUint32(p, kdf.parallelism >>> 0, false); p += 4;
    out.set(kdf.saltBytes, p); p += 16;
    dv.setUint16(p, aeadAlgBytes.length, false); p += 2;
    out.set(aeadAlgBytes, p); p += aeadAlgBytes.length;
    out.set(aead.nonceBytes, p);
    return out;
  }

  function normalizePassphraseUtf8(passphrase, attachmentId) {
    if (typeof passphrase !== "string" || passphrase.length === 0) {
      throw new BgatError("EMPTY_PASSPHRASE", "", attachmentId);
    }
    if (passphrase.indexOf("\u0000") !== -1) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "NUL byte in passphrase", attachmentId);
    }
    const nfc = passphrase.normalize("NFC");
    const bytes = utf8Encoder.encode(nfc);
    if (bytes.length === 0) {
      throw new BgatError("EMPTY_PASSPHRASE", "", attachmentId);
    }
    if (bytes.length > MAX_PASSPHRASE_UTF8_BYTES) {
      zeroize(bytes);
      throw new BgatError(
        "PASSPHRASE_TOO_LONG",
        bytes.length + " > " + MAX_PASSPHERTEXT_LIMIT_NOTE(),
        attachmentId
      );
    }
    return bytes;
  }

  function MAX_PASSPHERTEXT_LIMIT_NOTE() {
    return String(MAX_PASSPHRASE_UTF8_BYTES);
  }

  // ============================================================================
  // 5. Pure-JS RFC 7932 Brotli Decompressor (for WOFF 2.0 containers)
  // ============================================================================
  const WOFF2_KNOWN_TAGS = [
    "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post",
    "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT",
    "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea",
    "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH",
    "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar",
    "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar",
    "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop",
    "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill"
  ];

  const BR_CL_ORDER = [1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const BR_CL_LEN = [2, 2, 2, 3, 2, 2, 2, 4, 2, 2, 2, 3, 2, 2, 2, 4];
  const BR_CL_VAL = [0, 4, 3, 2, 0, 4, 3, 1, 0, 4, 3, 2, 0, 4, 3, 5];
  const BR_BLOCK_OFF = [
    1, 5, 9, 13, 17, 25, 33, 41, 49, 65, 81, 97, 113, 145, 177, 209,
    241, 305, 369, 497, 753, 1265, 2289, 4337, 8433, 16625
  ];
  const BR_BLOCK_EXTRA = [
    2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5,
    6, 6, 7, 8, 9, 10, 11, 12, 13, 24
  ];
  const BR_INSERT_OFF = [
    0, 1, 2, 3, 4, 5, 6, 8, 10, 14, 18, 26, 34, 50, 66, 98,
    130, 194, 322, 578, 1090, 2114, 6210, 22594
  ];
  const BR_INSERT_EXTRA = [0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 12, 14, 24];
  const BR_COPY_OFF = [
    2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 18, 22, 30, 38, 54,
    70, 102, 134, 198, 326, 582, 1094, 2118
  ];
  const BR_COPY_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 24];
  const BR_CMD_INS_BASE = [0, 0, 0, 0, 8, 8, 0, 16, 8, 16, 16];
  const BR_CMD_COPY_BASE = [0, 8, 0, 8, 0, 8, 16, 0, 16, 8, 16];
  const BR_SHORT_DELTA = [-1, 1, -2, 2, -3, 3];
  const BR_LUT0 = new Uint8Array([
    0,0,0,0,0,0,0,0,0,4,4,0,0,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    8,12,16,12,12,20,12,16,24,28,12,12,32,12,36,12,44,44,44,44,44,44,44,44,44,44,32,32,24,40,28,12,
    12,48,52,52,52,48,52,52,52,48,52,52,52,52,52,48,52,52,52,52,52,48,52,52,52,52,52,24,12,28,12,12,
    12,56,60,60,60,56,60,60,60,56,60,60,60,60,60,56,60,60,60,60,60,56,60,60,60,60,60,24,12,28,12,0,
    0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,
    0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,
    2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,
    2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3,2,3
  ]);
  const BR_LUT1 = new Uint8Array([
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,2,2,2,2,2,2,2,2,1,1,1,1,1,1,
    1,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,1,1,1,1,1,
    1,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,1,1,1,1,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2
  ]);

  function reverseBits(val, n) {
    let r = 0;
    for (let i = 0; i < n; i++) {
      r = (r << 1) | (val & 1);
      val >>>= 1;
    }
    return r;
  }

  function alphabetBits(alphabet) {
    if (alphabet <= 1) return 0;
    return 32 - Math.clz32(alphabet - 1);
  }

  function buildHuffmanDecoder(lengths, alphabet, maxBits) {
    const counts = new Int32Array(maxBits + 1);
    let used = 0;
    let onlySym = 0;
    for (let i = 0; i < alphabet; i++) {
      const len = lengths[i];
      if (len > 0) {
        if (len > maxBits) throw new BgatError("CORRUPT_FONT_CONTAINER", "invalid Brotli Huffman length");
        counts[len]++;
        onlySym = i;
        used++;
      }
    }
    if (used === 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "empty Brotli Huffman tree");
    if (used === 1) {
      return { single: onlySym, maxLen: 0, table: null };
    }
    let left = 1;
    for (let l = 1; l <= maxBits; l++) {
      left = (left << 1) - counts[l];
      if (left < 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "oversubscribed Brotli Huffman tree");
    }
    if (left !== 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "incomplete Brotli Huffman tree");

    const nextCode = new Int32Array(maxBits + 1);
    let code = 0;
    let maxLen = 1;
    for (let l = 1; l <= maxBits; l++) {
      code = (code + counts[l - 1]) << 1;
      nextCode[l] = code;
      if (counts[l] > 0) maxLen = l;
    }
    const size = 1 << maxLen;
    // Packed (sym << 4) | len
    const table = new Int32Array(size);
    for (let sym = 0; sym < alphabet; sym++) {
      const len = lengths[sym];
      if (len > 0) {
        const fwd = nextCode[len]++;
        const rev = reverseBits(fwd, len);
        const step = 1 << len;
        const entry = (sym << 4) | len;
        for (let idx = rev; idx < size; idx += step) {
          table[idx] = entry;
        }
      }
    }
    return { single: -1, maxLen, mask: size - 1, table };
  }

  function brotliDecompressPrefix(compBytes, stopAtLen, maxTotalLen) {
    const out = new Uint8Array(stopAtLen);
    let outPos = 0;
    let bytePos = 0;
    let bitBuf = 0;
    let bitCnt = 0;

    function fillBits() {
      while (bitCnt <= 24 && bytePos < compBytes.length) {
        bitBuf |= compBytes[bytePos++] << bitCnt;
        bitCnt += 8;
      }
    }

    function peekBits(n) {
      if (bitCnt < n) fillBits();
      return bitBuf & ((1 << n) - 1);
    }

    function dropBits(n) {
      bitBuf >>>= n;
      bitCnt -= n;
    }

    function takeBits(n) {
      if (n === 0) return 0;
      if (n <= 24) {
        if (bitCnt < n) fillBits();
        if (bitCnt < n) throw new BgatError("CORRUPT_FONT_CONTAINER", "truncated Brotli stream");
        const v = bitBuf & ((1 << n) - 1);
        bitBuf >>>= n;
        bitCnt -= n;
        return v;
      }
      const lo = takeBits(16);
      const hi = takeBits(n - 16);
      return (lo + hi * 65536);
    }

    function alignByte() {
      const rem = bitCnt & 7;
      if (rem > 0) {
        const pad = takeBits(rem);
        if (pad !== 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "non-zero Brotli alignment padding");
      }
    }

    function decodeSym(huff) {
      if (huff.single >= 0) return huff.single;
      if (bitCnt < huff.maxLen) fillBits();
      const entry = huff.table[bitBuf & huff.mask];
      const len = entry & 15;
      if (len === 0 || bitCnt < len) throw new BgatError("CORRUPT_FONT_CONTAINER", "truncated Brotli codeword");
      bitBuf >>>= len;
      bitCnt -= len;
      return entry >>> 4;
    }

    function readWbits() {
      if (takeBits(1) === 0) return 16;
      const n = takeBits(3);
      if (n !== 0) return 17 + n;
      const m = takeBits(3);
      if (m === 1) throw new BgatError("CORRUPT_FONT_CONTAINER", "reserved Brotli WBITS");
      if (m !== 0) return 8 + m;
      return 17;
    }

    function readNtypes() {
      if (takeBits(1) === 0) return 1;
      const n = takeBits(3);
      if (n === 0) return 2;
      return (1 << n) + 1 + takeBits(n);
    }

    function readPrefixCode(alphabet) {
      const hskip = takeBits(2);
      if (hskip === 1) {
        // Simple prefix code (1..4 symbols)
        const nsym = takeBits(2) + 1;
        const abits = alphabetBits(alphabet);
        const syms = new Int32Array(nsym);
        for (let i = 0; i < nsym; i++) {
          const s = takeBits(abits);
          if (s >= alphabet) throw new BgatError("CORRUPT_FONT_CONTAINER", "Brotli symbol out of range");
          for (let j = 0; j < i; j++) {
            if (syms[j] === s) throw new BgatError("CORRUPT_FONT_CONTAINER", "duplicate Brotli simple symbol");
          }
          syms[i] = s;
        }
        if (nsym === 1) return { single: syms[0], maxLen: 0, table: null };
        const lens = new Uint8Array(alphabet);
        if (nsym === 2) {
          lens[syms[0]] = 1;
          lens[syms[1]] = 1;
        } else if (nsym === 3) {
          lens[syms[0]] = 1;
          lens[syms[1]] = 2;
          lens[syms[2]] = 2;
        } else {
          const treeSel = takeBits(1);
          if (treeSel === 0) {
            lens[syms[0]] = 2; lens[syms[1]] = 2; lens[syms[2]] = 2; lens[syms[3]] = 2;
          } else {
            lens[syms[0]] = 1; lens[syms[1]] = 2; lens[syms[2]] = 3; lens[syms[3]] = 3;
          }
        }
        return buildHuffmanDecoder(lens, alphabet, 15);
      }

      // Complex prefix code
      const clLens = new Uint8Array(18);
      let space = 32;
      let numCodes = 0;
      let clOnly = 0;
      for (let idx = hskip; idx < 18 && space > 0; idx++) {
        const ix = peekBits(4);
        const cl = BR_CL_LEN[ix];
        const cv = BR_CL_VAL[ix];
        dropBits(cl);
        const target = BR_CL_ORDER[idx];
        clLens[target] = cv;
        if (cv !== 0) {
          clOnly = target;
          space -= (32 >> cv);
          numCodes++;
        }
      }
      if (!(numCodes === 1 || space === 0)) {
        throw new BgatError("CORRUPT_FONT_CONTAINER", "invalid Brotli code-length code");
      }
      const clHuff = numCodes === 1
        ? { single: clOnly, maxLen: 0, table: null }
        : buildHuffmanDecoder(clLens, 18, 5);

      const lens = new Uint8Array(alphabet);
      let symbol = 0;
      let budget = 32768;
      let repeat = 0;
      let repeatLen = 0;
      let prev = 8;
      while (symbol < alphabet && budget > 0) {
        const code = decodeSym(clHuff);
        if (code < 16) {
          repeat = 0;
          lens[symbol++] = code;
          if (code !== 0) {
            prev = code;
            budget -= (32768 >> code);
            if (budget < 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "Brotli Kraft budget exceeded");
          }
        } else {
          const extra = code === 16 ? 2 : 3;
          const delta = takeBits(extra);
          const newLen = code === 16 ? prev : 0;
          if (repeatLen !== newLen) {
            repeat = 0;
            repeatLen = newLen;
          }
          const old = repeat;
          if (repeat > 0) repeat = (repeat - 2) << extra;
          repeat += delta + 3;
          const added = repeat - old;
          if (symbol + added > alphabet) {
            throw new BgatError("CORRUPT_FONT_CONTAINER", "Brotli code length run overflow");
          }
          if (newLen !== 0) {
            budget -= added << (15 - newLen);
            if (budget < 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "Brotli repeat Kraft overflow");
            for (let k = 0; k < added; k++) lens[symbol++] = newLen;
          } else {
            symbol += added;
          }
        }
      }
      if (budget !== 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "incomplete Brotli complex Huffman tree");
      return buildHuffmanDecoder(lens, alphabet, 15);
    }

    function readBlockCount(lenHuff) {
      const sym = decodeSym(lenHuff);
      return BR_BLOCK_OFF[sym] + takeBits(BR_BLOCK_EXTRA[sym]);
    }

    function readBlockState() {
      const ntypes = readNtypes();
      if (ntypes < 2) {
        return { ntypes: 1, current: 0, previous: 1, count: 0x7fffffff, typeHuff: null, lenHuff: null };
      }
      const typeHuff = readPrefixCode(ntypes + 2);
      const lenHuff = readPrefixCode(26);
      const count = readBlockCount(lenHuff);
      return { ntypes, current: 0, previous: 1, count, typeHuff, lenHuff };
    }

    function switchBlock(bs) {
      const sym = decodeSym(bs.typeHuff);
      let next;
      if (sym === 0) next = bs.previous;
      else if (sym === 1) next = bs.current + 1 === bs.ntypes ? 0 : bs.current + 1;
      else next = sym - 2;
      if (next < 0 || next >= bs.ntypes) throw new BgatError("CORRUPT_FONT_CONTAINER", "invalid Brotli block switch");
      bs.previous = bs.current;
      bs.current = next;
      bs.count = readBlockCount(bs.lenHuff);
    }

    function readContextMap(size, ntrees) {
      const map = new Uint8Array(size);
      if (ntrees <= 1) return map;
      const rlemax = takeBits(1) === 0 ? 0 : takeBits(4) + 1;
      const cmHuff = readPrefixCode(ntrees + rlemax);
      let w = 0;
      while (w < size) {
        const sym = decodeSym(cmHuff);
        if (sym === 0) {
          w++;
        } else if (sym <= rlemax) {
          const reps = (1 << sym) + takeBits(sym);
          if (w + reps > size) throw new BgatError("CORRUPT_FONT_CONTAINER", "Brotli context map RLE overflow");
          w += reps;
        } else {
          map[w++] = sym - rlemax;
        }
      }
      if (takeBits(1) === 1) {
        const mtf = new Uint8Array(256);
        for (let i = 0; i < 256; i++) mtf[i] = i;
        for (let k = 0; k < size; k++) {
          const idx = map[k];
          const val = mtf[idx];
          map[k] = val;
          for (let j = idx; j > 0; j--) mtf[j] = mtf[j - 1];
          mtf[0] = val;
        }
      }
      return map;
    }

    function litContext(mode, p1, p2) {
      if (mode === 0) return p1 & 0x3f;
      if (mode === 1) return p1 >>> 2;
      if (mode === 2) return BR_LUT0[p1] | BR_LUT1[p2];
      // Signed mode (3)
      const s1 = p1 === 0 ? 0 : p1 <= 15 ? 1 : p1 <= 63 ? 2 : p1 <= 127 ? 3 : p1 <= 191 ? 4 : p1 <= 239 ? 5 : p1 <= 254 ? 6 : 7;
      const s2 = p2 === 0 ? 0 : p2 <= 15 ? 1 : p2 <= 63 ? 2 : p2 <= 127 ? 3 : p2 <= 191 ? 4 : p2 <= 239 ? 5 : p2 <= 254 ? 6 : 7;
      return (s1 << 3) | s2;
    }

    const wbits = readWbits();
    const maxWindow = (1 << wbits) - 16;
    const distRing = [4, 11, 15, 16];
    let p1 = 0, p2 = 0;
    let totalProduced = 0;
    let done = false;

    while (!done && outPos < stopAtLen) {
      const isLast = takeBits(1) === 1;
      if (isLast && takeBits(1) === 1) {
        done = true;
        break;
      }
      const mnib = takeBits(2);
      if (mnib === 3) {
        // Metadata block
        if (takeBits(1) !== 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "invalid Brotli metadata bit");
        const nbytes = takeBits(2);
        let mlen = 0;
        for (let i = 0; i < nbytes; i++) {
          const b = takeBits(8);
          if (i + 1 === nbytes && nbytes > 1 && b === 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "overlong Brotli metadata");
          mlen |= b << (i * 8);
        }
        alignByte();
        const skip = nbytes > 0 ? mlen + 1 : 0;
        for (let i = 0; i < skip; i++) takeBits(8);
        done = isLast;
        continue;
      }

      const nibbles = mnib + 4;
      const rawLen = takeBits(nibbles * 4);
      if (nibbles > 4 && (rawLen >>> ((nibbles - 1) * 4)) === 0) {
        throw new BgatError("CORRUPT_FONT_CONTAINER", "overlong Brotli MLEN");
      }
      const mlen = rawLen + 1;
      if (totalProduced + mlen > maxTotalLen) {
        throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "WOFF2 Brotli stream exceeds limit");
      }

      if (!isLast && takeBits(1) === 1) {
        // Uncompressed meta-block
        alignByte();
        for (let i = 0; i < mlen; i++) {
          const b = takeBits(8);
          p2 = p1; p1 = b;
          totalProduced++;
          if (outPos < stopAtLen) {
            out[outPos++] = b;
            if (outPos >= stopAtLen) return out;
          }
        }
        continue;
      }

      // Compressed meta-block
      const lblk = readBlockState();
      const iblk = readBlockState();
      const dblk = readBlockState();
      const npostfix = takeBits(2);
      const ndirect = takeBits(4) << npostfix;
      const modes = new Uint8Array(lblk.ntypes);
      for (let i = 0; i < lblk.ntypes; i++) modes[i] = takeBits(2);
      const ntreesL = readNtypes();
      const cmapL = readContextMap(64 * lblk.ntypes, ntreesL);
      const ntreesD = readNtypes();
      const cmapD = readContextMap(4 * dblk.ntypes, ntreesD);

      const litTrees = new Array(ntreesL);
      for (let i = 0; i < ntreesL; i++) litTrees[i] = readPrefixCode(256);
      const cmdTrees = new Array(iblk.ntypes);
      for (let i = 0; i < iblk.ntypes; i++) cmdTrees[i] = readPrefixCode(704);
      const distAlphabet = 16 + ndirect + (48 << npostfix);
      const distTrees = new Array(ntreesD);
      for (let i = 0; i < ntreesD; i++) distTrees[i] = readPrefixCode(distAlphabet);

      let made = 0;
      while (made < mlen && outPos < stopAtLen) {
        if (iblk.count === 0) switchBlock(iblk);
        iblk.count--;
        const csym = decodeSym(cmdTrees[iblk.current]);
        const cell = csym >>> 6;
        const ic = BR_CMD_INS_BASE[cell] + ((csym >>> 3) & 7);
        const cc = BR_CMD_COPY_BASE[cell] + (csym & 7);
        const implicitDist0 = cell < 2;
        const ilen = BR_INSERT_OFF[ic] + takeBits(BR_INSERT_EXTRA[ic]);
        const clen = BR_COPY_OFF[cc] + takeBits(BR_COPY_EXTRA[cc]);

        for (let i = 0; i < ilen; i++) {
          if (lblk.count === 0) switchBlock(lblk);
          lblk.count--;
          const ctx = litContext(modes[lblk.current], p1, p2);
          const treeIdx = cmapL[(lblk.current << 6) + ctx];
          const b = decodeSym(litTrees[treeIdx]);
          p2 = p1; p1 = b;
          made++;
          totalProduced++;
          if (outPos < stopAtLen) {
            out[outPos++] = b;
          }
          if (made >= mlen || outPos >= stopAtLen) break;
        }
        if (made >= mlen || outPos >= stopAtLen) break;

        let dcode = 0;
        let dist;
        if (implicitDist0) {
          dist = distRing[0];
        } else {
          if (dblk.count === 0) switchBlock(dblk);
          dblk.count--;
          const dctx = clen <= 2 ? 0 : clen >= 5 ? 3 : clen - 2;
          const dtree = cmapD[(dblk.current << 2) + dctx];
          dcode = decodeSym(distTrees[dtree]);
          if (dcode < 16) {
            if (dcode < 4) {
              dist = distRing[dcode];
            } else {
              const base = dcode < 10 ? distRing[0] : distRing[1];
              const delta = BR_SHORT_DELTA[dcode < 10 ? dcode - 4 : dcode - 10];
              dist = base + delta;
            }
            if (dist <= 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "non-positive Brotli distance");
          } else if (dcode < 16 + ndirect) {
            dist = dcode - 15;
          } else {
            const adj = dcode - ndirect - 16;
            const hcode = adj >>> npostfix;
            const lcode = adj & ((1 << npostfix) - 1);
            const ndistbits = 1 + (hcode >>> 1);
            const offset = ((2 + (hcode & 1)) << ndistbits) - 4;
            const dextra = takeBits(ndistbits);
            dist = ((offset + dextra) << npostfix) + lcode + ndirect + 1;
          }
        }

        const maxDist = Math.min(outPos, maxWindow);
        if (dist > maxDist) {
          throw new BgatError(
            "UNSUPPORTED_FONT_FORMAT",
            "WOFF2 stream references Brotli static dictionary outside window; use a bglyph-built WOFF2 or static .ttf"
          );
        }
        if (dcode !== 0) {
          distRing[3] = distRing[2];
          distRing[2] = distRing[1];
          distRing[1] = distRing[0];
          distRing[0] = dist;
        }
        for (let i = 0; i < clen && made < mlen && outPos < stopAtLen; i++) {
          const b = out[outPos - dist];
          out[outPos++] = b;
          p2 = p1; p1 = b;
          made++;
          totalProduced++;
        }
      }
      done = isLast;
    }

    if (outPos < stopAtLen) {
      throw new BgatError("CORRUPT_FONT_CONTAINER", "WOFF2 Brotli stream ended before declared table length");
    }
    return out;
  }

  // ============================================================================
  // 6. Font Container (.ttf / .woff2) & BGAT v1/v2 Parsing and Validation
  // ============================================================================
  function readWoff2UIntBase128(bytes, state) {
    let accum = 0;
    for (let i = 0; i < 5; i++) {
      if (state.cursor >= bytes.length) {
        throw new BgatError("CORRUPT_FONT_CONTAINER", "truncated WOFF2 UIntBase128");
      }
      const b = bytes[state.cursor++];
      if (i === 0 && b === 0x80) {
        throw new BgatError("CORRUPT_FONT_CONTAINER", "leading 0x80 in UIntBase128");
      }
      if ((accum & 0xfe000000) !== 0) {
        throw new BgatError("CORRUPT_FONT_CONTAINER", "UIntBase128 overflow");
      }
      accum = ((accum << 7) | (b & 0x7f)) >>> 0;
      if ((b & 0x80) === 0) return accum;
    }
    throw new BgatError("CORRUPT_FONT_CONTAINER", "overlong UIntBase128");
  }

  function extractBgatTableFromFont(fontBytes, limits) {
    const bytes = toUint8Array(fontBytes);
    if (bytes.length < 12) {
      throw new BgatError("CORRUPT_FONT_CONTAINER", "file shorter than 12 bytes");
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sig = dv.getUint32(0, false);

    // Reject unsupported font container signatures explicitly
    if (sig === 0x774f4646) {
      throw new BgatError("UNSUPPORTED_FONT_FORMAT", "WOFF 1.0 container is not supported");
    }
    if (sig === 0x74746366) {
      throw new BgatError("UNSUPPORTED_FONT_FORMAT", "TrueType Collection (.ttc) is not supported");
    }
    if (sig === 0x4f54544f) {
      throw new BgatError("UNSUPPORTED_FONT_FORMAT", "OpenType-CFF (OTTO) is not supported");
    }

    // WOFF 2.0 ("wOF2")
    if (sig === 0x774f4632) {
      if (bytes.length < 48) {
        throw new BgatError("CORRUPT_FONT_CONTAINER", "truncated WOFF2 header");
      }
      const flavor = dv.getUint32(4, false);
      if (flavor !== 0x00010000 && flavor !== 0x74727565) {
        throw new BgatError("UNSUPPORTED_FONT_FORMAT", "unsupported WOFF2 flavor");
      }
      const declaredLen = dv.getUint32(8, false);
      if (declaredLen > bytes.length) {
        throw new BgatError("CORRUPT_FONT_CONTAINER", "truncated WOFF2 payload");
      }
      const numTables = dv.getUint16(12, false);
      const compSize = dv.getUint32(20, false);
      if (numTables === 0) throw new BgatError("CORRUPT_FONT_CONTAINER", "0 WOFF2 tables");
      if (numTables > limits.maxFontTables) {
        throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "WOFF2 table count " + numTables);
      }

      const st = { cursor: 48 };
      const seenTags = new Set();
      let streamOffset = 0;
      let bgatOffset = -1;
      let bgatLength = 0;

      for (let i = 0; i < numTables; i++) {
        if (st.cursor >= bytes.length) throw new BgatError("CORRUPT_FONT_CONTAINER", "truncated WOFF2 directory");
        const flags = bytes[st.cursor++];
        const kidx = flags & 0x3f;
        const xform = (flags >>> 6) & 0x03;
        let tag;
        if (kidx < 63) {
          tag = WOFF2_KNOWN_TAGS[kidx];
        } else {
          if (st.cursor + 4 > bytes.length) throw new BgatError("CORRUPT_FONT_CONTAINER", "truncated WOFF2 tag");
          tag = String.fromCharCode(
            bytes[st.cursor],
            bytes[st.cursor + 1],
            bytes[st.cursor + 2],
            bytes[st.cursor + 3]
          );
          st.cursor += 4;
        }
        if (seenTags.has(tag)) {
          throw new BgatError("CORRUPT_FONT_CONTAINER", "duplicate WOFF2 table tag " + tag);
        }
        seenTags.add(tag);

        const origLen = readWoff2UIntBase128(bytes, st);
        let hasTransformLen = false;
        if (tag === "glyf" || tag === "loca") {
          hasTransformLen = xform !== 3;
        } else if (tag === "hmtx") {
          hasTransformLen = xform !== 0;
        } else if (xform !== 0) {
          throw new BgatError("UNSUPPORTED_FONT_FORMAT", "unsupported WOFF2 transform on " + tag);
        }
        const streamLen = hasTransformLen ? readWoff2UIntBase128(bytes, st) : origLen;
        if (streamOffset + streamLen > limits.maxWoff2DecompressedBytes) {
          throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "WOFF2 decompressed bytes exceed limit");
        }
        if (tag === "BGAT") {
          bgatOffset = streamOffset;
          bgatLength = streamLen;
        }
        streamOffset += streamLen;
      }

      if (st.cursor + compSize > declaredLen) {
        throw new BgatError("CORRUPT_FONT_CONTAINER", "WOFF2 compressed stream exceeds declared size");
      }
      if (bgatOffset < 0) {
        return { format: "woff2", bgatBytes: null };
      }
      if (bgatLength === 0) {
        throw new BgatError("CORRUPT_BGAT_TABLE", "empty BGAT table");
      }
      const compSlice = bytes.subarray(st.cursor, st.cursor + compSize);
      const decompPrefix = brotliDecompressPrefix(
        compSlice,
        bgatOffset + bgatLength,
        limits.maxWoff2DecompressedBytes
      );
      return {
        format: "woff2",
        bgatBytes: decompPrefix.subarray(bgatOffset, bgatOffset + bgatLength)
      };
    }

    // Static TrueType SFNT (.ttf)
    if (sig !== 0x00010000 && sig !== 0x74727565) {
      throw new BgatError("UNSUPPORTED_FONT_FORMAT", "unrecognized font signature");
    }
    const numTables = dv.getUint16(4, false);
    if (numTables === 0 || 12 + numTables * 16 > bytes.length) {
      throw new BgatError("CORRUPT_FONT_CONTAINER", "invalid SFNT table directory");
    }
    if (numTables > limits.maxFontTables) {
      throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "SFNT table count " + numTables);
    }

    const seenTags = new Set();
    let bgatSlice = null;
    for (let i = 0; i < numTables; i++) {
      const base = 12 + i * 16;
      const tag = String.fromCharCode(bytes[base], bytes[base + 1], bytes[base + 2], bytes[base + 3]);
      if (seenTags.has(tag)) {
        throw new BgatError("CORRUPT_FONT_CONTAINER", "duplicate SFNT table tag " + tag);
      }
      seenTags.add(tag);
      const off = dv.getUint32(base + 8, false);
      const len = dv.getUint32(base + 12, false);
      if (off > bytes.length || len > bytes.length - off) {
        throw new BgatError("CORRUPT_FONT_CONTAINER", "SFNT table " + tag + " extends past EOF");
      }
      if (tag === "CFF " || tag === "CFF2" || tag === "fvar" || tag === "gvar") {
        throw new BgatError("UNSUPPORTED_FONT_FORMAT", "CFF or variable font is not supported");
      }
      if (tag === "BGAT") {
        bgatSlice = bytes.subarray(off, off + len);
      }
    }
    return { format: "ttf", bgatBytes: bgatSlice };
  }

  function validateAttachmentId(id) {
    if (typeof id !== "string" || id.length === 0 || id.length > 128) return false;
    if (id.trim() !== id) return false;
    for (let i = 0; i < id.length; i++) {
      const c = id.charCodeAt(i);
      if (c <= 0x1f || c === 0x7f || c === 47 || c === 92 || c === 44 || c === 58) return false;
    }
    return true;
  }

  const WIN_RESERVED_STEMS = new Set([
    "con", "prn", "aux", "nul",
    "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
    "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
    "com\u00b9", "com\u00b2", "com\u00b3", "lpt\u00b9", "lpt\u00b2", "lpt\u00b3"
  ]);

  function validateStoredFilename(name, attachmentId) {
    if (typeof name !== "string" || name.length === 0) {
      throw new BgatError("INVALID_ATTACHMENT_NAME", "empty filename", attachmentId);
    }
    const utf8 = utf8Encoder.encode(name);
    if (utf8.length === 0 || utf8.length > 255) {
      throw new BgatError("INVALID_ATTACHMENT_NAME", "UTF-8 byte length out of 1..255", attachmentId);
    }
    if (name === "." || name === ".." || name.endsWith(" ") || name.endsWith(".")) {
      throw new BgatError("INVALID_ATTACHMENT_NAME", name, attachmentId);
    }
    for (let i = 0; i < name.length; i++) {
      const c = name.charCodeAt(i);
      if (
        c <= 0x1f || c === 0x7f ||
        c === 47 || c === 92 || c === 58 || c === 60 || c === 62 ||
        c === 34 || c === 124 || c === 63 || c === 42
      ) {
        throw new BgatError("INVALID_ATTACHMENT_NAME", name, attachmentId);
      }
    }
    const stem = name.split(".")[0].trim().toLowerCase();
    if (WIN_RESERVED_STEMS.has(stem)) {
      throw new BgatError("INVALID_ATTACHMENT_NAME", name, attachmentId);
    }
  }

  function canonicalFilenameCollisionKey(name) {
    const nfc = name.normalize("NFC");
    let folded = "";
    for (const ch of nfc) {
      const cp = ch.codePointAt(0);
      // Fold fullwidth ASCII uppercase A..Z (U+FF21..U+FF3A) -> fullwidth lowercase (U+FF41..U+FF5A)
      if (cp >= 0xff21 && cp <= 0xff3a) {
        folded += String.fromCodePoint(cp + 0x20);
      } else {
        folded += ch.toLowerCase();
      }
    }
    return folded;
  }

  // Strict JSON duplicate-key scanner (RFC 8259) so duplicate keys in untrusted BGAT JSON cannot shadow each other
  function rejectDuplicateJsonKeys(jsonText) {
    let i = 0;
    const n = jsonText.length;
    function skipWs() {
      while (i < n) {
        const c = jsonText.charCodeAt(i);
        if (c === 32 || c === 9 || c === 10 || c === 13) i++;
        else break;
      }
    }
    function readStr() {
      const start = i;
      i++; // '"'
      while (i < n) {
        const c = jsonText.charCodeAt(i);
        if (c === 34) {
          i++;
          return JSON.parse(jsonText.slice(start, i));
        }
        if (c === 92) i += 2;
        else i++;
      }
      throw new BgatError("CORRUPT_BGAT_TABLE", "unterminated JSON string");
    }
    function scanVal() {
      skipWs();
      if (i >= n) throw new BgatError("CORRUPT_BGAT_TABLE", "unexpected EOF in BGAT JSON");
      const c = jsonText.charCodeAt(i);
      if (c === 123) {
        i++;
        skipWs();
        const keys = new Set();
        if (i < n && jsonText.charCodeAt(i) === 125) { i++; return; }
        while (i < n) {
          skipWs();
          if (jsonText.charCodeAt(i) !== 34) throw new BgatError("CORRUPT_BGAT_TABLE", "expected JSON key");
          const k = readStr();
          if (keys.has(k)) throw new BgatError("CORRUPT_BGAT_TABLE", "duplicate JSON key '" + k + "'");
          keys.add(k);
          skipWs();
          if (jsonText.charCodeAt(i) !== 58) throw new BgatError("CORRUPT_BGAT_TABLE", "expected ':'");
          i++;
          scanVal();
          skipWs();
          const sep = jsonText.charCodeAt(i);
          if (sep === 44) { i++; continue; }
          if (sep === 125) { i++; return; }
          throw new BgatError("CORRUPT_BGAT_TABLE", "invalid JSON object separator");
        }
      } else if (c === 91) {
        i++;
        skipWs();
        if (i < n && jsonText.charCodeAt(i) === 93) { i++; return; }
        while (i < n) {
          scanVal();
          skipWs();
          const sep = jsonText.charCodeAt(i);
          if (sep === 44) { i++; continue; }
          if (sep === 93) { i++; return; }
          throw new BgatError("CORRUPT_BGAT_TABLE", "invalid JSON array separator");
        }
      } else if (c === 34) {
        readStr();
      } else {
        while (i < n) {
          const ch = jsonText.charCodeAt(i);
          if (ch === 44 || ch === 93 || ch === 125 || ch === 32 || ch === 9 || ch === 10 || ch === 13) break;
          i++;
        }
      }
    }
    scanVal();
  }

  function isNonNegSafeInt(v) {
    return typeof v === "number" && Number.isInteger(v) && v >= 0 && Number.isSafeInteger(v);
  }

  function validateKdfParams(kdfObj, limits, attachmentId) {
    if (!kdfObj || typeof kdfObj !== "object" || Array.isArray(kdfObj)) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "missing kdf object", attachmentId);
    }
    const keys = Object.keys(kdfObj);
    if (
      keys.length !== 5 ||
      !keys.includes("alg") || !keys.includes("ops") ||
      !keys.includes("memKib") || !keys.includes("parallelism") || !keys.includes("saltHex")
    ) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "invalid kdf keys", attachmentId);
    }
    if (kdfObj.alg !== "argon2id13") {
      throw new BgatError("UNSUPPORTED_KDF_PARAMS", String(kdfObj.alg), attachmentId);
    }
    if (!isNonNegSafeInt(kdfObj.parallelism) || kdfObj.parallelism !== 1) {
      throw new BgatError("UNSUPPORTED_KDF_PARAMS", "parallelism=" + kdfObj.parallelism, attachmentId);
    }
    if (!isNonNegSafeInt(kdfObj.ops) || kdfObj.ops < 1 || kdfObj.ops > limits.maxKdfOps) {
      throw new BgatError("KDF_LIMIT_EXCEEDED", "ops=" + kdfObj.ops, attachmentId);
    }
    if (!isNonNegSafeInt(kdfObj.memKib) || kdfObj.memKib < 8192 || kdfObj.memKib > limits.maxKdfMemKib) {
      throw new BgatError("KDF_LIMIT_EXCEEDED", "memKib=" + kdfObj.memKib, attachmentId);
    }
    const saltBytes = hexToBytesStrictLower(kdfObj.saltHex, 16);
    if (!saltBytes) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "invalid 16-byte saltHex", attachmentId);
    }
    return {
      alg: "argon2id13",
      ops: kdfObj.ops,
      memKib: kdfObj.memKib,
      parallelism: 1,
      saltHex: kdfObj.saltHex,
      saltBytes
    };
  }

  function validateAeadParams(aeadObj, attachmentId) {
    if (!aeadObj || typeof aeadObj !== "object" || Array.isArray(aeadObj)) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "missing aead object", attachmentId);
    }
    const keys = Object.keys(aeadObj);
    if (keys.length !== 2 || !keys.includes("alg") || !keys.includes("nonceHex")) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "invalid aead keys", attachmentId);
    }
    if (aeadObj.alg !== "xchacha20poly1305_ietf") {
      throw new BgatError("UNSUPPORTED_AEAD_PARAMS", String(aeadObj.alg), attachmentId);
    }
    const nonceBytes = hexToBytesStrictLower(aeadObj.nonceHex, 24);
    if (!nonceBytes) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "invalid 24-byte nonceHex", attachmentId);
    }
    return {
      alg: "xchacha20poly1305_ietf",
      nonceHex: aeadObj.nonceHex,
      nonceBytes
    };
  }

  function parseBgatIndex(bgatBytes, limits) {
    if (bgatBytes.length < 12) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "BGAT header shorter than 12 bytes");
    }
    if (
      bgatBytes[0] !== 0x42 || bgatBytes[1] !== 0x47 ||
      bgatBytes[2] !== 0x41 || bgatBytes[3] !== 0x54
    ) {
      throw new BgatError("UNKNOWN_BGAT_FORMAT");
    }
    const dv = new DataView(bgatBytes.buffer, bgatBytes.byteOffset, bgatBytes.byteLength);
    const version = dv.getUint16(4, false);
    if (version !== 1 && version !== 2) {
      throw new BgatError("UNSUPPORTED_BGAT_VERSION", "v" + version);
    }
    const reserved = dv.getUint16(6, false);
    if (reserved !== 0) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "non-zero reserved header field");
    }
    const indexLen = dv.getUint32(8, false);
    if (indexLen > limits.maxIndexBytes) {
      throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "BGAT index bytes " + indexLen);
    }
    const dataStart = 12 + indexLen;
    if (dataStart > bgatBytes.length) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "BGAT index extends past table end");
    }

    const indexText = decodeUtf8Strict(bgatBytes.subarray(12, dataStart), "CORRUPT_BGAT_TABLE", "index UTF-8");
    let root;
    try {
      root = JSON.parse(indexText);
    } catch (_e) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "malformed BGAT JSON index");
    }
    rejectDuplicateJsonKeys(indexText);

    if (!root || typeof root !== "object" || Array.isArray(root)) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "BGAT index root must be an object");
    }
    const rootKeys = Object.keys(root);
    if (rootKeys.length !== 1 || rootKeys[0] !== "entries" || !Array.isArray(root.entries)) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "BGAT index must contain only 'entries' array");
    }
    if (root.entries.length > limits.maxAttachments) {
      throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "attachment count " + root.entries.length);
    }

    const maxSingleCt = limits.maxSingleBytes + MAX_CIPHERTEXT_OVERHEAD_BYTES;
    const maxTotalStored =
      version === 1
        ? limits.maxTotalBytes
        : limits.maxTotalBytes + root.entries.length * MAX_CIPHERTEXT_OVERHEAD_BYTES;

    const seenIds = new Set();
    const seenPublicNames = new Set();
    const entries = [];
    let expectedOffset = 0;

    for (let i = 0; i < root.entries.length; i++) {
      const ev = root.entries[i];
      if (!ev || typeof ev !== "object" || Array.isArray(ev)) {
        throw new BgatError("CORRUPT_BGAT_TABLE", "entry[" + i + "] must be an object");
      }
      const ekeys = Object.keys(ev);
      let protection = "none";

      if (version === 1) {
        if (
          ekeys.length !== 5 ||
          !ekeys.includes("id") || !ekeys.includes("name") ||
          !ekeys.includes("offset") || !ekeys.includes("length") || !ekeys.includes("sha256")
        ) {
          throw new BgatError("CORRUPT_BGAT_TABLE", "invalid BGAT v1 entry keys");
        }
      } else {
        if (ev.protection !== "none" && ev.protection !== "passphrase") {
          throw new BgatError("CORRUPT_BGAT_TABLE", "invalid BGAT v2 protection mode");
        }
        protection = ev.protection;
        if (protection === "none") {
          if (
            ekeys.length !== 6 ||
            !ekeys.includes("id") || !ekeys.includes("protection") || !ekeys.includes("name") ||
            !ekeys.includes("offset") || !ekeys.includes("length") || !ekeys.includes("sha256")
          ) {
            throw new BgatError("CORRUPT_BGAT_TABLE", "invalid BGAT v2 unprotected entry keys");
          }
        } else {
          if (
            ekeys.length !== 6 ||
            !ekeys.includes("id") || !ekeys.includes("protection") ||
            !ekeys.includes("offset") || !ekeys.includes("length") ||
            !ekeys.includes("kdf") || !ekeys.includes("aead")
          ) {
            throw new BgatError("CORRUPT_BGAT_TABLE", "invalid BGAT v2 protected entry keys");
          }
        }
      }

      if (!validateAttachmentId(ev.id)) {
        throw new BgatError("CORRUPT_BGAT_TABLE", "invalid attachment ID", String(ev.id || ""));
      }
      if (seenIds.has(ev.id)) {
        throw new BgatError("CORRUPT_BGAT_TABLE", "duplicate attachment ID '" + ev.id + "'", ev.id);
      }
      seenIds.add(ev.id);

      if (!isNonNegSafeInt(ev.offset) || !isNonNegSafeInt(ev.length)) {
        throw new BgatError("CORRUPT_BGAT_TABLE", "non-integer offset/length", ev.id);
      }
      if (ev.offset !== expectedOffset) {
        throw new BgatError("CORRUPT_BGAT_TABLE", "non-contiguous entry offset", ev.id);
      }
      if (expectedOffset + ev.length > maxTotalStored) {
        throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "total stored bytes exceed limit", ev.id);
      }
      expectedOffset += ev.length;

      if (protection === "none") {
        if (ev.length > limits.maxSingleBytes) {
          throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "single attachment bytes " + ev.length, ev.id);
        }
        validateStoredFilename(ev.name, ev.id);
        const nkey = canonicalFilenameCollisionKey(ev.name);
        if (seenPublicNames.has(nkey)) {
          throw new BgatError("DUPLICATE_ATTACHMENT_NAME", ev.name, ev.id);
        }
        seenPublicNames.add(nkey);
        if (!isValidLowerHex64(ev.sha256)) {
          throw new BgatError("CORRUPT_BGAT_TABLE", "invalid sha256 hex", ev.id);
        }
        entries.push({
          id: ev.id,
          protection: "none",
          locked: false,
          name: ev.name,
          offset: ev.offset,
          length: ev.length,
          sha256: ev.sha256,
          kdf: null,
          aead: null
        });
      } else {
        if (ev.length < MIN_CIPHERTEXT_BYTES) {
          throw new BgatError("CORRUPT_BGAT_TABLE", "ciphertext shorter than 63-byte envelope", ev.id);
        }
        if (ev.length > maxSingleCt) {
          throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "ciphertext exceeds single-item ceiling", ev.id);
        }
        const kdf = validateKdfParams(ev.kdf, limits, ev.id);
        const aead = validateAeadParams(ev.aead, ev.id);
        entries.push({
          id: ev.id,
          protection: "passphrase",
          locked: true,
          name: "",
          offset: ev.offset,
          length: ev.length,
          sha256: "",
          kdf,
          aead
        });
      }
    }

    if (dataStart + expectedOffset !== bgatBytes.length) {
      throw new BgatError("CORRUPT_BGAT_TABLE", "BGAT payload region size mismatch");
    }

    return {
      version,
      dataStart,
      totalBytes: expectedOffset,
      entries
    };
  }

  function decryptBgp2EntrySync(entry, ciphertext, passphrase, limits) {
    if (typeof passphrase !== "string" || passphrase.length === 0) {
      if (passphrase === "") {
        throw new BgatError("EMPTY_PASSPHRASE", "", entry.id);
      }
      throw new BgatError("PASSPHRASE_REQUIRED", "", entry.id);
    }
    const passBytes = normalizePassphraseUtf8(passphrase, entry.id);
    let key = null;
    let inner = null;
    try {
      key = deriveArgon2id13Key(passBytes, entry.kdf.saltBytes, entry.kdf.ops, entry.kdf.memKib);
      const aad = encodeBgatV2Aad(entry.id, entry.kdf, entry.aead);
      inner = xchacha20Poly1305Open(key, entry.aead.nonceBytes, aad, ciphertext);
      if (!inner) {
        throw new BgatError("ATTACHMENT_AUTH_FAILED", "", entry.id);
      }
      if (
        inner.length < INNER_HEADER_FIXED_BYTES + 1 ||
        inner[0] !== 0x42 || inner[1] !== 0x47 || inner[2] !== 0x50 || inner[3] !== 0x32
      ) {
        throw new BgatError("CORRUPT_BGAT_TABLE", "invalid decrypted BGP2 header", entry.id);
      }
      const dv = new DataView(inner.buffer, inner.byteOffset, inner.byteLength);
      const nameLen = dv.getUint16(4, false);
      if (nameLen === 0 || nameLen > 255 || INNER_HEADER_FIXED_BYTES + nameLen > inner.length) {
        throw new BgatError("CORRUPT_BGAT_TABLE", "invalid decrypted filename length", entry.id);
      }
      const nameEnd = 6 + nameLen;
      const decName = decodeUtf8Strict(inner.subarray(6, nameEnd), "CORRUPT_BGAT_TABLE", "decrypted filename UTF-8");
      validateStoredFilename(decName, entry.id);

      const plainLenHi = dv.getUint32(nameEnd, false);
      const plainLenLo = dv.getUint32(nameEnd + 4, false);
      const declaredPlainLen = plainLenHi * 4294967296 + plainLenLo;
      const shaOff = nameEnd + 8;
      const dataOff = shaOff + 32;
      const actualPlainLen = inner.length - dataOff;
      if (declaredPlainLen !== actualPlainLen) {
        throw new BgatError("CORRUPT_BGAT_TABLE", "decrypted payload length mismatch", entry.id);
      }
      if (actualPlainLen > limits.maxSingleBytes) {
        throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "decrypted size " + actualPlainLen, entry.id);
      }
      const expectedSha = inner.subarray(shaOff, dataOff);
      const payloadSlice = inner.subarray(dataOff, inner.length);
      const actualSha = sha256Bytes(payloadSlice);
      if (!ctEqual(expectedSha, actualSha)) {
        throw new BgatError("ATTACHMENT_DIGEST_MISMATCH", "", entry.id);
      }
      const outBytes = payloadSlice.slice();
      return {
        id: entry.id,
        protection: "passphrase",
        name: decName,
        length: outBytes.length,
        sha256: bytesToHex(actualSha),
        bytes: outBytes
      };
    } finally {
      zeroize(passBytes);
      zeroize(key);
      zeroize(inner);
    }
  }

  function extractSingleFromParsedSync(parsed, bgatBytes, id, passphrase, limits) {
    const entry = parsed.entries.find(function (e) { return e.id === id; });
    if (!entry) {
      throw new BgatError("UNKNOWN_ATTACHMENT_ID", id, id);
    }
    const slice = bgatBytes.subarray(parsed.dataStart + entry.offset, parsed.dataStart + entry.offset + entry.length);
    if (entry.protection === "none") {
      const actualSha = bytesToHex(sha256Bytes(slice));
      if (actualSha !== entry.sha256) {
        throw new BgatError("ATTACHMENT_DIGEST_MISMATCH", entry.id, entry.id);
      }
      return {
        id: entry.id,
        protection: "none",
        name: entry.name,
        length: slice.length,
        sha256: actualSha,
        bytes: slice.slice()
      };
    }
    return decryptBgp2EntrySync(entry, slice, passphrase, limits);
  }

  // ============================================================================
  // 7. Optional Non-Blocking Web Worker Dispatch for Argon2id (60fps Browser UI)
  // ============================================================================
  let cachedWorkerUrl = null;
  let workerDisabled = false;

  function canUseInlineWorker() {
    if (workerDisabled) return false;
    return (
      typeof window !== "undefined" &&
      typeof Worker === "function" &&
      typeof Blob === "function" &&
      typeof URL !== "undefined" &&
      typeof URL.createObjectURL === "function"
    );
  }

  function runDecryptInWorker(entry, ciphertext, passphrase, limits) {
    return new Promise(function (resolve, reject) {
      try {
        if (!cachedWorkerUrl) {
          // Self-hosted worker source built directly from factory.toString()
          const src =
            "const BgatUnlocker = (" + factory.toString() + ")();\n" +
            "self.onmessage = function(ev) {\n" +
            "  const d = ev.data;\n" +
            "  try {\n" +
            "    const res = BgatUnlocker._decryptEntryInternal(d.entry, new Uint8Array(d.ct), d.passphrase, d.limits);\n" +
            "    self.postMessage({ ok: true, id: res.id, protection: res.protection, name: res.name, length: res.length, sha256: res.sha256, buf: res.bytes.buffer }, [res.bytes.buffer]);\n" +
            "  } catch (err) {\n" +
            "    self.postMessage({ ok: false, code: err.code || 'ATTACHMENT_AUTH_FAILED', attachmentId: err.attachmentId || '' });\n" +
            "  }\n" +
            "};\n";
          cachedWorkerUrl = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
        }
        const worker = new Worker(cachedWorkerUrl);
        const ctCopy = ciphertext.slice();
        const safeEntry = {
          id: entry.id,
          kdf: {
            alg: entry.kdf.alg,
            ops: entry.kdf.ops,
            memKib: entry.kdf.memKib,
            parallelism: entry.kdf.parallelism,
            saltBytes: entry.kdf.saltBytes.slice()
          },
          aead: {
            alg: entry.aead.alg,
            nonceBytes: entry.aead.nonceBytes.slice()
          }
        };
        worker.onmessage = function (ev) {
          worker.terminate();
          if (ev.data && ev.data.ok) {
            resolve({
              id: ev.data.id,
              protection: ev.data.protection,
              name: ev.data.name,
              length: ev.data.length,
              sha256: ev.data.sha256,
              bytes: new Uint8Array(ev.data.buf)
            });
          } else {
            reject(new BgatError((ev.data && ev.data.code) || "ATTACHMENT_AUTH_FAILED", "", (ev.data && ev.data.attachmentId) || entry.id));
          }
        };
        worker.onerror = function () {
          worker.terminate();
          workerDisabled = true;
          try {
            resolve(decryptBgp2EntrySync(entry, ciphertext, passphrase, limits));
          } catch (e2) {
            reject(e2);
          }
        };
        worker.postMessage({ entry: safeEntry, ct: ctCopy.buffer, passphrase, limits }, [ctCopy.buffer]);
      } catch (_workerInitErr) {
        workerDisabled = true;
        try {
          resolve(decryptBgp2EntrySync(entry, ciphertext, passphrase, limits));
        } catch (e2) {
          reject(e2);
        }
      }
    });
  }

  // ============================================================================
  // 8. Public API
  // ============================================================================

  /**
   * Inspects a .ttf or .woff2 font binary without requiring any passphrases.
   * Protected BGAT v2 entries report `{ id, protection: "passphrase", locked: true, length }`
   * without exposing encrypted filenames or hashes.
   */
  function inspectFont(fontBytes, options) {
    const limits = resolveLimits(options && options.limits);
    const container = extractBgatTableFromFont(fontBytes, limits);
    if (!container.bgatBytes) {
      return {
        format: container.format,
        hasBgatTable: false,
        bgatVersion: 0,
        attachmentCount: 0,
        totalBytes: 0,
        entries: []
      };
    }
    const parsed = parseBgatIndex(container.bgatBytes, limits);
    const publicEntries = parsed.entries.map(function (e) {
      if (e.protection === "none") {
        return {
          id: e.id,
          protection: "none",
          locked: false,
          name: e.name,
          length: e.length,
          sha256: e.sha256
        };
      }
      return {
        id: e.id,
        protection: "passphrase",
        locked: true,
        length: e.length,
        ciphertextBytes: e.length,
        kdf: {
          alg: e.kdf.alg,
          ops: e.kdf.ops,
          memKib: e.kdf.memKib,
          parallelism: e.kdf.parallelism
        },
        aead: {
          alg: e.aead.alg
        }
      };
    });

    return {
      format: container.format,
      hasBgatTable: true,
      bgatVersion: parsed.version,
      attachmentCount: publicEntries.length,
      totalBytes: parsed.totalBytes,
      entries: publicEntries
    };
  }

  /**
   * Authenticates, decrypts (if protected), and extracts a single attachment by ID.
   * Runs Argon2id13 in a background Web Worker by default when in a browser.
   */
  async function extractAttachment(fontBytes, id, passphrase, options) {
    const opts = options || {};
    const limits = resolveLimits(opts.limits);
    const container = extractBgatTableFromFont(fontBytes, limits);
    if (!container.bgatBytes) {
      throw new BgatError("NO_ATTACHMENTS_PRESENT");
    }
    const parsed = parseBgatIndex(container.bgatBytes, limits);
    const entry = parsed.entries.find(function (e) { return e.id === id; });
    if (!entry) {
      throw new BgatError("UNKNOWN_ATTACHMENT_ID", id, id);
    }
    const slice = container.bgatBytes.subarray(
      parsed.dataStart + entry.offset,
      parsed.dataStart + entry.offset + entry.length
    );

    if (entry.protection === "none") {
      return extractSingleFromParsedSync(parsed, container.bgatBytes, id, undefined, limits);
    }

    if (typeof passphrase !== "string" || passphrase.length === 0) {
      if (passphrase === "") throw new BgatError("EMPTY_PASSPHRASE", "", id);
      throw new BgatError("PASSPHRASE_REQUIRED", "", id);
    }
    // Pre-check UTF-8 NFC length synchronously before spawning Worker
    const preCheck = normalizePassphraseUtf8(passphrase, id);
    zeroize(preCheck);

    const useWorker = opts.useWorker !== false && canUseInlineWorker();
    if (useWorker) {
      return runDecryptInWorker(entry, slice, passphrase, limits);
    }
    return decryptBgp2EntrySync(entry, slice, passphrase, limits);
  }

  /**
   * Cryptographically verifies a single attachment (wiping decrypted bytes immediately).
   */
  async function verifyAttachment(fontBytes, id, passphrase, options) {
    const extracted = await extractAttachment(fontBytes, id, passphrase, options);
    const meta = {
      id: extracted.id,
      protection: extracted.protection,
      verified: true,
      name: extracted.name,
      length: extracted.length,
      sha256: extracted.sha256
    };
    zeroize(extracted.bytes);
    return meta;
  }

  /**
   * All-or-nothing batch extraction across multiple attachment IDs (`[{ id, passphrase? }]`).
   * Authenticates all selected items and verifies zero post-decryption filename collisions
   * before returning any plaintext items.
   */
  async function extractAttachments(fontBytes, requests, options) {
    const opts = options || {};
    const limits = resolveLimits(opts.limits);
    if (!Array.isArray(requests) || requests.length === 0) {
      return [];
    }
    const results = [];
    const seenNames = new Map();
    let totalPlain = 0;

    try {
      for (let i = 0; i < requests.length; i++) {
        const req = requests[i];
        const item = await extractAttachment(fontBytes, req.id, req.passphrase, opts);
        totalPlain += item.length;
        if (totalPlain > limits.maxTotalBytes) {
          zeroize(item.bytes);
          throw new BgatError("ATTACHMENT_LIMIT_EXCEEDED", "total extracted bytes " + totalPlain, req.id);
        }
        const nkey = canonicalFilenameCollisionKey(item.name);
        if (seenNames.has(nkey)) {
          zeroize(item.bytes);
          throw new BgatError("DUPLICATE_ATTACHMENT_NAME", item.name + " vs " + seenNames.get(nkey), req.id);
        }
        seenNames.set(nkey, item.name);
        results.push(item);
      }
      return results;
    } catch (err) {
      for (let i = 0; i < results.length; i++) {
        zeroize(results[i].bytes);
      }
      throw err;
    }
  }

  /**
   * Triggers a local browser file download for an extracted attachment (`{ name, bytes }`).
   */
  function triggerDownload(extractedItem) {
    if (typeof document === "undefined" || !extractedItem || !extractedItem.bytes) return;
    const blob = new Blob([extractedItem.bytes], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = extractedItem.name;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  return Object.freeze({
    DEFAULT_LIMITS,
    BgatError,
    inspectFont,
    verifyAttachment,
    extractAttachment,
    extractAttachments,
    triggerDownload,
    _decryptEntryInternal: decryptBgp2EntrySync
  });
});
