// ─── Visibility-aware polling ─────────────────────────────────────────────
// Panes refresh themselves by polling their agent on a fixed interval. Before
// this module each poll was a bare setInterval, so a tab left in the
// background kept pulling git graphs, folder listings and file contents for
// hours, and made the agent run git for nobody.
//
// createPoll runs a function on an interval only while the document is
// visible (and, optionally, while the caller says the result can be seen).
// It skips a tick while the previous call is still in flight, and when the
// tab comes back it runs once promptly if a whole interval went by while it
// was hidden, so the user sees fresh data straight away.
//
// The scheduling core takes its clock, timers and visibility source as an
// argument so it can be tested in node with a fake clock; the default
// environment binds it to the real document. Nothing here touches the DOM at
// import time.

// Returning to the tab wakes every overdue poll at once. Spreading those runs
// a few tens of ms apart keeps twenty panes from all firing in the same
// millisecond; a batch of twenty still finishes inside half a second.
export const WAKE_STAGGER_MS = 25;
const WAKE_BATCH_WINDOW_MS = 1000;

/**
 * Hands out increasing delays to wakes that arrive close together.
 *
 * @param {() => number} now
 * @param {number} [stepMs]
 * @returns {() => number} Delay in ms for the next wake.
 */
export function createStagger(now, stepMs = WAKE_STAGGER_MS) {
  let batchStart = -Infinity;
  let count = 0;
  return () => {
    const t = now();
    if (t - batchStart > WAKE_BATCH_WINDOW_MS) {
      batchStart = t;
      count = 0;
    }
    return stepMs * count++;
  };
}

/**
 * Create a poll against an explicit environment.
 *
 * @param {object} env
 * @param {() => number} env.now
 * @param {Function} env.setInterval
 * @param {Function} env.clearInterval
 * @param {Function} env.setTimeout
 * @param {Function} env.clearTimeout
 * @param {() => boolean} env.isHidden
 * @param {(cb: () => void) => () => void} env.onVisibilityChange Subscribe; returns unsubscribe.
 * @param {() => number} env.stagger Delay for a wake-up run.
 * @param {() => any} fn Work to do; may return a promise.
 * @param {number} intervalMs
 * @param {{ isRelevant?: () => boolean }} [opts]
 */
export function createPollWith(env, fn, intervalMs, opts = {}) {
  const { isRelevant } = opts;
  let interval = intervalMs;
  let timer = null;
  let wakeTimer = null;
  let inFlight = false;
  let stopped = false;
  // Callers do their own first fetch when the pane renders, so creation
  // counts as a run: the first tick lands one interval later, as before.
  let lastRun = env.now();

  const relevant = () => !isRelevant || isRelevant();

  function disarm() {
    if (timer !== null) { env.clearInterval(timer); timer = null; }
    if (wakeTimer !== null) { env.clearTimeout(wakeTimer); wakeTimer = null; }
  }

  function arm() {
    disarm();
    timer = env.setInterval(tick, interval);
  }

  function run() {
    if (stopped || inFlight) return;
    lastRun = env.now();
    const result = fn();
    if (result && typeof result.then === 'function') {
      inFlight = true;
      const done = () => { inFlight = false; };
      result.then(done, done);
    }
  }

  function tick() {
    if (env.isHidden()) { disarm(); return; }
    if (!relevant()) return;
    run();
  }

  // Run now if a whole interval has passed since the last run, then restart
  // the interval from that run so the next tick does not follow straight on.
  function catchUp() {
    disarm();
    const delay = env.stagger();
    wakeTimer = env.setTimeout(() => {
      wakeTimer = null;
      run();
      arm();
    }, delay);
  }

  function resume() {
    if (stopped || env.isHidden()) return;
    const sinceLast = env.now() - lastRun;
    if (sinceLast >= interval) {
      if (relevant()) catchUp();
      else arm(); // Off screen: wait for wake() or a later tick.
    } else {
      // Not due yet: keep the cadence by firing when it would have.
      disarm();
      wakeTimer = env.setTimeout(() => {
        wakeTimer = null;
        tick();
        arm();
      }, interval - sinceLast);
    }
  }

  function onVisibility() {
    if (stopped) return;
    if (env.isHidden()) disarm();
    else resume();
  }

  const unsubscribe = env.onVisibilityChange(onVisibility);
  // Created in a background tab: nothing runs until it is shown.
  if (!env.isHidden()) arm();

  return {
    /** Stop for good. */
    stop() {
      if (stopped) return;
      stopped = true;
      disarm();
      unsubscribe();
    },
    /** Change the rate; the new interval starts counting now. */
    setInterval(ms) {
      interval = ms;
      if (!stopped && !env.isHidden()) arm();
    },
    /** Run once now, whatever the visibility (an explicit user action). */
    runNow() {
      run();
    },
    /**
     * The caller's isRelevant() may have turned true (a pane scrolled back
     * into view): run promptly if a tick was missed.
     */
    wake() {
      if (stopped || env.isHidden() || wakeTimer !== null) return;
      if (env.now() - lastRun >= interval && relevant()) catchUp();
    },
  };
}

