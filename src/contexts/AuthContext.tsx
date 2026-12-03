import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { authFetch } from '../lib/apiClient';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from '../lib/firebase';
import { clearSensitiveClientSessionData } from '../lib/sessionCleanup';
import {
  DEFAULT_FREE_QUOTAS,
  ZERO_USAGE_COUNTERS,
  type AccountStatus,
  type PlanTier,
  type TenantQuotaLimits,
  type TenantUsageCounters,
  type UserProfile,
  type UserRole,
} from '../types/studio';

interface AuthContextValue {
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  authError: string | null;
  isAdmin: boolean;
  accountSuspended: boolean;
  tenantQuota: TenantQuotaLimits;
  tenantUsage: TenantUsageCounters;
  refreshTenantQuota: () => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [accountSuspended, setAccountSuspended] = useState(false);
  const [tenantQuota, setTenantQuota] = useState<TenantQuotaLimits>(DEFAULT_FREE_QUOTAS);
  const [tenantUsage, setTenantUsage] = useState<TenantUsageCounters>(ZERO_USAGE_COUNTERS);
  // Role comes ONLY from the server session (which checks admins/{uid}). Never from the email or local data.
  const [serverRole, setServerRole] = useState<UserRole | null>(null);
  const lastUidRef = useRef<string | null>(null);

