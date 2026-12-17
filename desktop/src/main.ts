/**
 * The Debrief desktop app: it starts the bundled Debrief server on this computer, shows the
 * app in a window, and stops the server when the window closes. Logs, CAD, and settings live in
 * the system's app-data folder; nothing leaves the computer unless the team connects an AI.
 */
import { app, BrowserWindow, dialog, shell } from 'electron';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import log from 'electron-log/main';
import { autoUpdater } from 'electron-updater';

const RELEASES = 'https://github.com/rishanreddy/debrief/releases';
// The browser keeps settings per address, so the server should be on the same port every time.
const PREFERRED_PORT = 47813;
// While developing, the repository is next to this folder and the server runs through uv.
const repository = resolve(__dirname, '..', '..');
let server: ChildProcess | null = null;
let window: BrowserWindow | null = null;
let quitting = false;

log.initialize();
log.transports.file.level = 'info';

function resource(...parts: string[]): string {
  return app.isPackaged ? join(process.resourcesPath, ...parts) : join(repository, ...parts);
}

/** The wanted port on this computer only, or with 0 any free one. */
function probePort(wanted: number): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(wanted, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === 'object' ? done(address.port) : fail(new Error('No free port'))));
    });
  });
}

/** The usual port, or another one if a different program is using it. */
function freePort(): Promise<number> {
  return probePort(PREFERRED_PORT).catch(() => probePort(0));
}

/** Apps opened from the Dock or Start menu get a short PATH; add where OpenCode is usually installed. */
function searchPath(): string {
  const home = homedir();
  const extra = process.platform === 'win32'
    ? [join(home, 'AppData', 'Roaming', 'npm'), join(home, '.opencode', 'bin')]
    : ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.opencode', 'bin'), join(home, '.local', 'bin'), join(home, '.bun', 'bin')];
  return [...new Set([...(process.env.PATH ?? '').split(delimiter), ...extra].filter(Boolean))].join(delimiter);
}

/** Folders for this computer's logs and models. The practice robot's roles are copied once. */
function folders(): { data: string; models: string } {
  const root = app.getPath('userData');
  const data = join(root, 'data');
  const models = join(root, 'models');
  mkdirSync(data, { recursive: true });
  mkdirSync(join(models, 'robot'), { recursive: true });
  const roles = join(models, 'component-map.json');
  if (!existsSync(roles)) {
    copyFileSync(app.isPackaged ? resource('component-map.json') : resource('frontend', 'public', 'models', 'component-map.json'), roles);
  }
  return { data, models };
}

function startServer(port: number): ChildProcess {
  const { data, models } = folders();
  const frontend = app.isPackaged ? resource('frontend') : resource('frontend', 'dist');
  const options = ['--port', String(port), '--data-dir', data, '--models-dir', models, '--frontend-dist', frontend];
  const executable = app.isPackaged
    ? resource('server', process.platform === 'win32' ? 'debrief-server.exe' : 'debrief-server')
    : 'uv';
  const args = app.isPackaged ? options : ['run', 'python', '-m', 'backend.server', ...options];
  const child = spawn(executable, args, {
    cwd: app.isPackaged ? undefined : repository,
    env: { ...process.env, PATH: searchPath() },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout?.on('data', chunk => log.info(`[server] ${String(chunk).trimEnd()}`));
  child.stderr?.on('data', chunk => log.warn(`[server] ${String(chunk).trimEnd()}`));
  child.once('exit', code => {
    server = null;
    if (quitting) return;
    log.error(`The Debrief server stopped (code ${code}).`);
    dialog.showErrorBox('Debrief stopped', `Debrief's server stopped unexpectedly. Open Debrief again. If it keeps happening, send the log file from:\n${log.transports.file.getFile().path}`);
    app.quit();
  });
  return child;
}

async function waitUntilReady(url: string): Promise<void> {
  const end = Date.now() + 120_000;
  while (Date.now() < end) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) return;
    } catch { /* Not listening yet. */ }
    if (quitting) return;
    await new Promise(done => setTimeout(done, 400));
  }
  throw new Error('Debrief did not start within two minutes.');
}

const STARTING = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta name="color-scheme" content="light dark">
<title>Debrief</title><body style="margin:0;display:grid;place-items:center;height:100vh;font:16px system-ui;background:Canvas;color:GrayText">Starting Debrief…</body>`)}`;

async function open(): Promise<void> {
  window = new BrowserWindow({
    width: 1440, height: 960, minWidth: 900, minHeight: 640, title: 'Debrief', show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => { window = null; });
  // Links meant for a new tab, such as provider pages and downloads, open in the browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // The app asks for nothing a desktop window needs to grant.
  window.webContents.session.setPermissionRequestHandler((_contents, permission, grant) => grant(permission === 'clipboard-sanitized-write'));
  await window.loadURL(STARTING);
  const port = await freePort();
  // The window can be closed while Debrief is still starting.
  if (quitting) return;
  const url = `http://127.0.0.1:${port}`;
  server = startServer(port);
  await waitUntilReady(url);
  await window?.loadURL(url);
}

function checkForUpdates(): void {
  if (!app.isPackaged) return;
  autoUpdater.logger = log;
  if (process.platform !== 'darwin') {
    void autoUpdater.checkForUpdatesAndNotify().catch(error => log.warn('Update check failed', error));
    return;
  }
  // A Mac app without a Developer ID cannot replace itself, so the team is told and sent to the download.
  autoUpdater.autoDownload = false;
  autoUpdater.once('update-available', async info => {
    const choice = await dialog.showMessageBox({
      type: 'info', buttons: ['Download', 'Later'], defaultId: 0,
      message: `Debrief ${info.version} is available.`, detail: 'Download it, replace Debrief in your Applications folder, then run this in Terminal:\n\nxattr -dr com.apple.quarantine /Applications/Debrief.app',
    });
    if (choice.response === 0) void shell.openExternal(RELEASES);
  });
  void autoUpdater.checkForUpdates().catch(error => log.warn('Update check failed', error));
}

function stopServer(): void {
  const running = server;
  if (!running?.pid) return;
  // The import worker watches the server and exits with it.
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(running.pid), '/T', '/F']);
  else running.kill('SIGTERM');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('before-quit', () => { quitting = true; stopServer(); });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(async () => {
    try {
      await open();
      checkForUpdates();
    } catch (error) {
      log.error(error);
      // Closing the window during startup is not a failure.
      if (quitting) return;
      dialog.showErrorBox('Debrief could not start', `${error instanceof Error ? error.message : String(error)}\n\nLog file: ${log.transports.file.getFile().path}`);
      quitting = true;
      stopServer();
      app.quit();
    }
  });
}
