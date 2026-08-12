#!/usr/bin/env python3
"""Check the built brand assets by measuring the RASTER, not the source.

The source cannot answer the questions that matter. A gradient, a vignette, a
rim light and an alpha blend are all promises until something renders them, and
this repo has twice paid for trusting a colour it had not seen: DESIGN.md §2
records a dark accent that failed AA through two sweeps because the probe read
the declared value rather than the painted one.

So every assertion here reads pixels.

Four checks:

  1. **No second accent.** Every pixel is either near-neutral or lies in the
     red-orange hue band. A stray colour anywhere - a coral lifted from the
     marketing diagrams, a blue chip - shows up as a hue outside the band.
  2. **Contrast, from painted pixels.** Foreground is the darkest pixels
     actually present in a text region; background is that region's modal
     colour. Nothing is assumed and no pair is excluded by name.
  3. **A negative control.** A known-bad pair is measured by the same function,
     which must report it as failing. A check that has never been seen to fail
     is not a check.
  4. **The red fills.** Connected red regions are counted and located, so the
     accent budget is a measurement rather than an intention.

    python3 design/brand/verify-brand.py
"""
from __future__ import annotations

import colorsys
import sys
from collections import Counter
from pathlib import Path

from PIL import Image

REPO = Path(__file__).resolve().parents[2]
ASSETS = REPO / "packages" / "mcp" / "assets"

NEUTRAL_SPREAD = 12          # max(r,g,b)-min(r,g,b) below this is paper or ink
RED_HUE_BAND = (-0.02, 0.11)  # hue in turns; red through to a warm orange
AA_FLOOR = 4.5

# The one red that may legitimately appear, and where it comes from.
#
# `#C43A2B` used to be listed here too, described as "the icon master, as
# shipped". It was — and that is precisely why listing it was wrong: a checker
# that sanctions the value it exists to catch reports a fact about itself
# rather than about the world. `DOS-icon-proof-value` corrected the generator,
# so the icon master now paints the same red as the wordmark's full stop and
# there is one sanctioned red, not two.
SANCTIONED_REDS = {
    "#BE2323": "--proof, oklch(52% 0.19 27) resolved; the wordmark's full stop "
               "and design/icon/build-icons.py PROOF",
}


def luminance(rgb: tuple[int, int, int]) -> float:
    def ch(v: int) -> float:
        s = v / 255
        return s / 12.92 if s <= 0.04045 else ((s + 0.055) / 1.055) ** 2.4
    r, g, b = (ch(v) for v in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a: tuple[int, int, int], b: tuple[int, int, int]) -> float:
    la, lb = luminance(a), luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def census(img: Image.Image) -> list[tuple[int, tuple[int, int, int]]]:
    """Every distinct colour with its pixel count, commonest first."""
    w, h = img.size
    return sorted(img.getcolors(maxcolors=w * h + 1) or [], reverse=True)


def region_pair(img: Image.Image, box: tuple[int, int, int, int]):
    """-> (darkest foreground, modal background) actually painted in `box`."""
    counts = census(img.crop(box).convert("RGB"))
    background = counts[0][1]
    darkest = min((c for _, c in counts), key=luminance)
    return darkest, background


def hue_turns(rgb: tuple[int, int, int]) -> float:
    h, _, _ = colorsys.rgb_to_hsv(*(v / 255 for v in rgb))
    return h - 1.0 if h > 0.5 else h


def check_no_second_accent(img: Image.Image) -> list[str]:
    offenders: Counter = Counter()
    for count, rgb in census(img):
        if max(rgb) - min(rgb) <= NEUTRAL_SPREAD:
            continue
        if not (RED_HUE_BAND[0] <= hue_turns(rgb) <= RED_HUE_BAND[1]):
            offenders[rgb] += count
    return [f"{rgb} x{n} hue {hue_turns(rgb) * 360:+.0f}deg"
            for rgb, n in offenders.most_common(6)]


