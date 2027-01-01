import { workspaceAction, openAISettings } from './browser';
import type { APIRequestContext } from '@playwright/test';
import { importPageSchema, logImportSchema } from '../src/types/logs';
import { analysisJobSchema } from '../src/types/analysis';
import { z } from 'zod';
import { expect, openMoreAboutIssue, openMoreOptions, test, toRobot, method } from './browser';
import { resetModels } from './models';

async function waitForImport(request: APIRequestContext, id: string): Promise<void> {
  await expect.poll(async () => {
    const source = logImportSchema.parse(await (await request.get(`/api/v1/sessions/${id}`)).json());
    return source.status;
  }).not.toMatch(/^(queued|processing)$/);
  const source = logImportSchema.parse(await (await request.get(`/api/v1/sessions/${id}`)).json());
  if (source.status === 'ready' || source.status === 'partial') {
    await expect.poll(async () => {
      const jobs = z.array(analysisJobSchema).parse(await (await request.get(`/api/v1/sessions/${id}/jobs`)).json());
      return jobs.length > 0 && jobs.every(job => job.status !== 'queued' && job.status !== 'processing');
    }).toBe(true);
  }
}

test.beforeEach(async ({ request }) => {
  await resetModels();
  const history = importPageSchema.parse(await (await request.get('/api/v1/sessions')).json());
  for (const source of history.items) {
    await waitForImport(request, source.id);
    expect((await request.delete(`/api/v1/sessions/${source.id}`)).status()).toBe(204);
  }
});

test('a first-time user can inspect a sample, check its source, and reopen it', async ({ page }) => {
  await page.goto('/?view=logs');
  await expect(page.getByRole('heading', { name: 'Drop your robot log here' })).toBeVisible();
  await expect(page.locator('a-scene')).toHaveCount(0);
  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  await toRobot(page);
  await expect(page.getByText('Sample log, for practice', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '1 possible issue', exact: true })).toBeVisible();
  await openMoreOptions(page);
  await page.getByText('Explore recorded data', { exact: true }).click();
  await page.getByRole('searchbox', { name: 'Find a recorded signal' }).fill('voltage');
  const readings = page.getByRole('region', { name: 'Recorded readings' });
  await expect(readings.getByRole('columnheader', { name: 'Recorded value (V)', exact: true })).toBeVisible();
  const drop = readings.getByRole('row').filter({ hasText: '9.4' });
  await expect(drop).toContainText('4.000 s');
  const sourceButton = drop.getByRole('button', { name: 'View source' });
  await sourceButton.click();
  const dialog = page.getByRole('dialog', { name: 'Original log record' });
  await expect(dialog).toContainText('Power/BatteryVoltage');
  await expect(dialog).toContainText('9.4');
  await dialog.getByText('Source reference', { exact: true }).click();
  await expect(dialog.getByText('Byte location', { exact: true })).toBeVisible();
  await expect(dialog.locator('code')).toHaveText(/^[a-f0-9]{64}$/);
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(sourceButton).toBeFocused();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sample robot log.wpilog' })).toBeVisible();
  await expect(page.getByText('Sample log, for practice', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'All saved logs', exact: true }).click();
  await page.getByRole('button', { name: /Sample robot log.wpilog/ }).click();
  await expect(page.getByText('Sample log, for practice', { exact: true })).toBeVisible();
});

