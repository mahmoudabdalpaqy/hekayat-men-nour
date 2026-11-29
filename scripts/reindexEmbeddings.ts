// يعيد فهرسة embeddings لكل كتب مستخدم (أو كل المستخدمين) بالموديل المحلي المجاني.
// الاستخدام: npx tsx scripts/reindexEmbeddings.ts [ownerId]
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, reindexTenantEmbeddings } from '../server/libraryStore.ts';

const only = process.argv[2];
const root = path.join(DATA_DIR, 'tenants');
const owners = only ? [only] : fs.existsSync(root) ? fs.readdirSync(root) : [];
for (const o of owners) {
  const r = await reindexTenantEmbeddings(o);
  console.log(o, 'reindexed:', r.reindexed.length, 'skipped:', r.skipped.length);
}
