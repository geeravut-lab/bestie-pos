/**
 * Fast goods in (restaurant ops round 2c, hardened in migration 109's round): what a receiver scans or types becomes an item, a
 * pack and sometimes a quantity, a price, a lot and an expiry date. Pure functions; the database books the goods in
 * (receive_batch → receive_stock).
 *
 * What real scanners send, and what is understood here (`readLabel`; the label tester on the receiving screen shows the reading):
 *  - an AIM symbology identifier in front (`]C1` GS1-128, `]d2` GS1 DataMatrix, `]Q3` GS1 QR, `]e0` GS1 DataBar, `]E0` EAN-13 /
 *    UPC-A, `]E4` EAN-8 …) when the scanner is set to transmit it (ISO/IEC 15424);
 *  - the FNC1 separator between variable-length fields as the GS control character (0x1D), or written out by a keyboard wedge as
 *    `<GS>`, `[GS]`, `{GS}` or the visible symbol U+241D; a trailing Enter / Tab;
 *  - GS1 element strings in the human-readable bracket form `(01)…(17)…` or raw, with or without the separators (a missing
 *    separator after a variable field is recovered only when what follows reads cleanly as dates / weights — a heuristic);
 *  - GS1 Digital Link URLs (`https://id.gs1.org/01/…/10/…?17=…`, any host; `gtin` / `lot` / `ser` / `cpv` path aliases);
 *  - net weight AI 3100–3105 (kg) and 3200–3205 (lb), price AI 392n (baht) and 393n (ISO 764 = baht only), dates AI 11/13/15/16/17
 *    with day 00 = the month's last day;
 *  - EAN-13 / UPC-A / EAN-8 / GTIN-14 with their check digits; EAN-13 prefixes 20–29 are in-store (scale) numbers whose layout is
 *    the supplier's (stored as data, optionally with the GS1 price / weight verifier digit).
 * Sources: GS1 General Specifications (AI table, §7.9 check digits incl. the 4- and 5-digit price verifier), GS1 Digital Link
 * standard 1.x, ISO/IEC 15424 (symbology identifiers).
 */
import { parsePriceInput } from './menuAdmin.js';
import { DRAFT_UNITS, matchItem, toBase } from './recipeDraft.js';
import type { DraftUnit } from './recipeDraft.js';
import { packReceipt } from './stock.js';
import type { StockItem, StockPack } from './stock.js';

export type ScaleLayout = {
  prefix: string;
  item_digits: number;
  value: 'weight' | 'price';
  value_digits: number;
  decimals: number;
  /** a GS1 price / weight verifier digit sits between the item number and the value (4- or 5-digit values only) */
  value_check?: boolean;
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
  if (r.value_check !== undefined && typeof r.value_check !== 'boolean') return null;
  const check = r.value_check === true;
  if (check && value !== 4 && value !== 5) return null;
  if (prefix.length + item + value + (check ? 1 : 0) !== 12) return null;
  return {
    prefix,
    item_digits: item,
    value: r.value,
    value_digits: value,
    decimals: dec,
    ...(r.value_check !== undefined ? { value_check: check } : {}),
  };
}

/** GS1 mod-10 check digit of the digits before it (EAN-8, UPC-A, EAN-13, GTIN-14, SSCC: weights 3, 1 from the right). */
export function gs1CheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++)
    sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}
/** EAN-13 check digit of the first 12 digits. */
export const ean13Check = (first12: string): number => gs1CheckDigit(first12.slice(0, 12));
const checkOk = (code: string) =>
  /^\d{8,18}$/.test(code) && gs1CheckDigit(code.slice(0, -1)) === Number(code[code.length - 1]);

// the GS1 weighting factors of the price / weight verifier (General Specifications §7.9): product digit per input digit
const W2M = [0, 2, 4, 6, 8, 9, 1, 3, 5, 7]; // 2-
const W3 = [0, 3, 6, 9, 2, 5, 8, 1, 4, 7]; // 3
const W5P = [0, 5, 1, 6, 2, 7, 3, 8, 4, 9]; // 5+
const W5M = [0, 5, 9, 4, 8, 3, 7, 2, 6, 1]; // 5-

