import { writeJsonAtomic } from '../../tenantRegistry.ts';
const file = process.argv[2];
const big = Array.from({ length: 20000 }, (_, i) => ({ i, pad: 'x'.repeat(40) }));
for (let n = 0; ; n++) writeJsonAtomic(file, { n, big });
