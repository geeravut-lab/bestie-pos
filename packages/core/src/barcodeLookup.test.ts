import { describe, expect, it } from 'vitest';
import { isGtin, parseNetQuantity, parseOffProduct } from './barcodeLookup';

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
