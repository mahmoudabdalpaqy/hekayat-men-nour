import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TenantRegistryStore } from '../tenantRegistry.ts';

const withoutEnv = <T,>(fn: () => T): T => { const saved = process.env.MEDIA_TICKET_SECRET; delete process.env.MEDIA_TICKET_SECRET; try { return fn(); } finally { if (saved !== undefined) process.env.MEDIA_TICKET_SECRET = saved; } };

test('media secret: first creation is atomic, 0600, 64 hex, leaves no temp file, and is stable across restarts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-'));
  withoutEnv(() => {
    const a = new TenantRegistryStore(dir).getMediaTicketSecret();
    assert.match(a, /^[0-9a-f]{64}$/);
    const f = path.join(dir, 'registry', '.media_secret');
    assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'registry')).filter((n) => n.includes('.tmp')), []);
    assert.equal(new TenantRegistryStore(dir).getMediaTicketSecret(), a); // restart reads the same secret
  });
});

test('media secret: a torn file (kill mid-write, 40 chars) is replaced, never used as the secret', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-'));
  const f = path.join(dir, 'registry', '.media_secret');
  const torn = 'a'.repeat(40);
  fs.mkdirSync(path.join(dir, 'registry'), { recursive: true });
  fs.writeFileSync(f, torn);
  withoutEnv(() => {
    const s = new TenantRegistryStore(dir).getMediaTicketSecret();
    assert.notEqual(s, torn);
    assert.match(s, /^[0-9a-f]{64}$/);
    assert.equal(fs.readFileSync(f, 'utf8'), s);
  });
});
