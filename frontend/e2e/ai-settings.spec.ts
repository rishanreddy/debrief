import { createServer } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { z } from 'zod';
import { aiDefaultSchema, connectionSchema } from '../src/types/analysis';
import { expect, test, method } from './browser';
import { installOpenCode, removeOpenCode } from './opencode';

test.beforeEach(async ({ request }) => {
  const accounts = z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json());
  for (const account of accounts) if (account.state === 'connected') await request.post(`/api/v1/ai/connections/${account.id}/disconnect`, { data: {} });
});

test('provider guidance, key visibility, and sign-in recovery are clear on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.goto('/?view=logs');
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect AI', exact: true });
  // Every way to connect is one short row, with nothing else to read first.
  for (const title of ['OpenCode', 'ChatGPT', 'OpenRouter', 'API key', 'This computer']) await expect(method(dialog, title)).toBeVisible();
  await method(dialog, 'API key').click();
  await dialog.getByRole('radio', { name: 'Claude', exact: true }).click();
  await expect(dialog).toContainText('A Claude Pro or Max subscription does not include API use.');
  const key = dialog.getByRole('textbox', { name: 'API key', exact: true });
  await key.fill('local-ui-test-only');
  await dialog.getByRole('button', { name: 'Show API key', exact: true }).click();
  await expect(key).toHaveAttribute('type', 'text');
  await dialog.getByRole('button', { name: 'Hide API key', exact: true }).click();
  await expect(key).toHaveAttribute('type', 'password');
  await dialog.getByRole('radio', { name: 'OpenAI', exact: true }).click();
  await expect(key).toHaveValue('');
  await key.fill('local-ui-test-only');
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  await method(dialog, 'API key').click();
  await expect(key).toHaveValue('');
  await expect(key).toHaveAttribute('type', 'password');

  await page.goto('/oauth/chatgpt/callback?state=invalid-test-attempt&error=access_denied');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('alert')).toContainText('Sign-in could not finish');
  await page.goto('/?ai=settings&ai_status=cancelled');
  await expect(dialog.getByRole('alert')).toContainText('Sign-in was cancelled');
  await expect(method(dialog, 'ChatGPT')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).not.toHaveURL(/ai_status/);
  await expect(page.getByRole('button', { name: 'AI setup', exact: true })).toBeFocused();
});

