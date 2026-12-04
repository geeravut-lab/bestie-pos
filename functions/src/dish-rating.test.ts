import { describe, expect, it, vi } from 'vitest';
import { guestDishRatingResponse } from './dish-rating-handler.js';
import { parseGuestDishLines } from '../../packages/core/src/addonsRatings.js';

const TOKEN = 'a'.repeat(32);
const LINE = '11111111-1111-4111-8111-111111111111';
const env = {
  SUPABASE_URL: 'https://x.supabase.co',
  VITE_SUPABASE_URL: 'https://x.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
};
const calls: { fn: string; body: Record<string, unknown> }[] = [];
const fakeFetch = (o: { lines?: unknown; code?: string } = {}) =>
  vi.fn(async (url: unknown, init?: RequestInit) => {
    const fn = /\/rpc\/(\w+)$/.exec(String(url))?.[1] ?? '';
    calls.push({ fn, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (o.code) return Response.json({ code: o.code }, { status: 400 });
    if (fn === 'guest_dish_lines') return Response.json(o.lines === undefined ? null : o.lines);
    if (fn === 'guest_rate_dishes') return Response.json({ saved: 1, skipped: 0 });
    return Response.json(null);
  }) as unknown as typeof fetch;
let n = 0;
const post = (body: unknown) =>
  new Request('https://x/api/guest/dish-rating', {
    method: 'POST',
    headers: { 'x-forwarded-for': `7.7.7.${(n += 1)}` },
    body: JSON.stringify(body),
  });
const get = (q: string) =>
  new Request(`https://x/api/guest/dish-rating?${q}`, {
    headers: { 'x-forwarded-for': `6.6.6.${(n += 1)}` },
  });

describe('GET /api/guest/dish-rating', () => {
  it('sends the database shape the page parses again', async () => {
    const raw = {
      enabled: true,
      lines: [{ id: LINE, name: { th: 'x' }, quantity: 2, rated: false }],
    };
    const res = await guestDishRatingResponse(get(`t=${TOKEN}`), env, {
      fetchImpl: fakeFetch({ lines: raw }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(parseGuestDishLines(body).lines[0]).toEqual({
      id: LINE,
      name: { th: 'x' },
      quantity: 2,
      rated: false,
    });
  });
  it('answers 404 for an unknown table and 422 for a bad token', async () => {
    expect(
      (await guestDishRatingResponse(get(`t=${TOKEN}`), env, { fetchImpl: fakeFetch() })).status,
    ).toBe(404);
    expect(
      (await guestDishRatingResponse(get('t=zz'), env, { fetchImpl: fakeFetch() })).status,
    ).toBe(422);
  });
});

describe('POST /api/guest/dish-rating', () => {
  it('passes the stars on, comments cut to 200', async () => {
    calls.length = 0;
    const res = await guestDishRatingResponse(
      post({ t: TOKEN, ratings: [{ line_id: LINE, rating: 4, comment: 'x'.repeat(300) }] }),
      env,
      { fetchImpl: fakeFetch() },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ saved: 1, skipped: 0 });
    const sent = calls.find((c) => c.fn === 'guest_rate_dishes')!.body as {
      p_token: string;
      p: { ratings: { comment: string }[] };
    };
    expect(sent.p_token).toBe(TOKEN);
    expect(sent.p.ratings[0]!.comment).toHaveLength(200);
  });
  it('refuses bad input before the database', async () => {
    for (const body of [
      { t: TOKEN, ratings: [] },
      { t: TOKEN, ratings: [{ line_id: LINE, rating: 6 }] },
      { t: TOKEN, ratings: [{ line_id: 'nope', rating: 3 }] },
      { t: 'bad', ratings: [{ line_id: LINE, rating: 3 }] },
      { t: TOKEN, ratings: Array.from({ length: 31 }, () => ({ line_id: LINE, rating: 3 })) },
    ]) {
      const res = await guestDishRatingResponse(post(body), env, { fetchImpl: fakeFetch() });
      expect(res.status).toBe(422);
    }
  });
  it('maps the database refusals', async () => {
    const body = { t: TOKEN, ratings: [{ line_id: LINE, rating: 3 }] };
    const status = async (code: string) =>
      (await guestDishRatingResponse(post(body), env, { fetchImpl: fakeFetch({ code }) })).status;
    expect(await status('53400')).toBe(429);
    expect(await status('0A000')).toBe(403);
    expect(await status('P0002')).toBe(404);
    expect(await status('XX000')).toBe(502);
  });
});
