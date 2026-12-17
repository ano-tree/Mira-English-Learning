"""Generate the extension icons (blue rounded square with a white A + underline dot)."""

import math
import os
import struct
import zlib

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "packages", "extension", "icons")


def dist_to_segment(px, py, ax, ay, bx, by):
    vx, vy = bx - ax, by - ay
    wx, wy = px - ax, py - ay
    length2 = vx * vx + vy * vy
    t = 0.0 if length2 == 0 else max(0.0, min(1.0, (wx * vx + wy * vy) / length2))
    cx, cy = ax + t * vx, ay + t * vy
    return math.hypot(px - cx, py - cy)


def rounded_rect_sdf(x, y, half, radius):
    qx = abs(x) - (half - radius)
    qy = abs(y) - (half - radius)
    outside = math.hypot(max(qx, 0.0), max(qy, 0.0))
    inside = min(max(qx, qy), 0.0)
    return outside + inside - radius


# Icon geometry in a 0..128 coordinate space.
A_LEFT = ((37.0, 94.0), (64.0, 33.0))
A_RIGHT = ((64.0, 33.0), (91.0, 94.0))
A_BAR = ((48.5, 72.0), (79.5, 72.0))
A_WIDTH = 10.5
DOT = (64.0, 108.0, 4.8)


def sample(x, y):
    """Return (r, g, b, a) for a normalized sample point in 0..1."""
    ix, iy = x * 128.0, y * 128.0
    sdf = rounded_rect_sdf(ix - 64.0, iy - 64.0, 58.0, 27.0)
    if sdf > 0.0:
        return (0.0, 0.0, 0.0, 0.0)
    # vertical gradient #3B82F6 -> #1D4ED8
    t = min(1.0, max(0.0, iy / 128.0))
    r = (59.0 + (29.0 - 59.0) * t) / 255.0
    g = (130.0 + (78.0 - 130.0) * t) / 255.0
    b = (246.0 + (216.0 - 246.0) * t) / 255.0
    # soft top highlight
    hl = max(0.0, 1.0 - math.hypot((ix - 46.0) / 70.0, (iy - 18.0) / 46.0))
    if hl > 0.0:
        a = 0.16 * hl * hl
        r, g, b = r + (1.0 - r) * a, g + (1.0 - g) * a, b + (1.0 - b) * a
    # white A: two strokes + crossbar + dot
    d = min(
        dist_to_segment(ix, iy, *A_LEFT[0], *A_LEFT[1]),
        dist_to_segment(ix, iy, *A_RIGHT[0], *A_RIGHT[1]),
        dist_to_segment(ix, iy, *A_BAR[0], *A_BAR[1]),
    )
    letter = max(0.0, min(1.0, A_WIDTH / 2.0 + 0.5 - d))
    dot = max(0.0, min(1.0, DOT[2] + 0.5 - math.hypot(ix - DOT[0], iy - DOT[1])))
    white = max(letter, dot * 0.92)
    r = r + (1.0 - r) * white
    g = g + (1.0 - g) * white
    b = b + (1.0 - b) * white
    return (r, g, b, 1.0)


def render(size, samples=4):
    rows = []
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            acc_r = acc_g = acc_b = acc_a = 0.0
            for sy in range(samples):
                for sx in range(samples):
                    x = (px + (sx + 0.5) / samples) / size
                    y = (py + (sy + 0.5) / samples) / size
                    r, g, b, a = sample(x, y)
                    acc_r += r * a
                    acc_g += g * a
                    acc_b += b * a
                    acc_a += a
            n = samples * samples
            alpha = acc_a / n
            if alpha > 0.0:
                r = acc_r / acc_a
                g = acc_g / acc_a
                b = acc_b / acc_a
            else:
                r = g = b = 0.0
            row += bytes(
                (
                    int(round(min(1.0, r) * 255)),
                    int(round(min(1.0, g) * 255)),
                    int(round(min(1.0, b) * 255)),
                    int(round(min(1.0, alpha) * 255)),
                )
            )
        rows.append(bytes(row))
    return rows


def write_png(path, size, rows):
    raw = b"".join(rows)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as handle:
        handle.write(png)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for size, samples in ((16, 6), (48, 4), (128, 3)):
        rows = render(size, samples)
        path = os.path.join(OUT_DIR, f"icon{size}.png")
        write_png(path, size, rows)
        print("wrote", path, os.path.getsize(path), "bytes")


if __name__ == "__main__":
    main()
