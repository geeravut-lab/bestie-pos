import { describe, expect, it } from 'vitest';
import {
  countOver,
  countTotal,
  expiryLevel,
  monthBack,
  parseCountPlans,
  parseExpiring,
  parseMonthReport,
  planDue,
  planItems,
} from './stockOps';
import type { CountPlan } from './stockOps';

const plan = (o: Partial<CountPlan>): CountPlan => ({
  id: 'p',
  placeId: null,
  name: 'x',
  frequency: 'daily',
  weekday: null,
  monthDay: null,
  itemIds: [],
  blind: false,
  active: true,
  ...o,
});

describe('counting', () => {
  it('adds packs, loose units and a weighed part container', () => {
    expect(countTotal({ packs: 3, packQty: 1000, loose: 250 })).toBe(3250);
    // a bottle of fish sauce weighed at 620 g, the empty bottle is 180 g
    expect(countTotal({ loose: 0, gross: 620, tare: 180 })).toBe(440);
    expect(countTotal({ gross: 100, tare: 180 })).toBeNull();
    expect(countTotal({ packs: 1.5, packQty: 10 })).toBeNull();
    expect(countTotal({})).toBe(0);
  });

  it('uses the same tolerance rule as the database', () => {
    expect(countOver(1000, 960, 500)).toBe(false); // 4 % off, 5 % allowed
    expect(countOver(1000, 940, 500)).toBe(true);
    expect(countOver(1000, 0, null)).toBe(false); // not checked
    expect(countOver(0, 10, 500)).toBe(true); // nothing expected
    expect(countOver(5, 5, 0)).toBe(false);
  });
});

describe('count plans', () => {
  it('daily is due until today has a count', () => {
    expect(planDue(plan({}), null, '2026-12-04')).toBe(true);
    expect(planDue(plan({}), '2026-12-04T09:00:00Z', '2026-12-04')).toBe(false);
    expect(planDue(plan({ active: false }), null, '2026-12-04')).toBe(false);
  });

  it('weekly is due on its weekday, or when a week was missed', () => {
    // 2026-12-04 is a Friday (5)
    expect(planDue(plan({ frequency: 'weekly', weekday: 5 }), null, '2026-12-04')).toBe(true);
    expect(planDue(plan({ frequency: 'weekly', weekday: 1 }), '2026-11-30', '2026-12-04')).toBe(
      false,
    );
    expect(planDue(plan({ frequency: 'weekly', weekday: 1 }), '2026-11-23', '2026-12-04')).toBe(
      true,
    );
  });

  it('monthly is due from its day until it is counted', () => {
    const m = plan({ frequency: 'monthly', monthDay: 1 });
    expect(planDue(m, '2026-11-30', '2026-12-04')).toBe(true);
    expect(planDue(m, '2026-12-01', '2026-12-04')).toBe(false);
    expect(planDue(plan({ frequency: 'monthly', monthDay: 10 }), null, '2026-12-04')).toBe(false);
  });

  it('counts its own items, never a prep made to order', () => {
    const items = [
      { id: 'a', active: true },
      { id: 'b', active: true, kind: 'prep', prepMode: 'simple' },
      { id: 'c', active: false },
    ];
    expect(planItems(plan({}), items).map((i) => i.id)).toEqual(['a']);
    expect(planItems(plan({ itemIds: ['b', 'a'] }), items).map((i) => i.id)).toEqual(['a']);
  });

  it('reads plans and drops what it cannot use', () => {
    expect(
      parseCountPlans([
        { id: '1', name: 'Fridge', frequency: 'daily', item_ids: ['a'], blind: true },
        { id: '2', name: 'Bad', frequency: 'hourly' },
      ]),
    ).toEqual([plan({ id: '1', name: 'Fridge', itemIds: ['a'], blind: true })]);
  });
});

describe('expiry and the month', () => {
  it('reads lots about to expire', () => {
    const [l] = parseExpiring([
      {
        lot_id: 'l',
        item_id: 'i',
        name: { th: 'นม' },
        unit: 'ml',
        qty_left: '500',
        value: 3000,
        expires_on: '2026-12-05',
        days_left: 1,
        can_extend: true,
      },
    ]);
    expect(l).toMatchObject({ qtyLeft: 500, daysLeft: 1, canExtend: true, placeId: null });
    expect(expiryLevel(-1)).toBe('expired');
    expect(expiryLevel(0)).toBe('today');
    expect(expiryLevel(3)).toBe('soon');
  });

  it('steps back over the new year', () => {
    expect(monthBack('2026-01-05', 1)).toBe('2025-12');
    expect(monthBack('2026-12-04', 0)).toBe('2026-12');
  });

  it('reads the monthly report', () => {
    const r = parseMonthReport({
      month: '2026-11',
      items: [
        {
          item_id: 'i',
          name: { th: 'เนื้อ' },
          unit: 'g',
          opening_qty: 10,
          in_qty: 5,
          closing_qty: 12,
          usage_value: 300,
        },
      ],
      totals: { closing_value: 900 },
    });
    expect(r?.lines[0]).toMatchObject({
      openingQty: 10,
      inQty: 5,
      closingQty: 12,
      usageValue: 300,
    });
    expect(r?.totals.closingValue).toBe(900);
    expect(parseMonthReport(null)).toBeNull();
  });
});
