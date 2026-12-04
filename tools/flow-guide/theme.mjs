// Reads the Bestie colour tokens from packages/ui/src/theme.css at build time (the only file allowed to hold colour values),
// so the flow document always follows the app's theme. `mix()` blends two token colours for the lanes that have no token of
// their own (e.g. waiter = emerald + blue).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readTokens(root) {
  const css = readFileSync(join(root, 'packages/ui/src/theme.css'), 'utf8');
  const block = css.slice(css.indexOf(':root'), css.indexOf('}', css.indexOf(':root')));
  const tokens = {};
  for (const m of block.matchAll(/--bp-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b/g)) tokens[m[1]] = m[2];
  const need = ['primary', 'navy', 'ink', 'muted', 'bg', 'surface', 'line', 'gold', 'gold-ink'];
  for (const n of need) if (!tokens[n]) throw new Error(`theme.css has no --bp-${n}`);
  return tokens;
}

const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgb2hex = (c) =>
  '#' +
  c
    .map((v) =>
      Math.round(Math.max(0, Math.min(255, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');

/** Blend colour a with colour b: `t` = share of b (0 = a, 1 = b). */
export function mix(a, b, t) {
  const x = hex2rgb(a);
  const y = hex2rgb(b);
  return rgb2hex(x.map((v, i) => v * (1 - t) + y[i] * t));
}

/** WCAG relative luminance contrast, used to pick white or ink text on a lane colour. */
export function contrast(a, b) {
  const lum = (h) => {
    const [r, g, bl] = hex2rgb(h).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [l1, l2] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (l1 + 0.05) / (l2 + 0.05);
}
