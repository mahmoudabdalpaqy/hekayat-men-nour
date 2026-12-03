// Child process used by hardening.test.ts: writes N operational events into the shared registry folder.
import { TenantRegistryStore } from '../../tenantRegistry.ts';
const [dir, tag, n] = process.argv.slice(2);
const r = new TenantRegistryStore(dir);
for (let i = 0; i < Number(n); i++) r.recordOperationalEvent({ uid: tag, type: 'tenant_created' as never, details: `${tag}-${i}` });