/** The verifier digit of a 4- or 5-digit price / weight field ("2875" → 9, "14685" → 6); null for other lengths. */
export function priceCheckDigit(digits: string): number | null {
  if (!/^\d{4,5}$/.test(digits)) return null;
  const d = [...digits].map(Number);
  if (d.length === 4) {
    const sum = W2M[d[0]!]! + W2M[d[1]!]! + W3[d[2]!]! + W5M[d[3]!]!;
    return (sum * 3) % 10;
  }
  const sum = W5P[d[0]!]! + W2M[d[1]!]! + W5M[d[2]!]! + W5P[d[3]!]! + W2M[d[4]!]!;
  const target = (10 - (sum % 10)) % 10;
  return W5M.indexOf(target);
}

/** A scale label → the item number and the weight in grams or the price in satang, or null when it is not this layout. */
export function parseScaleBarcode(
  code: string,
  layout: ScaleLayout,
): { plu: string; grams?: number; priceSatang?: number } | null {
  const check = layout.value_check === true;
  if (!/^\d{13}$/.test(code) || !code.startsWith(layout.prefix)) return null;
  if (layout.prefix.length + layout.item_digits + layout.value_digits + (check ? 1 : 0) !== 12)
    return null;
  if (ean13Check(code.slice(0, 12)) !== Number(code[12])) return null;
  const a = layout.prefix.length;
  const plu = String(Number(code.slice(a, a + layout.item_digits)));
  const v0 = a + layout.item_digits + (check ? 1 : 0);
  const digits = code.slice(v0, v0 + layout.value_digits);
  if (check && priceCheckDigit(digits) !== Number(code[a + layout.item_digits])) return null;
  const raw = Number(digits);
  if (layout.value === 'weight') {
    // kg with `decimals` places → grams
    const grams = layout.decimals <= 3 ? raw * 10 ** (3 - layout.decimals) : null;
    return grams === null || grams <= 0 ? null : { plu, grams };
  }
  const satang = layout.decimals <= 2 ? raw * 10 ** (2 - layout.decimals) : null;
  return satang === null || satang <= 0 ? null : { plu, priceSatang: satang };
}

/** Layouts often met on in-store scale labels, offered by the tester when a supplier has none stored yet (never applied by itself). */
export const COMMON_SCALE_LAYOUTS: readonly ScaleLayout[] = [
  { prefix: '20', item_digits: 5, value: 'weight', value_digits: 5, decimals: 3 },
  { prefix: '21', item_digits: 5, value: 'price', value_digits: 5, decimals: 2 },
  { prefix: '2', item_digits: 6, value: 'weight', value_digits: 5, decimals: 3 },
  { prefix: '2', item_digits: 6, value: 'price', value_digits: 5, decimals: 2 },
  { prefix: '22', item_digits: 4, value: 'price', value_digits: 5, decimals: 2, value_check: true },
  {
    prefix: '23',
    item_digits: 5,
    value: 'weight',
    value_digits: 4,
    decimals: 3,
    value_check: true,
  },
];

// ── what arrived from the scanner ──────────────────────────────────────────────────
export const GS = '\u001d';
const AIM: Record<string, string> = {
  ']C0': 'code128',
  ']C1': 'gs1-128',
  ']d1': 'datamatrix',
  ']d2': 'gs1-datamatrix',
  ']Q1': 'qr',
  ']Q3': 'gs1-qr',
  ']e0': 'gs1-databar',
  ']E0': 'ean-upc',
  ']E3': 'ean-upc-addon',
  ']E4': 'ean-8',
  ']A0': 'code39',
  ']I1': 'itf',
};
const GS1_SYMBOLOGIES = new Set(['gs1-128', 'gs1-datamatrix', 'gs1-qr', 'gs1-databar']);

/** The control characters of a scan made visible ("⟨GS⟩"), for the tester. */
const isControl = (c: string) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f;
export const visibleScan = (raw: string): string =>
  [...raw]
    .map((c) =>
      !isControl(c) ? c : c === GS ? '⟨GS⟩' : `⟨${c.charCodeAt(0).toString(16).padStart(2, '0')}⟩`,
    )
    .join('');

