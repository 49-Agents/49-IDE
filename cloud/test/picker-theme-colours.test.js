import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const modules = join(here, '..', 'src-client', 'modules');

/**
 * The file, folder, git, beads and conversations pickers build their panel
 * with inline styles in these two modules. The panel once had a fixed navy
 * background while its text came from theme tokens, so in the light theme it
 * showed dark ink on a dark panel. Every colour here has to come from a
 * theme token (var(--...), or rgba(var(--...-rgb), a)) so both themes stay
 * readable; a literal colour would be right in one theme only.
 */
const literal = new RegExp([
  /[:'"]\s*#[0-9a-fA-F]{3,8}\b(?![\w-])/.source,        // '#f44747', color:#fff (not '#add-pane-btn')
  /\b(?:rgba?|hsla?)\(\s*\d/.source,                    // rgba(15,20,35,0.98), hsl(220 ...)
  /(?:color|background|border|stroke|fill)\w*\s*[:=]\s*['"]?\s*(?:white|black|red|gray|grey|navy)\b/.source,
].join('|'), 'i');

for (const file of ['pane-creation.js', 'placement.js']) {
  test(`${file} draws its pickers with theme tokens, not literal colours`, () => {
    const lines = readFileSync(join(modules, file), 'utf-8').split('\n');
    const hits = lines
      .map((line, i) => [i + 1, line])
      .filter(([, line]) => literal.test(line))
      .map(([n, line]) => `${file}:${n}: ${line.trim().slice(0, 120)}`);
    assert.deepEqual(hits, []);
  });
}
