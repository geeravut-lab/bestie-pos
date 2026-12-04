// Delivery money per bill (restaurant ops round 6, migration 106): what a platform takes besides its commission (the promotion the
// SHOP funds, other fees), the campaign tag, the rider handover, and the platform's own STATEMENT read from its CSV and reconciled
// against the bills. Pure helpers; the database decides (`set_delivery_money`, `import_delivery_statement`, `delivery_statement_view`).
import { parseCsv } from './menuImport.js';

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => {
  const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};

/** What the platform owes for one bill: the guest's payment minus commission, shop-funded promotion and fees. */
export const deliveryNet = (b: {
  gross: number;
  commission: number;
  promo: number;
  fees: number;
}): number => b.gross - b.commission - b.promo - b.fees;

/** The money and handover a bill carries (one row per bill, `delivery_bill_money`). */
export type DeliveryBillMoney = {
  promo: number;
  fees: number;
  campaign: string | null;
  handedOverAt: string | null;
  rider: string | null;
};
export function parseDeliveryBillMoney(row: unknown): DeliveryBillMoney {
  const o = obj(row);
  return {
    promo: Math.max(0, num(o.promo)),
    fees: Math.max(0, num(o.fees)),
    campaign: str(o.campaign) || null,
    handedOverAt: str(o.handed_over_at) || null,
    rider: str(o.rider) || null,
  };
}

/** A campaign line of `delivery_campaign_report`. */
export type DeliveryCampaignRow = {
  platformId: string;
  name: string;
  campaign: string;
  bills: number;
  gross: number;
  promo: number;
  net: number;
};
export function parseDeliveryCampaigns(v: unknown): DeliveryCampaignRow[] {
  if (!Array.isArray(v)) return [];
  return v
    .map(obj)
    .filter((o) => str(o.platform_id) && str(o.campaign))
    .map((o) => ({
      platformId: str(o.platform_id),
      name: str(o.name),
      campaign: str(o.campaign),
      bills: num(o.bills),
      gross: num(o.gross),
      promo: num(o.promo),
      net: num(o.net),
    }));
}

// ── the platform statement ──────────────────────────────────────────────────────────────────────────
export type StatementLine = {
  ref: string;
  gross: number;
  commission: number;
  promo: number;
  fees: number;
  net: number;
};
export type StatementParse = {
  lines: StatementLine[];
  problems: { line: number; reason: 'ref' | 'number' | 'duplicate' }[];
  /** which of our fields were found in the header */
  columns: string[];
  tooMany: boolean;
};

// header names a platform's export may use, in English and Thai (the Thai words are input
// patterns, never shown on a screen)
const ALIASES: Record<keyof StatementLine, string[]> = {
  ref: [
    'order id',
    'order no',
    'order number',
    'order',
    'booking id',
    'short order number',
    'ref',
    'reference',
    'เลขออเดอร์', // order number
    'หมายเลขคำสั่งซื้อ', // purchase order number
  ],
  gross: [
    'gross',
    'gross sales',
    'subtotal',
    'sales',
    'order value',
    'food value',
    'ยอดขาย', // sales
    'ยอดรวม', // total
  ],
  commission: [
    'commission',
    'gp',
    'commission fee',
    'ค่าคอมมิชชั่น', // commission
    'ค่า gp',
  ],
  promo: [
    'promo',
    'promotion',
    'merchant promo',
    'merchant-funded promo',
    'discount',
    'ส่วนลด', // discount
    'โปรโมชัน', // promotion
  ],
  fees: [
    'fees',
    'fee',
    'other fees',
    'adjustment',
    'ค่าธรรมเนียม', // fee
  ],
  net: [
    'net',
    'net payout',
    'payout',
    'net amount',
    'amount paid',
    'ยอดสุทธิ', // net
    'ยอดโอน', // transferred
  ],
};

/** Baht as written in a statement ("1,234.50", "-12", "฿ 80") → satang, or null when it is not a number. */
export function bahtCell(v: string): number | null {
  const x = v.replace(/[\s,฿]|THB/gi, '');
  if (x === '') return 0;
  const neg = /^\(.*\)$/.test(x); // accounting style (12.00)
  const y = neg ? x.slice(1, -1) : x;
  if (!/^-?\d+(\.\d{1,2})?$/.test(y)) return null;
  const n = Math.round(Number(y) * 100);
  return neg ? -n : n;
}

/**
 * A platform statement CSV → lines (amounts in satang). Columns are found by their header; a line without an order number or with
 * a figure that is not a number is listed as a problem. A missing net is worked out as gross − commission − promo − fees.
 */
