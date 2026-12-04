import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { EventsPage } from './EventsPage';
import { OffMenuPage } from './OffMenuPage';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
const ctx = (
  client: unknown,
  path: string,
  perms: PageContext['permissions'] = ['stock.manage', 'stock.view', 'report.view', 'menu.edit'],
): PageContext => ({
  path,
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: perms,
  isOwner: false,
  isPlatformAdmin: false,
});
const mount = (el: React.ReactNode) => render(<I18nProvider initialLang="en">{el}</I18nProvider>);

const event = {
  id: 'e1',
  name: "Chef's Table December",
  kind: 'chef_table',
  event_date: '2026-12-20',
  price_per_head: 250000,
  seats_planned: 10,
  guests_actual: 8,
  status: 'planned',
};
const report = {
  revenue: 200000,
  bills: 2,
  guests: 8,
  food_cost: 210000,
  food_planned: 210000,
  level: 'menu',
  incomplete: true,
  missing: ['Dessert'],
  items: [{ id: 'i1', name: 'Steak', portions: 8, cost: 160000, source: 'recipe' }],
  other_costs: 300000,
  profit: -310000,
  cost_bps: 25500,
  per_guest: 63750,
  rounds: [],
  next_round: 1,
};

describe('events (restaurant ops round 4)', () => {
  it('shows the event report with its cost level and warns about a dish with no cost', async () => {
    const db = fakeDb(
      {
        events: [event],
        event_items: [{ id: 'i1', name: 'Steak', menu_item_id: 'm1', sort: 1 }],
        event_costs: [],
      },
      { rpc: { event_report: { data: report } } },
    );
    mount(<EventsPage ctx={ctx(db.client, '/events')} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Cost incomplete: Dessert has no cost yet')).toBeTruthy();
    expect(screen.getByText('From the planned menu')).toBeTruthy();
    expect(screen.getByText('from the recipe')).toBeTruthy();
  });

  it('creates an event', async () => {
    const db = fakeDb({ events: [] });
    mount(<EventsPage ctx={ctx(db.client, '/events')} />);
    await userEvent.click(await screen.findByRole('button', { name: 'New event' }));
    const form = screen.getByRole('region', { name: 'New event' });
    await userEvent.type(within(form).getByLabelText('Event name'), 'Wedding');
    await userEvent.selectOptions(within(form).getByLabelText('Kind'), 'buffet');
    await userEvent.type(within(form).getByLabelText('Price per head (THB)'), '600');
    await userEvent.type(within(form).getByLabelText('Seats planned'), '40');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.writes.some((w) => w.table === 'events')).toBe(true));
    expect(db.writes.find((w) => w.table === 'events')?.values).toMatchObject({
      name: 'Wedding',
      kind: 'buffet',
      price_per_head: 60000,
      seats_planned: 40,
      org_id: 'o1',
      store_id: 's1',
    });
  });

  it('a cashier without stock or report rights cannot open the page', () => {
    const db = fakeDb({});
    mount(<EventsPage ctx={ctx(db.client, '/events', ['order.create'])} />);
    expect(screen.queryByRole('heading', { name: "Events, Chef's Table and buffets" })).toBeNull();
  });
});

describe('off-menu review (restaurant ops round 4)', () => {
  const queue = {
    bps: 3500,
    groups: [
      {
        key: 'special fried rice',
        name: 'Special fried rice',
        lines: 3,
        units: 4,
        sales: 80000,
        cost: 28000,
        reviewed: 0,
        reviewed_all: false,
        unit_price: 20000,
        open: ['l1', 'l2', 'l3'],
      },
    ],
  };
  it('lists dishes keyed off the menu and accepts the estimate for the open lines', async () => {
    const db = fakeDb(
      { stock_items: [], menu_categories: [] },
      { rpc: { offmenu_queue: { data: queue }, review_offmenu: { data: { lines: 3 } } } },
    );
    mount(<OffMenuPage ctx={ctx(db.client, '/offmenu')} />);
    expect(await screen.findByText('Ordered often: make it a menu item')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Accept the estimate' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'review_offmenu')).toBe(true));
    expect(db.rpcs.find((r) => r.fn === 'review_offmenu')?.args).toMatchObject({
      p: { line_ids: ['l1', 'l2', 'l3'], decision: 'estimate' },
    });
  });
  it('costing with ingredients needs at least one', async () => {
    const db = fakeDb(
      { stock_items: [{ id: 'b', name: { th: 'Beef' }, unit: 'g' }], menu_categories: [] },
      { rpc: { offmenu_queue: { data: queue } } },
    );
    mount(<OffMenuPage ctx={ctx(db.client, '/offmenu')} />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Enter the real ingredients' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save the cost' }));
    expect(await screen.findByText('Enter at least one ingredient with a quantity')).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText('Ingredient'), 'b');
    await userEvent.type(screen.getByLabelText('Per dish (base unit)'), '150');
    await userEvent.click(screen.getByRole('button', { name: 'Save the cost' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'review_offmenu')).toBe(true));
    expect(db.rpcs.find((r) => r.fn === 'review_offmenu')?.args).toMatchObject({
      p: { decision: 'costed', ingredients: [{ item_id: 'b', qty: 150 }] },
    });
  });
});
