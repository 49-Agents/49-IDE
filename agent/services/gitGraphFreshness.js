// ─── Git graph freshness ──────────────────────────────────────────────────
// A git graph pane polls GET /api/git-graphs/:id/data every 5 s. The full
// answer is six git commands and tens of KB that are nearly always identical
// to the previous one. This module makes the idle poll cheap in two ways:
//
//  - graphDataResponse(): the client may send the etag of the data it holds
//    (?since=<etag>). If the data is byte-for-byte the same it gets
//    { unchanged: true, etag } instead of the payload. The answer is only
//    given when asked for, so a client that never sends `since` (every client
//    released before this) always gets the full payload.
//
//  - createGraphDataCache(): before running the full set of git commands, two
//    cheap ones (repoFingerprint) decide whether anything the payload depends
//    on can have changed. If not, the previous payload is reused and the
//    commit log, the expensive part, is not run again.

import { createHash, randomBytes } from 'crypto';
import { exec } from 'child_process';
import { promisify } from 'util';
import { statSync, existsSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';
import { validateWorkingDirectory } from './sanitize.js';

const execAsync = promisify(exec);

// New on every agent start, and part of every etag, so a client never gets
// "unchanged" for data it fetched from an earlier agent process.
const INSTANCE_TAG = randomBytes(6).toString('hex');

/**
 * Etag of a git graph payload: a hash of everything in it except the fetch
 * time, prefixed with the agent instance tag.
 */
export function graphEtag(payload, instanceTag = INSTANCE_TAG) {
  const { timestamp, etag, ...content } = payload;
  const digest = createHash('sha1').update(JSON.stringify(content)).digest('hex');
  return `${instanceTag}-${digest}`;
}

/**
 * Body for GET /api/git-graphs/:id/data.
 *
 * Errors are returned as they are, without an etag, so they can never be
 * confirmed as "unchanged" later. "unchanged" is only answered when the
 * client sent the exact etag of the current data.
 */
export function graphDataResponse(payload, since, instanceTag = INSTANCE_TAG) {
  if (!payload || payload.error) return payload;
  const etag = graphEtag(payload, instanceTag);
  if (typeof since === 'string' && since !== '' && since === etag) {
    return { unchanged: true, etag };
  }
  return { ...payload, etag };
}

// Files git reads that change what `git log` prints without moving any ref:
// shallow (fetch --deepen/--unshallow), info/grafts, the repository config
// (decoration, abbreviation, encoding), and replace refs, which may live
// loose, in packed-refs or in a reftable.
const COMMON_DIR_FILES = ['config', 'shallow', join('info', 'grafts'), 'packed-refs', join('refs', 'replace'), join('reftable', 'tables.list')];

// Per-user config git reads besides the repository's own.
function userConfigFiles() {
  const home = homedir();
  const xdg = process.env.XDG_CONFIG_HOME || join(home, '.config');
  return [process.env.GIT_CONFIG_GLOBAL || join(home, '.gitconfig'), join(xdg, 'git', 'config')];
}

const gitDirs = new Map();

/**
 * The repository's git dir and common dir (they differ in a linked worktree).
 * Remembered per path, and looked up again if either has gone away.
 */
async function gitDirsFor(repoPath, opts) {
  const known = gitDirs.get(repoPath);
  if (known && existsSync(known.gitDir) && existsSync(known.commonDir)) return known;
  const { stdout } = await execAsync('git rev-parse --git-dir --git-common-dir', opts);
  const [gitDir, commonDir] = stdout.trim().split('\n').map(d => resolve(repoPath, d.trim()));
  const dirs = { gitDir, commonDir };
  gitDirs.set(repoPath, dirs);
  return dirs;
}

function statKey(path) {
  try {
    const s = statSync(path);
    // GIT_CONFIG_GLOBAL=/dev/null is common; a device's mtime moves on every
    // write to it, and git reads nothing from it anyway.
    if (!s.isFile() && !s.isDirectory()) return 'special';
    return `${s.ino}:${s.size}:${s.mtimeMs}`;
  } catch {
    return '-';
  }
}

/**
 * A string that changes whenever anything fetchGraphData() reports can have
 * changed, or null if it could not be computed (then the caller must do the
 * full fetch).
 *
 *  - `git status --porcelain=v2 --branch -uall`: HEAD commit and branch name,
 *    every path where the index differs from HEAD (with both object ids),
 *    every tracked path where the working tree differs from the index, and
 *    every untracked file. That is the input of the branch name and of the
 *    staged, unstaged and untracked counts, computed by the same diff
 *    machinery. File contents are not hashed, but the counts do not depend on
 *    them, only on which paths differ.
 *  - `git log --all --no-walk`: one line per tip `git log --all` starts from
 *    (every ref, HEAD, and the HEAD of every other worktree), with its full
 *    and abbreviated id and its decorations. Commits are immutable, so the
 *    commit log and ASCII graph can only change if a tip, a ref name, the
 *    decoration or the abbreviation length changes, or through the files in
 *    COMMON_DIR_FILES, the worktree's config.worktree or the user's config
 *    (stat only; system-wide config and [include]d files are not watched).
 *
 * --no-optional-locks keeps status from rewriting the index in the
 * background, which could otherwise collide with the user's own git commands.
 */
export async function repoFingerprint(repoPath) {
  // A repository with thousands of tags or untracked files can print more than
  // exec's 1 MB default; that would only cost the saving, but there is no need.
  const opts = { cwd: repoPath, encoding: 'utf-8', timeout: 15000, maxBuffer: 32 * 1024 * 1024 };
  try {
    validateWorkingDirectory(resolve(repoPath));
    const [status, tips, { gitDir, commonDir }] = await Promise.all([
      execAsync('git --no-optional-locks status --porcelain=v2 --branch --no-ahead-behind --untracked-files=all -z', opts),
      execAsync('git --no-optional-locks log --all --no-walk --format="%H %h %D"', opts),
      gitDirsFor(repoPath, opts),
    ]);
    const files = [
      ...COMMON_DIR_FILES.map(f => join(commonDir, f)),
      join(gitDir, 'config.worktree'),
      ...userConfigFiles(),
    ].map(statKey);
    return createHash('sha1')
      .update(JSON.stringify([status.stdout, tips.stdout, files]))
      .digest('hex');
  } catch {
    return null;
  }
}

/**
 * Wraps fetchGraphData() so that a poll on an unchanged repository reuses the
 * previous payload instead of running every git command again.
 *
 * The fingerprint is taken before the full fetch, so a cached payload is
 * never older than the fingerprint stored with it: a change that lands
 * between the two shows up as a different fingerprint on the next poll.
 * Error payloads are never cached.
 */
export function createGraphDataCache({ fetchGraphData, fingerprint = repoFingerprint, maxEntries = 32 }) {
  const entries = new Map();

  return {
    async get(repoPath, maxCommits, { ascii = false } = {}) {
      const key = JSON.stringify([repoPath, maxCommits, !!ascii]);
      const fp = await fingerprint(repoPath);
      const hit = entries.get(key);
      entries.delete(key);
      if (fp !== null && hit && hit.fingerprint === fp) {
        entries.set(key, hit); // most recently used goes last; the first is evicted
        return { ...hit.payload, timestamp: Date.now() };
      }

      const payload = await fetchGraphData(repoPath, maxCommits, { ascii });
      if (fp !== null && payload && !payload.error) {
        entries.set(key, { fingerprint: fp, payload });
        if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
      }
      return payload;
    },
  };
}
