import { describe, expect, it } from 'vitest';
import { expenseOnDay, incentiveCsv, parseExpenses, parseIncentive, parsePnl } from './pnl';

const base = {
  onDate: null,
  fromDate: '2026-01-01',
  toDate: null,
  active: true,
  amount: null,
  bps: null,
};

describe('expense drivers (the same rules as the database)', () => {
  it('a monthly amount spreads over its month to the satang', () => {
    let total = 0;
    for (let d = 1; d <= 28; d++)
      total += expenseOnDay(
        { ...base, driver: 'monthly', amount: 3_000_000 },
        `2026-02-${String(d).padStart(2, '0')}`,
        { sales: 0, purchases: 0, heads: 0 },
      );
    expect(total).toBe(3_000_000);
  });
  it('per head, a share of sales or purchases, a one-off', () => {
    const ctx = { sales: 100_000, purchases: 40_000, heads: 3 };
    expect(expenseOnDay({ ...base, driver: 'per_head', amount: 5000 }, '2026-12-04', ctx)).toBe(
      15_000,
    );
    expect(expenseOnDay({ ...base, driver: 'pct_sales', bps: 200 }, '2026-12-04', ctx)).toBe(2000);
    expect(expenseOnDay({ ...base, driver: 'pct_purchases', bps: 40 }, '2026-12-04', ctx)).toBe(
      160,
    );
    expect(
      expenseOnDay(
        { ...base, driver: 'one_off', amount: 150_000, onDate: '2026-12-04' },
        '2026-12-04',
        ctx,
      ),
    ).toBe(150_000);
    expect(
      expenseOnDay(
        { ...base, driver: 'one_off', amount: 150_000, onDate: '2026-12-04' },
        '2026-12-05',
        ctx,
      ),
    ).toBe(0);
  });
  it('nothing outside its dates or when switched off', () => {
    const ctx = { sales: 0, purchases: 0, heads: 1 };
    expect(
      expenseOnDay(
        { ...base, driver: 'per_head', amount: 5000, fromDate: '2026-12-05' },
        '2026-12-04',
        ctx,
      ),
    ).toBe(0);
    expect(
      expenseOnDay(
        { ...base, driver: 'per_head', amount: 5000, toDate: '2026-12-03' },
        '2026-12-04',
        ctx,
      ),
    ).toBe(0);
    expect(
      expenseOnDay({ ...base, driver: 'per_head', amount: 5000, active: false }, '2026-12-04', ctx),
    ).toBe(0);
  });
});

describe('reading the P&L and the incentive', () => {
  it('reads a day and its flags', () => {
    const r = parsePnl({
      settings: { food_cost_target_bps: 3200, win_rule: 'food_cost' },
      days: [
        {
          day: '2026-12-04',
          sales: '100000',
          food_cost: 30000,
          net: -5000,
          flags: ['loss'],
          win: false,
          by_category: { rent: 9677, bogus: 1 },
        },
      ],
      totals: { sales: 100000 },
    });
    expect(r?.settings.foodCostTargetBps).toBe(3200);
    expect(r?.settings.winRule).toBe('food_cost');
    expect(r?.days[0]).toMatchObject({
      sales: 100000,
      foodCost: 30000,
      net: -5000,
      flags: ['loss'],
      byCategory: { rent: 9677 },
    });
    expect(parsePnl(null)).toBeNull();
  });
  it('keeps only expenses with a known driver', () => {
    expect(
      parseExpenses([
        { id: 'a', name: 'Rent', driver: 'monthly', amount: 1, category: 'rent' },
        { id: 'b', driver: 'weekly' },
      ]),
    ).toHaveLength(1);
  });
  it('writes the payroll file', () => {
    const m = parseIncentive({
      month: '2026-11',
      pool: 50000,
      shares: [{ staff_id: 's', name: 'Noi', days: 3, amount: 16667 }],
    })!;
    expect(incentiveCsv(m, ['Month', 'Name', 'Days', 'Amount'])).toContain('2026-11,Noi,3,166.67');
  });
});
