#!/usr/bin/env python3
"""Build the Dossier icon directions.

Geometry and material are named constants; this script emits the SVGs. Later
fidelity rounds are parameter edits here, never path surgery in the output.

Ground values are MEASURED from the 14 porcelain-register icons in the
create-mac-icon corpus (apple-2026), not taken from prose: those grounds ramp
from ~244 luminance at the top to ~217 at the bottom, a −26 delta. The skill's
written recipe (#FEFEFE→#F1F1F1, a −13 delta) is about half the real ramp, and
a tile built to it reads flat beside the real thing.

Each direction also emits a `-template` variant: monochrome, alpha only, for
the macOS menu bar (DESIGN.md §6). The rasters are emitted here too, so the
committed PNGs have a derivation in the tree rather than in someone's memory.
"""
import subprocess
from pathlib import Path

OUT = Path(__file__).parent
SQUIRCLE = (Path("/Users/lukerhodes/.claude/plugins/cache/fledgeling-plugins/"
                 "create-mac-icon/1.2.0/skills/create-mac-icon/assets/"
                 "squircle-path.txt").read_text().strip())

# ── palette, from design/DESIGN.md ───────────────────────────────────────────
PAPER        = "#FBFBF9"
GROUND_TOP   = "#F7F7F5"   # measured 246
GROUND_BOT   = "#DCDCD8"   # measured 219
INK          = "#17181A"
INK_SEC      = "#43464B"
INK_MUTED    = "#63676D"
PROOF        = "#BE2323"   # oklch(52% 0.19 27), in gamut; 5.87:1 on --paper
# `oklch(44% 0.18 27)` is OUT of sRGB gamut — its green channel is negative, so
# no hex resolves it and a browser gamut-maps it to ≈#9E000E. This value is a
# chosen darker companion to PROOF, not a conversion, which is why the comment
# marks it `≈` where PROOF's does not.
PROOF_DEEP   = "#A62E22"   # ≈ oklch(44% 0.18 27), gamut-mapped by hand


def shell(mid: str, fg: str = "", highlight: str = "", defs: str = "",
          title: str = "Dossier", desc: str = "") -> str:
    """Cushion tile + squircle mask + rim light + vignette. Grammar #1.

    Emitted as the four named layers the skill's #10 layer plan asks for, so the
    file maps 1:1 onto Icon Composer layers and `fidelity.py structure` can see
    them. The shipped master carried none of these groups and the structure gate
    hard-failed on it — the audit's #10 `pass` was a judgement about identity
    living in shape and value, which is a different claim from the file actually
    being layered.

      bg         the tile: ground ramp
      mid        the three planes — seating shadow, fills, outlines, blends
      fg         the finding — the proof-red triple intersection
      highlight  the tile's light — vignette and rim
    """
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024" role="img" aria-label="{title}">
  <title>{title}</title>
  <desc>{desc}</desc>
  <defs>
    <clipPath id="mask"><path d="{SQUIRCLE}"/></clipPath>
    <linearGradient id="ground" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="{GROUND_TOP}"/>
      <stop offset="1" stop-color="{GROUND_BOT}"/>
    </linearGradient>
    <radialGradient id="vignette" cx="50%" cy="38%" r="78%">
      <stop offset="0.55" stop-color="#000" stop-opacity="0"/>
      <stop offset="1" stop-color="#000" stop-opacity="0.07"/>
    </radialGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="0.95"/>
      <stop offset="0.4" stop-color="#fff" stop-opacity="0.15"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
    <filter id="cast" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="{INK}" flood-opacity="0.16"/>
    </filter>
{defs}
  </defs>
  <g clip-path="url(#mask)">
    <g id="bg">
      <rect width="1024" height="1024" fill="url(#ground)"/>
    </g>
    <g id="mid">
{mid}
    </g>
    <g id="fg">
{fg}
    </g>
    <g id="highlight">
{highlight}
      <rect width="1024" height="1024" fill="url(#vignette)"/>
      <path d="{SQUIRCLE}" fill="none" stroke="url(#rim)" stroke-width="3"/>
    </g>
  </g>
