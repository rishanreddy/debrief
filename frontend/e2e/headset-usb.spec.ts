import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Page } from '@playwright/test';
import { z } from 'zod';
import { analysisReportSchema } from '../src/types/analysis';
import { headsetStatusSchema } from '../src/types/headset';
import { importPageSchema, logImportSchema } from '../src/types/logs';
import { expect, sceneText, settled, test } from './browser';
import { twoIssueEvents } from './events';
import { installModel, resetModels } from './models';
import { emulateQuest, isImmersive } from './quest';

/** What the stand-in `adb` was asked to do. */
async function cable(): Promise<{ opened: string[]; forwarded: string[] }> {
  const program = process.env.DEBRIEF_E2E_ADB ?? '';
  return z.object({ opened: z.array(z.string()), forwarded: z.array(z.string()) })
    .parse(JSON.parse(await readFile(program.replace(/\.py$/, '.json'), 'utf8')));
}

async function accessible(page: Page) {
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.target) }))).toEqual([]);
}

async function checkedLog(request: APIRequestContext, log: 'sample' | 'events') {
  const imported = log === 'sample' ? await request.post('/api/v1/sessions/sample')
    : await request.post('/api/v1/sessions/import/driver-station', { multipart: {
      dsevents: { name: '2026_07_06 19_13_18 Mon.dsevents', mimeType: 'application/octet-stream', buffer: twoIssueEvents() },
    } });
  expect(imported.status()).toBe(202);
  const session = logImportSchema.parse(await imported.json());
  let report: z.infer<typeof analysisReportSchema> | undefined;
  await expect.poll(async () => {
    const reports = z.array(analysisReportSchema).parse(await (await request.get(`/api/v1/sessions/${session.id}/reports`)).json());
    report = reports[0];
    return reports.length;
  }).toBeGreaterThan(0);
  if (!report) throw new Error('The log was not reviewed.');
  return report;
}

// Other journeys share this computer, so leave no headset paired or connected.
test.afterEach(async ({ request }) => {
  await request.post('/api/v1/headset/disable');
  const status = headsetStatusSchema.parse(await (await request.get('/api/v1/headset')).json());
  for (const device of status.devices) await request.delete(`/api/v1/headset/devices/${device.id}`);
});

test('one press opens a paired headset over USB, and the computer chooses what it shows', async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  // Reserve the software renderer for the Quest. The computer only sends report selections.
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { value: function (this: HTMLCanvasElement, ...args: unknown[]) {
      if (args[0] === 'webgl2') return null;
      return Reflect.apply(getContext, this, args);
    } });
  });
  await resetModels();
  const model = await readFile(await installModel({ format: 'glb', motorName: 'Intake controller' }));
  await resetModels();
  expect((await request.post('/api/v1/model-assets', {
    multipart: { files: { name: 'Robot export.glb', mimeType: 'model/gltf-binary', buffer: model } },
  })).status()).toBe(201);
  // A sample log kept from an earlier journey was checked against another robot, so opening it would check it again.
  const kept = importPageSchema.parse(await (await request.get('/api/v1/sessions?limit=100')).json());
  for (const log of kept.items) await expect.poll(async () => (await request.delete(`/api/v1/sessions/${log.id}`)).status()).toBe(204);
  const first = await checkedLog(request, 'sample');
  const second = await checkedLog(request, 'events');
  const firstTitle = first.findings[0]?.title ?? '';
  const secondTitle = second.findings[0]?.title ?? '';
  expect(secondTitle).not.toBe('');
  expect(secondTitle).not.toBe(firstTitle);

  await page.goto(`/?view=vr`);
  const access = page.getByRole('region', { name: 'Headset access', exact: true });
  await expect(access.getByText('Meta Quest 3')).toBeVisible();
  await accessible(page);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await access.getByRole('button', { name: 'Open on headset', exact: true }).click();
  await expect(access.getByRole('status').filter({ hasText: 'Debrief is open on your Meta Quest 3' })).toBeVisible();
  const link = (await cable()).opened.at(-1);
  if (!link) throw new Error('The headset was not asked to open anything.');
  expect(link).toMatch(/^http:\/\/localhost:\d+\/headset#usb=/);

  // The headset: its own browser, opened at the link, with nothing typed and no certificate.
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const headset = await context.newPage();
  const problems: string[] = [];
  headset.on('pageerror', error => problems.push(error.message));
  await emulateQuest(headset, 'metaQuest3');
  try {
    await headset.goto(link);
    await expect(headset.getByRole('list', { name: 'Saved reports' })).toBeVisible();
    expect(headset.url()).not.toContain('usb=');
    await accessible(headset);
    // Loopback must not make the headset the computer.
    expect((await headset.request.get(new URL('/api/v1/ai/connections', link).href)).status()).toBe(404);

    // Sent from the computer's report page, the headset switches by itself.
    const firstAnswer = headset.waitForResponse(response => response.url().endsWith('/api/v1/headset/shown'));
    await headset.reload();
    await firstAnswer;
    await page.goto(`/?view=logs&log=${first.session_id}`);
    await page.locator('details.more-options > summary').click();
    await page.getByRole('button', { name: 'Show this report on the headset', exact: true }).click();
    await expect(page.getByText('Sent. The headset switches in a few seconds.')).toBeVisible();
    await expect(headset).toHaveURL(new RegExp(`report=${first.id}`), { timeout: 30_000 });

    const enter = headset.getByRole('button', { name: 'Enter VR', exact: true });
    await expect(enter).toBeEnabled({ timeout: 30_000 });
    await enter.click();
    await expect.poll(() => isImmersive(headset)).toBe(true);

    // Without leaving VR, another report arrives.
    await page.goto(`/?view=logs&log=${second.session_id}`);
    await page.locator('details.more-options > summary').click();
    await page.getByRole('button', { name: 'Show this report on the headset', exact: true }).click();
    await expect(headset).toHaveURL(new RegExp(`report=${second.id}`), { timeout: 30_000 });
    await expect.poll(() => sceneText(headset), { timeout: 30_000 }).toContain(secondTitle);
    expect(await isImmersive(headset)).toBe(true);
    expect(problems).toEqual([]);
  } finally {
    await context.close();
  }

  // Turning access off removes the forwarded port and closes the listener.
  await page.goto('/?view=vr');
  await page.getByRole('button', { name: 'Turn off headset access', exact: true }).click();
  await expect.poll(async () => (await cable()).forwarded).toEqual([]);
  // The listener closes a moment after the port is released, so wait for it instead of asking once.
  await expect.poll(() => request.get(new URL('/api/health', link).href).then(() => 'open', () => 'closed')).toBe('closed');
});
