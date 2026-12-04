// Food-safety checklists (module `food.safety`, migration 112). A checklist is data per shop: when it is due, which role fills it
// and its items (yes-no, a number with an allowed range in whole TENTHS of its unit, a text, a photo). Pure helpers: the database
// decides what is due, what failed, who is told and when; the screen uses these to show the same answers before it sends.

export const FS_KINDS = ['yesno', 'number', 'text', 'photo'] as const;
export type FsKind = (typeof FS_KINDS)[number];
export const FS_UNITS = ['c', 'ppm', 'pct', 'min', 'other'] as const;
export type FsUnit = (typeof FS_UNITS)[number];
export const FS_SCHEDULES = ['opening', 'closing', 'daily', 'weekly', 'every_hours'] as const;
export type FsSchedule = (typeof FS_SCHEDULES)[number];
export const FS_ROLES = ['any', 'kitchen', 'front', 'manager'] as const;
export type FsRole = (typeof FS_ROLES)[number];
/** The corrective actions a failed item can carry (the database refuses any other). */
export const FS_ACTIONS = [
  'redo',
  'discard',
  'moved',
  'cleaned',
  'repair',
  'told_manager',
  'other',
] as const;
export type FsAction = (typeof FS_ACTIONS)[number];
/** The ready-made checklists the database offers (`food_safety_presets()`), in the order the screen lists them. */
export const FS_PRESETS = [
  'opening',
  'closing',
  'receiving',
  'toilet',
  'kitchen_clean',
  'hot_food',
  'dishwashing',
  'hygiene',
] as const;
export type FsPreset = (typeof FS_PRESETS)[number];
export const FS_SLOT_STATUSES = ['done', 'late', 'missed', 'due', 'upcoming'] as const;
export type FsSlotStatus = (typeof FS_SLOT_STATUSES)[number];
export const FS_VALUE_LIMITS = { min: -100000, max: 1000000 } as const;
export const FS_MAX_ITEMS = 40;

export type FsItem = {
  id: string;
  kind: FsKind;
  label: string;
  labelEn: string | null;
  unit: FsUnit | null;
  minV: number | null;
  maxV: number | null;
  critical: boolean;
};
export type FsTemplate = {
  id: string;
  name: string;
  nameEn: string | null;
  schedule: FsSchedule;
  dueTime: string;
  weekday: number | null;
  everyHours: number | null;
  fromTime: string | null;
  toTime: string | null;
  graceMin: number;
  role: FsRole;
  preset: string | null;
  /** answers readable only by people who set checklists up (the staff-hygiene list starts this way) */
  restricted: boolean;
  active: boolean;
  /** may the signed-in person fill it (the database's role rule) */
  canFill: boolean;
  items: FsItem[];
};
export type FsSlot = {
  templateId: string;
  slotAt: string;
  dueBy: string;
  status: FsSlotStatus;
  runId: string | null;
};
export type FsAnswer = {
  id: string;
  itemId: string;
  kind: FsKind;
  label: string;
  labelEn: string | null;
  unit: FsUnit | null;
  minV: number | null;
  maxV: number | null;
  critical: boolean;
  yes: boolean | null;
  valueV: number | null;
  text: string | null;
  passed: boolean;
  action: FsAction | null;
  actionNote: string | null;
  hasPhoto: boolean;
};
export type FsRun = {
  id: string;
  templateId: string;
  name: string;
  slotAt: string | null;
  /** when the check was filled (the device's time for a check sent later, bounded by the server) */
  at: string;
  /** when it reached the server (null from a database before migration 116) */
  receivedAt: string | null;
  onTime: boolean | null;
  failed: number;
  criticalFailed: number;
  note: string | null;
  by: string | null;
  answers: FsAnswer[];
};
export type FsSummary = {
  due: number;
  onTime: number;
  late: number;
  missed: number;
  open: number;
  /** done on time ÷ due, in basis points; null when nothing was due yet */
  onTimeBps: number | null;
  failed: number;
  criticalFailed: number;
};
export type FsLog = {
  templates: FsTemplate[];
  slots: FsSlot[];
  runs: FsRun[];
  canManage: boolean;
  summary: FsSummary;
};

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const optStr = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number => {
  const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};
