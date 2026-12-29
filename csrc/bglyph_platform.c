#include <stdint.h>
#include <stddef.h>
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
#endif
#endif

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#define BGLYPH_TLS __declspec(thread)
#else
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
    CGFloat fg_comp[4] = {
        ((fg_rgb >> 16) & 0xFF) / 255.0,
        ((fg_rgb >> 8) & 0xFF) / 255.0,
        (fg_rgb & 0xFF) / 255.0,
        1.0
    };
    CGColorRef fg_color = CGColorCreate(cs, fg_comp);
    int liga_val = liga_enabled ? 1 : 0;
    CFNumberRef liga_num = CFNumberCreate(kCFAllocatorDefault, kCFNumberIntType, &liga_val);
    const void *keys[3] = { kCTFontAttributeName, kCTLigatureAttributeName, kCTForegroundColorAttributeName };
    const void *vals[3] = { font, liga_num, fg_color };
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
    if (!lines || !line_ascent || !line_descent) {
        free(lines);
        free(line_ascent);
        free(line_descent);
        CFRelease(attrs);
        CFRelease(liga_num);
        CGColorRelease(fg_color);
        CGColorSpaceRelease(cs);
        CFRelease(font);
        return -4;
    }

    size_t line_count = 0;
    size_t seg_start = 0;
    CGFloat max_width = (CGFloat)font_px;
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
                CFRelease(attrs);
                CFRelease(liga_num);
                CGColorRelease(fg_color);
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
            CGRect img_b = CTLineGetBoundsWithOptions(ct_line, 0);
            CGFloat right_extent = (CGFloat)adv_w;
            if (img_b.origin.x + img_b.size.width > right_extent) {
                right_extent = img_b.origin.x + img_b.size.width;
            }
            if (right_extent > max_width) {
                max_width = right_extent;
            }
            if (la < ascent) la = ascent;
            if (ld < descent) ld = descent;
            if (-img_b.origin.y > ld) {
                ld = -img_b.origin.y;
            }
            if (img_b.origin.y + img_b.size.height > la) {
                la = img_b.origin.y + img_b.size.height;
            }
            lines[line_count] = ct_line;
            line_ascent[line_count] = ceil(la);
            line_descent[line_count] = ceil(ld);
            line_count++;
            seg_start = i + 1;
        }
    }

    int32_t pad = font_px / 4;
    if (pad < 16) pad = 16;
    CGFloat total_h_f = (CGFloat)(pad * 2);
    for (size_t k = 0; k < line_count; k++) {
        total_h_f += line_ascent[k] + line_descent[k];
        if (k + 1 < line_count) {
            total_h_f += ceil((CGFloat)font_px * 0.2);
        }
    }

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
        CFRelease(attrs);
        CFRelease(liga_num);
        CGColorRelease(fg_color);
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
        CFRelease(attrs);
        CFRelease(liga_num);
        CGColorRelease(fg_color);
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
            CGContextSetTextPosition(ctx, (CGFloat)pad, cursor_y);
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
    CFRelease(attrs);
    CFRelease(liga_num);
    CGColorRelease(fg_color);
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

    size_t line_count = 0;
    size_t seg_start = 0;
    int32_t max_line_w = font_px;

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
            for (unsigned int g = 0; g < gc; g++) {
                int32_t adv = (int32_t)((pos[g].x_advance + 32) >> 6);
                int32_t xo = (int32_t)((pos[g].x_offset + 32) >> 6);
                if (FT_Load_Glyph(ft_face, infos[g].codepoint, FT_LOAD_DEFAULT) == 0) {
                    int32_t right = pen_x + xo + (int32_t)((ft_face->glyph->metrics.horiBearingX + ft_face->glyph->metrics.width + 63) >> 6);
                    if (right > max_line_w) max_line_w = right;
                    int32_t top = (int32_t)((ft_face->glyph->metrics.horiBearingY + 63) >> 6);
                    int32_t bot = (int32_t)((ft_face->glyph->metrics.height - ft_face->glyph->metrics.horiBearingY + 63) >> 6);
                    if (top > asc_px) asc_px = top;
                    if (bot > desc_px) desc_px = bot;
                }
                pen_x += adv;
            }
            if (pen_x > max_line_w) max_line_w = pen_x;
            bufs[line_count++] = b;
            seg_start = i + 1;
        }
    }

    int32_t w = max_line_w + pad * 2;
    int32_t h = pad * 2 + (int32_t)line_count * (asc_px + desc_px) + ((int32_t)line_count - 1) * line_gap;
    if (w < font_px + pad * 2) w = font_px + pad * 2;
    if (h < font_px + pad * 2) h = font_px + pad * 2;
    if (w > 4096) w = 4096;
    if (h > 4096) h = 4096;

    size_t total_bytes = (size_t)w * (size_t)h * 4u;
    uint8_t *out_rgba = ensure_tls_rgba(total_bytes);
    if (!out_rgba) {
        for (size_t k = 0; k < line_count; k++) hb_buffer_destroy(bufs[k]);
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

    int32_t cur_top = pad;
    for (size_t k = 0; k < line_count; k++) {
        int32_t baseline_y = cur_top + asc_px;
        int32_t pen_x = pad;
        unsigned int gc = 0;
        hb_glyph_info_t *infos = hb_buffer_get_glyph_infos(bufs[k], &gc);
        hb_glyph_position_t *pos = hb_buffer_get_glyph_positions(bufs[k], &gc);

        for (unsigned int g = 0; g < gc; g++) {
            int32_t xo = (int32_t)((pos[g].x_offset + 32) >> 6);
            int32_t yo = (int32_t)((pos[g].y_offset + 32) >> 6);
            if (FT_Load_Glyph(ft_face, infos[g].codepoint, FT_LOAD_RENDER) == 0) {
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
        cur_top += asc_px + desc_px + line_gap;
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
    (void)font_px;
    (void)liga_enabled;
    (void)bg_rgb;
    (void)fg_rgb;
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
