/**
 * Restaurant ops round 5: party chips on a bill (group counts only), and the shapes and arithmetic of three reports the
 * database computes (migration 105): guests by party type / origin, zones with RevPASH, and the menu lenses.
 */

export const PARTY_TYPES = [
  'solo',
  'couple',
  'family',
  'friends',
  'business',
  'tour_group',
  'event',
] as const;
export type PartyType = (typeof PARTY_TYPES)[number];
export const PARTY_ORIGINS = ['local', 'thai_visitor', 'foreign', 'mixed'] as const;
export type PartyOrigin = (typeof PARTY_ORIGINS)[number];
/** Counts the till may hold only while the shop's gender switch is on (the database drops them otherwise). */
export const GENDER_KEYS = ['male', 'female', 'lgbtq'] as const;
export type GenderKey = (typeof GENDER_KEYS)[number];

/** Who sits at a table, as group counts. Never a name, never a person. */
export type Party = {
  adults?: number;
  children?: number;
  type?: PartyType;
  origin?: PartyOrigin;
  male?: number;
  female?: number;
  lgbtq?: number;
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return undefined;
  return Math.min(99, Math.max(0, Math.round(n)));
};

/**
 * The party as the database accepts it: counts 0–99, closed lists, gender only when the switch is on, nothing empty.
 * Returns null when nothing is left (so an empty party is not written at all).
 */
export function normalizeParty(raw: unknown, opts: { gender: boolean }): Party | null {
  if (!isRec(raw)) return null;
  const out: Party = {};
  for (const k of ['adults', 'children'] as const) {
    const n = count(raw[k]);
    if (n !== undefined && (n > 0 || k === 'adults')) out[k] = n;
  }
  if (out.adults === 0 && !out.children) delete out.adults;
  if ((PARTY_TYPES as readonly unknown[]).includes(raw.type)) out.type = raw.type as PartyType;
  if ((PARTY_ORIGINS as readonly unknown[]).includes(raw.origin))
    out.origin = raw.origin as PartyOrigin;
  if (opts.gender)
    for (const k of GENDER_KEYS) {
      const n = count(raw[k]);
      if (n) out[k] = n;
    }
  return Object.keys(out).length > 0 ? out : null;
}

/** A party read back from a bill row (the database already checked it); anything odd is dropped, gender kept as stored. */
export const partyFromRow = (raw: unknown): Party | null => normalizeParty(raw, { gender: true });

/** Two parties hold the same counts (key order does not matter). */
export function sameParty(a: Party | null | undefined, b: Party | null | undefined): boolean {
  const ka = a ? Object.keys(a).sort() : [];
  const kb = b ? Object.keys(b).sort() : [];
  if (ka.join() !== kb.join()) return false;
  return ka.every((k) => (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k]);
}

/** Heads at the table: adults + children when the chips say so, otherwise the guest count asked when the table opened. */
export function partyHeads(party: Party | null | undefined, covers: number | null): number {
  if (party && (party.adults !== undefined || party.children !== undefined))
    return (party.adults ?? 0) + (party.children ?? 0);
  return covers ?? 0;
}

/** Gender counts never add up to more people than sit at the table: the chips are capped at the heads. */
export function genderRoom(party: Party, heads: number): number {
  return Math.max(0, heads - (party.male ?? 0) - (party.female ?? 0) - (party.lgbtq ?? 0));
}

// ── report shapes ──────────────────────────────────────────────────────────────
const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};
const int = (v: unknown): number => Math.round(num(v));
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const nameOf = (v: unknown): { th: string; en?: string } =>
  isRec(v) && typeof v.th === 'string'
    ? { th: v.th, ...(typeof v.en === 'string' && v.en ? { en: v.en } : {}) }
    : { th: str(v) };

export type PartyGroup = {
  key: string;
  bills: number;
  heads: number;
  children: number;
  revenue: number;
};
export type PartyReport = {
  genderOn: boolean;
  totals: {
    bills: number;
    withParty: number;
    adults: number;
    children: number;
    revenue: number;
    revenueCounted: number;
  };
  byType: PartyGroup[];
  byOrigin: PartyGroup[];
  gender: { male: number; female: number; lgbtq: number } | null;
};
const groups = (raw: unknown): PartyGroup[] =>
  (Array.isArray(raw) ? raw.filter(isRec) : []).map((g) => ({
    key: str(g.key) || 'unknown',
    bills: int(g.bills),
    heads: int(g.heads),
    children: int(g.children),
    revenue: int(g.revenue),
  }));
