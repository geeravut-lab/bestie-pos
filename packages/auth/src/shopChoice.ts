import { useCallback, useEffect, useState } from 'react';
import type { Membership, MyContext, StoreInfo } from './myContext';

/**
 * The shop a person is looking at. A member who may open every shop of the business (owner, or a manager without a
 * shop of their own) chooses one with the shop switcher; the choice is kept on this device only, per account and
 * business. It is a view choice, never a right: the database still decides what each shop lets this person do.
 */

/** Shops this membership can switch between: all shops of the business for an all-shops member, else none. */
export function switchableStores(ctx: MyContext, m: Membership | undefined): StoreInfo[] {
  if (!m || m.storeId !== null) return [];
  return ctx.stores.filter((s) => s.orgId === m.orgId);
}

const KEY = 'bestie-shop:';
const keyOf = (userId: string, orgId: string) => `${KEY}${userId}:${orgId}`;
/** Used when the browser refuses storage (private window): the choice then lasts until the page is closed. */
const memory = new Map<string, string>();
const listeners = new Set<() => void>();

export function readShopChoice(userId: string, orgId: string): string | null {
  const key = keyOf(userId, orgId);
  try {
    const v = globalThis.localStorage?.getItem(key);
    if (v) return v;
  } catch {
    /* fall back to memory */
  }
  return memory.get(key) ?? null;
}

export function saveShopChoice(userId: string, orgId: string, storeId: string): void {
  const key = keyOf(userId, orgId);
  memory.set(key, storeId);
  try {
    globalThis.localStorage?.setItem(key, storeId);
  } catch {
    /* memory holds it */
  }
  for (const l of listeners) l();
}

/**
 * The remembered shop for this account and business, and a setter. Every component using it updates together,
 * and so do other tabs of the same browser.
 */
export function useShopChoice(
  userId: string | undefined,
  orgId: string | undefined,
): [string | null, (storeId: string) => void] {
  const read = useCallback(
    () => (userId && orgId ? readShopChoice(userId, orgId) : null),
    [userId, orgId],
  );
  const [value, setValue] = useState<string | null>(read);
  useEffect(() => {
    const sync = () => setValue(read());
    sync();
    listeners.add(sync);
    const onStorage = (e: StorageEvent) => {
      if (e.key?.startsWith(KEY)) sync();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(sync);
      window.removeEventListener('storage', onStorage);
    };
  }, [read]);
  const set = useCallback(
    (storeId: string) => {
      if (userId && orgId) saveShopChoice(userId, orgId, storeId);
    },
    [userId, orgId],
  );
  return [value, set];
}
