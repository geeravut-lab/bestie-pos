import { describe, expect, it } from 'vitest';
import {
  genderRoom,
  lostValue,
  normalizeParty,
  occupancyBps,
  pairStats,
  parseMenuLenses,
  parsePartyReport,
  parseZoneReport,
  partyHeads,
  priceEffect,
  profitPerKitchenMinute,
  revpash,
  sameParty,
  shareBps,
  spendPerHead,
} from './party';
import { diffOrder, newOrder, rowsToOrder, orderToRow, setParty } from './orders';

describe('party chips', () => {
  it('keeps group counts from the closed lists only', () => {
    expect(
      normalizeParty(
        { adults: 2.4, children: 1, type: 'family', origin: 'foreign', name: 'x' },
        { gender: false },
      ),
    ).toEqual({ adults: 2, children: 1, type: 'family', origin: 'foreign' });
    expect(normalizeParty({ type: 'vip', origin: 'mars' }, { gender: false })).toBeNull();
    expect(normalizeParty({ adults: 500 }, { gender: false })).toEqual({ adults: 99 });
    expect(normalizeParty({ adults: 0 }, { gender: false })).toBeNull();
    expect(normalizeParty(null, { gender: false })).toBeNull();
  });
  it('drops gender counts unless the shop switch is on', () => {
    const raw = { adults: 3, male: 2, female: 1, lgbtq: 0 };
    expect(normalizeParty(raw, { gender: false })).toEqual({ adults: 3 });
    expect(normalizeParty(raw, { gender: true })).toEqual({ adults: 3, male: 2, female: 1 });
  });
  it('counts heads from the chips, else the guest count', () => {
    expect(partyHeads({ adults: 2, children: 2 }, 3)).toBe(4);
    expect(partyHeads({ type: 'couple' }, 2)).toBe(2);
    expect(partyHeads(null, null)).toBe(0);
    expect(genderRoom({ adults: 3, male: 1, female: 1 }, 3)).toBe(1);
    expect(genderRoom({ male: 5 }, 3)).toBe(0);
  });
  it('compares parties by value', () => {
    expect(sameParty({ adults: 2, type: 'couple' }, { type: 'couple', adults: 2 })).toBe(true);
    expect(sameParty({ adults: 2 }, { adults: 3 })).toBe(false);
    expect(sameParty(null, undefined)).toBe(true);
    expect(sameParty(null, { adults: 1 })).toBe(false);
  });
  it('travels on the bill: written only when present, sent again only when it changed', () => {
    const o = newOrder({
      id: 'o1',
      orgId: 'g',
      storeId: 's',
      number: 'A001',
      channel: 'dine-in',
      covers: 2,
      now: Date.UTC(2026, 11, 4, 5),
    });
    expect('party' in orderToRow(o)).toBe(false);
    const withParty = setParty(o, { adults: 2, type: 'couple', male: 1 }, { gender: false });
    expect(withParty.party).toEqual({ adults: 2, type: 'couple' });
    expect(orderToRow(withParty).party).toEqual({ adults: 2, type: 'couple' });
    const ops = diffOrder(o, withParty);
    expect(ops).toEqual([
      { kind: 'update', table: 'orders', id: 'o1', values: { party: withParty.party } },
    ]);
    expect(
      diffOrder(withParty, setParty(withParty, { type: 'couple', adults: 2 }, { gender: false })),
    ).toEqual([]);
    const back = rowsToOrder({ ...orderToRow(withParty), status: 'open' }, []);
    expect(back?.party).toEqual({ adults: 2, type: 'couple' });
  });
});

describe('reports', () => {
  it('reads the party report and hides gender when the switch is off', () => {
    const r = parsePartyReport({
      gender_on: false,
      totals: { bills: 2, with_party: 2, adults: 5, children: 1, revenue: 120000 },
      by_type: [{ key: 'family', bills: 1, heads: 4, children: 1, revenue: 90000 }],
      by_origin: [],
      gender: { male: 2 },
    });
    expect(r?.totals.adults).toBe(5);
    expect(r?.byType[0]).toEqual({
      key: 'family',
      bills: 1,
      heads: 4,
      children: 1,
      revenue: 90000,
    });
    expect(r?.gender).toBeNull();
    expect(spendPerHead(90000, 4)).toBe(22500);
    expect(spendPerHead(100, 0)).toBeNull();
    expect(shareBps(1, 6)).toBe(1667);
  });
  it('reads the zone report and computes RevPASH and occupancy', () => {
    const z = parseZoneReport({
      open_hours: 2,
      zones: [
        {
          zone: 'Garden',
          tables: 2,
          seats: 8,
          bills: 1,
          covers: 4,
          revenue: 90000,
          seat_minutes: 360,
          bill_minutes: 90,
        },
      ],
      hours: [{ zone: 'Garden', hour: 12, revenue: 60000, seat_minutes: 240, open_hours: 1 }],
      slot_hours: { '12': 1, '13': 1 },
    });
    expect(z?.zones[0]?.seats).toBe(8);
    expect(z?.slotHours[12]).toBe(1);
    // 900.00 over 8 seats × 2 hours = 56.25 per seat hour
    expect(revpash(90000, 8, 2)).toBe(5625);
    expect(revpash(90000, 0, 2)).toBeNull();
    // 360 seat minutes of 8 × 2 × 60 = 960 → 37.5 %
    expect(occupancyBps(360, 8, 2)).toBe(3750);
  });
  it('reads the menu lenses and computes profit per kitchen minute, pairs, lost sales, price effect', () => {
    const m = parseMenuLenses({
      bills: 10,
      open_hours: 20,
      items: [
        {
          item_id: 'a',
          name: { th: 'ผัดไทย', en: 'Pad thai' },
          qty: 9,
          revenue: 108000,
          bills: 2,
          cost_unit: 4000,
          kitchen_lines: 2,
          kitchen_minutes: '12.0',
          void_lines: 1,
          void_qty: 1,
          void_value: 12000,
          out_hours: 2,
          lost_units: 1.5,
        },
      ],
      pairs: [
        {
          a: 'a',
          b: 'b',
          a_name: { th: 'A' },
          b_name: { th: 'B' },
          together: 4,
          a_bills: 5,
          b_bills: 8,
        },
      ],
      prices: [
        {
          item_id: 'a',
          name: { th: 'A' },
          at: '2026-12-01T00:00:00Z',
          old_price: 10000,
          new_price: 12000,
          units_before: 28,
          units_after: 9,
          days_after: 3,
        },
      ],
      void_reasons: [{ item_id: 'a', reason: 'x', lines: 1 }],
    });
    const i = m!.items[0]!;
    expect(i.kitchenMinutes).toBe(12);
    // (1080.00 / 9 − 40.00) / 12 minutes = 6.67 a minute
    expect(profitPerKitchenMinute(i)).toBe(667);
    expect(lostValue(i)).toBe(18000);
    expect(pairStats(m!.pairs[0]!, 10)).toEqual({ supportBps: 4000, lift: 1 });
    expect(priceEffect(m!.prices[0]!)).toEqual({ perDayBefore: 2, perDayAfter: 3 });
    expect(priceEffect({ ...m!.prices[0]!, daysAfter: 0.5 }).perDayAfter).toBeNull();
  });
});
