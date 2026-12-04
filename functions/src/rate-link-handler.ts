// Vercel Functions for the rating link per paid bill (migration 115). A kiosk is a shared screen and an online order has no table,
// so their customers rate through a link of their own; the token in the link is the only key (only its hash is kept).
//   GET  /api/guest/order-status?t=<page token>&o=<order id>  → the order this kiosk / online-order page placed (state, lines, may rate?)
//   POST /api/guest/order-status { t, o }                     → { token, expires_at } a rating link once that order is paid
//   GET  /api/guest/rate?r=<rating token>                     → { enabled, expired, store_name, number, expires_at, lines }
//   POST /api/guest/rate { r, ratings: [{ line_id, rating, comment? }] } → { saved, skipped }
// The database decides everything (which page placed which order, paid, 24 hours, the shop's guest-stars switch, the limits).
import { readServerEnv } from './env.js';
import { clientKey, jsonObject, rpc } from './guest-extras-handler.js';
import { wire } from './guest-wire.js';
import { createRateLimiter } from './line.js';
import {
  parseGuestOrderStatus,
  parseRateLink,
  parseRatingLinkAnswer,
} from '../../packages/core/src/rateLink.js';

type Env = Record<string, string | undefined>;
const HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });
const PAGE_TOKEN = /^[0-9a-f]{24,64}$/;
const RATE_TOKEN = /^[0-9a-f]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// a kiosk / online-order page asks every few seconds while its order is on screen; a whole shop shares one Wi-Fi address
const allowStatus = createRateLimiter(600, 60_000);
const allowMint = createRateLimiter(20, 60_000);
const allowRead = createRateLimiter(120, 60_000);
const allowRate = createRateLimiter(10, 60_000);

export type RateLinkDeps = { fetchImpl?: typeof fetch };

/** GET: the order a kiosk / online-order page placed; POST: a rating link for it once it is paid. */
export async function guestOrderStatusResponse(
  request: Request,
  env: Env = process.env,
  deps: RateLinkDeps = {},
): Promise<Response> {
  const f = deps.fetchImpl ?? fetch;
  if (request.method === 'GET') {
    if (!allowStatus(`os:${clientKey(request)}`)) return reply({ error: 'rate_limited' }, 429);
    const url = new URL(request.url);
    const token = url.searchParams.get('t') ?? '';
    const order = url.searchParams.get('o') ?? '';
    if (!PAGE_TOKEN.test(token) || !UUID.test(order)) return reply({ error: 'invalid' }, 422);
    try {
      const { supabaseUrl, serviceRoleKey } = readServerEnv(env);
      const r = await rpc(f, supabaseUrl, serviceRoleKey, 'guest_order_status', {
        p_token: token,
        p_order: order,
      });
      if (!r.ok) return reply({ error: 'server_error' }, 502);
      const parsed = parseGuestOrderStatus(r.data);
      if (!parsed) return reply({ error: 'not_found' }, 404);
      // checked with the page's own parser, sent in the database's shape (the page parses it again)
      return reply(wire(parsed, r.data));
    } catch {
      return reply({ error: 'server_error' }, 502);
    }
  }
  if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405);
  if (!allowMint(`osm:${clientKey(request)}`)) return reply({ error: 'rate_limited' }, 429);
  const b = await jsonObject(request, 1_000);
  if (
    !b ||
    typeof b.t !== 'string' ||
    !PAGE_TOKEN.test(b.t) ||
    typeof b.o !== 'string' ||
    !UUID.test(b.o)
  )
    return reply({ error: 'invalid' }, 422);
  try {
    const { supabaseUrl, serviceRoleKey } = readServerEnv(env);
    const r = await rpc(f, supabaseUrl, serviceRoleKey, 'guest_order_rate_link', {
      p_token: b.t,
      p_order: b.o,
    });
    if (r.ok) {
      const link = parseRatingLinkAnswer(r.data);
      return link ? reply(wire(link, r.data)) : reply({ error: 'server_error' }, 502);
    }
    if (r.code === 'P0002') return reply({ error: 'not_found' }, 404);
    if (r.code === '0A000') return reply({ error: 'off' }, 403);
    if (r.code === '55000') return reply({ error: 'not_open' }, 409);
    if (r.code === '54000') return reply({ error: 'too_many' }, 429);
    return reply({ error: 'server_error' }, 502);
  } catch {
    return reply({ error: 'server_error' }, 502);
  }
}

