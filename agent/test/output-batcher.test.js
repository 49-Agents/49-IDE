import test from 'node:test';
import assert from 'node:assert/strict';
import { createOutputBatcher } from '../src/outputBatcher.js';

/**
 * terminalManager batches ttyd output per terminal over a 10 ms window. The
 * first chunk after a quiet period must go out at once (a keystroke echo used
 * to wait the full window); later chunks inside the window are coalesced.
 */

function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map(); // id -> { at, fn }
  return {
    setTimer(fn, ms) { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer(id) { timers.delete(id); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
    get pending() { return timers.size; },
  };
}

function setup() {
  const clock = fakeClock();
  const sent = [];
  const batcher = createOutputBatcher({
    windowMs: 10,
    deliver: (id, buf) => sent.push([id, buf.toString()]),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { clock, sent, batcher };
}

const b = (s) => Buffer.from(s);

test('a single chunk is delivered at once', () => {
  const { clock, sent, batcher } = setup();
  batcher.push('t1', b('a'));
  assert.deepEqual(sent, [['t1', 'a']]);
  clock.advance(10);
  assert.deepEqual(sent, [['t1', 'a']]);
  assert.equal(clock.pending, 0);
  assert.equal(batcher.openWindows, 0);
});

test('a chunk after the window has closed is again delivered at once', () => {
  const { clock, sent, batcher } = setup();
  batcher.push('t1', b('a'));
  clock.advance(10);
  batcher.push('t1', b('b'));
  assert.deepEqual(sent, [['t1', 'a'], ['t1', 'b']]);
});

test('a burst inside the window is coalesced into one delivery', () => {
  const { clock, sent, batcher } = setup();
  batcher.push('t1', b('1'));
  batcher.push('t1', b('2'));
  clock.advance(3);
  batcher.push('t1', b('3'));
  batcher.push('t1', b('4'));
  assert.deepEqual(sent, [['t1', '1']]);
  clock.advance(7);
  assert.deepEqual(sent, [['t1', '1'], ['t1', '234']]);
});

test('a sustained flood sends at most one batch per window plus the leading chunk', () => {
  const { clock, sent, batcher } = setup();
  let expected = '';
  for (let i = 0; i < 100; i++) { batcher.push('t1', b(String(i % 10))); expected += i % 10; clock.advance(1); }
  clock.advance(30);
  assert.equal(sent.map(([, s]) => s).join(''), expected);
  assert.ok(sent.length <= 1 + Math.ceil(100 / 10), `got ${sent.length} deliveries`);
  assert.equal(clock.pending, 0);
});

test('order is preserved per terminal and terminals do not share a window', () => {
  const { clock, sent, batcher } = setup();
  batcher.push('t1', b('a1'));
  batcher.push('t2', b('b1'));
  batcher.push('t1', b('a2'));
  batcher.push('t2', b('b2'));
  clock.advance(10);
  batcher.push('t1', b('a3'));
  clock.advance(20);
  const of = (id) => sent.filter(([t]) => t === id).map(([, s]) => s).join('|');
  assert.equal(of('t1'), 'a1|a2|a3');
  assert.equal(of('t2'), 'b1|b2');
  assert.equal(clock.pending, 0);
});

test('flush during a window delivers what is held and stops the timer', () => {
  const { clock, sent, batcher } = setup();
  batcher.push('t1', b('a'));
  batcher.push('t1', b('b'));
  batcher.flush('t1');
  assert.deepEqual(sent, [['t1', 'a'], ['t1', 'b']]);
  assert.equal(clock.pending, 0);
  clock.advance(50);
  assert.equal(sent.length, 2);
  // The next chunk starts a new window and is sent at once
  batcher.push('t1', b('c'));
  assert.deepEqual(sent.at(-1), ['t1', 'c']);
});

test('flush with nothing held delivers nothing and leaves no timer', () => {
  const { clock, sent, batcher } = setup();
  batcher.push('t1', b('a'));
  batcher.flush('t1');
  batcher.flush('t1');
  batcher.flush('unknown');
  assert.deepEqual(sent, [['t1', 'a']]);
  assert.equal(clock.pending, 0);
  assert.equal(batcher.openWindows, 0);
});

test('flush of one terminal does not touch another', () => {
  const { clock, sent, batcher } = setup();
  batcher.push('t1', b('a1'));
  batcher.push('t2', b('b1'));
  batcher.push('t2', b('b2'));
  batcher.flush('t1');
  assert.equal(clock.pending, 1);
  clock.advance(10);
  assert.deepEqual(sent.filter(([t]) => t === 't2'), [['t2', 'b1'], ['t2', 'b2']]);
});

test('delivery that drops the data (terminal gone) still lets the window close', () => {
  const clock = fakeClock();
  let live = true;
  const sent = [];
  const batcher = createOutputBatcher({
    deliver: (id, buf) => { if (!live) return false; sent.push(buf.toString()); return true; },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  batcher.push('t1', b('a'));
  batcher.push('t1', b('b'));
  live = false;
  clock.advance(10);
  assert.deepEqual(sent, ['a']);
  // Nothing was sent, so the window is not re-opened
  assert.equal(clock.pending, 0);
  assert.equal(batcher.openWindows, 0);
});

test('a listener that throws on the leading chunk still opens the window', () => {
  const clock = fakeClock();
  const sent = [];
  let fail = true;
  const batcher = createOutputBatcher({
    deliver: (id, buf) => { if (fail) { fail = false; throw new Error('boom'); } sent.push(buf.toString()); },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  assert.throws(() => batcher.push('t1', b('a')), /boom/);
  assert.equal(batcher.openWindows, 1);
  batcher.push('t1', b('b'));
  batcher.push('t1', b('c'));
  clock.advance(30);
  assert.deepEqual(sent, ['bc']);
  assert.equal(clock.pending, 0);
});

test('a timer handle of 0 is still cleared by flush', () => {
  let next = 0;
  const live = new Set();
  const batcher = createOutputBatcher({
    deliver: () => {},
    setTimer: () => { const id = next++; live.add(id); return id; },
    clearTimer: (id) => live.delete(id),
  });
  batcher.push('t1', b('a'));
  batcher.flush('t1');
  assert.equal(live.size, 0);
  assert.equal(batcher.openWindows, 0);
});

test('binary data is concatenated byte for byte', () => {
  const clock = fakeClock();
  const got = [];
  const bat = createOutputBatcher({ deliver: (id, buf) => got.push(buf), setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const parts = [Buffer.from([0, 255, 128]), Buffer.from([1]), Buffer.from([0xe2, 0x82]), Buffer.from([0xac])];
  for (const p of parts) bat.push('t', p);
  clock.advance(10);
  assert.deepEqual(Buffer.concat(got), Buffer.concat(parts));
  assert.equal(got.length, 2);
});
