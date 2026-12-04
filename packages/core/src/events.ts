/**
 * Restaurant ops round 4: events (Chef's Table, buffets, private parties) as costing units and the off-menu review queue.
 * The database (migration 104) computes every figure; these are the shapes the screens read, plus the small sums the
 * forms preview before saving.
 */

export const EVENT_KINDS = ['chef_table', 'buffet', 'private', 'other'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const EVENT_COST_KINDS = [
  'chef_fee',
  'travel',
  'equipment',
  'labour',
  'venue',
  'other',
] as const;
export type EventCostKind = (typeof EVENT_COST_KINDS)[number];
export const EVENT_STATUSES = ['planned', 'done', 'cancelled'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];
export const ROUND_UNITS = ['portion', 'tray', 'kg'] as const;
export type RoundUnit = (typeof ROUND_UNITS)[number];
/** Where the event's food cost comes from, from the roughest to the most exact. */
export const COST_LEVELS = ['none', 'per_head', 'menu', 'actual'] as const;
export type CostLevel = (typeof COST_LEVELS)[number];

export type EventRow = {
  id: string;
  name: string;
  kind: EventKind;
  date: string;
  pricePerHead: number;
  seatsPlanned: number;
  guestsActual: number | null;
  estCostPerHead: number | null;
  budget: number | null;
  status: EventStatus;
  note: string | null;
  slotId: string | null;
};
export type EventItem = {
  id: string;
  course: string | null;
  name: string;
  menuItemId: string | null;
  portions: number | null;
  costTotal: number | null;
  sort: number;
};
export type EventCost = { id: string; kind: EventCostKind; name: string; amount: number };
export type EventReportItem = {
  id: string;
  name: string;
  course: string | null;
  portions: number;
  cost: number | null;
  source: 'typed' | 'recipe' | null;
};
export type EventRoundSummary = {
  name: string;
  unit: RoundUnit;
  produced: number;
  leftOver: number;
  wasted: number;
  heads: number;
  /** Eaten per head in thousandths of the unit (1,700 = 1.7 portions). */
  perHeadMilli: number | null;
  wasteBps: number | null;
};
export type EventReport = {
  revenue: number;
  /** 'bills' = from the bills counted in the event; 'planned' = price per head × guests (no bill counted yet). */
  revenueSource: 'bills' | 'planned';
  bills: number;
  guests: number;
  foodPlanned: number;
  foodActual: number | null;
  foodCost: number;
  level: CostLevel;
  incomplete: boolean;
  missing: string[];
  items: EventReportItem[];
  otherCosts: number;
  profit: number;
  costBps: number | null;
  perGuest: number | null;
  budgetLeft: number | null;
  rounds: EventRoundSummary[];
  /** The number the next buffet round gets. */
  nextRound: number;
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0;
};
const nnum = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const nstr = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T =>
  (list as readonly unknown[]).includes(v) ? (v as T) : fallback;

export function parseEvent(r: unknown): EventRow | null {
  if (!isRec(r) || typeof r.id !== 'string') return null;
  return {
    id: r.id,
    name: str(r.name),
    kind: oneOf(EVENT_KINDS, r.kind, 'other'),
    date: str(r.event_date),
    pricePerHead: num(r.price_per_head),
    seatsPlanned: num(r.seats_planned),
    guestsActual: nnum(r.guests_actual),
    estCostPerHead: nnum(r.est_cost_per_head),
    budget: nnum(r.budget),
    status: oneOf(EVENT_STATUSES, r.status, 'planned'),
    note: nstr(r.note),
    slotId: nstr(r.slot_id),
  };
}
export const parseEvents = (raw: unknown): EventRow[] =>
  (Array.isArray(raw) ? raw : []).flatMap((r) => {
    const e = parseEvent(r);
    return e ? [e] : [];
  });

export const parseEventItems = (raw: unknown): EventItem[] =>
  (Array.isArray(raw) ? raw.filter(isRec) : [])
    .filter((r) => typeof r.id === 'string')
    .map((r) => ({
      id: r.id as string,
      course: nstr(r.course),
      name: str(r.name),
      menuItemId: nstr(r.menu_item_id),
      portions: nnum(r.portions),
      costTotal: nnum(r.cost_total),
      sort: num(r.sort),
    }))
    .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));

export const parseEventCosts = (raw: unknown): EventCost[] =>
  (Array.isArray(raw) ? raw.filter(isRec) : [])
    .filter((r) => typeof r.id === 'string')
    .map((r) => ({
      id: r.id as string,
      kind: oneOf(EVENT_COST_KINDS, r.kind, 'other'),
      name: str(r.name),
      amount: num(r.amount),
    }));

export function parseEventReport(raw: unknown): EventReport | null {
  if (!isRec(raw)) return null;
  return {
    revenue: num(raw.revenue),
    revenueSource: raw.revenue_source === 'bills' ? 'bills' : 'planned',
    bills: num(raw.bills),
    guests: num(raw.guests),
    foodPlanned: num(raw.food_planned),
    foodActual: nnum(raw.food_actual),
    foodCost: num(raw.food_cost),
    level: oneOf(COST_LEVELS, raw.level, 'none'),
    incomplete: raw.incomplete === true,
    missing: Array.isArray(raw.missing)
      ? raw.missing.filter((x): x is string => typeof x === 'string')
      : [],
    items: (Array.isArray(raw.items) ? raw.items.filter(isRec) : []).map((i) => ({
      id: str(i.id),
      name: str(i.name),
      course: nstr(i.course),
      portions: num(i.portions),
      cost: nnum(i.cost),
      source: i.source === 'typed' || i.source === 'recipe' ? i.source : null,
    })),
    otherCosts: num(raw.other_costs),
    profit: num(raw.profit),
    costBps: nnum(raw.cost_bps),
    perGuest: nnum(raw.per_guest),
    budgetLeft: nnum(raw.budget_left),
    rounds: (Array.isArray(raw.rounds) ? raw.rounds.filter(isRec) : []).map((x) => ({
      name: str(x.name),
      unit: oneOf(ROUND_UNITS, x.unit, 'portion'),
      produced: num(x.produced),
      leftOver: num(x.left_over),
      wasted: num(x.wasted),
      heads: num(x.heads),
      perHeadMilli: nnum(x.per_head_milli),
      wasteBps: nnum(x.waste_bps),
    })),
    nextRound: Math.max(1, num(raw.next_round)),
  };
}

