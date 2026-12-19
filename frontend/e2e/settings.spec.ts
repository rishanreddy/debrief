import AxeBuilder from '@axe-core/playwright';
import { expect, openSettings, settled, test, workspaceAction } from './browser';
import { installModel, resetModels } from './models';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

test('the menu holds the three steps, Settings, and Help, and nothing else', async ({ page }) => {
  await page.goto('/?view=logs');
  const nav = page.getByRole('navigation', { name: 'Workspace', exact: true });
  await expect(nav.getByRole('button')).toHaveCount(3);
  for (const name of ['Settings', 'Help']) await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  for (const name of ['Robot setup', 'AI setup', 'Tour', 'Robot inspection', 'Help & references']) await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
});

test('settings is a full page with one panel per section, and each passes accessibility scans on a desktop and a phone', async ({ page }) => {
  await page.goto('/?view=logs');
  await workspaceAction(page, 'Settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  for (const [section, title] of [['Appearance', 'Appearance'], ['AI', 'AI review'], ['Robot', 'Your robot'], ['Help', 'Help']] as const) {
    await openSettings(page, section);
    await expect(page.getByRole('region', { name: title, exact: true })).toBeVisible();
    await settled(page);
    expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
  }
  await page.setViewportSize({ width: 320, height: 720 });
  for (const section of ['Appearance', 'AI', 'Robot', 'Help'] as const) {
    await openSettings(page, section);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('the robot is added in Settings, then shown as added, and practice mode opens from there', async ({ page }) => {
  await resetModels();
  await page.goto('/?view=settings&section=robot');
  const sections = page.getByRole('navigation', { name: 'Settings sections', exact: true });
  await expect(sections.getByRole('button', { name: /^Robot\s*Not added/ })).toBeVisible();
  const original = await installModel({ format: 'glb', motorName: 'Power distribution hub' });
  await page.getByLabel('Choose robot log or CAD files').setInputFiles(original);
  await expect(page.getByRole('region', { name: 'Your robot', exact: true })).toContainText('Robot export.glb');
  await expect(sections.getByRole('button', { name: /^Robot\s*Added/ })).toBeVisible();
  await page.getByRole('button', { name: 'Open practice mode', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Practice mode', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back to settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await resetModels();
});
