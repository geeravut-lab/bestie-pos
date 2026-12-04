import type { LocalizedText } from './types';
import type { StockUnit } from './stock';

/**
 * What a barcode lookup tells the "Add a stock item" form (owner order 4 Dec 2026): a product's names, brand and the
 * net quantity of ONE pack as a stock unit (g / ml / pcs) and whole base units. The form only FILLS boxes for a person
 * to check; nothing is saved by the lookup. Sources, in order: the business's own stock items / packs, then Open Food
 * Facts (open data, ODbL — the page credits it), then GS1 Thailand's Smart Catalog for Thai codes (885…) when the platform administrator
 * has switched it on with GS1 Thailand's permission.
 */
export type BarcodeProduct = {
  source: 'org' | 'off' | 'gs1th';
  /** Outside databases whose data is in this answer (the page credits each); absent = only `source`. */
  credits?: Array<'off' | 'gs1th'>;
  name: LocalizedText | null;
  brand: string | null;
  unit: StockUnit | null;
  /** Base units (g / ml / pieces) in ONE pack, when the label states it. */
  packQty: number | null;
};

const MASS: Record<string, number> = { mg: 0.001, g: 1, gr: 1, gram: 1, grams: 1, kg: 1000 };
const VOLUME: Record<string, number> = {
  ml: 1,
  cl: 10,
  dl: 100,
  l: 1000,
  lt: 1000,
  litre: 1000,
  liter: 1000,
};
const PIECES = new Set([
  'pcs',
  'pc',
  'piece',
  'pieces',
  'pack',
  'packs',
  'unit',
  'units',
  'x',
  'count',
  'ct',
]);

/**
 * "500 g", "1,5 L", "6 x 330 ml", "35cl", "12 pcs" → a stock unit and whole base units. Ounces and anything unknown give
 * null: a wrong pack size is worse than none (a person types it).
 */
export function parseNetQuantity(
  text: string | null | undefined,
): { unit: StockUnit; qty: number } | null {
  if (!text) return null;
  const s = text.toLowerCase().replace(/,/g, '.').replace(/\s+/g, ' ').trim();
  // "6 x 330 ml" / "6x330ml": a multipack counts as its total
  const multi = /^(\d{1,3})\s*[x×*]\s*(\d+(?:\.\d+)?)\s*([a-z]+)\b/.exec(s);
  const one = /^(\d+(?:\.\d+)?)\s*([a-z]+)\b/.exec(s);
  const [n, amount, unitWord] = multi
    ? [Number(multi[1]), Number(multi[2]), multi[3]!]
    : one
      ? [1, Number(one[1]), one[2]!]
      : [0, 0, ''];
  if (!n || !Number.isFinite(amount) || amount <= 0) return null;
  const base = (factor: number) => Math.round(n * amount * factor);
  if (unitWord in MASS) {
    const q = base(MASS[unitWord]!);
    return q >= 1 ? { unit: 'g', qty: q } : null;
  }
  if (unitWord in VOLUME) {
    const q = base(VOLUME[unitWord]!);
    return q >= 1 ? { unit: 'ml', qty: q } : null;
  }
  if (PIECES.has(unitWord) && Number.isInteger(n * amount)) return { unit: 'pcs', qty: n * amount };
  return null;
}

const str = (v: unknown, max = 120): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};

/** Open Food Facts `/api/v2/product/<code>.json` → what the form can use; null when the product is unknown. */
export function parseOffProduct(raw: unknown): BarcodeProduct | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { status?: unknown; product?: Record<string, unknown> };
  if (r.status !== 1 || !r.product || typeof r.product !== 'object') return null;
  const p = r.product;
  const th = str(p.product_name_th) ?? str(p.generic_name_th);
  const en = str(p.product_name_en) ?? str(p.generic_name_en);
  const any = str(p.product_name) ?? str(p.generic_name);
  const brand = str(typeof p.brands === 'string' ? p.brands.split(',')[0] : null, 60);
  const fromNumbers =
    typeof p.product_quantity === 'number' || typeof p.product_quantity === 'string'
      ? parseNetQuantity(
          `${p.product_quantity} ${typeof p.product_quantity_unit === 'string' ? p.product_quantity_unit : 'g'}`,
        )
      : null;
  const q = parseNetQuantity(str(p.quantity, 40)) ?? fromNumbers;
  const thName = th ?? any ?? en;
  const enName = en ?? (any && !/[\u0E00-\u0E7F]/.test(any) ? any : null);
  if (!thName && !enName && !brand) return null;
  return {
    source: 'off',
    name: thName ? { th: thName, ...(enName ? { en: enName } : {}) } : null,
    brand,
    unit: q?.unit ?? null,
    packQty: q?.qty ?? null,
  };
}

/** A barcode worth asking Open Food Facts about: a GTIN (EAN-8 / UPC-A / EAN-13 / GTIN-14), digits only. */
export const isGtin = (code: string): boolean => /^\d{8}$|^\d{12,14}$/.test(code);

