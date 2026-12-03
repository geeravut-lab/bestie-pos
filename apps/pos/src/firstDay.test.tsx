import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  endPractice,
  enqueue,
  getDeviceBinding,
  getOpenShift,
  isPractice,
  resetOfflineDb,
  setDeviceBinding,
} from '@bestie/offline';
import { landingRights, tillLanding } from './App';
type Landing = Parameters<typeof tillLanding>[1] & object;
import { PracticeCard } from './PracticeCard';
import { OtherShopNotice } from './PosBits';
import { ShiftOpenBar } from './ShiftPage';
import { bindTablet, mountEn, pageCtx, posClient } from './testKit';

afterEach(async () => {
  cleanup();
  setDeviceBinding(null);
  if (isPractice()) await endPractice();
  localStorage.clear();
});
beforeEach(async () => {
  await resetOfflineDb();
});

describe("a till opens straight on the person's own work", () => {
  const tables = () => true;
  const counter = () => false;
  const who = (roleBuiltIn: Landing['roleBuiltIn'], permissions: Landing['permissions']) => ({
    roleBuiltIn,
    permissions,
  });
  const cashier = who('cashier', ['order.create', 'payment.take']);

  it('a cashier / manager / owner goes to the floor plan when the shop seats guests, else the sell screen', () => {
    expect(tillLanding('cashier', cashier, tables)).toBe('/tables');
    expect(tillLanding('cashier', cashier, counter)).toBe('/sell');
    expect(tillLanding('cashier', who('owner', []), tables)).toBe('/tables');
  });

  it('a cook goes to the kitchen display even on a counter device; a waiter to taking orders', () => {
    expect(tillLanding('cashier', who('kitchen', ['kds.use']), tables)).toBe('/kds');
    expect(tillLanding('cashier', who('waiter', ['order.create']), tables)).toBe('/take-order');
    expect(tillLanding('staff', null, tables)).toBe('/take-order');
    // a kitchen screen: tickets when nobody identified, else the person decides (owner report 3 Dec 2026)
    expect(tillLanding('kds', null, tables)).toBe('/kds');
    expect(tillLanding('kds', cashier, tables)).toBe('/tables');
    expect(tillLanding('kds', who('kitchen', ['kds.use']), tables)).toBe('/kds');
  });

  it('a resort, spa, salon, karaoke or tours shop opens on its own main page', () => {
    const all = () => true;
    expect(tillLanding('cashier', cashier, all, 'resort')).toBe('/folio');
    expect(tillLanding('cashier', cashier, all, 'spa')).toBe('/calendar');
    expect(tillLanding('cashier', cashier, all, 'salon')).toBe('/calendar');
    expect(tillLanding('cashier', cashier, all, 'karaoke')).toBe('/karaoke');
    expect(tillLanding('cashier', cashier, all, 'tours')).toBe('/tours');
    expect(tillLanding('cashier', cashier, all, 'cafe')).toBe('/sell');
    expect(tillLanding('cashier', cashier, all, 'restaurant')).toBe('/tables');
    // the main page's feature switched off: the usual floor plan / sell screen
    expect(tillLanding('cashier', cashier, (m) => m !== 'folio', 'resort')).toBe('/tables');
    // a cook still goes to the kitchen in a resort
    expect(tillLanding('cashier', who('kitchen', ['kds.use']), all, 'resort')).toBe('/kds');
  });

  it('a custom role is placed by what it may do', () => {
    expect(tillLanding('cashier', who(null, ['kds.use']), tables)).toBe('/kds');
    expect(tillLanding('cashier', who(null, ['report.view']), tables)).toBe('/');
    expect(tillLanding('cashier', who(null, ['payment.take']), counter)).toBe('/sell');
  });

  it('a person stronger than the device account lands as the account', () => {
    const account = {
      roleBuiltIn: 'cashier' as const,
      roleName: '',
      permissions: cashier.permissions,
    };
    const owner = {
      staffId: 's1',
      accountId: 'a1',
      displayName: 'Owner',
      roleName: '',
      roleBuiltIn: 'owner' as const,
      permissions: [],
      hiddenModules: [],
    };
    expect(landingRights(account, owner).roleBuiltIn).toBe('cashier');
    expect(
      landingRights(
        { roleBuiltIn: 'owner', roleName: '', permissions: [] },
        { ...owner, roleBuiltIn: 'kitchen', permissions: ['kds.use'] },
      ).roleBuiltIn,
    ).toBe('kitchen');
  });
});

