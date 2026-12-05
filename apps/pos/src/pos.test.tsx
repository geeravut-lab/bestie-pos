import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addLine, newOrder, sendNew } from '@bestie/core';
import type { OrderDoc } from '@bestie/core';
import {
  getOrder,
  listOpenOrders,
  listOutbox,
  resetOfflineDb,
  saveOrder,
  setDeviceBinding,
} from '@bestie/offline';
import { askOpenOnArrival } from '@bestie/ui';
import { FloorPlanPage } from './FloorPlanPage';
import { OrderPage } from './OrderPage';
import { OrdersPage } from './OrdersPage';
import { ORG, STORE, baseTables, bindTablet, mountEn, pageCtx, posClient } from './testKit';

// jsdom has no canvas: the bill is drawn as a tiny fake picture and saved as a PDF
vi.mock('./printing/browser', () => ({
  browserDeps: () => ({
    draw: async () => ({
      width: 576,
      height: 8,
      rgba: () => new Uint8Array(576 * 8 * 4),
      jpeg: async () => new Uint8Array([1]),
    }),
    savePdf: () => {},
  }),
}));

afterEach(() => {
  cleanup();
  setDeviceBinding(null);
});
beforeEach(async () => {
  await resetOfflineDb();
  localStorage.clear();
});

const seed = async (over: Partial<OrderDoc> = {}, lines = 0): Promise<OrderDoc> => {
  let o = newOrder({
    id: '11111111-1111-4111-8111-111111111111',
    orgId: ORG,
    storeId: STORE,
    number: 'A001',
    channel: 'dine-in',
    tableId: 't1',
    now: Date.now(),
  });
  o = { ...o, ...over, status: 'open' }; // lines first (a closed order accepts none), the override's status after
  for (let i = 0; i < lines; i++)
    o = addLine(o, {
      lineId: `l${i}`,
      item: {
        id: 'i1',
        name: { th: 'ผัดไทย', en: 'Pad Thai' },
        prices: { base: 8000 },
        station: 'kitchen',
      },
      groups: [],
      selected: [],
      quantity: 1,
    });
  if (over.status) o = { ...o, status: over.status };
  await saveOrder(null, o);
  return o;
};
const ID = '11111111-1111-4111-8111-111111111111';

