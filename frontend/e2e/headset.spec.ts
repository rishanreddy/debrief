import { workspaceAction } from './browser';
import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Page } from '@playwright/test';
import type { Entity, Scene } from 'aframe';
import type { Object3D } from 'three';
import { z } from 'zod';
import { analysisJobSchema, analysisReportSchema } from '../src/types/analysis';
import { modelAssetSchema } from '../src/services/modelAssets';
import { headsetStatusSchema, questCheckSchema } from '../src/types/headset';
import { importPageSchema, logImportSchema } from '../src/types/logs';
import { canvasPoint, expect, openMoreOptions, sceneText, settled, test } from './browser';
import { CROWDED_PARTS, installCrowdedModel, installModel, resetModels } from './models';
import { emulateQuest, isImmersive, pressInVR } from './quest';

const TWO_FINDINGS = '2026_07_06 19_13_18 Mon';
const origin = 'http://127.0.0.1:8765';

async function accessible(page: Page) {
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.target) }))).toEqual([]);
}

async function settle(request: APIRequestContext) {
  await expect.poll(async () => {
    const history = importPageSchema.parse(await (await request.get('/api/v1/sessions')).json());
    for (const source of history.items) {
      const jobs = z.array(z.object({ status: z.string() })).parse(await (await request.get(`/api/v1/sessions/${source.id}/jobs`)).json());
      if (jobs.some(job => job.status === 'queued' || job.status === 'processing')) return false;
    }
    return true;
  }).toBe(true);
}

/**
 * A Driver Station event file with two issues, a CAN error and a robot-code crash. An event file is
 * a header, then records of a LabVIEW time and text, so a small one can be written here.
 */
function twoIssueEvents(): Buffer {
  const lastEpoch = (Date.UTC(2026, 6, 6, 23, 13, 18) - Date.UTC(1904, 0, 1)) / 1000;
  const header = Buffer.alloc(20);
  header.writeInt32BE(4, 0); header.writeBigInt64BE(BigInt(lastEpoch), 4);
  const text = Buffer.from([
    'FMS Connected:   None - 0:0, Field Time: -100/0/0 0:0:0\n -- FRC Driver Station - Version 26.0',
    '<TagVersion>1 <time> 03.500 <count> 1 <flags> 1 <Code> -44087 <details> CAN: Message not found <location> frc.robot.Main.main(Main.java:23) <stack> edu.wpi.first.hal.PowerDistributionJNI.getTotalCurrent(Native Method)\n',
    '<TagVersion>1 <time> 05.000 <count> 1 <flags> 1 <Code> 1 <details> Unhandled exception: java.lang.NullPointerException <location> frc.robot.Robot.robotInit(Robot.java:30) <stack> frc.robot.Robot.robotInit(Robot.java:30)\n',
  ].join(' '));
  const record = Buffer.alloc(20);
  record.writeBigInt64BE(BigInt(lastEpoch), 0); record.writeInt32BE(text.length, 16);
  return Buffer.concat([header, record, text]);
}

/** The team's CAD is uploaded first, as in real use; the headset opens the CAD in use. */
async function savedReport(request: APIRequestContext, { log, model }: { log: 'sample' | 'two findings'; model: 'small' | 'crowded' }) {
  await resetModels();
  const glb = await readFile(model === 'small' ? await installModel({ format: 'glb', motorName: 'Intake controller' }) : await installCrowdedModel());
  await resetModels();
  const asset = await request.post('/api/v1/model-assets', { multipart: { files: { name: 'Robot export.glb', mimeType: 'model/gltf-binary', buffer: glb } } });
  expect(asset.status()).toBe(201);
  const uploaded = modelAssetSchema.parse(await asset.json());
  const imported = log === 'sample' ? await request.post('/api/v1/sessions/sample')
    : await request.post('/api/v1/sessions/import/driver-station', { multipart: {
      dsevents: { name: `${TWO_FINDINGS}.dsevents`, mimeType: 'application/octet-stream', buffer: twoIssueEvents() },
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
  // Pin this immutable report to the CAD used for its checks. An initial import-only report
  // deliberately has no chosen CAD and would instead open whatever CAD is in use later.
  const checked = await request.post(`/api/v1/sessions/${session.id}/analyses`, {
    headers: { 'Idempotency-Key': `headset-fixture-${uploaded.id}` }, data: { model_asset_id: uploaded.id, allow_external: false },
  });
  expect(checked.status()).toBe(202);
  const job = analysisJobSchema.parse(await checked.json());
  let reportId: string | null = null;
  await expect.poll(async () => {
    const current = analysisJobSchema.parse(await (await request.get(`/api/v1/jobs/${job.id}`)).json());
    reportId = current.report_id;
    return current.report_id !== null && (current.status === 'completed' || current.status === 'partial');
  }).toBe(true);
  if (!reportId) throw new Error('The CAD-specific report was not saved.');
  const result = analysisReportSchema.parse(await (await request.get(`/api/v1/reports/${reportId}`)).json());
  expect(result.model_asset_id).toBe(uploaded.id);
  return result;
}

/** Names of the CAD parts that are actually drawn right now. */
async function drawnParts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const names = new Set<string>();
    document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh')?.traverse(object => {
      if (!(object instanceof AFRAME.THREE.Mesh)) return;
      for (let node: Object3D | null = object; node; node = node.parent) if (!node.visible) return;
      let part: Object3D | null = object;
      while (part && typeof part.userData.cadName !== 'string') part = part.parent;
      if (part) names.add(String(part.userData.cadName));
    });
    return [...names];
  });
}

