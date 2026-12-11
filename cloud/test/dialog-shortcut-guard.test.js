import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const shortcutsJs = readFileSync(join(here, '..', 'src-client', 'modules', 'shortcuts.js'), 'utf-8');

/**
 * The global Tab handler treated every Tab as the start of a chord and
 * called preventDefault, dialog or not. Inside Settings or Add Machine, Tab
 * therefore never moved focus, and a quick second Tab put the canvas behind
 * the dialog into move mode. Escape likewise reached the canvas handlers as
 * well as the dialog.
 *
 * shortcuts.js imports minimap.js, which reads window at import time, so the
 * guards are pinned at source level: each handler body is sliced out and
 * checked for an isDialogOpen() exit ahead of the code it must not reach.
 */

// Body of the handler registered by the n-th `document.addEventListener('<type>'`.
function handler(type, n = 0) {
  const marker = `document.addEventListener('${type}', (e) => {`;
  let at = -1;
  for (let i = 0; i <= n; i++) {
    at = shortcutsJs.indexOf(marker, at + 1);
    assert.ok(at >= 0, `no ${type} handler #${n}`);
  }
  const next = shortcutsJs.indexOf('document.addEventListener(', at + marker.length);
  return shortcutsJs.slice(at, next < 0 ? undefined : next);
}

test('shortcuts.js asks the dialog helper whether a dialog is open', () => {
  assert.match(shortcutsJs, /import \{ isDialogOpen \} from '\.\/dialog\.js';/);
});

test('the chord keydown handler stands aside before touching Tab state', () => {
  const body = handler('keydown', 0);
  const guard = body.indexOf('if (isDialogOpen()) {');
  assert.ok(guard >= 0, 'missing dialog guard');
  const exit = body.indexOf('return;', guard);
  // Inside the guard only a stale move mode is cancelled; nothing else runs.
  assert.match(body.slice(guard, exit), /exitMoveMode\(false\)/);
  for (const later of ['setTabHeld(true)', 'e.preventDefault()', 'moveModeNavigate']) {
    const at = body.indexOf(later);
    assert.ok(at > exit, `${later} runs before the dialog guard returns`);
  }
});

test('Tab keyup clears held state but never starts move mode with a dialog open', () => {
  const body = handler('keyup', 0);
  const clear = body.indexOf('_ctx.setTabHeld(false)');
  const guard = body.indexOf('isDialogOpen()');
  const enter = body.indexOf('_ctx.enterMoveMode()');
  assert.ok(clear >= 0 && guard > clear, 'held state must be cleared before the dialog exit');
  assert.ok(enter > guard, 'enterMoveMode is reachable with a dialog open');
});

test('Escape with a dialog open does not clear selection or mention mode', () => {
  // Handler #1 is the Escape one (mention mode, broadcast selection).
  const body = handler('keydown', 1);
  assert.match(body, /'Escape'/);
  const guard = body.indexOf('if (isDialogOpen()) return;');
  assert.ok(guard >= 0 && guard < body.indexOf('exitMentionMode') && guard < body.indexOf('clearMultiSelect'));
});

test('pane-acting handlers do not reach panes behind an open dialog', () => {
  // Ctrl+Shift+@ mention, Ctrl/Cmd +/-/0 zoom, Ctrl/Cmd+S/W, typing auto-refocus
  for (const [n, action] of [[2, 'enterMentionMode'], [3, 'applyPaneZoom'], [4, 'deletePane'], [5, 'focusPane']]) {
    const body = handler('keydown', n);
    const guard = body.indexOf('if (isDialogOpen()) return;');
    assert.ok(guard >= 0, `keydown handler #${n} has no dialog guard`);
    assert.ok(guard < body.indexOf(action), `${action} runs before the guard in handler #${n}`);
  }
});
