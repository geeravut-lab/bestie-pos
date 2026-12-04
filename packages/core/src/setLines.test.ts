import { describe, expect, it } from 'vitest';
import { kitchenTickets, pickupList, queueBoard } from './kitchen';
import { ticketsFor } from './kitchenTicket';
import { addLine, newOrder, rowsToOrder, sendNew } from './orders';
import type { OrderDoc } from './orders';
import type { Printer } from './printing';
import {
  fixedPartsFor,
  lineStations,
  linePartsToRow,
  optionDishFor,
  parseLineParts,
  parseSetMenuData,
  stationView,
} from './setLines';
import type { LinePart } from './setLines';

const T0 = Date.UTC(2026, 11, 4, 5, 0);
const menuItems = [
  { id: 'set', name: { th: 'ชุดกลางวัน', en: 'Lunch set' }, station: 'kitchen' as const },
  { id: 'rice', name: { th: 'ข้าวผัด', en: 'Fried rice' }, station: 'kitchen' as const },
  { id: 'tea', name: { th: 'ชาเย็น', en: 'Iced tea' }, station: 'bar' as const },
  { id: 'curry', name: { th: 'แกงเขียวหวาน', en: 'Green curry' }, station: 'kitchen' as const },
  { id: 'chips', name: { th: 'ข้าวเกรียบ' }, station: null },
];
const data = parseSetMenuData(
  [
    { set_item_id: 'set', part_item_id: 'rice', quantity: 1 },
    { set_item_id: 'set', part_item_id: 'tea', quantity: 2 },
    { set_item_id: 'set', part_item_id: 'chips', quantity: 1 },
    { set_item_id: 'bad' },
  ],
  [{ option_id: 'opt-curry', menu_item_id: 'curry' }, { option_id: 1 }],
);

const setBill = (qty = 2): OrderDoc => {
  const o = newOrder({
    id: 'B',
    orgId: 'o',
    storeId: 's',
    number: 'A001',
    channel: 'dine-in',
    tableId: 't1',
    now: T0,
  });
  const withSet = addLine(o, {
    lineId: 'L1',
    item: {
      id: 'set',
      name: menuItems[0]!.name,
      prices: { base: 25000 },
      station: 'kitchen',
      parts: fixedPartsFor('set', data, menuItems),
    },
    groups: [
      {
        id: 'g',
        min: 1,
        max: 1,
        options: [
          {
            id: 'opt-curry',
            name: { th: 'แกง' },
            priceDelta: 0,
            dish: optionDishFor('opt-curry', data, menuItems),
          },
        ],
      },
    ],
    selected: ['opt-curry'],
    quantity: qty,
  });
  return sendNew(withSet, T0).order;
};

describe('the parts of a set line', () => {
  it('reads the cached set structure and builds the fixed parts by Thai name (code point order, as the database sorts them)', () => {
    expect(data.parts).toHaveLength(3);
    expect(data.optionDishes).toEqual([{ optionId: 'opt-curry', itemId: 'curry' }]);
    expect(fixedPartsFor('set', data, menuItems).map((p) => [p.itemId, p.quantity])).toEqual([
      ['rice', 1],
      ['chips', 1],
      ['tea', 2],
    ]);
    expect(fixedPartsFor('rice', data, menuItems)).toEqual([]);
    expect(fixedPartsFor('set', undefined, menuItems)).toEqual([]);
    expect(optionDishFor('nope', data, menuItems)).toBeNull();
  });
  it('a line made at the till carries the fixed parts and the dish chosen in an option', () => {
    const l = setBill().lines[0]!;
    expect(l.parts?.map((p) => [p.itemId, p.quantity, p.station, p.chosen ?? false])).toEqual([
      ['rice', 1, 'kitchen', false],
      ['chips', 1, null, false],
      ['tea', 2, 'bar', false],
      ['curry', 1, 'kitchen', true],
    ]);
  });
  it('an ordinary dish has no parts', () => {
    const o = addLine(
      newOrder({
        id: 'X',
        orgId: 'o',
        storeId: 's',
        number: 'A002',
        channel: 'takeaway',
        tableId: null,
        now: T0,
      }),
      {
        lineId: 'x1',
        item: { id: 'rice', name: { th: 'ข้าวผัด' }, prices: { base: 6000 }, station: 'kitchen' },
        groups: [],
        selected: [],
        quantity: 1,
      },
    );
    expect(o.lines[0]!.parts).toBeUndefined();
  });
  it('the snapshot survives the round trip through the database row', () => {
    const parts = setBill().lines[0]!.parts!;
    expect(parseLineParts(linePartsToRow(parts))).toEqual(parts);
    expect(parseLineParts(null)).toBeUndefined();
    expect(parseLineParts([{ item_id: 'x' }, 'junk'])).toBeUndefined();
    const doc = rowsToOrder(
      {
        id: 'B',
        org_id: 'o',
        store_id: 's',
        number: 'A001',
        business_date: '2026-12-04',
        channel: 'dine-in',
        status: 'open',
      },
      [
        {
          id: 'L1',
          name: { th: 'ชุด' },
          unit_price: 25000,
          quantity: 2,
          status: 'sent',
          station: 'kitchen',
          parts: linePartsToRow(parts),
        },
      ],
    );
    expect(doc?.lines[0]?.parts).toEqual(parts);
  });
});