/** The scanned text cleaned up: the AIM prefix taken off (and named), every way of writing GS made the GS character. */
export function normalizeScan(raw: string): { code: string; symbology: string | null } {
  let s = raw.replace(/<GS>|\[GS\]|\{GS\}|␝/gi, GS).replace(/^[\s\r\n\t]+|[\s\r\n\t]+$/g, '');
  let symbology: string | null = null;
  const m = /^\][A-Za-z][0-9A-Za-z]/.exec(s);
  if (m) {
    symbology = AIM[m[0]] ?? `aim${m[0]}`;
    s = s.slice(3);
  }
  // a leading FNC1 (some scanners send it as GS) and every other control character except GS
  while (s.startsWith(GS)) s = s.slice(1);
  s = [...s].filter((c) => c === GS || !isControl(c)).join('');
  return { code: s, symbology };
}

// ── GS1 element strings ─────────────────────────────────────────────────────────────
/** Length of the AI that starts with these two digits (GS1 General Specifications, AI table), null = not an AI range. */
function aiLength(two: string): number | null {
  const n = Number(two);
  if (!/^\d\d$/.test(two)) return null;
  if (n <= 22 || n === 30 || n === 37 || n >= 90) return 2;
  if (n >= 23 && n <= 29) return 3;
  if ((n >= 31 && n <= 36) || n === 39) return 4;
  if (n >= 40 && n <= 49) return 3;
  if (n >= 70 && n <= 89) return 4;
  return null;
}
/** The data length of a predefined-length AI (no separator ever needed after it); null = variable length. */
function fixedLength(ai: string): number | null {
  const two = ai.slice(0, 2);
  const table: Record<string, number> = {
    '00': 18,
    '01': 14,
    '02': 14,
    '03': 14,
    '04': 16,
    '20': 2,
  };
  if (table[two] !== undefined) return table[two]!;
  if (/^1[1-9]$/.test(two)) return 6;
  if (/^3[1-6]$/.test(two)) return 6;
  if (two === '41') return 13;
  return null;
}
/** Longest value of a variable-length AI we know (others: 30, as the longest GS1 text field). */
function maxLength(ai: string): number {
  if (/^(10|21|22)$/.test(ai)) return 20;
  if (/^(30|37)$/.test(ai)) return 8;
  if (/^39[0-3]\d$/.test(ai)) return ai[2] === '1' || ai[2] === '3' ? 18 : 15;
  if (ai === '422') return 3;
  if (ai === '8005') return 6;
  if (/^9[1-9]$/.test(ai)) return 90;
  return 30;
}
const DATE_AIS = new Set(['11', '12', '13', '15', '16', '17']);

/** YYMMDD → YYYY-MM-DD (day 00 = the month's last day, as GS1 allows). */
function gs1Date(v: string): string | null {
  if (!/^\d{6}$/.test(v)) return null;
  const y = 2000 + Number(v.slice(0, 2));
  const m = Number(v.slice(2, 4));
  let d = Number(v.slice(4, 6));
  if (m < 1 || m > 12) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d === 0) d = last;
  if (d > last) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Whether a value is plausible for its AI (used to recover fields a scanner sent without separators). */
function plausible(ai: string, v: string): boolean {
  if (DATE_AIS.has(ai)) return gs1Date(v) !== null;
  if (/^3[1-6]\d[0-5]$/.test(ai)) return /^\d{6}$/.test(v);
  if (/^0[0-4]$/.test(ai)) return /^\d+$/.test(v) && checkOk(v);
  if (ai === '20') return /^\d\d$/.test(v);
  return false;
}

/** A tail of predefined-length fields only, each plausible: how a variable field that lost its separator is recovered. */
function cleanFixedTail(s: string): boolean {
  let i = 0;
  while (i < s.length) {
    const len = aiLength(s.slice(i, i + 2));
    if (len === null) return false;
    const ai = s.slice(i, i + len);
    const fl = fixedLength(ai);
    if (fl === null || i + len + fl > s.length || !plausible(ai, s.slice(i + len, i + len + fl)))
      return false;
    i += len + fl;
  }
  return true;
}

export type GsElement = { ai: string; value: string };

