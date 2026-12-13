import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'crypto';
import { createServer } from 'http';
import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

/**
 * The updater extracts the downloaded tarball over the live install and
 * restarts into it, so it must refuse anything that does not match the
 * SHA-256 the cloud publishes at /dl/49-agent.tar.gz.sha256. These tests pin
 * the parts that make that refusal reliable: the checksum is parsed strictly
 * (an HTML error page or an empty body is an error, never "no checksum"), a
 * tampered or unverifiable tarball is rejected before anything is extracted,
 * and the existing install, the backup and the lock file are left as they
 * were.
 */

// config.js reads its directory from the environment at import time; point it
// at a temp dir so nothing under the real ~/.49agents is touched.
const root = mkdtempSync(join(tmpdir(), 'updater-checksum-'));
process.env.TC_CONFIG_DIR = join(root, 'config');

const { parseChecksum, sha256File, downloadAndVerify, performUpdate } = await import('../src/updater.js');
const { config } = await import('../src/config.js');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// --- parseChecksum ---------------------------------------------------------

const HEX = 'a'.repeat(32) + '0123456789abcdef'.repeat(2);

test('parseChecksum accepts sha256sum output', () => {
  assert.equal(parseChecksum(`${HEX}  49-agent.tar.gz\n`), HEX);
});

test('parseChecksum accepts a bare digest', () => {
  assert.equal(parseChecksum(HEX), HEX);
  assert.equal(parseChecksum(`${HEX}\n`), HEX);
});

test('parseChecksum lowercases an uppercase digest', () => {
  assert.equal(parseChecksum(`${HEX.toUpperCase()}  49-agent.tar.gz\n`), HEX);
});

test('parseChecksum rejects anything that is not a 64-character hex digest', () => {
  const bad = [
    '',
    '\n',
    HEX.slice(0, 63),                        // short
    HEX + 'a',                               // long
    HEX.slice(0, 63) + 'g',                  // non-hex
    ` ${HEX}`,                               // not the first token
    '<!DOCTYPE html><html><body>Not found</body></html>',
    'Agent tarball not found. Run the build script first.',
    undefined,
    null,
  ];
  for (const text of bad) {
    assert.throws(() => parseChecksum(text), /64-character hex SHA-256/, JSON.stringify(text));
  }
});

// --- sha256File ------------------------------------------------------------

test('sha256File hashes the whole file', async () => {
  const path = join(root, 'blob.bin');
  // Larger than one read-stream chunk, so the streaming path is exercised.
  const data = Buffer.alloc(200 * 1024, 3);
  data[data.length - 1] = 9;
  writeFileSync(path, data);
  assert.equal(await sha256File(path), sha256(data));
});

// --- download and verify against a local server -----------------------------

// What the throwaway server returns for the tarball and its checksum; each test
// sets these before making its request.
let served = { tarball: Buffer.alloc(0), checksum: null, checksumStatus: 200 };

