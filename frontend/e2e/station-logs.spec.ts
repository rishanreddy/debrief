import { copyFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { z } from 'zod';
import { CAD_LOAD, expect, test } from './browser';
import { installModel, resetModels } from './models';
import { connectionSchema } from '../src/types/analysis';
import { importPageSchema } from '../src/types/logs';

const configured = process.env.DEBRIEF_E2E_DS_LOGS;
if (!configured) throw new Error('Run the browser tests through the Playwright configuration.');
const station: string = configured;
const CAN = '2025_08_07 18_25_32 Thu';
const MATCH = '2026_03_21 11_16_10 Sat';
/** The Driver Station saves a pair of files when a match ends. */
async function record(stem: string) {
  for (const role of ['dsevents', 'dslog']) await copyFile(resolve(import.meta.dirname, `../../backend/tests/fixtures/ds/${stem}.${role}`), join(station, `${stem}.${role}`));
}
async function clear() { for (const name of await readdir(station)) await rm(join(station, name)); }

test.beforeEach(async ({ request }) => {
  await resetModels();
  await clear();
  const accounts = z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json());
  for (const account of accounts) if (account.state === 'connected') await request.post(`/api/v1/ai/connections/${account.id}/disconnect`, { data: {} });
  const saved = importPageSchema.parse(await (await request.get('/api/v1/sessions?limit=100')).json());
  for (const log of saved.items) await expect.poll(async () => (await request.delete(`/api/v1/sessions/${log.id}`)).status()).toBe(204);
});
test.afterEach(clear);

test('on a Driver Station with no AI, a new match log appears by itself and one click shows where to look', async ({ page }) => {
  const robot = await installModel({ format: 'glb', motorName: 'Power distribution hub' });
  await page.goto('/?view=logs');
  const fresh = page.getByRole('region', { name: 'New from the Driver Station', exact: true });
  await expect(page.getByRole('heading', { name: 'Drop your robot log here', exact: true })).toBeVisible();
  await expect(fresh).toHaveCount(0);
  await page.getByLabel('Choose robot log or CAD files').setInputFiles(robot);
  await expect(page.getByText('Findings are shown on Robot export.glb', { exact: false })).toBeVisible();

  // Nobody reloads the page between matches.
  await record(CAN);
  await expect(fresh.getByRole('listitem')).toHaveCount(1, { timeout: 20_000 });
  await record(MATCH);
  await expect(fresh.getByRole('listitem')).toHaveCount(2, { timeout: 20_000 });
  await expect(fresh.getByRole('listitem').first()).toContainText('Qualification match 2');
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);

  await fresh.getByRole('listitem').filter({ hasText: CAN }).getByRole('button', { name: 'Check this log', exact: true }).click();
  await expect(page.getByRole('heading', { name: '1 possible issue', exact: true })).toBeVisible();
  const findings = page.getByRole('region', { name: 'Findings', exact: true });
  await expect(findings).toContainText('1 of 1 placed on the robot');
  await expect(findings).toContainText('Check Power distribution hub');
  await expect(page.locator('.selection-chip')).toContainText('Power distribution hub', CAD_LOAD);
  const where = page.getByRole('region', { name: 'Where to look', exact: true });
  await expect(where).toContainText('A place to start, not a confirmed cause.');
  await expect(where).not.toContainText('Suggested by AI');

  // Back home it has moved to the saved logs, with its result.
  await page.getByRole('button', { name: 'All saved logs', exact: true }).click();
  const saved = page.getByRole('region', { name: 'Saved logs', exact: true });
  await expect(saved.getByRole('button', { name: new RegExp(CAN) })).toContainText('1 possible issue');
  await expect(fresh.getByRole('listitem')).toHaveCount(1);

  // A clean match reads as a result, and still says what a log cannot show.
  await fresh.getByRole('button', { name: 'Check this log', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Qualification match 2', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No problems found in this log', exact: true })).toBeVisible();
  await expect(page.getByText('A problem that wrote nothing to it would not show here.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'All saved logs', exact: true }).click();
  await expect(saved.getByRole('button', { name: /^Qualification match 2/ })).toContainText('No problems found');
  await expect(fresh).toHaveCount(0);
});

test('a log checked before the robot was added is placed on it without being asked', async ({ page }) => {
  await record(CAN);
  await page.goto('/?view=logs');
  await page.getByRole('button', { name: 'Check this log', exact: true }).click();
  const findings = page.getByRole('region', { name: 'Findings', exact: true });
  await expect(findings).toContainText('0 of 1 placed on the robot');
  await page.getByLabel('Choose robot log or CAD files').setInputFiles(await installModel({ format: 'glb', motorName: 'Power distribution hub' }));
  await expect(findings).toContainText('1 of 1 placed on the robot', CAD_LOAD);
  await expect(page.locator('.selection-chip')).toContainText('Power distribution hub', CAD_LOAD);
});
