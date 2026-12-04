import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INCENTIVE_GATES,
  effectiveHourlyCost,
  expenseOnDay,
  hoursAndMinutes,
  incentiveCsv,
  labourCostOf,
  parseLabourCostSetup,
  parsePnlSettings,
  parseExpenses,
  parseIncentive,
  parseIncentiveGates,
  parseMyIncentive,
  parsePnl,
} from './pnl';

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

describe('comps, gates and the staff view (migration 107)', () => {
  it('reads the comps line by known reasons and why a day did not win', () => {
    const r = parsePnl({
      gates: { food_cost_floor_bps: 1500, feedback_cap_bps: null, freeze_days: 2 },
      days: [
        {
          day: '2026-12-03',
          sales: 100000,
          comps: 60000,
          comps_by_reason: { marketing: 40000, staff_meal: 20000, bogus: 5 },
          win: false,
          win_misses: ['food_cost_below_floor', 'unknown_code'],
        },
      ],
    })!;
    expect(r.gates).toEqual({ foodCostFloorBps: 1500, feedbackCapBps: null, freezeDays: 2 });
    expect(r.days[0]).toMatchObject({
      comps: 60000,
      compsByReason: { marketing: 40000, staff_meal: 20000 },
      winMisses: ['food_cost_below_floor'],
    });
  });
  it('defaults the gates when a shop has none (only the 2-day cut-off)', () => {
    expect(parseIncentiveGates(null)).toEqual(DEFAULT_INCENTIVE_GATES);
    expect(DEFAULT_INCENTIVE_GATES).toEqual({
      foodCostFloorBps: null,
      feedbackCapBps: null,
      freezeDays: 2,
    });
  });
  it('reads a held pool, the feedback share and the days changed after the cut-off', () => {
    const m = parseIncentive({
      month: '2026-11',
      pool: 0,
      pool_earned: 50000,
      released: false,
      feedback: { total: 4, low: 2, share_bps: 5000, cap_bps: 2000 },
      changed_days: [{ day: '2026-11-03', frozen_win: true, live_win: false }],
      frozen_days: 30,
    })!;
    expect(m).toMatchObject({ pool: 0, poolEarned: 50000, released: false, frozenDays: 30 });
    expect(m.feedback).toEqual({ total: 4, low: 2, shareBps: 5000, capBps: 2000 });
    expect(m.changedDays).toEqual([{ day: '2026-11-03', frozenWin: true, liveWin: false }]);
    // an answer from before migration 107 still reads as released, earned = pool
    expect(parseIncentive({ month: '2026-10', pool: 500 })).toMatchObject({
      released: true,
      poolEarned: 500,
      changedDays: [],
    });
  });
  it('reads what a staff member sees, and nothing when the shop has no pool', () => {
    expect(parseMyIncentive({ set_up: false })).toEqual({ setUp: false });
    expect(parseMyIncentive('x')).toBeNull();
    const m = parseMyIncentive({
      set_up: true,
      month: '2026-12',
      per_day: 50000,
      pool: 150000,
      pool_earned: 150000,
      released: true,
      wins: 3,
      days: 3,
      last_day: { day: '2026-12-03', win: false, misses: ['food_cost_high'] },
      my_days: 2,
      days_total: 6,
      my_share: 50000,
      open_shift: true,
      provisional: true,
    });
    expect(m).toMatchObject({
      setUp: true,
      wins: 3,
      myShare: 50000,
      provisional: true,
      lastDay: { day: '2026-12-03', win: false, misses: ['food_cost_high'] },
    });
  });
});

describe('labour from hours (migration 114)', () => {
  it('reads the labour line of a day, and zeros when the database predates it', () => {
    const r = parsePnl({
      days: [
        {
          day: '2026-12-01',
          sales: 100000,
          labour: 80000,
          labour_on: true,
          labour_hours_cost: 80000,
          labour_minutes: 450,
          labour_unpriced_minutes: 90,
          net: -80000,
        },
        { day: '2026-12-02', sales: 0, net: 0 },
      ],
      settings: { labour_from_hours: true },
      totals: { labour: 80000 },
    })!;
    expect(r.days[0]).toMatchObject({
      labour: 80000,
      labourOn: true,
      labourHoursCost: 80000,
      labourMinutes: 450,
      labourUnpricedMinutes: 90,
    });
    expect(r.days[1]).toMatchObject({ labour: 0, labourOn: false, labourMinutes: 0 });
    expect(r.settings.labourFromHours).toBe(true);
    expect(parsePnlSettings({}).labourFromHours).toBe(false);
    expect(r.totals.labour).toBe(80000);
  });
  it('reads the setup and picks the person’s rate before the role’s', () => {
    const s = parseLabourCostSetup({
      labour_from_hours: false,
      can_edit: true,
      staff: [
        { staff_id: 'a', name: 'Ann', role_id: 'r1', hourly_cost: 15000, role_hourly_cost: 10000 },
        { staff_id: 'b', name: 'Ben', role_id: 'r2', hourly_cost: null, role_hourly_cost: 10000 },
        { staff_id: 'c', name: 'Cat', role_id: 'r3', hourly_cost: null, role_hourly_cost: null },
        { name: 'no id' },
      ],
    })!;
    expect(s.canEdit).toBe(true);
    expect(s.staff).toHaveLength(3);
    expect(s.staff.map(effectiveHourlyCost)).toEqual([15000, 10000, null]);
    expect(parseLabourCostSetup(null)).toBeNull();
    expect(parseLabourCostSetup({})).toEqual({ labourFromHours: false, canEdit: false, staff: [] });
  });
  it('costs seconds half up and splits minutes into hours', () => {
    expect(labourCostOf(4 * 3600, 15000)).toBe(60000);
    expect(labourCostOf(90 * 60, 10001)).toBe(15002); // 15001.5 → half up
    expect(labourCostOf(-5, 10000)).toBe(0);
    expect(hoursAndMinutes(450)).toEqual({ h: 7, m: 30 });
    expect(hoursAndMinutes(59.6)).toEqual({ h: 1, m: 0 });
  });
});