/** Raw element string → its fields, or null when it does not read as GS1 from start to end. */
function splitRaw(s: string): GsElement[] | null {
  const out: GsElement[] = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === GS) {
      i++;
      continue;
    }
    const len = aiLength(s.slice(i, i + 2));
    if (len === null || i + len > s.length) return null;
    const ai = s.slice(i, i + len);
    if (!/^\d+$/.test(ai)) return null;
    const fl = fixedLength(ai);
    if (fl !== null) {
      const v = s.slice(i + len, i + len + fl);
      if (v.length !== fl || v.includes(GS)) return null;
      out.push({ ai, value: v });
      i += len + fl;
      continue;
    }
    const start = i + len;
    const gs = s.indexOf(GS, start);
    let end = gs === -1 ? s.length : gs;
    // no separator: a variable field runs to the end — unless what follows reads cleanly as dates / weights (lost separator)
    if (gs === -1) {
      for (let j = start + 1; j < s.length && j - start <= maxLength(ai); j++)
        if (cleanFixedTail(s.slice(j))) {
          end = j;
          break;
        }
    }
    const v = s.slice(start, end);
    if (v.length === 0 || v.length > maxLength(ai)) return null;
    out.push({ ai, value: v });
    i = end;
  }
  return out.length > 0 ? out : null;
}

/** Bracket form "(01)…(10)…" → its fields. */
function splitBrackets(s: string): GsElement[] | null {
  const re = /\((\d{2,4})\)([^(]*)/g;
  const out: GsElement[] = [];
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(s))) {
    if (m.index !== consumed) return null;
    consumed = m.index + m[0].length;
    const v = m[2]!.replace(new RegExp(GS, 'g'), '').trim();
    if (v) out.push({ ai: m[1]!, value: v });
  }
  return consumed === s.length && out.length > 0 ? out : null;
}

const LINK_ALIAS: Record<string, string> = {
  gtin: '01',
  lot: '10',
  ser: '21',
  cpv: '22',
  exp: '17',
  bbd: '15',
};