describe('routing a set by its parts', () => {
  const line = setBill(2).lines[0]!;
  it('the kitchen sees the food parts, the bar the drink, both multiplied by the set quantity', () => {
    expect(lineStations(line)).toEqual(['kitchen', 'bar']);
    const k = stationView(line, 'kitchen');
    expect(k.show).toBe(true);
    expect(k.parts.map((p) => [p.itemId, p.quantity])).toEqual([
      ['rice', 2],
      ['curry', 2],
    ]);
    expect(stationView(line, 'bar').parts.map((p) => [p.itemId, p.quantity])).toEqual([['tea', 4]]);
    // the expo screen shows every part that has a station (not the chips, which nobody cooks)
    expect(stationView(line, null).parts.map((p) => p.itemId)).toEqual(['rice', 'tea', 'curry']);
  });
  it('a set whose parts are all bar items never reaches the kitchen, whatever the set’s own station', () => {
    const drinks: LinePart[] = [{ itemId: 'tea', name: { th: 'ชา' }, quantity: 1, station: 'bar' }];
    const l = { station: 'kitchen' as const, quantity: 1, parts: drinks };
    expect(stationView(l, 'kitchen').show).toBe(false);
    expect(lineStations(l)).toEqual(['bar']);
  });
  it('no part with a station: the set’s own station decides and every part is listed', () => {
    const quiet: LinePart[] = [{ itemId: 'chips', name: { th: 'x' }, quantity: 3, station: null }];
    const l = { station: 'kitchen' as const, quantity: 2, parts: quiet };
    expect(stationView(l, 'kitchen')).toMatchObject({ show: true, parts: [{ quantity: 6 }] });
    expect(stationView(l, 'bar').show).toBe(false);
    expect(lineStations({ station: null, quantity: 1, parts: quiet })).toEqual([]);
  });
  it('an ordinary dish routes by its own station', () => {
    expect(stationView({ station: 'bar', quantity: 1 }, 'bar')).toEqual({ show: true, parts: [] });
    expect(stationView({ station: 'bar', quantity: 1 }, 'kitchen').show).toBe(false);
    expect(stationView({ station: null, quantity: 1 }, null).show).toBe(false);
  });
});

describe('kitchen display, queue board and tickets with a set', () => {
  const o = setBill(1);
  it('one ticket on each screen; bumping stays per order line', () => {
    const k = kitchenTickets([o], 'kitchen', T0).incoming;
    const b = kitchenTickets([o], 'bar', T0).incoming;
    expect(k[0]?.lines.map((l) => [l.id, l.parts.map((p) => p.quantity)])).toEqual([
      ['L1', [1, 1]],
    ]);
    expect(b[0]?.lines[0]?.parts.map((p) => p.name.th)).toEqual(['ชาเย็น']);
    expect(b[0]?.lines[0]?.parts[0]?.quantity).toBe(2);
    const ready = { ...o, lines: o.lines.map((l) => ({ ...l, status: 'ready' as const })) };
    expect(pickupList([ready], T0)[0]?.lines[0]?.parts).toHaveLength(3);
  });
  it('a counter set without its own station still shows on the queue board', () => {
    const counter = {
      ...o,
      channel: 'takeaway' as const,
      tableId: null,
      lines: o.lines.map((l) => ({ ...l, station: null })),
    };
    expect(queueBoard([counter]).preparing).toHaveLength(1);
  });
  it('a printed ticket for each station a part belongs to', () => {
    const printers: Printer[] = [
      {
        id: 'hot',
        name: 'hot',
        kind: 'network',
        paperMm: 80,
        cutter: true,
        drawer: false,
        bridgeUrl: 'http://192.168.1.9:9101',
        stations: ['kitchen'],
      },
      {
        id: 'drinks',
        name: 'drinks',
        kind: 'network',
        paperMm: 80,
        cutter: true,
        drawer: false,
        bridgeUrl: 'http://192.168.1.9:9101',
        stations: ['bar'],
      },
    ];
    expect(ticketsFor(o.lines, printers).map((t) => [t.station, t.lines.length])).toEqual([
      ['kitchen', 1],
      ['bar', 1],
    ]);
  });
});
