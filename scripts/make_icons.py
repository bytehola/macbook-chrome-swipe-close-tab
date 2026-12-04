#!/usr/bin/env python3
"""Generate the extension icons.

The 128x128 icon follows Chrome's store artwork convention: a 96x96 rounded
square centred inside a transparent 128x128 canvas, so the browser can add its
own shadow and rounding without clipping the mark.

Everything is drawn and compressed by hand, so regenerating the icons needs no
image library.
"""

import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_ICONS = ROOT / "src" / "icons"

BLUE = (0x00, 0x7A, 0xFF)
BLUE_DARK = (0x00, 0x5A, 0xC8)
WHITE = (255, 255, 255)


# --- geometry ---------------------------------------------------------------

def rounded_rect_contains(x, y, w, h, r):
    """True when (x, y) is inside a rounded rectangle anchored at 0,0."""
    if x < 0 or y < 0 or x >= w or y >= h:
        return False
    cx = r if x < r else (w - r if x > w - r else x)
    cy = r if y < r else (h - r if y > h - r else y)
    # Only the four corner quadrants need the radial test.
    in_x_corner = x < r or x > w - r
    in_y_corner = y < r or y > h - r
    if not (in_x_corner and in_y_corner):
        return True
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def point_in_polygon(x, y, poly):
    inside = False
    j = len(poly) - 1
    for i, (xi, yi) in enumerate(poly):
        xj, yj = poly[j]
        if (yi > y) != (yj > y):
            if x < (xj - xi) * (y - yi) / (yj - yi) + xi:
                inside = not inside
        j = i
    return inside


def arrow_polygon(size):
    """A left-pointing arrow, sized to sit inside `size` square."""
    cy = size / 2
    shaft_h = size * 0.135
    head_w = size * 0.30
    head_h = size * 0.52
    tip_x = size * 0.20
    head_right = tip_x + head_w
    shaft_left = head_right - size * 0.04
    shaft_right = size * 0.80
    return [
        (tip_x, cy),
        (head_right, cy - head_h / 2),
        (head_right, cy - shaft_h / 2),
        (shaft_right, cy - shaft_h / 2),
        (shaft_right, cy + shaft_h / 2),
        (head_right, cy + shaft_h / 2),
        (head_right, cy + head_h / 2),
    ]


def ring_arc(cx, cy, radius, width, start_deg, end_deg):
    """Sample points along a circular arc with a given stroke width."""
    import math
    points = []
    steps = max(8, int(abs(end_deg - start_deg) / 3))
    for i in range(steps + 1):
        angle = math.radians(start_deg + (end_deg - start_deg) * i / steps)
        points.append((angle, radius, width))
    return points


# --- rendering --------------------------------------------------------------

def render_icon(size=128, artwork=96):
    """The store icon: blue rounded square with a white arrow, 16px padding."""
    px = bytearray(size * size * 4)
    pad = (size - artwork) / 2
    radius = artwork * 0.22
    arrow = arrow_polygon(artwork)

    for y in range(size):
        for x in range(size):
            board_x = x - pad + 0.5
            board_y = y - pad + 0.5
            i = (y * size + x) * 4
            if not rounded_rect_contains(board_x, board_y, artwork, artwork, radius):
                continue  # transparent padding
            if point_in_polygon(board_x, board_y, arrow):
                px[i:i + 4] = bytes((*WHITE, 255))
            else:
                # A slight top-to-bottom darkening keeps the tile from reading flat.
                t = board_y / artwork
                px[i:i + 4] = bytes((
                    round(BLUE[0] * (1 - 0.16 * t)),
                    round(BLUE[1] * (1 - 0.16 * t)),
                    round(BLUE[2] * (1 - 0.10 * t)),
                    255,
                ))
    return px


# --- PNG encoding -----------------------------------------------------------

def write_png(path, width, height, rgba):
    def chunk(tag, data):
        raw = tag + data
        return (struct.pack(">I", len(data)) + raw +
                struct.pack(">I", zlib.crc32(raw) & 0xFFFFFFFF))

    stride = width * 4
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # filter: none
        raw.extend(rgba[y * stride:(y + 1) * stride])

    png = bytearray(b"\x89PNG\r\n\x1a\n")
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    path.write_bytes(png)


def downsample(master, src_size, dst_size):
    out = bytearray(dst_size * dst_size * 4)
    scale = src_size / dst_size
    for y in range(dst_size):
        y0 = int(y * scale)
        y1 = max(y0 + 1, int((y + 1) * scale))
        for x in range(dst_size):
            x0 = int(x * scale)
            x1 = max(x0 + 1, int((x + 1) * scale))
            r = g = b = a = n = 0
            for yy in range(y0, y1):
                base = yy * src_size * 4
                for xx in range(x0, x1):
                    i = base + xx * 4
                    r += master[i]
                    g += master[i + 1]
                    b += master[i + 2]
                    a += master[i + 3]
                    n += 1
            i = (y * dst_size + x) * 4
            out[i:i + 4] = bytes((r // n, g // n, b // n, a // n))
    return out


def main():
    EXT_ICONS.mkdir(parents=True, exist_ok=True)

    master = render_icon(128, 96)
    for size in (16, 32, 48, 128):
        data = master if size == 128 else downsample(master, 128, size)
        write_png(EXT_ICONS / f"icon{size}.png", size, size, data)
        print(EXT_ICONS / f"icon{size}.png")



if __name__ == "__main__":
    main()