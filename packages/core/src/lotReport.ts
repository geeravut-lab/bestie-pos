import type { StockLot } from './stock';

/**
 * Stock by lot (owner order 5 Dec 2026). Every goods in is a lot with its own cost; every outflow takes the oldest lots
 * first (FIFO by the date received, owner decision 3 Dec and again 5 Dec). This report shows, for one moment, what each
 * lot received, where it went (sales, waste, issues to places, …) and what is left at its own cost. It is computed from
 * the append-only lot uses, so a past date always gives the same answer.
 */

/** A use of a lot: an outflow move took `qty` base units from it. */
export type LotUse = { lotId: string; qty: number; at: string; kind: string };

/** Where the quantity of a lot went, grouped for people (the move kinds of the stock ledger). */
export type LotUseGroup =
  'sale' | 'waste' | 'issue' | 'transfer' | 'production' | 'count' | 'other';

export const LOT_USE_GROUPS: readonly LotUseGroup[] = [
  'sale',
  'waste',
  'issue',
  'transfer',
  'production',
  'count',
  'other',
];

export function lotUseGroup(kind: string): LotUseGroup {
  switch (kind) {
    case 'sale':
      return 'sale';
    case 'waste':
      return 'waste';
    case 'issue':
    case 'issue_return':
    case 'use':
      return 'issue';
    case 'transfer_out':
      return 'transfer';
    case 'production_use':
      return 'production';
    case 'count':
    case 'adjust':
      return 'count';
    default:
      return 'other';
  }
}

export type LotReportRow = {
  lot: StockLot;
  /** Base units taken out of the lot up to the moment asked, by group. */
  used: Record<LotUseGroup, number>;
  usedTotal: number;
  /** Base units still in the lot at the moment asked. */
  left: number;
  /** Satang: what is left, at the lot's own cost. */
  value: number;
  /** Whole days between receiving and the moment asked. */
  daysOnHand: number;
  /** Days until the expiry date (negative = past it), null when the lot has no date. */
  daysToExpiry: number | null;
};

const DAY = 86_400_000;
const bkkDate = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(iso));

/**
 * One row per lot received at or before `asOf` (an instant), with the uses made at or before it. Lots that were empty at
 * that moment are left out unless `includeEmpty`. Rows are sorted by item, then oldest lot first (the order FIFO uses).
 */
export function lotReport(
  lots: readonly StockLot[],
  uses: readonly LotUse[],
  asOf: string,
  opts: { includeEmpty?: boolean } = {},
): LotReportRow[] {
  const cut = Date.parse(asOf);
  const byLot = new Map<string, LotUse[]>();
  for (const u of uses) {
    if (Date.parse(u.at) > cut) continue;
    const list = byLot.get(u.lotId);
    if (list) list.push(u);
    else byLot.set(u.lotId, [u]);
  }
  const asOfDay = Date.parse(`${bkkDate(asOf)}T00:00:00Z`);
  const rows: LotReportRow[] = [];
  for (const lot of lots) {
    if (!lot.receivedAt || Date.parse(lot.receivedAt) > cut) continue;
    const used = Object.fromEntries(LOT_USE_GROUPS.map((g) => [g, 0])) as Record<
      LotUseGroup,
      number
    >;
    let usedTotal = 0;
    for (const u of byLot.get(lot.id) ?? []) {
      used[lotUseGroup(u.kind)] += u.qty;
      usedTotal += u.qty;
    }
    const left = Math.max(0, lot.qtyIn - usedTotal);
    if (left === 0 && !opts.includeEmpty) continue;
    const recDay = Date.parse(`${bkkDate(lot.receivedAt)}T00:00:00Z`);
    rows.push({
      lot,
      used,
      usedTotal,
      left,
      value: Math.round((left * lot.costPer1000) / 1000),
      daysOnHand: Math.max(0, Math.round((asOfDay - recDay) / DAY)),
      daysToExpiry: lot.expiresOn
        ? Math.round((Date.parse(`${lot.expiresOn}T00:00:00Z`) - asOfDay) / DAY)
        : null,
    });
  }
  return rows.sort(
    (a, b) =>
      a.lot.itemId.localeCompare(b.lot.itemId) ||
      a.lot.receivedAt.localeCompare(b.lot.receivedAt) ||
      a.lot.id.localeCompare(b.lot.id),
  );
}

/** Totals of a set of rows (an item, or the whole report). */
export function lotTotals(rows: readonly LotReportRow[]): {
  lots: number;
  left: number;
  value: number;
} {
  return rows.reduce(
    (s, r) => ({ lots: s.lots + 1, left: s.left + r.left, value: s.value + r.value }),
    { lots: 0, left: 0, value: 0 },
  );
}

/**
 * What a lot label and the lots table call a lot: the code typed at goods in, else a short reference made from its id
 * ("L-3F9A2C1B"), so every lot has something to write on the shelf.
 */
export function lotRef(lot: Pick<StockLot, 'id'> & { code?: string | null }): string {
  const c = lot.code?.trim();
  if (c) return c;
  return `L-${lot.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}

/** Order in which lots of one item should be used on the shelf: 1 = the oldest lot still holding stock. */
export function fifoOrder(
  lots: readonly Pick<StockLot, 'id' | 'itemId' | 'receivedAt' | 'qtyLeft'>[],
): Map<string, number> {
  const out = new Map<string, number>();
  const byItem = new Map<string, Pick<StockLot, 'id' | 'itemId' | 'receivedAt' | 'qtyLeft'>[]>();
  for (const l of lots) {
    if (l.qtyLeft <= 0) continue;
    const list = byItem.get(l.itemId);
    if (list) list.push(l);
    else byItem.set(l.itemId, [l]);
  }
  for (const list of byItem.values()) {
    list
      .slice()
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id))
      .forEach((l, i) => out.set(l.id, i + 1));
  }
  return out;
}
