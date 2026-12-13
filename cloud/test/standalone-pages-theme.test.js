import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, '..', 'public');
const read = (f) => readFileSync(join(pub, f), 'utf8');

const stylesCss = read('styles.css');
const standaloneCss = read('standalone.css');
const PAGES = ['login.html', 'pair.html', 'consent.html'];

/**
 * The sign-in, pairing and consent pages are served outside the app shell
 * and theme themselves from standalone.css, which carries a copy of a subset
 * of the app's tokens. These tests keep that copy from drifting away from
 * styles.css, and keep colour literals from creeping back into the pages
 * (which is how they ended up permanently dark in the first place).
 */

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

// The declarations of the first rule whose selector (whitespace-collapsed)
// is exactly `selector`.
function block(css, selector) {
  const src = stripComments(css);
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1].replace(/\s+/g, ' ').trim() === selector) return m[2];
  }
  throw new Error(`no rule for ${selector}`);
}

function tokens(body) {
  const out = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const DARK = ':root, :root[data-theme="dark"]';
const LIGHT = ':root[data-theme="light"]';
const NOJS_LIGHT = ':root:not([data-theme])';

test('every theme token in standalone.css matches styles.css for the same theme', () => {
  for (const sel of [DARK, LIGHT]) {
    const app = tokens(block(stylesCss, sel));
    const mine = tokens(block(standaloneCss, sel));
    assert.ok(Object.keys(mine).length > 10, `${sel} block in standalone.css looks empty`);
    for (const [name, value] of Object.entries(mine)) {
      assert.ok(name in app, `${name} (${sel}) is not an app token in styles.css`);
      assert.equal(value, app[name], `${name} (${sel}) differs from styles.css`);
    }
  }
});

test('the no-JavaScript light fallback is the same as the light block', () => {
  assert.deepEqual(tokens(block(standaloneCss, NOJS_LIGHT)), tokens(block(standaloneCss, LIGHT)));
  assert.match(standaloneCss, /@media \(prefers-color-scheme: light\)\s*\{\s*:root:not\(\[data-theme\]\)/);
});

test('focus ring tokens use the app names and values', () => {
  const mine = tokens(block(standaloneCss, ':root'));
  assert.deepEqual(mine, {
    '--focus-ring-width': '2px',
    '--focus-ring-offset': '3px',
    '--focus-ring-color': 'var(--accent-hex)',
  });
  // styles.css may not carry these yet; once it does they must agree.
  const app = tokens(stripComments(stylesCss));
  for (const [name, value] of Object.entries(mine)) {
    if (name in app) assert.equal(app[name], value, `${name} differs from styles.css`);
  }
});

for (const page of PAGES) {
  const html = read(page);
  const head = html.slice(0, html.indexOf('</head>'));

  test(`${page} sets the app theme before its stylesheet loads`, () => {
    const boot = head.indexOf("localStorage.getItem('tc-app-theme')");
    const link = head.indexOf('<link rel="stylesheet" href="standalone.css">');
    assert.ok(boot > -1, 'no theme boot script in <head>');
    assert.ok(link > -1, 'standalone.css is not linked');
    assert.ok(boot < link, 'theme must be set before the stylesheet');
    assert.doesNotMatch(head, /href="styles\.css"/, 'the app stylesheet is not meant for these pages');
  });

  test(`${page} has no colour literals outside the allowlist`, () => {
    // Allowed, because they are brand artwork that looks the same in both
    // themes:
    //   - inline <svg> markup: the 49Agents mark (white strokes) and the
    //     Google "G" (Google's own four colours);
    //   - the .logo-icon rules: the black app-icon tile with its cyan rim.
    // The GitHub and Google buttons themselves are built from tokens.
    const ALLOWED_SELECTORS = new Set(['.logo-icon']);
    const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(\s*[\d.]/i;

    const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => stripComments(m[1])).join('\n');
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = m[1].replace(/\s+/g, ' ').trim();
      if (ALLOWED_SELECTORS.has(selector)) continue;
      assert.doesNotMatch(m[2], LITERAL, `colour literal in "${selector}"`);
    }

    const markup = html
      .replace(/<style>[\s\S]*?<\/style>/g, '')
      .replace(/<script[\s\S]*?<\/script>/g, '')
      .replace(/<svg[\s\S]*?<\/svg>/g, '');
    assert.doesNotMatch(markup, LITERAL, 'colour literal in markup');
  });
}
