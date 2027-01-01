#if defined(__linux__) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include "quirc.h"

#ifdef __APPLE__
#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <CoreText/CoreText.h>
#endif

#if defined(__linux__) && defined(__has_include)
#if __has_include(<hb.h>) && __has_include(<hb-ft.h>) && __has_include(<ft2build.h>)
#define BGLYPH_LINUX_HAS_FT_HB 1
__asm__(".section .deplibs,\"MS\",@progbits,1\n"
        ".asciz \"harfbuzz\"\n"
        ".asciz \"freetype\"\n"
        ".previous\n");
#include <ft2build.h>
#include FT_FREETYPE_H
#include <hb.h>
#include <hb-ft.h>
/* No hinting: the light auto-hinter moves the edges of dot patterns and QR modules by whole pixels, and it
   gives up on the large outlines behind them. HarfBuzz measures advances without hinting as well. */
#define BGLYPH_FT_LOAD_FLAGS (FT_LOAD_DEFAULT | FT_LOAD_NO_HINTING)
#endif
#endif

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef COBJMACROS
#define COBJMACROS
#endif
#include <windows.h>
#include <objbase.h>
#include <shobjidl.h>
#include <shellapi.h>
#define BGLYPH_TLS __declspec(thread)
#else
#include <sys/stat.h>
#define BGLYPH_TLS _Thread_local
#endif

/* Thread-local exact-sized render scratch buffer to eliminate per-frame 16 MiB zero-fill allocations */
static BGLYPH_TLS uint8_t *g_tls_rgba_buf = NULL;
static BGLYPH_TLS size_t g_tls_rgba_cap = 0;
static BGLYPH_TLS size_t g_tls_rgba_used = 0;

static uint8_t *ensure_tls_rgba(size_t needed) {
    /* If previous call temporarily grew past 16 MiB and current call is small, shrink back */
    if (g_tls_rgba_cap > 16u * 1024u * 1024u && needed <= 4u * 1024u * 1024u) {
        free(g_tls_rgba_buf);
        g_tls_rgba_buf = NULL;
        g_tls_rgba_cap = 0;
    }
    if (needed > g_tls_rgba_cap) {
        size_t next_cap = needed < 262144u ? 262144u : needed;
        uint8_t *nb = (uint8_t *)realloc(g_tls_rgba_buf, next_cap);
        if (!nb) {
            return NULL;
        }
        g_tls_rgba_buf = nb;
        g_tls_rgba_cap = next_cap;
    }
    return g_tls_rgba_buf;
}

static uint64_t fnv1a64_bytes(const uint8_t *ptr, size_t len) {
    uint64_t h = 14695981039346656037ULL;
    /* Sample full bytes for <= 128 KiB, or strided + tail/GSUB end for multi-MB fonts in <0.05 ms */
    if (len <= 131072u) {
        for (size_t i = 0; i < len; i++) {
            h ^= (uint64_t)ptr[i];
            h *= 1099511628211ULL;
        }
    } else {
        /* Hash header (first 8 KiB), strided body, and last 64 KiB (where appended glyf/GSUB live) */
        for (size_t i = 0; i < 8192u; i++) {
            h ^= (uint64_t)ptr[i];
            h *= 1099511628211ULL;
        }
        size_t step = len / 4096u;
        if (step < 1u) step = 1u;
        for (size_t i = 8192u; i + 65536u < len; i += step) {
            h ^= (uint64_t)ptr[i];
            h *= 1099511628211ULL;
        }
        for (size_t i = len - 65536u; i < len; i++) {
            h ^= (uint64_t)ptr[i];
            h *= 1099511628211ULL;
        }
    }
    h ^= (uint64_t)len;
    h *= 1099511628211ULL;
    return h;
}

#ifdef __APPLE__
typedef struct {
    uint64_t hash;
    size_t len;
    CTFontDescriptorRef desc;
} CtDescSlot;

static BGLYPH_TLS CtDescSlot g_tls_ct_slots[2] = { {0, 0, NULL}, {0, 0, NULL} };
static BGLYPH_TLS unsigned int g_tls_ct_evict = 0;

static CTFontDescriptorRef get_cached_ct_descriptor(const uint8_t *font_ptr, size_t font_len) {
    uint64_t h = fnv1a64_bytes(font_ptr, font_len);
    for (int i = 0; i < 2; i++) {
        if (g_tls_ct_slots[i].desc && g_tls_ct_slots[i].len == font_len && g_tls_ct_slots[i].hash == h) {
            return (CTFontDescriptorRef)CFRetain(g_tls_ct_slots[i].desc);
        }
    }
    CFDataRef data = CFDataCreate(kCFAllocatorDefault, font_ptr, (CFIndex)font_len);
    if (!data) {
        return NULL;
    }
    CTFontDescriptorRef desc = CTFontManagerCreateFontDescriptorFromData(data);
    CFRelease(data);
    if (!desc) {
        return NULL;
    }
    unsigned int slot = g_tls_ct_evict & 1u;
    g_tls_ct_evict++;
    if (g_tls_ct_slots[slot].desc) {
        CFRelease(g_tls_ct_slots[slot].desc);
    }
    g_tls_ct_slots[slot].hash = h;
    g_tls_ct_slots[slot].len = font_len;
    g_tls_ct_slots[slot].desc = (CTFontDescriptorRef)CFRetain(desc);
    return desc;
}
#endif

int32_t bglyph_has_coretext(void) {
#ifdef __APPLE__
    return 1;
#else
    return 0;
#endif
}

/* 0 = none, 1 = macOS CoreText, 2 = Linux FreeType+HarfBuzz */
int32_t bglyph_native_renderer_kind(void) {
#ifdef __APPLE__
    return 1;
#elif defined(BGLYPH_LINUX_HAS_FT_HB)
    return 2;
#else
    return 0;
#endif
}

int32_t bglyph_detect_os_locale(uint8_t *out_buf, size_t out_cap) {
    if (!out_buf || out_cap == 0) {
        return 0;
    }
#ifdef __APPLE__
    CFArrayRef langs = CFLocaleCopyPreferredLanguages();
    if (!langs) {
        return 0;
    }
    int32_t written = 0;
    if (CFArrayGetCount(langs) > 0) {
        CFStringRef primary = (CFStringRef)CFArrayGetValueAtIndex(langs, 0);
        if (primary) {
            char tmp[64];
            if (CFStringGetCString(primary, tmp, sizeof(tmp), kCFStringEncodingUTF8)) {
                size_t n = strlen(tmp);
                if (n > out_cap) {
                    n = out_cap;
                }
                memcpy(out_buf, tmp, n);
                written = (int32_t)n;
            }
        }
    }
    CFRelease(langs);
    return written;
#elif defined(_WIN32)
    WCHAR wlocale[LOCALE_NAME_MAX_LENGTH];
    int wlen = GetUserDefaultLocaleName(wlocale, LOCALE_NAME_MAX_LENGTH);
    if (wlen <= 0) {
        return 0;
    }
    char utf8[64];
    int ulen = WideCharToMultiByte(CP_UTF8, 0, wlocale, -1, utf8, (int)sizeof(utf8), NULL, NULL);
    if (ulen <= 1) {
        return 0;
    }
    size_t n = (size_t)(ulen - 1);
    if (n > out_cap) n = out_cap;
    memcpy(out_buf, utf8, n);
    return (int32_t)n;
#else
    return 0;
#endif
}

#ifdef __APPLE__
/* Typographic bounds joined with the bounds of the drawn outlines: a drawing can be taller than the font's
   ascent or start left of the pen, and the canvas has to hold all of it. */
static CGRect line_drawn_bounds(CTLineRef line) {
    CGRect typo = CTLineGetBoundsWithOptions(line, 0);
    CGRect ink = CTLineGetBoundsWithOptions(line, kCTLineBoundsUseGlyphPathBounds);
    if (CGRectIsNull(ink) || CGRectIsInfinite(ink) || CGRectIsEmpty(ink)) return typo;
    return CGRectUnion(typo, ink);
}
#endif

int32_t bglyph_ct_shape(
    const uint8_t *font_ptr,
    size_t font_len,
    const uint8_t *text_ptr,
    size_t text_len,
    int32_t liga_enabled,
    uint16_t *out_gids,
    size_t out_gids_cap,
    int32_t *out_advances,
    size_t out_advances_cap
) {
#ifdef __APPLE__
    if (!font_ptr || font_len == 0) {
        return -1;
    }
    if (text_len == 0) {
        return 0;
    }
    if (!text_ptr) {
        return -2;
    }

    CTFontDescriptorRef desc = get_cached_ct_descriptor(font_ptr, font_len);
    if (!desc) {
        return -1;
    }

    CTFontRef probe_font = CTFontCreateWithFontDescriptor(desc, 1000.0, NULL);
    if (!probe_font) {
        CFRelease(desc);
        return -1;
    }
    unsigned int upem = CTFontGetUnitsPerEm(probe_font);
    CFRelease(probe_font);
    if (upem == 0) {
        upem = 1000;
    }

    CTFontRef font = CTFontCreateWithFontDescriptor(desc, (CGFloat)upem, NULL);
    CFRelease(desc);
    if (!font) {
        return -1;
    }

    CFStringRef cf_str = CFStringCreateWithBytes(
        kCFAllocatorDefault,
        text_ptr,
        (CFIndex)text_len,
        kCFStringEncodingUTF8,
        false
    );
    if (!cf_str) {
        CFRelease(font);
        return -2;
    }

    int liga_val = liga_enabled ? 1 : 0;
    CFNumberRef liga_num = CFNumberCreate(kCFAllocatorDefault, kCFNumberIntType, &liga_val);
    const void *keys[2] = { kCTFontAttributeName, kCTLigatureAttributeName };
    const void *vals[2] = { font, liga_num };
    CFDictionaryRef attrs = CFDictionaryCreate(
        kCFAllocatorDefault,
        keys,
        vals,
        2,
        &kCFTypeDictionaryKeyCallBacks,
        &kCFTypeDictionaryValueCallBacks
    );

    CFAttributedStringRef attr_str = CFAttributedStringCreate(kCFAllocatorDefault, cf_str, attrs);
    CTLineRef line = CTLineCreateWithAttributedString(attr_str);

    CFArrayRef runs = CTLineGetGlyphRuns(line);
    CFIndex run_count = runs ? CFArrayGetCount(runs) : 0;
    size_t cap = out_gids_cap < out_advances_cap ? out_gids_cap : out_advances_cap;
    size_t total = 0;
    int overflow = 0;

    CGGlyph stack_gbuf[256];
    CGSize stack_abuf[256];

    for (CFIndex r = 0; r < run_count; r++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, r);
        CFIndex gcount = CTRunGetGlyphCount(run);
        if (gcount <= 0) {
            continue;
        }
        if (total + (size_t)gcount > cap) {
            overflow = 1;
            total += (size_t)gcount;
            continue;
        }
        CGGlyph *gbuf = (size_t)gcount <= 256u ? stack_gbuf : (CGGlyph *)malloc(sizeof(CGGlyph) * (size_t)gcount);
        CGSize *abuf = (size_t)gcount <= 256u ? stack_abuf : (CGSize *)malloc(sizeof(CGSize) * (size_t)gcount);
        if (!gbuf || !abuf) {
            if (gbuf != stack_gbuf) free(gbuf);
            if (abuf != stack_abuf) free(abuf);
            CFRelease(line);
            CFRelease(attr_str);
            CFRelease(attrs);
            CFRelease(liga_num);
            CFRelease(cf_str);
            CFRelease(font);
            return -4;
        }
        CTRunGetGlyphs(run, CFRangeMake(0, gcount), gbuf);
        CTRunGetAdvances(run, CFRangeMake(0, gcount), abuf);
        for (CFIndex i = 0; i < gcount; i++) {
            out_gids[total + (size_t)i] = (uint16_t)gbuf[i];
            out_advances[total + (size_t)i] = (int32_t)llround(abuf[i].width);
        }
        if (gbuf != stack_gbuf) free(gbuf);
        if (abuf != stack_abuf) free(abuf);
        total += (size_t)gcount;
    }

    CFRelease(line);
    CFRelease(attr_str);
    CFRelease(attrs);
    CFRelease(liga_num);
    CFRelease(cf_str);
    CFRelease(font);

    if (overflow) {
        return -3;
    }
    return (int32_t)total;
