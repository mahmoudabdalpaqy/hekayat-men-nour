// Child process for the kill test: saves one draft and SIGKILLs itself at the requested stage.
import { DraftStore } from '../../draftStore.ts';
const [root, stage, text, base] = process.argv.slice(2);
const store = new DraftStore(root, { at: (s) => { if (s === stage) process.kill(process.pid, 'SIGKILL'); } });
store.save('alice', 'd1', { text }, Number(base ?? 1)).then(() => { console.log('finished'); });
