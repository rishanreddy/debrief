import { workspaceAction } from './browser';
import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Page } from '@playwright/test';
import { z } from 'zod';
import { analysisJobSchema, analysisReportSchema, modelIdentitySchema, revisionSchema } from '../src/types/analysis';
import { componentMapSchema } from '../src/types/viewer';
import { importPageSchema, logImportSchema, signalPageSchema } from '../src/types/logs';
import { expect, openMoreAboutIssue, openMoreOptions, test, toRobot, method } from './browser';
import { resetModels } from './models';

async function finished(request: APIRequestContext, id: string) {
  await expect.poll(async () => {
    const source = logImportSchema.parse(await (await request.get(`/api/v1/sessions/${id}`)).json());
    if (source.status === 'queued' || source.status === 'processing') return false;
    if (source.status === 'failed' || source.status === 'cancelled') return true;
    const jobs = z.array(analysisJobSchema).parse(await (await request.get(`/api/v1/sessions/${id}/jobs`)).json());
    return jobs.length > 0 && jobs.every(job => job.status !== 'queued' && job.status !== 'processing');
  }).toBe(true);
}

async function accessible(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map(item => ({ id: item.id, description: item.description, nodes: item.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }))).toEqual([]);
}

test.beforeEach(async ({ request }) => {
  await resetModels();
  const history = importPageSchema.parse(await (await request.get('/api/v1/sessions')).json());
  for (const source of history.items) {
    await finished(request, source.id);
    expect((await request.delete(`/api/v1/sessions/${source.id}`)).status()).toBe(204);
  }
});

test('log, evidence, and AI setup flows pass automated accessibility checks', async ({ page }) => {
  await page.goto('/?view=logs');
  await expect(page.getByRole('heading', { name: 'Drop your robot log here' })).toBeVisible();
  await accessible(page);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  await toRobot(page);
  await expect(page.getByRole('heading', { name: '1 possible issue', exact: true })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Selected finding' })).toContainText('Synthetic sample: controller timeout');
  await accessible(page);
  await openMoreAboutIssue(page);
  await page.getByRole('button', { name: 'View source', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Messages');
  await accessible(page);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Connect AI' })).toBeVisible();
  await method(page, 'API key').click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'API key', exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Paste the key you copied from OpenAI.', { exact: true })).toBeVisible();
  await accessible(page);
  await page.getByRole('textbox', { name: 'API key', exact: true }).fill('test-only-never-sent');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  await method(page, 'API key').click();
  await expect(page.getByRole('textbox', { name: 'API key', exact: true })).toHaveValue('');
});

test('part browsing and assignment are keyboard accessible with inline errors', async ({ page }) => {
  await page.goto('/?view=logs');
  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  await toRobot(page);
  await expect(page.getByRole('heading', { name: '1 possible issue', exact: true })).toBeVisible();
  await expect(page.getByText('Practice robot', { exact: true })).toBeVisible();
  await openMoreOptions(page);
  await page.getByRole('button', { name: 'Find a part', exact: true }).click();
  const components = page.getByRole('tab', { name: 'Logical components', exact: true });
  await components.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'CAD hierarchy', exact: true })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'CAD hierarchy', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'View options', exact: true }).click();
  await accessible(page);
  const assign = page.getByRole('button', { name: 'Assign to a part', exact: true });
  await openMoreAboutIssue(page);
  await assign.click();
  const dialog = page.getByRole('dialog', { name: 'Connect a reading to a part' });
  await dialog.getByRole('button', { name: 'Confirm assignment and check again', exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: 'Physical part' })).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByText('Choose the physical part for this reading.', { exact: true })).toBeVisible();
  await accessible(page);
  await page.keyboard.press('Escape');
  await expect(assign).toBeFocused();
  let rejectRecheck = true;
  await page.route('**/api/v1/sessions/*/analyses', route => rejectRecheck ? route.abort('failed') : route.continue());
  await assign.click();
  await dialog.getByRole('combobox', { name: 'Physical part' }).selectOption('intake_motor');
  await dialog.getByRole('button', { name: 'Confirm assignment and check again', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('alert')).toContainText('The assignment was saved, but checks could not start');
  rejectRecheck = false;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('article', { name: 'Selected finding' }).getByText('Confirmed location: Intake motor', { exact: true })).toBeVisible();
  await openMoreOptions(page);
  await page.getByRole('slider', { name: 'Show findings at a robot time' }).focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('heading', { name: 'No findings at this time', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'All systems healthy' })).toHaveCount(0);
});

