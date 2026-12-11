import { test, expect, openApp } from './helpers/app.js';

// Panes that poll their agent own a repeating timer, and closing the pane has
// to stop it. A timer that survives keeps requesting data for a pane that no
// longer exists, for as long as the tab stays open.
//
// Counted from the outside: an init script wraps setInterval/clearInterval
// before any app code runs and keeps the set of ids that are still live. The
// count after close must be back to what it was before the pane opened. No
// agent is connected here, so every poll's request fails; that is irrelevant
// to whether its timer is stopped. Monaco starts one long-lived interval of
// its own the first time an editor is created, shared by every editor, so
// timers that the Monaco CDN bundle itself registers are not counted.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const live = new Set();
    const origSet = window.setInterval;
    const origClear = window.clearInterval;
    window.setInterval = function (...args) {
      const id = origSet.apply(this, args);
      // Judged by the direct caller only: the app's own timers are often
      // started from inside a Monaco event (editor focus, for one).
      const caller = (new Error().stack || '').split('\n')[2] || '';
      if (!/monaco-editor/.test(caller)) live.add(id);
      return id;
    };
    window.clearInterval = function (id) {
      live.delete(id);
      return origClear.call(this, id);
    };
    window.__liveIntervals = () => live.size;
  });
});

const liveIntervals = (page) => page.evaluate(() => window.__liveIntervals());

// Rendered through TC2_DEBUG: creating a file pane for real goes through
// agentRequest, and no agent is connected here.
async function openFilePane(page, id) {
  await page.evaluate((id) => {
    const D = window.TC2_DEBUG;
    const pane = {
      id, type: 'file', x: 0, y: 0, width: 400, height: 250, zIndex: 10,
      fileName: 'example.js', filePath: '/tmp/example.js', content: 'let a = 1;\n',
    };
    D.state.panes.push(pane);
    D.renderFilePane(pane);
  }, id);
  // Listeners, and with them the refresh timer, are set up once Monaco exists.
  await expect(page.locator(`#pane-${id} .monaco-editor`)).toBeAttached({ timeout: 20000 });
  await page.waitForTimeout(200);
}

const closePane = (page, id) => page.evaluate((id) => window.TC2_DEBUG.deletePane(id), id);

test('closing a file pane that was never focused stops its timers', async ({ page }) => {
  await openApp(page);
  const before = await liveIntervals(page);

  await openFilePane(page, 'timer-file-a');
  expect(await liveIntervals(page)).toBeGreaterThan(before);

  await closePane(page, 'timer-file-a');
  expect(await liveIntervals(page)).toBe(before);
});

test('closing a file pane while its editor is focused stops its timers', async ({ page }) => {
  await openApp(page);
  const before = await liveIntervals(page);

  await openFilePane(page, 'timer-file-b');
  // Focusing the editor switches the refresh to its 1 s rate, which replaces
  // the timer. Closing used to clear the original id and leave the 1 s one.
  await page.locator('#pane-timer-file-b .monaco-editor textarea.inputarea').focus();
  await page.waitForTimeout(100);

  await closePane(page, 'timer-file-b');
  expect(await liveIntervals(page)).toBe(before);
});

test('closing a file pane after focus and blur stops its timers', async ({ page }) => {
  await openApp(page);
  const before = await liveIntervals(page);

  await openFilePane(page, 'timer-file-c');
  await page.locator('#pane-timer-file-c .monaco-editor textarea.inputarea').focus();
  await page.waitForTimeout(100);
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.waitForTimeout(100);

  await closePane(page, 'timer-file-c');
  expect(await liveIntervals(page)).toBe(before);
});
