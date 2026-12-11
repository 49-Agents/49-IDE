/**
 * Per-terminal output batching with a leading-edge flush.
 *
 * When no batch window is open for a terminal, a chunk is delivered at once
 * and a window of `windowMs` opens. Chunks that arrive inside the window are
 * held and delivered together when it closes; the window then re-opens only
 * if something was delivered, so a quiet terminal returns to sending its
 * next chunk immediately. A flood therefore still collapses into at most one
 * delivery per window (plus the leading one), while a lone keystroke echo is
 * not held back.
 *
 * `deliver(id, buffer)` is called with the chunk or the concatenated batch;
 * it returns false when the data could not be sent (the terminal is gone),
 * in which case the window is not re-opened. Timers are injectable for tests.
 */
export function createOutputBatcher({
  windowMs = 10,
  deliver,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const pending = new Map(); // id -> Buffer[] held in the open window
  const timers = new Map();  // id -> timer of the open window

  function openWindow(id) {
    timers.set(id, setTimer(() => {
      timers.delete(id);
      const chunks = pending.get(id);
      pending.delete(id);
      if (!chunks || chunks.length === 0) return;
      if (deliver(id, Buffer.concat(chunks)) !== false) openWindow(id);
    }, windowMs));
  }

  return {
    push(id, chunk) {
      if (!timers.has(id)) {
        // Open the window even if a listener throws, so batching keeps working
        try { deliver(id, chunk); } finally { openWindow(id); }
        return;
      }
      let chunks = pending.get(id);
      if (!chunks) { chunks = []; pending.set(id, chunks); }
      chunks.push(chunk);
    },

    /** Deliver whatever is held for `id` now and close its window. */
    flush(id) {
      if (timers.has(id)) { clearTimer(timers.get(id)); timers.delete(id); }
      const chunks = pending.get(id);
      pending.delete(id);
      if (!chunks || chunks.length === 0) return;
      deliver(id, Buffer.concat(chunks));
    },

    /** Number of terminals with an open window (for tests). */
    get openWindows() { return timers.size; },
  };
}