/** A GS1 Digital Link URL → its fields (path pairs, then the query's AIs); null when it is not one. */
function splitDigitalLink(s: string): GsElement[] | null {
  if (!/^https?:\/\//i.test(s)) return null;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  const seg = url.pathname.split('/').filter(Boolean);
  const ai = (k: string) => LINK_ALIAS[k.toLowerCase()] ?? (/^\d{2,4}$/.test(k) ? k : null);
  const at = seg.findIndex((x) => ai(x) === '01' || ai(x) === '00' || ai(x) === '8006');
  if (at === -1) return null;
  const out: GsElement[] = [];
  for (let i = at; i + 1 < seg.length; i += 2) {
    const k = ai(seg[i]!);
    if (!k) return null;
    let v: string;
    try {
      v = decodeURIComponent(seg[i + 1]!);
    } catch {
      return null;
    }
    out.push({ ai: k, value: k === '01' && /^\d{8,13}$/.test(v) ? v.padStart(14, '0') : v });
  }
  for (const [key, value] of url.searchParams) {
    const k = ai(key);
    if (k && value) out.push({ ai: k, value });
  }
  return out.length > 0 ? out : null;
}

export type Gs1Reading = {
  gtin?: string;
  lot?: string;
  serial?: string;
  /** use-by (17), else best-before (15) */
  expiresOn?: string;
  bestBefore?: string;
  packedOn?: string;
  netGrams?: number;
  priceSatang?: number;
  count?: number;
};

/** The fields goods in needs, from the element strings read. */
function gs1Fields(els: readonly GsElement[]): Gs1Reading {
  const out: Gs1Reading = {};
  let use: string | undefined;
  for (const { ai, value: v } of els) {
    if ((ai === '01' || ai === '02') && /^\d{14}$/.test(v)) out.gtin ??= v;
    else if (ai === '10' && v.length <= 20) out.lot ??= v;
    else if (ai === '21' && v.length <= 20) out.serial ??= v;
    else if (ai === '17' && gs1Date(v)) use = gs1Date(v)!;
    else if (ai === '15' && gs1Date(v)) out.bestBefore = gs1Date(v)!;
    else if (ai === '13' && gs1Date(v)) out.packedOn = gs1Date(v)!;
    else if (/^310[0-5]$/.test(ai) && /^\d{6}$/.test(v))
      out.netGrams ??= Math.round((Number(v) / 10 ** Number(ai[3])) * 1000);
    else if (/^320[0-5]$/.test(ai) && /^\d{6}$/.test(v))
      out.netGrams ??= Math.round((Number(v) / 10 ** Number(ai[3])) * 453.59237);
    else if (/^392[0-9]$/.test(ai) && /^\d{1,15}$/.test(v))
      out.priceSatang ??= Math.round((Number(v) * 100) / 10 ** Number(ai[3]));
    else if (/^393[0-9]$/.test(ai) && /^764\d{1,15}$/.test(v))
      out.priceSatang ??= Math.round((Number(v.slice(3)) * 100) / 10 ** Number(ai[3]));
    else if ((ai === '30' || ai === '37') && /^\d{1,8}$/.test(v)) out.count ??= Number(v);
  }
  if (use ?? out.bestBefore) out.expiresOn = use ?? out.bestBefore;
  return out;
}

/** The GS1 element strings of a scan (bracket form, raw, Digital Link), or null when it is not GS1. */
export function gs1Elements(
  input: string,
): { elements: GsElement[]; form: 'brackets' | 'raw' | 'link'; symbology: string | null } | null {
  const { code, symbology } = normalizeScan(input);
  const link = splitDigitalLink(code);
  if (link) return { elements: link, form: 'link', symbology };
  if (code.startsWith('(')) {
    const b = splitBrackets(code);
    return b ? { elements: b, form: 'brackets', symbology } : null;
  }
  // raw: certain when the scanner said GS1; otherwise only a code that starts with SSCC / GTIN or carries a separator
  const gs1Sym = symbology !== null && GS1_SYMBOLOGIES.has(symbology);
  if (!gs1Sym && !/^(00\d{18}|0[12]\d{14})/.test(code) && !code.includes(GS)) return null;
  const raw = splitRaw(code);
  return raw ? { elements: raw, form: 'raw', symbology } : null;
}

/**
 * A GS1 element string, written with brackets "(01)…(10)…", raw with the group separator between variable fields (or without it,
 * when recoverable), or as a Digital Link URL. Only the fields goods in needs are kept; null when it does not look like GS1.
 */
export function parseGs1(
  input: string,
): { gtin?: string; lot?: string; expiresOn?: string; netGrams?: number } | null {
  const r = gs1Elements(input);
  if (!r) return null;
  const f = gs1Fields(r.elements);
  const out: { gtin?: string; lot?: string; expiresOn?: string; netGrams?: number } = {};
  if (f.gtin) out.gtin = f.gtin;
  if (f.lot) out.lot = f.lot;
  if (f.expiresOn) out.expiresOn = f.expiresOn;
  if (f.netGrams) out.netGrams = f.netGrams;
  return Object.keys(out).length > 0 ? out : null;
}

// ── one reading of a label, for the tester and for goods in ────────────────────────
export type LabelKind = 'gs1' | 'digital_link' | 'ean13' | 'upca' | 'ean8' | 'gtin14' | 'text';
export type LabelReading = Gs1Reading & {
  /** what arrived, control characters made visible */
  raw: string;
  /** the cleaned code */
  code: string;
  symbology: string | null;
  kind: LabelKind;
  /** the GTIN / EAN / UPC check digit is right (absent when the label has none) */
  checkOk?: boolean;
  /** an in-store number (EAN-13 prefix 20–29, UPC-A number system 2): a scale label read with the supplier's layout */
  inStore?: boolean;
  elements?: GsElement[];
};

/** How a scanned label reads — every field, before any item of the shop is looked for. Null for an empty scan. */
export function readLabel(input: string): LabelReading | null {
  const { code, symbology } = normalizeScan(input);
  if (!code) return null;
  const base = { raw: visibleScan(input), code, symbology };
  const g = gs1Elements(input);
  if (g) {
    const f = gs1Fields(g.elements);
    return {
      ...base,
      kind: g.form === 'link' ? 'digital_link' : 'gs1',
      ...f,
      ...(f.gtin ? { checkOk: checkOk(f.gtin) } : {}),
      elements: g.elements,
    };
  }
  if (/^\d{13}$/.test(code))
    return {
      ...base,
      kind: 'ean13',
      gtin: code.padStart(14, '0'),
      checkOk: checkOk(code),
      ...(/^2\d/.test(code) ? { inStore: true } : {}),
    };
  if (/^\d{12}$/.test(code))
    return {
      ...base,
      kind: 'upca',
      gtin: code.padStart(14, '0'),
      checkOk: checkOk(code),
      ...(code.startsWith('2') ? { inStore: true } : {}),
    };
  if (/^\d{8}$/.test(code))
    return { ...base, kind: 'ean8', gtin: code.padStart(14, '0'), checkOk: checkOk(code) };
  if (/^\d{14}$/.test(code)) return { ...base, kind: 'gtin14', gtin: code, checkOk: checkOk(code) };
  return { ...base, kind: 'text' };
}

export type ReceiveHit = {
  itemId: string;
  packId?: string;
  /** base units read from the label (a scale or GS1 weight) */
  quantity?: number;
  /** what the label says the goods cost (a price scale, GS1 AI 392n / 393n) */
  paid?: number;
  lot?: string;
  expiresOn?: string;
  via: 'gs1' | 'scale' | 'pack' | 'barcode' | 'short';
};

const same = (a: string | null | undefined, b: string) =>
  !!a && a.toLowerCase() === b.toLowerCase();
/** Two numeric product codes are the same GTIN when they match after padding to 14 digits (EAN-13 = 0 + EAN-13 …). */
const sameGtin = (stored: string | null | undefined, gtin14: string) =>
  !!stored && /^\d{8,14}$/.test(stored) && stored.padStart(14, '0') === gtin14;
const codeMatches = (stored: string | null | undefined, code: string, gtin14?: string) =>
  same(stored, code) || (gtin14 !== undefined && sameGtin(stored, gtin14));

/** What a scanned or typed code means at goods in; null when nothing of the shop matches. */
export function resolveReceiveScan(
  input: string,
  ctx: {
    items: readonly StockItem[];
    packs: readonly StockPack[];
    layouts: readonly ScaleLayout[];
  },
): ReceiveHit | null {
  const r = readLabel(input);
  if (!r) return null;
  const code = r.code;
  const live = ctx.items.filter((i) => i.active);
  if ((r.kind === 'gs1' || r.kind === 'digital_link') && r.gtin) {
    const gtin = r.gtin;
    const pack = ctx.packs.find((p) => p.active && codeMatches(p.barcode, gtin, gtin));
    const item = pack
      ? live.find((i) => i.id === pack.itemId)
      : live.find((i) => codeMatches(i.barcode, gtin, gtin));
    if (item)
      return {
        itemId: item.id,
        ...(pack ? { packId: pack.id } : {}),
        ...(r.netGrams && item.unit === 'g' ? { quantity: r.netGrams } : {}),
        ...(r.priceSatang ? { paid: r.priceSatang } : {}),
        ...(r.lot ? { lot: r.lot } : {}),
        ...(r.expiresOn ? { expiresOn: r.expiresOn } : {}),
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
  const numeric = r.kind !== 'text' && r.kind !== 'gs1' && r.kind !== 'digital_link';
  const gtin = numeric ? r.gtin : undefined;
  const pack = ctx.packs.find((p) => p.active && codeMatches(p.barcode, code, gtin));
  if (pack && live.some((i) => i.id === pack.itemId))
    return { itemId: pack.itemId, packId: pack.id, via: 'pack' };
  const byCode = live.find((i) => codeMatches(i.barcode, code, gtin));
  if (byCode) return { itemId: byCode.id, via: 'barcode' };
  const byShort = live.find((i) => same(i.shortCode, code));
  if (byShort) return { itemId: byShort.id, via: 'short' };
  return null;
}

// ── one goods-in line, computed on the device exactly as receive_stock does ──────
/** receive_batch takes 1 to 200 lines. */
export const RECEIVE_BATCH_MAX_LINES = 200;

/**
 * What the database will book for one line: base units (packs × pack size, or the typed quantity) and the cost per 1,000 base
 * units from the total paid (half up), with the same limits (whole packs 1–100,000, 1 to 1,000,000,000 units, paid up to 11
 * digits of satang, cost at most 100,000,000 per 1,000). Null = the server would refuse it. The server re-checks everything.
 */
export function receiveLine(p: {
  packQty?: number | null;
  packs?: number | null;
  quantity?: number | null;
  paid: number;
}): { quantity: number; costPer1000: number } | null {
  if (!Number.isInteger(p.paid) || p.paid < 0 || p.paid > 99_999_999_999) return null;
  let r: { quantity: number; costPer1000: number } | null;
  if (p.packQty !== undefined && p.packQty !== null) {
    const n = p.packs ?? NaN;
    if (!Number.isInteger(n) || n < 1 || n > 100_000) return null;
    r = packReceipt(p.packQty, n, p.paid);
  } else {
    const q = p.quantity ?? NaN;
    r = Number.isInteger(q) ? packReceipt(q, 1, p.paid) : null;
  }
  return r && r.costPer1000 <= 100_000_000 ? r : null;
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
