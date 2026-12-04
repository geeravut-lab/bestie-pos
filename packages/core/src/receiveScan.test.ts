import { describe, expect, it } from 'vitest';
import {
  COMMON_SCALE_LAYOUTS,
  ean13Check,
  noteRows,
  normalizeScan,
  parseDeliveryNote,
  parseGs1,
  parseScaleBarcode,
  priceCheckDigit,
  readLabel,
  receiveLine,
  resolveReceiveScan,
  scaleLayoutFrom,
  visibleScan,
} from './receiveScan';
import type { ScaleLayout } from './receiveScan';
import type { StockItem, StockPack } from './stock';

const item = (o: Partial<StockItem>): StockItem => ({
  id: 'x',
  name: { th: 'x' },
  barcode: null,
  unit: 'g',
  quantity: 0,
  costPer1000: 0,
  lowAt: 0,
  active: true,
  yieldBps: 10_000,
  reuseBps: 0,
  priceAlertBps: 1000,
  ...o,
});
const weight: ScaleLayout = {
  prefix: '20',
  item_digits: 5,
  value: 'weight',
  value_digits: 5,
  decimals: 3,
};
const label = (first12: string) => first12 + String(ean13Check(first12));

describe('scale labels', () => {
  it('reads the item number and the weight', () => {
    // prefix 20, item 00123, 1.250 kg
    expect(parseScaleBarcode(label('200012301250'), weight)).toEqual({ plu: '123', grams: 1250 });
  });
  it('reads a price label', () => {
    const price: ScaleLayout = {
      prefix: '21',
      item_digits: 5,
      value: 'price',
      value_digits: 5,
      decimals: 2,
    };
    expect(parseScaleBarcode(label('210004512345'), price)).toEqual({
      plu: '45',
      priceSatang: 12345,
    });
  });
  it('refuses a wrong check digit or another prefix', () => {
    const good = label('200012301250');
    const bad = good.slice(0, 12) + String((Number(good[12]) + 1) % 10);
    expect(parseScaleBarcode(bad, weight)).toBeNull();
    expect(parseScaleBarcode(label('885001230125'), weight)).toBeNull();
  });
});

describe('GS1 labels', () => {
  it('reads the bracketed form', () => {
    expect(parseGs1('(01)08850123456789(10)LOT7(17)261231(3103)001500')).toEqual({
      gtin: '08850123456789',
      lot: 'LOT7',
      expiresOn: '2026-12-31',
      netGrams: 1500,
    });
  });
  it('reads the raw form with the group separator', () => {
    expect(parseGs1('0108850123456789' + '17270115' + '10ABC' + '\u001d' + '3102000250')).toEqual({
      gtin: '08850123456789',
      expiresOn: '2027-01-15',
      lot: 'ABC',
      netGrams: 2500,
    });
  });
  it('day 00 means the last day of the month; a plain code is not GS1', () => {
    expect(parseGs1('(01)08850123456789(17)270200')?.expiresOn).toBe('2027-02-28');
    expect(parseGs1('8850123456789')).toBeNull();
  });
});

