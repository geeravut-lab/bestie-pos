/**
 * Restaurant ops round 2: places (cost centres that hold stock), counts, expiry and the monthly stock report.
 * Pure helpers; the database (migration 100) books every move and owns every number that is stored.
 */
import type { LocalizedText } from './types';
import type { StockUnit } from './stock';

export const PLACE_PURPOSES = ['staff_food', 'chef_table', 'event', 'bar', 'other'] as const;
export type PlacePurpose = (typeof PLACE_PURPOSES)[number];
export const COUNT_FREQUENCIES = ['daily', 'weekly', 'monthly'] as const;
export type CountFrequency = (typeof COUNT_FREQUENCIES)[number];
export const LOT_ACTIONS = ['use_first', 'promote', 'transform', 'freeze', 'waste'] as const;
export type LotAction = (typeof LOT_ACTIONS)[number] | 'extend';

export type StockPlace = {
  id: string;
  name: LocalizedText;
  purpose: PlacePurpose;
  active: boolean;
};
export type PlaceItem = {
  placeId: string;
  itemId: string;
  quantity: number;
  parLevel: number | null;
};
export type ShelfClass = {
  id: string;
  name: LocalizedText;
  /** null: the date printed on the pack */
  days: number | null;
  warnDays: number;
  maxExtendDays: number;
};
export type CountPlan = {
  id: string;
  placeId: string | null;
  name: string;
  frequency: CountFrequency;
  weekday: number | null;
  monthDay: number | null;
  itemIds: string[];
  blind: boolean;
  active: boolean;
};
export type ExpiringLot = {
  lotId: string;
  itemId: string;
  name: LocalizedText;
  unit: StockUnit;
  placeId: string | null;
  placeName: LocalizedText | null;
  qtyLeft: number;
  value: number;
  expiresOn: string;
  daysLeft: number;
  className: LocalizedText | null;
  canExtend: boolean;
  maxExpiresOn: string | null;
  lastAction: string | null;
};
export type MonthLine = {
  itemId: string;
  name: LocalizedText;
  unit: StockUnit;
  openingQty: number;
  openingValue: number;
  inQty: number;
  inValue: number;
  salesQty: number;
  salesValue: number;
  productionQty: number;
  productionValue: number;
  issuedQty: number;
  issuedValue: number;
  wasteQty: number;
  wasteValue: number;
  otherOutQty: number;
  otherOutValue: number;
  countQty: number;
  countValue: number;
  closingQty: number;
  closingValue: number;
  usageQty: number;
  usageValue: number;
};
export type MonthReport = {
  month: string;
  lines: MonthLine[];
  totals: Record<
    | 'openingValue'
    | 'inValue'
    | 'usageValue'
    | 'issuedValue'
    | 'wasteValue'
    | 'countValue'
    | 'closingValue',
    number
  >;
};
export type VarianceLine = {
  itemId: string;
  name: LocalizedText;
  unit: StockUnit;
  usedQty: number;
  usedValue: number;
  countQty: number;
  countValue: number;
  wasteQty: number;
  wasteValue: number;
  /** count difference ÷ what was used, basis points; null when nothing was used */
  varianceBps: number | null;
};
export type PrepPlanLine = {
  itemId: string;
  name: LocalizedText;
  unit: StockUnit;
  onHand: number;
  batchQty: number;
  forecast: number;
  par: number;
  need: number;
  batches: number;
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0;
};
const nnum = (v: unknown): number | null =>
  v === null || v === undefined || v === '' ? null : num(v);
const name = (v: unknown): LocalizedText | null =>
  isRec(v) && typeof v.th === 'string'
    ? { th: v.th, ...(typeof v.en === 'string' && v.en ? { en: v.en } : {}) }
    : null;
const unit = (v: unknown): StockUnit => (v === 'ml' || v === 'pcs' ? v : 'g');
const rows = (raw: unknown): Record<string, unknown>[] =>
  Array.isArray(raw) ? raw.filter(isRec) : [];

