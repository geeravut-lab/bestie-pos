// Round 6 server pieces: the fridge sensor door, the portal pushes, the daily pull and the Grab adapter (fake HTTP only).
import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { fridgeReadingResponse, sensorTenths } from './fridge-handler.js';
import { deliveryPartnerFromEnv, grabAdapter, grabToIntake } from './grab.js';
import { deliverPortal } from './portal-deliver.js';
import { publicApiResponse } from './public-api-handler.js';

const env = {
  SUPABASE_URL: 'https://x.supabase.co',
  VITE_SUPABASE_URL: 'https://x.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
};
const KEY = 'b'.repeat(64);
let ip = 0;
type Call = { url: string; body: Record<string, unknown>; headers: Record<string, string> };
const recorder = (
  answer: (url: string, body: Record<string, unknown>) => unknown,
  status = 200,
) => {
  const calls: Call[] = [];
  const f = vi.fn(async (url: unknown, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({
      url: String(url),
      body,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    return Response.json(answer(String(url), body), { status });
  }) as unknown as typeof fetch;
  return { f, calls };
};

describe('fridge sensor door', () => {
  const req = (body: unknown, auth: string | null = `Bearer ${KEY}`, method = 'POST') =>
    new Request('https://x/api/fridge/reading', {
      method,
      headers: {
        'x-forwarded-for': `9.9.9.${(ip += 1)}`,
        ...(auth ? { authorization: auth } : {}),
      },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    });
  it('reads degrees or tenths, nothing else', () => {
    expect(sensorTenths({ temp_c: 3.64 })).toBe(36);
    expect(sensorTenths({ temp_c: '-18.2' })).toBe(-182);
    expect(sensorTenths({ temp_t: 45 })).toBe(45);
    expect(sensorTenths({ temp_t: 4.5 })).toBeNull();
    expect(sensorTenths({ temp_c: 'cold' })).toBeNull();
    expect(sensorTenths({ temp_c: 900 })).toBeNull();
    expect(sensorTenths(null)).toBeNull();
  });
  it('needs a POST with a well-formed key and a temperature', async () => {
    const { f, calls } = recorder(() => ({ ok: true }));
    expect(
      (await fridgeReadingResponse(req({ temp_c: 3 }, null), env, { fetchImpl: f })).status,
    ).toBe(401);
    expect(
      (await fridgeReadingResponse(req({ temp_c: 3 }, 'Bearer abc'), env, { fetchImpl: f })).status,
    ).toBe(401);
    expect(
      (await fridgeReadingResponse(req({}, `Bearer ${KEY}`, 'GET'), env, { fetchImpl: f })).status,
    ).toBe(405);
    expect((await fridgeReadingResponse(req({ temp_c: 'x' }), env, { fetchImpl: f })).status).toBe(
      422,
    );
    expect(calls).toHaveLength(0);
  });
  it('passes the key and the tenths to the database and answers what it says', async () => {
    const { f, calls } = recorder(() => ({
      ok: true,
      id: 'r1',
      out_of_range: true,
      alerted: false,
    }));
    const res = await fridgeReadingResponse(req({ temp_c: 8.1 }), env, { fetchImpl: f });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, out_of_range: true });
    expect(calls[0]!.url).toMatch(/\/rpc\/fridge_sensor_reading$/);
    expect(calls[0]!.body).toEqual({ p_key: KEY, p_temp_t: 81 });
  });
  it('a refused key is 401, a switched-off module 409', async () => {
    const a = recorder(() => ({ ok: false, error: 'unauthorized' }));
    expect((await fridgeReadingResponse(req({ temp_c: 1 }), env, { fetchImpl: a.f })).status).toBe(
      401,
    );
    const b = recorder(() => ({ ok: false, error: 'off' }));
    expect((await fridgeReadingResponse(req({ temp_c: 1 }), env, { fetchImpl: b.f })).status).toBe(
      409,
    );
  });
});

