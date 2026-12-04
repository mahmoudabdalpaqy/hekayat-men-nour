// DEMO-ONLY stand-in for firebase/auth. One local fake user, no network, no Google. Never part of a normal build.
export interface User {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  photoURL: string | null;
  isAnonymous: boolean;
  tenantId: string | null;
  providerData: { providerId: string; email: string | null }[];
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
}

const KEY = 'hekayat-demo-signed-in';
// Standalone app builds (VITE_STANDALONE=1): one local profile on this device, no sign-in screen.
const STANDALONE = import.meta.env.VITE_STANDALONE === '1';
const DEMO_USER: User = {
  uid: 'demo-user',
  email: 'demo@localhost.invalid',
  emailVerified: true,
  displayName: STANDALONE ? 'حسابي على هذا الجهاز' : 'مستخدم تجريبي',
  photoURL: null,
  isAnonymous: false,
  tenantId: null,
  providerData: [],
  getIdToken: async () => 'demo.demo-user',
};

type Listener = (u: User | null) => void;
const listeners = new Set<Listener>();
const authObj: { currentUser: User | null } = {
  currentUser: STANDALONE || (typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1') ? DEMO_USER : null,
};

function emit() {
  for (const l of listeners) l(authObj.currentUser);
}

export function getAuth(_app?: unknown) {
  return authObj;
}

export class GoogleAuthProvider {
  setCustomParameters(_p: Record<string, string>) {}
}

export function onAuthStateChanged(_auth: unknown, cb: Listener): () => void {
  listeners.add(cb);
  queueMicrotask(() => cb(authObj.currentUser));
  return () => listeners.delete(cb);
}

export async function signInWithPopup(_auth: unknown, _provider: unknown) {
  authObj.currentUser = DEMO_USER;
  localStorage.setItem(KEY, '1');
  emit();
  return { user: DEMO_USER };
}

export async function signOut(_auth: unknown) {
  if (STANDALONE) return; // one local profile: nothing to sign out of
  authObj.currentUser = null;
  localStorage.removeItem(KEY);
  emit();
}
