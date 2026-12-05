import type { LocalizedText } from './types';
import type { Satang } from './money';

/**
 * Stock and recipe cost, the pure part. Quantities are whole numbers in a BASE unit (grams, millilitres or pieces) so nothing is ever a
 * float; a cost is satang per 1,000 base units (per kg / litre / 1,000 pieces).
 */
export const STOCK_UNITS = ['g', 'ml', 'pcs'] as const;
export type StockUnit = (typeof STOCK_UNITS)[number];
/** What a person types / reads: grams as g or kg, millilitres as ml or l, pieces as pcs. */
export type InputUnit = 'g' | 'kg' | 'ml' | 'l' | 'pcs';
export const inputUnitsFor = (u: StockUnit): InputUnit[] =>
  u === 'g' ? ['g', 'kg'] : u === 'ml' ? ['ml', 'l'] : ['pcs'];
const FACTOR: Record<InputUnit, number> = { g: 1, kg: 1000, ml: 1, l: 1000, pcs: 1 };

export type StockItem = {
  id: string;
  name: LocalizedText;
  barcode: string | null;
  unit: StockUnit;
  quantity: number;
  costPer1000: Satang;
  lowAt: number;
  active: boolean;
  /** Usable share after trimming (basil leaves of the bunch), 10000 = 100 %. */
  yieldBps: number;
  /** Trim that is used elsewhere (fish bones for stock): not charged to the dish. */
  reuseBps: number;
  /** Goods in this much above the latest price tells the managers (1000 = 10 %; 0 = off). */
  priceAlertBps: number;
  /** `prep` = made in the shop from other items (nam pla prik, stock); `raw` = bought. */
  kind?: 'raw' | 'prep';
  /** `simple` = made to order, no stock of its own; `batch` = made in batches that become lots. */
  prepMode?: 'simple' | 'batch' | null;
  /** What ONE batch makes, in base units. */
  batchQty?: number | null;
  /** Seasoning not worth weighing: it feeds the hidden-cost suggestion instead of recipes. */
  hidden?: boolean;
  /** Acceptable count difference (500 = 5 %); a count outside it needs a reason. null = not checked. */
  countToleranceBps?: number | null;
  /** What the shelf should hold after a delivery (par) and never more than (max), base units. */
  parLevel?: number | null;
  maxLevel?: number | null;
  /** The empty container's weight in grams, to count a part-used container by weighing it. */
  tareG?: number | null;
  /** Shelf-life class (days to the expiry date, warning, how far a date may be pushed). */
  shelfClassId?: string | null;
  /** A few letters a receiver types instead of finding the item in a list ("PRW"). */
  shortCode?: string | null;
  /** The item number inside a supplier's scale label (EAN-13 starting with 2). */
  scalePlu?: string | null;
};
/** What one batch of a prep item uses (usable units). */
export type PrepLine = {
  prepItemId: string;
  itemId: string;
  quantity: number;
  yieldBps?: number | null;
};
/** A set menu's fixed part: `quantity` portions of another dish. */
export type SetPart = { setItemId: string; partItemId: string; quantity: number };
/** One portion uses `quantity` USABLE base units; `yieldBps` overrides the item's yield for this dish. */
export type RecipeLine = {
  menuItemId: string;
  itemId: string;
  quantity: number;
  yieldBps?: number | null;
};

type Yields = Pick<StockItem, 'id' | 'yieldBps'> & Partial<Pick<StockItem, 'reuseBps'>>;

/** Usable quantity → what leaves the shelf: usable ÷ yield, half up (the database's `stock_ap_qty`). */
export function shelfQty(usable: number, yieldBps: number | null | undefined): number {
  const y = yieldBps ?? 10_000;
  if (y >= 10_000) return usable;
  return Math.floor((usable * 10_000 + Math.floor(y / 2)) / y);
}

/** The quantity a dish is CHARGED for: usable ÷ (yield + reused trim), capped at 100 % (no rounding: cost is rounded later). */
export const costedQty = (usable: number, yieldBps: number, reuseBps = 0): number =>
  (usable * 10_000) / Math.min(10_000, Math.max(100, yieldBps) + Math.max(0, reuseBps));

