// ─── Minimap redraw signature ─────────────────────────────────────────────────
// Pure, kept out of minimap.js so it is reachable from tests without a DOM:
// minimap.js reads window at import time.

/**
 * A string that changes whenever anything renderMinimap() draws changes, so
 * the render loop can skip frames where the picture would come out identical.
 *
 * It must cover every input the draw reads. Anything missing here leaves the
 * minimap stale, so when the draw starts reading something new, add it here.
 *
 * - canvasW/canvasH: the canvas bitmap size every coordinate is scaled into.
 * - panes, in draw order (later panes paint over earlier ones): id (focus and
 *   move-mode matching), type (fill colour), x/y/width/height (rectangles and
 *   the overall bounds), shortcutNumber (the label).
 * - focusedId, moveModeActive, moveModePaneId: the highlighted pane.
 * - panX/panY/zoom and viewportW/viewportH: the dashed viewport rectangle.
 * - themeKey: identifies the theme colours the draw resolves from CSS.
 */
export function minimapSignature({
  canvasW, canvasH,
  panes = [],
  focusedId = null,
  moveModeActive = false,
  moveModePaneId = null,
  panX, panY, zoom,
  viewportW, viewportH,
  themeKey = '',
}) {
  let sig = `${canvasW}x${canvasH}|${panX},${panY},${zoom}|${viewportW}x${viewportH}`
    + `|f:${focusedId}|m:${moveModeActive ? moveModePaneId : ''}|t:${themeKey}`;
  for (const p of panes) {
    sig += `|${p.id},${p.type},${p.x},${p.y},${p.width},${p.height},${p.shortcutNumber || ''}`;
  }
  return sig;
}
