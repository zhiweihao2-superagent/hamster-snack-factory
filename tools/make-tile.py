# -*- coding: utf-8 -*-
"""Codex 零食图 -> 棋盘棋子贴图（96×96，强制 4 色像素调色板，内部透明洞会被填掉）。

usage: python make-tile.py <src.png> <out.png> <type> [size]
"""
import sys, os
from collections import deque
from PIL import Image

src, dst, kind = sys.argv[1], sys.argv[2], sys.argv[3]
SIZE = int(sys.argv[4]) if len(sys.argv) > 4 else 96

PALETTES = {
    'peanut': [(0x24, 0x1d, 0x2e), (0xa9, 0x76, 0x2c), (0xe8, 0xac, 0x50), (0xf7, 0xd8, 0xa0)],
    'cookie': [(0x24, 0x1d, 0x2e), (0x8f, 0x44, 0x36), (0xd9, 0x6d, 0x55), (0xf5, 0xa6, 0x8c)],
    'seed':   [(0x24, 0x1d, 0x2e), (0x3f, 0x74, 0x6b), (0x69, 0xa6, 0x9c), (0xba, 0xe0, 0xd6)],
}
pal = PALETTES[kind]

im = Image.open(src).convert('RGBA')
bbox = im.getbbox()
if bbox:
    im = im.crop(bbox)
w, h = im.size
side = int(max(w, h) * 1.10)
canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
canvas.paste(im, ((side - w) // 2, (side - h) // 2), im)
small = canvas.resize((SIZE, SIZE), Image.NEAREST)
px = small.load()

for y in range(SIZE):
    for x in range(SIZE):
        if px[x, y][3] < 110:
            px[x, y] = (0, 0, 0, 0)

outside = [[False] * SIZE for _ in range(SIZE)]
q = deque()
for x in range(SIZE):
    q.append((x, 0))
    q.append((x, SIZE - 1))
for y in range(SIZE):
    q.append((0, y))
    q.append((SIZE - 1, y))
while q:
    x, y = q.popleft()
    if x < 0 or y < 0 or x >= SIZE or y >= SIZE or outside[y][x]:
        continue
    outside[y][x] = True
    if px[x, y][3] > 60:
        continue
    q.append((x + 1, y))
    q.append((x - 1, y))
    q.append((x, y + 1))
    q.append((x, y - 1))

body = pal[2]
for y in range(SIZE):
    for x in range(SIZE):
        if px[x, y][3] <= 60 and not outside[y][x]:
            px[x, y] = (body[0], body[1], body[2], 255)

for y in range(SIZE):
    for x in range(SIZE):
        r, g, b, a = px[x, y]
        if a < 110:
            px[x, y] = (0, 0, 0, 0)
            continue
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        if lum < 70:
            c = pal[0]
        elif lum < 120:
            c = pal[1]
        elif lum < 185:
            c = pal[2]
        else:
            c = pal[2] if kind == 'peanut' else pal[3]
        px[x, y] = (c[0], c[1], c[2], 255)

small.quantize(colors=8, method=Image.FASTOCTREE).save(dst, optimize=True)
print('saved', dst, os.path.getsize(dst), 'bytes', small.size)