/**
 * How much of a buffet dish to put out next time: what was eaten per head × the guests expected, plus a margin
 * (default 10 %), rounded UP to a whole unit. Null when the sheet has no heads.
 */
export function suggestNextQuantity(
  r: Pick<EventRoundSummary, 'perHeadMilli'>,
  guests: number,
  marginBps = 1000,
): number | null {
  if (r.perHeadMilli === null || guests <= 0) return null;
  return Math.ceil((r.perHeadMilli * guests * (10_000 + marginBps)) / 10_000 / 1000);
}

/** What the menu form shows before saving: a typed cost, else portions × a known plate cost, else nothing. */
export function plannedLineCost(
  item: Pick<EventItem, 'portions' | 'costTotal'>,
  plateCost: number | null,
  guests: number,
): number | null {
  if (item.costTotal !== null) return item.costTotal;
  if (plateCost === null) return null;
  return Math.round(plateCost * (item.portions ?? guests));
}

// ── off-menu queue ──────────────────────────────────────────────────────────
export type OffMenuGroup = {
  key: string;
  name: string;
  nameEn: string | null;
  lines: number;
  units: number;
  sales: number;
  cost: number;
  reviewed: number;
  reviewedAll: boolean;
  station: 'kitchen' | 'bar' | null;
  unitPrice: number;
  open: string[];
  last: string | null;
  /** Lines costed from their base dish (reviewed by themselves when the bill was paid). */
  based: number;
  /** Lines added with a manager's PIN. */
  approved: number;
};
export type OffMenuQueue = { groups: OffMenuGroup[]; bps: number };

export function parseOffMenuQueue(raw: unknown): OffMenuQueue {
  if (!isRec(raw)) return { groups: [], bps: 3500 };
  return {
    bps: raw.bps === undefined ? 3500 : num(raw.bps),
    groups: (Array.isArray(raw.groups) ? raw.groups.filter(isRec) : []).map((g) => ({
      key: str(g.key),
      name: str(g.name),
      nameEn: nstr(g.name_en),
      lines: num(g.lines),
      units: num(g.units),
      sales: num(g.sales),
      cost: num(g.cost),
      reviewed: num(g.reviewed),
      reviewedAll: g.reviewed_all === true,
      station: g.station === 'kitchen' || g.station === 'bar' ? g.station : null,
      unitPrice: num(g.unit_price),
      open: Array.isArray(g.open) ? g.open.filter((x): x is string => typeof x === 'string') : [],
      last: nstr(g.last),
      based: num(g.based),
      approved: num(g.approved),
    })),
  };
}

/** A name keyed this often in the period is worth making a real menu item (the queue says so). */
export const OFF_MENU_SUGGEST_AT = 3;
export const suggestMenuItem = (g: Pick<OffMenuGroup, 'lines' | 'reviewedAll'>): boolean =>
  !g.reviewedAll && g.lines >= OFF_MENU_SUGGEST_AT;

// ── an event sold through a tour slot (round 4, part 2) ─────────────────────
export type EventSlot = {
  id: string;
  title: { th: string; en?: string };
  startsAt: string;
  capacity: number;
  price: number;
  status: 'open' | 'cancelled';
  /** Seats of live bookings (booked / checked in). */
  seats: number;
  bookings: number;
  /** Deposits held for the live bookings (satang). */
  deposits: number;
  paidBills: number;
};
export type EventSlots = { enabled: boolean; linked: EventSlot | null; choices: EventSlot[] };

export function parseEventSlot(r: unknown): EventSlot | null {
  if (!isRec(r) || typeof r.id !== 'string') return null;
  const title = isRec(r.title) ? r.title : {};
  return {
    id: r.id,
    title: {
      th: str(title.th),
      ...(typeof title.en === 'string' && title.en ? { en: title.en } : {}),
    },
    startsAt: str(r.starts_at),
    capacity: num(r.capacity),
    price: num(r.price),
    status: r.status === 'cancelled' ? 'cancelled' : 'open',
    seats: num(r.seats),
    bookings: num(r.bookings),
    deposits: num(r.deposits),
    paidBills: num(r.paid_bills),
  };
}

export function parseEventSlots(raw: unknown): EventSlots {
  if (!isRec(raw)) return { enabled: false, linked: null, choices: [] };
  return {
    enabled: raw.enabled === true,
    linked: parseEventSlot(raw.linked),
    choices: (Array.isArray(raw.choices) ? raw.choices : []).flatMap((c) => {
      const s = parseEventSlot(c);
      return s ? [s] : [];
    }),
  };
}

/** Seats still free on a slot (never below zero). */
export const slotSeatsLeft = (s: Pick<EventSlot, 'capacity' | 'seats'>): number =>
  Math.max(0, s.capacity - s.seats);