type Rating = { line_id: string; rating: number; comment?: string | null };
const isRating = (x: unknown): x is Rating =>
  !!x &&
  typeof x === 'object' &&
  typeof (x as Rating).line_id === 'string' &&
  UUID.test((x as Rating).line_id) &&
  Number.isInteger((x as Rating).rating) &&
  (x as Rating).rating >= 1 &&
  (x as Rating).rating <= 5 &&
  ((x as Rating).comment === undefined ||
    (x as Rating).comment === null ||
    typeof (x as Rating).comment === 'string');

/** GET lists the bill's dishes behind a rating link; POST saves the stars. */
export async function guestRateLinkResponse(
  request: Request,
  env: Env = process.env,
  deps: RateLinkDeps = {},
): Promise<Response> {
  const f = deps.fetchImpl ?? fetch;
  if (request.method === 'GET') {
    if (!allowRead(`rl:${clientKey(request)}`)) return reply({ error: 'rate_limited' }, 429);
    const token = new URL(request.url).searchParams.get('r') ?? '';
    if (!RATE_TOKEN.test(token)) return reply({ error: 'not_found' }, 404);
    try {
      const { supabaseUrl, serviceRoleKey } = readServerEnv(env);
      const r = await rpc(f, supabaseUrl, serviceRoleKey, 'guest_rate_link_lines', {
        p_token: token,
      });
      if (!r.ok) return reply({ error: 'server_error' }, 502);
      const parsed = parseRateLink(r.data);
      if (!parsed) return reply({ error: 'not_found' }, 404);
      return reply(wire(parsed, r.data));
    } catch {
      return reply({ error: 'server_error' }, 502);
    }
  }
  if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405);
  if (!allowRate(`rl-post:${clientKey(request)}`)) return reply({ error: 'rate_limited' }, 429);
  const b = await jsonObject(request, 12_000);
  const ratings = b && Array.isArray(b.ratings) ? (b.ratings as unknown[]) : null;
  if (
    !b ||
    typeof b.r !== 'string' ||
    !RATE_TOKEN.test(b.r) ||
    !ratings ||
    ratings.length < 1 ||
    ratings.length > 30 ||
    !ratings.every(isRating)
  )
    return reply({ error: 'invalid' }, 422);
  try {
    const { supabaseUrl, serviceRoleKey } = readServerEnv(env);
    const r = await rpc(f, supabaseUrl, serviceRoleKey, 'guest_rate_link_dishes', {
      p_token: b.r,
      p: {
        ratings: (ratings as Rating[]).map((x) => ({
          line_id: x.line_id,
          rating: x.rating,
          comment: typeof x.comment === 'string' ? x.comment.slice(0, 200) : null,
        })),
      },
    });
    if (r.ok) {
      const d = (r.data && typeof r.data === 'object' ? r.data : {}) as {
        saved?: unknown;
        skipped?: unknown;
      };
      return reply({
        saved: typeof d.saved === 'number' ? d.saved : 0,
        skipped: typeof d.skipped === 'number' ? d.skipped : 0,
      });
    }
    if (r.code === 'P0002') return reply({ error: 'not_found' }, 404);
    if (r.code === '55000') return reply({ error: 'expired' }, 410);
    if (r.code === '0A000') return reply({ error: 'off' }, 403);
    if (r.code === '53400') return reply({ error: 'too_many' }, 429);
    if (r.code === '22023') return reply({ error: 'invalid' }, 422);
    return reply({ error: 'server_error' }, 502);
  } catch {
    return reply({ error: 'server_error' }, 502);
  }
}