  const refreshTenantQuota = useCallback(async () => {
    try {
      const res = await authFetch('/api/auth/session');
      if (!res.ok) return;
      const sessionData = (await res.json()) as {
        accountStatus?: AccountStatus;
        planTier?: PlanTier;
        role?: UserRole;
        quotaLimits?: TenantQuotaLimits;
        usageCounters?: TenantUsageCounters;
      };
      if (sessionData.accountStatus === 'suspended') {
        setAccountSuspended(true);
      }
      setServerRole(sessionData.role ?? null);
      if (sessionData.quotaLimits) {
        setTenantQuota(sessionData.quotaLimits);
      }
      if (sessionData.usageCounters) {
        setTenantUsage(sessionData.usageCounters);
      }
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              ...(sessionData.accountStatus ? { accountStatus: sessionData.accountStatus } : {}),
              ...(sessionData.planTier ? { planTier: sessionData.planTier } : {}),
              ...(sessionData.quotaLimits ? { quotaLimits: sessionData.quotaLimits } : {}),
              ...(sessionData.usageCounters ? { usageCounters: sessionData.usageCounters } : {}),
            }
          : prev
      );
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      const prevUid = lastUidRef.current;
      const nextUid = firebaseUser?.uid ?? null;
      if (prevUid && prevUid !== nextUid) {
        await clearSensitiveClientSessionData();
      }
      lastUidRef.current = nextUid;

      setUser(firebaseUser);
      setAuthError(null);
      setAccountSuspended(false);
      setServerRole(null);

      if (!firebaseUser) {
        setProfile(null);
        setTenantQuota(DEFAULT_FREE_QUOTAS);
        setTenantUsage(ZERO_USAGE_COUNTERS);
        setLoading(false);
        return;
      }

      try {
        let serverSession: {
          accountStatus?: AccountStatus;
          planTier?: PlanTier;
          role?: UserRole;
          quotaLimits?: TenantQuotaLimits;
          usageCounters?: TenantUsageCounters;
        } = {};

        try {
          const sessionRes = await authFetch('/api/auth/session');
          if (sessionRes.ok) {
            serverSession = (await sessionRes.json()) as typeof serverSession;
            setServerRole(serverSession.role ?? null);
            if (serverSession.accountStatus === 'suspended') {
              setAccountSuspended(true);
            }
            if (serverSession.quotaLimits) setTenantQuota(serverSession.quotaLimits);
            if (serverSession.usageCounters) setTenantUsage(serverSession.usageCounters);
          }
        } catch {
          // Offline fallback handled cleanly
        }

        const userRef = doc(db, 'users', firebaseUser.uid);
        const snap = await getDoc(userRef);

        if (!snap.exists()) {
          const assignedRole: UserRole = 'creator'; // new accounts are never admin; admin = admins/{uid} document
          const newProfile: Record<string, unknown> = {
            uid: firebaseUser.uid,
            ...(firebaseUser.email ? { email: firebaseUser.email.slice(0, 254) } : {}),
            displayName: (firebaseUser.displayName || 'مستخدم الاستوديو').slice(0, 120),
            role: assignedRole,
            accountStatus: serverSession.accountStatus || 'active',
            planTier: serverSession.planTier || 'free',
            quotaLimits: DEFAULT_FREE_QUOTAS,
            usageCounters: ZERO_USAGE_COUNTERS,
            lastActivityAt: serverTimestamp(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (firebaseUser.photoURL) {
            newProfile.photoURL = firebaseUser.photoURL.slice(0, 500);
          }

          await setDoc(userRef, newProfile);
          setProfile({
            uid: firebaseUser.uid,
            email: firebaseUser.email || undefined,
            displayName: String(newProfile.displayName),
            photoURL: firebaseUser.photoURL ?? undefined,
            role: serverSession.role || assignedRole,
            accountStatus: serverSession.accountStatus || 'active',
            planTier: serverSession.planTier || 'free',
            quotaLimits: serverSession.quotaLimits || DEFAULT_FREE_QUOTAS,
            usageCounters: serverSession.usageCounters || ZERO_USAGE_COUNTERS,
          });
        } else {
          const data = snap.data() as Partial<UserProfile>;
          if (data.accountStatus === 'suspended') {
            setAccountSuspended(true);
          }

          // One-time safe backfill for pre-Phase-2 user documents lacking quota schema
          if (!data.quotaLimits || !data.accountStatus) {
            try {
              await updateDoc(userRef, {
                ...(firebaseUser.email ? { email: firebaseUser.email.slice(0, 254) } : {}),
                accountStatus: 'active',
                planTier: 'free',
                quotaLimits: DEFAULT_FREE_QUOTAS,
                usageCounters: ZERO_USAGE_COUNTERS,
                lastActivityAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            } catch {
              // ignore if suspended or locked
            }
          }

          setProfile({
            uid: data.uid || firebaseUser.uid,
            email: data.email || firebaseUser.email || undefined,
            displayName: data.displayName || firebaseUser.displayName || 'مستخدم الاستوديو',
            photoURL: data.photoURL || firebaseUser.photoURL || undefined,
            role: serverSession.role || (data.role === 'admin' ? 'creator' : data.role) || 'creator',
            accountStatus: serverSession.accountStatus || data.accountStatus || 'active',
            planTier: serverSession.planTier || data.planTier || 'free',
            quotaLimits: serverSession.quotaLimits || data.quotaLimits || DEFAULT_FREE_QUOTAS,
            usageCounters: serverSession.usageCounters || data.usageCounters || ZERO_USAGE_COUNTERS,
          });
        }

        // Sync isolated PII doc (email) only when account is active
        if (serverSession.accountStatus !== 'suspended') {
          const privateRef = doc(db, 'users', firebaseUser.uid, 'private', 'info');
          await setDoc(
            privateRef,
            {
              uid: firebaseUser.uid,
              email: (firebaseUser.email || '').slice(0, 254),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => undefined);
        }
      } catch (err) {
        console.error('Auth profile sync error:', err);
        try {
          handleFirestoreError(err, OperationType.WRITE, `users/${firebaseUser.uid}`);
        } catch (formatted) {
          setAuthError(formatted instanceof Error ? formatted.message : 'تعذر تحميل ملف المستخدم.');
        }
      } finally {
        setLoading(false);
      }
    });

    return () => unsub();
  }, []);

  const signInWithGoogle = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تسجيل الدخول عبر Google.';
      setAuthError(msg);
    }
  };

  const logout = async () => {
    setAccountSuspended(false);
    setProfile(null);
    setTenantQuota(DEFAULT_FREE_QUOTAS);
    setTenantUsage(ZERO_USAGE_COUNTERS);
    await clearSensitiveClientSessionData();
    await signOut(auth);
  };

  const isAdmin = serverRole === 'admin';

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        authError,
        isAdmin,
        accountSuspended,
        tenantQuota,
        tenantUsage,
        refreshTenantQuota,
        signInWithGoogle,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
