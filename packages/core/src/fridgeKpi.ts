/**
 * Fridge KPIs (migration 110): how much of each Bangkok day a fridge was in range, out of range or without data, its
 * excursions and how fast it recovered. The database computes the same figures (`fridge_kpi_days`); this module mirrors
 * the time arithmetic so a screen can show "today so far" from readings it already holds, and the tests of both agree.
 *
 * The rule: a reading stands for the fridge from its time until the next reading, but at most `maxGapMin` minutes (default
 * twice the expected interval: 240 minutes after a manual reading, 20 after a sensor reading); after that the time is "no data".
 * A temperature exactly on the lowest or highest allowed is IN range. An excursion is a run of out-of-range readings; it is
 * counted on the day its first reading falls, with all of its out-of-range time, and recovers at the first in-range reading.
 */

export const FRIDGE_GAP_DEFAULT_MIN = { manual: 240, sensor: 20 } as const;
const DAY_MS = 86_400_000;
const BKK_MS = 7 * 3_600_000;

export type KpiReading = { at: string; tempT: number; source: 'manual' | 'sensor' };
export type TimeInRangeDay = {
  day: string;
  lenS: number;
  inS: number;
  outS: number;
  noDataS: number;
  excursions: number;
  excS: number;
  excLongS: number;
  recoveries: number;
  recoveryS: number;
  recoveryMaxS: number;
};

const dayStartMs = (day: string): number => Date.parse(`${day}T00:00:00+07:00`);
const dayOf = (ms: number): string => new Date(ms + BKK_MS).toISOString().slice(0, 10);

/**
 * Time in range per Bangkok day from `fromDay` to `toDay` as of `nowMs`. `readings` should hold the readings of the period
 * and the last one before it (it carries into the first hours), plus later ones if an excursion's recovery should be seen;
 * readings at or after `nowMs` are ignored. Days that have not started yet are left out.
 */
