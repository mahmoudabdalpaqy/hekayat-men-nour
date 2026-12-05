import { useEffect, useState } from 'react';
import { auth } from './firebase';
import { translate } from '../i18n';
import { localApiResponse } from '../ondevice/localApi';

export async function getFreshIdToken(forceRefresh = false): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error(translate('api_signin'));
  }
  return user.getIdToken(forceRefresh);
}

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  // Standalone app: no server exists, so the endpoints we can answer on the device are answered here
  // before any network or sign-in check. Anything not handled locally still fails visibly.
  const local = await localApiResponse(input, init.method ?? 'GET', init.body);
  if (local) return local;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error(translate('api_offline'));
  }

  const token = await getFreshIdToken(false);
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);

  let response: Response;
  try {
    response = await fetch(input, { ...init, headers });
  } catch {
    // fetch only rejects on network failure (server down, DNS, dropped connection)
    throw new Error(translate('api_network'));
  }

  // Retry once on expired token (401) with forced token refresh
  if (response.status === 401 && auth.currentUser) {
    const refreshed = await getFreshIdToken(true);
    const retryHeaders = new Headers(init.headers || {});
    retryHeaders.set('Authorization', `Bearer ${refreshed}`);
    return fetch(input, {
      ...init,
      headers: retryHeaders,
    });
  }

  return response;
}

export async function fetchAuthorizedMediaUrl(mediaUrl: string): Promise<string> {
  if (!mediaUrl || !mediaUrl.startsWith('/media/')) return mediaUrl;
  const cleanUrl = mediaUrl.split('?')[0];
  const res = await authFetch('/api/media/ticket', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaUrl: cleanUrl }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || translate('api_media'));
  }
  const data = (await res.json()) as { signedUrl: string };
  return data.signedUrl;
}

export function useAuthorizedMediaUrl(mediaUrl?: string | null): string | null {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!mediaUrl) {
      setResolvedUrl(null);
      return;
    }
    if (!mediaUrl.startsWith('/media/')) {
      setResolvedUrl(mediaUrl);
      return;
    }
    let active = true;
    fetchAuthorizedMediaUrl(mediaUrl)
      .then((signed) => {
        if (active) setResolvedUrl(signed);
      })
      .catch(() => {
        if (active) setResolvedUrl(null);
      });
    return () => {
      active = false;
    };
  }, [mediaUrl]);

  return resolvedUrl;
}
