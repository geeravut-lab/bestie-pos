import { describe, expect, it } from 'vitest';
import {
  parseSupplierPrices,
  parseVendorCompare,
  pricePerBigUnit,
  quoteCost1000,
  quoteFlags,
  trendOf,
  vendorCsv,
} from './vendorPrices';

const raw = {
  days: 90,
  tolerance_bps: 500,
  items: [
    {
      item_id: 'flour',
      name: { th: 'แป้ง', en: 'Flour' },
      unit: 'g',
      bought_qty: 3500,
      spent: 13900,
      cheapest_supplier_id: 'B',
      cheapest_cost: 3000,
      saving: 3400,
      suppliers: [
        {
          supplier_id: 'B',
          name: 'B Market',
          deliveries: 1,
          qty: 500,
          last_cost: 3000,
          last_at: '2026-12-04T05:00:00Z',
          avg_cost: 3000,
          min_cost: 3000,
          first_cost: 3000,
          trend_bps: null,
          quote: null,
          above_quote_bps: null,
          quote_beaten_by: null,
        },
        {
          supplier_id: 'A',
          name: 'A Mill',
          deliveries: 2,
          qty: 3000,
          last_cost: 4400,
          last_at: '2026-12-04T06:00:00Z',
          avg_cost: 4133,
          min_cost: 4000,
          first_cost: 4000,
          trend_bps: 1000,
          quote: {
            id: 'q',
            cost_per_1000: 3500,
            price: 3500,
            per_qty: 1000,
            valid_from: '2026-12-04',
            valid_to: null,
          },
          above_quote_bps: 2571,
          quote_beaten_by: 3000,
        },
      ],
    },
    {
      item_id: 'eggs',
      name: { th: 'ไข่' },
      unit: 'pcs',
      bought_qty: 0,
      spent: 0,
      cheapest_supplier_id: null,
      cheapest_cost: null,
      saving: 0,
      suppliers: [
        {
          supplier_id: 'C',
          name: 'C',
          deliveries: 0,
          qty: 0,
          last_cost: null,
          quote: {
            id: 'q2',
            cost_per_1000: 416667,
            price: 12500,
            per_qty: 30,
            valid_from: '2026-12-04',
            valid_to: '2026-12-31',
          },
        },
      ],
    },
  ],
};

describe('supplier price comparison', () => {
  it('reads the database answer', () => {
    const c = parseVendorCompare(raw);
    expect(c.toleranceBps).toBe(500);
    expect(c.items[0]!.cheapestSupplierId).toBe('B');
    expect(c.items[0]!.suppliers[1]!.quote?.cost1000).toBe(3500);
    expect(c.items[1]!.name).toEqual({ th: 'ไข่' });
    expect(c.items[1]!.suppliers[0]!.lastCost).toBeNull();
    expect(parseVendorCompare(null)).toEqual({ days: 90, toleranceBps: 500, items: [] });
  });
  it('shows a price per kg / litre as it is and per piece ÷ 1,000', () => {
    expect(pricePerBigUnit(4400, 'g')).toBe(4400);
    expect(pricePerBigUnit(416667, 'pcs')).toBe(417);
  });
  it('normalises a quote like the database (half up per 1,000 base units)', () => {
    expect(quoteCost1000(3500, 1000)).toBe(3500);
    expect(quoteCost1000(12500, 30)).toBe(416667);
    expect(quoteCost1000(8000, 2000)).toBe(4000);
    expect(quoteCost1000(0, 10)).toBeNull();
    expect(quoteCost1000(100, 0)).toBeNull();
  });
  it('names the flags and the trend', () => {
    const c = parseVendorCompare(raw);
    expect(quoteFlags(c.items[0]!.suppliers[1]!)).toEqual(['above', 'beaten']);
    expect(quoteFlags(c.items[0]!.suppliers[0]!)).toEqual([]);
    expect(trendOf(1000)).toBe('up');
    expect(trendOf(-250)).toBe('down');
    expect(trendOf(50)).toBe('flat');
    expect(trendOf(null)).toBeNull();
  });
  it('exports one row per item and supplier with plain baht decimals', () => {
    const csv = vendorCsv(parseVendorCompare(raw), (i) => i.name.en ?? i.name.th, [
      'item',
      'unit',
      'supplier',
      'deliveries',
      'last',
      'last_date',
      'avg',
      'min',
      'trend_pct',
      'quote',
      'flags',
      'cheapest',
      'saving',
    ]);
    const lines = csv.replace('﻿', '').trim().split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe('Flour,kg,B Market,1,30.00,2026-12-04,30.00,30.00,,,,yes,34.00');
    expect(lines[2]).toBe(
      'Flour,kg,A Mill,2,44.00,2026-12-04,41.33,40.00,10.00,35.00,above beaten,,',
    );
    expect(lines[3]).toBe('ไข่,pcs,C,0,,,,,,4.17,,,');
  });
  it("reads set B's price list with quotes", () => {
    expect(
      parseSupplierPrices([
        {
          item_id: 'i',
          supplier_id: 's',
          supplier_name: 'S',
          cost_per_1000: null,
          at: null,
          quote_cost: 900,
        },
      ]),
    ).toEqual([
      { itemId: 'i', supplierId: 's', supplierName: 'S', cost1000: null, at: null, quoteCost: 900 },
    ]);
  });
});