#elif defined(BGLYPH_LINUX_HAS_FT_HB)
    if (!font_ptr || font_len == 0) {
        return -1;
    }
    if (text_len == 0) {
        return 0;
    }
    if (!text_ptr) {
        return -2;
    }
    hb_blob_t *blob = hb_blob_create((const char *)font_ptr, (unsigned int)font_len, HB_MEMORY_MODE_READONLY, NULL, NULL);
    if (!blob) return -4;
    hb_face_t *face = hb_face_create(blob, 0);
    hb_blob_destroy(blob);
    if (!face || hb_face_get_glyph_count(face) == 0) {
        if (face) hb_face_destroy(face);
        return -1;
    }
    unsigned int upem = hb_face_get_upem(face);
    if (upem == 0) upem = 1000;
    hb_font_t *font = hb_font_create(face);
    hb_face_destroy(face);
    if (!font) return -4;
    hb_font_set_scale(font, (int)upem, (int)upem);

    hb_buffer_t *buf = hb_buffer_create();
    hb_buffer_add_utf8(buf, (const char *)text_ptr, (int)text_len, 0, (int)text_len);
    hb_buffer_guess_segment_properties(buf);

    hb_feature_t feat;
    feat.tag = HB_TAG('l', 'i', 'g', 'a');
    feat.value = liga_enabled ? 1u : 0u;
    feat.start = HB_FEATURE_GLOBAL_START;
    feat.end = HB_FEATURE_GLOBAL_END;
    hb_shape(font, buf, &feat, 1);

    unsigned int gcount = 0;
    hb_glyph_info_t *infos = hb_buffer_get_glyph_infos(buf, &gcount);
    hb_glyph_position_t *positions = hb_buffer_get_glyph_positions(buf, &gcount);
    size_t cap = out_gids_cap < out_advances_cap ? out_gids_cap : out_advances_cap;
    if ((size_t)gcount > cap) {
        hb_buffer_destroy(buf);
        hb_font_destroy(font);
        return -3;
    }
    for (unsigned int i = 0; i < gcount; i++) {
        out_gids[i] = (uint16_t)infos[i].codepoint;
        out_advances[i] = (int32_t)positions[i].x_advance;
    }
    hb_buffer_destroy(buf);
    hb_font_destroy(font);
    return (int32_t)gcount;
#else
    (void)font_ptr;
    (void)font_len;
    (void)text_ptr;
    (void)text_len;
    (void)liga_enabled;
    (void)out_gids;
    (void)out_gids_cap;
    (void)out_advances;
    (void)out_advances_cap;
    return -5;
#endif
}

int32_t bglyph_render_prepare_rgba(
    const uint8_t *font_ptr,
    size_t font_len,
    const uint8_t *text_ptr,
    size_t text_len,
    int32_t font_px,
    int32_t liga_enabled,
    uint32_t bg_rgb,
    uint32_t fg_rgb,
    int32_t *out_w,
    int32_t *out_h
) {
    g_tls_rgba_used = 0;
#ifdef __APPLE__
    if (!font_ptr || font_len == 0 || font_px <= 0 || !out_w || !out_h) {
        return -1;
    }

    CTFontDescriptorRef desc = get_cached_ct_descriptor(font_ptr, font_len);
    if (!desc) {
        return -1;
    }

    CTFontRef font = CTFontCreateWithFontDescriptor(desc, (CGFloat)font_px, NULL);
    CFRelease(desc);
    if (!font) {
        return -1;
    }

    CGFloat ascent = CTFontGetAscent(font);
    CGFloat descent = CTFontGetDescent(font);
    CGFloat leading = CTFontGetLeading(font);
    if (ascent + descent < (CGFloat)font_px) {
        ascent = (CGFloat)font_px * 0.8;
        descent = (CGFloat)font_px * 0.2;
    }

    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    CGFloat fg_r = ((fg_rgb >> 16) & 0xFF) / 255.0;
    CGFloat fg_g = ((fg_rgb >> 8) & 0xFF) / 255.0;
    CGFloat fg_b = (fg_rgb & 0xFF) / 255.0;
    int liga_val = liga_enabled ? 1 : 0;
    CFNumberRef liga_num = CFNumberCreate(kCFAllocatorDefault, kCFNumberIntType, &liga_val);
    const void *keys[3] = {
        kCTFontAttributeName,
        kCTLigatureAttributeName,
        kCTForegroundColorFromContextAttributeName
    };
    const void *vals[3] = { font, liga_num, kCFBooleanTrue };
    CFDictionaryRef attrs = CFDictionaryCreate(
        kCFAllocatorDefault,
        keys,
        vals,
        3,
        &kCFTypeDictionaryKeyCallBacks,
        &kCFTypeDictionaryValueCallBacks
    );

    size_t max_lines = 1;
    for (size_t i = 0; i < text_len; i++) {
        if (text_ptr[i] == '\n') {
            max_lines++;
        }
    }
    if (max_lines > 512) {
        max_lines = 512;
    }

    CTLineRef *lines = (CTLineRef *)calloc(max_lines, sizeof(CTLineRef));
    CGFloat *line_ascent = (CGFloat *)calloc(max_lines, sizeof(CGFloat));
    CGFloat *line_descent = (CGFloat *)calloc(max_lines, sizeof(CGFloat));
    CGFloat *line_left_overhang = (CGFloat *)calloc(max_lines, sizeof(CGFloat));
    if (!lines || !line_ascent || !line_descent || !line_left_overhang) {
        free(lines);
        free(line_ascent);
        free(line_descent);
        free(line_left_overhang);
        CFRelease(attrs);
        CFRelease(liga_num);
        CGColorSpaceRelease(cs);
        CFRelease(font);
        return -4;
    }

    size_t line_count = 0;
    size_t seg_start = 0;
    CGFloat max_width = (CGFloat)font_px;
    /* A drawing that hangs below its line covers the next ones, as in every application: it makes the
       picture taller, but does not move the lines apart. */
    CGFloat text_top = 0.0;
    CGFloat text_bottom = 0.0;
    for (size_t i = 0; i <= text_len && line_count < max_lines; i++) {
        if (i == text_len || text_ptr[i] == '\n') {
            size_t seg_len = i - seg_start;
            if (seg_len > 0 && text_ptr[seg_start + seg_len - 1] == '\r') {
                seg_len--;
            }
            CFStringRef lstr = CFStringCreateWithBytes(
                kCFAllocatorDefault,
                text_ptr ? (text_ptr + seg_start) : (const uint8_t *)"",
                (CFIndex)seg_len,
                kCFStringEncodingUTF8,
                false
            );
            if (!lstr) {
                for (size_t k = 0; k < line_count; k++) {
                    if (lines[k]) CFRelease(lines[k]);
                }
                free(lines);
                free(line_ascent);
                free(line_descent);
                free(line_left_overhang);
                CFRelease(attrs);
                CFRelease(liga_num);
                CGColorSpaceRelease(cs);
                CFRelease(font);
                return -2;
            }
            CFAttributedStringRef lastr = CFAttributedStringCreate(kCFAllocatorDefault, lstr, attrs);
            CTLineRef ct_line = CTLineCreateWithAttributedString(lastr);
            CFRelease(lastr);
            CFRelease(lstr);

            CGFloat la = ascent, ld = descent, ll = leading;
            double adv_w = CTLineGetTypographicBounds(ct_line, &la, &ld, &ll);
            CGRect img_b = line_drawn_bounds(ct_line);
            CGFloat left_oh = img_b.origin.x < 0.0 ? ceil(-img_b.origin.x) : 0.0;
            CGFloat right_extent = (CGFloat)adv_w;
            if (img_b.origin.x + img_b.size.width > right_extent) {
                right_extent = img_b.origin.x + img_b.size.width;
            }
            if (left_oh + right_extent > max_width) {
                max_width = left_oh + right_extent;
            }
            if (la < ascent) la = ascent;
            if (ld < descent) ld = descent;
            if (img_b.origin.y + img_b.size.height > la) {
                la = img_b.origin.y + img_b.size.height;
            }
            lines[line_count] = ct_line;
            line_ascent[line_count] = ceil(la);
            line_descent[line_count] = ceil(ld);
            CGFloat reach = -img_b.origin.y > ld ? ceil(-img_b.origin.y) : ceil(ld);
            if (text_top + ceil(la) + reach > text_bottom) text_bottom = text_top + ceil(la) + reach;
            text_top += ceil(la) + ceil(ld) + ceil((CGFloat)font_px * 0.2);
            line_left_overhang[line_count] = left_oh;
            line_count++;
            seg_start = i + 1;
        }
    }

    int32_t pad = font_px / 4;
    if (pad < 16) pad = 16;
    CGFloat total_h_f = (CGFloat)(pad * 2) + text_bottom;

    int32_t w = (int32_t)ceil(max_width) + pad * 2;
    int32_t h = (int32_t)ceil(total_h_f);
    if (w < font_px + pad * 2) w = font_px + pad * 2;
    if (h < font_px + pad * 2) h = font_px + pad * 2;
    if (w > 4096) w = 4096;
    if (h > 4096) h = 4096;

    size_t total_bytes = (size_t)w * (size_t)h * 4u;
    uint8_t *out_rgba = ensure_tls_rgba(total_bytes);
    if (!out_rgba) {
        for (size_t k = 0; k < line_count; k++) {
            if (lines[k]) CFRelease(lines[k]);
        }
        free(lines);
        free(line_ascent);
        free(line_descent);
        free(line_left_overhang);
        CFRelease(attrs);
        CFRelease(liga_num);
        CGColorSpaceRelease(cs);
        CFRelease(font);
        return -4;
    }

    CGContextRef ctx = CGBitmapContextCreate(
        out_rgba,
        (size_t)w,
        (size_t)h,
        8,
        (size_t)w * 4,
        cs,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big
    );
    if (!ctx) {
        for (size_t k = 0; k < line_count; k++) {
            if (lines[k]) CFRelease(lines[k]);
        }
        free(lines);
        free(line_ascent);
        free(line_descent);
        free(line_left_overhang);
        CFRelease(attrs);
        CFRelease(liga_num);
        CGColorSpaceRelease(cs);
        CFRelease(font);
        return -4;
    }

    CGFloat bg_r = ((bg_rgb >> 16) & 0xFF) / 255.0;
    CGFloat bg_g = ((bg_rgb >> 8) & 0xFF) / 255.0;
    CGFloat bg_b = (bg_rgb & 0xFF) / 255.0;
    CGContextSetRGBFillColor(ctx, bg_r, bg_g, bg_b, 1.0);
    CGContextFillRect(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h));

    CGFloat cursor_y = (CGFloat)h - (CGFloat)pad;
    for (size_t k = 0; k < line_count; k++) {
        cursor_y -= line_ascent[k];
        if (cursor_y >= -line_descent[k]) {
            CGContextSetRGBFillColor(ctx, fg_r, fg_g, fg_b, 1.0);
            CGContextSetTextPosition(ctx, (CGFloat)pad + line_left_overhang[k], cursor_y);
            CTLineDraw(lines[k], ctx);
        }
        cursor_y -= line_descent[k] + ceil((CGFloat)font_px * 0.2);
        CFRelease(lines[k]);
    }

    for (size_t p = 3; p < total_bytes; p += 4) {
        out_rgba[p] = 255;
    }

    CGContextRelease(ctx);
    free(lines);
    free(line_ascent);
    free(line_descent);
    free(line_left_overhang);
    CFRelease(attrs);
    CFRelease(liga_num);
    CGColorSpaceRelease(cs);
    CFRelease(font);

    *out_w = w;
    *out_h = h;
    g_tls_rgba_used = total_bytes;
    return (int32_t)total_bytes;

