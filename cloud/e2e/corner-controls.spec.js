import { test, expect, openApp } from './helpers/app.js';

// The bottom-left corner holds a column of fixed controls: the pane-nav button
// (narrow widths only), Settings and the tutorials button. The nav button used
// to share Settings' exact corner offset and sit above it in z-order, so on a
// phone Settings was drawn but every tap on it opened the pane drawer instead.
// Each control has to be its own target: no overlap, a usable size, and the
// element a tap at its centre actually reaches.

const CONTROLS = ['#mobile-nav-btn', '#settings-btn', '#tutorial-btn'];

async function readControls(page) {
  return page.evaluate((selectors) => selectors.map((sel) => {
    const el = document.querySelector(sel);
    if (!el || getComputedStyle(el).display === 'none') return { sel, visible: false };
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      sel,
      visible: r.width > 0 && r.height > 0,
      box: { x: r.x, y: r.y, width: r.width, height: r.height },
      hitsSelf: !!hit && el.contains(hit),
    };
  }), CONTROLS);
}

function intersects(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width
    && a.y < b.y + b.height && b.y < a.y + a.height;
}

function expectSeparateTargets(controls) {
  const visible = controls.filter(c => c.visible);
  for (const c of visible) {
    expect(c.box.width, `${c.sel} width`).toBeGreaterThanOrEqual(44);
    expect(c.box.height, `${c.sel} height`).toBeGreaterThanOrEqual(44);
    expect(c.hitsSelf, `a tap at the centre of ${c.sel} reaches it`).toBe(true);
  }
  for (let i = 0; i < visible.length; i++) {
    for (let j = i + 1; j < visible.length; j++) {
      expect(intersects(visible[i].box, visible[j].box),
        `${visible[i].sel} and ${visible[j].sel} overlap`).toBe(false);
    }
  }
}

for (const size of [{ width: 480, height: 800 }, { width: 768, height: 1024 }]) {
  test(`corner controls are separate targets at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await openApp(page);

    const controls = await readControls(page);
    // The nav button is the reason for the column at this width; it must be
    // there, or the overlap check below proves nothing.
    expect(controls.find(c => c.sel === '#mobile-nav-btn').visible).toBe(true);
    expect(controls.find(c => c.sel === '#settings-btn').visible).toBe(true);
    expectSeparateTargets(controls);
  });
}

test('list view hides the nav button without leaving Settings stranded', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await openApp(page);
  await page.evaluate(() => document.body.classList.add('view-list'));

  // With the nav button gone, Settings takes the corner it would otherwise
  // occupy, the same place it sits on desktop. It slides there (the button
  // transitions every property), so wait for it to settle before measuring.
  await expect.poll(() => page.locator('#settings-btn').evaluate(
    el => innerHeight - el.getBoundingClientRect().bottom)).toBe(24);

  const controls = await readControls(page);
  expect(controls.find(c => c.sel === '#mobile-nav-btn').visible).toBe(false);
  expectSeparateTargets(controls);
});
