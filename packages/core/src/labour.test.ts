import { describe, expect, it } from 'vitest';
import {
  LABOUR_DEFAULTS,
  addDaysIso,
  bkkIso,
  blockHours,
  businessSlot,
  clockOf,
  closeFromInput,
  coverShifts,
  coverage,
  dayShift,
  daySlots,
  forecastDay,
  forecastWeek,
  headcount,
  isoDow,
  labourCost,
  labourCostBps,
  mondayOf,
  parseLabourHistory,
  parseLabourSettings,
  parseStaffingRules,
  plannedHoursByRole,
  plannedPerHour,
  smoothHours,
  suggestedPerHour,
} from './labour';
import type { LabourHistory, StaffingRule } from './labour';

const rule = (o: Partial<StaffingRule> = {}): StaffingRule => ({
  id: 'r',
  roleId: 'waiter',
  billsPerPerson: null,
  salesPerPerson: null,
  minPeople: 0,
  maxPeople: null,
  hourlyCost: null,
  ...o,
});

describe('dates', () => {
  it('knows the ISO weekday, Monday and Bangkok instants', () => {
    expect(isoDow('2026-12-07')).toBe(1);
    expect(isoDow('2026-12-06')).toBe(7);
    expect(mondayOf('2026-12-10')).toBe('2026-12-07');
    expect(mondayOf('2026-12-07')).toBe('2026-12-07');
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(bkkIso('2026-12-07', 9)).toBe('2026-12-07T09:00:00+07:00');
    expect(bkkIso('2026-12-07', 24)).toBe('2026-12-08T00:00:00+07:00');
  });
});

describe('parsers', () => {
  it('falls back to the defaults and reads the rules', () => {
    expect(parseLabourSettings(null)).toEqual(LABOUR_DEFAULTS);
    expect(
      parseLabourSettings({
        weeks: 2,
        open_hour: 9,
        close_hour: 21,
        closed_days: [1, 9],
        min_shift_hours: 3,
        max_shift_hours: 6,
      }),
    ).toEqual({
      weeks: 2,
      openHour: 9,
      closeHour: 21,
      closedDays: [1],
      minShiftHours: 3,
      maxShiftHours: 6,
    });
    expect(
      parseStaffingRules([
        {
          id: 'a',
          role_id: 'w',
          bills_per_person: 10,
          sales_per_person: null,
          min_people: 1,
          max_people: null,
          hourly_cost: '6500',
        },
      ]),
    ).toEqual([
      {
        id: 'a',
        roleId: 'w',
        billsPerPerson: 10,
        salesPerPerson: null,
        minPeople: 1,
        maxPeople: null,
        hourlyCost: 6500,
      },
    ]);
    expect(
      parseLabourHistory({
        weeks: 2,
        days: [{ d: '2026-12-01', dow: 2, sales: 100, bills: 1 }],
        hours: [],
      }).days[0]?.dow,
    ).toBe(2);
  });
});

// two Mondays with sales (one 4,000.00 at noon with 10 bills, one 2,000.00 at noon with 4 bills) and one Tuesday
const history: LabourHistory = {
  weeks: 4,
  from: '2026-11-09',
  to: '2026-12-06',
  days: [
    { d: '2026-11-23', dow: 1, sales: 400_000, bills: 10 },
    { d: '2026-11-30', dow: 1, sales: 200_000, bills: 4 },
    { d: '2026-12-01', dow: 2, sales: 90_000, bills: 3 },
  ],
  hours: [
    { d: '2026-11-23', h: 12, sales: 400_000, bills: 10 },
    { d: '2026-11-30', h: 12, sales: 200_000, bills: 4 },
    { d: '2026-12-01', h: 19, sales: 90_000, bills: 3 },
  ],
};

