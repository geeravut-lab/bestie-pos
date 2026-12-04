/**
 * Fast goods in (restaurant ops round 2c): what a receiver scans or types becomes an item, a pack and sometimes a quantity,
 * a lot and an expiry date. Pure functions; the database books the goods in (receive_batch → receive_stock).
 *  - a supplier's SCALE label: EAN-13 starting with 2, item number + weight (or price) inside, layout stored per supplier;
 *  - a GS1-128 label: (01) GTIN, (10) lot, (17) expiry / (15) best before, (310n) net weight in kg;
 *  - a pack barcode, an item barcode, or the item's short code.
 */
import { parsePriceInput } from './menuAdmin.js';
import { DRAFT_UNITS, matchItem, toBase } from './recipeDraft.js';
import type { DraftUnit } from './recipeDraft.js';
import type { StockItem, StockPack } from './stock.js';

export type ScaleLayout = {
  prefix: string;
  item_digits: number;
  value: 'weight' | 'price';
  value_digits: number;
  decimals: number;
};

/** A supplier's stored layout, checked the same way as the database (scale_layout_ok); null when it is not a usable layout. */
export function scaleLayoutFrom(raw: unknown): ScaleLayout | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const n = (v: unknown) =>
    typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  const prefix = typeof r.prefix === 'string' ? r.prefix : '';
  const item = n(r.item_digits);
  const value = n(r.value_digits);
  const dec = n(r.decimals);
  if (
    !/^2\d?$/.test(prefix) ||
    !(item >= 4 && item <= 6) ||
    !(value >= 4 && value <= 6) ||
    !(dec >= 0 && dec <= 3)
  )
    return null;
  if (r.value !== 'weight' && r.value !== 'price') return null;
  if (prefix.length + item + value !== 12) return null;
  return { prefix, item_digits: item, value: r.value, value_digits: value, decimals: dec };
}

