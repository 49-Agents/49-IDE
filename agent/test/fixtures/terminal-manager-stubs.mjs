/**
 * Module hooks that let a test import src/terminalManager.js for real.
 *
 * Importing it unstubbed would talk to tmux and, at import time, scan the
 * instance's ttyd port slice and kill whatever listens there. These hooks
 * hand terminalManager.js two stand-ins instead:
 *
 * - child_process: execSync and spawn throw, so the startup scan finds
 *   nothing and no ttyd is ever started.
 * - ../services/tmux.js: an in-memory tmuxService that knows no terminals
 *   and rejects the same way the real one does for an unknown id.
 *
 * Load with: node --import <this directory>/register-terminal-manager-stubs.mjs
 */

const STUBS = {
  'stub:child_process': `
    export function execSync() { throw new Error('execSync is stubbed in tests'); }
    export function spawn() { throw new Error('spawn is stubbed in tests'); }
  `,
  'stub:tmux': `
    export const tmuxService = {
      getTerminal() { return undefined; },
      async resizeTerminal() { throw new Error('Terminal not found'); },
      async scrollTerminal() {},
      async closeTerminal() { throw new Error('Terminal not found'); },
    };
  `,
};

export async function resolve(specifier, context, nextResolve) {
  if (context.parentURL && context.parentURL.endsWith('/src/terminalManager.js')) {
    if (specifier === 'child_process') return { url: 'stub:child_process', shortCircuit: true };
    if (specifier === '../services/tmux.js') return { url: 'stub:tmux', shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (STUBS[url] !== undefined) {
    return { format: 'module', source: STUBS[url], shortCircuit: true };
  }
  return nextLoad(url, context);
}
