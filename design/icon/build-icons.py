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
the macOS menu bar (DESIGN.md §6).
"""
from pathlib import Path

OUT = Path(__file__).parent
SQUIRCLE = (Path("/Users/lukerhodes/.claude/plugins/cache/fledgeling-plugins/"
                 "create-mac-icon/1.1.0/skills/create-mac-icon/assets/"
                 "squircle-path.txt").read_text().strip())

# ── palette, from design/DESIGN.md ───────────────────────────────────────────
PAPER        = "#FBFBF9"
GROUND_TOP   = "#F7F7F5"   # measured 246
GROUND_BOT   = "#DCDCD8"   # measured 219
INK          = "#17181A"
INK_SEC      = "#43464B"
INK_MUTED    = "#6E7278"
PROOF        = "#C43A2B"   # oklch(52% 0.19 27)
PROOF_DEEP   = "#A62E22"   # oklch(44% 0.18 27)


def shell(body: str, defs: str = "", title: str = "Dossier", desc: str = "") -> str:
    """Cushion tile + squircle mask + rim light + vignette. Grammar #1."""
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
    <rect width="1024" height="1024" fill="url(#ground)"/>
{body}
    <rect width="1024" height="1024" fill="url(#vignette)"/>
    <path d="{SQUIRCLE}" fill="none" stroke="url(#rim)" stroke-width="3"/>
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
a_body.append(f'    <path d="M812 372 H1024 V468 H812 L862 420 Z" fill="{PROOF}"/>')
a_body.append(f'    <path d="M812 372 H900 V468 H812 L862 420 Z" fill="{PROOF_DEEP}" fill-opacity="0.55"/>')

A = shell("\n".join(a_body), title="Dossier",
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

b_defs = '''    <clipPath id="d0"><circle cx="512" cy="368" r="208"/></clipPath>
    <clipPath id="d1"><circle cx="390.6" cy="581.8" r="208"/></clipPath>
    <clipPath id="d2"><circle cx="633.4" cy="581.8" r="208"/></clipPath>'''

b_body = ['    <g filter="url(#cast)">']
for (cx, cy) in DISCS:
    b_body.append(f'      <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{R}" fill="{INK}" fill-opacity="0.13"/>')
b_body.append('    </g>')
for (cx, cy) in DISCS:
    b_body.append(f'    <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{R}" fill="none" '
                  f'stroke="{INK}" stroke-opacity="0.72" stroke-width="12"/>')
# authored pairwise blend — grammar #5: overlaps darken rather than being baked
for a_, b_ in [("d0", "d1"), ("d0", "d2"), ("d1", "d2")]:
    b_body.append(f'    <g clip-path="url(#{a_})"><g clip-path="url(#{b_})">'
                  f'<rect width="1024" height="1024" fill="{INK}" fill-opacity="0.16"/></g></g>')
# the corroborated core: all three, and only all three
b_body.append('    <g clip-path="url(#d0)"><g clip-path="url(#d1)"><g clip-path="url(#d2)">'
              f'<rect width="1024" height="1024" fill="{PROOF}"/>'
              '</g></g></g>')

B = shell("\n".join(b_body), defs=b_defs, title="Dossier",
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
y = 330
for i, (w, x, op) in enumerate(RULES):
    if i == 2:
        c_body.append(f'    <rect x="{x}" y="{y}" width="{w}" height="14" rx="7" fill="{PROOF}"/>')
        c_body.append(f'    <circle cx="{x - 44}" cy="{y + 7}" r="17" fill="{PROOF}"/>')
    else:
        c_body.append(f'    <rect x="{x}" y="{y}" width="{w}" height="14" rx="7" '
                      f'fill="{INK}" fill-opacity="{op}"/>')
        c_body.append(f'    <circle cx="{x - 44}" cy="{y + 7}" r="17" fill="{INK}" fill-opacity="0.22"/>')
    y += 86

C = shell("\n".join(c_body), title="Dossier",
          desc="The record as ruled lines, with one proof-red checked row.")

c_tpl = [f'    <rect x="228" y="252" width="568" height="520" rx="26" fill="none" stroke-width="40"/>']
y = 330
for i, (w, x, _) in enumerate(RULES[:4]):
    c_tpl.append(f'    <rect x="{x}" y="{y}" width="{w}" height="26" rx="13"/>')
    y += 106
C_TPL = template("\n".join(c_tpl), "Dossier")


for name, svg in [("direction-a-marked-stack", A), ("direction-a-marked-stack-template", A_TPL),
                  ("direction-b-corroboration", B), ("direction-b-corroboration-template", B_TPL),
                  ("direction-c-registry-rule", C), ("direction-c-registry-rule-template", C_TPL)]:
    (OUT / f"{name}.svg").write_text(svg)
    print(f"wrote {name}.svg")
