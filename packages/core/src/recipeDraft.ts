import type { StockItem } from './stock';

/**
 * A recipe drafted by AI from what a cook typed (round 1c). The model only reads the text and returns names, amounts and
 * units; code converts the units, divides by the portions and matches each name to the shop's own stock items. A person
 * ticks every line before anything is saved — an unmatched name or a unit that cannot be converted is never guessed.
 */
export const DRAFT_UNITS = ['g', 'kg', 'ml', 'l', 'pcs', 'tbsp', 'tsp', 'cup'] as const;
export type DraftUnit = (typeof DRAFT_UNITS)[number];
export type DraftLine = { name: string; qty: number; unit: DraftUnit };
export type RecipeDraft = { portions: number | null; lines: DraftLine[] };

/** The model's answer → a clean draft (anything outside the shape is dropped, at most 40 lines). */
export function parseRecipeDraft(text: string): RecipeDraft | null {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { portions?: unknown; lines?: unknown };
  const portions =
    typeof r.portions === 'number' &&
    Number.isInteger(r.portions) &&
    r.portions >= 1 &&
    r.portions <= 500
      ? r.portions
      : null;
  const lines: DraftLine[] = [];
  for (const l of Array.isArray(r.lines) ? r.lines : []) {
    if (!l || typeof l !== 'object') continue;
    const x = l as { name?: unknown; qty?: unknown; unit?: unknown };
    const name = typeof x.name === 'string' ? x.name.trim().slice(0, 80) : '';
    const qty =
      typeof x.qty === 'number' && Number.isFinite(x.qty) && x.qty > 0 && x.qty < 1e6 ? x.qty : 0;
    const unit = (DRAFT_UNITS as readonly unknown[]).includes(x.unit)
      ? (x.unit as DraftUnit)
      : null;
    if (name && qty && unit) lines.push({ name, qty, unit });
    if (lines.length >= 40) break;
  }
  return { portions, lines };
}

const SPOON: Partial<Record<DraftUnit, number>> = { tbsp: 15, tsp: 5, cup: 240 };

/** An amount in a draft unit → whole base units of an item (g / ml / pcs), or null when it cannot be converted honestly. */
export function toBase(qty: number, unit: DraftUnit, base: StockItem['unit']): number | null {
  const v =
    base === 'g'
      ? unit === 'g'
        ? qty
        : unit === 'kg'
          ? qty * 1000
          : null
      : base === 'ml'
        ? unit === 'ml'
          ? qty
          : unit === 'l'
            ? qty * 1000
            : SPOON[unit] !== undefined
              ? SPOON[unit] * qty
              : null
        : unit === 'pcs'
          ? qty
          : null;
  return v === null ? null : Math.max(1, Math.round(v));
}

const norm = (s: string) => s.toLowerCase().replace(/[\s().,\-_/]+/g, '');

/** The shop's item a written name most likely means: exact Thai / English name first, then one name containing the other. */
export function matchItem<T extends Pick<StockItem, 'id' | 'name'>>(
  name: string,
  items: readonly T[],
): T | null {
  const n = norm(name);
  if (!n) return null;
  const names = (i: T) => [i.name.th, i.name.en ?? ''].map(norm).filter(Boolean);
  const exact = items.find((i) => names(i).includes(n));
  if (exact) return exact;
  // the longest name that fits is the most specific (fermented fish sauce before fish sauce)
  const fit = (i: T) =>
    Math.max(
      0,
      ...names(i)
        .filter((x) => x.includes(n) || n.includes(x))
        .map((x) => x.length),
    );
  let best: T | null = null;
  for (const i of items) if (fit(i) > 0 && (!best || fit(i) > fit(best))) best = i;
  return best;
}

export type DraftRow = {
  name: string;
  qty: number;
  unit: DraftUnit;
  itemId: string | null;
  /** usable base units per ONE portion, or null when it needs a person */
  perPortion: number | null;
};

/** Every draft line with its matched item and its amount per portion in that item's base unit. */
export function draftRows(
  draft: RecipeDraft,
  items: readonly Pick<StockItem, 'id' | 'name' | 'unit'>[],
): DraftRow[] {
  const per = draft.portions ?? 1;
  return draft.lines.map((l) => {
    const it = matchItem(l.name, items);
    const base = it ? toBase(l.qty / per, l.unit, it.unit) : null;
    return { name: l.name, qty: l.qty, unit: l.unit, itemId: it?.id ?? null, perPortion: base };
  });
}
