import test from 'node:test';
import assert from 'node:assert/strict';
import { createPollWith, createStagger, WAKE_STAGGER_MS } from '../src-client/modules/poll.js';

/**
 * Pane polls used to be bare setIntervals that kept fetching while the tab was
 * in the background. createPollWith is the scheduling core of their
 * replacement; these tests drive it with a fake clock and a fake visibility
 * source, so they describe the timing contract without a browser.
 */

/** A fake clock with setInterval/setTimeout and a visibility switch. */
function fakeEnv({ hidden = false } = {}) {
  let t = 0;
  let nextId = 1;
  const timers = new Map(); // id -> { at, every, fn }
  const visListeners = new Set();
  const env = {
    hidden,
    now: () => t,
    setInterval(fn, ms) { const id = nextId++; timers.set(id, { at: t + ms, every: ms, fn }); return id; },
    clearInterval(id) { timers.delete(id); },
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { at: t + ms, every: 0, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    isHidden: () => env.hidden,
    onVisibilityChange(cb) { visListeners.add(cb); return () => visListeners.delete(cb); },
    stagger: () => 0,
    /** Advance the clock, firing timers in order. */
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let nextIdKey = null, next = null;
        for (const [id, tm] of timers) {
          if (tm.at <= end && (!next || tm.at < next.at)) { next = tm; nextIdKey = id; }
        }
        if (!next) break;
        t = next.at;
        if (next.every) next.at += next.every; else timers.delete(nextIdKey);
        next.fn();
      }
      t = end;
    },
    setHidden(h) { env.hidden = h; for (const cb of [...visListeners]) cb(); },
    liveTimers: () => timers.size,
    listenerCount: () => visListeners.size,
  };
  return env;
}

function counter() {
  const calls = [];
  const fn = () => { calls.push(true); };
  return { fn, calls };
}

test('runs on the interval while visible, same cadence as setInterval', () => {
  const env = fakeEnv();
  const { fn, calls } = counter();
  createPollWith(env, fn, 5000);
  env.advance(4999);
  assert.equal(calls.length, 0, 'no immediate run: callers do their own first fetch');
  env.advance(1);
  assert.equal(calls.length, 1);
  env.advance(20000);
  assert.equal(calls.length, 5);
});

test('runs nothing and keeps no timer while the tab is hidden', () => {
  const env = fakeEnv();
  const { fn, calls } = counter();
  createPollWith(env, fn, 5000);
  env.advance(5000);
  assert.equal(calls.length, 1);
  env.setHidden(true);
  assert.equal(env.liveTimers(), 0);
  env.advance(60 * 60 * 1000);
  assert.equal(calls.length, 1);
});

test('showing the tab after a missed interval refreshes at once', () => {
  const env = fakeEnv();
  const { fn, calls } = counter();
  createPollWith(env, fn, 5000);
  env.setHidden(true);
  env.advance(60000);
  env.setHidden(false);
  env.advance(0);
  assert.equal(calls.length, 1, 'one catch-up run, not one per missed tick');
  // Then the normal cadence restarts from that run.
  env.advance(4999);
  assert.equal(calls.length, 1);
  env.advance(1);
  assert.equal(calls.length, 2);
});

test('a short hide keeps the cadence instead of running early', () => {
  const env = fakeEnv();
  const { fn, calls } = counter();
  createPollWith(env, fn, 5000);
  env.advance(1000);
  env.setHidden(true);
  env.advance(1000);
  env.setHidden(false);
  env.advance(2999);
  assert.equal(calls.length, 0);
  env.advance(1);
  assert.equal(calls.length, 1, 'fires when it would have without the hide');
  env.advance(5000);
  assert.equal(calls.length, 2);
});

test('a poll created in a hidden tab waits until it is shown', () => {
  const env = fakeEnv({ hidden: true });
  const { fn, calls } = counter();
  createPollWith(env, fn, 5000);
  env.advance(30000);
  assert.equal(calls.length, 0);
  env.setHidden(false);
  env.advance(0);
  assert.equal(calls.length, 1);
});

test('skips a tick while the previous call is still in flight', async () => {
  const env = fakeEnv();
  let resolve;
  let calls = 0;
  const fn = () => { calls++; return new Promise(r => { resolve = r; }); };
  createPollWith(env, fn, 1000);
  env.advance(1000);
  assert.equal(calls, 1);
  env.advance(3000);
  assert.equal(calls, 1, 'three ticks skipped while the first is pending');
  resolve();
  await Promise.resolve();
  env.advance(1000);
  assert.equal(calls, 2);
});