test('an uploaded log stays separate from demo findings and can be downloaded or removed', async ({ page, request }) => {
  const sample = logImportSchema.parse(await (await request.post('/api/v1/sessions/sample')).json());
  const original = await (await request.get(`/api/v1/sessions/${sample.id}/source`)).body();
  await waitForImport(request, sample.id);
  await request.delete(`/api/v1/sessions/${sample.id}`);
  const before: unknown = await (await request.get('/api/diagnostics')).json();
  await page.goto('/?view=logs');
  await page.getByLabel('Choose robot log or CAD files').setInputFiles({ name: 'Practice match.wpilog', mimeType: 'application/octet-stream', buffer: original });
  await expect(page.getByText('Your log is saved', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Practice match.wpilog' })).toBeVisible();
  expect(await (await request.get('/api/diagnostics')).json()).toEqual(before);
  await openMoreOptions(page);
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download original', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('Practice match.wpilog');
  await page.getByRole('button', { name: 'Remove saved log', exact: true }).click();
  const removal = page.getByRole('alertdialog', { name: 'Remove this saved log?' });
  await expect(removal).toContainText('saved reports, assignments, and review notes');
  await removal.getByRole('button', { name: 'Keep log', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Practice match.wpilog' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove saved log', exact: true }).click();
  await removal.getByRole('button', { name: 'Remove log and reports', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Drop your robot log here' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Saved logs', exact: true })).toHaveCount(0);
  const history = importPageSchema.parse(await (await request.get('/api/v1/sessions')).json());
  expect(history.items).toEqual([]);
});

test('file errors and an interrupted log give useful feedback without claiming a diagnosis', async ({ page, request }) => {
  await page.goto('/?view=logs');
  await page.getByLabel('Choose robot log or CAD files').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await expect(page.getByRole('alert')).toContainText('Choose a .dsevents or .wpilog robot log');
  await page.getByLabel('Choose robot log or CAD files').setInputFiles({ name: 'damaged.wpilog', mimeType: 'application/octet-stream', buffer: Buffer.from('not a robot log') });
  await expect(page.getByText('This log could not be opened', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('This is not a WPILib');
  const sample = logImportSchema.parse(await (await request.post('/api/v1/sessions/sample')).json());
  const original = await (await request.get(`/api/v1/sessions/${sample.id}/source`)).body();
  await page.getByLabel('Choose robot log or CAD files').setInputFiles({ name: 'interrupted.wpilog', mimeType: 'application/octet-stream', buffer: original.subarray(0, -3) });
  await expect(page.getByText('Some data could not be read', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert').getByText('The end of the log is incomplete. Earlier records are available.', { exact: true })).toBeVisible();
  await openMoreOptions(page);
  await page.getByText('Explore recorded data', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Recorded readings' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'All systems healthy' })).toHaveCount(0);
});

test('the log browser and source dialog fit a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=logs');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  await toRobot(page);
  await expect(page.getByText('Sample log, for practice', { exact: true })).toBeVisible();
  await openMoreOptions(page);
  await page.getByText('Explore recorded data', { exact: true }).click();
  await page.getByRole('searchbox', { name: 'Find a recorded signal' }).fill('messages');
  const readings = page.getByRole('region', { name: 'Recorded readings' });
  await expect(readings).toContainText('Synthetic sample: controller timeout');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await readings.getByRole('button', { name: 'View source' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Original log record' });
  await expect(dialog).toBeVisible();
  await dialog.getByText('Source reference', { exact: true }).click();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await workspaceAction(page, 'Find it on the robot');
  await expect(page.getByRole('heading', { name: 'Sample robot log.wpilog' })).toBeVisible();
});

test('an unreadable server response shows a plain-language error', async ({ page }) => {
  await page.route('**/api/v1/sessions?*', route => route.fulfill({ json: { unexpected: true } }));
  await page.goto('/?view=logs');
  await expect(page.getByRole('alert')).toContainText('Debrief could not read the response. Try opening the log again.');
  await expect(page.getByRole('alert')).not.toContainText('Zod');
});

test('robot inspection starts with the robot and keeps advanced tools optional', async ({ page }) => {
  await page.goto('/?view=robot');
  await expect(page.getByText('Practice robot', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'View options', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Find a part', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Demo problems', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('region', { name: 'Component inspector' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Motor disconnect', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Rendering statistics')).toHaveCount(0);
  await page.getByRole('button', { name: 'View options', exact: true }).click();
  await expect(page.getByLabel('Rendering statistics')).toBeVisible();
});

test('a saved log finding can be assigned, located, reviewed, exported, and reopened', async ({ page, request }) => {
  await page.goto('/?view=logs');
  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  await toRobot(page);
  await expect(page.getByRole('heading', { name: '1 possible issue', exact: true })).toBeVisible();
  await expect(page.getByText('Practice robot', { exact: true })).toBeVisible();
  const report = page.getByRole('region', { name: 'Saved diagnostic report' });
  await expect(report.getByText('This basic check has no part location yet.', { exact: true })).toBeVisible();
  await openMoreOptions(page);
  await page.getByRole('button', { name: 'Find a part', exact: true }).click();
  await page.getByRole('button', { name: 'Intake motorIntake', exact: true }).click();
  await openMoreAboutIssue(page);
  await report.getByRole('button', { name: 'Assign to a part', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect a reading to a part' });
  await expect(dialog.getByRole('combobox', { name: 'Physical part' })).toHaveValue('intake_motor');
  await dialog.getByRole('button', { name: 'Confirm assignment and check again' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(report.getByText('Confirmed location: Intake motor', { exact: true })).toBeVisible();
  await expect(report.getByText('This basic check has no part location yet.', { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => {
    const root = document.querySelector('a-scene');
    return Array.from(root?.querySelectorAll('[text]') ?? []).some(element => {
      const text: unknown = element.getAttribute('text');
      return typeof text === 'object' && text !== null && 'value' in text && typeof text.value === 'string' && text.value.includes('Saved log report');
    });
  })).toBe(true);
  await openMoreAboutIssue(page);
  await report.getByRole('textbox', { name: 'Repair or inspection note' }).fill('Connector checked with the robot disabled.');
  await report.getByRole('button', { name: 'Confirm issue', exact: true }).click();
  await expect(report.getByText(/Latest review: confirmed/)).toBeVisible();
  await openMoreOptions(page);
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download report', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('Debrief - Sample robot log.wpilog.html');
  const url = new URL(page.url());
  const reportId = url.searchParams.get('report');
  const saved: unknown = await (await request.get(`/api/v1/reports/${reportId}`)).json();
  expect(saved).toHaveProperty('revision.bindings.0.component_id', 'intake_motor');
  await page.reload();
  await expect(report.getByText('Confirmed location: Intake motor', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Demo problems', exact: true })).toHaveCount(0);
});

test('optional AI settings are keyboard accessible and never required to open a log', async ({ page }) => {
  await page.goto('/?view=logs');
  await openAISettings(page);
  const dialog = page.getByRole('region', { name: 'AI review', exact: true });
  await expect(dialog).toContainText('The AI that explains each problem in your logs and finds the part on your robot.');
  await method(dialog, 'OpenCode').click();
  await expect(dialog.getByRole('region', { name: 'Set up OpenCode', exact: true })).toContainText('Install OpenCode');
  await workspaceAction(page, 'Check a log');
  await expect(page.getByRole('button', { name: 'Choose a log', exact: true })).toBeEnabled();
});

test('a browser without 3D graphics still has useful feedback and saved reports', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { value: function (this: HTMLCanvasElement, ...args: unknown[]) {
      if (args[0] === 'webgl2') return null;
      return Reflect.apply(original, this, args);
    } });
  });
  await page.goto('/?view=robot');
  await expect(page.getByRole('alert')).toContainText('3D graphics are unavailable');
  await expect(page.getByRole('button', { name: 'Retry 3D view', exact: true })).toBeVisible();
  await workspaceAction(page, 'Robot logs');
  await expect(page.getByRole('button', { name: 'Try a sample log', exact: true })).toBeEnabled();
});

test('a checked log can keep earlier reports, or be deleted from the saved list', async ({ page, request }) => {
  const sample = logImportSchema.parse(await (await request.post('/api/v1/sessions/sample')).json());
  await waitForImport(request, sample.id);
  await page.goto(`/?view=logs&log=${sample.id}`);
  await expect(page.getByRole('heading', { name: '1 possible issue', exact: true })).toBeVisible();
  const reports = async () => z.array(z.object({ id: z.string() })).parse(await (await request.get(`/api/v1/sessions/${sample.id}/reports`)).json()).map(item => item.id);
  const [before] = await reports();
  if (!before) throw new Error('The original review is missing.');
  await page.getByRole('button', { name: 'Review again', exact: true }).click();
  const again = page.getByRole('alertdialog', { name: 'Review this log again?' });
  await expect(again).toContainText('notes');
  await again.getByRole('button', { name: 'Start new review', exact: true }).click();
  await expect.poll(async () => { const now = await reports(); return now.length === 2 && now[0] !== before && now[1] === before; }).toBe(true);
  await openMoreOptions(page);
  await page.getByText('Previous reports and analysis options', { exact: true }).click();
  await page.getByLabel('Saved report', { exact: true }).selectOption(before);
  await expect(page).toHaveURL(new RegExp(`report=${before}`));
  await expect(page.getByRole('heading', { name: '1 possible issue', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'All saved logs', exact: true }).click();
  const saved = page.getByRole('region', { name: 'Saved logs', exact: true });
  await saved.getByRole('button', { name: 'Delete', exact: true }).click();
  const removal = page.getByRole('alertdialog', { name: /Delete Sample robot log/ });
  await removal.getByRole('button', { name: 'Keep log', exact: true }).click();
  await expect(saved.getByRole('button', { name: /Sample robot log/ })).toBeVisible();
  await saved.getByRole('button', { name: 'Delete', exact: true }).click();
  await removal.getByRole('button', { name: 'Delete log and results', exact: true }).click();
  await expect(saved).toHaveCount(0);
  expect(importPageSchema.parse(await (await request.get('/api/v1/sessions')).json()).items).toEqual([]);
});