async function enterVR(page: Page) {
  const enter = page.getByRole('button', { name: 'Enter VR', exact: true });
  await expect(enter).toBeEnabled({ timeout: 30_000 });
  await enter.click();
  await expect.poll(() => isImmersive(page)).toBe(true);
}

test.beforeEach(async ({ request }) => {
  await resetModels();
  await settle(request);
  const history = importPageSchema.parse(await (await request.get('/api/v1/sessions')).json());
  for (const source of history.items) expect((await request.delete(`/api/v1/sessions/${source.id}`)).status()).toBe(204);
});

test('a report connects a headset with HTTPS and pairing rather than a computer-only link', async ({ page, request }) => {
  await request.post('/api/v1/headset/disable', { data: {} });
  const report = await savedReport(request, { log: 'two findings', model: 'small' });
  await page.goto(`/?view=logs&log=${report.session_id}`);
  await openMoreOptions(page);
  await expect(page.getByRole('heading', { name: 'View in a headset', exact: true })).toBeVisible();
  await expect(page.getByText(/Its 127.0.0.1 or localhost address only works on this computer/)).toBeVisible();
  const access = page.getByRole('region', { name: 'Headset access', exact: true });
  await access.getByRole('button', { name: 'Turn on headset access', exact: true }).click();
  try {
    const status = headsetStatusSchema.parse(await (await request.get('/api/v1/headset')).json());
    expect(status.enabled).toBe(true);
    const address = status.addresses[0];
    if (!address) throw new Error('No HTTPS headset address was supplied.');
    expect(new URL(address).protocol).toBe('https:');
    await expect(access.getByRole('link', { name: 'Open address', exact: true }).first()).toHaveAttribute('href', new URL('/headset', address).href);
    await expect(access.getByLabel(/^Pairing code /)).toBeVisible();
    await expect(page.getByText(/After pairing, choose/)).toContainText(report.filename);
    await expect(page.getByRole('link', { name: 'Preview on this computer', exact: true })).toHaveAttribute('href', `/headset?report=${report.id}`);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await accessible(page);
    }
  } finally {
    await request.post('/api/v1/headset/disable', { data: {} });
  }
});

