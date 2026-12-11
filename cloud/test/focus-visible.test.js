import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '..', 'public', 'styles.css'), 'utf-8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

// Innermost `selector { declarations }` pairs; rules inside @media blocks are
// matched on their own, so the selector is always the rule's own.
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, body]) => ({ selector: selector.trim(), body }));

test('the focus ring is defined as tokens', () => {
  for (const token of ['--focus-ring-width', '--focus-ring-offset', '--focus-ring-color']) {
    assert.match(css, new RegExp(`${token}:\\s*[^;]+;`), `${token} is not defined`);
  }
});

test('interactive elements get a :focus-visible ring', () => {
  const ring = rules.find(r => r.selector.startsWith(':where(')
    && r.selector.endsWith(':focus-visible') && /\bbutton\b/.test(r.selector));
  assert.ok(ring, 'no global :where(button, ...):focus-visible rule');
  assert.match(ring.body, /outline-style:\s*solid/);
});

test('no rule hides the outline of a focusable control', () => {
  // outline: none on a control removes the only keyboard focus indicator the
  // global ring provides. The deliberate exceptions: a text surface whose
  // focus is the caret and the pane's focused state, and the Settings
  // switch's invisible checkbox, which hands its ring to the visible track.
  const allowed = new Set([
    '.note-editor',
    '#settings-modal label > input[type="checkbox"]:focus-visible',
  ]);
  const offenders = rules
    .filter(r => /outline(-style)?:\s*(none|0)\s*(;|$)/.test(r.body))
    .map(r => r.selector)
    .filter(s => !allowed.has(s));
  assert.deepEqual(offenders, [], `outline suppressed on: ${offenders.join(', ')}`);
});

test('the focus ring never animates', () => {
  // Many controls carry `transition: all`; the ring avoids it by changing only
  // the discrete outline-style on focus. An explicit outline transition would
  // bring the animation back, including under prefers-reduced-motion.
  const animated = rules.filter(r => /transition(-property)?:[^;]*\boutline/.test(r.body));
  assert.deepEqual(animated.map(r => r.selector), []);
});
