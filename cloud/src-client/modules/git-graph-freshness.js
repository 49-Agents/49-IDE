// ─── Git Graph Poll Freshness ─────────────────────────────────────────────
// The git graph pane polls its agent every 5 s. An agent that knows the
// `since` parameter answers { unchanged: true, etag } when the client already
// holds the current data, instead of resending the whole graph. These helpers
// decide what to ask for and what to make of the answer. DOM-free so they can
// be tested in node.
//
// Older agents ignore `since` and always send the full payload without an
// etag, so a client talking to one keeps behaving exactly as before.

/**
 * Request path for a pane's graph data. `since` is only added when the client
 * holds data for the same mode, so the first fetch, a mode change and a
 * forced refresh always ask for the full payload.
 *
 * @param {string} paneId
 * @param {{maxCommits: number, mode: string, held?: {etag?: string, mode: string}|null, full?: boolean}} opts
 */
export function graphDataPath(paneId, { maxCommits, mode, held = null, full = false }) {
  let path = `/api/git-graphs/${paneId}/data?maxCommits=${maxCommits}`;
  if (mode === 'ascii') path += '&mode=ascii';
  const since = sinceFor(held, mode, full);
  if (since) path += `&since=${encodeURIComponent(since)}`;
  return path;
}

/** The etag to send, or null for a full fetch. */
export function sinceFor(held, mode, full = false) {
  if (full || !held || held.mode !== mode || typeof held.etag !== 'string' || !held.etag) return null;
  return held.etag;
}

/**
 * What to do with an answer.
 *
 *  - 'data': render it (and keep it, with its etag if it has one).
 *  - 'unchanged': the agent confirmed the etag that was sent; keep showing
 *    what is held. Only when the client asked with that exact etag and still
 *    holds the data for it, so a late answer to an earlier request, or an
 *    answer after the held data was dropped, cannot be taken as current.
 *  - 'error': show the error and drop the held data.
 *  - 'ignore': nothing usable; leave the pane as it is.
 *
 * @param {any} data Response body.
 * @param {string|null} sentSince The etag sent with this request, if any.
 * @param {{etag?: string}|null} held What the pane holds now.
 */
export function classifyGraphResponse(data, sentSince, held) {
  if (!data || typeof data !== 'object') return 'ignore';
  if (data.error) return 'error';
  if (data.unchanged === true) {
    if (sentSince && data.etag === sentSince && held && held.etag === sentSince) return 'unchanged';
    return 'ignore';
  }
  return 'data';
}

/**
 * The commit ages the pane prints ("5m", "2h") as one string. They move with
 * the clock while the data stays the same, so an "unchanged" answer still
 * needs a re-render when this differs from what was last drawn.
 *
 * @param {Array<{timestamp?: number}>|undefined} commits
 * @param {(ts: number) => string} relativeTime
 */
export function commitAgesKey(commits, relativeTime) {
  if (!Array.isArray(commits)) return '';
  return commits.map(c => (c && c.timestamp ? relativeTime(c.timestamp) : '')).join('|');
}