describe('what a scan means at goods in', () => {
  const items = [
    item({ id: 'prawn', name: { th: 'กุ้ง' }, shortCode: 'PRW', scalePlu: '123' }),
    item({ id: 'milk', name: { th: 'นม' }, unit: 'ml', barcode: '8850123456789' }),
    item({ id: 'old', name: { th: 'เก่า' }, shortCode: 'OLD', active: false }),
  ];
  const packs: StockPack[] = [
    {
      id: 'pk',
      itemId: 'milk',
      name: '2 l',
      qty: 2000,
      barcode: '08850999000017',
      supplierId: null,
      active: true,
    },
  ];
  const ctx = { items, packs, layouts: [weight] };

  it('a scale label gives the item and the weight', () => {
    expect(resolveReceiveScan(label('200012301250'), ctx)).toEqual({
      itemId: 'prawn',
      quantity: 1250,
      via: 'scale',
    });
  });
  it('a GS1 label finds the pack by its GTIN and keeps lot and expiry', () => {
    expect(resolveReceiveScan('(01)08850999000017(10)L1(17)261210', ctx)).toEqual({
      itemId: 'milk',
      packId: 'pk',
      lot: 'L1',
      expiresOn: '2026-12-10',
      via: 'gs1',
    });
  });
  it('a GS1 GTIN with a leading zero finds the item barcode', () => {
    expect(resolveReceiveScan('(01)08850123456789', ctx)).toMatchObject({
      itemId: 'milk',
      via: 'gs1',
    });
  });
  it('a pack barcode, an item barcode and a short code (any case)', () => {
    expect(resolveReceiveScan('08850999000017', ctx)).toEqual({
      itemId: 'milk',
      packId: 'pk',
      via: 'pack',
    });
    expect(resolveReceiveScan('8850123456789', ctx)).toEqual({ itemId: 'milk', via: 'barcode' });
    expect(resolveReceiveScan('prw', ctx)).toEqual({ itemId: 'prawn', via: 'short' });
  });
  it('a switched-off item or nothing at all', () => {
    expect(resolveReceiveScan('OLD', ctx)).toBeNull();
    expect(resolveReceiveScan('zzz', ctx)).toBeNull();
  });
});

/**
 * What real scanners and label printers send. Sources of each form:
 *  - AIM symbology identifiers ]C1 / ]d2 / ]Q3 / ]e0 / ]E0 / ]E4: ISO/IEC 15424, sent when a scanner's "transmit AIM ID" is on;
 *  - FNC1 as GS (0x1D) between variable fields: GS1 General Specifications §7.8; `<GS>` / `{GS}` / U+241D: how keyboard-wedge
 *    scanners and some apps write the invisible GS;
 *  - the GTIN 09506000134352 and the Digital Link form: the GS1 Digital Link standard's own example; UPC-A 036000291452 and EAN-8
 *    96385074: the textbook examples of those symbols; 885 = the GS1 Thailand prefix;
 *  - price / weight verifier: GS1 General Specifications §7.9 ("2875" → 9, "14685" → 6);
 *  - EAN-13 prefixes 20–29: GS1 restricted-circulation numbers used by in-store scales (layout per supplier).
 */
const SCANS = {
  gs128Aim: ']C10109506000134352' + '3103001250' + '15261231' + '10LOT42' + '\u001d' + '21SN1',
  dataMatrix: ']d2\u001d0109506000134352' + '17261200' + '10ABC',
  wedgeText: '0109506000134352' + '10ABC<GS>' + '17261231',
  wedgeSymbol: '0109506000134352' + '10ABC\u241d' + '3102000500',
  noSeparator: '0109506000134352' + '1012345' + '17261231',
  qrAim: ']Q3' + '0109506000134352' + '3922' + '12550',
  bracketsSpaced: '(01) 09506000134352 (3202) 000220 (17) 270600',
  link: 'https://id.gs1.org/01/09506000134352/10/AB-123?17=261231&3103=000750',
  linkAlias: 'https://qr.example.co.th/gtin/8850123456787/lot/L%2F7?exp=270131',
  price764: '(01)09506000134352(3932)76412550',
  priceUsd: '(01)09506000134352(3932)84012550',
  upcA: '036000291452',
  upcAim: ']E00036000291452',
  ean8Aim: ']E496385074',
  ean13Enter: '8850123456787\r\n',
  ean13Bad: '8850123456780',
  scaleVerifier: '2201237012509',
};