</svg>
'''


def template(body: str, title: str) -> str:
    """Menu-bar template image: one colour, alpha only. macOS tints it."""
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024" role="img" aria-label="{title} template">
  <title>{title} — menu bar template</title>
  <desc>Monochrome, alpha only. macOS inverts this against light and dark menu bars.</desc>
  <g fill="#000" stroke="#000">
{body}
  </g>
</svg>
'''


# ── A. The marked stack ──────────────────────────────────────────────────────
# Device #18 edge-bleed physicality + #20 one accent datum. A file you can find
# your way back into: sheets seen at the fore-edge, one index tab cut by the
# mask so the tile reads as a physical object.
SHEETS = [(212, 636, 600, 96), (188, 524, 648, 96), (164, 412, 696, 96)]

a_body = ['    <g filter="url(#cast)">']
for i, (x, y, w, h) in enumerate(SHEETS):
    fill = ["#FFFFFF", "#FBFBF9", "#F4F4F1"][i]
    a_body.append(f'      <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="14" '
                  f'fill="{fill}" stroke="{INK}" stroke-opacity="0.20" stroke-width="3"/>')
a_body.append('    </g>')
# the ruled content of the top sheet, sub-legible (grammar #8)
for j, ln in enumerate([(214, 470), (214, 380), (214, 300)]):
    a_body.append(f'      <rect x="{ln[0]}" y="{440 + j*26}" width="{ln[1]}" height="9" rx="4.5" '
                  f'fill="{INK}" fill-opacity="{0.55 - j*0.12:.2f}"/>')
# the marker: proof-red, bleeding off the right edge of the mask
a_fg = [f'    <path d="M812 372 H1024 V468 H812 L862 420 Z" fill="{PROOF}"/>',
        f'    <path d="M812 372 H900 V468 H812 L862 420 Z" fill="{PROOF_DEEP}" fill-opacity="0.55"/>']

A = shell("\n".join(a_body), fg="\n".join(a_fg), title="Dossier",
          desc="A file of sheets at the fore-edge with one proof-red index marker "
               "cut by the tile edge.")

a_tpl = []
for (x, y, w, h) in SHEETS:
    a_tpl.append(f'    <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="14" '
                 f'fill="none" stroke-width="34"/>')
a_tpl.append('    <path d="M812 372 H980 V468 H812 L858 420 Z"/>')
A_TPL = template("\n".join(a_tpl), "Dossier")


# ── B. Corroboration ─────────────────────────────────────────────────────────
# Device #21 overlap-as-identity. The product's own epistemics as geometry: a
# claim is supported where INDEPENDENT sources overlap, and support is counted
# in independent domains rather than in how many backends agreed. The triple
# overlap — and only the triple overlap — is proof-red.
R, CX, CY, SP = 208, 512, 500, 132
DISCS = [(CX, CY - SP), (CX - SP * 0.92, CY + SP * 0.62), (CX + SP * 0.92, CY + SP * 0.62)]

# ── B's material constants ───────────────────────────────────────────────────
# Every fidelity round is an edit to this block and to nothing else. Geometry
# above is fixed by DESIGN.md §6 and is out of scope for the loop.
DISC_FILL_OP   = 0.29   # flat ink wash inside each plane
DISC_STROKE_OP = 0.72
DISC_STROKE_W  = 12
BLEND_OP       = 0.22   # the authored pairwise multiply
RAMP_TOP_OP    = 0.17   # per-disc inner ramp, light at the top edge
RAMP_BOT_OP    = 0.60   # …deepening toward the lower edge
RIM_OP         = 0.55   # specular arc along each plane's upper edge
RIM_W          = 18
RIM_BLUR       = 8      # …softened: the reference edge is a gradient, not a stroke
AO_OP          = 0.80   # occlusion pooled under the cluster, on the tile
AO_BLUR        = 30
AO_DY          = 32     # …offset down: the light is above
CORE_GLOSS_OP  = 0.58   # the finding's own top light
CORE_DEEP_OP   = 0.10   # …and its lower body

