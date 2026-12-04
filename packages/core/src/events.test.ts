import { describe, expect, it } from 'vitest';
import {
  parseEvent,
  parseEventReport,
  parseOffMenuQueue,
  plannedLineCost,
  suggestMenuItem,
  suggestNextQuantity,
} from './events';
import { addLine, addOffMenuLine, lineToRow, newOrder, OrderError, rowsToOrder } from './orders';

const order = () =>
  newOrder({
    id: 'o1',
    orgId: 'org',
    storeId: 'st',
    number: 'A001',
    channel: 'dine-in',
    tableId: 't1',
    now: Date.UTC(2026, 11, 4, 5, 0),
  });

describe('off-menu lines', () => {
  it('adds a typed dish that never merges and is flagged', () => {
    let o = addOffMenuLine(order(), {
      lineId: 'l1',
      name: '  ผัด   พิเศษ ',
      unitPrice: 25000,
      quantity: 2,
      station: 'kitchen',
    });
    o = addOffMenuLine(o, {
      lineId: 'l2',
      name: 'ผัด พิเศษ',
      unitPrice: 25000,
      quantity: 1,
      station: 'kitchen',
    });
    expect(o.lines).toHaveLength(2);
    expect(o.lines[0]).toMatchObject({
      itemId: null,
      name: { th: 'ผัด พิเศษ' },
      offMenu: true,
      modifiers: [],
    });
    const row = lineToRow(o, o.lines[0]!);
    expect(row.off_menu).toBe(true);
    expect(rowsToOrder({ ...rowWith(o) }, [row])?.lines[0]?.offMenu).toBe(true);
  });
  it('a normal line sends no off_menu key (works before the column exists)', () => {
    const o = addLine(order(), {
      lineId: 'l1',
      item: { id: 'i1', name: { th: 'ข้าว' }, prices: { base: 1000 }, station: null },
      groups: [],
      selected: [],
      quantity: 1,
    });
    expect('off_menu' in lineToRow(o, o.lines[0]!)).toBe(false);
    expect(rowsToOrder(rowWith(o), [lineToRow(o, o.lines[0]!)])?.lines[0]?.offMenu).toBeUndefined();
  });
  it('refuses an empty name, a bad price or quantity', () => {
    const base = { lineId: 'l', unitPrice: 100, quantity: 1, station: null } as const;
    expect(() => addOffMenuLine(order(), { ...base, name: '   ' })).toThrow(OrderError);
    expect(() => addOffMenuLine(order(), { ...base, name: 'x'.repeat(81) })).toThrow(OrderError);
    expect(() => addOffMenuLine(order(), { ...base, name: 'x', unitPrice: 10.5 })).toThrow();
    expect(() => addOffMenuLine(order(), { ...base, name: 'x', unitPrice: -1 })).toThrow();
    expect(() => addOffMenuLine(order(), { ...base, name: 'x', quantity: 0 })).toThrow(OrderError);
  });
});

const rowWith = (o: ReturnType<typeof order>) => ({
  id: o.id,
  org_id: o.orgId,
  store_id: o.storeId,
  number: o.number,
  business_date: o.businessDate,
  channel: o.channel,
  status: 'open',
});

describe('events', () => {
  it('parses an event and its report', () => {
    expect(
      parseEvent({
        id: 'e',
        name: 'CT',
        kind: 'buffet',
        event_date: '2026-12-20',
        price_per_head: '250000',
        seats_planned: 10,
      }),
    ).toMatchObject({
      kind: 'buffet',
      pricePerHead: 250000,
      guestsActual: null,
      status: 'planned',
    });
    expect(parseEvent({ id: 'e', kind: 'rave' })?.kind).toBe('other');
    const r = parseEventReport({
      revenue: 200000,
      guests: 8,
      food_cost: 210000,
      level: 'menu',
      incomplete: true,
      missing: ['ของหวาน', 3],
      items: [{ id: 'i', name: 'สเต็ก', portions: 8, cost: 160000, source: 'recipe' }],
      rounds: [
        {
          name: 'สเต็ก',
          unit: 'portion',
          produced: 40,
          left_over: 6,
          wasted: 6,
          heads: 20,
          per_head_milli: 1700,
          waste_bps: 1500,
        },
      ],
      profit: -310000,
    });
    expect(r?.missing).toEqual(['ของหวาน']);
    expect(r?.items[0]?.source).toBe('recipe');
    expect(r?.rounds[0]?.perHeadMilli).toBe(1700);
    expect(parseEventReport(null)).toBeNull();
  });
  it('suggests the next buffet quantity from what was eaten per head', () => {
    // 1.7 portions a head × 30 guests × 1.10 = 56.1 → 57
    expect(suggestNextQuantity({ perHeadMilli: 1700 }, 30)).toBe(57);
    expect(suggestNextQuantity({ perHeadMilli: 1700 }, 30, 0)).toBe(51);
    expect(suggestNextQuantity({ perHeadMilli: null }, 30)).toBeNull();
    expect(suggestNextQuantity({ perHeadMilli: 1000 }, 0)).toBeNull();
  });
  it('a typed cost wins, else portions × plate cost (portions default to the guests)', () => {
    expect(plannedLineCost({ portions: null, costTotal: 50000 }, 20000, 8)).toBe(50000);
    expect(plannedLineCost({ portions: null, costTotal: null }, 20000, 8)).toBe(160000);
    expect(plannedLineCost({ portions: 3, costTotal: null }, 20000, 8)).toBe(60000);
    expect(plannedLineCost({ portions: 3, costTotal: null }, null, 8)).toBeNull();
  });
});

describe('off-menu queue', () => {
  it('parses groups and suggests a menu item for a dish keyed often', () => {
    const q = parseOffMenuQueue({
      bps: 4000,
      groups: [
        {
          key: 'ผัดพิเศษ',
          name: 'ผัดพิเศษ',
          lines: 3,
          units: 4,
          sales: 80000,
          cost: 28000,
          reviewed: 0,
          reviewed_all: false,
          open: ['a', 'b', 'c', 1],
        },
      ],
    });
    expect(q.bps).toBe(4000);
    expect(q.groups[0]?.open).toEqual(['a', 'b', 'c']);
    expect(suggestMenuItem(q.groups[0]!)).toBe(true);
    expect(suggestMenuItem({ lines: 2, reviewedAll: false })).toBe(false);
    expect(suggestMenuItem({ lines: 9, reviewedAll: true })).toBe(false);
    expect(parseOffMenuQueue('x')).toEqual({ groups: [], bps: 3500 });
  });
});
