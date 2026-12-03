/**
 * Local demo mode: DEMO_MODE=1 lets one fake user in without Google, for trying the UI on your own machine.
 * Safety rules, all enforced here and in server.ts:
 *  - refused when NODE_ENV=production (the Docker image sets it);
 *  - the server listens on 127.0.0.1 only, so nobody else on the network can reach it;
 *  - only the exact token "demo.demo-user" is accepted, and it never verifies against real Firebase.
 */
import type { FirebaseIdTokenClaims, TokenVerifierFn } from './authMiddleware.ts';

export function isDemoMode(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DEMO_MODE !== '1') return false;
  if (env.NODE_ENV === 'production') {
    throw new Error('DEMO_MODE=1 is refused when NODE_ENV=production.');
  }
  return true;
}

export const DEMO_TOKEN = 'demo.demo-user';
export const DEMO_UID = 'demo-user';

export function demoVerifier(): TokenVerifierFn {
  return async (token: string): Promise<FirebaseIdTokenClaims> => {
    if (token !== DEMO_TOKEN) throw new Error('رمز غير صالح في وضع التجربة.');
    const now = Math.floor(Date.now() / 1000);
    return {
      aud: 'demo',
      iss: 'demo',
      sub: DEMO_UID,
      exp: now + 3600,
      iat: now,
      email: 'demo@localhost.invalid',
      email_verified: true,
      name: 'مستخدم تجريبي',
      user_id: DEMO_UID,
    };
  };
}

/** The demo user is the admin so every screen can be seen. Nobody else is. */
export async function demoAdminLookup(uid: string): Promise<boolean> {
  // DEMO_NOT_ADMIN=1 lets a test see the app as an ordinary user (used to test account deletion, which admins cannot do).
  return uid === DEMO_UID && process.env.DEMO_NOT_ADMIN !== '1';
}
