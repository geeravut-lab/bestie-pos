import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageContext } from '@bestie/auth';
import { I18nProvider } from '@bestie/i18n';
import { fakeDb } from './fakeDb';
import { DeliveryStatements } from './DeliveryStatements';

afterEach(cleanup);
const ctx = (client: unknown): PageContext => ({
  path: '/delivery',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['report.view', 'payment.take'],
  isOwner: false,
  isPlatformAdmin: false,
});
const wrap = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);
const platforms = [
  {
    id: 'p2',
    code: 'grab' as const,
    name: 'Grab',
    commissionBps: 2500,
    active: true,
    tokenHint: null,
  },
];
const view = {
  statement: { id: 'st1', platform_id: 'p2', reference: 'W49', total_net: 12800, payout_id: null },
  lines: [
    {
      id: 'l1',
      ref: 'GF-77',
      gross: 20000,
      commission: 5000,
      promo: 2500,
      fees: 500,
      net: 12000,
      order_id: 'o1',
      number: 'A001',
      status: 'diff',
      bill: { gross: 20000, commission: 5000, promo: 2000, fees: 500, net: 12500 },
    },
    { id: 'l2', ref: 'GF-99', gross: 1000, net: 800, status: 'unknown', bill: null },
  ],
  missing: [],
};

describe('<DeliveryStatements>', () => {
  it('reads a pasted CSV, imports it and opens the reconciliation', async () => {
    const d = fakeDb(
      { delivery_statements: [] },
      {
        rpc: {
          import_delivery_statement: { data: 'st1' },
          delivery_statement_view: { data: view },
        },
      },
    );
    wrap(
      <DeliveryStatements
        ctx={ctx(d.client)}
        storeId="s1"
        platforms={platforms}
        from="2026-12-01"
        to="2026-12-07"
        onChanged={() => {}}
      />,
    );
    await userEvent.type(screen.getByLabelText('Statement reference'), 'W49');
    await userEvent.type(
      screen.getByLabelText('or paste the CSV here'),
      'Order ID,Gross,Commission,Promo,Fees,Net{enter}GF-77,200,50,25,5,120{enter}GF-99,10,2,0,0,8',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Read the file' }));
    expect(await screen.findByText(/Read 2 orders/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Import the statement' }));
    await waitFor(() =>
      expect(d.rpcs.some((r) => r.fn === 'import_delivery_statement')).toBe(true),
    );
    const p = (
      d.rpcs.find((r) => r.fn === 'import_delivery_statement')!.args as {
        p: Record<string, unknown>;
      }
    ).p;
    expect(p).toMatchObject({
      platform_id: 'p2',
      reference: 'W49',
      period_from: '2026-12-01',
      period_to: '2026-12-07',
    });
    expect(p.lines).toEqual([
      { ref: 'GF-77', gross: 20000, commission: 5000, promo: 2500, fees: 500, net: 12000 },
      { ref: 'GF-99', gross: 1000, commission: 200, promo: 0, fees: 0, net: 800 },
    ]);
  });
  it('says when the file has no order-number column', async () => {
    const d = fakeDb({ delivery_statements: [] });
    wrap(
      <DeliveryStatements
        ctx={ctx(d.client)}
        storeId="s1"
        platforms={platforms}
        from="2026-12-01"
        to="2026-12-07"
        onChanged={() => {}}
      />,
    );
    await userEvent.type(screen.getByLabelText('or paste the CSV here'), 'a,b{enter}1,2');
    await userEvent.click(screen.getByRole('button', { name: 'Read the file' }));
    expect(await screen.findByText(/No order number or sales column/)).toBeTruthy();
  });
  it('shows matched / different lines, applies a line and records the payout once', async () => {
    const onChanged = vi.fn();
    const d = fakeDb(
      {
        delivery_statements: [
          { id: 'st1', platform_id: 'p2', reference: 'W49', created_at: '2026-12-04T03:00:00Z' },
        ],
      },
      {
        rpc: {
          delivery_statement_view: { data: view },
          apply_statement_line: { data: null },
          record_statement_payout: { data: 'po1' },
        },
      },
    );
    wrap(
      <DeliveryStatements
        ctx={ctx(d.client)}
        storeId="s1"
        platforms={platforms}
        from="2026-12-01"
        to="2026-12-07"
        onChanged={onChanged}
      />,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open the reconciliation' }));
    expect(await screen.findByText(/Matched 0 · different 1 · no such bill 1/)).toBeTruthy();
    expect(screen.getByText('Different')).toBeTruthy();
    expect(screen.getByText('No such bill')).toBeTruthy();
    await userEvent.click(
      screen.getByRole('button', { name: 'Use the statement’s promo and fees' }),
    );
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'apply_statement_line')).toBe(true));
    expect(d.rpcs.find((r) => r.fn === 'apply_statement_line')!.args).toEqual({ p_line: 'l1' });
    await userEvent.click(screen.getByRole('button', { name: /Record this statement’s payout/ }));
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'record_statement_payout')).toBe(true));
    expect(onChanged).toHaveBeenCalled();
  });
});