#elif defined(BGLYPH_LINUX_HAS_FT_HB)
    if (!font_ptr || font_len == 0 || font_px <= 0 || !out_w || !out_h) {
        return -1;
    }
    FT_Library ft_lib = NULL;
    if (FT_Init_FreeType(&ft_lib) != 0) {
        return -4;
    }
    FT_Face ft_face = NULL;
    if (FT_New_Memory_Face(ft_lib, (const FT_Byte *)font_ptr, (FT_Long)font_len, 0, &ft_face) != 0) {
        FT_Done_FreeType(ft_lib);
        return -1;
    }
    if (FT_Set_Pixel_Sizes(ft_face, 0, (FT_UInt)font_px) != 0) {
        FT_Done_Face(ft_face);
        FT_Done_FreeType(ft_lib);
        return -1;
    }
    hb_font_t *hb_font = hb_ft_font_create_referenced(ft_face);
    if (!hb_font) {
        FT_Done_Face(ft_face);
        FT_Done_FreeType(ft_lib);
        return -4;
    }

    /* Parse optional COLR v0 + CPAL v0 tables directly from SFNT bytes */
    const uint8_t *colr_tbl = NULL, *cpal_tbl = NULL;
    size_t colr_len = 0, cpal_len = 0;
    if (font_len >= 12) {
        uint16_t nt = (uint16_t)((font_ptr[4] << 8) | font_ptr[5]);
        if (12u + (size_t)nt * 16u <= font_len) {
            for (uint16_t ti = 0; ti < nt; ti++) {
                size_t rec = 12u + (size_t)ti * 16u;
                uint32_t toff = ((uint32_t)font_ptr[rec + 8] << 24) | ((uint32_t)font_ptr[rec + 9] << 16)
                              | ((uint32_t)font_ptr[rec + 10] << 8) | (uint32_t)font_ptr[rec + 11];
                uint32_t tlen = ((uint32_t)font_ptr[rec + 12] << 24) | ((uint32_t)font_ptr[rec + 13] << 16)
                              | ((uint32_t)font_ptr[rec + 14] << 8) | (uint32_t)font_ptr[rec + 15];
                if ((size_t)toff + (size_t)tlen <= font_len) {
                    if (memcmp(font_ptr + rec, "COLR", 4) == 0) { colr_tbl = font_ptr + toff; colr_len = tlen; }
                    else if (memcmp(font_ptr + rec, "CPAL", 4) == 0) { cpal_tbl = font_ptr + toff; cpal_len = tlen; }
                }
            }
        }
    }
    int has_colr_v0 = 0;
    uint16_t colr_num_base = 0, colr_num_layers = 0, cpal_num_crecs = 0, cpal_p0_idx = 0;
    uint32_t colr_base_off = 0, colr_layer_off = 0, cpal_crec_off = 0;
    if (colr_tbl && cpal_tbl && colr_len >= 14 && cpal_len >= 14) {
        uint16_t cv = (uint16_t)((colr_tbl[0] << 8) | colr_tbl[1]);
        uint16_t pv = (uint16_t)((cpal_tbl[0] << 8) | cpal_tbl[1]);
        uint16_t npal = (uint16_t)((cpal_tbl[4] << 8) | cpal_tbl[5]);
        if (cv == 0 && pv == 0 && npal >= 1) {
            colr_num_base = (uint16_t)((colr_tbl[2] << 8) | colr_tbl[3]);
            colr_base_off = ((uint32_t)colr_tbl[4] << 24) | ((uint32_t)colr_tbl[5] << 16)
                          | ((uint32_t)colr_tbl[6] << 8) | (uint32_t)colr_tbl[7];
            colr_layer_off = ((uint32_t)colr_tbl[8] << 24) | ((uint32_t)colr_tbl[9] << 16)
                           | ((uint32_t)colr_tbl[10] << 8) | (uint32_t)colr_tbl[11];
            colr_num_layers = (uint16_t)((colr_tbl[12] << 8) | colr_tbl[13]);
            cpal_num_crecs = (uint16_t)((cpal_tbl[6] << 8) | cpal_tbl[7]);
            cpal_crec_off = ((uint32_t)cpal_tbl[8] << 24) | ((uint32_t)cpal_tbl[9] << 16)
                          | ((uint32_t)cpal_tbl[10] << 8) | (uint32_t)cpal_tbl[11];
            cpal_p0_idx = (uint16_t)((cpal_tbl[12] << 8) | cpal_tbl[13]);
            if ((size_t)colr_base_off + (size_t)colr_num_base * 6u <= colr_len
                && (size_t)colr_layer_off + (size_t)colr_num_layers * 4u <= colr_len
                && (size_t)cpal_crec_off + (size_t)cpal_num_crecs * 4u <= cpal_len) {
                has_colr_v0 = 1;
            }
        }
    }

    int32_t asc_px = (int32_t)((ft_face->size->metrics.ascender + 63) >> 6);
    int32_t desc_px = (int32_t)((-ft_face->size->metrics.descender + 63) >> 6);
    if (asc_px < (int32_t)(font_px * 4 / 5)) asc_px = (int32_t)(font_px * 4 / 5);
    if (desc_px < (int32_t)(font_px / 5)) desc_px = (int32_t)(font_px / 5);
    int32_t line_gap = (font_px + 4) / 5;
    int32_t pad = font_px / 4;
    if (pad < 16) pad = 16;

    /* First pass: shape lines to determine exact canvas bounds */
    size_t max_lines = 1;
    for (size_t i = 0; i < text_len; i++) {
        if (text_ptr[i] == '\n') max_lines++;
    }
    if (max_lines > 512) max_lines = 512;

    hb_buffer_t **bufs = (hb_buffer_t **)calloc(max_lines, sizeof(hb_buffer_t *));
    /* Left overhang of every line, followed by the ascent of every line */
    int32_t *line_left_oh = (int32_t *)calloc(max_lines * 2, sizeof(int32_t));
    if (!bufs || !line_left_oh) {
        free(bufs);
        free(line_left_oh);
        hb_font_destroy(hb_font);
        FT_Done_Face(ft_face);
        FT_Done_FreeType(ft_lib);
        return -4;
    }

    hb_feature_t feat;
    feat.tag = HB_TAG('l', 'i', 'g', 'a');
    feat.value = liga_enabled ? 1u : 0u;
    feat.start = HB_FEATURE_GLOBAL_START;
    feat.end = HB_FEATURE_GLOBAL_END;

    int32_t *line_asc = line_left_oh + max_lines;

    size_t line_count = 0;
    size_t seg_start = 0;
    int32_t max_line_w = font_px;
    /* A drawing that hangs below its line covers the next ones, as in every application: it makes the
       picture taller, but does not move the lines apart. */
    int32_t text_top = 0;
    int32_t text_bottom = 0;

    for (size_t i = 0; i <= text_len && line_count < max_lines; i++) {
        if (i == text_len || text_ptr[i] == '\n') {
            size_t seg_len = i - seg_start;
            if (seg_len > 0 && text_ptr[seg_start + seg_len - 1] == '\r') seg_len--;
            hb_buffer_t *b = hb_buffer_create();
            if (seg_len > 0 && text_ptr) {
                hb_buffer_add_utf8(b, (const char *)(text_ptr + seg_start), (int)seg_len, 0, (int)seg_len);
            }
            hb_buffer_guess_segment_properties(b);
            hb_shape(hb_font, b, &feat, 1);

            unsigned int gc = 0;
            hb_glyph_info_t *infos = hb_buffer_get_glyph_infos(b, &gc);
            hb_glyph_position_t *pos = hb_buffer_get_glyph_positions(b, &gc);
            int32_t pen_x = 0;
            int32_t min_left = 0;
            int32_t max_right = 0;
            int32_t rise = asc_px;
            int32_t reach = desc_px;
            for (unsigned int g = 0; g < gc; g++) {
                int32_t adv = (int32_t)((pos[g].x_advance + 32) >> 6);
                int32_t xo = (int32_t)((pos[g].x_offset + 32) >> 6);
                if (FT_Load_Glyph(ft_face, infos[g].codepoint, BGLYPH_FT_LOAD_FLAGS) == 0 && ft_face->glyph->metrics.width > 0) {
                    int32_t left = pen_x + xo + (int32_t)(ft_face->glyph->metrics.horiBearingX >> 6);
                    int32_t right = pen_x + xo + (int32_t)((ft_face->glyph->metrics.horiBearingX + ft_face->glyph->metrics.width + 63) >> 6);
                    if (left < min_left) min_left = left;
                    if (right > max_right) max_right = right;
                    int32_t top = (int32_t)((ft_face->glyph->metrics.horiBearingY + 63) >> 6);
                    int32_t bot = (int32_t)((ft_face->glyph->metrics.height - ft_face->glyph->metrics.horiBearingY + 63) >> 6);
                    if (top > rise) rise = top;
                    if (bot > reach) reach = bot;
                }
                pen_x += adv;
            }
            if (pen_x > max_right) max_right = pen_x;
            int32_t loh = min_left < 0 ? -min_left : 0;
            line_left_oh[line_count] = loh;
            line_asc[line_count] = rise;
            if (text_top + rise + reach > text_bottom) text_bottom = text_top + rise + reach;
            text_top += rise + desc_px + line_gap;
            if (loh + max_right > max_line_w) max_line_w = loh + max_right;
            bufs[line_count++] = b;
            seg_start = i + 1;
        }
    }

    int32_t w = max_line_w + pad * 2;
    int32_t h = pad * 2 + text_bottom;
    if (w < font_px + pad * 2) w = font_px + pad * 2;
    if (h < font_px + pad * 2) h = font_px + pad * 2;
    if (w > 4096) w = 4096;
    if (h > 4096) h = 4096;

    size_t total_bytes = (size_t)w * (size_t)h * 4u;
    uint8_t *out_rgba = ensure_tls_rgba(total_bytes);
    if (!out_rgba) {
        for (size_t k = 0; k < line_count; k++) hb_buffer_destroy(bufs[k]);
        free(bufs);
        free(line_left_oh);
        hb_font_destroy(hb_font);
        FT_Done_Face(ft_face);
        FT_Done_FreeType(ft_lib);
        return -4;
    }

    uint8_t bg_r = (uint8_t)((bg_rgb >> 16) & 0xFF);
    uint8_t bg_g = (uint8_t)((bg_rgb >> 8) & 0xFF);
    uint8_t bg_b = (uint8_t)(bg_rgb & 0xFF);
    uint8_t fg_r = (uint8_t)((fg_rgb >> 16) & 0xFF);
    uint8_t fg_g = (uint8_t)((fg_rgb >> 8) & 0xFF);
    uint8_t fg_b = (uint8_t)(fg_rgb & 0xFF);

    for (size_t px = 0; px < (size_t)w * (size_t)h; px++) {
        out_rgba[px * 4 + 0] = bg_r;
        out_rgba[px * 4 + 1] = bg_g;
        out_rgba[px * 4 + 2] = bg_b;
        out_rgba[px * 4 + 3] = 255;
    }

    int32_t cur_top = pad;
    for (size_t k = 0; k < line_count; k++) {
        int32_t baseline_y = cur_top + line_asc[k];
        int32_t pen_x = pad + line_left_oh[k];
        unsigned int gc = 0;
        hb_glyph_info_t *infos = hb_buffer_get_glyph_infos(bufs[k], &gc);
        hb_glyph_position_t *pos = hb_buffer_get_glyph_positions(bufs[k], &gc);

        for (unsigned int g = 0; g < gc; g++) {
            int32_t xo = (int32_t)((pos[g].x_offset + 32) >> 6);
            int32_t yo = (int32_t)((pos[g].y_offset + 32) >> 6);
            uint16_t cur_gid = (uint16_t)infos[g].codepoint;

            int matched_colr = 0;
            if (has_colr_v0) {
                uint16_t lo = 0, hi = colr_num_base;
                while (lo < hi) {
                    uint16_t mid = (uint16_t)(lo + (hi - lo) / 2u);
                    size_t brec = (size_t)colr_base_off + (size_t)mid * 6u;
                    uint16_t bgid = (uint16_t)((colr_tbl[brec] << 8) | colr_tbl[brec + 1]);
                    if (bgid == cur_gid) {
                        uint16_t first_l = (uint16_t)((colr_tbl[brec + 2] << 8) | colr_tbl[brec + 3]);
                        uint16_t num_l = (uint16_t)((colr_tbl[brec + 4] << 8) | colr_tbl[brec + 5]);
                        matched_colr = 1;
                        for (uint16_t li = 0; li < num_l && (uint32_t)first_l + li < colr_num_layers; li++) {
                            size_t lrec = (size_t)colr_layer_off + (size_t)(first_l + li) * 4u;
                            uint16_t lgid = (uint16_t)((colr_tbl[lrec] << 8) | colr_tbl[lrec + 1]);
                            uint16_t pidx = (uint16_t)((colr_tbl[lrec + 2] << 8) | colr_tbl[lrec + 3]);
                            uint8_t lr = fg_r, lg = fg_g, lb = fg_b, la = 255;
                            if (pidx != 0xFFFFu && (uint32_t)cpal_p0_idx + pidx < cpal_num_crecs) {
                                size_t crec = (size_t)cpal_crec_off + (size_t)(cpal_p0_idx + pidx) * 4u;
                                lb = cpal_tbl[crec + 0];
                                lg = cpal_tbl[crec + 1];
                                lr = cpal_tbl[crec + 2];
                                la = cpal_tbl[crec + 3];
                            }
                            if (la > 0 && FT_Load_Glyph(ft_face, lgid, BGLYPH_FT_LOAD_FLAGS | FT_LOAD_RENDER) == 0) {
                                FT_Bitmap *bm = &ft_face->glyph->bitmap;
                                int32_t gx0 = pen_x + xo + ft_face->glyph->bitmap_left;
                                int32_t gy0 = baseline_y - yo - ft_face->glyph->bitmap_top;
                                for (unsigned int row = 0; row < bm->rows; row++) {
                                    int32_t dy = gy0 + (int32_t)row;
                                    if (dy < 0 || dy >= h) continue;
                                    const uint8_t *src_row = bm->buffer + (int)row * bm->pitch;
                                    for (unsigned int col = 0; col < bm->width; col++) {
                                        int32_t dx = gx0 + (int32_t)col;
                                        if (dx < 0 || dx >= w) continue;
                                        uint32_t cov = 0;
                                        if (bm->pixel_mode == FT_PIXEL_MODE_GRAY) cov = src_row[col];
                                        else if (bm->pixel_mode == FT_PIXEL_MODE_MONO) cov = (src_row[col >> 3] & (0x80u >> (col & 7u))) ? 255u : 0u;
                                        uint32_t alpha = (cov * (uint32_t)la + 127u) / 255u;
                                        if (alpha > 0) {
                                            size_t dst_ix = ((size_t)dy * (size_t)w + (size_t)dx) * 4u;
                                            uint32_t inv = 255u - alpha;
                                            out_rgba[dst_ix + 0] = (uint8_t)((out_rgba[dst_ix + 0] * inv + lr * alpha + 127u) / 255u);
                                            out_rgba[dst_ix + 1] = (uint8_t)((out_rgba[dst_ix + 1] * inv + lg * alpha + 127u) / 255u);
                                            out_rgba[dst_ix + 2] = (uint8_t)((out_rgba[dst_ix + 2] * inv + lb * alpha + 127u) / 255u);
                                            out_rgba[dst_ix + 3] = 255;
                                        }
                                    }
                                }
                            }
                        }
                        break;
                    } else if (bgid < cur_gid) {
                        lo = (uint16_t)(mid + 1u);
                    } else {
                        hi = mid;
                    }
                }
            }

            if (!matched_colr && FT_Load_Glyph(ft_face, cur_gid, BGLYPH_FT_LOAD_FLAGS | FT_LOAD_RENDER) == 0) {
                FT_Bitmap *bm = &ft_face->glyph->bitmap;
                int32_t gx0 = pen_x + xo + ft_face->glyph->bitmap_left;
                int32_t gy0 = baseline_y - yo - ft_face->glyph->bitmap_top;
                for (unsigned int row = 0; row < bm->rows; row++) {
                    int32_t dy = gy0 + (int32_t)row;
                    if (dy < 0 || dy >= h) continue;
                    const uint8_t *src_row = bm->buffer + (int)row * bm->pitch;
                    for (unsigned int col = 0; col < bm->width; col++) {
                        int32_t dx = gx0 + (int32_t)col;
                        if (dx < 0 || dx >= w) continue;
                        uint32_t alpha = 0;
                        if (bm->pixel_mode == FT_PIXEL_MODE_GRAY) {
                            alpha = src_row[col];
                        } else if (bm->pixel_mode == FT_PIXEL_MODE_MONO) {
                            alpha = (src_row[col >> 3] & (0x80u >> (col & 7u))) ? 255u : 0u;
                        }
                        if (alpha > 0) {
                            size_t dst_ix = ((size_t)dy * (size_t)w + (size_t)dx) * 4u;
                            uint32_t inv = 255u - alpha;
                            out_rgba[dst_ix + 0] = (uint8_t)((out_rgba[dst_ix + 0] * inv + fg_r * alpha + 127u) / 255u);
                            out_rgba[dst_ix + 1] = (uint8_t)((out_rgba[dst_ix + 1] * inv + fg_g * alpha + 127u) / 255u);
                            out_rgba[dst_ix + 2] = (uint8_t)((out_rgba[dst_ix + 2] * inv + fg_b * alpha + 127u) / 255u);
                            out_rgba[dst_ix + 3] = 255;
                        }
                    }
                }
            }
            pen_x += (int32_t)((pos[g].x_advance + 32) >> 6);
        }
        hb_buffer_destroy(bufs[k]);
        cur_top += line_asc[k] + desc_px + line_gap;
    }

    free(bufs);
    free(line_left_oh);
    hb_font_destroy(hb_font);
    FT_Done_Face(ft_face);
    FT_Done_FreeType(ft_lib);

    *out_w = w;
    *out_h = h;
    g_tls_rgba_used = total_bytes;
    return (int32_t)total_bytes;
