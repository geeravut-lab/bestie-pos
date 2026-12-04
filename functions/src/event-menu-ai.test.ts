import { describe, expect, it, vi } from 'vitest';
import type { ProviderAdapter } from './ai-adapters.js';
import { eventMenuDraftResponse } from './event-menu-ai-handler.js';

const env = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_SERVICE_ROLE_KEY: 'srv',
  ANTHROPIC_API_KEY: 'a',
};
const STORE = '22222222-2222-2222-2222-222222222222';
const PHOTO = 'A'.repeat(400);
const TEXT = 'Starter: tuna tartare\nMain: wagyu (12 portions)\nDessert: mango sticky rice';
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
const req = (body: unknown, token: string | null = 'user-token-abcdefghijkl') =>
  new Request('https://x.test/api/stock/event-menu-draft', {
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
      usage: { inputTokens: 700, outputTokens: 90 },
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
const ANSWER =
  'ok {"courses":[{"course":"Starter","dishes":[{"name":"tuna tartare","portions":null}]},{"course":"Main","dishes":[{"name":"wagyu","portions":12,"price":3500},{"name":""}]},{"course":"Dessert","dishes":[{"name":"mango sticky rice","portions":1.5}]}]}';

describe('event menu draft endpoint (round 4, part 2)', () => {
  it('needs the person to plan events (stock.manage) in that shop', async () => {
    const { a, map } = adapters(ANSWER);
    const r = await eventMenuDraftResponse(req({ store_id: STORE, text: TEXT }), env, {
      fetchImpl: net(false),
      adapters: map,
    });
    expect(r.status).toBe(403);
    const r2 = await eventMenuDraftResponse(req({ store_id: STORE, text: TEXT }, null), env, {
      fetchImpl: net(true),
      adapters: map,
    });
    expect(r2.status).toBe(403);
    expect(a.call).not.toHaveBeenCalled();
  });

  it('refuses a request without a usable text or picture', async () => {
    const { map } = adapters(ANSWER);
    for (const body of [
      { store_id: STORE },
      { store_id: STORE, text: 'ab' },
      { store_id: STORE, text: 'x'.repeat(6001) },
      { store_id: STORE, mime: 'image/gif', data: PHOTO },
      { store_id: STORE, mime: 'image/png', data: 'abc' },
      { store_id: STORE, mime: 'image/png', data: 'A'.repeat(600_000) },
      { store_id: 'nope', text: TEXT },
    ]) {
      const r = await eventMenuDraftResponse(req(body), env, {
        fetchImpl: net(true),
        adapters: map,
      });
      expect(r.status).toBe(422);
    }
  });

  it('returns only the checked courses and dishes from the text, never a price', async () => {
    const { a, map } = adapters(ANSWER);
    const f = net(true);
    const r = await eventMenuDraftResponse(req({ store_id: STORE, text: TEXT }), env, {
      fetchImpl: f,
      adapters: map,
    });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      available: true,
      lines: [
        { course: 'Starter', name: 'tuna tartare', portions: null },
        { course: 'Main', name: 'wagyu', portions: 12 },
        { course: 'Dessert', name: 'mango sticky rice', portions: null },
      ],
    });
    const sent = (a.call as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
      prompt: string;
      images?: unknown[];
    };
    expect(sent.prompt).toContain('tuna tartare');
    expect(sent.images).toBeUndefined();
    const calls = f.mock.calls as unknown as [unknown, RequestInit | undefined][];
    const log = calls.find((c) => String(c[0]).includes('log_ai_usage'));
    expect(String(log?.[1]?.body ?? '')).toContain('event_menu_draft');
    expect(String(log?.[1]?.body ?? '')).not.toContain('tuna');
  });

  it('sends a photo once (with the chef note) and never logs it', async () => {
    const { a, map } = adapters(ANSWER);
    const f = net(true);
    const r = await eventMenuDraftResponse(
      req({ store_id: STORE, mime: 'image/jpeg', data: PHOTO, text: 'page 2' }),
      env,
      { fetchImpl: f, adapters: map },
    );
    expect(r.status).toBe(200);
    const sent = (a.call as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
      prompt: string;
      images: unknown[];
    };
    expect(sent.images).toEqual([{ mime: 'image/jpeg', data: PHOTO }]);
    expect(sent.prompt).toContain('page 2');
    const calls = f.mock.calls as unknown as [unknown, RequestInit | undefined][];
    const log = calls.find((c) => String(c[0]).includes('log_ai_usage'));
    expect(String(log?.[1]?.body ?? '')).not.toContain(PHOTO);
  });

  it('says so when there is no AI key, and fails cleanly on nonsense', async () => {
    const { map } = adapters('no json here');
    const off = await eventMenuDraftResponse(
      req({ store_id: STORE, text: TEXT }),
      { ...env, ANTHROPIC_API_KEY: '' },
      { fetchImpl: net(true), adapters: map },
    );
    expect(await off.json()).toEqual({ available: false });
    const bad = await eventMenuDraftResponse(req({ store_id: STORE, text: TEXT }), env, {
      fetchImpl: net(true),
      adapters: map,
    });
    expect(bad.status).toBe(502);
  });
});
