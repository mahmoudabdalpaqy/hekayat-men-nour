import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { authFetch } from './apiClient';

/** Number of ready starter-library books on the server. The story generator and search use them besides the user's own books. */
export function useStarterBookCount(): number {
  const { user } = useAuth();
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!user) return;
    let alive = true;
    authFetch('/api/library/starter')
      .then((r) => (r.ok ? r.json() : { books: [] }))
      .then((d: { books?: Array<{ ready?: boolean }> }) => {
        if (alive) setCount((d.books ?? []).filter((b) => b.ready).length);
      })
      .catch(() => alive && setCount(0));
    return () => {
      alive = false;
    };
  }, [user]);
  return count;
}
