import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, appendFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import {
  graphEtag,
  graphDataResponse,
  createGraphDataCache,
  repoFingerprint,
} from '../services/gitGraphFreshness.js';

/**
 * A git graph pane polls every 5 s. These tests pin two things:
 *
 *  - The "unchanged" answer is only ever given to a client that asked for it
 *    with the etag of the data it holds, never for an error, and never across
 *    an agent restart. Clients and agents ship separately, so both mixed
 *    version pairs have to keep working.
 *  - The cheap repository fingerprint never hides a change the pane shows:
 *    after each kind of change the next poll returns the same data a fresh
 *    full fetch would.
 */

const PAYLOAD = {
  branch: 'main',
  uncommitted: { total: 0, staged: 0, unstaged: 0, untracked: 0 },
  clean: true,
  commits: [{ hash: 'abc1234', parents: [], author: 'A', subject: 's', refs: 'HEAD -> main', timestamp: 1 }],
  repoPath: '/tmp/repo',
  timestamp: 1000,
};

// ── etag and response decision ──

test('the etag ignores the fetch time but nothing else', () => {
  const a = graphEtag(PAYLOAD, 'i1');
  assert.equal(graphEtag({ ...PAYLOAD, timestamp: 2000 }, 'i1'), a);
  assert.notEqual(graphEtag({ ...PAYLOAD, branch: 'dev' }, 'i1'), a);
  assert.notEqual(graphEtag({ ...PAYLOAD, uncommitted: { ...PAYLOAD.uncommitted, untracked: 1 } }, 'i1'), a);
  assert.notEqual(graphEtag({ ...PAYLOAD, asciiGraph: '* abc1234 s\n' }, 'i1'), a);
});

test('the etag differs between agent processes', () => {
  assert.notEqual(graphEtag(PAYLOAD, 'i1'), graphEtag(PAYLOAD, 'i2'));
});

test('an old client that sends no etag always gets the full payload', () => {
  const body = graphDataResponse(PAYLOAD, undefined, 'i1');
  assert.equal(body.unchanged, undefined);
  assert.deepEqual(body.commits, PAYLOAD.commits);
  assert.equal(body.etag, graphEtag(PAYLOAD, 'i1'));
});

test('an empty etag is not a match', () => {
  assert.equal(graphDataResponse(PAYLOAD, '', 'i1').unchanged, undefined);
});

test('a client holding the current etag gets a tiny "unchanged" answer', () => {
  const etag = graphEtag(PAYLOAD, 'i1');
  const body = graphDataResponse({ ...PAYLOAD, timestamp: 5000 }, etag, 'i1');
  assert.deepEqual(body, { unchanged: true, etag });
});

test('a client holding an older etag gets the full payload with the new one', () => {
  const old = graphEtag(PAYLOAD, 'i1');
  const next = { ...PAYLOAD, branch: 'dev' };
  const body = graphDataResponse(next, old, 'i1');
  assert.equal(body.unchanged, undefined);
  assert.equal(body.branch, 'dev');
  assert.equal(body.etag, graphEtag(next, 'i1'));
});

test('a restarted agent answers an etag from before the restart in full', () => {
  const before = graphEtag(PAYLOAD, 'i1');
  const body = graphDataResponse(PAYLOAD, before, 'i2');
  assert.equal(body.unchanged, undefined);
  assert.ok(body.commits);
});

test('errors pass through without an etag and are never "unchanged"', () => {
  const err = { error: 'not a git repository', repoPath: '/tmp/x', timestamp: 1 };
  assert.deepEqual(graphDataResponse(err, graphEtag(err, 'i1'), 'i1'), err);
  assert.equal(graphDataResponse(err, undefined, 'i1').etag, undefined);
});

// ── cache decision with a fake fingerprint ──

function fakeCache({ fingerprints, payloads }) {
  const calls = { fetch: 0 };
  let i = 0;
  const cache = createGraphDataCache({
    fingerprint: async () => fingerprints[Math.min(i, fingerprints.length - 1)],
    fetchGraphData: async () => {
      const p = payloads[Math.min(calls.fetch, payloads.length - 1)];
      calls.fetch++;
      return { ...p };
    },
  });
  return { cache, calls, next: () => { i++; } };
}

