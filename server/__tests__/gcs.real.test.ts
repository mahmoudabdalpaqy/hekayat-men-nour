import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GcsBlobStore } from '../storage/gcsBlobStore.ts';

/**
 * Real-bucket behaviour test. SKIPPED unless GCS_TEST_BUCKET and GCS_TEST_TOKEN (an OAuth access token with
 * devstorage.read_write on that bucket) are set. It has not been run: no bucket exists (Blaze is off).
 */
const bucket = process.env.GCS_TEST_BUCKET;
const token = process.env.GCS_TEST_TOKEN;
describe('GcsBlobStore on a REAL bucket', { skip: !bucket || !token ? 'GCS_TEST_BUCKET / GCS_TEST_TOKEN not set' : false }, () => {
  it('put, replace (generation precondition path), get, list, delete', async () => {
    const s = new GcsBlobStore({ bucket: bucket!, getToken: async () => token! });
    const owner = `gcstest${Date.now()}`;
    await s.put(owner, 'a.bin', Buffer.from('one'));
    await s.replace(owner, 'a.bin', Buffer.from('two'));
    assert.equal((await s.get(owner, 'a.bin'))?.toString(), 'two');
    assert.deepEqual(await s.list(owner), ['a.bin']);
    assert.equal(await s.delete(owner, 'a.bin'), true);
  });
});
