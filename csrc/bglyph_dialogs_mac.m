#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <stdint.h>
#include <stddef.h>
#include <string.h>

static NSString *bglyph_mac_utf8_str(const uint8_t *ptr, size_t len) {
    if (!ptr || len == 0) {
        return nil;
    }
    return [[NSString alloc] initWithBytes:ptr length:len encoding:NSUTF8StringEncoding];
}

static NSArray<UTType *> *bglyph_mac_parse_uttypes(const uint8_t *exts_ptr, size_t exts_len) {
    if (!exts_ptr || exts_len == 0) {
        return nil;
    }
    NSString *csv = bglyph_mac_utf8_str(exts_ptr, exts_len);
    if (!csv || csv.length == 0) {
        return nil;
    }
    NSMutableArray<UTType *> *out = [NSMutableArray array];
    for (NSString *part in [csv componentsSeparatedByString:@","]) {
        NSString *trimmed = [part stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (trimmed.length > 0) {
            UTType *ut = [UTType typeWithFilenameExtension:trimmed];
            if (ut != nil) {
                [out addObject:ut];
            }
        }
    }
    return out.count > 0 ? out : nil;
}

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
    @autoreleasepool {
        if (NSApp == nil) {
            return 0;
        }
        NSString *title = bglyph_mac_utf8_str(title_ptr, title_len);
        NSString *dir = bglyph_mac_utf8_str(dir_ptr, dir_len);
        NSArray<UTType *> *types = choose_dirs ? nil : bglyph_mac_parse_uttypes(exts_ptr, exts_len);

        __block NSString *pickedPath = nil;
        dispatch_block_t runBlock = ^{
            @autoreleasepool {
                if (NSApp == nil) {
                    return;
                }
                NSOpenPanel *panel = [NSOpenPanel openPanel];
                if (!panel) {
                    return;
                }
                panel.canChooseFiles = choose_dirs ? NO : YES;
                panel.canChooseDirectories = choose_dirs ? YES : NO;
                panel.allowsMultipleSelection = NO;
                panel.resolvesAliases = YES;
                if (title != nil) {
                    panel.title = title;
                }
                if (dir != nil && dir.length > 0) {
                    panel.directoryURL = [NSURL fileURLWithPath:dir isDirectory:YES];
                }
                if (types != nil && types.count > 0) {
                    panel.allowedContentTypes = types;
                }
                if ([panel runModal] == NSModalResponseOK && panel.URL != nil) {
                    pickedPath = panel.URL.path;
                }
            }
        };

        if ([NSThread isMainThread]) {
            runBlock();
        } else {
            dispatch_sync(dispatch_get_main_queue(), runBlock);
        }

        if (pickedPath == nil) {
            return 0;
        }
        const char *utf8 = pickedPath.UTF8String;
        if (!utf8) {
            return 0;
        }
        size_t n = strlen(utf8);
        if (n > out_cap) {
            return -3;
        }
        memcpy(out_buf, utf8, n);
        return (int32_t)n;
    }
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
    @autoreleasepool {
        if (NSApp == nil) {
            return 0;
        }
        NSString *title = bglyph_mac_utf8_str(title_ptr, title_len);
        NSString *dir = bglyph_mac_utf8_str(dir_ptr, dir_len);
        NSString *defaultName = bglyph_mac_utf8_str(default_name_ptr, default_name_len);
        NSArray<UTType *> *types = bglyph_mac_parse_uttypes(exts_ptr, exts_len);

        __block NSString *pickedPath = nil;
        dispatch_block_t runBlock = ^{
            @autoreleasepool {
                if (NSApp == nil) {
                    return;
                }
                NSSavePanel *panel = [NSSavePanel savePanel];
                if (!panel) {
                    return;
                }
                panel.canCreateDirectories = YES;
                if (title != nil) {
                    panel.title = title;
                }
                if (dir != nil && dir.length > 0) {
                    panel.directoryURL = [NSURL fileURLWithPath:dir isDirectory:YES];
                }
                if (defaultName != nil && defaultName.length > 0) {
                    panel.nameFieldStringValue = defaultName;
                }
                if (types != nil && types.count > 0) {
                    panel.allowedContentTypes = types;
                }
                if ([panel runModal] == NSModalResponseOK && panel.URL != nil) {
                    pickedPath = panel.URL.path;
                }
            }
        };

        if ([NSThread isMainThread]) {
            runBlock();
        } else {
            dispatch_sync(dispatch_get_main_queue(), runBlock);
        }

        if (pickedPath == nil) {
            return 0;
        }
        const char *utf8 = pickedPath.UTF8String;
        if (!utf8) {
            return 0;
        }
        size_t n = strlen(utf8);
        if (n > out_cap) {
            return -3;
        }
        memcpy(out_buf, utf8, n);
        return (int32_t)n;
    }
}

