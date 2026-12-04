import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { addDaysIso, mondayOf } from '@bestie/core';
import { LabourPage } from './LabourPage';
import { VendorPricesPage } from './VendorPricesPage';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
const ctx = (client: unknown, path: string, perms: PageContext['permissions']): PageContext => ({
  path,
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: perms,
  isOwner: false,
  isPlatformAdmin: false,
});
const mount = (el: ReactElement) => render(<I18nProvider initialLang="en">{el}</I18nProvider>);

// one past day of each weekday: 20 bills and 6,000.00 at noon
const history = {
  weeks: 4,
  from: '2026-11-01',
  to: '2026-11-30',
  days: [1, 2, 3, 4, 5, 6, 7].map((dow) => ({
    d: `2026-11-0${dow}`,
    dow,
    sales: 600_000,
    bills: 20,
  })),
  hours: [1, 2, 3, 4, 5, 6, 7].map((dow) => ({
    d: `2026-11-0${dow}`,
    h: 12,
    sales: 600_000,
    bills: 20,
  })),
};
const labourDb = () =>
  fakeDb(
    {
      store_labour_settings: [],
      staffing_rules: [
        {
          id: 'r1',
          role_id: 'w',
          bills_per_person: 10,
          sales_per_person: null,
          min_people: 1,
          max_people: null,
          hourly_cost: 5000,
        },
      ],
      roles: [{ id: 'w', name: 'Waiter', built_in: 'waiter' }],
      staff: [
        { id: 'n1', display_name: 'Nok', role_id: 'w', store_id: null },
        { id: 'c1', display_name: 'Cook', role_id: 'k', store_id: null },
      ],
      staff_schedule: [],
    },
    { rpc: { labour_history: { data: history } } },
  );

