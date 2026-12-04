import { parseGuestBill, parseGuestMenu } from '@bestie/core';
import type { CartLine, GuestBill, GuestMenu } from '@bestie/core';
import {
  orderPayload,
  parseFilter,
  parseGuestDishLines,
  parseGuestOrderStatus,
  parseInfoCards,
  parseRateLink,
  parseRatingLinkAnswer,
} from '@bestie/core';
import type {
  DietFilter,
  GuestDishLines,
  GuestOrderStatus,
  InfoCard,
  RateLinkPage,
} from '@bestie/core';

export type GuestPayInfo = {
  enabled: boolean;
  total: number;
  pointsDiscount: number;
  unconfirmed: boolean;
  live: { attemptId: string; amount: number; qrImageUrl: string } | null;
};

export type GuestTable = {
  pay: GuestPayInfo;
  storeName: string;
  tableName: string;
  autoSend: boolean;
  /** A self-order kiosk (module `kiosk`): every order is its own bill with a queue number, paid at the counter. */
  kiosk: boolean;
  /** table | kiosk | web (order food online: asks for a name and a phone) | info (concierge page, no ordering). */
  kind: 'table' | 'kiosk' | 'web' | 'info';
  /** The shop switched the food assistant on (module ai.guest). The filter buttons work without it. */
  ai: boolean;
  menu: GuestMenu;
  bill: GuestBill;
};

/** Why a call failed, in the words of the dictionary (`gsErr_<code>` / the not-found and off pages). */
export type GuestFailure =
  | 'not_found'
  | 'ordering_off'
  | 'unavailable'
  | 'too_many'
  | 'invalid'
  | 'rate_limited'
  | 'bill_locked'
  | 'pay_off'
  | 'unconfirmed'
  | 'attempt_pending'
  | 'provider_error'
  | 'empty'
  | 'failed';

export type GuestLoad =
  | { ok: true; data: GuestTable }
  | { ok: false; reason: GuestFailure; storeName?: string; tableName?: string };

const KNOWN: readonly GuestFailure[] = [
  'not_found',
  'ordering_off',
  'unavailable',
  'too_many',
  'invalid',
  'rate_limited',
  'bill_locked',
  'pay_off',
  'unconfirmed',
  'attempt_pending',
  'provider_error',
  'empty',
];
const reasonOf = (v: unknown): GuestFailure => KNOWN.find((k) => k === v) ?? 'failed';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const nameOf = (v: unknown): string => {
  const n = obj(v).name;
  return typeof n === 'string' ? n : '';
};

function parsePay(raw: unknown): GuestPayInfo {
  const p = obj(raw);
  const live = obj(p.live);
  return {
    enabled: p.enabled === true,
    total: typeof p.total === 'number' ? Math.round(p.total) : 0,
    pointsDiscount: typeof p.pointsDiscount === 'number' ? Math.round(p.pointsDiscount) : 0,
    unconfirmed: p.unconfirmed === true,
    live:
      typeof live.attemptId === 'string' && typeof live.qrImageUrl === 'string'
        ? {
            attemptId: live.attemptId,
            amount: typeof live.amount === 'number' ? live.amount : 0,
            qrImageUrl: live.qrImageUrl,
          }
        : null,
  };
}

