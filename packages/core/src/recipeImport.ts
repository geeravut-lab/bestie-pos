import { parseCsv } from './menuImport';
import { readUnit } from './stockImport';
import { toBase } from './recipeDraft';
import type { DraftUnit } from './recipeDraft';
import type { LocalizedText } from './types';
import type { StockUnit } from './stock';

/**
 * Recipes from a spreadsheet saved as CSV (migration 116): one row per ingredient of a dish — dish, ingredient, quantity,
 * unit, and optionally how many portions that quantity makes and the usable share (%). Columns are found by their header in
 * Thai or English. Nothing is guessed: a dish is matched to the shop's menu and an ingredient to its stock items by their
 * exact name (Thai or English, ignoring case and spaces); spoons and cups convert only into an item kept in ml; any row that
 * cannot be read or matched is listed, and its whole dish is left out (the file REPLACES a dish's recipe, so a dish with a
 * missing line must not replace a good recipe with a short one). A person sees the preview and confirms before anything is
 * saved (`import_recipes`).
 */
const A = (...xs: string[]) => xs;
const ALIASES: Record<string, string[]> = {
  dish: A('dish', 'menu', 'menu item', 'menu_item', 'เมนู', 'ชื่อเมนู', 'อาหาร', 'รายการอาหาร'),
  ingredient: A('ingredient', 'stock item', 'item', 'วัตถุดิบ', 'ส่วนผสม'),
  quantity: A('quantity', 'qty', 'amount', 'ปริมาณ', 'จำนวน'),
  unit: A('unit', 'หน่วย'),
  portions: A('portions', 'servings', 'makes', 'จำนวนที่', 'ได้กี่ที่', 'ได้กี่จาน', 'ที่'),
  yield: A('usable %', 'usable', 'yield %', 'yield', 'ใช้ได้ %', 'ใช้ได้', 'ส่วนที่ใช้ได้ %'),
};
const REQUIRED = ['dish', 'ingredient', 'quantity', 'unit'] as const;
// spoons and cups (the stock-item units g / kg / ml / l / pieces come from stockImport)
const SPOONS: [RegExp, DraftUnit][] = [
  [/^(tbsp|tbs|tablespoon|tablespoons|ช้อนโต๊ะ|ช\.ต\.?|ชต\.?)$/i, 'tbsp'],
  [/^(tsp|teaspoon|teaspoons|ช้อนชา|ช\.ช\.?|ชช\.?)$/i, 'tsp'],
  [/^(cup|cups|ถ้วย|ถ้วยตวง)$/i, 'cup'],
];

/** A unit word of a recipe row → a draft unit (g, kg, ml, l, pcs, tbsp, tsp, cup), or null when it is not understood. */
export function readRecipeUnit(v: string): DraftUnit | null {
  const x = v.trim();
  for (const [re, u] of SPOONS) if (re.test(x)) return u;
  const s = readUnit(x);
  if (!s) return null;
  if (s.unit === 'pcs') return s.factor === 1 ? 'pcs' : null;
  if (s.unit === 'g') return s.factor === 1000 ? 'kg' : 'g';
  return s.factor === 1000 ? 'l' : 'ml';
}

export const RECIPE_IMPORT_REASONS = [
  'dish', // no dish name
  'ingredient', // no ingredient name
  'number', // the quantity is not a number above 0
  'unit', // a unit word we do not understand
  'portions', // portions is not a whole number 1–500
  'yield', // usable share is not 1–100 %
  'no_dish', // no dish of the menu has that name
  'no_item', // no stock item has that name
  'ambiguous', // two dishes / two stock items have that name
  'convert', // the unit cannot be turned into the item's unit (a spoon of something kept in grams)
  'duplicate', // the same ingredient twice in one dish
  'too_many', // more than 60 ingredients in one dish
] as const;
export type RecipeImportReason = (typeof RECIPE_IMPORT_REASONS)[number];
export type RecipeImportProblem = { line: number; reason: RecipeImportReason };

export type RecipeCsvRow = {
  /** the line of the file (the header is line 1) */
  line: number;
  dish: string;
  ingredient: string;
  qty: number;
  unit: DraftUnit;
  portions: number;
  /** usable share in basis points (100–10000), null = the ingredient's own */
  yieldBps: number | null;
};
export type RecipeCsvParse = {
  rows: RecipeCsvRow[];
  problems: RecipeImportProblem[];
  /** the columns found (dish, ingredient, quantity, unit, portions, yield) */
  columns: string[];
  /** required columns the header does not have */
  missing: string[];
  tooMany: boolean;
};

export const RECIPE_IMPORT_MAX_ROWS = 5000;
export const RECIPE_IMPORT_MAX_DISHES = 500;
export const RECIPE_IMPORT_MAX_LINES = 60;

const decimal = (v: string): number | null => {
  const x = v.replace(/[,\s]/g, '');
  return /^\d+(\.\d{1,4})?$/.test(x) ? Number(x) : null;
};

