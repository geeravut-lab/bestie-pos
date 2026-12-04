import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { GuestsZonesPage } from './GuestsZonesPage';
import { MenuLensesPage } from './MenuLensesPage';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
const ctx = (client: unknown, over: Partial<PageContext> = {}): PageContext => ({
  path: '/guests-zones',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['report.view'],
  isOwner: false,
  isPlatformAdmin: false,
  ...over,
});
const wrap = (node: React.ReactNode) =>
  render(<I18nProvider initialLang="en">{node}</I18nProvider>);

const party = (genderOn: boolean) => ({
  gender_on: genderOn,
  totals: {
    bills: 4,
    with_party: 3,
    adults: 7,
    children: 2,
    revenue: 400_000,
    revenue_counted: 360_000,
  },
  by_type: [{ key: 'family', bills: 2, heads: 6, children: 2, revenue: 240_000 }],
  by_origin: [{ key: 'foreign', bills: 3, heads: 9, children: 2, revenue: 360_000 }],
  gender: genderOn ? { male: 3, female: 4, lgbtq: 1 } : null,
});
const zones = {
  open_hours: 4,
  zones: [
    {
      zone: 'Garden',
      tables: 2,
      seats: 8,
      bills: 3,
      covers: 9,
      revenue: 320_000,
      seat_minutes: 900,
      bill_minutes: 240,
    },
    {
      zone: '',
      tables: 1,
      seats: 2,
      bills: 0,
      covers: 0,
      revenue: 0,
      seat_minutes: 0,
      bill_minutes: 0,
    },
  ],
  hours: [{ zone: 'Garden', hour: 12, revenue: 160_000, seat_minutes: 450, open_hours: 2 }],
  slot_hours: { '12': 2, '18': 2 },
};

describe('guests, zones and floors (restaurant ops round 5)', () => {
  it('shows the party groups with spend per person and hides gender while the switch is off', async () => {
    const db = fakeDb({}, { rpc: { party_report: { data: party(false) } } });
    wrap(<GuestsZonesPage ctx={ctx(db.client)} />);
    expect(await screen.findByText('3 of 4 bills have guest details')).toBeTruthy();
    expect(screen.getByText('Family')).toBeTruthy();
    expect(screen.getByText('Foreign')).toBeTruthy();
    expect(screen.queryByText('Gender (whole period, counted as groups)')).toBeNull();
    expect(screen.getByText('Now: off')).toBeTruthy();
    // a manager sees the state but has no switch
    expect(screen.queryByRole('button', { name: 'Switch the gender chips on' })).toBeNull();
  });

  it('lets the owner switch the gender chips through the audited function', async () => {
    const db = fakeDb(
      {},
      { rpc: { party_report: { data: party(false) }, set_guest_gender_chips: { data: true } } },
    );
    wrap(<GuestsZonesPage ctx={ctx(db.client, { isOwner: true })} />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Switch the gender chips on' }),
    );
    await waitFor(() =>
      expect(db.rpcs.find((r) => r.fn === 'set_guest_gender_chips')?.args).toEqual({
        p_store: 's1',
        p_on: true,
      }),
    );
    expect(await screen.findByText('Saved (written to the activity history)')).toBeTruthy();
  });

  it('shows gender totals only when the report says the switch is on', async () => {
    const db = fakeDb({}, { rpc: { party_report: { data: party(true) } } });
    wrap(<GuestsZonesPage ctx={ctx(db.client)} />);
    expect(await screen.findByText('Gender (whole period, counted as groups)')).toBeTruthy();
    expect(screen.getByText('LGBTQ+')).toBeTruthy();
  });

  it('shows zones with RevPASH and the hour matrix', async () => {
    const db = fakeDb(
      {},
      { rpc: { party_report: { data: party(false) }, zone_report: { data: zones } } },
    );
    wrap(<GuestsZonesPage ctx={ctx(db.client)} />);
    await userEvent.click(await screen.findByRole('tab', { name: 'Zones / floors' }));
    expect(await screen.findByText('Hours the shop traded: 4')).toBeTruthy();
    expect(screen.getAllByText('Garden').length).toBeGreaterThan(0);
    expect(screen.getAllByText('No zone').length).toBeGreaterThan(0);
    expect(screen.getByText('RevPASH by hour')).toBeTruthy();
    expect(screen.getByText('12:00')).toBeTruthy();
  });

  it('refuses a person without report.view', () => {
    const db = fakeDb({});
    wrap(<GuestsZonesPage ctx={ctx(db.client, { permissions: [] })} />);
    expect(screen.queryByText('Guests, zones and floors')).toBeNull();
  });
});

describe('menu lenses (restaurant ops round 5)', () => {
  const lenses = {
    bills: 10,
    open_hours: 20,
    items: [
      {
        item_id: 'a',
        name: { th: 'ผัดไทย', en: 'Pad thai' },
        qty: 9,
        revenue: 108_000,
        bills: 5,
        cost_unit: 4000,
        kitchen_lines: 5,
        kitchen_minutes: 12,
        void_lines: 1,
        void_qty: 1,
        void_value: 12_000,
        out_hours: 2,
        lost_units: 1.5,
      },
      {
        item_id: 'b',
        name: { th: 'ชาไทย', en: 'Thai tea' },
        qty: 8,
        revenue: 40_000,
        bills: 8,
        cost_unit: 1000,
        kitchen_lines: 8,
        kitchen_minutes: 4,
        void_lines: 0,
        void_qty: 0,
        void_value: 0,
        out_hours: 0,
        lost_units: 0,
      },
    ],
    pairs: [
      {
        a: 'a',
        b: 'b',
        a_name: { th: 'ผัดไทย', en: 'Pad thai' },
        b_name: { th: 'ชาไทย', en: 'Thai tea' },
        together: 4,
        a_bills: 5,
        b_bills: 8,
      },
    ],
    prices: [
      {
        item_id: 'a',
        name: { th: 'ผัดไทย', en: 'Pad thai' },
        at: '2026-12-01T05:00:00Z',
        old_price: 10_000,
        new_price: 12_000,
        units_before: 28,
        units_after: 9,
        days_after: 3,
      },
    ],
    void_reasons: [{ item_id: 'a', reason: 'guest changed mind', lines: 1 }],
  };

  it('walks the five lenses', async () => {
    const db = fakeDb({}, { rpc: { menu_lenses: { data: lenses } } });
    wrap(<MenuLensesPage ctx={ctx(db.client, { path: '/menu-lenses' })} />);
    expect(await screen.findByText('Pad thai')).toBeTruthy();
    expect(screen.getByText('Thai tea')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Bought together' }));
    expect(await screen.findByText('Pad thai + Thai tea')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Lost while sold out' }));
    expect(await screen.findByText('1.5')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Price changes' }));
    expect(await screen.findByText('Sold/day before')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Cancelled lines' }));
    expect(await screen.findByText('guest changed mind (1)')).toBeTruthy();
    expect(db.rpcs[0]?.fn).toBe('menu_lenses');
  });
});
