// Fridge log (restaurant ops round 6, module `fridge.log`, migration 106): fridges and freezers with an allowed range, manual and
// sensor readings, alerts. Temperatures are whole TENTHS of a degree Celsius (4.5 °C = 45) so nothing is a float. Pure helpers; the
// database decides what is out of range, who is told and when it escalates.

export const FRIDGE_KINDS = ['fridge', 'freezer', 'chiller', 'hot', 'other'] as const;
export type FridgeKind = (typeof FRIDGE_KINDS)[number];

/**
 * Suggested ranges when a fridge is added (the shop may change them). Chilled food at 5 °C or below and frozen food at −18 °C or
 * below follow common food-safety practice (Thai Ministry of Public Health guidance and the Codex hygiene code); hot holding at
 * 63 °C or above. The ceiling of the freezer range is −18.0 °C; the floors are only there to catch a broken probe.
 */
export const FRIDGE_DEFAULT_RANGE: Record<FridgeKind, { min: number; max: number }> = {
  fridge: { min: 0, max: 50 },
  chiller: { min: -20, max: 30 },
  freezer: { min: -300, max: -180 },
  hot: { min: 630, max: 950 },
  other: { min: 0, max: 50 },
};
export const FRIDGE_TEMP_LIMITS = { min: -600, max: 2000 } as const;

/** "4.5" → 45; "-18" → -180; anything that is not a temperature → null. */
export function parseTenths(v: string): number | null {
  const x = v
    .trim()
    .replace(',', '.')
    .replace(/\s*°?\s*c$/i, '');
  if (!/^-?\d{1,3}(\.\d)?$/.test(x)) return null;
  const n = Math.round(Number(x) * 10);
  return n >= FRIDGE_TEMP_LIMITS.min && n <= FRIDGE_TEMP_LIMITS.max ? n : null;
}
/** 45 → "4.5", -180 → "-18.0" (always one decimal, like a probe thermometer). */
export const formatTenths = (t: number): string => {
  const sign = t < 0 ? '-' : '';
  const a = Math.abs(Math.round(t));
  return `${sign}${Math.floor(a / 10)}.${a % 10}`;
};
export const outOfRange = (t: number, f: { minT: number; maxT: number }): boolean =>
  t < f.minT || t > f.maxT;

export type Fridge = {
  id: string;
  name: string;
  kind: FridgeKind;
  minT: number;
  maxT: number;
  perDay: number;
  active: boolean;
  keyHint: string | null;
  last: { tempT: number; at: string; outOfRange: boolean } | null;
  /** the newest reading that alerted and nobody acknowledged yet */
  openAlert: string | null;
};
export type FridgeReading = {
  id: string;
  fridgeId: string;
  tempT: number;
  source: 'manual' | 'sensor';
  outOfRange: boolean;
  note: string | null;
  action: string | null;
  at: string;
  by: string | null;
  alerted: boolean;
  ackAt: string | null;
  ackBy: string | null;
  ackNote: string | null;
  escalated: boolean;
};
export type FridgeLog = { fridges: Fridge[]; readings: FridgeReading[] };

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => {
  const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};

export function parseFridgeLog(v: unknown): FridgeLog {
  const o = obj(v);
  const fridges: Fridge[] = (Array.isArray(o.fridges) ? o.fridges : [])
    .map(obj)
    .filter((f) => str(f.id))
    .map((f) => {
      const kind = (FRIDGE_KINDS as readonly string[]).includes(str(f.kind))
        ? (str(f.kind) as FridgeKind)
        : 'other';
      const l = f.last && typeof f.last === 'object' ? obj(f.last) : null;
      return {
        id: str(f.id),
        name: str(f.name),
        kind,
        minT: num(f.min_t),
        maxT: num(f.max_t),
        perDay: num(f.per_day),
        active: f.active !== false,
        keyHint: str(f.key_hint) || null,
        last: l
          ? { tempT: num(l.temp_t), at: str(l.at), outOfRange: l.out_of_range === true }
          : null,
        openAlert: str(f.open_alert) || null,
      };
    });
  const readings: FridgeReading[] = (Array.isArray(o.readings) ? o.readings : [])
    .map(obj)
    .filter((r) => str(r.id) && str(r.fridge_id))
    .map((r) => ({
      id: str(r.id),
      fridgeId: str(r.fridge_id),
      tempT: num(r.temp_t),
      source: r.source === 'sensor' ? 'sensor' : 'manual',
      outOfRange: r.out_of_range === true,
      note: str(r.note) || null,
      action: str(r.action) || null,
      at: str(r.at),
      by: str(r.by) || null,
      alerted: r.alerted === true,
      ackAt: str(r.ack_at) || null,
      ackBy: str(r.ack_by) || null,
      ackNote: str(r.ack_note) || null,
      escalated: r.escalated === true,
    }));
  return { fridges, readings };
}

/** Readings per Bangkok day of each fridge, for the "did we log enough today" line and the printed sheet. */
export function readingsOnDay(
  readings: readonly FridgeReading[],
  fridgeId: string,
  bangkokDay: string,
): FridgeReading[] {
  return readings
    .filter(
      (r) =>
        r.fridgeId === fridgeId &&
        new Date(Date.parse(r.at) + 7 * 3_600_000).toISOString().slice(0, 10) === bangkokDay,
    )
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The example a sensor integrator posts to `/api/fridge/reading` (shown next to the key). */
export const FRIDGE_SENSOR_SAMPLE = { temp_c: 3.6 } as const;
