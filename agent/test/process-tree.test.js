import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePidList, parsePsRows, parentsWithClaudeChild } from '../services/processTree.js';

/**
 * The Claude-detection fallback now gathers process facts for every terminal
 * in one pgrep and one ps call. These pin the parsing and the decision so it
 * stays the one the per-terminal version made: a terminal counts as Claude
 * when a direct child of its pane shell has "claude" in its command line.
 */

// `ps -o pid=,ppid=,args=` as printed by macOS (BSD ps).
const MACOS = [
  '  812   811 -zsh',
  ' 4410   812 node /opt/homebrew/bin/claude --resume',
  ' 4415   812 <defunct>',
  ' 5120  5119 /bin/zsh -l',
  ' 5200  5120 /bin/sh -c while true; do date; sleep 1; done',
  ' 5300  5200 sleep 1',
  ' 6001  6000 /Applications/My App.app/Contents/MacOS/My App --flag "a b"',
].join('\n') + '\n';

// The same shape as printed by procps on Linux, with its zombie format.
const LINUX = [
  '    1     0 /sbin/init splash',
  ' 2301  2300 bash',
  ' 2350  2301 claude',
  ' 2400  2399 bash',
  ' 2410  2400 [git] <defunct>',
  ' 2500  2499 bash',
  ' 2510  2500 bash',
  ' 2520  2510 node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js',
].join('\n') + '\n';

test('pgrep output becomes a list of pids', () => {
  assert.deepEqual(parsePidList('4410\n4415\n'), ['4410', '4415']);
  assert.deepEqual(parsePidList(''), []);
  assert.deepEqual(parsePidList(undefined), []);
  assert.deepEqual(parsePidList('  77 \n\nnot-a-pid\n'), ['77']);
});

test('macOS ps rows keep args with spaces whole', () => {
  const rows = parsePsRows(MACOS);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[1], { pid: '4410', ppid: '812', args: 'node /opt/homebrew/bin/claude --resume' });
  assert.deepEqual(rows[6], {
    pid: '6001',
    ppid: '6000',
    args: '/Applications/My App.app/Contents/MacOS/My App --flag "a b"',
  });
});

test('zombie rows parse and are not taken for claude', () => {
  const mac = parsePsRows(MACOS).find(r => r.pid === '4415');
  assert.deepEqual(mac, { pid: '4415', ppid: '812', args: '<defunct>' });
  const linux = parsePsRows(LINUX).find(r => r.pid === '2410');
  assert.deepEqual(linux, { pid: '2410', ppid: '2400', args: '[git] <defunct>' });
  assert.deepEqual([...parentsWithClaudeChild(['2400'], parsePsRows(LINUX))], []);
});

test('a row with no args and junk lines are handled', () => {
  assert.deepEqual(parsePsRows('  9  1\nPID PPID ARGS\n\n'), [{ pid: '9', ppid: '1', args: '' }]);
  assert.deepEqual(parsePsRows(''), []);
});

test('claude run through node under a shell is found (macOS)', () => {
  const found = parentsWithClaudeChild(['812', '5120'], parsePsRows(MACOS));
  assert.deepEqual([...found], ['812']);
});

test('claude as a direct child of a shell is found (Linux)', () => {
  const found = parentsWithClaudeChild([2301, 2400], parsePsRows(LINUX));
  assert.deepEqual([...found], ['2301']);
});

test('only direct children count: claude two levels down is not found', () => {
  // Same rule as the per-terminal pgrep -P / ps -p version: it looked at the
  // pane shell's own children only, and a nested shell's args do not say claude.
  const found = parentsWithClaudeChild(['2500'], parsePsRows(LINUX));
  assert.equal(found.size, 0);
});

test('a shell with no children or no claude child is not claude', () => {
  const rows = parsePsRows(MACOS);
  assert.equal(parentsWithClaudeChild(['5120'], rows).size, 0);
  assert.equal(parentsWithClaudeChild(['999'], rows).size, 0);
  assert.equal(parentsWithClaudeChild([], rows).size, 0);
});

test('rows of other parents never mark a terminal', () => {
  // 4410 is a claude child of 812; asking about 811 (812's parent) must not match.
  assert.equal(parentsWithClaudeChild(['811'], parsePsRows(MACOS)).size, 0);
});

test('the match is case-insensitive, as before', () => {
  const rows = parsePsRows(' 10     5 /Users/x/bin/Claude-wrapper\n');
  assert.deepEqual([...parentsWithClaudeChild(['5'], rows)], ['5']);
});
