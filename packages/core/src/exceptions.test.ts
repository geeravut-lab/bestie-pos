import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXCEPTION_THRESHOLDS,
  compFormProblem,
  exceptionsCsv,
  parseCompsReport,
  parseExceptionThresholds,
  parseExceptions,
  thresholdsPayload,
} from './exceptions';

const row = {
  staff_id: 's1',
  name: 'Noi',
  bills: 2,
  sales: 10000,
  void_lines: 1,
  void_lines_value: 10000,
  void_bills: 1,
  void_bills_value: 5000,
  discounts: 1,
  discounts_value: 3000,
  comps: 1,
  comps_value: 20000,
  offmenu: 1,
  offmenu_value: 8000,
  drawer: 6,
  returns: 0,
  returns_value: 0,
  shifts: 1,
  variance_abs: 30000,
  variance_net: -30000,
  approvals: 0,
  flags: ['voids', 'drawer', 'not_a_flag'],
};

describe('comps (migration 107)', () => {
  it('checks the comp form like the server does', () => {
    expect(compFormProblem({ reason: '', guestName: '', purpose: '' })).toBe('reason');
    expect(compFormProblem({ reason: 'friends', guestName: '', purpose: '' })).toBe('reason');
    expect(compFormProblem({ reason: 'marketing', guestName: 'x'.repeat(81), purpose: '' })).toBe(
      'guest',
    );
    expect(compFormProblem({ reason: 'tasting', guestName: '', purpose: 'y'.repeat(201) })).toBe(
      'purpose',
    );
    expect(
      compFormProblem({ reason: 'service_recovery', guestName: 'A', purpose: 'B' }),
    ).toBeNull();
  });
  it('reads the comps report', () => {
    const r = parseCompsReport({
      from: '2026-12-01',
      to: '2026-12-04',
      totals: { comps: 1, menu_value: 20000, cost: 6000 },
      by_reason: [{ reason: 'marketing', comps: 1, menu_value: 20000, cost: 6000 }],
      by_approver: [{ staff_id: 'm', name: 'Manager', comps: 1, menu_value: 20000 }],
      comps: [
        {
          id: 'c',
          at: '2026-12-04T05:00:00Z',
          number: 'A001',
          paid: true,
          reason: 'marketing',
          guest_name: 'Blogger',
          purpose: null,
          requested_by: 'Noi',
          approved_by: 'Manager',
          menu_value: 20000,
          cost: 6000,
        },
      ],
    })!;
    expect(r.totals).toEqual({ comps: 1, menuValue: 20000, cost: 6000 });
    expect(r.comps[0]).toMatchObject({ guestName: 'Blogger', purpose: null, paid: true });
    expect(parseCompsReport(null)).toBeNull();
  });
});

describe('exceptions per person (migration 107)', () => {
  it('reads the rows and keeps only known flags', () => {
    const r = parseExceptions({
      from: '2026-12-01',
      to: '2026-12-04',
      shift: null,
      thresholds: { void_rate_bps: 200, drawer_max: null },
      shop: { bills: 10, sales: 50000 },
      rows: [row],
    })!;
    expect(r.rows[0]).toMatchObject({ name: 'Noi', drawer: 6, varianceNet: -30000 });
    expect(r.rows[0]!.flags).toEqual(['voids', 'drawer']);
    expect(r.thresholds.voidRateBps).toBe(200);
    expect(r.thresholds.drawerMax).toBeNull();
  });
  it('defaults the thresholds and sends them back in the database shape (null = off)', () => {
    expect(parseExceptionThresholds(undefined)).toEqual(DEFAULT_EXCEPTION_THRESHOLDS);
    expect(
      thresholdsPayload('s', { ...DEFAULT_EXCEPTION_THRESHOLDS, drawerMax: null }),
    ).toMatchObject({ store_id: 's', void_rate_bps: 200, drawer_max: null, variance_max: 20000 });
  });
  it('writes the CSV with baht decimals and translated flags', () => {
    const r = parseExceptions({ rows: [row, { ...row, staff_id: null, name: null, flags: [] }] })!;
    const csv = exceptionsCsv(r.rows, ['Name', 'Bills'], {
      unknown: 'Unknown',
      flag: (f) => f.toUpperCase(),
    });
    expect(csv).toContain(
      "Noi,2,100.00,2,150.00,1,30.00,1,200.00,1,6,0,0.00,'-300.00,0,VOIDS / DRAWER",
    );
    expect(csv).toContain('Unknown,');
  });
});
