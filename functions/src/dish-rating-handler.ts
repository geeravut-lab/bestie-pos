// Vercel Functions for star ratings per dish on the guest table page (migration 110; the table's token is the only key):
//   GET  /api/guest/dish-rating?t=<token>                                   → { enabled, lines: [{ id, name, quantity, rated }] }
//   POST /api/guest/dish-rating { t, ratings: [{ line_id, rating, comment? }] } → { saved, skipped }
// The database decides which dishes this table may rate (dishes that reached the table, or a bill paid there in the last
// 3 hours), keeps one rating per order line and limits a table to 40 ratings in 10 minutes.
import { readServerEnv } from './env.js';
import { clientKey, jsonObject, rpc } from './guest-extras-handler.js';
import { wire } from './guest-wire.js';
import { createRateLimiter } from './line.js';
import { parseGuestDishLines } from '../../packages/core/src/addonsRatings.js';

type Env = Record<string, string | undefined>;
const HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });
const TOKEN = /^[0-9a-f]{24,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const allowRead = createRateLimiter(120, 60_000);
const allowRate = createRateLimiter(10, 60_000);

export type DishRatingDeps = { fetchImpl?: typeof fetch };

/** GET lists what the table may rate; POST saves the stars. */
export async function guestDishRatingResponse(
  request: Request,
  env: Env = process.env,
  deps: DishRatingDeps = {},
): Promise<Response> {
  const f = deps.fetchImpl ?? fetch;
  if (request.method === 'GET') {
    if (!allowRead(`dr:${clientKey(request)}`)) return reply({ error: 'rate_limited' }, 429);
    const token = new URL(request.url).searchParams.get('t') ?? '';
    if (!TOKEN.test(token)) return reply({ error: 'invalid' }, 422);
    try {
      const { supabaseUrl, serviceRoleKey } = readServerEnv(env);
      const r = await rpc(f, supabaseUrl, serviceRoleKey, 'guest_dish_lines', { p_token: token });
      if (!r.ok) return reply({ error: 'server_error' }, 502);
      if (r.data === null) return reply({ error: 'not_found' }, 404);
      // checked with the page's own parser, sent in the database's shape (the page parses it again)
      return reply(wire(parseGuestDishLines(r.data), r.data));
    } catch {
      return reply({ error: 'server_error' }, 502);
    }
  }
  if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405);
  if (!allowRate(`dr-post:${clientKey(request)}`)) return reply({ error: 'rate_limited' }, 429);
  const b = await jsonObject(request, 12_000);
  const ratings = b && Array.isArray(b.ratings) ? (b.ratings as unknown[]) : null;
  if (
    !b ||
    typeof b.t !== 'string' ||
    !TOKEN.test(b.t) ||
    !ratings ||
    ratings.length < 1 ||
    ratings.length > 30 ||
    !ratings.every(
      (x) =>
        !!x &&
        typeof x === 'object' &&
        typeof (x as { line_id?: unknown }).line_id === 'string' &&
        UUID.test((x as { line_id: string }).line_id) &&
        Number.isInteger((x as { rating?: unknown }).rating) &&
        (x as { rating: number }).rating >= 1 &&
        (x as { rating: number }).rating <= 5 &&
        ((x as { comment?: unknown }).comment === undefined ||
          (x as { comment?: unknown }).comment === null ||
          typeof (x as { comment?: unknown }).comment === 'string'),
    )
  )
    return reply({ error: 'invalid' }, 422);
  try {
    const { supabaseUrl, serviceRoleKey } = readServerEnv(env);
    const r = await rpc(f, supabaseUrl, serviceRoleKey, 'guest_rate_dishes', {
      p_token: b.t,
      p: {
        ratings: ratings.map((x) => {
          const o = x as { line_id: string; rating: number; comment?: string | null };
          return {
            line_id: o.line_id,
            rating: o.rating,
            comment: typeof o.comment === 'string' ? o.comment.slice(0, 200) : null,
          };
        }),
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
    if (r.code === '0A000') return reply({ error: 'off' }, 403);
    if (r.code === '53400') return reply({ error: 'too_many' }, 429);
    if (r.code === '22023') return reply({ error: 'invalid' }, 422);
    return reply({ error: 'server_error' }, 502);
  } catch {
    return reply({ error: 'server_error' }, 502);
  }
}
