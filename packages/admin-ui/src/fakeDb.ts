import { vi } from 'vitest';

/** Test double for the Supabase client: table rows in, recorded writes + RPC calls out. */
export type Write = { table: string; op: 'update' | 'insert' | 'delete'; values: unknown };
export type RpcCall = { fn: string; args: unknown };

export function fakeDb(
  tables: Record<string, unknown[]>,
  opts: {
    /** rows an update "touches" (0 = RLS refused it silently) */
    updatedRows?: number;
    rpc?: Record<string, { data?: unknown; error?: { code: string; message?: string } | null }>;
    insertError?: { code: string } | null;
    /** the database refuses an update (for example a unique violation) */
    updateError?: { code: string } | null;
  } = {},
) {
  const writes: Write[] = [];
  const rpcs: RpcCall[] = [];
  const from = vi.fn((table: string) => {
    let op: 'select' | 'update' | 'insert' | 'delete' = 'select';
    const result = () => {
      if (op === 'insert') return { data: null, error: opts.insertError ?? null };
      if (op === 'delete') return { data: null, error: null };
      if (op === 'update')
        return {
          data: opts.updateError
            ? null
            : Array.from({ length: opts.updatedRows ?? 1 }, () => ({ id: 'x' })),
          error: opts.updateError ?? null,
        };
      return { data: tables[table] ?? [], error: null };
    };
    const chain: Record<string, unknown> = {};
    for (const m of [
      'select',
      'eq',
      'neq',
      'is',
      'not',
      'gt',
      'gte',
      'lt',
      'lte',
      'in',
      'or',
      'order',
      'limit',
      'range',
    ])
      chain[m] = () => chain;
    chain.delete = () => {
      op = 'delete';
      writes.push({ table, op, values: null });
      return chain;
    };
    chain.update = (values: unknown) => {
      op = 'update';
      writes.push({ table, op, values });
      return chain;
    };
    chain.upsert = (values: unknown) => {
      op = 'insert';
      writes.push({ table, op, values });
      return chain;
    };
    chain.insert = (values: unknown) => {
      op = 'insert';
      writes.push({ table, op, values });
      return chain;
    };
    chain.maybeSingle = async () => ({ data: (tables[table] ?? [])[0] ?? null, error: null });
    chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject);
    return chain;
  });
  const rpc = vi.fn(async (fn: string, args: unknown) => {
    rpcs.push({ fn, args });
    const r = opts.rpc?.[fn];
    return { data: r?.data ?? null, error: r?.error ?? null };
  });
  // Realtime stand-in for pages that listen for live changes: subscribing succeeds, nothing is ever pushed
  const channel = () => {
    const ch: Record<string, unknown> = {};
    ch.on = () => ch;
    ch.subscribe = (cb?: (s: string) => void) => {
      cb?.('SUBSCRIBED');
      return ch;
    };
    return ch;
  };
  const removeChannel = async () => 'ok';
  return { client: { from, rpc, channel, removeChannel } as never, writes, rpcs };
}
