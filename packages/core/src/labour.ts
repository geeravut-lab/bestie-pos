// Staff scheduling from the sales forecast (restaurant ops, migration 111). Pure helpers: the database hands over the sales before VAT and
// the bills per Bangkok day and hour of the last N weeks (`labour_history`); here they become the forecast of a week (the same weekday
// averaged over the days that had sales — the rule of the stock forecast and the prep plan), a light smoothing, people per role per hour
// from the shop's staffing rules, and a greedy cover of shift blocks. Money is integer satang; hours are Bangkok clock hours 0–24.
// A shop may close after midnight (migration 115): `closeHour` then runs past 24 (26 = 02:00 the next morning), and the hours after
// midnight belong to the BUSINESS day that opened them — a business day has hour slots 0 … max(24, closeHour) − 1.

export type LabourSettings = {
  weeks: number;
  openHour: number;
  /** exclusive: 22 = the last hour is 21:00–22:00; past midnight it runs on: 26 = closes 02:00 the next morning (at most 30) */
  closeHour: number;
  /** ISO weekdays (1 = Monday … 7) the shop is closed */
  closedDays: number[];
  minShiftHours: number;
  maxShiftHours: number;
};
export const LABOUR_DEFAULTS: LabourSettings = {
  weeks: 4,
  openHour: 10,
  closeHour: 22,
  closedDays: [],
  minShiftHours: 4,
  maxShiftHours: 8,
};

export type StaffingRule = {
  id: string;
  roleId: string;
  /** one person per N bills an hour */
  billsPerPerson: number | null;
  /** one person per this many satang of sales (before VAT) an hour */
  salesPerPerson: number | null;
  minPeople: number;
  maxPeople: number | null;
  /** satang per hour, optional */
  hourlyCost: number | null;
};
export type HourStat = { sales: number; bills: number };
export type LabourHistory = {
  weeks: number;
  from: string;
  to: string;
  /** hours the business day is moved by (close − 24 when the shop closes after midnight; 0 before migration 115) */
  shift?: number;
  days: { d: string; dow: number; sales: number; bills: number }[];
  hours: { d: string; h: number; sales: number; bills: number }[];
};

const num = (v: unknown, fallback = 0): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
};
const numOrNull = (v: unknown): number | null =>
  v === null || v === undefined || v === '' ? null : num(v, 0);
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function parseLabourSettings(raw: unknown): LabourSettings {
  if (!raw || typeof raw !== 'object') return { ...LABOUR_DEFAULTS, closedDays: [] };
  const o = obj(raw);
  return {
    weeks: num(o.weeks, LABOUR_DEFAULTS.weeks),
    openHour: num(o.open_hour, LABOUR_DEFAULTS.openHour),
    closeHour: num(o.close_hour, LABOUR_DEFAULTS.closeHour),
    closedDays: arr(o.closed_days)
      .map((x) => num(x))
      .filter((x) => x >= 1 && x <= 7),
    minShiftHours: num(o.min_shift_hours, LABOUR_DEFAULTS.minShiftHours),
    maxShiftHours: num(o.max_shift_hours, LABOUR_DEFAULTS.maxShiftHours),
  };
}
export function parseStaffingRules(raw: unknown): StaffingRule[] {
  return arr(raw).map((x) => {
    const o = obj(x);
    return {
      id: String(o.id ?? ''),
      roleId: String(o.role_id ?? ''),
      billsPerPerson: numOrNull(o.bills_per_person),
      salesPerPerson: numOrNull(o.sales_per_person),
      minPeople: num(o.min_people),
      maxPeople: numOrNull(o.max_people),
      hourlyCost: numOrNull(o.hourly_cost),
    };
  });
}
export function parseLabourHistory(raw: unknown): LabourHistory {
  const o = obj(raw);
  return {
    weeks: num(o.weeks, LABOUR_DEFAULTS.weeks),
    from: String(o.from ?? ''),
    to: String(o.to ?? ''),
    shift: num(o.shift, 0),
    days: arr(o.days).map((x) => {
      const d = obj(x);
      return { d: String(d.d ?? ''), dow: num(d.dow), sales: num(d.sales), bills: num(d.bills) };
    }),
    hours: arr(o.hours).map((x) => {
      const d = obj(x);
      return { d: String(d.d ?? ''), h: num(d.h), sales: num(d.sales), bills: num(d.bills) };
    }),
  };
}

