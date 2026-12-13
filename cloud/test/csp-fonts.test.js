import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const cloud = join(here, '..');
const publicDir = join(cloud, 'public');
const indexJs = readFileSync(join(cloud, 'src/index.js'), 'utf8');

/**
 * The Content-Security-Policy and the pages it governs live in different
 * files, so nothing stops one drifting from the other. That is how every
 * typeface in the app came to be blocked: the pages link Google Fonts, the
 * policy never listed it, and a blocked stylesheet fails silently into the
 * fallback font stack rather than into an error anyone sees.
 */

function directive(name) {
  const match = indexJs.match(new RegExp(`${name}:\\s*\\[([^\\]]*)\\]`));
  assert.ok(match, `${name} directive not found in src/index.js`);
  return match[1];
}

const pages = readdirSync(publicDir).filter((f) => f.endsWith('.html'));

test('every external stylesheet a page links is allowed by style-src', () => {
  const styleSrc = directive('styleSrc');
  let checked = 0;
  for (const page of pages) {
    const html = readFileSync(join(publicDir, page), 'utf8');
    for (const [tag] of html.matchAll(/<link\b[^>]*>/g)) {
      if (!/rel="stylesheet"/.test(tag)) continue;
      const href = tag.match(/href="(https?:\/\/[^"]+)"/);
      if (!href) continue;
      const origin = new URL(href[1]).origin;
      assert.ok(styleSrc.includes(`"${origin}"`), `${page} links a stylesheet from ${origin}, which style-src blocks`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'expected at least one external stylesheet to check');
});

test('font files named by the Google Fonts stylesheet are allowed by font-src', () => {
  const usesGoogleFonts = pages.some((page) =>
    readFileSync(join(publicDir, page), 'utf8').includes('https://fonts.googleapis.com/css2'));
  assert.ok(usesGoogleFonts, 'no page links Google Fonts any more; this test and the CSP entries can go');
  assert.ok(directive('fontSrc').includes('"https://fonts.gstatic.com"'));
});
