#!/usr/bin/env python3
"""
Deterministically rasterizes BloodyGlyphantom-Logo-Kit SVG marks into multi-OS
desktop application icons using only the Python 3 standard library:
  - assets/icons/AppIcon.icns         (macOS .app bundle icon, 16..1024 px)
  - assets/icons/bglyph.ico           (Windows multi-size .ico, 16..256 px)
  - assets/icons/bglyph-icon-256.png  (Linux desktop & runtime window icon, 256x256)
  - assets/icons/bglyph-icon-32.png   (Optically tuned small window icon, 32x32)
  - assets/icons/BloodyGlyphantom.desktop (Linux FreeDesktop launcher template)

Uses BloodyGlyphantom-Favicon.svg for <= 32 px optical sizes and
BloodyGlyphantom-Mark-Dark.svg for >= 48 px sizes on a #201922 deep ink squircle tile.
"""

import math
import os
import re
import struct
import xml.etree.ElementTree as ET
import zlib

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KIT_DIR = os.path.join(ROOT_DIR, "BloodyGlyphantom-Logo-Kit")
OUT_DIR = os.path.join(ROOT_DIR, "assets", "icons")

# Brand palette directly from BloodyGlyphantom-Logo-Kit
TILE_BG_RGB = (0x20, 0x19, 0x22)      # #201922 deep plum-ink
TILE_BORDER_RGB = (0x46, 0x36, 0x4A)  # subtle hairline rim for dark taskbars/docks
MARK_FG_RGB = (0xFF, 0x45, 0x61)      # #FF4561 bright crimson from Mark-Dark.svg


def tokenize_svg_path(d: str):
    tokens = re.findall(r"[MmLlHhVvCcQqAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?", d)
    return tokens


def arc_to_segments(x1, y1, rx, ry, phi_deg, fa, fs, x2, y2, steps_per_rad=20):
    if (x1 == x2 and y1 == y2) or rx == 0 or ry == 0:
        return [(x1, y1, x2, y2)]
    rx = abs(rx)
    ry = abs(ry)
    phi = math.radians(phi_deg % 360.0)
    cos_p = math.cos(phi)
    sin_p = math.sin(phi)

    dx2 = (x1 - x2) / 2.0
    dy2 = (y1 - y2) / 2.0
    x1p = cos_p * dx2 + sin_p * dy2
    y1p = -sin_p * dx2 + cos_p * dy2

    lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if lam > 1.0:
        s = math.sqrt(lam)
        rx *= s
        ry *= s

    rx2 = rx * rx
    ry2 = ry * ry
    x1p2 = x1p * x1p
    y1p2 = y1p * y1p
    num = max(0.0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2)
    den = rx2 * y1p2 + ry2 * x1p2
    sq = math.sqrt(num / den) if den > 1e-12 else 0.0
    if bool(fa) == bool(fs):
        sq = -sq
    cxp = sq * (rx * y1p / ry)
    cyp = sq * (-ry * x1p / rx)

    cx = cos_p * cxp - sin_p * cyp + (x1 + x2) / 2.0
    cy = sin_p * cxp + cos_p * cyp + (y1 + y2) / 2.0

    def vec_angle(ux, uy, vx, vy):
        dot = ux * vx + uy * vy
        det = ux * vy - uy * vx
        return math.atan2(det, dot)

    ux = (x1p - cxp) / rx
    uy = (y1p - cyp) / ry
    vx = (-x1p - cxp) / rx
    vy = (-y1p - cyp) / ry

    theta1 = vec_angle(1.0, 0.0, ux, uy)
    dtheta = vec_angle(ux, uy, vx, vy)
    if not fs and dtheta > 0:
        dtheta -= 2.0 * math.pi
    elif fs and dtheta < 0:
        dtheta += 2.0 * math.pi

    n = max(8, int(math.ceil(abs(dtheta) * steps_per_rad)))
    segs = []
    px, py = x1, y1
    for i in range(1, n + 1):
        t = theta1 + dtheta * (i / n)
        ct = math.cos(t)
        st = math.sin(t)
        nx = cos_p * rx * ct - sin_p * ry * st + cx
        ny = sin_p * rx * ct + cos_p * ry * st + cy
        segs.append((px, py, nx, ny))
        px, py = nx, ny
    return segs


