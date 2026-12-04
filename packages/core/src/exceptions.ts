/**
 * Restaurant ops round 3 leftovers (migration 107): the comps report and the exceptions per person. The database computes every
 * figure; these are the shapes the screens read, the thresholds' defaults and the CSV of the exceptions.
 */
import { toCsv } from './csv.js';
import { satangDecimal } from './growth.js';
import { COMP_REASONS } from './pnl.js';
import type { CompReason } from './pnl.js';

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0;
};
const nnum = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const nstr = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const reason = (v: unknown): CompReason =>
  (COMP_REASONS as readonly unknown[]).includes(v) ? (v as CompReason) : 'house';

// ── comps ──
export type CompRow = {
  id: string;
  at: string;
  number: string;
  paid: boolean;
  reason: CompReason;
  guestName: string | null;
  purpose: string | null;
  requestedBy: string | null;
  approvedBy: string | null;
  menuValue: number;
  cost: number;
};
export type CompsReport = {
  from: string;
  to: string;
  totals: { comps: number; menuValue: number; cost: number };
  byReason: { reason: CompReason; comps: number; menuValue: number; cost: number }[];
  byApprover: { staffId: string; name: string; comps: number; menuValue: number }[];
  comps: CompRow[];
};

export function parseCompsReport(raw: unknown): CompsReport | null {
  if (!isRec(raw)) return null;
  const t = isRec(raw.totals) ? raw.totals : {};
  return {
    from: str(raw.from),
    to: str(raw.to),
    totals: { comps: num(t.comps), menuValue: num(t.menu_value), cost: num(t.cost) },
    byReason: (Array.isArray(raw.by_reason) ? raw.by_reason.filter(isRec) : []).map((r) => ({
      reason: reason(r.reason),
      comps: num(r.comps),
      menuValue: num(r.menu_value),
      cost: num(r.cost),
    })),
    byApprover: (Array.isArray(raw.by_approver) ? raw.by_approver.filter(isRec) : []).map((r) => ({
      staffId: str(r.staff_id),
      name: str(r.name),
      comps: num(r.comps),
      menuValue: num(r.menu_value),
    })),
    comps: (Array.isArray(raw.comps) ? raw.comps.filter(isRec) : []).map((r) => ({
      id: str(r.id),
      at: str(r.at),
      number: str(r.number),
      paid: r.paid === true,
      reason: reason(r.reason),
      guestName: nstr(r.guest_name),
      purpose: nstr(r.purpose),
      requestedBy: nstr(r.requested_by),
      approvedBy: nstr(r.approved_by),
      menuValue: num(r.menu_value),
      cost: num(r.cost),
    })),
  };
}

/** The checks of the comp form before it goes to the server (the server checks them again). */
export const COMP_GUEST_MAX = 80;
export const COMP_PURPOSE_MAX = 200;
export function compFormProblem(p: {
  reason: string;
  guestName: string;
  purpose: string;
}): 'reason' | 'guest' | 'purpose' | null {
  if (!(COMP_REASONS as readonly string[]).includes(p.reason)) return 'reason';
  if (p.guestName.trim().length > COMP_GUEST_MAX) return 'guest';
  if (p.purpose.trim().length > COMP_PURPOSE_MAX) return 'purpose';
  return null;
}

// ── exceptions per person ──
export const EXCEPTION_FLAGS = [
  'voids',
  'discounts',
  'comps',
  'returns',
  'offmenu',
  'drawer',
  'variance',
] as const;
export type ExceptionFlag = (typeof EXCEPTION_FLAGS)[number];

