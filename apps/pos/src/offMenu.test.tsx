import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import { resetOfflineDb } from '@bestie/offline';
import { OffMenuForm } from './OffMenuForm';
import { mountEn, pageCtx, posClient } from './testKit';

afterEach(cleanup);
beforeEach(async () => {
  await resetOfflineDb();
});

const DISH = '00000000-0000-4000-8000-000000000001';
const BEEF = '00000000-0000-4000-8000-000000000011';
const BASIL = '00000000-0000-4000-8000-000000000012';
const CHICKEN = '00000000-0000-4000-8000-000000000013';
const EGG = '00000000-0000-4000-8000-000000000014';
const menu = [{ id: DISH, name: { th: 'x', en: 'Beef basil' } }];
const choices = {
  items: [
    { id: BEEF, name: { th: 'b', en: 'Beef' }, unit: 'g' },
    { id: BASIL, name: { th: 'k', en: 'Basil' }, unit: 'g' },
    { id: CHICKEN, name: { th: 'c', en: 'Chicken' }, unit: 'g' },
    { id: EGG, name: { th: 'e', en: 'Egg' }, unit: 'pcs' },
  ],
  recipe: [
    { item_id: BEEF, qty: 150, yield_bps: null },
    { item_id: BASIL, qty: 10, yield_bps: null },
  ],
};

/** A till client whose rpc answers the picker, the approver list and the PIN call. */
function client(
  pinAnswer: { data?: unknown; error?: { code: string } | null } = { data: { ok: true } },
) {
  const c = posClient({ orders: [], order_lines: [], receipts: [], payments: [] });
  const rpc = vi.fn(async (fn: string) => {
    if (fn === 'offmenu_base_choices') return { data: choices, error: null };
    if (fn === 'offmenu_approvers') return { data: [{ id: 'm1', name: 'Chef Mali' }], error: null };
    return { data: pinAnswer.data ?? null, error: pinAnswer.error ?? null };
  });
  return { client: { ...c, rpc } as never, rpc };
}
const cashierCtx = (c: unknown) => pageCtx(c, { permissions: ['order.create', 'payment.take'] });

async function fillDish() {
  await userEvent.type(screen.getByLabelText('Dish name'), 'Chicken basil special');
  await userEvent.type(screen.getByLabelText('Price per dish (THB)'), '150');
}

describe('off-menu dish on the till (round 4)', () => {
  it('adds a typed dish with its price in satang and the chosen station', async () => {
    const onAdd = vi.fn(async () => {});
    render(
      <I18nProvider initialLang="en">
        <OffMenuForm onAdd={onAdd} />
      </I18nProvider>,
    );
    await userEvent.type(screen.getByLabelText('Dish name'), 'Beef basil, no beans');
    await userEvent.type(screen.getByLabelText('Price per dish (THB)'), '180.50');
    await userEvent.clear(screen.getByLabelText('Quantity'));
    await userEvent.type(screen.getByLabelText('Quantity'), '2');
    await userEvent.selectOptions(screen.getByLabelText('Send to'), 'bar');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the bill' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalled());
    expect(onAdd).toHaveBeenCalledWith({
      name: 'Beef basil, no beans',
      unitPrice: 18050,
      quantity: 2,
      station: 'bar',
      note: '',
    });
  });
  it('refuses a bad price before anything reaches the bill', async () => {
    const onAdd = vi.fn(async () => {});
    render(
      <I18nProvider initialLang="en">
        <OffMenuForm onAdd={onAdd} />
      </I18nProvider>,
    );
    await userEvent.type(screen.getByLabelText('Dish name'), 'Special');
    await userEvent.type(screen.getByLabelText('Price per dish (THB)'), '1.234');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the bill' }));
    expect(await screen.findByText('The price is not valid')).toBeTruthy();
    expect(onAdd).not.toHaveBeenCalled();
  });
});