test('the headset step stays locked until a log is checked on the robot model', async ({ page }) => {
  await page.goto('/?view=logs');
  const step = page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: /^Review in VR/ });
  await expect(step).toBeDisabled();
  await expect(step).toContainText('Check a log first');
  // Opening the address directly says what is missing instead of pairing a headset with nothing to show.
  await page.goto('/?view=vr');
  await expect(page.getByRole('heading', { name: 'Not ready for VR yet', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Turn on headset access', exact: true })).toHaveCount(0);
  await accessible(page);
});

test('the app opens on the log flow, and the headset workspace connects a headset beside it', async ({ page, request }) => {
  await savedReport(request, { log: 'sample', model: 'small' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Check your robot', exact: true })).toBeVisible();
  await workspaceAction(page, 'VR workspace');
  await expect(page.getByRole('heading', { name: 'Headset workspace', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Turn on headset access', exact: true })).toBeVisible();
  await expect(page.locator('a-scene')).toHaveCount(0);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await accessible(page);
      await page.screenshot({ path: test.info().outputPath(`home-${colorScheme}-${width}.png`), fullPage: true });
    }
  }
  await page.getByRole('link', { name: 'View on computer', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Check your robot', exact: true })).toBeVisible();
  await workspaceAction(page, 'VR workspace');
  await expect(page.getByRole('heading', { name: 'Headset workspace', exact: true })).toBeVisible();
  await expect(page.locator('#main-content')).toBeFocused();
  await page.getByRole('button', { name: 'Turn on headset access', exact: true }).click();
  await expect(page.locator('.pairing-code')).toBeVisible();
  expect((await request.post('/api/v1/headset/disable')).ok()).toBe(true);
});

test('reports with different original CAD and the practice robot share one immersive session', async ({ page, request }) => {
  test.setTimeout(90_000);
  await emulateQuest(page, 'metaQuest2');
  const first = await savedReport(request, { log: 'sample', model: 'small' });
  const second = await savedReport(request, { log: 'two findings', model: 'crowded' });
  await page.goto(`/headset?report=${first.id}`);
  await enterVR(page);
  const session = await page.evaluateHandle(() => ({ scene: document.querySelector<Scene>('a-scene'),
    xr: document.querySelector<Scene>('a-scene')?.renderer.xr.getSession() }));
  await pressInVR(page, 'Reports');
  await expect.poll(() => sceneText(page)).toContain('Report 2 of 2');
  await pressInVR(page, 'Next report');
  await expect.poll(() => sceneText(page)).toContain(second.filename);
  await pressInVR(page, 'Open report');
  await expect(page).toHaveURL(new RegExp(`report=${second.id}`));
  await expect.poll(async () => (await drawnParts(page)).length).toBe(CROWDED_PARTS);
  await expect.poll(() => sceneText(page)).toContain('Finding 1 of 2');
  await expect.poll(() => isImmersive(page)).toBe(true);
  await pressInVR(page, 'Reports');
  await pressInVR(page, 'Practice robot');
  await expect.poll(() => sceneText(page)).toContain('Motor disconnect');
  await pressInVR(page, 'Motor disconnect');
  await expect.poll(() => sceneText(page)).toContain('CRITICAL');
  await pressInVR(page, 'Reports');
  // Newest report is first when entering the library from practice.
  await pressInVR(page, 'Next report');
  await expect.poll(() => sceneText(page)).toContain(first.filename);
  await pressInVR(page, 'Open report');
  await expect.poll(() => sceneText(page)).toContain('A log message needs review');
  await expect.poll(async () => (await drawnParts(page)).length).toBe(2);
  expect(await page.evaluate(previous => {
    const scene = document.querySelector<Scene>('a-scene');
    return scene === previous.scene && scene?.renderer.xr.getSession() === previous.xr;
  }, session)).toBe(true);
  await pressInVR(page, 'Exit VR');
  await expect.poll(() => isImmersive(page)).toBe(false);
});

test('long observations, checks, and evidence can be read to the end without leaving VR', async ({ page, request }) => {
  await emulateQuest(page, 'metaQuest2');
  const original = await savedReport(request, { log: 'sample', model: 'small' });
  const first = original.findings[0];
  if (!first) throw new Error('This fixture requires a finding.');
  const repeated = 'Recorded message with enough detail to require more than one page. '.repeat(35);
  const report = { ...original, findings: [{ ...first, observation: `${repeated}Final observation sentence.`,
    recommended_checks: Array.from({ length: 24 }, (_, index) => `Check ${index + 1}: compare the reading with the logging code.`),
    evidence: first.evidence.map(item => ({ ...item, value: `${repeated}Final recorded sample.` })) }] };
  await page.route(`**/api/v1/reports/${original.id}`, route => route.fulfill({ json: report }));
  await page.goto(`/headset?report=${original.id}`);
  await enterVR(page);
  async function readTo(end: string) {
    let text = (await sceneText(page)).replace(/\s+/g, ' ');
    let turns = 0;
    while (!text.includes(end) && turns < 30) { await pressInVR(page, 'More'); text = (await sceneText(page)).replace(/\s+/g, ' '); turns++; }
    expect(turns).toBeGreaterThan(0);
    expect(text).toContain(end);
    expect(text).not.toContain('full text is on your computer');
  }
  await readTo('Final observation sentence.');
  await pressInVR(page, 'Checks');
  await readTo('Check 24:');
  await pressInVR(page, 'Evidence');
  await readTo('Final recorded sample.');
  expect(await isImmersive(page)).toBe(true);
});

test('a failed report switch hides the previous CAD and can recover inside the same VR session', async ({ page, request }) => {
  test.setTimeout(90_000);
  await emulateQuest(page, 'metaQuest2');
  const first = await savedReport(request, { log: 'sample', model: 'small' });
  const second = await savedReport(request, { log: 'two findings', model: 'crowded' });
  if (!second.model_asset_id) throw new Error('This report must pin its CAD.');
  const failedPath = `**/api/v1/model-assets/${second.model_asset_id}`;
  await page.route(failedPath, route => route.fulfill({ status: 503, json: { detail: 'The saved robot could not be reached. Retry the report.' } }));
  await page.goto(`/headset?report=${first.id}`);
  await enterVR(page);
  await expect.poll(async () => (await drawnParts(page)).length).toBe(2);
  await pressInVR(page, 'Reports');
  await pressInVR(page, 'Next report');
  await expect.poll(() => sceneText(page)).toContain(second.filename);
  await pressInVR(page, 'Open report');
  await expect.poll(() => sceneText(page)).toContain('Report could not be opened');
  await expect.poll(async () => (await drawnParts(page)).length).toBe(0);
  expect(await isImmersive(page)).toBe(true);
  await page.unroute(failedPath);
  await pressInVR(page, 'Retry robot');
  await expect.poll(async () => (await drawnParts(page)).length).toBe(CROWDED_PARTS);
  expect(await isImmersive(page)).toBe(true);
});

test('a Quest 2 opens a saved report from the headset page, enters VR, and calls no outside server', async ({ page, request }) => {
  const outside: string[] = [];
  page.on('request', item => { if (!item.url().startsWith(origin) && !/^(data|blob):/.test(item.url())) outside.push(item.url()); });
  await emulateQuest(page, 'metaQuest2');
  await savedReport(request, { log: 'sample', model: 'small' });
  await page.goto('/headset');
  await expect(page.getByRole('heading', { name: 'Debrief on your headset', level: 1 })).toBeVisible();
  await accessible(page);
  await page.getByRole('list', { name: 'Saved reports' }).getByRole('button').first().click();
  await expect(page.getByRole('list', { name: 'Findings' })).toContainText('A log message needs review');
  await enterVR(page);
  await expect.poll(() => sceneText(page)).toContain('A log message needs review');
  await page.waitForTimeout(800);
  // Quest 2 offers 72 to 120 Hz. Asking for 72 leaves the most time for each frame.
  const rate = await page.evaluate(() => document.querySelector<Scene>('a-scene')?.renderer.xr.getSession()?.frameRate ?? null);
  expect(rate === null || rate === 72).toBe(true);
  await page.evaluate(() => document.querySelector<Scene>('a-scene')?.exitVR());
  await expect.poll(() => isImmersive(page)).toBe(false);
  expect(outside, 'Controller models and everything else come from this computer').toEqual([]);
});

test('the VR panel pages through every finding, including ones with no part on the robot', async ({ page, request }) => {
  await emulateQuest(page, 'metaQuest2');
  const report = await savedReport(request, { log: 'two findings', model: 'small' });
  const [first, second] = report.findings.map(finding => finding.title);
  expect(report.findings).toHaveLength(2);
  await page.goto(`/headset?report=${report.id}`);
  await enterVR(page);
  await expect.poll(() => sceneText(page)).toContain('Finding 1 of 2');
  expect(await sceneText(page)).toContain(first);
  await pressInVR(page, 'Next');
  await expect.poll(() => sceneText(page)).toContain('Finding 2 of 2');
  expect(await sceneText(page)).toContain(second);
  expect(await sceneText(page)).not.toContain(first);
  await pressInVR(page, 'Next');
  await expect.poll(() => sceneText(page)).toContain('Finding 1 of 2');
  await pressInVR(page, 'Previous');
  await expect.poll(() => sceneText(page)).toContain('Finding 2 of 2');
  await pressInVR(page, 'View');
  await expect.poll(() => sceneText(page)).toContain('Robot view: whole robot');
  await pressInVR(page, 'Nearby parts');
  await expect.poll(() => sceneText(page)).toContain('Point at a part');
});

test('a robot too heavy for a Quest 2 starts on the issue and its neighbours, and the whole robot is one press away', async ({ page, request }) => {
  await emulateQuest(page, 'metaQuest2');
  const report = await savedReport(request, { log: 'sample', model: 'crowded' });
  await page.goto(`/headset?report=${report.id}`);
  await expect(page.getByRole('button', { name: 'Enter VR', exact: true })).toBeEnabled({ timeout: 30_000 });
  // The person points at a part on the desktop view first, as they would before putting the headset on.
  await expect.poll(async () => (await drawnParts(page)).length).toBe(CROWDED_PARTS);
  const point = await canvasPoint(page, 'Part 50');
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('.selected-part-name')).toContainText('Part 50');
  await enterVR(page);
  await pressInVR(page, 'View');
  await expect.poll(() => sceneText(page)).toMatch(/Robot view: nearby parts \(\d+ of 156\)/);
  const drawCalls = async () => { await page.waitForTimeout(1500); return page.evaluate(() => document.querySelector<Scene>('a-scene')?.renderer.info.render.calls ?? 0); };
  const nearCalls = await drawCalls();
  const near = await drawnParts(page);
  expect(near).toContain('Part 50');
  expect(near.length).toBeGreaterThan(4);
  expect(near.length).toBeLessThan(CROWDED_PARTS / 2);
  expect(near).not.toContain('Part 0');
  expect(await sceneText(page)).toContain('Nothing is removed');
  await pressInVR(page, 'Whole robot');
  await expect.poll(async () => (await drawnParts(page)).length).toBe(CROWDED_PARTS);
  // The point of the nearby view: far fewer draw calls for the same robot, nothing removed.
  expect((await drawCalls()) - nearCalls).toBeGreaterThan(100);
  await pressInVR(page, 'Nearby parts');
  await expect.poll(async () => (await drawnParts(page)).length).toBe(near.length);
  await page.evaluate(() => document.querySelector<Scene>('a-scene')?.exitVR());
  await expect.poll(async () => (await drawnParts(page)).length).toBe(CROWDED_PARTS);
});

test('the practice robot runs a demonstration problem in VR on a Quest 2, labeled as demo data', async ({ page, request }) => {
  await emulateQuest(page, 'metaQuest2');
  expect((await request.post('/api/demo/reset')).ok()).toBe(true);
  await installModel({ primitives: 4 });
  await page.goto('/headset');
  await page.getByRole('button', { name: 'Try the practice robot', exact: true }).click();
  await expect(page.getByText('Demo data only.', { exact: false }).first()).toBeVisible();
  await accessible(page);
  await enterVR(page);
  await expect.poll(() => sceneText(page)).toContain('Demo diagnostics');
  await pressInVR(page, 'Motor disconnect');
  await expect.poll(() => sceneText(page)).toContain('CRITICAL');
  expect(await sceneText(page)).toContain('Demo data only');
  await pressInVR(page, 'Clear faults');
  await expect.poll(() => sceneText(page)).toContain('Robot healthy');
  await page.evaluate(() => document.querySelector<Scene>('a-scene')?.exitVR());
  await expect.poll(() => isImmersive(page)).toBe(false);
});

test('a long enough visit saves a headset check that the computer can show', async ({ page, request }) => {
  test.setTimeout(90_000);
  await emulateQuest(page, 'metaQuest2');
  const report = await savedReport(request, { log: 'sample', model: 'small' });
  await page.goto(`/headset?report=${report.id}`);
  await enterVR(page);
  await pressInVR(page, 'View');
  await expect.poll(() => sceneText(page), { timeout: 15_000 }).toContain('Headset check: ');
  await page.waitForTimeout(19_000);
  await page.evaluate(() => document.querySelector<Scene>('a-scene')?.exitVR());
  await expect.poll(() => sceneText(page)).toContain('Headset check saved on your computer.');
  await expect.poll(async () => z.array(questCheckSchema).parse(await (await request.get('/api/v1/headset/checks')).json()).length).toBe(1);
  const [check] = z.array(questCheckSchema).parse(await (await request.get('/api/v1/headset/checks')).json());
  expect(check).toMatchObject({ report_id: report.id, view: 'whole', quality: 'balanced', device: 'This computer' });
  expect(check?.seconds).toBeGreaterThanOrEqual(15);
  expect(check?.median_fps).toBeGreaterThan(0);
  expect(check?.draw_calls).toBeGreaterThan(0);
  expect(check?.model_triangles).toBeGreaterThan(0);
  expect(check?.p95_frame_ms).toBeGreaterThan(0);
});

test('a headset on the network pairs over HTTPS with a code from the computer, then can only read', async ({ page, request, browser }) => {
  test.setTimeout(90_000);
  const report = await savedReport(request, { log: 'sample', model: 'small' });
  await page.goto('/');
  await workspaceAction(page, 'Use a headset');
  const dialog = page.getByRole('main');
  await expect(dialog.getByText('Headset access is off.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Turn on headset access' }).click();
  const headsetUrl = (await dialog.locator('.headset-steps code').first().innerText()).trim();
  const address = new URL(headsetUrl).origin;
  const code = (await dialog.locator('.pairing-code').innerText()).trim();
  expect(headsetUrl).toMatch(/^https:\/\/127\.0\.0\.1:\d+\/headset$/);
  expect(code).toMatch(/^\d{3} \d{3}$/);
  await expect(dialog).toContainText('only works on this computer');
  await expect(dialog.getByRole('link', { name: 'Open address', exact: true })).toHaveAttribute('href', headsetUrl);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await dialog.getByRole('button', { name: 'Copy address', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('Headset address copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(headsetUrl);
  await accessible(page);

  // Reproduce the regular browser's refusal before any certificate exception is granted.
  const untrusted = await browser.newContext({ ignoreHTTPSErrors: false });
  try {
    const tab = await untrusted.newPage();
    await expect(tab.goto(headsetUrl)).rejects.toThrow('ERR_CERT_AUTHORITY_INVALID');
  } finally { await untrusted.close(); }

  // The headset: a separate browser that accepts the self-signed certificate, as a person does once.
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1100, height: 900 } });
  const headset = await context.newPage();
  const problems: string[] = [];
  headset.on('pageerror', error => problems.push(error.message));
  await emulateQuest(headset, 'metaQuest2');
  try {
    await headset.goto(headsetUrl);
    await expect(headset).toHaveURL(headsetUrl);
    await expect(headset.getByRole('form', { name: 'Pair this headset' })).toBeVisible();
    await accessible(headset);
    const refused = await headset.request.get(`${address}/api/v1/reports/${report.id}`);
    expect(refused.status()).toBe(401);

    await headset.getByLabel('Code from your computer').fill('000 000');
    await headset.getByRole('button', { name: 'Pair this headset' }).click();
    await expect(headset.getByRole('alert')).toContainText('tries left');
    await headset.getByLabel('Code from your computer').fill(code);
    await headset.getByRole('button', { name: 'Pair this headset' }).click();
    await expect(headset.getByRole('list', { name: 'Saved reports' })).toBeVisible();

    // Paired, the headset can read this report and its CAD, and nothing else.
    for (const path of ['/api/v1/sessions', '/api/v1/ai/connections', '/api/v1/setup', '/api/v1/headset']) {
      expect((await headset.request.get(`${address}${path}`)).status(), path).toBe(404);
    }
    expect((await headset.request.get(`${address}/api/v1/reports/${report.id}`)).status()).toBe(200);
    await headset.getByRole('list', { name: 'Saved reports' }).getByRole('button').first().click();
    await enterVR(headset);
    await expect.poll(() => sceneText(headset)).toContain('A log message needs review');
    await headset.evaluate(() => document.querySelector<Scene>('a-scene')?.exitVR());
    await expect.poll(() => isImmersive(headset)).toBe(false);

    // The computer sees the paired headset, and removing it ends its access.
    await dialog.getByText('Paired headsets', { exact: true }).click();
    await expect(dialog.getByRole('region', { name: 'Paired headsets' })).toContainText('Browser', { timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Remove Browser' }).click();
    await expect.poll(async () => (await headset.request.get(`${address}/api/v1/headset/reports`)).status()).toBe(401);
    await dialog.getByRole('button', { name: 'Turn off headset access' }).click();
    await expect(dialog.getByText('Headset access is off.')).toBeVisible();
    await expect.poll(async () => headsetStatusSchema.parse(await (await request.get('/api/v1/headset')).json()).enabled).toBe(false);
    expect(problems).toEqual([]);
  } finally {
    await context.close();
    await request.post('/api/v1/headset/disable');
  }
});
