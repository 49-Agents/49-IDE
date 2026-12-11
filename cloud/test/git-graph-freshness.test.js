import test from 'node:test';
import assert from 'node:assert/strict';
import {
  graphDataPath,
  sinceFor,
  classifyGraphResponse,
  commitAgesKey,
} from '../src-client/modules/git-graph-freshness.js';

/**
 * The git graph pane asks its agent "has this changed?" by sending the etag
 * of the data it holds. Clients and agents ship separately, so the request
 * must degrade to today's full fetch against an agent that does not know the
 * parameter, and an "unchanged" answer must only ever be trusted for the
 * exact data the pane is showing.
 */

const held = (etag, mode = 'svg') => ({ etag, mode, data: { commits: [] } });

test('the first fetch asks for the full payload', () => {
  assert.equal(graphDataPath('p1', { maxCommits: 200, mode: 'svg', held: null }), '/api/git-graphs/p1/data?maxCommits=200');
});

test('ASCII mode keeps its parameter', () => {
  assert.equal(graphDataPath('p1', { maxCommits: 200, mode: 'ascii' }), '/api/git-graphs/p1/data?maxCommits=200&mode=ascii');
});

test('a poll with data held sends its etag, encoded', () => {
  assert.equal(
    graphDataPath('p1', { maxCommits: 200, mode: 'svg', held: held('a1-b&c') }),
    '/api/git-graphs/p1/data?maxCommits=200&since=a1-b%26c',
  );
});

test('a forced refresh or a mode change asks for the full payload', () => {
  assert.equal(sinceFor(held('e1'), 'svg', true), null);
  assert.equal(sinceFor(held('e1', 'svg'), 'ascii'), null);
  assert.equal(sinceFor(held('e1', 'ascii'), 'ascii'), 'e1');
});

test('data from an old agent has no etag, so every poll stays a full fetch', () => {
  const oldAgentBody = { branch: 'main', clean: true, commits: [] };
  assert.equal(classifyGraphResponse(oldAgentBody, null, null), 'data');
  const h = { etag: oldAgentBody.etag, mode: 'svg', data: oldAgentBody };
  assert.equal(sinceFor(h, 'svg'), null);
  assert.equal(graphDataPath('p1', { maxCommits: 200, mode: 'svg', held: h }), '/api/git-graphs/p1/data?maxCommits=200');
});

test('a full answer from a new agent is data, even when an etag was sent', () => {
  assert.equal(classifyGraphResponse({ branch: 'dev', commits: [], etag: 'e2' }, 'e1', held('e1')), 'data');
});

test('"unchanged" is trusted only for the etag that was sent and is still held', () => {
  assert.equal(classifyGraphResponse({ unchanged: true, etag: 'e1' }, 'e1', held('e1')), 'unchanged');
  // Not asked for.
  assert.equal(classifyGraphResponse({ unchanged: true, etag: 'e1' }, null, held('e1')), 'ignore');
  // For some other etag.
  assert.equal(classifyGraphResponse({ unchanged: true, etag: 'e0' }, 'e1', held('e1')), 'ignore');
  // A late answer: the pane has moved on to newer data meanwhile.
  assert.equal(classifyGraphResponse({ unchanged: true, etag: 'e1' }, 'e1', held('e2')), 'ignore');
  // The held data was dropped (an error came in between).
  assert.equal(classifyGraphResponse({ unchanged: true, etag: 'e1' }, 'e1', null), 'ignore');
});

test('an error is an error, never "unchanged"', () => {
  assert.equal(classifyGraphResponse({ error: 'not a git repository' }, 'e1', held('e1')), 'error');
  assert.equal(classifyGraphResponse({ error: 'x', unchanged: true, etag: 'e1' }, 'e1', held('e1')), 'error');
});

test('an empty or malformed body is ignored', () => {
  assert.equal(classifyGraphResponse(null, 'e1', held('e1')), 'ignore');
  assert.equal(classifyGraphResponse('oops', 'e1', held('e1')), 'ignore');
});

test('commit ages key follows the clock, not just the data', () => {
  const commits = [{ timestamp: 100 }, {}, { timestamp: 200 }];
  let now = 0;
  const rel = (ts) => `${Math.floor((now - ts) / 60)}m`;
  now = 300;
  const a = commitAgesKey(commits, rel);
  assert.equal(a, '3m||1m');
  now = 310;
  assert.equal(commitAgesKey(commits, rel), a);
  now = 400;
  assert.notEqual(commitAgesKey(commits, rel), a);
  assert.equal(commitAgesKey(undefined, rel), '');
});