describe('schedule by sales', () => {
  it('shows the estimate of the week, people per hour and the labour share', async () => {
    const db = labourDb();
    mount(<LabourPage ctx={ctx(db.client, '/labour', ['report.view', 'staff.manage'])} />);
    expect(await screen.findByText(/the same weekday over the last 4 weeks/)).toBeTruthy();
    // one waiter every open hour (12 h × 7 days), at 50.00 an hour = 4,200.00 = 10 % of 42,000.00 of sales
    expect(screen.getByText('84 h')).toBeTruthy();
    expect(screen.getByText(/Suggested labour .*4,200 \(10 % of sales\)/)).toBeTruthy();
    const week = addDaysIso(
      mondayOf(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date())),
      7,
    );
    expect(db.rpcs.find((r) => r.fn === 'labour_history')?.args).toEqual({
      p: { store_id: 's1', week_start: week },
    });
  });

  it('saves the suggested shifts only for a person the manager picked', async () => {
    const db = labourDb();
    mount(<LabourPage ctx={ctx(db.client, '/labour', ['report.view', 'staff.manage'])} />);
    const pickers = await screen.findAllByLabelText('Pick a person');
    expect(pickers).toHaveLength(2); // 10:00–18:00 and 18:00–22:00
    // only waiters are offered for a waiter's shift
    expect(pickers[0]!.querySelectorAll('option')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: "Save this day's shifts" }));
    expect(await screen.findByText('No shift has a person yet')).toBeTruthy();
    expect(db.rpcs.some((r) => r.fn === 'save_planned_shift')).toBe(false);
    await userEvent.selectOptions(pickers[0]!, 'n1');
    await userEvent.click(screen.getByRole('button', { name: "Save this day's shifts" }));
    await waitFor(() =>
      expect(db.rpcs.filter((r) => r.fn === 'save_planned_shift')).toHaveLength(1),
    );
    const week = addDaysIso(
      mondayOf(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date())),
      7,
    );
    expect(db.rpcs.find((r) => r.fn === 'save_planned_shift')?.args).toEqual({
      p: {
        store_id: 's1',
        staff_id: 'n1',
        starts_at: `${week}T10:00:00+07:00`,
        ends_at: `${week}T18:00:00+07:00`,
      },
    });
  });

  it('saves a staffing rule in satang', async () => {
    const db = labourDb();
    mount(<LabourPage ctx={ctx(db.client, '/labour', ['report.view', 'staff.manage'])} />);
    await userEvent.type(await screen.findByLabelText('Sales per person per hour (baht)'), '3000');
    await userEvent.type(screen.getByLabelText('Cost per hour (baht)'), '62.5');
    await userEvent.click(screen.getByRole('button', { name: 'Save the rule' }));
    await waitFor(() =>
      expect(db.rpcs.find((r) => r.fn === 'save_staffing_rule')?.args).toEqual({
        p: {
          store_id: 's1',
          role_id: 'w',
          bills_per_person: null,
          sales_per_person: 300_000,
          min_people: 0,
          max_people: null,
          hourly_cost: 6250,
        },
      }),
    );
  });

  it("sets a person's own cost per hour (migration 114); empty uses the role's", async () => {
    const db = fakeDb(
      {
        store_labour_settings: [],
        staffing_rules: [],
        roles: [{ id: 'w', name: 'Waiter', built_in: 'waiter' }],
        staff: [{ id: 'n1', display_name: 'Nok', role_id: 'w', store_id: null }],
        staff_schedule: [],
      },
      {
        rpc: {
          labour_history: { data: history },
          labour_cost_setup: {
            data: {
              labour_from_hours: true,
              can_edit: true,
              staff: [
                {
                  staff_id: 'n1',
                  name: 'Nok',
                  role_id: 'w',
                  hourly_cost: null,
                  role_hourly_cost: 5000,
                },
                {
                  staff_id: 'm1',
                  name: 'Mai',
                  role_id: 'w',
                  hourly_cost: 8000,
                  role_hourly_cost: 5000,
                },
              ],
            },
          },
          save_staff_hourly_cost: { data: {} },
        },
      },
    );
    mount(<LabourPage ctx={ctx(db.client, '/labour', ['report.view', 'staff.manage'])} />);
    const card = await screen.findByRole('region', { name: 'Cost per hour of each person' });
    const mai = within(card).getByLabelText('Cost per hour of Mai (baht)') as HTMLInputElement;
    expect(mai.value).toBe('80');
    await userEvent.type(within(card).getByLabelText('Cost per hour of Nok (baht)'), 'abc');
    const [saveNok, saveMai] = within(card).getAllByRole('button', { name: 'Save' });
    await userEvent.click(saveNok!);
    expect(await within(card).findByText(/Type the cost in baht/)).toBeTruthy();
    expect(db.rpcs.some((r) => r.fn === 'save_staff_hourly_cost')).toBe(false);
    await userEvent.clear(within(card).getByLabelText('Cost per hour of Nok (baht)'));
    await userEvent.type(within(card).getByLabelText('Cost per hour of Nok (baht)'), '62.5');
    await userEvent.click(saveNok!);
    await waitFor(() =>
      expect(db.rpcs.find((r) => r.fn === 'save_staff_hourly_cost')?.args).toEqual({
        p: { store_id: 's1', staff_id: 'n1', hourly_cost: 6250 },
      }),
    );
    expect(await screen.findByText('Saved the cost per hour of Nok')).toBeTruthy();
    await userEvent.clear(mai);
    await userEvent.click(saveMai!);
    await waitFor(() =>
      expect(db.rpcs.filter((r) => r.fn === 'save_staff_hourly_cost').at(-1)?.args).toEqual({
        p: { store_id: 's1', staff_id: 'm1', hourly_cost: null },
      }),
    );
  });

  it('no rates card before migration 114', async () => {
    const db = labourDb();
    mount(<LabourPage ctx={ctx(db.client, '/labour', ['report.view', 'staff.manage'])} />);
    expect(await screen.findByText('84 h')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Cost per hour of each person' })).toBeNull();
  });

  it('report.view sees the plan but cannot change it', async () => {
    const db = labourDb();
    mount(<LabourPage ctx={ctx(db.client, '/labour', ['report.view'])} />);
    expect(await screen.findByText('84 h')).toBeTruthy();
    expect(screen.queryByRole('button', { name: "Save this day's shifts" })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save the rule' })).toBeNull();
  });

  it('nobody else', () => {
    const db = labourDb();
    mount(<LabourPage ctx={ctx(db.client, '/labour', ['order.create'])} />);
    expect(screen.queryByText('Schedule by sales')).toBeNull();
  });

  it('a shop open 17:00–02:00: the hours after midnight belong to the day that opened them (migration 115)', async () => {
    // every weekday: 8 bills at 18:00 and 8 at 01:00 the next morning (slot 25, already bucketed by the database)
    const night = {
      weeks: 4,
      from: '2026-11-01',
      to: '2026-11-30',
      shift: 2,
      days: [1, 2, 3, 4, 5, 6, 7].map((dow) => ({
        d: `2026-11-0${dow}`,
        dow,
        sales: 400_000,
        bills: 16,
      })),
      hours: [1, 2, 3, 4, 5, 6, 7].flatMap((dow) => [
        { d: `2026-11-0${dow}`, h: 18, sales: 200_000, bills: 8 },
        { d: `2026-11-0${dow}`, h: 25, sales: 200_000, bills: 8 },
      ]),
    };
    const db = fakeDb(
      {
        store_labour_settings: [
          {
            weeks: 4,
            open_hour: 17,
            close_hour: 26,
            closed_days: [],
            min_shift_hours: 4,
            max_shift_hours: 9,
          },
        ],
        staffing_rules: [
          {
            id: 'r1',
            role_id: 'w',
            bills_per_person: 10,
            sales_per_person: null,
            min_people: 1,
            max_people: null,
            hourly_cost: null,
          },
        ],
        roles: [{ id: 'w', name: 'Waiter', built_in: 'waiter' }],
        staff: [{ id: 'n1', display_name: 'Nok', role_id: 'w', store_id: null }],
        staff_schedule: [],
      },
      { rpc: { labour_history: { data: night } } },
    );
    mount(<LabourPage ctx={ctx(db.client, '/labour', ['report.view', 'staff.manage'])} />);
    // the hour table runs 17:00 … 01:00 of the next morning
    expect(await screen.findByRole('cell', { name: '01:00 +1' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: '17:00' })).toBeTruthy();
    expect(screen.queryByRole('cell', { name: '02:00 +1' })).toBeNull();
    // one shift covers the whole night and ends at 02:00 the next morning
    const ends = screen.getAllByLabelText('End') as HTMLSelectElement[];
    expect(ends).toHaveLength(1);
    expect(ends[0]!.value).toBe('26');
    expect(ends[0]!.selectedOptions[0]!.textContent).toBe('02:00 +1');
    await userEvent.selectOptions(screen.getByLabelText('Pick a person'), 'n1');
    await userEvent.click(screen.getByRole('button', { name: "Save this day's shifts" }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'save_planned_shift')).toBe(true));
    const week = addDaysIso(
      mondayOf(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date())),
      7,
    );
    expect(db.rpcs.find((r) => r.fn === 'save_planned_shift')?.args).toEqual({
      p: {
        store_id: 's1',
        staff_id: 'n1',
        starts_at: `${week}T17:00:00+07:00`,
        ends_at: `${addDaysIso(week, 1)}T02:00:00+07:00`,
      },
    });
    // the settings show the clock hour (2) and save it as 26 again
    expect((screen.getByLabelText('Closes (hour)') as HTMLInputElement).value).toBe('2');
    await userEvent.click(screen.getByRole('button', { name: 'Save the settings' }));
    await waitFor(() =>
      expect(db.rpcs.find((r) => r.fn === 'save_labour_settings')?.args).toMatchObject({
        p: { open_hour: 17, close_hour: 26 },
      }),
    );
  });
});

