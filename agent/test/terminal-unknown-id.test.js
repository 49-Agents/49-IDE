import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath, pathToFileURL } from 'url';

/**
 * A browser tab can outlive its terminals: delete them from another device
 * and the open tab keeps sending terminal:resize for ids this agent no longer
 * knows. tmuxService rejects those with "Terminal not found". If
 * terminalManager fires that call without handling the rejection, Node treats
 * it as unhandled and the whole agent process exits.
 *
 * Each case runs in a child process, because an unhandled rejection kills the
 * process it happens in, and that is exactly the failure being tested. The
 * child imports the real terminalManager with tmux and child_process stubbed
 * (see fixtures/terminal-manager-stubs.mjs), so no tmux or ttyd is touched.
 */

const here = dirname(fileURLToPath(import.meta.url));
const register = pathToFileURL(join(here, 'fixtures', 'register-terminal-manager-stubs.mjs')).href;
const terminalManagerUrl = pathToFileURL(join(here, '..', 'src', 'terminalManager.js')).href;

function runWithTerminalManager(body) {
  const configDir = mkdtempSync(join(tmpdir(), 'agent-tm-test-'));
  const script = `
    const { terminalManager } = await import(${JSON.stringify(terminalManagerUrl)});
    ${body}
    // Give any stray rejection time to surface before declaring survival.
    await new Promise((r) => setTimeout(r, 50));
    console.log('agent still running');
  `;
  try {
    return spawnSync(process.execPath, ['--import', register, '--input-type=module', '-e', script], {
      encoding: 'utf-8',
      timeout: 15000,
      env: { ...process.env, TC_CONFIG_DIR: configDir, TC_INSTANCE: 'unit-test', TC_CLOUD_URL: '' },
    });
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}

test('a resize for an unknown terminal does not kill the agent', () => {
  const result = runWithTerminalManager(`
    terminalManager.resizeTerminal('0b5e7c1a-gone-terminal', 120, 40, 800, 600);
  `);
  assert.equal(result.status, 0, `agent exited with ${result.status}:\n${result.stderr}`);
  assert.match(result.stdout, /agent still running/);
  assert.match(result.stderr, /tmux resize failed for 0b5e7c1a: Terminal not found/);
});

test('a resize without a terminal id does not kill the agent', () => {
  const result = runWithTerminalManager(`
    terminalManager.resizeTerminal(undefined, 120, 40);
  `);
  assert.equal(result.status, 0, `agent exited with ${result.status}:\n${result.stderr}`);
  assert.match(result.stdout, /agent still running/);
});