def parse_svg_segments(svg_path: str):
    tree = ET.parse(svg_path)
    root = tree.getroot()
    vb_parts = [float(v) for v in root.attrib["viewBox"].replace(",", " ").split()]
    vb_x, vb_y, vb_w, vb_h = vb_parts

    all_segs = []
    for elem in root.iter():
        tag = elem.tag.split("}")[-1]
        if tag != "path":
            continue
        tokens = tokenize_svg_path(elem.attrib["d"])
        i = 0
        cmd = None
        cx, cy = 0.0, 0.0
        sx, sy = 0.0, 0.0

        while i < len(tokens):
            if re.match(r"^[A-Za-z]$", tokens[i]):
                cmd = tokens[i]
                i += 1
            if cmd in ("Z", "z"):
                if cx != sx or cy != sy:
                    all_segs.append((cx, cy, sx, sy))
                cx, cy = sx, sy
                cmd = None
                continue

            if cmd in ("M", "m"):
                x = float(tokens[i]); y = float(tokens[i + 1]); i += 2
                if cmd == "m":
                    x += cx; y += cy
                cx, cy = x, y
                sx, sy = x, y
                cmd = "L" if cmd == "M" else "l"
            elif cmd in ("L", "l"):
                x = float(tokens[i]); y = float(tokens[i + 1]); i += 2
                if cmd == "l":
                    x += cx; y += cy
                all_segs.append((cx, cy, x, y))
                cx, cy = x, y
            elif cmd in ("H", "h"):
                x = float(tokens[i]); i += 1
                if cmd == "h":
                    x += cx
                all_segs.append((cx, cy, x, cy))
                cx = x
            elif cmd in ("V", "v"):
                y = float(tokens[i]); i += 1
                if cmd == "v":
                    y += cy
                all_segs.append((cx, cy, cx, y))
                cy = y
            elif cmd in ("Q", "q"):
                x1 = float(tokens[i]); y1 = float(tokens[i + 1])
                x2 = float(tokens[i + 2]); y2 = float(tokens[i + 3]); i += 4
                if cmd == "q":
                    x1 += cx; y1 += cy; x2 += cx; y2 += cy
                steps = 16
                px, py = cx, cy
                for s in range(1, steps + 1):
                    t = s / steps
                    omt = 1.0 - t
                    nx = omt * omt * cx + 2.0 * omt * t * x1 + t * t * x2
                    ny = omt * omt * cy + 2.0 * omt * t * y1 + t * t * y2
                    all_segs.append((px, py, nx, ny))
                    px, py = nx, ny
                cx, cy = x2, y2
            elif cmd in ("C", "c"):
                x1 = float(tokens[i]); y1 = float(tokens[i + 1])
                x2 = float(tokens[i + 2]); y2 = float(tokens[i + 3])
                x3 = float(tokens[i + 4]); y3 = float(tokens[i + 5]); i += 6
                if cmd == "c":
                    x1 += cx; y1 += cy; x2 += cx; y2 += cy; x3 += cx; y3 += cy
                steps = 20
                px, py = cx, cy
                for s in range(1, steps + 1):
                    t = s / steps
                    omt = 1.0 - t
                    nx = (omt ** 3) * cx + 3 * (omt ** 2) * t * x1 + 3 * omt * (t ** 2) * x2 + (t ** 3) * x3
                    ny = (omt ** 3) * cy + 3 * (omt ** 2) * t * y1 + 3 * omt * (t ** 2) * y2 + (t ** 3) * y3
                    all_segs.append((px, py, nx, ny))
                    px, py = nx, ny
                cx, cy = x3, y3
            elif cmd in ("A", "a"):
                rx = float(tokens[i]); ry = float(tokens[i + 1])
                rot = float(tokens[i + 2])
                fa = int(float(tokens[i + 3]))
                fs = int(float(tokens[i + 4]))
                x2 = float(tokens[i + 5]); y2 = float(tokens[i + 6]); i += 7
                if cmd == "a":
                    x2 += cx; y2 += cy
                all_segs.extend(arc_to_segments(cx, cy, rx, ry, rot, fa, fs, x2, y2))
                cx, cy = x2, y2
            else:
                raise ValueError(f"Unsupported SVG command: {cmd}")

    return (vb_x, vb_y, vb_w, vb_h), all_segs


def rounded_rect_sdf(px, py, x0, y0, x1, y1, r):
    cx = (x0 + x1) * 0.5
    cy = (y0 + y1) * 0.5
    hx = (x1 - x0) * 0.5 - r
    hy = (y1 - y0) * 0.5 - r
    dx = max(abs(px - cx) - hx, 0.0)
    dy = max(abs(py - cy) - hy, 0.0)
    outside = math.hypot(dx, dy)
    inside = min(max(abs(px - cx) - hx, abs(py - cy) - hy), 0.0)
    return outside + inside - r


