// The till redesign (owner order 2 Dec 2026): pure rules behind the full-screen order screen and the real floor plan.
// Menu sections (a two-level menu), category display schedules, menu search, the floor-plan status of a table, and
// placing tables that have no position yet. No React, no I/O.
import type { LocalizedText } from './types';
import type { OrderDoc } from './orders';
import { bangkokClock } from './promotions';

// ── sections and schedules ──────────────────────────────────────────────────
/** When a category is shown: ISO weekdays (Monday = 1) and a Bangkok time window; `to` before `from` crosses midnight. */
export type CategorySchedule = { days: number[]; from: string; to: string };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Lenient read of `menu_categories.schedule` (the database guards the shape; a bad value means "always shown"). */
export function parseSchedule(v: unknown): CategorySchedule | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (!Array.isArray(r.days) || typeof r.from !== 'string' || typeof r.to !== 'string') return null;
  const days = [
    ...new Set(r.days.filter((d): d is number => Number.isInteger(d) && d >= 1 && d <= 7)),
  ].sort();
  if (days.length === 0 || !HHMM.test(r.from) || !HHMM.test(r.to) || r.from === r.to) return null;
  return { days, from: r.from, to: r.to };
}

/** Lenient read of `menu_categories.section` ({th, en?}); null = no section. */
export function parseSection(v: unknown): LocalizedText | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.th !== 'string' || r.th.trim() === '') return null;
  return typeof r.en === 'string' && r.en.trim() !== ''
    ? { th: r.th.trim(), en: r.en.trim() }
    : { th: r.th.trim() };
}

const mins = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Is a category with this schedule shown at this instant? No schedule = always. A window that crosses midnight
 * (22:00–02:00) belongs to the day it STARTS on: Friday 22:00–02:00 is also shown at 01:00 on Saturday.
 */
export function scheduleOpenAt(s: CategorySchedule | null, ms: number): boolean {
  if (!s) return true;
  const { weekday, minutes } = bangkokClock(ms);
  const from = mins(s.from);
  const to = mins(s.to);
  if (from < to) return s.days.includes(weekday) && minutes >= from && minutes < to;
  // crosses midnight
  if (minutes >= from) return s.days.includes(weekday);
  const yesterday = weekday === 1 ? 7 : weekday - 1;
  return minutes < to && s.days.includes(yesterday);
}

export type TillCategory = {
  id: string;
  name: LocalizedText;
  section: LocalizedText | null;
  schedule: CategorySchedule | null;
};
export type TillSection = {
  /** The Thai label of the section ('' = categories without a section). */
  key: string;
  label: LocalizedText | null;
  categoryIds: string[];
};

/**
 * The top row of the order screen: categories (already in the shop's order, already active) grouped by their section
 * label, sections in the order their first category appears, categories hidden by their schedule left out. When no
 * category has a section, there is ONE section with key '' and the screen shows a one-level menu as before.
 */
export function buildSections(cats: readonly TillCategory[], now: number): TillSection[] {
  const out: TillSection[] = [];
  const byKey = new Map<string, TillSection>();
  for (const c of cats) {
    if (!scheduleOpenAt(c.schedule, now)) continue;
    const key = c.section?.th ?? '';
    let s = byKey.get(key);
    if (!s) {
      s = { key, label: c.section, categoryIds: [] };
      byKey.set(key, s);
      out.push(s);
    }
    s.categoryIds.push(c.id);
  }
  // categories without a section go last when other sections exist (they are "everything else")
  const none = byKey.get('');
  if (none && out.length > 1) {
    out.splice(out.indexOf(none), 1);
    out.push(none);
  }
  return out;
}

// ── search ──────────────────────────────────────────────────────────────────
export type SearchableItem = {
  id: string;
  name: LocalizedText;
  barcode?: string | null;
  sku?: string | null;
};

const fold = (s: string): string => s.toLocaleLowerCase('en').normalize('NFC').trim();

/**
 * The full-screen search: Thai or English name, barcode or SKU, any letter case. Results that START with the query
 * come first, then names that contain it; the shop's own order is kept inside each group. At most `limit` results.
 */
export function searchMenu<T extends SearchableItem>(
  items: readonly T[],
  query: string,
  limit = 60,
): T[] {
  const q = fold(query);
  if (q === '') return [];
  const starts: T[] = [];
  const contains: T[] = [];
  for (const i of items) {
    const names = [i.name.th, i.name.en ?? ''].map(fold);
    const codes = [i.barcode ?? '', i.sku ?? ''].map(fold).filter((c) => c !== '');
    if (codes.includes(q) || names.some((n) => n.startsWith(q))) starts.push(i);
    else if (names.some((n) => n.includes(q)) || codes.some((c) => c.startsWith(q)))
      contains.push(i);
  }
  return [...starts, ...contains].slice(0, limit);
}

// ── floor plan ──────────────────────────────────────────────────────────────
/**
 * What a table looks like on the floor plan, most urgent first:
 * call (a guest pressed "call staff") › bill (the check was printed, waiting to pay) › qr (guest QR lines waiting for staff)
 * › waiting (something is still with the kitchen or not sent) › seated (a bill with nothing ordered yet) › served › free.
 */
export type TableStatus = 'call' | 'bill' | 'qr' | 'waiting' | 'seated' | 'served' | 'free';

export function tableStatus(orders: readonly OrderDoc[], calling: boolean): TableStatus {
  if (calling) return 'call';
  const open = orders.filter((o) => o.status !== 'paid' && o.status !== 'void');
  if (open.length === 0) return 'free';
  if (open.some((o) => o.billPrintedAt)) return 'bill';
  const lines = open.flatMap((o) => o.lines.filter((l) => l.status !== 'void'));
  if (lines.some((l) => l.status === 'new' && l.createdBy === null)) return 'qr';
  if (lines.length === 0) return 'seated';
  if (lines.some((l) => l.status === 'new' || l.status === 'sent' || l.status === 'ready'))
    return 'waiting';
  return 'served';
}