#else
    (void)font_ptr;
    (void)font_len;
    (void)text_ptr;
    (void)text_len;
    (void)font_px;
    (void)liga_enabled;
    (void)bg_rgb;
    (void)fg_rgb;
    (void)out_w;
    (void)out_h;
    return -5;
#endif
}

int32_t bglyph_render_segments_zoom_prepare_rgba(
    const uint8_t *font_ptr,
    size_t font_len,
    const uint8_t *text_ptr,
    size_t text_len,
    const uint32_t *seg_ends_ptr,
    size_t seg_count,
    int32_t font_px,
    int32_t liga_enabled,
    uint32_t bg_rgb,
    uint32_t fg_rgb,
    int32_t zoom_active,
    double zoom_cx_em,
    double zoom_cy_em,
    double zoom_w_em,
    double zoom_h_em,
    int32_t *out_w,
    int32_t *out_h
) {
    g_tls_rgba_used = 0;
#ifdef __APPLE__
    if (!font_ptr || font_len == 0 || font_px <= 0 || !out_w || !out_h) {
        return -1;
    }
    if (seg_count == 0 || !seg_ends_ptr) {
        return -2;
    }
    if (seg_count > 1024) {
        seg_count = 1024;
    }

    CTFontDescriptorRef desc = get_cached_ct_descriptor(font_ptr, font_len);
    if (!desc) {
        return -1;
    }
    CTFontRef font = CTFontCreateWithFontDescriptor(desc, (CGFloat)font_px, NULL);
    CFRelease(desc);
    if (!font) {
        return -1;
    }

    CGFloat ascent = CTFontGetAscent(font);
    CGFloat descent = CTFontGetDescent(font);
    CGFloat leading = CTFontGetLeading(font);
    if (ascent + descent < (CGFloat)font_px) {
        ascent = (CGFloat)font_px * 0.8;
        descent = (CGFloat)font_px * 0.2;
    }

    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    int liga_val = liga_enabled ? 1 : 0;
    CFNumberRef liga_num = CFNumberCreate(kCFAllocatorDefault, kCFNumberIntType, &liga_val);
    const void *keys[3] = {
        kCTFontAttributeName,
        kCTLigatureAttributeName,
        kCTForegroundColorFromContextAttributeName
    };
    const void *vals[3] = { font, liga_num, kCFBooleanTrue };
    CFDictionaryRef attrs = CFDictionaryCreate(
        kCFAllocatorDefault,
        keys,
        vals,
        3,
        &kCFTypeDictionaryKeyCallBacks,
        &kCFTypeDictionaryValueCallBacks
    );

    CTLineRef *seg_lines = (CTLineRef *)calloc(seg_count, sizeof(CTLineRef));
    double *seg_advs = (double *)calloc(seg_count, sizeof(double));
    if (!seg_lines || !seg_advs) {
        free(seg_lines);
        free(seg_advs);
        CFRelease(attrs);
        CFRelease(liga_num);
        CGColorSpaceRelease(cs);
        CFRelease(font);
        return -4;
    }

    size_t prev_end = 0;
    double cum_pen_x = 0.0;
    CGFloat min_left = 0.0;
    CGFloat max_right = 0.0;
    CGFloat max_asc = ascent;
    CGFloat max_desc = descent;

    for (size_t s = 0; s < seg_count; s++) {
        size_t cur_end = (size_t)seg_ends_ptr[s];
        if (cur_end < prev_end || cur_end > text_len) {
            for (size_t k = 0; k < s; k++) {
                if (seg_lines[k]) CFRelease(seg_lines[k]);
            }
            free(seg_lines);
            free(seg_advs);
            CFRelease(attrs);
            CFRelease(liga_num);
            CGColorSpaceRelease(cs);
            CFRelease(font);
            return -2;
        }
        size_t slen = cur_end - prev_end;
        CFStringRef cstr = CFStringCreateWithBytes(
            kCFAllocatorDefault,
            text_ptr ? (text_ptr + prev_end) : (const uint8_t *)"",
            (CFIndex)slen,
            kCFStringEncodingUTF8,
            false
        );
        if (!cstr) {
            for (size_t k = 0; k < s; k++) {
                if (seg_lines[k]) CFRelease(seg_lines[k]);
            }
            free(seg_lines);
            free(seg_advs);
            CFRelease(attrs);
            CFRelease(liga_num);
            CGColorSpaceRelease(cs);
            CFRelease(font);
            return -2;
        }
        CFAttributedStringRef castr = CFAttributedStringCreate(kCFAllocatorDefault, cstr, attrs);
        CTLineRef ctl = CTLineCreateWithAttributedString(castr);
        CFRelease(castr);
        CFRelease(cstr);

        CGFloat la = ascent, ld = descent, ll = leading;
        double adv_w = CTLineGetTypographicBounds(ctl, &la, &ld, &ll);
        CGRect img_b = line_drawn_bounds(ctl);
        CGFloat seg_l = (CGFloat)cum_pen_x + img_b.origin.x;
        CGFloat seg_r = (CGFloat)(cum_pen_x + adv_w);
        if ((CGFloat)cum_pen_x + img_b.origin.x + img_b.size.width > seg_r) {
            seg_r = (CGFloat)cum_pen_x + img_b.origin.x + img_b.size.width;
        }
        if (seg_l < min_left) min_left = seg_l;
        if (seg_r > max_right) max_right = seg_r;
        if (la > max_asc) max_asc = la;
        if (ld > max_desc) max_desc = ld;
        if (-img_b.origin.y > max_desc) max_desc = -img_b.origin.y;
        if (img_b.origin.y + img_b.size.height > max_asc) max_asc = img_b.origin.y + img_b.size.height;

        seg_lines[s] = ctl;
        seg_advs[s] = adv_w;
        cum_pen_x += adv_w;
        prev_end = cur_end;
    }

    int32_t w = 0;
    int32_t h = 0;
    CGFloat pen0_x = 0.0;
    CGFloat base0_y = 0.0;

    if (zoom_active) {
        double zw = ceil(zoom_w_em * (double)font_px);
        double zh = ceil(zoom_h_em * (double)font_px);
        if (zw < 32.0) zw = 32.0;
        if (zw > 1024.0) zw = 1024.0;
        if (zh < 32.0) zh = 32.0;
        if (zh > 1024.0) zh = 1024.0;
        w = (int32_t)zw;
        h = (int32_t)zh;
        pen0_x = (CGFloat)w * 0.5 - (CGFloat)(zoom_cx_em * (double)font_px);
        base0_y = (CGFloat)h * 0.5 - (CGFloat)(zoom_cy_em * (double)font_px);
    } else {
        int32_t pad = font_px / 4;
        if (pad < 16) pad = 16;
        CGFloat left_oh = min_left < 0.0 ? ceil(-min_left) : 0.0;
        CGFloat span_w = left_oh + max_right;
        if (span_w < (CGFloat)font_px) span_w = (CGFloat)font_px;
        w = (int32_t)ceil(span_w) + pad * 2;
        h = (int32_t)(ceil(max_asc) + ceil(max_desc)) + pad * 2;
        if (w < font_px + pad * 2) w = font_px + pad * 2;
        if (h < font_px + pad * 2) h = font_px + pad * 2;
        if (w > 4096) w = 4096;
        if (h > 4096) h = 4096;
        pen0_x = (CGFloat)pad + left_oh;
        base0_y = (CGFloat)h - (CGFloat)pad - ceil(max_asc);
    }

    size_t total_bytes = (size_t)w * (size_t)h * 4u;
    uint8_t *out_rgba = ensure_tls_rgba(total_bytes);
    if (!out_rgba) {
        for (size_t s = 0; s < seg_count; s++) {
            if (seg_lines[s]) CFRelease(seg_lines[s]);
        }
        free(seg_lines);
        free(seg_advs);
        CFRelease(attrs);
        CFRelease(liga_num);
        CGColorSpaceRelease(cs);
        CFRelease(font);
        return -4;
    }

    CGContextRef ctx = CGBitmapContextCreate(
        out_rgba,
        (size_t)w,
        (size_t)h,
        8,
        (size_t)w * 4,
        cs,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big
    );
    if (!ctx) {
        for (size_t s = 0; s < seg_count; s++) {
            if (seg_lines[s]) CFRelease(seg_lines[s]);
        }
        free(seg_lines);
        free(seg_advs);
        CFRelease(attrs);
        CFRelease(liga_num);
        CGColorSpaceRelease(cs);
        CFRelease(font);
        return -4;
    }

    CGFloat bg_r = ((bg_rgb >> 16) & 0xFF) / 255.0;
    CGFloat bg_g = ((bg_rgb >> 8) & 0xFF) / 255.0;
    CGFloat bg_b = (bg_rgb & 0xFF) / 255.0;
    CGFloat fg_r = ((fg_rgb >> 16) & 0xFF) / 255.0;
    CGFloat fg_g = ((fg_rgb >> 8) & 0xFF) / 255.0;
    CGFloat fg_b = (fg_rgb & 0xFF) / 255.0;

    CGContextSetRGBFillColor(ctx, bg_r, bg_g, bg_b, 1.0);
    CGContextFillRect(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h));

    double cur_pen = (double)pen0_x;
    for (size_t s = 0; s < seg_count; s++) {
        CGContextSetRGBFillColor(ctx, fg_r, fg_g, fg_b, 1.0);
        CGContextSetTextPosition(ctx, (CGFloat)cur_pen, base0_y);
        CTLineDraw(seg_lines[s], ctx);
        cur_pen += seg_advs[s];
        CFRelease(seg_lines[s]);
    }

    for (size_t p = 3; p < total_bytes; p += 4) {
        out_rgba[p] = 255;
    }

    CGContextRelease(ctx);
    free(seg_lines);
    free(seg_advs);
    CFRelease(attrs);
    CFRelease(liga_num);
    CGColorSpaceRelease(cs);
    CFRelease(font);

    *out_w = w;
    *out_h = h;
    g_tls_rgba_used = total_bytes;
    return (int32_t)total_bytes;

