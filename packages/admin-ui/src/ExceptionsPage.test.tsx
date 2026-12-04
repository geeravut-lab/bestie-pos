import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { ExceptionsPage } from './ExceptionsPage';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
const ctx = (
  client: unknown,
  perms: PageContext['permissions'] = ['report.view', 'staff.manage'],
): PageContext => ({
  path: '/exceptions',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: perms,
  isOwner: false,
  isPlatformAdmin: false,
});
const mount = (c: PageContext) =>
  render(
    <I18nProvider initialLang="en">
      <ExceptionsPage ctx={c} />
    </I18nProvider>,
  );
const person = (name: string, flags: string[], over: Record<string, number> = {}) => ({
  staff_id: name,
  name,
  bills: 2,
  sales: 10_000,
  void_lines: 1,
  void_lines_value: 10_000,
  void_bills: 0,
  void_bills_value: 0,
  discounts: 1,
  discounts_value: 3_000,
  comps: 0,
  comps_value: 0,
  offmenu: 0,
  offmenu_value: 0,
  drawer: 6,
  returns: 0,
  returns_value: 0,
  shifts: 1,
  variance_abs: 30_000,
  variance_net: -30_000,
  approvals: 0,
  flags,
  ...over,
});
const report = {
  from: '2026-12-01',
  to: '2026-12-04',
  shift: null,
  thresholds: {},
  shop: { bills: 4, sales: 20_000 },
  rows: [
    person('Noi', ['voids', 'drawer', 'variance']),
    person('Manager', [], { approvals: 3, drawer: 0, shifts: 0 }),
  ],
};

describe('exceptions per person (restaurant ops round 3)', () => {
  it('lists people with their exceptions, flagged rows first with the reasons', async () => {
    const db = fakeDb({ shifts: [] }, { rpc: { exceptions_report: { data: report } } });
    mount(ctx(db.client));
    expect(await screen.findByText('Noi')).toBeTruthy();
    const rows = screen.getAllByRole('row');
    expect(within(rows[1]!).getByText('Many voids')).toBeTruthy();
    expect(within(rows[1]!).getByText('Drawer opened often')).toBeTruthy();
    expect(rows[1]!.className).toContain('is-flagged');
    expect(within(rows[2]!).getByText('Manager')).toBeTruthy();
    expect(db.rpcs[0]?.fn).toBe('exceptions_report');
  });

  it('one closed shift: asks for that shift only', async () => {
    const db = fakeDb(
      {
        shifts: [
          { id: 'sh1', opened_at: '2026-12-04T02:00:00Z', closed_at: '2026-12-04T10:00:00Z' },
        ],
      },
      { rpc: { exceptions_report: { data: report } } },
    );
    mount(ctx(db.client));
    await screen.findByText('Noi');
    await userEvent.selectOptions(await screen.findByLabelText('Shift'), 'sh1');
    await waitFor(() =>
      expect(
        db.rpcs.some(
          (r) =>
            r.fn === 'exceptions_report' &&
            (r.args as { p: { shift_id?: string } }).p.shift_id === 'sh1',
        ),
      ).toBe(true),
    );
  });

  it('the CSV export is audited as export.report', async () => {
    const created = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: () => {} });
    const db = fakeDb({ shifts: [] }, { rpc: { exceptions_report: { data: report } } });
    mount(ctx(db.client));
    await screen.findByText('Noi');
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'write_audit')).toBe(true));
    const audit = db.rpcs.find((r) => r.fn === 'write_audit')!.args as { p_action: string };
    expect(audit.p_action).toBe('export.report');
    expect(created).toHaveBeenCalled();
  });

  it('shows the comps report by reason and bill', async () => {
    const db = fakeDb(
      { shifts: [] },
      {
        rpc: {
          exceptions_report: { data: report },
          comps_report: {
            data: {
              totals: { comps: 1, menu_value: 20_000, cost: 6_000 },
              by_reason: [
                { reason: 'service_recovery', comps: 1, menu_value: 20_000, cost: 6_000 },
              ],
              by_approver: [{ staff_id: 'm', name: 'Manager', comps: 1, menu_value: 20_000 }],
              comps: [
                {
                  id: 'c1',
                  at: '2026-12-04T05:00:00Z',
                  number: 'A001',
                  paid: true,
                  reason: 'service_recovery',
                  guest_name: 'Table 4',
                  purpose: 'cold soup',
                  requested_by: 'Noi',
                  approved_by: 'Manager',
                  menu_value: 20_000,
                  cost: 6_000,
                },
              ],
            },
          },
        },
      },
    );
    mount(ctx(db.client));
    await userEvent.click(screen.getByRole('tab', { name: 'Comps' }));
    expect((await screen.findAllByText('Service recovery')).length).toBe(2);
    expect(screen.getByText('cold soup')).toBeTruthy();
    expect(screen.getByText('A001')).toBeTruthy();
  });

  it('saves the thresholds as data (an empty box switches a check off)', async () => {
    const db = fakeDb(
      {},
      {
        rpc: {
          exception_settings: {
            data: {
              void_rate_bps: 200,
              discount_bps: 500,
              comp_bps: 300,
              return_bps: 300,
              offmenu_max: 10,
              drawer_max: 5,
              variance_max: 20_000,
            },
          },
          save_exception_settings: { data: {} },
        },
      },
    );
    mount(ctx(db.client));
    await userEvent.click(screen.getByRole('tab', { name: 'Thresholds' }));
    const drawer = await screen.findByLabelText(
      'Drawer opened without a sale, at most (times per period)',
    );
    await userEvent.clear(drawer);
    const disc = screen.getByLabelText('Discounts, at most (% of sales)');
    await userEvent.clear(disc);
    await userEvent.type(disc, '7.5');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(db.rpcs.find((r) => r.fn === 'save_exception_settings')?.args).toEqual({
        p: {
          store_id: 's1',
          void_rate_bps: 200,
          discount_bps: 750,
          comp_bps: 300,
          return_bps: 300,
          offmenu_max: 10,
          drawer_max: null,
          variance_max: 20_000,
        },
      }),
    );
  });

  it('people without report rights see nothing', () => {
    mount(ctx(fakeDb({}).client, ['order.create']));
    expect(screen.queryByRole('tab', { name: 'People' })).toBeNull();
  });
});