const compare = {
  days: 90,
  tolerance_bps: 500,
  items: [
    {
      item_id: 'flour',
      name: { th: 'แป้ง', en: 'Flour' },
      unit: 'g',
      bought_qty: 3500,
      spent: 13900,
      cheapest_supplier_id: 'B',
      cheapest_cost: 3000,
      saving: 3400,
      suppliers: [
        {
          supplier_id: 'B',
          name: 'B Market',
          deliveries: 1,
          qty: 500,
          last_cost: 3000,
          last_at: '2026-12-04T05:00:00Z',
          avg_cost: 3000,
          min_cost: 3000,
          first_cost: 3000,
          trend_bps: null,
          quote: null,
          above_quote_bps: null,
          quote_beaten_by: null,
        },
        {
          supplier_id: 'A',
          name: 'A Mill',
          deliveries: 2,
          qty: 3000,
          last_cost: 4400,
          last_at: '2026-12-04T06:00:00Z',
          avg_cost: 4133,
          min_cost: 4000,
          first_cost: 4000,
          trend_bps: 1000,
          quote: {
            id: 'q',
            cost_per_1000: 3500,
            price: 3500,
            per_qty: 1000,
            valid_from: '2026-12-04',
            valid_to: null,
          },
          above_quote_bps: 2571,
          quote_beaten_by: 3000,
        },
      ],
    },
  ],
};
const vendorDb = () =>
  fakeDb(
    {
      stock_items: [{ id: 'flour', name: { th: 'แป้ง', en: 'Flour' }, unit: 'g' }],
      suppliers: [
        { id: 'A', name: 'A Mill' },
        { id: 'B', name: 'B Market' },
      ],
      stock_packs: [{ id: 'bag', item_id: 'flour', name: 'bag 1 kg', qty: 1000 }],
      supplier_quotes: [],
    },
    { rpc: { vendor_price_compare: { data: compare } } },
  );

