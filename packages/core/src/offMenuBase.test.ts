import { describe, expect, it } from 'vitest';
import {
  offMenuBaseFrom,
  offMenuBaseToRow,
  parseOffMenuBase,
  recipeByItem,
  swappedCost,
  swappedRecipe,
  validOffMenuBase,
} from './offMenuBase';
import type { BaseRecipeLine, OffMenuBase } from './offMenuBase';
import { eventMenuDraftFromLines, eventMenuRows, parseEventMenuDraft } from './eventMenuDraft';
import { parseEventSlots, slotSeatsLeft } from './events';
import { addOffMenuLine, lineToRow, newOrder, OrderError, rowsToOrder } from './orders';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DISH = id(1);
const BEEF = id(11);
const BASIL = id(12);
const CHICKEN = id(13);
const EGG = id(14);
const recipe: BaseRecipeLine[] = [
  { itemId: BEEF, qty: 150, yieldBps: 8000 },
  { itemId: BASIL, qty: 10, yieldBps: null },
];
const change: OffMenuBase = {
  itemId: DISH,
  swaps: [{ from: BEEF, to: CHICKEN, qty: 160 }],
  add: [{ itemId: EGG, qty: 1 }],
  remove: [BASIL],
};

describe('a base dish with swapped ingredients', () => {
  it('applies swaps, removals and additions like the database', () => {
    expect(swappedRecipe(recipe, change)).toEqual([
      { itemId: CHICKEN, qty: 160, yieldBps: null },
      { itemId: EGG, qty: 1, yieldBps: null },
    ]);
    // a swap without a quantity keeps the old one; the swapped item uses its own yield
    expect(
      swappedRecipe(recipe, { swaps: [{ from: BEEF, to: CHICKEN }], add: [], remove: [] }),
    ).toEqual([
      { itemId: CHICKEN, qty: 150, yieldBps: null },
      { itemId: BASIL, qty: 10, yieldBps: null },
    ]);
    // removing wins over swapping; nothing changed = the recipe as it is
    expect(
      swappedRecipe(recipe, { swaps: [{ from: BASIL, to: EGG }], add: [], remove: [BASIL] }),
    ).toEqual([{ itemId: BEEF, qty: 150, yieldBps: 8000 }]);
    expect(swappedRecipe(recipe, { swaps: [], add: [], remove: [] })).toEqual(recipe);
  });

  it('costs one unit from the lots like menu_item_cost (usable ÷ (yield + reused trim))', () => {
    const costs: Record<string, { costPer1000: number; yieldBps: number; reuseBps?: number }> = {
      [CHICKEN]: { costPer1000: 50_000, yieldBps: 10_000 },
      [EGG]: { costPer1000: 500_000, yieldBps: 10_000 },
      [BEEF]: { costPer1000: 100_000, yieldBps: 10_000, reuseBps: 1000 },
      [BASIL]: { costPer1000: 20_000, yieldBps: 10_000 },
    };
    const get = (i: string) => costs[i] ?? null;
    expect(swappedCost(swappedRecipe(recipe, change), get)).toBe(8000 + 500);
    // beef at an 80 % yield on the line + 10 % reused trim → 150 ÷ 0.9 × 100 = 16,666.67
    expect(swappedCost(recipe, get)).toBeCloseTo((150 / 0.9) * 100 + 200, 6);
    expect(swappedCost([], get)).toBeNull();
    expect(swappedCost([{ itemId: id(99), qty: 1, yieldBps: null }], get)).toBeNull();
  });

  it('has the closed shape the database checks', () => {
    expect(validOffMenuBase(change)).toBe(true);
    expect(validOffMenuBase({ ...change, itemId: 'nope' })).toBe(false);
    expect(validOffMenuBase({ ...change, swaps: [{ from: BEEF, to: BEEF }] })).toBe(false);
    expect(
      validOffMenuBase({
        ...change,
        swaps: [
          { from: BEEF, to: CHICKEN },
          { from: BEEF, to: EGG },
        ],
      }),
    ).toBe(false);
    expect(validOffMenuBase({ ...change, swaps: [{ from: BEEF, to: CHICKEN, qty: 0 }] })).toBe(
      false,
    );
    expect(validOffMenuBase({ ...change, swaps: [{ from: BEEF, to: CHICKEN, qty: 1.5 }] })).toBe(
      false,
    );
    expect(validOffMenuBase({ ...change, add: [{ itemId: EGG, qty: 100_000_001 }] })).toBe(false);
    expect(
      validOffMenuBase({ ...change, remove: Array.from({ length: 31 }, (_, i) => id(i)) }),
    ).toBe(false);
  });

  it('travels with the line to the server and back, only when set', () => {
    const o = addOffMenuLine(
      newOrder({
        id: 'o1',
        orgId: 'org',
        storeId: 'st',
        number: 'A001',
        channel: 'dine-in',
        tableId: null,
        now: 0,
      }),
      {
        lineId: 'l1',
        name: 'special',
        unitPrice: 25000,
        quantity: 1,
        station: 'kitchen',
        base: change,
      },
    );
    const row = lineToRow(o, o.lines[0]!);
    expect(row.offmenu_base).toEqual({
      item_id: DISH,
      swaps: [{ from: BEEF, to: CHICKEN, qty: 160 }],
      add: [{ item_id: EGG, qty: 1 }],
      remove: [BASIL],
    });
    expect(offMenuBaseToRow({ itemId: DISH, swaps: [], add: [], remove: [] })).toEqual({
      item_id: DISH,
    });
    const back = rowsToOrder(
      {
        id: 'o1',
        org_id: 'org',
        store_id: 'st',
        number: 'A001',
        business_date: '2026-12-04',
        channel: 'dine-in',
        status: 'open',
      },
      [{ ...row, offmenu_approved_by: 'mgr' }],
    );
    expect(back?.lines[0]?.offMenuBase).toEqual(change);
    expect(back?.lines[0]?.offMenuApprovedBy).toBe('mgr');
    expect(parseOffMenuBase({ item_id: DISH, swaps: [{ from: BEEF, to: BEEF }] })).toBeNull();
    expect(parseOffMenuBase('x')).toBeNull();
    const plain = addOffMenuLine(o, {
      lineId: 'l2',
      name: 'x',
      unitPrice: 1,
      quantity: 1,
      station: null,
    });
    expect('offmenu_base' in lineToRow(plain, plain.lines[1]!)).toBe(false);
    expect(() =>
      addOffMenuLine(o, {
        lineId: 'l3',
        name: 'x',
        unitPrice: 1,
        quantity: 1,
        station: null,
        base: { ...change, itemId: 'x' },
      }),
    ).toThrow(OrderError);
  });
});