export function parseStatementCsv(text: string, max = 3000): StatementParse {
  const table = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ''));
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
  const col: Partial<Record<keyof StatementLine, number>> = {};
  for (const [field, names] of Object.entries(ALIASES) as [keyof StatementLine, string[]][])
    for (const nm of names) {
      const i = header.indexOf(nm);
      if (i >= 0 && !Object.values(col).includes(i)) {
        col[field] = i;
        break;
      }
    }
  const lines: StatementLine[] = [];
  const problems: StatementParse['problems'] = [];
  const seen = new Set<string>();
  const body = table.slice(1);
  body.slice(0, max).forEach((r, k) => {
    const line = k + 2;
    const get = (f: keyof StatementLine) => {
      const i = col[f];
      return i === undefined ? '' : (r[i] ?? '').trim();
    };
    const ref = get('ref').slice(0, 60);
    if (!ref) return problems.push({ line, reason: 'ref' });
    if (seen.has(ref)) return problems.push({ line, reason: 'duplicate' });
    const gross = bahtCell(get('gross'));
    const commission = bahtCell(get('commission'));
    const promo = bahtCell(get('promo'));
    const fees = bahtCell(get('fees'));
    const netCell = get('net');
    if (gross === null || commission === null || promo === null || fees === null)
      return problems.push({ line, reason: 'number' });
    const net = netCell === '' ? gross - commission - promo - fees : bahtCell(netCell);
    if (net === null) return problems.push({ line, reason: 'number' });
    seen.add(ref);
    lines.push({
      ref,
      gross,
      commission: Math.abs(commission),
      promo: Math.abs(promo),
      fees: Math.abs(fees),
      net,
    });
  });
  return { lines, problems, columns: Object.keys(col), tooMany: body.length > max };
}

export const statementTotal = (lines: readonly StatementLine[]): number =>
  lines.reduce((t, l) => t + l.net, 0);

export type StatementStatus = 'matched' | 'diff' | 'unknown';
export type StatementViewLine = StatementLine & {
  id: string;
  orderId: string | null;
  number: string | null;
  status: StatementStatus;
  bill: { gross: number; commission: number; promo: number; fees: number; net: number } | null;
};
export type StatementView = {
  statement: {
    id: string;
    platformId: string;
    reference: string;
    periodFrom: string | null;
    periodTo: string | null;
    payoutId: string | null;
    totalNet: number;
    createdAt: string;
  };
  lines: StatementViewLine[];
  missing: { orderId: string; number: string; ref: string | null; date: string; net: number }[];
};
const STATUSES: readonly StatementStatus[] = ['matched', 'diff', 'unknown'];
export function parseStatementView(v: unknown): StatementView | null {
  const o = obj(v);
  const s = obj(o.statement);
  if (!str(s.id)) return null;
  const lines = (Array.isArray(o.lines) ? o.lines : []).map(obj).map((l) => {
    const b = l.bill && typeof l.bill === 'object' ? obj(l.bill) : null;
    const status = (STATUSES as readonly string[]).includes(str(l.status))
      ? (str(l.status) as StatementStatus)
      : 'unknown';
    return {
      id: str(l.id),
      ref: str(l.ref),
      gross: num(l.gross),
      commission: num(l.commission),
      promo: num(l.promo),
      fees: num(l.fees),
      net: num(l.net),
      orderId: str(l.order_id) || null,
      number: str(l.number) || null,
      status,
      bill: b
        ? {
            gross: num(b.gross),
            commission: num(b.commission),
            promo: num(b.promo),
            fees: num(b.fees),
            net: num(b.net),
          }
        : null,
    };
  });
  const missing = (Array.isArray(o.missing) ? o.missing : []).map(obj).map((m) => ({
    orderId: str(m.order_id),
    number: str(m.number),
    ref: str(m.ref) || null,
    date: str(m.date),
    net: num(m.net),
  }));
  return {
    statement: {
      id: str(s.id),
      platformId: str(s.platform_id),
      reference: str(s.reference),
      periodFrom: str(s.period_from) || null,
      periodTo: str(s.period_to) || null,
      payoutId: str(s.payout_id) || null,
      totalNet: num(s.total_net),
      createdAt: str(s.created_at),
    },
    lines,
    missing,
  };
}

/** How many lines of each kind, and the money the differences amount to (statement net − bill net). */
export function statementSummary(v: StatementView): {
  matched: number;
  diff: number;
  unknown: number;
  missing: number;
  difference: number;
} {
  let difference = 0;
  const c = { matched: 0, diff: 0, unknown: 0 };
  for (const l of v.lines) {
    c[l.status] += 1;
    if (l.status === 'diff' && l.bill) difference += l.net - l.bill.net;
    if (l.status === 'unknown') difference += l.net;
  }
  for (const m of v.missing) difference -= m.net;
  return { ...c, missing: v.missing.length, difference };
}

export type StatementRow = {
  id: string;
  platformId: string;
  reference: string;
  periodFrom: string | null;
  periodTo: string | null;
  payoutId: string | null;
  createdAt: string;
};
export function parseStatements(v: unknown): StatementRow[] {
  if (!Array.isArray(v)) return [];
  return v
    .map(obj)
    .filter((o) => str(o.id))
    .map((o) => ({
      id: str(o.id),
      platformId: str(o.platform_id),
      reference: str(o.reference),
      periodFrom: str(o.period_from) || null,
      periodTo: str(o.period_to) || null,
      payoutId: str(o.payout_id) || null,
      createdAt: str(o.created_at),
    }));
}

/** Minutes from food ready to the rider, null when not handed over (or a clock that went backwards). */
export function pickupWaitMinutes(readyAt: string | null, handedAt: string | null): number | null {
  if (!readyAt || !handedAt) return null;
  const ms = Date.parse(handedAt) - Date.parse(readyAt);
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 60_000) : null;
}