test('an unchanged fingerprint reuses the payload without a full fetch', async () => {
  const { cache, calls, next } = fakeCache({ fingerprints: ['a'], payloads: [PAYLOAD] });
  await cache.get('/r', 50);
  next();
  const again = await cache.get('/r', 50);
  assert.equal(calls.fetch, 1);
  assert.deepEqual(again.commits, PAYLOAD.commits);
});

test('a changed fingerprint runs the full fetch', async () => {
  const { cache, calls, next } = fakeCache({ fingerprints: ['a', 'b'], payloads: [PAYLOAD, { ...PAYLOAD, branch: 'dev' }] });
  await cache.get('/r', 50);
  next();
  const again = await cache.get('/r', 50);
  assert.equal(calls.fetch, 2);
  assert.equal(again.branch, 'dev');
});

test('no fingerprint means a full fetch every time', async () => {
  const { cache, calls } = fakeCache({ fingerprints: [null], payloads: [PAYLOAD] });
  await cache.get('/r', 50);
  await cache.get('/r', 50);
  assert.equal(calls.fetch, 2);
});

test('error payloads are not cached', async () => {
  const { cache, calls } = fakeCache({ fingerprints: ['a'], payloads: [{ error: 'boom' }, PAYLOAD] });
  assert.equal((await cache.get('/r', 50)).error, 'boom');
  assert.equal((await cache.get('/r', 50)).branch, 'main');
  assert.equal(calls.fetch, 2);
});

test('a cache hit keeps its entry from being evicted first', async () => {
  const fetched = [];
  const cache = createGraphDataCache({
    fingerprint: async () => 'a',
    fetchGraphData: async (repoPath) => { fetched.push(repoPath); return { ...PAYLOAD, repoPath }; },
    maxEntries: 2,
  });
  await cache.get('/a', 50);
  await cache.get('/b', 50);
  await cache.get('/a', 50); // hit: /a is now the most recent
  await cache.get('/c', 50); // evicts /b, not /a
  await cache.get('/a', 50);
  assert.deepEqual(fetched, ['/a', '/b', '/c']);
});

test('commit limit and ASCII mode are cached separately', async () => {
  const { cache, calls } = fakeCache({ fingerprints: ['a'], payloads: [PAYLOAD] });
  await cache.get('/r', 50);
  await cache.get('/r', 200);
  await cache.get('/r', 50, { ascii: true });
  assert.equal(calls.fetch, 3);
});

// ── real repository ──

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
};

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * Runs `fn` with a repository under /tmp (the agent only serves paths under
 * $HOME and /tmp), a bare "remote" it can fetch from, and a poll helper that
 * goes through the same cache and response code as the route.
 */
async function withRepo(fn) {
  const root = mkdtempSync('/tmp/49agents-gitgraph-');
  const prevEnv = {};
  for (const k of Object.keys(GIT_ENV)) { prevEnv[k] = process.env[k]; process.env[k] = GIT_ENV[k]; }
  process.env.TC_CONFIG_DIR = join(root, 'config');
  try {
    const { gitGraphService } = await import('../services/gitGraph.js');
    const repo = join(root, 'repo');
    const remote = join(root, 'remote.git');
    git(root, 'init', '-q', '-b', 'main', repo);
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-q', '-m', 'first');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'second');
    git(root, 'clone', '-q', '--bare', repo, remote);
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'fetch', '-q', 'origin');

    let fullFetches = 0;
    const fetchGraphData = async (...args) => { fullFetches++; return gitGraphService.fetchGraphData(...args); };
    const cache = createGraphDataCache({ fetchGraphData });
    // What a client would hold: the etag and data of its last full answer.
    const state = { etag: undefined, data: undefined };
    const poll = async ({ ascii = false } = {}) => {
      const body = graphDataResponse(await cache.get(repo, 200, { ascii }), state.etag);
      if (!body.unchanged) { state.etag = body.etag; state.data = body; }
      return body;
    };
    const fresh = async ({ ascii = false } = {}) => gitGraphService.fetchGraphData(repo, 200, { ascii });
    await fn({ root, repo, remote, poll, fresh, held: () => state.data, fullFetches: () => fullFetches });
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    delete process.env.TC_CONFIG_DIR;
    rmSync(root, { recursive: true, force: true });
  }
}

