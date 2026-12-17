import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const app = readFileSync(join(here, '..', 'src-client', 'app.js'), 'utf-8');
const hud = readFileSync(join(here, '..', 'src-client', 'modules', 'hud.js'), 'utf-8');

/**
 * The Machines card showed "loading..." for about 30 seconds after every page
 * load, agent reconnect or agent event. updateAgentsHud() rebuilds the HUD's
 * device list from the agent list, which has no metrics, and only pollHud()
 * fills metrics in. The poll at init runs before agents:list has arrived, so
 * the first real fetch was the 30s slow-poll tick.
 *
 * app.js touches window at import, so this pins the wiring in the source.
 */

function body(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} not found`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`${name} has no closing brace`);
}

test('updateAgentsHud fetches metrics when an agent is online', () => {
  const fn = body(app, 'updateAgentsHud');
  const rebuild = fn.indexOf('getHudData().devices =');
  const poll = fn.indexOf('pollHud()');
  assert.ok(rebuild !== -1 && poll !== -1, 'rebuilds devices and polls');
  assert.ok(poll > rebuild, 'polls after the metric-less rebuild, not before');
  assert.match(fn, /if \(agents\.some\(a => a\.online\)\) pollHud\(\);/);
});

test('the only other source of metrics is still the slow poll', () => {
  // If this changes (for example metrics pushed over the socket), the
  // immediate poll above may no longer be needed.
  assert.match(hud, /const HUD_POLL_SLOW = 30000;/);
  assert.match(hud, /agentRequest\('GET', '\/api\/metrics'/);
});
