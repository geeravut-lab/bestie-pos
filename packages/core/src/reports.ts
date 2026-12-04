import { toCsv } from './csv';
import type { Satang } from './money';
import type { SalesReport } from './reportRead';

export * from './reportRead';

export type ReportSection = 'days' | 'hours' | 'tenders' | 'items' | 'staff' | 'stores';

const baht = (satang: Satang): string => {
  const sign = satang < 0 ? '-' : '';
  const abs = Math.abs(satang);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
};

/** One section as CSV. Amounts are plain decimals in baht (no symbol), so a spreadsheet can add them up. */
export function reportCsv(report: SalesReport, section: ReportSection): string {
  switch (section) {
    case 'days':
      return toCsv(
        ['date', 'bills', 'payable_thb'],
        report.byDay.map((d) => [d.date, d.bills, baht(d.payable)]),
      );
    case 'hours':
      return toCsv(
        ['hour', 'bills', 'payable_thb'],
        report.byHour.map((h) => [
          `${String(h.hour).padStart(2, '0')}:00`,
          h.bills,
          baht(h.payable),
        ]),
      );
    case 'tenders':
      return toCsv(
        ['tender', 'bills', 'amount_thb'],
        report.byTender.map((x) => [x.tender, x.bills, baht(x.amount)]),
      );
    case 'items':
      return toCsv(
        ['item_th', 'item_en', 'quantity', 'revenue_thb'],
        report.byItem.map((x) => [x.nameTh, x.nameEn, x.quantity, baht(x.revenue)]),
      );
    case 'staff':
      return toCsv(
        ['staff', 'bills', 'payable_thb'],
        report.byStaff.map((x) => [x.name, x.bills, baht(x.payable)]),
      );
    case 'stores':
      return toCsv(
        ['shop', 'bills', 'payable_thb'],
        report.byStore.map((x) => [x.name, x.bills, baht(x.payable)]),
      );
  }
}

// ── sales by dish with set sales spread over the set's dishes (`sales_by_item_split`, migration 109) ──
export type SplitItemRow = {
  nameTh: string;
  nameEn: string;
  quantity: number;
  revenue: Satang;
  directQuantity: number;
  directRevenue: Satang;
  setQuantity: number;
  setRevenue: Satang;
};
export type SplitSetRow = { nameTh: string; nameEn: string; quantity: number; revenue: Satang };
export type SetSpreadReport = {
  totals: { revenue: Satang; setLines: number };
  items: SplitItemRow[];
  sets: SplitSetRow[];
};

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const whole = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0;
};
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Reads the database's answer defensively: anything missing becomes zero / empty. */
export function parseSetSpreadReport(raw: unknown): SetSpreadReport {
  const r = rec(raw);
  const totals = rec(r.totals);
  return {
    totals: { revenue: whole(totals.revenue), setLines: whole(totals.set_lines) },
    items: (Array.isArray(r.items) ? r.items : []).map((x) => {
      const o = rec(x);
      return {
        nameTh: text(o.name_th),
        nameEn: text(o.name_en),
        quantity: whole(o.quantity),
        revenue: whole(o.revenue),
        directQuantity: whole(o.direct_quantity),
        directRevenue: whole(o.direct_revenue),
        setQuantity: whole(o.set_quantity),
        setRevenue: whole(o.set_revenue),
      };
    }),
    sets: (Array.isArray(r.sets) ? r.sets : []).map((x) => {
      const o = rec(x);
      return {
        nameTh: text(o.name_th),
        nameEn: text(o.name_en),
        quantity: whole(o.quantity),
        revenue: whole(o.revenue),
      };
    }),
  };
}

/** The spread view as CSV: every dish (alone + from sets), then the sets themselves marked as a reference (`kind = set`). */
export function setSpreadCsv(r: SetSpreadReport): string {
  return toCsv(
    [
      'kind',
      'item_th',
      'item_en',
      'quantity',
      'revenue_thb',
      'sold_alone_qty',
      'sold_alone_thb',
      'from_sets_qty',
      'from_sets_thb',
    ],
    [
      ...r.items.map((x) => [
        'item',
        x.nameTh,
        x.nameEn,
        x.quantity,
        baht(x.revenue),
        x.directQuantity,
        baht(x.directRevenue),
        x.setQuantity,
        baht(x.setRevenue),
      ]),
      ...r.sets.map((x) => [
        'set',
        x.nameTh,
        x.nameEn,
        x.quantity,
        baht(x.revenue),
        '',
        '',
        '',
        '',
      ]),
    ],
  );
}
