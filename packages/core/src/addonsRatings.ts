/**
 * Popular add-ons with their cost, and guest ratings per dish (migration 110). The database computes the figures
 * (`addon_report`, `dish_ratings_report`, `guest_dish_lines`); these are the shapes and the small arithmetic the screens use.
 * Money is integer satang; ratings are whole stars 1–5; averages are kept as hundredths of a star (3.88 → 388).
 */

type Name = { th: string; en?: string };
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};
const int = (v: unknown): number => Math.round(num(v));
const nameOf = (v: unknown): Name => {
  if (!isRec(v)) return { th: '' };
  const en = str(v.en);
  return en ? { th: str(v.th), en } : { th: str(v.th) };
};
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRec) : []);
/** 3.875 / "3.88" → 388; null stays null */
const x100 = (v: unknown): number | null =>
  v === null || v === undefined || v === '' ? null : Math.round(num(v) * 100);

// ── add-ons ─────────────────────────────────────────────────────────────────────
export type AddonOption = {
  optionId: string;
  name: Name;
  groupName: Name;
  /** the option's price change on the menu now, satang */
  priceDelta: number;
  /** portions it was chosen on */
  times: number;
  /** order lines that carried it */
  lines: number;
  /** lines / portions of the dishes that offer it */
  offerLines: number;
  offerQty: number;
  /** extra revenue before VAT, satang */
  revenue: number;
  /** false when the option uses no stock and stands for no dish (its cost is unknown, not zero) */
  costKnown: boolean;
  /** what all its uses cost at the lots on hand, satang (with the dish's hidden cost % on its ingredients, migration 114) */
  cost: number;
  /** the part of `cost` that is the hidden cost %, satang; null when the database predates migration 114 */
  hiddenCost: number | null;
  freeWithCost: boolean;
};
export type AddonDish = {
  itemId: string;
  name: Name;
  lines: number;
  qty: number;
  top: { optionId: string; name: Name; times: number; lines: number }[];
};
export type AddonReport = {
  bills: number;
  lines: number;
  options: AddonOption[];
  dishes: AddonDish[];
};

export function parseAddonReport(raw: unknown): AddonReport | null {
  if (!isRec(raw)) return null;
  return {
    bills: int(raw.bills),
    lines: int(raw.lines),
    options: arr(raw.options).map((o) => ({
      optionId: str(o.option_id),
      name: nameOf(o.name),
      groupName: nameOf(o.group_name),
      priceDelta: int(o.price_delta),
      times: int(o.times),
      lines: int(o.lines),
      offerLines: int(o.offer_lines),
      offerQty: int(o.offer_qty),
      revenue: int(o.revenue),
      costKnown: o.cost_known === true,
      cost: int(o.cost),
      hiddenCost: o.hidden_cost === undefined || o.hidden_cost === null ? null : int(o.hidden_cost),
      freeWithCost: o.free_with_cost === true,
    })),
    dishes: arr(raw.dishes).map((d) => ({
      itemId: str(d.item_id),
      name: nameOf(d.name),
      lines: int(d.lines),
      qty: int(d.qty),
      top: arr(d.top).map((t) => ({
        optionId: str(t.option_id),
        name: nameOf(t.name),
        times: int(t.times),
        lines: int(t.lines),
      })),
    })),
  };
}

/** Attach rate, basis points: lines with the option ÷ lines of the dishes that offer it. */
export const attachBps = (o: Pick<AddonOption, 'lines' | 'offerLines'>): number =>
  o.offerLines > 0 ? Math.round((o.lines * 10_000) / o.offerLines) : 0;
/** What one use costs, satang (null when the cost is unknown). */
export const costPerUse = (o: Pick<AddonOption, 'cost' | 'times' | 'costKnown'>): number | null =>
  o.costKnown && o.times > 0 ? Math.round(o.cost / o.times) : null;
/** The hidden-cost part of one use, satang (null when unknown or none). */
export const hiddenPerUse = (
  o: Pick<AddonOption, 'hiddenCost' | 'times' | 'costKnown'>,
): number | null =>
  o.costKnown && o.hiddenCost !== null && o.hiddenCost > 0 && o.times > 0
    ? Math.round(o.hiddenCost / o.times)
    : null;
/** Margin of all its uses, satang (null when the cost is unknown). */
export const addonMargin = (
  o: Pick<AddonOption, 'revenue' | 'cost' | 'costKnown'>,
): number | null => (o.costKnown ? o.revenue - o.cost : null);
/** Margin of one use, satang. */
export const marginPerUse = (
  o: Pick<AddonOption, 'revenue' | 'cost' | 'costKnown' | 'times'>,
): number | null => {
  const m = addonMargin(o);
  return m === null || o.times <= 0 ? null : Math.round(m / o.times);
};

