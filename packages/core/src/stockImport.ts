import { parseCsv } from './menuImport';
import type { StockUnit } from './stock';

/**
 * Stock items from a spreadsheet (round 1c): a CSV saved from Excel / Google Sheets or exported from another POS (Wongnai POS
 * shows "price per gram"). Columns are found by their header in Thai or English; prices are per ONE unit as written; the unit
 * column decides the base unit (kg → g × 1000, litre → ml × 1000, anything countable → pieces). Nothing is guessed: a row
 * without a name, a unit we understand or a valid number is listed as a problem and not imported.
 */
const A = (...xs: string[]) => xs;
const ALIASES: Record<string, string[]> = {
  name: A('name', 'name_th', 'item', 'ingredient', 'ชื่อ', 'ชื่อสินค้า', 'วัตถุดิบ', 'ส่วนผสม'),
  name_en: A('name_en', 'english name', 'ชื่ออังกฤษ'),
  unit: A('unit', 'หน่วย'),
  price: A('price', 'cost', 'unit cost', 'price per unit', 'ราคา', 'ต้นทุน', 'ราคาต่อหน่วย'),
  stock: A('stock', 'quantity', 'on hand', 'current stock', 'สต็อกปัจจุบัน', 'คงเหลือ', 'จำนวน'),
  low: A('safety stock', 'low', 'reorder point', 'min', 'จุดสั่งซื้อ'),
  barcode: A('barcode', 'code', 'บาร์โค้ด', 'รหัส'),
};
// unit words → base unit and how many base units one of them is
const UNITS: [RegExp, StockUnit, number][] = [
  [/^(g|gr|gram|grams|กรัม|ก\.)$/i, 'g', 1],
  [/^(kg|kgs|kilo|kilogram|กิโล|กิโลกรัม|กก\.?)$/i, 'g', 1000],
  [/^(ml|millilitre|milliliter|มล\.?|มิลลิลิตร)$/i, 'ml', 1],
  [/^(l|lt|ltr|litre|liter|ลิตร|ล\.)$/i, 'ml', 1000],
  [
    new RegExp(
      '^(pc|pcs|piece|pieces|ea|each|unit|\\u0e0a\\u0e34\\u0e49\\u0e19|\\u0e2d\\u0e31\\u0e19|\\u0e1f\\u0e2d\\u0e07|\\u0e25\\u0e39\\u0e01|\\u0e02\\u0e27\\u0e14|\\u0e01\\u0e23\\u0e30\\u0e1b\\u0e4b\\u0e2d\\u0e07|\\u0e16\\u0e38\\u0e07|\\u0e41\\u0e1e\\u0e47\\u0e04|\\u0e2b\\u0e48\\u0e2d|\\u0e43\\u0e1a|\\u0e15\\u0e31\\u0e27|\\u0e41\\u0e1c\\u0e48\\u0e19)$',
      'i',
    ),
    'pcs',
    1,
  ],
];
export function readUnit(v: string): { unit: StockUnit; factor: number } | null {
  const x = v.trim();
  for (const [re, unit, factor] of UNITS) if (re.test(x)) return { unit, factor };
  return null;
}

export type StockImportRow = {
  th: string;
  en: string | null;
  unit: StockUnit;
  /** satang per 1,000 base units */
  costPer1000: number;
  /** base units on the shelf now (0 = none) */
  quantity: number;
  lowAt: number;
  barcode: string | null;
};
export type StockImportParse = {
  rows: StockImportRow[];
  problems: { line: number; reason: 'name' | 'unit' | 'number' }[];
  columns: string[];
  tooMany: boolean;
};

const num = (v: string): number | null => {
  const x = v.replace(new RegExp('[\\u0e3f,\\s]|\\u0e1a\\u0e32\\u0e17', 'g'), '');
  if (x === '') return 0;
  return /^\d+(\.\d{1,6})?$/.test(x) ? Number(x) : null;
};

export function parseStockCsv(text: string, max = 1000): StockImportParse {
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
  const rows: StockImportRow[] = [];
  const problems: StockImportParse['problems'] = [];
  const body = table.slice(1);
  body.slice(0, max).forEach((r, k) => {
    const line = k + 2;
    const get = (f: string) => (col[f] === undefined ? '' : (r[col[f]!] ?? '').trim());
    const th = get('name').slice(0, 80);
    if (!th) return problems.push({ line, reason: 'name' });
    const u = readUnit(get('unit'));
    if (!u) return problems.push({ line, reason: 'unit' });
    const price = num(get('price'));
    const stock = num(get('stock'));
    const low = num(get('low'));
    if (price === null || stock === null || low === null)
      return problems.push({ line, reason: 'number' });
    // price is per ONE written unit; per 1,000 base units = price × 100 satang × 1000 ÷ factor
    const costPer1000 = Math.round((price * 100 * 1000) / u.factor);
    const code = get('barcode');
    rows.push({
      th,
      en: get('name_en').slice(0, 80) || null,
      unit: u.unit,
      costPer1000: Math.min(costPer1000, 100_000_000),
      quantity: Math.round(stock * u.factor),
      lowAt: Math.round(low * u.factor),
      barcode: /^[0-9A-Za-z-]{4,40}$/.test(code) ? code : null,
    });
  });
  return { rows, problems, columns: Object.keys(col), tooMany: body.length > max };
}
