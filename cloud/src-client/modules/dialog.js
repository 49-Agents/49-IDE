// ─── Modal dialogs ────────────────────────────────────────────────────────
// Shared keyboard and assistive-technology behaviour for the app's modal
// overlays: role and name, focus moved in on open, Tab contained, Escape to
// close, focus handed back to whatever opened the dialog.
//
// Nothing here touches window or document at import time, so the pure
// helpers below can be unit-tested in node.

const FOCUSABLE = [
  'a[href]', 'button', 'input', 'select', 'textarea', 'iframe',
  '[contenteditable=""]', '[contenteditable="true"]', '[tabindex]',
].join(',');

/**
 * Index to focus after Tab (direction 1) or Shift+Tab (direction -1), given
 * how many tabbable elements the dialog has and which one holds focus
 * (-1 when focus is on none of them, e.g. on the dialog itself). Wraps at
 * both ends. Returns -1 when there is nothing to focus.
 */
export function nextFocusIndex(count, current, direction) {
  if (!count) return -1;
  if (current < 0 || current >= count) return direction < 0 ? count - 1 : 0;
  return (current + direction + count) % count;
}

/**
 * Whether the browser's own Tab move can be left alone: only when focus is
 * on a tabbable element that is not at the edge the key is moving towards.
 * Letting the browser move focus inside the dialog keeps its native order
 * (radio groups, positive tabindex) instead of re-deriving it here.
 */
export function shouldWrapFocus(count, current, direction) {
  if (!count || current < 0 || current >= count) return true;
  return direction < 0 ? current === 0 : current === count - 1;
}

const _open = [];

/** True while any dialog opened through openDialog is still in the page. */
export function isDialogOpen() {
  prune();
  return _open.length > 0;
}

function prune() {
  for (let i = _open.length - 1; i >= 0; i--) {
    if (!_open[i].overlay.isConnected) _open[i].finish();
  }
}

function tabbables(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) =>
    !el.disabled && el.tabIndex >= 0 && !el.closest('[inert]') && el.getClientRects().length > 0);
}

/**
 * Make an overlay behave as a modal dialog. Returns { close }.
 *
 * overlayEl     the full-screen backdrop; removed on close.
 * dialogEl      the dialog box inside it (defaults to the overlay).
 * labelledBy    id of the element that names the dialog.
 * initialFocus  element to focus on open; otherwise the first tabbable one,
 *               otherwise the dialog itself.
 * returnFocus   optional () => element, asked on close when the element that
 *               opened the dialog has since left the page (a re-rendered
 *               trigger), so focus can go to its replacement.
 * onClose       called exactly once, however the dialog goes away: Escape,
 *               close(), or something else removing the overlay.
 *
 * Call after the overlay is in the document.
 */
export function openDialog(overlayEl, { dialogEl = overlayEl, labelledBy, initialFocus, returnFocus, onClose } = {}) {
  const doc = overlayEl.ownerDocument;
  const win = doc.defaultView;
  const returnTo = doc.activeElement;

  dialogEl.setAttribute('role', 'dialog');
  dialogEl.setAttribute('aria-modal', 'true');
  if (labelledBy) dialogEl.setAttribute('aria-labelledby', labelledBy);
  // Focusable by script so that clicks on non-interactive parts of the box,
  // and the no-controls case, keep focus inside rather than on <body>.
  if (!dialogEl.hasAttribute('tabindex')) dialogEl.setAttribute('tabindex', '-1');

  let done = false;
  const entry = { overlay: overlayEl, finish };
  // A dialog opened by a Tab chord (Tab+S) opens with Tab still down. Its
  // auto-repeat would otherwise race focus through every control, so repeats
  // are ignored until that Tab is released.
  let tabHeldOver = true;

  // Bubble phase on window: runs after handlers on the document, so a nested
  // control (a dropdown inside the dialog) can claim Escape first by calling
  // preventDefault, and the global shortcut handlers, which check
  // isDialogOpen(), have already stood aside.
  function onKeyDown(e) {
    if (_open[_open.length - 1] !== entry) return;   // only the topmost dialog
    if (!overlayEl.isConnected) { finish(); return; }
    if (e.key === 'Escape') {
      if (e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.repeat && tabHeldOver) { e.preventDefault(); return; }
    tabHeldOver = false;
    const els = tabbables(dialogEl);
    const direction = e.shiftKey ? -1 : 1;
    const active = doc.activeElement;
    const current = els.indexOf(active);
    // Focus outside the dialog altogether always gets pulled back in.
    const outside = !dialogEl.contains(active);
    if (!outside && !shouldWrapFocus(els.length, current, direction)) return;
    e.preventDefault();
    const idx = nextFocusIndex(els.length, current, direction);
    (idx >= 0 ? els[idx] : dialogEl).focus();
  }

  function onKeyUp(e) { if (e.key === 'Tab') tabHeldOver = false; }

  // Focus that escapes by other means (a click on the page behind a
  // transparent part, a script) is brought back to the dialog.
  function onFocusIn(e) {
    if (_open[_open.length - 1] !== entry || !overlayEl.isConnected) return;
    if (overlayEl.contains(e.target)) return;
    // Popups the dialog spawns outside itself (custom dropdown panels) are
    // allowed to hold focus.
    if (e.target.closest && e.target.closest('.custom-select-panel')) return;
    // So is anything added to the page after the dialog: it sits on top of
    // it (another overlay that does not use this helper yet), and pulling
    // focus away would make its fields untypable. Only focus that falls
    // back to the page behind the dialog is brought in.
    if (overlayEl.compareDocumentPosition(e.target) & win.Node.DOCUMENT_POSITION_FOLLOWING) return;
    dialogEl.focus();
  }

  // Catches removal by code that predates this helper (overlay.remove()).
  const observer = new win.MutationObserver(() => { if (!overlayEl.isConnected) finish(); });
  if (overlayEl.parentNode) observer.observe(overlayEl.parentNode, { childList: true });

  win.addEventListener('keydown', onKeyDown);
  win.addEventListener('keyup', onKeyUp);
  doc.addEventListener('focusin', onFocusIn);
  _open.push(entry);

  const first = initialFocus || tabbables(dialogEl)[0] || dialogEl;
  first.focus();

  function finish() {
    if (done) return;
    done = true;
    observer.disconnect();
    win.removeEventListener('keydown', onKeyDown);
    win.removeEventListener('keyup', onKeyUp);
    doc.removeEventListener('focusin', onFocusIn);
    const i = _open.indexOf(entry);
    if (i >= 0) _open.splice(i, 1);
    if (overlayEl.isConnected) overlayEl.remove();
    // Only hand focus back if nothing else has claimed it since.
    const a = doc.activeElement;
    const focusLost = !a || a === doc.body || overlayEl.contains(a);
    if (focusLost) {
      let target = returnTo && returnTo !== doc.body && returnTo.isConnected ? returnTo : null;
      if (!target && returnFocus) target = returnFocus();
      if (target && typeof target.focus === 'function') target.focus();
    }
    if (onClose) onClose();
  }

  function close() { finish(); }

  return { close };
}
