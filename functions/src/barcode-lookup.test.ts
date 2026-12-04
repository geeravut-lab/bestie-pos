import { beforeEach, describe, expect, it } from 'vitest';
import { barcodeLookupResponse, clearBarcodeCache, OFF_BASE } from './barcode-lookup-handler.js';

const ENV = {
  SUPABASE_URL: 'https://db.example',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
  SUPABASE_ANON_KEY: 'anon',
};
const STORE = '11111111-1111-4111-8111-111111111111';
const req = (code: string, token = 'tok-abcdefghijklmnop') =>
  new Request(`https://x/api/stock/barcode?store=${STORE}&code=${code}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

type Call = { url: string; init?: RequestInit };
const fake = (routes: (url: string) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return routes(url);
  }) as typeof fetch;
  return { f, calls };
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

beforeEach(() => clearBarcodeCache());

describe('GET /api/stock/barcode', () => {
  it('refuses without a token or the stock right', async () => {
    const { f } = fake(() => json(false));
    expect(
      (await barcodeLookupResponse(req('8850999220116', ''), ENV, { fetchImpl: f })).status,
    ).toBe(403);
    expect((await barcodeLookupResponse(req('8850999220116'), ENV, { fetchImpl: f })).status).toBe(
      403,
    );
  });

  it('answers from the business first, without asking Open Food Facts', async () => {
    const { f, calls } = fake((u) =>
      u.includes('can_manage_stock')
        ? json(true)
        : u.includes('/stock_items?')
          ? json([{ name: { th: 'น้ำปลา' }, unit: 'ml' }])
          : json([]),
    );
    const r = await (
      await barcodeLookupResponse(req('8850999220116'), ENV, { fetchImpl: f })
    ).json();
    expect(r).toEqual({
      found: true,
      product: { source: 'org', name: { th: 'น้ำปลา' }, brand: null, unit: 'ml', packQty: null },
    });
    expect(calls.some((c) => c.url.startsWith(OFF_BASE))).toBe(false);
    // the person's own token reads the business's rows (RLS decides), never the service key
    expect((calls[1]!.init!.headers as Record<string, string>).Authorization).toBe(
      'Bearer tok-abcdefghijklmnop',
    );
  });

  it('then Open Food Facts for a GTIN, names itself and sends no shop data; caches the answer', async () => {
    const { f, calls } = fake((u) =>
      u.includes('can_manage_stock')
        ? json(true)
        : u.startsWith(OFF_BASE)
          ? json({
              status: 1,
              product: { product_name: 'Coconut milk', quantity: '400 ml', brands: 'Aroy-D' },
            })
          : json([]),
    );
    const r = await (
      await barcodeLookupResponse(req('8851111111111'), ENV, { fetchImpl: f })
    ).json();
    expect(r.product).toMatchObject({ source: 'off', unit: 'ml', packQty: 400, brand: 'Aroy-D' });
    const off = calls.find((c) => c.url.startsWith(OFF_BASE))!;
    expect(off.url).toContain('/api/v2/product/8851111111111.json');
    expect(off.url).not.toContain(STORE);
    expect((off.init!.headers as Record<string, string>)['User-Agent']).toMatch(/^BestiePOS/);
    await barcodeLookupResponse(req('8851111111111'), ENV, { fetchImpl: f });
    expect(calls.filter((c) => c.url.startsWith(OFF_BASE))).toHaveLength(1);
  });

  it('a shop code that is not a GTIN is not sent outside; an outage is "not found", not an error', async () => {
    const { f, calls } = fake((u) =>
      u.includes('can_manage_stock')
        ? json(true)
        : u.startsWith(OFF_BASE)
          ? json({}, 503)
          : json([]),
    );
    expect(
      await (await barcodeLookupResponse(req('SHOP-12'), ENV, { fetchImpl: f })).json(),
    ).toEqual({ found: false });
    expect(calls.some((c) => c.url.startsWith(OFF_BASE))).toBe(false);
    expect(
      await (await barcodeLookupResponse(req('8852222222222'), ENV, { fetchImpl: f })).json(),
    ).toEqual({
      found: false,
      error: 'source_unavailable',
    });
  });

  it('rejects a bad store id or code', async () => {
    const { f } = fake(() => json(true));
    const bad = new Request('https://x/api/stock/barcode?store=nope&code=1', {
      headers: { Authorization: 'Bearer t' },
    });
    expect((await barcodeLookupResponse(bad, ENV, { fetchImpl: f })).status).toBe(422);
  });
});
