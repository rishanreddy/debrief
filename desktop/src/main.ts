/**
 * The Debrief desktop app: it starts the bundled Debrief server on this computer, shows the
 * app in a window, and stops the server when the window closes. Logs, CAD, and settings live in
 * the system's app-data folder; nothing leaves the computer unless the team connects an AI.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from 'electron';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import log from 'electron-log/main';
import { autoUpdater } from 'electron-updater';
import { addTextMenu, applicationMenu } from './menu';
import { isTheme, placement, readPreferences, savePreferences } from './preferences';
import { SPLASH_URL } from './splash';

const RELEASES = 'https://github.com/rishanreddy/debrief/releases';
// The browser keeps settings per address, so the server should be on the same port every time.
const PREFERRED_PORT = 47813;
// While developing, the repository is next to this folder and the server runs through uv.
const repository = resolve(__dirname, '..', '..');
let server: ChildProcess | null = null;
let window: BrowserWindow | null = null;
// Set once the server is up; the only address the window may show or take requests from.
let appOrigin: string | undefined;
let quitting = false;

log.initialize();
log.transports.file.level = 'info';
log.errorHandler.startCatching();

function showLog(): void {
  shell.showItemInFolder(log.transports.file.getFile().path);
}

function openExternal(url: string): void {
  void shell.openExternal(url).catch(error => log.warn('Could not open a browser link', error));
}

/** A failure the person can act on: start again, or look at what happened first. */
async function fail(message: string, detail: string): Promise<void> {
  let choice: number;
  do {
    ({ response: choice } = await dialog.showMessageBox({
      type: 'error', message, detail, buttons: ['Restart Debrief', 'Show Log File', 'Quit'], defaultId: 0, cancelId: 2, noLink: true,
    }));
    if (choice === 1) showLog();
  } while (choice === 1);
  // An AppImage runs from a temporary mount, so it restarts from the image itself.
  if (choice === 0) app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : undefined);
  app.quit();
}

function resource(...parts: string[]): string {
  return app.isPackaged ? join(process.resourcesPath, ...parts) : join(repository, ...parts);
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

async function startServer(): Promise<string> {
  const { data, models } = folders();
  const frontend = app.isPackaged ? resource('frontend') : resource('frontend', 'dist');
  const options = ['--port', String(PREFERRED_PORT), '--desktop', '--data-dir', data, '--models-dir', models, '--frontend-dist', frontend,
    // The server stops by itself if this app ends without stopping it.
    '--parent-pid', String(process.pid)];
  const executable = app.isPackaged
    ? resource('server', process.platform === 'win32' ? 'debrief-server.exe' : 'debrief-server')
    : 'uv';
  const args = app.isPackaged ? options : ['run', '--locked', 'python', '-m', 'backend.server', ...options];
  const child = spawn(executable, args, {
    cwd: app.isPackaged ? undefined : repository,
    env: { ...process.env, PATH: searchPath() },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  server = child;
  const stdout = createInterface({ input: child.stdout });
  stdout.on('line', line => log.info(`[server] ${line}`));
  child.stderr?.on('data', chunk => log.warn(`[server] ${String(chunk).trimEnd()}`));
  const startup = new AbortController();
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error('Debrief did not start within two minutes.')), 120_000);
  const deadline = AbortSignal.any([startup.signal, timeout.signal]);
  let ready = false;
  try {
    child.once('exit', (code, signal) => {
      server = null;
      startup.abort(new Error(`The Debrief server stopped (${signal ?? `code ${code}`}).`));
      if (ready && !quitting) {
        log.error(startup.signal.reason);
        void fail('Debrief stopped unexpectedly', 'Your saved logs and robot are safe. Restart Debrief to carry on.');
      }
    });
    const url = await new Promise<string>((resolve, reject) => {
      child.once('error', reject);
      deadline.addEventListener('abort', () => reject(deadline.reason), { once: true });
      stdout.on('line', line => {
        const match = /^DEBRIEF_PORT=(\d{1,5})$/.exec(line);
        const port = Number(match?.[1]);
        if (port > 0 && port <= 65535) resolve(`http://127.0.0.1:${port}`);
      });
    });
    while (!quitting) {
      deadline.throwIfAborted();
      try {
        const response = await fetch(`${url}/api/health`, { redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(1_000)]) });
        if (response.ok && (await response.json()).status === 'ok' && !deadline.aborted) {
          ready = true;
          return url;
        }
      } catch { /* The server is still starting. */ }
      await delay(300, undefined, { signal: deadline }).catch(() => deadline.throwIfAborted());
    }
    return url;
  } finally {
    clearTimeout(timer);
  }
}