describe('off-menu dish based on a menu item (round 4, part 2)', () => {
  it('swaps, leaves out and adds ingredients and sends the change with the dish', async () => {
    const { client: c } = client();
    const onAdd = vi.fn(async () => {});
    mountEn(
      <OffMenuForm ctx={cashierCtx(c)} storeId="store-1" orderId="o1" menu={menu} onAdd={onAdd} />,
    );
    await fillDish();
    await userEvent.selectOptions(screen.getByLabelText('Based on a menu item (optional)'), DISH);
    await screen.findByLabelText('Beef (g)');
    await userEvent.selectOptions(screen.getByLabelText('Beef (g)'), CHICKEN);
    const amount = screen.getByLabelText('Amount (g)', { selector: `#offmenu-swapqty-${BEEF}` });
    await userEvent.clear(amount);
    await userEvent.type(amount, '160');
    await userEvent.selectOptions(screen.getByLabelText('Basil (g)'), 'out');
    await userEvent.selectOptions(screen.getByLabelText('Add an ingredient'), EGG);
    await userEvent.type(screen.getByLabelText('Amount to add'), '1');
    await userEvent.click(screen.getByRole('button', { name: 'Add this ingredient' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add to the bill' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalled());
    expect(onAdd).toHaveBeenCalledWith({
      name: 'Chicken basil special',
      unitPrice: 15000,
      quantity: 1,
      station: 'kitchen',
      note: '',
      base: {
        itemId: DISH,
        swaps: [{ from: BEEF, to: CHICKEN, qty: 160 }],
        add: [{ itemId: EGG, qty: 1 }],
        remove: [BASIL],
      },
    });
  });

  it('refuses an amount that is not a whole number', async () => {
    const { client: c } = client();
    const onAdd = vi.fn(async () => {});
    mountEn(
      <OffMenuForm ctx={cashierCtx(c)} storeId="store-1" orderId="o1" menu={menu} onAdd={onAdd} />,
    );
    await fillDish();
    await userEvent.selectOptions(screen.getByLabelText('Based on a menu item (optional)'), DISH);
    await screen.findByLabelText('Basil (g)');
    const amount = screen.getByLabelText('Amount (g)', { selector: `#offmenu-swapqty-${BASIL}` });
    await userEvent.clear(amount);
    await userEvent.type(amount, '2.5');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the bill' }));
    expect(await screen.findByText('An ingredient amount is a whole number from 1.')).toBeTruthy();
    expect(onAdd).not.toHaveBeenCalled();
  });
});

describe('off-menu dish with a manager PIN (round 4, part 2)', () => {
  it('a cashier without price.override asks the server with the approver and the PIN — never adds it alone', async () => {
    const { client: c, rpc } = client();
    const onAdd = vi.fn(async () => {});
    const onAdded = vi.fn();
    mountEn(
      <OffMenuForm
        ctx={cashierCtx(c)}
        storeId="store-1"
        orderId="o1"
        canOverride={false}
        menu={menu}
        onAdd={onAdd}
        onAdded={onAdded}
      />,
    );
    expect(screen.queryByLabelText('Dish name')).toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: 'Add an off-menu dish (manager PIN)' }),
    );
    await screen.findByRole('option', { name: 'Chef Mali' });
    await fillDish();
    await userEvent.selectOptions(screen.getByLabelText('Based on a menu item (optional)'), DISH);
    await screen.findByLabelText('Beef (g)');
    await userEvent.selectOptions(screen.getByLabelText('Beef (g)'), CHICKEN);
    await userEvent.type(screen.getByLabelText('The manager’s PIN'), '4321');
    await userEvent.click(screen.getByRole('button', { name: 'Approve and add to the bill' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(onAdd).not.toHaveBeenCalled();
    const call = rpc.mock.calls.find((x) => x[0] === 'add_offmenu_with_manager')!;
    const p = (call as unknown as [string, { p: Record<string, unknown> }])[1].p;
    expect(p).toMatchObject({
      order_id: 'o1',
      name: 'Chicken basil special',
      unit_price: 15000,
      quantity: 1,
      station: 'kitchen',
      manager_id: 'm1',
      manager_pin: '4321',
      base: { item_id: DISH, swaps: [{ from: BEEF, to: CHICKEN }] },
    });
    expect(typeof p.line_id).toBe('string');
    expect(await screen.findByText(/approved by Chef Mali/)).toBeTruthy();
  });

  it('keeps the form and says so when the PIN is not accepted; the PIN field is cleared', async () => {
    const { client: c } = client({ data: { ok: false, reason: 'wrong' } });
    const onAdded = vi.fn();
    mountEn(
      <OffMenuForm
        ctx={cashierCtx(c)}
        storeId="store-1"
        orderId="o1"
        canOverride={false}
        onAdded={onAdded}
      />,
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Add an off-menu dish (manager PIN)' }),
    );
    await screen.findByRole('option', { name: 'Chef Mali' });
    await fillDish();
    await userEvent.type(screen.getByLabelText('The manager’s PIN'), '9999');
    await userEvent.click(screen.getByRole('button', { name: 'Approve and add to the bill' }));
    expect(await screen.findByText(/That PIN was not accepted/)).toBeTruthy();
    expect((screen.getByLabelText('The manager’s PIN') as HTMLInputElement).value).toBe('');
    expect(onAdded).not.toHaveBeenCalled();
  });

  it('says it needs the internet when the till is offline', async () => {
    const { client: c, rpc } = client();
    mountEn(
      <OffMenuForm
        ctx={cashierCtx(c)}
        storeId="store-1"
        orderId="o1"
        canOverride={false}
        online={false}
      />,
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Add an off-menu dish (manager PIN)' }),
    );
    expect(screen.getByText('Asking for a manager’s PIN needs the internet.')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('add_offmenu_with_manager', expect.anything());
  });
});