export function parsePlaces(raw: unknown): StockPlace[] {
  return rows(raw).flatMap((r) => {
    const n = name(r.name);
    if (typeof r.id !== 'string' || !n) return [];
    const purpose = (PLACE_PURPOSES as readonly unknown[]).includes(r.purpose)
      ? (r.purpose as PlacePurpose)
      : 'other';
    return [{ id: r.id, name: n, purpose, active: r.active !== false }];
  });
}
export function parsePlaceItems(raw: unknown): PlaceItem[] {
  return rows(raw).flatMap((r) =>
    typeof r.place_id === 'string' && typeof r.item_id === 'string'
      ? [
          {
            placeId: r.place_id,
            itemId: r.item_id,
            quantity: num(r.quantity),
            parLevel: nnum(r.par_level),
          },
        ]
      : [],
  );
}
export function parseShelfClasses(raw: unknown): ShelfClass[] {
  return rows(raw).flatMap((r) => {
    const n = name(r.name);
    if (typeof r.id !== 'string' || !n) return [];
    return [
      {
        id: r.id,
        name: n,
        days: nnum(r.days),
        warnDays: num(r.warn_days),
        maxExtendDays: num(r.max_extend_days),
      },
    ];
  });
}
export function parseCountPlans(raw: unknown): CountPlan[] {
  return rows(raw).flatMap((r) => {
    if (typeof r.id !== 'string' || typeof r.name !== 'string') return [];
    if (!(COUNT_FREQUENCIES as readonly unknown[]).includes(r.frequency)) return [];
    return [
      {
        id: r.id,
        placeId: typeof r.place_id === 'string' ? r.place_id : null,
        name: r.name,
        frequency: r.frequency as CountFrequency,
        weekday: nnum(r.weekday),
        monthDay: nnum(r.month_day),
        itemIds: Array.isArray(r.item_ids)
          ? r.item_ids.filter((x): x is string => typeof x === 'string')
          : [],
        blind: r.blind === true,
        active: r.active !== false,
      },
    ];
  });
}
export function parseExpiring(raw: unknown): ExpiringLot[] {
  return rows(raw).flatMap((r) => {
    const n = name(r.name);
    if (
      typeof r.lot_id !== 'string' ||
      typeof r.item_id !== 'string' ||
      !n ||
      typeof r.expires_on !== 'string'
    )
      return [];
    return [
      {
        lotId: r.lot_id,
        itemId: r.item_id,
        name: n,
        unit: unit(r.unit),
        placeId: typeof r.place_id === 'string' ? r.place_id : null,
        placeName: name(r.place_name),
        qtyLeft: num(r.qty_left),
        value: num(r.value),
        expiresOn: r.expires_on,
        daysLeft: num(r.days_left),
        className: name(r.class_name),
        canExtend: r.can_extend === true,
        maxExpiresOn: typeof r.max_expires_on === 'string' ? r.max_expires_on : null,
        lastAction: typeof r.last_action === 'string' ? r.last_action : null,
      },
    ];
  });
}
export function parseMonthReport(raw: unknown): MonthReport | null {
  if (!isRec(raw)) return null;
  const t = isRec(raw.totals) ? raw.totals : {};
  return {
    month: typeof raw.month === 'string' ? raw.month : '',
    lines: rows(raw.items).flatMap((r) => {
      const n = name(r.name);
      if (typeof r.item_id !== 'string' || !n) return [];
      return [
        {
          itemId: r.item_id,
          name: n,
          unit: unit(r.unit),
          openingQty: num(r.opening_qty),
          openingValue: num(r.opening_value),
          inQty: num(r.in_qty),
          inValue: num(r.in_value),
          salesQty: num(r.sales_qty),
          salesValue: num(r.sales_value),
          productionQty: num(r.production_qty),
          productionValue: num(r.production_value),
          issuedQty: num(r.issued_qty),
          issuedValue: num(r.issued_value),
          wasteQty: num(r.waste_qty),
          wasteValue: num(r.waste_value),
          otherOutQty: num(r.other_out_qty),
          otherOutValue: num(r.other_out_value),
          countQty: num(r.count_qty),
          countValue: num(r.count_value),
          closingQty: num(r.closing_qty),
          closingValue: num(r.closing_value),
          usageQty: num(r.usage_qty),
          usageValue: num(r.usage_value),
        },
      ];
    }),
    totals: {
      openingValue: num(t.opening_value),
      inValue: num(t.in_value),
      usageValue: num(t.usage_value),
      issuedValue: num(t.issued_value),
      wasteValue: num(t.waste_value),
      countValue: num(t.count_value),
      closingValue: num(t.closing_value),
    },
  };
}
export function parseVariance(raw: unknown): VarianceLine[] {
  return rows(raw).flatMap((r) => {
    const n = name(r.name);
    if (typeof r.item_id !== 'string' || !n) return [];
    return [
      {
        itemId: r.item_id,
        name: n,
        unit: unit(r.unit),
        usedQty: num(r.used_qty),
        usedValue: num(r.used_value),
        countQty: num(r.count_qty),
        countValue: num(r.count_value),
        wasteQty: num(r.waste_qty),
        wasteValue: num(r.waste_value),
        varianceBps: nnum(r.variance_bps),
      },
    ];
  });
}
export function parsePrepPlan(raw: unknown): PrepPlanLine[] {
  return rows(raw).flatMap((r) => {
    const n = name(r.name);
    if (typeof r.item_id !== 'string' || !n) return [];
    return [
      {
        itemId: r.item_id,
        name: n,
        unit: unit(r.unit),
        onHand: num(r.on_hand),
        batchQty: num(r.batch_qty),
        forecast: num(r.forecast),
        par: num(r.par),
        need: num(r.need),
        batches: num(r.batches),
      },
    ];
  });
}

