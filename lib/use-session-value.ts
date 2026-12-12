"use client";

import { useCallback, useSyncExternalStore } from "react";

function subscribe(onChange: () => void): () => void {
  // `storage` only fires for *other* tabs; the same-tab write is picked up on
  // mount, which is all this needs — the analyze page writes the key and then
  // the user navigates here, remounting the component.
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

/**
 * Reads a sessionStorage key as an external store.
 *
 * This deliberately does NOT use `useState` + `useEffect`: setting state
 * synchronously inside an effect triggers a cascading second render (and is
 * flagged by react-hooks/set-state-in-effect). `useSyncExternalStore` is the
 * supported way to read a mutable browser store while staying SSR-safe — the
 * server snapshot is `null`, so prerendered HTML and the first client render
 * agree and there's no hydration mismatch.
 *
 * Returns the RAW string. Callers that need an object must parse it inside a
 * `useMemo`: returning a freshly-parsed object from `getSnapshot` would create
 * a new reference on every call and spin React into an infinite re-render.
 */
export function useSessionValue(key: string): string | null {
  const getSnapshot = useCallback(() => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      // Private-mode / disabled storage: degrade to "nothing stored".
      return null;
    }
  }, [key]);

  const getServerSnapshot = useCallback(() => null, []);

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