/** A Thai EAN-13 (GS1 Thailand prefix 885): the only codes worth asking GS1 Thailand about. */
export const isThaiGtin = (code: string): boolean => /^885\d{10}$/.test(code);

// GS1 Thailand writes the unit in Thai or English, often with the number inside ("400ML"); only mass and volume are kept (a "bottle" is not a base unit).
// Thai unit words are written as escapes (no Thai literals outside the dictionary): kram, ko., kilokram, kok., mol., millilit, lit, sisi.
const TH_UNITS: Array<[RegExp, string]> = [
  [/^(\u0E01\u0E34\u0E42\u0E25\u0E01\u0E23\u0E31\u0E21|\u0E01\u0E01\.?)$/, 'kg'],
  [/^(\u0E01\u0E23\u0E31\u0E21|\u0E01\.)$/, 'g'],
  [
    /^(\u0E21\u0E34\u0E25\u0E25\u0E34\u0E25\u0E34\u0E15\u0E23|\u0E21\u0E25\.?|\u0E0B\u0E35\u0E0B\u0E35|cc)$/,
    'ml',
  ],
  [/^\u0E25\u0E34\u0E15\u0E23$/, 'l'],
  [/^(gm|g\.|kg\.|ml\.)$/, ''],
];
function gs1Unit(u: string): string | null {
  const w = u.trim().toLowerCase();
  if (!w) return null;
  for (const [re, to] of TH_UNITS)
    if (re.test(w)) return to || w.replace(/\.$/, '').replace(/^gm$/, 'g');
  return /^(mg|g|gr|gram|grams|kg|ml|cl|dl|l|lt|litre|liter)$/.test(w) ? w : null;
}

/** GS1 Thailand's net content → a stock unit and base units; null when it is missing, zero or not mass / volume. */
export function parseGs1Size(
  weight: unknown,
  unit: unknown,
): { unit: StockUnit; qty: number } | null {
  const u = typeof unit === 'string' ? unit.replace(/\s+/g, ' ').trim() : '';
  const w = typeof weight === 'number' && Number.isFinite(weight) ? weight : 0;
  if (w > 0) {
    const word = gs1Unit(u);
    const q = word ? parseNetQuantity(`${w} ${word}`) : null;
    if (q && q.unit !== 'pcs') return q;
  }
  // "400ML" / "400 ml" / "400" + a Thai unit, with the number inside the unit
  const inner = /^(\d+(?:[.,]\d+)?)\s*(.+)$/.exec(u);
  if (inner) {
    const word = gs1Unit(inner[2]!);
    const q = word ? parseNetQuantity(`${inner[1]} ${word}`) : null;
    if (q && q.unit !== 'pcs') return q;
  }
  return null;
}

/** GS1 Thailand `/catalog/Product/Search?keyword=<code>` → the row of exactly this code, as a draft; null when absent. */
export function parseGs1thSearch(raw: unknown, code: string): BarcodeProduct | null {
  if (!Array.isArray(raw)) return null;
  const row = raw.find(
    (x): x is Record<string, unknown> =>
      !!x && typeof x === 'object' && (x as Record<string, unknown>).gtin_no === code,
  );
  if (!row) return null;
  const name = str(row.product_name_th);
  const brand = str(row.brand_name_th, 60);
  if (!name && !brand) return null;
  const q = parseGs1Size(row.net_weight, row.net_weight_unit);
  const thai = name ? /[\u0E00-\u0E7F]/.test(name) : false;
  return {
    source: 'gs1th',
    name: name ? { th: name, ...(thai ? {} : { en: name }) } : null,
    brand,
    unit: q?.unit ?? null,
    packQty: q?.qty ?? null,
  };
}

/**
 * Open Food Facts first (it has English names and sizes more often), filled in from GS1 Thailand where it is missing: a Thai name, the size, the brand.
 * `credits` names every outside database whose data is in the answer.
 */
export function mergeLookups(
  off: BarcodeProduct | null,
  gs1: BarcodeProduct | null,
): BarcodeProduct | null {
  if (!off) return gs1 ? { ...gs1, credits: ['gs1th'] } : null;
  if (!gs1) return { ...off, credits: ['off'] };
  const offThai = !!off.name && /[\u0E00-\u0E7F]/.test(off.name.th);
  const name: LocalizedText | null =
    offThai || !gs1.name
      ? off.name
      : {
          th: gs1.name.th,
          ...(off.name?.en ? { en: off.name.en } : gs1.name.en ? { en: gs1.name.en } : {}),
        };
  const size = off.unit && off.packQty ? off : gs1.unit && gs1.packQty ? gs1 : off;
  const used: Array<'off' | 'gs1th'> = ['off'];
  if (name !== off.name || size === gs1 || (!off.brand && gs1.brand)) used.push('gs1th');
  return {
    source: 'off',
    name,
    brand: off.brand ?? gs1.brand,
    unit: size.unit,
    packQty: size.packQty,
    credits: used,
  };
}