export async function loadGuestTable(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GuestLoad> {
  try {
    const res = await fetchImpl(`/api/guest/menu?t=${encodeURIComponent(token)}`, {
      cache: 'no-store',
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        reason: reasonOf(obj(body).error),
        storeName: nameOf(obj(body).store) || undefined,
        tableName: nameOf(obj(body).table) || undefined,
      };
    }
    const b = obj(body);
    return {
      ok: true,
      data: {
        storeName: nameOf(b.store),
        tableName: nameOf(b.table),
        autoSend: b.autoSend === true,
        kiosk: b.kiosk === true,
        kind: b.kind === 'kiosk' || b.kind === 'web' || b.kind === 'info' ? b.kind : 'table',
        ai: b.ai === true,
        menu: parseGuestMenu(b.menu),
        bill: parseGuestBill(b.bill),
        pay: parsePay(b.pay),
      },
    };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

export type PlacedOrder = {
  /** the bill the order went onto ('' when the server did not say) */
  orderId: string;
  number: string;
  lines: number;
  status: 'sent' | 'waiting';
};

export async function placeGuestOrder(
  token: string,
  clientId: string,
  cart: readonly CartLine[],
  fetchImpl: typeof fetch = fetch,
  contact?: { name: string; phone: string },
): Promise<{ ok: true; order: PlacedOrder } | { ok: false; reason: GuestFailure }> {
  try {
    const res = await fetchImpl('/api/guest/order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...orderPayload(token, clientId, cart),
        ...(contact ? { contact } : {}),
      }),
    });
    const body = obj(await res.json().catch(() => null));
    if (!res.ok) return { ok: false, reason: reasonOf(body.error) };
    return {
      ok: true,
      order: {
        orderId: typeof body.order_id === 'string' ? body.order_id : '',
        number: typeof body.number === 'string' ? body.number : '',
        lines: typeof body.lines === 'number' ? body.lines : 0,
        status: body.status === 'sent' ? 'sent' : 'waiting',
      },
    };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

export type GuestCharge = { attemptId: string; amount: number; qrImageUrl: string };

/** Ask the server for a PromptPay QR for the table's bill. The amount is the server's, not ours. */
export async function startGuestPayment(
  token: string,
  lang: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; charge: GuestCharge } | { ok: false; reason: GuestFailure }> {
  try {
    const res = await fetchImpl('/api/guest/pay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, lang: lang === 'th' ? 'th' : 'en' }),
    });
    const b = obj(await res.json().catch(() => null));
    if (!res.ok) return { ok: false, reason: reasonOf(b.error) };
    if (typeof b.attempt_id !== 'string' || typeof b.qr_image_url !== 'string')
      return { ok: false, reason: 'provider_error' };
    return {
      ok: true,
      charge: {
        attemptId: b.attempt_id,
        amount: typeof b.amount === 'number' ? b.amount : 0,
        qrImageUrl: b.qr_image_url,
      },
    };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

export type GuestPayStatus = {
  status: 'created' | 'pending' | 'succeeded' | 'failed' | 'canceled' | 'needs_review' | 'unknown';
  receipt: string | null;
};

export async function guestPaymentStatus(
  token: string,
  attemptId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GuestPayStatus | null> {
  try {
    const res = await fetchImpl(
      `/api/guest/pay?t=${encodeURIComponent(token)}&a=${encodeURIComponent(attemptId)}`,
      { cache: 'no-store' },
    );
    if (!res.ok) return null;
    const b = obj(await res.json().catch(() => null));
    const known = [
      'created',
      'pending',
      'succeeded',
      'failed',
      'canceled',
      'needs_review',
    ] as const;
    return {
      status: known.find((k) => k === b.status) ?? 'unknown',
      receipt: typeof b.receipt === 'string' ? b.receipt : null,
    };
  } catch {
    return null;
  }
}

export async function cancelGuestPayment(
  token: string,
  attemptId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  try {
    await fetchImpl('/api/guest/pay-cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, attemptId }),
    });
  } catch {
    /* the QR expires by itself; the next "pay" press cancels a stale one */
  }
}

export type GuestAiAnswer =
  | { kind: 'filter'; filter: DietFilter }
  | { kind: 'unavailable' }
  | { kind: 'not_understood' }
  | { kind: 'failed' };

/** The guest's words → a filter (the page applies it to the menu with plain code; nothing else comes back). */
export async function askGuestAi(
  token: string,
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GuestAiAnswer> {
  try {
    const res = await fetchImpl('/api/guest/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: token, text }),
    });
    const b = obj(await res.json().catch(() => null));
    if (!res.ok) return { kind: 'failed' };
    if (b.available !== true) return { kind: 'unavailable' };
    if (b.understood !== true) return { kind: 'not_understood' };
    const filter = parseFilter(b.filter);
    return filter ? { kind: 'filter', filter } : { kind: 'not_understood' };
  } catch {
    return { kind: 'failed' };
  }
}

export type CallResult = 'called' | 'already' | 'failed';

/** "Call staff" — a closed reason, no free text. */
export async function callStaff(
  token: string,
  reason: 'help' | 'bill',
  fetchImpl: typeof fetch = fetch,
): Promise<CallResult> {
  try {
    const res = await fetchImpl('/api/guest/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, reason }),
    });
    const b = obj(await res.json().catch(() => null));
    if (!res.ok) return 'failed';
    return b.status === 'already' ? 'already' : 'called';
  } catch {
    return 'failed';
  }
}

/** The shop's own information cards (no AI involved). */
export async function loadInfoCards(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<InfoCard[]> {
  try {
    const res = await fetchImpl(`/api/guest/info?t=${encodeURIComponent(token)}`);
    if (!res.ok) return [];
    return parseInfoCards(obj(await res.json().catch(() => null)).info);
  } catch {
    return [];
  }
}

/** Ask in words which cards answer a question. `null` = the assistant is off or unavailable (the page keeps the plain list). */
export async function askInfo(
  token: string,
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<InfoCard[] | null> {
  try {
    const res = await fetchImpl('/api/guest/info-ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: token, text }),
    });
    if (!res.ok) return null;
    const b = obj(await res.json().catch(() => null));
    return b.available === true ? parseInfoCards(b.cards) : null;
  } catch {
    return null;
  }
}

export type FeedbackResult = 'sent' | 'too_many' | 'failed';

export async function sendFeedback(
  token: string,
  f: { rating: number; topic: string; comment: string },
  fetchImpl: typeof fetch = fetch,
): Promise<FeedbackResult> {
  try {
    const res = await fetchImpl('/api/guest/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, ...f, comment: f.comment.trim() || undefined }),
    });
    if (res.ok) return 'sent';
    return res.status === 429 ? 'too_many' : 'failed';
  } catch {
    return 'failed';
  }
}

/** About how many minutes until the kitchen finishes what this table ordered (from how long it really took lately); null = no estimate. */
export async function loadEta(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<number | null> {
  try {
    const res = await fetchImpl(`/api/guest/eta?token=${encodeURIComponent(token)}`);
    if (!res.ok) return null;
    const b = obj(await res.json().catch(() => null));
    return typeof b.minutes === 'number' && b.minutes > 0 ? b.minutes : null;
  } catch {
    return null;
  }
}

/** The dishes this table may rate now (migration 110); disabled / empty when guest stars are off or nothing reached the table. */
export async function loadDishLines(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GuestDishLines> {
  try {
    const res = await fetchImpl(`/api/guest/dish-rating?t=${encodeURIComponent(token)}`);
    if (!res.ok) return { enabled: false, lines: [] };
    return parseGuestDishLines(await res.json().catch(() => null));
  } catch {
    return { enabled: false, lines: [] };
  }
}

export type DishRatingResult = 'sent' | 'too_many' | 'expired' | 'failed';

export async function sendDishRatings(
  token: string,
  ratings: { line_id: string; rating: number; comment: string | null }[],
  fetchImpl: typeof fetch = fetch,
): Promise<DishRatingResult> {
  try {
    const res = await fetchImpl('/api/guest/dish-rating', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: token, ratings }),
    });
    if (res.ok) return 'sent';
    return res.status === 429 ? 'too_many' : 'failed';
  } catch {
    return 'failed';
  }
}

// ── rating link per bill (migration 115) ──

/** The order a kiosk / online-order page placed: its state and lines (null when unknown, or before migration 115). */
export async function loadOrderStatus(
  token: string,
  orderId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GuestOrderStatus | null> {
  try {
    const res = await fetchImpl(
      `/api/guest/order-status?t=${encodeURIComponent(token)}&o=${encodeURIComponent(orderId)}`,
      { cache: 'no-store' },
    );
    if (!res.ok) return null;
    return parseGuestOrderStatus(await res.json().catch(() => null));
  } catch {
    return null;
  }
}

/** A rating link for that order once it is paid. */
export async function makeOrderRateLink(
  token: string,
  orderId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ token: string; expiresAt: string } | null> {
  try {
    const res = await fetchImpl('/api/guest/order-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: token, o: orderId }),
    });
    if (!res.ok) return null;
    return parseRatingLinkAnswer(await res.json().catch(() => null));
  } catch {
    return null;
  }
}

export type RateLinkLoad =
  { ok: true; page: RateLinkPage } | { ok: false; reason: 'not_found' | 'failed' };

/** The rating page `/rate/<token>`. */
export async function loadRateLink(
  rateToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RateLinkLoad> {
  try {
    const res = await fetchImpl(`/api/guest/rate?r=${encodeURIComponent(rateToken)}`, {
      cache: 'no-store',
    });
    if (res.status === 404) return { ok: false, reason: 'not_found' };
    if (!res.ok) return { ok: false, reason: 'failed' };
    const page = parseRateLink(await res.json().catch(() => null));
    return page ? { ok: true, page } : { ok: false, reason: 'not_found' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

export async function sendRateLink(
  rateToken: string,
  ratings: { line_id: string; rating: number; comment: string | null }[],
  fetchImpl: typeof fetch = fetch,
): Promise<DishRatingResult> {
  try {
    const res = await fetchImpl('/api/guest/rate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ r: rateToken, ratings }),
    });
    if (res.ok) return 'sent';
    return res.status === 429 ? 'too_many' : res.status === 410 ? 'expired' : 'failed';
  } catch {
    return 'failed';
  }
}

/** The rating page's dishes in the shape the stars component reads. */
export async function loadRateLinkLines(
  rateToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GuestDishLines> {
  const r = await loadRateLink(rateToken, fetchImpl);
  return r.ok && r.page.state === 'open'
    ? { enabled: true, lines: r.page.lines }
    : { enabled: false, lines: [] };
}
