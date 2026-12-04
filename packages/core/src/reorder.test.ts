import { describe, expect, it } from 'vitest';
import {
  bigQtyText,
  lowStockOrders,
  needsReorder,
  reorderQty,
  reorderTarget,
  usualSupplier,
} from './reorder';
import type { StockPack } from './stock';
import type { SupplierPrice } from './vendorPrices';

const item = (
  id: string,
  quantity: number,
  lowAt: number,
  extra: Partial<{
    parLevel: number | null;
    maxLevel: number | null;
    kind: 'raw' | 'prep';
    active: boolean;
    costPer1000: number;
  }> = {},
) => ({ id, quantity, lowAt, active: true, costPer1000: 5000, ...extra });
const pack = (id: string, itemId: string, qty: number, supplierId: string | null = null) =>
  ({ id, itemId, name: 'bag', qty, barcode: null, supplierId, active: true }) as StockPack;
const price = (
  itemId: string,
  supplierId: string,
  cost1000: number | null,
  at: string | null,
  quoteCost: number | null = null,
): SupplierPrice => ({
  itemId,
  supplierId,
  supplierName: `S-${supplierId}`,
  cost1000,
  at,
  quoteCost,
});

describe('needsReorder', () => {
  it('at or below the low level, or below zero; never a prep item or an inactive one', () => {
    expect(needsReorder(item('a', 1000, 1000))).toBe(true);
    expect(needsReorder(item('a', 1001, 1000))).toBe(false);
    expect(needsReorder(item('a', 0, 0))).toBe(false);
    expect(needsReorder(item('a', -5, 0))).toBe(true);
    expect(needsReorder(item('a', 10, 1000, { kind: 'prep' }))).toBe(false);
    expect(needsReorder(item('a', 10, 1000, { active: false }))).toBe(false);
  });
});

describe('reorderTarget / reorderQty', () => {
  it('par first, then max, then twice the low level', () => {
    expect(reorderTarget({ lowAt: 1000, parLevel: 5000, maxLevel: 8000 })).toBe(5000);
    expect(reorderTarget({ lowAt: 1000, parLevel: null, maxLevel: 8000 })).toBe(8000);
    expect(reorderTarget({ lowAt: 1000, parLevel: 0, maxLevel: null })).toBe(2000);
  });
  it('target − on hand, below zero counts as empty, rounded up to whole packs', () => {
    expect(reorderQty({ quantity: 300, lowAt: 1000 })).toBe(1700);
    expect(reorderQty({ quantity: -400, lowAt: 1000 })).toBe(2000);
    expect(reorderQty({ quantity: 300, lowAt: 1000 }, 500)).toBe(2000);
    expect(reorderQty({ quantity: 500, lowAt: 1000 }, 500)).toBe(1500);
    expect(reorderQty({ quantity: 3000, lowAt: 1000, parLevel: 2000 })).toBe(0);
  });
});

describe('usualSupplier', () => {
  it('the supplier that delivered last, else the pack’s supplier, else unknown', () => {
    const prices = [
      price('a', 's1', 4000, '2026-11-01T00:00:00Z'),
      price('a', 's2', 4200, '2026-11-20T00:00:00Z'),
      price('a', 's3', null, null, 3000),
    ];
    expect(usualSupplier('a', prices, [])).toBe('s2');
    expect(usualSupplier('b', prices, [pack('p', 'b', 500, 's9')])).toBe('s9');
    expect(usualSupplier('c', prices, [pack('p', 'c', 500)])).toBeNull();
  });
});

describe('lowStockOrders', () => {
  it('groups by usual supplier (unknown last), rounds to the supplier’s pack, prices at that supplier', () => {
    const items = [
      item('rice', 2000, 5000, { parLevel: 20000 }),
      item('oil', 100, 1000),
      item('salt', 50, 500, { costPer1000: 900 }),
      item('fine', 9000, 1000),
      item('sauce', 0, 1000, { kind: 'prep' }),
    ];
    const packs = [pack('p-rice-a', 'rice', 5000), pack('p-rice-b', 'rice', 15000, 's1')];
    const prices = [
      price('rice', 's1', 3200, '2026-11-10T00:00:00Z'),
      price('oil', 's2', 6000, '2026-11-05T00:00:00Z'),
      price('oil', 's1', 6500, '2026-10-05T00:00:00Z'),
    ];
    const g = lowStockOrders(items, packs, prices);
    expect(g.map((x) => x.supplierId)).toEqual(['s1', 's2', null]);
    expect(g[0]).toMatchObject({
      supplierName: 'S-s1',
      lines: [{ itemId: 'rice', qty: 30000, costPer1000: 3200, packId: 'p-rice-b', packs: 2 }],
    });
    expect(g[1]!.lines).toEqual([
      { itemId: 'oil', qty: 1900, costPer1000: 6000, packId: null, packs: null },
    ]);
    expect(g[2]).toMatchObject({
      supplierName: null,
      lines: [{ itemId: 'salt', qty: 950, costPer1000: 900 }],
    });
  });
  it('nothing low → no drafts', () => {
    expect(lowStockOrders([item('a', 9000, 1000)], [], [])).toEqual([]);
  });
});

describe('bigQtyText', () => {
  it('grams / ml as kg / litres, pieces as they are', () => {
    expect(bigQtyText(1500, 'g')).toBe('1.5');
    expect(bigQtyText(800, 'ml')).toBe('0.8');
    expect(bigQtyText(2000, 'g')).toBe('2');
    expect(bigQtyText(1, 'g')).toBe('0.001');
    expect(bigQtyText(12, 'pcs')).toBe('12');
  });
});