describe('open the shift where selling starts (round 2)', () => {
  it('one field and one button open the shift; the bar then goes away', async () => {
    bindTablet();
    mountEn(
      <ShiftOpenBar
        ctx={pageCtx(posClient({}), {
          path: '/sell',
          permissions: ['order.create', 'payment.take', 'shift.open_close'],
        })}
      />,
    );
    const cash = await screen.findByLabelText(/Change in the drawer/);
    await userEvent.type(cash, '500');
    await userEvent.click(screen.getByRole('button', { name: 'Open shift' }));
    await waitFor(async () => expect((await getOpenShift('dev-1'))?.openingCash).toBe(50000));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open shift' })).toBeNull());
  });

  it('a device that is not set up shows nothing', () => {
    const { container } = mountEn(<ShiftOpenBar ctx={pageCtx(posClient({}), { path: '/sell' })} />);
    expect(container.textContent).toBe('');
  });
});

describe('practice selling (round 4)', () => {
  it('starts, says so, and refuses while something real waits to be sent', async () => {
    bindTablet();
    await enqueue({ kind: 'rpc', fn: 'close_order', args: {} } as never);
    mountEn(<PracticeCard ctx={pageCtx(posClient({}), { path: '/help' })} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start practising' }));
    expect(await screen.findByText(/still has changes waiting to be sent/)).toBeTruthy();
    expect(isPractice()).toBe(false);
    await db.outbox.clear();
    await userEvent.click(screen.getByRole('button', { name: 'Start practising' }));
    await waitFor(() => expect(isPractice()).toBe(true));
    expect(await screen.findByText(/Practice is on/)).toBeTruthy();
    await userEvent.click(
      screen.getByRole('button', { name: 'End practice and delete the practice bills' }),
    );
    await userEvent.click(
      screen.getAllByRole('button', { name: 'End practice and delete the practice bills' }).at(-1)!,
    );
    await waitFor(() => expect(isPractice()).toBe(false));
  });
});

describe('a till screen of a device set up for another shop (owner report 3 Dec 2026)', () => {
  const stores = [
    { id: 'store-1', name: 'Island Kitchen' },
    { id: 'store-2', name: 'Palm Resort' },
  ];
  const devices = [
    {
      id: 'dev-9',
      store_id: 'store-2',
      name: 'Front desk',
      code: 'A',
      role: 'cashier',
      station: null,
      revenue_pos_id: null,
      reader_id: null,
    },
  ];

  it("says whose screen it is and offers the chosen shop's devices", async () => {
    bindTablet();
    const client = posClient({ stores, devices });
    mountEn(<OtherShopNotice ctx={pageCtx(client, { homeStoreId: 'store-2' })} />);
    expect(
      await screen.findByText('This page shows Island Kitchen (the shop of this device)'),
    ).toBeTruthy();
    await userEvent.click(
      await screen.findByRole('button', { name: /Use this device as "Front desk"/ }),
    );
    await waitFor(() => expect(getDeviceBinding()?.storeId).toBe('store-2'));
  });

  it('shows nothing when the device works for the shop on screen', () => {
    bindTablet();
    const { container } = mountEn(
      <OtherShopNotice ctx={pageCtx(posClient({ stores, devices }))} />,
    );
    expect(container.textContent).toBe('');
  });
});
