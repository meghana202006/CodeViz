import { useCallback, useEffect, useState } from 'react';

/**
 * A 0..1 layout fraction remembered per browser. Loads after mount so the
 * server-rendered HTML and the first client render agree.
 */
export function useStoredFraction(key: string, fallback: number) {
  const [value, setValue] = useState(fallback);

  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem(key));
      if (Number.isFinite(saved) && saved > 0 && saved < 1) setValue(saved);
    } catch {
      // Storage can be blocked (private mode); the default layout still works.
    }
  }, [key]);

  const update = useCallback((next: number) => {
    setValue(next);
    try {
      window.localStorage.setItem(key, next.toFixed(4));
    } catch {
      // Ignore: persistence is a convenience only.
    }
  }, [key]);

  return [value, update] as const;
}