describe('the screen choices become the stored change', () => {
  const twice: BaseRecipeLine[] = [...recipe, { itemId: BEEF, qty: 50, yieldBps: null }];
  it('writes only what changed and always means what the screen showed', () => {
    expect(offMenuBaseFrom(DISH, recipe, {}, [])).toEqual({
      itemId: DISH,
      swaps: [],
      add: [],
      remove: [],
    });
    const b = offMenuBaseFrom(
      DISH,
      recipe,
      { [BEEF]: { to: CHICKEN, qty: 160 }, [BASIL]: { to: 'out', qty: 10 } },
      [{ itemId: EGG, qty: 1 }],
    );
    expect(b).toEqual(change);
    // the same item with another amount = leave out + add
    expect(offMenuBaseFrom(DISH, recipe, { [BASIL]: { to: 'keep', qty: 20 } }, [])).toMatchObject({
      remove: [BASIL],
      add: [{ itemId: BASIL, qty: 20 }],
    });
    // an item on two recipe lines: a swap with the same total keeps each line; another amount is leave out + add
    expect(recipeByItem(twice)).toEqual([
      { itemId: BEEF, qty: 200 },
      { itemId: BASIL, qty: 10 },
    ]);
    expect(offMenuBaseFrom(DISH, twice, { [BEEF]: { to: CHICKEN, qty: 200 } }, []).swaps).toEqual([
      { from: BEEF, to: CHICKEN },
    ]);
    const b2 = offMenuBaseFrom(DISH, twice, { [BEEF]: { to: CHICKEN, qty: 180 } }, []);
    expect(swappedRecipe(twice, b2)).toEqual([
      { itemId: BASIL, qty: 10, yieldBps: null },
      { itemId: CHICKEN, qty: 180, yieldBps: null },
    ]);
  });
});

