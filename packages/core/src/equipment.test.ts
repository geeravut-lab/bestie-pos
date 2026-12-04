import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EQUIPMENT_KINDS,
  addMonths,
  costByEquipment,
  daysBetween,
  dueList,
  nextDueAfter,
  parseEquipmentView,
  planState,
  underWarranty,
} from './equipment';

const view = parseEquipmentView({
  can_manage: true,
  can_post: false,
  today: '2026-12-04',
  month: '2026-12',
  equipment: [
    {
      id: 'e1',
      name: 'Fryer',
      kind: 'fryer',
      zone: 'Kitchen',
      warranty_until: '2027-01-10',
      plans: [
        {
          id: 'p1',
          task: 'Oil',
          every_days: 7,
          first_due: '2026-11-20',
          last_done: '2026-11-27',
          next_due: '2026-12-04',
        },
        {
          id: 'p2',
          task: 'Deep clean',
          every_months: 1,
          first_due: '2026-12-09',
          next_due: '2026-12-09',
        },
        {
          id: 'p3',
          task: 'Thermostat',
          every_months: 12,
          first_due: '2027-06-01',
          next_due: '2027-06-01',
        },
      ],
    },
    {
      id: 'e2',
      name: 'Walk-in',
      kind: 'rocket',
      fridge_id: 'f1',
      fridge: 'Walk-in',
      plans: [
        {
          id: 'p4',
          task: 'Condenser',
          every_months: 3,
          first_due: '2026-11-01',
          next_due: '2026-11-01',
        },
      ],
    },
    {
      id: 'e3',
      name: 'Old oven',
      kind: 'oven',
      active: false,
      plans: [
        { id: 'p5', task: 'x', every_days: 1, first_due: '2026-01-01', next_due: '2026-01-01' },
      ],
    },
  ],
  breakdowns: [
    {
      id: 'b1',
      equipment_id: 'e1',
      problem: 'Not heating',
      urgent: true,
      status: 'in_repair',
      reported_at: '2026-12-04T02:00:00Z',
      by: 'Cook',
    },
  ],
  services: [
    {
      id: 's1',
      equipment_id: 'e1',
      kind: 'planned',
      done_on: '2026-12-01',
      cost: 50000,
      posted: true,
    },
    {
      id: 's2',
      equipment_id: 'e2',
      kind: 'repair',
      done_on: '2026-12-02',
      cost: 150000,
      has_photo: true,
    },
    { id: 's3', equipment_id: 'e1', kind: 'inspection', done_on: '2026-12-03', cost: '0' },
  ],
  cost: { total: 200000, posted: 50000, unposted: 150000 },
});

describe('the maintenance view from the database', () => {
  it('keeps known values and falls back for the rest', () => {
    expect(view.equipment.map((e) => e.kind)).toEqual(['fryer', 'other', 'oven']);
    expect(view.equipment[1]).toMatchObject({ fridge: 'Walk-in', fridgeId: 'f1', zone: '' });
    expect(view.breakdowns[0]).toMatchObject({ status: 'in_repair', urgent: true, by: 'Cook' });
    expect(view.services?.[1]).toMatchObject({ hasPhoto: true, posted: false, cost: 150000 });
    expect(view.cost).toEqual({ total: 200000, posted: 50000, unposted: 150000 });
  });
  it('a person who may not see costs gets none', () => {
    const v = parseEquipmentView({ equipment: [], services: null, cost: null });
    expect(v.services).toBeNull();
    expect(v.cost).toBeNull();
  });
});

describe('due dates', () => {
  it('days between Bangkok dates', () => {
    expect(daysBetween('2026-12-04', '2026-12-11')).toBe(7);
    expect(daysBetween('2026-12-04', '2026-11-30')).toBe(-4);
  });
  it('overdue / due / soon / ok', () => {
    expect(planState('2026-12-03', '2026-12-04')).toBe('overdue');
    expect(planState('2026-12-04', '2026-12-04')).toBe('due');
    expect(planState('2026-12-11', '2026-12-04')).toBe('soon');
    expect(planState('2026-12-12', '2026-12-04')).toBe('ok');
  });
  it('months are added like Postgres (clamped to the end of the month)', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(addMonths('2026-12-04', 12)).toBe('2027-12-04');
  });
  it('the next due date after a service (a later last-done date wins)', () => {
    expect(nextDueAfter({ everyDays: 7, everyMonths: null, lastDone: null }, '2026-12-04')).toBe(
      '2026-12-11',
    );
    expect(nextDueAfter({ everyDays: null, everyMonths: 3, lastDone: null }, '2026-11-30')).toBe(
      '2027-02-28',
    );
    expect(
      nextDueAfter({ everyDays: 7, everyMonths: null, lastDone: '2026-12-10' }, '2026-12-04'),
    ).toBe('2026-12-17');
  });
  it('lists what needs doing, most urgent first, never switched-off equipment', () => {
    expect(dueList(view.equipment, '2026-12-04').map((r) => [r.plan.id, r.state])).toEqual([
      ['p4', 'overdue'],
      ['p1', 'due'],
      ['p2', 'soon'],
    ]);
  });
  it('warranty', () => {
    expect(underWarranty(view.equipment[0]!, '2026-12-04')).toBe(true);
    expect(underWarranty(view.equipment[0]!, '2027-01-11')).toBe(false);
    expect(underWarranty(view.equipment[1]!, '2026-12-04')).toBeNull();
  });
});

describe('cost', () => {
  it('per equipment, largest first', () => {
    expect(costByEquipment(view.services ?? [])).toEqual([
      { equipmentId: 'e2', cost: 150000, count: 1 },
      { equipmentId: 'e1', cost: 50000, count: 2 },
    ]);
  });
});

describe('the database knows the same kinds', () => {
  const dir = new URL('../../../supabase/migrations/', import.meta.url);
  const file = readdirSync(dir).find((f) => f.endsWith('_food_safety_maintenance.sql')) ?? '';
  const sql = readFileSync(new URL(file, dir), 'utf8');
  it('equipment kinds', () => {
    const m = /check \(kind in \('fridge', 'freezer'([^)]+)\)\)/.exec(sql)!;
    const kinds = `'fridge', 'freezer'${m[1]}`.match(/'([a-z]+)'/g)!.map((x) => x.slice(1, -1));
    expect(kinds).toEqual([...EQUIPMENT_KINDS]);
  });
});