/**
 * What a count line adds up to, in base units: whole packs × their size + loose units + (what a part-used container
 * weighs − the empty container) for items kept in grams. Null when any figure is not a whole number ≥ 0 or the weight
 * is lighter than the container.
 */
export function countTotal(p: {
  packs?: number;
  packQty?: number;
  loose?: number;
  gross?: number;
  tare?: number | null;
}): number | null {
  const ok = (v: number | undefined) => v === undefined || (Number.isInteger(v) && v >= 0);
  if (![p.packs, p.packQty, p.loose, p.gross].every(ok)) return null;
  let total = (p.packs ?? 0) * (p.packQty ?? 0) + (p.loose ?? 0);
  if (p.gross !== undefined && p.gross > 0) {
    const tare = p.tare ?? 0;
    if (p.gross < tare) return null;
    total += p.gross - tare;
  }
  return total;
}

/** The same rule as the database's count_over: outside the acceptable difference? (null tolerance = never) */
export function countOver(
  expected: number,
  counted: number,
  toleranceBps: number | null | undefined,
): boolean {
  if (toleranceBps === null || toleranceBps === undefined || counted === expected) return false;
  if (expected <= 0) return true;
  return Math.abs(counted - expected) * 10_000 > expected * toleranceBps;
}

/** ISO weekday 1 = Monday … 7 of a YYYY-MM-DD date. */
const isoWeekday = (iso: string): number => {
  const d = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};

/**
 * Is a count of this plan due today? daily: not counted yet today; weekly: today is its weekday and not counted
 * today, or a whole week passed without a count; monthly: on / after its day this month and not counted since that day.
 */
export function planDue(plan: CountPlan, lastCount: string | null, today: string): boolean {
  if (!plan.active) return false;
  const last = lastCount ? lastCount.slice(0, 10) : null;
  if (plan.frequency === 'daily') return last !== today;
  if (plan.frequency === 'weekly') {
    if (last === today) return false;
    if (isoWeekday(today) === plan.weekday) return true;
    if (!last) return false;
    const days = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86_400_000;
    return days >= 7;
  }
  const day = Number(today.slice(8, 10));
  if (day < (plan.monthDay ?? 1)) return false;
  const since = `${today.slice(0, 8)}${String(plan.monthDay ?? 1).padStart(2, '0')}`;
  return !last || last < since;
}

/** The lines a plan counts: its own list, or every active, countable item (not a prep made to order). */
export function planItems<
  T extends { id: string; active: boolean; kind?: string; prepMode?: string | null },
>(plan: Pick<CountPlan, 'itemIds'>, items: T[]): T[] {
  const countable = items.filter(
    (i) => i.active && !(i.kind === 'prep' && i.prepMode === 'simple'),
  );
  if (plan.itemIds.length === 0) return countable;
  const want = new Set(plan.itemIds);
  return countable.filter((i) => want.has(i.id));
}

/** A YYYY-MM month of the Bangkok calendar that is `back` months before the one `today` is in. */
export function monthBack(today: string, back: number): string {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1 - back;
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** How soon a lot runs out of date, for its badge. */
export function expiryLevel(daysLeft: number): 'expired' | 'today' | 'soon' {
  return daysLeft < 0 ? 'expired' : daysLeft === 0 ? 'today' : 'soon';
}
