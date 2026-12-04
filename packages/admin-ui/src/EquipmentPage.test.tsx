import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { PageContext } from '@bestie/auth';
import { I18nProvider } from '@bestie/i18n';
import { fakeDb } from './fakeDb';
import { EquipmentPage } from './EquipmentPage';

afterEach(cleanup);
const ctx = (client: unknown, over: Partial<PageContext> = {}): PageContext => ({
  path: '/equipment',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['stock.manage', 'staff.manage'],
  isOwner: false,
  isPlatformAdmin: false,
  ...over,
});
const wrap = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);
const view = (over: Record<string, unknown> = {}) => ({
  can_manage: true,
  can_post: true,
  today: '2026-12-04',
  month: '2026-12',
  equipment: [
    {
      id: 'e1',
      name: 'Fryer',
      kind: 'fryer',
      zone: 'Kitchen',
      brand: 'Electrolux',
      serial: 'SN-1',
      warranty_until: '2027-01-10',
      vendor: 'Somchai 081',
      active: true,
      plans: [
        {
          id: 'p1',
          task: 'Change the oil',
          every_days: 7,
          first_due: '2026-11-20',
          last_done: '2026-11-26',
          next_due: '2026-12-03',
          active: true,
        },
      ],
    },
    { id: 'e2', name: 'Ice machine', kind: 'ice', zone: '', active: true, plans: [] },
  ],
  breakdowns: [
    {
      id: 'b1',
      equipment_id: 'e2',
      problem: 'Dripping water',
      urgent: true,
      status: 'open',
      reported_at: '2026-12-04T02:00:00Z',
      by: 'Cashier',
    },
  ],
  services: [
    {
      id: 's1',
      equipment_id: 'e1',
      kind: 'planned',
      done_on: '2026-12-01',
      cost: 45000,
      posted: false,
      by: 'Cook',
    },
    {
      id: 's2',
      equipment_id: 'e2',
      kind: 'repair',
      done_on: '2026-12-02',
      cost: 280000,
      posted: false,
      technician: 'Samui Service',
      has_photo: true,
    },
  ],
  cost: { total: 325000, posted: 0, unposted: 325000 },
  ...over,
});
const db = (
  rpc: Record<string, { data?: unknown; error?: { code: string } | null }> = {},
  v = view(),
) =>
  fakeDb(
    { staff: [{ id: 'st1', display_name: 'Cook' }], fridges: [] },
    { rpc: { equipment_view: { data: v }, ...rpc } },
  );

