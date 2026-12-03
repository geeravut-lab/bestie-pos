import { describe, expect, it } from 'vitest';
import {
  consumption,
  costedItems,
  explode,
  perPortion,
  setCost,
  withHidden,
  costedQty,
  dishCost,
  fifoTake,
  lotsOnHand,
  packReceipt,
  parseRecipeLines,
  parseStockItems,
  parseStockLots,
  parseStockPacks,
  shelfQty,
  whereUsed,
  yieldFromTest,
} from './stock';

describe('goods in by pack (restaurant plan round 1a)', () => {
  it('2 bags of 2 kg for 480.00 is 4,000 g at 120.00 per kg (0.12 baht per gram)', () => {
    expect(packReceipt(2000, 2, 48000)).toEqual({ quantity: 4000, costPer1000: 12000 });
  });
  it('rounds the cost half up, like the database', () => {
    // 3 packs of 700 ml for 100.00 = 2,100 ml → 10,000 × 1,000 ÷ 2,100 = 4,761.9 → 4,762
    expect(packReceipt(700, 3, 10000)).toEqual({ quantity: 2100, costPer1000: 4762 });
  });
  it('refuses nothing, fractions and negative money', () => {
    expect(packReceipt(2000, 0, 100)).toBeNull();
    expect(packReceipt(2000, 1.5, 100)).toBeNull();
    expect(packReceipt(2000, 1, -1)).toBeNull();
  });
});

describe('FIFO lots', () => {
  const lots = [
    { id: 'b', receivedAt: '2026-12-02T08:00:00Z', qtyLeft: 1000, costPer1000: 15000 },
    { id: 'a', receivedAt: '2026-12-01T08:00:00Z', qtyLeft: 4000, costPer1000: 12000 },
  ];
  it('takes the oldest lot first, then the next, and costs a shortfall at the latest price', () => {
    const r = fifoTake(lots, 6000, 15000);
    expect(r.uses).toEqual([
      { lotId: 'a', qty: 4000, costPer1000: 12000 },
      { lotId: 'b', qty: 1000, costPer1000: 15000 },
      { lotId: null, qty: 1000, costPer1000: 15000 },
    ]);
    expect(r.cost).toBe(78000); // the same 780.00 the SQL test checks
  });
  it('values what is on hand at the lots, weighted', () => {
    expect(lotsOnHand(lots)).toEqual({ qty: 5000, value: 63000, costPer1000: 12600 });
    expect(lotsOnHand([{ qtyLeft: 0, costPer1000: 9 }]).costPer1000).toBeNull();
  });
});

describe('yield', () => {
  it('a recipe uses usable grams; the shelf loses usable ÷ yield', () => {
    expect(shelfQty(4500, 7500)).toBe(6000);
    expect(shelfQty(100, 3000)).toBe(333); // 333.3 → 333
    expect(shelfQty(100, null)).toBe(100);
  });
  it('the reused trim is not charged to the dish', () => {
    expect(costedQty(150, 7500, 1000)).toBeCloseTo(176.47, 2);
    expect(costedQty(150, 10000, 500)).toBe(150); // capped at 100 %
  });
  it('a yield test of 1,000 g → 750 g usable + 100 g reused is 75 % and 10 %', () => {
    expect(yieldFromTest(1000, 750, 100)).toEqual({ yieldBps: 7500, reuseBps: 1000 });
    expect(yieldFromTest(1000, 800, 300)).toBeNull();
  });
  it('plate cost applies yield and reuse (150 g fried chicken at 140.00 / kg = 24.71)', () => {
    const r = dishCost(
      [{ itemId: 'chk', quantity: 150 }],
      [{ id: 'chk', costPer1000: 14000, yieldBps: 7500, reuseBps: 1000 }],
    );
    expect(r.cost).toBe(2471);
  });
  it('a recipe line may override the item yield', () => {
    const r = dishCost(
      [{ itemId: 'basil', quantity: 50, yieldBps: 5000 }],
      [{ id: 'basil', costPer1000: 6000, yieldBps: 10000 }],
    );
    expect(r.cost).toBe(600); // 100 g at 60.00 / kg
  });
  it('sales use up usable ÷ yield, like the paid-bill trigger', () => {
    const recipes = [{ menuItemId: 'fried', itemId: 'chk', quantity: 150 }];
    const used = consumption(
      [{ menuItemId: 'fried', quantity: 30 }],
      recipes,
      [],
      [{ id: 'chk', yieldBps: 7500 }],
    );
    expect(used.get('chk')).toBe(6000);
  });
});

