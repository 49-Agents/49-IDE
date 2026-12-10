import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const appJs = readFileSync(join(here, '..', 'src-client/app.js'), 'utf8');

/**
 * app.js owns the tracker as `_telemetry` and hands it to the modules as
 * `_ctx.telemetry`. Inside app.js itself there is no binding called
 * `telemetry`, so a call written the module way is a ReferenceError that only
 * surfaces at runtime, on whichever path happens to reach it.
 */
test('app.js only reaches the tracker through its own _telemetry binding', () => {
  const stray = [];
  appJs.split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    if (/(?<![\w.$])telemetry\./.test(line)) stray.push(`${i + 1}: ${line.trim()}`);
  });
  assert.deepEqual(stray, []);
});