describe('forecast', () => {
  it('averages the same weekday over the days that had sales only', () => {
    const f = forecastDay(history, 1);
    expect(f.basedOn).toBe(2);
    expect(f.hours[12]).toEqual({ sales: 300_000, bills: 7 });
    expect(forecastDay(history, 3)).toEqual({ hours: expect.any(Array), basedOn: 0 });
  });
  it('smooths within the open hours and keeps their total', () => {
    const v = Array.from({ length: 24 }, (_, h) => (h === 12 ? 400 : 0));
    const s = smoothHours(v, 10, 15);
    expect(s[11]).toBeCloseTo(100);
    expect(s[12]).toBeCloseTo(200);
    expect(s[13]).toBeCloseTo(100);
    expect(s.slice(10, 15).reduce((a, b) => a + b, 0)).toBeCloseTo(400);
    expect(smoothHours([1, 2], 0, 2)).toEqual([1, 2]);
  });
  it('builds the week, empty on closed days', () => {
    const w = forecastWeek(
      history,
      '2026-12-07',
      { ...LABOUR_DEFAULTS, closedDays: [2] },
      { smooth: false },
    );
    expect(w).toHaveLength(7);
    expect(w[0]).toMatchObject({
      date: '2026-12-07',
      dow: 1,
      sales: 300_000,
      bills: 7,
      basedOn: 2,
      closed: false,
    });
    expect(w[1]).toMatchObject({ dow: 2, closed: true, sales: 0, basedOn: 1 });
    const smooth = forecastWeek(history, '2026-12-07', LABOUR_DEFAULTS);
    expect(smooth[0]!.sales).toBe(300_000);
    expect(smooth[0]!.hours[12]!.sales).toBeLessThan(300_000);
  });
});

describe('headcount', () => {
  it('takes the busiest rule, the minimum while open and the maximum', () => {
    const st = { sales: 1_000_000, bills: 21 };
    expect(headcount(st, rule({ billsPerPerson: 10 }), true)).toBe(3);
    expect(headcount({ sales: 0, bills: 20 }, rule({ billsPerPerson: 10 }), true)).toBe(2);
    expect(headcount(st, rule({ salesPerPerson: 300_000 }), true)).toBe(4);
    expect(
      headcount(st, rule({ billsPerPerson: 10, salesPerPerson: 300_000, maxPeople: 3 }), true),
    ).toBe(3);
    expect(headcount({ sales: 0, bills: 0 }, rule({ minPeople: 1 }), true)).toBe(1);
    expect(headcount(st, rule({ minPeople: 1, billsPerPerson: 1 }), false)).toBe(0);
  });
  it('per role and hour, nobody outside the opening hours', () => {
    const w = forecastWeek(history, '2026-12-07', LABOUR_DEFAULTS, { smooth: false });
    const s = suggestedPerHour(w[0]!, [rule({ billsPerPerson: 5, minPeople: 1 })], LABOUR_DEFAULTS);
    expect(s.waiter![12]).toBe(2);
    expect(s.waiter![10]).toBe(1);
    expect(s.waiter![9]).toBe(0);
    expect(s.waiter![22]).toBe(0);
  });
});

describe('shift cover', () => {
  it('covers every hour with whole shifts between the shortest and the longest', () => {
    const demand = Array.from({ length: 24 }, (_, h) => (h >= 10 && h < 20 ? 2 : 0));
    const b = coverShifts(demand, 10, 20, 4, 8);
    const c = coverage(b);
    for (let h = 0; h < 24; h++) expect(c[h]).toBeGreaterThanOrEqual(demand[h]!);
    for (const x of b) {
      expect(x.end - x.start).toBeGreaterThanOrEqual(4);
      expect(x.end - x.start).toBeLessThanOrEqual(8);
      expect(x.start).toBeGreaterThanOrEqual(10);
      expect(x.end).toBeLessThanOrEqual(20);
    }
    expect(b).toEqual([
      { start: 10, end: 18 },
      { start: 10, end: 18 },
      { start: 16, end: 20 },
      { start: 16, end: 20 },
    ]);
    expect(blockHours(b)).toBe(24);
  });
  it('adds a short peak shift and never splits it below the shortest shift', () => {
    const demand = Array.from({ length: 24 }, (_, h) =>
      h >= 10 && h < 22 ? (h === 12 || h === 19 ? 2 : 1) : 0,
    );
    const b = coverShifts(demand, 10, 22, 3, 6);
    const c = coverage(b);
    for (let h = 0; h < 24; h++) expect(c[h]).toBeGreaterThanOrEqual(demand[h]!);
    expect(b.every((x) => x.end - x.start >= 3 && x.end - x.start <= 6)).toBe(true);
  });
  it('random demands are always covered (property)', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let k = 0; k < 200; k++) {
      const open = Math.floor(rnd() * 10);
      const close = open + 3 + Math.floor(rnd() * (24 - open - 3));
      const min = 1 + Math.floor(rnd() * 5);
      const max = min + Math.floor(rnd() * 5);
      const demand = Array.from({ length: 24 }, (_, h) =>
        h >= open && h < close ? Math.floor(rnd() * 4) : 0,
      );
      const c = coverage(coverShifts(demand, open, close, min, max));
      for (let h = 0; h < 24; h++) expect(c[h]).toBeGreaterThanOrEqual(demand[h]!);
    }
  });
  it('nothing needed, nothing planned', () => {
    expect(
      coverShifts(
        Array.from({ length: 24 }, () => 0),
        10,
        22,
        4,
        8,
      ),
    ).toEqual([]);
  });
});