/** Thresholds per shop; null = that check is off. Rates in basis points (void rate: 200 = 2 per 100 bills). */
export type ExceptionThresholds = {
  voidRateBps: number | null;
  discountBps: number | null;
  compBps: number | null;
  returnBps: number | null;
  offmenuMax: number | null;
  drawerMax: number | null;
  /** satang */
  varianceMax: number | null;
};
export const DEFAULT_EXCEPTION_THRESHOLDS: ExceptionThresholds = {
  voidRateBps: 200,
  discountBps: 500,
  compBps: 300,
  returnBps: 300,
  offmenuMax: 10,
  drawerMax: 5,
  varianceMax: 20_000,
};
export function parseExceptionThresholds(raw: unknown): ExceptionThresholds {
  if (!isRec(raw)) return { ...DEFAULT_EXCEPTION_THRESHOLDS };
  return {
    voidRateBps: nnum(raw.void_rate_bps),
    discountBps: nnum(raw.discount_bps),
    compBps: nnum(raw.comp_bps),
    returnBps: nnum(raw.return_bps),
    offmenuMax: nnum(raw.offmenu_max),
    drawerMax: nnum(raw.drawer_max),
    varianceMax: nnum(raw.variance_max),
  };
}
export const thresholdsPayload = (storeId: string, t: ExceptionThresholds) => ({
  store_id: storeId,
  void_rate_bps: t.voidRateBps,
  discount_bps: t.discountBps,
  comp_bps: t.compBps,
  return_bps: t.returnBps,
  offmenu_max: t.offmenuMax,
  drawer_max: t.drawerMax,
  variance_max: t.varianceMax,
});

export type ExceptionRow = {
  staffId: string | null;
  name: string | null;
  bills: number;
  sales: number;
  voidLines: number;
  voidLinesValue: number;
  voidBills: number;
  voidBillsValue: number;
  discounts: number;
  discountsValue: number;
  comps: number;
  compsValue: number;
  offmenu: number;
  offmenuValue: number;
  drawer: number;
  returns: number;
  returnsValue: number;
  shifts: number;
  varianceAbs: number;
  varianceNet: number;
  approvals: number;
  flags: ExceptionFlag[];
};
export type ExceptionsReport = {
  from: string;
  to: string;
  shift: { id: string; openedAt: string; closedAt: string } | null;
  thresholds: ExceptionThresholds;
  shop: { bills: number; sales: number };
  rows: ExceptionRow[];
};

export function parseExceptions(raw: unknown): ExceptionsReport | null {
  if (!isRec(raw)) return null;
  const sh = isRec(raw.shift) ? raw.shift : null;
  const shop = isRec(raw.shop) ? raw.shop : {};
  return {
    from: str(raw.from),
    to: str(raw.to),
    shift: sh ? { id: str(sh.id), openedAt: str(sh.opened_at), closedAt: str(sh.closed_at) } : null,
    thresholds: parseExceptionThresholds(raw.thresholds),
    shop: { bills: num(shop.bills), sales: num(shop.sales) },
    rows: (Array.isArray(raw.rows) ? raw.rows.filter(isRec) : []).map((r) => ({
      staffId: nstr(r.staff_id),
      name: nstr(r.name),
      bills: num(r.bills),
      sales: num(r.sales),
      voidLines: num(r.void_lines),
      voidLinesValue: num(r.void_lines_value),
      voidBills: num(r.void_bills),
      voidBillsValue: num(r.void_bills_value),
      discounts: num(r.discounts),
      discountsValue: num(r.discounts_value),
      comps: num(r.comps),
      compsValue: num(r.comps_value),
      offmenu: num(r.offmenu),
      offmenuValue: num(r.offmenu_value),
      drawer: num(r.drawer),
      returns: num(r.returns),
      returnsValue: num(r.returns_value),
      shifts: num(r.shifts),
      varianceAbs: num(r.variance_abs),
      varianceNet: num(r.variance_net),
      approvals: num(r.approvals),
      flags: Array.isArray(r.flags)
        ? r.flags.filter((f): f is ExceptionFlag =>
            (EXCEPTION_FLAGS as readonly unknown[]).includes(f),
          )
        : [],
    })),
  };
}

/** One line per person: counts, values in baht with two decimals, and the flags (their labels come from the caller). */
export function exceptionsCsv(
  rows: readonly ExceptionRow[],
  header: readonly string[],
  labels: { unknown: string; flag: (f: ExceptionFlag) => string },
): string {
  return toCsv(
    header,
    rows.map((r) => [
      r.name ?? labels.unknown,
      r.bills,
      satangDecimal(r.sales),
      r.voidLines + r.voidBills,
      satangDecimal(r.voidLinesValue + r.voidBillsValue),
      r.discounts,
      satangDecimal(r.discountsValue),
      r.comps,
      satangDecimal(r.compsValue),
      r.offmenu,
      r.drawer,
      r.returns,
      satangDecimal(r.returnsValue),
      satangDecimal(r.varianceNet),
      r.approvals,
      r.flags.map(labels.flag).join(' / '),
    ]),
  );
}