test('a finding and its review draft stay attached through selection, 3D, and report history', async ({ page, request }) => {
  const source = logImportSchema.parse(await (await request.post('/api/v1/sessions/sample')).json());
  await finished(request, source.id);
  const identity = modelIdentitySchema.parse(await (await request.get('/api/v1/robot-model')).json());
  const map = componentMapSchema.parse(await (await request.get('/models/component-map.json')).json());
  const signals = signalPageSchema.parse(await (await request.get(`/api/v1/sessions/${source.id}/signals`)).json());
  const connected = signals.items.find(item => item.name === 'Intake/ControllerConnected');
  if (!connected) throw new Error('Practice log is missing the connection signal.');
  const revision = revisionSchema.parse(await (await request.post(`/api/v1/sessions/${source.id}/revisions`, { data: {
    name: 'Confirmed practice components', model_fingerprint: identity.fingerprint, hierarchy_key: map.cad_hierarchy_key ?? 'placeholder',
    components: map.components.map(({ id, name, cad_paths, placeholder_paths }) => ({ id, name, cad_paths, placeholder_paths })),
    bindings: [{ signal_id: connected.id, component_id: 'intake_motor', meaning: 'connected' }],
  } })).json());
  const job = analysisJobSchema.parse(await (await request.post(`/api/v1/sessions/${source.id}/analyses`, { data: { revision_id: revision.id }, headers: { 'Idempotency-Key': crypto.randomUUID() } })).json());
  await expect.poll(async () => analysisJobSchema.parse(await (await request.get(`/api/v1/jobs/${job.id}`)).json()).status).not.toMatch(/^(queued|processing)$/);
  const reports = z.array(analysisReportSchema).parse(await (await request.get(`/api/v1/sessions/${source.id}/reports`)).json());
  const report = reports[0];
  if (!report || report.findings.length !== 2) throw new Error('Expected two independently generated practice findings.');
  const first = report.findings[0];
  const second = report.findings[1];
  if (!first || !second) throw new Error('Expected two practice findings.');
  await page.goto(`/?log=${source.id}&report=${report.id}&step=robot`);
  await page.getByRole('button', { name: 'Next issue', exact: true }).click();
  await openMoreAboutIssue(page);
  await page.getByRole('textbox', { name: 'Repair or inspection note' }).fill('This note belongs to the second finding.');
  await page.getByRole('button', { name: 'Previous issue', exact: true }).click();
  await expect(page.getByRole('article', { name: 'Selected finding' }).getByRole('heading', { name: first.title, exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Repair or inspection note' })).toHaveValue('');
  await page.getByRole('region', { name: 'Findings', exact: true }).getByRole('button', { name: new RegExp(second.title) }).click();
  await expect(page.getByRole('textbox', { name: 'Repair or inspection note' })).toHaveValue('This note belongs to the second finding.');
  await workspaceAction(page, 'Robot inspection');
  await expect(page.getByRole('article', { name: 'Selected finding' }).getByRole('heading', { name: second.title, exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`finding=${second.id}`));
  await page.getByRole('button', { name: 'Back to log report', exact: true }).click();
  await expect(page.getByRole('article', { name: 'Selected finding' }).getByRole('heading', { name: second.title, exact: true })).toBeVisible();
  await page.reload();
  await openMoreAboutIssue(page);
  await expect(page.getByRole('textbox', { name: 'Repair or inspection note' })).toHaveValue('This note belongs to the second finding.');
  await page.getByRole('button', { name: 'Keep unresolved', exact: true }).click();
  await expect(page.getByText(/Latest review: unresolved/)).toBeVisible();
  const history = page.getByRole('combobox', { name: 'Saved report', exact: true });
  await openMoreOptions(page);
  await history.selectOption(reports.at(-1)?.id ?? '');
  await page.reload();
  await openMoreOptions(page);
  await expect(history).toHaveValue(reports.at(-1)?.id ?? '');
  await expect(page.getByRole('heading', { name: '1 possible issue', exact: true })).toBeVisible();
});

test('saved-log failures offer recovery and layouts reflow down to 320 pixels', async ({ page }) => {
  let unavailable = true;
  await page.route('**/api/v1/sessions?*', route => unavailable ? route.abort('failed') : route.continue());
  await page.goto('/?view=logs');
  await expect(page.getByRole('alert')).toContainText('Saved logs could not be loaded');
  unavailable = false;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.setViewportSize({ width: 640, height: 480 });
  await accessible(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  await toRobot(page);
  await expect(page.getByRole('heading', { name: '1 possible issue', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await accessible(page);
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Connect AI', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await workspaceAction(page, 'Robot inspection');
  await expect(page.getByText('Practice robot', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Route focus may scroll the document. Measure both controls in the same frame.
  const positions = await page.getByRole('banner').evaluate(header => {
    const ai = header.querySelector('.header-ai');
    const tools = header.querySelector('.mobile-menu');
    if (!ai || !tools) throw new Error('The mobile header controls must remain available.');
    return { ai: ai.getBoundingClientRect().top, tools: tools.getBoundingClientRect().top };
  });
  expect(Math.abs(positions.ai - positions.tools)).toBeLessThan(5);
});

test('the mobile navigation supports Escape, focus restoration, and keyboard navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=logs');
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  await menu.focus(); await page.keyboard.press('Enter');
  const navigation = page.getByRole('dialog', { name: 'Your workflow', exact: true });
  await expect(navigation.getByRole('button', { name: 'Robot inspection', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(navigation).not.toBeVisible(); await expect(menu).toBeFocused();
  await menu.click();
  await navigation.getByRole('button', { name: 'Robot inspection', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Robot inspection', exact: true })).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused();
});

test('a dropped log with a long Unicode filename opens without overflowing a phone', async ({ page, request }) => {
  const generated = logImportSchema.parse(await (await request.post('/api/v1/sessions/sample')).json());
  await finished(request, generated.id);
  const bytes = [...await (await request.get(`/api/v1/sessions/${generated.id}/source`)).body()];
  expect((await request.delete(`/api/v1/sessions/${generated.id}`)).status()).toBe(204);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/?view=logs');
  const region = page.getByRole('region', { name: 'Open a robot log', exact: true });
  const invalid = await page.evaluateHandle(() => {
    const files = new DataTransfer();
    files.items.add(new File(['This is not a robot log.'], 'notes.txt', { type: 'text/plain' }));
    return files;
  });
  await region.dispatchEvent('dragenter', { dataTransfer: invalid });
  await expect(region).toContainText('Drop your files here to open them.');
  await region.dispatchEvent('drop', { dataTransfer: invalid });
  await expect(page.getByRole('alert')).toContainText('Choose a .dsevents or .wpilog robot log');
  const filename = `${'Practice_試合_α'.repeat(12)}.wpilog`;
  const valid = await page.evaluateHandle(({ bytes, filename }) => {
    const files = new DataTransfer();
    files.items.add(new File([Uint8Array.from(bytes)], filename, { type: 'application/octet-stream' }));
    return files;
  }, { bytes, filename });
  await region.dispatchEvent('drop', { dataTransfer: valid });
  await toRobot(page);
  await expect(page.getByRole('heading', { name: filename, exact: true })).toBeVisible();
  await expect(page.getByText('Your log is saved', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const back = page.getByRole('button', { name: 'All saved logs', exact: true });
  await expect(back).toBeInViewport({ ratio: 1 });
  await expect.poll(() => back.evaluate(button => {
    const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom;
    return headerBottom !== undefined && button.getBoundingClientRect().top >= headerBottom;
  })).toBe(true);
  await accessible(page);
});

test('AI field errors stay associated and the close button stays reachable in a short viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 480 });
  await page.goto('/?view=logs');
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect AI', exact: true });
  await method(dialog, 'API key').click();
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  const key = dialog.getByRole('textbox', { name: 'API key', exact: true });
  await expect(key).toBeFocused();
  await expect(key).toHaveAttribute('aria-describedby', /connection-key-error/);
  await expect(dialog.getByText('Paste the key you copied from OpenAI.', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeInViewport({ ratio: 1 });
  await accessible(page);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'AI setup', exact: true })).toBeFocused();
});

test('a beginner can reach a sample finding in one action on a phone without opening setup', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=logs');
  await expect(page.locator('.setup-status')).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose a log', exact: true })).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  // The sample opens on its problem list, with the first problem on screen.
  await expect(page.getByText('A log message needs review', { exact: true }).first()).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('region', { name: 'AI review', exact: true })).toContainText('Sample results');
  await expect(page.getByRole('button', { name: 'Assign to a part', exact: true })).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Find a part', exact: true })).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with ChatGPT', exact: true })).toHaveCount(0);
  await accessible(page);
  await page.getByRole('button', { name: /^Debrief.*home$/ }).click();
  await expect(page.getByRole('heading', { name: 'Check your robot', exact: true })).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused();
});

test('AI connection choices are one short list, and each opens one screen with a way back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=logs');
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect AI', exact: true });
  // First there is only the list: no form, no sign-in button, no commands to read.
  await expect(method(dialog, 'OpenCode')).toHaveAccessibleName(/^OpenCode\s+Recommended\s+Use ChatGPT/);
  await expect(dialog.getByRole('button', { name: 'Continue with ChatGPT', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('textbox', { name: 'API key', exact: true })).toHaveCount(0);
  await accessible(page);
  const chatgpt = method(dialog, 'ChatGPT');
  await chatgpt.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('heading', { name: 'Connect with ChatGPT', exact: true })).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Continue with ChatGPT', exact: true })).toBeVisible();
  await expect(method(dialog, 'OpenCode')).toHaveCount(0);
  await accessible(page);
  // Going back returns to the choice that was open, so a keyboard user does not start over.
  await dialog.getByRole('button', { name: 'All options', exact: true }).click();
  await expect(chatgpt).toBeFocused();
  await method(dialog, 'API key').click();
  await expect(dialog.getByRole('textbox', { name: 'API key', exact: true })).toBeVisible();
  const formWidth = await dialog.getByRole('textbox', { name: 'API key', exact: true }).evaluate(element => element.getBoundingClientRect().width);
  expect(formWidth).toBeGreaterThan(200);
  await dialog.getByRole('button', { name: 'All options', exact: true }).click();
  await method(dialog, 'This computer').click();
  await expect(dialog.getByRole('button', { name: 'Use Ollama on this computer', exact: true })).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'API key', exact: true })).toHaveCount(0);
  await accessible(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'AI setup', exact: true })).toBeFocused();
});

test('getting started opens from the tools menu and returns keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/?view=logs');
  const tools = page.getByRole('button', { name: 'Menu', exact: true });
  await tools.click();
  await page.getByRole('button', { name: 'Help & references', exact: true }).click();
  const help = page.getByRole('dialog', { name: 'Getting started', exact: true });
  await expect(help).toBeVisible();
  await expect(help.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  await accessible(page);
  await page.keyboard.press('Escape');
  await expect(tools).toBeFocused();
});

test('a viewer error stays visible after the robot has finished loading', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { value: async () => { throw new DOMException('Fullscreen blocked for this test.'); } });
  });
  await page.goto('/?view=logs');
  await page.getByRole('button', { name: 'Try a sample log', exact: true }).click();
  await toRobot(page);
  await expect(page.getByText('Practice robot', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View options', exact: true }).click();
  await page.getByRole('button', { name: 'Fullscreen viewer', exact: true }).click();
  await expect(page.locator('.model-notice')).toContainText('The browser could not open fullscreen.');
  await expect(page.getByRole('article', { name: 'Selected finding' })).toBeVisible();
});
