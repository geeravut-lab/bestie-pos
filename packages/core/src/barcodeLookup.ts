import type { LocalizedText } from './types';
import type { StockUnit } from './stock';

/**
 * What a barcode lookup tells the "Add a stock item" form (owner order 4 Dec 2026): a product's names, brand and the
 * net quantity of ONE pack as a stock unit (g / ml / pcs) and whole base units. The form only FILLS boxes for a person
 * to check; nothing is saved by the lookup. Sources, in order: the business's own stock items / packs, then Open Food
 * Facts (open data, ODbL — the page credits it).
 */
export type BarcodeProduct = {
  source: 'org' | 'off';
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
