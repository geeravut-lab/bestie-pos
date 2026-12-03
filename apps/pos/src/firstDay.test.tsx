import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  endPractice,
  enqueue,
  getOpenShift,
  isPractice,
  resetOfflineDb,
  setDeviceBinding,
} from '@bestie/offline';
import { tillLanding } from './App';
import { PracticeCard } from './PracticeCard';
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

describe('a till opens straight on selling (round 2)', () => {
  it('goes to the floor plan when the shop seats guests, else the sell screen; a kitchen to its tickets', () => {
    const tables = () => true;
    const counter = () => false;
    expect(tillLanding('cashier', tables)).toBe('/tables');
    expect(tillLanding('cashier', counter)).toBe('/sell');
    expect(tillLanding('staff', tables)).toBe('/take-order');
    expect(tillLanding('kds', tables)).toBe('/kds');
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
