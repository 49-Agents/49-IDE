import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldShowHotkeyTip, TOUCH_PRIMARY_QUERY } from '../src-client/modules/hotkey-tip.js';

/**
 * The first-run card teaches Tab+H and Tab+M. On a phone there is no Tab key,
 * so the card advertised shortcuts nobody could perform, and as a fixed
 * overlay outside the canvas container it swallowed touch gestures aimed at
 * the lower-middle of the screen until "Got it" was tapped.
 */

test('a first-run visitor with a keyboard sees the tip', () => {
  assert.equal(shouldShowHotkeyTip({ stored: null, touchPrimary: false }), true);
});

test('a touch-primary device never sees the tip', () => {
  assert.equal(shouldShowHotkeyTip({ stored: null, touchPrimary: true }), false);
});

test('once dismissed, the tip stays away on any device', () => {
  assert.equal(shouldShowHotkeyTip({ stored: 'seen', touchPrimary: false }), false);
  assert.equal(shouldShowHotkeyTip({ stored: 'seen', touchPrimary: true }), false);
});

test('any stored value counts as dismissed, as it always has', () => {
  // The e2e harness and older builds have written values other than 'seen'.
  assert.equal(shouldShowHotkeyTip({ stored: 'dismissed', touchPrimary: false }), false);
});

test('touch-primary means no hover and a coarse primary pointer, not width', () => {
  // A touch-screen laptop has a fine primary pointer and keeps the tip; a
  // narrow desktop window is not touch at all.
  assert.match(TOUCH_PRIMARY_QUERY, /hover:\s*none/);
  assert.match(TOUCH_PRIMARY_QUERY, /pointer:\s*coarse/);
  assert.doesNotMatch(TOUCH_PRIMARY_QUERY, /width/);
});