function strip(payload) {
  const { timestamp, etag, ...rest } = payload;
  return rest;
}

/**
 * After `change`, what the client shows (the poll's data, or what it already
 * held if the answer was "unchanged") must equal a fresh full fetch, and the
 * poll after that must be "unchanged". Unless `samePayload` is set, the change
 * must alter the payload, so the poll must not be "unchanged".
 */
async function assertSeen(ctx, label, change, { samePayload = false, ...opts } = {}) {
  const before = ctx.held();
  await change();
  const body = await ctx.poll(opts);
  assert.ok(!body.error, `${label}: ${body.error}`);
  const shown = body.unchanged ? ctx.held() : body;
  assert.deepEqual(strip(shown), strip(await ctx.fresh(opts)), `${label}: the pane would show stale data`);
  if (samePayload) {
    assert.deepEqual(strip(shown), strip(before), `${label}: expected the payload not to change`);
  } else {
    assert.notEqual(body.unchanged, true, `${label}: poll answered "unchanged"`);
    assert.notDeepEqual(strip(shown), strip(before), `${label}: the change did not alter the payload`);
  }
  const quiet = await ctx.poll(opts);
  assert.equal(quiet.unchanged, true, `${label}: the poll after it should be "unchanged"`);
}

test('a real repository: no change is "unchanged" and skips the full fetch', async () => {
  await withRepo(async (ctx) => {
    const first = await ctx.poll();
    assert.ok(first.commits.length >= 2);
    assert.equal(ctx.fullFetches(), 1);
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(await ctx.poll(), { unchanged: true, etag: first.etag });
    }
    assert.equal(ctx.fullFetches(), 1);
  });
});

test('a real repository: every kind of change shows on the next poll', async () => {
  await withRepo(async (ctx) => {
    const { repo, remote, root } = ctx;
    await ctx.poll();

    await assertSeen(ctx, 'new commit', () => git(repo, 'commit', '-q', '--allow-empty', '-m', 'third'));
    await assertSeen(ctx, 'new branch', () => git(repo, 'branch', 'feature', 'HEAD~1'));
    await assertSeen(ctx, 'branch moved', () => git(repo, 'branch', '-f', 'feature', 'HEAD~2'));
    await assertSeen(ctx, 'branch renamed', () => git(repo, 'branch', '-m', 'feature', 'feature2'));
    await assertSeen(ctx, 'lightweight tag', () => git(repo, 'tag', 'v1', 'HEAD~1'));
    await assertSeen(ctx, 'annotated tag', () => git(repo, 'tag', '-a', 'v2', '-m', 'v2'));
    await assertSeen(ctx, 'tag deleted', () => git(repo, 'tag', '-d', 'v1'));
    await assertSeen(ctx, 'checkout branch', () => git(repo, 'checkout', '-q', 'feature2'));
    await assertSeen(ctx, 'checkout detached', () => git(repo, 'checkout', '-q', '--detach', 'main'));
    await assertSeen(ctx, 'back on main', () => git(repo, 'checkout', '-q', 'main'));
    await assertSeen(ctx, 'modified tracked file', () => appendFileSync(join(repo, 'a.txt'), 'two\n'));
    await assertSeen(ctx, 'staged it', () => git(repo, 'add', 'a.txt'));
    await assertSeen(ctx, 'modified again after staging', () => appendFileSync(join(repo, 'a.txt'), 'three\n'));
    await assertSeen(ctx, 'untracked file', () => writeFileSync(join(repo, 'new.txt'), 'x'));
    await assertSeen(ctx, 'untracked file in a new directory', () => {
      mkdirSync(join(repo, 'dir'));
      writeFileSync(join(repo, 'dir', 'x.txt'), 'x');
    });
    // Plain `git status` would still print only "dir/"; the count lists files.
    await assertSeen(ctx, 'second untracked file in that directory', () => writeFileSync(join(repo, 'dir', 'y.txt'), 'y'));
    await assertSeen(ctx, 'untracked file ignored', () => writeFileSync(join(repo, '.git', 'info', 'exclude'), 'new.txt\n'));
    await assertSeen(ctx, 'stash push', () => git(repo, 'stash', 'push', '-q'));
    await assertSeen(ctx, 'second stash', () => { appendFileSync(join(repo, 'a.txt'), 'four\n'); git(repo, 'stash', 'push', '-q'); });
    await assertSeen(ctx, 'stash pop', () => git(repo, 'stash', 'pop', '-q'));
    await assertSeen(ctx, 'reset working tree', () => git(repo, 'checkout', '-q', '--', 'a.txt'));
    await assertSeen(ctx, 'tracked file deleted', () => unlinkSync(join(repo, 'a.txt')));
    await assertSeen(ctx, 'restored', () => git(repo, 'checkout', '-q', '--', 'a.txt'));

    // A fetch that moves a remote-tracking ref, made from another clone.
    const other = join(root, 'other');
    git(root, 'clone', '-q', remote, other);
    git(other, 'commit', '-q', '--allow-empty', '-m', 'from elsewhere');
    git(other, 'push', '-q', 'origin', 'HEAD:main');
    await assertSeen(ctx, 'fetch moves origin/main', () => git(repo, 'fetch', '-q', 'origin'));
    await assertSeen(ctx, 'remote branch appears', () => {
      git(other, 'push', '-q', 'origin', 'HEAD:refs/heads/topic');
      git(repo, 'fetch', '-q', 'origin');
    });

    // Commits made on a detached HEAD in another worktree appear in
    // `git log --all` without moving any ref of this one.
    const wt = join(root, 'wt');
    // Adding it at a commit already shown changes nothing the pane displays.
    await assertSeen(ctx, 'linked worktree', () => git(repo, 'worktree', 'add', '-q', '--detach', wt, 'HEAD~1'), { samePayload: true });
    await assertSeen(ctx, 'commit in a detached worktree', () => git(wt, 'commit', '-q', '--allow-empty', '-m', 'detached'));

    await assertSeen(ctx, 'replace ref', () => git(repo, 'replace', 'HEAD~1', 'HEAD~2'));
    await assertSeen(ctx, 'decoration config', () => git(repo, 'config', 'log.excludeDecoration', 'refs/tags/*'));
    await assertSeen(ctx, 'abbreviation config', () => git(repo, 'config', 'core.abbrev', '10'));
    // User-level config, outside the repository.
    const userConfig = join(root, 'gitconfig');
    writeFileSync(userConfig, '');
    process.env.GIT_CONFIG_GLOBAL = userConfig;
    await ctx.poll();
    await assertSeen(ctx, 'user config', () => writeFileSync(userConfig, '[log]\n\texcludeDecoration = refs/remotes/*\n'));
  });
});

