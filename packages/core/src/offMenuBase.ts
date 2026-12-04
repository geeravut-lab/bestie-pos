/**
 * An off-menu dish BASED ON a menu item (restaurant ops round 4, part 2): the cook keeps the base dish's recipe but swaps an
 * ingredient for another stock item (optionally with a new quantity), removes one or adds one. The database (migration 108)
 * stores the change on the order line in a closed shape (`offmenu_base`), costs the line from it and, when the bill is paid,
 * takes exactly these ingredients out of stock. This file is the same rule for the screen: validate, convert, apply.
 */

export type OffMenuSwap = { from: string; to: string; qty?: number };
export type OffMenuAdd = { itemId: string; qty: number };
export type OffMenuBase = {
  /** The menu item the dish is based on. */
  itemId: string;
  swaps: OffMenuSwap[];
  add: OffMenuAdd[];
  remove: string[];
};
/** One recipe line: usable base units (g / ml / pcs) per ONE unit sold; `yieldBps` null = the stock item's own yield. */
export type BaseRecipeLine = { itemId: string; qty: number; yieldBps: number | null };

export const OFF_MENU_MAX_SWAPS = 20;
export const OFF_MENU_MAX_ADDS = 20;
export const OFF_MENU_MAX_REMOVES = 30;
export const OFF_MENU_MAX_QTY = 100_000_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const okQty = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= OFF_MENU_MAX_QTY;

/** The same rule as the database's `offmenu_base_ok`: ids, whole quantities, one swap per ingredient, list limits. */
export function validOffMenuBase(b: OffMenuBase): boolean {
  if (!UUID.test(b.itemId)) return false;
  if (b.swaps.length > OFF_MENU_MAX_SWAPS || b.add.length > OFF_MENU_MAX_ADDS) return false;
  if (b.remove.length > OFF_MENU_MAX_REMOVES) return false;
  const froms = new Set<string>();
  for (const s of b.swaps) {
    if (!UUID.test(s.from) || !UUID.test(s.to) || s.from.toLowerCase() === s.to.toLowerCase())
      return false;
    if (s.qty !== undefined && !okQty(s.qty)) return false;
    if (froms.has(s.from.toLowerCase())) return false;
    froms.add(s.from.toLowerCase());
  }
  if (b.add.some((a) => !UUID.test(a.itemId) || !okQty(a.qty))) return false;
  return b.remove.every((r) => UUID.test(r));
}

