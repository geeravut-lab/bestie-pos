import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { IncentiveCard, IncentivePage } from './IncentivePage';
import { HomeToday } from './HomeToday';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
const ctx = (client: unknown, over: Partial<PageContext> = {}): PageContext => ({
  path: '/',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['order.create'],
  isOwner: false,
  isPlatformAdmin: false,
  staffId: 'st1',
  ...over,
});
const wrap = (node: React.ReactNode) =>
  render(<I18nProvider initialLang="en">{node}</I18nProvider>);
const mine = {
  set_up: true,
  month: '2026-12',
  per_day: 50_000,
  pool: 100_000,
  pool_earned: 100_000,
  released: true,
  wins: 2,
  days: 3,
  last_day: { day: '2026-12-03', win: false, misses: ['food_cost_high'] },
  my_days: 2,
  days_total: 4,
  my_share: 50_000,
  open_shift: true,
  provisional: true,
};

describe('the staff see the incentive (restaurant ops round 3)', () => {
  it('a cashier sees the pool, the winning days, why the last day did not win and their own share', async () => {
    const db = fakeDb({}, { rpc: { my_incentive: { data: mine } } });
    wrap(<IncentiveCard ctx={ctx(db.client)} />);
    expect(await screen.findByText("The shop's incentive this month")).toBeTruthy();
    expect(screen.getByText('2 winning days of 3')).toBeTruthy();
    expect(screen.getByText(/did not win: food cost over target/)).toBeTruthy();
    expect(screen.getByText('Not final yet')).toBeTruthy();
    expect(screen.getByText(/You worked 2 days of 4 worked in total/)).toBeTruthy();
    // the person who unlocked the till asks for their own figures
    expect(db.rpcs[0]).toEqual({
      fn: 'my_incentive',
      args: { p: { store_id: 's1', staff_id: 'st1' } },
    });
  });

  it('says when the pool is held back by guest reviews', async () => {
    const db = fakeDb({}, { rpc: { my_incentive: { data: { ...mine, released: false } } } });
    wrap(<IncentivePage ctx={ctx(db.client, { path: '/incentive' })} />);
    expect(await screen.findByText(/pool is held back/)).toBeTruthy();
    expect(screen.getByText(/Every winning day adds/)).toBeTruthy();
  });

  it('shows nothing on the home page when the shop has no pool, and a note on the page', async () => {
    const db = fakeDb({}, { rpc: { my_incentive: { data: { set_up: false } } } });
    const { container } = wrap(<HomeToday ctx={ctx(db.client)} />);
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'my_incentive')).toBe(true));
    expect(container.querySelector('.incentive-card')).toBeNull();
    cleanup();
    wrap(<IncentivePage ctx={ctx(db.client, { path: '/incentive' })} />);
    expect(await screen.findByText('This shop has no incentive pool yet')).toBeTruthy();
  });
});