describe('<EquipmentPage>', () => {
  it('shows breakdowns, what is due, the register and the month cost', async () => {
    wrap(<EquipmentPage ctx={ctx(db().client)} />);
    expect((await screen.findAllByText('Fryer')).length).toBeGreaterThan(0);
    expect(screen.getByText('Dripping water')).toBeTruthy();
    expect(screen.getByText('Overdue')).toBeTruthy();
    expect(screen.getByText('Under warranty')).toBeTruthy();
    expect(
      screen.getByText(/Total ฿3,250 · posted to the P&L ฿0 · not posted ฿3,250/),
    ).toBeTruthy();
    expect(screen.getAllByRole('table').length).toBe(1);
  });

  it('staff report a breakdown; they see no costs and no management buttons', async () => {
    const d = db(
      { report_breakdown: { data: { id: 'x', replay: false } } },
      view({ can_manage: false, can_post: false, services: null, cost: null }),
    );
    wrap(<EquipmentPage ctx={ctx(d.client, { permissions: ['order.create'] })} />);
    await screen.findByText('Dripping water');
    expect(screen.queryByText('Monthly maintenance cost')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add equipment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'In repair' })).toBeNull();
    const form = screen.getByRole('form', { name: 'Report a breakdown' });
    await userEvent.click(within(form).getByRole('button', { name: 'Report it' }));
    expect(await screen.findByText('Choose the equipment and write what is wrong.')).toBeTruthy();
    await userEvent.selectOptions(within(form).getByLabelText('Equipment'), 'e1');
    await userEvent.type(within(form).getByLabelText('What is wrong'), 'Not heating');
    await userEvent.click(within(form).getByLabelText('Urgent (we cannot work without it)'));
    await userEvent.click(within(form).getByRole('button', { name: 'Report it' }));
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'report_breakdown')).toBe(true));
    const p = (
      d.rpcs.find((r) => r.fn === 'report_breakdown')!.args as { p: Record<string, unknown> }
    ).p;
    expect(p).toMatchObject({ equipment_id: 'e1', problem: 'Not heating', urgent: true });
    expect(typeof p.client_id).toBe('string');
    expect(await screen.findByText('Reported. The managers have been told.')).toBeTruthy();
  });

  it('records a planned task done with its cost in satang and previews the next due date', async () => {
    const d = db({ record_equipment_service: { data: { id: 'x', replay: false } } });
    wrap(<EquipmentPage ctx={ctx(d.client)} />);
    await screen.findByText('Dripping water');
    await userEvent.click(screen.getByRole('button', { name: 'Record it as done' }));
    const form = screen.getByRole('form', { name: 'Record a service' });
    expect(
      within(form).getByText(/After this, the next due date will be 11 Dec 2026/),
    ).toBeTruthy();
    await userEvent.selectOptions(within(form).getByLabelText('Done by (staff)'), 'st1');
    await userEvent.type(within(form).getByLabelText('Cost (baht)'), '450.50');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'record_equipment_service')).toBe(true));
    const p = (
      d.rpcs.find((r) => r.fn === 'record_equipment_service')!.args as {
        p: Record<string, unknown>;
      }
    ).p;
    expect(p).toMatchObject({
      equipment_id: 'e1',
      plan_id: 'p1',
      kind: 'planned',
      done_on: '2026-12-04',
      done_by: 'st1',
      cost: 45050,
    });
  });

  it('a manager moves a breakdown on and posts the month to the P&L by pressing the button', async () => {
    const d = db({
      set_breakdown_status: { data: null },
      post_maintenance_expense: { data: { expense_id: 'x1', amount: 325000, services: 2 } },
    });
    wrap(<EquipmentPage ctx={ctx(d.client)} />);
    await screen.findByText('Dripping water');
    expect(d.rpcs.some((r) => r.fn === 'post_maintenance_expense')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'In repair' }));
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'set_breakdown_status')).toBe(true));
    expect(d.rpcs.find((r) => r.fn === 'set_breakdown_status')!.args).toEqual({
      p: { id: 'b1', status: 'in_repair' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Post ฿3,250 to the daily P&L' }));
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'post_maintenance_expense')).toBe(true));
    expect(d.rpcs.find((r) => r.fn === 'post_maintenance_expense')!.args).toEqual({
      p: { store_id: 's1', month: '2026-12' },
    });
    expect(await screen.findByText('฿3,250 of maintenance posted to the daily P&L.')).toBeTruthy();
  });

  it('adds equipment', async () => {
    const d = db({ save_equipment: { data: 'e3' } });
    wrap(<EquipmentPage ctx={ctx(d.client)} />);
    await screen.findByText('Dripping water');
    await userEvent.click(screen.getByRole('button', { name: 'Add equipment' }));
    const form = screen.getByRole('form', { name: 'Add equipment' });
    await userEvent.type(within(form).getByLabelText('Name'), 'Oven');
    await userEvent.selectOptions(within(form).getByLabelText('Kind'), 'oven');
    await userEvent.type(within(form).getByLabelText('Warranty until'), '2027-12-31');
    await userEvent.click(within(form).getByRole('button', { name: 'Save the equipment' }));
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'save_equipment')).toBe(true));
    expect((d.rpcs.find((r) => r.fn === 'save_equipment')!.args as { p: unknown }).p).toMatchObject(
      {
        store_id: 's1',
        name: 'Oven',
        kind: 'oven',
        warranty_until: '2027-12-31',
        fridge_id: null,
      },
    );
  });
});