// ── dish ratings ────────────────────────────────────────────────────────────────
export const RATING_COMMENT_MAX = 200;
export type DishRatingRule = { lowAvgX100: number; minCount: number; guestOn: boolean };
export const DEFAULT_DISH_RATING_RULE: DishRatingRule = {
  lowAvgX100: 350,
  minCount: 5,
  guestOn: true,
};
export type DishRatingItem = {
  itemId: string;
  name: Name;
  count: number;
  /** hundredths of a star, null when nobody rated it in the period */
  avgX100: number | null;
  /** ratings of 1–2 stars */
  low: number;
  prevCount: number;
  prevAvgX100: number | null;
  flagged: boolean;
  comments: { rating: number; comment: string; at: string; source: 'guest' | 'staff' }[];
};
export type DishRatingsReport = {
  rule: DishRatingRule;
  totals: {
    count: number;
    avgX100: number | null;
    prevCount: number;
    prevAvgX100: number | null;
    guest: number;
  };
  items: DishRatingItem[];
};

export function parseDishRatings(raw: unknown): DishRatingsReport | null {
  if (!isRec(raw)) return null;
  const r = isRec(raw.rule) ? raw.rule : {};
  const t = isRec(raw.totals) ? raw.totals : {};
  return {
    rule: {
      lowAvgX100: r.low_avg_x100 === undefined ? 350 : int(r.low_avg_x100),
      minCount: r.min_count === undefined ? 5 : int(r.min_count),
      guestOn: r.guest_on !== false,
    },
    totals: {
      count: int(t.count),
      avgX100: x100(t.avg),
      prevCount: int(t.prev_count),
      prevAvgX100: x100(t.prev_avg),
      guest: int(t.guest),
    },
    items: arr(raw.items).map((i) => ({
      itemId: str(i.item_id),
      name: nameOf(i.name),
      count: int(i.count),
      avgX100: x100(i.avg),
      low: int(i.low),
      prevCount: int(i.prev_count),
      prevAvgX100: x100(i.prev_avg),
      flagged: i.flagged === true,
      comments: arr(i.comments).map((c) => ({
        rating: int(c.rating),
        comment: str(c.comment),
        at: str(c.at),
        source: c.source === 'staff' ? ('staff' as const) : ('guest' as const),
      })),
    })),
  };
}

/** The shop's rule, applied: a dish is low-rated when it has enough ratings and its average is below the line. */
export const isLowRated = (
  i: Pick<DishRatingItem, 'count' | 'avgX100'>,
  rule: Pick<DishRatingRule, 'lowAvgX100' | 'minCount'>,
): boolean => i.avgX100 !== null && i.count >= rule.minCount && i.avgX100 < rule.lowAvgX100;
/** Share of 1–2 star ratings, basis points. */
export const lowShareBps = (i: Pick<DishRatingItem, 'count' | 'low'>): number =>
  i.count > 0 ? Math.round((i.low * 10_000) / i.count) : 0;
/** Change of the average against the previous period, hundredths of a star (null when either side has no rating). */
export const ratingTrend = (i: Pick<DishRatingItem, 'avgX100' | 'prevAvgX100'>): number | null =>
  i.avgX100 === null || i.prevAvgX100 === null ? null : i.avgX100 - i.prevAvgX100;
/** 388 → "3.88" (always two decimals; no floats in the arithmetic). */
export const formatStars = (x: number): string => {
  const a = Math.abs(Math.round(x));
  return `${x < 0 ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
};
/** "3.50" / "3,5" → 350; anything that is not 1.00–5.00 → null */
export function parseStars(v: string): number | null {
  const s = v.trim().replace(',', '.');
  if (!/^\d(\.\d{1,2})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const n = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return n >= 100 && n <= 500 ? n : null;
}

/** What the guest page may rate: dishes that reached the table (a rating link also sends a set's dishes, migration 115). */
export type GuestDishLine = {
  id: string;
  name: Name;
  quantity: number;
  rated: boolean;
  parts?: { name: Name; quantity: number }[];
};
export type GuestDishLines = { enabled: boolean; lines: GuestDishLine[] };
export function parseGuestDishLines(raw: unknown): GuestDishLines {
  if (!isRec(raw)) return { enabled: false, lines: [] };
  return {
    enabled: raw.enabled === true,
    lines: arr(raw.lines)
      .filter((l) => str(l.id))
      .map((l) => ({
        id: str(l.id),
        name: nameOf(l.name),
        quantity: int(l.quantity),
        rated: l.rated === true,
      })),
  };
}
/** The ratings a guest picked, ready to send: whole stars 1–5, comments trimmed and cut, at most 30. */
export function ratingsToSend(
  picked: Readonly<Record<string, { rating: number; comment: string }>>,
  lines: readonly GuestDishLine[],
): { line_id: string; rating: number; comment: string | null }[] {
  const open = new Set(lines.filter((l) => !l.rated).map((l) => l.id));
  return Object.entries(picked)
    .filter(
      ([id, p]) => open.has(id) && Number.isInteger(p.rating) && p.rating >= 1 && p.rating <= 5,
    )
    .slice(0, 30)
    .map(([id, p]) => ({
      line_id: id,
      rating: p.rating,
      comment: p.comment.trim().slice(0, RATING_COMMENT_MAX) || null,
    }));
}