describe('planned shifts and cost', () => {
  const shifts = [
    { staffId: 'a', startsAt: '2026-12-07T10:00:00+07:00', endsAt: '2026-12-07T14:20:00+07:00' },
    { staffId: 'b', startsAt: '2026-12-07T03:00:00Z', endsAt: '2026-12-07T07:00:00Z' }, // 10:00–14:00 Bangkok
    { staffId: 'x', startsAt: '2026-12-07T10:00:00+07:00', endsAt: '2026-12-07T12:00:00+07:00' },
  ];
  const roleOf = (id: string) => (id === 'x' ? null : 'waiter');
  it('counts a shift for an hour it covers at least half of', () => {
    const p = plannedPerHour(shifts, '2026-12-07', roleOf);
    expect(p.waiter!.slice(9, 16)).toEqual([0, 2, 2, 2, 2, 0, 0]);
    expect(plannedPerHour(shifts, '2026-12-08', roleOf).waiter!.every((n) => n === 0)).toBe(true);
  });
  it('adds up hours and costs them', () => {
    const h = plannedHoursByRole(shifts, ['2026-12-07'], roleOf);
    expect(h.waiter).toBeCloseTo(8 + 1 / 3);
    expect(
      labourCost({ waiter: 10, cook: 5 }, [rule({ hourlyCost: 6000 }), rule({ roleId: 'cook' })]),
    ).toBe(60_000);
    expect(labourCostBps(60_000, 300_000)).toBe(2000);
    expect(labourCostBps(60_000, 0)).toBeNull();
  });
});