def rasterize_app_icon_rgba(size: int, viewbox, segs, macos_margins: bool) -> bytes:
    vb_x, vb_y, vb_w, vb_h = viewbox
    # macOS HIG uses ~9.7% transparent outer margin around the squircle at >=128px;
    # small icons (16..48) and Windows/Linux icons fill closer to the frame so tiny taskbar icons stay bold.
    margin = size * (0.088 if (macos_margins and size >= 64) else 0.035)
    t0 = margin
    t1 = size - margin
    tile_span = t1 - t0
    radius = tile_span * 0.225

    # Map SVG viewBox inside the tile with balanced breathing room
    pad = tile_span * (0.145 if size >= 64 else 0.115)
    inner_x0 = t0 + pad
    inner_y0 = t0 + pad
    inner_span = tile_span - 2.0 * pad
    scale = inner_span / max(vb_w, vb_h)

    # Transform segments into pixel space once
    p_segs = []
    for x0, y0, x1, y1 in segs:
        py0 = inner_y0 + (y0 - vb_y) * scale
        py1 = inner_y0 + (y1 - vb_y) * scale
        if py0 == py1:
            continue
        px0 = inner_x0 + (x0 - vb_x) * scale
        px1 = inner_x0 + (x1 - vb_x) * scale
        if py0 < py1:
            p_segs.append((py0, py1, px0, (px1 - px0) / (py1 - py0)))
        else:
            p_segs.append((py1, py0, px1, (px0 - px1) / (py0 - py1)))

    # 8x8 supersampling for mark scanlines (fast for <=256, 4x4 for 512/1024)
    ss = 8 if size <= 128 else 4
    inv_ss2 = 1.0 / (ss * ss)

    mark_hits = [0] * (size * size)
    for r in range(size):
        for sy_i in range(ss):
            y_sample = r + (sy_i + 0.5) / ss
            xs = []
            for y_min, y_max, x_at_min, slope in p_segs:
                if y_min <= y_sample < y_max:
                    xs.append(x_at_min + (y_sample - y_min) * slope)
            if not xs:
                continue
            xs.sort()
            # Even-odd fill pairs: [xs[0], xs[1]), [xs[2], xs[3]), ...
            pair_cnt = len(xs) // 2
            row_off = r * size
            for p in range(pair_cnt):
                xa = xs[2 * p]
                xb = xs[2 * p + 1]
                c_start = max(0, int(math.floor(xa)))
                c_end = min(size - 1, int(math.ceil(xb)))
                for c in range(c_start, c_end + 1):
                    for sx_i in range(ss):
                        x_sample = c + (sx_i + 0.5) / ss
                        if xa <= x_sample < xb:
                            mark_hits[row_off + c] += 1

    border_w = max(1.0, size * 0.014)
    out = bytearray(size * size * 4)
    bg_r, bg_g, bg_b = TILE_BG_RGB
    bd_r, bd_g, bd_b = TILE_BORDER_RGB
    fg_r, fg_g, fg_b = MARK_FG_RGB

    for r in range(size):
        py = r + 0.5
        row_off = r * size
        for c in range(size):
            px = c + 0.5
            d = rounded_rect_sdf(px, py, t0, t0, t1, t1, radius)
            # Antialiased outer tile coverage over 1px transition band
            tile_cov = max(0.0, min(1.0, 0.5 - d))
            if tile_cov <= 0.0:
                continue

            # Subtle inner rim highlight between d in [-border_w, 0]
            rim_t = 0.0
            if size >= 32:
                rim_t = max(0.0, min(1.0, 1.0 - abs(d + border_w * 0.5) / (border_w * 0.75))) * 0.75

            base_r = bg_r * (1.0 - rim_t) + bd_r * rim_t
            base_g = bg_g * (1.0 - rim_t) + bd_g * rim_t
            base_b = bg_b * (1.0 - rim_t) + bd_b * rim_t

            m_cov = mark_hits[row_off + c] * inv_ss2
            fin_r = int(round(base_r * (1.0 - m_cov) + fg_r * m_cov))
            fin_g = int(round(base_g * (1.0 - m_cov) + fg_g * m_cov))
            fin_b = int(round(base_b * (1.0 - m_cov) + fg_b * m_cov))
            fin_a = int(round(tile_cov * 255.0))

            idx = (row_off + c) * 4
            out[idx] = max(0, min(255, fin_r))
            out[idx + 1] = max(0, min(255, fin_g))
            out[idx + 2] = max(0, min(255, fin_b))
            out[idx + 3] = max(0, min(255, fin_a))

    return bytes(out)


