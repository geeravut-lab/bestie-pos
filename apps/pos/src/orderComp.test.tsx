import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageContext } from '@bestie/auth';
import { I18nProvider } from '@bestie/i18n';
import type { OnlinePay } from './onlinePay';
import { OrderComp } from './OrderComp';
import { PaySheet } from './PaySheet';

vi.mock('@bestie/offline', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  flush: vi.fn(async () => {}),
  outboxCounts: vi.fn(async () => ({ pending: 0, dead: 0 })),
  pullOrderNow: vi.fn(async () => {}),
}));

afterEach(cleanup);

const mkCtx = (rpcs: Record<string, { data?: unknown; error?: { code: string } }> = {}) => {
  const calls: { fn: string; args: unknown }[] = [];
  const client = {
    rpc: vi.fn(async (fn: string, args: unknown) => {
      calls.push({ fn, args });
      const r = rpcs[fn] ?? {};
      return { data: r.data ?? null, error: r.error ?? null };
    }),
  };
  return {
    ctx: {
      client,
      navigate: vi.fn(),
      orgId: 'o1',
      permissions: ['order.create', 'payment.take'],
      isOwner: false,
      staffId: 'cashier1',
    } as unknown as PageContext,
    calls,
  };
};
const wrap = (ui: React.ReactElement) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);

describe('<OrderComp> (restaurant ops round 3)', () => {
  const rpcs = { comp_approvers: { data: [{ id: 'm1', name: 'Manager' }] } };
  const open = async (
    r: Record<string, { data?: unknown; error?: { code: string } }>,
    onComped = vi.fn(async () => null),
  ) => {
    const k = mkCtx({ ...rpcs, ...r });
    wrap(<OrderComp ctx={k.ctx} orderId="ord1" storeId="s1" online onComped={onComped} />);
    await userEvent.click(screen.getByRole('button', { name: 'Comp this bill' }));
    await screen.findByRole('option', { name: 'Manager' });
    return { ...k, onComped };
  };

  it('needs a reason from the list before it asks the server', async () => {
    const { calls } = await open({});
    await userEvent.type(screen.getByLabelText('The manager’s PIN'), '4321');
    await userEvent.click(screen.getByRole('button', { name: 'Approve and close at 0' }));
    expect(await screen.findByText('Choose a reason first')).toBeTruthy();
    expect(calls.some((c) => c.fn === 'comp_order_with_manager')).toBe(false);
  });

  it('sends the reason, guest, purpose, who asks and the approver, then closes the bill at 0', async () => {
    const { calls, onComped } = await open({
      comp_order_with_manager: { data: { ok: true, menu_value: 20000 } },
    });
    await userEvent.selectOptions(screen.getByLabelText('Reason'), 'service_recovery');
    await userEvent.type(screen.getByLabelText('Guest name (optional)'), 'Table 4');
    await userEvent.type(screen.getByLabelText('Purpose (optional)'), 'cold soup');
    await userEvent.type(screen.getByLabelText('The manager’s PIN'), '4321');
    await userEvent.click(screen.getByRole('button', { name: 'Approve and close at 0' }));
    await waitFor(() => expect(onComped).toHaveBeenCalledTimes(1));
    expect(calls.find((c) => c.fn === 'comp_order_with_manager')!.args).toEqual({
      p: {
        order_id: 'ord1',
        reason: 'service_recovery',
        guest_name: 'Table 4',
        purpose: 'cold soup',
        staff_id: 'cashier1',
        manager_id: 'm1',
        manager_pin: '4321',
      },
    });
  });

  it('a wrong PIN is told plainly and the bill is not closed', async () => {
    const { onComped } = await open({ comp_order_with_manager: { data: { ok: false } } });
    await userEvent.selectOptions(screen.getByLabelText('Reason'), 'staff_meal');
    await userEvent.type(screen.getByLabelText('The manager’s PIN'), '0000');
    await userEvent.click(screen.getByRole('button', { name: 'Approve and close at 0' }));
    expect(await screen.findByText(/was not accepted/)).toBeTruthy();
    expect(onComped).not.toHaveBeenCalled();
  });

  it('a bill with points or money held says why it cannot be comped', async () => {
    await open({ comp_order_with_manager: { error: { code: '55000' } } });
    await userEvent.selectOptions(screen.getByLabelText('Reason'), 'house');
    await userEvent.type(screen.getByLabelText('The manager’s PIN'), '4321');
    await userEvent.click(screen.getByRole('button', { name: 'Approve and close at 0' }));
    expect(await screen.findByText(/This bill cannot be comped/)).toBeTruthy();
  });

  it('lists the approvers who hold order.comp (migration 114)', async () => {
    const { calls } = await open({});
    expect(calls.map((c) => c.fn)).toEqual(['comp_approvers']);
  });

  it('before migration 114 the approvers come from the discount list', async () => {
    const k = mkCtx({
      comp_approvers: { error: { code: 'PGRST202' } },
      discount_approvers: { data: [{ id: 'd1', name: 'Discount boss' }] },
    });
    wrap(<OrderComp ctx={k.ctx} orderId="o" storeId="s1" online onComped={async () => null} />);
    await userEvent.click(screen.getByRole('button', { name: 'Comp this bill' }));
    expect(await screen.findByRole('option', { name: 'Discount boss' })).toBeTruthy();
    expect(k.calls.map((c) => c.fn)).toEqual(['comp_approvers', 'discount_approvers']);
  });

  it('says so when offline', async () => {
    const k = mkCtx();
    wrap(
      <OrderComp ctx={k.ctx} orderId="o" storeId="s1" online={false} onComped={async () => null} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Comp this bill' }));
    expect(screen.getByText(/needs the internet/)).toBeTruthy();
  });
});

describe('<PaySheet> with nothing to pay', () => {
  it('closes a 0 bill with no money taken', async () => {
    const onPay = vi.fn(async () => null);
    wrap(
      <PaySheet
        total={0}
        rule="none"
        online={{ available: false, hasReader: false } as unknown as OnlinePay}
        onPay={onPay}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText('Nothing to pay on this bill — confirm to close it')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm payment' }));
    await waitFor(() => expect(onPay).toHaveBeenCalledWith(0));
  });
});