describe('where used and parsing', () => {
  it('lists the dishes and options that use an ingredient', () => {
    const recipes = [
      { menuItemId: 'tomyum', itemId: 'galangal', quantity: 10 },
      { menuItemId: 'tomkha', itemId: 'galangal', quantity: 15 },
      { menuItemId: 'tomkha', itemId: 'milk', quantity: 100 },
    ];
    const r = whereUsed('galangal', recipes, [
      { optionId: 'extra', itemId: 'galangal', quantity: 5, insteadOf: null },
    ]);
    expect(r.dishes.map((d) => d.menuItemId)).toEqual(['tomyum', 'tomkha']);
    expect(r.options).toEqual(['extra']);
  });
  it('reads yield, packs and lots from database rows', () => {
    const [it] = parseStockItems([
      {
        id: 'i',
        name: { th: 'ไก่' },
        unit: 'g',
        quantity: 1,
        cost_per_1000: 1,
        low_at: 0,
        yield_bps: 7500,
        reuse_bps: 1000,
        price_alert_bps: 0,
      },
    ]);
    expect(it).toMatchObject({ yieldBps: 7500, reuseBps: 1000, priceAlertBps: 0 });
    const [old] = parseStockItems([{ id: 'j', name: { th: 'x' }, unit: 'g' }]);
    expect(old).toMatchObject({ yieldBps: 10000, reuseBps: 0, priceAlertBps: 1000 });
    expect(
      parseRecipeLines([{ menu_item_id: 'm', item_id: 'i', quantity: 5, yield_bps: 5000 }])[0]
        ?.yieldBps,
    ).toBe(5000);
    expect(
      parseStockPacks([{ id: 'p', item_id: 'i', name: 'ถุง 2 กก.', qty: 2000 }])[0],
    ).toMatchObject({ qty: 2000, active: true });
    expect(
      parseStockLots([
        {
          id: 'l',
          item_id: 'i',
          qty_in: 4000,
          qty_left: 10,
          cost_per_1000: 12000,
          received_at: 'x',
        },
      ])[0],
    ).toMatchObject({ qtyLeft: 10 });
  });
});

describe('prep items, sets and hidden cost (round 1b)', () => {
  const items = [
    { id: 'sauce', costPer1000: 4000, yieldBps: 10000, reuseBps: 0, kind: 'raw' as const },
    { id: 'chili', costPer1000: 20000, yieldBps: 10000, reuseBps: 0, kind: 'raw' as const },
    { id: 'lime', costPer1000: 300000, yieldBps: 10000, reuseBps: 0, kind: 'raw' as const },
    {
      id: 'npp',
      costPer1000: 0,
      yieldBps: 10000,
      reuseBps: 0,
      kind: 'prep' as const,
      prepMode: 'simple' as const,
      batchQty: 1000,
    },
    { id: 'tea', costPer1000: 50000, yieldBps: 10000, reuseBps: 0, kind: 'raw' as const },
  ].map((i) => ({
    name: { th: i.id },
    barcode: null,
    unit: 'g' as const,
    quantity: 0,
    lowAt: 0,
    active: true,
    priceAlertBps: 0,
    ...i,
  }));
  const prep = [
    { prepItemId: 'npp', itemId: 'sauce', quantity: 800 },
    { prepItemId: 'npp', itemId: 'chili', quantity: 100 },
    { prepItemId: 'npp', itemId: 'lime', quantity: 10 },
  ];
  it('a prep made to order costs what its ingredients cost per unit it makes (82.00 per litre, like the SQL test)', () => {
    expect(costedItems(items, [], prep).find((i) => i.id === 'npp')?.costPer1000).toBe(8200);
  });
  it('300 ml of the prep become 240 ml sauce, 30 g chilli and 3 limes', () => {
    const e = explode('npp', 300, items, prep);
    expect([...e.entries()].map(([k, v]) => [k, Math.round(v)])).toEqual([
      ['sauce', 240],
      ['chili', 30],
      ['lime', 3],
    ]);
  });
  it('a set costs its own recipe plus its parts; 5 % hidden on top', () => {
    const recipes = [
      { menuItemId: 'rice', itemId: 'npp', quantity: 30 },
      { menuItemId: 'teaDrink', itemId: 'tea', quantity: 10 },
    ];
    const parts = [
      { setItemId: 'lunch', partItemId: 'rice', quantity: 1 },
      { setItemId: 'lunch', partItemId: 'teaDrink', quantity: 1 },
    ];
    const c = setCost('lunch', recipes, parts, costedItems(items, [], prep));
    expect(c.cost).toBe(746);
    expect(withHidden(c.cost, 500)).toBe(783);
  });
  it('frying oil per portion: 5 l per change fries 200 portions → 25 ml', () => {
    expect(perPortion(5000, 200)).toBe(25);
    expect(perPortion(0, 10)).toBeNull();
  });
});
