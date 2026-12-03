// Times the real first-start path: build the 3 starter indexes, then embed them locally (what server.ts does in the background).
import fs from 'node:fs';
import { ensureStarterLibrary, embedStarterLibrary } from '../server/starterLibrary.ts';
const dd = process.argv[2] ?? '/tmp/hk-first-start';
const log = (m: string) => fs.appendFileSync(`${dd}.log`, `${new Date().toISOString()} rss=${Math.round(process.memoryUsage().rss / 1048576)}MB ${m}\n`);
fs.rmSync(`${dd}.log`, { force: true });
let t = Date.now();
const r = await ensureStarterLibrary(dd);
log(`index build ${r.indexed.length} books in ${Date.now() - t} ms`);
t = Date.now();
const e = await embedStarterLibrary(dd);
log(`embedding done in ${Date.now() - t} ms reindexed=${JSON.stringify(e.reindexed)} skipped=${JSON.stringify(e.skipped)}`);