describe('<FloorPlanPage>', () => {
  it('shows the tables of a zone on the plan, each zone a tab, free ones marked free', async () => {
    bindTablet();
    mountEn(<FloorPlanPage ctx={pageCtx(posClient(baseTables()))} />);
    await screen.findByRole('heading', { name: 'Terrace' });
    const zones = screen.getByRole('group', { name: 'Zones' });
    expect(within(zones).getByRole('button', { name: 'General' })).toBeTruthy(); // the table without a zone
    expect(screen.getByRole('button', { name: /T1/ }).textContent).toContain('Free');
    expect(screen.queryByRole('button', { name: /Bar 1/ })).toBeNull(); // another zone
    await userEvent.click(within(zones).getByRole('button', { name: 'General' }));
    expect(await screen.findByRole('button', { name: /Bar 1/ })).toBeTruthy();
  });

  it('the list view shows every zone as its own section (and is remembered on this device)', async () => {
    bindTablet();
    mountEn(<FloorPlanPage ctx={pageCtx(posClient(baseTables()))} />);
    await screen.findByRole('heading', { name: 'Terrace' });
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Show as' })).getByRole('button', { name: 'List' }),
    );
    expect(screen.getByRole('heading', { name: 'General' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Bar 1/ })).toBeTruthy();
    expect(localStorage.getItem('bestie-floor-view')).toBe('list');
  });

  it('tapping a free table opens a numbered order on it — saved on the tablet first — and goes to it', async () => {
    bindTablet();
    const ctx = pageCtx(posClient(baseTables()));
    mountEn(<FloorPlanPage ctx={ctx} />);
    await userEvent.click(await screen.findByRole('button', { name: /T1/ }));
    // how many guests, then straight into ordering
    const sheet = await screen.findByRole('dialog', { name: 'Open T1 · 4 seats' });
    await userEvent.click(within(sheet).getByRole('button', { name: '3' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Start ordering' }));
    await waitFor(() => expect(ctx.navigate).toHaveBeenCalledTimes(1));
    const [o] = await listOpenOrders(STORE);
    expect(o).toMatchObject({
      number: 'A001',
      tableId: 't1',
      channel: 'dine-in',
      covers: 3,
      deviceId: 'dev-1',
      openedBy: 'staff-1',
    });
    expect(ctx.navigate).toHaveBeenCalledWith(`/order/${o!.id}`);
    expect((await listOutbox()).map((e) => (e.op.kind === 'insert' ? e.op.table : '?'))).toEqual([
      'orders',
    ]);
  });

  it('on a phone that is not set up as a device yet, a free table asks which device it is, then opens', async () => {
    const tables = {
      ...baseTables(),
      devices: [
        {
          id: 'dev-9',
          store_id: STORE,
          name: 'Waiter phone',
          code: 'W',
          role: 'staff',
          station: null,
          revenue_pos_id: null,
          reader_id: null,
        },
      ],
    };
    const ctx = pageCtx(posClient(tables));
    mountEn(<FloorPlanPage ctx={ctx} />);
    const t1 = await screen.findByRole('button', { name: /T1/ });
    expect((t1 as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(t1);
    const pick = await screen.findByRole('dialog', {
      name: 'First choose which shop device this is',
    });
    await userEvent.click(
      await within(pick).findByRole('button', { name: 'Use this device as "Waiter phone"' }),
    );
    // the device is remembered and the table opens as usual
    expect(await screen.findByRole('dialog', { name: 'Open T1 · 4 seats' })).toBeTruthy();
  });

  it('a busy table shows its bill and continues the same order instead of opening a second one', async () => {
    bindTablet();
    await seed({}, 1);
    const ctx = pageCtx(posClient(baseTables()));
    mountEn(<FloorPlanPage ctx={ctx} />);
    const card = await screen.findByRole('button', { name: /T1/ });
    await waitFor(() => expect(card.textContent).toContain('Open bill'));
    expect(card.textContent).toContain('฿'); // item count and total
    await userEvent.click(card);
    const sheet = await screen.findByRole('dialog', { name: 'Table T1' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Order more' }));
    expect(ctx.navigate).toHaveBeenCalledWith(`/order/${ID}`);
    expect(await listOpenOrders(STORE)).toHaveLength(1);
  });

  it('the table sheet sends "Take payment" and the bill tools to the order screen', async () => {
    bindTablet();
    await seed({}, 1);
    const ctx = pageCtx(posClient(baseTables()));
    mountEn(<FloorPlanPage ctx={ctx} />);
    await userEvent.click(await screen.findByRole('button', { name: /T1/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Table T1' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Take payment' }));
    expect(ctx.navigate).toHaveBeenCalledWith(`/order/${ID}`);
    expect(JSON.parse(sessionStorage.getItem('bestie-till-intent') ?? '{}')).toEqual({
      orderId: ID,
      tool: 'pay',
    });
  });

  it('the table sheet prints the bill straight away and the table turns "bill printed"', async () => {
    bindTablet();
    await seed({}, 1);
    mountEn(<FloorPlanPage ctx={pageCtx(posClient(baseTables()))} />);
    await userEvent.click(await screen.findByRole('button', { name: /T1/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Table T1' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Print the bill' }));
    expect(await within(sheet).findByText(/This table now waits to pay/)).toBeTruthy();
    await waitFor(async () => expect((await getOrder(ID))?.billPrintedAt).toBeTruthy());
  });

  it('the table sheet offers "Cancel the table (PIN)" to people who take orders', async () => {
    bindTablet();
    await seed({}, 1);
    mountEn(<FloorPlanPage ctx={pageCtx(posClient(baseTables()))} />);
    await userEvent.click(await screen.findByRole('button', { name: /T1/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Table T1' });
    expect(within(sheet).getByRole('button', { name: 'Cancel the table (PIN)' })).toBeTruthy();
  });

  it('a table shows its state on the plan: waiting for food once something is ordered, bill printed after the check', async () => {
    bindTablet();
    const seeded = await seed({}, 1);
    const o = sendNew(seeded, Date.now()).order; // sent to the kitchen, not served yet
    await saveOrder(seeded, o);
    mountEn(<FloorPlanPage ctx={pageCtx(posClient(baseTables()))} />);
    const card = await screen.findByRole('button', { name: /T1/ });
    await waitFor(() => expect(card.getAttribute('data-status')).toBe('waiting'));
    expect(card.textContent).toContain('Waiting for food');
    cleanup();
    await saveOrder(o, { ...o, billPrintedAt: new Date().toISOString() });
    mountEn(<FloorPlanPage ctx={pageCtx(posClient(baseTables()))} />);
    const again = await screen.findByRole('button', { name: /T1/ });
    await waitFor(() => expect(again.getAttribute('data-status')).toBe('bill'));
    expect(again.textContent).toContain('Bill printed, waiting to pay');
  });

  it('a table placed by the owner is drawn where it was put; the owner can arrange and save the plan', async () => {
    bindTablet();
    const t = baseTables();
    Object.assign(t.dining_tables[0] as Record<string, unknown>, {
      pos_x: 500,
      pos_y: 300,
      width: 200,
      height: 100,
      shape: 'round',
      rotation: 0,
    });
    const client = posClient(t);
    const updates: unknown[] = [];
    const from = client.from;
    client.from = (table: string) => {
      const q = from(table) as Record<string, unknown>;
      if (table === 'dining_tables')
        q.update = (v: unknown) => {
          updates.push(v);
          return q;
        };
      return q;
    };
    mountEn(<FloorPlanPage ctx={pageCtx(client, { permissions: ['menu.edit'] })} />);
    const card = await screen.findByRole('button', { name: /T1/ });
    const slot = card.parentElement as HTMLElement;
    expect(slot.style.left).toBe('50%');
    expect(card.getAttribute('data-shape')).toBe('round');
    await userEvent.click(screen.getByRole('button', { name: 'Arrange tables' }));
    const t1 = screen.getByRole('button', { name: 'Selected T1' });
    t1.focus();
    await userEvent.keyboard('{ArrowRight}');
    await userEvent.click(screen.getByRole('button', { name: 'Rectangle' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    await waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0]).toMatchObject({ pos_x: 510, pos_y: 300, shape: 'rect', width: 200 });
  });

  it('a table with several bills (after a split) says how many', async () => {
    bindTablet();
    await seed({}, 1);
    await saveOrder(null, {
      ...newOrder({
        id: '33333333-3333-4333-8333-333333333333',
        orgId: ORG,
        storeId: STORE,
        number: 'A002',
        channel: 'dine-in',
        tableId: 't1',
        now: Date.now(),
      }),
    });
    mountEn(<FloorPlanPage ctx={pageCtx(posClient(baseTables()))} />);
    const card = await screen.findByRole('button', { name: /T1/ });
    await waitFor(() => expect(card.textContent).toContain('2 bills'));
  });

  it('a tablet that is not set up as a device opens no bill (numbers would clash): a tap asks which device it is', async () => {
    mountEn(<FloorPlanPage ctx={pageCtx(posClient(baseTables()))} />);
    await screen.findByRole('heading', { name: 'Terrace' });
    expect(screen.getByText(/Set this tablet up first/)).toBeTruthy();
    // a tap asks which shop device this is (no bill is opened without one); no device registered = it says so
    await userEvent.click(screen.getByRole('button', { name: /T1/ }));
    const pick = await screen.findByRole('dialog', {
      name: 'First choose which shop device this is',
    });
    expect(await within(pick).findByText(/no registered device yet/)).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /Open T1/ })).toBeNull();
  });

  it('opens with no signal from the last saved copy', async () => {
    bindTablet();
    mountEn(<FloorPlanPage ctx={pageCtx(posClient(baseTables()))} />);
    await screen.findByRole('heading', { name: 'Terrace' });
    cleanup();
    const broken = posClient(baseTables());
    broken.from = () => {
      throw new TypeError('Failed to fetch');
    };
    mountEn(<FloorPlanPage ctx={pageCtx(broken)} />);
    expect(await screen.findByRole('heading', { name: 'Terrace' })).toBeTruthy();
    expect(screen.getByText('Showing the last saved data')).toBeTruthy();
  });

  it('only people with menu.edit see the table manager', async () => {
    bindTablet();
    mountEn(<FloorPlanPage ctx={pageCtx(posClient(baseTables()))} />);
    await screen.findByRole('heading', { name: 'Terrace' });
    expect(screen.queryByRole('heading', { name: 'Manage tables and zones' })).toBeNull();
    // the others are told who can (and that a cashier-account device never shows it)
    expect(screen.getByText(/owner or a manager \(menu edit right\)/)).toBeTruthy();
    cleanup();
    mountEn(
      <FloorPlanPage ctx={pageCtx(posClient(baseTables()), { permissions: ['menu.edit'] })} />,
    );
    expect(await screen.findByRole('heading', { name: 'Manage tables and zones' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Zones' })).toBeNull();
    // the button at the top opens the manager (also with no tables yet)
    const [top] = screen.getAllByRole('button', { name: 'Add or remove tables and zones' });
    await userEvent.click(top!);
    expect(await screen.findByRole('heading', { name: 'Zones' })).toBeTruthy();
  });

  it('opens with the table manager open when the menu page asked for it', async () => {
    bindTablet();
    askOpenOnArrival('table-manager');
    mountEn(
      <FloorPlanPage
        ctx={pageCtx(posClient({ ...baseTables(), dining_tables: [] }), {
          permissions: ['menu.edit'],
        })}
      />,
    );
    expect(await screen.findByRole('heading', { name: 'Zones' })).toBeTruthy();
    expect(screen.getByText('No tables in this shop yet.')).toBeTruthy();
  });
});

describe('<OrdersPage>', () => {
  it('sell: starts a counter order right away (takeaway, next number) and opens it', async () => {
    bindTablet();
    const ctx = pageCtx(posClient(baseTables()), { path: '/sell' });
    mountEn(<OrdersPage ctx={ctx} mode="sell" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Start a new order' }));
    await waitFor(() => expect(ctx.navigate).toHaveBeenCalled());
    const [o] = await listOpenOrders(STORE);
    expect(o).toMatchObject({ number: 'A001', channel: 'takeaway', tableId: null });
  });

  it('lists what is open, with table name or channel and the total', async () => {
    bindTablet();
    const o = await seed({}, 2);
    await saveOrder(null, { ...o, lines: o.lines.map((l) => ({ ...l, createdBy: 'staff-1' })) });
    mountEn(<OrdersPage ctx={pageCtx(posClient(baseTables()), { path: '/orders' })} mode="list" />);
    const row = await screen.findByText('A001');
    expect(row.closest('button')!.textContent).toContain('Table T1');
    expect(row.closest('button')!.textContent).not.toContain('Guest order'); // lines typed by staff carry their name
  });

  it('marks a bill that has lines a guest ordered from the table QR and nobody has sent yet', async () => {
    bindTablet();
    const o = await seed({}, 1);
    const guest = {
      ...o.lines[0]!,
      id: 'g1',
      createdBy: null,
      status: 'new' as const,
    };
    await saveOrder(null, { ...o, lines: [...o.lines, guest] });
    mountEn(<OrdersPage ctx={pageCtx(posClient(baseTables()), { path: '/orders' })} mode="list" />);
    const row = await screen.findByText('A001');
    expect(row.closest('button')!.textContent).toContain('Guest order');
  });
});

describe('<OrderPage>', () => {
  const mount = (over = {}) =>
    mountEn(
      <OrderPage
        ctx={pageCtx(posClient(baseTables()), { path: `/order/${ID}`, ...over })}
        orderId={ID}
      />,
    );

  it('tapping a menu item adds a line; tapping it again just raises the quantity', async () => {
    bindTablet();
    await seed();
    mount();
    const item = await screen.findByRole('button', { name: /Pad Thai/ });
    await userEvent.click(item);
    await userEvent.click(item);
    await waitFor(async () => expect((await getOrder(ID))?.lines).toHaveLength(1));
    await waitFor(async () => expect((await getOrder(ID))?.lines[0]!.quantity).toBe(2));
    expect(
      (await listOutbox()).some((e) => e.op.kind === 'insert' && e.op.table === 'order_lines'),
    ).toBe(true);
  });

  it('a scanned item barcode adds the item; scanning again raises the quantity (same box, Enter key)', async () => {
    bindTablet();
    await seed();
    mount();
    const box = await screen.findByLabelText('Search the menu or scan a barcode');
    await userEvent.type(box, 'pad-0001{Enter}');
    await waitFor(async () => expect((await getOrder(ID))?.lines[0]?.quantity).toBe(1));
    expect(await screen.findByText('Added: Pad Thai · code pad-0001')).toBeTruthy();
    expect((box as HTMLInputElement).value).toBe(''); // ready for the next scan
    await userEvent.type(box, 'PAD-0001{Enter}');
    await waitFor(async () => expect((await getOrder(ID))?.lines[0]?.quantity).toBe(2));
    expect((await getOrder(ID))?.lines).toHaveLength(1);
  });

  it('a handheld scanner with the search closed shows its answer above the bottom row', async () => {
    bindTablet();
    await seed();
    mount();
    await screen.findByRole('button', { name: /Pad Thai/ });
    const wedge = (code: string) => {
      for (const key of [...code, 'Enter'])
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    };
    wedge('pad-0001');
    await waitFor(async () => expect((await getOrder(ID))?.lines[0]?.quantity).toBe(1));
    const toast = () => document.querySelector('.till-scan-toast');
    await waitFor(() => expect(toast()?.textContent).toContain('Added: Pad Thai · code pad-0001'));
    wedge('NOPE-9999');
    await waitFor(() =>
      expect(toast()?.textContent).toContain('No item has the barcode NOPE-9999.'),
    );
  });

  it('a variant barcode adds the item with that option chosen and priced in', async () => {
    bindTablet();
    await seed();
    mount();
    await userEvent.type(
      await screen.findByLabelText('Search the menu or scan a barcode'),
      'EGG-0001{Enter}',
    );
    await waitFor(async () =>
      expect((await getOrder(ID))?.lines[0]).toMatchObject({
        unitPrice: 7000,
        modifiers: [{ id: 'o1', priceDelta: 1000 }],
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('an unknown code and a switched-off item say so and add nothing', async () => {
    bindTablet();
    await seed();
    mount();
    const box = await screen.findByLabelText('Search the menu or scan a barcode');
    await userEvent.type(box, 'NOPE-9999{Enter}');
    expect(await screen.findByText('No item has the barcode NOPE-9999.')).toBeTruthy();
    // what was read stays in the box (selected, so the next scan replaces it)
    expect((box as HTMLInputElement).value).toBe('NOPE-9999');
    await userEvent.clear(box);
    await userEvent.type(box, 'TOM-0001{Enter}');
    expect(await screen.findByText('This item is switched off (code TOM-0001).')).toBeTruthy();
    expect((await getOrder(ID))?.lines).toHaveLength(0);
  });

  it('an item with a picture shows it on its button (by the versioned address); one without shows none', async () => {
    bindTablet();
    await seed();
    const tables = baseTables();
    (tables.menu_items as { id: string; image_v?: number }[]).find((i) => i.id === 'i1')!.image_v =
      4;
    mountEn(<OrderPage ctx={pageCtx(posClient(tables), { path: `/order/${ID}` })} orderId={ID} />);
    const padThai = await screen.findByRole('button', { name: /Pad Thai/ });
    expect(padThai.querySelector('img')?.getAttribute('src')).toBe('/api/menu-image?i=i1&v=4');
    expect(
      (await screen.findByRole('button', { name: /Fried rice/ })).querySelector('img'),
    ).toBeNull();
  });

  it('two taps in the same instant never overwrite each other', async () => {
    bindTablet();
    await seed();
    mount();
    const item = await screen.findByRole('button', { name: /Pad Thai/ });
    await Promise.all([userEvent.click(item), userEvent.click(item), userEvent.click(item)]);
    await waitFor(async () => expect((await getOrder(ID))?.lines[0]?.quantity).toBe(3));
  });

  it('an item with a required option opens the sheet; Add stays off until the choice is made, then prices the option in', async () => {
    bindTablet();
    await seed();
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /Fried rice/ }));
    const sheet = await screen.findByRole('dialog');
    const add = within(sheet).getByRole('button', { name: 'Add to bill' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await userEvent.click(within(sheet).getByLabelText(/Fried egg/));
    expect(add.disabled).toBe(false);
    await userEvent.click(add);
    await waitFor(async () =>
      expect((await getOrder(ID))?.lines[0]).toMatchObject({
        unitPrice: 7000,
        modifiers: [{ id: 'o1', priceDelta: 1000 }],
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a sold-out item cannot be added', async () => {
    bindTablet();
    await seed();
    mount();
    expect(
      ((await screen.findByRole('button', { name: /Tom yum/ })) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('send to kitchen marks the new lines sent and queues only the status change', async () => {
    bindTablet();
    await seed({}, 1);
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /^Send \(/ }));
    await waitFor(async () => expect((await getOrder(ID))?.lines[0]!.status).toBe('sent'));
    const q = await listOutbox();
    const last = q.at(-1)!.op;
    expect(last).toMatchObject({
      kind: 'update',
      table: 'order_lines',
      values: { status: 'sent' },
    });
    expect(await screen.findByRole('button', { name: 'Nothing new to send' })).toBeTruthy();
  });

  it('quantity and removal work on an unsent line, and the totals follow', async () => {
    bindTablet();
    await seed({}, 1);
    mount();
    await userEvent.click(await screen.findByRole('button', { name: 'More Pad Thai' }));
    await waitFor(async () => expect((await getOrder(ID))?.lines[0]!.quantity).toBe(2));
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(async () => expect((await getOrder(ID))?.lines[0]!.status).toBe('void'));
    expect(await screen.findByText(/Nothing yet/)).toBeTruthy();
  });

  it('a sent line is frozen: no stepper; cancelling it needs order.void and a reason', async () => {
    bindTablet();
    const o = await seed({}, 1);
    await saveOrder(o, sendNew(o, Date.now()).order);
    cleanup();
    mount();
    await screen.findByText('Sent');
    expect(screen.queryByRole('button', { name: 'More Pad Thai' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel a line that was sent' })).toBeNull(); // cashier has no order.void
    cleanup();
    mount({ permissions: ['order.create', 'order.void'] });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Cancel a line that was sent' }),
    );
    await userEvent.type(screen.getByLabelText('Reason'), 'guest left');
    await userEvent.click(screen.getByRole('button', { name: 'Yes, cancel it' }));
    await waitFor(async () =>
      expect((await getOrder(ID))?.lines[0]).toMatchObject({
        status: 'void',
        voidReason: 'guest left',
      }),
    );
  });

  it('someone without order.create can look but not change', async () => {
    bindTablet();
    await seed({}, 1);
    mount({ permissions: ['report.view'] });
    expect(await screen.findByText('You can only view this order.')).toBeTruthy();
    const tile = screen
      .getAllByRole('button', { name: /Pad Thai/ })
      .find((b) => b.classList.contains('till-tile')) as HTMLButtonElement;
    expect(tile.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /^Send \(/ })).toBeNull();
  });

  it('a closed bill is read-only', async () => {
    bindTablet();
    await seed({ status: 'paid' }, 1);
    mount();
    expect(await screen.findByText('This bill is closed.')).toBeTruthy();
    const tile = screen
      .getAllByRole('button', { name: /Pad Thai/ })
      .find((b) => b.classList.contains('till-tile')) as HTMLButtonElement;
    expect(tile.disabled).toBe(true);
  });

  it('moves the bill to a free table only', async () => {
    bindTablet();
    await seed();
    await saveOrder(null, {
      ...newOrder({
        id: '22222222-2222-4222-8222-222222222222',
        orgId: ORG,
        storeId: STORE,
        number: 'A002',
        channel: 'dine-in',
        tableId: 't2',
        now: Date.now(),
      }),
    });
    mount();
    const select = (await screen.findByLabelText('Move to table')) as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['T1', 'Bar 1']); // T2 is taken
    await userEvent.selectOptions(select, 't3');
    await waitFor(async () => expect((await getOrder(ID))?.tableId).toBe('t3'));
  });

  it('an order that is not on this tablet says so', async () => {
    bindTablet();
    mount();
    expect(await screen.findByText('This order is not on this tablet.')).toBeTruthy();
  });

  it('shows the bill the owner configured: service charge on a table, none on takeaway', async () => {
    bindTablet();
    await seed({}, 1); // dine-in, ฿80, service 10 %
    mount();
    await screen.findByText('Service charge');
    cleanup();
    await resetOfflineDb();
    await seed({ channel: 'takeaway', tableId: null }, 1);
    mount();
    await screen.findByText('Total');
    expect(screen.queryByText('Service charge')).toBeNull();
  });
});