describe('portal pushes', () => {
  const due = [
    {
      id: 'run1',
      url: 'https://hq.example.com/bestie',
      secret: 'whsec_test',
      payload: { event: 'daily.summary', version: 2, data: { bills: 3 } },
    },
    { id: 'run2', url: 'http://inside.local/x', secret: 'whsec_test', payload: {} },
  ];
  it('snapshots hourly, signs each push like a webhook, reports every outcome', async () => {
    const calls: Call[] = [];
    const f = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      calls.push({
        url: u,
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      if (u.endsWith('/rpc/portal_feed_tick')) return Response.json(1);
      if (u.endsWith('/rpc/portal_claim')) return Response.json(due);
      if (u.endsWith('/rpc/portal_report')) return Response.json(null);
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const out = await deliverPortal({
      supabaseUrl: env.SUPABASE_URL,
      serviceRoleKey: 'svc',
      snapshot: true,
      fetchImpl: f,
      now: () => 1_765_000_000_000,
    });
    expect(out).toEqual({ queued: 1, claimed: 2, sent: 1, failed: 1 });
    const push = calls.find((c) => c.url === 'https://hq.example.com/bestie')!;
    const body = JSON.stringify(due[0]!.payload);
    const v1 = createHmac('sha256', 'whsec_test').update(`1765000000.${body}`).digest('hex');
    expect(push.headers['Bestie-Signature']).toBe(`t=1765000000,v1=${v1}`);
    expect(push.headers['Bestie-Event']).toBe('daily.summary');
    // the http:// address is never called; both outcomes are reported
    expect(calls.some((c) => c.url.startsWith('http://inside'))).toBe(false);
    const reports = calls.filter((c) => c.url.endsWith('/rpc/portal_report')).map((c) => c.body);
    expect(reports).toEqual([
      { p_id: 'run1', p_ok: true, p_status: 200 },
      { p_id: 'run2', p_ok: false, p_status: 0 },
    ]);
  });
  it('without the hourly snapshot it only delivers', async () => {
    const { f, calls } = recorder(() => []);
    await deliverPortal({
      supabaseUrl: env.SUPABASE_URL,
      serviceRoleKey: 'svc',
      snapshot: false,
      fetchImpl: f,
    });
    expect(calls.map((c) => c.url.replace(/.*\/rpc\//, ''))).toEqual(['portal_claim']);
  });
});

describe('the daily pull', () => {
  const API = `bk_${'c'.repeat(48)}`;
  const get = (url: string) => new Request(url, { headers: { authorization: `Bearer ${API}` } });
  it('needs the daily scope and a date, and hands the date to the database', async () => {
    const answer = (url: string) =>
      url.endsWith('/api_key_lookup')
        ? { org_id: 'o1', scopes: ['daily'] }
        : [{ version: 1, data: { bills: 2 } }];
    const { f, calls } = recorder(answer);
    const bad = await publicApiResponse(get('https://x/api/v1/daily'), 'daily', env, {
      fetchImpl: f,
    });
    expect(bad.status).toBe(422);
    const ok = await publicApiResponse(
      get('https://x/api/v1/daily?date=2026-12-03'),
      'daily',
      env,
      { fetchImpl: f },
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      date: '2026-12-03',
      shops: [{ version: 1, data: { bills: 2 } }],
      currency: 'THB',
      unit: 'satang',
    });
    expect(calls.at(-1)!.body).toEqual({ p_org: 'o1', p_date: '2026-12-03' });
  });
  it('a key without the scope is forbidden', async () => {
    const { f } = recorder(() => ({ org_id: 'o1', scopes: ['sales', 'menu'] }));
    const res = await publicApiResponse(
      get('https://x/api/v1/daily?date=2026-12-03'),
      'daily',
      env,
      { fetchImpl: f },
    );
    expect(res.status).toBe(403);
  });
});

describe('Grab partner adapter (not wired; fake HTTP only)', () => {
  const submitted = {
    orderID: 'GF-ABC-1',
    shortOrderNumber: 'GF-777',
    receiver: { name: 'Mia', phones: '0812345678', address: { address: 'Bungalow 4, Haad Rin' } },
    items: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        quantity: 2,
        specifications: 'no chilli',
        price: 13000,
      },
      { id: 'TEA-1', quantity: 1 },
    ],
  };
  it('turns a pushed order into the intake body, never taking Grab prices', () => {
    expect(grabToIntake(submitted)).toEqual({
      ref: 'GF-777',
      name: 'Mia',
      phone: '0812345678',
      address: 'Bungalow 4, Haad Rin',
      items: [
        { item_id: '11111111-1111-4111-8111-111111111111', quantity: 2, note: 'no chilli' },
        { sku: 'TEA-1', quantity: 1 },
      ],
    });
  });
  it('refuses what the intake could not take', () => {
    expect(grabToIntake({})).toBeNull();
    expect(grabToIntake({ orderID: 'x', items: [] })).toBeNull();
    expect(grabToIntake({ orderID: 'x', items: [{ id: 'A', quantity: 0 }] })).toBeNull();
    expect(grabToIntake({ orderID: 'x', items: [{ quantity: 1 }] })).toBeNull();
  });
  it('needs its variables and https addresses; no fallback', () => {
    expect(grabAdapter({})).toBeNull();
    expect(
      grabAdapter({ GRAB_CLIENT_ID: 'a', GRAB_CLIENT_SECRET: 'b', GRAB_BASE_URL: 'http://x' }),
    ).toBeNull();
    expect(
      deliveryPartnerFromEnv({
        DELIVERY_PARTNER: 'lineman',
        GRAB_CLIENT_ID: 'a',
        GRAB_CLIENT_SECRET: 'b',
      }),
    ).toBeNull();
    expect(
      deliveryPartnerFromEnv({
        DELIVERY_PARTNER: 'grab',
        GRAB_CLIENT_ID: 'a',
        GRAB_CLIENT_SECRET: 'b',
      })?.name,
    ).toBe('grab');
  });
  it('gets a token once and calls the order-state endpoints with it', async () => {
    const { f, calls } = recorder((url) =>
      url.includes('oauth2/token') ? { access_token: 'tok', expires_in: 3600 } : {},
    );
    const g = grabAdapter({ GRAB_CLIENT_ID: 'id', GRAB_CLIENT_SECRET: 'sec' }, f, () => 0)!;
    expect(await g.setOrderState('GF-ABC-1', 'accepted')).toEqual({ ok: true });
    expect(await g.markReady('GF-ABC-1')).toEqual({ ok: true });
    expect(calls.filter((c) => c.url.includes('oauth2/token'))).toHaveLength(1);
    expect(calls[0]!.body).toMatchObject({ grant_type: 'client_credentials', client_id: 'id' });
    expect(calls[1]).toMatchObject({
      url: 'https://partner-api.grab.com/grabfood/partner/v1/order/prepare',
      body: { orderID: 'GF-ABC-1', toState: 'Accepted' },
    });
    expect(calls[1]!.headers.Authorization).toBe('Bearer tok');
  });
  it('a refusal is an answer, not an exception', async () => {
    const { f } = recorder(
      (url) =>
        url.includes('oauth2/token') ? { access_token: 'tok' } : { message: 'order not found' },
      200,
    );
    const failing = vi.fn(async (url: unknown, init?: RequestInit) =>
      String(url).includes('oauth2')
        ? f(url as string, init)
        : Response.json({ message: 'order not found' }, { status: 404 }),
    ) as unknown as typeof fetch;
    const g = grabAdapter({ GRAB_CLIENT_ID: 'id', GRAB_CLIENT_SECRET: 'sec' }, failing)!;
    expect(await g.setOrderState('X', 'rejected')).toEqual({ ok: false, error: 'order not found' });
  });
});