export function fridgeTimeInRange(
  readings: readonly KpiReading[],
  fridge: { minT: number; maxT: number; maxGapMin?: number | null },
  fromDay: string,
  toDay: string,
  nowMs: number,
): TimeInRangeDay[] {
  const base = dayStartMs(fromDay);
  const n = Math.round((dayStartMs(toDay) - base) / DAY_MS) + 1;
  if (!Number.isFinite(base) || n < 1) return [];
  const wEnd = Math.min(base + n * DAY_MS, nowMs);
  const zero = () => new Array<number>(n).fill(0);
  const inMs = zero();
  const outMs = zero();
  const exc = zero();
  const excMs = zero();
  const excLong = zero();
  const rec = zero();
  const recMs = zero();
  const recMax = zero();
  const add = (bucket: number[], a0: number, b: number) => {
    let a = Math.max(a0, base);
    while (a < b) {
      const i = Math.floor((a - base) / DAY_MS);
      if (i >= n) break;
      const e = Math.min(b, base + (i + 1) * DAY_MS);
      bucket[i] = (bucket[i] ?? 0) + (e - a);
      a = e;
    }
  };
  const gapMs = (r: KpiReading) => (fridge.maxGapMin ?? FRIDGE_GAP_DEFAULT_MIN[r.source]) * 60_000;
  const isOut = (t: number) => t < fridge.minT || t > fridge.maxT;

  const sorted = readings
    .map((r) => ({ ...r, t: Date.parse(r.at) }))
    .filter((r) => Number.isFinite(r.t) && r.t < nowMs)
    .sort((a, b) => a.t - b.t);
  // only the last reading before the period carries into it
  const before = sorted.filter((r) => r.t < base);
  const list = [...before.slice(-1), ...sorted.filter((r) => r.t >= base)];

  let prev: (typeof list)[number] | null = null;
  let inExc = false;
  let excStart = 0;
  let excIdx: number | null = null;
  let excDur = 0;
  const closeInterval = (p: (typeof list)[number], end: number) => {
    if (isOut(p.tempT)) {
      add(outMs, p.t, Math.min(end, wEnd));
      if (inExc) excDur += Math.max(end - p.t, 0);
    } else add(inMs, p.t, Math.min(end, wEnd));
  };
  for (const r of list) {
    if (prev) closeInterval(prev, Math.min(r.t, prev.t + gapMs(prev)));
    const out = isOut(r.tempT);
    if (out && !inExc) {
      inExc = true;
      excStart = r.t;
      excDur = 0;
      excIdx = r.t >= base && r.t < wEnd ? Math.floor((r.t - base) / DAY_MS) : null;
    } else if (!out && inExc) {
      inExc = false;
      if (excIdx !== null) {
        exc[excIdx] = (exc[excIdx] ?? 0) + 1;
        excMs[excIdx] = (excMs[excIdx] ?? 0) + excDur;
        excLong[excIdx] = Math.max(excLong[excIdx] ?? 0, excDur);
        rec[excIdx] = (rec[excIdx] ?? 0) + 1;
        recMs[excIdx] = (recMs[excIdx] ?? 0) + (r.t - excStart);
        recMax[excIdx] = Math.max(recMax[excIdx] ?? 0, r.t - excStart);
      }
    }
    prev = r;
  }
  if (prev) closeInterval(prev, Math.min(prev.t + gapMs(prev), nowMs));
  if (inExc && excIdx !== null) {
    exc[excIdx] = (exc[excIdx] ?? 0) + 1;
    excMs[excIdx] = (excMs[excIdx] ?? 0) + excDur;
    excLong[excIdx] = Math.max(excLong[excIdx] ?? 0, excDur);
  }

  const s = (ms: number | undefined) => Math.round((ms ?? 0) / 1000);
  const days: TimeInRangeDay[] = [];
  for (let i = 0; i < n; i += 1) {
    const start = base + i * DAY_MS;
    if (start >= nowMs) break;
    const lenS = s(Math.min(start + DAY_MS, wEnd) - start);
    const inS = s(inMs[i]);
    const outS = s(outMs[i]);
    days.push({
      day: dayOf(start),
      lenS,
      inS,
      outS,
      noDataS: Math.max(lenS - inS - outS, 0),
      excursions: exc[i] ?? 0,
      excS: s(excMs[i]),
      excLongS: s(excLong[i]),
      recoveries: rec[i] ?? 0,
      recoveryS: s(recMs[i]),
      recoveryMaxS: s(recMax[i]),
    });
  }
  return days;
}

/** In range as a share of the whole time looked at (no-data time counts against it), basis points. */
export const inRangeBps = (d: Pick<TimeInRangeDay, 'inS' | 'outS' | 'noDataS'>): number | null => {
  const all = d.inS + d.outS + d.noDataS;
  return all > 0 ? Math.round((d.inS * 10_000) / all) : null;
};
/** Share of the time with data that was out of range, basis points. */
export const outOfCoveredBps = (d: Pick<TimeInRangeDay, 'inS' | 'outS'>): number | null =>
  d.inS + d.outS > 0 ? Math.round((d.outS * 10_000) / (d.inS + d.outS)) : null;

// ── what the database returns ─────────────────────────────────────────────────────
export type FridgeKpiDay = TimeInRangeDay & {
  readings: number;
  /** sum of the temperatures (tenths), for averages over several days */
  sumT: number;
  avgT: number | null;
  minT: number | null;
  maxT: number | null;
  expected: number;
  missed: number;
  alerts: number;
  acked: number;
  ackS: number;
  ackMaxS: number;
};
export type FridgeKpi = {
  id: string;
  name: string;
  minT: number;
  maxT: number;
  perDay: number;
  active: boolean;
  maxGapMin: number | null;
  days: FridgeKpiDay[];
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0;
};
const nnum = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));

