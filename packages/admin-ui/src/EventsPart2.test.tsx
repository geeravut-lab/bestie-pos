import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { EventsPage } from './EventsPage';
import { OffMenuPage } from './OffMenuPage';
import { fakeDb } from './fakeDb';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const ctx = (client: unknown, path: string, extra: Partial<PageContext> = {}): PageContext => ({
  path,
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['stock.manage', 'stock.view', 'report.view', 'menu.edit'],
  isOwner: false,
  isPlatformAdmin: false,
  ...extra,
});
const mount = (el: React.ReactNode) => render(<I18nProvider initialLang="en">{el}</I18nProvider>);
const withAuth = (client: unknown) =>
  ({
    ...(client as object),
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
  }) as unknown;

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
  incomplete: false,
  missing: [],
  items: [],
  other_costs: 0,
  profit: -10000,
  rounds: [],
  next_round: 1,
};
const tables = (extra: Record<string, unknown[]> = {}) => ({
  events: [event],
  event_items: [],
  event_costs: [],
  menu_items: [],
  stock_items: [],
  ...extra,
});
const slot = (id: string, seats: number) => ({
  id,
  title: { th: 'x', en: `Chef night ${id}` },
  starts_at: '2026-12-20T12:00:00Z',
  capacity: 12,
  price: 250000,
  status: 'open',
  seats,
  bookings: 2,
  deposits: 150000,
  paid_bills: 1,
});