/** "1500" g → { value: "1.5", unit: "kg" }; below 1,000 stays in the base unit. */
export function splitQty(q: number, unit: StockUnit): { value: string; unit: InputUnit } {
  const big = unit === 'g' ? 'kg' : unit === 'ml' ? 'l' : null;
  if (!big || Math.abs(q) < 1000) return { value: String(q), unit };
  const sign = q < 0 ? '-' : '';
  const a = Math.abs(q);
  const whole = Math.floor(a / 1000);
  const frac = String(a % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return { value: `${sign}${whole}${frac ? `.${frac}` : ''}`, unit: big };
}

/** A typed quantity ("1.5" in kg) as whole base units, or null when it is not a number with at most 3 decimals. */
export function parseQty(text: string, unit: InputUnit): number | null {
  const m = /^\s*(-?)(\d{1,9})(?:[.,](\d{1,3}))?\s*$/.exec(text);
  if (!m) return null;
  const f = FACTOR[unit];
  const frac = m[3] ?? '';
  if (frac.length > 0 && f === 1) return null; // no fractions of a gram / ml / piece
  const base = Number(m[2]) * f + (frac ? Number(frac.padEnd(3, '0')) * (f / 1000) : 0);
  if (!Number.isInteger(base) || base > 1_000_000_000) return null;
  return m[1] === '-' ? -base : base;
}

/** What `quantity` base units cost at `costPer1000` satang per 1,000, rounded to the satang. */
export const lineCost = (quantity: number, costPer1000: Satang): Satang =>
  Math.round((quantity * costPer1000) / 1000);

/** The cost of one portion: every ingredient line at the cost on hand. A dish with an unknown ingredient is flagged, not guessed. */
export function dishCost(
  lines: readonly Pick<RecipeLine, 'itemId' | 'quantity' | 'yieldBps'>[],
  items: readonly (Pick<StockItem, 'id' | 'costPer1000'> &
    Partial<Pick<StockItem, 'yieldBps' | 'reuseBps'>>)[],
): { cost: Satang; missing: string[] } {
  const byId = new Map(items.map((i) => [i.id, i]));
  let cost = 0;
  const missing: string[] = [];
  for (const l of lines) {
    const it = byId.get(l.itemId);
    if (!it) missing.push(l.itemId);
    else
      cost += Math.round(
        (costedQty(l.quantity, l.yieldBps ?? it.yieldBps ?? 10_000, it.reuseBps ?? 0) *
          it.costPer1000) /
          1000,
      );
  }
  return { cost, missing };
}

/** The menu price without VAT (a margin is judged on what the shop keeps). */
export const priceBeforeVat = (price: Satang, vatBps: number, inclusive: boolean): Satang =>
  inclusive && vatBps > 0 ? Math.round((price * 10_000) / (10_000 + vatBps)) : price;

/** Gross profit and margin (one decimal, by integer maths: 667 = 66.7 %) — null when the price is not above zero. */
export function margin(price: Satang, cost: Satang): { profit: Satang; pctX10: number } | null {
  if (price <= 0) return null;
  return { profit: price - cost, pctX10: Math.round(((price - cost) * 1000) / price) };
}
export const formatPctX10 = (v: number): string => {
  const a = Math.abs(v);
  return `${v < 0 ? '-' : ''}${Math.floor(a / 10)}.${a % 10}`;
};

export const isLow = (i: Pick<StockItem, 'quantity' | 'lowAt' | 'active'>): boolean =>
  i.active && i.lowAt > 0 && i.quantity <= i.lowAt;

/** What a chosen option uses (per ONE portion), and optionally which recipe ingredient it stands in for ("oat milk instead of milk"). */
export type OptionUse = {
  optionId: string;
  itemId: string;
  quantity: number;
  insteadOf: string | null;
};

/**
 * What a set of sold lines uses up — the same arithmetic the database does when a bill is paid: the dish's recipe (except an ingredient
 * a chosen option stands in for) plus what every chosen option uses, per portion × quantity.
 */
export function consumption(
  sold: readonly { menuItemId: string | null; quantity: number; optionIds?: readonly string[] }[],
  recipes: readonly RecipeLine[],
  optionUse: readonly OptionUse[] = [],
  items: readonly Yields[] = [],
): Map<string, number> {
  const out = new Map<string, number>();
  const yieldOf = new Map(items.map((i) => [i.id, i.yieldBps]));
  const add = (id: string, q: number) => out.set(id, (out.get(id) ?? 0) + q);
  for (const s of sold) {
    if (!s.menuItemId) continue;
    const chosen = optionUse.filter((u) => s.optionIds?.includes(u.optionId));
    const replaced = new Set(chosen.map((u) => u.insteadOf).filter((x): x is string => !!x));
    for (const r of recipes)
      if (r.menuItemId === s.menuItemId && !replaced.has(r.itemId))
        add(r.itemId, shelfQty(r.quantity * s.quantity, r.yieldBps ?? yieldOf.get(r.itemId)));
    for (const u of chosen) add(u.itemId, shelfQty(u.quantity * s.quantity, yieldOf.get(u.itemId)));
  }
  return out;
}

/** How the shop buys an item: "bag 2 kg" = 2,000 g. */
export type StockPack = {
  id: string;
  itemId: string;
  name: string;
  qty: number;
  barcode: string | null;
  supplierId: string | null;
  active: boolean;
};

/** Goods in by pack: N packs of `packQty` base units for `paid` satang in total → base units and a cost per 1,000 (half up). */
export function packReceipt(
  packQty: number,
  packs: number,
  paid: Satang,
): { quantity: number; costPer1000: Satang } | null {
  if (!Number.isInteger(packQty) || !Number.isInteger(packs) || !Number.isInteger(paid))
    return null;
  const quantity = packQty * packs;
  if (quantity < 1 || quantity > 1_000_000_000 || paid < 0) return null;
  return { quantity, costPer1000: Math.floor((paid * 1000 + Math.floor(quantity / 2)) / quantity) };
}

/** A lot: one goods in (or other inflow) at a fixed cost; outflows take the oldest first. */
export type StockLot = {
  id: string;
  itemId: string;
  source: string;
  receivedAt: string;
  qtyIn: number;
  qtyLeft: number;
  costPer1000: Satang;
  expiresOn: string | null;
  packId: string | null;
  supplierId: string | null;
  /** A place (cost centre) holding the lot; null = the shop's main store. */
  placeId?: string | null;
  /** The lot code typed at goods in (the supplier's lot / batch number), if any. */
  code?: string | null;
};

/** What the lots on hand are worth and their weighted cost per 1,000 (null when the shelf is empty). */
export function lotsOnHand(lots: readonly Pick<StockLot, 'qtyLeft' | 'costPer1000'>[]): {
  qty: number;
  value: Satang;
  costPer1000: Satang | null;
} {
  let qty = 0;
  let raw = 0;
  for (const l of lots)
    if (l.qtyLeft > 0) {
      qty += l.qtyLeft;
      raw += l.qtyLeft * l.costPer1000;
    }
  return {
    qty,
    value: Math.round(raw / 1000),
    costPer1000: qty > 0 ? Math.round(raw / qty) : null,
  };
}

/** FIFO: which lots an outflow of `need` base units takes (oldest first) and the part the shelf is short of. */
export function fifoTake(
  lots: readonly Pick<StockLot, 'id' | 'receivedAt' | 'qtyLeft' | 'costPer1000'>[],
  need: number,
  latestCost: Satang,
): { uses: { lotId: string | null; qty: number; costPer1000: Satang }[]; cost: Satang } {
  const open = [...lots]
    .filter((l) => l.qtyLeft > 0)
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
  const uses: { lotId: string | null; qty: number; costPer1000: Satang }[] = [];
  let left = need;
  for (const l of open) {
    if (left <= 0) break;
    const take = Math.min(left, l.qtyLeft);
    uses.push({ lotId: l.id, qty: take, costPer1000: l.costPer1000 });
    left -= take;
  }
  if (left > 0) uses.push({ lotId: null, qty: left, costPer1000: latestCost });
  return { uses, cost: uses.reduce((a, u) => a + Math.floor((u.qty * u.costPer1000) / 1000), 0) };
}

/** A yield test: weighed before, usable after, trim used elsewhere → yield and reuse in basis points (the database's rule). */
export function yieldFromTest(
  before: number,
  usable: number,
  reuse = 0,
): { yieldBps: number; reuseBps: number } | null {
  if (!(before >= 1) || !(usable >= 1) || reuse < 0 || usable + reuse > before) return null;
  const y = Math.max(100, Math.floor((usable * 10_000 + Math.floor(before / 2)) / before));
  const r = Math.min(10_000 - y, Math.floor((reuse * 10_000 + Math.floor(before / 2)) / before));
  return { yieldBps: y, reuseBps: r };
}

/** Where an ingredient is used: every dish whose recipe has it, plus every option that uses it. */
export function whereUsed(
  itemId: string,
  recipes: readonly RecipeLine[],
  optionUse: readonly OptionUse[] = [],
): { dishes: { menuItemId: string; quantity: number }[]; options: string[] } {
  const dishes = recipes
    .filter((r) => r.itemId === itemId)
    .map((r) => ({ menuItemId: r.menuItemId, quantity: r.quantity }));
  const options = [...new Set(optionUse.filter((u) => u.itemId === itemId).map((u) => u.optionId))];
  return { dishes, options };
}

/** What the whole stock is worth at cost (goods that are not there — a negative count — are worth nothing). */
export const stockValue = (items: readonly Pick<StockItem, 'quantity' | 'costPer1000'>[]): Satang =>
  items.reduce((a, i) => a + lineCost(Math.max(0, i.quantity), i.costPer1000), 0);

/** A scanned or typed barcode: letters, digits and dashes, 4–40 long (what the database accepts); anything else is null. */
export function normalizeBarcode(text: string): string | null {
  const t = text.trim();
  return /^[0-9A-Za-z-]{4,40}$/.test(t) ? t : null;
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const int = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0;
};
const nullableInt = (v: unknown): number | null =>
  v === undefined || v === null || v === '' ? null : int(v);

export function parseStockItems(raw: unknown): StockItem[] {
  if (!Array.isArray(raw)) return [];
  const out: StockItem[] = [];
  for (const r of raw) {
    if (!isRec(r) || typeof r.id !== 'string' || !isRec(r.name) || typeof r.name.th !== 'string')
      continue;
    if (!(STOCK_UNITS as readonly unknown[]).includes(r.unit)) continue;
    out.push({
      id: r.id,
      name: {
        th: r.name.th,
        ...(typeof r.name.en === 'string' && r.name.en ? { en: r.name.en } : {}),
      },
      barcode: typeof r.barcode === 'string' && r.barcode ? r.barcode : null,
      unit: r.unit as StockUnit,
      quantity: int(r.quantity),
      costPer1000: int(r.cost_per_1000),
      lowAt: int(r.low_at),
      active: r.active !== false,
      yieldBps: r.yield_bps === undefined || r.yield_bps === null ? 10_000 : int(r.yield_bps),
      reuseBps: int(r.reuse_bps),
      priceAlertBps:
        r.price_alert_bps === undefined || r.price_alert_bps === null
          ? 1000
          : int(r.price_alert_bps),
      kind: r.kind === 'prep' ? 'prep' : 'raw',
      prepMode: r.prep_mode === 'simple' || r.prep_mode === 'batch' ? r.prep_mode : null,
      batchQty: r.batch_qty === undefined || r.batch_qty === null ? null : int(r.batch_qty),
      hidden: r.hidden === true,
      countToleranceBps: nullableInt(r.count_tolerance_bps),
      parLevel: nullableInt(r.par_level),
      maxLevel: nullableInt(r.max_level),
      tareG: nullableInt(r.tare_g),
      shelfClassId: typeof r.shelf_class_id === 'string' ? r.shelf_class_id : null,
      shortCode: typeof r.short_code === 'string' && r.short_code ? r.short_code : null,
      scalePlu: typeof r.scale_plu === 'string' && r.scale_plu ? r.scale_plu : null,
    });
  }
  return out;
}
export function parseRecipeLines(raw: unknown): RecipeLine[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (r): r is Record<string, unknown> =>
        isRec(r) && typeof r.menu_item_id === 'string' && typeof r.item_id === 'string',
    )
    .map((r) => ({
      menuItemId: String(r.menu_item_id),
      itemId: String(r.item_id),
      quantity: int(r.quantity),
      yieldBps: r.yield_bps === undefined || r.yield_bps === null ? null : int(r.yield_bps),
    }))
    .filter((r) => r.quantity > 0);
}

