// Vercel Function for fridge / freezer sensors (module `fridge.log`, migration 106; the fridge's sensor key is the only key):
//   POST /api/fridge/reading   Authorization: Bearer <64 hex>   { "temp_c": 3.6 }  (or { "temp_t": 36 } in tenths of a degree)
//   → 200 { ok: true, id, out_of_range, alerted } | 200 { ok: true, skipped: true } (one reading a minute is stored)
//   → 401 unauthorized · 409 off (the shop switched the fridge log off) · 422 invalid · 429 rate_limited
// Every rule (the key, the module, the range, whether this reading alerts) lives in `fridge_sensor_reading`.
import { createRateLimiter } from './line.js';
import { readServerEnv } from './env.js';
import { clientKey, jsonObject, rpc } from './guest-extras-handler.js';

type Env = Record<string, string | undefined>;
export type FridgeDeps = { fetchImpl?: typeof fetch };
const HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });
const allowIp = createRateLimiter(300, 60_000);
const allowKey = createRateLimiter(20, 60_000);

/** The reading in tenths of a degree, from `temp_t` (whole tenths) or `temp_c` (degrees, one decimal), or null. */
export function sensorTenths(b: Record<string, unknown> | null): number | null {
  if (!b) return null;
  const t = b.temp_t;
  if (typeof t === 'number' && Number.isInteger(t)) return t >= -600 && t <= 2000 ? t : null;
  const c = typeof b.temp_c === 'string' ? Number(b.temp_c) : b.temp_c;
  if (typeof c !== 'number' || !Number.isFinite(c)) return null;
  const n = Math.round(c * 10);
  return n >= -600 && n <= 2000 ? n : null;
}

export async function fridgeReadingResponse(
  request: Request,
  env: Env = process.env,
  deps: FridgeDeps = {},
): Promise<Response> {
  if (request.method !== 'POST') return reply({ ok: false, error: 'method_not_allowed' }, 405);
  const f = deps.fetchImpl ?? fetch;
  try {
    const key = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!key) return reply({ ok: false, error: 'unauthorized' }, 401);
    if (!allowIp(`fridge:${clientKey(request)}`) || !allowKey(`fridge-key:${key}`))
      return reply({ ok: false, error: 'rate_limited' }, 429);
    const temp = sensorTenths(await jsonObject(request, 500));
    if (temp === null) return reply({ ok: false, error: 'invalid' }, 422);
    const { supabaseUrl, serviceRoleKey } = readServerEnv(env);
    const r = await rpc(f, supabaseUrl, serviceRoleKey, 'fridge_sensor_reading', {
      p_key: key,
      p_temp_t: temp,
    });
    if (!r.ok) return reply({ ok: false, error: 'server_error' }, 502);
    const o = (r.data && typeof r.data === 'object' ? r.data : {}) as Record<string, unknown>;
    if (o.ok === true) return reply(o);
    const error = typeof o.error === 'string' ? o.error : 'invalid';
    return reply(
      { ok: false, error },
      error === 'unauthorized' ? 401 : error === 'off' ? 409 : 422,
    );
  } catch {
    return reply({ ok: false, error: 'server_error' }, 502);
  }
}