describe('an event sold through a tour slot (round 4, part 2)', () => {
  it('links the event to a tour slot near its date', async () => {
    const db = fakeDb(tables(), {
      rpc: {
        event_report: { data: report },
        event_slots: {
          data: { enabled: true, linked: null, choices: [slot('s1', 5), slot('s2', 0)] },
        },
        link_event_slot: { data: { ok: true, slot_id: 's2' } },
      },
    });
    mount(<EventsPage ctx={ctx(db.client, '/events', { isModuleOn: () => true })} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Not linked to a tour slot.')).toBeTruthy();
    const pick = screen.getByLabelText('Tour slots near the event date');
    expect(within(pick).getByRole('option', { name: /Chef night s1 · 7 seats free/ })).toBeTruthy();
    await userEvent.selectOptions(pick, 's2');
    await userEvent.click(screen.getByRole('button', { name: 'Link the event to this slot' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'link_event_slot')).toBe(true));
    expect(db.rpcs.find((r) => r.fn === 'link_event_slot')?.args).toEqual({
      p: { event_id: 'e1', slot_id: 's2' },
    });
  });

  it('shows the linked slot with what it sold, and unlinks it', async () => {
    const db = fakeDb(tables({ events: [{ ...event, slot_id: 's1' }] }), {
      rpc: {
        event_report: { data: report },
        event_slots: { data: { enabled: true, linked: slot('s1', 5), choices: [slot('s1', 5)] } },
      },
    });
    mount(<EventsPage ctx={ctx(db.client, '/events', { isModuleOn: () => true })} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText(/5\/12 seats sold · 2 bookings · deposits held/)).toBeTruthy();
    expect(screen.getByText(/No open tour slot within 14 days/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    await waitFor(() =>
      expect(db.rpcs.find((r) => r.fn === 'link_event_slot')?.args).toEqual({
        p: { event_id: 'e1', slot_id: null },
      }),
    );
  });

  it('shows no slot panel while the slot-booking module is off and nothing is linked', async () => {
    const db = fakeDb(tables(), { rpc: { event_report: { data: report } } });
    mount(<EventsPage ctx={ctx(db.client, '/events', { isModuleOn: () => false })} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await screen.findByText('From the planned menu');
    expect(screen.queryByText('Selling seats through a tour slot')).toBeNull();
    expect(db.rpcs.some((r) => r.fn === 'event_slots')).toBe(false);
  });
});

describe('an event menu drafted by AI (round 4, part 2)', () => {
  it('drafts from the chef text, matches the shop menu and saves only the ticked lines', async () => {
    const db = fakeDb(
      tables({
        menu_items: [
          { id: 'm1', name: { th: 'x', en: 'Wagyu steak' } },
          { id: 'm2', name: { th: 'y', en: 'Mango sticky rice' } },
        ],
      }),
      { rpc: { event_report: { data: report } } },
    );
    const fetchMock = vi.fn(async () =>
      Response.json({
        available: true,
        lines: [
          { course: 'Main', name: 'Wagyu steak', portions: 8 },
          { course: 'Dessert', name: 'mango sticky rice', portions: null },
          { course: 'Snack', name: 'Caviar blini', portions: null },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    mount(<EventsPage ctx={ctx(withAuth(db.client), '/events')} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Draft the menu with AI' }));
    expect(await screen.findByText(/Paste the text \(at least 3 characters\)/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('The chef’s menu text'), 'Main: wagyu');
    await userEvent.click(screen.getByRole('button', { name: 'Draft the menu with AI' }));
    expect(await screen.findByText(/The AI drafted 3 lines/)).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/stock/event-menu-draft');
    expect(JSON.parse(String(init.body))).toEqual({ store_id: 's1', text: 'Main: wagyu' });
    const menuOf = (name: string) =>
      (screen.getByLabelText(`From the shop menu ${name}`) as HTMLSelectElement).value;
    expect(menuOf('Wagyu steak')).toBe('m1');
    expect(menuOf('mango sticky rice')).toBe('m2');
    expect(menuOf('Caviar blini')).toBe('');
    // nothing is ticked yet: saving asks for a tick
    const save = screen.getByRole('button', { name: 'Add the ticked lines to the event menu' });
    await userEvent.click(save);
    expect(await screen.findByText(/Tick at least one line/)).toBeTruthy();
    expect(db.writes.some((w) => w.table === 'event_items')).toBe(false);
    await userEvent.click(screen.getByLabelText('Use Wagyu steak'));
    await userEvent.click(screen.getByLabelText('Use Caviar blini'));
    await userEvent.click(save);
    await waitFor(() => expect(db.writes.some((w) => w.table === 'event_items')).toBe(true));
    expect(db.writes.find((w) => w.table === 'event_items')?.values).toEqual([
      expect.objectContaining({
        course: 'Main',
        name: 'Wagyu steak',
        menu_item_id: 'm1',
        portions: 8,
        event_id: 'e1',
        sort: 1,
      }),
      expect.objectContaining({
        course: 'Snack',
        name: 'Caviar blini',
        menu_item_id: null,
        portions: null,
        sort: 2,
      }),
    ]);
  });

  it('says so when AI is not set up', async () => {
    const db = fakeDb(tables(), { rpc: { event_report: { data: report } } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ available: false })),
    );
    mount(<EventsPage ctx={ctx(withAuth(db.client), '/events')} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.type(await screen.findByLabelText('The chef’s menu text'), 'Main: wagyu');
    await userEvent.click(screen.getByRole('button', { name: 'Draft the menu with AI' }));
    expect(await screen.findByText(/AI is not set up/)).toBeTruthy();
  });

  it('is not offered to a person who can only read events', async () => {
    const db = fakeDb(tables(), { rpc: { event_report: { data: report } } });
    mount(<EventsPage ctx={ctx(db.client, '/events', { permissions: ['report.view'] })} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await screen.findByText('From the planned menu');
    expect(screen.queryByRole('button', { name: 'Draft the menu with AI' })).toBeNull();
  });
});

describe('off-menu review queue, part 2', () => {
  it('says which lines were costed from their base dish or approved with a PIN', async () => {
    const db = fakeDb(
      { stock_items: [], menu_categories: [] },
      {
        rpc: {
          offmenu_queue: {
            data: {
              bps: 3500,
              groups: [
                {
                  key: 'k',
                  name: 'Chicken kaprao',
                  lines: 2,
                  units: 2,
                  sales: 30000,
                  cost: 17000,
                  reviewed: 2,
                  reviewed_all: true,
                  based: 2,
                  approved: 1,
                  open: [],
                },
              ],
            },
          },
        },
      },
    );
    mount(<OffMenuPage ctx={ctx(db.client, '/offmenu')} />);
    expect(await screen.findByText('2 costed from the base dish')).toBeTruthy();
    expect(screen.getByText('1 approved with a PIN')).toBeTruthy();
  });
});
