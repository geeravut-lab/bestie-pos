// Equipment maintenance log (module `equipment.maint`, migration 112): the register, service plans (every N days or N months),
// service records with their cost in satang, breakdown reports. Pure helpers; the database keeps the next due date, tells the
// managers and posts the month's cost to the daily P&L only when a person presses the button.

export const EQUIPMENT_KINDS = [
  'fridge',
  'freezer',
  'oven',
  'stove',
  'fryer',
  'grill',
  'dishwasher',
  'coffee',
  'ice',
  'aircon',
  'hood',
  'water',
  'pos',
  'vehicle',
  'other',
] as const;
export type EquipmentKind = (typeof EQUIPMENT_KINDS)[number];
export const SERVICE_KINDS = ['planned', 'repair', 'inspection'] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];
export const BREAKDOWN_STATUSES = ['open', 'in_repair', 'fixed'] as const;
export type BreakdownStatus = (typeof BREAKDOWN_STATUSES)[number];
/** A plan due within this many days counts as "due soon". */
export const PLAN_SOON_DAYS = 7;

export type EquipmentPlan = {
  id: string;
  task: string;
  everyDays: number | null;
  everyMonths: number | null;
  firstDue: string;
  lastDone: string | null;
  nextDue: string;
  active: boolean;
};
export type Equipment = {
  id: string;
  name: string;
  kind: EquipmentKind;
  zone: string;
  brand: string | null;
  model: string | null;
  serial: string | null;
  boughtOn: string | null;
  warrantyUntil: string | null;
  vendor: string | null;
  fridgeId: string | null;
  fridge: string | null;
  note: string | null;
  active: boolean;
  plans: EquipmentPlan[];
};
export type Breakdown = {
  id: string;
  equipmentId: string;
  problem: string;
  urgent: boolean;
  status: BreakdownStatus;
  reportedAt: string;
  by: string | null;
  inRepairAt: string | null;
  fixedAt: string | null;
  statusNote: string | null;
};
export type ServiceRecord = {
  id: string;
  equipmentId: string;
  planId: string | null;
  breakdownId: string | null;
  doneOn: string;
  kind: ServiceKind;
  by: string | null;
  technician: string | null;
  cost: number;
  parts: string | null;
  note: string | null;
  hasPhoto: boolean;
  posted: boolean;
};
export type EquipmentView = {
  canManage: boolean;
  canPost: boolean;
  today: string;
  month: string;
  equipment: Equipment[];
  breakdowns: Breakdown[];
  /** null for people who may not see costs */
  services: ServiceRecord[] | null;
  cost: { total: number; posted: number; unposted: number } | null;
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
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T =>
  (list as readonly string[]).includes(str(v)) ? (str(v) as T) : fallback;

export function parseEquipmentView(v: unknown): EquipmentView {
  const o = obj(v);
  const c = o.cost && typeof o.cost === 'object' ? obj(o.cost) : null;
  return {
    canManage: o.can_manage === true,
    canPost: o.can_post === true,
    today: str(o.today),
    month: str(o.month),
    equipment: arr(o.equipment)
      .map(obj)
      .filter((e) => str(e.id))
      .map((e) => ({
        id: str(e.id),
        name: str(e.name),
        kind: oneOf(EQUIPMENT_KINDS, e.kind, 'other'),
        zone: str(e.zone),
        brand: optStr(e.brand),
        model: optStr(e.model),
        serial: optStr(e.serial),
        boughtOn: optStr(e.bought_on),
        warrantyUntil: optStr(e.warranty_until),
        vendor: optStr(e.vendor),
        fridgeId: optStr(e.fridge_id),
        fridge: optStr(e.fridge),
        note: optStr(e.note),
        active: e.active !== false,
        plans: arr(e.plans)
          .map(obj)
          .filter((p) => str(p.id))
          .map((p) => ({
            id: str(p.id),
            task: str(p.task),
            everyDays: optNum(p.every_days),
            everyMonths: optNum(p.every_months),
            firstDue: str(p.first_due),
            lastDone: optStr(p.last_done),
            nextDue: str(p.next_due),
            active: p.active !== false,
          })),
      })),
    breakdowns: arr(o.breakdowns)
      .map(obj)
      .filter((b) => str(b.id))
      .map((b) => ({
        id: str(b.id),
        equipmentId: str(b.equipment_id),
        problem: str(b.problem),
        urgent: b.urgent === true,
        status: oneOf(BREAKDOWN_STATUSES, b.status, 'open'),
        reportedAt: str(b.reported_at),
        by: optStr(b.by),
        inRepairAt: optStr(b.in_repair_at),
        fixedAt: optStr(b.fixed_at),
        statusNote: optStr(b.status_note),
      })),
    services: Array.isArray(o.services)
      ? o.services
          .map(obj)
          .filter((s) => str(s.id))
          .map((s) => ({
            id: str(s.id),
            equipmentId: str(s.equipment_id),
            planId: optStr(s.plan_id),
            breakdownId: optStr(s.breakdown_id),
            doneOn: str(s.done_on),
            kind: oneOf(SERVICE_KINDS, s.kind, 'repair'),
            by: optStr(s.by),
            technician: optStr(s.technician),
            cost: num(s.cost),
            parts: optStr(s.parts),
            note: optStr(s.note),
            hasPhoto: s.has_photo === true,
            posted: s.posted === true,
          }))
      : null,
    cost: c ? { total: num(c.total), posted: num(c.posted), unposted: num(c.unposted) } : null,
  };
}

/** Days from `a` to `b` (Bangkok dates "YYYY-MM-DD"); negative when b is earlier. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export type PlanState = 'overdue' | 'due' | 'soon' | 'ok';
/** overdue (before today), due (today), soon (within PLAN_SOON_DAYS), ok. */
export function planState(nextDue: string, today: string): PlanState {
  const d = daysBetween(today, nextDue);
  return d < 0 ? 'overdue' : d === 0 ? 'due' : d <= PLAN_SOON_DAYS ? 'soon' : 'ok';
}

/** `date` + n months, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb), as Postgres does. */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = idx - ny * 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
const plusDays = (date: string, n: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The next due date the database will keep after a task was done on `doneOn` (same rule as `equipment_plan_due`). */
export function nextDueAfter(
  plan: Pick<EquipmentPlan, 'everyDays' | 'everyMonths' | 'lastDone'>,
  doneOn: string,
): string {
  const last = plan.lastDone && plan.lastDone > doneOn ? plan.lastDone : doneOn;
  return plan.everyDays !== null
    ? plusDays(last, plan.everyDays)
    : addMonths(last, plan.everyMonths ?? 1);
}

export type DueRow = { equipment: Equipment; plan: EquipmentPlan; state: PlanState };
/** Active plans of active equipment that are overdue, due or due soon, most urgent first. */
export function dueList(equipment: readonly Equipment[], today: string): DueRow[] {
  const rank: Record<PlanState, number> = { overdue: 0, due: 1, soon: 2, ok: 3 };
  return equipment
    .filter((e) => e.active)
    .flatMap((e) =>
      e.plans
        .filter((p) => p.active)
        .map((plan) => ({ equipment: e, plan, state: planState(plan.nextDue, today) })),
    )
    .filter((r) => r.state !== 'ok')
    .sort((a, b) => rank[a.state] - rank[b.state] || a.plan.nextDue.localeCompare(b.plan.nextDue));
}

/** The month's cost per equipment, largest first. */
export function costByEquipment(
  services: readonly ServiceRecord[],
): { equipmentId: string; cost: number; count: number }[] {
  const m = new Map<string, { cost: number; count: number }>();
  for (const s of services) {
    const x = m.get(s.equipmentId) ?? { cost: 0, count: 0 };
    x.cost += s.cost;
    x.count += 1;
    m.set(s.equipmentId, x);
  }
  return [...m.entries()]
    .map(([equipmentId, x]) => ({ equipmentId, ...x }))
    .sort((a, b) => b.cost - a.cost);
}

/** Is the warranty still running on `today`? null when nobody typed a warranty date. */
export const underWarranty = (
  e: Pick<Equipment, 'warrantyUntil'>,
  today: string,
): boolean | null => (e.warrantyUntil ? e.warrantyUntil >= today : null);
