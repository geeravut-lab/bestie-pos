import { matchItem } from './recipeDraft.js';
import type { LocalizedText } from './types.js';

/**
 * An event menu drafted by AI from the chef's document (restaurant ops round 4, part 2): the model only reads the text or the
 * picture and returns courses with dish names (and portions when the document says so). Code matches each name to the shop's
 * own menu items (the most specific name first) and a person ticks / fixes every line before anything is saved. The model
 * never sees prices; a name that matches nothing stays a typed dish the person may cost by hand.
 */
export type EventMenuDraftLine = { course: string | null; name: string; portions: number | null };
export type EventMenuDraft = { lines: EventMenuDraftLine[] };

export const EVENT_MENU_DRAFT_MAX = 60;

const cut = (v: unknown, n: number): string =>
  typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, n) : '';
const portionsOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5000 ? v : null;

/** The model's answer `{ courses: [{ course, dishes: [{ name, portions }] }] }` → flat draft lines (anything else dropped). */
export function parseEventMenuDraft(text: string): EventMenuDraft | null {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const lines: EventMenuDraftLine[] = [];
  const courses = (raw as { courses?: unknown }).courses;
  for (const c of Array.isArray(courses) ? courses : []) {
    if (!c || typeof c !== 'object') continue;
    const x = c as { course?: unknown; dishes?: unknown };
    const course = cut(x.course, 40) || null;
    for (const d of Array.isArray(x.dishes) ? x.dishes : []) {
      if (!d || typeof d !== 'object') continue;
      const y = d as { name?: unknown; portions?: unknown };
      const name = cut(y.name, 80);
      if (name) lines.push({ course, name, portions: portionsOf(y.portions) });
      if (lines.length >= EVENT_MENU_DRAFT_MAX) return { lines };
    }
  }
  return { lines };
}

/** The server's flat answer (what `/api/stock/event-menu-draft` sends) → a draft, with the same limits. */
export function eventMenuDraftFromLines(raw: unknown): EventMenuDraft | null {
  if (!Array.isArray(raw)) return null;
  const lines: EventMenuDraftLine[] = [];
  for (const l of raw) {
    if (!l || typeof l !== 'object') continue;
    const x = l as { course?: unknown; name?: unknown; portions?: unknown };
    const name = cut(x.name, 80);
    if (name)
      lines.push({ course: cut(x.course, 40) || null, name, portions: portionsOf(x.portions) });
    if (lines.length >= EVENT_MENU_DRAFT_MAX) break;
  }
  return { lines };
}

export type EventMenuDraftRow = EventMenuDraftLine & { menuItemId: string | null };

/** Every draft line with the shop's menu item its name most likely means (exact name, then the most specific that fits). */
export function eventMenuRows(
  draft: EventMenuDraft,
  menu: readonly { id: string; name: LocalizedText }[],
): EventMenuDraftRow[] {
  return draft.lines.map((l) => ({ ...l, menuItemId: matchItem(l.name, menu)?.id ?? null }));
}
