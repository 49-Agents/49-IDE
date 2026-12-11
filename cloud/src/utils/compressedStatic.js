/**
 * Compressed static text assets.
 *
 * express.static sends every file as-is, so a cold load of the app pulls about
 * 1.4 MB of JavaScript and CSS that compresses four to five times. Over a
 * phone link or to a remote self-hosted server that is most of the load time.
 *
 * This serves the text assets under a directory brotli- or gzip-compressed
 * when the client accepts it. Each file is compressed once per version (size
 * and mtime) and kept in a bounded in-memory cache, so the cost is paid on the
 * first request after a start or an upgrade, not on every load. Anything it
 * does not handle (images, fonts, small files, range requests, clients that
 * accept neither encoding, missing files) falls through to the next handler,
 * normally express.static, unchanged.
 */

import { readFile, stat } from 'fs/promises';
import { extname, resolve, sep } from 'path';
import { promisify } from 'util';
import zlib from 'zlib';
import express from 'express';

const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.html', '.json', '.svg', '.txt', '.map']);

// Below this, headers and framing eat most of the saving.
export const MIN_BYTES = 1024;
// Larger files are left to express.static, which streams them.
const MAX_FILE_BYTES = 8 * 1024 * 1024;
// Every asset in public/ compressed both ways is well under 1 MB.
const MAX_CACHE_BYTES = 16 * 1024 * 1024;

// send's own mime table, so Content-Type matches express.static byte for byte.
const mime = express.static.mime;

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

// Brotli quality 9 is within 1 % of quality 11 on app.min.js for about 50 ms
// once, where 11 takes about 1.7 s and the first visitor would wait for it.
const encoders = {
  br: (buf) => brotli(buf, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
    },
  }),
  gzip: (buf) => gzip(buf, { level: 9 }),
};

/**
 * The encoding to use for an Accept-Encoding header: 'br', 'gzip' or null.
 * Brotli wins a tie. Browsers list gzip first ("gzip, deflate, br, zstd"), so
 * header order is deliberately not a preference here.
 */
export function pickEncoding(header) {
  if (!header) return null;
  const q = {};
  for (const part of String(header).split(',')) {
    const [rawName, ...params] = part.toLowerCase().split(';');
    const name = rawName.trim();
    if (!name) continue;
    let quality = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(p);
      if (m) quality = Number(m[1]);
    }
    q[name] = Number.isFinite(quality) ? quality : 0;
  }
  const of = (name) => (name in q ? q[name] : (q['*'] ?? 0));
  const br = of('br');
  const gz = of('gzip');
  if (br > 0 && br >= gz) return 'br';
  if (gz > 0) return 'gzip';
  return null;
}

const cache = new Map(); // `${path}\0${encoding}` -> { size, mtimeMs, body }
const pending = new Map(); // same key -> Promise<body>
let cachedBytes = 0;

function remember(key, entry) {
  const old = cache.get(key);
  // Two versions compressing at once during a deploy: keep the newer one.
  if (old && old.mtimeMs > entry.mtimeMs) return;
  if (old) {
    cachedBytes -= old.body.length;
    cache.delete(key);
  }
  cache.set(key, entry);
  cachedBytes += entry.body.length;
  // Map order is insertion order, and hits are re-inserted, so the first key
  // is the least recently used.
  for (const [k, e] of cache) {
    if (cachedBytes <= MAX_CACHE_BYTES) break;
    cache.delete(k);
    cachedBytes -= e.body.length;
  }
}

async function compressed(path, st, encoding) {
  const key = `${path}\0${encoding}`;
  const hit = cache.get(key);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.body;
  }
  const inflightKey = `${key}\0${st.size}\0${st.mtimeMs}`;
  let job = pending.get(inflightKey);
  if (!job) {
    job = readFile(path)
      .then((raw) => {
        // Rewritten between stat and read (a rebuild in progress): do not
        // label these bytes with the old validators.
        if (raw.length !== st.size) throw new Error('file changed while reading');
        return encoders[encoding](raw);
      })
      .then((body) => {
        remember(key, { size: st.size, mtimeMs: st.mtimeMs, body });
        return body;
      })
      .finally(() => pending.delete(inflightKey));
    pending.set(inflightKey, job);
  }
  return job;
}

/**
 * Try to answer req with a compressed copy of the file at absPath. Resolves
 * true when the response was sent, false when the caller should serve the
 * file some other way.
 */
export async function sendCompressed(req, res, absPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const ext = extname(absPath).toLowerCase();
  if (!COMPRESSIBLE.has(ext)) return false;

  // The body depends on Accept-Encoding even when this response is identity.
  res.vary('Accept-Encoding');

  // Ranges address bytes of the plain file, and If-Match/If-Unmodified-Since
  // need send's 412 handling; leave both to express.static.
  if (req.headers.range || req.headers['if-match'] || req.headers['if-unmodified-since']) return false;
  const encoding = pickEncoding(req.headers['accept-encoding']);
  if (!encoding) return false;

  let st;
  try {
    st = await stat(absPath);
  } catch {
    return false;
  }
  if (!st.isFile() || st.size < MIN_BYTES || st.size > MAX_FILE_BYTES) return false;

  // Same validators as express.static, with the encoding in the ETag so a
  // cache never matches a gzip body against a brotli one.
  res.setHeader('Cache-Control', 'public, max-age=0');
  res.setHeader('Last-Modified', st.mtime.toUTCString());
  res.setHeader('ETag', `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-${encoding}"`);
  if (req.fresh) {
    res.status(304).end();
    return true;
  }

  let body;
  try {
    body = await compressed(absPath, st, encoding);
  } catch {
    res.removeHeader('ETag');
    res.removeHeader('Last-Modified');
    res.removeHeader('Cache-Control');
    return false;
  }

  const type = mime.lookup(absPath);
  const charset = mime.charsets.lookup(type);
  res.setHeader('Content-Type', charset ? `${type}; charset=${charset}` : type);
  res.setHeader('Content-Encoding', encoding);
  res.setHeader('Content-Length', body.length);
  if (req.method === 'HEAD') res.end();
  else res.end(body);
  return true;
}

/**
 * Middleware: compressed responses for text files under root, falling through
 * for everything else. Mount it just before express.static(root).
 */
export function compressedStatic(root) {
  const base = resolve(root);
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let path;
    try {
      path = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    if (path.includes('\0') || path.endsWith('/')) return next();
    // express.static ignores dotfiles by default; so does this.
    if (path.split('/').some((seg) => seg.startsWith('.'))) return next();
    const abs = resolve(base, '.' + path);
    if (!abs.startsWith(base + sep)) return next();
    sendCompressed(req, res, abs).then((sent) => { if (!sent) next(); }, next);
  };
}

/**
 * Route handler for one named file under root (the HTML entry pages), with
 * res.sendFile as the fallback.
 */
export function compressedFile(root, file) {
  const abs = resolve(root, file);
  return (req, res, next) => {
    sendCompressed(req, res, abs).then(
      (sent) => { if (!sent) res.sendFile(file, { root }); },
      next,
    );
  };
}
