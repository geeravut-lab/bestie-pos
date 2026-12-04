// GET /api/stock/barcode?store=<uuid>&code=<barcode> — fill the "Add a stock item" form from a product barcode
// (owner order 4 Dec 2026). The person's own token decides who may ask (can_manage_stock); the answer is a DRAFT the
// person checks: nothing is saved here. Order: the business's own stock items / packs (any shop the person can read),
// then Open Food Facts (open data, ODbL; the page credits it). Prices never come from outside.
import { isGtin, parseOffProduct } from '../../packages/core/src/barcodeLookup.js';
import type { BarcodeProduct } from '../../packages/core/src/barcodeLookup.js';
import { normalizeBarcode } from '../../packages/core/src/stock.js';
import { readServerEnv } from './env.js';
import { createRateLimiter } from './line.js';

type Env = Record<string, string | undefined>;
const HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNITS = new Set(['g', 'ml', 'pcs']);
const allow = createRateLimiter(30, 60_000);
/** Open Food Facts answers are kept an hour (they change rarely; the database asks for gentle use). */
const offCache = new Map<string, { at: number; product: BarcodeProduct | null }>();
const OFF_TTL = 3_600_000;
export const OFF_BASE = 'https://world.openfoodfacts.org';
const OFF_FIELDS =
  'product_name,product_name_th,product_name_en,generic_name,generic_name_th,generic_name_en,brands,quantity,product_quantity,product_quantity_unit';

export type BarcodeDeps = { fetchImpl?: typeof fetch; now?: () => number };

export function clearBarcodeCache() {
  offCache.clear();
}

async function fromOrg(
  f: typeof fetch,
  url: string,
  headers: Record<string, string>,
  code: string,
): Promise<BarcodeProduct | null> {
  const enc = encodeURIComponent(code);
  const items = await f(
    `${url}/rest/v1/stock_items?select=name,unit&barcode=ilike.${enc}&deleted_at=is.null&limit=1`,
    { headers },
  ).catch(() => null);
  const row = items?.ok
    ? ((await items.json().catch(() => [])) as Array<Record<string, unknown>>)[0]
    : undefined;
  if (row && row.name && typeof row.unit === 'string' && UNITS.has(row.unit))
    return {
      source: 'org',
      name: row.name as BarcodeProduct['name'],
      brand: null,
      unit: row.unit as 'g',
      packQty: null,
    };
  const packs = await f(
    `${url}/rest/v1/stock_packs?select=qty,stock_items(name,unit)&barcode=ilike.${enc}&active=is.true&limit=1`,
    { headers },
  ).catch(() => null);
  const p = packs?.ok
    ? ((await packs.json().catch(() => [])) as Array<Record<string, unknown>>)[0]
    : undefined;
  const it = p?.stock_items as Record<string, unknown> | undefined;
  if (p && it?.name && typeof it.unit === 'string' && UNITS.has(it.unit))
    return {
      source: 'org',
      name: it.name as BarcodeProduct['name'],
      brand: null,
      unit: it.unit as 'g',
      packQty: typeof p.qty === 'number' ? p.qty : null,
    };
  return null;
}

async function fromOff(f: typeof fetch, code: string, now: number): Promise<BarcodeProduct | null> {
  const hit = offCache.get(code);
  if (hit && now - hit.at < OFF_TTL) return hit.product;
  const res = await f(`${OFF_BASE}/api/v2/product/${code}.json?fields=${OFF_FIELDS}`, {
    // Open Food Facts asks every app to name itself; no person or shop data is sent
    headers: {
      'User-Agent': 'BestiePOS/1.0 (+https://bestie-pos.vercel.app)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(6000),
  });
  if (res.status === 404) {
    offCache.set(code, { at: now, product: null });
    return null;
  }
  if (!res.ok) throw new Error('off_unavailable');
  const product = parseOffProduct(await res.json().catch(() => null));
  offCache.set(code, { at: now, product });
  return product;
}

export async function barcodeLookupResponse(
  request: Request,
  env: Env = process.env,
  deps: BarcodeDeps = {},
): Promise<Response> {
  if (request.method !== 'GET') return reply({ error: 'method_not_allowed' }, 405);
  const token = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? null;
  if (!token) return reply({ error: 'forbidden' }, 403);
  const q = new URL(request.url).searchParams;
  const store = q.get('store') ?? '';
  const code = normalizeBarcode(q.get('code') ?? '');
  if (!UUID.test(store) || !code) return reply({ error: 'invalid' }, 422);
  const f = deps.fetchImpl ?? fetch;
  try {
    const { supabaseUrl, serviceRoleKey } = readServerEnv(env);
    const anon = (env.SUPABASE_ANON_KEY ?? env.VITE_SUPABASE_ANON_KEY)?.trim() || serviceRoleKey;
    const headers = { apikey: anon, Authorization: `Bearer ${token}` };
    const can = await f(`${supabaseUrl}/rest/v1/rpc/can_manage_stock`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_store: store }),
    });
    if (!can.ok || (await can.json().catch(() => false)) !== true)
      return reply({ error: 'forbidden' }, 403);
    if (!allow(`bc:${token.slice(-16)}`)) return reply({ error: 'rate_limited' }, 429);
    const own = await fromOrg(f, supabaseUrl, headers, code);
    if (own) return reply({ found: true, product: own });
    if (!isGtin(code)) return reply({ found: false });
    try {
      const off = await fromOff(f, code, (deps.now ?? Date.now)());
      return reply(off ? { found: true, product: off } : { found: false });
    } catch {
      return reply({ found: false, error: 'source_unavailable' });
    }
  } catch {
    return reply({ error: 'server_error' }, 502);
  }
}