export function parsePartyReport(raw: unknown): PartyReport | null {
  if (!isRec(raw)) return null;
  const t = isRec(raw.totals) ? raw.totals : {};
  const g = isRec(raw.gender) ? raw.gender : null;
  return {
    genderOn: raw.gender_on === true,
    totals: {
      bills: int(t.bills),
      withParty: int(t.with_party),
      adults: int(t.adults),
      children: int(t.children),
      revenue: int(t.revenue),
      revenueCounted: int(t.revenue_counted),
    },
    byType: groups(raw.by_type),
    byOrigin: groups(raw.by_origin),
    gender:
      raw.gender_on === true && g
        ? { male: int(g.male), female: int(g.female), lgbtq: int(g.lgbtq) }
        : null,
  };
}

/** Spend per head in satang (revenue before VAT ÷ heads), or null when nobody was counted. */
export const spendPerHead = (revenue: number, heads: number): number | null =>
  heads > 0 ? Math.round(revenue / heads) : null;
/** A share as basis points (1 % = 100), or null for an empty base. */
export const shareBps = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((part * 10_000) / whole) : null;

export type ZoneRow = {
  zone: string;
  tables: number;
  seats: number;
  bills: number;
  covers: number;
  revenue: number;
  seatMinutes: number;
  billMinutes: number;
};
export type ZoneHour = {
  zone: string;
  hour: number;
  revenue: number;
  seatMinutes: number;
  openHours: number;
};
export type ZoneReport = {
  openHours: number;
  zones: ZoneRow[];
  hours: ZoneHour[];
  slotHours: Record<number, number>;
};
export function parseZoneReport(raw: unknown): ZoneReport | null {
  if (!isRec(raw)) return null;
  const slotHours: Record<number, number> = {};
  if (isRec(raw.slot_hours))
    for (const [k, v] of Object.entries(raw.slot_hours)) slotHours[Number(k)] = int(v);
  return {
    openHours: int(raw.open_hours),
    zones: (Array.isArray(raw.zones) ? raw.zones.filter(isRec) : []).map((z) => ({
      zone: str(z.zone),
      tables: int(z.tables),
      seats: int(z.seats),
      bills: int(z.bills),
      covers: int(z.covers),
      revenue: int(z.revenue),
      seatMinutes: int(z.seat_minutes),
      billMinutes: int(z.bill_minutes),
    })),
    hours: (Array.isArray(raw.hours) ? raw.hours.filter(isRec) : []).map((h) => ({
      zone: str(h.zone),
      hour: int(h.hour),
      revenue: int(h.revenue),
      seatMinutes: int(h.seat_minutes),
      openHours: int(h.open_hours),
    })),
    slotHours,
  };
}

/** Revenue per available seat hour, satang: revenue ÷ (seats × hours the shop traded). */
export const revpash = (revenue: number, seats: number, openHours: number): number | null =>
  seats > 0 && openHours > 0 ? Math.round(revenue / (seats * openHours)) : null;
/** Seat occupancy, basis points: seat minutes used ÷ seat minutes available. */
export const occupancyBps = (
  seatMinutes: number,
  seats: number,
  openHours: number,
): number | null =>
  seats > 0 && openHours > 0 ? Math.round((seatMinutes * 10_000) / (seats * openHours * 60)) : null;
/** Average minutes a bill stayed at its table. */
export const avgSeatedMinutes = (billMinutes: number, bills: number): number | null =>
  bills > 0 ? Math.round(billMinutes / bills) : null;