b_defs = '''    <clipPath id="d0"><circle cx="512" cy="368" r="208"/></clipPath>
    <clipPath id="d1"><circle cx="390.6" cy="581.8" r="208"/></clipPath>
    <clipPath id="d2"><circle cx="633.4" cy="581.8" r="208"/></clipPath>'''

if RAMP_TOP_OP or RAMP_BOT_OP:
    b_defs += f'''
    <linearGradient id="discramp" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="{RAMP_TOP_OP}"/>
      <stop offset="0.42" stop-color="#fff" stop-opacity="0"/>
      <stop offset="0.58" stop-color="{INK}" stop-opacity="0"/>
      <stop offset="1" stop-color="{INK}" stop-opacity="{RAMP_BOT_OP}"/>
    </linearGradient>'''
if AO_OP:
    _ao_holes = "\n".join(f'      <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{R}" fill="#000"/>'
                          for (cx, cy) in DISCS)
    b_defs += f'''
    <filter id="ao" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="{AO_BLUR}"/>
    </filter>
    <mask id="aomask" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">
      <rect width="1024" height="1024" fill="#fff"/>
{_ao_holes}
    </mask>'''
if RIM_BLUR:
    b_defs += f'''
    <filter id="rimsoft" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="{RIM_BLUR}"/>
    </filter>'''

if CORE_GLOSS_OP or CORE_DEEP_OP:
    # Spanned across the core's OWN bounding box, computed from the circles
    # rather than borrowed from a disc's: a gradient sized to the disc puts its
    # whole usable range outside the 163px the core actually occupies, so the
    # constants read as "almost nothing" whatever they are set to.
    _core_top = DISCS[1][1] - (R ** 2 - ((DISCS[2][0] - DISCS[1][0]) / 2) ** 2) ** 0.5
    _core_bot = DISCS[0][1] + R
    b_defs += f'''
    <linearGradient id="coreshade" gradientUnits="userSpaceOnUse"
                    x1="{CX}" y1="{_core_top:.1f}" x2="{CX}" y2="{_core_bot:.1f}">
      <stop offset="0" stop-color="#fff" stop-opacity="{CORE_GLOSS_OP}"/>
      <stop offset="0.4" stop-color="#fff" stop-opacity="0"/>
      <stop offset="1" stop-color="{PROOF_DEEP}" stop-opacity="{CORE_DEEP_OP}"/>
    </linearGradient>'''

b_mid = []
# the cluster's own weight on the tile. Masked OUT of the discs' union: a cast
# shadow lands on the tile, and a translucent plane does not show you the shadow
# it is itself casting. Unmasked, it bled through all three 29%-opacity planes
# and darkened the object instead of seating it — the contact band improved and
# the whole-image error got worse, which is what gave the bug away.
if AO_OP:
    b_mid.append('    <g mask="url(#aomask)"><g filter="url(#ao)">')
    for (cx, cy) in DISCS:
        b_mid.append(f'      <circle cx="{cx:.1f}" cy="{cy + AO_DY:.1f}" r="{R - 10}" '
                     f'fill="{INK}" fill-opacity="{AO_OP}"/>')
    b_mid.append('    </g></g>')
b_mid.append('    <g filter="url(#cast)">')
for (cx, cy) in DISCS:
    b_mid.append(f'      <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{R}" fill="{INK}" '
                 f'fill-opacity="{DISC_FILL_OP}"/>')
