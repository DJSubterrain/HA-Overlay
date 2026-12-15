'use strict';
/*
 * Colours from a Home Assistant theme, turned into the app's own CSS variables.
 *
 * Home Assistant sends its themes as lists of CSS variables (primary-color, card-background-color…),
 * some of them pointing at others with var(--…), and some themes have light and dark modes. The app
 * is a dark app, so a theme's dark mode is used when it has one. A theme with only a light background
 * gives just its accent colour and corner rounding, so text stays readable.
 */

// App variable -> Home Assistant variables to try, in order.
const MAP = {
  '--accent': ['primary-color', 'accent-color'],
  '--bg': ['primary-background-color'],
  '--panel': ['card-background-color', 'ha-card-background', 'primary-background-color'],
  '--panel-2': ['secondary-background-color', 'ha-card-background', 'card-background-color'],
  '--text': ['primary-text-color'],
  '--muted': ['secondary-text-color'],
  '--line': ['divider-color'],
  '--radius': ['ha-card-border-radius'],
};

/** Resolve var(--x) and var(--x, fallback) against the theme itself. */
function resolve(vars, value, depth = 0) {
  if (typeof value !== 'string') return null;
  if (depth > 6) return null;
  let out = value.trim();
  let guard = 0;
  while (/var\(--/.test(out) && guard++ < 10) {
    const m = /var\(--([a-z0-9-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/i.exec(out);
    if (!m) break;
    const inner = vars[m[1]] != null ? resolve(vars, String(vars[m[1]]), depth + 1) : (m[2] ? m[2].trim() : null);
    if (inner == null) return null;
    out = out.slice(0, m.index) + inner + out.slice(m.index + m[0].length);
  }
  return /var\(/.test(out) ? null : out;
}

/** Rough lightness 0–1 of a CSS colour (hex, rgb/rgba); null if unknown. */
function lightness(c) {
  if (!c) return null;
  let r, g, b;
  const hex = /^#([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])/i.exec(c);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map((x) => x + x).join('') : hex[1];
    [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  } else {
    const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/i.exec(c);
    if (!m) return null;
    [r, g, b] = [m[1], m[2], m[3]].map(Number);
  }
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** A safe CSS value: colours and lengths only, nothing that could load or run anything. */
function safe(v) {
  return typeof v === 'string' && v.length < 120 && !/url\(|expression|[;{}<>@\\]/i.test(v) ? v : null;
}

/**
 * The app's variables for one theme.
 * @param theme  Home Assistant's theme object ({ var: value, modes?: { dark, light } })
 * @param keepAccent  keep the app's own accent colour
 * Returns { vars, note } – note explains anything left out.
 */
function varsFor(theme, keepAccent) {
  if (!theme || typeof theme !== 'object') return { vars: null, note: 'Theme not found' };
  const modes = theme.modes && typeof theme.modes === 'object' ? theme.modes : null;
  const base = { ...theme };
  delete base.modes;
  const vars = modes && modes.dark ? { ...base, ...modes.dark } : base;
  const out = {};
  for (const [appVar, names] of Object.entries(MAP)) {
    for (const n of names) {
      const v = safe(resolve(vars, vars[n] != null ? String(vars[n]) : null));
      if (v) { out[appVar] = v; break; }
    }
  }
  let note = '';
  const bgLight = lightness(out['--bg'] || out['--panel']);
  if (bgLight != null && bgLight > 0.5) {
    // A light-only theme: dark text on the app's dark windows wouldn't read, so take just the accent.
    for (const k of ['--bg', '--panel', '--panel-2', '--text', '--muted', '--line']) delete out[k];
    note = 'This theme has no dark mode, so only its accent colour and rounding are used.';
  }
  if (out['--line']) out['--line-2'] = out['--line'];
  if (keepAccent) delete out['--accent'];
  if (out['--radius'] && !/^\d+(\.\d+)?(px|rem|em)$/.test(out['--radius'])) delete out['--radius'];
  return { vars: Object.keys(out).length ? out : null, note };
}

module.exports = { varsFor, resolve, lightness };
