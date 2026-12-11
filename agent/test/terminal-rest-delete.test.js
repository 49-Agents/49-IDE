import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath, pathToFileURL } from 'url';

/**
 * DELETE /api/terminals/:id must close a terminal the same way the
 * terminal:close message does: through terminalManager.closeTerminal, which
 * stops the terminal's ttyd process and frees its port before killing the
 * tmux session. Calling tmuxService.closeTerminal directly killed only the
 * tmux session, so every REST delete left a ttyd process holding a port
 * until the agent ran out of ports and could not open new terminals.
 *
 * The router is imported for real in a child process, with terminalManager
 * and tmuxService stubbed (see fixtures/message-router-stubs.mjs), so no
 * tmux or ttyd is touched and the agent's data directory is a temp dir.
 */

const here = dirname(fileURLToPath(import.meta.url));
const register = pathToFileURL(join(here, 'fixtures', 'register-message-router-stubs.mjs')).href;
const routerUrl = pathToFileURL(join(here, '..', 'src', 'messageRouter.js')).href;

function deleteTerminal(id) {
  const configDir = mkdtempSync(join(tmpdir(), 'agent-router-test-'));
  const script = `
    const { createMessageRouter } = await import(${JSON.stringify(routerUrl)});
    const sent = [];
    const handleMessage = createMessageRouter((type, payload, extra) => sent.push({ type, payload, extra }));
    await handleMessage({ type: 'request', id: 'req-1', payload: { method: 'DELETE', path: '/api/terminals/${id}' } });
    const response = sent.find((m) => m.type === 'response');
    console.log(JSON.stringify({
      calls: globalThis.__routerStubCalls || [],
      response: response && response.payload,
      sentTypes: sent.map((m) => m.type),
    }));
    process.exit(0);
  `;
  try {
    const result = spawnSync(process.execPath, ['--import', register, '--input-type=module', '-e', script], {
      encoding: 'utf-8',
      timeout: 15000,
      env: { ...process.env, TC_CONFIG_DIR: configDir, TC_INSTANCE: 'unit-test', TC_CLOUD_URL: '' },
    });
    assert.equal(result.status, 0, `router child exited with ${result.status}:\n${result.stderr}`);
    const lastLine = result.stdout.trim().split('\n').pop();
    return JSON.parse(lastLine);
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}

test('REST delete closes the terminal through terminalManager, which stops ttyd', () => {
  const { calls, response, sentTypes } = deleteTerminal('known-terminal');
  assert.deepEqual(calls, [['terminalManager.closeTerminal', 'known-terminal']]);
  assert.deepEqual(response, { status: 200, body: { success: true } });
  // Browsers showing the pane learn it is gone, as with terminal:close.
  assert.ok(sentTypes.includes('terminal:closed'), `sent: ${sentTypes.join(', ')}`);
});

test('REST delete of an unknown terminal answers 404 and closes nothing', () => {
  const { calls, response } = deleteTerminal('no-such-terminal');
  assert.deepEqual(calls, []);
  assert.deepEqual(response, { status: 404, body: { error: 'Terminal not found' } });
});
