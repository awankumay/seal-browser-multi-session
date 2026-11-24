import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/** Poll an async loader; pauses while the tab is hidden. */
export function usePolling<T>(loader: () => Promise<T>, intervalMs: number, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const loaderRef = useRef(loader);
  useEffect(() => {
    loaderRef.current = loader;
  });

  const refresh = useCallback(async () => {
    try {
      const d = await loaderRef.current();
      setData(d);
      setError(null);
    } catch (e) {
      setError(e as Error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, intervalMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, refresh, ...deps]);

  return { data, error, loading, refresh };
}

/** Object state remembered per browser in localStorage (layout and preview preferences). */
export function useStoredState<T extends object>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) return { ...initial, ...(JSON.parse(raw) as Partial<T>) };
    } catch {
      /* storage unavailable or corrupt: use the default */
    }
    return initial;
  });
  const update = useCallback(
    (patch: Partial<T>) =>
      setValue((v) => {
        const next = { ...v, ...patch };
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {
          /* storage unavailable */
        }
        return next;
      }),
    [key],
  );
  return [value, update] as const;
}

/** True while the dashboard tab is hidden (other tab, phone screen off). */
export function usePageHidden(): boolean {
  const [hidden, setHidden] = useState(() => document.visibilityState === 'hidden');
  useEffect(() => {
    const onChange = () => setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return hidden;
}

/**
 * True once the element has been off screen, or the tab hidden, for `delayMs`.
 * Coming back resets it at once; the delay only stops quick scrolls from
 * closing and reopening a stream.
 */
export function useAway(ref: RefObject<Element | null>, enabled: boolean, delayMs = 2000): boolean {
  const hidden = usePageHidden();
  const [offScreen, setOffScreen] = useState(false);
  const [away, setAway] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => setOffScreen(!entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => {
      io.disconnect();
      setOffScreen(false);
    };
  }, [ref, enabled]);

  const gone = enabled && (hidden || offScreen);
  useEffect(() => {
    if (!gone) return;
    const t = setTimeout(() => setAway(true), delayMs);
    return () => {
      clearTimeout(t);
      setAway(false);
    };
  }, [gone, delayMs]);
  return gone && away;
}

/** True while the media query matches (e.g. a wide screen), following resizes. */
export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatch(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}
