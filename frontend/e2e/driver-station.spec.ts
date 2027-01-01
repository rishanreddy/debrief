import { chatCompletion } from './modelServer';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { z } from 'zod';
import { CAD_LOAD, expect, openMoreAboutIssue, openMoreOptions, test, toRobot } from './browser';
import { resetModels, installModel } from './models';
import { analysisJobSchema, analysisReportSchema, connectionSchema } from '../src/types/analysis';
import { importPageSchema, logImportSchema } from '../src/types/logs';

const fixture = (stem: string, role: string) => resolve(import.meta.dirname, `../../backend/tests/fixtures/ds/${stem}.${role}`);
const CAN = '2025_08_07 18_25_32 Thu';
const BROWNOUT = '2026_02_28 16_31_26 Sat';
const MATCH = '2026_03_21 11_16_10 Sat';
const requestSchema = z.object({ messages: z.array(z.object({ role: z.string(), content: z.string() })) });
const inputSchema = z.object({ data: z.object({
  basic_findings: z.array(z.object({ id: z.string(), evidence_ordinals: z.array(z.number()) })),
  candidate_parts: z.array(z.object({ id: z.string(), name: z.string() })),
  records: z.array(z.object({ ordinal: z.number(), signal_id: z.number(), signal_name: z.string(), value: z.string(), report_details: z.object({ code: z.number().optional(), stack: z.array(z.string()).optional() }).optional() })),
  log_context: z.object({ format: z.literal('driver_station'), files: z.array(z.string()) }),
}) });

test.beforeEach(async ({ request }) => {
  await resetModels();
  const accounts = z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json());
  for (const account of accounts) if (account.state === 'connected') await request.post(`/api/v1/ai/connections/${account.id}/disconnect`, { data: {} });
  const logs = importPageSchema.parse(await (await request.get('/api/v1/sessions?limit=100')).json());
  for (const log of logs.items) {
    await expect.poll(async () => {
      const source = logImportSchema.parse(await (await request.get(`/api/v1/sessions/${log.id}`)).json());
      if (source.status === 'queued' || source.status === 'processing') return false;
      const jobs = z.array(analysisJobSchema).parse(await (await request.get(`/api/v1/sessions/${log.id}/jobs`)).json());
      return jobs.every(job => job.status !== 'queued' && job.status !== 'processing');
    }).toBe(true);
    expect((await request.delete(`/api/v1/sessions/${log.id}`)).status()).toBe(204);
  }
});

