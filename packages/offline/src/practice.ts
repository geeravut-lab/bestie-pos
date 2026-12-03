import { useEffect, useState } from 'react';
import { db } from './db';
import type { OrderRow } from './db';
import type { ShiftDoc } from '@bestie/core';

/**
 * Practice mode (owner order 3 Dec 2026, round 4; Toast's "test mode"): a new staff member sells, sends and takes cash on
 * THIS device without anything reaching the shop's books. How it stays safe:
 *  - it can start only when nothing is waiting to be sent, so every queued write after the start is practice;
 *  - while it is on, the outbox never sends (flush refuses), so the server never sees a practice bill;
 *  - at the start the device's bills, shifts and receipt counters are copied; at the end the queue is emptied and the
 *    copy is put back, so receipt numbers continue exactly where they were (no gap in the real series).
 * Online-only actions (PromptPay, card, split, customers, manager PIN) need the server to know the bill, so they fail in
 * practice; the screens say practice is on. Back-office pages (menu, staff, stock …) are NOT practice: they stay real.
 */
const FLAG = 'bestie-practice';
const SNAPSHOT = 'practice-snapshot';
const listeners = new Set<() => void>();

type Snapshot = {
  startedAt: number;
  orders: OrderRow[];
  shifts: ShiftDoc[];
  counters: { key: string; value: number }[];
};

/** Synchronous check used by the outbox (a crash in practice must never let a practice bill sync). */
export function isPractice(): boolean {
  try {
    return typeof globalThis.localStorage?.getItem(FLAG) === 'string';
  } catch {
    return false;
  }
}

export class PracticeError extends Error {}

export async function startPractice(): Promise<void> {
  if (isPractice()) return;
  if ((await db.outbox.count()) > 0) throw new PracticeError('queue_not_empty');
  const snap: Snapshot = {
    startedAt: Date.now(),
    orders: await db.orders.toArray(),
    shifts: await db.shifts.toArray(),
    counters: await db.counters.toArray(),
  };
  await db.kv.put({ key: SNAPSHOT, value: snap });
  globalThis.localStorage?.setItem(FLAG, String(snap.startedAt));
  for (const l of listeners) l();
}

/** Throw away everything done in practice and put the device back exactly as it was. */
export async function endPractice(): Promise<void> {
  const row = await db.kv.get(SNAPSHOT);
  const snap = row?.value as Snapshot | undefined;
  await db.transaction('rw', [db.outbox, db.orders, db.shifts, db.counters, db.kv], async () => {
    await db.outbox.clear();
    if (snap) {
      await db.orders.clear();
      await db.orders.bulkPut(snap.orders);
      await db.shifts.clear();
      await db.shifts.bulkPut(snap.shifts);
      await db.counters.clear();
      await db.counters.bulkPut(snap.counters);
    }
    await db.kv.delete(SNAPSHOT);
  });
  try {
    globalThis.localStorage?.removeItem(FLAG);
  } catch {
    /* nothing to undo */
  }
  for (const l of listeners) l();
}

export function usePractice(): boolean {
  const [on, setOn] = useState(isPractice);
  useEffect(() => {
    const sync = () => setOn(isPractice());
    listeners.add(sync);
    const onStorage = (e: StorageEvent) => e.key === FLAG && sync();
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return on;
}
