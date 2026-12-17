import { chatCompletion } from './modelServer';
import { createServer } from 'node:http';
import { cp, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { APIRequestContext } from '@playwright/test';
import { z } from 'zod';
import { aiDefaultSchema, analysisJobSchema, analysisReportSchema, connectionSchema } from '../src/types/analysis';
import { importPageSchema, logImportSchema } from '../src/types/logs';
import { CAD_LOAD, expect, method, openMoreAboutIssue, openMoreOptions, test, toRobot } from './browser';
import { installModel, resetModels } from './models';
import { modelAssetSchema } from '../src/services/modelAssets';

const requestSchema = z.object({ messages: z.array(z.object({ role: z.string(), content: z.string() })) });
const inputSchema = z.object({ data: z.object({
  candidate_parts: z.array(z.object({ id: z.string(), name: z.string(), node_id: z.number().nullable() })),
  records: z.array(z.object({ ordinal: z.number(), signal_id: z.number(), signal_name: z.string(), value: z.string() })),
  robot_description: z.string(),
}) });

interface Tree { name: string; data?: string; children?: Tree[] }
async function tree(path: string, name = basename(path)): Promise<Tree> {
  if ((await stat(path)).isFile()) return { name, data: (await readFile(path)).toString('base64') };
  return { name, children: await Promise.all((await readdir(path)).map(child => tree(join(path, child), child))) };
}

async function settle(request: APIRequestContext) {
  const history = importPageSchema.parse(await (await request.get('/api/v1/sessions')).json());
  for (const source of history.items) {
    await expect.poll(async () => {
      const current = logImportSchema.parse(await (await request.get(`/api/v1/sessions/${source.id}`)).json());
      if (current.status === 'queued' || current.status === 'processing') return false;
      const jobs = z.array(analysisJobSchema).parse(await (await request.get(`/api/v1/sessions/${source.id}/jobs`)).json());
      return jobs.every(job => job.status !== 'queued' && job.status !== 'processing');
    }).toBe(true);
    await request.delete(`/api/v1/sessions/${source.id}`);
  }
}

async function disconnectAll(request: APIRequestContext) {
  const accounts = z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json());
  for (const account of accounts) if (account.state === 'connected') await request.post(`/api/v1/ai/connections/${account.id}/disconnect`, { data: {} });
}

test.afterEach(async ({ request }) => { await disconnectAll(request); });

