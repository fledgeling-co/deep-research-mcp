// Generates tokens.css from src/tokens.mjs. `--check` regenerates in memory and
// fails on drift — wired into the turbo gate so a hand-edit can't survive a push.
//
// Colour custom properties are emitted FLAT (`--paper`, `--ink-muted`, `--proof`)
// rather than group-prefixed, because DESIGN.md and all six mocks in
// design/mocks/html/ already name them that way. The mocks are the design
// contract; renaming their tokens here would mean every surface is built against
// a vocabulary its own mock does not use.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { light, dark, font, text, space, radius, motion } from './src/tokens.mjs';

/**
 * The two schemes must define exactly the same tokens. A token present in light
 * and missing from dark renders as the light value on a dark ground — which is
 * invisible in review and unreadable in use.
 */
function assertSchemesMatch() {
  const lightKeys = Object.keys(light).sort();
  const darkKeys = Object.keys(dark).sort();
  const onlyLight = lightKeys.filter((k) => !darkKeys.includes(k));
  const onlyDark = darkKeys.filter((k) => !lightKeys.includes(k));
  if (onlyLight.length > 0 || onlyDark.length > 0) {
    console.error(
      'light and dark define different tokens.\n' +
        `  only in light: ${onlyLight.join(', ') || '(none)'}\n` +
        `  only in dark:  ${onlyDark.join(', ') || '(none)'}`,
    );
    process.exit(1);
  }
}

const declarations = (entries, prefix = '', indent = '  ') =>
  Object.entries(entries).map(([name, value]) => `${indent}--${prefix}${name}: ${value};`);

function render() {
  assertSchemesMatch();

  const scale = [
    ...declarations(font),
    ...declarations(text, 'text-'),
    ...declarations(space, 'space-'),
    ...declarations(radius, 'radius-'),
    // motion's keys are already full property names, so it takes no prefix.
    ...declarations(motion),
  ];

  return [
    '/* GENERATED from src/tokens.mjs — do not hand-edit (BP §22). */',
    '',
    ':root {',
    ...declarations(light),
    '',
    ...scale,
    '}',
    '',
    '/* The default is "follow the system". An explicit [data-theme="light"] must',
    '   still win here, so the media block is guarded rather than bare. */',
    '@media (prefers-color-scheme: dark) {',
    '  :root:not([data-theme="light"]) {',
    ...declarations(dark, '', '    '),
    '  }',
    '}',
    '',
    '/* An explicit choice wins in both directions. */',
    '[data-theme="dark"] {',
    ...declarations(dark),
    '}',
    '',
  ].join('\n');
}

const css = render();

if (process.argv.includes('--check')) {
  const current = existsSync('tokens.css') ? readFileSync('tokens.css', 'utf8') : '';
  if (current !== css) {
    console.error('tokens.css is out of date with src/tokens.mjs — run: pnpm --filter @dossier/design-tokens build');
    process.exit(1);
  }
  console.log('tokens.css is in sync');
} else {
  writeFileSync('tokens.css', css);
  console.log('wrote tokens.css');
}
