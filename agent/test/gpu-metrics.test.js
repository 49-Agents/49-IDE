import test from 'node:test';
import assert from 'node:assert/strict';
import { createGpuReader, GPU_REPROBE_MS } from '../services/metrics.js';

/**
 * The metrics push ran nvidia-smi every 5 s on machines that do not have it.
 * The reader now stops asking for a while once the binary is missing, and
 * still reports a GPU where nvidia-smi works.
 */

function fakeClock() {
  let t = 1_000_000;
  return { now: () => t, advance: ms => { t += ms; } };
}

function failing(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

test('a working nvidia-smi is read on every call', async () => {
  let calls = 0;
  const read = createGpuReader({ run: async () => { calls++; return { stdout: '37, 2048, 8192\n12, 1, 2\n' }; } });
  assert.deepEqual(await read(), { utilization: 37, memUsed: 2048 * 1024 * 1024, memTotal: 8192 * 1024 * 1024 });
  await read();
  assert.equal(calls, 2);
});

test('a missing nvidia-smi is not called again until the re-probe time', async () => {
  const clock = fakeClock();
  let calls = 0;
  const read = createGpuReader({ now: clock.now, run: async () => { calls++; throw failing('ENOENT'); } });
  assert.equal(await read(), null);
  let elapsed = 0;
  while (elapsed + 5000 < GPU_REPROBE_MS) {
    clock.advance(5000);
    elapsed += 5000;
    assert.equal(await read(), null);
  }
  assert.equal(calls, 1);
  clock.advance(GPU_REPROBE_MS - elapsed);
  await read();
  assert.equal(calls, 2);
});

test('a GPU that appears later is picked up at the re-probe', async () => {
  const clock = fakeClock();
  let installed = false;
  const read = createGpuReader({
    now: clock.now,
    run: async () => {
      if (!installed) throw failing('ENOENT');
      return { stdout: '5, 100, 200' };
    },
  });
  assert.equal(await read(), null);
  installed = true;
  clock.advance(GPU_REPROBE_MS);
  assert.equal((await read()).utilization, 5);
});

test('nvidia-smi that has never worked (no driver) backs off too', async () => {
  const clock = fakeClock();
  let calls = 0;
  const read = createGpuReader({ now: clock.now, run: async () => { calls++; throw Object.assign(new Error('driver'), { code: 9 }); } });
  assert.equal(await read(), null);
  clock.advance(5000);
  assert.equal(await read(), null);
  assert.equal(calls, 1);
  clock.advance(GPU_REPROBE_MS);
  await read();
  assert.equal(calls, 2);
});

test('after a good reading, failures are retried on the next tick, as before', async () => {
  let calls = 0;
  const read = createGpuReader({
    run: async () => {
      calls++;
      if (calls === 1) return { stdout: '1, 2, 3' };
      throw Object.assign(new Error('driver'), { code: 9 });
    },
  });
  await read();
  assert.equal(await read(), null);
  assert.equal(await read(), null);
  assert.equal(calls, 3);
});

test('a timeout is retried on the next tick even before a first reading', async () => {
  let calls = 0;
  const read = createGpuReader({ run: async () => { calls++; throw Object.assign(new Error('timeout'), { code: null, killed: true, signal: 'SIGTERM' }); } });
  assert.equal(await read(), null);
  assert.equal(await read(), null);
  assert.equal(calls, 2);
});

test('empty output means no GPU', async () => {
  const read = createGpuReader({ run: async () => ({ stdout: '\n' }) });
  assert.equal(await read(), null);
});