export function parseStockPacks(raw: unknown): StockPack[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (r): r is Record<string, unknown> =>
        isRec(r) &&
        typeof r.id === 'string' &&
        typeof r.item_id === 'string' &&
        typeof r.name === 'string',
    )
    .map((r) => ({
      id: String(r.id),
      itemId: String(r.item_id),
      name: String(r.name),
      qty: int(r.qty),
      barcode: typeof r.barcode === 'string' && r.barcode ? r.barcode : null,
      supplierId: typeof r.supplier_id === 'string' ? r.supplier_id : null,
      active: r.active !== false,
    }))
    .filter((p) => p.qty > 0);
}

export function parseStockLots(raw: unknown): StockLot[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (r): r is Record<string, unknown> =>
        isRec(r) && typeof r.id === 'string' && typeof r.item_id === 'string',
    )
    .map((r) => ({
      id: String(r.id),
      itemId: String(r.item_id),
      source: typeof r.source === 'string' ? r.source : 'receive',
      receivedAt: typeof r.received_at === 'string' ? r.received_at : '',
      qtyIn: int(r.qty_in),
      qtyLeft: int(r.qty_left),
      costPer1000: int(r.cost_per_1000),
      expiresOn: typeof r.expires_on === 'string' ? r.expires_on : null,
      packId: typeof r.pack_id === 'string' ? r.pack_id : null,
      supplierId: typeof r.supplier_id === 'string' ? r.supplier_id : null,
      placeId: typeof r.place_id === 'string' ? r.place_id : null,
      code: typeof r.code === 'string' && r.code.trim() ? r.code.trim() : null,
    }));
}

