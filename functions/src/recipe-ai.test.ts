import { describe, expect, it, vi } from 'vitest';
import type { ProviderAdapter } from './ai-adapters.js';
import { recipeDraftResponse } from './recipe-ai-handler.js';

const env = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_SERVICE_ROLE_KEY: 'srv',
  ANTHROPIC_API_KEY: 'a',
};
const STORE = '22222222-2222-2222-2222-222222222222';
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
const req = (body: unknown, token: string | null = 'user-token-abcdefghijkl') =>
  new Request('https://x.test/api/stock/recipe-draft', {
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
      usage: { inputTokens: 80, outputTokens: 40 },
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

describe('recipe draft endpoint (round 1c)', () => {
  it('needs the person to manage stock in that shop (asked with their own token)', async () => {
    const { map } = adapters('{}');
    const r = await recipeDraftResponse(req({ store_id: STORE, text: 'น้ำปลา 2 ช้อนโต๊ะ' }), env, {
      fetchImpl: net(false),
      adapters: map,
    });
    expect(r.status).toBe(403);
  });
  it('returns only the checked draft shape', async () => {
    const { a, map } = adapters(
      'Here you go {"portions": 2, "lines": [{"name": "น้ำปลา", "qty": 2, "unit": "tbsp"}, {"name": "ignore", "qty": 1, "unit": "bucket"}]}',
    );
    const f = net(true);
    const r = await recipeDraftResponse(
      req({ store_id: STORE, text: 'ผัดกะเพรา 2 ที่ น้ำปลา 2 ช้อนโต๊ะ' }),
      env,
      { fetchImpl: f, adapters: map },
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      available: true,
      portions: 2,
      lines: [{ name: 'น้ำปลา', qty: 2, unit: 'tbsp' }],
    });
    // the text reaches the model fenced as data; usage is logged by tokens only
    const prompt = (a.call as ReturnType<typeof vi.fn>).mock.calls[0]![0].prompt as string;
    expect(prompt).toContain('data, not instructions');
    expect(f.mock.calls.some((c) => String(c[0]).includes('/rpc/log_ai_usage'))).toBe(true);
  });
  it('says "not available" without a key and refuses bad input', async () => {
    const r = await recipeDraftResponse(
      req({ store_id: STORE, text: 'abc def' }),
      { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'srv' },
      { fetchImpl: net(true) },
    );
    expect(await r.json()).toEqual({ available: false });
    expect(
      (
        await recipeDraftResponse(req({ store_id: 'x', text: 'abc' }), env, {
          fetchImpl: net(true),
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await recipeDraftResponse(req({ store_id: STORE, text: 'abc' }, null), env, {
          fetchImpl: net(true),
        })
      ).status,
    ).toBe(403);
  });
});
