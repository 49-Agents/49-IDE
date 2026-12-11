import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, '..', 'public');

/**
 * The server's CSP (helmet in src/index.js) allows inline <script> blocks but
 * leaves helmet's default `script-src-attr 'none'` in place, so the browser
 * refuses to run any inline event-handler attribute such as onclick="...".
 * The click does nothing and the only trace is a console error; that is how
 * the Approve and Deny buttons on /pair stayed dead. Handlers on the served
 * pages have to be attached with addEventListener from script instead.
 *
 * The pattern looks for an `on<name>=` attribute inside something shaped like
 * a tag, which covers markup written directly in the HTML and markup built in
 * a template string inside the page's script, without matching the word "on"
 * in text or property assignments like `el.onclick =`.
 */
const INLINE_HANDLER = /<[a-zA-Z][^<>]*?\son[a-z]+\s*=(?!=)/g;

const pages = readdirSync(publicDir).filter(f => f.endsWith('.html'));

test('the served pages are found', () => {
  assert.ok(pages.includes('pair.html'));
  assert.ok(pages.includes('tutorial.html'));
});

for (const page of pages) {
  test(`${page} has no inline event-handler attributes`, () => {
    const html = readFileSync(join(publicDir, page), 'utf8');
    const hits = [...html.matchAll(INLINE_HANDLER)].map(m => {
      const line = html.slice(0, m.index).split('\n').length;
      return `${page}:${line}: ${m[0].trim().slice(0, 80)}`;
    });
    assert.deepEqual(hits, [], 'blocked by script-src-attr \'none\'; use addEventListener');
  });
}

test('the pattern catches handlers and ignores lookalikes', () => {
  const matches = (s) => (s.match(INLINE_HANDLER) || []).length;
  assert.equal(matches('<button class="b" onclick="go()">Go</button>'), 1);
  assert.equal(matches('<img\n  src="x.png"\n  onerror="hide(this)">'), 1);
  assert.equal(matches('<p>Click on the button to carry on.</p>'), 0);
  assert.equal(matches('<script>btn.onclick = go; if (on == 1) {}</script>'), 0);
});