/** Whole minutes since the first open bill on the table was opened (null when the table is free). */
export function minutesSeated(orders: readonly OrderDoc[], now: number): number | null {
  const open = orders.filter((o) => o.status !== 'paid' && o.status !== 'void');
  if (open.length === 0) return null;
  const first = Math.min(...open.map((o) => Date.parse(o.createdAt)).filter(Number.isFinite));
  if (!Number.isFinite(first)) return null;
  return Math.max(0, Math.floor((now - first) / 60_000));
}

export type TableShape = 'rect' | 'round' | 'sofa' | 'bar';
export type TableBox = {
  x: number;
  y: number;
  w: number;
  h: number;
  shape: TableShape;
  rotation: 0 | 90 | 180 | 270;
};

/** The logical size of a zone's floor plan (portrait first: the iPad on its stand). Tables are placed in these units. */
export const PLAN_W = 1000;
export const PLAN_H = 1400;
export const PLAN_SNAP = 10;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Keep a box on the plan and on the 10-unit grid (what the editor saves). */
export function snapBox(b: TableBox): TableBox {
  const w = clamp(Math.round(b.w / PLAN_SNAP) * PLAN_SNAP, 40, 600);
  const h = clamp(Math.round(b.h / PLAN_SNAP) * PLAN_SNAP, 40, 600);
  return {
    ...b,
    w,
    h,
    x: clamp(Math.round(b.x / PLAN_SNAP) * PLAN_SNAP, 0, PLAN_W - w),
    y: clamp(Math.round(b.y / PLAN_SNAP) * PLAN_SNAP, 0, PLAN_H - h),
  };
}

/** A sensible first size for a table of this many seats. */
export function defaultBox(seats: number): Pick<TableBox, 'w' | 'h' | 'shape'> {
  if (seats <= 2) return { w: 120, h: 120, shape: 'round' };
  if (seats <= 4) return { w: 160, h: 120, shape: 'rect' };
  if (seats <= 6) return { w: 220, h: 120, shape: 'rect' };
  return { w: 300, h: 130, shape: 'rect' };
}

export type PlacedTable = {
  id: string;
  seats: number;
  box: TableBox | null;
  /** A first size other than the one for its seats (a room is bigger than a table). */
  size?: Pick<TableBox, 'w' | 'h' | 'shape'>;
};

/**
 * Positions for every table of a zone: a table with a saved box keeps it; the others are put on free spots of a
 * simple grid (left to right, top to bottom), so a shop that has never arranged its plan still sees every table.
 */
export function layoutZone(tables: readonly PlacedTable[]): Map<string, TableBox> {
  const out = new Map<string, TableBox>();
  const placed: TableBox[] = [];
  for (const t of tables) {
    if (!t.box) continue;
    out.set(t.id, t.box);
    placed.push(t.box);
  }
  const overlaps = (b: TableBox) =>
    placed.some(
      (p) =>
        b.x < p.x + p.w + 40 &&
        p.x < b.x + b.w + 40 &&
        b.y < p.y + p.h + 50 &&
        p.y < b.y + b.h + 50,
    );
  const COLS = 3;
  const CELL_W = PLAN_W / COLS;
  const CELL_H = Math.max(
    210,
    ...tables.filter((t) => !t.box && t.size).map((t) => (t.size?.h ?? 0) + 80),
  );
  let cell = 0;
  for (const t of tables) {
    if (t.box) continue;
    const d = t.size ?? defaultBox(t.seats);
    let box: TableBox;
    do {
      const col = cell % COLS;
      const row = Math.floor(cell / COLS);
      box = snapBox({
        x: col * CELL_W + (CELL_W - d.w) / 2,
        y: 40 + row * CELL_H + (CELL_H - 50 - d.h) / 2,
        w: d.w,
        h: d.h,
        shape: d.shape,
        rotation: 0,
      });
      cell += 1;
    } while (overlaps(box) && cell < 200);
    out.set(t.id, box);
    placed.push(box);
  }
  return out;
}

/** How tall a zone's plan must be drawn to show every table (at least the portrait height). */
export function planHeight(boxes: Iterable<TableBox>): number {
  let h = 0;
  for (const b of boxes) h = Math.max(h, b.y + b.h + 60);
  return Math.max(Math.min(h, 3000), 600);
}

/** Seat dots around a table: their centres in the table's own units (top / bottom first, then the short sides). */
export function seatDots(
  box: Pick<TableBox, 'w' | 'h' | 'shape'>,
  seats: number,
): { x: number; y: number }[] {
  const n = clamp(Math.round(seats), 0, 20);
  if (n === 0 || box.shape === 'bar') return [];
  if (box.shape === 'round') {
    const r = Math.max(box.w, box.h) / 2 + 14;
    return Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n - Math.PI / 2;
      return { x: box.w / 2 + r * Math.cos(a), y: box.h / 2 + r * Math.sin(a) };
    });
  }
  const long = box.w >= box.h;
  const side = Math.ceil(n / 2);
  const dots: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i++) {
    const first = i < side;
    const k = first ? i : i - side;
    const count = first ? side : n - side;
    const t = (k + 1) / (count + 1);
    if (long) dots.push({ x: box.w * t, y: first ? -14 : box.h + 14 });
    else dots.push({ x: first ? -14 : box.w + 14, y: box.h * t });
  }
  return box.shape === 'sofa' ? dots.filter((d) => (long ? d.y > 0 : d.x > 0)) : dots;
}