export function parseOptionUse(raw: unknown): OptionUse[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (r): r is Record<string, unknown> =>
        isRec(r) && typeof r.option_id === 'string' && typeof r.item_id === 'string',
    )
    .map((r) => ({
      optionId: String(r.option_id),
      itemId: String(r.item_id),
      quantity: int(r.quantity),
      insteadOf: typeof r.instead_of === 'string' ? r.instead_of : null,
    }))
    .filter((r) => r.quantity > 0);
}

export function parsePrepLines(raw: unknown): PrepLine[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (r): r is Record<string, unknown> =>
        isRec(r) && typeof r.prep_item_id === 'string' && typeof r.item_id === 'string',
    )
    .map((r) => ({
      prepItemId: String(r.prep_item_id),
      itemId: String(r.item_id),
      quantity: int(r.quantity),
      yieldBps: r.yield_bps === undefined || r.yield_bps === null ? null : int(r.yield_bps),
    }))
    .filter((r) => r.quantity > 0);
}
export function parseSetParts(raw: unknown): SetPart[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (r): r is Record<string, unknown> =>
        isRec(r) && typeof r.set_item_id === 'string' && typeof r.part_item_id === 'string',
    )
    .map((r) => ({
      setItemId: String(r.set_item_id),
      partItemId: String(r.part_item_id),
      quantity: Math.max(1, int(r.quantity)),
    }));
}

