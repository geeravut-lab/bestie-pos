import { beforeEach, describe, expect, it } from 'vitest';
import {
  barcodeLookupResponse,
  clearBarcodeCache,
  GS1TH_BASE,
  OFF_BASE,
} from './barcode-lookup-handler.js';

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

describe('GS1 Thailand (switched on by the platform administrator)', () => {
  const TH = 'น้ำมะพร้าว';
  const routes = (gs1On: boolean, off: () => Response, gs1: () => Response) => (u: string) =>
    u.includes('can_manage_stock')
      ? json(true)
      : u.includes('/platform_settings?')
        ? json([{ barcode_sources: gs1On ? { gs1th: { on: true } } : {} }])
        : u.startsWith(OFF_BASE)
          ? off()
          : u.startsWith(GS1TH_BASE)
            ? gs1()
            : json([]);
  const gs1Row = () =>
    json([
      {
        gtin_no: '8850161160851',
        product_name_th: TH,
        brand_name_th: 'Cocomax',
        net_weight: 350,
        net_weight_unit: 'ml',
      },
    ]);

  it('is not asked while switched off', async () => {
    const { f, calls } = fake(routes(false, () => json({}, 404), gs1Row));
    expect(
      await (await barcodeLookupResponse(req('8850161160851'), ENV, { fetchImpl: f })).json(),
    ).toEqual({ found: false });
    expect(calls.some((c) => c.url.startsWith(GS1TH_BASE))).toBe(false);
  });

  it('fills what Open Food Facts lacks, sends only the code, reads the switch with the service key, credits both', async () => {
    const { f, calls } = fake(
      routes(true, () => json({ status: 1, product: { product_name: 'Coconut water' } }), gs1Row),
    );
    const r = await (
      await barcodeLookupResponse(req('8850161160851'), ENV, { fetchImpl: f })
    ).json();
    expect(r.product).toEqual({
      source: 'off',
      name: { th: TH, en: 'Coconut water' },
      brand: 'Cocomax',
      unit: 'ml',
      packQty: 350,
      credits: ['off', 'gs1th'],
    });
    const g = calls.find((c) => c.url.startsWith(GS1TH_BASE))!;
    expect(g.url).toBe(`${GS1TH_BASE}/catalog/Product/Search?keyword=8850161160851`);
    const sw = calls.find((c) => c.url.includes('/platform_settings?'))!;
    expect((sw.init!.headers as Record<string, string>).Authorization).toBe('Bearer svc');
  });

  it('answers alone when Open Food Facts is down; only Thai codes are asked', async () => {
    const { f, calls } = fake(routes(true, () => json({}, 503), gs1Row));
    const r = await (
      await barcodeLookupResponse(req('8850161160851'), ENV, { fetchImpl: f })
    ).json();
    expect(r.product).toMatchObject({ source: 'gs1th', credits: ['gs1th'], packQty: 350 });
    await barcodeLookupResponse(req('4901234567894'), ENV, { fetchImpl: f });
    expect(calls.filter((c) => c.url.startsWith(GS1TH_BASE))).toHaveLength(1);
  });

  it('both down = source unavailable; GS1 down alone still gives the Open Food Facts answer', async () => {
    const down = fake(
      routes(
        true,
        () => json({}, 503),
        () => json({}, 500),
      ),
    );
    expect(
      await (await barcodeLookupResponse(req('8850161160851'), ENV, { fetchImpl: down.f })).json(),
    ).toEqual({
      found: false,
      error: 'source_unavailable',
    });
    clearBarcodeCache();
    const half = fake(
      routes(
        true,
        () => json({ status: 1, product: { product_name: 'Coconut water', quantity: '330 ml' } }),
        () => json({}, 500),
      ),
    );
    const r = await (
      await barcodeLookupResponse(req('8850161160851'), ENV, { fetchImpl: half.f })
    ).json();
    expect(r.product).toMatchObject({ source: 'off', packQty: 330, credits: ['off'] });
  });
});
