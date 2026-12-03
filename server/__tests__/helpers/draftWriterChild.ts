// Child process: writes many versions of one draft as fast as it can (real parallelism with the reader in the parent).
import { DraftStore } from '../../draftStore.ts';
const [root, n] = process.argv.slice(2);
const store = new DraftStore(root);
(async () => {
  let rev = 1;
  for (let i = 1; i <= Number(n); i++) rev = (await store.save('alice', 'd1', { text: 'x'.repeat(200_000) + i }, rev)).revision;
  console.log('done', rev);
})();
