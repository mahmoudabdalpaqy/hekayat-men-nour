import { useEffect, useState } from 'react';

/** True while the zero-cost lock is on (or unknown): AI-backed features are off. Fails safe: off until /api/health says the lock is off. */
export function useAiOff(): boolean {
  const [off, setOff] = useState(true);
  useEffect(() => {
    fetch('/api/health').then((r) => r.json()).then((h) => setOff(h?.zeroCostLocked !== false)).catch(() => setOff(true));
  }, []);
  return off;
}
