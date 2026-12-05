import { describe, expect, it } from 'vitest';
import { fifoOrder, lotRef, lotReport, lotTotals, lotUseGroup } from './lotReport';
import { parseStockLots } from './stock';
import type { StockLot } from './stock';

const lot = (
  id: string,
  itemId: string,
  receivedAt: string,
  qtyIn: number,
  cost: number,
  more: Partial<StockLot> = {},
): StockLot => ({
  id,
  itemId,
  source: 'receive',
  receivedAt,
  qtyIn,
  qtyLeft: qtyIn,
  costPer1000: cost,
  expiresOn: null,
  packId: null,
  supplierId: null,
  ...more,
});

// shrimp: 1 kg at 380 baht/kg on 1 Dec, 1 kg at 420 baht/kg on 3 Dec
const a = lot(
  'aaaaaaaa-1111-4111-8111-111111111111',
  'shrimp',
  '2026-12-01T03:00:00Z',
  1000,
  38000,
  { expiresOn: '2026-12-04' },
);
const b = lot(
  'bbbbbbbb-2222-4222-8222-222222222222',
  'shrimp',
  '2026-12-03T03:00:00Z',
  1000,
  42000,
  { code: 'SUP-77' },
);
const uses = [
  { lotId: a.id, qty: 600, at: '2026-12-02T05:00:00Z', kind: 'sale' },
  { lotId: a.id, qty: 100, at: '2026-12-02T09:00:00Z', kind: 'waste' },
  { lotId: a.id, qty: 300, at: '2026-12-03T05:00:00Z', kind: 'sale' },
  { lotId: b.id, qty: 250, at: '2026-12-03T06:00:00Z', kind: 'issue' },
];

describe('lotReport', () => {
  it('shows each lot with where its quantity went and what is left at its own cost', () => {
    const rows = lotReport([b, a], uses, '2026-12-03T10:00:00Z', { includeEmpty: true });
    expect(rows.map((r) => r.lot.id)).toEqual([a.id, b.id]); // oldest first
    expect(rows[0]).toMatchObject({
      usedTotal: 1000,
      left: 0,
      value: 0,
      daysOnHand: 2,
      daysToExpiry: 1,
    });
    expect(rows[0]!.used).toMatchObject({ sale: 900, waste: 100 });
    expect(rows[1]).toMatchObject({ usedTotal: 250, left: 750, value: 31500, daysToExpiry: null });
    expect(rows[1]!.used.issue).toBe(250);
  });

  it('goes back in time: a past moment ignores later lots and uses', () => {
    const rows = lotReport([a, b], uses, '2026-12-02T06:00:00Z');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ left: 400, value: 15200 });
  });

  it('leaves empty lots out unless asked, and adds up', () => {
    const rows = lotReport([a, b], uses, '2026-12-03T10:00:00Z');
    expect(rows.map((r) => r.lot.id)).toEqual([b.id]);
    expect(lotTotals(rows)).toEqual({ lots: 1, left: 750, value: 31500 });
  });

  it('groups move kinds for people', () => {
    expect(lotUseGroup('sale')).toBe('sale');
    expect(lotUseGroup('issue')).toBe('issue');
    expect(lotUseGroup('use')).toBe('issue');
    expect(lotUseGroup('transfer_out')).toBe('transfer');
    expect(lotUseGroup('production_use')).toBe('production');
    expect(lotUseGroup('count')).toBe('count');
    expect(lotUseGroup('something')).toBe('other');
  });
});

describe('lotRef and fifoOrder', () => {
  it('uses the typed lot code, else a short reference from the id', () => {
    expect(lotRef(b)).toBe('SUP-77');
    expect(lotRef(a)).toBe('L-AAAAAAAA');
    expect(lotRef({ id: a.id, code: '  ' })).toBe('L-AAAAAAAA');
  });
  it('numbers the lots still holding stock, oldest first, per item', () => {
    const c = lot('cccccccc-3333-4333-8333-333333333333', 'milk', '2026-12-02T00:00:00Z', 500, 100);
    const order = fifoOrder([
      b,
      { ...a, qtyLeft: 0 },
      c,
      lot('dddddddd-4444-4444-8444-444444444444', 'shrimp', '2026-12-04T00:00:00Z', 10, 1),
    ]);
    expect(order.get(b.id)).toBe(1);
    expect(order.get(a.id)).toBeUndefined();
    expect(order.get('dddddddd-4444-4444-8444-444444444444')).toBe(2);
    expect(order.get(c.id)).toBe(1);
  });
  it('parses the lot code', () => {
    expect(parseStockLots([{ id: 'x', item_id: 'y', code: ' L9 ' }])[0]!.code).toBe('L9');
    expect(parseStockLots([{ id: 'x', item_id: 'y' }])[0]!.code).toBeNull();
  });
});