const optNum = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T =>
  (list as readonly string[]).includes(str(v)) ? (str(v) as T) : fallback;

function parseItem(v: unknown): FsItem {
  const i = obj(v);
  return {
    id: str(i.id),
    kind: oneOf(FS_KINDS, i.kind, 'yesno'),
    label: str(i.label),
    labelEn: optStr(i.label_en),
    unit: (FS_UNITS as readonly string[]).includes(str(i.unit)) ? (str(i.unit) as FsUnit) : null,
    minV: optNum(i.min_v),
    maxV: optNum(i.max_v),
    critical: i.critical === true,
  };
}

export function parseFsLog(v: unknown): FsLog {
  const o = obj(v);
  const arr = (x: unknown) => (Array.isArray(x) ? x : []);
  const s = obj(o.summary);
  return {
    templates: arr(o.templates)
      .map(obj)
      .filter((t) => str(t.id))
      .map((t) => ({
        id: str(t.id),
        name: str(t.name),
        nameEn: optStr(t.name_en),
        schedule: oneOf(FS_SCHEDULES, t.schedule, 'daily'),
        dueTime: str(t.due_time) || '10:00',
        weekday: optNum(t.weekday),
        everyHours: optNum(t.every_hours),
        fromTime: optStr(t.from_time),
        toTime: optStr(t.to_time),
        graceMin: num(t.grace_min),
        role: oneOf(FS_ROLES, t.role, 'any'),
        preset: optStr(t.preset),
        restricted: t.restricted === true,
        active: t.active !== false,
        canFill: t.can_fill === true,
        items: arr(t.items)
          .map(parseItem)
          .filter((i) => i.id),
      })),
    slots: arr(o.slots)
      .map(obj)
      .filter((x) => str(x.template_id) && str(x.slot_at))
      .map((x) => ({
        templateId: str(x.template_id),
        slotAt: str(x.slot_at),
        dueBy: str(x.due_by),
        status: oneOf(FS_SLOT_STATUSES, x.status, 'upcoming'),
        runId: optStr(x.run_id),
      })),
    runs: arr(o.runs)
      .map(obj)
      .filter((r) => str(r.id))
      .map((r) => ({
        id: str(r.id),
        templateId: str(r.template_id),
        name: str(r.name),
        slotAt: optStr(r.slot_at),
        at: str(r.at),
        receivedAt: optStr(r.received_at),
        onTime: r.on_time === true ? true : r.on_time === false ? false : null,
        failed: num(r.failed),
        criticalFailed: num(r.critical_failed),
        note: optStr(r.note),
        by: optStr(r.by),
        answers: arr(r.answers)
          .map(obj)
          .filter((a) => str(a.id))
          .map((a) => ({
            ...parseItem({ ...a, id: a.item_id }),
            id: str(a.id),
            itemId: str(a.item_id),
            yes: a.yes === true ? true : a.yes === false ? false : null,
            valueV: optNum(a.value_v),
            text: optStr(a.text),
            passed: a.passed === true,
            action: (FS_ACTIONS as readonly string[]).includes(str(a.action))
              ? (str(a.action) as FsAction)
              : null,
            actionNote: optStr(a.action_note),
            hasPhoto: a.has_photo === true,
          })),
      })),
    canManage: o.can_manage === true,
    summary: {
      due: num(s.due),
      onTime: num(s.on_time),
      late: num(s.late),
      missed: num(s.missed),
      open: num(s.open),
      onTimeBps: optNum(s.on_time_bps),
      failed: num(s.failed),
      criticalFailed: num(s.critical_failed),
    },
  };
}

