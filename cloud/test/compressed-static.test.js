import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { request } from 'http';
import { brotliDecompressSync, gunzipSync, gzipSync } from 'zlib';
import express from 'express';

import { compressedStatic, compressedFile, pickEncoding, MIN_BYTES } from '../src/utils/compressedStatic.js';

/**
 * Static text assets go out brotli- or gzip-compressed, and nothing else
 * changes: clients that accept neither still get the plain file, 304s still
 * happen, and images and the agent tarball are never touched. Checked over
 * real HTTP against a throwaway express app mounted the way index.js mounts
 * it (compressedStatic in front of express.static).
 */

const dir = mkdtempSync(join(tmpdir(), 'compressed-static-'));
const pub = join(dir, 'public');
mkdirSync(join(pub, 'lib'), { recursive: true });

const js = 'export const greeting = "hello";\n'.repeat(400);
writeFileSync(join(pub, 'app.min.js'), js);
writeFileSync(join(pub, 'lib', 'xterm.mjs'), js);
writeFileSync(join(pub, 'styles.css'), 'body { color: red; }\n'.repeat(200));
writeFileSync(join(pub, 'index.html'), '<!doctype html><p>app</p>\n'.repeat(200));
writeFileSync(join(pub, 'tiny.js'), 'let a = 1;\n');
const png = Buffer.alloc(4096, 7);
writeFileSync(join(pub, 'logo.png'), png);
const tarball = gzipSync(Buffer.from('agent files '.repeat(500)));
writeFileSync(join(dir, 'agent.tar.gz'), tarball);

const app = express();
app.get('/', compressedFile(pub, 'index.html'));
app.get('/dl/agent.tar.gz', (req, res) => res.sendFile(join(dir, 'agent.tar.gz')));
app.use('/', compressedStatic(pub));
app.use('/', express.static(pub, { index: false }));

const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const { port } = server.address();

test.after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

