// Usage: tsx scripts/migrateRegistry.ts [--compare]
// Copies tenant profiles from the JSON registry to Firestore (idempotent), or with --compare only reports differences.
// Needs trusted Firestore credentials (FIREBASE_SERVICE_ACCOUNT_JSON or the emulator). Writes nothing in --compare mode.
import { createTrustedFirestore } from '../server/firestoreServer.ts';
import { compareCounters, compareTenants, migrateTenantsToFirestore, seedCounters } from '../server/registryMirror.ts';
import { defaultTenantRegistry } from '../server/tenantRegistry.ts';

const fs = createTrustedFirestore();
if (!fs.isConfigured()) {
  console.error('Trusted Firestore is not configured. Set FIREBASE_SERVICE_ACCOUNT_JSON (host secret) or use the emulator.');
  process.exit(2);
}
const tenants = defaultTenantRegistry.listTenants();
if (process.argv.includes('--compare')) {
  const diffs = await compareTenants(tenants, fs);
  const drift = await compareCounters(tenants, fs);
  console.log(JSON.stringify({ tenants: tenants.length, mismatches: diffs, counterDrift: drift }, null, 2));
  process.exit(diffs.length || drift.length ? 1 : 0);
}
const res = await migrateTenantsToFirestore(tenants, fs);
const seeded = await seedCounters(tenants, fs); // only where the shared counter does not exist yet
console.log(JSON.stringify({ ...res, counters: seeded }, null, 2));
process.exit(res.failed.length ? 1 : 0);
