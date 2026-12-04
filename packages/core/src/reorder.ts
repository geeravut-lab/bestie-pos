import type { Satang } from './money';
import { isLow } from './stock';
import type { StockItem, StockPack } from './stock';
import type { SupplierPrice } from './vendorPrices';

/**
 * Low stock → draft purchase orders (Stock v2 shortcut). Pure: the screen pre-fills the existing purchase-order form with
 * these groups and nothing is saved until a person saves each draft.
 */
type ReorderItem = Pick<StockItem, 'id' | 'quantity' | 'lowAt' | 'active' | 'costPer1000'> &
  Partial<Pick<StockItem, 'kind' | 'parLevel' | 'maxLevel'>>;

/** An item worth re-ordering: active, bought (not a prep item made in the shop), at or below its low level or below zero. */
export const needsReorder = (i: ReorderItem): boolean =>
  i.active && i.kind !== 'prep' && (isLow(i) || i.quantity < 0);

/** What the shelf should hold after the delivery: the par level, else the max level, else twice the low level (base units). */
export function reorderTarget(i: Pick<ReorderItem, 'lowAt' | 'parLevel' | 'maxLevel'>): number {
  if ((i.parLevel ?? 0) > 0) return i.parLevel!;
  if ((i.maxLevel ?? 0) > 0) return i.maxLevel!;
  return 2 * Math.max(0, i.lowAt);
}

/**
 * How much to order, in base units: target − what is on hand (stock below zero counts as an empty shelf), rounded UP to whole
 * packs when the item is bought in packs. 0 when nothing is needed.
 */
export function reorderQty(
  i: Pick<ReorderItem, 'quantity' | 'lowAt' | 'parLevel' | 'maxLevel'>,
  packQty?: number | null,
): number {
  const need = reorderTarget(i) - Math.max(0, i.quantity);
  if (need <= 0) return 0;
  if (packQty && packQty > 0) return Math.ceil(need / packQty) * packQty;
  return need;
}

export type ReorderLine = {
  itemId: string;
  /** base units (g / ml / pcs) */
  qty: number;
  /** the price the draft starts with: this supplier's latest price, else the item's latest price */
  costPer1000: Satang;
  /** the pack the quantity was rounded to, and how many of it (null = loose units) */
  packId: string | null;
  packs: number | null;
};
export type ReorderGroup = {
  /** the item's usual supplier; null = unknown, the person picks one */
  supplierId: string | null;
  supplierName: string | null;
  lines: ReorderLine[];
};

/** The supplier an item usually comes from: the one that delivered it last, else the supplier named on its pack. */
export function usualSupplier(
  itemId: string,
  prices: readonly SupplierPrice[],
  packs: readonly StockPack[],
): string | null {
  let best: SupplierPrice | null = null;
  for (const p of prices)
    if (p.itemId === itemId && p.cost1000 !== null && p.at && (!best || p.at > best.at!)) best = p;
  if (best) return best.supplierId;
  return packs.find((p) => p.itemId === itemId && p.active && p.supplierId)?.supplierId ?? null;
}

/**
 * Draft purchase orders for every item that needs re-ordering, one per usual supplier (items without a known supplier go into
 * one draft with no supplier, last). Lines keep the order of `items`; suppliers come in the order their first item appears.
 */
export function lowStockOrders(
  items: readonly ReorderItem[],
  packs: readonly StockPack[],
  prices: readonly SupplierPrice[],
): ReorderGroup[] {
  const groups = new Map<string, ReorderGroup>();
  for (const it of items) {
    if (!needsReorder(it)) continue;
    const supplierId = usualSupplier(it.id, prices, packs);
    const mine = packs.filter((p) => p.itemId === it.id && p.active && p.qty > 0);
    const pack = mine.find((p) => supplierId !== null && p.supplierId === supplierId) ?? mine[0];
    const qty = reorderQty(it, pack?.qty);
    if (qty <= 0) continue;
    const price = supplierId
      ? prices.find((p) => p.itemId === it.id && p.supplierId === supplierId)
      : undefined;
    const key = supplierId ?? '';
    const g = groups.get(key) ?? {
      supplierId,
      supplierName: price?.supplierName ?? null,
      lines: [],
    };
    if (!g.supplierName && price?.supplierName) g.supplierName = price.supplierName;
    g.lines.push({
      itemId: it.id,
      qty,
      costPer1000: price?.cost1000 ?? price?.quoteCost ?? it.costPer1000,
      packId: pack?.id ?? null,
      packs: pack ? qty / pack.qty : null,
    });
    groups.set(key, g);
  }
  const all = [...groups.values()];
  return [...all.filter((g) => g.supplierId !== null), ...all.filter((g) => g.supplierId === null)];
}

/** Base units as a person types them: kg for grams, litres for millilitres (up to 3 decimals), pieces as they are. */
export function bigQtyText(q: number, unit: StockItem['unit']): string {
  if (unit === 'pcs') return String(q);
  const sign = q < 0 ? '-' : '';
  const a = Math.abs(q);
  const frac = String(a % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return `${sign}${Math.floor(a / 1000)}${frac ? `.${frac}` : ''}`;
}
