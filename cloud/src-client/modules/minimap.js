// ─── Minimap ──────────────────────────────────────────────────────────────
// Canvas minimap rendering, navigation, and visibility management.

import {
  minimapSignature, minimapLoopMode, MINIMAP_PARKED_POLL_MS,
} from './minimap-signature.js';

let _ctx = null; // injected dependencies

export function initMinimap(ctx) { _ctx = ctx; }

/**
 * Canvas2D cannot resolve CSS custom properties, so token-based colours have to
 * be read off the document and substituted before they reach fillStyle.
 *
 * The tokens the minimap reads are only defined by :root rules keyed on the
 * <html> data-theme attribute, so values are cached and the cache is dropped
 * whenever data-theme, class or the inline style on <html> changes (the last
 * two could also set a custom property). themeGen feeds the redraw signature so a
 * theme switch also forces a redraw.
 */
let themeCache = new Map();
let themeGen = 0;
let themeObserver = null;
// Set when a draw had to use a fallback colour, so it is retried next frame.
let themeIncomplete = false;

function watchTheme() {
  if (themeObserver || typeof MutationObserver !== 'function') return;
  themeObserver = new MutationObserver(() => {
    themeCache = new Map();
    themeGen++;
    wakeMinimap();
  });
  themeObserver.observe(document.documentElement, {
    attributes: true, attributeFilter: ['data-theme', 'class', 'style'],
  });
}

function themeVar(name, fallback) {
  const cached = themeCache.get(name);
  if (cached !== undefined) return cached;
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name).trim();
  // An empty read (stylesheet not applied yet) is not cached, and the frame
  // is not treated as final, so the real value is drawn once it exists.
  if (value) themeCache.set(name, value);
  else themeIncomplete = true;
  return value || fallback;
}
const themeInk = (a) => `rgba(${themeVar('--ink-rgb', '255, 255, 255')}, ${a})`;
const themeSink = (a) => `rgba(${themeVar('--sink-rgb', '0, 0, 0')}, ${a})`;
const themeText = () => themeVar('--text-bright', '#ffffff');

// ── State ──
let minimapEnabled = window.innerWidth > 768; // disabled by default on phone
let minimapVisible = false;
let minimapRafId = null;
let minimapEls = null;
let minimapTimerId = null;
// Signature of the last frame actually drawn; null forces the next draw.
let lastDrawnSig = null;
// Last time the picture changed or input arrived; see minimapLoopMode().
let lastChangeAt = -Infinity;
// Cleared by hideMinimap(): input then must not bring the loop back.
let loopRunning = false;
let inputWatched = false;

export function setMinimapEnabled(val) {
  minimapEnabled = val;
  // The loop stops itself while disabled; bring it back on re-enable.
  if (val && _ctx) startMinimapLoop();
}
export function getMinimapEnabled() { return minimapEnabled; }

function createMinimap() {
  const wrap = document.createElement('div');
  wrap.id = 'minimap';
  wrap.style.display = 'none';
  wrap.innerHTML = `<canvas id="minimap-canvas" width="400" height="300"></canvas>`;
  document.body.appendChild(wrap);

  const cvs = document.getElementById('minimap-canvas');
  const ctx = cvs.getContext('2d');

  wrap.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    const rect = cvs.getBoundingClientRect();
    navigateFromMinimap(e, rect, cvs);

    const onMove = (me) => navigateFromMinimap(me, rect, cvs);
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  // A browser may drop the canvas bitmap (GPU reset, long-backgrounded tab)
  // and hand back a blank one; redraw then even if nothing else changed.
  // Not every browser fires contextrestored for 2D canvases, so the loop also
  // redraws whenever the tab comes back to the foreground (watchInput()).
  cvs.addEventListener('contextrestored', () => { lastDrawnSig = null; wakeMinimap(); });
  watchTheme();

  return { wrap, cvs, ctx };
}

function navigateFromMinimap(e, rect, cvs) {
  const state = _ctx.getState();
  if (state.panes.length === 0) return;
  const bounds = getCanvasBounds();
  if (!bounds) return;
  const padding = 40;
  const bw = bounds.maxX - bounds.minX + padding * 2;
  const bh = bounds.maxY - bounds.minY + padding * 2;
  const scale = Math.min(cvs.width / bw, cvs.height / bh);
  const offsetX = (cvs.width - bw * scale) / 2;
  const offsetY = (cvs.height - bh * scale) / 2;

  const mx = (e.clientX - rect.left) * (cvs.width / rect.width);
  const my = (e.clientY - rect.top) * (cvs.height / rect.height);

  const canvasX = (mx - offsetX) / scale + bounds.minX - padding;
  const canvasY = (my - offsetY) / scale + bounds.minY - padding;

  state.panX = window.innerWidth / 2 - canvasX * state.zoom;
  state.panY = window.innerHeight / 2 - canvasY * state.zoom;
  _ctx.updateCanvasTransform();
  _ctx.saveViewState();
}