describe('what real scanners send', () => {
  it('takes off the AIM identifier and turns every written GS into the GS character', () => {
    expect(normalizeScan(SCANS.gs128Aim)).toMatchObject({ symbology: 'gs1-128' });
    expect(normalizeScan(SCANS.dataMatrix).code.startsWith('01')).toBe(true);
    expect(normalizeScan(SCANS.wedgeText).code).toContain('\u001d');
    expect(normalizeScan(SCANS.ean13Enter).code).toBe('8850123456787');
    expect(visibleScan('10A\u001d21B')).toBe('10A⟨GS⟩21B');
  });
  it('GS1-128 with the AIM prefix: weight, best-before, lot and serial', () => {
    expect(readLabel(SCANS.gs128Aim)).toMatchObject({
      kind: 'gs1',
      symbology: 'gs1-128',
      gtin: '09506000134352',
      checkOk: true,
      netGrams: 1250,
      bestBefore: '2026-12-31',
      expiresOn: '2026-12-31',
      lot: 'LOT42',
      serial: 'SN1',
    });
  });
  it('GS1 DataMatrix with a leading FNC1 and day 00 (= the last day of the month)', () => {
    expect(readLabel(SCANS.dataMatrix)).toMatchObject({
      symbology: 'gs1-datamatrix',
      expiresOn: '2026-12-31',
      lot: 'ABC',
    });
  });
  it('separators written as <GS> or the GS symbol', () => {
    expect(readLabel(SCANS.wedgeText)).toMatchObject({ lot: 'ABC', expiresOn: '2026-12-31' });
    expect(readLabel(SCANS.wedgeSymbol)).toMatchObject({ lot: 'ABC', netGrams: 5000 });
  });
  it('a lost separator after the lot is recovered when the rest reads as a date', () => {
    expect(readLabel(SCANS.noSeparator)).toMatchObject({ lot: '12345', expiresOn: '2026-12-31' });
  });
  it('GS1 QR with a price to pay (AI 3922, baht)', () => {
    expect(readLabel(SCANS.qrAim)).toMatchObject({ symbology: 'gs1-qr', priceSatang: 12550 });
  });
  it('brackets with spaces; weight in pounds (AI 3202)', () => {
    expect(readLabel(SCANS.bracketsSpaced)).toMatchObject({
      netGrams: 998,
      expiresOn: '2027-06-30',
    });
  });
  it('GS1 Digital Link, also with path aliases, a GTIN-13 and an escaped lot', () => {
    expect(readLabel(SCANS.link)).toMatchObject({
      kind: 'digital_link',
      gtin: '09506000134352',
      lot: 'AB-123',
      expiresOn: '2026-12-31',
      netGrams: 750,
    });
    expect(readLabel(SCANS.linkAlias)).toMatchObject({
      gtin: '08850123456787',
      lot: 'L/7',
      expiresOn: '2027-01-31',
      checkOk: true,
    });
    expect(readLabel('https://example.com/menu')).toMatchObject({ kind: 'text' });
  });
  it('a price with a currency counts only in baht (ISO 764)', () => {
    expect(readLabel(SCANS.price764)?.priceSatang).toBe(12550);
    expect(readLabel(SCANS.priceUsd)?.priceSatang).toBeUndefined();
  });
  it('UPC-A, EAN-8 and EAN-13 with their check digits', () => {
    expect(readLabel(SCANS.upcA)).toMatchObject({ kind: 'upca', checkOk: true });
    expect(readLabel(SCANS.upcAim)).toMatchObject({
      kind: 'ean13',
      symbology: 'ean-upc',
      gtin: '00036000291452',
      checkOk: true,
    });
    expect(readLabel(SCANS.ean8Aim)).toMatchObject({
      kind: 'ean8',
      symbology: 'ean-8',
      checkOk: true,
    });
    expect(readLabel(SCANS.ean13Enter)).toMatchObject({ kind: 'ean13', checkOk: true });
    expect(readLabel(SCANS.ean13Bad)).toMatchObject({ checkOk: false });
    expect(readLabel(label('200012301250'))).toMatchObject({ inStore: true });
    expect(readLabel('  ')).toBeNull();
  });
  it('the GS1 price / weight verifier digit', () => {
    expect(priceCheckDigit('2875')).toBe(9);
    expect(priceCheckDigit('14685')).toBe(6);
    expect(priceCheckDigit('123')).toBeNull();
  });
  it('a scale label with a verifier digit is read only when the verifier is right', () => {
    const layout = scaleLayoutFrom({
      prefix: '22',
      item_digits: 4,
      value: 'price',
      value_digits: 5,
      decimals: 2,
      value_check: true,
    })!;
    expect(layout).not.toBeNull();
    expect(parseScaleBarcode(SCANS.scaleVerifier, layout)).toEqual({
      plu: '123',
      priceSatang: 1250,
    });
    // the same label with another verifier digit (and a fixed-up EAN check digit) is refused
    const wrong = '220123' + '8' + '01250';
    expect(parseScaleBarcode(wrong + ean13Check(wrong), layout)).toBeNull();
    expect(
      scaleLayoutFrom({
        prefix: '2',
        item_digits: 5,
        value: 'weight',
        value_digits: 6,
        decimals: 3,
        value_check: true,
      }),
    ).toBeNull();
    expect(COMMON_SCALE_LAYOUTS.every((l) => scaleLayoutFrom(l) !== null)).toBe(true);
  });
  it('goods in matches a GTIN-14 to a stored EAN-13 and keeps the label price', () => {
    const items = [item({ id: 'rice', barcode: '8850123456787' })];
    const ctx = { items, packs: [], layouts: [] };
    expect(resolveReceiveScan('08850123456787', ctx)).toEqual({ itemId: 'rice', via: 'barcode' });
    expect(resolveReceiveScan(SCANS.linkAlias, ctx)).toMatchObject({
      itemId: 'rice',
      lot: 'L/7',
      via: 'gs1',
    });
    expect(resolveReceiveScan('(01)08850123456787(3922)4500', ctx)).toMatchObject({
      itemId: 'rice',
      paid: 4500,
    });
  });
});