function get(path, headers = {}, method = 'GET') {
  return new Promise((resolvePromise, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolvePromise({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

const CHROME = 'gzip, deflate, br, zstd';

test('pickEncoding prefers brotli regardless of header order and honours q', () => {
  assert.equal(pickEncoding(CHROME), 'br');
  assert.equal(pickEncoding('gzip'), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip'), 'gzip');
  assert.equal(pickEncoding('gzip;q=1, br;q=0.5'), 'gzip');
  assert.equal(pickEncoding('*'), 'br');
  assert.equal(pickEncoding('*, br;q=0'), 'gzip');
  assert.equal(pickEncoding('*, br ;q=0'), 'gzip');
  assert.equal(pickEncoding('gzip ; q=0.5, br ; q=0'), 'gzip');
  assert.equal(pickEncoding('identity'), null);
  assert.equal(pickEncoding('deflate'), null);
  assert.equal(pickEncoding(''), null);
  assert.equal(pickEncoding(undefined), null);
});

test('brotli for a browser, with Vary and a correct body', async () => {
  const res = await get('/app.min.js', { 'accept-encoding': CHROME });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-encoding'], 'br');
  assert.match(res.headers.vary, /Accept-Encoding/i);
  assert.equal(res.headers['content-type'], 'application/javascript; charset=UTF-8');
  assert.equal(res.headers['cache-control'], 'public, max-age=0');
  assert.equal(Number(res.headers['content-length']), res.body.length);
  assert.ok(res.body.length < js.length / 4);
  assert.equal(brotliDecompressSync(res.body).toString(), js);
});

test('gzip when brotli is not accepted', async () => {
  const res = await get('/lib/xterm.mjs', { 'accept-encoding': 'gzip' });
  assert.equal(res.headers['content-encoding'], 'gzip');
  assert.match(res.headers.vary, /Accept-Encoding/i);
  assert.equal(gunzipSync(res.body).toString(), js);
});

test('identity, from express.static, when no encoding is accepted', async () => {
  for (const headers of [{}, { 'accept-encoding': 'identity' }]) {
    const res = await get('/styles.css', headers);
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], undefined);
    assert.match(res.headers.vary, /Accept-Encoding/i);
    assert.equal(res.headers['accept-ranges'], 'bytes');
    assert.equal(res.body.toString(), 'body { color: red; }\n'.repeat(200));
  }
});

test('each encoding has its own ETag and revalidates to 304', async () => {
  const tags = new Set();
  for (const ae of ['br', 'gzip', '']) {
    const headers = ae ? { 'accept-encoding': ae } : {};
    const first = await get('/app.min.js', headers);
    const etag = first.headers.etag;
    assert.ok(etag);
    tags.add(etag);
    const again = await get('/app.min.js', { ...headers, 'if-none-match': etag });
    assert.equal(again.status, 304, `304 for ${ae || 'identity'}`);
    assert.equal(again.body.length, 0);
  }
  assert.equal(tags.size, 3);
  // A brotli ETag does not validate a gzip response.
  const br = (await get('/app.min.js', { 'accept-encoding': 'br' })).headers.etag;
  const cross = await get('/app.min.js', { 'accept-encoding': 'gzip', 'if-none-match': br });
  assert.equal(cross.status, 200);
  assert.equal(cross.headers['content-encoding'], 'gzip');
});

test('a changed file is recompressed', async () => {
  const path = join(pub, 'changing.js');
  writeFileSync(path, 'const v = 1;\n'.repeat(200));
  const one = await get('/changing.js', { 'accept-encoding': 'br' });
  writeFileSync(path, 'const v = 2;\n'.repeat(300));
  const later = new Date(Date.now() + 5000);
  utimesSync(path, later, later);
  const two = await get('/changing.js', { 'accept-encoding': 'br' });
  assert.notEqual(one.headers.etag, two.headers.etag);
  assert.equal(brotliDecompressSync(two.body).toString(), 'const v = 2;\n'.repeat(300));
});

test('images are never compressed', async () => {
  const res = await get('/logo.png', { 'accept-encoding': CHROME });
  assert.equal(res.headers['content-encoding'], undefined);
  assert.deepEqual(res.body, png);
});

test('the gzip tarball goes out byte-identical with Content-Length', async () => {
  const res = await get('/dl/agent.tar.gz', { 'accept-encoding': CHROME });
  assert.equal(res.headers['content-encoding'], undefined);
  assert.equal(Number(res.headers['content-length']), tarball.length);
  assert.deepEqual(res.body, tarball);
});

test(`files under ${MIN_BYTES} bytes are sent as-is`, async () => {
  const res = await get('/tiny.js', { 'accept-encoding': CHROME });
  assert.equal(res.headers['content-encoding'], undefined);
  assert.equal(res.body.toString(), 'let a = 1;\n');
});

test('range requests get the plain bytes', async () => {
  const res = await get('/app.min.js', { 'accept-encoding': CHROME, range: 'bytes=0-9' });
  assert.equal(res.status, 206);
  assert.equal(res.headers['content-encoding'], undefined);
  assert.equal(res.body.toString(), js.slice(0, 10));
});

test('If-Match preconditions are left to express.static', async () => {
  const res = await get('/app.min.js', { 'accept-encoding': CHROME, 'if-match': '"stale"' });
  assert.equal(res.status, 412);
});

test('HEAD sends the compressed headers and no body', async () => {
  const get_ = await get('/app.min.js', { 'accept-encoding': 'br' });
  const head = await get('/app.min.js', { 'accept-encoding': 'br' }, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-encoding'], 'br');
  assert.equal(head.headers['content-length'], get_.headers['content-length']);
  assert.equal(head.headers.etag, get_.headers.etag);
  assert.equal(head.body.length, 0);
});

test('a named HTML entry page is compressed and falls back to sendFile', async () => {
  const br = await get('/', { 'accept-encoding': CHROME });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.match(br.headers['content-type'], /^text\/html/);
  const plain = await get('/');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.body.toString(), '<!doctype html><p>app</p>\n'.repeat(200));
});

test('paths outside the root, dotfiles and missing files fall through', async () => {
  writeFileSync(join(pub, '.secret.js'), 'x'.repeat(4096));
  for (const path of ['/../agent.tar.gz', '/%2e%2e/agent.tar.gz', '/.secret.js', '/missing.js']) {
    const res = await get(path, { 'accept-encoding': CHROME });
    assert.equal(res.headers['content-encoding'], undefined, path);
    assert.equal(res.status, 404, path);
  }
});