test('a real repository: ASCII mode sees changes too', async () => {
  await withRepo(async (ctx) => {
    const first = await ctx.poll({ ascii: true });
    assert.ok(first.asciiGraph);
    await assertSeen(ctx, 'ascii: new commit', () => git(ctx.repo, 'commit', '-q', '--allow-empty', '-m', 'x'), { ascii: true });
    await assertSeen(ctx, 'ascii: new branch', () => git(ctx.repo, 'branch', 'b2'), { ascii: true });
  });
});

test('a real repository: deepening a shallow clone shows the older history', async () => {
  await withRepo(async (ctx) => {
    const shallow = join(ctx.root, 'shallow');
    git(ctx.root, 'clone', '-q', '--depth', '1', `file://${ctx.remote}`, shallow);
    const cache = createGraphDataCache({ fetchGraphData: (await import('../services/gitGraph.js')).gitGraphService.fetchGraphData });
    const first = await cache.get(shallow, 200);
    assert.equal(first.commits.length, 1);
    git(shallow, 'fetch', '-q', '--unshallow');
    const after = await cache.get(shallow, 200);
    assert.ok(after.commits.length > 1, 'unshallow went unnoticed');
  });
});

test('a real repository: not a repository is an error, never fingerprinted', async () => {
  const dir = mkdtempSync('/tmp/49agents-notrepo-');
  try {
    // GIT_CEILING_DIRECTORIES keeps git from finding a repository above /tmp.
    process.env.GIT_CEILING_DIRECTORIES = '/tmp:/private/tmp';
    assert.equal(await repoFingerprint(dir), null);
  } finally {
    delete process.env.GIT_CEILING_DIRECTORIES;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a path outside the allowed roots is never fingerprinted', async () => {
  assert.equal(await repoFingerprint('/etc'), null);
});
