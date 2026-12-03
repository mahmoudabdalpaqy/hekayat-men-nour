import { writeFileAtomic } from '../../atomicFile.ts';
const big = Array.from({ length: 20000 }, (_, i) => ({ i, pad: 'x'.repeat(40) }));
for (let n = 0; ; n++) writeFileAtomic(process.argv[2], JSON.stringify({ n, big }));