test('a failed custom connection stays open, can be retried without a key, and offers fresh model choices', async ({ page, request }) => {
  let reject = true;
  let available = ['workbench-model'];
  const calls: { path: string; authorization: string | undefined }[] = [];
  const server = createServer((incoming, response) => {
    calls.push({ path: incoming.url ?? '', authorization: incoming.headers.authorization });
    response.setHeader('Content-Type', 'application/json');
    response.statusCode = reject ? 401 : 200;
    response.end(JSON.stringify(reject ? { error: { message: 'Provider test rejection', type: 'authentication_error' } }
      : { object: 'list', data: available.map(id => ({ id, object: 'model', created: 0, owned_by: 'local-test' })) }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The local provider did not start.');
  const before = z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json());
  try {
    await page.goto('/?view=logs');
    await page.getByRole('button', { name: 'AI setup', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect AI', exact: true });
    await method(dialog, 'API key').click();
    await dialog.getByRole('radio', { name: 'Other server', exact: true }).click();
    await dialog.getByLabel('Server address', { exact: true }).fill(`http://127.0.0.1:${address.port}/v1`);
    await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('The provider rejected this connection.');
    await expect(dialog).toBeVisible();
    expect(z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json())).toHaveLength(before.length);
    reject = false;
    await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    const connected = aiDefaultSchema.parse(await (await request.get('/api/v1/ai/default')).json());
    expect(connected).toMatchObject({ state: 'ready', model_id: 'workbench-model' });
    await page.getByRole('button', { name: 'AI setup', exact: true }).click();
    await expect(dialog.getByLabel('Connected AI', { exact: true })).toContainText('workbench-model');
    await dialog.getByText('Change model or account', { exact: true }).click();
    available = ['workbench-model-v2', 'workbench-model'];
    await dialog.getByRole('button', { name: 'Refresh models', exact: true }).click();
    await expect(dialog.getByRole('option', { name: 'workbench-model-v2 (recommended)', exact: true })).toBeAttached();
    await dialog.getByLabel('Model', { exact: true }).selectOption('workbench-model-v2');
    await expect.poll(async () => aiDefaultSchema.parse(await (await request.get('/api/v1/ai/default')).json()).model_id).toBe('workbench-model-v2');
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every(call => call.path === '/v1/models' && !call.authorization)).toBe(true);
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
  } finally {
    const accounts = z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json());
    for (const account of accounts) if (!before.some(item => item.id === account.id)) await request.post(`/api/v1/ai/connections/${account.id}/disconnect`, { data: {} });
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('renewing a ChatGPT connection reuses its registration and adding another account starts a new one', async ({ page }) => {
  const id = crypto.randomUUID();
  let current = aiDefaultSchema.parse({ state: 'needs_sign_in', model_id: null, message: 'Sign in again to continue AI review.', connection: {
    id, name: 'Saved ChatGPT account', provider: 'chatgpt_plan', endpoint: null, state: 'needs_sign_in',
    account_label: 'Existing plan', client_id: 'saved-client-registration', subject: 'test-account', updated_at: '2026-10-29T12:00:00Z',
    usage_source: 'chatgpt_plan', review_allowed: true, preferred_model: null, chosen_at: null,
  } });
  const attempts: Array<string | null> = [];
  await page.route('**/api/v1/ai/default', route => route.fulfill({ json: current }));
  await page.route('**/api/v1/ai/chatgpt/start', async route => {
    attempts.push(z.object({ connection_id: z.uuid().nullable() }).parse(route.request().postDataJSON()).connection_id);
    await route.fulfill({ status: 400, json: { detail: 'Sign-in request captured by the local test.' } });
  });
  await page.goto('/?view=logs');
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect AI', exact: true });
  await method(dialog, 'ChatGPT').click();
  await dialog.getByRole('button', { name: 'Continue with ChatGPT', exact: true }).click();
  await expect.poll(() => attempts).toEqual([id]);
  current = aiDefaultSchema.parse({ ...current, state: 'ready', model_id: 'available-test-model', connection: { ...current.connection, state: 'connected' } });
  await page.reload();
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  await dialog.getByRole('button', { name: 'Connect another AI', exact: true }).click();
  await method(dialog, 'ChatGPT').click();
  await dialog.getByRole('button', { name: 'Continue with ChatGPT', exact: true }).click();
  await expect.poll(() => attempts).toEqual([id, null]);
});

test('AI setup guides installing OpenCode, signing in, and choosing a model that is tried first', async ({ page, request }) => {
  await removeOpenCode();
  try {
    await page.goto('/?view=logs');
    await page.getByRole('button', { name: 'AI setup', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect AI', exact: true });
    await method(dialog, 'OpenCode').click();
    const guide = dialog.getByRole('region', { name: 'Set up OpenCode', exact: true });
    const steps = guide.getByRole('listitem');
    await expect(steps.nth(0)).toHaveAttribute('aria-current', 'step');
    await expect(steps.nth(0)).toContainText('paste this command');
    await expect(guide.getByRole('button', { name: 'Copy install command', exact: true })).toBeVisible();
    await expect(guide.getByRole('button', { name: 'Test and use this model', exact: true })).toHaveCount(0);
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);

    await installOpenCode();
    await guide.getByRole('button', { name: 'Check again', exact: true }).click();
    await expect(steps.nth(0)).toContainText('OpenCode 9.9.9 is installed.');
    await expect(steps.nth(1)).toContainText('Ready in OpenCode: Acme AI, OpenCode.');
    const model = guide.getByRole('combobox', { name: 'Model for reviewing logs', exact: true });
    // The signed-in account's own default comes first; unusable models are not offered.
    await expect(model).toHaveValue('acme/large');
    await expect(model.getByRole('option')).toHaveText(['Acme AI · Large', 'Acme AI · Small', 'OpenCode · Free']);
    await expect(guide).toContainText('cannot read files or run commands');
    await page.setViewportSize({ width: 320, height: 720 });
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
    await model.selectOption('acme/small');
    await guide.getByRole('button', { name: 'Test and use this model', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    const chosen = aiDefaultSchema.parse(await (await request.get('/api/v1/ai/default')).json());
    expect(chosen).toMatchObject({ state: 'ready', model_id: 'acme/small', connection: { provider: 'opencode', review_allowed: true } });
    await page.getByRole('button', { name: 'AI setup', exact: true }).click();
    await expect(dialog.getByRole('region', { name: 'Connected AI', exact: true })).toContainText('acme/small');
    await expect(dialog.getByRole('region', { name: 'Connected AI', exact: true })).toContainText('The account you signed in to inside OpenCode');
  } finally {
    // Later journeys start without an AI connection and without OpenCode.
    const accounts = z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json());
    for (const account of accounts) if (account.state === 'connected') await request.post(`/api/v1/ai/connections/${account.id}/disconnect`, { data: {} });
    await removeOpenCode();
  }
});


test('OpenRouter signs in on its own site, or takes a key someone already has', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const started: unknown[] = [];
  await page.route('**/api/v1/ai/openrouter/start', async route => {
    started.push(route.request().postDataJSON());
    await route.fulfill({ json: { authorization_url: 'https://openrouter.ai/auth?callback_url=http%3A%2F%2F127.0.0.1%2Fcallback&code_challenge=test&code_challenge_method=S256' } });
  });
  // The test never leaves this computer: the OpenRouter page is a stand-in.
  const visited: string[] = [];
  await page.route('https://openrouter.ai/**', async route => { visited.push(route.request().url()); await route.fulfill({ contentType: 'text/html', body: '<title>OpenRouter</title><h1>OpenRouter sign-in</h1>' }); });
  await page.goto('/?view=logs');
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect AI', exact: true });
  await method(dialog, 'OpenRouter').click();
  await expect(dialog.getByRole('heading', { name: 'Connect with OpenRouter' })).toBeFocused();
  await expect(dialog).toContainText('No key to copy.');
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);

  // Someone who already has a key is taken to the key form with OpenRouter chosen.
  await dialog.getByRole('button', { name: 'I already have an OpenRouter key', exact: true }).click();
  await expect(dialog.getByRole('radio', { name: 'OpenRouter', exact: true })).toBeChecked();
  await expect(dialog).toContainText('It reaches many models, including free ones.');
  const sent: unknown[] = [];
  await page.route('**/api/v1/ai/connect', async route => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { state: 'ready', model_id: 'acme/large', message: null, connection: {
      id: crypto.randomUUID(), name: 'OpenRouter', provider: 'openrouter', endpoint: null, state: 'connected', account_label: null, client_id: null, subject: null,
      updated_at: '2026-11-14T12:00:00Z', usage_source: 'api', credential_required: true, review_allowed: true, preferred_model: null, chosen_at: '2026-11-14T12:00:00Z' } } });
  });
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Paste the key you copied from OpenRouter.');
  expect(sent).toEqual([]);
  await dialog.getByRole('textbox', { name: 'API key', exact: true }).fill('sk-or-local-ui-test');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(sent).toEqual([{ name: 'OpenRouter', provider: 'openrouter', api_key: 'sk-or-local-ui-test', endpoint: null, allow_review: true }]);

  // The sign-in route asks the app for the address, records the permission shown beside the button, then leaves.
  await page.getByRole('button', { name: 'AI setup', exact: true }).click();
  await dialog.getByRole('button', { name: 'Connect another AI', exact: true }).click();
  await method(dialog, 'OpenRouter').click();
  await dialog.getByRole('button', { name: 'Continue with OpenRouter', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'OpenRouter sign-in' })).toBeVisible();
  expect(started).toEqual([{ connection_id: null, session_id: null, allow_review: true }]);
  expect(visited).toHaveLength(1);
  expect(new URL(visited[0] ?? '').searchParams.get('code_challenge_method')).toBe('S256');
});

test('OpenCode 2 with accounts that cannot answer says why for each, and offers the one that works', async ({ page, request }) => {
  await installOpenCode({ FAKE_OPENCODE_API: 'v2', FAKE_OPENCODE_OUTCOMES: JSON.stringify({ acme: 'limit', local: 'ok', opencode: 'auth' }) });
  try {
    await page.goto('/?view=logs');
    await page.getByRole('button', { name: 'AI setup', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect AI', exact: true });
    await method(dialog, 'OpenCode').click();
    const guide = dialog.getByRole('region', { name: 'Set up OpenCode', exact: true });
    // The newer OpenCode lists its models just as the older one did.
    await expect(guide.getByRole('listitem').nth(1)).toContainText('Ready in OpenCode: Acme AI, Local, OpenCode.');
    // Every account is tried as soon as this step opens, with no click, and one that answers is chosen.
    const accounts = guide.getByRole('region', { name: 'Which accounts work', exact: true });
    await expect(accounts).toContainText('No log or robot data was sent.');
    await expect(accounts.getByRole('listitem').filter({ hasText: 'Acme AI' })).toContainText('usage limit');
    await expect(accounts.getByRole('listitem').filter({ hasText: 'OpenCode' })).toContainText('opencode auth login');
    await expect(accounts.getByRole('listitem').filter({ hasText: 'Local' })).toContainText('Works. Answered with Local · Tiny.');
    await expect(accounts.getByRole('button', { name: 'Use Local · Tiny', exact: true })).toBeVisible();
    const model = guide.getByRole('combobox', { name: 'Model for reviewing logs', exact: true });
    await expect(model).toHaveValue('local/tiny');
    // Choosing the account that cannot answer explains why again, and checks every account again.
    await model.selectOption('acme/large');
    await guide.getByRole('button', { name: 'Test and use this model', exact: true }).click();
    await expect(guide.getByRole('alert')).toContainText('Acme AI has reached its usage limit');
    await expect(accounts.getByRole('button', { name: 'Use Local · Tiny', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 320, height: 720 });
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
    await accounts.getByRole('button', { name: 'Use Local · Tiny', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    expect(aiDefaultSchema.parse(await (await request.get('/api/v1/ai/default')).json())).toMatchObject({ state: 'ready', model_id: 'local/tiny', connection: { provider: 'opencode' } });
  } finally {
    const accounts = z.array(connectionSchema).parse(await (await request.get('/api/v1/ai/connections')).json());
    for (const account of accounts) if (account.state === 'connected') await request.post(`/api/v1/ai/connections/${account.id}/disconnect`, { data: {} });
    await removeOpenCode();
  }
});