#elif defined(BGLYPH_LINUX_HAS_FT_HB)
    if (!font_ptr || font_len == 0 || font_px <= 0 || !out_w || !out_h) {
        return -1;
    }
    if (seg_count == 0 || !seg_ends_ptr) {
        return -2;
    }
    if (seg_count > 1024) seg_count = 1024;

    FT_Library ft_lib = NULL;
    if (FT_Init_FreeType(&ft_lib) != 0) return -4;
    FT_Face ft_face = NULL;
    if (FT_New_Memory_Face(ft_lib, (const FT_Byte *)font_ptr, (FT_Long)font_len, 0, &ft_face) != 0) {
        FT_Done_FreeType(ft_lib);
        return -1;
    }
    if (FT_Set_Pixel_Sizes(ft_face, 0, (FT_UInt)font_px) != 0) {
        FT_Done_Face(ft_face);
        FT_Done_FreeType(ft_lib);
        return -1;
    }
    hb_font_t *hb_font = hb_ft_font_create_referenced(ft_face);
    if (!hb_font) {
        FT_Done_Face(ft_face);
        FT_Done_FreeType(ft_lib);
        return -4;
    }

    /* Parse optional COLR v0 + CPAL v0 */
    const uint8_t *colr_tbl = NULL, *cpal_tbl = NULL;
    size_t colr_len = 0, cpal_len = 0;
    if (font_len >= 12) {
        uint16_t nt = (uint16_t)((font_ptr[4] << 8) | font_ptr[5]);
        if (12u + (size_t)nt * 16u <= font_len) {
            for (uint16_t ti = 0; ti < nt; ti++) {
                size_t rec = 12u + (size_t)ti * 16u;
                uint32_t toff = ((uint32_t)font_ptr[rec + 8] << 24) | ((uint32_t)font_ptr[rec + 9] << 16)
                              | ((uint32_t)font_ptr[rec + 10] << 8) | (uint32_t)font_ptr[rec + 11];
                uint32_t tlen = ((uint32_t)font_ptr[rec + 12] << 24) | ((uint32_t)font_ptr[rec + 13] << 16)
                              | ((uint32_t)font_ptr[rec + 14] << 8) | (uint32_t)font_ptr[rec + 15];
                if ((size_t)toff + (size_t)tlen <= font_len) {
                    if (memcmp(font_ptr + rec, "COLR", 4) == 0) { colr_tbl = font_ptr + toff; colr_len = tlen; }
                    else if (memcmp(font_ptr + rec, "CPAL", 4) == 0) { cpal_tbl = font_ptr + toff; cpal_len = tlen; }
                }
            }
        }
    }
    int has_colr_v0 = 0;
    uint16_t colr_num_base = 0, colr_num_layers = 0, cpal_num_crecs = 0, cpal_p0_idx = 0;
    uint32_t colr_base_off = 0, colr_layer_off = 0, cpal_crec_off = 0;
    if (colr_tbl && cpal_tbl && colr_len >= 14 && cpal_len >= 14) {
        uint16_t cv = (uint16_t)((colr_tbl[0] << 8) | colr_tbl[1]);
        uint16_t pv = (uint16_t)((cpal_tbl[0] << 8) | cpal_tbl[1]);
        uint16_t npal = (uint16_t)((cpal_tbl[4] << 8) | cpal_tbl[5]);
        if (cv == 0 && pv == 0 && npal >= 1) {
            colr_num_base = (uint16_t)((colr_tbl[2] << 8) | colr_tbl[3]);
            colr_base_off = ((uint32_t)colr_tbl[4] << 24) | ((uint32_t)colr_tbl[5] << 16)
                          | ((uint32_t)colr_tbl[6] << 8) | (uint32_t)colr_tbl[7];
            colr_layer_off = ((uint32_t)colr_tbl[8] << 24) | ((uint32_t)colr_tbl[9] << 16)
                           | ((uint32_t)colr_tbl[10] << 8) | (uint32_t)colr_tbl[11];
            colr_num_layers = (uint16_t)((colr_tbl[12] << 8) | colr_tbl[13]);
            cpal_num_crecs = (uint16_t)((cpal_tbl[6] << 8) | cpal_tbl[7]);
            cpal_crec_off = ((uint32_t)cpal_tbl[8] << 24) | ((uint32_t)cpal_tbl[9] << 16)
                          | ((uint32_t)cpal_tbl[10] << 8) | (uint32_t)cpal_tbl[11];
            cpal_p0_idx = (uint16_t)((cpal_tbl[12] << 8) | cpal_tbl[13]);
            if ((size_t)colr_base_off + (size_t)colr_num_base * 6u <= colr_len
                && (size_t)colr_layer_off + (size_t)colr_num_layers * 4u <= colr_len
                && (size_t)cpal_crec_off + (size_t)cpal_num_crecs * 4u <= cpal_len) {
                has_colr_v0 = 1;
            }
        }
    }

    hb_buffer_t **bufs = (hb_buffer_t **)calloc(seg_count, sizeof(hb_buffer_t *));
    if (!bufs) {
        hb_font_destroy(hb_font);
        FT_Done_Face(ft_face);
        FT_Done_FreeType(ft_lib);
        return -4;
    }

    hb_feature_t feat;
    feat.tag = HB_TAG('l', 'i', 'g', 'a');
    feat.value = liga_enabled ? 1u : 0u;
    feat.start = HB_FEATURE_GLOBAL_START;
    feat.end = HB_FEATURE_GLOBAL_END;

    int32_t asc_px = (int32_t)((ft_face->size->metrics.ascender + 63) >> 6);
    int32_t desc_px = (int32_t)((-ft_face->size->metrics.descender + 63) >> 6);
    if (asc_px < (int32_t)(font_px * 4 / 5)) asc_px = (int32_t)(font_px * 4 / 5);
    if (desc_px < (int32_t)(font_px / 5)) desc_px = (int32_t)(font_px / 5);

    size_t prev_end = 0;
    int64_t pen_26_6 = 0;
    int32_t min_left = 0;
    int32_t max_right = 0;

    for (size_t s = 0; s < seg_count; s++) {
        size_t cur_end = (size_t)seg_ends_ptr[s];
        if (cur_end < prev_end || cur_end > text_len) {
            for (size_t k = 0; k < s; k++) hb_buffer_destroy(bufs[k]);
            free(bufs);
            hb_font_destroy(hb_font);
            FT_Done_Face(ft_face);
            FT_Done_FreeType(ft_lib);
            return -2;
        }
        size_t slen = cur_end - prev_end;
        hb_buffer_t *b = hb_buffer_create();
        if (slen > 0 && text_ptr) {
            hb_buffer_add_utf8(b, (const char *)(text_ptr + prev_end), (int)slen, 0, (int)slen);
        }
        hb_buffer_guess_segment_properties(b);
        hb_shape(hb_font, b, &feat, 1);

        if (!zoom_active) {
            unsigned int gc = 0;
            hb_glyph_info_t *infos = hb_buffer_get_glyph_infos(b, &gc);
            hb_glyph_position_t *pos = hb_buffer_get_glyph_positions(b, &gc);
            for (unsigned int g = 0; g < gc; g++) {
                int32_t px = (int32_t)((pen_26_6 + pos[g].x_offset + 32) >> 6);
                if (FT_Load_Glyph(ft_face, infos[g].codepoint, BGLYPH_FT_LOAD_FLAGS) == 0 && ft_face->glyph->metrics.width > 0) {
                    int32_t left = px + (int32_t)(ft_face->glyph->metrics.horiBearingX >> 6);
                    int32_t right = px + (int32_t)((ft_face->glyph->metrics.horiBearingX + ft_face->glyph->metrics.width + 63) >> 6);
                    if (left < min_left) min_left = left;
                    if (right > max_right) max_right = right;
                    int32_t top = (int32_t)((ft_face->glyph->metrics.horiBearingY + 63) >> 6);
                    int32_t bot = (int32_t)((ft_face->glyph->metrics.height - ft_face->glyph->metrics.horiBearingY + 63) >> 6);
                    if (top > asc_px) asc_px = top;
                    if (bot > desc_px) desc_px = bot;
                }
                pen_26_6 += pos[g].x_advance;
            }
        } else {
            unsigned int gc = 0;
            hb_glyph_position_t *pos = hb_buffer_get_glyph_positions(b, &gc);
            for (unsigned int g = 0; g < gc; g++) pen_26_6 += pos[g].x_advance;
        }
        bufs[s] = b;
        prev_end = cur_end;
    }

    int32_t end_px = (int32_t)((pen_26_6 + 32) >> 6);
    if (end_px > max_right) max_right = end_px;

    int32_t w = 0, h = 0;
    int64_t pen0_26_6 = 0;
    int32_t baseline_y = 0;

    if (zoom_active) {
        double zw = ceil(zoom_w_em * (double)font_px);
        double zh = ceil(zoom_h_em * (double)font_px);
        if (zw < 32.0) zw = 32.0;
        if (zw > 1024.0) zw = 1024.0;
        if (zh < 32.0) zh = 32.0;
        if (zh > 1024.0) zh = 1024.0;
        w = (int32_t)zw;
        h = (int32_t)zh;
        pen0_26_6 = llround(((double)w * 0.5 - zoom_cx_em * (double)font_px) * 64.0);
        baseline_y = (int32_t)llround((double)h * 0.5 + zoom_cy_em * (double)font_px);
    } else {
        int32_t pad = font_px / 4;
        if (pad < 16) pad = 16;
        int32_t loh = min_left < 0 ? -min_left : 0;
        int32_t span_w = loh + max_right;
        if (span_w < font_px) span_w = font_px;
        w = span_w + pad * 2;
        h = asc_px + desc_px + pad * 2;
        if (w > 4096) w = 4096;
        if (h > 4096) h = 4096;
        pen0_26_6 = (int64_t)(pad + loh) * 64;
        baseline_y = pad + asc_px;
    }

    size_t total_bytes = (size_t)w * (size_t)h * 4u;
    uint8_t *out_rgba = ensure_tls_rgba(total_bytes);
    if (!out_rgba) {
        for (size_t s = 0; s < seg_count; s++) hb_buffer_destroy(bufs[s]);
        free(bufs);
        hb_font_destroy(hb_font);
        FT_Done_Face(ft_face);
        FT_Done_FreeType(ft_lib);
        return -4;
    }

    uint8_t bg_r = (uint8_t)((bg_rgb >> 16) & 0xFF);
    uint8_t bg_g = (uint8_t)((bg_rgb >> 8) & 0xFF);
    uint8_t bg_b = (uint8_t)(bg_rgb & 0xFF);
    uint8_t fg_r = (uint8_t)((fg_rgb >> 16) & 0xFF);
    uint8_t fg_g = (uint8_t)((fg_rgb >> 8) & 0xFF);
    uint8_t fg_b = (uint8_t)(fg_rgb & 0xFF);

    for (size_t px = 0; px < (size_t)w * (size_t)h; px++) {
        out_rgba[px * 4 + 0] = bg_r;
        out_rgba[px * 4 + 1] = bg_g;
        out_rgba[px * 4 + 2] = bg_b;
        out_rgba[px * 4 + 3] = 255;
    }

    int64_t cur_26_6 = pen0_26_6;
    for (size_t s = 0; s < seg_count; s++) {
        unsigned int gc = 0;
        hb_glyph_info_t *infos = hb_buffer_get_glyph_infos(bufs[s], &gc);
        hb_glyph_position_t *pos = hb_buffer_get_glyph_positions(bufs[s], &gc);

        for (unsigned int g = 0; g < gc; g++) {
            int32_t draw_x = (int32_t)((cur_26_6 + pos[g].x_offset + 32) >> 6);
            int32_t yo = (int32_t)((pos[g].y_offset + 32) >> 6);
            uint16_t cur_gid = (uint16_t)infos[g].codepoint;

            int matched_colr = 0;
            if (has_colr_v0) {
                uint16_t lo = 0, hi = colr_num_base;
                while (lo < hi) {
                    uint16_t mid = (uint16_t)(lo + (hi - lo) / 2u);
                    size_t brec = (size_t)colr_base_off + (size_t)mid * 6u;
                    uint16_t bgid = (uint16_t)((colr_tbl[brec] << 8) | colr_tbl[brec + 1]);
                    if (bgid == cur_gid) {
                        uint16_t first_l = (uint16_t)((colr_tbl[brec + 2] << 8) | colr_tbl[brec + 3]);
                        uint16_t num_l = (uint16_t)((colr_tbl[brec + 4] << 8) | colr_tbl[brec + 5]);
                        matched_colr = 1;
                        for (uint16_t li = 0; li < num_l && (uint32_t)first_l + li < colr_num_layers; li++) {
                            size_t lrec = (size_t)colr_layer_off + (size_t)(first_l + li) * 4u;
                            uint16_t lgid = (uint16_t)((colr_tbl[lrec] << 8) | colr_tbl[lrec + 1]);
                            uint16_t pidx = (uint16_t)((colr_tbl[lrec + 2] << 8) | colr_tbl[lrec + 3]);
                            uint8_t lr = fg_r, lg = fg_g, lb = fg_b, la = 255;
                            if (pidx != 0xFFFFu && (uint32_t)cpal_p0_idx + pidx < cpal_num_crecs) {
                                size_t crec = (size_t)cpal_crec_off + (size_t)(cpal_p0_idx + pidx) * 4u;
                                lb = cpal_tbl[crec + 0];
                                lg = cpal_tbl[crec + 1];
                                lr = cpal_tbl[crec + 2];
                                la = cpal_tbl[crec + 3];
                            }
                            if (la > 0 && FT_Load_Glyph(ft_face, lgid, BGLYPH_FT_LOAD_FLAGS | FT_LOAD_RENDER) == 0) {
                                FT_Bitmap *bm = &ft_face->glyph->bitmap;
                                int32_t gx0 = draw_x + ft_face->glyph->bitmap_left;
                                int32_t gy0 = baseline_y - yo - ft_face->glyph->bitmap_top;
                                for (unsigned int row = 0; row < bm->rows; row++) {
                                    int32_t dy = gy0 + (int32_t)row;
                                    if (dy < 0 || dy >= h) continue;
                                    const uint8_t *src_row = bm->buffer + (int)row * bm->pitch;
                                    for (unsigned int col = 0; col < bm->width; col++) {
                                        int32_t dx = gx0 + (int32_t)col;
                                        if (dx < 0 || dx >= w) continue;
                                        uint32_t cov = 0;
                                        if (bm->pixel_mode == FT_PIXEL_MODE_GRAY) cov = src_row[col];
                                        else if (bm->pixel_mode == FT_PIXEL_MODE_MONO) cov = (src_row[col >> 3] & (0x80u >> (col & 7u))) ? 255u : 0u;
                                        uint32_t alpha = (cov * (uint32_t)la + 127u) / 255u;
                                        if (alpha > 0) {
                                            size_t dst_ix = ((size_t)dy * (size_t)w + (size_t)dx) * 4u;
                                            uint32_t inv = 255u - alpha;
                                            out_rgba[dst_ix + 0] = (uint8_t)((out_rgba[dst_ix + 0] * inv + lr * alpha + 127u) / 255u);
                                            out_rgba[dst_ix + 1] = (uint8_t)((out_rgba[dst_ix + 1] * inv + lg * alpha + 127u) / 255u);
                                            out_rgba[dst_ix + 2] = (uint8_t)((out_rgba[dst_ix + 2] * inv + lb * alpha + 127u) / 255u);
                                            out_rgba[dst_ix + 3] = 255;
                                        }
                                    }
                                }
                            }
                        }
                        break;
                    } else if (bgid < cur_gid) {
                        lo = (uint16_t)(mid + 1u);
                    } else {
                        hi = mid;
                    }
                }
            }

            if (!matched_colr && FT_Load_Glyph(ft_face, cur_gid, BGLYPH_FT_LOAD_FLAGS | FT_LOAD_RENDER) == 0) {
                FT_Bitmap *bm = &ft_face->glyph->bitmap;
                int32_t gx0 = draw_x + ft_face->glyph->bitmap_left;
                int32_t gy0 = baseline_y - yo - ft_face->glyph->bitmap_top;
                for (unsigned int row = 0; row < bm->rows; row++) {
                    int32_t dy = gy0 + (int32_t)row;
                    if (dy < 0 || dy >= h) continue;
                    const uint8_t *src_row = bm->buffer + (int)row * bm->pitch;
                    for (unsigned int col = 0; col < bm->width; col++) {
                        int32_t dx = gx0 + (int32_t)col;
                        if (dx < 0 || dx >= w) continue;
                        uint32_t alpha = 0;
                        if (bm->pixel_mode == FT_PIXEL_MODE_GRAY) alpha = src_row[col];
                        else if (bm->pixel_mode == FT_PIXEL_MODE_MONO) alpha = (src_row[col >> 3] & (0x80u >> (col & 7u))) ? 255u : 0u;
                        if (alpha > 0) {
                            size_t dst_ix = ((size_t)dy * (size_t)w + (size_t)dx) * 4u;
                            uint32_t inv = 255u - alpha;
                            out_rgba[dst_ix + 0] = (uint8_t)((out_rgba[dst_ix + 0] * inv + fg_r * alpha + 127u) / 255u);
                            out_rgba[dst_ix + 1] = (uint8_t)((out_rgba[dst_ix + 1] * inv + fg_g * alpha + 127u) / 255u);
                            out_rgba[dst_ix + 2] = (uint8_t)((out_rgba[dst_ix + 2] * inv + fg_b * alpha + 127u) / 255u);
                            out_rgba[dst_ix + 3] = 255;
                        }
                    }
                }
            }
            cur_26_6 += pos[g].x_advance;
        }
        hb_buffer_destroy(bufs[s]);
    }

    free(bufs);
    hb_font_destroy(hb_font);
    FT_Done_Face(ft_face);
    FT_Done_FreeType(ft_lib);

    *out_w = w;
    *out_h = h;
    g_tls_rgba_used = total_bytes;
    return (int32_t)total_bytes;
