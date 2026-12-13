/**
 * Parsing for the Claude-detection fallback in services/tmux.js.
 *
 * The fallback asks, for each terminal whose foreground command is not
 * 'claude', whether any direct child of the pane's shell has 'claude' in its
 * command line. It used to answer that with one `pgrep -P <pid>` and one
 * `ps -p <children> -o args=` per terminal, every poll. It now runs one
 * `pgrep -P <pid>,<pid>,...` for all terminals and one
 * `ps -o pid=,ppid=,args= -p <children>` for all their children, and these
 * pure functions turn that output back into the same per-terminal answer.
 */

/** PIDs from `pgrep` output: one per line, anything else ignored. */
export function parsePidList(stdout) {
  return String(stdout || '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => /^\d+$/.test(line));
}

/**
 * Rows from `ps -o pid=,ppid=,args=`. Both BSD (macOS) and procps (Linux)
 * right-align the numeric columns and leave args as the rest of the line,
 * spaces included. A zombie keeps its row; its args are whatever ps prints
 * for it ("<defunct>" on macOS, "[name] <defunct>" on Linux).
 */
export function parsePsRows(stdout) {
  const rows = [];
  for (const line of String(stdout || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)(?:\s(.*))?$/.exec(line);
    if (!m) continue;
    rows.push({ pid: m[1], ppid: m[2], args: (m[3] || '').trim() });
  }
  return rows;
}

/**
 * The parent PIDs, among `parentPids`, that have a direct child whose command
 * line mentions claude (case-insensitive). This is the test the per-terminal
 * fallback applied to its `ps -p <children> -o args=` output.
 */
export function parentsWithClaudeChild(parentPids, psRows) {
  const wanted = new Set(parentPids.map(String));
  const found = new Set();
  for (const row of psRows) {
    if (wanted.has(row.ppid) && /claude/i.test(row.args)) found.add(row.ppid);
  }
  return found;
}
