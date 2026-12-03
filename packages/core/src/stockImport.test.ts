import { describe, expect, it } from 'vitest';
import { parseStockCsv, readUnit } from './stockImport';

describe('stock import from a spreadsheet (round 1c)', () => {
  it('reads Thai headers the way Wongnai POS shows them (price per gram)', () => {
    const csv =
      'ชื่อ,หน่วย,ราคา,สต็อกปัจจุบัน,Safety stock\nไก่ป๊อบรสสไปซี่,กรัม,0.12,1000,200\nน้ำปลา,ลิตร,40,2.5,1\nไข่ไก่,ฟอง,3.5,30,10\n';
    const r = parseStockCsv(csv);
    expect(r.problems).toEqual([]);
    expect(r.rows).toEqual([
      {
        th: 'ไก่ป๊อบรสสไปซี่',
        en: null,
        unit: 'g',
        costPer1000: 12000,
        quantity: 1000,
        lowAt: 200,
        barcode: null,
      },
      {
        th: 'น้ำปลา',
        en: null,
        unit: 'ml',
        costPer1000: 4000,
        quantity: 2500,
        lowAt: 1000,
        barcode: null,
      },
      {
        th: 'ไข่ไก่',
        en: null,
        unit: 'pcs',
        costPer1000: 350000,
        quantity: 30,
        lowAt: 10,
        barcode: null,
      },
    ]);
  });
  it('reads English headers and lists bad rows instead of guessing', () => {
    const csv =
      'Name,English name,Unit,Cost,Stock,Barcode\nแป้ง,Flour,kg,"1,200",2,8850001112223\n,x,g,1,1,\nเกลือ,Salt,bucket,1,1,\nน้ำตาล,Sugar,g,abc,1,\n';
    const r = parseStockCsv(csv);
    expect(r.rows).toEqual([
      {
        th: 'แป้ง',
        en: 'Flour',
        unit: 'g',
        costPer1000: 120000,
        quantity: 2000,
        lowAt: 0,
        barcode: '8850001112223',
      },
    ]);
    expect(r.problems).toEqual([
      { line: 3, reason: 'name' },
      { line: 4, reason: 'unit' },
      { line: 5, reason: 'number' },
    ]);
  });
  it('knows the common Thai units', () => {
    expect(readUnit('กก.')).toEqual({ unit: 'g', factor: 1000 });
    expect(readUnit('มล.')).toEqual({ unit: 'ml', factor: 1 });
    expect(readUnit('ขวด')).toEqual({ unit: 'pcs', factor: 1 });
    expect(readUnit('ounce')).toBeNull();
  });
});
