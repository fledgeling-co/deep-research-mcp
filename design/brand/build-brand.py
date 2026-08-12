#!/usr/bin/env python3
"""Build the Dossier package banner and GitHub social preview.

Same grammar as `design/icon/build-icons.py`: geometry, palette and copy are
named constants, so a later fidelity round is a parameter edit here rather than
path surgery in the output.

Three things about this script are load-bearing.

**The mark is not re-derived.** `design/icon/icon.svg` is the master. This script
parses it, prefixes its internal ids so they cannot collide, and places the whole
thing under a transform. Copying `build-icons.py`'s constants would create a
second definition of one mark, and two definitions drift.

**The type is outlined, not set.** The repo has no font files (`DOS-typefaces`),
so an SVG naming Bricolage Grotesque renders Helvetica on every machine that
opens it, GitHub's included — GitHub does not load remote fonts in a README.
Every glyph is converted to a path, shaped through HarfBuzz so the kerning is the
font's own. The emitted SVG declares no font and rasterises identically under
librsvg, a browser, and GitHub.

**Proof-red is `#BE2323`.** `oklch(52% 0.19 27)` is in sRGB gamut and resolves
exactly there, which is what DESIGN.md §2 states and what gives the 5.87:1 on
paper it quotes. `build-icons.py` used to carry `#C43A2B` under a comment
claiming that same oklch value; `DOS-icon-proof-value` corrected it, so the tile
below and the type on this banner now use one red rather than two.

Note DESIGN.md §2's own inline gloss on line 75 still reads `≈ #C43A2B`, which
its normative prose contradicts 55 lines later. That gloss is the likely origin
of the drift and is the one place in the repo still asserting the old value.

    python3 design/brand/build-brand.py            # uses the font cache
    python3 design/brand/build-brand.py --fetch    # populate the cache first

Fonts are cached outside the repo and never committed; they are upstream OFL
releases and adding them to the tree is `DOS-typefaces`' decision, not this
script's.
"""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
ICON_MASTER = REPO / "design" / "icon" / "icon.svg"
OUT = REPO / "packages" / "mcp" / "assets"
FONT_CACHE = Path.home() / ".cache" / "dossier-brand-fonts"

# ── fonts ────────────────────────────────────────────────────────────────────
# Static instances served by Google Fonts for the weights DESIGN.md §3 names.
# Both families are SIL OFL 1.1.
FONTS = {
    "sans-600": (
        "bricolage-grotesque-600.ttf",
        "https://fonts.gstatic.com/s/bricolagegrotesque/v9/3y9U6as8bTXq_nANBjzKo3Ie"
        "Zx8z6up5BeSl5jBNz_19PpbpMXuECpwUxJBOm_OJWiaaD30YfKfjZZoLvcXlyM0.ttf",
    ),
    "sans-400": (
        "bricolage-grotesque-400.ttf",
        "https://fonts.gstatic.com/s/bricolagegrotesque/v9/3y9U6as8bTXq_nANBjzKo3Ie"
        "Zx8z6up5BeSl5jBNz_19PpbpMXuECpwUxJBOm_OJWiaaD30YfKfjZZoLvRviyM0.ttf",
    ),
    "mono-400": (
        "space-mono-400.ttf",
        "https://fonts.gstatic.com/s/spacemono/v17/i7dPIFZifjKcF5UAWdDRUEY.ttf",
    ),
}

# ── palette, from design/DESIGN.md §2 ────────────────────────────────────────
PAPER = "#FBFBF9"
PAPER_SHADE = "#F4F4F1"
# The field is the SHADE, not the base paper. Rendered on `--paper` (250) the
# tile's own ramp starts at 246 and its top two-thirds dissolved into the ground;
# only the bottom edge separated. On the shade (244) the tile is lighter than the
# field at the top and darker at the bottom, which is what a cushion tile is for.
FIELD = PAPER_SHADE
INK = "#17181A"
INK_SECONDARY = "#43464B"
PROOF = "#BE2323"          # oklch(52% 0.19 27), in gamut; 5.87:1 on --paper
RULE = "rgba(23,24,26,.10)"
RULE_STRONG = "rgba(23,24,26,.22)"

# ── copy ─────────────────────────────────────────────────────────────────────
# Every line is grounded in a file in this repo rather than written for the
# banner. The retired banner said `npx dossier-mcp`, which does not resolve, and
# called a four-backend engine Gemini-only.
WORDMARK = "dossier."                                    # DESIGN.md §6
INSTALL = "npx dossier-research-mcp"                     # package.json#name
TAGLINE = [
    "Give Claude the ability to do proper research.",    # packages/mcp/README.md
    "Durable background runs, spend control, citations you can check.",
]