#else
    (void)font_ptr;
    (void)font_len;
    (void)text_ptr;
    (void)text_len;
    (void)seg_ends_ptr;
    (void)seg_count;
    (void)font_px;
    (void)liga_enabled;
    (void)bg_rgb;
    (void)fg_rgb;
    (void)zoom_active;
    (void)zoom_cx_em;
    (void)zoom_cy_em;
    (void)zoom_w_em;
    (void)zoom_h_em;
    (void)out_w;
    (void)out_h;
    return -5;
#endif
}

int32_t bglyph_render_read_rgba(uint8_t *out_rgba, size_t out_cap) {
    if (!out_rgba || g_tls_rgba_used == 0 || !g_tls_rgba_buf) {
        return -1;
    }
    if (out_cap < g_tls_rgba_used) {
        return -3;
    }
    memcpy(out_rgba, g_tls_rgba_buf, g_tls_rgba_used);
    return (int32_t)g_tls_rgba_used;
}

int32_t bglyph_qr_decode_rgba(
    const uint8_t *rgba_ptr,
    size_t rgba_len,
    int32_t w,
    int32_t h,
    uint8_t *out_payload,
    size_t out_cap
) {
    if (!rgba_ptr || w <= 0 || h <= 0 || (size_t)w * (size_t)h * 4 > rgba_len) {
        return -1;
    }
    struct quirc *qr = quirc_new();
    if (!qr) {
        return -4;
    }
    if (quirc_resize(qr, w, h) < 0) {
        quirc_destroy(qr);
        return -4;
    }
    int qw = 0, qh = 0;
    uint8_t *qbuf = quirc_begin(qr, &qw, &qh);
    size_t npix = (size_t)w * (size_t)h;
    for (size_t i = 0; i < npix; i++) {
        uint32_t r = rgba_ptr[i * 4];
        uint32_t g = rgba_ptr[i * 4 + 1];
        uint32_t b = rgba_ptr[i * 4 + 2];
        qbuf[i] = (uint8_t)((r * 77u + g * 150u + b * 29u) >> 8);
    }
    quirc_end(qr);

    int count = quirc_count(qr);
    if (count <= 0) {
        quirc_destroy(qr);
        return 0;
    }

    for (int idx = 0; idx < count; idx++) {
        struct quirc_code code;
        struct quirc_data data;
        quirc_extract(qr, idx, &code);
        quirc_decode_error_t err = quirc_decode(&code, &data);
        if (err == QUIRC_SUCCESS) {
            int plen = data.payload_len;
            if (plen < 0) plen = 0;
            if ((size_t)plen > out_cap) {
                quirc_destroy(qr);
                return -3;
            }
            if (plen > 0 && out_payload) {
                memcpy(out_payload, data.payload, (size_t)plen);
            }
            quirc_destroy(qr);
            return (int32_t)plen;
        }
    }

    quirc_destroy(qr);
    return -2;
}

