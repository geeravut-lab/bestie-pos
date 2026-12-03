import { describe, expect, it } from 'vitest';
import { applyQuickSetup, isEnabledForStore, quickAnswersFor } from './enabled';
import type { StoreModuleConfig } from './enabled';

const store = (
  profile: StoreModuleConfig['profile'],
  plan: StoreModuleConfig['plan'] = 'pro',
): StoreModuleConfig => ({
  profile,
  plan,
  moduleOverrides: {},
  legalSignOff: { cryptoTopup: false },
});

const after = (s: StoreModuleConfig, overrides: StoreModuleConfig['moduleOverrides']) => ({
  ...s,
  moduleOverrides: overrides,
});

describe('the three first-day questions', () => {
  it('reads the current answers from the switches', () => {
    expect(quickAnswersFor(store('restaurant')).tables).toBe(true);
    expect(quickAnswersFor(store('cafe')).tables).toBe(false);
  });

  it('a counter café with a kitchen screen and no bookings', () => {
    const s = store('cafe');
    const r = applyQuickSetup(s, { tables: false, kitchen: true, booking: false });
    const c = after(s, r.overrides);
    expect(isEnabledForStore(c, 'tables.floorplan')).toBe(false);
    expect(isEnabledForStore(c, 'queue.call')).toBe(true);
    expect(isEnabledForStore(c, 'kds')).toBe(true);
    expect(isEnabledForStore(c, 'appointments')).toBe(false);
    expect(r.refused).toEqual([]);
  });

  it('a restaurant that takes bookings keeps its tables and turns bookings on', () => {
    const s = store('restaurant');
    const r = applyQuickSetup(s, { tables: true, kitchen: true, booking: true });
    const c = after(s, r.overrides);
    expect(isEnabledForStore(c, 'tables.floorplan')).toBe(true);
    expect(isEnabledForStore(c, 'appointments')).toBe(true);
  });

  it('answers are only differences from the profile default, and the plan is respected', () => {
    const s = store('restaurant', 'basic');
    const r = applyQuickSetup(s, { tables: true, kitchen: true, booking: true });
    expect(r.refused).toContain('kds'); // kitchen display is a Pro feature
    expect(r.refused).toContain('appointments');
    expect(Object.keys(r.overrides)).not.toContain('tables.floorplan'); // already the restaurant default
  });
});
