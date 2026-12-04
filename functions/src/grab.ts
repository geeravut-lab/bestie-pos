// Delivery partner adapter (restaurant ops round 6, item 22): GrabFood's Partner API, behind a provider-neutral interface like the
// PMS adapters (functions/src/pms.ts). Written from GrabFood's PUBLIC partner documentation (OAuth 2.0 client credentials, the
// "submit order" push and the order-state calls) and unit-tested with a fake HTTP client only.
// NOT wired to the till and NOT run against Grab: the API needs a partner agreement with Grab and credentials issued for the shop.
// When a shop has them: check every path and field name below against Grab's current documentation, run it in Grab's staging
// environment, then route Grab's pushed orders through `toIntake` into the existing intake (`delivery_intake`, docs/DELIVERY.md).
// No fallback: an unknown or unconfigured provider is "none".
type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

/** One line of the body `/api/delivery/intake` takes (docs/DELIVERY.md). */
export type IntakeLine = ({ item_id: string } | { sku: string } | { barcode: string }) & {
  quantity: number;
  note?: string;
};
export type IntakeOrder = {
  ref: string;
  name?: string;
  phone?: string;
  address?: string;
  note?: string;
  items: IntakeLine[];
};

export interface DeliveryPartnerAdapter {
  readonly name: 'grab';
  /** the platform's pushed order → the intake body, or null when it is not an order Bestie can take (pure) */
  toIntake(payload: unknown): IntakeOrder | null;
  /** accept or reject an order the platform pushed */
  setOrderState(
    orderId: string,
    state: 'accepted' | 'rejected',
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  /** the food is ready for the rider */
  markReady(orderId: string): Promise<{ ok: true } | { ok: false; error: string }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

/**
 * A GrabFood "submit order" payload → the intake body. Grab sends the partner's own item ids (what the menu sync used): a Bestie
 * menu item id (uuid) is sent as `item_id`, anything else as the shop's SKU. Prices are NOT taken from Grab: the intake prices every
 * line from the menu's delivery price, so a changed price on Grab can never change what the shop's receipt says.
 */
export function grabToIntake(payload: unknown): IntakeOrder | null {
  const p = obj(payload);
  const ref = (str(p.shortOrderNumber) || str(p.orderID)).slice(0, 60);
  const items = Array.isArray(p.items) ? p.items.map(obj) : [];
  if (!ref || items.length === 0 || items.length > 40) return null;
  const lines: IntakeOrder['items'] = [];
  for (const it of items) {
    const id = str(it.id) || str(it.partnerItemID);
    const quantity = typeof it.quantity === 'number' ? it.quantity : Number(it.quantity);
    if (!id || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return null;
    const note = str(it.specifications).slice(0, 200);
    lines.push({
      ...(UUID.test(id) ? { item_id: id } : { sku: id.slice(0, 40) }),
      quantity,
      ...(note ? { note } : {}),
    });
  }
  const receiver = obj(p.receiver);
  const address = obj(receiver.address);
  const out: IntakeOrder = { ref, items: lines };
  const name = str(receiver.name).slice(0, 80);
  const phone = str(receiver.phones).slice(0, 30);
  const addr = str(address.address).slice(0, 200);
  const note = str(p.orderNote ?? p.note).slice(0, 200);
  if (name) out.name = name;
  if (phone) out.phone = phone;
  if (addr) out.address = addr;
  if (note) out.note = note;
  return out;
}

export function grabAdapter(
  env: Env,
  f: Fetch = fetch,
  now: () => number = Date.now,
): DeliveryPartnerAdapter | null {
  const id = env.GRAB_CLIENT_ID?.trim();
  const secret = env.GRAB_CLIENT_SECRET?.trim();
  const base = (env.GRAB_BASE_URL ?? 'https://partner-api.grab.com/grabfood').replace(/\/+$/, '');
  const authUrl = env.GRAB_AUTH_URL ?? 'https://api.grab.com/grabid/v1/oauth2/token';
  if (!id || !secret || !base.startsWith('https://') || !authUrl.startsWith('https://'))
    return null;
  let token: { value: string; until: number } | null = null;
  const bearer = async (): Promise<string> => {
    if (token && token.until > now() + 60_000) return token.value;
    const r = await f(authUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: id,
        client_secret: secret,
        grant_type: 'client_credentials',
        scope: 'food.partner_api',
      }),
    });
    const j = obj(await r.json().catch(() => ({})));
    const value = str(j.access_token);
    if (!r.ok || !value) throw new Error(`grab auth ${r.status}`);
    const ttl = typeof j.expires_in === 'number' ? j.expires_in : 600;
    token = { value, until: now() + ttl * 1000 };
    return value;
  };
  const post = async (path: string, body: Record<string, unknown>) => {
    try {
      const r = await f(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await bearer()}` },
        body: JSON.stringify(body),
      });
      if (r.ok) return { ok: true as const };
      const j = obj(await r.json().catch(() => ({})));
      return { ok: false as const, error: str(j.message) || `grab ${r.status}` };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : 'grab' };
    }
  };
  return {
    name: 'grab',
    toIntake: grabToIntake,
    setOrderState: (orderId, state) =>
      post('/partner/v1/order/prepare', {
        orderID: orderId,
        toState: state === 'accepted' ? 'Accepted' : 'Rejected',
      }),
    markReady: (orderId) => post('/partner/v1/orders/mark', { orderID: orderId, markStatus: 1 }),
  };
}

/** The configured delivery partner (`DELIVERY_PARTNER` = grab); anything else is none. */
export function deliveryPartnerFromEnv(
  env: Env = process.env,
  f: Fetch = fetch,
): DeliveryPartnerAdapter | null {
  if (env.DELIVERY_PARTNER === 'grab') return grabAdapter(env, f);
  return null;
}
