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

int32_t bglyph_has_coretext(void) {
#ifdef __APPLE__
    return 1;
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

    CFDataRef data = CFDataCreate(kCFAllocatorDefault, font_ptr, (CFIndex)font_len);
    if (!data) {
        return -1;
    }
    CTFontDescriptorRef desc = CTFontManagerCreateFontDescriptorFromData(data);
    CFRelease(data);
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
        CGGlyph *gbuf = (CGGlyph *)malloc(sizeof(CGGlyph) * (size_t)gcount);
        CGSize *abuf = (CGSize *)malloc(sizeof(CGSize) * (size_t)gcount);
        if (!gbuf || !abuf) {
            free(gbuf);
            free(abuf);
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
        free(gbuf);
        free(abuf);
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

int32_t bglyph_ct_render_rgba(
    const uint8_t *font_ptr,
    size_t font_len,
    const uint8_t *text_ptr,
    size_t text_len,
    int32_t font_px,
    int32_t liga_enabled,
    uint32_t bg_rgb,
    uint32_t fg_rgb,
    uint8_t *out_rgba,
    size_t out_rgba_cap,
    int32_t *out_w,
    int32_t *out_h
) {
#ifdef __APPLE__
    if (!font_ptr || font_len == 0 || font_px <= 0 || !out_rgba || !out_w || !out_h) {
        return -1;
    }

    CFDataRef data = CFDataCreate(kCFAllocatorDefault, font_ptr, (CFIndex)font_len);
    if (!data) {
        return -1;
    }
    CTFontDescriptorRef desc = CTFontManagerCreateFontDescriptorFromData(data);
    CFRelease(data);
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
    CGFloat line_step = ceil(ascent + descent + leading + (CGFloat)font_px * 0.15);
    if (line_step < (CGFloat)font_px * 1.15) {
        line_step = ceil((CGFloat)font_px * 1.15);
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

    /* Split UTF-8 input into lines on '\n' */
    size_t max_lines = 1;
    for (size_t i = 0; i < text_len; i++) {
        if (text_ptr[i] == '\n') {
            max_lines++;
        }
    }
    if (max_lines > 256) {
        max_lines = 256;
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

    size_t max_pixels = out_rgba_cap / 4;
    if ((size_t)w * (size_t)h > max_pixels) {
        /* Clamp width or height proportionally to fit buffer capacity */
        if ((size_t)w > 4096) w = 4096;
        if ((size_t)w * (size_t)h > max_pixels && w > 0) {
            h = (int32_t)(max_pixels / (size_t)w);
        }
        if (w <= 0 || h <= 0 || (size_t)w * (size_t)h > max_pixels) {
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
            return -3;
        }
    }

    size_t total_bytes = (size_t)w * (size_t)h * 4;
    memset(out_rgba, 0, total_bytes);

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

    /* Force opaque alpha=255 since background fill was opaque */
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
    (void)out_rgba;
    (void)out_rgba_cap;
    (void)out_w;
    (void)out_h;
    return -5;
#endif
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
