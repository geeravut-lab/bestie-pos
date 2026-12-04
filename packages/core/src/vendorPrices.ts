// Supplier price comparison and quotes (restaurant ops, migration 111). The database normalises every price to satang per 1,000 base
// units (per kg, per litre, per 1,000 pieces) and computes the figures; these helpers read its answer, show a price per kg / litre /
// piece, name the flag of a quote and build the CSV.
import { toCsv } from './csv';
import { satangDecimal } from './growth';
import type { StockUnit } from './stock';

export type VendorSupplierRow = {
  supplierId: string;
  name: string;
  deliveries: number;
  qty: number;
  lastCost: number | null;
  lastAt: string | null;
  avgCost: number | null;
  minCost: number | null;
  firstCost: number | null;
  trendBps: number | null;
  quote: {
    id: string;
    cost1000: number;
    price: number;
    perQty: number;
    validFrom: string;
    validTo: string | null;
  } | null;
  /** a delivery of this supplier above its quote by more than the tolerance: how far above (bps) */
  aboveQuoteBps: number | null;
  /** another supplier delivered cheaper than this quote: the lowest such price */
  quoteBeatenBy: number | null;
};
export type VendorItem = {
  itemId: string;
  name: { th: string; en?: string };
  unit: StockUnit;
  boughtQty: number;
  spent: number;
  cheapestSupplierId: string | null;
  cheapestCost: number | null;
  saving: number;
  suppliers: VendorSupplierRow[];
};
export type VendorCompare = { days: number; toleranceBps: number; items: VendorItem[] };

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0)) || 0;
const n0 = (v: unknown): number | null =>
  v === null || v === undefined || v === '' ? null : num(v);
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
const unitOf = (v: unknown): StockUnit => (v === 'g' || v === 'ml' ? v : 'pcs');
const nameOf = (v: unknown): { th: string; en?: string } => {
  const o = obj(v);
  return { th: String(o.th ?? ''), ...(typeof o.en === 'string' && o.en ? { en: o.en } : {}) };
};

export function parseVendorCompare(raw: unknown): VendorCompare {
  const o = obj(raw);
  return {
    days: num(o.days) || 90,
    toleranceBps: o.tolerance_bps === undefined ? 500 : num(o.tolerance_bps),
    items: (Array.isArray(o.items) ? o.items : []).map((x) => {
      const i = obj(x);
      return {
        itemId: String(i.item_id ?? ''),
        name: nameOf(i.name),
        unit: unitOf(i.unit),
        boughtQty: num(i.bought_qty),
        spent: num(i.spent),
        cheapestSupplierId: i.cheapest_supplier_id ? String(i.cheapest_supplier_id) : null,
        cheapestCost: n0(i.cheapest_cost),
        saving: num(i.saving),
        suppliers: (Array.isArray(i.suppliers) ? i.suppliers : []).map((y) => {
          const s = obj(y);
          const q = s.quote && typeof s.quote === 'object' ? obj(s.quote) : null;
          return {
            supplierId: String(s.supplier_id ?? ''),
            name: String(s.name ?? ''),
            deliveries: num(s.deliveries),
            qty: num(s.qty),
            lastCost: n0(s.last_cost),
            lastAt: typeof s.last_at === 'string' ? s.last_at : null,
            avgCost: n0(s.avg_cost),
            minCost: n0(s.min_cost),
            firstCost: n0(s.first_cost),
            trendBps: n0(s.trend_bps),
            quote: q
              ? {
                  id: String(q.id ?? ''),
                  cost1000: num(q.cost_per_1000),
                  price: num(q.price),
                  perQty: num(q.per_qty),
                  validFrom: String(q.valid_from ?? ''),
                  validTo: typeof q.valid_to === 'string' ? q.valid_to : null,
                }
              : null,
            aboveQuoteBps: n0(s.above_quote_bps),
            quoteBeatenBy: n0(s.quote_beaten_by),
          };
        }),
      };
    }),
  };
}

/** Set B's latest price list: per item and supplier the last price paid (null when there is only a quote) and the current quote. */
export type SupplierPrice = {
  itemId: string;
  supplierId: string;
  supplierName: string;
  cost1000: number | null;
  at: string | null;
  quoteCost: number | null;
};
export function parseSupplierPrices(raw: unknown): SupplierPrice[] {
  return (Array.isArray(raw) ? raw : []).map((x) => {
    const o = obj(x);
    return {
      itemId: String(o.item_id ?? ''),
      supplierId: String(o.supplier_id ?? ''),
      supplierName: String(o.supplier_name ?? ''),
      cost1000: n0(o.cost_per_1000),
      at: typeof o.at === 'string' ? o.at : null,
      quoteCost: n0(o.quote_cost),
    };
  });
}

/** Satang per kg / litre (the cost per 1,000 g or ml as it is) or per piece (÷ 1,000, half up). */
export const pricePerBigUnit = (cost1000: number, unit: StockUnit): number =>
  unit === 'pcs' ? Math.round(cost1000 / 1000) : cost1000;

/** Normalise a quote the way the database does: satang per 1,000 base units, half up. */
export const quoteCost1000 = (price: number, perQty: number): number | null =>
  perQty >= 1 && price >= 1 ? Math.floor((price * 1000 + Math.floor(perQty / 2)) / perQty) : null;

export type QuoteFlag = 'above' | 'beaten';
export function quoteFlags(s: VendorSupplierRow): QuoteFlag[] {
  const out: QuoteFlag[] = [];
  if (s.aboveQuoteBps !== null) out.push('above');
  if (s.quoteBeatenBy !== null) out.push('beaten');
  return out;
}
/** 'up' / 'down' when the price moved by more than 1 % over the period, else 'flat'; null without two deliveries. */
export const trendOf = (bps: number | null): 'up' | 'down' | 'flat' | null =>
  bps === null ? null : bps > 100 ? 'up' : bps < -100 ? 'down' : 'flat';

/** One row per item and supplier; prices are baht per kg / litre / piece as plain decimals (spreadsheet-friendly). */
export function vendorCsv(
  c: VendorCompare,
  label: (i: VendorItem) => string,
  header: readonly string[],
): string {
  const p = (v: number | null, u: StockUnit) =>
    v === null ? '' : satangDecimal(pricePerBigUnit(v, u));
  const rows: unknown[][] = [];
  for (const i of c.items)
    for (const s of i.suppliers)
      rows.push([
        label(i),
        i.unit === 'g' ? 'kg' : i.unit === 'ml' ? 'l' : 'pcs',
        s.name,
        s.deliveries,
        p(s.lastCost, i.unit),
        s.lastAt ? s.lastAt.slice(0, 10) : '',
        p(s.avgCost, i.unit),
        p(s.minCost, i.unit),
        s.trendBps === null ? '' : satangDecimal(s.trendBps), // bps ÷ 100 = percent with two decimals
        s.quote ? p(s.quote.cost1000, i.unit) : '',
        quoteFlags(s).join(' '),
        i.cheapestSupplierId === s.supplierId ? 'yes' : '',
        i.cheapestSupplierId === s.supplierId ? satangDecimal(i.saving) : '',
      ]);
  return toCsv(header, rows);
}
