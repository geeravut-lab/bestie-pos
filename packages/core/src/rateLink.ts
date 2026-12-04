// A rating link per paid bill (migration 115). A kiosk is a shared screen and an online order has no table, so their customers
// rate through a link of their own: `/rate/<token>`, valid until 24 hours after the bill was paid (only the token's hash is kept by
// the database). The same link is shown by staff on the receipt screen and, when the shop switched it on, printed as a QR on the
// receipt. Pure helpers: the paths, and lenient readers of what the guest functions send (the database's own snake_case shape).
// No value imports: this file is also read by the Vercel Functions (plain Node ESM), see functions/src/esm-imports.test.ts.
import type { GuestBill } from './guestCart';
import type { LocalizedText } from './types';

const RATE_PATH = /^\/rate\/([0-9a-f]{32})\/?$/;
/** The token in `/rate/<token>`, or null when this URL is not a rating link. */
export const rateTokenFromPath = (pathname: string): string | null =>
  RATE_PATH.exec(pathname)?.[1] ?? null;
export const rateLinkUrl = (origin: string, token: string): string =>
  `${origin.replace(/\/+$/, '')}/rate/${token}`;
export const isRateToken = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

type Obj = Record<string, unknown>;
const isRec = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const int = (v: unknown, d = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : d;
const recs = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isRec) : []);
/** {th, en?} — the same reading as parseLocalizedText (menuAdmin). */
const textOf = (raw: unknown): LocalizedText => {
  if (!isRec(raw)) return { th: '' };
  const th = str(raw.th);
  return typeof raw.en === 'string' && raw.en.trim() !== '' ? { th, en: raw.en } : { th };
};

/** One dish inside a set line as a guest sees it (migration 115): its name and how many come in ONE set; never a price. */
export type GuestLinePart = { name: LocalizedText; quantity: number };
/** The `parts` a guest function sends ([{ name, quantity }]); anything else → []. */
export function parseGuestParts(raw: unknown): GuestLinePart[] {
  return recs(raw)
    .filter((p) => isRec(p.name))
    .slice(0, 40)
    .map((p) => ({
      name: textOf(p.name),
      quantity: Math.min(99, Math.max(1, int(p.quantity, 1))),
    }));
}

export type RateLinkLine = {
  id: string;
  name: LocalizedText;
  quantity: number;
  rated: boolean;
  parts: GuestLinePart[];
};
export type RateLinkPage = {
  /** open = dishes can be rated; expired = more than 24 hours after payment; off = the shop switched guest stars off */
  state: 'open' | 'expired' | 'off';
  storeName: string;
  number: string;
  expiresAt: string | null;
  lines: RateLinkLine[];
};
/** What `guest_rate_link_lines` answers (null = no such link). */
export function parseRateLink(raw: unknown): RateLinkPage | null {
  if (!isRec(raw)) return null;
  const enabled = raw.enabled === true;
  return {
    state: enabled ? 'open' : raw.expired === true ? 'expired' : 'off',
    storeName: str(raw.store_name),
    number: str(raw.number),
    expiresAt: str(raw.expires_at) || null,
    lines: enabled
      ? recs(raw.lines)
          .filter((l) => str(l.id) !== '')
          .map((l) => ({
            id: str(l.id),
            name: textOf(l.name),
            quantity: int(l.quantity),
            rated: l.rated === true,
            parts: parseGuestParts(l.parts),
          }))
      : [],
  };
}

export type GuestOrderStatus = {
  orderId: string;
  number: string;
  status: 'open' | 'paid' | 'void';
  /** the bill is paid, less than 24 hours ago, and the shop takes guest stars: a rating link may be made */
  rate: boolean;
  bill: GuestBill;
};
/** What `guest_order_status` answers for the order a kiosk / online-order page placed (null = not this page's order). */
export function parseGuestOrderStatus(raw: unknown): GuestOrderStatus | null {
  if (!isRec(raw) || str(raw.order_id) === '') return null;
  return {
    orderId: str(raw.order_id),
    number: str(raw.number),
    status: raw.status === 'paid' ? 'paid' : raw.status === 'void' ? 'void' : 'open',
    rate: raw.rate === true,
    bill: {
      orderId: str(raw.order_id),
      lines: recs(raw.lines).map((l) => ({
        name: textOf(l.name),
        quantity: int(l.quantity),
        status: str(l.status),
        amount: int(l.amount),
        parts: parseGuestParts(l.parts),
      })),
    },
  };
}

/** A newly made link: `{ token, expires_at }`; anything else → null. */
export function parseRatingLinkAnswer(raw: unknown): { token: string; expiresAt: string } | null {
  if (!isRec(raw) || !isRateToken(raw.token)) return null;
  return { token: raw.token, expiresAt: str(raw.expires_at) };
}
