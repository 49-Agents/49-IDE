/**
 * SHA-256 of a file on disk, cached against the file's size and mtime.
 *
 * The agent updater checks the tarball it downloads against the digest served
 * at /dl/49-agent.tar.gz.sha256, so that digest must always describe the file
 * currently being served. The tarball is rebuilt on startup but can also be
 * dropped in by hand, so the value is never stored separately: it is computed
 * from the file and recomputed whenever the file's size or mtime changes.
 */

import { createHash } from 'crypto';
import { createReadStream } from 'fs';
import { stat } from 'fs/promises';

// One entry per path: { size, mtimeMs, digest } once known, or an in-flight
// promise so concurrent requests share a single read of the file.
const cache = new Map();

// A file being rewritten while it is hashed (tar still writing, a copy in
// progress) gives a digest that matches neither version. Retry a few times
// before giving up rather than caching or serving that value.
const MAX_ATTEMPTS = 3;

/**
 * Stream a file through SHA-256 and return the lowercase hex digest.
 *
 * @param {string} filePath
 * @returns {Promise<string>}
 */
export function sha256File(filePath) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolvePromise(hash.digest('hex')));
  });
}

function sameFile(a, b) {
  return a.size === b.size && a.mtimeMs === b.mtimeMs;
}

async function computeStable(filePath) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const before = await stat(filePath);
    const digest = await sha256File(filePath);
    const after = await stat(filePath);
    if (sameFile(before, after)) {
      return { size: after.size, mtimeMs: after.mtimeMs, digest };
    }
  }
  throw new Error(`${filePath} kept changing while it was being hashed`);
}

/**
 * The SHA-256 of the file as it is on disk now. Served from cache when the
 * file's size and mtime match the cached entry. Rejects with ENOENT when the
 * file does not exist.
 *
 * @param {string} filePath
 * @returns {Promise<string>}
 */
export async function getFileDigest(filePath) {
  const current = await stat(filePath);
  const entry = cache.get(filePath);
  if (entry && !(entry instanceof Promise) && sameFile(entry, current)) {
    return entry.digest;
  }
  if (entry instanceof Promise) {
    // A failed in-flight read (the file was mid-rewrite) is not this
    // request's failure: fall through and hash the file as it is now.
    const result = await entry.catch(() => null);
    if (result && sameFile(result, current)) return result.digest;
  }

  const pending = computeStable(filePath);
  cache.set(filePath, pending);
  try {
    const result = await pending;
    if (cache.get(filePath) === pending) cache.set(filePath, result);
    return result.digest;
  } catch (err) {
    if (cache.get(filePath) === pending) cache.delete(filePath);
    throw err;
  }
}