def red_blobs(img: Image.Image, min_pixels: int = 40) -> list[tuple[int, int, int]]:
    """Connected regions of strongly saturated red. -> (size, cx, cy) each."""
    w, h = img.size
    px = img.load()
    seen = bytearray(w * h)
    out = []
    for y in range(h):
        for x in range(w):
            if seen[y * w + x]:
                continue
            r, g, b = px[x, y]
            if max(r, g, b) - min(r, g, b) < 90 or not (RED_HUE_BAND[0] <= hue_turns((r, g, b)) <= RED_HUE_BAND[1]):
                seen[y * w + x] = 1
                continue
            stack, size, sx, sy = [(x, y)], 0, 0, 0
            seen[y * w + x] = 1
            while stack:
                cx, cy = stack.pop()
                size += 1
                sx += cx
                sy += cy
                for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
                    if 0 <= nx < w and 0 <= ny < h and not seen[ny * w + nx]:
                        rr, gg, bb = px[nx, ny]
                        if max(rr, gg, bb) - min(rr, gg, bb) >= 90 and \
                                RED_HUE_BAND[0] <= hue_turns((rr, gg, bb)) <= RED_HUE_BAND[1]:
                            seen[ny * w + nx] = 1
                            stack.append((nx, ny))
                        else:
                            seen[ny * w + nx] = 1
            if size >= min_pixels:
                out.append((size, sx // size, sy // size))
    return sorted(out, reverse=True)


# Regions, in the coordinates the builder lays them out at. `tile` is the icon,
# whose red core is the one sanctioned FILL; `wordmark` holds the trailing full
# stop, which is red TEXT and exempt from the accent budget (DESIGN.md §2).
LAYOUT = {
    "banner.png": {
        "tile": (88, 66, 376, 354),
        "text": {
            "wordmark": (448, 86, 740, 160),
            "install line": (452, 216, 800, 246),
            "tagline 1": (448, 272, 1000, 302),
            "tagline 2": (448, 308, 1190, 340),
        },
    },
    "social-preview.png": {
        "tile": (140, 140, 500, 500),
        "text": {
            "wordmark": (572, 214, 910, 296),
            "install line": (576, 358, 980, 394),
            "tagline": (572, 424, 1150, 456),
        },
    },
}


def inside(box: tuple[int, int, int, int], x: int, y: int) -> bool:
    return box[0] <= x <= box[2] and box[1] <= y <= box[3]


def main() -> int:
    failures = 0

    print("negative control")
    bad = contrast((0x8A, 0x8E, 0x94), (0xF4, 0xF4, 0xF1))
    print(f"  #8A8E94 on #F4F4F1 -> {bad:.2f}  "
          f"{'FLAGGED, as it must be' if bad < AA_FLOOR else 'NOT FLAGGED -- the checker is broken'}")
    if bad >= AA_FLOOR:
        return 1

    for name, layout in LAYOUT.items():
        path = ASSETS / name
        img = Image.open(path).convert("RGB")
        print(f"\n{name}  {img.size[0]}x{img.size[1]}")

        stray = check_no_second_accent(img)
        if stray:
            failures += 1
            print("  second accent: " + "; ".join(stray))
        else:
            print("  second accent: none -- every non-neutral pixel is in the red band")

        for label, box in layout["text"].items():
            fg, bg = region_pair(img, box)
            ratio = contrast(fg, bg)
            ok = ratio >= AA_FLOOR
            failures += 0 if ok else 1
            print(f"  {label:<14} #{fg[0]:02X}{fg[1]:02X}{fg[2]:02X} on "
                  f"#{bg[0]:02X}{bg[1]:02X}{bg[2]:02X}  {ratio:5.2f}  {'ok' if ok else 'FAIL'}")

        fills = 0
        for size, cx, cy in red_blobs(img):
            core = census(img.crop((cx - 3, cy - 3, cx + 4, cy + 4)))[0][1]
            hexv = f"#{core[0]:02X}{core[1]:02X}{core[2]:02X}"
            if inside(layout["tile"], cx, cy):
                role, counts = "FILL   the mark's triple intersection", True
            elif inside(layout["text"]["wordmark"], cx, cy):
                role, counts = "text   the wordmark's trailing stop, exempt", False
            else:
                role, counts = "FILL   unaccounted for", True
            fills += 1 if counts else 0
            print(f"  red {size:>5} px at ({cx:>4},{cy:>3})  {hexv}  {role}")

        if fills != 1:
            failures += 1
            print(f"  accent budget: {fills} filled red moments -- DESIGN.md §2 allows one")
        else:
            print("  accent budget: one filled red moment, inside the mark")

    print("\nsanctioned reds")
    for hexv, why in SANCTIONED_REDS.items():
        print(f"  {hexv}  {why}")

    # …and which red the built rasters ACTUALLY paint. Stated by measurement
    # rather than by a comment, because a comment about staleness goes stale
    # itself the moment someone rebuilds the assets. `build-brand.py` writes
    # into packages/mcp/assets, so these rasters only move when it is re-run.
    print("\n  the reds these rasters actually paint, measured:")
    for name in LAYOUT:
        img = Image.open(ASSETS / name).convert("RGB")
        blobs = red_blobs(img)
        if not blobs:
            print(f"    {name:<20} no red region found")
            continue
        _, cx, cy = blobs[0]
        core = census(img.crop((cx - 3, cy - 3, cx + 4, cy + 4)))[0][1]
        hexv = f"#{core[0]:02X}{core[1]:02X}{core[2]:02X}"
        nearest = min(SANCTIONED_REDS, key=lambda s: sum(
            (int(s[i:i + 2], 16) - c) ** 2 for i, c in zip((1, 3, 5), core)))
        dist = sum((int(nearest[i:i + 2], 16) - c) ** 2
                   for i, c in zip((1, 3, 5), core)) ** 0.5
        verdict = "matches" if dist <= 6 else f"{dist:.0f} away from"
        print(f"    {name:<20} {hexv}  {verdict} {nearest}"
              + ("" if dist <= 6 else "  -- rebuild: python3 design/brand/build-brand.py"))

    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