const server = createServer((req, res) => {
  if (req.url === '/dl/49-agent.tar.gz') {
    res.writeHead(200, { 'Content-Type': 'application/gzip' });
    return res.end(served.tarball);
  }
  if (req.url === '/dl/49-agent.tar.gz.sha256') {
    if (served.checksumStatus !== 200) {
      res.writeHead(served.checksumStatus, { 'Content-Type': 'text/html' });
      return res.end('<!DOCTYPE html><html><body>Cannot GET</body></html>');
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end(served.checksum);
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const downloadUrl = `${base}/dl/49-agent.tar.gz`;

test.after(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

// A real tarball containing agent/package.json, so that a test that got past
// verification would also get past the structure check.
function buildTarball() {
  const src = mkdtempSync(join(root, 'src-'));
  mkdirSync(join(src, 'agent'));
  writeFileSync(join(src, 'agent', 'package.json'), '{"name":"49-agent","version":"9.9.9"}\n');
  const out = join(root, 'built.tar.gz');
  const r = spawnSync('tar', ['czf', out, 'agent'], { cwd: src });
  assert.equal(r.status, 0, r.stderr?.toString());
  return readFileSync(out);
}
const goodTarball = buildTarball();
const goodDigest = sha256(goodTarball);

function tampered(buf) {
  const copy = Buffer.from(buf);
  copy[Math.floor(copy.length / 2)] ^= 0x01;
  return copy;
}

test('downloadAndVerify accepts a tarball that matches the published digest', async () => {
  served = { tarball: goodTarball, checksum: `${goodDigest}  49-agent.tar.gz\n`, checksumStatus: 200 };
  const tarballPath = join(mkdtempSync(join(root, 'dl-')), '49-agent.tar.gz');
  assert.equal(await downloadAndVerify({ downloadUrl, tarballPath }), goodDigest);
  assert.deepEqual(readFileSync(tarballPath), goodTarball);
});

test('downloadAndVerify compares case-insensitively', async () => {
  served = { tarball: goodTarball, checksum: `${goodDigest.toUpperCase()}  49-agent.tar.gz\n`, checksumStatus: 200 };
  const tarballPath = join(mkdtempSync(join(root, 'dl-')), '49-agent.tar.gz');
  assert.equal(await downloadAndVerify({ downloadUrl, tarballPath }), goodDigest);
});

test('downloadAndVerify rejects a tarball with one byte flipped', async () => {
  const bad = tampered(goodTarball);
  served = { tarball: bad, checksum: `${goodDigest}  49-agent.tar.gz\n`, checksumStatus: 200 };
  const tarballPath = join(mkdtempSync(join(root, 'dl-')), '49-agent.tar.gz');
  await assert.rejects(
    downloadAndVerify({ downloadUrl, tarballPath }),
    (err) => {
      assert.match(err.message, /failed checksum verification/);
      assert.ok(err.message.includes(`expected sha256 ${goodDigest}`), err.message);
      assert.ok(err.message.includes(`got ${sha256(bad)}`), err.message);
      return true;
    },
  );
});

test('downloadAndVerify rejects when the checksum is missing', async () => {
  served = { tarball: goodTarball, checksum: null, checksumStatus: 404 };
  const tarballPath = join(mkdtempSync(join(root, 'dl-')), '49-agent.tar.gz');
  await assert.rejects(
    downloadAndVerify({ downloadUrl, tarballPath }),
    /Update checksum unavailable from .*49-agent\.tar\.gz\.sha256.*refusing to install/,
  );
});

test('downloadAndVerify rejects a malformed checksum', async () => {
  served = { tarball: goodTarball, checksum: `${goodDigest.slice(0, 40)}  49-agent.tar.gz\n`, checksumStatus: 200 };
  const tarballPath = join(mkdtempSync(join(root, 'dl-')), '49-agent.tar.gz');
  await assert.rejects(
    downloadAndVerify({ downloadUrl, tarballPath }),
    /Update checksum from .* is malformed: expected a 64-character hex SHA-256/,
  );
});

test('downloadAndVerify refuses plain HTTP to a public host before fetching anything', async () => {
  const tarballPath = join(mkdtempSync(join(root, 'dl-')), '49-agent.tar.gz');
  await assert.rejects(
    downloadAndVerify({ downloadUrl: 'http://example.com/dl/49-agent.tar.gz', tarballPath }),
    /require HTTPS/,
  );
  assert.equal(existsSync(tarballPath), false);
});

// --- performUpdate leaves the install alone when verification fails ---------

function snapshot(dir) {
  const out = {};
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else out[r] = sha256(readFileSync(p));
    }
  };
  walk(dir, '');
  return out;
}

for (const [name, setup] of [
  ['a tampered tarball', () => ({ tarball: tampered(goodTarball), checksum: `${goodDigest}  49-agent.tar.gz\n`, checksumStatus: 200 })],
  ['a missing checksum', () => ({ tarball: goodTarball, checksum: null, checksumStatus: 404 })],
  ['a malformed checksum', () => ({ tarball: goodTarball, checksum: 'not a checksum\n', checksumStatus: 200 })],
]) {
  test(`performUpdate installs nothing given ${name}`, async () => {
    const dataDir = mkdtempSync(join(root, 'data-'));
    const installDir = join(dataDir, 'agent');
    const backupDir = join(dataDir, 'agent.bak');
    mkdirSync(join(installDir, 'src'), { recursive: true });
    writeFileSync(join(installDir, 'package.json'), '{"name":"49-agent","version":"1.0.0"}\n');
    writeFileSync(join(installDir, 'src', 'index.js'), 'console.log("current install");\n');
    mkdirSync(backupDir);
    writeFileSync(join(backupDir, 'package.json'), '{"name":"49-agent","version":"0.9.0"}\n');
    const installBefore = snapshot(installDir);
    const backupBefore = snapshot(backupDir);

    config.dataDir = dataDir;
    config.cloudUrl = base.replace('http://', 'ws://');
    served = setup();

    const progress = [];
    await assert.rejects(performUpdate((s) => progress.push(s)), /checksum/);

    assert.deepEqual(snapshot(installDir), installBefore);
    assert.deepEqual(snapshot(backupDir), backupBefore);
    assert.equal(existsSync(join(dataDir, '.update.lock')), false, 'lock released');
    assert.equal(existsSync(join(dataDir, '.update')), false, 'download cleaned up');
    assert.deepEqual(progress, ['downloading', 'failed']);
  });
}