function background(): string {
  return nativeTheme.shouldUseDarkColors ? '#0b0b0c' : '#f7f7f8';
}

/** Creates the window where it was last time, in the chosen theme, and guards where it can go. */
function createWindow(): BrowserWindow {
  const saved = readPreferences();
  nativeTheme.themeSource = saved.theme ?? 'system';
  const created = new BrowserWindow({
    ...placement(saved.bounds), minWidth: 900, minHeight: 640, title: 'Debrief', show: false,
    backgroundColor: background(), autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  let shown = false;
  created.once('ready-to-show', () => {
    if (saved.maximized) created.maximize();
    created.show();
    shown = true;
  });
  // Closed before it appeared, the window has no place of its own to remember.
  created.on('close', () => { if (shown) savePreferences({ bounds: created.getNormalBounds(), maximized: created.isMaximized() }); });
  created.on('closed', () => { window = null; });
  nativeTheme.on('updated', () => window?.setBackgroundColor(background()));

  const contents = created.webContents;
  addTextMenu(contents);
  // Provider sign-in uses the system browser, so the desktop window stays on the local app.
  contents.on('will-navigate', event => {
    const url = new URL(event.url);
    if (url.origin === appOrigin) return;
    event.preventDefault();
    if ((url.origin === 'https://auth.openai.com' && url.pathname === '/api/accounts/authorize') ||
        (url.origin === 'https://openrouter.ai' && url.pathname === '/auth')) openExternal(url.href);
  });
  contents.on('will-redirect', event => {
    if (new URL(event.url).origin !== appOrigin) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).protocol === 'https:') openExternal(url);
    return { action: 'deny' };
  });
  // The app asks for nothing a desktop window needs to grant.
  contents.session.setPermissionRequestHandler((_contents, permission, grant) => grant(permission === 'clipboard-sanitized-write'));
  // Errors the page reports go to the log file a team can send.
  contents.on('console-message', ({ level, message }) => { if (level === 'error') log.error(`[window] ${message}`); });
  let crashedAt = 0;
  contents.on('render-process-gone', (_event, { reason }) => {
    if (quitting || reason === 'clean-exit') return;
    log.error(`The window stopped (${reason}).`);
    // Reload once. A window that stops again straight away needs a person.
    if (Date.now() - crashedAt > 60_000) contents.reload();
    else void fail('This window keeps stopping', 'Your saved logs and robot are safe. Restart Debrief to carry on.');
    crashedAt = Date.now();
  });
  return created;
}

async function open(): Promise<void> {
  window = createWindow();
  await window.loadURL(SPLASH_URL);
  if (quitting) return;
  const url = await startServer();
  appOrigin = new URL(url).origin;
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
      message: `Debrief ${info.version} is available.`, detail: 'Follow the installation steps on the release page.',
    });
    if (choice.response === 0) openExternal(RELEASES);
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
  // Windows groups the window and its update notice under this id.
  app.setAppUserModelId('org.frc.debrief');
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('before-quit', () => { quitting = true; stopServer(); });
  app.on('window-all-closed', () => app.quit());
  // The app's theme switch also sets the window's. Only the app's own page may.
  ipcMain.on('debrief:theme', (event, theme: unknown) => {
    const page = event.senderFrame?.url;
    if (event.sender !== window?.webContents || !page || new URL(page).origin !== appOrigin || !isTheme(theme)) return;
    nativeTheme.themeSource = theme;
    savePreferences({ theme });
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(applicationMenu({ showLog, showReleases: () => openExternal(RELEASES) }));
    try {
      await open();
      checkForUpdates();
    } catch (error) {
      log.error(error);
      // Closing the window during startup is not a failure.
      if (quitting) return;
      stopServer();
      await fail('Debrief could not start', error instanceof Error ? error.message : String(error));
    }
  });
}