// ── a shop that closes after midnight (migration 115): open 17:00, close 02:00 the next morning ──
describe('opening hours past midnight', () => {
  const night = { ...LABOUR_DEFAULTS, openHour: 17, closeHour: 26, closedDays: [] };
  it('a business day gets hour slots up to the closing hour', () => {
    expect(daySlots(LABOUR_DEFAULTS)).toBe(24);
    expect(dayShift(LABOUR_DEFAULTS)).toBe(0);
    expect(daySlots(night)).toBe(26);
    expect(dayShift(night)).toBe(2);
    expect(daySlots({ closeHour: 40 })).toBe(30);
  });
  it('maps a clock hour after midnight to the day that opened it (mirror of labour_history)', () => {
    // Sunday 2026-12-06 01:30 belongs to Saturday 2026-12-05, slot 25; 02:00 and later are Sunday's own
    expect(businessSlot('2026-12-06', 1, 26)).toEqual({ d: '2026-12-05', h: 25 });
    expect(businessSlot('2026-12-06', 0, 26)).toEqual({ d: '2026-12-05', h: 24 });
    expect(businessSlot('2026-12-06', 2, 26)).toEqual({ d: '2026-12-06', h: 2 });
    expect(businessSlot('2026-12-06', 18, 26)).toEqual({ d: '2026-12-06', h: 18 });
    // a shop that closes by midnight keeps clock hours
    expect(businessSlot('2026-12-06', 1, 22)).toEqual({ d: '2026-12-06', h: 1 });
    expect(businessSlot('2026-12-01', 0, 30)).toEqual({ d: '2026-11-30', h: 24 });
  });
  it('reads the closing hour a person typed: before opening = the next morning', () => {
    expect(closeFromInput(17, 2)).toBe(26);
    expect(closeFromInput(17, 0)).toBe(24);
    expect(closeFromInput(10, 22)).toBe(22);
    expect(closeFromInput(10, 24)).toBe(24);
    expect(clockOf(26)).toBe(2);
    expect(clockOf(18)).toBe(18);
  });
  // two Saturdays (dow 6): 18:00 busy, 01:00 the next morning (slot 25) half as busy
  const nightHistory: LabourHistory = {
    weeks: 4,
    from: '2026-11-09',
    to: '2026-12-06',
    shift: 2,
    days: [
      { d: '2026-11-28', dow: 6, sales: 300_000, bills: 12 },
      { d: '2026-11-21', dow: 6, sales: 300_000, bills: 12 },
    ],
    hours: [
      { d: '2026-11-28', h: 18, sales: 200_000, bills: 8 },
      { d: '2026-11-28', h: 25, sales: 100_000, bills: 4 },
      { d: '2026-11-21', h: 18, sales: 200_000, bills: 8 },
      { d: '2026-11-21', h: 25, sales: 100_000, bills: 4 },
    ],
  };
  it('parses the shift of the history (0 when an older database sends none)', () => {
    expect(parseLabourHistory({ shift: 2 }).shift).toBe(2);
    expect(parseLabourHistory({}).shift).toBe(0);
  });
  it('forecasts the hours after midnight as part of the business day', () => {
    const f = forecastDay(nightHistory, 6, 26);
    expect(f.hours).toHaveLength(26);
    expect(f.hours[25]).toEqual({ sales: 100_000, bills: 4 });
    // a 24-slot day drops what it cannot hold (the old behaviour)
    expect(forecastDay(nightHistory, 6).hours[25]).toBeUndefined();
    const week = forecastWeek(nightHistory, '2026-12-07', night, { smooth: false });
    const sat = week.find((d) => d.dow === 6)!;
    expect(sat.hours).toHaveLength(26);
    expect(sat.hours[25]).toEqual({ sales: 100_000, bills: 4 });
    expect(sat.sales).toBe(300_000);
    // smoothing keeps the day's total within the open hours 17 … 25
    const smooth = forecastWeek(nightHistory, '2026-12-07', night).find((d) => d.dow === 6)!;
    expect(smooth.sales).toBe(300_000);
    expect(smooth.hours[25]!.sales).toBeGreaterThan(0);
  });
  it('needs people until closing and covers them with shifts that run past midnight', () => {
    const sat = forecastWeek(nightHistory, '2026-12-07', night, { smooth: false }).find(
      (d) => d.dow === 6,
    )!;
    const need = suggestedPerHour(sat, [rule({ minPeople: 1, billsPerPerson: 4 })], night).waiter!;
    expect(need).toHaveLength(26);
    expect(need[16]).toBe(0);
    expect(need[17]).toBe(1);
    expect(need[18]).toBe(2);
    expect(need[25]).toBe(1);
    const blocks = coverShifts(need, night.openHour, night.closeHour, 4, 9);
    const cov = coverage(blocks, 26);
    for (let h = 17; h < 26; h++) expect(cov[h]!).toBeGreaterThanOrEqual(need[h]!);
    expect(Math.max(...blocks.map((b) => b.end))).toBe(26);
    // a block ending at slot 26 is saved as 02:00 the next calendar morning
    expect(bkkIso('2026-12-12', 26)).toBe('2026-12-13T02:00:00+07:00');
  });
  it('counts planned shifts after midnight for the business day that opened them', () => {
    const shifts = [
      { staffId: 'a', startsAt: '2026-12-12T22:00:00+07:00', endsAt: '2026-12-13T02:00:00+07:00' },
    ];
    const p = plannedPerHour(shifts, '2026-12-12', () => 'waiter', 26);
    expect(p.waiter).toHaveLength(26);
    expect(p.waiter!.slice(21, 26)).toEqual([0, 1, 1, 1, 1]);
    expect(p.waiter![25]).toBe(1);
    // the week's hours count a shift that starts at 00:30 for Saturday when the shop closes at 02:00
    const late = [
      { staffId: 'a', startsAt: '2026-12-13T00:30:00+07:00', endsAt: '2026-12-13T01:30:00+07:00' },
    ];
    expect(plannedHoursByRole(late, ['2026-12-12'], () => 'waiter', 2).waiter).toBe(1);
    expect(plannedHoursByRole(late, ['2026-12-12'], () => 'waiter').waiter).toBeUndefined();
  });
});
