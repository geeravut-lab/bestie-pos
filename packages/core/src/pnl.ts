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
export const PNL_FLAGS = ['food_cost', 'loss', 'waste_high', 'sales_low'] as const;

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
  expenses: number;
  byCategory: Partial<Record<ExpenseCategory, number>>;
  net: number;
  foodCostBps: number | null;
  netBps: number | null;
  waste30Bps: number | null;
  flags: string[];
  win: boolean;
};
export type PnlReport = { settings: PnlSettings; days: PnlDay[]; totals: Record<string, number> };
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
    expenses: num(d.expenses),
    byCategory: isRec(d.by_category)
      ? (Object.fromEntries(
          Object.entries(d.by_category)
            .filter(([k]) => (EXPENSE_CATEGORIES as readonly string[]).includes(k))
            .map(([k, v]) => [k, num(v)]),
        ) as Partial<Record<ExpenseCategory, number>>)
      : {},
    net: num(d.net),
    foodCostBps: nnum(d.food_cost_bps),
    netBps: nnum(d.net_bps),
    waste30Bps: nnum(d.waste_30_bps),
    flags: Array.isArray(d.flags) ? d.flags.filter((f): f is string => typeof f === 'string') : [],
    win: d.win === true,
  }));
  const totals: Record<string, number> = {};
  if (isRec(raw.totals)) for (const [k, v] of Object.entries(raw.totals)) totals[k] = num(v);
  return { settings: parsePnlSettings(raw.settings), days, totals };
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