// ── dates (ISO yyyy-mm-dd, Bangkok calendar) ──
export const addDaysIso = (date: string, n: number): string => {
  const x = new Date(`${date}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
/** ISO weekday: 1 = Monday … 7 = Sunday */
export const isoDow = (date: string): number => {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};
export const mondayOf = (date: string): string => addDaysIso(date, 1 - isoDow(date));
/** A Bangkok clock hour of a day as an instant the database understands (hour 24 = midnight after it). */
export const bkkIso = (date: string, hour: number): string =>
  hour >= 24
    ? `${addDaysIso(date, Math.floor(hour / 24))}T${String(hour % 24).padStart(2, '0')}:00:00+07:00`
    : `${date}T${String(hour).padStart(2, '0')}:00:00+07:00`;
const BKK_MS = 7 * 3600_000;
const hourStartMs = (date: string, hour: number): number =>
  Date.parse(`${date}T00:00:00Z`) + hour * 3600_000 - BKK_MS;

// ── business day ──
/** Hour slots of one business day: 24, or up to the closing hour when the shop closes after midnight. */
export const daySlots = (s: Pick<LabourSettings, 'closeHour'>): number =>
  Math.min(30, Math.max(24, Math.floor(s.closeHour)));
/** Hours the business day starts after midnight (0 unless the shop closes after midnight). */
export const dayShift = (s: Pick<LabourSettings, 'closeHour'>): number => daySlots(s) - 24;
/**
 * The business day and hour slot of a Bangkok clock hour (mirror of `labour_history`, migration 115): when the shop closes after
 * midnight, a clock hour before (close − 24) belongs to the day before, as 24 + that hour. 01:30 on Sunday with close 26 = Saturday, 25.
 */
export function businessSlot(
  date: string,
  clockHour: number,
  closeHour: number,
): { d: string; h: number } {
  const shift = dayShift({ closeHour });
  return clockHour < shift
    ? { d: addDaysIso(date, -1), h: clockHour + 24 }
    : { d: date, h: clockHour };
}
/** The closing hour a person typed (0–24): a time at or before opening means the next morning (open 17, close 2 → 26). */
export const closeFromInput = (open: number, close: number): number =>
  close <= open ? close + 24 : close;
/** 26 → 2 (the clock hour shown for a slot past midnight). */
export const clockOf = (slot: number): number => ((slot % 24) + 24) % 24;

// ── forecast ──
/** The same weekday averaged over the history days that HAD sales (days without a receipt are not in the history, so they do not pull it down). */
export function forecastDay(
  history: LabourHistory,
  dow: number,
  slots = 24,
): { hours: HourStat[]; basedOn: number } {
  const days = new Set(history.days.filter((d) => d.dow === dow).map((d) => d.d));
  const hours: HourStat[] = Array.from({ length: slots }, () => ({ sales: 0, bills: 0 }));
  if (days.size === 0) return { hours, basedOn: 0 };
  for (const h of history.hours) {
    if (!days.has(h.d) || h.h < 0 || h.h >= slots) continue;
    hours[h.h]!.sales += h.sales;
    hours[h.h]!.bills += h.bills;
  }
  return {
    hours: hours.map((x) => ({
      sales: Math.round(x.sales / days.size),
      bills: Math.round((x.bills * 10) / days.size) / 10,
    })),
    basedOn: days.size,
  };
}

/**
 * A light 1-2-1 smoothing of the open hours (a quiet 14:00 between two busy hours is probably chance), keeping the total of those
 * hours: the forecast moves within the day, never up or down. Hours outside the window are left as they are.
 */
export function smoothHours(values: readonly number[], open: number, close: number): number[] {
  const out = [...values];
  const lo = Math.max(0, open);
  const hi = Math.min(values.length, close);
  if (hi - lo < 3) return out;
  const at = (i: number) => values[Math.min(hi - 1, Math.max(lo, i))]!;
  const raw: number[] = [];
  for (let i = lo; i < hi; i++) raw.push((at(i - 1) + 2 * at(i) + at(i + 1)) / 4);
  const total = values.slice(lo, hi).reduce((a, b) => a + b, 0);
  const sm = raw.reduce((a, b) => a + b, 0);
  for (let i = lo; i < hi; i++) out[i] = sm > 0 ? (raw[i - lo]! * total) / sm : 0;
  return out;
}

export type ForecastDay = {
  date: string;
  dow: number;
  closed: boolean;
  /** how many past days of this weekday the average is built on */
  basedOn: number;
  hours: HourStat[];
  sales: number;
  bills: number;
};
export function forecastWeek(
  history: LabourHistory,
  weekStart: string,
  settings: LabourSettings,
  opts: { smooth?: boolean } = {},
): ForecastDay[] {
  const smooth = opts.smooth !== false;
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDaysIso(weekStart, i);
    const dow = isoDow(date);
    const closed = settings.closedDays.includes(dow);
    const f = forecastDay(history, dow, daySlots(settings));
    let hours = f.hours;
    if (smooth) {
      const s = smoothHours(
        hours.map((x) => x.sales),
        settings.openHour,
        settings.closeHour,
      );
      const b = smoothHours(
        hours.map((x) => x.bills),
        settings.openHour,
        settings.closeHour,
      );
      hours = hours.map((_, h) => ({
        sales: Math.round(s[h]!),
        bills: Math.round(b[h]! * 10) / 10,
      }));
    }
    if (closed) hours = hours.map(() => ({ sales: 0, bills: 0 }));
    return {
      date,
      dow,
      closed,
      basedOn: f.basedOn,
      hours,
      sales: hours.reduce((a, x) => a + x.sales, 0),
      bills: Math.round(hours.reduce((a, x) => a + x.bills, 0) * 10) / 10,
    };
  });
}

// ── people ──
const ceilSafe = (x: number) => Math.ceil(x - 1e-9);
/** People of one role an hour needs: the busiest of its rules (bills, sales), never below the minimum while open, never above the maximum. */
export function headcount(stat: HourStat, rule: StaffingRule, open: boolean): number {
  if (!open) return 0;
  let n = rule.minPeople;
  if (rule.billsPerPerson && rule.billsPerPerson > 0)
    n = Math.max(n, ceilSafe(stat.bills / rule.billsPerPerson));
  if (rule.salesPerPerson && rule.salesPerPerson > 0)
    n = Math.max(n, ceilSafe(stat.sales / rule.salesPerPerson));
  if (rule.maxPeople !== null) n = Math.min(n, rule.maxPeople);
  return Math.max(0, n);
}
export const isOpenHour = (s: LabourSettings, dow: number, h: number): boolean =>
  !s.closedDays.includes(dow) && h >= s.openHour && h < s.closeHour;
/** roleId → people for each hour slot of the business day (24, or more when the shop closes after midnight) */
export function suggestedPerHour(
  day: ForecastDay,
  rules: readonly StaffingRule[],
  s: LabourSettings,
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const r of rules)
    out[r.roleId] = day.hours.map((st, h) => headcount(st, r, isOpenHour(s, day.dow, h)));
  return out;
}

// ── shift cover ──
export type ShiftBlock = { start: number; end: number };
/**
 * Greedy cover: walking the open hours, whenever fewer people are on than the hour needs, a block starts there and runs while the
 * following hours still lack someone, up to the longest shift; a block is never shorter than the shortest shift (near closing it
 * starts earlier instead). Every hour ends with at least the people it needs (it may have more: whole shifts, not hours).
 */
export function coverShifts(
  demand: readonly number[],
  open: number,
  close: number,
  minLen: number,
  maxLen: number,
): ShiftBlock[] {
  const cov = demand.map(() => 0);
  const blocks: ShiftBlock[] = [];
  const max = Math.max(1, maxLen);
  const min = Math.min(Math.max(1, minLen), max);
  for (let h = open; h < close; h++) {
    let guard = 0;
    while (cov[h]! < (demand[h] ?? 0) && guard++ < 100) {
      let end = h + 1;
      while (end < close && end - h < max && (demand[end] ?? 0) > cov[end]!) end++;
      if (end - h < min) end = Math.min(close, h + min);
      const start = end - h < min ? Math.max(open, end - min) : h;
      blocks.push({ start, end });
      for (let t = start; t < end; t++) cov[t] = cov[t]! + 1;
    }
  }
  return blocks;
}
export function coverage(blocks: readonly ShiftBlock[], hours = 24): number[] {
  const out = Array.from({ length: hours }, () => 0);
  for (const b of blocks)
    for (let t = b.start; t < b.end && t < hours; t++) if (t >= 0) out[t] = out[t]! + 1;
  return out;
}
export const blockHours = (blocks: readonly ShiftBlock[]): number =>
  blocks.reduce((a, b) => a + (b.end - b.start), 0);

// ── what is already planned ──
export type PlannedShift = { staffId: string; startsAt: string; endsAt: string };
/**
 * roleId → people planned for each hour slot of the business day `date` (a shift counts for an hour it covers at least 30 minutes
 * of). `slots` > 24 when the shop closes after midnight: slot 25 is 01:00–02:00 of the next calendar day.
 */
export function plannedPerHour(
  shifts: readonly PlannedShift[],
  date: string,
  roleOf: (staffId: string) => string | null,
  slots = 24,
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const s of shifts) {
    const role = roleOf(s.staffId);
    if (!role) continue;
    const a = Date.parse(s.startsAt);
    const b = Date.parse(s.endsAt);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const row = (out[role] ??= Array.from({ length: slots }, () => 0));
    for (let h = 0; h < slots; h++) {
      const hs = hourStartMs(date, h);
      const overlap = Math.min(b, hs + 3600_000) - Math.max(a, hs);
      if (overlap >= 30 * 60_000) row[h] = row[h]! + 1;
    }
  }
  return out;
}
/** Planned hours of the shifts that start on one of `dates` (Bangkok business days, moved by `shift` hours past midnight), per role. */
export function plannedHoursByRole(
  shifts: readonly PlannedShift[],
  dates: readonly string[],
  roleOf: (staffId: string) => string | null,
  shift = 0,
): Record<string, number> {
  const from = hourStartMs(dates[0] ?? '', shift);
  const to = hourStartMs(dates[dates.length - 1] ?? '', 24 + shift);
  const out: Record<string, number> = {};
  for (const s of shifts) {
    const role = roleOf(s.staffId);
    const a = Date.parse(s.startsAt);
    const b = Date.parse(s.endsAt);
    if (!role || !(a >= from && a < to) || !(b > a)) continue;
    out[role] = (out[role] ?? 0) + (b - a) / 3600_000;
  }
  return out;
}
/** Cost of hours per role at each role's hourly cost (roles without a cost are left out), in satang. */
export function labourCost(
  hoursByRole: Record<string, number>,
  rules: readonly StaffingRule[],
): number {
  let c = 0;
  for (const r of rules)
    if (r.hourlyCost !== null) c += Math.round((hoursByRole[r.roleId] ?? 0) * r.hourlyCost);
  return c;
}
/** labour cost as a share of the forecast sales, in basis points (null without sales) */
export const labourCostBps = (cost: number, sales: number): number | null =>
  sales > 0 ? Math.round((cost * 10_000) / sales) : null;