/** EAN-13 check digit of the first 12 digits. */
export function ean13Check(first12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

/** A scale label → the item number and the weight in grams or the price in satang, or null when it is not this layout. */
export function parseScaleBarcode(
  code: string,
  layout: ScaleLayout,
): { plu: string; grams?: number; priceSatang?: number } | null {
  if (!/^\d{13}$/.test(code) || !code.startsWith(layout.prefix)) return null;
  if (layout.prefix.length + layout.item_digits + layout.value_digits !== 12) return null;
  if (ean13Check(code.slice(0, 12)) !== Number(code[12])) return null;
  const a = layout.prefix.length;
  const plu = String(Number(code.slice(a, a + layout.item_digits)));
  const raw = Number(
    code.slice(a + layout.item_digits, a + layout.item_digits + layout.value_digits),
  );
  if (layout.value === 'weight') {
    // kg with `decimals` places → grams
    const grams = layout.decimals <= 3 ? raw * 10 ** (3 - layout.decimals) : null;
    return grams === null || grams <= 0 ? null : { plu, grams };
  }
  const satang = layout.decimals <= 2 ? raw * 10 ** (2 - layout.decimals) : null;
  return satang === null || satang <= 0 ? null : { plu, priceSatang: satang };
}

const GS = '\u001d';
const FIXED: Record<string, number> = { '01': 14, '02': 14, '11': 6, '13': 6, '15': 6, '17': 6 };

/** YYMMDD → YYYY-MM-DD (day 00 = the month's last day, as GS1 allows). */
function gs1Date(v: string): string | null {
  if (!/^\d{6}$/.test(v)) return null;
  const y = 2000 + Number(v.slice(0, 2));
  const m = Number(v.slice(2, 4));
  let d = Number(v.slice(4, 6));
  if (m < 1 || m > 12) return null;
  if (d === 0) d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * A GS1 element string, written with brackets "(01)…(10)…" or raw with the group separator between variable fields.
 * Only the fields goods in needs are kept; null when it does not look like GS1.
 */
export function parseGs1(
  input: string,
): { gtin?: string; lot?: string; expiresOn?: string; netGrams?: number } | null {
  const out: { gtin?: string; lot?: string; expiresOn?: string; netGrams?: number } = {};
  const put = (ai: string, v: string) => {
    if (ai === '01' && /^\d{14}$/.test(v)) out.gtin = v;
    else if (ai === '10' && v.length >= 1 && v.length <= 20) out.lot = v;
    else if ((ai === '17' || (ai === '15' && !out.expiresOn)) && gs1Date(v))
      out.expiresOn = gs1Date(v)!;
    else if (/^310[0-5]$/.test(ai) && /^\d{6}$/.test(v))
      out.netGrams = Math.round((Number(v) / 10 ** Number(ai[3])) * 1000);
  };
  const s = input.trim().replace(/^\]C1/, '');
  if (s.startsWith('(')) {
    const re = /\((\d{2,4})\)([^(]+)/g;
    let m: RegExpExecArray | null;
    let any = false;
    while ((m = re.exec(s))) {
      any = true;
      put(m[1]!, m[2]!.trim());
    }
    return any && Object.keys(out).length > 0 ? out : null;
  }
  if (!/^(01|02)\d{14}/.test(s)) return null;
  let i = 0;
  while (i < s.length) {
    if (s[i] === GS) {
      i++;
      continue;
    }
    const two = s.slice(i, i + 2);
    const four = s.slice(i, i + 4);
    if (FIXED[two] !== undefined) {
      put(two, s.slice(i + 2, i + 2 + FIXED[two]!));
      i += 2 + FIXED[two]!;
    } else if (/^31\d\d$/.test(four)) {
      put(four, s.slice(i + 4, i + 10));
      i += 10;
    } else if (two === '10' || two === '21') {
      const end = s.indexOf(GS, i + 2);
      put(two, s.slice(i + 2, end === -1 ? undefined : end));
      i = end === -1 ? s.length : end + 1;
    } else break;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export type ReceiveHit = {
  itemId: string;
  packId?: string;
  /** base units read from the label (a scale or GS1 weight) */
  quantity?: number;
  /** what the label says the goods cost (a price scale) */
  paid?: number;
  lot?: string;
  expiresOn?: string;
  via: 'gs1' | 'scale' | 'pack' | 'barcode' | 'short';
};

const same = (a: string | null | undefined, b: string) =>
  !!a && a.toLowerCase() === b.toLowerCase();

/** What a scanned or typed code means at goods in; null when nothing of the shop matches. */
export function resolveReceiveScan(
  input: string,
  ctx: {
    items: readonly StockItem[];
    packs: readonly StockPack[];
    layouts: readonly ScaleLayout[];
  },
): ReceiveHit | null {
  const code = input.trim();
  if (!code) return null;
  const live = ctx.items.filter((i) => i.active);
  const gs1 = parseGs1(code);
  if (gs1?.gtin) {
    const short = gs1.gtin.replace(/^0/, '');
    const pack = ctx.packs.find(
      (p) => p.active && (same(p.barcode, gs1.gtin!) || same(p.barcode, short)),
    );
    const item = pack
      ? live.find((i) => i.id === pack.itemId)
      : live.find((i) => same(i.barcode, gs1.gtin!) || same(i.barcode, short));
    if (item)
      return {
        itemId: item.id,
        ...(pack ? { packId: pack.id } : {}),
        ...(gs1.netGrams && item.unit === 'g' ? { quantity: gs1.netGrams } : {}),
        ...(gs1.lot ? { lot: gs1.lot } : {}),
        ...(gs1.expiresOn ? { expiresOn: gs1.expiresOn } : {}),
        via: 'gs1',
      };
  }
  for (const layout of ctx.layouts) {
    const sc = parseScaleBarcode(code, layout);
    if (!sc) continue;
    const item = live.find(
      (i) =>
        i.scalePlu !== null && i.scalePlu !== undefined && String(Number(i.scalePlu)) === sc.plu,
    );
    if (item)
      return {
        itemId: item.id,
        ...(sc.grams && item.unit === 'g' ? { quantity: sc.grams } : {}),
        ...(sc.priceSatang ? { paid: sc.priceSatang } : {}),
        via: 'scale',
      };
  }
  const pack = ctx.packs.find((p) => p.active && same(p.barcode, code));
  if (pack && live.some((i) => i.id === pack.itemId))
    return { itemId: pack.itemId, packId: pack.id, via: 'pack' };
  const byCode = live.find((i) => same(i.barcode, code));
  if (byCode) return { itemId: byCode.id, via: 'barcode' };
  const byShort = live.find((i) => same(i.shortCode, code));
  if (byShort) return { itemId: byShort.id, via: 'short' };
  return null;
}

// ── a delivery note read by AI: a DRAFT a person ticks line by line ──────────────
export type NoteLine = { name: string; qty: number; unit: DraftUnit; total: number | null };
export type DeliveryNote = { supplier: string | null; date: string | null; lines: NoteLine[] };

/** The model's answer → a clean draft (outside the shape is dropped, at most 60 lines); totals become satang. */
export function parseDeliveryNote(text: string): DeliveryNote | null {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { supplier?: unknown; date?: unknown; lines?: unknown };
  const lines: NoteLine[] = [];
  for (const l of Array.isArray(r.lines) ? r.lines : []) {
    if (!l || typeof l !== 'object') continue;
    const x = l as { name?: unknown; qty?: unknown; unit?: unknown; total?: unknown };
    const name = typeof x.name === 'string' ? x.name.trim().slice(0, 80) : '';
    const qty =
      typeof x.qty === 'number' && Number.isFinite(x.qty) && x.qty > 0 && x.qty < 1e6 ? x.qty : 0;
    const unit = (DRAFT_UNITS as readonly unknown[]).includes(x.unit)
      ? (x.unit as DraftUnit)
      : null;
    const total =
      typeof x.total === 'number' && Number.isFinite(x.total) && x.total >= 0
        ? parsePriceInput(String(Math.round(x.total * 100) / 100))
        : null;
    if (name && qty && unit) lines.push({ name, qty, unit, total });
    if (lines.length >= 60) break;
  }
  return {
    supplier:
      typeof r.supplier === 'string' && r.supplier.trim() ? r.supplier.trim().slice(0, 80) : null,
    date: typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null,
    lines,
  };
}

export type NoteRow = NoteLine & { itemId: string | null; quantity: number | null };

/** Every note line with the shop item it most likely means and its quantity in that item's base unit (null = a person decides). */
export function noteRows(
  note: DeliveryNote,
  items: readonly Pick<StockItem, 'id' | 'name' | 'unit'>[],
): NoteRow[] {
  return note.lines.map((l) => {
    const it = matchItem(l.name, items);
    return { ...l, itemId: it?.id ?? null, quantity: it ? toBase(l.qty, l.unit, it.unit) : null };
  });
}
