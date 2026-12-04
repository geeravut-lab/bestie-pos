// Holding-company portal feed (restaurant ops round 6, migration 106): a daily summary per shop, kept as versions, pushed signed,
// pulled with an API key, or downloaded as a file. Pure helpers for the screen and the file.
import { toCsv } from './csv.js';
import { satangDecimal } from './growth.js';

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => {
  const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null =>
  v === null || v === undefined || v === '' ? null : num(v);

/** One shop and one Bangkok day, as the portal receives it. Money in satang. */
export type DailySummary = {
  storeId: string;
  store: string;
  date: string;
  version: number;
  salesBeforeVat: number;
  gross: number;
  bills: number;
  covers: number;
  avgBill: number;
  payments: Record<string, number>;
  /** from the daily P&L; null when it could not be computed */
  foodCost: number | null;
  net: number | null;
};
export function parseDailySummaries(v: unknown): DailySummary[] {
  if (!Array.isArray(v)) return [];
  return v
    .map(obj)
    .filter((o) => str(o.store_id) && str(o.date))
    .map((o) => {
      const pay = obj(o.payments);
      return {
        storeId: str(o.store_id),
        store: str(o.store),
        date: str(o.date),
        version: Math.max(1, num(o.version)),
        salesBeforeVat: num(o.sales_before_vat),
        gross: num(o.gross),
        bills: num(o.bills),
        covers: num(o.covers),
        avgBill: num(o.avg_bill),
        payments: Object.fromEntries(Object.entries(pay).map(([k, x]) => [k, num(x)])),
        foodCost: numOrNull(o.food_cost),
        net: numOrNull(o.net),
      };
    });
}

export const PORTAL_TENDERS = [
  'cash',
  'promptpay',
  'gateway',
  'credit',
  'room',
  'platform',
] as const;

/** The file for the holding company: one line per shop and day, baht with two decimals. */
export function dailySummaryCsv(rows: readonly DailySummary[]): string {
  return toCsv(
    [
      'date',
      'store_id',
      'store',
      'version',
      'sales_before_vat',
      'gross',
      'bills',
      'covers',
      'avg_bill',
      ...PORTAL_TENDERS.map((t) => `paid_${t}`),
      'food_cost',
      'net',
    ],
    rows.map((r) => [
      r.date,
      r.storeId,
      r.store,
      r.version,
      satangDecimal(r.salesBeforeVat),
      satangDecimal(r.gross),
      r.bills,
      r.covers,
      satangDecimal(r.avgBill),
      ...PORTAL_TENDERS.map((t) => satangDecimal(r.payments[t] ?? 0)),
      r.foodCost === null ? '' : satangDecimal(r.foodCost),
      r.net === null ? '' : satangDecimal(r.net),
    ]),
  );
}

export type PortalFeed = {
  url: string | null;
  active: boolean;
  daysBack: number;
  failCount: number;
  updatedAt: string;
};
export type PortalRun = {
  id: string;
  storeId: string;
  store: string;
  day: string;
  version: number;
  status: 'queued' | 'sent' | 'failed';
  tries: number;
  lastStatus: number | null;
  createdAt: string;
  sentAt: string | null;
};
export function parsePortalFeed(v: unknown): { feed: PortalFeed | null; runs: PortalRun[] } {
  const o = obj(v);
  const f = o.feed && typeof o.feed === 'object' ? obj(o.feed) : null;
  return {
    feed: f
      ? {
          url: str(f.url) || null,
          active: f.active !== false,
          daysBack: num(f.days_back) || 7,
          failCount: num(f.fail_count),
          updatedAt: str(f.updated_at),
        }
      : null,
    runs: (Array.isArray(o.runs) ? o.runs : [])
      .map(obj)
      .filter((r) => str(r.id))
      .map((r) => ({
        id: str(r.id),
        storeId: str(r.store_id),
        store: str(r.store),
        day: str(r.day),
        version: num(r.version),
        status: r.status === 'sent' ? 'sent' : r.status === 'failed' ? 'failed' : 'queued',
        tries: num(r.tries),
        lastStatus: numOrNull(r.last_status),
        createdAt: str(r.created_at),
        sentAt: str(r.sent_at) || null,
      })),
  };
}

/** What a portal receives on a push (documented next to the address). */
export const PORTAL_PUSH_SAMPLE = {
  event: 'daily.summary',
  id: '…',
  store_id: '…',
  date: '2026-12-03',
  version: 2,
  data: {
    store: 'Island Kitchen',
    currency: 'THB',
    unit: 'satang',
    sales_before_vat: 1234500,
    gross: 1320900,
    bills: 41,
    covers: 96,
    avg_bill: 32217,
    payments: { cash: 820900, promptpay: 500000 },
    food_cost: 401200,
    net: 120300,
  },
} as const;
