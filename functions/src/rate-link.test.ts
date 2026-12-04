import { describe, expect, it, vi } from 'vitest';
import { guestOrderStatusResponse, guestRateLinkResponse } from './rate-link-handler.js';
import {
  parseGuestOrderStatus,
  parseRateLink,
  parseRatingLinkAnswer,
} from '../../packages/core/src/rateLink.js';

const PAGE = 'b'.repeat(32);
const RATE = '0123456789abcdef0123456789abcdef';
const ORDER = '22222222-2222-4222-8222-222222222222';
const LINE = '11111111-1111-4111-8111-111111111111';
const env = {
  SUPABASE_URL: 'https://x.supabase.co',
  VITE_SUPABASE_URL: 'https://x.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
};
const calls: { fn: string; body: Record<string, unknown> }[] = [];
const fakeFetch = (answers: Record<string, unknown> = {}, code?: string) =>
  vi.fn(async (url: unknown, init?: RequestInit) => {
    const fn = /\/rpc\/(\w+)$/.exec(String(url))?.[1] ?? '';
    calls.push({ fn, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (code) return Response.json({ code }, { status: 400 });
    return Response.json(fn in answers ? answers[fn] : null);
  }) as unknown as typeof fetch;
let n = 0;
const req = (path: string, init: RequestInit = {}) =>
  new Request(`https://x${path}`, {
    ...init,
    headers: { 'x-forwarded-for': `9.9.${(n += 1) % 250}.${n}` },
  });
const post = (path: string, body: unknown) =>
  req(path, { method: 'POST', body: JSON.stringify(body) });

describe('/api/guest/order-status', () => {
  const status = {
    order_id: ORDER,
    number: 'KS001',
    status: 'paid',
    rate: true,
    lines: [
      {
        name: { th: 'ชุด' },
        quantity: 1,
        status: 'sent',
        amount: 15000,
        parts: [{ name: { th: 'ข้าว' }, quantity: 1 }],
      },
    ],
  };
  it('sends the database shape the page parses again', async () => {
    const res = await guestOrderStatusResponse(
      req(`/api/guest/order-status?t=${PAGE}&o=${ORDER}`),
      env,
      {
        fetchImpl: fakeFetch({ guest_order_status: status }),
      },
    );
    expect(res.status).toBe(200);
    const s = parseGuestOrderStatus(await res.json())!;
    expect(s.number).toBe('KS001');
    expect(s.rate).toBe(true);
    expect(s.bill.lines[0]!.parts).toEqual([{ name: { th: 'ข้าว' }, quantity: 1 }]);
    expect(calls.at(-1)).toEqual({
      fn: 'guest_order_status',
      body: { p_token: PAGE, p_order: ORDER },
    });
  });
  it('404 when the page did not place that order (or before migration 115), 422 for bad input', async () => {
    expect(
      (
        await guestOrderStatusResponse(req(`/api/guest/order-status?t=${PAGE}&o=${ORDER}`), env, {
          fetchImpl: fakeFetch(),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await guestOrderStatusResponse(req(`/api/guest/order-status?t=zz&o=${ORDER}`), env, {
          fetchImpl: fakeFetch(),
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await guestOrderStatusResponse(req(`/api/guest/order-status?t=${PAGE}&o=nope`), env, {
          fetchImpl: fakeFetch(),
        })
      ).status,
    ).toBe(422);
    // the function does not exist yet (PostgREST answers 404 with PGRST202): a server error, never a crash
    expect(
      (
        await guestOrderStatusResponse(req(`/api/guest/order-status?t=${PAGE}&o=${ORDER}`), env, {
          fetchImpl: fakeFetch({}, 'PGRST202'),
        })
      ).status,
    ).toBe(502);
  });
  it('makes a rating link once the order is paid', async () => {
    const res = await guestOrderStatusResponse(
      post('/api/guest/order-status', { t: PAGE, o: ORDER }),
      env,
      {
        fetchImpl: fakeFetch({
          guest_order_rate_link: { token: RATE, expires_at: '2026-12-05T10:00:00Z' },
        }),
      },
    );
    expect(res.status).toBe(200);
    expect(parseRatingLinkAnswer(await res.json())).toEqual({
      token: RATE,
      expiresAt: '2026-12-05T10:00:00Z',
    });
    for (const [code, http] of [
      ['55000', 409],
      ['0A000', 403],
      ['P0002', 404],
      ['54000', 429],
    ] as const) {
      const r = await guestOrderStatusResponse(
        post('/api/guest/order-status', { t: PAGE, o: ORDER }),
        env,
        {
          fetchImpl: fakeFetch({}, code),
        },
      );
      expect(r.status).toBe(http);
    }
    expect(
      (
        await guestOrderStatusResponse(post('/api/guest/order-status', { t: PAGE }), env, {
          fetchImpl: fakeFetch(),
        })
      ).status,
    ).toBe(422);
  });
});

describe('/api/guest/rate', () => {
  it('lists the bill behind the link in the database shape', async () => {
    const raw = {
      enabled: true,
      expired: false,
      store_name: 'Acme',
      number: 'KS001',
      expires_at: '2026-12-05T10:00:00Z',
      lines: [{ id: LINE, name: { th: 'ชุด' }, quantity: 1, rated: false, parts: [] }],
    };
    const res = await guestRateLinkResponse(req(`/api/guest/rate?r=${RATE}`), env, {
      fetchImpl: fakeFetch({ guest_rate_link_lines: raw }),
    });
    expect(res.status).toBe(200);
    expect(parseRateLink(await res.json())).toMatchObject({
      state: 'open',
      storeName: 'Acme',
      number: 'KS001',
    });
    expect(
      (
        await guestRateLinkResponse(req(`/api/guest/rate?r=${RATE}`), env, {
          fetchImpl: fakeFetch(),
        })
      ).status,
    ).toBe(404);
    expect(
      (await guestRateLinkResponse(req('/api/guest/rate?r=short'), env, { fetchImpl: fakeFetch() }))
        .status,
    ).toBe(404);
  });
  it('saves stars, cuts comments and maps the refusals', async () => {
    const f = fakeFetch({ guest_rate_link_dishes: { saved: 1, skipped: 0 } });
    const res = await guestRateLinkResponse(
      post('/api/guest/rate', {
        r: RATE,
        ratings: [{ line_id: LINE, rating: 5, comment: 'x'.repeat(300) }],
      }),
      env,
      { fetchImpl: f },
    );
    expect(await res.json()).toEqual({ saved: 1, skipped: 0 });
    const sent = calls.at(-1)!.body as { p_token: string; p: { ratings: { comment: string }[] } };
    expect(sent.p_token).toBe(RATE);
    expect(sent.p.ratings[0]!.comment).toHaveLength(200);
    for (const [code, http] of [
      ['55000', 410],
      ['0A000', 403],
      ['P0002', 404],
      ['53400', 429],
    ] as const) {
      const r = await guestRateLinkResponse(
        post('/api/guest/rate', { r: RATE, ratings: [{ line_id: LINE, rating: 4 }] }),
        env,
        { fetchImpl: fakeFetch({}, code) },
      );
      expect(r.status).toBe(http);
    }
    expect(
      (
        await guestRateLinkResponse(
          post('/api/guest/rate', { r: RATE, ratings: [{ line_id: LINE, rating: 6 }] }),
          env,
          {
            fetchImpl: fakeFetch(),
          },
        )
      ).status,
    ).toBe(422);
  });
});