test('a rejected call does not wedge the poll', async () => {
  const env = fakeEnv();
  let calls = 0;
  const fn = () => { calls++; return Promise.reject(new Error('agent offline')); };
  createPollWith(env, fn, 1000);
  env.advance(1000);
  await new Promise(r => setImmediate(r));
  env.advance(1000);
  assert.equal(calls, 2);
});

test('isRelevant false skips ticks; wake() catches up once', () => {
  const env = fakeEnv();
  const { fn, calls } = counter();
  let inView = true;
  const poll = createPollWith(env, fn, 5000, { isRelevant: () => inView });
  inView = false;
  env.advance(20000);
  assert.equal(calls.length, 0);
  inView = true;
  poll.wake();
  env.advance(0);
  assert.equal(calls.length, 1);
  env.advance(4999);
  assert.equal(calls.length, 1, 'interval restarted from the catch-up run');
  env.advance(1);
  assert.equal(calls.length, 2);
});

test('wake() does nothing when no interval was missed', () => {
  const env = fakeEnv();
  const { fn, calls } = counter();
  const poll = createPollWith(env, fn, 5000, { isRelevant: () => true });
  env.advance(2000);
  poll.wake();
  env.advance(0);
  assert.equal(calls.length, 0);
});

test('showing the tab does not run a poll that is out of view', () => {
  const env = fakeEnv();
  const { fn, calls } = counter();
  let inView = false;
  const poll = createPollWith(env, fn, 5000, { isRelevant: () => inView });
  env.setHidden(true);
  env.advance(60000);
  env.setHidden(false);
  env.advance(10000);
  assert.equal(calls.length, 0);
  inView = true;
  poll.wake();
  env.advance(0);
  assert.equal(calls.length, 1);
});

test('setInterval changes the rate from now, on the one timer', () => {
  const env = fakeEnv();
  const { fn, calls } = counter();
  const poll = createPollWith(env, fn, 30000);
  env.advance(10000);
  poll.setInterval(1000);
  assert.equal(env.liveTimers(), 1);
  env.advance(3000);
  assert.equal(calls.length, 3);
  poll.setInterval(30000);
  assert.equal(env.liveTimers(), 1);
  env.advance(29999);
  assert.equal(calls.length, 3);
  env.advance(1);
  assert.equal(calls.length, 4);
});

test('stop() leaves no timer and no listener, whatever the rate history', () => {
  const env = fakeEnv();
  const { fn, calls } = counter();
  const poll = createPollWith(env, fn, 30000);
  poll.setInterval(1000);
  poll.setInterval(30000);
  poll.setInterval(1000);
  poll.stop();
  assert.equal(env.liveTimers(), 0);
  assert.equal(env.listenerCount(), 0);
  env.advance(60000);
  env.setHidden(true);
  env.setHidden(false);
  env.advance(60000);
  assert.equal(calls.length, 0);
  poll.setInterval(1000);
  assert.equal(env.liveTimers(), 0, 'a stopped poll cannot be re-armed');
});

test('stop() during a pending catch-up cancels it', () => {
  const env = fakeEnv();
  env.stagger = () => 100;
  const { fn, calls } = counter();
  const poll = createPollWith(env, fn, 5000);
  env.setHidden(true);
  env.advance(10000);
  env.setHidden(false);
  poll.stop();
  env.advance(1000);
  assert.equal(calls.length, 0);
  assert.equal(env.liveTimers(), 0);
});

test('runNow() runs immediately regardless of the schedule', () => {
  const env = fakeEnv();
  const { fn, calls } = counter();
  const poll = createPollWith(env, fn, 30000);
  poll.runNow();
  assert.equal(calls.length, 1);
});

test('stagger spreads wakes that arrive together, and resets afterwards', () => {
  let t = 0;
  const stagger = createStagger(() => t);
  assert.deepEqual([stagger(), stagger(), stagger()], [0, WAKE_STAGGER_MS, 2 * WAKE_STAGGER_MS]);
  t = 5000;
  assert.equal(stagger(), 0);
});

test('twenty overdue polls are spread out on return, not fired together', () => {
  const env = fakeEnv();
  env.stagger = createStagger(env.now);
  const runs = [];
  for (let i = 0; i < 20; i++) createPollWith(env, () => runs.push(env.now()), 5000);
  env.setHidden(true);
  env.advance(60000);
  const shownAt = env.now();
  env.setHidden(false);
  env.advance(1000);
  assert.equal(runs.length, 20);
  assert.equal(new Set(runs).size, 20, 'each at its own time');
  assert.ok(Math.max(...runs) - shownAt < 1000, 'all within a second of showing the tab');
});
