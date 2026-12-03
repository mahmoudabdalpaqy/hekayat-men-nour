// DEMO-ONLY in-memory Firestore stand-in (persisted in localStorage). Supports only what this app calls:
// doc, collection, query, where(==), orderBy, onSnapshot, get*, setDoc, updateDoc, deleteDoc, serverTimestamp.
// No security rules run here. Never part of a normal build.
const STORE_KEY = 'hekayat-demo-firestore-v1';
type Data = Record<string, unknown>;
const tables: Record<string, Record<string, Data>> = (() => {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
  } catch {
    return {};
  }
})();

class Ts {
  constructor(public ms: number) {}
  toMillis() { return this.ms; }
  toDate() { return new Date(this.ms); }
  get seconds() { return Math.floor(this.ms / 1000); }
  get nanoseconds() { return 0; }
  toJSON() { return { __ts: this.ms }; }
}
const SERVER_TS = { __serverTimestamp: true };
export function serverTimestamp() { return SERVER_TS; }

function revive(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(revive);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.__ts === 'number' && Object.keys(o).length === 1) return new Ts(o.__ts);
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, revive(x)]));
  }
  return v;
}
function resolveSentinels(v: unknown): unknown {
  if (v === SERVER_TS) return new Ts(Date.now());
  if (Array.isArray(v)) return v.map(resolveSentinels);
  if (v && typeof v === 'object' && !(v instanceof Ts)) {
    return Object.fromEntries(Object.entries(v as Data).map(([k, x]) => [k, resolveSentinels(x)]));
  }
  return v;
}
function persist() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(tables)); } catch { /* quota: keep in memory */ }
}

interface DocRef { kind: 'doc'; path: string; table: string; id: string }
interface ColRef { kind: 'col'; path: string; table: string }
interface Constraint { type: 'where' | 'orderBy'; field: string; dir?: 'asc' | 'desc' }
interface QueryRef { kind: 'query'; col: ColRef; constraints: Constraint[] }

export function getFirestore(_app?: unknown, _id?: string) { return {}; }
export function doc(_db: unknown, ...segs: string[]): DocRef {
  const path = segs.join('/');
  const id = segs[segs.length - 1];
  return { kind: 'doc', path, table: segs.slice(0, -1).join('/'), id };
}
export function collection(_db: unknown, ...segs: string[]): ColRef {
  const path = segs.join('/');
  return { kind: 'col', path, table: path };
}
export function where(field: string, op: string, value: unknown): Constraint & { op: string; value: unknown } {
  if (op !== '==') throw new Error('demo firestore: only == supported');
  return { type: 'where', field, op, value };
}
export function orderBy(field: string, dir: 'asc' | 'desc' = 'asc'): Constraint { return { type: 'orderBy', field, dir }; }
export function query(col: ColRef, ...constraints: Constraint[]): QueryRef { return { kind: 'query', col, constraints }; }

function docSnap(table: string, id: string) {
  const raw = tables[table]?.[id];
  const data = raw ? (revive(raw) as Data) : undefined;
  return { id, exists: () => !!raw, data: () => data, ref: { kind: 'doc', path: `${table}/${id}`, table, id } };
}
function sortKey(v: unknown): number | string {
  if (v instanceof Ts) return v.ms;
  return typeof v === 'number' || typeof v === 'string' ? v : 0;
}
function runQuery(q: ColRef | QueryRef) {
  const col = q.kind === 'col' ? q : q.col;
  const cs = q.kind === 'query' ? q.constraints : [];
  let ids = Object.keys(tables[col.table] || {});
  for (const c of cs as Array<Constraint & { value?: unknown }>) {
    if (c.type === 'where') ids = ids.filter((id) => (tables[col.table][id] as Data)[c.field] === c.value);
  }
  for (const c of cs) {
    if (c.type === 'orderBy') {
      ids.sort((a, b) => {
        const x = sortKey(revive((tables[col.table][a] as Data)[c.field]));
        const y = sortKey(revive((tables[col.table][b] as Data)[c.field]));
        return (x < y ? -1 : x > y ? 1 : 0) * (c.dir === 'desc' ? -1 : 1);
      });
    }
  }
  const docs = ids.map((id) => docSnap(col.table, id));
  return { docs, size: docs.length, empty: docs.length === 0, forEach: (fn: (d: unknown) => void) => docs.forEach(fn) };
}

const watchers = new Set<() => void>();
function notify() { persist(); for (const w of [...watchers]) w(); }

export function onSnapshot(ref: DocRef | ColRef | QueryRef, next: (s: any) => void, _err?: (e: Error) => void): () => void {
  const fire = () => next(ref.kind === 'doc' ? docSnap(ref.table, ref.id) : runQuery(ref));
  watchers.add(fire);
  queueMicrotask(fire);
  return () => watchers.delete(fire);
}
export async function getDoc(ref: DocRef) { return docSnap(ref.table, ref.id); }
export const getDocFromServer = getDoc;
export async function getDocs(q: ColRef | QueryRef) { return runQuery(q); }
export async function setDoc(ref: DocRef, data: Data, opts?: { merge?: boolean }) {
  const t = (tables[ref.table] ||= {});
  const next = resolveSentinels(JSON.parse(JSON.stringify(data, (_k, v) => (v === SERVER_TS ? { __serverTimestamp: true } : v)))) as Data;
  t[ref.id] = opts?.merge ? { ...(t[ref.id] || {}), ...(next as Data) } : (next as Data);
  notify();
}
export async function updateDoc(ref: DocRef, data: Data) {
  const t = tables[ref.table];
  if (!t?.[ref.id]) throw new Error(`demo firestore: no document ${ref.path}`);
  t[ref.id] = { ...t[ref.id], ...(resolveSentinels(data) as Data) };
  notify();
}
export async function deleteDoc(ref: DocRef) {
  if (tables[ref.table]) delete tables[ref.table][ref.id];
  notify();
}
