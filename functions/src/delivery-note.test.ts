import { describe, expect, it, vi } from 'vitest';
import type { ProviderAdapter } from './ai-adapters.js';
import { deliveryNoteResponse } from './delivery-note-handler.js';

const env = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_SERVICE_ROLE_KEY: 'srv',
  ANTHROPIC_API_KEY: 'a',
};
const STORE = '22222222-2222-2222-2222-222222222222';
const PHOTO = 'A'.repeat(400);
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
const req = (body: unknown, token: string | null = 'user-token-abcdefghijkl') =>
  new Request('https://x.test/api/stock/delivery-note', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
const adapters = (text: string) => {
  const a: ProviderAdapter = {
    id: 'anthropic',
    call: vi.fn(async (_r, model) => ({
      text,
      provider: 'anthropic' as const,
      model,
      usage: { inputTokens: 900, outputTokens: 120 },
    })),
  };
  return { a, map: { anthropic: a, google: { ...a, id: 'google' as const } } };
};
const net = (may: boolean) =>
  vi.fn(async (input: unknown) => {
    const u = String(input);
    if (u.includes('/rpc/can_manage_stock')) return json(may);
    return json(null);
  });

describe('delivery note endpoint (round 2c)', () => {
  it('needs the person to manage stock in that shop', async () => {
    const { map } = adapters('{}');
    const r = await deliveryNoteResponse(
      req({ store_id: STORE, mime: 'image/jpeg', data: PHOTO }),
      env,
      {
        fetchImpl: net(false),
        adapters: map,
      },
    );
    expect(r.status).toBe(403);
    expect(
      (
        await deliveryNoteResponse(req({ store_id: STORE }, null), env, {
          fetchImpl: net(true),
          adapters: map,
        })
      ).status,
    ).toBe(403);
  });

  it('refuses anything that is not a picture of a sensible size', async () => {
    const { map } = adapters('{}');
    for (const body of [
      { store_id: STORE, mime: 'image/gif', data: PHOTO },
      { store_id: STORE, mime: 'image/png', data: 'abc' },
      { store_id: STORE, mime: 'image/png', data: 'A'.repeat(600_000) },
      { store_id: 'x', mime: 'image/png', data: PHOTO },
    ]) {
      const r = await deliveryNoteResponse(req(body), env, { fetchImpl: net(true), adapters: map });
      expect(r.status).toBe(422);
    }
  });

  it('sends the photo once and returns only the checked draft', async () => {
    const { a, map } = adapters(
      'sure {"supplier":"Makro","date":"2026-12-04","lines":[{"name":"กุ้ง","qty":2,"unit":"kg","total":560},{"name":"x","qty":1,"unit":"crate"}]}',
    );
    const f = net(true);
    const r = await deliveryNoteResponse(
      req({ store_id: STORE, mime: 'image/png', data: PHOTO }),
      env,
      {
        fetchImpl: f,
        adapters: map,
      },
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      available: true,
      supplier: 'Makro',
      date: '2026-12-04',
      lines: [{ name: 'กุ้ง', qty: 2, unit: 'kg', total: 56000 }],
    });
    const sent = (a.call as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
      images: unknown[];
      prompt: string;
    };
    expect(sent.images).toEqual([{ mime: 'image/png', data: PHOTO }]);
    // usage is logged by tokens, never with the picture
    const calls = f.mock.calls as unknown as [unknown, RequestInit | undefined][];
    const log = calls.find((c) => String(c[0]).includes('log_ai_usage'));
    expect(String(log?.[1]?.body ?? '')).not.toContain(PHOTO);
  });

  it('says so when there is no AI key', async () => {
    const { map } = adapters('{}');
    const r = await deliveryNoteResponse(
      req({ store_id: STORE, mime: 'image/png', data: PHOTO }),
      { ...env, ANTHROPIC_API_KEY: '' },
      {
        fetchImpl: net(true),
        adapters: map,
      },
    );
    expect(await r.json()).toEqual({ available: false });
  });
});
