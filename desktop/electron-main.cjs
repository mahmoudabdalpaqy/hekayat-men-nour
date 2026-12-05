// Windows (and Linux, for tests) desktop shell: starts the existing server on 127.0.0.1 and shows it in a window.
// Standalone: demo mode (local profile, no login), data in the per-user app folder, nothing leaves the PC.
const { app, BrowserWindow, dialog, shell } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');

// ffmpeg and ffprobe are the only outside tools the app needs (video export, audio-file checks). Nothing may be
// installed by hand: on first run they are downloaded into the app's own user folder, checked against a pinned
// SHA-256, and refused if the bytes do not match. A machine that already has ffmpeg on PATH is left alone.
// These pins must match start.sh and desktop/start.ps1 (scripts/check-provision-pins.mjs fails the build if they drift).
const FF_TAG = 'b6.1.1';
const FF_BASE = process.env.HEKAYAT_FFMPEG_BASE || `https://github.com/eugeneware/ffmpeg-static/releases/download/${FF_TAG}`;
const FF_ASSETS = {
  'win32-x64': {
    ffmpeg: { asset: 'ffmpeg-win32-x64.gz', sha: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77', exe: 'ffmpeg.exe' },
    ffprobe: { asset: 'ffprobe-win32-x64.gz', sha: 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d', exe: 'ffprobe.exe' },
  },
  'linux-x64': {
    ffmpeg: { asset: 'ffmpeg-linux-x64.gz', sha: 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa', exe: 'ffmpeg' },
    ffprobe: { asset: 'ffprobe-linux-x64.gz', sha: '25d9b6ccb05e3d9de9e04e31e2506d8dd7f9f0418981965ac6df12e8d3afd067', exe: 'ffprobe' },
  },
  'linux-arm64': {
    ffmpeg: { asset: 'ffmpeg-linux-arm64.gz', sha: '754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0', exe: 'ffmpeg' },
    ffprobe: { asset: 'ffprobe-linux-arm64.gz', sha: '2ab6aba60ee84412dff9188720703376cb4e7aaf7e0b5e43aa8249f2acae5bf8', exe: 'ffprobe' },
  },
  'darwin-x64': {
    ffmpeg: { asset: 'ffmpeg-darwin-x64.gz', sha: '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106', exe: 'ffmpeg' },
    ffprobe: { asset: 'ffprobe-darwin-x64.gz', sha: 'd4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186', exe: 'ffprobe' },
  },
  'darwin-arm64': {
    ffmpeg: { asset: 'ffmpeg-darwin-arm64.gz', sha: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa', exe: 'ffmpeg' },
    ffprobe: { asset: 'ffprobe-darwin-arm64.gz', sha: 'd986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be', exe: 'ffprobe' },
  },
};

function runsOk(exe, args) {
  try {
    const r = spawnSync(exe, args, { stdio: 'ignore', windowsHide: true, timeout: 20000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

/** Where a working ffmpeg lives, or null. PATH first (the user may already have one), then our own copy. */
function ffmpegDir(own) {
  if (runsOk('ffmpeg', ['-version']) && runsOk('ffprobe', ['-version'])) return null; // PATH already has both
  if (own && fs.existsSync(path.join(own, 'ffmpeg')) && fs.existsSync(path.join(own, 'ffprobe'))) return own;
  return undefined; // neither: caller installs
}

/**
 * Install ffmpeg + ffprobe into <userData>/runtime/ffmpeg/bin when the machine has none.
 * Returns the bin folder to put on PATH, or null when nothing is needed or the install failed.
 * Never throws: a missing ffmpeg only turns video export off, it must not stop the app.
 */
async function ensureFfmpeg() {
  const bin = path.join(app.getPath('userData'), 'runtime', 'ffmpeg', 'bin');
  const known = ffmpegDir(bin);
  if (known === null) return null;
  if (known) return known;

  const set = FF_ASSETS[`${process.platform}-${process.arch}`];
  if (!set) {
    console.warn(`[ffmpeg] no pinned build for ${process.platform}-${process.arch}; video export stays off`);
    return null;
  }
  fs.mkdirSync(bin, { recursive: true });
  try {
    for (const [name, spec] of Object.entries(set)) {
      const res = await fetch(`${FF_BASE}/${spec.asset}`);
      if (!res.ok) throw new Error(`${spec.asset}: HTTP ${res.status}`);
      const gz = Buffer.from(await res.arrayBuffer());
      const got = crypto.createHash('sha256').update(gz).digest('hex');
      if (got !== spec.sha) throw new Error(`${spec.asset} did not match its pinned SHA-256`);
      const out = path.join(bin, spec.exe);
      fs.writeFileSync(out, zlib.gunzipSync(gz));
      if (process.platform !== 'win32') fs.chmodSync(out, 0o755);
      if (!runsOk(out, ['-version'])) throw new Error(`${name} did not run after install`);
    }
    console.log(`[ffmpeg] installed into ${bin}`);
    return bin;
  } catch (e) {
    fs.rmSync(path.join(app.getPath('userData'), 'runtime', 'ffmpeg'), { recursive: true, force: true });
    console.warn(`[ffmpeg] install failed: ${e && e.message ? e.message : e}. Video export and audio-file checks stay off.`);
    return null;
  }
}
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

async function startServer(ffmpegBin) {
  if (ffmpegBin) console.log(`[ffmpeg] on the server PATH: ${ffmpegBin}`);
  const port = await freePort();
  const dataDir = process.env.HEKAYAT_DATA_DIR || path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const tsx = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  child = spawn(process.execPath, [tsx, 'server.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      ...(ffmpegBin ? { PATH: `${ffmpegBin}${path.delimiter}${process.env.PATH || ''}` } : {}),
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
  const ffmpegBin = await ensureFfmpeg();
  try {
    port = await startServer(ffmpegBin);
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