/** An owned loopback provider exercises the real adapter and durable worker without credentials or billing. */
async function startProvider() {
  const state = { calls: 0, description: '', unavailable: false, errors: [] as string[] };
  const server = createServer(async (incoming, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (incoming.url === '/api/tags') { response.end(JSON.stringify({ models: [{ name: 'acceptance-embed' }, { name: 'acceptance-model' }] })); return; }
    if (state.unavailable) { response.statusCode = 503; response.end(JSON.stringify({ error: 'Model temporarily unavailable.' })); return; }
    try {
      if (incoming.url !== '/v1/chat/completions') throw new Error('Unexpected provider route.');
      const buffers: Buffer[] = [];
      for await (const chunk of incoming) buffers.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const body = requestSchema.parse(JSON.parse(Buffer.concat(buffers).toString('utf8')));
      const message = body.messages.find(item => item.role === 'user');
      if (!message) throw new Error('Missing analysis input.');
      // Adding the CAD starts a check of the robot model; it is not a review, and adds nothing here.
      if ('questions' in (JSON.parse(message.content) as { data: object }).data) { response.end(chatCompletion('{"answers":[]}')); return; }
      const { data } = inputSchema.parse(JSON.parse(message.content));
      const part = data.candidate_parts.find(item => item.name === 'Intake controller');
      const evidence = data.records.filter(item => item.signal_name === 'Intake/ControllerConnected' && item.value === 'false');
      if (!part || !evidence[0]) throw new Error('The original CAD labels or decoded readings did not reach AI.');
      state.calls++;
      state.description = data.robot_description;
      response.end(chatCompletion(JSON.stringify({ findings: [{
        title: 'Intake controller connection needs inspection', category: 'connection', severity: 'warning',
        hypothesis: 'The controller may have lost power or communication.',
        evidence_ordinals: evidence.map(item => item.ordinal), recommended_checks: ['Disable the robot and inspect the controller wiring.'],
        limitations: ['A person must verify the physical cause.'], part_ids: [part.id], mapping_signal_id: evidence[0].signal_id,
        mapping_reason: 'The recorded intake signal matches the controller label in this assembly.', mapping_confidence: 'likely',
      }] })));
    } catch (error) {
      state.errors.push(error instanceof Error ? error.message : 'Unreadable provider input.');
      response.statusCode = 500; response.end(JSON.stringify({ error: 'Acceptance provider failed.' }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The local provider did not open a port.');
  return { state, port: address.port, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}


test('connect AI once, drop a log with the robot CAD, and the review and part location need no more clicks', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  const provider = await startProvider();
  const { state } = provider;
  const fixture = await mkdtemp(join(tmpdir(), 'debrief-upload-fixture-'));
  try {
    await resetModels();
    const modelPath = await installModel({ motorName: 'Intake controller' });
    const original = await readFile(modelPath);
    await cp(dirname(modelPath), join(fixture, 'Original robot'), { recursive: true });
    await resetModels();
    await settle(request);
    // Keep binary record lengths intact while exercising the uploaded-log path with synthetic data.
    const generated = logImportSchema.parse(await (await request.post('/api/v1/sessions/sample')).json());
    await expect.poll(async () => {
      const jobs = z.array(analysisJobSchema).parse(await (await request.get(`/api/v1/sessions/${generated.id}/jobs`)).json());
      return jobs.length > 0 && jobs.every(job => job.status !== 'queued' && job.status !== 'processing');
    }).toBe(true);
    const data = await (await request.get(`/api/v1/sessions/${generated.id}/source`)).body();
    const marker = data.indexOf('Synthetic sample');
    if (marker < 0) throw new Error('The generated fixture is missing its text record.');
    data.set(Buffer.from('Recorded match A'), marker);
    expect((await request.delete(`/api/v1/sessions/${generated.id}`)).status()).toBe(204);

    // Start with one upload action. Optional account setup is available without a checklist.
    await page.goto('/?view=logs');
    const setup = page.locator('dl.setup-status');
    await expect(setup).not.toBeVisible();
    await page.getByRole('button', { name: 'AI setup', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Connect AI', exact: true });
    await method(settings, 'API key').click();
    await expect(settings).toContainText('Your connected AI receives log readings');
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    // The fake model listens on a port of its own. The screen only offers the usual address, so the connection is made directly.
    const connected = await request.post('/api/v1/ai/connect', { data: { name: 'Local Ollama', provider: 'ollama', endpoint: `http://127.0.0.1:${provider.port}`, allow_review: false } });
    expect(connected.ok()).toBe(true);
    await page.reload();
    // Debrief chose the chat model itself and never offers the embedding model as the default.
    await expect(setup).toContainText('Local Ollama. Ready to review your logs.');
    expect(aiDefaultSchema.parse(await (await request.get('/api/v1/ai/default')).json())).toMatchObject({ state: 'ready', model_id: 'acceptance-model' });

    // Model choice remains available without asking every person to choose one.
    await page.getByRole('button', { name: 'AI setup', exact: true }).click();
    await expect(settings.getByRole('region', { name: 'Connected AI', exact: true })).toContainText('Local Ollama');
    await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).not.toBeVisible();
    await settings.getByText('Change model or account', { exact: true }).click();
    await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('acceptance-model');
    await settings.getByRole('combobox', { name: 'Model', exact: true }).selectOption('acceptance-model');
    await settings.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(settings).not.toBeVisible();
    expect(state.calls).toBe(0);

    // One drop carries the log and the original CAD export folder. After this there are no more clicks.
    const folder = await tree(join(fixture, 'Original robot'));
    const log: Tree = { name: 'Field run.wpilog', data: data.toString('base64') };
    const dropped = await page.evaluateHandle(({ folder, log }) => {
      const bytes = (value: string) => Uint8Array.from(atob(value), character => character.charCodeAt(0));
      interface Entry { isFile: boolean; isDirectory: boolean; name: string; fullPath: string; file?: (done: (file: File) => void) => void;
        createReader?: () => { readEntries: (done: (entries: Entry[]) => void) => void } }
      const entry = (node: Tree, parent: string): Entry => node.children
        ? { isFile: false, isDirectory: true, name: node.name, fullPath: `${parent}/${node.name}`, createReader() {
          let sent = false;
          return { readEntries(done) { if (sent) { done([]); return; } sent = true; done((node.children ?? []).map(child => entry(child, `${parent}/${node.name}`))); } };
        } }
        : { isFile: true, isDirectory: false, name: node.name, fullPath: `${parent}/${node.name}`, file(done) { done(new File([bytes(node.data ?? '')], node.name)); } };
      const roots = new Map([folder, log].map(node => [node.name, entry(node, '')] as const));
      const transfer = new DataTransfer();
      // A real folder drop carries directory entries. These stand in for the browser's file-system entries.
      for (const name of roots.keys()) transfer.items.add(new File([], name));
      DataTransferItem.prototype.webkitGetAsEntry = function (this: DataTransferItem) { return (roots.get(this.getAsFile()?.name ?? '') ?? null) as FileSystemEntry | null; };
      return transfer;
    }, { folder, log });
    await page.getByRole('region', { name: 'Open a robot log', exact: true }).dispatchEvent('drop', { dataTransfer: dropped });
    await toRobot(page);
    await expect(page.getByRole('heading', { name: 'AI review finished', exact: true })).toBeVisible({ timeout: 30_000 });
    const finding = page.getByRole('article', { name: 'Selected finding' }).getByRole('heading', { name: /Intake controller connection needs inspection/ });
    await expect(finding).toBeVisible();
    const locations = page.getByRole('region', { name: 'Where to look', exact: true });
    await expect(locations).toContainText('Intake controller');
    await expect(locations).toContainText('Suggested by AI');
    await expect(page.getByText(/Blue marks a suggested part/)).toBeVisible();
    // The part is already selected on the original model.
    await expect(page.getByRole('region', { name: 'Robot workspace', exact: true }).locator('.selection-chip')).toContainText('Intake controller', CAD_LOAD);
    await page.screenshot({ path: testInfo.outputPath('ai-review-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('ai-review-phone.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });

    const sourceId = new URL(page.url()).searchParams.get('log');
    if (!sourceId) throw new Error('The uploaded log must remain in the URL.');
    const uploaded = z.object({ asset: modelAssetSchema }).parse(await (await request.get('/api/v1/model-assets/current')).json()).asset;
    expect(uploaded.inventory?.missing).toContain('roboRIO');
    const before = z.array(analysisReportSchema).parse(await (await request.get(`/api/v1/sessions/${sourceId}/reports`)).json());
    const aiReport = before.find(report => report.provenance.model_id === 'acceptance-model');
    if (!aiReport) throw new Error('The AI result was not saved.');
    expect(aiReport.sample_data).toBe(false);
    expect(aiReport.findings[0]?.origin).toBe('llm');
    expect(aiReport.model_asset_id).toBe(uploaded.id);
    expect(state.calls).toBe(1);
    // The CAD was stored exactly as exported, including its nested resource folder.
    expect(uploaded.file_count).toBe(3);
    expect(await (await request.get(uploaded.model_url)).body()).toEqual(original);
    // Reopening the log shows the saved review. It does not pay for another one.
    await page.reload();
    // The 3D view is software-rendered here, so a busy machine can hold the page up for a while.
    await expect(page.getByRole('heading', { name: 'AI review finished', exact: true })).toBeVisible({ timeout: 30_000 });
    await page.getByText('Review details', { exact: true }).click();
    await expect(page.getByText('Reviewed with acceptance-model', { exact: false })).toBeVisible();
    await page.waitForTimeout(1500);
    expect(state.calls).toBe(1);
    expect(z.array(analysisReportSchema).parse(await (await request.get(`/api/v1/sessions/${sourceId}/reports`)).json())).toHaveLength(before.length);

    // Marking the location correct is optional. It saves the assignment and asks AI nothing more.
    await openMoreAboutIssue(page);
    await page.getByRole('button', { name: 'Mark as correct', exact: true }).click();
    await expect(page.getByText('Confirmed location: Intake controller', { exact: true })).toBeVisible();
    const id = new URL(page.url()).searchParams.get('report');
    const confirmed = analysisReportSchema.parse(await (await request.get(`/api/v1/reports/${id}`)).json());
    expect(confirmed.provenance.source_report_id).toBe(aiReport.id);
    expect(confirmed.provenance.calls_made).toBe(0);
    expect(confirmed.revision?.bindings).toHaveLength(1);
    expect(confirmed.revision?.bindings[0]?.signal_id).toBe(2);
    expect(state.calls).toBe(1);
    expect(analysisReportSchema.parse(await (await request.get(`/api/v1/reports/${aiReport.id}`)).json())).toEqual(aiReport);

    // On a phone the finding comes first, and its part is one tap from the original model and back.
    await page.setViewportSize({ width: 390, height: 844 });
    const details = page.getByRole('group', { name: 'Finding details', exact: true });
    const robot = page.getByRole('group', { name: 'Robot CAD view', exact: true });
    const detailPosition = await details.boundingBox();
    const modelPosition = await robot.boundingBox();
    if (!detailPosition || !modelPosition) throw new Error('Both the finding and original robot must remain available.');
    expect(detailPosition.y).toBeLessThan(modelPosition.y);
    await page.getByRole('button', { name: 'Show on robot', exact: true }).click();
    await expect(robot).toBeFocused();
    await expect(page.getByRole('region', { name: 'Robot workspace', exact: true }).locator('.selection-chip')).toContainText('Intake controller', CAD_LOAD);
    await page.getByRole('button', { name: 'Back to finding', exact: true }).click();
    await expect(details).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    // An unavailable model says so, keeps every saved result, and offers a retry.
    await page.setViewportSize({ width: 1440, height: 1000 });
    state.unavailable = true;
    await openMoreOptions(page);
    await page.getByRole('textbox', { name: 'Anything AI should know about your robot?' }).fill('The front roller is our intake.');
    await page.getByRole('button', { name: 'Review again with AI', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'AI could not review this log', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeEnabled();
    await expect(page.getByRole('article', { name: 'Selected finding' })).toContainText('controller timeout');
    expect(analysisReportSchema.parse(await (await request.get(`/api/v1/reports/${confirmed.id}`)).json())).toEqual(confirmed);
    state.unavailable = false;
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'AI review finished', exact: true })).toBeVisible({ timeout: 30_000 });
    // The description is sent with the next review, and only then.
    expect(state.description).toBe('The front roller is our intake.');
    expect(state.errors).toEqual([]);
  } finally {
    await rm(fixture, { recursive: true, force: true });
    await provider.close();
  }
});

test('a log and a self-contained robot model chosen together are both saved before any AI is connected', async ({ page, request }) => {
  await resetModels();
  await settle(request);
  const modelPath = await installModel({ format: 'glb' });
  const glb = await readFile(modelPath);
  await resetModels();
  const generated = logImportSchema.parse(await (await request.post('/api/v1/sessions/sample')).json());
  const sample = await (await request.get(`/api/v1/sessions/${generated.id}/source`)).body();
  await expect.poll(async () => z.array(analysisJobSchema).parse(await (await request.get(`/api/v1/sessions/${generated.id}/jobs`)).json()).length).toBeGreaterThan(0);
  await settle(request);
  await page.goto('/?view=logs');
  await page.getByLabel('Choose robot log or CAD files').setInputFiles([
    { name: 'Robot export.glb', mimeType: 'model/gltf-binary', buffer: glb },
    { name: 'Match 12.wpilog', mimeType: 'application/octet-stream', buffer: sample },
  ]);
  await toRobot(page);
  await expect(page.getByRole('heading', { name: 'Match 12.wpilog', exact: true })).toBeVisible();
  const review = page.getByRole('region', { name: 'AI review', exact: true });
  // Without AI the basic checks still run, and the one next step is clear.
  await expect(review.getByRole('heading', { name: 'Basic checks finished', exact: true })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Connect AI', exact: true })).toBeVisible();
  const current = z.object({ asset: modelAssetSchema }).parse(await (await request.get('/api/v1/model-assets/current')).json()).asset;
  expect(await (await request.get(current.model_url)).body()).toEqual(glb);
  // Replacing the CAD only changes what the next review uses.
  await openMoreOptions(page);
  await page.getByText('Change robot model', { exact: true }).click();
  await expect(page.locator('.result-model-settings')).toContainText('Robot export.glb');
  await expect(page.locator('.result-model-settings')).toContainText('Not recognized: roboRIO');
  await expect(page.locator('.result-model-settings')).toContainText('These parts may be absent or have unfamiliar names.');
  await expect(page.getByRole('button', { name: 'Replace CAD', exact: true })).toBeEnabled();
});

test('the one missing step is shown where it is needed, and a single click completes it', async ({ page, request }) => {
  await resetModels();
  await settle(request);
  let allowed = false;
  const account = aiDefaultSchema.shape.connection.unwrap().parse({
    id: crypto.randomUUID(), name: 'Team API account', provider: 'openai', endpoint: null, state: 'connected', account_label: null,
    client_id: null, subject: null, updated_at: new Date().toISOString(), usage_source: 'api', review_allowed: false, preferred_model: null, chosen_at: null,
  });
  let chosen: unknown = null;
  await page.route('**/api/v1/ai/default', async route => {
    if (route.request().method() === 'PUT') {
      chosen = route.request().postDataJSON();
      allowed = true;
      await route.fulfill({ json: { state: 'ready', connection: { ...account, review_allowed: true }, model_id: 'api-model', message: null } });
      return;
    }
    await route.fulfill({ json: allowed
      ? { state: 'ready', connection: { ...account, review_allowed: true }, model_id: 'api-model', message: null }
      : { state: 'needs_permission', connection: account, model_id: 'api-model', message: 'Allow Team API account to review your logs.' } });
  });
  await page.goto('/?view=logs');
  await page.getByText('Robot model and AI settings', { exact: true }).click();
  const setup = page.locator('dl.setup-status');
  await expect(setup).toContainText('Team API account is connected. Allow it to review your logs?');
  await expect(setup).toContainText('Your connected AI receives log readings, robot part names, and your robot description');
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  const permission = page.getByRole('dialog', { name: 'Connect AI', exact: true });
  await permission.getByRole('button', { name: 'Allow AI review', exact: true }).click();
  await expect(permission).not.toBeVisible();
  await expect(setup).toContainText('Team API account. Ready to review your logs.');
  expect(chosen).toEqual({ connection_id: account.id, allow_review: true });
  await page.unroute('**/api/v1/ai/default');
  allowed = false;
  await page.route('**/api/v1/ai/default', route => route.fulfill({ json: { state: 'unavailable', connection: account, model_id: null, message: 'This AI account reached its usage limit. Manage its usage or try later.' } }));
  await page.reload();
  await page.getByText('Robot model and AI settings', { exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'usage limit' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  await toRobot(page);
  // The log still opens, and basic checks and saved results remain available while AI waits.
  await expect(page.getByRole('heading', { name: '1 possible issue', exact: true })).toBeVisible();
});

test('a part confirmed once is already confirmed on the next log from the same robot', async ({ page, request }) => {
  test.setTimeout(90_000);
  const provider = await startProvider();
  const { state } = provider;
  const fixture = await mkdtemp(join(tmpdir(), 'debrief-carry-fixture-'));
  try {
    await resetModels();
    const modelPath = await installModel({ motorName: 'Intake controller' });
    await cp(dirname(modelPath), join(fixture, 'Original robot'), { recursive: true });
    await resetModels();
    await settle(request);
    const generated = logImportSchema.parse(await (await request.post('/api/v1/sessions/sample')).json());
    await expect.poll(async () => z.array(analysisJobSchema).parse(await (await request.get(`/api/v1/sessions/${generated.id}/jobs`)).json()).length).toBeGreaterThan(0);
    const sample = await (await request.get(`/api/v1/sessions/${generated.id}/source`)).body();
    await settle(request);
    // Two different recordings from the same robot: the same signal names, different bytes.
    const recording = (label: string) => {
      const data = Buffer.from(sample);
      data.set(Buffer.from(label), data.indexOf('Synthetic sample'));
      return data;
    };
    // The team connected AI earlier, so this visit needs nothing but the files.
    const connection = await request.post('/api/v1/ai/connections', { data: { name: 'Local Ollama', provider: 'ollama', endpoint: `http://127.0.0.1:${provider.port}`, allow_review: false } });
    expect(connection.status()).toBe(201);
    await page.goto('/?view=logs');
    await expect(page.locator('dl.setup-status')).toContainText('Local Ollama. Ready to review your logs.');
    await page.getByLabel('Choose robot CAD export folder', { exact: true }).setInputFiles(join(fixture, 'Original robot'));
    await expect(page.locator('dl.setup-status')).toContainText('Robot export.gltf');

    await page.getByLabel('Choose robot log or CAD files').setInputFiles({ name: 'Match A.wpilog', mimeType: 'application/octet-stream', buffer: recording('Recorded match A') });
    await toRobot(page);
    await expect(page.getByRole('heading', { name: 'AI review finished', exact: true })).toBeVisible({ timeout: 30_000 });
    await openMoreAboutIssue(page);
    await page.getByRole('button', { name: 'Mark as correct', exact: true }).click();
    await expect(page.getByText('Confirmed location: Intake controller', { exact: true })).toBeVisible();
    expect(state.calls).toBe(1);

    // The next log needs no confirmation. It is reviewed once, and the confirmed part is already there.
    await page.getByLabel('Choose robot log or CAD files').setInputFiles({ name: 'Match B.wpilog', mimeType: 'application/octet-stream', buffer: recording('Recorded match B') });
    await expect(page.getByRole('heading', { name: 'Match B.wpilog', exact: true })).toBeVisible();
    await toRobot(page);
    await expect(page.getByRole('heading', { name: 'AI review finished', exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Confirmed location: Intake controller', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mark as correct', exact: true })).toHaveCount(0);
    expect(state.calls).toBe(2);
    const sourceId = new URL(page.url()).searchParams.get('log');
    if (!sourceId) throw new Error('The second log must remain in the URL.');
    const reports = z.array(analysisReportSchema).parse(await (await request.get(`/api/v1/sessions/${sourceId}/reports`)).json());
    const reviewed = reports.find(report => report.provenance.model_id === 'acceptance-model');
    expect(reviewed?.revision?.session_id).toBe(sourceId);
    expect(reviewed?.revision?.bindings).toHaveLength(1);
    expect(reviewed?.findings.find(item => item.origin === 'llm')?.components.map(item => item.name)).toEqual(['Intake controller']);
    expect(state.errors).toEqual([]);
  } finally {
    await rm(fixture, { recursive: true, force: true });
    await provider.close();
  }
});

test('the status panel says how much of a large log AI reviewed, and tells a failed review from nothing to review', async ({ page, request }) => {
  // It reviews a large log several times over, which can pass 45 seconds on a busy runner.
  test.slow();
  await resetModels();
  await settle(request);
  const sample = logImportSchema.parse(await (await request.post('/api/v1/sessions/sample')).json());
  await expect.poll(async () => z.array(analysisJobSchema).parse(await (await request.get(`/api/v1/sessions/${sample.id}/jobs`)).json()).length).toBeGreaterThan(0);
  let coverage: Partial<z.infer<typeof analysisReportSchema>['coverage']> = {};
  await page.route(`**/api/v1/sessions/${sample.id}/reports`, async route => {
    const response = await route.fetch();
    const reports = z.array(analysisReportSchema).parse(await response.json());
    await route.fulfill({ response, json: reports.map(item => ({
      ...item, provenance: { ...item.provenance, model_id: 'model-x', provider: 'ollama' }, coverage: { ...item.coverage, total_records: 500_000, checked_records: 500_000, ...coverage },
    })) });
  });
  let jobs: 'saved' | 'cancelled' | 'failed' = 'saved';
  await page.route(`**/api/v1/sessions/${sample.id}/jobs`, async route => {
    const response = await route.fetch();
    const list = z.array(analysisJobSchema).parse(await response.json());
    const [first] = list;
    await route.fulfill({ response, json: !first ? list : jobs === 'cancelled' ? [{ ...first, status: 'cancelled' }, ...list.slice(1)]
      : jobs === 'failed' ? [{ ...first, id: crypto.randomUUID(), status: 'failed', report_id: null, message: 'Check interrupted. Run again to reuse completed AI sections.' }, ...list] : list });
  });
  const review = page.getByRole('region', { name: 'AI review', exact: true });
  async function show(next: typeof coverage, saved: typeof jobs = 'saved') {
    coverage = next;
    jobs = saved;
    await page.goto(`/?log=${sample.id}&step=robot`);
    await expect(review).toBeVisible();
  }
  await show({ ai_total_chunks: 4, ai_completed_chunks: 4, ai_reviewed_records: 384, notable_total: 5000, notable_reviewed: 384 });
  await expect(review.getByRole('heading', { name: 'AI review finished', exact: true })).toBeVisible();
  await expect(review).toContainText('AI looked at the 384 most notable of 5,000 events');
  await expect(review).toContainText('Basic checks read every reading.');
  await show({ ai_total_chunks: 1, ai_completed_chunks: 1, ai_reviewed_records: 5, notable_total: 5, notable_reviewed: 5 });
  await expect(review).toContainText('AI looked at all 5 events in this log');
  await show({ ai_total_chunks: 1, ai_completed_chunks: 1, ai_reviewed_records: 5, ai_rejected_proposals: 2 });
  await expect(review.getByRole('heading', { name: 'Some AI suggestions could not be verified', exact: true })).toBeVisible();
  await expect(review).toContainText('2 suggestions were withheld');
  await expect(review.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
  await expect(review.getByRole('heading', { name: 'AI review finished', exact: true })).toHaveCount(0);
  await show({ ai_total_chunks: 4, ai_completed_chunks: 2, ai_reviewed_records: 5, ai_rejected_proposals: 1 });
  await expect(review.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Continue review', exact: true })).toHaveCount(0);
  await show({ ai_total_chunks: 1, ai_completed_chunks: 1, ai_rejected_proposals: 0, limitations: ['AI proposals with unverifiable evidence or measurements were rejected.'] });
  await expect(review.getByRole('heading', { name: 'Some AI suggestions could not be verified', exact: true })).toBeVisible();
  await expect(review).toContainText('Some suggestions were withheld');
  await show({ ai_total_chunks: 4, ai_completed_chunks: 2, ai_reviewed_records: 192, notable_total: 5000, notable_reviewed: 192 });
  await expect(review.getByRole('heading', { name: 'AI reviewed part of this log', exact: true })).toBeVisible();
  await expect(review).toContainText('Reviewed 2 of 4 parts within its limit.');
  await expect(review.getByRole('button', { name: 'Continue review', exact: true })).toBeVisible();
  await show({ ai_total_chunks: 0, ai_completed_chunks: 0, ai_reviewed_records: 0, notable_total: 0, notable_reviewed: 0 });
  await expect(review.getByRole('heading', { name: 'AI review finished', exact: true })).toBeVisible();
  await expect(review).toContainText('found no messages, status changes, or unusual readings');
  await show({ ai_total_chunks: 2, ai_completed_chunks: 0, ai_reviewed_records: 0, notable_total: 40, notable_reviewed: 0 });
  await expect(review.getByRole('heading', { name: 'AI could not review this log', exact: true })).toBeVisible();
  await expect(review).not.toContainText('found no messages');
  // A review the person stopped is not a failure, and a newer failure is not hidden by an older report.
  await show({ ai_total_chunks: 4, ai_completed_chunks: 2, ai_reviewed_records: 192, notable_total: 5000, notable_reviewed: 192 }, 'cancelled');
  await expect(review.getByRole('heading', { name: 'AI review cancelled', exact: true })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Continue review', exact: true })).toBeVisible();
  await show({ ai_total_chunks: 1, ai_completed_chunks: 1, ai_reviewed_records: 5, notable_total: 5, notable_reviewed: 5 }, 'failed');
  await expect(review.getByRole('heading', { name: 'The review stopped', exact: true })).toBeVisible();
  await expect(review).toContainText('Check interrupted. Run again to reuse completed AI sections.');
  await expect(review.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
});
