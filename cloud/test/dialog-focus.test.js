import test from 'node:test';
import assert from 'node:assert/strict';
import { nextFocusIndex, shouldWrapFocus, isDialogOpen } from '../src-client/modules/dialog.js';

/**
 * Settings and Add Machine were plain overlays: Tab walked out of them onto
 * the canvas behind (or, worse, started the Tab chord), and nothing kept
 * focus inside. The dialog helper contains Tab within the dialog; these pin
 * the index arithmetic it relies on, which is the part that can be checked
 * without a DOM.
 */

test('importing the helper does not need a DOM', () => {
  assert.equal(typeof globalThis.document, 'undefined');
  assert.equal(isDialogOpen(), false);
});

test('Tab moves forward and wraps from the last control to the first', () => {
  assert.equal(nextFocusIndex(4, 0, 1), 1);
  assert.equal(nextFocusIndex(4, 2, 1), 3);
  assert.equal(nextFocusIndex(4, 3, 1), 0);
});

test('Shift+Tab moves back and wraps from the first control to the last', () => {
  assert.equal(nextFocusIndex(4, 3, -1), 2);
  assert.equal(nextFocusIndex(4, 0, -1), 3);
});

test('focus on no control enters at the edge the key points to', () => {
  // e.g. focus is on the dialog box itself, or somewhere outside it
  assert.equal(nextFocusIndex(4, -1, 1), 0);
  assert.equal(nextFocusIndex(4, -1, -1), 3);
  assert.equal(nextFocusIndex(4, 9, 1), 0);
});

test('a single control keeps focus on itself', () => {
  assert.equal(nextFocusIndex(1, 0, 1), 0);
  assert.equal(nextFocusIndex(1, 0, -1), 0);
});

test('a dialog with no controls has nothing to focus', () => {
  assert.equal(nextFocusIndex(0, -1, 1), -1);
  assert.equal(nextFocusIndex(0, -1, -1), -1);
});

test('the browser handles Tab in the middle; the helper only steps in at the edges', () => {
  assert.equal(shouldWrapFocus(4, 1, 1), false);
  assert.equal(shouldWrapFocus(4, 1, -1), false);
  assert.equal(shouldWrapFocus(4, 3, 1), true);
  assert.equal(shouldWrapFocus(4, 0, -1), true);
  assert.equal(shouldWrapFocus(4, 0, 1), false);
  assert.equal(shouldWrapFocus(4, -1, 1), true);
  assert.equal(shouldWrapFocus(0, -1, 1), true);
});