int32_t bglyph_path_is_symlink_or_reparse(const uint8_t *path_ptr, size_t path_len) {
    if (!path_ptr || path_len == 0) {
        return 0;
    }
    for (size_t i = 0; i < path_len; i++) {
        if (path_ptr[i] == 0) {
            return -1;
        }
    }
#ifdef _WIN32
    int wlen = MultiByteToWideChar(CP_UTF8, 0, (const char *)path_ptr, (int)path_len, NULL, 0);
    if (wlen <= 0) {
        return -1;
    }
    wchar_t *wpath = (wchar_t *)malloc(((size_t)wlen + 1u) * sizeof(wchar_t));
    if (!wpath) {
        return -1;
    }
    MultiByteToWideChar(CP_UTF8, 0, (const char *)path_ptr, (int)path_len, wpath, wlen);
    wpath[wlen] = L'\0';
    DWORD attrs = GetFileAttributesW(wpath);
    free(wpath);
    if (attrs == INVALID_FILE_ATTRIBUTES) {
        return 0;
    }
    return (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 ? 1 : 0;
#else
    char *cpath = (char *)malloc(path_len + 1u);
    if (!cpath) {
        return -1;
    }
    memcpy(cpath, path_ptr, path_len);
    cpath[path_len] = '\0';
    struct stat st;
    int rc = lstat(cpath, &st);
    free(cpath);
    if (rc != 0) {
        return 0;
    }
    return S_ISLNK(st.st_mode) ? 1 : 0;
#endif
}

#ifndef __APPLE__

#ifdef _WIN32
static wchar_t *bglyph_win_utf8_to_wide(const uint8_t *ptr, size_t len) {
    if (!ptr || len == 0) {
        return NULL;
    }
    int wlen = MultiByteToWideChar(CP_UTF8, 0, (const char *)ptr, (int)len, NULL, 0);
    if (wlen <= 0) {
        return NULL;
    }
    wchar_t *out = (wchar_t *)malloc(((size_t)wlen + 1u) * sizeof(wchar_t));
    if (!out) {
        return NULL;
    }
    MultiByteToWideChar(CP_UTF8, 0, (const char *)ptr, (int)len, out, wlen);
    out[wlen] = L'\0';
    return out;
}

static wchar_t *bglyph_win_build_filter_spec(const uint8_t *exts_ptr, size_t exts_len, wchar_t **out_first_ext) {
    if (out_first_ext) {
        *out_first_ext = NULL;
    }
    if (!exts_ptr || exts_len == 0) {
        return NULL;
    }
    /* Convert "json" or "png,jpg,jpeg" into "*.json" or "*.png;*.jpg;*.jpeg" */
    size_t max_chars = exts_len * 4u + 16u;
    char *spec_utf8 = (char *)malloc(max_chars);
    if (!spec_utf8) {
        return NULL;
    }
    size_t pos = 0;
    size_t seg_start = 0;
    int seg_count = 0;
    for (size_t i = 0; i <= exts_len; i++) {
        if (i == exts_len || exts_ptr[i] == ',') {
            size_t s = seg_start;
            size_t e = i;
            while (s < e && (exts_ptr[s] == ' ' || exts_ptr[s] == '.')) s++;
            while (e > s && exts_ptr[e - 1] == ' ') e--;
            if (e > s) {
                if (seg_count == 0 && out_first_ext) {
                    *out_first_ext = bglyph_win_utf8_to_wide(exts_ptr + s, e - s);
                }
                if (seg_count > 0) {
                    spec_utf8[pos++] = ';';
                }
                spec_utf8[pos++] = '*';
                spec_utf8[pos++] = '.';
                memcpy(spec_utf8 + pos, exts_ptr + s, e - s);
                pos += (e - s);
                seg_count++;
            }
            seg_start = i + 1u;
        }
    }
    if (seg_count == 0) {
        free(spec_utf8);
        return NULL;
    }
    wchar_t *wspec = bglyph_win_utf8_to_wide((const uint8_t *)spec_utf8, pos);
    free(spec_utf8);
    return wspec;
}

static void bglyph_win_set_dialog_folder(IFileDialog *dlg, const wchar_t *wdir) {
    if (!dlg || !wdir || wdir[0] == L'\0') {
        return;
    }
    wchar_t full_buf[4096];
    DWORD flen = GetFullPathNameW(wdir, 4096, full_buf, NULL);
    const wchar_t *target = (flen > 0 && flen < 4096) ? full_buf : wdir;
    IShellItem *folder = NULL;
    if (SUCCEEDED(SHCreateItemFromParsingName(target, NULL, &IID_IShellItem, (void **)&folder)) && folder != NULL) {
        (void)IFileDialog_SetFolder(dlg, folder);
        IShellItem_Release(folder);
    }
}

static int32_t bglyph_win_copy_shell_item_utf8(IShellItem *item, uint8_t *out_buf, size_t out_cap) {
    if (!item || !out_buf || out_cap == 0) {
        return -1;
    }
    PWSTR wpath = NULL;
    HRESULT hr = IShellItem_GetDisplayName(item, SIGDN_FILESYSPATH, &wpath);
    if (FAILED(hr) || !wpath) {
        if (wpath) CoTaskMemFree(wpath);
        return 0;
    }
    int ulen = WideCharToMultiByte(CP_UTF8, 0, wpath, -1, NULL, 0, NULL, NULL);
    if (ulen <= 1) {
        CoTaskMemFree(wpath);
        return 0;
    }
    size_t n = (size_t)(ulen - 1);
    if (n > out_cap) {
        CoTaskMemFree(wpath);
        return -3;
    }
    char *tmp = (char *)malloc((size_t)ulen);
    if (!tmp) {
        CoTaskMemFree(wpath);
        return -4;
    }
    WideCharToMultiByte(CP_UTF8, 0, wpath, -1, tmp, ulen, NULL, NULL);
    memcpy(out_buf, tmp, n);
    free(tmp);
    CoTaskMemFree(wpath);
    return (int32_t)n;
}
#endif

#ifdef __linux__
static int bglyph_linux_append_sh_quoted(char *dst, size_t cap, size_t *io_len, const uint8_t *src, size_t src_len) {
    size_t p = *io_len;
    if (p + 2u >= cap) return 0;
    dst[p++] = '\'';
    for (size_t i = 0; i < src_len; i++) {
        uint8_t c = src[i];
        if (c == 0) break;
        if (c == '\'') {
            if (p + 4u >= cap) return 0;
            dst[p++] = '\'';
            dst[p++] = '\\';
            dst[p++] = '\'';
            dst[p++] = '\'';
        } else {
            if (p + 2u >= cap) return 0;
            dst[p++] = (char)c;
        }
    }
    dst[p++] = '\'';
    dst[p] = '\0';
    *io_len = p;
    return 1;
}

static int bglyph_linux_append_lit(char *dst, size_t cap, size_t *io_len, const char *lit) {
    size_t n = strlen(lit);
    if (*io_len + n + 1u >= cap) return 0;
    memcpy(dst + *io_len, lit, n + 1u);
    *io_len += n;
    return 1;
}

static int32_t bglyph_linux_run_zenity(const char *cmd, uint8_t *out_buf, size_t out_cap) {
    if (!getenv("DISPLAY") && !getenv("WAYLAND_DISPLAY")) {
        return 0;
    }
    FILE *fp = popen(cmd, "r");
    if (!fp) {
        return 0;
    }
    char line[4096];
    size_t total = 0;
    if (fgets(line, (int)sizeof(line), fp) != NULL) {
        total = strlen(line);
        while (total > 0 && (line[total - 1] == '\n' || line[total - 1] == '\r')) {
            total--;
        }
    }
    int status = pclose(fp);
    if (status != 0 || total == 0) {
        return 0;
    }
    if (total > out_cap) {
        return -3;
    }
    memcpy(out_buf, line, total);
    return (int32_t)total;
}
#endif

int32_t bglyph_dialog_open_path(
    const uint8_t *title_ptr,
    size_t title_len,
    const uint8_t *dir_ptr,
    size_t dir_len,
    const uint8_t *exts_ptr,
    size_t exts_len,
    int32_t choose_dirs,
    uint8_t *out_buf,
    size_t out_cap
) {
    if (!out_buf || out_cap == 0) {
        return -1;
    }
#ifdef _WIN32
    HRESULT co_hr = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    int need_uninit = SUCCEEDED(co_hr);
    if (!need_uninit && co_hr != RPC_E_CHANGED_MODE) {
        return 0;
    }

    wchar_t *wtitle = bglyph_win_utf8_to_wide(title_ptr, title_len);
    wchar_t *wdir = bglyph_win_utf8_to_wide(dir_ptr, dir_len);
    wchar_t *wspec = choose_dirs ? NULL : bglyph_win_build_filter_spec(exts_ptr, exts_len, NULL);

    IFileOpenDialog *dlg = NULL;
    int32_t result = 0;
    HRESULT hr = CoCreateInstance(&CLSID_FileOpenDialog, NULL, CLSCTX_INPROC_SERVER, &IID_IFileOpenDialog, (void **)&dlg);
    if (SUCCEEDED(hr) && dlg != NULL) {
        DWORD opts = 0;
        if (SUCCEEDED(IFileOpenDialog_GetOptions(dlg, &opts))) {
            opts |= FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR | FOS_PATHMUSTEXIST;
            opts |= choose_dirs ? FOS_PICKFOLDERS : FOS_FILEMUSTEXIST;
            (void)IFileOpenDialog_SetOptions(dlg, opts);
        }
        if (wtitle) {
            (void)IFileOpenDialog_SetTitle(dlg, wtitle);
        }
        bglyph_win_set_dialog_folder((IFileDialog *)dlg, wdir);
        if (wspec) {
            COMDLG_FILTERSPEC fs;
            fs.pszName = wspec;
            fs.pszSpec = wspec;
            (void)IFileOpenDialog_SetFileTypes(dlg, 1, &fs);
        }
        if (SUCCEEDED(IFileOpenDialog_Show(dlg, NULL))) {
            IShellItem *item = NULL;
            if (SUCCEEDED(IFileOpenDialog_GetResult(dlg, &item)) && item != NULL) {
                result = bglyph_win_copy_shell_item_utf8(item, out_buf, out_cap);
                IShellItem_Release(item);
            }
        }
        IFileOpenDialog_Release(dlg);
    }

    free(wspec);
    free(wdir);
    free(wtitle);
    if (need_uninit) {
        CoUninitialize();
    }
    return result;
#elif defined(__linux__)
    (void)exts_ptr;
    (void)exts_len;
    char cmd[8192];
    size_t len = 0;
    cmd[0] = '\0';
    if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &len, "zenity --file-selection")) return 0;
    if (choose_dirs) {
        if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &len, " --directory")) return 0;
    }
    if (title_ptr && title_len > 0) {
        if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &len, " --title=")) return 0;
        if (!bglyph_linux_append_sh_quoted(cmd, sizeof(cmd), &len, title_ptr, title_len)) return 0;
    }
    if (dir_ptr && dir_len > 0) {
        if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &len, " --filename=")) return 0;
        if (!bglyph_linux_append_sh_quoted(cmd, sizeof(cmd), &len, dir_ptr, dir_len)) return 0;
    }
    if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &len, " 2>/dev/null")) return 0;
    return bglyph_linux_run_zenity(cmd, out_buf, out_cap);