describe('compare supplier prices', () => {
  it('shows prices per kg, the cheapest supplier, the estimated saving and the flags', async () => {
    const db = vendorDb();
    mount(<VendorPricesPage ctx={ctx(db.client, '/supplier-prices', ['stock.view'])} />);
    expect(await screen.findByRole('heading', { name: 'Flour' })).toBeTruthy();
    expect(screen.getByText(/Lowest latest price: B Market .*30\/kg/)).toBeTruthy();
    expect(screen.getByText(/would have saved .*34 /)).toBeTruthy();
    expect(screen.getByText('Delivered 25.71 % above the quote')).toBeTruthy();
    expect(screen.getByText(/Another supplier delivered cheaper/)).toBeTruthy();
    expect(screen.getByText('up 10 %')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save the quote' })).toBeNull();
    expect(db.rpcs[0]).toEqual({
      fn: 'vendor_price_compare',
      args: { p: { store_id: 's1', days: 90 } },
    });
  });

  it('saves a quote for a pack and shows it per kg first', async () => {
    const db = vendorDb();
    mount(
      <VendorPricesPage ctx={ctx(db.client, '/supplier-prices', ['stock.view', 'stock.manage'])} />,
    );
    await userEvent.selectOptions(await screen.findByLabelText('This price is for'), 'bag');
    await userEvent.type(screen.getByLabelText('Price (baht)'), '35');
    expect(screen.getByText(/= .*35 per kg/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save the quote' }));
    await waitFor(() =>
      expect(db.rpcs.find((r) => r.fn === 'save_supplier_quote')?.args).toMatchObject({
        p: { item_id: 'flour', supplier_id: 'A', pack_id: 'bag', price: 3500, valid_to: null },
      }),
    );
  });

  it('a quote by a typed quantity: 2.5 kg for 100.00', async () => {
    const db = vendorDb();
    mount(<VendorPricesPage ctx={ctx(db.client, '/supplier-prices', ['stock.manage'])} />);
    const qty = await screen.findByLabelText('Quantity (kg)');
    await userEvent.clear(qty);
    await userEvent.type(qty, '2.5');
    await userEvent.type(screen.getByLabelText('Price (baht)'), '100');
    expect(screen.getByText(/= .*40 per kg/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save the quote' }));
    await waitFor(() =>
      expect(db.rpcs.find((r) => r.fn === 'save_supplier_quote')?.args).toMatchObject({
        p: { quantity: 2500, price: 10000 },
      }),
    );
  });

  it('nobody without stock rights', () => {
    const db = vendorDb();
    mount(<VendorPricesPage ctx={ctx(db.client, '/supplier-prices', ['order.create'])} />);
    expect(screen.queryByText('Compare supplier prices')).toBeNull();
  });
});