describe('an event menu drafted by AI', () => {
  it('keeps only courses and dish names, with whole portions', () => {
    const d = parseEventMenuDraft(
      'here {"courses":[{"course":" Starter ","dishes":[{"name":"Tuna  tartare","portions":12,"price":900},{"name":""}]},{"dishes":[{"name":"Bread","portions":0}]},"x"]}',
    );
    expect(d).toEqual({
      lines: [
        { course: 'Starter', name: 'Tuna tartare', portions: 12 },
        { course: null, name: 'Bread', portions: null },
      ],
    });
    expect(parseEventMenuDraft('nothing')).toBeNull();
    expect(parseEventMenuDraft('{bad json')).toBeNull();
    const many = {
      courses: [{ course: 'A', dishes: Array.from({ length: 80 }, (_, i) => ({ name: `d${i}` })) }],
    };
    expect(parseEventMenuDraft(JSON.stringify(many))?.lines).toHaveLength(60);
    expect(
      eventMenuDraftFromLines([{ course: 'Main', name: ' Wagyu ', portions: 3 }, { name: 5 }]),
    ).toEqual({
      lines: [{ course: 'Main', name: 'Wagyu', portions: 3 }],
    });
    expect(eventMenuDraftFromLines('x')).toBeNull();
  });

  it('matches names to the shop menu, the most specific first', () => {
    const menu = [
      { id: 'm1', name: { th: 'ข้าวเหนียว' } },
      { id: 'm2', name: { th: 'ข้าวเหนียวมะม่วง', en: 'Mango sticky rice' } },
      { id: 'm3', name: { th: 'สเต็ก', en: 'Wagyu steak' } },
    ];
    const rows = eventMenuRows(
      {
        lines: [
          { course: 'Dessert', name: 'mango sticky rice', portions: null },
          { course: 'Dessert', name: 'ข้าวเหนียวมะม่วงพิเศษ', portions: null },
          { course: 'Main', name: 'Wagyu steak', portions: 10 },
          { course: null, name: 'Caviar', portions: null },
        ],
      },
      menu,
    );
    expect(rows.map((r) => r.menuItemId)).toEqual(['m2', 'm2', 'm3', null]);
  });
});

describe('an event linked to a tour slot', () => {
  it('reads the slot list leniently', () => {
    const s = parseEventSlots({
      enabled: true,
      linked: {
        id: 's1',
        title: { th: 'เชฟ', en: 'Chef' },
        starts_at: '2026-12-07T12:00:00Z',
        capacity: 12,
        price: 250000,
        status: 'open',
        seats: 5,
        bookings: 2,
        deposits: '150000',
        paid_bills: 1,
      },
      choices: [{ id: 's2', title: null }, 'x'],
    });
    expect(s.enabled).toBe(true);
    expect(s.linked).toMatchObject({
      id: 's1',
      title: { th: 'เชฟ', en: 'Chef' },
      seats: 5,
      deposits: 150000,
      paidBills: 1,
    });
    expect(s.choices).toEqual([
      expect.objectContaining({ id: 's2', title: { th: '' }, status: 'open' }),
    ]);
    expect(slotSeatsLeft(s.linked!)).toBe(7);
    expect(slotSeatsLeft({ capacity: 2, seats: 3 })).toBe(0);
    expect(parseEventSlots(null)).toEqual({ enabled: false, linked: null, choices: [] });
  });
});