b_mid.append('    </g>')
# the plane's own volume: light along its upper edge, deepening to its lower
if RAMP_TOP_OP or RAMP_BOT_OP:
    for i, (cx, cy) in enumerate(DISCS):
        b_mid.append(f'    <g clip-path="url(#d{i})"><rect x="{cx - R:.1f}" y="{cy - R:.1f}" '
                     f'width="{2 * R}" height="{2 * R}" fill="url(#discramp)"/></g>')
for (cx, cy) in DISCS:
    b_mid.append(f'    <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{R}" fill="none" '
                 f'stroke="{INK}" stroke-opacity="{DISC_STROKE_OP}" stroke-width="{DISC_STROKE_W}"/>')
# authored pairwise blend — grammar #5: overlaps darken rather than being baked
for a_, b_ in [("d0", "d1"), ("d0", "d2"), ("d1", "d2")]:
    b_mid.append(f'    <g clip-path="url(#{a_})"><g clip-path="url(#{b_})">'
                 f'<rect width="1024" height="1024" fill="{INK}" fill-opacity="{BLEND_OP}"/></g></g>')

# the corroborated core: all three, and only all three
b_fg = ['    <g clip-path="url(#d0)"><g clip-path="url(#d1)"><g clip-path="url(#d2)">'
        f'<rect width="1024" height="1024" fill="{PROOF}"/>'
        '</g></g></g>']
if CORE_GLOSS_OP or CORE_DEEP_OP:
    b_fg.append('    <g clip-path="url(#d0)"><g clip-path="url(#d1)"><g clip-path="url(#d2)">'
                f'<rect x="{CX - R}" y="{CY - R}" width="{2 * R}" height="{2 * R}" '
                'fill="url(#coreshade)"/></g></g></g>')

b_hl = []   # the tile's own light only; shell() adds the vignette and rim

# the plane's specular: a short arc on the upper edge only, never a full ring.
# It lives at the end of `mid`, above the blends and BELOW the finding: a
# specular belongs to the plane that carries it, and the triple intersection is
# above every plane. Drawn in `highlight` instead, the two lower discs' arcs cut
# white slashes across the proof-red core — which the gate ACCEPTed, because a
# similarity metric has no opinion about whether the accent is still a shape.
if RIM_OP:
    import math
    _ax = 0.80                      # arc half-width as a fraction of R…
    _ay = math.sqrt(1 - _ax ** 2)   # …and the y that puts its ends exactly on the circle
    _open = f'<g filter="url(#rimsoft)">' if RIM_BLUR else '<g>'
    b_mid.append(f'    {_open}')
    for (cx, cy) in DISCS:
        b_mid.append(f'      <path d="M {cx - R * _ax:.1f} {cy - R * _ay:.1f} '
                     f'A {R} {R} 0 0 1 {cx + R * _ax:.1f} {cy - R * _ay:.1f}" '
                     f'fill="none" stroke="#fff" stroke-opacity="{RIM_OP}" '
                     f'stroke-width="{RIM_W}" stroke-linecap="round"/>')
    b_mid.append('    </g>')

B = shell("\n".join(b_mid), fg="\n".join(b_fg), highlight="\n".join(b_hl), defs=b_defs,
          title="Dossier",
          desc="Three independent sources as overlapping planes; the region where all "
               "three agree is the proof-red finding.")

b_tpl = []
for (cx, cy) in DISCS:
    b_tpl.append(f'    <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{R}" fill="none" stroke-width="46"/>')
b_tpl.append('    <g clip-path="url(#t0)"><g clip-path="url(#t1)"><g clip-path="url(#t2)">'
             '<rect width="1024" height="1024"/></g></g></g>')
B_TPL = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024" role="img" aria-label="Dossier template">
  <title>Dossier — menu bar template</title>
  <desc>Monochrome, alpha only. macOS inverts this against light and dark menu bars.</desc>
  <defs>
    <clipPath id="t0"><circle cx="512" cy="368" r="208"/></clipPath>
    <clipPath id="t1"><circle cx="390.6" cy="581.8" r="208"/></clipPath>
    <clipPath id="t2"><circle cx="633.4" cy="581.8" r="208"/></clipPath>
  </defs>
  <g fill="#000" stroke="#000">
{chr(10).join(b_tpl)}
  </g>
