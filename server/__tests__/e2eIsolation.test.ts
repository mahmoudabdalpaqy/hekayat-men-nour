import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const MARK = '__E2E_MOCK__';
function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|html|css|json)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('test-only mock marker never appears in src/, server/ (production code) or dist/', () => {
  const root = process.cwd();
  const files = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'server')), ...walk(path.join(root, 'dist'))].filter(
    (f) => !f.includes(`${path.sep}__tests__${path.sep}`)
  );
  const hits = files.filter((f) => fs.readFileSync(f, 'utf8').includes(MARK));
  assert.deepEqual(hits, []);
});

test('production vite config does not reference the e2e mocks', () => {
  const cfg = fs.readFileSync(path.join(process.cwd(), 'vite.config.ts'), 'utf8');
  assert.ok(!/e2e/i.test(cfg));
});

test('e2e folder is excluded from the delivered archive', () => {
  const ga = fs.readFileSync(path.join(process.cwd(), '.gitattributes'), 'utf8');
  assert.match(ga, /^e2e export-ignore$/m);
});