/** A prep item made to order (no stock of its own): sales and batches take its ingredients instead. */
export const isSimplePrep = (
  i: Pick<StockItem, 'kind' | 'prepMode' | 'batchQty'> | undefined,
): boolean => !!i && i.kind === 'prep' && i.prepMode === 'simple' && (i.batchQty ?? 0) > 0;

/**
 * What `qty` shelf units of an item really take (the database's `stock_explode`): a prep item made to order becomes its
 * ingredients (usable ÷ yield, scaled by the batch), up to 4 levels deep; anything else stays as it is. Unrounded.
 */
export function explode(
  itemId: string,
  qty: number,
  items: readonly Pick<StockItem, 'id' | 'yieldBps' | 'kind' | 'prepMode' | 'batchQty'>[],
  prepLines: readonly PrepLine[],
): Map<string, number> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out = new Map<string, number>();
  const walk = (id: string, q: number, depth: number) => {
    const it = byId.get(id);
    if (!it || !isSimplePrep(it)) {
      out.set(id, (out.get(id) ?? 0) + q);
      return;
    }
    if (depth >= 4) return;
    for (const pl of prepLines)
      if (pl.prepItemId === id) {
        const child = byId.get(pl.itemId);
        walk(
          pl.itemId,
          (((q * pl.quantity) / (it.batchQty ?? 1)) * 10_000) /
            (pl.yieldBps ?? child?.yieldBps ?? 10_000),
          depth + 1,
        );
      }
  };
  walk(itemId, qty, 0);
  return out;
}

