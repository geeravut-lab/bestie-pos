import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetOfflineDb } from '@bestie/offline';
import { ManagerCancelBill } from './ManagerCancelBill';
import { mountEn, pageCtx } from './testKit';

afterEach(cleanup);
beforeEach(async () => {
  await resetOfflineDb();
});

function client(
  result: { data?: unknown; error?: { code: string } | null } = { data: { ok: true } },
) {
  const rpc = vi.fn(async (fn: string) =>
    fn === 'void_approvers'
      ? { data: [{ id: 'm1', name: 'Mali' }], error: null }
      : { data: result.data ?? null, error: result.error ?? null },
  );
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'or', 'is', 'order']) q[m] = () => q;
  q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
  return {
    client: {
      rpc,
      from: vi.fn(() => q),
      auth: { getSession: async () => ({ data: { session: null } }) },
    } as never,
    rpc,
  };
}
const ctx = (c: unknown) => pageCtx(c, { permissions: ['order.create'] });
const fill = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Cancel the table (PIN)' }));
  await screen.findByRole('option', { name: 'Mali' });
  await userEvent.type(screen.getByLabelText('The manager’s PIN'), '4321');
  await userEvent.type(screen.getByLabelText('Reason (required)'), 'guests left');
  await userEvent.click(screen.getByRole('button', { name: 'Approve and cancel the bill' }));
};

describe('<ManagerCancelBill>', () => {
  it('asks the server to cancel the whole bill with the manager, PIN and reason, then says so', async () => {
    const { client: c, rpc } = client();
    const done = vi.fn();
    mountEn(<ManagerCancelBill ctx={ctx(c)} orderId="o1" number="A001" online onDone={done} />);
    await fill();
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(rpc).toHaveBeenCalledWith('void_order_with_manager', {
      p: { order_id: 'o1', reason: 'guests left', manager_id: 'm1', manager_pin: '4321' },
    });
  });

  it('a wrong PIN, a bill that holds money and no signal are each said plainly', async () => {
    const wrong = client({ data: { ok: false } });
    mountEn(
      <ManagerCancelBill
        ctx={ctx(wrong.client)}
        orderId="o1"
        number="A001"
        online
        onDone={() => {}}
      />,
    );
    await fill();
    expect(await screen.findByText(/That PIN was not accepted/)).toBeTruthy();
    cleanup();
    const held = client({ error: { code: '55006' } });
    mountEn(
      <ManagerCancelBill
        ctx={ctx(held.client)}
        orderId="o1"
        number="A001"
        online
        onDone={() => {}}
      />,
    );
    await fill();
    expect(await screen.findByText(/already holds money/)).toBeTruthy();
    cleanup();
    mountEn(
      <ManagerCancelBill
        ctx={ctx(held.client)}
        orderId="o1"
        number="A001"
        online={false}
        onDone={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Cancel the table (PIN)' }));
    expect(screen.getByText('A manager PIN needs a connection.')).toBeTruthy();
  });
});
