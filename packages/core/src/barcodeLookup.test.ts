import { describe, expect, it } from 'vitest';
import {
  isGtin,
  isThaiGtin,
  mergeLookups,
  parseGs1Size,
  parseGs1thSearch,
  parseNetQuantity,
  parseOffProduct,
} from './barcodeLookup';

describe('parseNetQuantity', () => {
  it('reads mass, volume and pieces into whole base units', () => {
    expect(parseNetQuantity('500 g')).toEqual({ unit: 'g', qty: 500 });
    expect(parseNetQuantity('1 kg')).toEqual({ unit: 'g', qty: 1000 });
    expect(parseNetQuantity('1,5 L')).toEqual({ unit: 'ml', qty: 1500 });
    expect(parseNetQuantity('35cl')).toEqual({ unit: 'ml', qty: 350 });
    expect(parseNetQuantity('6 x 330 ml')).toEqual({ unit: 'ml', qty: 1980 });
    expect(parseNetQuantity('12 pcs')).toEqual({ unit: 'pcs', qty: 12 });
  });
  it('gives null for what it cannot be sure of', () => {
    expect(parseNetQuantity('16 oz')).toBeNull();
    expect(parseNetQuantity('family pack')).toBeNull();
    expect(parseNetQuantity('')).toBeNull();
    expect(parseNetQuantity(null)).toBeNull();
  });
});

describe('parseOffProduct', () => {
  it('takes the Thai and English names, brand and pack size', () => {
    expect(
      parseOffProduct({
        status: 1,
        product: {
          product_name: 'Fish sauce',
          product_name_th: 'น้ำปลาแท้',
          product_name_en: 'Fish sauce',
          brands: 'Tiparos, Thai Fishsauce Factory',
          quantity: '700 ml',
        },
      }),
    ).toEqual({
      source: 'off',
      name: { th: 'น้ำปลาแท้', en: 'Fish sauce' },
      brand: 'Tiparos',
      unit: 'ml',
      packQty: 700,
    });
  });
  it('uses the generic name for both languages when no Thai name exists, and the numeric quantity', () => {
    expect(
      parseOffProduct({
        status: 1,
        product: {
          product_name: 'Coconut milk',
          product_quantity: 400,
          product_quantity_unit: 'ml',
        },
      }),
    ).toEqual({
      source: 'off',
      name: { th: 'Coconut milk', en: 'Coconut milk' },
      brand: null,
      unit: 'ml',
      packQty: 400,
    });
  });
  it('an unknown product or junk is null', () => {
    expect(parseOffProduct({ status: 0 })).toBeNull();
    expect(parseOffProduct({ status: 1, product: {} })).toBeNull();
    expect(parseOffProduct('x')).toBeNull();
  });
});

describe('isGtin', () => {
  it('only asks the open database about GTIN numbers', () => {
    expect(isGtin('8850999220116')).toBe(true);
    expect(isGtin('12345678')).toBe(true);
    expect(isGtin('ABC-123')).toBe(false);
    expect(isGtin('12345')).toBe(false);
  });
});

// Rows as GS1 Thailand's Smart Catalog answers them (4 Dec 2026), Thai written as escapes so the test file holds no Thai literals
const TH_COCO = 'โคโค่แม็ก น้ำมะพร้าว';
const ML_TH = 'มล.';
const G_TH = 'กรัม';
describe('GS1 Thailand', () => {
  it('only Thai EAN-13 codes are asked', () => {
    expect(isThaiGtin('8850161160851')).toBe(true);
    expect(isThaiGtin('8901234567890')).toBe(false);
    expect(isThaiGtin('885016116085')).toBe(false);
  });
  it('reads the size in Thai or English, with the number in the unit, and refuses junk', () => {
    expect(parseGs1Size(350, ML_TH)).toEqual({ unit: 'ml', qty: 350 });
    expect(parseGs1Size(1, 'kg.')).toEqual({ unit: 'g', qty: 1000 });
    expect(parseGs1Size(150, G_TH)).toEqual({ unit: 'g', qty: 150 });
    expect(parseGs1Size(0, '400ML')).toEqual({ unit: 'ml', qty: 400 });
    expect(parseGs1Size(0, '400 ml')).toEqual({ unit: 'ml', qty: 400 });
    expect(parseGs1Size(0, '48')).toBeNull();
    expect(parseGs1Size(0, '')).toBeNull();
    expect(parseGs1Size(12, 'PCS')).toBeNull();
    expect(parseGs1Size(null, null)).toBeNull();
  });
  it('takes the row of exactly this code', () => {
    const rows = [
      { gtin_no: '8850161160850', product_name_th: 'other' },
      {
        gtin_no: '8850161160851',
        product_name_th: `${TH_COCO}  100%`,
        brand_name_th: 'Cocomax',
        net_weight: 350,
        net_weight_unit: ML_TH,
      },
    ];
    expect(parseGs1thSearch(rows, '8850161160851')).toEqual({
      source: 'gs1th',
      name: { th: `${TH_COCO} 100%` },
      brand: 'Cocomax',
      unit: 'ml',
      packQty: 350,
    });
    expect(parseGs1thSearch(rows, '8850161160852')).toBeNull();
    expect(parseGs1thSearch({ error: 1 }, '8850161160851')).toBeNull();
    expect(
      parseGs1thSearch(
        [{ gtin_no: '8850096818513', product_name_th: 'Almond Milk Unsweetened' }],
        '8850096818513',
      )?.name,
    ).toEqual({
      th: 'Almond Milk Unsweetened',
      en: 'Almond Milk Unsweetened',
    });
  });
  it('merges: Open Food Facts first, GS1 fills a missing Thai name, size and brand, and both are credited', () => {
    const off = {
      source: 'off' as const,
      name: { th: 'Coconut water', en: 'Coconut water' },
      brand: null,
      unit: null,
      packQty: null,
    };
    const gs1 = {
      source: 'gs1th' as const,
      name: { th: TH_COCO },
      brand: 'Cocomax',
      unit: 'ml' as const,
      packQty: 350,
    };
    expect(mergeLookups(off, gs1)).toEqual({
      source: 'off',
      name: { th: TH_COCO, en: 'Coconut water' },
      brand: 'Cocomax',
      unit: 'ml',
      packQty: 350,
      credits: ['off', 'gs1th'],
    });
    const full = {
      ...off,
      name: { th: TH_COCO, en: 'Coconut water' },
      brand: 'X',
      unit: 'ml' as const,
      packQty: 330,
    };
    expect(mergeLookups(full, gs1)).toEqual({ ...full, credits: ['off'] });
    expect(mergeLookups(null, gs1)).toEqual({ ...gs1, credits: ['gs1th'] });
    expect(mergeLookups(off, null)).toEqual({ ...off, credits: ['off'] });
    expect(mergeLookups(null, null)).toBeNull();
  });
});