# ── type ─────────────────────────────────────────────────────────────────────
class Face:
    """One font file, able to shape a string into SVG paths in font units."""

    def __init__(self, path: Path) -> None:
        import uharfbuzz as hb
        from fontTools.ttLib import TTFont

        self._hb = hb
        blob = hb.Blob.from_file_path(str(path))
        self._face = hb.Face(blob)
        self._font = hb.Font(self._face)
        self.upem = self._face.upem
        self._font.scale = (self.upem, self.upem)
        hb.ot_font_set_funcs(self._font)
        self._tt = TTFont(str(path))
        self._glyphs = self._tt.getGlyphSet()
        self._order = self._tt.getGlyphOrder()

    def shape(self, text: str, tracking_em: float = 0.0):
        """-> (glyphs, advance_in_font_units). One entry per glyph drawn."""
        buf = self._hb.Buffer()
        buf.add_str(text)
        buf.guess_segment_properties()
        self._hb.shape(self._font, buf)
        from fontTools.pens.svgPathPen import SVGPathPen

        out = []
        cursor = 0.0
        for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
            name = self._order[info.codepoint]
            pen = SVGPathPen(self._glyphs)
            self._glyphs[name].draw(pen)
            d = pen.getCommands()
            if d:
                out.append((d, cursor + pos.x_offset, pos.y_offset))
            cursor += pos.x_advance + tracking_em * self.upem
        return out, cursor


def run(face: Face, text: str, size: float, x: float, y: float, fill: str,
        tracking_em: float = 0.0, accent: str | None = None) -> tuple[str, float]:
    """A text run as outlined paths. -> (svg, advance in px).

    `accent` recolours the final glyph, which is how the wordmark's trailing full
    stop takes proof-red without shaping it as a separate run and losing the
    kerning between the `r` and the stop.
    """
    glyphs, advance = face.shape(text, tracking_em)
    scale = size / face.upem
    parts = [f'  <g transform="translate({x:.2f} {y:.2f}) scale({scale:.6f} {-scale:.6f})" fill="{fill}">']
    for i, (d, gx, gy) in enumerate(glyphs):
        colour = f' fill="{accent}"' if accent and i == len(glyphs) - 1 else ""
        move = f' transform="translate({gx:.0f} {gy:.0f})"' if (gx or gy) else ""
        parts.append(f'    <path{move}{colour} d="{d}"/>')
    parts.append("  </g>")
    return "\n".join(parts), advance * scale


def width(face: Face, text: str, size: float, tracking_em: float = 0.0) -> float:
    return face.shape(text, tracking_em)[1] * size / face.upem


# ── the mark, taken whole from the master ────────────────────────────────────
def icon_parts(prefix: str) -> tuple[str, str, str]:
    """-> (defs, body, squircle_d) from design/icon/icon.svg, ids prefixed.

    The master is 1024x1024 and its clip paths are userSpaceOnUse, so the body
    must be placed inside a transformed group for them to land correctly.
    """
    src = ICON_MASTER.read_text()
    defs = re.search(r"<defs>(.*?)</defs>", src, re.S)
    body = re.search(r'(<g clip-path="url\(#mask\)">.*</g>)\s*</svg>', src, re.S)
    squircle = re.search(r'<clipPath id="mask"><path d="([^"]+)"/></clipPath>', src)
    if not (defs and body and squircle):
        sys.exit(f"icon master at {ICON_MASTER} is not the shape this script parses")

    def rename(text: str) -> str:
        text = re.sub(r'id="([\w-]+)"', rf'id="{prefix}\1"', text)
        return re.sub(r"url\(#([\w-]+)\)", rf"url(#{prefix}\1)", text)

    return rename(defs.group(1)).strip(), rename(body.group(1)), squircle.group(1)


def tile(x: float, y: float, size: float, prefix: str) -> tuple[str, str]:
    """The shipped app icon at `size`, with a hairline instead of a shadow.

    DESIGN.md §4 puts elevation in borders, not shadows on resting elements. The
    tile keeps the master's own rim light and vignette, which is what gives it
    depth without one.
    """
    defs, body, squircle = icon_parts(prefix)
    s = size / 1024
    hairline_w = 4  # 4 * s at 288px is ~1.1 device px
    return defs, (
        f'  <g transform="translate({x} {y}) scale({s:.6f})">\n'
        f"{body}\n"
        f'    <path d="{squircle}" fill="none" stroke="{RULE_STRONG}" stroke-width="{hairline_w}"/>\n'
        f"  </g>"
    )


