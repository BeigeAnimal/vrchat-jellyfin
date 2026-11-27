// client/utils/pageCache.ts
// Lightweight in-memory page snapshot & scroll position cache so Back navigation
// restores both previously loaded infinite-scroll items and the exact scroll offset immediately.

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useNavigationType } from 'react-router-dom';

interface CacheEntry<T = any> {
  scrollY: number;
  data: T;
  updatedAt: number;
}

const MAX_ENTRIES = 24;
const pageCache = new Map<string, CacheEntry>();

function touchEntry<T>(key: string, entry: CacheEntry<T>) {
  if (pageCache.has(key)) {
    pageCache.delete(key);
  }
  pageCache.set(key, entry);
  while (pageCache.size > MAX_ENTRIES) {
    const oldestKey = pageCache.keys().next().value;
    if (oldestKey !== undefined) {
      pageCache.delete(oldestKey);
    }
  }
}

export function getPageSnapshot<T>(key: string): CacheEntry<T> | undefined {
  return pageCache.get(key) as CacheEntry<T> | undefined;
}

export function setPageSnapshot<T>(key: string, data: T, scrollY?: number) {
  const existing = pageCache.get(key);
  touchEntry(key, {
    scrollY: scrollY !== undefined ? scrollY : (existing?.scrollY ?? 0),
    data,
    updatedAt: Date.now(),
  });
}

export function setPageScrollY(key: string, scrollY: number) {
  const existing = pageCache.get(key);
  if (existing) {
    existing.scrollY = Math.max(0, Math.round(scrollY));
    existing.updatedAt = Date.now();
  } else {
    touchEntry(key, {
      scrollY: Math.max(0, Math.round(scrollY)),
      data: undefined,
      updatedAt: Date.now(),
    });
  }
}

export function clearPageSnapshot(key: string) {
  pageCache.delete(key);
}

function jumpScroll(y: number) {
  window.scrollTo({ top: Math.max(0, y), behavior: 'instant' as ScrollBehavior });
}

/**
 * Tracks live scrollY for `cacheKey` and automatically restores the exact saved scroll position
 * on Back/Forward (`POP`) navigation once `isReady` is true (or scrolls to top on fresh `PUSH`).
 */
export function useScrollMemory(cacheKey: string, isReady: boolean) {
  const navigationType = useNavigationType();
  const restoredForKeyRef = useRef<string | null>(null);
  const initialTargetYRef = useRef<number | null>(null);

  // Capture saved scroll target once per cacheKey before passive scroll listener overwrites it
  if (restoredForKeyRef.current !== cacheKey) {
    if (navigationType === 'POP') {
      const snap = pageCache.get(cacheKey);
      initialTargetYRef.current = snap ? snap.scrollY : 0;
    } else {
      initialTargetYRef.current = 0;
    }
  }

  // Restore scroll position immediately on layout once content is in the DOM
  useLayoutEffect(() => {
    if (!isReady) return;
    if (restoredForKeyRef.current === cacheKey) return;
    restoredForKeyRef.current = cacheKey;

    const targetY = initialTargetYRef.current ?? 0;
    jumpScroll(targetY);

    let raf1 = 0;
    let raf2 = 0;
    if (targetY > 0) {
      raf1 = requestAnimationFrame(() => {
        jumpScroll(targetY);
        raf2 = requestAnimationFrame(() => {
          jumpScroll(targetY);
        });
      });
    }

    return () => {
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [cacheKey, isReady]);

  // Save scroll position synchronously in layout cleanup BEFORE the incoming route
  // mounts and resets window.scrollY to 0 (avoids React 18 post-paint useEffect cleanup race).
  useLayoutEffect(() => {
    return () => {
      if (restoredForKeyRef.current === cacheKey) {
        setPageScrollY(cacheKey, window.scrollY);
      }
    };
  }, [cacheKey]);

  // Continuously save scroll position via rAF-throttled passive listener while active
  useEffect(() => {
    let rafId = 0;
    const onScroll = () => {
      if (restoredForKeyRef.current !== cacheKey) return;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        setPageScrollY(cacheKey, window.scrollY);
      });
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [cacheKey]);
}
