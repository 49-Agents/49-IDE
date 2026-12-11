// ─── First-run hotkey tip: whether to show it ────────────────────────────────
// Pure decision, kept apart from app.js so it can be tested without a DOM.

/**
 * A device whose primary pointer is touch and cannot hover: phones and
 * tablets. Screen width is deliberately not part of it. A narrow desktop
 * window still has a keyboard, and a touch-screen laptop still has a fine
 * primary pointer, so both can perform the Tab chords the tip teaches.
 */
export const TOUCH_PRIMARY_QUERY = '(hover: none) and (pointer: coarse)';

export function isTouchPrimary() {
  return typeof matchMedia === 'function' && matchMedia(TOUCH_PRIMARY_QUERY).matches;
}

/**
 * The tip teaches Tab+H and Tab+M and clears itself when either is pressed.
 * On a touch-primary device there is no Tab key, so it would advertise
 * shortcuts the user cannot perform and could only be closed by its button.
 * Skipping it there stores nothing, so the same account still gets the tip
 * the first time it opens the app from a machine with a keyboard.
 */
export function shouldShowHotkeyTip({ stored, touchPrimary }) {
  return !stored && !touchPrimary;
}
