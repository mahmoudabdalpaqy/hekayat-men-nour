import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createApiApp } from './server/app.ts';
import { demoAdminLookup, demoVerifier, isDemoMode } from './server/demoMode.ts';
import { DATA_DIR } from './server/libraryStore.ts';
import { isZeroCostLocked } from './server/costPolicy.ts';
import { acquireInstanceLock, resolvePort } from './server/runtimeConfig.ts';
import { runMigrations } from './server/schemaMigrations.ts';
import { embedStarterLibrary, ensureStarterLibrary } from './server/starterLibrary.ts';

// The host sets PORT (Render, Cloud Run, ...); 3000 only for local development.
const PORT = resolvePort();
const DEMO = isDemoMode();
const app = createApiApp(DEMO ? { verifyToken: demoVerifier(), adminLookup: demoAdminLookup } : undefined);
if (DEMO) console.warn('DEMO MODE: fake login, local only (127.0.0.1). Not for production.');

async function startServer() {
  console.log(isZeroCostLocked() ? 'ZERO_COST_LOCKED is ON: external billable services are refused unless the owner lists them in ZERO_COST_ALLOW_EXTERNAL.' : 'WARNING: ZERO_COST_LOCKED=false. Billable external services are no longer blocked by the central policy.');
  const lock = acquireInstanceLock(DATA_DIR, {
    onLost: () => {
      console.error('FATAL: the data-folder lock was taken by another instance. Stopping so two servers never write the same files.');
      process.exit(1);
    },
  });
  if (!lock.acquired) {
    console.error(`FATAL: another instance (${lock.holder?.host}, pid ${lock.holder?.pid}) is using ${DATA_DIR}. This build keeps the registry and library in local files, so only ONE instance per data folder is supported. Refusing to start. Stop the other instance, or give this one its own DATA_DIR.`);
    process.exit(1);
  }
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { lock.release(); process.exit(0); });
  // Schema versions (mandate 21): applied once each, recorded in data/schema-state.json. A data folder from a newer
  // build stops the start instead of being rewritten by an older app.
  try {
    const m = await runMigrations({ dataDir: DATA_DIR });
    if (m.applied.length) console.log(`schema: applied ${m.applied.map((a) => a.version).join(', ')} (now ${m.toVersion})`);
    else console.log(`schema: up to date (${m.toVersion})`);
  } catch (e) {
    console.error(`FATAL: ${e instanceof Error ? e.message : String(e)}`);
    lock.release();
    process.exit(1);
  }
  ensureStarterLibrary()
    .then((r) => {
      if (r.indexed.length) console.log('Starter library indexed:', r.indexed.join(', '));
      return embedStarterLibrary();
    })
    .then((r) => r.reindexed.length && console.log('Starter library embedded locally:', r.reindexed.join(', ')))
    .catch((err) => console.error('Starter library indexing failed:', err));
  if (process.env.NODE_ENV !== 'production' && !DEMO) {
    const { createServer: createViteServer } = await import('vite'); // dev only: not needed in production images
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), process.env.STATIC_DIR?.trim() || (DEMO ? 'dist-demo' : 'dist'));
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest')) {
            res.setHeader('Cache-Control', 'no-cache, max-age=0, must-revalidate');
          }
          if (filePath.endsWith('manifest.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  if (DEMO) {
    // Demo mode is loopback only by default: nobody else on the network can reach the fake login.
    // The owner may explicitly opt in to a LAN bind (DEMO_HOST=0.0.0.0) to try the demo from a phone
    // on the same Wi-Fi. Never the default, and warned about loudly.
    const demoHost = process.env.DEMO_HOST?.trim() || '127.0.0.1';
    if (demoHost !== '127.0.0.1' && demoHost !== 'localhost') {
      console.warn(`WARNING: DEMO_HOST=${demoHost} exposes the demo (fake login, no real accounts) to your local network. Use only on a Wi-Fi you trust.`);
    }
    app.listen(PORT, demoHost, () => console.log(`Hekayat Men Nour DEMO running on http://${demoHost}:${PORT}`));
    return;
  }
  const HOST = process.env.HOST || '0.0.0.0'; // the desktop launcher sets HOST=127.0.0.1 (this PC only)
  app.listen(PORT, HOST, () => {
    console.log(`Hekayat Men Nour server running on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
