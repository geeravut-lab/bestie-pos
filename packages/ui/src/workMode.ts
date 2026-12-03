import { useCallback, useEffect, useState } from 'react';
import type { WorkMode } from './nav';

/**
 * The front-of-house / back-office choice, kept on this device (a till and the owner's laptop want different defaults).
 * It is a view choice only: it never changes what anybody may do.
 */
const KEY = 'bestie-work-mode';
let memory: WorkMode | null = null;
const listeners = new Set<() => void>();

export function readWorkMode(): WorkMode | null {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    if (v === 'front' || v === 'back') return v;
  } catch {
    /* memory below */
  }
  return memory;
}

export function saveWorkMode(mode: WorkMode): void {
  memory = mode;
  try {
    globalThis.localStorage?.setItem(KEY, mode);
  } catch {
    /* memory holds it */
  }
  for (const l of listeners) l();
}

/** The remembered mode, or `fallback` until the person picks one. */
export function useWorkMode(fallback: WorkMode): [WorkMode, (m: WorkMode) => void] {
  const [value, setValue] = useState<WorkMode | null>(readWorkMode);
  useEffect(() => {
    const sync = () => setValue(readWorkMode());
    listeners.add(sync);
    return () => {
      listeners.delete(sync);
    };
  }, []);
  const set = useCallback((m: WorkMode) => saveWorkMode(m), []);
  return [value ?? fallback, set];
}
