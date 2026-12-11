import test from 'node:test';
import assert from 'node:assert/strict';
import { minimapSignature } from '../src-client/modules/minimap-signature.js';

/**
 * The minimap render loop ran renderMinimap() on every animation frame, even
 * with nothing on the canvas changing: about 120 full redraws a second on a
 * 120Hz display, each one also forcing getComputedStyle several times. The
 * loop now skips a frame when this signature matches the last drawn one, so
 * the signature has to change for every input the draw reads, or the minimap
 * goes stale.
 */

const base = () => ({
  canvasW: 400, canvasH: 300,
  panes: [
    { id: 'a', type: 'note', x: 0, y: 0, width: 400, height: 300, shortcutNumber: 1 },
    { id: 'b', type: 'terminal', x: 600, y: 100, width: 500, height: 400 },
  ],
  focusedId: 'a',
  moveModeActive: false,
  moveModePaneId: null,
  panX: 10, panY: 20, zoom: 1,
  viewportW: 1440, viewportH: 900,
  themeKey: 'dark',
});

const sig = (mutate = () => {}) => {
  const input = base();
  mutate(input);
  return minimapSignature(input);
};

test('same inputs give the same signature', () => {
  assert.equal(sig(), sig());
});

test('a fresh but equal panes array gives the same signature', () => {
  assert.equal(sig(), sig(i => { i.panes = i.panes.map(p => ({ ...p })); }));
});

const changes = {
  'pan x': i => { i.panX += 1; },
  'pan y': i => { i.panY -= 1; },
  'zoom': i => { i.zoom = 0.9; },
  'window resize (width)': i => { i.viewportW = 1200; },
  'window resize (height)': i => { i.viewportH = 800; },
  'canvas bitmap size': i => { i.canvasW = 800; },
  'pane moved (x)': i => { i.panes[1].x += 5; },
  'pane moved (y)': i => { i.panes[1].y += 5; },
  'pane resized (width)': i => { i.panes[0].width += 5; },
  'pane resized (height)': i => { i.panes[0].height += 5; },
  'pane added': i => { i.panes.push({ id: 'c', type: 'file', x: -500, y: 0, width: 300, height: 200 }); },
  'pane removed': i => { i.panes.pop(); },
  'pane draw order': i => { i.panes.reverse(); },
  'pane type': i => { i.panes[1].type = 'file'; },
  'pane id': i => { i.panes[1].id = 'z'; },
  'shortcut number added': i => { i.panes[1].shortcutNumber = 2; },
  'shortcut number changed': i => { i.panes[0].shortcutNumber = 3; },
  'focus moves to another pane': i => { i.focusedId = 'b'; },
  'focus cleared': i => { i.focusedId = null; },
  'move mode on': i => { i.moveModeActive = true; i.moveModePaneId = 'b'; },
  'theme': i => { i.themeKey = 'light'; },
};

for (const [name, mutate] of Object.entries(changes)) {
  test(`${name} changes the signature`, () => {
    assert.notEqual(sig(mutate), sig());
  });
}

test('move-mode target changes the signature while move mode is on', () => {
  const on = (id) => sig(i => { i.moveModeActive = true; i.moveModePaneId = id; });
  assert.notEqual(on('a'), on('b'));
});

test('a stale move-mode pane id is ignored while move mode is off', () => {
  // The draw only highlights the move target when move mode is active.
  assert.equal(sig(i => { i.moveModePaneId = 'b'; }), sig());
});
