import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { PnlPage } from './PnlPage';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
const ctx = (
  client: unknown,
  perms: PageContext['permissions'] = ['report.view', 'staff.manage'],
): PageContext => ({
  path: '/pnl',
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
      <PnlPage ctx={c} />
    </I18nProvider>,
  );
const pnl = {
  settings: { food_cost_target_bps: 3500 },
  days: [
    {
      day: '2026-12-03',
      sales: 1_200_000,
      food_cost: 360_000,
      net: 150_000,
      food_cost_bps: 3000,
      net_bps: 1250,
      flags: [],
      win: true,
    },
    {
      day: '2026-12-04',
      sales: 300_000,
      food_cost: 150_000,
      net: -20_000,
      food_cost_bps: 5000,
      net_bps: -667,
      flags: ['food_cost', 'loss'],
      win: false,
    },
  ],
  totals: { sales: 1_500_000, net: 130_000, wins: 1 },
};

describe('daily P&L (restaurant ops round 3)', () => {
  it('shows each day with its flags and the winning days', async () => {
    const db = fakeDb({}, { rpc: { daily_pnl: { data: pnl } } });
    mount(ctx(db.client));
    expect(await screen.findByText('Food cost over target')).toBeTruthy();
    expect(screen.getByText('Loss')).toBeTruthy();
    expect(screen.getAllByText('Winning day').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByLabelText('Only days that need a look'));
    expect(screen.getAllByRole('row')).toHaveLength(2); // header + the one flagged day
  });

  it('adds an expense with one of the four drivers', async () => {
    const db = fakeDb({ shop_expenses: [] });
    mount(ctx(db.client));
    await userEvent.click(screen.getByRole('tab', { name: 'Shop expenses' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Add an expense' }));
    const form = screen.getByRole('form', { name: 'Add an expense' });
    await userEvent.type(within(form).getByLabelText('Name'), 'Card fees');
    await userEvent.selectOptions(within(form).getByLabelText('Category'), 'card_fees');
    await userEvent.selectOptions(within(form).getByLabelText('Counted as'), 'pct_sales');
    await userEvent.type(within(form).getByLabelText('Percent (%)'), '2.5');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.writes.some((w) => w.table === 'shop_expenses')).toBe(true));
    expect(db.writes.find((w) => w.table === 'shop_expenses')?.values).toMatchObject({
      name: 'Card fees',
      category: 'card_fees',
      driver: 'pct_sales',
      bps: 250,
      amount: null,
    });
  });

  it('a monthly expense needs an amount', async () => {
    const db = fakeDb({ shop_expenses: [] });
    mount(ctx(db.client));
    await userEvent.click(screen.getByRole('tab', { name: 'Shop expenses' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Add an expense' }));
    const form = screen.getByRole('form', { name: 'Add an expense' });
    await userEvent.type(within(form).getByLabelText('Name'), 'Rent');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByText('Please check what you typed')).toBeTruthy();
    expect(db.writes).toHaveLength(0);
  });

  it('splits the incentive pool and records it once the month is over', async () => {
    const db = fakeDb(
      {},
      {
        rpc: {
          incentive_month: {
            data: {
              month: '2026-11',
              wins: 12,
              pool: 600_000,
              days_total: 60,
              complete: true,
              recorded: false,
              shares: [
                { staff_id: 'a', name: 'Noi', days: 25, amount: 250_000 },
                { staff_id: 'b', name: 'Lek', days: 35, amount: 350_000 },
              ],
            },
          },
        },
      },
    );
    mount(ctx(db.client));
    await userEvent.click(screen.getByRole('tab', { name: 'Incentive' }));
    expect(await screen.findByText('Noi')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Record and lock this month' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'record_incentive')).toBe(true));
  });

  it('people without report rights see nothing', () => {
    mount(ctx(fakeDb({}).client, ['order.create']));
    expect(screen.queryByRole('tab', { name: 'By day' })).toBeNull();
  });
});
