import { describe, expect, it } from 'vitest';
import {
  fridgeTimeInRange,
  secondsToHm,
  inRangeBps,
  kpiWeeks,
  outOfCoveredBps,
  parseFridgeKpis,
  sumKpiDays,
  weekStart,
} from './fridgeKpi';
import type { KpiReading } from './fridgeKpi';

// the same fixture as supabase/tests/addons_ratings_fridge_kpi.test.sql (fridge 0.0–5.0 °C)
const fridge = { minT: 0, maxT: 50 };
const r = (at: string, tempT: number, source: 'manual' | 'sensor' = 'manual'): KpiReading => ({
  at: `${at}+07:00`,
  tempT,
  source,
});
const readings: KpiReading[] = [
  r('2026-11-09T23:00:00', 30),
  r('2026-11-10T08:00:00', 50), // exactly on the highest: in range
  r('2026-11-10T10:00:00', 80), // an excursion starts
  r('2026-11-10T10:30:00', 70, 'sensor'),
  r('2026-11-10T11:00:00', 0, 'sensor'), // exactly on the lowest: back in range
  r('2026-11-10T23:30:00', -5), // out again, recovers after midnight
  r('2026-11-11T01:00:00', 40),
];
const at = (s: string) => Date.parse(`${s}+07:00`);

describe('fridgeTimeInRange', () => {
  it('matches the database on a full day (carry-over, gaps, limits, an excursion across midnight)', () => {
    const [d1, d2] = fridgeTimeInRange(
      readings,
      fridge,
      '2026-11-10',
      '2026-11-11',
      at('2026-11-12T00:00:00'),
    );
    expect(d1).toEqual({
      day: '2026-11-10',
      lenS: 86_400,
      inS: 19_200,
      outS: 4_800,
      noDataS: 62_400,
      excursions: 2,
      excS: 8_400,
      excLongS: 5_400,
      recoveries: 2,
      recoveryS: 9_000,
      recoveryMaxS: 5_400,
    });
    expect(d2).toMatchObject({
      day: '2026-11-11',
      inS: 14_400,
      outS: 3_600,
      noDataS: 68_400,
      excursions: 0,
    });
  });

  it('counts today only up to now', () => {
    const days = fridgeTimeInRange(
      readings,
      fridge,
      '2026-11-10',
      '2026-11-12',
      at('2026-11-11T02:00:00'),
    );
    expect(days).toHaveLength(2); // the 12th has not started
    expect(days[1]).toMatchObject({ lenS: 7_200, inS: 3_600, outS: 3_600, noDataS: 0 });
  });

  it('uses the fridge own gap when it has one', () => {
    const [d] = fridgeTimeInRange(
      readings,
      { ...fridge, maxGapMin: 60 },
      '2026-11-10',
      '2026-11-10',
      at('2026-11-12T00:00:00'),
    );
    expect(d).toMatchObject({ inS: 7_200, outS: 5_400, excS: 7_200, recoveryS: 9_000 });
  });

  it('is all "no data" without readings, and only the LAST reading before the period carries', () => {
    expect(
      fridgeTimeInRange([], fridge, '2026-11-10', '2026-11-10', at('2026-11-12T00:00:00'))[0],
    ).toMatchObject({ inS: 0, outS: 0, noDataS: 86_400 });
    const [d] = fridgeTimeInRange(
      [r('2026-11-09T20:00:00', 90), r('2026-11-09T23:30:00', 20)],
      fridge,
      '2026-11-10',
      '2026-11-10',
      at('2026-11-12T00:00:00'),
    );
    // the out-of-range reading at 20:00 belongs to the day before: only the 23:30 reading carries (3.5 h in range)
    expect(d).toMatchObject({ inS: 12_600, outS: 0, excursions: 0 });
  });

  it('keeps an excursion that has not recovered (no recovery time yet)', () => {
    const [d] = fridgeTimeInRange(
      [
        r('2026-11-10T12:00:00', 20),
        r('2026-11-10T12:10:00', 90, 'sensor'),
        r('2026-11-10T12:20:00', 95, 'sensor'),
      ],
      fridge,
      '2026-11-10',
      '2026-11-10',
      at('2026-11-10T13:00:00'),
    );
    expect(d).toMatchObject({
      excursions: 1,
      excS: 1_800,
      recoveries: 0,
      recoveryS: 0,
      outS: 1_800,
      inS: 600,
    });
  });

  it('splits an interval exactly at Bangkok midnight', () => {
    const days = fridgeTimeInRange(
      [r('2026-11-10T22:00:00', 20)],
      fridge,
      '2026-11-10',
      '2026-11-11',
      at('2026-11-12T00:00:00'),
    );
    expect(days.map((d) => d.inS)).toEqual([7_200, 7_200]);
  });
});

describe('shares, sums and weeks', () => {
  it('computes the shares', () => {
    expect(inRangeBps({ inS: 19_200, outS: 4_800, noDataS: 62_400 })).toBe(2_222);
    expect(outOfCoveredBps({ inS: 19_200, outS: 4_800 })).toBe(2_000);
    expect(inRangeBps({ inS: 0, outS: 0, noDataS: 0 })).toBeNull();
    expect(secondsToHm(5_400)).toEqual({ h: 1, m: 30 });
  });

  it('parses the database answer and adds days into ISO weeks', () => {
    const k = parseFridgeKpis({
      fridges: [
        {
          id: 'f1',
          name: 'Walk-in',
          min_t: 0,
          max_t: 50,
          per_day: 2,
          max_gap_min: null,
          days: [
            {
              day: '2026-11-08',
              in_s: 100,
              out_s: 0,
              nodata_s: 0,
              readings: 2,
              sum_t: 60,
              min_t: 20,
              max_t: 40,
              exc_long_s: 5,
              missed: 0,
            },
            {
              day: '2026-11-09',
              in_s: 50,
              out_s: 50,
              nodata_s: 0,
              readings: 1,
              sum_t: 90,
              min_t: 90,
              max_t: 90,
              exc_long_s: 9,
              missed: 1,
            },
            {
              day: '2026-11-10',
              in_s: 10,
              readings: 0,
              sum_t: 0,
              min_t: null,
              max_t: null,
              missed: 2,
            },
          ],
        },
      ],
    });
    expect(k[0]?.maxGapMin).toBeNull();
    expect(parseFridgeKpis('nope')).toEqual([]);
    expect(weekStart('2026-11-08')).toBe('2026-11-02'); // a Sunday belongs to the week of the Monday before
    expect(weekStart('2026-11-10')).toBe('2026-11-09');
    const weeks = kpiWeeks(k[0]!.days);
    expect(weeks.map((w) => w.day)).toEqual(['2026-11-02', '2026-11-09']);
    expect(weeks[1]).toMatchObject({
      inS: 60,
      outS: 50,
      readings: 1,
      avgT: 90,
      minT: 90,
      maxT: 90,
      excLongS: 9,
      missed: 3,
    });
    expect(sumKpiDays(k[0]!.days, 'all')).toMatchObject({
      day: 'all',
      readings: 3,
      avgT: 50,
      minT: 20,
      maxT: 90,
    });
  });
});
