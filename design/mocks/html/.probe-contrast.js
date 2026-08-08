/**
 * A contrast probe that rasterises through a canvas and resolves each element's
 * OWN painted background.
 *
 * The two mistakes this exists to avoid are both recorded in DESIGN.md:
 *
 * 1. A probe that cannot parse `oklch()` reports every red-filled button as
 *    ~1.0:1 white-on-paper, because it fails to read the button's background
 *    and walks up to the page. Every colour here goes through a canvas, which
 *    rasterises whatever the browser understands — oklch included.
 * 2. Excluding a pair BY NAME is a filter that cannot fail on the pair it
 *    filters. It hid a genuine 3.95:1 dark failure through two sweeps. Nothing
 *    here is excluded by name; the only exclusions are structural (no text, or
 *    fully transparent).
 *
 * The negative control is not optional: a known-bad colour is injected and the
 * probe must report it before any clean result is believed.
 */
window.__probe = () => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const cache = new Map();
  const rgba = (value) => {
    if (cache.has(value)) return cache.get(value);
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    const out = { r, g, b, a: a / 255 };
    cache.set(value, out);
    return out;
  };

  const lum = ({ r, g, b }) => {
    const f = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };

  const ratio = (fg, bg) => {
    const a = lum(fg) + 0.05;
    const b = lum(bg) + 0.05;
    return a > b ? a / b : b / a;
  };

  /** The element's own painted background, composited up the ancestor chain. */
  const painted = (el) => {
    let node = el;
    const layers = [];
    while (node && node !== document.documentElement.parentNode) {
      const style = getComputedStyle(node);
      const colour = rgba(style.backgroundColor);
      if (colour.a > 0) {
        layers.push(colour);
        if (colour.a >= 1) break;
      }
      node = node.parentElement;
    }
    if (layers.length === 0) return { r: 255, g: 255, b: 255, a: 1 };
    // Composite from the bottom up.
    let out = layers[layers.length - 1];
    for (let i = layers.length - 2; i >= 0; i -= 1) {
      const top = layers[i];
      out = {
        r: top.r * top.a + out.r * (1 - top.a),
        g: top.g * top.a + out.g * (1 - top.a),
        b: top.b * top.a + out.b * (1 - top.a),
        a: 1,
      };
    }
    return out;
  };

  const results = [];
  for (const el of document.querySelectorAll('*')) {
    const text = [...el.childNodes]
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent.trim())
      .join(' ')
      .trim();
    if (text.length === 0) continue;

    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;

    const fg = rgba(style.color);
    if (fg.a === 0) continue;
    const bg = painted(el);
    const size = parseFloat(style.fontSize);
    const weight = Number(style.fontWeight) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const floor = large ? 3 : 4.5;
    const measured = ratio(fg, bg);

    results.push({
      tag: el.tagName.toLowerCase(),
      cls: el.className && typeof el.className === 'string' ? el.className : '',
      text: text.slice(0, 60),
      color: style.color,
      bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`,
      size,
      ratio: Number(measured.toFixed(2)),
      floor,
      pass: measured >= floor,
    });
  }

  return {
    theme: document.documentElement.getAttribute('data-theme') ?? 'light',
    examined: results.length,
    failures: results.filter((r) => !r.pass),
  };
};
