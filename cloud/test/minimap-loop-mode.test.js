import test from 'node:test';
import assert from 'node:assert/strict';
import { minimapLoopMode, MINIMAP_ACTIVE_MS } from '../src-client/modules/minimap-signature.js';

/**
 * The minimap loop used to request an animation frame forever, so an idle
 * page still produced a main frame on every display refresh just to find
 * nothing had changed. It now runs every frame only shortly after a change
 * or input, then parks on a slow poll, and stops entirely while disabled or
 * hidden.
 */

const mode = (over = {}) => minimapLoopMode({
  now: 10_000, lastChangeAt: 10_000, visible: true, enabled: true, ...over,
});

test('a change this frame keeps the loop active', () => {
  assert.equal(mode(), 'active');
});

test('the loop stays active within the window after a change', () => {
  assert.equal(mode({ lastChangeAt: 10_000 - (MINIMAP_ACTIVE_MS - 1) }), 'active');
});

test('the loop parks once the window has passed with no change', () => {
  assert.equal(mode({ lastChangeAt: 10_000 - MINIMAP_ACTIVE_MS }), 'parked');
  assert.equal(mode({ lastChangeAt: 0 }), 'parked');
});

test('the window is configurable', () => {
  assert.equal(mode({ lastChangeAt: 9_900, activeMs: 50 }), 'parked');
  assert.equal(mode({ lastChangeAt: 9_900, activeMs: 500 }), 'active');
});

test('a hidden tab stops the loop, even right after a change', () => {
  assert.equal(mode({ visible: false }), 'stopped');
  assert.equal(mode({ visible: false, lastChangeAt: 0 }), 'stopped');
});

test('a disabled minimap stops the loop, even right after a change', () => {
  assert.equal(mode({ enabled: false }), 'stopped');
  assert.equal(mode({ enabled: false, lastChangeAt: 0 }), 'stopped');
});

test('a never-changed loop (lastChangeAt -Infinity) is parked', () => {
  assert.equal(mode({ lastChangeAt: -Infinity }), 'parked');
});
