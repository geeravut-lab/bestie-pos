import { describe, expect, it } from 'vitest';
import { bangkokClock } from './promotions';
import {
  buildSections,
  layoutZone,
  minutesSeated,
  parseSchedule,
  parseSection,
  planHeight,
  scheduleOpenAt,
  searchMenu,
  seatDots,
  snapBox,
  tableStatus,
  PLAN_W,
} from './till';
import { addLine, markBillPrinted, newOrder, sendNew } from './orders';
import type { OrderDoc } from './orders';

// 2026-12-02 is a Wednesday. Bangkok = UTC+7.
const bkk = (iso: string) => Date.parse(`${iso}+07:00`);

describe('category schedules', () => {
  it('reads Bangkok weekday and time whatever the device zone is', () => {
    expect(bangkokClock(bkk('2026-12-02T07:30:00'))).toMatchObject({ weekday: 3, minutes: 450 });
    expect(bangkokClock(bkk('2026-12-06T23:59:00')).weekday).toBe(7);
  });
  it('shows a breakfast category only in its window and on its days', () => {
    const s = parseSchedule({ days: [1, 2, 3, 4, 5], from: '07:00', to: '11:00' })!;
    expect(scheduleOpenAt(s, bkk('2026-12-02T07:00:00'))).toBe(true);
    expect(scheduleOpenAt(s, bkk('2026-12-02T10:59:00'))).toBe(true);
    expect(scheduleOpenAt(s, bkk('2026-12-02T11:00:00'))).toBe(false);
    expect(scheduleOpenAt(s, bkk('2026-12-06T08:00:00'))).toBe(false); // Sunday
  });
  it('a window over midnight belongs to the day it starts on', () => {
    const s = parseSchedule({ days: [5], from: '22:00', to: '02:00' })!; // Friday night
    expect(scheduleOpenAt(s, bkk('2026-12-04T23:00:00'))).toBe(true); // Fri 23:00
    expect(scheduleOpenAt(s, bkk('2026-12-05T01:30:00'))).toBe(true); // Sat 01:30
    expect(scheduleOpenAt(s, bkk('2026-12-05T02:00:00'))).toBe(false);
    expect(scheduleOpenAt(s, bkk('2026-12-04T01:00:00'))).toBe(false); // Fri 01:00 = Thursday night
  });
  it('no schedule or a bad one means always shown', () => {
    expect(scheduleOpenAt(null, 0)).toBe(true);
    expect(parseSchedule({ days: [], from: '07:00', to: '11:00' })).toBeNull();
    expect(parseSchedule({ days: [1], from: '7:00', to: '11:00' })).toBeNull();
    expect(parseSchedule('x')).toBeNull();
  });
  it('reads a section label', () => {
    expect(parseSection({ th: ' อาหาร ', en: 'Food' })).toEqual({ th: 'อาหาร', en: 'Food' });
    expect(parseSection({ en: 'Food' })).toBeNull();
    expect(parseSection(null)).toBeNull();
  });
});

describe('menu sections', () => {
  const food = { th: 'อาหาร', en: 'Food' };
  const drink = { th: 'เครื่องดื่ม' };
  const now = bkk('2026-12-02T12:00:00');
  it('groups categories by section in order and puts the unlabelled ones last', () => {
    const s = buildSections(
      [
        { id: 'misc', name: { th: 'อื่น ๆ' }, section: null, schedule: null },
        { id: 'soup', name: { th: 'ต้ม' }, section: food, schedule: null },
        { id: 'tea', name: { th: 'ชา' }, section: drink, schedule: null },
        { id: 'fry', name: { th: 'ผัด' }, section: food, schedule: null },
      ],
      now,
    );
    expect(s.map((x) => x.key)).toEqual(['อาหาร', 'เครื่องดื่ม', '']);
    expect(s[0]?.categoryIds).toEqual(['soup', 'fry']);
  });
  it('one plain section when nothing has a section, and a hidden category is left out', () => {
    const s = buildSections(
      [
        { id: 'a', name: { th: 'ก' }, section: null, schedule: null },
        {
          id: 'b',
          name: { th: 'ข' },
          section: null,
          schedule: { days: [3], from: '07:00', to: '11:00' },
        },
      ],
      now,
    );
    expect(s).toEqual([{ key: '', label: null, categoryIds: ['a'] }]);
  });
});

