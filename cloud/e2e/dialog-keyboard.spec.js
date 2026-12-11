import { test, expect, openApp, seedPanes } from './helpers/app.js';

// Settings is a modal dialog: focus moves in, Tab stays inside, Escape closes
// it and focus returns to the button that opened it. Before, the global Tab
// chord handler swallowed every Tab, so focus never moved and a second Tab
// put the canvas behind the dialog into move mode.

// The suite's projects are phones, where Settings lives in the nav drawer and
// there is no hardware keyboard. Keyboard dialog behaviour is a desktop
// concern, so this file runs at a desktop size without touch emulation.
test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

const moveModeOn = (page) => page.evaluate(() => {
  const i = document.getElementById('move-mode-indicator');
  return !!i && i.style.display !== 'none';
});

test('Settings contains Tab, closes on Escape and returns focus', async ({ page }) => {
  await openApp(page);
  // Panes on the canvas, so a stray double Tab would have something to enter
  // move mode on.
  await seedPanes(page, [
    { id: 'dk-a', x: 0, y: 0 },
    { id: 'dk-b', x: 700, y: 500 },
  ]);

  await page.focus('#settings-btn');
  await page.keyboard.press('Enter');
  const dialog = page.locator('#settings-modal [role="dialog"]');
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(dialog).toHaveAccessibleName('Settings');

  const inside = () => page.evaluate(() =>
    document.getElementById('settings-modal').contains(document.activeElement));
  expect(await inside()).toBe(true);

  const count = await dialog.evaluate((d) =>
    [...d.querySelectorAll('button,input,[tabindex]')]
      .filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length).length);
  const seen = new Set();
  for (let i = 0; i < count + 1; i++) {
    await page.keyboard.press('Tab');
    expect(await inside()).toBe(true);
    expect(await moveModeOn(page)).toBe(false);
    seen.add(await page.evaluate(() => {
      const a = document.activeElement;
      return [...a.parentNode.children].indexOf(a) + ':' + (a.id || a.textContent);
    }));
  }
  expect(seen.size).toBeGreaterThan(1);

  // Shift+Tab from the close button (first control) wraps to the last one
  await page.focus('#settings-close-btn');
  await page.keyboard.press('Shift+Tab');
  expect(await inside()).toBe(true);
  await expect(page.locator('#settings-close-btn')).not.toBeFocused();

  await page.keyboard.press('Escape');
  await expect(page.locator('#settings-modal')).toHaveCount(0);
  await expect(page.locator('#settings-btn')).toBeFocused();
});

test('double Tab still enters move mode with no dialog open', async ({ page }) => {
  await openApp(page);
  await seedPanes(page, [
    { id: 'dk-a', x: 0, y: 0 },
    { id: 'dk-b', x: 700, y: 500 },
  ]);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect.poll(() => moveModeOn(page)).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(() => moveModeOn(page)).toBe(false);
});