export function parseFridgeKpis(raw: unknown): FridgeKpi[] {
  if (!isRec(raw) || !Array.isArray(raw.fridges)) return [];
  return raw.fridges.filter(isRec).map((f) => ({
    id: typeof f.id === 'string' ? f.id : '',
    name: typeof f.name === 'string' ? f.name : '',
    minT: num(f.min_t),
    maxT: num(f.max_t),
    perDay: num(f.per_day),
    active: f.active !== false,
    maxGapMin: nnum(f.max_gap_min),
    days: (Array.isArray(f.days) ? f.days.filter(isRec) : []).map((d) => ({
      day: typeof d.day === 'string' ? d.day : '',
      lenS: num(d.len_s),
      inS: num(d.in_s),
      outS: num(d.out_s),
      noDataS: num(d.nodata_s),
      excursions: num(d.excursions),
      excS: num(d.exc_s),
      excLongS: num(d.exc_long_s),
      recoveries: num(d.recoveries),
      recoveryS: num(d.recovery_s),
      recoveryMaxS: num(d.recovery_max_s),
      readings: num(d.readings),
      sumT: num(d.sum_t),
      avgT: nnum(d.avg_t),
      minT: nnum(d.min_t),
      maxT: nnum(d.max_t),
      expected: num(d.expected),
      missed: num(d.missed),
      alerts: num(d.alerts),
      acked: num(d.acked),
      ackS: num(d.ack_s),
      ackMaxS: num(d.ack_max_s),
    })),
  }));
}

/** Several days added up (a week, or the whole period on the printed sheet). */
export function sumKpiDays(days: readonly FridgeKpiDay[], label = ''): FridgeKpiDay {
  const total = (k: keyof FridgeKpiDay) => days.reduce((a, d) => a + (d[k] as number), 0);
  const most = (k: 'excLongS' | 'recoveryMaxS' | 'ackMaxS') =>
    Math.max(0, ...days.map((d) => d[k]));
  const mins = days.map((d) => d.minT).filter((x): x is number => x !== null);
  const maxs = days.map((d) => d.maxT).filter((x): x is number => x !== null);
  const readings = total('readings');
  const sumT = total('sumT');
  return {
    day: label || days[0]?.day || '',
    lenS: total('lenS'),
    inS: total('inS'),
    outS: total('outS'),
    noDataS: total('noDataS'),
    excursions: total('excursions'),
    excS: total('excS'),
    excLongS: most('excLongS'),
    recoveries: total('recoveries'),
    recoveryS: total('recoveryS'),
    recoveryMaxS: most('recoveryMaxS'),
    readings,
    sumT,
    avgT: readings > 0 ? Math.round(sumT / readings) : null,
    minT: mins.length ? Math.min(...mins) : null,
    maxT: maxs.length ? Math.max(...maxs) : null,
    expected: total('expected'),
    missed: total('missed'),
    alerts: total('alerts'),
    acked: total('acked'),
    ackS: total('ackS'),
    ackMaxS: most('ackMaxS'),
  };
}

/** The Monday (ISO week start) of a Bangkok date "YYYY-MM-DD". */
export function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}
/** Days grouped into ISO weeks (Monday first); each week is labelled by its Monday. */
export function kpiWeeks(days: readonly FridgeKpiDay[]): FridgeKpiDay[] {
  const groups = new Map<string, FridgeKpiDay[]>();
  for (const d of days) {
    const w = weekStart(d.day);
    groups.set(w, [...(groups.get(w) ?? []), d]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([w, ds]) => sumKpiDays(ds, w));
}
/** Average seconds of a total over a count (recovery, acknowledgement); null when there is none. */
export const avgSeconds = (totalS: number, n: number): number | null =>
  n > 0 ? Math.round(totalS / n) : null;
/** 5400 → { h: 1, m: 30 } for "1 h 30 min" */
export const secondsToHm = (s: number): { h: number; m: number } => {
  const m = Math.round(Math.max(s, 0) / 60);
  return { h: Math.floor(m / 60), m: m % 60 };
};
