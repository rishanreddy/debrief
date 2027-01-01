import { CAD_LOAD, openSettings, otherWays } from './browser';
import { chatCompletion } from './modelServer';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { z } from 'zod';
import { expect, test, toRobot, method } from './browser';
import { installModel, resetModels } from './models';
import { connectionSchema } from '../src/types/analysis';

test.use({ configured: false });
test.beforeEach(async ({ request }) => {
  await resetModels();
  await request.delete('/api/v1/model-assets/current');
  // A log saved by an earlier journey would bring its earlier reviews back, AI ones included.
  const saved = z.object({ items: z.array(z.object({ id: z.string() })) }).parse(await (await request.get('/api/v1/sessions')).json());
  for (const log of saved.items) await request.delete(`/api/v1/sessions/${log.id}`);
  const accounts = z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json());
  for (const account of accounts) if (account.state === 'connected') await request.post(`/api/v1/ai/connections/${account.id}/disconnect`, { data: {} });
});

test('first launch guides AI and original CAD setup, resumes after reload, and stays complete', async ({ page, request }) => {
  const calls = { reviews: 0, errors: [] as string[] };
  const server = createServer(async (incoming, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (incoming.url === '/api/tags') response.end(JSON.stringify({ models: [{ name: 'setup-model' }] }));
    else {
      try {
        const buffers: Buffer[] = []; for await (const chunk of incoming) buffers.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const requestBody = z.object({ messages: z.array(z.object({ role: z.string(), content: z.string() })) }).parse(JSON.parse(Buffer.concat(buffers).toString('utf8')));
        const message = requestBody.messages.find(item => item.role === 'user'); if (!message) throw new Error('No AI data');
        // Adding the CAD starts a check of the robot model. It is answered with nothing to add.
        if ('questions' in (JSON.parse(message.content) as { data: object }).data) { response.end(chatCompletion('{"answers":[]}')); return; }
        const { data } = z.object({ data: z.object({
          basic_findings: z.array(z.object({ id: z.string(), evidence_ordinals: z.array(z.number()) })),
          records: z.array(z.object({ ordinal: z.number(), signal_id: z.number() })),
          candidate_parts: z.array(z.object({ id: z.string(), name: z.string() })),
        }) }).parse(JSON.parse(message.content));
        calls.reviews++;
        const target = data.basic_findings[0];
        const evidence = data.records.find(item => target?.evidence_ordinals.includes(item.ordinal));
        const part = data.candidate_parts.find(item => item.name === 'Power distribution hub');
        const locations = target && evidence && part ? [{ finding_id: target.id, evidence_ordinals: [evidence.ordinal], mapping_signal_id: evidence.signal_id,
          part_ids: [part.id], mapping_reason: 'The recorded CAN stack names power distribution.', mapping_confidence: 'uncertain' }] : [];
        response.end(chatCompletion(JSON.stringify({ findings: [], locations })));
      } catch (error) { calls.errors.push(error instanceof Error ? error.message : 'Invalid provider data'); response.statusCode = 500; response.end('{}'); }
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No test provider');
  const endpoint = `http://127.0.0.1:${address.port}`;
  const output = test.info().outputPath();
  try {
    await page.goto('/?view=logs');
    await expect(page.getByRole('heading', { name: 'Set up Debrief', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue to robot', exact: true })).toHaveCount(0);
    // First launch shows one screen with no menu around it, and leads with the one suggested way to connect.
    await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Setup progress', exact: true })).toBeVisible();
    const choices = page.getByRole('region', { name: 'Choose how to connect', exact: true });
    await expect(choices.getByRole('button')).toHaveCount(1);
    await otherWays(choices);
    await expect(choices.getByRole('button')).toHaveCount(5);
    await method(choices, 'OpenCode').click();
    // Nothing is installed on this computer yet.
    await expect(page.getByRole('region', { name: 'Set up OpenCode', exact: true })).toContainText('Install OpenCode');
    await page.getByRole('button', { name: 'All options', exact: true }).click();
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
    await page.screenshot({ path: resolve(output, 'connect-desktop.png'), fullPage: true });
    async function connect() {
      // The fake model listens on a port of its own, and the screen offers only Ollama's usual address.
      const made = await request.post('/api/v1/ai/connect', { data: { name: 'Local Ollama', provider: 'ollama', endpoint, allow_review: false } });
      expect(made.ok()).toBe(true);
      await page.reload();
    }
    await connect();
    await page.getByRole('button', { name: 'Continue to robot', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Add your robot’s original CAD', exact: true })).toBeFocused();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Add your robot’s original CAD', exact: true })).toBeVisible();
    await page.getByLabel('Choose robot log or CAD files').setInputFiles({ name: 'wrong.dslog', mimeType: 'application/octet-stream', buffer: Buffer.from('a log is not CAD') });
    await expect(page.getByRole('alert')).toContainText('Open your logs after setup');
    await expect(page).not.toHaveURL(/log=/);
    await page.getByLabel('Choose robot log or CAD files').setInputFiles({ name: 'bad.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('bad CAD') });
    await expect(page.getByRole('alert')).toContainText('Your CAD could not be saved');
    await expect(page.getByRole('button', { name: 'Start reviewing logs', exact: true })).toBeDisabled();
    const original = await installModel({ format: 'glb', motorName: 'Power distribution hub' });
    await page.getByLabel('Choose robot log or CAD files').setInputFiles(original);
    await expect(page.getByText('No component tagging is required.', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start reviewing logs', exact: true })).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
    await page.screenshot({ path: resolve(output, 'robot-phone.png'), fullPage: true });
    // An installation saved on the former confirmation step resumes at the robot.
    await request.put('/api/v1/setup', { data: { action: 'ready' } });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Add your robot’s original CAD', exact: true })).toBeVisible();
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
    expect(calls.reviews).toBe(0);
    await page.getByRole('button', { name: 'Start reviewing logs', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Drop your robot log here', exact: true })).toBeVisible();
    await expect(page.getByRole('main')).toBeFocused();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Set up Debrief', exact: true })).toHaveCount(0);
    const state = await (await request.get('/api/v1/setup')).json();
    expect(state.mode).toBe('automatic');
    await page.getByLabel('Choose robot log or CAD files').setInputFiles(resolve(import.meta.dirname, '../../backend/tests/fixtures/ds/2025_08_07 18_25_32 Thu.dsevents'));
    await toRobot(page);
    await expect(page.locator('.selection-chip')).toContainText('Power distribution hub', CAD_LOAD);
    // The first check places it before AI answers, so wait for the AI report itself.
    await expect(page.getByRole('heading', { name: 'AI review finished', exact: true })).toBeVisible(CAD_LOAD);
    expect(calls.reviews).toBeGreaterThan(0); expect(calls.errors).toEqual([]);
    const before = calls.reviews; await page.reload();
    await expect(page.locator('.selection-chip')).toContainText('Power distribution hub', CAD_LOAD); expect(calls.reviews).toBe(before);
    // Changing the robot later happens in Settings.
    await openSettings(page, 'Robot');
    await expect(page.getByRole('region', { name: 'Your robot', exact: true })).toContainText('Robot export.glb');
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test('a team can add its robot during setup and check a real log without an AI account', async ({ page, request }) => {
  await page.goto('/?view=logs');
  await page.getByRole('button', { name: 'Continue without AI', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Add your robot’s original CAD', exact: true })).toBeVisible();
  const original = await installModel({ format: 'glb', motorName: 'Power distribution hub' });
  await page.getByLabel('Choose robot log or CAD files').setInputFiles(original);
  await page.getByRole('button', { name: 'Start reviewing logs', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Drop your robot log here', exact: true })).toBeVisible();
  expect(await (await request.get('/api/v1/setup')).json()).toMatchObject({ state: 'complete', mode: 'basic' });
  await page.getByLabel('Choose robot log or CAD files').setInputFiles(resolve(import.meta.dirname, '../../backend/tests/fixtures/ds/2025_08_07 18_25_32 Thu.dsevents'));
  await expect(page.getByRole('heading', { name: 'Basic checks finished', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^\d+ possible issue/ })).toBeVisible();
});

test('setup can be deferred without an account, and a first-run settings failure can be retried', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.route('**/api/v1/setup', route => route.fulfill({ status: 503, json: { detail: 'Temporarily unavailable' } }));
  await page.goto('/?view=logs');
  await expect(page.getByRole('alert')).toContainText('Setup could not be loaded');
  await page.unroute('**/api/v1/setup');
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Set up Debrief', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Set up later', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Try a sample log', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Drop your robot log here', exact: true })).toBeVisible();
});