#else
    (void)title_ptr;
    (void)title_len;
    (void)dir_ptr;
    (void)dir_len;
    (void)exts_ptr;
    (void)exts_len;
    (void)choose_dirs;
    return 0;
#endif
}

int32_t bglyph_dialog_save_path(
    const uint8_t *title_ptr,
    size_t title_len,
    const uint8_t *dir_ptr,
    size_t dir_len,
    const uint8_t *default_name_ptr,
    size_t default_name_len,
    const uint8_t *exts_ptr,
    size_t exts_len,
    uint8_t *out_buf,
    size_t out_cap
) {
    if (!out_buf || out_cap == 0) {
        return -1;
    }
#ifdef _WIN32
    HRESULT co_hr = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    int need_uninit = SUCCEEDED(co_hr);
    if (!need_uninit && co_hr != RPC_E_CHANGED_MODE) {
        return 0;
    }

    wchar_t *wtitle = bglyph_win_utf8_to_wide(title_ptr, title_len);
    wchar_t *wdir = bglyph_win_utf8_to_wide(dir_ptr, dir_len);
    wchar_t *wname = bglyph_win_utf8_to_wide(default_name_ptr, default_name_len);
    wchar_t *wfirst_ext = NULL;
    wchar_t *wspec = bglyph_win_build_filter_spec(exts_ptr, exts_len, &wfirst_ext);

    IFileSaveDialog *dlg = NULL;
    int32_t result = 0;
    HRESULT hr = CoCreateInstance(&CLSID_FileSaveDialog, NULL, CLSCTX_INPROC_SERVER, &IID_IFileSaveDialog, (void **)&dlg);
    if (SUCCEEDED(hr) && dlg != NULL) {
        DWORD opts = 0;
        if (SUCCEEDED(IFileSaveDialog_GetOptions(dlg, &opts))) {
            opts |= FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR | FOS_PATHMUSTEXIST | FOS_OVERWRITEPROMPT;
            (void)IFileSaveDialog_SetOptions(dlg, opts);
        }
        if (wtitle) {
            (void)IFileSaveDialog_SetTitle(dlg, wtitle);
        }
        bglyph_win_set_dialog_folder((IFileDialog *)dlg, wdir);
        if (wname) {
            (void)IFileSaveDialog_SetFileName(dlg, wname);
        }
        if (wspec) {
            COMDLG_FILTERSPEC fs;
            fs.pszName = wspec;
            fs.pszSpec = wspec;
            (void)IFileSaveDialog_SetFileTypes(dlg, 1, &fs);
        }
        if (wfirst_ext) {
            (void)IFileSaveDialog_SetDefaultExtension(dlg, wfirst_ext);
        }
        if (SUCCEEDED(IFileSaveDialog_Show(dlg, NULL))) {
            IShellItem *item = NULL;
            if (SUCCEEDED(IFileSaveDialog_GetResult(dlg, &item)) && item != NULL) {
                result = bglyph_win_copy_shell_item_utf8(item, out_buf, out_cap);
                IShellItem_Release(item);
            }
        }
        IFileSaveDialog_Release(dlg);
    }

    free(wfirst_ext);
    free(wspec);
    free(wname);
    free(wdir);
    free(wtitle);
    if (need_uninit) {
        CoUninitialize();
    }
    return result;
#elif defined(__linux__)
    (void)dir_ptr;
    (void)dir_len;
    (void)exts_ptr;
    (void)exts_len;
    char cmd[8192];
    size_t len = 0;
    cmd[0] = '\0';
    if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &len, "zenity --file-selection --save --confirm-overwrite")) return 0;
    if (title_ptr && title_len > 0) {
        if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &len, " --title=")) return 0;
        if (!bglyph_linux_append_sh_quoted(cmd, sizeof(cmd), &len, title_ptr, title_len)) return 0;
    }
    if (default_name_ptr && default_name_len > 0) {
        if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &len, " --filename=")) return 0;
        if (!bglyph_linux_append_sh_quoted(cmd, sizeof(cmd), &len, default_name_ptr, default_name_len)) return 0;
    }
    if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &len, " 2>/dev/null")) return 0;
    return bglyph_linux_run_zenity(cmd, out_buf, out_cap);
#else
    (void)title_ptr;
    (void)title_len;
    (void)dir_ptr;
    (void)dir_len;
    (void)default_name_ptr;
    (void)default_name_len;
    (void)exts_ptr;
    (void)exts_len;
    return 0;
#endif
}

int32_t bglyph_open_web_page(const uint8_t *ptr, size_t len) {
    static const char scheme[] = "https://";
    if (!ptr || len <= sizeof(scheme) - 1u || memcmp(ptr, scheme, sizeof(scheme) - 1u) != 0) {
        return 0;
    }
#ifdef _WIN32
    wchar_t *wurl = bglyph_win_utf8_to_wide(ptr, len);
    if (!wurl) {
        return 0;
    }
    INT_PTR rc = (INT_PTR)ShellExecuteW(NULL, L"open", wurl, NULL, NULL, SW_SHOWNORMAL);
    free(wurl);
    return rc > 32 ? 1 : 0;
#elif defined(__linux__)
    /* xdg-open may stay until the browser is closed, so it runs in the background */
    char cmd[4096];
    size_t n = 0;
    cmd[0] = '\0';
    if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &n, "command -v xdg-open >/dev/null 2>&1 && { xdg-open ")) return 0;
    if (!bglyph_linux_append_sh_quoted(cmd, sizeof(cmd), &n, ptr, len)) return 0;
    if (!bglyph_linux_append_lit(cmd, sizeof(cmd), &n, " >/dev/null 2>&1 & }")) return 0;
    return system(cmd) == 0 ? 1 : 0;
#else
    return 0;
#endif
}

int32_t bglyph_copy_clipboard_utf8(const uint8_t *ptr, size_t len) {
    if (!ptr && len > 0) {
        return 0;
    }
#ifdef _WIN32
    int wlen = 0;
    if (len > 0) {
        wlen = MultiByteToWideChar(CP_UTF8, 0, (const char *)ptr, (int)len, NULL, 0);
        if (wlen <= 0) {
            return 0;
        }
    }
    HGLOBAL hMem = GlobalAlloc(GMEM_MOVEABLE, ((size_t)wlen + 1u) * sizeof(wchar_t));
    if (!hMem) {
        return 0;
    }
    wchar_t *dst = (wchar_t *)GlobalLock(hMem);
    if (!dst) {
        GlobalFree(hMem);
        return 0;
    }
    if (wlen > 0) {
        MultiByteToWideChar(CP_UTF8, 0, (const char *)ptr, (int)len, dst, wlen);
    }
    dst[wlen] = L'\0';
    GlobalUnlock(hMem);

    if (!OpenClipboard(NULL)) {
        GlobalFree(hMem);
        return 0;
    }
    EmptyClipboard();
    HANDLE hRes = SetClipboardData(CF_UNICODETEXT, hMem);
    CloseClipboard();
    if (!hRes) {
        GlobalFree(hMem);
        return 0;
    }
    return 1;
#elif defined(__linux__)
    const char *cmds[3];
    int ncmds = 0;
    if (getenv("WAYLAND_DISPLAY")) {
        cmds[ncmds++] = "wl-copy 2>/dev/null";
    }
    if (getenv("DISPLAY")) {
        cmds[ncmds++] = "xclip -selection clipboard 2>/dev/null";
        cmds[ncmds++] = "xsel --clipboard --input 2>/dev/null";
    }
    for (int i = 0; i < ncmds; i++) {
        FILE *fp = popen(cmds[i], "w");
        if (!fp) {
            continue;
        }
        size_t written = (len > 0) ? fwrite(ptr, 1, len, fp) : 0;
        int st = pclose(fp);
        if (st == 0 && written == len) {
            return 1;
        }
    }
    return 0;
#else
    (void)ptr;
    (void)len;
    return 0;
#endif
}

#ifdef _WIN32
typedef struct {
    HICON hBig;
    HICON hSmall;
    int count;
} BglyphWinIconCtx;

static HICON g_bglyph_win_hicon_big = NULL;
static HICON g_bglyph_win_hicon_small = NULL;

static BOOL CALLBACK bglyph_win_set_icon_enum_cb(HWND hwnd, LPARAM lParam) {
    BglyphWinIconCtx *ctx = (BglyphWinIconCtx *)lParam;
    if (IsWindowVisible(hwnd) && GetWindow(hwnd, GW_OWNER) == NULL) {
        if (ctx->hBig != NULL) {
            SendMessageW(hwnd, WM_SETICON, ICON_BIG, (LPARAM)ctx->hBig);
        }
        if (ctx->hSmall != NULL) {
            SendMessageW(hwnd, WM_SETICON, ICON_SMALL, (LPARAM)ctx->hSmall);
        }
        ctx->count += 1;
    }
    return TRUE;
}
#endif

int32_t bglyph_set_app_icon_png(
    const uint8_t *big_ptr,
    size_t big_len,
    const uint8_t *small_ptr,
    size_t small_len
) {
#ifdef _WIN32
    if (!big_ptr || big_len == 0) {
        return 0;
    }
    if (g_bglyph_win_hicon_big == NULL) {
        g_bglyph_win_hicon_big = CreateIconFromResourceEx(
            (PBYTE)big_ptr,
            (DWORD)big_len,
            TRUE,
            0x00030000,
            64,
            64,
            LR_DEFAULTCOLOR
        );
    }
    if (g_bglyph_win_hicon_small == NULL) {
        const uint8_t *sp = (small_ptr && small_len > 0) ? small_ptr : big_ptr;
        size_t sl = (small_ptr && small_len > 0) ? small_len : big_len;
        g_bglyph_win_hicon_small = CreateIconFromResourceEx(
            (PBYTE)sp,
            (DWORD)sl,
            TRUE,
            0x00030000,
            16,
            16,
            LR_DEFAULTCOLOR
        );
    }
    if (g_bglyph_win_hicon_big == NULL && g_bglyph_win_hicon_small == NULL) {
        return 0;
    }
    BglyphWinIconCtx ctx;
    ctx.hBig = g_bglyph_win_hicon_big;
    ctx.hSmall = g_bglyph_win_hicon_small;
    ctx.count = 0;
    EnumThreadWindows(GetCurrentThreadId(), bglyph_win_set_icon_enum_cb, (LPARAM)&ctx);
    return ctx.count > 0 ? 1 : 0;
#else
    (void)big_ptr;
    (void)big_len;
    (void)small_ptr;
    (void)small_len;
    return 1;
#endif
}

#endif /* !__APPLE__ */
