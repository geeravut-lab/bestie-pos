import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FRIDGE_DEFAULT_RANGE,
  FRIDGE_KINDS,
  formatTenths,
  outOfRange,
  parseFridgeLog,
  parseTenths,
  readingsOnDay,
} from './fridge';
import { MODULE_BY_ID, PLAN_RANK } from './modules/registry';

describe('temperatures in tenths of a degree', () => {
  it('reads what a person types', () => {
    expect(parseTenths('4.5')).toBe(45);
    expect(parseTenths(' -18 ')).toBe(-180);
    expect(parseTenths('3,6')).toBe(36);
    expect(parseTenths('5 °C')).toBe(50);
    expect(parseTenths('4.55')).toBeNull();
    expect(parseTenths('warm')).toBeNull();
    expect(parseTenths('999')).toBeNull();
  });
  it('writes one decimal', () => {
    expect(formatTenths(45)).toBe('4.5');
    expect(formatTenths(-180)).toBe('-18.0');
    expect(formatTenths(-5)).toBe('-0.5');
    expect(formatTenths(0)).toBe('0.0');
  });
  it('out of range at either end, the limits themselves are fine', () => {
    const f = { minT: 0, maxT: 50 };
    expect(outOfRange(50, f)).toBe(false);
    expect(outOfRange(0, f)).toBe(false);
    expect(outOfRange(51, f)).toBe(true);
    expect(outOfRange(-1, f)).toBe(true);
  });
  it('every kind has a sensible default range (chilled at 5 °C or below, frozen at −18 °C or below)', () => {
    for (const k of FRIDGE_KINDS)
      expect(FRIDGE_DEFAULT_RANGE[k].min).toBeLessThan(FRIDGE_DEFAULT_RANGE[k].max);
    expect(FRIDGE_DEFAULT_RANGE.fridge.max).toBeLessThanOrEqual(50);
    expect(FRIDGE_DEFAULT_RANGE.freezer.max).toBeLessThanOrEqual(-180);
  });
});

describe('the log the database returns', () => {
  const log = parseFridgeLog({
    fridges: [
      {
        id: 'f1',
        name: 'Walk-in',
        kind: 'fridge',
        min_t: 0,
        max_t: 50,
        per_day: 2,
        active: true,
        key_hint: 'ab12',
        last: { temp_t: 80, at: '2026-12-04T02:00:00Z', out_of_range: true },
        open_alert: 'r2',
      },
      { id: 'f2', name: 'Odd', kind: 'spaceship', min_t: '-250', max_t: -180 },
      { name: 'broken' },
    ],
    readings: [
      {
        id: 'r1',
        fridge_id: 'f1',
        temp_t: 30,
        source: 'manual',
        at: '2026-12-03T17:30:00Z',
        by: 'Cashier',
      },
      {
        id: 'r2',
        fridge_id: 'f1',
        temp_t: 80,
        source: 'sensor',
        out_of_range: true,
        alerted: true,
        at: '2026-12-04T02:00:00Z',
      },
      { id: 'r3', fridge_id: 'f1', temp_t: 40, at: '2026-12-03T16:30:00Z' },
    ],
  });
  it('reads fridges and readings', () => {
    expect(log.fridges).toHaveLength(2);
    expect(log.fridges[0]).toMatchObject({
      keyHint: 'ab12',
      openAlert: 'r2',
      last: { tempT: 80, outOfRange: true },
    });
    expect(log.fridges[1]).toMatchObject({
      kind: 'other',
      minT: -250,
      last: null,
      openAlert: null,
    });
    expect(log.readings[1]).toMatchObject({ source: 'sensor', alerted: true, outOfRange: true });
  });
  it('groups readings by the Bangkok day (17:30 UTC is already the next day in Bangkok)', () => {
    expect(readingsOnDay(log.readings, 'f1', '2026-12-04').map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(readingsOnDay(log.readings, 'f1', '2026-12-03').map((r) => r.id)).toEqual(['r3']);
  });
});

describe('fridge.log in the database mirrors the registry', () => {
  const dir = new URL('../../../supabase/migrations/', import.meta.url);
  const file = readdirSync(dir).find((f) => f.endsWith('_delivery_fridge_portal.sql')) ?? '';
  const sql = readFileSync(new URL(file, dir), 'utf8');
  const marker = /-- registry:fridge\.log profiles=([a-z,]*) plan=([a-z,]+) depends=([a-z.]*)/.exec(
    sql,
  );
  it('off for every profile, no dependencies', () => {
    expect(MODULE_BY_ID['fridge.log'].defaultProfiles).toEqual([]);
    expect(marker![1]).toBe('');
    expect(MODULE_BY_ID['fridge.log'].dependsOn).toEqual([]);
    expect(marker![3]).toBe('');
  });
  it('same plan tiers', () => {
    const allowed = (Object.keys(PLAN_RANK) as (keyof typeof PLAN_RANK)[]).filter(
      (p) => PLAN_RANK[p] >= PLAN_RANK[MODULE_BY_ID['fridge.log'].plan],
    );
    expect(marker![2]!.split(',').sort()).toEqual(allowed.sort());
  });
  it('the module guard learns the new id', () => {
    expect(sql).toMatch(/'tours\.online','fridge\.log'/);
    expect(sql).toMatch(/module_killed\('fridge\.log'\)/);
  });
});
