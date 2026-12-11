import { workspaceAction } from "./browser";

import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, openMoreAboutIssue, openMoreOptions, test, toRobot, method } from './browser';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
// The page ground in each theme. A change here is a deliberate change to the design tokens.
const LIGHT = 'rgb(247, 247, 248)';
const DARK = 'rgb(11, 11, 12)';

const ground = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

async function chooseAppearance(page: Page, name: 'Match this computer' | 'Light' | 'Dark') {
  await workspaceAction(page, 'Settings');
  await page.getByRole('radio', { name, exact: true }).check();
  await page.keyboard.press('Escape');
}

test('appearance follows the computer, can be chosen, and a chosen theme survives a reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?view=logs');
  expect(await ground(page)).toBe(LIGHT);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => ground(page)).toBe(DARK);

  await page.emulateMedia({ colorScheme: 'light' });
  await chooseAppearance(page, 'Dark');
  await expect.poll(() => ground(page)).toBe(DARK);
  // The choice is applied before the page paints, so a reload never shows the other theme first.
  await page.reload();
  expect(await ground(page)).toBe(DARK);
  await workspaceAction(page, 'Settings');
  await expect(page.getByRole('radio', { name: 'Dark', exact: true })).toBeChecked();
  await page.keyboard.press('Escape');

  await chooseAppearance(page, 'Light');
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await ground(page)).toBe(LIGHT);

  await chooseAppearance(page, 'Match this computer');
  await expect.poll(() => ground(page)).toBe(DARK);
  expect(await page.evaluate(() => localStorage.getItem('robodiag.theme'))).toBeNull();
  // The brand must fit beside the 44px controls, including a reserved page scrollbar.
  for (const width of [320, 375, 390, 420]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByRole('button', { name: 'Tour', exact: true })).toBeHidden();
    const header = await page.getByRole('banner').evaluate(element => {
      const brand = element.querySelector('.brand span');
      const ai = element.querySelector('.header-ai');
      const tools = element.querySelector('.mobile-menu');
      if (!brand || !ai || !tools) throw new Error('Header controls are missing.');
      const label = brand.getBoundingClientRect(), connection = ai.getBoundingClientRect(), menu = tools.getBoundingClientRect();
      return { labelHeight: label.height, fontSize: parseFloat(getComputedStyle(brand).fontSize),
        separate: label.right <= connection.left && connection.right <= menu.left,
        touchSize: Math.min(connection.height, menu.height, menu.width),
        fits: document.documentElement.scrollWidth <= innerWidth };
    });
    expect(header.labelHeight).toBeLessThan(header.fontSize * 1.6);
    expect(header.separate).toBe(true);
    expect(header.touchSize).toBeGreaterThanOrEqual(44);
    expect(header.fits).toBe(true);
  }
});

test('the dark theme passes the same accessibility scans as the light one', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/?view=logs');
  expect(await ground(page)).toBe(DARK);
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);

  await page.getByRole('banner').getByRole('button', { name: 'AI setup', exact: true }).click();
  const connect = page.getByRole('dialog', { name: 'Connect AI', exact: true });
  await expect(connect).toBeVisible();
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
  for (const title of ['OpenCode', 'ChatGPT', 'OpenRouter', 'API key', 'This computer']) {
    await method(connect, title).click();
    expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
    await connect.getByRole('button', { name: 'All options', exact: true }).click();
  }
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  await toRobot(page);
  await expect(page.getByRole('heading', { name: 'Sample robot log.wpilog', exact: true })).toBeVisible();
  await openMoreAboutIssue(page);
  await openMoreOptions(page);
  await page.getByText('Explore recorded data', { exact: true }).click();
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
});
