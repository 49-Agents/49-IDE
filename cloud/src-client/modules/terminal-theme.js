// Resolving a terminal colour theme against the app's light/dark theme.
//
// Every entry in TERMINAL_THEMES has a transparent background, so the text
// is drawn straight onto the pane surface. That only works while the theme and
// the surface agree about which of them is the dark one: a dark theme's pale
// foreground on the light app theme's near-white pane is unreadable, and so is
// Solarized Light's dark foreground on the dark theme's pane.
//
// Pure and DOM-free so the rules can be tested without a browser.

// The palette "Default" resolves to under the light app theme. Tones are
// taken from the light token block in styles.css so the terminal sits with
// the rest of the UI.
//
// A light palette cannot make every ANSI slot readable both as text on the
// light surface and as a background under black text, so it follows the
// convention of other light terminal themes: the colours and `white` are dark
// enough to read as text (4.5:1), `brightWhite` stays pale so the
// white-on-black bars that TUIs draw remain legible, and `black` is close to
// true black for the same reason.
export const DEFAULT_LIGHT_THEME = {
  name: 'Default',
  background: 'transparent',
  foreground: '#292524',
  cursor: '#292524',
  cursorAccent: '#fcfcfb',
  selectionBackground: '#e4d5cb',
  black: '#1c1917', red: '#b42318', green: '#0d7a63', yellow: '#855b00',
  blue: '#2b6cb0', magenta: '#8b3fa0', cyan: '#0b7285', white: '#78716c',
  brightBlack: '#6b6259', brightRed: '#c62828', brightGreen: '#0b6b57', brightYellow: '#8f5a06',
  brightBlue: '#1d5fa8', brightMagenta: '#a21caf', brightCyan: '#0e6f80', brightWhite: '#a8a29e',
};

function channel(v) {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// WCAG relative luminance of a #rgb or #rrggbb colour, or null if it is
// anything else (a keyword, an rgba() string).
export function luminance(hex) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// The colour a theme expects behind its text. cursorAccent is what the block
// cursor inverts to, and in every bundled theme it is that theme's editor
// background. A theme without a usable one is judged by its foreground.
function nativeBackground(theme) {
  if (luminance(theme.cursorAccent) !== null) return theme.cursorAccent;
  const fg = luminance(theme.foreground);
  return fg !== null && fg < 0.4 ? '#ffffff' : '#101014';
}

/**
 * @param {object} themes   TERMINAL_THEMES
 * @param {string} key      the user's terminal theme preference
 * @param {'light'|'dark'} appTheme  the resolved app theme
 * @returns {{ theme: object, surface: string|null }}
 *   `theme` is what xterm should use. `surface` is an opaque colour to paint
 *   behind the terminal, or null when the pane should show through.
 *
 * The pane shows through only where that is known to work: a dark theme under
 * the dark app theme, as it always has. Under the light app theme the surface
 * is always painted. With the matching light palette it is the same near-white
 * the pane already is, so nothing looks different, but it no longer depends on
 * the canvas behind the translucent pane, which can be pinned to a dark colour
 * such as Pure Black in either app theme.
 */
export function resolveTerminalTheme(themes, key, appTheme) {
  const light = appTheme === 'light';
  if (!themes[key]) key = 'default';
  const source = key === 'default' && light ? DEFAULT_LIGHT_THEME : themes[key];
  if (!source) return { theme: {}, surface: null };

  const native = nativeBackground(source);
  const nativeIsLight = luminance(native) > 0.4;
  if (!light && !nativeIsLight) return { theme: { ...source }, surface: null };

  // xterm derives reverse-video text from theme.background, treating
  // transparent as black, so the theme has to be told what is behind it. The
  // stylesheet keeps xterm's own layers transparent either way; the colour is
  // painted on the terminal container.
  return { theme: { ...source, background: native }, surface: native };
}
