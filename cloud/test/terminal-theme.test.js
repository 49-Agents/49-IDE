import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import vm from 'node:vm';
import { resolveTerminalTheme, contrastRatio, DEFAULT_LIGHT_THEME } from '../src-client/modules/terminal-theme.js';

const here = dirname(fileURLToPath(import.meta.url));
const cloud = join(here, '..');

// themes.js is a classic script that assigns window.TERMINAL_THEMES.
const sandbox = { window: {} };
vm.runInNewContext(readFileSync(join(cloud, 'src-client/themes.js'), 'utf8'), sandbox);
// Round-tripped so the objects belong to this realm and deepEqual can compare them.
const THEMES = JSON.parse(JSON.stringify(sandbox.window.TERMINAL_THEMES));

// What the terminal is drawn on when the pane shows through: .pane is
// rgba(--surface-1, 0.5) over --canvas, flattened here per theme.
const PANE_SURFACE = { dark: '#10101f', light: '#fcfcfb' };

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];

// Solarized's own body pair (base00 on base3) is 4.13:1 by design, so the bar
// for "the theme is shown as its author intended" sits just under AA.
const READABLE = 4;

test('every bundled theme keeps readable body text in both app themes', () => {
  for (const key of Object.keys(THEMES)) {
    for (const appTheme of ['dark', 'light']) {
      const { theme, surface } = resolveTerminalTheme(THEMES, key, appTheme);
      const ratio = contrastRatio(theme.foreground, surface || PANE_SURFACE[appTheme]);
      assert.ok(ratio >= READABLE, `${key} on ${appTheme}: foreground contrast ${ratio.toFixed(2)}:1`);
    }
  }
});

test('the default theme follows the app theme', () => {
  const light = resolveTerminalTheme(THEMES, 'default', 'light');
  assert.equal(light.theme.foreground, DEFAULT_LIGHT_THEME.foreground);
  // Painted, but in the colour the light pane already is.
  assert.equal(light.surface, PANE_SURFACE.light);

  const dark = resolveTerminalTheme(THEMES, 'default', 'dark');
  assert.equal(dark.surface, null);
  assert.deepEqual(dark.theme, THEMES.default);
});

test('the light default palette reads as text and under TUI bars', () => {
  const t = DEFAULT_LIGHT_THEME;
  for (const name of ANSI) {
    if (name === 'brightWhite') continue; // deliberately pale, see below
    const ratio = contrastRatio(t[name], PANE_SURFACE.light);
    assert.ok(ratio >= 4.5, `${name} ${t[name]} as text: ${ratio.toFixed(2)}:1`);
  }
  // The pairs a status bar is drawn with.
  assert.ok(contrastRatio(t.brightWhite, t.black) >= 4.5);
  assert.ok(contrastRatio(t.white, t.black) >= 3);
  assert.ok(contrastRatio(t.black, t.green) >= 3);
});

test('a dark theme under the dark app theme is left exactly as it was', () => {
  for (const key of Object.keys(THEMES)) {
    if (key === 'solarized-light') continue;
    const { theme, surface } = resolveTerminalTheme(THEMES, key, 'dark');
    assert.equal(surface, null, key);
    assert.deepEqual(theme, THEMES[key], key);
  }
});

test('a theme that cannot sit on the pane brings its own background', () => {
  assert.equal(resolveTerminalTheme(THEMES, 'dracula', 'light').surface, THEMES.dracula.cursorAccent);
  assert.equal(resolveTerminalTheme(THEMES, 'solarized-light', 'dark').surface, THEMES['solarized-light'].cursorAccent);
  assert.equal(resolveTerminalTheme(THEMES, 'solarized-light', 'light').surface, THEMES['solarized-light'].cursorAccent);
});

test('a painted surface is also the theme background, so reverse video inverts onto it', () => {
  for (const key of Object.keys(THEMES)) {
    for (const appTheme of ['dark', 'light']) {
      const { theme, surface } = resolveTerminalTheme(THEMES, key, appTheme);
      if (surface) assert.equal(theme.background, surface, `${key} on ${appTheme}`);
      else assert.equal(theme.background, 'transparent', `${key} on ${appTheme}`);
    }
  }
});

test('an unknown key falls back to the default theme for the app theme in use', () => {
  assert.deepEqual(resolveTerminalTheme(THEMES, 'no-such-theme', 'dark'), resolveTerminalTheme(THEMES, 'default', 'dark'));
  assert.deepEqual(resolveTerminalTheme(THEMES, 'no-such-theme', 'light'), resolveTerminalTheme(THEMES, 'default', 'light'));
});

test('a theme with no usable cursorAccent is judged by its foreground', () => {
  const themes = { default: THEMES.default, pale: { foreground: '#f0f0f0', cursorAccent: 'rgb(0,0,0)' } };
  const { surface } = resolveTerminalTheme(themes, 'pale', 'light');
  assert.ok(contrastRatio('#f0f0f0', surface) >= 4.5);
});
