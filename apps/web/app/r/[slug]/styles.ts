/**
 * The published report document's stylesheet, as one inlined string.
 *
 * Token values are declared ONCE at `:root` from `design/DESIGN.md` §2 and
 * every rule below reads them through `var(--*)`. This page is a Route Handler
 * rendering to a string, so it does not inherit `app/globals.css` — which is
 * currently a reset with a TODO and carries none of these tokens anyway.
 *
 * §10 Web: the published report pages are the one surface where the marketing
 * site's squared, hard-edged treatment belongs, because they are documents. So
 * `border-radius: 0` throughout, matching the mock's `.doc` overrides.
 *
 * The accent budget is spent by not spending it: there is no proof-red fill
 * anywhere on this viewport. `--info` appears on the citation numerals and the
 * source-type chip and nowhere else, which is exactly the provenance-only role
 * §2's Dossier delta gives it.
 */
export const reportStyles = `
:root {
  --paper: #FBFBF9;
  --paper-shade: #F4F4F1;
  --paper-deep: #ECECE8;
  --ink: #17181A;
  --ink-secondary: #43464B;
  --ink-muted: #63676D;
  --ink-faint: #63676D;
  --rule: rgba(23, 24, 26, .10);
  --rule-strong: rgba(23, 24, 26, .22);
  --ok: #1F7A4D;
  --ok-wash: #E8F3ED;
  --warn: #9A6A15;
  --warn-wash: #F8F0DD;
  --warn-ink: #7C540C;
  --info: #2B5A9E;
  --info-wash: #E9EFF8;
  --info-ink: #1F4880;
  --hilite: oklch(92% 0.12 95);
  --hilite-edge: oklch(70% 0.13 85);
  --sans: "Bricolage Grotesque", "Albert Sans", ui-sans-serif, system-ui, sans-serif;
  --mono: "Space Mono", ui-monospace, Menlo, monospace;
  --reading: "Newsreader", ui-serif, Georgia, serif;
}

/* The dark scheme follows the system: this document has no JavaScript and so no
   theme toggle. Values are DESIGN.md §2's dark block verbatim. Recorded honestly:
   ORCHESTRATOR.md notes the dark scheme has never been rendered on any surface
   and its tokens are inherited rather than measured — DOS-a11y-verification owns
   confirming them. */
@media (prefers-color-scheme: dark) {
  :root {
    --paper: #131416;
    --paper-shade: #1B1C1F;
    --paper-deep: #222327;
    --ink: #ECEDEE;
    --ink-secondary: #B9BCC0;
    --ink-muted: #8B8F95;
    /* #8A8E94, not the #7C8085 this file first carried. The dark scheme was
       rendered for the first time on 8 August 2026 and was broken: #7C8085
       measured 4.29 on dark --paper-shade and 3.95 on --paper-deep. DESIGN.md
       §2 now carries the corrected value and this follows it. */
    --ink-faint: #8A8E94;
    --rule: rgba(236, 237, 238, .12);
    --rule-strong: rgba(236, 237, 238, .24);
    --ok: #4FB07E;
    --ok-wash: #17281F;
    --warn: #C79A45;
    --warn-wash: #2A2313;
    /* In dark the *-ink tokens equal their base semantic colour: the light-mode
       problem they exist to solve — a semantic colour sized for borders being
       too light as text on its own wash — inverts. Carrying the light browns
       here measured 1.79–2.32 on the dark washes.
       No --error* pair in either block: this surface has no error state. The
       unavailable notices are statements rather than alarms and use the plain
       and warn chips, so declaring --error only here would put a token's sole
       definition inside a media query — which is how a value ends up undefined
       in the other scheme. */
    --warn-ink: #C79A45;
    --info: #7CA6DE;
    --info-wash: #16202E;
    --info-ink: #7CA6DE;
    --hilite: oklch(38% 0.09 95);
    --hilite-edge: oklch(60% 0.11 85);
  }
}

*, *::before, *::after { box-sizing: border-box; }

html {
  background: var(--paper);
  color: var(--ink);
  -webkit-text-size-adjust: 100%;
}

body {
  margin: 0;
  background: var(--paper);
  font-family: var(--sans);
  font-size: 15px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}

.sheet { max-width: 1080px; margin: 0 auto; padding: 44px 56px 96px; }

/* ---- chrome ------------------------------------------------------------- */

.lab {
  font-family: var(--mono);
  font-size: 11px;
  letter-spacing: .08em;
  text-transform: uppercase;
  color: var(--ink-faint);
}

.masthead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 26px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--rule-strong);
}

.downloads { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }

.btn {
  font-family: var(--sans);
  font-size: 13.5px;
  /* Stated, not inherited. Three of these controls are anchors and one is a
     button element, which takes line-height normal from the UA rather than the
     body's 1.45 — measured as a 38px link beside a 36px button, one pixel out
     of line, in a row of four. (No backticks in this file: it is one template
     literal, and a backtick here ends the stylesheet mid-rule.) */
  line-height: 1.45;
  border-radius: 0;
  padding: 8px 16px;
  min-height: 36px;
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--rule-strong);
  background: var(--paper-deep);
  color: var(--ink);
  text-decoration: none;
  cursor: pointer;
}

.btn:hover { background: var(--paper-shade); }
.btn:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }

/* The zip-by-email control is a form, because this page ships no JavaScript.
   The form is a layout no-op inside .downloads so the button sits in the same
   row as the three download links rather than starting a new one. */
.export { display: contents; }

/* ---- the two columns ---------------------------------------------------- */

.columns { display: grid; grid-template-columns: 1fr 250px; gap: 40px; align-items: start; }

@media (max-width: 900px) {
  .sheet { padding: 32px 22px 72px; }
  .columns { grid-template-columns: 1fr; gap: 32px; }
}

/* ---- the reading register ----------------------------------------------- */

.read {
  font-family: var(--reading);
  font-size: 17px;
  line-height: 1.62;
  max-width: 68ch;
  text-wrap: pretty;
}

.read h1, .read h2, .read h3, .read h4 {
  font-family: var(--reading);
  font-weight: 500;
  letter-spacing: 0;
  margin: 30px 0 10px;
}

.read > h1:first-child, .read > h2:first-child { margin-top: 0; }
.read h1 { font-size: 32px; }
.read h2 { font-size: 25px; }
.read h3 { font-size: 20px; }
.read h4 { font-size: 17px; }
.read p { margin: 0 0 15px; }
.read ul, .read ol { margin: 0 0 15px; padding-left: 24px; }
.read li { margin: 0 0 6px; }

.read blockquote {
  margin: 0 0 15px;
  padding: 0 0 0 16px;
  /* The left margin is reserved for annotation marks (§4), which is what a
     quotation rule reads as on a proof desk. */
  border-left: 2px solid var(--rule-strong);
  color: var(--ink-secondary);
}

.read a { color: var(--ink); text-decoration: underline; text-underline-offset: 2px; }

/* Numbers are mono, everywhere (§3). */
.read code, .read pre { font-family: var(--mono); font-size: 13.5px; }
.read code { background: var(--paper-shade); padding: 1px 5px; }
.read pre {
  background: var(--paper-shade);
  border: 1px solid var(--rule);
  padding: 12px 14px;
  overflow-x: auto;
  line-height: 1.6;
}
.read pre code { background: none; padding: 0; }

.read table { border-collapse: collapse; width: 100%; margin: 0 0 15px; font-size: 15px; }
.read th, .read td { border-bottom: 1px solid var(--rule); padding: 8px 10px; text-align: left; }
.read th { font-family: var(--sans); font-size: 13.5px; font-weight: 600; }

.read mark { background: var(--hilite); box-shadow: 0 2px 0 var(--hilite-edge); color: var(--ink); }
.read img { max-width: 100%; height: auto; }
.read hr { border: none; border-top: 1px solid var(--rule); margin: 26px 0; }

.standfirst {
  font-family: var(--reading);
  font-size: 20px;
  line-height: 1.5;
  color: var(--ink-secondary);
  margin: 0 0 22px;
  max-width: 68ch;
}

.title {
  font-family: var(--reading);
  font-weight: 500;
  font-size: 32px;
  line-height: 1.2;
  letter-spacing: 0;
  margin: 0 0 10px;
}

/* ---- the sources rail --------------------------------------------------- */

.rail { font-size: 13.5px; line-height: 1.7; }
.rail .lab { display: block; margin-bottom: 10px; }
.source { display: flex; gap: 8px; margin-bottom: 11px; }

/* Provenance, and only provenance. */
.source .n { font-family: var(--mono); font-size: 11.5px; color: var(--info); }

.chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: .04em;
  text-transform: uppercase;
  padding: 2px 8px;
  border-radius: 0;
  border: 1px solid var(--rule-strong);
  color: var(--ink-secondary);
}

.chip-ok { color: var(--ok); border-color: var(--ok); background: var(--ok-wash); }
.chip-warn { color: var(--warn-ink); border-color: var(--warn); background: var(--warn-wash); }

.caveat {
  margin-top: 18px;
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--ink-faint);
}

/* ---- the unavailable states --------------------------------------------- */

.notice { max-width: 62ch; margin: 0 auto; padding: 64px 0; }
.notice .lab { display: block; margin-bottom: 12px; }
.notice h1 { font-family: var(--sans); font-weight: 500; font-size: 20px; margin: 9px 0 5px; }
.notice p { font-size: 13.5px; color: var(--ink-secondary); margin: 0 0 14px; max-width: 62ch; }
.notice .status { font-family: var(--mono); font-size: 11.5px; color: var(--ink-faint); margin: 0 0 16px; }

.wordmark { font-weight: 600; font-size: 17px; letter-spacing: -.015em; }
.footer {
  margin-top: 48px;
  padding-top: 14px;
  border-top: 1px solid var(--rule);
  display: flex;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
`;