</svg>
'''


# ── C. The registry rule ─────────────────────────────────────────────────────
# Device #20 data-as-glyph. The record reduced to its minimal pattern — ruled
# lines of varying measure — with one accent datum: the checked row.
RULES = [(300, 424, 0.85), (240, 424, 0.62), (368, 424, 0.62),
         (296, 424, 0.62), (208, 424, 0.62)]

c_body = ['    <g filter="url(#cast)">',
          f'      <rect x="228" y="252" width="568" height="520" rx="26" fill="#FFFFFF" '
          f'stroke="{INK}" stroke-opacity="0.18" stroke-width="3"/>',
          '    </g>']
c_fg = []
y = 330
for i, (w, x, op) in enumerate(RULES):
    if i == 2:
        c_fg.append(f'    <rect x="{x}" y="{y}" width="{w}" height="14" rx="7" fill="{PROOF}"/>')
        c_fg.append(f'    <circle cx="{x - 44}" cy="{y + 7}" r="17" fill="{PROOF}"/>')
    else:
        c_body.append(f'    <rect x="{x}" y="{y}" width="{w}" height="14" rx="7" '
                      f'fill="{INK}" fill-opacity="{op}"/>')
        c_body.append(f'    <circle cx="{x - 44}" cy="{y + 7}" r="17" fill="{INK}" fill-opacity="0.22"/>')
    y += 86

C = shell("\n".join(c_body), fg="\n".join(c_fg), title="Dossier",
          desc="The record as ruled lines, with one proof-red checked row.")

c_tpl = [f'    <rect x="228" y="252" width="568" height="520" rx="26" fill="none" stroke-width="40"/>']
y = 330
for i, (w, x, _) in enumerate(RULES[:4]):
    c_tpl.append(f'    <rect x="{x}" y="{y}" width="{w}" height="26" rx="13"/>')
    y += 106
C_TPL = template("\n".join(c_tpl), "Dossier")


for name, svg in [("direction-a-marked-stack", A), ("direction-a-marked-stack-template", A_TPL),
                  ("direction-b-corroboration", B), ("direction-b-corroboration-template", B_TPL),
                  ("direction-c-registry-rule", C), ("direction-c-registry-rule-template", C_TPL),
                  # the shipped master IS direction B. Emitting it here rather than
                  # copying it by hand is what makes a fidelity round a parameter
                  # edit: there is one place the geometry and material live.
                  ("icon", B), ("icon-template", B_TPL)]:
    (OUT / f"{name}.svg").write_text(svg)
    print(f"wrote {name}.svg")


# ── rasters ──────────────────────────────────────────────────────────────────
# The committed PNGs used to have no generator: their provenance was a
# remembered `rsvg-convert` incantation, so nothing in the tree said which sizes
# existed or which SVG each came from. That is the same defect class as a
# constant disagreeing with the comment beside it — a derivation you cannot
# check — and it is why the rasters kept the drifted red after the source moved.
#
# Same tool and same shape as `design/brand/build-brand.py`'s `rasterise()`.
RASTERS = [("icon", [16, 32, 64, 128, 256, 512, 1024]),
           ("icon-template", [16, 18, 32, 36])]


def rasterise(stem: str, size: int) -> None:
    src, png = OUT / f"{stem}.svg", OUT / f"{stem}-{size}.png"
    subprocess.run(["rsvg-convert", "-w", str(size), "-h", str(size),
                    "-o", str(png), str(src)], check=True)
    print(f"wrote {png.name}  {size}x{size}  {png.stat().st_size // 1024} kB")


for stem, sizes in RASTERS:
    for size in sizes:
        rasterise(stem, size)
