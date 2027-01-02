/*!
 * BloodyGlyphantom Cross-Browser Single-Run OpenType Shaper (bglyph-shaper.js)
 * SPDX-License-Identifier: Zlib
 *
 * Zero-dependency, 100% client-side OpenType single-run shaper and hybrid
 * DOM / inline-SVG renderer for BloodyGlyphantom (.ttf and .woff2) fonts.
 *
 * Eliminates OS and browser run-segmentation discrepancies — including:
 *   - Mixed CJK + ASCII/Latin/digits/spaces (e.g. "管理番号A-031")
 *   - Chromium Blink RunSegmenter Kanji + Hiragana/Katakana splits (e.g. "あなたは誰ですか")
 *
 * Trigger rules are read directly from the font binary's OpenType `cmap`, `GSUB`,
 * `hmtx`, `loca`, and `glyf` tables — zero trigger strings or answers are ever
 * hardcoded in HTML or JavaScript.
 *
 * Compatible with:
 *   - Classic <script src="./bglyph-shaper.js"></script> (including offline file://)
 *   - Web Workers and modern ES bundlers / CommonJS / Node.js 18+
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.BglyphShaper = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  const DEFAULT_LIMITS = Object.freeze({
    maxFontTables: 256,
    maxWoff2DecompressedBytes: 268435456, // 256 MiB
    maxInputChars: 262144,
    maxOutputGlyphsPerLine: 65536
  });

  const MESSAGES = {
    CORRUPT_FONT_CONTAINER: {
      en: "Corrupt or truncated font container (.ttf / .woff2).",
      ja: "フォントファイル（.ttf / .woff2）が破損または途中で切れています。"
    },
    UNSUPPORTED_FONT_FORMAT: {
      en: "Unsupported font container format (expected static TrueType .ttf or bglyph WOFF 2.0 .woff2).",
      ja: "未対応のフォント形式です（静的 TrueType .ttf または bglyph 出力の WOFF 2.0 .woff2 を指定してください）。"
    },
    MISSING_REQUIRED_TABLE: {
      en: "Font is missing a required OpenType/TrueType table.",
      ja: "フォントに必須の OpenType / TrueType テーブルが不足しています。"
    },
    CORRUPT_OT_TABLE: {
      en: "Corrupt OpenType table structure inside font.",
      ja: "フォント内の OpenType テーブル構造が破損しています。"
    },
    SHAPER_LIMIT_EXCEEDED: {
      en: "Font or input text exceeds configured shaper safety limits.",
      ja: "フォントまたは入力テキストがシェーパの安全上限を超えています。"
    },
    DOM_UNAVAILABLE: {
      en: "DOM rendering requires a browser Document environment (use renderToSVGString in Node.js).",
      ja: "DOM 要素への描画にはブラウザ環境が必要です（Node.js では renderToSVGString を使用してください）。"
    }
  };

  class BglyphShaperError extends Error {
    constructor(code, detail) {
      const entry = MESSAGES[code] || { en: code, ja: code };
      const suffix = detail ? " (" + detail + ")" : "";
      super(entry.en + suffix);
      this.name = "BglyphShaperError";
      this.code = code;
      this.detail = detail || "";
      this.messageEn = entry.en + suffix;
      this.messageJa = entry.ja + suffix;
    }

    localized(lang) {
      return lang === "ja" ? this.messageJa : this.messageEn;
    }
  }

  function resolveLimits(custom) {
    return Object.assign({}, DEFAULT_LIMITS, custom || {});
  }

  function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "expected ArrayBuffer or Uint8Array");
  }

  function u16At(bytes, off, tag) {
    if (off < 0 || off + 2 > bytes.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", (tag || "table") + " truncated reading uint16");
    }
    return ((bytes[off] << 8) | bytes[off + 1]) >>> 0;
  }

  function i16At(bytes, off, tag) {
    const u = u16At(bytes, off, tag);
    return u >= 0x8000 ? u - 0x10000 : u;
  }

  function u32At(bytes, off, tag) {
    if (off < 0 || off + 4 > bytes.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", (tag || "table") + " truncated reading uint32");
    }
    return (
      ((bytes[off] << 24) |
        (bytes[off + 1] << 16) |
        (bytes[off + 2] << 8) |
        bytes[off + 3]) >>>
      0
    );
  }

  function tagAt(bytes, off, tag) {
    if (off < 0 || off + 4 > bytes.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", (tag || "table") + " truncated reading tag");
    }
    return String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
  }

  // ============================================================================
  // 1. Pure-JS RFC 7932 Brotli Decompressor (for WOFF 2.0 containers)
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
        if (len > maxBits) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "invalid Brotli Huffman length");
        counts[len]++;
        onlySym = i;
        used++;
      }
    }
    if (used === 0) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "empty Brotli Huffman tree");
    if (used === 1) {
      return { single: onlySym, maxLen: 0, table: null };
    }
    let left = 1;
    for (let l = 1; l <= maxBits; l++) {
      left = (left << 1) - counts[l];
      if (left < 0) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "oversubscribed Brotli Huffman tree");
    }
    if (left !== 0) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "incomplete Brotli Huffman tree");

    const nextCode = new Int32Array(maxBits + 1);
    let code = 0;
    let maxLen = 1;
    for (let l = 1; l <= maxBits; l++) {
      code = (code + counts[l - 1]) << 1;
      nextCode[l] = code;
      if (counts[l] > 0) maxLen = l;
    }
    const size = 1 << maxLen;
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
    if (stopAtLen === 0) return out;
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
        if (bitCnt < n) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "truncated Brotli stream");
        const v = bitBuf & ((1 << n) - 1);
        bitBuf >>>= n;
        bitCnt -= n;
        return v;
      }
      const lo = takeBits(16);
      const hi = takeBits(n - 16);
      return lo + hi * 65536;
    }

    function alignByte() {
      const rem = bitCnt & 7;
      if (rem > 0) {
        const pad = takeBits(rem);
        if (pad !== 0) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "non-zero Brotli alignment padding");
      }
    }

    function decodeSym(huff) {
      if (huff.single >= 0) return huff.single;
      if (bitCnt < huff.maxLen) fillBits();
      const entry = huff.table[bitBuf & huff.mask];
      const len = entry & 15;
      if (len === 0 || bitCnt < len) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "truncated Brotli codeword");
      bitBuf >>>= len;
      bitCnt -= len;
      return entry >>> 4;
    }

    function readWbits() {
      if (takeBits(1) === 0) return 16;
      const n = takeBits(3);
      if (n !== 0) return 17 + n;
      const m = takeBits(3);
      if (m === 1) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "reserved Brotli WBITS");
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
        const nsym = takeBits(2) + 1;
        const abits = alphabetBits(alphabet);
        const syms = new Int32Array(nsym);
        for (let i = 0; i < nsym; i++) {
          const s = takeBits(abits);
          if (s >= alphabet) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "Brotli symbol out of range");
          for (let j = 0; j < i; j++) {
            if (syms[j] === s) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "duplicate Brotli simple symbol");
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
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "invalid Brotli code-length code");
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
            if (budget < 0) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "Brotli Kraft budget exceeded");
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
            throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "Brotli code length run overflow");
          }
          if (newLen !== 0) {
            budget -= added << (15 - newLen);
            if (budget < 0) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "Brotli repeat Kraft overflow");
            for (let k = 0; k < added; k++) lens[symbol++] = newLen;
          } else {
            symbol += added;
          }
        }
      }
      if (budget !== 0) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "incomplete Brotli complex Huffman tree");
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
      if (next < 0 || next >= bs.ntypes) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "invalid Brotli block switch");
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
          if (w + reps > size) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "Brotli context map RLE overflow");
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
        if (takeBits(1) !== 0) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "invalid Brotli metadata bit");
        const nbytes = takeBits(2);
        let mlen = 0;
        for (let i = 0; i < nbytes; i++) {
          const b = takeBits(8);
          if (i + 1 === nbytes && nbytes > 1 && b === 0) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "overlong Brotli metadata");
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
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "overlong Brotli MLEN");
      }
      const mlen = rawLen + 1;
      if (totalProduced + mlen > maxTotalLen) {
        throw new BglyphShaperError("SHAPER_LIMIT_EXCEEDED", "WOFF2 Brotli stream exceeds limit");
      }

      if (!isLast && takeBits(1) === 1) {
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
            if (dist <= 0) throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "non-positive Brotli distance");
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
          throw new BglyphShaperError(
            "UNSUPPORTED_FONT_FORMAT",
            "WOFF2 stream references Brotli static dictionary; use a bglyph-built WOFF2 or static .ttf"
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
      throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "WOFF2 Brotli stream ended before declared table length");
    }
    return out;
  }

  function readWoff2UIntBase128(bytes, st) {
    let accum = 0;
    for (let i = 0; i < 5; i++) {
      if (st.cursor >= bytes.length) {
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "truncated WOFF2 UIntBase128");
      }
      const b = bytes[st.cursor++];
      if (i === 0 && b === 0x80) {
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "leading 0x80 in UIntBase128");
      }
      if ((accum & 0xfe000000) !== 0) {
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "UIntBase128 overflow");
      }
      accum = ((accum << 7) | (b & 0x7f)) >>> 0;
      if ((b & 0x80) === 0) return accum;
    }
    throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "overlong UIntBase128");
  }

  // ============================================================================
  // 2. Font Container (.ttf / .woff2) Table Extractor
  // ============================================================================
  const NEEDED_SHAPER_TABLES = new Set([
    "head", "hhea", "maxp", "cmap", "hmtx", "loca", "glyf", "GDEF", "GSUB", "COLR", "CPAL"
  ]);
  const FORBIDDEN_DYNAMIC_TABLES = new Set(["CFF ", "CFF2", "fvar", "gvar"]);

  function inspectFontDirectory(bytes, limits) {
    if (bytes.length < 12) {
      throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "file shorter than 12 bytes");
    }
    const sig = u32At(bytes, 0, "sfnt");

    if (sig === 0x774f4646) {
      throw new BglyphShaperError("UNSUPPORTED_FONT_FORMAT", "WOFF 1.0 container is not supported");
    }
    if (sig === 0x74746366) {
      throw new BglyphShaperError("UNSUPPORTED_FONT_FORMAT", "TrueType Collection (.ttc) is not supported");
    }
    if (sig === 0x4f54544f) {
      throw new BglyphShaperError("UNSUPPORTED_FONT_FORMAT", "OpenType-CFF (OTTO) is not supported");
    }

    if (sig === 0x774f4632) {
      if (bytes.length < 48) {
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "truncated WOFF2 header");
      }
      const flavor = u32At(bytes, 4, "wOF2");
      if (flavor !== 0x00010000 && flavor !== 0x74727565) {
        throw new BglyphShaperError("UNSUPPORTED_FONT_FORMAT", "unsupported WOFF2 flavor");
      }
      const declaredLen = u32At(bytes, 8, "wOF2");
      if (declaredLen > bytes.length) {
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "truncated WOFF2 payload");
      }
      const numTables = u16At(bytes, 12, "wOF2");
      const compSize = u32At(bytes, 20, "wOF2");
      if (numTables === 0) {
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "0 WOFF2 tables");
      }
      if (numTables > limits.maxFontTables) {
        throw new BglyphShaperError("SHAPER_LIMIT_EXCEEDED", "WOFF2 table count " + numTables);
      }

      const st = { cursor: 48 };
      const seenTags = new Set();
      const entries = [];
      let streamOffset = 0;
      let stopAtLen = 0;

      for (let i = 0; i < numTables; i++) {
        if (st.cursor >= bytes.length) {
          throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "truncated WOFF2 directory");
        }
        const flags = bytes[st.cursor++];
        const kidx = flags & 0x3f;
        const xform = (flags >>> 6) & 0x03;
        let tag;
        if (kidx < 63) {
          tag = WOFF2_KNOWN_TAGS[kidx];
        } else {
          if (st.cursor + 4 > bytes.length) {
            throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "truncated WOFF2 tag");
          }
          tag = tagAt(bytes, st.cursor, "wOF2");
          st.cursor += 4;
        }
        if (seenTags.has(tag)) {
          throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "duplicate WOFF2 table tag " + tag);
        }
        seenTags.add(tag);
        if (FORBIDDEN_DYNAMIC_TABLES.has(tag)) {
          throw new BglyphShaperError("UNSUPPORTED_FONT_FORMAT", "CFF or variable font is not supported");
        }

        const origLen = readWoff2UIntBase128(bytes, st);
        let hasTransformLen = false;
        if (tag === "glyf" || tag === "loca") {
          hasTransformLen = xform !== 3;
          if (xform !== 3) {
            throw new BglyphShaperError(
              "UNSUPPORTED_FONT_FORMAT",
              "WOFF2 transformed glyf/loca is not supported; export .woff2 with bglyph or use static .ttf"
            );
          }
        } else if (tag === "hmtx") {
          hasTransformLen = xform !== 0;
          if (xform !== 0) {
            throw new BglyphShaperError("UNSUPPORTED_FONT_FORMAT", "WOFF2 transformed hmtx is not supported");
          }
        } else if (xform !== 0) {
          throw new BglyphShaperError("UNSUPPORTED_FONT_FORMAT", "unsupported WOFF2 transform on " + tag);
        }

        const streamLen = hasTransformLen ? readWoff2UIntBase128(bytes, st) : origLen;
        if (streamOffset + streamLen > limits.maxWoff2DecompressedBytes) {
          throw new BglyphShaperError("SHAPER_LIMIT_EXCEEDED", "WOFF2 decompressed bytes exceed limit");
        }
        if (NEEDED_SHAPER_TABLES.has(tag)) {
          entries.push({ tag, offset: streamOffset, length: streamLen });
          stopAtLen = streamOffset + streamLen;
        }
        streamOffset += streamLen;
      }

      if (st.cursor + compSize > declaredLen) {
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "WOFF2 compressed stream exceeds declared size");
      }
      return {
        format: "woff2",
        compStart: st.cursor,
        compSize,
        stopAtLen,
        entries
      };
    }

    if (sig !== 0x00010000 && sig !== 0x74727565) {
      throw new BglyphShaperError("UNSUPPORTED_FONT_FORMAT", "unrecognized font signature");
    }
    const numTables = u16At(bytes, 4, "sfnt");
    if (numTables === 0 || 12 + numTables * 16 > bytes.length) {
      throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "invalid SFNT table directory");
    }
    if (numTables > limits.maxFontTables) {
      throw new BglyphShaperError("SHAPER_LIMIT_EXCEEDED", "SFNT table count " + numTables);
    }

    const seenTags = new Set();
    const tables = Object.create(null);
    for (let i = 0; i < numTables; i++) {
      const base = 12 + i * 16;
      const tag = tagAt(bytes, base, "sfnt");
      if (seenTags.has(tag)) {
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "duplicate SFNT table tag " + tag);
      }
      seenTags.add(tag);
      if (FORBIDDEN_DYNAMIC_TABLES.has(tag)) {
        throw new BglyphShaperError("UNSUPPORTED_FONT_FORMAT", "CFF or variable font is not supported");
      }
      const off = u32At(bytes, base + 8, "sfnt");
      const len = u32At(bytes, base + 12, "sfnt");
      if (off > bytes.length || len > bytes.length - off) {
        throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "SFNT table " + tag + " extends past EOF");
      }
      if (NEEDED_SHAPER_TABLES.has(tag)) {
        tables[tag] = bytes.subarray(off, off + len);
      }
    }
    return { format: "ttf", tables };
  }

  function extractTablesSync(fontBytes, limits) {
    const bytes = toUint8Array(fontBytes);
    const dir = inspectFontDirectory(bytes, limits);
    if (dir.format === "ttf") {
      return { format: "ttf", tables: dir.tables };
    }
    const compSlice = bytes.subarray(dir.compStart, dir.compStart + dir.compSize);
    const decomp = brotliDecompressPrefix(compSlice, dir.stopAtLen, limits.maxWoff2DecompressedBytes);
    const tables = Object.create(null);
    for (let i = 0; i < dir.entries.length; i++) {
      const e = dir.entries[i];
      tables[e.tag] = decomp.subarray(e.offset, e.offset + e.length);
    }
    return { format: "woff2", tables };
  }

  // ============================================================================
  // 3. OpenType cmap, hmtx, loca, GDEF, GSUB, and glyf Parsers
  // ============================================================================
  function buildCmapLookup(cmapBytes, numGlyphs) {
    if (!cmapBytes || cmapBytes.length < 4) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "cmap header too short");
    }
    const nrec = u16At(cmapBytes, 2, "cmap");
    if (4 + nrec * 8 > cmapBytes.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "cmap encoding records truncated");
    }

    let fmt12Off = -1;
    let fmt4Off = -1;
    for (let i = 0; i < nrec; i++) {
      const base = 4 + i * 8;
      const pid = u16At(cmapBytes, base, "cmap");
      const eid = u16At(cmapBytes, base + 2, "cmap");
      const off = u32At(cmapBytes, base + 4, "cmap");
      if (off + 4 > cmapBytes.length) continue;
      const fmt = u16At(cmapBytes, off, "cmap");
      if (fmt === 12 && (pid === 3 || pid === 0)) {
        if (fmt12Off < 0 || (pid === 3 && eid === 10)) fmt12Off = off;
      } else if (fmt === 4 && (pid === 3 || pid === 0)) {
        if (fmt4Off < 0 || (pid === 3 && eid === 1)) fmt4Off = off;
      }
    }

    let f12Starts = null;
    let f12Ends = null;
    let f12Gids = null;
    if (fmt12Off >= 0) {
      if (fmt12Off + 16 > cmapBytes.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "cmap format 12 header truncated");
      }
      const ngroups = u32At(cmapBytes, fmt12Off + 12, "cmap");
      if (fmt12Off + 16 + ngroups * 12 > cmapBytes.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "cmap format 12 groups truncated");
      }
      f12Starts = new Uint32Array(ngroups);
      f12Ends = new Uint32Array(ngroups);
      f12Gids = new Uint32Array(ngroups);
      for (let g = 0; g < ngroups; g++) {
        const b = fmt12Off + 16 + g * 12;
        f12Starts[g] = u32At(cmapBytes, b, "cmap");
        f12Ends[g] = u32At(cmapBytes, b + 4, "cmap");
        f12Gids[g] = u32At(cmapBytes, b + 8, "cmap");
      }
    }

    let f4SegCount = 0;
    let f4Starts = null;
    let f4Ends = null;
    let f4Deltas = null;
    let f4RangeOffs = null;
    let f4RoBase = 0;
    if (fmt4Off >= 0) {
      if (fmt4Off + 14 > cmapBytes.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "cmap format 4 header truncated");
      }
      const segCountX2 = u16At(cmapBytes, fmt4Off + 6, "cmap");
      if ((segCountX2 & 1) !== 0 || segCountX2 === 0) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "invalid segCountX2 in cmap format 4");
      }
      f4SegCount = segCountX2 >>> 1;
      const endBase = fmt4Off + 14;
      const startBase = endBase + segCountX2 + 2;
      const deltaBase = startBase + segCountX2;
      f4RoBase = deltaBase + segCountX2;
      if (f4RoBase + segCountX2 > cmapBytes.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "cmap format 4 arrays truncated");
      }
      f4Starts = new Uint16Array(f4SegCount);
      f4Ends = new Uint16Array(f4SegCount);
      f4Deltas = new Uint16Array(f4SegCount);
      f4RangeOffs = new Uint16Array(f4SegCount);
      for (let s = 0; s < f4SegCount; s++) {
        f4Ends[s] = u16At(cmapBytes, endBase + s * 2, "cmap");
        f4Starts[s] = u16At(cmapBytes, startBase + s * 2, "cmap");
        f4Deltas[s] = u16At(cmapBytes, deltaBase + s * 2, "cmap");
        f4RangeOffs[s] = u16At(cmapBytes, f4RoBase + s * 2, "cmap");
      }
    }

    if (!f12Starts && !f4Starts) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "no supported Unicode cmap format 4 or 12 subtable");
    }

    return function mapCodepoint(cp) {
      if (f12Starts) {
        let lo = 0;
        let hi = f12Starts.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          if (cp < f12Starts[mid]) {
            hi = mid - 1;
          } else if (cp > f12Ends[mid]) {
            lo = mid + 1;
          } else {
            const gid = (f12Gids[mid] + (cp - f12Starts[mid])) >>> 0;
            if (gid > 0 && gid < numGlyphs) return gid;
            break;
          }
        }
      }
      if (f4Starts && cp < 0xffff) {
        let lo = 0;
        let hi = f4SegCount - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          if (cp > f4Ends[mid]) {
            lo = mid + 1;
          } else if (cp < f4Starts[mid]) {
            hi = mid - 1;
          } else {
            const ro = f4RangeOffs[mid];
            let gid;
            if (ro === 0) {
              gid = (cp + f4Deltas[mid]) & 0xffff;
            } else {
              const gaddr = f4RoBase + mid * 2 + ro + (cp - f4Starts[mid]) * 2;
              if (gaddr + 2 > cmapBytes.length) return 0;
              const rawG = u16At(cmapBytes, gaddr, "cmap");
              gid = rawG === 0 ? 0 : (rawG + f4Deltas[mid]) & 0xffff;
            }
            return gid > 0 && gid < numGlyphs ? gid : 0;
          }
        }
      }
      return 0;
    };
  }

  function parseCoverage(bytes, covPos) {
    const fmt = u16At(bytes, covPos, "Coverage");
    if (fmt === 1) {
      const cnt = u16At(bytes, covPos + 2, "Coverage");
      if (covPos + 4 + cnt * 2 > bytes.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "Coverage format 1 truncated");
      }
      const gids = new Uint16Array(cnt);
      for (let i = 0; i < cnt; i++) {
        gids[i] = u16At(bytes, covPos + 4 + i * 2, "Coverage");
      }
      return function covIndex1(gid) {
        let lo = 0;
        let hi = gids.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          const v = gids[mid];
          if (gid < v) hi = mid - 1;
          else if (gid > v) lo = mid + 1;
          else return mid;
        }
        return -1;
      };
    }
    if (fmt === 2) {
      const rcnt = u16At(bytes, covPos + 2, "Coverage");
      if (covPos + 4 + rcnt * 6 > bytes.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "Coverage format 2 truncated");
      }
      const starts = new Uint16Array(rcnt);
      const ends = new Uint16Array(rcnt);
      const startIdx = new Uint16Array(rcnt);
      for (let i = 0; i < rcnt; i++) {
        const b = covPos + 4 + i * 6;
        starts[i] = u16At(bytes, b, "Coverage");
        ends[i] = u16At(bytes, b + 2, "Coverage");
        startIdx[i] = u16At(bytes, b + 4, "Coverage");
      }
      return function covIndex2(gid) {
        let lo = 0;
        let hi = rcnt - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          if (gid < starts[mid]) hi = mid - 1;
          else if (gid > ends[mid]) lo = mid + 1;
          else return startIdx[mid] + (gid - starts[mid]);
        }
        return -1;
      };
    }
    return function covUnsupported() {
      return -1;
    };
  }

  function parseClassDef(bytes, clsPos) {
    const fmt = u16At(bytes, clsPos, "ClassDef");
    if (fmt === 1) {
      const startGid = u16At(bytes, clsPos + 2, "ClassDef");
      const cnt = u16At(bytes, clsPos + 4, "ClassDef");
      if (clsPos + 6 + cnt * 2 > bytes.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "ClassDef format 1 truncated");
      }
      const vals = new Uint16Array(cnt);
      for (let i = 0; i < cnt; i++) vals[i] = u16At(bytes, clsPos + 6 + i * 2, "ClassDef");
      return function classOf1(gid) {
        const idx = gid - startGid;
        return idx >= 0 && idx < cnt ? vals[idx] : 0;
      };
    }
    if (fmt === 2) {
      const rcnt = u16At(bytes, clsPos + 2, "ClassDef");
      if (clsPos + 4 + rcnt * 6 > bytes.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "ClassDef format 2 truncated");
      }
      const starts = new Uint16Array(rcnt);
      const ends = new Uint16Array(rcnt);
      const classes = new Uint16Array(rcnt);
      for (let i = 0; i < rcnt; i++) {
        const b = clsPos + 4 + i * 6;
        starts[i] = u16At(bytes, b, "ClassDef");
        ends[i] = u16At(bytes, b + 2, "ClassDef");
        classes[i] = u16At(bytes, b + 4, "ClassDef");
      }
      return function classOf2(gid) {
        let lo = 0;
        let hi = rcnt - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          if (gid < starts[mid]) hi = mid - 1;
          else if (gid > ends[mid]) lo = mid + 1;
          else return classes[mid];
        }
        return 0;
      };
    }
    return function classZero() {
      return 0;
    };
  }

  function parseGdefGlyphClass(gdefBytes) {
    if (!gdefBytes || gdefBytes.length < 12) return null;
    const maj = u16At(gdefBytes, 0, "GDEF");
    if (maj !== 1) return null;
    const clsOff = u16At(gdefBytes, 4, "GDEF");
    if (clsOff === 0 || clsOff >= gdefBytes.length) return null;
    return parseClassDef(gdefBytes, clsOff);
  }

  function isSkippedByLookupFlag(gid, lookupFlag, gdefClassFn) {
    if ((lookupFlag & 0x000e) === 0 || !gdefClassFn) return false;
    const cls = gdefClassFn(gid);
    // OpenType GDEF GlyphClassDef: 1 = Base, 2 = Ligature, 3 = Mark, 4 = Component
    if (cls === 1 && (lookupFlag & 0x0002) !== 0) return true;
    if (cls === 2 && (lookupFlag & 0x0004) !== 0) return true;
    if (cls === 3 && (lookupFlag & 0x0008) !== 0) return true;
    return false;
  }

  function parseSingleSubstSubtable(gsub, pos) {
    const fmt = u16At(gsub, pos, "GSUB");
    const covOff = u16At(gsub, pos + 2, "GSUB");
    const cov = parseCoverage(gsub, pos + covOff);
    if (fmt === 1) {
      const delta = i16At(gsub, pos + 4, "GSUB");
      return function applySingle1(gid) {
        const ci = cov(gid);
        return ci >= 0 ? (gid + delta) & 0xffff : -1;
      };
    }
    if (fmt === 2) {
      const cnt = u16At(gsub, pos + 4, "GSUB");
      if (pos + 6 + cnt * 2 > gsub.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "SingleSubstFormat2 truncated");
      }
      const subs = new Uint16Array(cnt);
      for (let i = 0; i < cnt; i++) subs[i] = u16At(gsub, pos + 6 + i * 2, "GSUB");
      return function applySingle2(gid) {
        const ci = cov(gid);
        return ci >= 0 && ci < cnt ? subs[ci] : -1;
      };
    }
    return null;
  }

  function parseMultipleSubstSubtable(gsub, pos) {
    const fmt = u16At(gsub, pos, "GSUB");
    if (fmt !== 1) return null;
    const covOff = u16At(gsub, pos + 2, "GSUB");
    const cov = parseCoverage(gsub, pos + covOff);
    const seqCnt = u16At(gsub, pos + 4, "GSUB");
    if (pos + 6 + seqCnt * 2 > gsub.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "MultipleSubstFormat1 truncated");
    }
    const seqs = new Array(seqCnt);
    for (let i = 0; i < seqCnt; i++) {
      const soff = u16At(gsub, pos + 6 + i * 2, "GSUB");
      const sbase = pos + soff;
      const gcnt = u16At(gsub, sbase, "GSUB");
      if (sbase + 2 + gcnt * 2 > gsub.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "SequenceTable truncated");
      }
      const arr = new Uint16Array(gcnt);
      for (let k = 0; k < gcnt; k++) arr[k] = u16At(gsub, sbase + 2 + k * 2, "GSUB");
      seqs[i] = arr;
    }
    return function applyMultiple1(gid) {
      const ci = cov(gid);
      return ci >= 0 && ci < seqCnt ? seqs[ci] : null;
    };
  }

  function parseLigatureSubstSubtable(gsub, pos) {
    const fmt = u16At(gsub, pos, "GSUB");
    if (fmt !== 1) return null;
    const covOff = u16At(gsub, pos + 2, "GSUB");
    const cov = parseCoverage(gsub, pos + covOff);
    const setCnt = u16At(gsub, pos + 4, "GSUB");
    if (pos + 6 + setCnt * 2 > gsub.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "LigatureSubstFormat1 truncated");
    }
    const sets = new Array(setCnt);
    for (let i = 0; i < setCnt; i++) {
      const soff = u16At(gsub, pos + 6 + i * 2, "GSUB");
      if (soff === 0) {
        sets[i] = [];
        continue;
      }
      const sbase = pos + soff;
      const lcnt = u16At(gsub, sbase, "GSUB");
      if (sbase + 2 + lcnt * 2 > gsub.length) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "LigatureSet truncated");
      }
      const ligs = new Array(lcnt);
      for (let j = 0; j < lcnt; j++) {
        const loff = u16At(gsub, sbase + 2 + j * 2, "GSUB");
        const lbase = sbase + loff;
        const ligGlyph = u16At(gsub, lbase, "GSUB");
        const compCnt = u16At(gsub, lbase + 2, "GSUB");
        const tailLen = compCnt > 0 ? compCnt - 1 : 0;
        if (lbase + 4 + tailLen * 2 > gsub.length) {
          throw new BglyphShaperError("CORRUPT_OT_TABLE", "Ligature table truncated");
        }
        const comps = new Uint16Array(tailLen);
        for (let k = 0; k < tailLen; k++) {
          comps[k] = u16At(gsub, lbase + 4 + k * 2, "GSUB");
        }
        ligs[j] = { ligGlyph, comps };
      }
      sets[i] = ligs;
    }
    return function lookupLigSet(firstGid) {
      const ci = cov(firstGid);
      return ci >= 0 && ci < setCnt ? sets[ci] : null;
    };
  }

  function readSubstRecords(gsub, pos, count) {
    if (pos + count * 4 > gsub.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "SubstLookupRecord truncated");
    }
    const recs = new Array(count);
    for (let i = 0; i < count; i++) {
      recs[i] = {
        seqIndex: u16At(gsub, pos + i * 4, "GSUB"),
        lookupIndex: u16At(gsub, pos + i * 4 + 2, "GSUB")
      };
    }
    return recs;
  }

  function parseContextSubstSubtable(gsub, pos, isChaining) {
    const fmt = u16At(gsub, pos, "GSUB");
    if (!isChaining) {
      if (fmt === 1) {
        const cov = parseCoverage(gsub, pos + u16At(gsub, pos + 2, "GSUB"));
        const setCnt = u16At(gsub, pos + 4, "GSUB");
        const ruleSets = new Array(setCnt);
        for (let i = 0; i < setCnt; i++) {
          const soff = u16At(gsub, pos + 6 + i * 2, "GSUB");
          if (soff === 0) { ruleSets[i] = null; continue; }
          const sbase = pos + soff;
          const rcnt = u16At(gsub, sbase, "GSUB");
          const rules = new Array(rcnt);
          for (let r = 0; r < rcnt; r++) {
            const rbase = sbase + u16At(gsub, sbase + 2 + r * 2, "GSUB");
            const gcnt = u16At(gsub, rbase, "GSUB");
            const scnt = u16At(gsub, rbase + 2, "GSUB");
            const tail = gcnt > 0 ? gcnt - 1 : 0;
            const input = new Uint16Array(tail);
            for (let k = 0; k < tail; k++) input[k] = u16At(gsub, rbase + 4 + k * 2, "GSUB");
            const recs = readSubstRecords(gsub, rbase + 4 + tail * 2, scnt);
            rules[r] = { input, recs };
          }
          ruleSets[i] = rules;
        }
        return { kind: "ctx1", cov, ruleSets };
      }
      if (fmt === 2) {
        const cov = parseCoverage(gsub, pos + u16At(gsub, pos + 2, "GSUB"));
        const cls = parseClassDef(gsub, pos + u16At(gsub, pos + 4, "GSUB"));
        const setCnt = u16At(gsub, pos + 6, "GSUB");
        const ruleSets = new Array(setCnt);
        for (let i = 0; i < setCnt; i++) {
          const soff = u16At(gsub, pos + 8 + i * 2, "GSUB");
          if (soff === 0) { ruleSets[i] = null; continue; }
          const sbase = pos + soff;
          const rcnt = u16At(gsub, sbase, "GSUB");
          const rules = new Array(rcnt);
          for (let r = 0; r < rcnt; r++) {
            const rbase = sbase + u16At(gsub, sbase + 2 + r * 2, "GSUB");
            const gcnt = u16At(gsub, rbase, "GSUB");
            const scnt = u16At(gsub, rbase + 2, "GSUB");
            const tail = gcnt > 0 ? gcnt - 1 : 0;
            const input = new Uint16Array(tail);
            for (let k = 0; k < tail; k++) input[k] = u16At(gsub, rbase + 4 + k * 2, "GSUB");
            const recs = readSubstRecords(gsub, rbase + 4 + tail * 2, scnt);
            rules[r] = { input, recs };
          }
          ruleSets[i] = rules;
        }
        return { kind: "ctx2", cov, cls, ruleSets };
      }
      if (fmt === 3) {
        const gcnt = u16At(gsub, pos + 2, "GSUB");
        const scnt = u16At(gsub, pos + 4, "GSUB");
        const covs = new Array(gcnt);
        for (let k = 0; k < gcnt; k++) covs[k] = parseCoverage(gsub, pos + u16At(gsub, pos + 6 + k * 2, "GSUB"));
        const recs = readSubstRecords(gsub, pos + 6 + gcnt * 2, scnt);
        return { kind: "ctx3", covs, recs };
      }
      return null;
    }

    // Chaining Contextual (LookupType 6)
    if (fmt === 3) {
      let p = pos + 2;
      const bcnt = u16At(gsub, p, "GSUB"); p += 2;
      const backCovs = new Array(bcnt);
      for (let k = 0; k < bcnt; k++) { backCovs[k] = parseCoverage(gsub, pos + u16At(gsub, p, "GSUB")); p += 2; }
      const icnt = u16At(gsub, p, "GSUB"); p += 2;
      const inCovs = new Array(icnt);
      for (let k = 0; k < icnt; k++) { inCovs[k] = parseCoverage(gsub, pos + u16At(gsub, p, "GSUB")); p += 2; }
      const lcnt = u16At(gsub, p, "GSUB"); p += 2;
      const lookCovs = new Array(lcnt);
      for (let k = 0; k < lcnt; k++) { lookCovs[k] = parseCoverage(gsub, pos + u16At(gsub, p, "GSUB")); p += 2; }
      const scnt = u16At(gsub, p, "GSUB"); p += 2;
      const recs = readSubstRecords(gsub, p, scnt);
      return { kind: "chain3", backCovs, inCovs, lookCovs, recs };
    }
    return null;
  }

  function parseGsubTable(gsubBytes, gdefClassFn) {
    if (!gsubBytes || gsubBytes.length < 10) {
      return null;
    }
    const maj = u16At(gsubBytes, 0, "GSUB");
    if (maj !== 1) return null;
    const sOff = u16At(gsubBytes, 4, "GSUB");
    const fOff = u16At(gsubBytes, 6, "GSUB");
    const lOff = u16At(gsubBytes, 8, "GSUB");
    if (sOff >= gsubBytes.length || fOff >= gsubBytes.length || lOff >= gsubBytes.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "GSUB header offsets out of bounds");
    }

    // Parse FeatureList
    const fcnt = u16At(gsubBytes, fOff, "GSUB");
    if (fOff + 2 + fcnt * 6 > gsubBytes.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "GSUB FeatureList truncated");
    }
    const features = new Array(fcnt);
    for (let i = 0; i < fcnt; i++) {
      const rb = fOff + 2 + i * 6;
      const ftag = tagAt(gsubBytes, rb, "GSUB");
      const fb = fOff + u16At(gsubBytes, rb + 4, "GSUB");
      const lcnt = u16At(gsubBytes, fb + 2, "GSUB");
      const lks = new Uint16Array(lcnt);
      for (let j = 0; j < lcnt; j++) {
        lks[j] = u16At(gsubBytes, fb + 4 + j * 2, "GSUB");
      }
      features[i] = { tag: ftag, lookups: lks };
    }

    // Parse ScriptList -> map scriptTag -> array of feature indices (from DefaultLangSys + named LangSys)
    const scnt = u16At(gsubBytes, sOff, "GSUB");
    if (sOff + 2 + scnt * 6 > gsubBytes.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "GSUB ScriptList truncated");
    }
    const scripts = Object.create(null);
    const allScriptTags = [];
    for (let i = 0; i < scnt; i++) {
      const rb = sOff + 2 + i * 6;
      const stag = tagAt(gsubBytes, rb, "GSUB");
      const sb = sOff + u16At(gsubBytes, rb + 4, "GSUB");
      const defOff = u16At(gsubBytes, sb, "GSUB");
      const lsCnt = u16At(gsubBytes, sb + 2, "GSUB");
      const fset = [];
      function collectLangSys(lsBase) {
        const req = u16At(gsubBytes, lsBase + 2, "GSUB");
        if (req !== 0xffff && req < fcnt) fset.push(req);
        const cnt = u16At(gsubBytes, lsBase + 4, "GSUB");
        for (let k = 0; k < cnt; k++) {
          const fi = u16At(gsubBytes, lsBase + 6 + k * 2, "GSUB");
          if (fi < fcnt) fset.push(fi);
        }
      }
      if (defOff !== 0) collectLangSys(sb + defOff);
      for (let j = 0; j < lsCnt; j++) {
        const loff = u16At(gsubBytes, sb + 4 + j * 6 + 4, "GSUB");
        collectLangSys(sb + loff);
      }
      scripts[stag] = fset;
      allScriptTags.push(stag);
    }

    // Parse LookupList
    const lcnt = u16At(gsubBytes, lOff, "GSUB");
    if (lOff + 2 + lcnt * 2 > gsubBytes.length) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "GSUB LookupList truncated");
    }
    const lookups = new Array(lcnt);
    for (let i = 0; i < lcnt; i++) {
      const lb = lOff + u16At(gsubBytes, lOff + 2 + i * 2, "GSUB");
      let ltype = u16At(gsubBytes, lb, "GSUB");
      const lflag = u16At(gsubBytes, lb + 2, "GSUB");
      const subCnt = u16At(gsubBytes, lb + 4, "GSUB");
      const subtables = [];
      let actualType = ltype;

      for (let s = 0; s < subCnt; s++) {
        let spos = lb + u16At(gsubBytes, lb + 6 + s * 2, "GSUB");
        let stype = ltype;
        if (stype === 7) {
          const extFmt = u16At(gsubBytes, spos, "GSUB");
          if (extFmt !== 1) continue;
          stype = u16At(gsubBytes, spos + 2, "GSUB");
          const rel32 = u32At(gsubBytes, spos + 4, "GSUB");
          spos = spos + rel32;
          if (spos >= gsubBytes.length) {
            throw new BglyphShaperError("CORRUPT_OT_TABLE", "GSUB Extension offset out of bounds");
          }
        }
        actualType = stype;
        let parsed = null;
        if (stype === 1) parsed = parseSingleSubstSubtable(gsubBytes, spos);
        else if (stype === 2) parsed = parseMultipleSubstSubtable(gsubBytes, spos);
        else if (stype === 4) parsed = parseLigatureSubstSubtable(gsubBytes, spos);
        else if (stype === 5) parsed = parseContextSubstSubtable(gsubBytes, spos, false);
        else if (stype === 6) parsed = parseContextSubstSubtable(gsubBytes, spos, true);
        if (parsed) subtables.push(parsed);
      }
      lookups[i] = { type: actualType, flag: lflag, subtables };
    }

    function selectLookupIndices(activeFeatureTags) {
      const featSet = new Set(activeFeatureTags);
      const preferredScripts = ["DFLT", "hani", "kana", "latn"];
      let targetScripts = preferredScripts.filter(function (t) {
        return Boolean(scripts[t]);
      });
      if (targetScripts.length === 0) targetScripts = allScriptTags;

      const chosen = new Set();
      for (let s = 0; s < targetScripts.length; s++) {
        const fIndices = scripts[targetScripts[s]] || [];
        for (let i = 0; i < fIndices.length; i++) {
          const feat = features[fIndices[i]];
          if (feat && featSet.has(feat.tag)) {
            for (let k = 0; k < feat.lookups.length; k++) {
              const li = feat.lookups[k];
              if (li < lookups.length) chosen.add(li);
            }
          }
        }
      }
      return Array.from(chosen).sort(function (a, b) {
        return a - b;
      });
    }

    function findNextNonSkipped(tokens, fromIdx, endLimit, flag) {
      let idx = fromIdx;
      while (idx < endLimit) {
        if (!isSkippedByLookupFlag(tokens[idx].gid, flag, gdefClassFn)) return idx;
        idx++;
      }
      return -1;
    }

    function findPrevNonSkipped(tokens, fromIdx, flag) {
      let idx = fromIdx;
      while (idx >= 0) {
        if (!isSkippedByLookupFlag(tokens[idx].gid, flag, gdefClassFn)) return idx;
        idx--;
      }
      return -1;
    }

    function applyLookupAt(lookupIdx, tokens, pos, endBound, maxGlyphs, depth) {
      if (depth > 8 || lookupIdx >= lookups.length || pos >= tokens.length) return -1;
      const lk = lookups[lookupIdx];
      if (!lk || lk.subtables.length === 0) return -1;
      if (isSkippedByLookupFlag(tokens[pos].gid, lk.flag, gdefClassFn)) return -1;

      const limit = Math.min(endBound, tokens.length);

      if (lk.type === 1) {
        const gid = tokens[pos].gid;
        for (let s = 0; s < lk.subtables.length; s++) {
          const outGid = lk.subtables[s](gid);
          if (outGid >= 0) {
            tokens[pos] = {
              gid: outGid,
              start: tokens[pos].start,
              end: tokens[pos].end,
              substituted: tokens[pos].substituted || outGid !== gid
            };
            return pos + 1;
          }
        }
        return -1;
      }

      if (lk.type === 2) {
        const gid = tokens[pos].gid;
        for (let s = 0; s < lk.subtables.length; s++) {
          const seq = lk.subtables[s](gid);
          if (seq) {
            if (seq.length === 0) {
              return pos + 1;
            }
            if (tokens.length - 1 + seq.length > maxGlyphs) {
              throw new BglyphShaperError("SHAPER_LIMIT_EXCEEDED", "GSUB expansion exceeded maxOutputGlyphsPerLine");
            }
            const origStart = tokens[pos].start;
            const origEnd = tokens[pos].end;
            const expanded = new Array(seq.length);
            for (let k = 0; k < seq.length; k++) {
              expanded[k] = {
                gid: seq[k],
                start: origStart,
                end: origEnd,
                substituted: true
              };
            }
            tokens.splice.apply(tokens, [pos, 1].concat(expanded));
            return pos + seq.length;
          }
        }
        return -1;
      }

      if (lk.type === 4) {
        const firstGid = tokens[pos].gid;
        for (let s = 0; s < lk.subtables.length; s++) {
          const ligs = lk.subtables[s](firstGid);
          if (!ligs) continue;
          for (let j = 0; j < ligs.length; j++) {
            const lig = ligs[j];
            const comps = lig.comps;
            const matchedIndices = [pos];
            let cur = pos + 1;
            let ok = true;
            for (let k = 0; k < comps.length; k++) {
              const nxt = findNextNonSkipped(tokens, cur, limit, lk.flag);
              if (nxt < 0 || tokens[nxt].gid !== comps[k]) {
                ok = false;
                break;
              }
              matchedIndices.push(nxt);
              cur = nxt + 1;
            }
            if (ok) {
              const lastIdx = matchedIndices[matchedIndices.length - 1];
              const mergedStart = tokens[pos].start;
              const mergedEnd = tokens[lastIdx].end;
              if (lastIdx - pos + 1 === matchedIndices.length) {
                // Fast contiguous ligature collapse (standard lookupFlag === 0 path)
                tokens.splice(pos, matchedIndices.length, {
                  gid: lig.ligGlyph,
                  start: mergedStart,
                  end: mergedEnd,
                  substituted: true
                });
              } else {
                // Preserve intervening non-matched skipped marks after the ligature
                tokens[pos] = {
                  gid: lig.ligGlyph,
                  start: mergedStart,
                  end: mergedEnd,
                  substituted: true
                };
                for (let m = matchedIndices.length - 1; m >= 1; m--) {
                  tokens.splice(matchedIndices[m], 1);
                }
              }
              return pos + 1;
            }
          }
        }
        return -1;
      }

      if (lk.type === 5 || lk.type === 6) {
        for (let s = 0; s < lk.subtables.length; s++) {
          const sub = lk.subtables[s];
          let matchedPositions = null;
          let recs = null;

          if (sub.kind === "ctx1") {
            const ci = sub.cov(tokens[pos].gid);
            const rules = ci >= 0 && ci < sub.ruleSets.length ? sub.ruleSets[ci] : null;
            if (!rules) continue;
            for (let r = 0; r < rules.length; r++) {
              const inp = rules[r].input;
              const idxs = [pos];
              let cur = pos + 1;
              let ok = true;
              for (let k = 0; k < inp.length; k++) {
                const nxt = findNextNonSkipped(tokens, cur, limit, lk.flag);
                if (nxt < 0 || tokens[nxt].gid !== inp[k]) { ok = false; break; }
                idxs.push(nxt);
                cur = nxt + 1;
              }
              if (ok) { matchedPositions = idxs; recs = rules[r].recs; break; }
            }
          } else if (sub.kind === "ctx2") {
            const ci = sub.cov(tokens[pos].gid);
            if (ci < 0) continue;
            const c0 = sub.cls(tokens[pos].gid);
            const rules = c0 < sub.ruleSets.length ? sub.ruleSets[c0] : null;
            if (!rules) continue;
            for (let r = 0; r < rules.length; r++) {
              const inp = rules[r].input;
              const idxs = [pos];
              let cur = pos + 1;
              let ok = true;
              for (let k = 0; k < inp.length; k++) {
                const nxt = findNextNonSkipped(tokens, cur, limit, lk.flag);
                if (nxt < 0 || sub.cls(tokens[nxt].gid) !== inp[k]) { ok = false; break; }
                idxs.push(nxt);
                cur = nxt + 1;
              }
              if (ok) { matchedPositions = idxs; recs = rules[r].recs; break; }
            }
          } else if (sub.kind === "ctx3") {
            if (sub.covs.length === 0 || sub.covs[0](tokens[pos].gid) < 0) continue;
            const idxs = [pos];
            let cur = pos + 1;
            let ok = true;
            for (let k = 1; k < sub.covs.length; k++) {
              const nxt = findNextNonSkipped(tokens, cur, limit, lk.flag);
              if (nxt < 0 || sub.covs[k](tokens[nxt].gid) < 0) { ok = false; break; }
              idxs.push(nxt);
              cur = nxt + 1;
            }
            if (ok) { matchedPositions = idxs; recs = sub.recs; }
          } else if (sub.kind === "chain3") {
            if (sub.inCovs.length === 0 || sub.inCovs[0](tokens[pos].gid) < 0) continue;
            let bcur = pos - 1;
            let bok = true;
            for (let k = 0; k < sub.backCovs.length; k++) {
              const prv = findPrevNonSkipped(tokens, bcur, lk.flag);
              if (prv < 0 || sub.backCovs[k](tokens[prv].gid) < 0) { bok = false; break; }
              bcur = prv - 1;
            }
            if (!bok) continue;
            const idxs = [pos];
            let cur = pos + 1;
            let iok = true;
            for (let k = 1; k < sub.inCovs.length; k++) {
              const nxt = findNextNonSkipped(tokens, cur, limit, lk.flag);
              if (nxt < 0 || sub.inCovs[k](tokens[nxt].gid) < 0) { iok = false; break; }
              idxs.push(nxt);
              cur = nxt + 1;
            }
            if (!iok) continue;
            let lok = true;
            for (let k = 0; k < sub.lookCovs.length; k++) {
              const nxt = findNextNonSkipped(tokens, cur, tokens.length, lk.flag);
              if (nxt < 0 || sub.lookCovs[k](tokens[nxt].gid) < 0) { lok = false; break; }
              cur = nxt + 1;
            }
            if (lok) { matchedPositions = idxs; recs = sub.recs; }
          }

          if (matchedPositions && recs) {
            let spanEnd = matchedPositions[matchedPositions.length - 1] + 1;
            for (let r = 0; r < recs.length; r++) {
              const rec = recs[r];
              if (rec.seqIndex < matchedPositions.length) {
                const targetPos = matchedPositions[rec.seqIndex];
                const beforeLen = tokens.length;
                applyLookupAt(rec.lookupIndex, tokens, targetPos, spanEnd, maxGlyphs, depth + 1);
                const delta = tokens.length - beforeLen;
                if (delta !== 0) {
                  spanEnd += delta;
                  for (let m = rec.seqIndex + 1; m < matchedPositions.length; m++) {
                    matchedPositions[m] += delta;
                  }
                }
              }
            }
            return Math.max(pos + 1, spanEnd);
          }
        }
        return -1;
      }

      return -1;
    }

    function applyToTokens(tokens, activeFeatureTags, maxGlyphs) {
      const lookupIndices = selectLookupIndices(activeFeatureTags);
      for (let i = 0; i < lookupIndices.length; i++) {
        const lidx = lookupIndices[i];
        let pos = 0;
        while (pos < tokens.length) {
          const nextPos = applyLookupAt(lidx, tokens, pos, tokens.length, maxGlyphs, 0);
          pos = nextPos >= 0 ? nextPos : pos + 1;
        }
      }
    }

    return { applyToTokens };
  }

  // ============================================================================
  // 4. TrueType glyf Simple & Composite Contour -> SVG Path Decoder
  // ============================================================================
  function fmtCoord(v) {
    const r = Math.round(v * 100) / 100;
    return Number.isInteger(r) ? String(r) : String(r);
  }

  function buildGlyphDecoder(glyfBytes, locaOffsets, numGlyphs) {
    const cache = new Map();

    function decodeContours(gid, xx, xy, yx, yy, dx, dy, depth, outContours, bounds) {
      if (depth > 6 || gid < 0 || gid >= numGlyphs) return;
      const g0 = locaOffsets[gid];
      const g1 = locaOffsets[gid + 1];
      if (g0 >= g1 || g1 > glyfBytes.length || g0 + 10 > g1) return;

      const nContours = i16At(glyfBytes, g0, "glyf");
      if (nContours === 0) return;

      if (nContours > 0) {
        if (g0 + 10 + nContours * 2 + 2 > g1) return;
        const endPts = new Uint16Array(nContours);
        for (let c = 0; c < nContours; c++) {
          endPts[c] = u16At(glyfBytes, g0 + 10 + c * 2, "glyf");
        }
        const totalPts = endPts[nContours - 1] + 1;
        if (totalPts <= 0 || totalPts > 65535) return;

        const insnLen = u16At(glyfBytes, g0 + 10 + nContours * 2, "glyf");
        let cur = g0 + 10 + nContours * 2 + 2 + insnLen;
        if (cur > g1) return;

        const flags = new Uint8Array(totalPts);
        let fi = 0;
        while (fi < totalPts && cur < g1) {
          const f = glyfBytes[cur++];
          flags[fi++] = f;
          if ((f & 0x08) !== 0 && cur < g1) {
            const rep = glyfBytes[cur++];
            for (let r = 0; r < rep && fi < totalPts; r++) {
              flags[fi++] = f;
            }
          }
        }
        if (fi < totalPts) return;

        const xs = new Int32Array(totalPts);
        let accX = 0;
        for (let i = 0; i < totalPts; i++) {
          const f = flags[i];
          if ((f & 0x02) !== 0) {
            if (cur >= g1) return;
            const d = glyfBytes[cur++];
            accX += (f & 0x10) !== 0 ? d : -d;
          } else if ((f & 0x10) === 0) {
            if (cur + 2 > g1) return;
            accX += i16At(glyfBytes, cur, "glyf");
            cur += 2;
          }
          xs[i] = accX;
        }

        const ys = new Int32Array(totalPts);
        let accY = 0;
        for (let i = 0; i < totalPts; i++) {
          const f = flags[i];
          if ((f & 0x04) !== 0) {
            if (cur >= g1) return;
            const d = glyfBytes[cur++];
            accY += (f & 0x20) !== 0 ? d : -d;
          } else if ((f & 0x20) === 0) {
            if (cur + 2 > g1) return;
            accY += i16At(glyfBytes, cur, "glyf");
            cur += 2;
          }
          ys[i] = accY;
        }

        let startPt = 0;
        for (let c = 0; c < nContours; c++) {
          const endPt = endPts[c];
          if (endPt >= totalPts || endPt < startPt) {
            startPt = endPt + 1;
            continue;
          }
          const cntLen = endPt - startPt + 1;
          if (cntLen >= 2) {
            const raw = new Array(cntLen);
            for (let p = 0; p < cntLen; p++) {
              const idx = startPt + p;
              const rx = xs[idx];
              const ry = ys[idx];
              const tx = xx * rx + yx * ry + dx;
              const ty = xy * rx + yy * ry + dy;
              if (tx < bounds.xMin) bounds.xMin = tx;
              if (tx > bounds.xMax) bounds.xMax = tx;
              if (ty < bounds.yMin) bounds.yMin = ty;
              if (ty > bounds.yMax) bounds.yMax = ty;
              raw[p] = {
                x: tx,
                y: ty,
                onCurve: (flags[idx] & 0x01) !== 0
              };
            }

            // Insert implied on-curve midpoints between consecutive off-curve points
            const exp = [];
            for (let i = 0; i < cntLen; i++) {
              const curP = raw[i];
              const nextP = raw[(i + 1) % cntLen];
              exp.push(curP);
              if (!curP.onCurve && !nextP.onCurve) {
                exp.push({
                  x: (curP.x + nextP.x) * 0.5,
                  y: (curP.y + nextP.y) * 0.5,
                  onCurve: true
                });
              }
            }
            outContours.push(exp);
          }
          startPt = endPt + 1;
        }
        return;
      }

      // Composite glyph (nContours < 0)
      let cur = g0 + 10;
      let more = true;
      while (more && cur + 4 <= g1) {
        const cflags = u16At(glyfBytes, cur, "glyf");
        const subGid = u16At(glyfBytes, cur + 2, "glyf");
        cur += 4;
        let cdx = 0;
        let cdy = 0;
        if ((cflags & 0x0001) !== 0) {
          if (cur + 4 > g1) break;
          if ((cflags & 0x0002) !== 0) {
            cdx = i16At(glyfBytes, cur, "glyf");
            cdy = i16At(glyfBytes, cur + 2, "glyf");
          }
          cur += 4;
        } else {
          if (cur + 2 > g1) break;
          if ((cflags & 0x0002) !== 0) {
            const b0 = glyfBytes[cur];
            const b1 = glyfBytes[cur + 1];
            cdx = b0 >= 128 ? b0 - 256 : b0;
            cdy = b1 >= 128 ? b1 - 256 : b1;
          }
          cur += 2;
        }

        let cxx = 1, cxy = 0, cyx = 0, cyy = 1;
        if ((cflags & 0x0008) !== 0) {
          if (cur + 2 > g1) break;
          cxx = cyy = i16At(glyfBytes, cur, "glyf") / 16384;
          cur += 2;
        } else if ((cflags & 0x0040) !== 0) {
          if (cur + 4 > g1) break;
          cxx = i16At(glyfBytes, cur, "glyf") / 16384;
          cyy = i16At(glyfBytes, cur + 2, "glyf") / 16384;
          cur += 4;
        } else if ((cflags & 0x0080) !== 0) {
          if (cur + 8 > g1) break;
          cxx = i16At(glyfBytes, cur, "glyf") / 16384;
          cxy = i16At(glyfBytes, cur + 2, "glyf") / 16384;
          cyx = i16At(glyfBytes, cur + 4, "glyf") / 16384;
          cyy = i16At(glyfBytes, cur + 6, "glyf") / 16384;
          cur += 8;
        }

        // Compose parent [xx yx; xy yy] + (dx, dy) with child [cxx cyx; cxy cyy] + (cdx, cdy)
        const nxx = xx * cxx + yx * cxy;
        const nxy = xy * cxx + yy * cxy;
        const nyx = xx * cyx + yx * cyy;
        const nyy = xy * cyx + yy * cyy;
        const ndx = xx * cdx + yx * cdy + dx;
        const ndy = xy * cdx + yy * cdy + dy;

        decodeContours(subGid, nxx, nxy, nyx, nyy, ndx, ndy, depth + 1, outContours, bounds);
        more = (cflags & 0x0020) !== 0;
      }
    }

    function getGlyphGeometry(gid) {
      const hit = cache.get(gid);
      if (hit) return hit;

      const contours = [];
      const bounds = {
        xMin: Infinity,
        yMin: Infinity,
        xMax: -Infinity,
        yMax: -Infinity
      };
      decodeContours(gid, 1, 0, 0, 1, 0, 0, 0, contours, bounds);

      const geom = contours.length === 0
        ? { empty: true, contours: [], xMin: 0, yMin: 0, xMax: 0, yMax: 0 }
        : {
            empty: false,
            contours,
            xMin: bounds.xMin,
            yMin: bounds.yMin,
            xMax: bounds.xMax,
            yMax: bounds.yMax
          };
      cache.set(gid, geom);
      return geom;
    }

    function appendGlyphSvgPath(gid, penX, parts) {
      const geom = getGlyphGeometry(gid);
      if (geom.empty) return geom;

      for (let c = 0; c < geom.contours.length; c++) {
        const exp = geom.contours[c];
        const E = exp.length;
        let startOn = 0;
        for (let i = 0; i < E; i++) {
          if (exp[i].onCurve) {
            startOn = i;
            break;
          }
        }
        const p0 = exp[startOn];
        parts.push("M" + fmtCoord(penX + p0.x) + " " + fmtCoord(-p0.y));
        let k = 0;
        while (k < E) {
          const n1 = exp[(startOn + k + 1) % E];
          if (n1.onCurve) {
            if (k + 1 < E) {
              parts.push("L" + fmtCoord(penX + n1.x) + " " + fmtCoord(-n1.y));
            }
            k += 1;
          } else {
            const n2 = exp[(startOn + k + 2) % E];
            parts.push(
              "Q" +
                fmtCoord(penX + n1.x) +
                " " +
                fmtCoord(-n1.y) +
                " " +
                fmtCoord(penX + n2.x) +
                " " +
                fmtCoord(-n2.y)
            );
            k += 2;
          }
        }
        parts.push("Z");
      }
      return geom;
    }

    return { getGlyphGeometry, appendGlyphSvgPath };
  }

  // ============================================================================
  // 5. BglyphFont Instance (Single-Run Shaping + Hybrid DOM / SVG Rendering)
  // ============================================================================
  function constructFontFromTables(format, tables, limits) {
    const req = ["head", "hhea", "maxp", "cmap", "hmtx", "loca", "glyf"];
    for (let i = 0; i < req.length; i++) {
      if (!tables[req[i]]) {
        throw new BglyphShaperError("MISSING_REQUIRED_TABLE", req[i]);
      }
    }

    const head = tables.head;
    const hhea = tables.hhea;
    const maxp = tables.maxp;
    const hmtx = tables.hmtx;
    const loca = tables.loca;
    const glyf = tables.glyf;

    if (head.length < 54) throw new BglyphShaperError("CORRUPT_OT_TABLE", "head shorter than 54 bytes");
    if (hhea.length < 36) throw new BglyphShaperError("CORRUPT_OT_TABLE", "hhea shorter than 36 bytes");
    if (maxp.length < 6) throw new BglyphShaperError("CORRUPT_OT_TABLE", "maxp shorter than 6 bytes");

    const upemRaw = u16At(head, 18, "head");
    const upem = upemRaw > 0 ? upemRaw : 1000;
    const locFmt = i16At(head, 50, "head");
    if (locFmt !== 0 && locFmt !== 1) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "invalid head.indexToLocFormat " + locFmt);
    }

    const rawAscent = i16At(hhea, 4, "hhea");
    const rawDescent = i16At(hhea, 6, "hhea");
    const lineGap = i16At(hhea, 8, "hhea");
    const ascent = rawAscent > 0 ? rawAscent : Math.round(upem * 0.85);
    const descent = rawDescent < 0 ? rawDescent : -Math.round(upem * 0.15);
    const numHMetrics = u16At(hhea, 34, "hhea");
    const numGlyphs = u16At(maxp, 4, "maxp");
    if (numGlyphs === 0 || numHMetrics === 0 || numHMetrics > numGlyphs) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "invalid glyph/metric counts");
    }

    // Parse hmtx
    const minHmtxLen = numHMetrics * 4 + (numGlyphs - numHMetrics) * 2;
    if (hmtx.length < minHmtxLen) {
      throw new BglyphShaperError("CORRUPT_OT_TABLE", "hmtx shorter than declared metrics");
    }
    const advances = new Uint16Array(numGlyphs);
    for (let g = 0; g < numHMetrics; g++) {
      advances[g] = u16At(hmtx, g * 4, "hmtx");
    }
    const lastAdv = advances[numHMetrics - 1];
    for (let g = numHMetrics; g < numGlyphs; g++) {
      advances[g] = lastAdv;
    }

    // Parse loca
    const locaOffsets = new Uint32Array(numGlyphs + 1);
    if (locFmt === 0) {
      if (loca.length < (numGlyphs + 1) * 2) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "short loca table truncated");
      }
      for (let g = 0; g <= numGlyphs; g++) {
        locaOffsets[g] = u16At(loca, g * 2, "loca") * 2;
      }
    } else {
      if (loca.length < (numGlyphs + 1) * 4) {
        throw new BglyphShaperError("CORRUPT_OT_TABLE", "long loca table truncated");
      }
      for (let g = 0; g <= numGlyphs; g++) {
        locaOffsets[g] = u32At(loca, g * 4, "loca");
      }
    }

    const mapCodepoint = buildCmapLookup(tables.cmap, numGlyphs);
    const gdefClassFn = parseGdefGlyphClass(tables.GDEF || null);
    const gsubEngine = parseGsubTable(tables.GSUB || null, gdefClassFn);
    const glyphDecoder = buildGlyphDecoder(glyf, locaOffsets, numGlyphs);
    const colrV0Map = parseColrCpalV0(tables.COLR || null, tables.CPAL || null);

    function parseColrCpalV0(colrBytes, cpalBytes) {
      if (!colrBytes || !cpalBytes || colrBytes.length < 14 || cpalBytes.length < 12) {
        return null;
      }
      const colrVer = u16At(colrBytes, 0, "COLR");
      const numBase = u16At(colrBytes, 2, "COLR");
      const baseOff = u32At(colrBytes, 4, "COLR");
      const layerOff = u32At(colrBytes, 8, "COLR");
      const numLayer = u16At(colrBytes, 12, "COLR");
      if (colrVer !== 0 || numBase === 0) return null;
      if (baseOff + numBase * 6 > colrBytes.length || layerOff + numLayer * 4 > colrBytes.length) {
        return null;
      }

      const cpalVer = u16At(cpalBytes, 0, "CPAL");
      const numPalEntries = u16At(cpalBytes, 2, "CPAL");
      const numPalettes = u16At(cpalBytes, 4, "CPAL");
      const numColors = u16At(cpalBytes, 6, "CPAL");
      const firstColorOff = u32At(cpalBytes, 8, "CPAL");
      if (cpalVer > 1 || numPalettes === 0 || 12 + numPalettes * 2 > cpalBytes.length) {
        return null;
      }
      const pal0Base = u16At(cpalBytes, 12, "CPAL");
      if (firstColorOff + numColors * 4 > cpalBytes.length) return null;

      function hexByte(b) {
        return (b < 16 ? "0" : "") + b.toString(16).toUpperCase();
      }

      const map = new Map();
      for (let i = 0; i < numBase; i++) {
        const bAt = baseOff + i * 6;
        const baseGid = u16At(colrBytes, bAt, "COLR");
        const firstL = u16At(colrBytes, bAt + 2, "COLR");
        const countL = u16At(colrBytes, bAt + 4, "COLR");
        if (firstL + countL > numLayer) continue;
        const layers = [];
        for (let k = 0; k < countL; k++) {
          const lAt = layerOff + (firstL + k) * 4;
          const layerGid = u16At(colrBytes, lAt, "COLR");
          const palIdx = u16At(colrBytes, lAt + 2, "COLR");
          if (palIdx === 0xffff) {
            layers.push({ layerGid, fill: null, opacity: 1 });
          } else if (palIdx < numPalEntries && pal0Base + palIdx < numColors) {
            const cAt = firstColorOff + (pal0Base + palIdx) * 4;
            const b = cpalBytes[cAt];
            const g = cpalBytes[cAt + 1];
            const r = cpalBytes[cAt + 2];
            const a = cpalBytes[cAt + 3];
            layers.push({
              layerGid,
              fill: "#" + hexByte(r) + hexByte(g) + hexByte(b),
              opacity: a / 255
            });
          } else {
            layers.push({ layerGid, fill: null, opacity: 1 });
          }
        }
        map.set(baseGid, layers);
      }
      return map.size > 0 ? map : null;
    }

    function pushLayerPath(layersOut, fill, opacity, pathStr) {
      if (!pathStr || opacity <= 0) return;
      if (layersOut.length > 0) {
        const prev = layersOut[layersOut.length - 1];
        if (prev.fill === fill && Math.abs(prev.opacity - opacity) < 1e-6) {
          prev.d += pathStr;
          return;
        }
      }
      layersOut.push({ fill, opacity, d: pathStr });
    }

    function resolveFeatures(opts) {
      if (opts && Array.isArray(opts.features)) {
        return opts.features;
      }
      const ligaOn = !opts || opts.liga !== false;
      return ligaOn ? ["ccmp", "rlig", "liga", "clig"] : ["ccmp", "rlig"];
    }

    function buildSpanSvgSpec(glyphItems) {
      const pathParts = [];
      const paintLayers = [];
      let penX = 0;
      let yTop = ascent;
      let yBottom = descent;

      for (let i = 0; i < glyphItems.length; i++) {
        const g = glyphItems[i].gid;
        const adv = glyphItems[i].advance;
        const colrLayers = colrV0Map ? colrV0Map.get(g) : null;
        if (colrLayers) {
          for (let k = 0; k < colrLayers.length; k++) {
            const cl = colrLayers[k];
            const lParts = [];
            const lGeom = glyphDecoder.appendGlyphSvgPath(cl.layerGid, penX, lParts);
            if (!lGeom.empty) {
              if (lGeom.yMax > yTop) yTop = lGeom.yMax;
              if (lGeom.yMin < yBottom) yBottom = lGeom.yMin;
              const lStr = lParts.join("");
              pushLayerPath(paintLayers, cl.fill, cl.opacity, lStr);
              if (cl.fill === null) pathParts.push(lStr);
            }
          }
        } else {
          const gParts = [];
          const geom = glyphDecoder.appendGlyphSvgPath(g, penX, gParts);
          if (!geom.empty) {
            if (geom.yMax > yTop) yTop = geom.yMax;
            if (geom.yMin < yBottom) yBottom = geom.yMin;
            const gStr = gParts.join("");
            pathParts.push(gStr);
            pushLayerPath(paintLayers, null, 1, gStr);
          }
        }
        penX += adv;
      }

      const viewWidth = Math.max(1, penX);
      const viewHeight = Math.max(1, yTop - yBottom);
      return {
        pathData: pathParts.join(""),
        layers: paintLayers,
        viewBox: "0 " + fmtCoord(-yTop) + " " + fmtCoord(viewWidth) + " " + fmtCoord(viewHeight),
        widthEm: viewWidth / upem,
        heightEm: viewHeight / upem,
        verticalAlignEm: yBottom / upem,
        advanceUnits: penX
      };
    }

    function shapeLine(lineText, opts) {
      const line = String(lineText == null ? "" : lineText);
      if (line.length > limits.maxInputChars) {
        throw new BglyphShaperError("SHAPER_LIMIT_EXCEEDED", "line length " + line.length);
      }

      const tokens = [];
      let u16Pos = 0;
      while (u16Pos < line.length) {
        const cp = line.codePointAt(u16Pos);
        const step = cp > 0xffff ? 2 : 1;
        tokens.push({
          gid: mapCodepoint(cp),
          start: u16Pos,
          end: u16Pos + step,
          substituted: false
        });
        u16Pos += step;
      }

      if (gsubEngine && tokens.length > 0) {
        gsubEngine.applyToTokens(tokens, resolveFeatures(opts), limits.maxOutputGlyphsPerLine);
      }

      const glyphs = new Array(tokens.length);
      let totalAdvance = 0;
      let substitutionCount = 0;
      for (let i = 0; i < tokens.length; i++) {
        const tk = tokens[i];
        const adv = tk.gid < numGlyphs ? advances[tk.gid] : 0;
        const geom = glyphDecoder.getGlyphGeometry(tk.gid);
        totalAdvance += adv;
        if (tk.substituted) substitutionCount++;
        glyphs[i] = {
          gid: tk.gid,
          advance: adv,
          start: tk.start,
          end: tk.end,
          substituted: tk.substituted,
          empty: geom.empty,
          xMin: geom.xMin,
          yMin: geom.yMin,
          xMax: geom.xMax,
          yMax: geom.yMax
        };
      }

      // Partition into contiguous untouched text spans vs substituted glyph spans
      const segments = [];
      let idx = 0;
      while (idx < glyphs.length) {
        const isSub = glyphs[idx].substituted;
        let endIdx = idx + 1;
        while (endIdx < glyphs.length && glyphs[endIdx].substituted === isSub) {
          endIdx++;
        }
        const slice = glyphs.slice(idx, endIdx);
        const strStart = slice[0].start;
        const strEnd = slice[slice.length - 1].end;
        if (!isSub) {
          segments.push({
            kind: "text",
            text: line.slice(strStart, strEnd),
            start: strStart,
            end: strEnd,
            glyphs: slice
          });
        } else {
          segments.push({
            kind: "substituted",
            sourceText: line.slice(strStart, strEnd),
            start: strStart,
            end: strEnd,
            glyphs: slice,
            svg: buildSpanSvgSpec(slice)
          });
        }
        idx = endIdx;
      }

      return {
        text: line,
        glyphs,
        segments,
        totalAdvance,
        hasSubstitutions: substitutionCount > 0,
        substitutionCount
      };
    }

    function shapeText(text, opts) {
      const full = String(text == null ? "" : text);
      if (full.length > limits.maxInputChars) {
        throw new BglyphShaperError("SHAPER_LIMIT_EXCEEDED", "input length " + full.length);
      }
      const rawLines = full.split(/\r\n|\r|\n/);
      return rawLines.map(function (ln) {
        return shapeLine(ln, opts);
      });
    }

    function renderToSVGString(text, opts) {
      const lines = shapeText(text, opts);
      const lineStep = (ascent - descent + Math.max(0, lineGap)) * 1.15;
      const paintLayers = [];
      let maxWidth = upem;
      let yMaxTop = ascent;
      let yMinBottom = descent;

      function emitShiftedGlyph(gid, penX, yShift, li, fill, opacity) {
        const localParts = [];
        if (yShift === 0) {
          const geom = glyphDecoder.appendGlyphSvgPath(gid, penX, localParts);
          if (!geom.empty) {
            if (li === 0 && geom.yMax > yMaxTop) yMaxTop = geom.yMax;
            if (geom.yMin < yMinBottom) yMinBottom = geom.yMin;
            pushLayerPath(paintLayers, fill, opacity, localParts.join(""));
          }
          return;
        }
        const geomRef = glyphDecoder.getGlyphGeometry(gid);
        if (geomRef.empty) return;
        const shiftedMin = geomRef.yMin - yShift;
        if (shiftedMin < yMinBottom) yMinBottom = shiftedMin;
        for (let c = 0; c < geomRef.contours.length; c++) {
          const exp = geomRef.contours[c];
          const E = exp.length;
          let startOn = 0;
          for (let s = 0; s < E; s++) {
            if (exp[s].onCurve) { startOn = s; break; }
          }
          const p0 = exp[startOn];
          localParts.push("M" + fmtCoord(penX + p0.x) + " " + fmtCoord(-p0.y + yShift));
          let k = 0;
          while (k < E) {
            const n1 = exp[(startOn + k + 1) % E];
            if (n1.onCurve) {
              if (k + 1 < E) {
                localParts.push("L" + fmtCoord(penX + n1.x) + " " + fmtCoord(-n1.y + yShift));
              }
              k += 1;
            } else {
              const n2 = exp[(startOn + k + 2) % E];
              localParts.push(
                "Q" +
                  fmtCoord(penX + n1.x) + " " + fmtCoord(-n1.y + yShift) + " " +
                  fmtCoord(penX + n2.x) + " " + fmtCoord(-n2.y + yShift)
              );
              k += 2;
            }
          }
          localParts.push("Z");
        }
        pushLayerPath(paintLayers, fill, opacity, localParts.join(""));
      }

      for (let li = 0; li < lines.length; li++) {
        const ln = lines[li];
        const yShift = li * lineStep;
        let penX = 0;
        for (let gi = 0; gi < ln.glyphs.length; gi++) {
          const g = ln.glyphs[gi];
          const colrLayers = colrV0Map ? colrV0Map.get(g.gid) : null;
          if (colrLayers) {
            for (let k = 0; k < colrLayers.length; k++) {
              emitShiftedGlyph(colrLayers[k].layerGid, penX, yShift, li, colrLayers[k].fill, colrLayers[k].opacity);
            }
          } else {
            emitShiftedGlyph(g.gid, penX, yShift, li, null, 1);
          }
          penX += g.advance;
        }
        if (penX > maxWidth) maxWidth = penX;
      }

      const lastBase = (lines.length - 1) * lineStep;
      const lowest = Math.min(yMinBottom, descent - lastBase);
      const totalH = Math.max(1, yMaxTop - lowest);
      const vb = "0 " + fmtCoord(-yMaxTop) + " " + fmtCoord(maxWidth) + " " + fmtCoord(totalH);
      const wEm = (maxWidth / upem).toFixed(4);
      const hEm = (totalH / upem).toFixed(4);
      let pathsXml = "";
      for (let i = 0; i < paintLayers.length; i++) {
        const pl = paintLayers[i];
        const fillAttr = pl.fill ? ' fill="' + pl.fill + '"' : "";
        const opAttr = pl.opacity < 0.999 ? ' fill-opacity="' + pl.opacity.toFixed(4) + '"' : "";
        pathsXml += '<path d="' + pl.d + '"' + fillAttr + opAttr + "/>";
      }
      return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + vb + '" ' +
        'style="width:' + wEm + "em;height:" + hEm + 'em;overflow:visible" ' +
        'fill="currentColor" aria-hidden="true" focusable="false">' +
        pathsXml + "</svg>"
      );
    }

    function createInlineSvgNode(doc, spec, svgClassName) {
      const svgEl = doc.createElementNS(SVG_NS, "svg");
      svgEl.setAttribute("viewBox", spec.viewBox);
      svgEl.setAttribute("fill", "currentColor");
      svgEl.setAttribute("aria-hidden", "true");
      svgEl.setAttribute("focusable", "false");
      if (svgClassName) {
        svgEl.setAttribute("class", svgClassName);
      }
      svgEl.style.display = "inline-block";
      svgEl.style.width = spec.widthEm.toFixed(4) + "em";
      svgEl.style.height = spec.heightEm.toFixed(4) + "em";
      svgEl.style.verticalAlign = spec.verticalAlignEm.toFixed(4) + "em";
      svgEl.style.overflow = "visible";

      if (spec.layers && spec.layers.length > 0) {
        for (let i = 0; i < spec.layers.length; i++) {
          const pl = spec.layers[i];
          const pathEl = doc.createElementNS(SVG_NS, "path");
          pathEl.setAttribute("d", pl.d);
          if (pl.fill) pathEl.setAttribute("fill", pl.fill);
          if (pl.opacity < 0.999) pathEl.setAttribute("fill-opacity", pl.opacity.toFixed(4));
          svgEl.appendChild(pathEl);
        }
      } else if (spec.pathData) {
        const pathEl = doc.createElementNS(SVG_NS, "path");
        pathEl.setAttribute("d", spec.pathData);
        svgEl.appendChild(pathEl);
      }
      return svgEl;
    }

    function renderToElement(targetEl, text, opts) {
      if (!targetEl || !targetEl.ownerDocument) {
        throw new BglyphShaperError("DOM_UNAVAILABLE");
      }
      const doc = targetEl.ownerDocument;
      const mode = opts && opts.mode === "svg" ? "svg" : "hybrid";
      const svgClass = (opts && opts.svgClass) || "bglyph-shaped-svg";
      const lines = shapeText(text, opts);
      const frag = doc.createDocumentFragment();

      let totalSubstitutedSegments = 0;
      let totalSubstitutedGlyphs = 0;

      for (let li = 0; li < lines.length; li++) {
        if (li > 0) {
          frag.appendChild(doc.createElement("br"));
        }
        const ln = lines[li];
        totalSubstitutedGlyphs += ln.substitutionCount;

        if (mode === "svg") {
          if (ln.glyphs.length > 0) {
            const fullSpec = buildSpanSvgSpec(ln.glyphs);
            frag.appendChild(createInlineSvgNode(doc, fullSpec, svgClass));
          }
          for (let s = 0; s < ln.segments.length; s++) {
            if (ln.segments[s].kind === "substituted") totalSubstitutedSegments++;
          }
          continue;
        }

        // Hybrid mode: untouched spans remain native DOM Text nodes; substituted spans render as inline <svg>
        for (let s = 0; s < ln.segments.length; s++) {
          const seg = ln.segments[s];
          if (seg.kind === "text") {
            frag.appendChild(doc.createTextNode(seg.text));
          } else {
            totalSubstitutedSegments++;
            frag.appendChild(createInlineSvgNode(doc, seg.svg, svgClass));
          }
        }
      }

      targetEl.textContent = "";
      targetEl.appendChild(frag);

      return {
        lineCount: lines.length,
        substitutedSegmentCount: totalSubstitutedSegments,
        substitutedGlyphCount: totalSubstitutedGlyphs
      };
    }

    function bindInputPreview(inputEl, previewEl, opts) {
      if (!inputEl || !previewEl || !previewEl.ownerDocument) {
        throw new BglyphShaperError("DOM_UNAVAILABLE");
      }
      const waitForCompositionEnd = Boolean(opts && opts.waitForCompositionEnd);
      const onRender = opts && typeof opts.onRender === "function" ? opts.onRender : null;
      let composing = false;

      function update() {
        const res = renderToElement(previewEl, inputEl.value || "", opts);
        if (onRender) onRender(res);
        return res;
      }

      function handleCompStart() {
        composing = true;
      }
      function handleCompEnd() {
        composing = false;
        update();
      }
      function handleInput() {
        if (composing && waitForCompositionEnd) return;
        update();
      }

      inputEl.addEventListener("compositionstart", handleCompStart);
      inputEl.addEventListener("compositionend", handleCompEnd);
      inputEl.addEventListener("input", handleInput);
      update();

      return {
        update,
        destroy: function () {
          inputEl.removeEventListener("compositionstart", handleCompStart);
          inputEl.removeEventListener("compositionend", handleCompEnd);
          inputEl.removeEventListener("input", handleInput);
        }
      };
    }

    function enhanceElements(selectorOrElements, opts) {
      const rootDoc = (opts && opts.document) || (typeof document !== "undefined" ? document : null);
      let list;
      if (typeof selectorOrElements === "string") {
        if (!rootDoc) throw new BglyphShaperError("DOM_UNAVAILABLE");
        list = Array.from(rootDoc.querySelectorAll(selectorOrElements));
      } else if (selectorOrElements && typeof selectorOrElements.length === "number") {
        list = Array.from(selectorOrElements);
      } else if (selectorOrElements && selectorOrElements.ownerDocument) {
        list = [selectorOrElements];
      } else {
        list = [];
      }

      const results = [];
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        const source =
          el.hasAttribute("data-bglyph-raw")
            ? el.getAttribute("data-bglyph-raw")
            : el.textContent || "";
        el.setAttribute("data-bglyph-raw", source);
        results.push(renderToElement(el, source, opts));
      }
      return results;
    }

    return Object.freeze({
      format,
      upem,
      ascent,
      descent,
      lineGap,
      numGlyphs,
      hasGsub: Boolean(gsubEngine),
      hasColrV0: Boolean(colrV0Map),
      mapCodepoint,
      shapeLine,
      shapeText,
      renderToSVGString,
      renderToElement,
      bindInputPreview,
      enhanceElements
    });
  }

  // ============================================================================
  // 6. Optional Offline Blob Web Worker for Large WOFF2 Brotli Decompression
  // ============================================================================
  let sharedWorkerState = null;

  function getOrCreateWorker() {
    if (sharedWorkerState !== null) return sharedWorkerState;
    if (
      typeof Worker !== "function" ||
      typeof Blob !== "function" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      sharedWorkerState = false;
      return false;
    }
    try {
      const workerSrc =
        "const Shaper = (" + factory.toString() + ")();\n" +
        "self.onmessage = function(ev) {\n" +
        "  const msg = ev.data;\n" +
        "  try {\n" +
        "    const res = Shaper._extractTablesForWorker(msg.fontBytes, msg.limits);\n" +
        "    const transfers = [];\n" +
        "    const seenBufs = new Set();\n" +
        "    const keys = Object.keys(res.tables);\n" +
        "    for (let i = 0; i < keys.length; i++) {\n" +
        "      const b = res.tables[keys[i]].buffer;\n" +
        "      if (!seenBufs.has(b)) { seenBufs.add(b); transfers.push(b); }\n" +
        "    }\n" +
        "    self.postMessage({ id: msg.id, ok: true, format: res.format, tables: res.tables }, transfers);\n" +
        "  } catch (err) {\n" +
        "    self.postMessage({\n" +
        "      id: msg.id,\n" +
        "      ok: false,\n" +
        "      code: err && err.code ? err.code : 'CORRUPT_FONT_CONTAINER',\n" +
        "      detail: err && typeof err.detail === 'string' ? err.detail : ''\n" +
        "    });\n" +
        "  }\n" +
        "};\n";
      const blobUrl = URL.createObjectURL(new Blob([workerSrc], { type: "text/javascript" }));
      const worker = new Worker(blobUrl);
      URL.revokeObjectURL(blobUrl);
      const pending = new Map();
      let seq = 1;

      worker.onmessage = function (ev) {
        const d = ev.data;
        const job = pending.get(d.id);
        if (!job) return;
        pending.delete(d.id);
        if (d.ok) {
          job.resolve({ format: d.format, tables: d.tables });
        } else {
          job.reject(new BglyphShaperError(d.code, d.detail));
        }
      };
      worker.onerror = function () {
        sharedWorkerState = false;
        for (const [, job] of pending) {
          job.reject(new Error("WORKER_UNAVAILABLE"));
        }
        pending.clear();
      };

      sharedWorkerState = {
        run: function (bytes, limits) {
          return new Promise(function (resolve, reject) {
            const id = seq++;
            const copy = bytes.slice();
            pending.set(id, { resolve, reject });
            worker.postMessage({ id, fontBytes: copy, limits }, [copy.buffer]);
          });
        }
      };
      return sharedWorkerState;
    } catch (_e) {
      sharedWorkerState = false;
      return false;
    }
  }

  function loadFontSync(fontBytes, options) {
    const limits = resolveLimits(options && options.limits);
    const extracted = extractTablesSync(fontBytes, limits);
    return constructFontFromTables(extracted.format, extracted.tables, limits);
  }

  async function loadFont(fontBytes, options) {
    const limits = resolveLimits(options && options.limits);
    const bytes = toUint8Array(fontBytes);
    const isWoff2 = bytes.length >= 4 && u32At(bytes, 0, "sfnt") === 0x774f4632;
    const allowWorker = !options || options.useWorker !== false;

    if (isWoff2 && allowWorker) {
      const w = getOrCreateWorker();
      if (w) {
        try {
          const extracted = await w.run(bytes, limits);
          return constructFontFromTables(extracted.format, extracted.tables, limits);
        } catch (err) {
          if (err instanceof BglyphShaperError) throw err;
          // Fall through to main-thread extraction if Blob Worker was blocked by CSP
        }
      }
    }
    return loadFontSync(bytes, options);
  }

  async function fetchFont(url, options) {
    const fetchOpts = (options && options.fetchOptions) || undefined;
    const resp = await fetch(url, fetchOpts);
    if (!resp.ok) {
      throw new BglyphShaperError("CORRUPT_FONT_CONTAINER", "HTTP " + resp.status + " fetching " + url);
    }
    const buf = new Uint8Array(await resp.arrayBuffer());
    return loadFont(buf, options);
  }

  return Object.freeze({
    BglyphShaperError,
    DEFAULT_LIMITS,
    loadFont,
    loadFontSync,
    fetchFont,
    _extractTablesForWorker: extractTablesSync
  });
});
