import { describe, expect, it } from 'vitest';
import {
  ean13Check,
  noteRows,
  parseDeliveryNote,
  parseGs1,
  parseScaleBarcode,
  resolveReceiveScan,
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