def encode_png(width: int, height: int, rgba: bytes) -> bytes:
    def chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)  # Filter type 0 (None)
        raw.extend(rgba[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    comp = zlib.compress(bytes(raw), 9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", comp) + chunk(b"IEND", b"")


def build_icns(png_by_size: dict) -> bytes:
    # Standard Apple ICNS PNG chunk types
    entries = [
        (b"icp4", 16),
        (b"icp5", 32),
        (b"ic11", 32),   # 16x16@2x
        (b"icp6", 64),
        (b"ic12", 64),   # 32x32@2x
        (b"ic07", 128),
        (b"ic08", 256),
        (b"ic13", 256),  # 128x128@2x
        (b"ic09", 512),
        (b"ic14", 512),  # 256x256@2x
        (b"ic10", 1024), # 512x512@2x / 1024x1024
    ]
    body = bytearray()
    for ostype, sz in entries:
        data = png_by_size[sz]
        body.extend(ostype)
        body.extend(struct.pack(">I", 8 + len(data)))
        body.extend(data)
    return b"icns" + struct.pack(">I", 8 + len(body)) + bytes(body)


def build_ico(png_entries: list) -> bytes:
    # Windows Vista+ PNG-in-ICO format
    count = len(png_entries)
    header = struct.pack("<HHH", 0, 1, count)
    dir_entries = bytearray()
    payloads = bytearray()
    offset = 6 + count * 16
    for sz, png_bytes in png_entries:
        w_byte = 0 if sz >= 256 else sz
        h_byte = 0 if sz >= 256 else sz
        dir_entries.extend(
            struct.pack("<BBBBHHII", w_byte, h_byte, 0, 0, 1, 32, len(png_bytes), offset)
        )
        payloads.extend(png_bytes)
        offset += len(png_bytes)
    return header + bytes(dir_entries) + bytes(payloads)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    mark_vb, mark_segs = parse_svg_segments(os.path.join(KIT_DIR, "BloodyGlyphantom-Mark-Dark.svg"))
    fav_vb, fav_segs = parse_svg_segments(os.path.join(KIT_DIR, "BloodyGlyphantom-Favicon.svg"))

    # macOS ICNS PNG set (16, 32 use optically-tuned Favicon SVG; 64..1024 use Mark-Dark SVG)
    mac_pngs = {}
    for sz in (16, 32, 64, 128, 256, 512):
        vb, segs = (fav_vb, fav_segs) if sz <= 32 else (mark_vb, mark_segs)
        rgba = rasterize_app_icon_rgba(sz, vb, segs, macos_margins=True)
        mac_pngs[sz] = encode_png(sz, sz, rgba)

    # Upscale 512->1024 cleanly or rasterize 1024 directly at 2x2 supersampling for speed
    rgba_1024 = bytearray(1024 * 1024 * 4)
    rgba_512 = rasterize_app_icon_rgba(512, mark_vb, mark_segs, macos_margins=True)
    # Exact 1024x1024 direct rasterization for razor-sharp Retina 512@2x!
    mac_pngs[1024] = encode_png(1024, 1024, rasterize_app_icon_rgba(1024, mark_vb, mark_segs, macos_margins=True))
    del rgba_1024, rgba_512

    icns_path = os.path.join(OUT_DIR, "AppIcon.icns")
    with open(icns_path, "wb") as f:
        f.write(build_icns(mac_pngs))

    # Cross-platform full-frame tile icons (Windows ICO & Linux PNG)
    win_pngs = []
    for sz in (16, 32, 48, 64, 256):
        vb, segs = (fav_vb, fav_segs) if sz <= 32 else (mark_vb, mark_segs)
        rgba = rasterize_app_icon_rgba(sz, vb, segs, macos_margins=False)
        pbytes = encode_png(sz, sz, rgba)
        win_pngs.append((sz, pbytes))
        if sz in (32, 256):
            out_png = os.path.join(OUT_DIR, f"bglyph-icon-{sz}.png")
            with open(out_png, "wb") as pf:
                pf.write(pbytes)

    ico_path = os.path.join(OUT_DIR, "bglyph.ico")
    with open(ico_path, "wb") as f:
        f.write(build_ico(win_pngs))

    desktop_entry = """[Desktop Entry]
Type=Application
Name=BloodyGlyphantom
GenericName=Reactive OpenType Font Authoring Tool
GenericName[ja]=反応型OpenTypeフォント制作ツール
Comment=Author reactive OpenType fonts (.ttf/.woff2) and passphrase-protected BGAT attachments
Comment[ja]=特定の語句に反応するOpenTypeフォント（.ttf/.woff2）および保護添付ファイルの制作ツール
Exec=bglyph gui %f
Icon=bglyph
Terminal=false
Categories=Graphics;Utility;
MimeType=font/ttf;font/woff2;application/json;
"""
    with open(os.path.join(OUT_DIR, "BloodyGlyphantom.desktop"), "w", encoding="utf-8") as df:
        df.write(desktop_entry)

    print("Generated icons:")
    for name in sorted(os.listdir(OUT_DIR)):
        p = os.path.join(OUT_DIR, name)
        print(f"  {name}: {os.path.getsize(p)} bytes")


if __name__ == "__main__":
    main()