export type LensItem = {
  itemId: string;
  name: { th: string; en?: string };
  qty: number;
  revenue: number;
  bills: number;
  costUnit: number;
  kitchenLines: number;
  kitchenMinutes: number | null;
  voidLines: number;
  voidQty: number;
  voidValue: number;
  outHours: number;
  lostUnits: number;
};
export type LensPair = {
  a: string;
  b: string;
  aName: { th: string; en?: string };
  bName: { th: string; en?: string };
  together: number;
  aBills: number;
  bBills: number;
};
export type LensPrice = {
  itemId: string;
  name: { th: string; en?: string };
  at: string;
  oldPrice: number | null;
  newPrice: number | null;
  unitsBefore: number;
  unitsAfter: number;
  daysAfter: number;
};
export type MenuLenses = {
  bills: number;
  openHours: number;
  items: LensItem[];
  pairs: LensPair[];
  prices: LensPrice[];
  voidReasons: { itemId: string; reason: string; lines: number }[];
};
const nint = (v: unknown): number | null => (v === null || v === undefined ? null : int(v));
export function parseMenuLenses(raw: unknown): MenuLenses | null {
  if (!isRec(raw)) return null;
  return {
    bills: int(raw.bills),
    openHours: int(raw.open_hours),
    items: (Array.isArray(raw.items) ? raw.items.filter(isRec) : []).map((i) => ({
      itemId: str(i.item_id),
      name: nameOf(i.name),
      qty: int(i.qty),
      revenue: int(i.revenue),
      bills: int(i.bills),
      costUnit: int(i.cost_unit),
      kitchenLines: int(i.kitchen_lines),
      kitchenMinutes:
        i.kitchen_minutes === null || i.kitchen_minutes === undefined
          ? null
          : Math.round(num(i.kitchen_minutes) * 10) / 10,
      voidLines: int(i.void_lines),
      voidQty: int(i.void_qty),
      voidValue: int(i.void_value),
      outHours: int(i.out_hours),
      lostUnits: Math.round(num(i.lost_units) * 10) / 10,
    })),
    pairs: (Array.isArray(raw.pairs) ? raw.pairs.filter(isRec) : []).map((p) => ({
      a: str(p.a),
      b: str(p.b),
      aName: nameOf(p.a_name),
      bName: nameOf(p.b_name),
      together: int(p.together),
      aBills: int(p.a_bills),
      bBills: int(p.b_bills),
    })),
    prices: (Array.isArray(raw.prices) ? raw.prices.filter(isRec) : []).map((p) => ({
      itemId: str(p.item_id),
      name: nameOf(p.name),
      at: str(p.at),
      oldPrice: nint(p.old_price),
      newPrice: nint(p.new_price),
      unitsBefore: int(p.units_before),
      unitsAfter: int(p.units_after),
      daysAfter: num(p.days_after),
    })),
    voidReasons: (Array.isArray(raw.void_reasons) ? raw.void_reasons.filter(isRec) : []).map(
      (r) => ({ itemId: str(r.item_id), reason: str(r.reason), lines: int(r.lines) }),
    ),
  };
}

/** Profit of one unit before VAT, satang: average selling price before VAT minus the plate cost. */
export const unitProfit = (i: Pick<LensItem, 'qty' | 'revenue' | 'costUnit'>): number | null =>
  i.qty > 0 ? Math.round(i.revenue / i.qty) - i.costUnit : null;
/** Profit per kitchen minute, satang: unit profit ÷ the average minutes from "sent" to "ready". */
export function profitPerKitchenMinute(i: LensItem): number | null {
  const p = unitProfit(i);
  if (p === null || i.kitchenMinutes === null || i.kitchenMinutes <= 0) return null;
  return Math.round(p / i.kitchenMinutes);
}
/** What the units lost while sold out would have brought in, satang (average selling price before VAT). */
export const lostValue = (i: Pick<LensItem, 'qty' | 'revenue' | 'lostUnits'>): number =>
  i.qty > 0 ? Math.round((i.revenue / i.qty) * i.lostUnits) : 0;

/** How often two dishes are on one bill: support = together ÷ bills; lift = how much more often than by chance. */
export function pairStats(p: LensPair, bills: number): { supportBps: number; lift: number } {
  const supportBps = bills > 0 ? Math.round((p.together * 10_000) / bills) : 0;
  const lift =
    p.aBills > 0 && p.bBills > 0
      ? Math.round(((p.together * bills) / (p.aBills * p.bBills)) * 100) / 100
      : 0;
  return { supportBps, lift };
}

/** Units per day before and after a price change (14 days each side, fewer when the change is recent). */
export function priceEffect(p: LensPrice): { perDayBefore: number; perDayAfter: number | null } {
  return {
    perDayBefore: Math.round((p.unitsBefore / 14) * 10) / 10,
    perDayAfter: p.daysAfter >= 1 ? Math.round((p.unitsAfter / p.daysAfter) * 10) / 10 : null,
  };
}