export function parseRecipeCsv(text: string, max = RECIPE_IMPORT_MAX_ROWS): RecipeCsvParse {
  const table = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ''));
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
  const col: Record<string, number> = {};
  for (const [field, names] of Object.entries(ALIASES))
    for (const nm of names) {
      const i = header.indexOf(nm);
      if (i >= 0 && !Object.values(col).includes(i)) {
        col[field] = i;
        break;
      }
    }
  const missing = REQUIRED.filter((f) => col[f] === undefined);
  const rows: RecipeCsvRow[] = [];
  const problems: RecipeImportProblem[] = [];
  const body = table.slice(1);
  if (missing.length === 0)
    body.slice(0, max).forEach((r, k) => {
      const line = k + 2;
      const get = (f: string) => (col[f] === undefined ? '' : (r[col[f]!] ?? '').trim());
      const dish = get('dish').slice(0, 80);
      if (!dish) return problems.push({ line, reason: 'dish' });
      const ingredient = get('ingredient').slice(0, 80);
      if (!ingredient) return problems.push({ line, reason: 'ingredient' });
      const qty = decimal(get('quantity'));
      if (qty === null || qty <= 0 || qty >= 1e6) return problems.push({ line, reason: 'number' });
      const unit = readRecipeUnit(get('unit'));
      if (!unit) return problems.push({ line, reason: 'unit' });
      const p = get('portions');
      const portions = p === '' ? 1 : /^\d{1,3}$/.test(p) ? Number(p) : 0;
      if (portions < 1 || portions > 500) return problems.push({ line, reason: 'portions' });
      const y = get('yield').replace(/%$/, '').trim();
      const yv = y === '' ? null : decimal(y);
      if (y !== '' && (yv === null || yv < 1 || yv > 100))
        return problems.push({ line, reason: 'yield' });
      rows.push({
        line,
        dish,
        ingredient,
        qty,
        unit,
        portions,
        yieldBps: yv === null ? null : Math.round(yv * 100),
      });
    });
  return { rows, problems, columns: Object.keys(col), missing, tooMany: body.length > max };
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '');
type Named = { id: string; name: LocalizedText };

/** The one thing whose Thai or English name is exactly this name (ignoring case and spaces); 'ambiguous' when two are. */
export function exactMatch<T extends Named>(
  name: string,
  list: readonly T[],
): T | 'ambiguous' | null {
  const n = norm(name);
  if (!n) return null;
  const hits = list.filter((x) => [x.name.th, x.name.en ?? ''].some((s) => s && norm(s) === n));
  return hits.length > 1 ? 'ambiguous' : (hits[0] ?? null);
}

export type RecipeImportLine = {
  line: number;
  itemId: string;
  ingredient: string;
  /** usable base units (g / ml / pcs) per ONE portion */
  quantity: number;
  unit: StockUnit;
  yieldBps: number | null;
};
export type RecipeImportDish = {
  menuItemId: string;
  dish: string;
  lines: RecipeImportLine[];
  /** the dish has a recipe now, and the import replaces it */
  replaces: boolean;
};
export type RecipeImportPlan = {
  dishes: RecipeImportDish[];
  /** every problem, from reading the file and from matching it, by line */
  problems: RecipeImportProblem[];
  /** dishes left out because one of their rows has a problem */
  skipped: string[];
  /** more dishes than one import takes */
  tooManyDishes: boolean;
};

/** Match the rows to the shop's menu and stock items and group them by dish; a dish with any problem row is left out. */
export function planRecipeImport(
  parsed: Pick<RecipeCsvParse, 'rows' | 'problems'>,
  menu: readonly Named[],
  items: readonly (Named & { unit: StockUnit })[],
  withRecipe: ReadonlySet<string> = new Set(),
): RecipeImportPlan {
  const problems = [...parsed.problems];
  const byDish = new Map<string, { menuItemId: string; dish: string; lines: RecipeImportLine[] }>();
  const bad = new Set<string>();
  for (const r of parsed.rows) {
    const dm = exactMatch(r.dish, menu);
    if (dm === null || dm === 'ambiguous') {
      problems.push({ line: r.line, reason: dm === null ? 'no_dish' : 'ambiguous' });
      continue;
    }
    const entry = byDish.get(dm.id) ?? { menuItemId: dm.id, dish: r.dish, lines: [] };
    byDish.set(dm.id, entry);
    const im = exactMatch(r.ingredient, items);
    if (im === null || im === 'ambiguous') {
      problems.push({ line: r.line, reason: im === null ? 'no_item' : 'ambiguous' });
      bad.add(dm.id);
      continue;
    }
    const quantity = toBase(r.qty / r.portions, r.unit, im.unit);
    if (quantity === null || quantity > 100_000_000) {
      problems.push({ line: r.line, reason: 'convert' });
      bad.add(dm.id);
      continue;
    }
    if (entry.lines.some((l) => l.itemId === im.id)) {
      problems.push({ line: r.line, reason: 'duplicate' });
      bad.add(dm.id);
      continue;
    }
    entry.lines.push({
      line: r.line,
      itemId: im.id,
      ingredient: r.ingredient,
      quantity,
      unit: im.unit,
      yieldBps: r.yieldBps,
    });
    if (entry.lines.length > RECIPE_IMPORT_MAX_LINES) {
      problems.push({ line: r.line, reason: 'too_many' });
      bad.add(dm.id);
    }
  }
  const dishes: RecipeImportDish[] = [];
  const skipped: string[] = [];
  for (const d of byDish.values()) {
    if (bad.has(d.menuItemId)) skipped.push(d.dish);
    else dishes.push({ ...d, replaces: withRecipe.has(d.menuItemId) });
  }
  problems.sort((a, b) => a.line - b.line);
  return {
    dishes: dishes.slice(0, RECIPE_IMPORT_MAX_DISHES),
    problems,
    skipped,
    tooManyDishes: dishes.length > RECIPE_IMPORT_MAX_DISHES,
  };
}

/** What `import_recipes` takes. */
export function recipeImportPayload(storeId: string, dishes: readonly RecipeImportDish[]) {
  return {
    store_id: storeId,
    dishes: dishes.map((d) => ({
      menu_item_id: d.menuItemId,
      lines: d.lines.map((l) => ({
        item_id: l.itemId,
        quantity: l.quantity,
        ...(l.yieldBps === null ? {} : { yield_bps: l.yieldBps }),
      })),
    })),
  };
}