/**
 * The items with the cost a plate uses: what the lots on hand cost (FIFO, weighted), the latest price when the shelf is empty,
 * and for a prep item made to order what its ingredients cost per unit it makes (the database's `stock_unit_cost`).
 */
export function costedItems<T extends StockItem>(
  items: readonly T[],
  lots: readonly Pick<StockLot, 'itemId' | 'qtyLeft' | 'costPer1000'>[],
  prepLines: readonly PrepLine[] = [],
): T[] {
  const base = new Map<string, number>();
  for (const i of items) {
    const c = lotsOnHand(lots.filter((l) => l.itemId === i.id)).costPer1000;
    base.set(i.id, c ?? i.costPer1000);
  }
  const byId = new Map(items.map((i) => [i.id, i]));
  const unit = (id: string, depth: number): number => {
    const it = byId.get(id);
    if (!it) return 0;
    if (!isSimplePrep(it)) return base.get(id) ?? 0;
    if (depth >= 4) return 0;
    let sum = 0;
    for (const pl of prepLines)
      if (pl.prepItemId === id) {
        const c = byId.get(pl.itemId);
        if (!c) continue;
        sum +=
          costedQty(pl.quantity, pl.yieldBps ?? c.yieldBps, c.reuseBps) *
          unit(pl.itemId, depth + 1);
      }
    return sum / (it.batchQty ?? 1);
  };
  return items.map((i) => ({
    ...i,
    costPer1000: isSimplePrep(i) ? Math.round(unit(i.id, 0)) : (base.get(i.id) ?? i.costPer1000),
  }));
}

/** A set menu's ingredient cost: its own recipe plus every fixed part × quantity. */
export function setCost(
  setItemId: string,
  recipes: readonly RecipeLine[],
  parts: readonly SetPart[],
  items: Parameters<typeof dishCost>[1],
): { cost: Satang; missing: string[] } {
  const own = dishCost(
    recipes.filter((r) => r.menuItemId === setItemId),
    items,
  );
  let cost = own.cost;
  const missing = [...own.missing];
  for (const p of parts)
    if (p.setItemId === setItemId) {
      const c = dishCost(
        recipes.filter((r) => r.menuItemId === p.partItemId),
        items,
      );
      cost += c.cost * p.quantity;
      missing.push(...c.missing);
    }
  return { cost, missing };
}

/** The plate cost with the hidden share (seasoning, frying oil) on top, half up. */
export const withHidden = (cost: Satang, hiddenBps: number): Satang =>
  Math.round((cost * (10_000 + Math.max(0, hiddenBps))) / 10_000);

/** Frying oil per portion: what one change uses ÷ the portions fried before it is changed (whole base units, at least 1). */
export function perPortion(perChange: number, portions: number): number | null {
  if (!Number.isInteger(perChange) || !Number.isInteger(portions) || perChange < 1 || portions < 1)
    return null;
  return Math.max(1, Math.round(perChange / portions));
}