# ── compositions ─────────────────────────────────────────────────────────────
def compose(w: int, h: int, geom: dict, faces: dict[str, Face], tagline: list[str]) -> str:
    """One paper field, the icon tile left, the type column right.

    The accent budget (DESIGN.md §2) is spent inside the tile: the mark's triple
    intersection is the single proof-red FILL. The wordmark's trailing stop is
    proof-red text, which §2 exempts. Nothing else on the surface is red.
    """
    defs, mark = tile(geom["tile_x"], geom["tile_y"], geom["tile"], "i-")
    tx = geom["text_x"]
    body = [mark]

    word, _ = run(faces["sans-600"], WORDMARK, geom["wordmark"], tx, geom["wordmark_y"],
                  INK, tracking_em=-0.015, accent=PROOF)
    body.append(word)

    rule_y = geom["rule_y"]
    body.append(f'  <rect x="{tx}" y="{rule_y}" width="{geom["rule_w"]}" height="1" fill="{RULE_STRONG}"/>')

    # The install line as a mono chip: hairline elevation, paper-shade fill, and
    # ink-secondary type. It was proof-red on the retired banner; §6 holds that a
    # viewport showing the icon at size has already spent its accent.
    mono = faces["mono-400"]
    ms = geom["install"]
    mw = width(mono, INSTALL, ms)
    pad_x, pad_y = ms * 0.7, ms * 0.55
    chip_y = geom["install_y"] - ms * 0.78 - pad_y
    chip_h = ms * 1.12 + pad_y * 2
    body.append(
        f'  <rect x="{tx - pad_x:.1f}" y="{chip_y:.1f}" width="{mw + pad_x * 2:.1f}" '
        f'height="{chip_h:.1f}" rx="8" fill="{PAPER}" stroke="{RULE_STRONG}" stroke-width="1"/>'
    )
    body.append(run(mono, INSTALL, ms, tx, geom["install_y"], INK_SECONDARY)[0])

    for i, line in enumerate(tagline):
        body.append(run(faces["sans-400"], line, geom["tagline"],
                        tx, geom["tagline_y"] + i * geom["leading"], INK_SECONDARY)[0])

    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" '
        f'role="img" aria-label="Dossier: deep research as an MCP server">\n'
        f"  <title>Dossier</title>\n"
        f"  <desc>The corroboration mark on paper, beside the dossier. wordmark and "
        f"the install command.</desc>\n"
        f"  <defs>\n{defs}\n  </defs>\n"
        f'  <rect width="{w}" height="{h}" fill="{FIELD}"/>\n'
        + "\n".join(body)
        + "\n</svg>\n"
    )


# Vertical rhythm is set against the TILE's optical centre, not the canvas's: the
# tile is the heaviest object and the type column reads as low if it is merely
# canvas-centred. Banner tile spans 66..354, centre 210; the type block's own
# span (wordmark cap to tagline descender) is centred on that.
BANNER = dict(tile_x=88, tile_y=66, tile=288, text_x=448, rule_w=736,
              wordmark=76, wordmark_y=146, rule_y=178,
              install=23, install_y=234, tagline=24, tagline_y=294, leading=36)

SOCIAL = dict(tile_x=140, tile_y=140, tile=360, text_x=572, rule_w=568,
              wordmark=92, wordmark_y=286, rule_y=322,
              install=27, install_y=384, tagline=27, tagline_y=448, leading=42)


def rasterise(svg: Path, png: Path, w: int, h: int) -> None:
    subprocess.run(
        ["rsvg-convert", "-w", str(w), "-h", str(h), "-o", str(png), str(svg)],
        check=True,
    )
    print(f"  {png.relative_to(REPO)}  {w}x{h}  {png.stat().st_size // 1024} kB")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fetch", action="store_true", help="populate the font cache first")
    args = ap.parse_args()

    FONT_CACHE.mkdir(parents=True, exist_ok=True)
    if args.fetch:
        for name, url in FONTS.values():
            print(f"fetching {name}")
            urllib.request.urlretrieve(url, FONT_CACHE / name)  # noqa: S310 - fixed https URLs

    faces = {}
    for key, (name, _) in FONTS.items():
        path = FONT_CACHE / name
        if not path.exists():
            sys.exit(f"missing {path}\nrun: python3 {Path(__file__).name} --fetch")
        faces[key] = Face(path)

    banner_svg = compose(1280, 420, BANNER, faces, TAGLINE)
    social_svg = compose(1280, 640, SOCIAL, faces, TAGLINE[:1])

    # An SVG that still names a font is one this script failed to outline, and it
    # would render Helvetica everywhere the font is absent — which is everywhere.
    for label, svg in (("banner", banner_svg), ("social", social_svg)):
        for forbidden in ("font-family", "<text", "<image"):
            if forbidden in svg:
                sys.exit(f"{label} still contains {forbidden!r}")

    # banner.svg ships beside its rasters because the package already had one
    # there. The social card never had a vector source; it gets one here, in this
    # directory, so `packages/mcp/assets` gains no file the brief did not name.
    (OUT / "banner.svg").write_text(banner_svg)
    social_src = Path(__file__).parent / "social-preview.svg"
    social_src.write_text(social_svg)
    print(f"  {(OUT / 'banner.svg').relative_to(REPO)}")
    print(f"  {social_src.relative_to(REPO)}")

    rasterise(OUT / "banner.svg", OUT / "banner.png", 1280, 420)
    rasterise(OUT / "banner.svg", OUT / "banner@2x.png", 2560, 840)
    rasterise(social_src, OUT / "social-preview.png", 1280, 640)


if __name__ == "__main__":
    main()