/** What the till sends (only non-empty lists, the database's key names). */
export function offMenuBaseToRow(b: OffMenuBase): Record<string, unknown> {
  return {
    item_id: b.itemId,
    ...(b.swaps.length > 0
      ? {
          swaps: b.swaps.map((s) => ({
            from: s.from,
            to: s.to,
            ...(s.qty !== undefined ? { qty: s.qty } : {}),
          })),
        }
      : {}),
    ...(b.add.length > 0 ? { add: b.add.map((a) => ({ item_id: a.itemId, qty: a.qty })) } : {}),
    ...(b.remove.length > 0 ? { remove: [...b.remove] } : {}),
  };
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** A row's `offmenu_base` → the shape the screen uses; anything malformed is null (never breaks the till). */
export function parseOffMenuBase(raw: unknown): OffMenuBase | null {
  if (!isRec(raw) || typeof raw.item_id !== 'string') return null;
  const arr = (v: unknown) => (Array.isArray(v) ? v : []);
  const b: OffMenuBase = {
    itemId: raw.item_id,
    swaps: arr(raw.swaps).flatMap((s) => {
      if (!isRec(s) || !str(s.from) || !str(s.to)) return [];
      return [
        {
          from: s.from as string,
          to: s.to as string,
          ...(typeof s.qty === 'number' ? { qty: s.qty } : {}),
        },
      ];
    }),
    add: arr(raw.add).flatMap((a) =>
      isRec(a) && str(a.item_id) && typeof a.qty === 'number'
        ? [{ itemId: a.item_id as string, qty: a.qty }]
        : [],
    ),
    remove: arr(raw.remove).filter((r): r is string => typeof r === 'string'),
  };
  return validOffMenuBase(b) ? b : null;
}

/**
 * The base recipe with the change applied, line by line (the database's `offmenu_base_lines`): a removed ingredient is left
 * out (removing wins over swapping), a swapped one becomes the other item with the swap's quantity or the old one and that
 * item's own yield, additions come last.
 */
export function swappedRecipe(
  recipe: readonly BaseRecipeLine[],
  b: Pick<OffMenuBase, 'swaps' | 'add' | 'remove'>,
): BaseRecipeLine[] {
  const removed = new Set(b.remove.map((r) => r.toLowerCase()));
  const swap = new Map(b.swaps.map((s) => [s.from.toLowerCase(), s]));
  const out: BaseRecipeLine[] = [];
  for (const l of recipe) {
    if (removed.has(l.itemId.toLowerCase())) continue;
    const s = swap.get(l.itemId.toLowerCase());
    out.push(s ? { itemId: s.to, qty: s.qty ?? l.qty, yieldBps: null } : { ...l });
  }
  for (const a of b.add) out.push({ itemId: a.itemId, qty: a.qty, yieldBps: null });
  return out;
}

/**
 * Plate cost of ONE unit (satang, unrounded) from a cost per 1,000 base units per item and its yield — the same arithmetic as
 * `offmenu_base_cost` / `menu_item_cost`: usable ÷ (yield + reused trim) × cost. Null when an item has no cost or nothing is left.
 */
export function swappedCost(
  lines: readonly BaseRecipeLine[],
  item: (id: string) => { costPer1000: number; yieldBps: number; reuseBps?: number } | null,
): number | null {
  if (lines.length === 0) return null;
  let sum = 0;
  for (const l of lines) {
    const it = item(l.itemId);
    if (!it) return null;
    const usable = Math.min(10_000, (l.yieldBps ?? it.yieldBps) + (it.reuseBps ?? 0));
    sum += (((l.qty * 10_000) / usable) * it.costPer1000) / 1000;
  }
  return sum;
}

/** The base recipe as the screen lists it: one row per ingredient (a set's parts summed), first appearance first. */
export function recipeByItem(recipe: readonly BaseRecipeLine[]): { itemId: string; qty: number }[] {
  const out: { itemId: string; qty: number }[] = [];
  for (const l of recipe) {
    const row = out.find((r) => r.itemId === l.itemId);
    if (row) row.qty += l.qty;
    else out.push({ itemId: l.itemId, qty: l.qty });
  }
  return out;
}

/** What the person chose for one ingredient of the base dish: keep it, leave it out, or use another item; and the amount. */
export type IngredientChoice = { to: 'keep' | 'out' | string; qty: number };

/**
 * The person's choices on the screen → the change the database stores. Unchanged ingredients are not written; an ingredient
 * that appears once and is swapped carries its new amount on the swap; any other change of amount (the same item, or an item
 * that appears on several recipe lines) is written as "leave out + add", so the stored change always means exactly what the
 * screen showed.
 */
export function offMenuBaseFrom(
  itemId: string,
  recipe: readonly BaseRecipeLine[],
  choices: Readonly<Record<string, IngredientChoice>>,
  added: readonly OffMenuAdd[],
): OffMenuBase {
  const b: OffMenuBase = { itemId, swaps: [], add: [], remove: [] };
  for (const r of recipeByItem(recipe)) {
    const c = choices[r.itemId];
    if (!c) continue;
    const lines = recipe.filter((l) => l.itemId === r.itemId).length;
    if (c.to === 'out') b.remove.push(r.itemId);
    else if (c.to === 'keep' || c.to === r.itemId) {
      if (c.qty !== r.qty) {
        b.remove.push(r.itemId);
        b.add.push({ itemId: r.itemId, qty: c.qty });
      }
    } else if (c.qty === r.qty) b.swaps.push({ from: r.itemId, to: c.to });
    else if (lines === 1) b.swaps.push({ from: r.itemId, to: c.to, qty: c.qty });
    else {
      b.remove.push(r.itemId);
      b.add.push({ itemId: c.to, qty: c.qty });
    }
  }
  b.add.push(...added);
  return b;
}
