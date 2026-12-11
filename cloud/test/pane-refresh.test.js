import test from 'node:test';
import assert from 'node:assert/strict';
import { clearPaneRefresh } from '../src-client/modules/pane-refresh.js';

/**
 * Git-graph, folder and beads panes poll their agent through a handle that
 * lives in a per-type Map. Their render functions re-run whenever an agent
 * reconnects, so without this teardown each render overwrote the Map entry and
 * stranded the previous timer: unreachable, still firing, still holding the
 * detached pane subtree alive through its closure.
 *
 * These tests pin the teardown contract rather than any one render function,
 * so they keep describing the requirement if the call sites move.
 */

/** Stand-in poll handles that record which ones were stopped. */
function fakePolls() {
  const stopped = [];
  const poll = (id) => ({ stop: () => stopped.push(id) });
  return { stopped, poll };
}

function withTimers(fn) {
  fn(fakePolls());
}

test('stops the poll and drops the entry', () => {
  withTimers(({ stopped: cleared, poll }) => {
    const panes = new Map([['p1', { poll: poll(42) }]]);
    clearPaneRefresh(panes, 'p1');
    assert.deepEqual(cleared, [42]);
    assert.equal(panes.has('p1'), false);
  });
});

test('a re-render never strands the previous timer', () => {
  withTimers(({ stopped: cleared, poll }) => {
    const panes = new Map();

    // Three renders of the same pane, as an agent flapping offline/online
    // would produce. Each starts a new poll after tearing down the last.
    for (const id of [1, 2, 3]) {
      clearPaneRefresh(panes, 'p1');
      panes.set('p1', { poll: poll(id) });
    }

    // Timers 1 and 2 were superseded and must have been cleared; 3 is live.
    assert.deepEqual(cleared, [1, 2]);
    assert.ok(panes.get('p1').poll, 'the third poll is still registered');
    assert.equal(panes.size, 1, 'one entry per pane id, not one per render');
  });
});

test('leaves other panes untouched', () => {
  withTimers(({ stopped: cleared, poll }) => {
    const panes = new Map([['p1', { poll: poll(1) }], ['p2', { poll: poll(2) }]]);
    clearPaneRefresh(panes, 'p1');
    assert.deepEqual(cleared, [1]);
    assert.equal(panes.has('p2'), true);
  });
});

test('tolerates a first render, a missing poll, and a missing map', () => {
  withTimers(({ stopped: cleared }) => {
    const panes = new Map();
    // First render: nothing registered yet.
    clearPaneRefresh(panes, 'never-rendered');
    // Entry exists but the poll was never started.
    panes.set('p1', {});
    clearPaneRefresh(panes, 'p1');
    assert.equal(panes.has('p1'), false);
    // Map absent entirely — must not throw.
    clearPaneRefresh(undefined, 'p1');
    assert.deepEqual(cleared, [], 'nothing to clear, so nothing cleared');
  });
});