/** "75" → 750, "-18.5" → -185, "0,5" → 5; anything that is not a number with at most one decimal → null. */
export function parseValueTenths(v: string): number | null {
  const x = v
    .trim()
    .replace(',', '.')
    .replace(/\s*(°?\s*c|ppm|%)$/i, '');
  if (!/^-?\d{1,6}(\.\d)?$/.test(x)) return null;
  const neg = x.startsWith('-');
  const [whole, frac = '0'] = x.replace('-', '').split('.');
  const n = Number(whole) * 10 + Number(frac);
  const out = neg ? -n : n;
  return out >= FS_VALUE_LIMITS.min && out <= FS_VALUE_LIMITS.max ? out : null;
}
/** 750 → "75.0", -185 → "-18.5" (same as the fridge log). */
export const formatValueTenths = (t: number): string => {
  const sign = t < 0 ? '-' : '';
  const a = Math.abs(Math.round(t));
  return `${sign}${Math.floor(a / 10)}.${a % 10}`;
};

/** What a person typed / tapped for one item before it is sent. */
export type FsDraftAnswer = {
  yes?: boolean | null;
  value?: string;
  text?: string;
  photo?: boolean;
  action?: FsAction | '';
  actionNote?: string;
};

/** Does this answer pass? null = not answered yet (or not a number). Same rule as the database. */
export function answerPasses(item: FsItem, a: FsDraftAnswer | undefined): boolean | null {
  if (!a) return null;
  if (item.kind === 'yesno') return a.yes === true ? true : a.yes === false ? false : null;
  if (item.kind === 'number') {
    const v = parseValueTenths(a.value ?? '');
    if (v === null) return null;
    return (item.minV === null || v >= item.minV) && (item.maxV === null || v <= item.maxV);
  }
  if (item.kind === 'text') return (a.text ?? '').trim() !== '' ? true : null;
  return a.photo ? true : null;
}

/** What is still missing before a run can be sent: unanswered items, and failed items without an action + a note. */
export function runProblems(
  items: readonly FsItem[],
  answers: Readonly<Record<string, FsDraftAnswer>>,
): { missing: string[]; needAction: string[] } {
  const missing: string[] = [];
  const needAction: string[] = [];
  for (const it of items) {
    const a = answers[it.id];
    const pass = answerPasses(it, a);
    if (pass === null) missing.push(it.id);
    else if (!pass && (!a?.action || (a.actionNote ?? '').trim().length < 3))
      needAction.push(it.id);
  }
  return { missing, needAction };
}

/** The answer as the database wants it (photo added by the caller). */
export function answerPayload(item: FsItem, a: FsDraftAnswer): Record<string, unknown> {
  const out: Record<string, unknown> = { item_id: item.id };
  if (item.kind === 'yesno') out.yes = a.yes === true;
  if (item.kind === 'number') out.value_v = parseValueTenths(a.value ?? '');
  if (item.kind === 'text') out.text = (a.text ?? '').trim();
  if (answerPasses(item, a) === false) {
    out.action = a.action || null;
    out.action_note = (a.actionNote ?? '').trim() || null;
  }
  return out;
}

/**
 * Can this checklist be saved with no signal? Not when it has a photo item: a photo is proof that needs signal (the device
 * queue is no place for it), so such a check waits on the screen until the signal returns.
 */
export const fsOfflineOk = (tpl: Pick<FsTemplate, 'items'>): boolean =>
  !tpl.items.some((i) => i.kind === 'photo');

/** Did this run reach the server well after it was filled (a check saved offline)? */
export function fsSentLater(run: Pick<FsRun, 'at' | 'receivedAt'>, minutes = 5): boolean {
  if (!run.receivedAt) return false;
  const a = Date.parse(run.at);
  const b = Date.parse(run.receivedAt);
  return Number.isFinite(a) && Number.isFinite(b) && b - a > minutes * 60_000;
}

/** A checklist's or an item's name in the screen's language (English falls back to Thai). */
export const fsLabel = (th: string, en: string | null, lang: string): string =>
  lang === 'en' && en ? en : th;

/** The slots of one Bangkok day, oldest first. */
export function slotsOnDay(slots: readonly FsSlot[], bangkokDay: string): FsSlot[] {
  return slots
    .filter(
      (s) =>
        new Date(Date.parse(s.slotAt) + 7 * 3_600_000).toISOString().slice(0, 10) === bangkokDay,
    )
    .sort((a, b) => a.slotAt.localeCompare(b.slotAt));
}

/** Bangkok "HH:MM" of an instant. */
export const bangkokTime = (iso: string): string =>
  new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(11, 16);
