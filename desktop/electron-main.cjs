// Windows (and Linux, for tests) desktop shell: starts the existing server on 127.0.0.1 and shows it in a window.
// Standalone: demo mode (local profile, no login), data in the per-user app folder, nothing leaves the PC.
const { app, BrowserWindow, dialog, shell } = require('electron');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
let child = null;
let quitting = false;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitHealthy(port, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (child && child.exitCode !== null) throw new Error(`server exited early (code ${child.exitCode})`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('server did not answer /healthz in time');
}

async function startServer() {
  const port = await freePort();
  const dataDir = process.env.HEKAYAT_DATA_DIR || path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const tsx = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  child = spawn(process.execPath, [tsx, 'server.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1', // Electron's own Node, so no separate Node install
      DEMO_MODE: '1',
      STATIC_DIR: process.env.STATIC_DIR || 'dist-standalone', // build with: npm run build:standalone
      NODE_ENV: 'development',
      EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER || 'none',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  child.on('exit', (code) => {
    if (!quitting) {
      dialog.showErrorBox('حكايات من نور', `الخادم المحلي توقف (code ${code}).`);
      app.quit();
    }
  });
  await waitHealthy(port, 90_000);
  return port;
}

function stopServer() {
  quitting = true;
  if (child && child.exitCode === null) child.kill();
}

async function main() {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  await app.whenReady();
  let port;
  try {
    port = await startServer();
  } catch (e) {
    dialog.showErrorBox('حكايات من نور', String(e && e.message ? e.message : e));
    stopServer();
    app.quit();
    return;
  }
  const origin = `http://127.0.0.1:${port}`;
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    title: 'حكايات من نور',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  // Links to other sites open in the normal browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(origin)) return { action: 'allow' };
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(origin)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  await win.loadURL(origin);
  if (process.env.HEKAYAT_SMOKE) {
    await new Promise((r) => setTimeout(r, 4000));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(process.env.HEKAYAT_SMOKE, img.toPNG());
    console.log('SMOKE title=', win.getTitle(), 'url=', win.webContents.getURL());
    stopServer();
    app.quit();
  }
}

app.on('before-quit', stopServer);
app.on('window-all-closed', () => app.quit());
main();