test('a real Driver Station drop opens one report with grouped findings and exact event evidence, and keeps only the events file', async ({ page, request }, testInfo) => {
  await page.goto('/?view=logs');
  await page.getByLabel('Choose robot log or CAD files').setInputFiles([fixture(CAN, 'dsevents'), fixture(CAN, 'dslog')]);
  const findings = page.getByRole('region', { name: 'Findings', exact: true });
  await expect(findings).toContainText(/0 of \d+ placed on the robot/);
  await expect(findings.getByRole('button', { name: /CAN communication reports need attention/ })).toContainText('No CAD location');
  await expect(page.getByText('Augmented on 3D robot')).toHaveCount(0);
  await toRobot(page);
  await expect(page.getByRole('heading', { name: CAN, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'CAN communication reports need attention', exact: true })).toBeVisible();
  await expect(page.getByText('10 recorded messages', { exact: false })).toBeVisible();
  await expect(page.getByText('Practice data', { exact: true })).toHaveCount(0);
  const history = importPageSchema.parse(await (await request.get('/api/v1/sessions')).json());
  expect(history.items).toHaveLength(1);
  const source = history.items[0]; if (!source) throw new Error('No imported pair');
  expect(source.format).toBe('driver_station'); expect(source.files.map(file => file.role)).toEqual(['dsevents']);
  await openMoreAboutIssue(page);
  await page.getByRole('button', { name: 'View source', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Original log record', exact: true });
  await expect(dialog).toContainText(`${CAN}.dsevents`);
  await expect(dialog.getByRole('link', { name: 'Download original log', exact: true })).toHaveAttribute('href', /file=dsevents$/);
  await dialog.getByText('Source reference', { exact: true }).click();
  await expect(dialog).toContainText('PowerDistributionJNI');
  await page.keyboard.press('Escape');
  await openMoreOptions(page);
  const original = await (await request.get(`/api/v1/sessions/${source.id}/source?file=dsevents`)).body();
  expect(original).toEqual(await readFile(fixture(CAN, 'dsevents')));
  expect((await request.get(`/api/v1/sessions/${source.id}/source?file=dslog`)).status()).toBe(404);
  await expect(page.getByRole('link', { name: 'Download original', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /\.dslog/ })).toHaveCount(0);
  const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(scan.violations).toEqual([]);
  const output = test.info().outputPath();
  await page.screenshot({ path: resolve(output, 'real-pair-desktop.png'), fullPage: true });
  await page.reload(); await expect(page.getByRole('heading', { name: 'CAN communication reports need attention', exact: true })).toBeVisible();
  expect(testInfo.retry).toBe(0);
});

test('a telemetry file alone is explained, an event file alone works, and the flow reflows on a phone', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/?view=logs');
  await page.getByLabel('Choose robot log or CAD files').setInputFiles(fixture(BROWNOUT, 'dslog'));
  await expect(page.getByRole('alert')).toContainText('.dsevents file only');
  await page.getByLabel('Choose robot log or CAD files').setInputFiles(fixture(MATCH, 'dsevents'));
  await toRobot(page);
  await expect(page.getByRole('heading', { name: 'Qualification match 2', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Saved robot log', exact: true })).toContainText(MATCH);
  await expect(page.getByText('Events only. Battery voltage readings are not in this file. Brownouts are counted from Driver Station messages.', { exact: true })).toBeVisible();
  await expect(page.getByText('Your log is saved', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(scan.violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('events-only-phone.png'), fullPage: true });
});

test('real Driver Station messages reach the AI adapter and a cited CAD suggestion highlights automatically', async ({ page, request }) => {
  test.setTimeout(90_000);
  const state = { calls: 0, errors: [] as string[] };
  const server = createServer(async (incoming, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (incoming.url === '/api/tags') { response.end(JSON.stringify({ models: [{ name: 'ds-acceptance' }] })); return; }
    try {
      const buffers: Buffer[] = []; for await (const chunk of incoming) buffers.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const body = requestSchema.parse(JSON.parse(Buffer.concat(buffers).toString('utf8')));
      const message = body.messages.find(item => item.role === 'user'); if (!message) throw new Error('No user data');
      const { data } = inputSchema.parse(JSON.parse(message.content));
      const evidence = data.records.find(item => item.report_details?.code === -44087);
      const part = data.candidate_parts.find(item => item.name === 'Power distribution hub');
      if (!part || data.log_context.files.length !== 1) throw new Error('Original DS context or CAD did not reach AI');
      if (!evidence) { response.end(chatCompletion('{"findings":[]}')); return; }
      if (!evidence.report_details?.stack?.length) throw new Error('The recorded stack trace did not reach AI');
      const target = data.basic_findings.find(item => item.evidence_ordinals.includes(evidence.ordinal));
      // A long log is reviewed in sections. A section can repeat the message without holding the issue.
      if (!target) { response.end(chatCompletion('{"findings":[]}')); return; }
      state.calls++;
      response.end(chatCompletion(JSON.stringify({ findings: [], locations: [{
        finding_id: target.id, evidence_ordinals: [evidence.ordinal],
        part_ids: [part.id], mapping_signal_id: evidence.signal_id, mapping_reason: 'The recorded stack calls power distribution; the assembly has this named hub.', mapping_confidence: 'uncertain',
      }] })));
    } catch (error) { state.errors.push(error instanceof Error ? error.message : 'Invalid provider input'); response.statusCode = 500; response.end('{}'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No local provider');
  try {
    await installModel({ motorName: 'Power distribution hub' });
    const response = await request.post('/api/v1/ai/connections', { data: { name: 'DS test model', provider: 'ollama', endpoint: `http://127.0.0.1:${address.port}` } });
    expect(response.status()).toBe(201);
    const connection = connectionSchema.parse(await response.json());
    expect((await request.put('/api/v1/ai/default', { data: { connection_id: connection.id, model_id: 'ds-acceptance', allow_review: true } })).ok()).toBe(true);
    await page.goto('/?view=logs');
    await page.getByLabel('Choose robot log or CAD files').setInputFiles(fixture(CAN, 'dsevents'));
    await toRobot(page);
    await expect(page.getByRole('heading', { name: 'CAN communication reports need attention', exact: true })).toBeVisible({ timeout: 45_000 });
    // The first check places it by itself. What matters here is the place AI gave, with its reason.
    await expect(page.getByRole('heading', { name: 'AI review finished', exact: true })).toBeVisible(CAD_LOAD);
    await expect(page.locator('.selection-chip')).toContainText('Power distribution hub', CAD_LOAD);
    await expect(page.locator('.part-selection-bar')).toContainText('Suggested location');
    await expect(page.getByRole('radio', { name: 'Part only', exact: true })).toBeVisible();
    const output = test.info().outputPath();
    await page.screenshot({ path: resolve(output, 'ai-location-desktop.png'), fullPage: true });
    await page.getByRole('radio', { name: 'Part only', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Part only', exact: true })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('radio', { name: 'Whole robot', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: resolve(output, 'ai-location-phone.png'), fullPage: true });
    const sessions = importPageSchema.parse(await (await request.get('/api/v1/sessions')).json());
    const source = sessions.items[0]; if (!source) throw new Error('No session');
    const reports = z.array(analysisReportSchema).parse(await (await request.get(`/api/v1/sessions/${source.id}/reports`)).json());
    expect(reports.some(report => report.provenance.model_id === 'ds-acceptance' && report.findings.some(finding => finding.origin === 'rule'
      && finding.suggested_parts.some(part => part.explanation.includes('The recorded stack calls power distribution'))))).toBe(true);
    expect(state.calls).toBeGreaterThan(0); expect(state.calls).toBeLessThanOrEqual(4); expect(state.errors).toEqual([]);
    const before = state.calls; await page.reload(); await expect(page.locator('.selection-chip')).toContainText('Power distribution hub', CAD_LOAD); expect(state.calls).toBe(before);
    await request.post(`/api/v1/ai/connections/${connection.id}/disconnect`, { data: {} });
  } finally {
    // A failed check must not leave this model connected for the journeys that run after it.
    const accounts = z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json());
    for (const account of accounts) if (account.state === 'connected') await request.post(`/api/v1/ai/connections/${account.id}/disconnect`, { data: {} });
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
