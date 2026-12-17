"""Draw the app icons (a map pin with a gift box) as PNG, standard library only."""
import os
import struct
import zlib

BG = (91, 60, 196)
WHITE = (255, 255, 255)
ORANGE = (242, 106, 27)


def pixel(x, y):
    # Coordinates are in units of the icon size (0..1)
    cx, cy, r = 0.5, 0.42, 0.24
    dx, dy = x - cx, y - cy
    in_circle = dx * dx + dy * dy <= r * r
    # Pin tip: triangle under the circle
    in_tip = 0.42 <= y <= 0.82 and abs(dx) <= (0.82 - y) * 0.55
    if not (in_circle or in_tip):
        return BG
    # Gift box inside the pin
    if 0.38 <= x <= 0.62 and 0.36 <= y <= 0.52:
        if abs(x - 0.5) < 0.02 or abs(y - 0.42) < 0.015:
            return WHITE  # ribbon
        return ORANGE
    if 0.36 <= x <= 0.64 and 0.31 <= y <= 0.36:
        return WHITE if abs(x - 0.5) < 0.02 else ORANGE  # lid
    return WHITE


def png(size, path):
    rows = []
    for j in range(size):
        row = bytearray([0])
        for i in range(size):
            row += bytes(pixel((i + 0.5) / size, (j + 0.5) / size))
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)))
        f.write(chunk(b"IDAT", raw))
        f.write(chunk(b"IEND", b""))


if __name__ == "__main__":
    out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")
    os.makedirs(out, exist_ok=True)
    for s in (192, 512):
        png(s, os.path.join(out, f"icon-{s}.png"))
