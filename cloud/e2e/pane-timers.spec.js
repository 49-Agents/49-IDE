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

// Git graph, folder and beads panes, rendered the same way. Their data
// requests fall back to plain fetch with no agent connected, which makes them
// visible to page.on('request').
const RENDERERS = {
  'git-graph': { render: 'renderGitGraphPane', url: /\/api\/git-graphs\/[^/]+\/data/, extra: { repoPath: '/tmp/repo', repoName: 'repo' } },
  folder: { render: 'renderFolderPane', url: /\/api\/files\/browse/, extra: { folderPath: '/tmp' } },
  beads: { render: 'renderBeadsPane', url: /\/api\/beads-panes\/[^/]+\/data/, extra: { projectPath: '/tmp' } },
};

async function openPolledPane(page, type, id, at = { x: 0, y: 0 }) {
  const { render, extra } = RENDERERS[type];
  await page.evaluate(({ type, id, render, extra, at }) => {
    const D = window.TC2_DEBUG;
    const pane = { id, type, ...at, width: 300, height: 200, zIndex: 10, ...extra };
    D.state.panes.push(pane);
    D[render](pane);
  }, { type, id, render, extra, at });
  await expect(page.locator(`#pane-${id}`)).toBeAttached();
}

function countRequests(page, re) {
  const times = [];
  page.on('request', (req) => { if (re.test(req.url())) times.push(Date.now()); });
  return times;
}

// Playwright keeps pages visible, so the hidden state is simulated the way a
// browser reports it: visibilityState changes and visibilitychange fires.
const setHidden = (page, hidden) => page.evaluate((hidden) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

for (const type of Object.keys(RENDERERS)) {
  test(`closing a ${type} pane stops its timer`, async ({ page }) => {
    await openApp(page);
    const before = await liveIntervals(page);
    await openPolledPane(page, type, `timer-${type}`);
    expect(await liveIntervals(page)).toBeGreaterThan(before);
    await closePane(page, `timer-${type}`);
    expect(await liveIntervals(page)).toBe(before);
  });
}

test('a hidden tab stops polling the git graph and refreshes it when shown', async ({ page }) => {
  await openApp(page);
  const requests = countRequests(page, RENDERERS['git-graph'].url);
  await openPolledPane(page, 'git-graph', 'hidden-gg');
  await page.waitForTimeout(5600);
  const visibleCount = requests.length;
  expect(visibleCount).toBeGreaterThanOrEqual(2); // first fetch + one 5 s tick

  await setHidden(page, true);
  await page.waitForTimeout(11000);
  expect(requests.length).toBe(visibleCount);

  const shownAt = Date.now();
  await setHidden(page, false);
  await expect.poll(() => requests.length, { timeout: 2000 }).toBe(visibleCount + 1);
  expect(requests.at(-1) - shownAt).toBeLessThan(1000);
});

test('a pane scrolled off screen stops polling and refreshes when back', async ({ page }) => {
  await openApp(page);
  const requests = countRequests(page, RENDERERS.folder.url);
  await openPolledPane(page, 'folder', 'offscreen-folder', { x: 20000, y: 20000 });
  // Out of the viewport from the start: only the render's own first fetch.
  await page.waitForTimeout(11000);
  expect(requests.length).toBe(1);

  const backAt = Date.now();
  await page.evaluate(() => window.TC2_DEBUG.panToPane('offscreen-folder'));
  await expect.poll(() => requests.length, { timeout: 3000 }).toBe(2);
  expect(requests.at(-1) - backAt).toBeLessThan(2000);
});