describe('a goods-in line computed on the device like receive_stock', () => {
  it('packs × size, cost per 1,000 half up, and the server limits', () => {
    expect(receiveLine({ packQty: 2000, packs: 3, paid: 39000 })).toEqual({
      quantity: 6000,
      costPer1000: 6500,
    });
    expect(receiveLine({ quantity: 3, paid: 100 })).toEqual({ quantity: 3, costPer1000: 33333 });
    expect(receiveLine({ packQty: 2000, packs: 0, paid: 100 })).toBeNull();
    expect(receiveLine({ quantity: 0, paid: 100 })).toBeNull();
    expect(receiveLine({ quantity: 1.5, paid: 100 })).toBeNull();
    expect(receiveLine({ quantity: 1, paid: 100_001 * 1000 })).toBeNull(); // over 100,000,000 per 1,000
    expect(receiveLine({ quantity: 1000, paid: -1 })).toBeNull();
  });
});

describe('a delivery note read by AI', () => {
  it('keeps only clean lines, totals in satang', () => {
    const note = parseDeliveryNote(
      'ok {"supplier":"Makro","date":"2026-12-04","lines":[{"name":"กุ้ง","qty":1.5,"unit":"kg","total":420.5},{"name":"bad","qty":-1,"unit":"kg"},{"name":"นม","qty":2,"unit":"l","total":"x"}]}',
    );
    expect(note).toEqual({
      supplier: 'Makro',
      date: '2026-12-04',
      lines: [
        { name: 'กุ้ง', qty: 1.5, unit: 'kg', total: 42050 },
        { name: 'นม', qty: 2, unit: 'l', total: null },
      ],
    });
    expect(parseDeliveryNote('no json')).toBeNull();
  });
  it('matches the shop items and converts the units', () => {
    const rows = noteRows(
      {
        supplier: null,
        date: null,
        lines: [
          { name: 'กุ้ง', qty: 1.5, unit: 'kg', total: 42050 },
          { name: 'ไม่มี', qty: 1, unit: 'kg', total: null },
        ],
      },
      [item({ id: 'prawn', name: { th: 'กุ้ง' } })],
    );
    expect(rows.map((r) => [r.itemId, r.quantity])).toEqual([
      ['prawn', 1500],
      [null, null],
    ]);
  });
});
