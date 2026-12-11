/**
 * Module hooks that let a test import src/messageRouter.js for real while
 * replacing the two modules that would reach tmux and ttyd:
 *
 * - ./terminalManager.js: records closeTerminal calls. Importing the real one
 *   scans the instance's ttyd port slice at import time.
 * - ../services/tmux.js: an in-memory tmuxService that knows one terminal,
 *   'known-terminal', and rejects like the real one for any other id.
 *
 * Calls are recorded on globalThis.__routerStubCalls so the test can read them.
 *
 * Load with: node --import <this directory>/register-message-router-stubs.mjs
 */

const STUBS = {
  'stub:terminalManager': `
    const calls = (globalThis.__routerStubCalls ??= []);
    export const terminalManager = {
      async closeTerminal(id) { calls.push(['terminalManager.closeTerminal', id]); },
    };
  `,
  'stub:tmux': `
    const calls = (globalThis.__routerStubCalls ??= []);
    const known = new Set(['known-terminal']);
    export const tmuxService = {
      getTerminal(id) { return known.has(id) ? { id, tmuxSession: 'tc-' + id } : undefined; },
      async closeTerminal(id) {
        calls.push(['tmuxService.closeTerminal', id]);
        if (!known.has(id)) throw new Error('Terminal not found');
        known.delete(id);
      },
    };
  `,
};

export async function resolve(specifier, context, nextResolve) {
  if (context.parentURL && context.parentURL.endsWith('/src/messageRouter.js')) {
    if (specifier === './terminalManager.js') return { url: 'stub:terminalManager', shortCircuit: true };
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
