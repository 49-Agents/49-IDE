import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import express from 'express';

/**
 * The agent updater installs /dl/49-agent.tar.gz only if it matches the
 * digest served at /dl/49-agent.tar.gz.sha256. That digest is worthless if it
 * can drift from the file actually served, so these tests pin that it is the
 * digest of the bytes on disk, that it follows the file when the file is
 * replaced (the tarball is rebuilt on startup and can be dropped in by hand),
 * and that a missing tarball gives a 404 rather than an empty or stale value.
 */

const { setupDownloadRoutes } = await import('../src/routes/download.js');
const { sha256File, getFileDigest } = await import('../src/utils/fileDigest.js');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const dlDir = mkdtempSync(join(tmpdir(), 'agent-tarball-checksum-'));
const tarballPath = join(dlDir, '49-agent.tar.gz');

const app = express();
setupDownloadRoutes(app, { dlDir });
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  server.close();
  rmSync(dlDir, { recursive: true, force: true });
});

test('sha256File hashes the whole file', async () => {
  const path = join(dlDir, 'blob.bin');
  // Larger than one read-stream chunk, so the streaming path is exercised.
  const data = Buffer.alloc(200 * 1024, 7);
  data[data.length - 1] = 1;
  writeFileSync(path, data);
  assert.equal(await sha256File(path), sha256(data));
});

test('getFileDigest follows the file when it is replaced', async () => {
  const path = join(dlDir, 'replaced.bin');
  writeFileSync(path, 'first');
  assert.equal(await getFileDigest(path), sha256('first'));
  // Same size, so only the mtime tells the cache the file changed.
  writeFileSync(path, 'secnd');
  utimesSync(path, new Date(), new Date(Date.now() + 5000));
  assert.equal(await getFileDigest(path), sha256('secnd'));
});

test('the checksum route 404s when there is no tarball', async () => {
  rmSync(tarballPath, { force: true });
  const res = await fetch(`${base}/dl/49-agent.tar.gz.sha256`);
  assert.equal(res.status, 404);
  assert.doesNotMatch(await res.text(), /^[0-9a-f]{64}/);
});

test('the checksum route serves the digest of the bytes the tarball route serves', async () => {
  writeFileSync(tarballPath, Buffer.from('pretend this is a gzip stream'));

  const tarRes = await fetch(`${base}/dl/49-agent.tar.gz`);
  assert.equal(tarRes.status, 200);
  const served = Buffer.from(await tarRes.arrayBuffer());

  const res = await fetch(`${base}/dl/49-agent.tar.gz.sha256`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/plain/);
  assert.equal(await res.text(), `${sha256(served)}  49-agent.tar.gz\n`);
});

test('the checksum route changes when the tarball changes', async () => {
  writeFileSync(tarballPath, 'version one');
  const first = await (await fetch(`${base}/dl/49-agent.tar.gz.sha256`)).text();
  assert.equal(first, `${sha256('version one')}  49-agent.tar.gz\n`);

  // As if someone ran `tar czf cloud/dl/49-agent.tar.gz agent/` by hand.
  writeFileSync(tarballPath, 'version two, longer');
  const second = await (await fetch(`${base}/dl/49-agent.tar.gz.sha256`)).text();
  assert.equal(second, `${sha256('version two, longer')}  49-agent.tar.gz\n`);
});
