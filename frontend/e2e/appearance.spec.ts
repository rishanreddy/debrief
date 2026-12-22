import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, openAISettings, openMoreAboutIssue, openMoreOptions, openSettings, otherWays, settled, test, toRobot, method, workspaceAction } from './browser';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
// The page ground in each theme. A change here is a deliberate change to the design tokens.
const LIGHT = 'rgb(247, 247, 248)';
const DARK = 'rgb(11, 11, 12)';

const ground = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

async function setDarkMode(page: Page, on: boolean) {
  await openSettings(page, 'Appearance');
  const dark = page.getByRole('switch', { name: 'Dark mode', exact: true });
  if ((await dark.isChecked()) !== on) await dark.click();
  await expect(dark).toBeChecked({ checked: on });
}

test('appearance follows the computer, can be chosen, and a chosen theme survives a reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?view=logs');
  expect(await ground(page)).toBe(LIGHT);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => ground(page)).toBe(DARK);

  await page.emulateMedia({ colorScheme: 'light' });
  await setDarkMode(page, true);
  await expect.poll(() => ground(page)).toBe(DARK);
  // The choice is applied before the page paints, so a reload never shows the other theme first.
  await page.reload();
  expect(await ground(page)).toBe(DARK);
  await openSettings(page, 'Appearance');
  await expect(page.getByRole('switch', { name: 'Dark mode', exact: true })).toBeChecked();

  await setDarkMode(page, false);
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await ground(page)).toBe(LIGHT);

  // Matching the computer again lets the computer decide, and nothing is saved.
  await page.getByRole('button', { name: 'Match my computer instead', exact: true }).click();
  await expect.poll(() => ground(page)).toBe(DARK);
  await expect(page.getByRole('switch', { name: 'Dark mode', exact: true })).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('robodiag.theme'))).toBeNull();
  // The brand must fit beside the 44px menu button, including a reserved page scrollbar.
  for (const width of [320, 375, 390, 420]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.fonts.ready);
    const header = await page.getByRole('banner').evaluate(element => {
      const brand = element.querySelector('.brand span');
      const tools = element.querySelector('.mobile-menu');
      if (!brand || !tools) throw new Error('Header controls are missing.');
      const label = brand.getBoundingClientRect(), menu = tools.getBoundingClientRect();
      return { labelHeight: label.height, fontSize: parseFloat(getComputedStyle(brand).fontSize),
        separate: label.right <= menu.left,
        touchSize: Math.min(menu.height, menu.width),
        fits: document.documentElement.scrollWidth <= innerWidth };
    });
    expect(header.labelHeight).toBeLessThan(header.fontSize * 1.6);
    expect(header.separate).toBe(true);
    expect(header.touchSize).toBeGreaterThanOrEqual(44);
    expect(header.fits).toBe(true);
  }
});

test('the desktop window is told the chosen theme, on each start and when it changes', async ({ page }) => {
  // Stands in for the desktop app's preload script.
  await page.addInitScript(() => {
    const told: string[] = [];
    Object.assign(window, { told, debriefDesktop: { setTheme: (theme: string) => told.push(theme) } });
  });
  const told = () => page.evaluate(() => (window as unknown as { told: string[] }).told);
  await page.goto('/?view=logs');
  expect(await told()).toEqual(['system']);
  await setDarkMode(page, true);
  await expect.poll(told).toContain('dark');
  await page.reload();
  expect(await told()).toEqual(['dark']);
  await openSettings(page, 'Appearance');
  await page.getByRole('button', { name: 'Match my computer instead', exact: true }).click();
  await expect.poll(async () => (await told()).at(-1)).toBe('system');
});

test('the dark theme passes the same accessibility scans as the light one', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/?view=logs');
  expect(await ground(page)).toBe(DARK);
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);

  await openSettings(page, 'Appearance');
  await settled(page);
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
  await openAISettings(page);
  const connect = page.getByRole('region', { name: 'AI review', exact: true });
  await expect(connect).toBeVisible();
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
  for (const title of ['OpenCode', 'ChatGPT', 'OpenRouter', 'API key', 'This computer']) {
    await otherWays(connect);
    await method(connect, title).click();
    expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
    await connect.getByRole('button', { name: 'All options', exact: true }).click();
  }
  await workspaceAction(page, 'Check a log');

  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  await toRobot(page);
  await expect(page.getByRole('heading', { name: 'Sample robot log.wpilog', exact: true })).toBeVisible();
  await openMoreAboutIssue(page);
  await openMoreOptions(page);
  await page.getByText('Explore recorded data', { exact: true }).click();
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
});
