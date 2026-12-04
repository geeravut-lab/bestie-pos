/**
 * Restaurant ops round 3: shop expenses, the daily P&L and the incentive pool. The database (migration 102) computes every
 * figure from the frozen history; these are the shapes the screen reads and a mirror of the expense drivers for its preview.
 */
import { toCsv } from './csv.js';
import { satangDecimal } from './growth.js';

export const EXPENSE_DRIVERS = [
  'monthly',
  'per_head',
  'pct_sales',
  'pct_purchases',
  'one_off',
] as const;
export type ExpenseDriver = (typeof EXPENSE_DRIVERS)[number];
export const EXPENSE_CATEGORIES = [
  'rent',
  'salary',
  'utilities',
  'staff_meal',
  'card_fees',
  'marketing',
  'repairs',
  'waste',
  'other',
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export const WIN_RULES = ['both', 'net_margin', 'food_cost', 'sales'] as const;
export type WinRule = (typeof WIN_RULES)[number];
export const PNL_FLAGS = ['food_cost', 'loss', 'waste_high', 'sales_low', 'food_cost_low'] as const;
/** Why a day did not win (migration 107); an empty list = the day won. */
export const WIN_MISSES = [
  'no_sales',
  'net_margin_low',
  'food_cost_high',
  'no_target',
  'sales_low',
  'food_cost_below_floor',
] as const;
export type WinMiss = (typeof WIN_MISSES)[number];
/** Why a bill was given away (comps, migration 107). */
export const COMP_REASONS = [
  'marketing',
  'service_recovery',
  'staff_meal',
  'house',
  'tasting',
] as const;
export type CompReason = (typeof COMP_REASONS)[number];

export type ShopExpense = {
  id: string;
  name: string;
  category: ExpenseCategory;
  driver: ExpenseDriver;
  amount: number | null;
  bps: number | null;
  onDate: string | null;
  fromDate: string;
  toDate: string | null;
  active: boolean;
};
export type PnlSettings = {
  foodCostTargetBps: number;
  netMarginTargetBps: number;
  wasteLowBps: number;
  wasteHighBps: number;
  salesTarget: number;
  winRule: WinRule;
  incentivePerDay: number;
  alerts: boolean;
  /** Labour from the time clock counted in the P&L (migration 114; off by default and when the database predates it). */
  labourFromHours: boolean;
};
export const DEFAULT_PNL_SETTINGS: PnlSettings = {
  foodCostTargetBps: 3500,
  netMarginTargetBps: 1000,
  wasteLowBps: 30,
  wasteHighBps: 50,
  salesTarget: 0,
  winRule: 'both',
  incentivePerDay: 50_000,
  alerts: true,
  labourFromHours: false,
};
export type PnlDay = {
  day: string;
  sales: number;
  bills: number;
  foodCost: number;
  gross: number;
  waste: number;
  staffFood: number;
  places: number;
  /** Main-store stock the day's events took (already inside `places`). */
  events: number;
  /** Off-menu dishes not costed with ingredients yet (already inside `foodCost`). */
  offmenuEstimate: number;
  shrinkage: number;
  purchases: number;
  heads: number;
  /** What comped bills used (FIFO), outside `foodCost` (marketing). */
  comps: number;
  compsByReason: Partial<Record<CompReason, number>>;
  expenses: number;
  byCategory: Partial<Record<ExpenseCategory, number>>;
  /**
   * Labour from the time clock (migration 114): `labour` is in net only when `labourOn`; `labourHoursCost` is what the hours
   * would cost either way, `labourMinutes` every clocked minute of the day, `labourUnpricedMinutes` those with no rate.
   * All 0 / false before the migration.
   */
  labour: number;
  labourOn: boolean;
  labourHoursCost: number;
  labourMinutes: number;
  labourUnpricedMinutes: number;
  net: number;
  foodCostBps: number | null;
  netBps: number | null;
  waste30Bps: number | null;
  flags: string[];
  win: boolean;
  winMisses: WinMiss[];
};
/** The quality gates of the incentive (migration 107); null = that gate is off. */
export type IncentiveGates = {
  foodCostFloorBps: number | null;
  feedbackCapBps: number | null;
  freezeDays: number | null;
};
export const DEFAULT_INCENTIVE_GATES: IncentiveGates = {
  foodCostFloorBps: null,
  feedbackCapBps: null,
  freezeDays: 2,
};
export type PnlReport = {
  settings: PnlSettings;
  gates: IncentiveGates;
  days: PnlDay[];
  totals: Record<string, number>;
};
export type IncentiveShare = { staffId: string; name: string; days: number; amount: number };
export type IncentiveMonth = {
  month: string;
  perDay: number;
  wins: number;
  winDays: string[];
  pool: number;
  daysTotal: number;
  shares: IncentiveShare[];
  recorded: boolean;
  complete: boolean;
  /** Wins × the amount per day, before the feedback gate. */
  poolEarned: number;
  /** False when the month's 1–2 star share is above the cap (the pool is held back). */
  released: boolean;
  feedback: { total: number; low: number; shareBps: number | null; capBps: number | null };
  /** Frozen days whose live figures changed after the cut-off (they must be confirmed before recording). */
  changedDays: { day: string; frozenWin: boolean; liveWin: boolean }[];
  frozenDays: number;
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0;
};
const nnum = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function parseExpenses(raw: unknown): ShopExpense[] {
  return (Array.isArray(raw) ? raw.filter(isRec) : []).flatMap((r) => {
    if (typeof r.id !== 'string' || !(EXPENSE_DRIVERS as readonly unknown[]).includes(r.driver))
      return [];
    return [
      {
        id: r.id,
        name: str(r.name),
        category: (EXPENSE_CATEGORIES as readonly unknown[]).includes(r.category)
          ? (r.category as ExpenseCategory)
          : 'other',
        driver: r.driver as ExpenseDriver,
        amount: nnum(r.amount),
        bps: nnum(r.bps),
        onDate: typeof r.on_date === 'string' ? r.on_date : null,
        fromDate: str(r.from_date),
        toDate: typeof r.to_date === 'string' ? r.to_date : null,
        active: r.active !== false,
      },
    ];
  });
}

export function parsePnlSettings(raw: unknown): PnlSettings {
  if (!isRec(raw)) return { ...DEFAULT_PNL_SETTINGS };
  return {
    foodCostTargetBps: num(raw.food_cost_target_bps ?? DEFAULT_PNL_SETTINGS.foodCostTargetBps),
    netMarginTargetBps: num(raw.net_margin_target_bps ?? DEFAULT_PNL_SETTINGS.netMarginTargetBps),
    wasteLowBps: num(raw.waste_low_bps ?? DEFAULT_PNL_SETTINGS.wasteLowBps),
    wasteHighBps: num(raw.waste_high_bps ?? DEFAULT_PNL_SETTINGS.wasteHighBps),
    salesTarget: num(raw.sales_target ?? 0),
    winRule: (WIN_RULES as readonly unknown[]).includes(raw.win_rule)
      ? (raw.win_rule as WinRule)
      : 'both',
    incentivePerDay: num(raw.incentive_per_day ?? DEFAULT_PNL_SETTINGS.incentivePerDay),
    alerts: raw.alerts !== false,
    labourFromHours: raw.labour_from_hours === true,
  };
}

export function parsePnl(raw: unknown): PnlReport | null {
  if (!isRec(raw)) return null;
  const days = (Array.isArray(raw.days) ? raw.days.filter(isRec) : []).map((d) => ({
    day: str(d.day),
    sales: num(d.sales),
    bills: num(d.bills),
    foodCost: num(d.food_cost),
    gross: num(d.gross),
    waste: num(d.waste),
    staffFood: num(d.staff_food),
    places: num(d.places),
    events: num(d.events),
    offmenuEstimate: num(d.offmenu_estimate),
    shrinkage: num(d.shrinkage),
    purchases: num(d.purchases),
    heads: num(d.heads),
    comps: num(d.comps),
    compsByReason: parseByReason(d.comps_by_reason),
    expenses: num(d.expenses),
    byCategory: isRec(d.by_category)
      ? (Object.fromEntries(
          Object.entries(d.by_category)
            .filter(([k]) => (EXPENSE_CATEGORIES as readonly string[]).includes(k))
            .map(([k, v]) => [k, num(v)]),
        ) as Partial<Record<ExpenseCategory, number>>)
      : {},
    labour: num(d.labour),
    labourOn: d.labour_on === true,
    labourHoursCost: num(d.labour_hours_cost),
    labourMinutes: num(d.labour_minutes),
    labourUnpricedMinutes: num(d.labour_unpriced_minutes),
    net: num(d.net),
    foodCostBps: nnum(d.food_cost_bps),
    netBps: nnum(d.net_bps),
    waste30Bps: nnum(d.waste_30_bps),
    flags: Array.isArray(d.flags) ? d.flags.filter((f): f is string => typeof f === 'string') : [],
    win: d.win === true,
    winMisses: parseMisses(d.win_misses),
  }));
  const totals: Record<string, number> = {};
  if (isRec(raw.totals)) for (const [k, v] of Object.entries(raw.totals)) totals[k] = num(v);
  return {
    settings: parsePnlSettings(raw.settings),
    gates: parseIncentiveGates(raw.gates),
    days,
    totals,
  };
}

const parseByReason = (v: unknown): Partial<Record<CompReason, number>> =>
  isRec(v)
    ? (Object.fromEntries(
        Object.entries(v)
          .filter(([k]) => (COMP_REASONS as readonly string[]).includes(k))
          .map(([k, x]) => [k, num(x)]),
      ) as Partial<Record<CompReason, number>>)
    : {};
const parseMisses = (v: unknown): WinMiss[] =>
  Array.isArray(v)
    ? v.filter((x): x is WinMiss => (WIN_MISSES as readonly unknown[]).includes(x))
    : [];

/** The gates as the database stores them (`incentive_gates()` or a `store_incentive_gates` row); null / absent = the defaults. */
export function parseIncentiveGates(raw: unknown): IncentiveGates {
  if (!isRec(raw)) return { ...DEFAULT_INCENTIVE_GATES };
  return {
    foodCostFloorBps: nnum(raw.food_cost_floor_bps),
    feedbackCapBps: nnum(raw.feedback_cap_bps),
    freezeDays: nnum(raw.freeze_days),
  };
}

/** What a staff member sees of the pool (`my_incentive`): no sales, no costs, nobody else's share. */
export type MyIncentive =
  | { setUp: false }
  | {
      setUp: true;
      month: string;
      perDay: number;
      pool: number;
      poolEarned: number;
      released: boolean;
      wins: number;
      days: number;
      lastDay: { day: string; win: boolean; misses: WinMiss[] } | null;
      myDays: number;
      daysTotal: number;
      myShare: number;
      openShift: boolean;
      provisional: boolean;
    };

export function parseMyIncentive(raw: unknown): MyIncentive | null {
  if (!isRec(raw)) return null;
  if (raw.set_up !== true) return { setUp: false };
  const ld = isRec(raw.last_day) ? raw.last_day : null;
  return {
    setUp: true,
    month: str(raw.month),
    perDay: num(raw.per_day),
    pool: num(raw.pool),
    poolEarned: num(raw.pool_earned),
    released: raw.released !== false,
    wins: num(raw.wins),
    days: num(raw.days),
    lastDay: ld ? { day: str(ld.day), win: ld.win === true, misses: parseMisses(ld.misses) } : null,
    myDays: num(raw.my_days),
    daysTotal: num(raw.days_total),
    myShare: num(raw.my_share),
    openShift: raw.open_shift === true,
    provisional: raw.provisional !== false,
  };
}

export function parseIncentive(raw: unknown): IncentiveMonth | null {
  if (!isRec(raw)) return null;
  return {
    month: str(raw.month),
    perDay: num(raw.per_day),
    wins: num(raw.wins),
    winDays: Array.isArray(raw.win_days)
      ? raw.win_days.filter((d): d is string => typeof d === 'string')
      : [],
    pool: num(raw.pool),
    daysTotal: num(raw.days_total),
    shares: (Array.isArray(raw.shares) ? raw.shares.filter(isRec) : []).map((s) => ({
      staffId: str(s.staff_id),
      name: str(s.name),
      days: num(s.days),
      amount: num(s.amount),
    })),
    recorded: raw.recorded === true,
    complete: raw.complete === true,
    poolEarned: raw.pool_earned === undefined ? num(raw.pool) : num(raw.pool_earned),
    released: raw.released !== false,
    feedback: isRec(raw.feedback)
      ? {
          total: num(raw.feedback.total),
          low: num(raw.feedback.low),
          shareBps: nnum(raw.feedback.share_bps),
          capBps: nnum(raw.feedback.cap_bps),
        }
      : { total: 0, low: 0, shareBps: null, capBps: null },
    changedDays: (Array.isArray(raw.changed_days) ? raw.changed_days.filter(isRec) : []).map(
      (c) => ({ day: str(c.day), frozenWin: c.frozen_win === true, liveWin: c.live_win === true }),
    ),
    frozenDays: num(raw.frozen_days),
  };
}

/** Days in the Bangkok-calendar month of a YYYY-MM-DD date. */
const daysInMonth = (iso: string): number => {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** The database's expense_on_day, for the form's preview (about THB x a day). */
export function expenseOnDay(
  e: Pick<ShopExpense, 'driver' | 'amount' | 'bps' | 'onDate' | 'fromDate' | 'toDate' | 'active'>,
  day: string,
  ctx: { sales: number; purchases: number; heads: number },
): number {
  if (!e.active || day < e.fromDate || (e.toDate && day > e.toDate)) return 0;
  const amount = e.amount ?? 0;
  switch (e.driver) {
    case 'monthly': {
      const n = daysInMonth(day);
      return Math.floor(amount / n) + (Number(day.slice(8, 10)) <= amount % n ? 1 : 0);
    }
    case 'per_head':
      return amount * Math.max(ctx.heads, 0);
    case 'pct_sales':
      return Math.round((Math.max(ctx.sales, 0) * (e.bps ?? 0)) / 10_000);
    case 'pct_purchases':
      return Math.round((Math.max(ctx.purchases, 0) * (e.bps ?? 0)) / 10_000);
    case 'one_off':
      return e.onDate === day ? amount : 0;
  }
}

/** The payroll file of a month's incentive: one line per person, baht with two decimals. */
export function incentiveCsv(
  m: IncentiveMonth,
  header: readonly [string, string, string, string],
): string {
  return toCsv(
    header,
    m.shares.map((s) => [m.month, s.name, s.days, satangDecimal(s.amount)]),
  );
}

// ── labour from hours (migration 114) ───────────────────────────────────────────────────────────
/** One person of the shop with their own cost per hour and the role's (staffing rules), satang; null = none set. */
export type StaffHourlyCost = {
  staffId: string;
  name: string;
  roleId: string;
  hourlyCost: number | null;
  roleHourlyCost: number | null;
};
/** `labour_cost_setup`: the switch, whether this person may change it, and (for them only) every rate. */
export type LabourCostSetup = {
  labourFromHours: boolean;
  canEdit: boolean;
  staff: StaffHourlyCost[];
};

export function parseLabourCostSetup(raw: unknown): LabourCostSetup | null {
  if (!isRec(raw)) return null;
  return {
    labourFromHours: raw.labour_from_hours === true,
    canEdit: raw.can_edit === true,
    staff: (Array.isArray(raw.staff) ? raw.staff.filter(isRec) : []).flatMap((r) =>
      typeof r.staff_id === 'string'
        ? [
            {
              staffId: r.staff_id,
              name: str(r.name),
              roleId: str(r.role_id),
              hourlyCost: nnum(r.hourly_cost),
              roleHourlyCost: nnum(r.role_hourly_cost),
            },
          ]
        : [],
    ),
  };
}

/** The rate the P&L uses for a person: their own, else their role's, else none. */
export const effectiveHourlyCost = (
  s: Pick<StaffHourlyCost, 'hourlyCost' | 'roleHourlyCost'>,
): number | null => s.hourlyCost ?? s.roleHourlyCost;

/** What `seconds` of work cost at `hourlyCost` satang an hour, half up (the database rounds the day's total the same way). */
export const labourCostOf = (seconds: number, hourlyCost: number): number =>
  Math.round((Math.max(0, seconds) * Math.max(0, hourlyCost)) / 3600);

/** Minutes as whole hours and the minutes left (450 → 7 h 30). */
export const hoursAndMinutes = (minutes: number): { h: number; m: number } => {
  const x = Math.max(0, Math.round(minutes));
  return { h: Math.floor(x / 60), m: x % 60 };
};