describe('menu search', () => {
  const items = [
    { id: '1', name: { th: 'ข้าวต้มปลา', en: 'Fish rice soup' } },
    { id: '2', name: { th: 'ต้มยำกุ้ง', en: 'Tom yum goong' }, barcode: '885000111' },
    { id: '3', name: { th: 'ผัดไทย', en: 'Pad thai' }, sku: 'PT-01' },
  ];
  it('puts names that start with the query first, then the rest', () => {
    expect(searchMenu(items, 'ต้ม').map((i) => i.id)).toEqual(['2', '1']);
  });
  it('finds English names in any case, barcodes and SKUs', () => {
    expect(searchMenu(items, 'TOM').map((i) => i.id)).toEqual(['2']);
    expect(searchMenu(items, '885000111').map((i) => i.id)).toEqual(['2']);
    expect(searchMenu(items, 'pt-01').map((i) => i.id)).toEqual(['3']);
    expect(searchMenu(items, '   ')).toEqual([]);
  });
});

const T0 = bkk('2026-12-02T12:00:00');
const order = (): OrderDoc =>
  newOrder({
    id: 'o1',
    orgId: 'g',
    storeId: 's',
    number: 'A001',
    channel: 'dine-in',
    tableId: 't1',
    now: T0,
  });
const withLine = (o: OrderDoc, staff: string | null) =>
  addLine(o, {
    lineId: `l${o.lines.length}`,
    item: { id: 'i', name: { th: 'x' }, prices: { base: 100 }, station: 'kitchen' },
    groups: [],
    selected: [],
    quantity: 1,
    staffId: staff,
  });

describe('table status on the floor plan', () => {
  it('free, seated, waiting, served, bill, guest QR and a call, most urgent first', () => {
    expect(tableStatus([], false)).toBe('free');
    const o = order();
    expect(tableStatus([o], false)).toBe('seated');
    const one = withLine(o, 'staff-1');
    expect(tableStatus([one], false)).toBe('waiting');
    const sent = sendNew(one, T0).order;
    expect(tableStatus([sent], false)).toBe('waiting');
    const served = { ...sent, lines: sent.lines.map((l) => ({ ...l, status: 'served' as const })) };
    expect(tableStatus([served], false)).toBe('served');
    expect(tableStatus([withLine(served, null)], false)).toBe('qr');
    expect(tableStatus([markBillPrinted(served, T0)], false)).toBe('bill');
    expect(tableStatus([markBillPrinted(served, T0)], true)).toBe('call');
    expect(tableStatus([{ ...served, status: 'paid' }], false)).toBe('free');
  });
  it('counts whole minutes since the first open bill', () => {
    expect(minutesSeated([order()], T0 + 18 * 60_000 + 30_000)).toBe(18);
    expect(minutesSeated([], T0)).toBeNull();
  });
});

describe('floor-plan layout', () => {
  it('keeps saved boxes and places the others without overlapping them', () => {
    const saved = { x: 0, y: 40, w: 160, h: 120, shape: 'rect' as const, rotation: 0 as const };
    const m = layoutZone([
      { id: 'a', seats: 4, box: saved },
      { id: 'b', seats: 2, box: null },
      { id: 'c', seats: 8, box: null },
    ]);
    expect(m.get('a')).toEqual(saved);
    for (const id of ['b', 'c']) {
      const b = m.get(id)!;
      expect(b.x + b.w).toBeLessThanOrEqual(PLAN_W);
      const apart = b.x >= saved.x + saved.w || b.y >= saved.y + saved.h;
      expect(apart).toBe(true);
    }
    expect(planHeight(m.values())).toBeGreaterThanOrEqual(600);
  });
  it('snaps to the 10-unit grid and keeps the box on the plan', () => {
    expect(snapBox({ x: 993, y: -5, w: 123, h: 87, shape: 'rect', rotation: 0 })).toEqual({
      x: 880,
      y: 0,
      w: 120,
      h: 90,
      shape: 'rect',
      rotation: 0,
    });
  });
  it('draws one seat dot per seat, round tables in a circle, none for a bar counter', () => {
    expect(seatDots({ w: 160, h: 120, shape: 'rect' }, 4)).toHaveLength(4);
    expect(seatDots({ w: 120, h: 120, shape: 'round' }, 6)).toHaveLength(6);
    expect(seatDots({ w: 300, h: 60, shape: 'bar' }, 6)).toHaveLength(0);
  });

  it('places rooms with their own (bigger) first size without overlapping', () => {
    const size = { w: 280, h: 180, shape: 'rect' as const };
    const m = layoutZone(['a', 'b', 'c', 'd'].map((id) => ({ id, seats: 0, box: null, size })));
    const boxes = [...m.values()];
    expect(boxes.every((b) => b.w === 280 && b.h === 180)).toBe(true);
    for (const p of boxes)
      for (const q of boxes)
        if (p !== q)
          expect(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y).toBe(
            true,
          );
  });
});