int32_t bglyph_copy_clipboard_utf8(const uint8_t *ptr, size_t len) {
    if (!ptr && len > 0) {
        return 0;
    }
    @autoreleasepool {
        if (NSApp == nil) {
            return 0;
        }
        NSString *str = (len == 0)
            ? @""
            : [[NSString alloc] initWithBytes:ptr length:len encoding:NSUTF8StringEncoding];
        if (str == nil) {
            return 0;
        }
        __block BOOL ok = NO;
        dispatch_block_t copyBlock = ^{
            @autoreleasepool {
                NSPasteboard *pb = [NSPasteboard generalPasteboard];
                if (pb != nil) {
                    [pb clearContents];
                    ok = [pb setString:str forType:NSPasteboardTypeString];
                }
            }
        };
        if ([NSThread isMainThread]) {
            copyBlock();
        } else {
            dispatch_sync(dispatch_get_main_queue(), copyBlock);
        }
        return ok ? 1 : 0;
    }
}

int32_t bglyph_open_web_page(const uint8_t *ptr, size_t len) {
    if (!ptr || len == 0) {
        return 0;
    }
    @autoreleasepool {
        NSString *str = [[NSString alloc] initWithBytes:ptr length:len encoding:NSUTF8StringEncoding];
        NSURL *url = (str == nil) ? nil : [NSURL URLWithString:str];
        if (url == nil || ![[url scheme] isEqualToString:@"https"]) {
            return 0;
        }
        __block BOOL ok = NO;
        dispatch_block_t openBlock = ^{
            ok = [[NSWorkspace sharedWorkspace] openURL:url];
        };
        if ([NSThread isMainThread]) {
            openBlock();
        } else {
            dispatch_sync(dispatch_get_main_queue(), openBlock);
        }
        return ok ? 1 : 0;
    }
}

int32_t bglyph_set_app_icon_png(
    const uint8_t *big_ptr,
    size_t big_len,
    const uint8_t *small_ptr,
    size_t small_len
) {
    (void)small_ptr;
    (void)small_len;
    if (!big_ptr || big_len == 0) {
        return 0;
    }
    @autoreleasepool {
        if (NSApp == nil) {
            return 0;
        }
        /* If running inside BloodyGlyphantom.app with CFBundleIconFile, macOS already owns AppIcon.icns */
        id bundleIcon = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleIconFile"];
        if (bundleIcon != nil) {
            return 1;
        }
        NSData *pngData = [NSData dataWithBytes:big_ptr length:big_len];
        if (pngData == nil) {
            return 0;
        }
        __block BOOL applied = NO;
        dispatch_block_t setBlock = ^{
            @autoreleasepool {
                NSImage *img = [[NSImage alloc] initWithData:pngData];
                if (img != nil && NSApp != nil) {
                    [NSApp setApplicationIconImage:img];
                    applied = YES;
                }
            }
        };
        if ([NSThread isMainThread]) {
            setBlock();
        } else {
            dispatch_sync(dispatch_get_main_queue(), setBlock);
        }
        return applied ? 1 : 0;
    }
}