// ── DOM binding ──

let domEnv = null;

function getDomEnv() {
  if (domEnv) return domEnv;
  const hasDoc = typeof document !== 'undefined';
  const listeners = new Set();
  if (hasDoc) {
    // One document listener fans out to every poll.
    document.addEventListener('visibilitychange', () => {
      for (const cb of [...listeners]) cb();
    });
  }
  const now = () => Date.now();
  domEnv = {
    now,
    setInterval: (f, ms) => setInterval(f, ms),
    clearInterval: (id) => clearInterval(id),
    setTimeout: (f, ms) => setTimeout(f, ms),
    clearTimeout: (id) => clearTimeout(id),
    isHidden: () => hasDoc && document.visibilityState === 'hidden',
    onVisibilityChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    stagger: createStagger(now),
  };
  return domEnv;
}

// One IntersectionObserver for every pane that asks to be gated on being in
// view; it reports changes, so nothing is measured per tick.
let inViewObserver = null;
const inViewRecords = new Map();

function observeInView(el, onEnter) {
  if (typeof IntersectionObserver === 'undefined') {
    return { isInView: () => true, disconnect() {} };
  }
  if (!inViewObserver) {
    inViewObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const rec = inViewRecords.get(entry.target);
        if (!rec) continue;
        const was = rec.inView;
        rec.inView = entry.isIntersecting;
        if (!was && rec.inView) rec.onEnter();
      }
    });
  }
  // Assumed visible until the observer's first report, which follows
  // observe() within a frame.
  const rec = { inView: true, onEnter };
  inViewRecords.set(el, rec);
  inViewObserver.observe(el);
  return {
    isInView: () => rec.inView,
    disconnect() {
      inViewObserver.unobserve(el);
      inViewRecords.delete(el);
    },
  };
}

// An expanded pane covers the canvas with an opaque backdrop. It is not an
// intersection change, so it is read from the body class, and collapsing
// wakes the panes that were behind it.
const expandWatchers = new Set();
let expandObserver = null;
let wasExpanded = false;

function coveredByExpandedPane(el) {
  return typeof document !== 'undefined'
    && document.body.classList.contains('pane-expanded')
    && !el.classList.contains('expanded');
}

function watchExpandedCollapse(cb) {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return () => {};
  if (!expandObserver) {
    wasExpanded = document.body.classList.contains('pane-expanded');
    expandObserver = new MutationObserver(() => {
      const expanded = document.body.classList.contains('pane-expanded');
      if (wasExpanded && !expanded) for (const w of [...expandWatchers]) w();
      wasExpanded = expanded;
    });
    expandObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }
  expandWatchers.add(cb);
  return () => expandWatchers.delete(cb);
}

/**
 * Poll `fn` every `intervalMs` while the tab is visible.
 *
 * @param {() => any} fn
 * @param {number} intervalMs
 * @param {object} [opts]
 * @param {() => boolean} [opts.isRelevant] Extra condition checked per tick.
 * @param {Element} [opts.inViewOf] Also skip ticks while this element is out
 *   of the viewport, hidden, or behind an expanded pane; refresh promptly when
 *   it comes back. Only for polls whose result is used by nothing but the
 *   element itself.
 * @returns {{ stop(): void, setInterval(ms: number): void, runNow(): void, wake(): void }}
 */
export function createPoll(fn, intervalMs, opts = {}) {
  const { isRelevant, inViewOf } = opts;
  if (!inViewOf) return createPollWith(getDomEnv(), fn, intervalMs, { isRelevant });

  let handle = null;
  const view = observeInView(inViewOf, () => handle?.wake());
  const unwatch = watchExpandedCollapse(() => handle?.wake());
  handle = createPollWith(getDomEnv(), fn, intervalMs, {
    isRelevant: () => view.isInView()
      && !coveredByExpandedPane(inViewOf)
      && (!isRelevant || isRelevant()),
  });
  const stop = handle.stop;
  handle.stop = () => {
    stop();
    view.disconnect();
    unwatch();
  };
  return handle;
}