export function getCanvasBounds() {
  const state = _ctx.getState();
  if (state.panes.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of state.panes) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x + p.width > maxX) maxX = p.x + p.width;
    if (p.y + p.height > maxY) maxY = p.y + p.height;
  }
  return { minX, minY, maxX, maxY };
}

export function renderMinimap() {
  const state = _ctx.getState();
  if (!minimapEls) minimapEls = createMinimap();
  const { wrap, cvs, ctx } = minimapEls;

  if (state.panes.length === 0) {
    wrap.style.display = 'none';
    if (minimapVisible) {
      minimapVisible = false;
      document.body.classList.add('minimap-hidden');
      lastChangeAt = performance.now();
    }
    return;
  }

  if (!minimapEnabled) {
    if (minimapVisible) {
      wrap.style.display = 'none';
      minimapVisible = false;
      document.body.classList.add('minimap-hidden');
    }
    return;
  }

  if (!minimapVisible) {
    wrap.style.display = 'block';
    minimapVisible = true;
    document.body.classList.remove('minimap-hidden');
    lastDrawnSig = null;
  }

  const bounds = getCanvasBounds();
  if (!bounds) return;

  const focusedEl = document.querySelector('.pane.focused');
  const focusedId = focusedEl ? focusedEl.dataset.paneId : null;
  const moveModeActive = _ctx.getMoveModeActive();
  const moveModePaneId = _ctx.getMoveModePaneId();

  // Skip the frame when nothing drawn below has changed since the last draw.
  const sig = minimapSignature({
    canvasW: cvs.width, canvasH: cvs.height,
    panes: state.panes,
    focusedId, moveModeActive, moveModePaneId,
    panX: state.panX, panY: state.panY, zoom: state.zoom,
    viewportW: window.innerWidth, viewportH: window.innerHeight,
    themeKey: themeGen,
  });
  if (sig === lastDrawnSig) return;
  lastDrawnSig = null;
  themeIncomplete = false;

  const padding = 40;
  const bw = bounds.maxX - bounds.minX + padding * 2;
  const bh = bounds.maxY - bounds.minY + padding * 2;
  const scale = Math.min(cvs.width / bw, cvs.height / bh);
  const offsetX = (cvs.width - bw * scale) / 2;
  const offsetY = (cvs.height - bh * scale) / 2;

  const toMiniX = (x) => offsetX + (x - bounds.minX + padding) * scale;
  const toMiniY = (y) => offsetY + (y - bounds.minY + padding) * scale;

  ctx.clearRect(0, 0, cvs.width, cvs.height);

  ctx.fillStyle = themeSink(0.6);
  ctx.beginPath();
  ctx.roundRect(0, 0, cvs.width, cvs.height, 8);
  ctx.fill();

  const typeColors = {
    terminal: 'rgba(78, 201, 176, 0.6)', file: 'rgba(100, 149, 237, 0.6)',
    note: 'rgba(255, 213, 79, 0.6)', 'git-graph': 'rgba(255, 138, 101, 0.6)',
    iframe: 'rgba(171, 130, 255, 0.6)', beads: 'rgba(233, 170, 255, 0.6)',
    folder: 'rgba(139, 195, 74, 0.6)',
  };
  const typeColorsActive = {
    terminal: 'rgba(78, 201, 176, 0.9)', file: 'rgba(100, 149, 237, 0.9)',
    note: 'rgba(255, 213, 79, 0.9)', 'git-graph': 'rgba(255, 138, 101, 0.9)',
    iframe: 'rgba(171, 130, 255, 0.9)', beads: 'rgba(233, 170, 255, 0.9)',
    folder: 'rgba(139, 195, 74, 0.9)',
  };

  for (const p of state.panes) {
    const rx = toMiniX(p.x);
    const ry = toMiniY(p.y);
    const rw = p.width * scale;
    const rh = p.height * scale;

    const isFocused = p.id === focusedId;
    const isMoveTarget = moveModeActive && p.id === moveModePaneId;

    ctx.fillStyle = (isFocused || isMoveTarget)
      ? (typeColorsActive[p.type] || themeInk(0.9))
      : (typeColors[p.type] || themeInk(0.4));
    ctx.beginPath();
    ctx.roundRect(rx, ry, Math.max(rw, 2), Math.max(rh, 2), 2);
    ctx.fill();

    if (isFocused || isMoveTarget) {
      ctx.strokeStyle = themeText();
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    if (p.shortcutNumber && rw > 10 && rh > 10) {
      ctx.fillStyle = themeInk(0.9);
      ctx.font = `bold ${Math.min(Math.max(rh * 0.5, 8), 14)}px monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(p.shortcutNumber), rx + rw / 2, ry + rh / 2);
    }
  }

  const vpLeft = (0 - state.panX) / state.zoom;
  const vpTop = (0 - state.panY) / state.zoom;
  const vpWidth = window.innerWidth / state.zoom;
  const vpHeight = window.innerHeight / state.zoom;

  const vrx = toMiniX(vpLeft);
  const vry = toMiniY(vpTop);
  const vrw = vpWidth * scale;
  const vrh = vpHeight * scale;

  ctx.strokeStyle = themeInk(0.5);
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(vrx, vry, vrw, vrh);
  ctx.setLineDash([]);

  // Recorded only after a complete draw with real theme colours. A draw
  // that fell back to a default colour is retried, but does not count as a
  // change, so a token that never resolves cannot keep the loop per-frame;
  // the parked poll retries it instead.
  if (!themeIncomplete) {
    lastDrawnSig = sig;
    // A real change: keep the loop per-frame for a while (this also brings
    // it out of the parked poll when the poll is what noticed the change).
    lastChangeAt = performance.now();
  }
}

export function hideMinimap() {
  loopRunning = false;
  cancelMinimapTick();
  if (minimapEls) {
    minimapEls.wrap.style.display = 'none';
    minimapVisible = false;
  }
  lastDrawnSig = null;
  document.body.classList.add('minimap-hidden');
}

function cancelMinimapTick() {
  if (minimapTimerId) { clearTimeout(minimapTimerId); minimapTimerId = null; }
  if (minimapRafId) { cancelAnimationFrame(minimapRafId); minimapRafId = null; }
}

// One frame of the loop, then decide when to look again. Only one of
// minimapRafId / minimapTimerId is ever set, so there is a single loop.
function minimapTick() {
  minimapRafId = null;
  renderMinimap();
  scheduleMinimapTick();
}

function minimapPoll() {
  minimapTimerId = null;
  // Changes that come without local input (a pane added by another device,
  // focus moved by code) are found here; a change sets lastChangeAt, so the
  // loop goes back to per-frame below.
  renderMinimap();
  scheduleMinimapTick();
}

function scheduleMinimapTick() {
  if (!loopRunning || minimapRafId || minimapTimerId) return;
  const mode = minimapLoopMode({
    now: performance.now(), lastChangeAt,
    visible: !document.hidden, enabled: minimapEnabled,
  });
  if (mode === 'active') {
    minimapRafId = requestAnimationFrame(minimapTick);
  } else if (mode === 'parked') {
    // Also covers an enabled minimap with no panes yet: pane creation does
    // not notify the minimap, so the poll makes it appear.
    minimapTimerId = setTimeout(minimapPoll,
      minimapVisible ? MINIMAP_PARKED_POLL_MS : 200);
  }
  // 'stopped': disabled (setMinimapEnabled(true) restarts the loop) or the
  // tab is hidden (visibilitychange wakes it).
}

/**
 * Something may have changed what the minimap shows: run the loop per frame
 * again. Cheap enough to call from every input event; does nothing more than
 * note the time when the loop is already per-frame.
 */
export function wakeMinimap() {
  lastChangeAt = performance.now();
  if (!loopRunning || minimapRafId || !minimapEnabled || document.hidden) return;
  if (minimapTimerId) { clearTimeout(minimapTimerId); minimapTimerId = null; }
  minimapRafId = requestAnimationFrame(minimapTick);
}

// Input that can pan, zoom, move, resize, add, remove or focus panes. The
// listeners only wake the loop; they are passive and never stop the event.
function watchInput() {
  if (inputWatched) return;
  inputWatched = true;
  const opts = { capture: true, passive: true };
  const wake = () => wakeMinimap();
  for (const type of ['pointerdown', 'wheel', 'keydown', 'touchstart', 'touchmove', 'resize']) {
    window.addEventListener(type, wake, opts);
  }
  window.addEventListener('pointermove', (e) => { if (e.buttons) wakeMinimap(); }, opts);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (minimapTimerId) { clearTimeout(minimapTimerId); minimapTimerId = null; }
      return;
    }
    // Some browsers drop a background canvas's bitmap without firing
    // contextrestored, so redraw on return as well.
    lastDrawnSig = null;
    wakeMinimap();
  });
}

export function startMinimapLoop() {
  loopRunning = true;
  watchInput();
  lastChangeAt = performance.now();
  if (minimapRafId) return;
  if (minimapTimerId) { clearTimeout(minimapTimerId); minimapTimerId = null; }
  // Always run one frame, even when disabled, so renderMinimap() can apply
  // the hidden state; the tick then stops the loop.
  minimapRafId = requestAnimationFrame(minimapTick);
}

export function calcPlacementPos(placementPos, halfW, halfH) {
  const state = _ctx.getState();
  if (placementPos) {
    return { x: placementPos.x - halfW, y: placementPos.y - halfH };
  }
  const viewCenterX = (window.innerWidth / 2 - state.panX) / state.zoom;
  const viewCenterY = (window.innerHeight / 2 - state.panY) / state.zoom;
  return { x: viewCenterX - halfW, y: viewCenterY - halfH };
}
