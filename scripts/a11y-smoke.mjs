#!/usr/bin/env node
// Accessibility rules the page shell must keep (2026-12-22). Offline:
//   * every text colour token reads at 4.5:1 or better (WCAG AA) on every
//     surface, and on its own soft tint, in both themes;
//   * the sidebar is a list of page links for a screen reader, not a tab
//     strip whose tabs sit inside folding groups;
//   * a control whose visible text says something is not renamed by a label
//     that hides that text.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { renderHtml } from './render/html.mjs';
import { renderStylesCss } from './render/styles-css.mjs';
import { SITE_SECTIONS } from './render/site-map.mjs';

let checks = 0;
const ok = (cond, message) => { assert.ok(cond, message); checks++; };

// ── Contrast of the colour tokens ─────────────────────────────────────────
const css = renderStylesCss();
function tokens(selector) {
  const at = css.indexOf(selector);
  assert.ok(at >= 0, 'theme block not found: ' + selector);
  const body = css.slice(at, css.indexOf('\n}', at));
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+):(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1], m[2]]));
}
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lum = (c) => c.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const over = (top, share, under) => top.map((v, i) => v * share + under[i] * (1 - share));
const TEXT = ['--text', '--text-strong', '--muted', '--muted-strong', '--accent', '--accent-strong', '--pos', '--neg', '--warn', '--info', '--violet'];
const TINTED = ['--accent', '--pos', '--neg', '--warn', '--info', '--violet'];
const SURFACES = ['--bg', '--surface', '--surface-2'];
const dark = tokens(':root {');
for (const [theme, set] of [['dark', dark], ['light', { ...dark, ...tokens(':root[data-theme="light"] {') }]]) {
  for (const s of SURFACES) for (const t of TEXT) {
    ok(set[s] && set[t], theme + ' theme is missing ' + (set[s] ? t : s));
    const plain = contrast(rgb(set[t]), rgb(set[s]));
    ok(plain >= 4.5, theme + ' ' + t + ' on ' + s + ' reads at ' + plain.toFixed(2) + ':1');
    if (!TINTED.includes(t)) continue;
    const tinted = contrast(rgb(set[t]), over(rgb(set[t]), 0.1, rgb(set[s])));
    ok(tinted >= 4.5, theme + ' ' + t + ' on its own tint over ' + s + ' reads at ' + tinted.toFixed(2) + ':1');
  }
  const button = contrast(rgb(set['--accent-fg']), rgb(set['--accent']));
  ok(button >= 4.5, theme + ' button text on the accent reads at ' + button.toFixed(2) + ':1');
}

// ── Sidebar and labels ────────────────────────────────────────────────────
const temp = await mkdtemp(resolve(tmpdir(), 'stonks-a11y-'));
try {
  const html = renderHtml({ symbols: [], builtAt: 'test', builtAtIso: '2026-12-22T00:00:00.000Z', renderedAtIso: '2026-12-22T00:00:00.000Z', dataDir: temp });
  const nav = html.match(/<nav class="page-tabs"[\s\S]*?<\/nav>/)?.[0] || '';
  ok(nav.includes('aria-label="Pages"'), 'the sidebar has a name');
  ok(!/role="tab(list)?"/.test(nav), 'sidebar entries are page buttons, not tabs');
  ok(!/aria-selected/.test(nav), 'the open page is marked with aria-current');
  ok((nav.match(/aria-current="page"/g) || []).length === 1, 'one page starts as the current one');
  const pages = SITE_SECTIONS.flatMap((s) => s.items.map((i) => i.id));
  for (const id of pages) ok(nav.includes('data-page-tab="' + id + '"'), 'the sidebar lists ' + id);
  for (const m of html.matchAll(/id="page-pane-([a-z0-9-]+)"[^>]*>/g)) {
    ok(!m[0].includes('role="tabpanel"'), m[1] + ' is a page region, not a tab panel');
  }
  const word = (s) => s.replace(/<[^>]*(aria-hidden="true")[^>]*>[\s\S]*?<\/[a-z]+>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().toLowerCase();
  for (const m of html.matchAll(/<button\b([^>]*class="landing-(?:glance-tile|quick-card)"[^>]*)>([\s\S]*?)<\/button>/g)) {
    ok(!/aria-label=/.test(m[1]), 'a Home tile reads out its value: ' + word(m[2]).slice(0, 60));
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
console.log('a11y smoke passed: ' + checks + ' checks');
