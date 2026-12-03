import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from './db';
import {
  endPractice,
  enqueue,
  flush,
  isPractice,
  outboxCounts,
  resetOfflineDb,
  startPractice,
} from './index';
import type { RemoteClient } from './index';

const client = () => {
  const rpc = vi.fn(async () => ({ data: null, error: null }));
  return { rpc, c: { rpc, from: vi.fn() } as unknown as RemoteClient };
};

beforeEach(async () => {
  await resetOfflineDb();
  localStorage.clear();
});
afterEach(() => localStorage.clear());

describe('practice mode', () => {
  it('starts only when nothing is waiting to be sent', async () => {
    await enqueue({ kind: 'rpc', fn: 'close_order', args: {} } as never);
    await expect(startPractice()).rejects.toThrow('queue_not_empty');
    expect(isPractice()).toBe(false);
  });

  it('nothing done in practice reaches the server, and the end puts the device back exactly', async () => {
    await db.counters.put({ key: 'receipt:A', value: 41 });
    await startPractice();
    expect(isPractice()).toBe(true);
    // practice: a bill is closed and the receipt counter moves on
    await enqueue({ kind: 'rpc', fn: 'close_order', args: {} } as never);
    await db.counters.put({ key: 'receipt:A', value: 42 });
    const { rpc, c } = client();
    const r = await flush(c);
    expect(r.blocked).toBe(true);
    expect(rpc).not.toHaveBeenCalled();
    expect((await outboxCounts()).pending).toBe(1);

    await endPractice();
    expect(isPractice()).toBe(false);
    expect((await outboxCounts()).pending).toBe(0); // the practice write is gone, never sent
    expect((await db.counters.get('receipt:A'))?.value).toBe(41); // no gap in the real receipt series
  });
});
