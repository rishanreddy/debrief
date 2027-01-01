import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from '@playwright/test';

// Workers inherit this path. The real team CAD and production build stay intact.
if (!process.env.DEBRIEF_E2E_MODELS_DIR) {
  const models = mkdtempSync(join(tmpdir(), 'debrief-acceptance-'));
  mkdirSync(join(models, 'robot'));
  copyFileSync(resolve(import.meta.dirname, 'public/models/component-map.json'), join(models, 'component-map.json'));
  process.env.DEBRIEF_E2E_MODELS_DIR = models;
}

const baseURL = 'http://127.0.0.1:8765';
process.env.DEBRIEF_E2E_DATA_DIR ??= mkdtempSync(join(tmpdir(), 'debrief-log-acceptance-'));
// No OpenCode is installed for the journeys until one writes a stand-in program at this path.
process.env.DEBRIEF_E2E_OPENCODE ??= join(mkdtempSync(join(tmpdir(), 'debrief-opencode-')), 'opencode');

// The folder a Driver Station would save to. Empty until a journey puts a log in it.
process.env.DEBRIEF_E2E_DS_LOGS ??= mkdtempSync(join(tmpdir(), 'debrief-ds-logs-'));

// A stand-in `adb` with a Quest on the cable, so no journey ever touches real USB devices.
if (!process.env.DEBRIEF_E2E_ADB) {
  const program = join(mkdtempSync(join(tmpdir(), 'debrief-adb-')), 'adb.py');
  const source = readFileSync(resolve(import.meta.dirname, '../backend/tests/fake_adb.py'), 'utf8');
  writeFileSync(program, `#!/usr/bin/env python3\n${source}`);
  chmodSync(program, 0o755);
  process.env.DEBRIEF_E2E_ADB = program;
}

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  globalTeardown: './e2e/teardown.ts',
  // The production demo report and served model directory are process-wide.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  // Shared CI runners render 3D in software and can be several times slower than a laptop.
  timeout: process.env.CI ? 90_000 : 45_000,
  expect: { timeout: process.env.CI ? 20_000 : 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    browserName: 'chromium',
    baseURL,
    viewport: { width: 1440, height: 1000 },
    actionTimeout: process.env.CI ? 20_000 : 10_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: 'npm run typecheck && npx --no-install vite build --outDir dist-acceptance && uv run --project .. --locked uvicorn backend.app.main:app --app-dir .. --host 127.0.0.1 --port 8765 --workers 1',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    env: {
      FRONTEND_DIST_DIR: resolve(import.meta.dirname, 'dist-acceptance'),
      MODEL_ASSETS_DIR: process.env.DEBRIEF_E2E_MODELS_DIR,
      DEBRIEF_DATA_DIR: process.env.DEBRIEF_E2E_DATA_DIR,
      DEBRIEF_IMPORT_WORKER: '1',
      DEBRIEF_DS_LOGS: process.env.DEBRIEF_E2E_DS_LOGS,
      // Headset access is tested over a real HTTPS port, but never opened to the network.
      DEBRIEF_HEADSET_HOST: '127.0.0.1',
      DEBRIEF_HEADSET_PORT: '0',
      DEBRIEF_HEADSET_USB_PORT: '0',
      DEBRIEF_ADB: process.env.DEBRIEF_E2E_ADB,
      ANDROID_ADB_SERVER_PORT: '1',
      // A developer's own Ollama must never change what a browser test connects to.
      DEBRIEF_DETECT_LOCAL_AI: '0',
      DEBRIEF_OPENCODE_BINARY: process.env.DEBRIEF_E2E_OPENCODE,
      VITE_MODEL_MODE: 'auto',
      VITE_MODEL_URL: '',
      VITE_COMPONENT_MAP_URL: '/models/component-map.json',
      VITE_CAD_BATCHING: 'true',
    },
  },
});
