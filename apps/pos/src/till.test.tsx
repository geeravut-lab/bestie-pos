import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newOrder } from '@bestie/core';
import { getOrder, listOutbox, resetOfflineDb, saveOrder, setDeviceBinding } from '@bestie/offline';
import { OrderPage, setTillIntent } from './OrderPage';
import { ORG, STORE, baseTables, bindTablet, mountEn, pageCtx, posClient } from './testKit';

// jsdom has no canvas: the bill is "drawn" as a tiny fake picture and "saved" as a PDF
const saved: string[] = [];
vi.mock('./printing/browser', () => ({
  browserDeps: () => ({
    draw: async () => ({
      width: 576,
      height: 8,
      rgba: () => new Uint8Array(576 * 8 * 4),
      jpeg: async () => new Uint8Array([1]),
    }),
    savePdf: (_b: Uint8Array, name: string) => saved.push(name),
  }),
}));

afterEach(() => {
  cleanup();
  setDeviceBinding(null);
  sessionStorage.clear();
});
beforeEach(async () => {
  await resetOfflineDb();
  localStorage.clear();
  saved.length = 0;
});

const ID = '22222222-2222-4222-8222-222222222222';
const seed = () =>
  saveOrder(
    null,
    newOrder({
      id: ID,
      orgId: ORG,
      storeId: STORE,
      number: 'A001',
      channel: 'dine-in',
      tableId: 't1',
      covers: 3,
      now: Date.now(),
    }),
  );
const tablesWithSections = () => {
  const t = baseTables();
  (t.menu_categories as Record<string, unknown>[]).push(
    {
      id: 'c2',
      name: { th: 'เครื่องดื่ม', en: 'Drinks' },
      sort: 20,
      active: true,
      section: { th: 'ดื่ม', en: 'Drink' },
      created_at: '2',
    },
    {
      id: 'c3',
      name: { th: 'อาหารเช้า', en: 'Breakfast' },
      sort: 30,
      active: true,
      // never shown: Sunday 00:00–00:01 only
      schedule: { days: [7], from: '00:00', to: '00:01' },
      created_at: '3',
    },
  );
  (t.menu_categories[0] as Record<string, unknown>).section = { th: 'อาหาร', en: 'Food' };
  (t.menu_items as Record<string, unknown>[]).push(
    {
      id: 'i9',
      category_id: 'c2',
      name: { th: 'ชาไทย', en: 'Thai tea' },
      prices: { base: 6000 },
      station: 'bar',
      modifier_group_ids: [],
      available: true,
      sort: 1,
      created_at: '9',
    },
    {
      id: 'i8',
      category_id: 'c3',
      name: { th: 'โจ๊ก', en: 'Congee' },
      prices: { base: 5000 },
      station: 'kitchen',
      modifier_group_ids: [],
      available: true,
      sort: 1,
      created_at: '8',
    },
  );
  return t;
};
const mount = (tables = baseTables(), over = {}) =>
  mountEn(
    <OrderPage ctx={pageCtx(posClient(tables), { path: `/order/${ID}`, ...over })} orderId={ID} />,
  );

describe('the full-screen till', () => {
  it('shows where, the bill number and the guests in the top bar, and goes back to the floor plan', async () => {
    bindTablet();
    await seed();
    const t = baseTables();
    const ctx = pageCtx(posClient(t), { path: `/order/${ID}` });
    mountEn(<OrderPage ctx={ctx} orderId={ID} />);
    const head = await screen.findByRole('heading', { level: 1 });
    expect(head.textContent).toContain('Table T1');
    expect(head.textContent).toContain('A001');
    expect(head.textContent).toContain('3 guests');
    await userEvent.click(screen.getByRole('button', { name: 'Back to the floor plan' }));
    expect(ctx.navigate).toHaveBeenCalledWith('/tables');
  });

  it('a tile shows the Thai name with the English name under it, the price, and ×N once it is on the bill', async () => {
    bindTablet();
    await seed();
    mount();
    const tile = await screen.findByRole('button', { name: /^ผัดไทย/ });
    expect(tile.textContent).toContain('Pad Thai');
    expect(tile.textContent).toContain('฿80');
    await userEvent.click(tile);
    await userEvent.click(tile);
    await waitFor(() =>
      expect(within(tile).getByLabelText('2 on the bill').textContent).toBe('×2'),
    );
  });

  it('the "Items N" button counts the bill, says what is not sent and opens the bill', async () => {
    bindTablet();
    await seed();
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /^ผัดไทย/ }));
    const count = await screen.findByRole('button', { name: 'Show the bill (1 items)' });
    expect(count.textContent).toContain('1 not sent');
    expect(count.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(count);
    expect(count.getAttribute('aria-expanded')).toBe('true');
  });

  it('two-level menu: sections on top, categories under them, a category outside its hours is hidden', async () => {
    bindTablet();
    await seed();
    mount(tablesWithSections());
    const sections = await screen.findByRole('group', { name: 'Menu sections' });
    expect(within(sections).getByRole('button', { name: 'Food' })).toBeTruthy();
    expect(within(sections).getByRole('button', { name: 'Drink' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Congee|โจ๊ก/ })).toBeNull();
    await userEvent.click(within(sections).getByRole('button', { name: 'Drink' }));
    expect(await screen.findByRole('button', { name: /^ชาไทย/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^ผัดไทย/ })).toBeNull();
    const cats = screen.getByRole('group', { name: 'Menu categories' });
    expect(within(cats).getByRole('button', { name: 'Drinks' })).toBeTruthy();
  });

  it('the search finds a dish by its English name and + adds it', async () => {
    bindTablet();
    await seed();
    mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Search the menu' }));
    await userEvent.type(screen.getByLabelText('Search the menu or scan a barcode'), 'pad th');
    await userEvent.click(await screen.findByRole('button', { name: 'Add Pad Thai to the bill' }));
    await waitFor(async () => expect((await getOrder(ID))?.lines).toHaveLength(1));
  });

  it('a handheld scanner typing on the page (no box focused) adds the item', async () => {
    bindTablet();
    await seed();
    mount();
    await screen.findByRole('button', { name: /^ผัดไทย/ });
    for (const ch of 'PAD-0001') fireEvent.keyDown(window, { key: ch });
    fireEvent.keyDown(window, { key: 'Enter' });
    // the order is written to IndexedDB in the background: give a slow CI machine more than the default second
    await waitFor(async () => expect((await getOrder(ID))?.lines[0]?.quantity).toBe(1), {
      timeout: 5000,
    });
  });

  it('"Print the bill" saves the bill and marks the table as waiting to pay (queued like any change)', async () => {
    bindTablet();
    await seed();
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /^ผัดไทย/ }));
    // the bar icon (the same action is also in "More tools"); it wakes up once the bill has a line
    const icon = screen.getAllByRole('button', { name: 'Print the bill' })[0]!;
    await waitFor(() => expect((icon as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(icon);
    expect(
      await screen.findByText('Bill saved as a PDF. This table now waits to pay.'),
    ).toBeTruthy();
    expect(saved).toEqual(['bill-A001.pdf']);
    expect((await getOrder(ID))?.billPrintedAt).toBeTruthy();
    expect(
      (await listOutbox()).some(
        (e) =>
          e.op.kind === 'update' && e.op.table === 'orders' && 'bill_printed_at' in e.op.values,
      ),
    ).toBe(true);
  });

  it('the menu can be shown as a list (retail); the choice is remembered on this device', async () => {
    bindTablet();
    await seed();
    mount();
    await screen.findByRole('button', { name: /^ผัดไทย/ });
    const views = screen.getByRole('group', { name: 'Show the menu as' });
    await userEvent.click(within(views).getByRole('button', { name: 'A list (retail)' }));
    const add = screen.getAllByRole('button', { name: 'Add Pad Thai to the bill' });
    await userEvent.click(add[0]!);
    await waitFor(async () => expect((await getOrder(ID))?.lines).toHaveLength(1));
    expect(localStorage.getItem('bestie-till-view')).toBe('list');
  });

  it('a phone gets a bottom bar to send to the kitchen with the thumb', async () => {
    bindTablet();
    await seed();
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /^ผัดไทย/ }));
    const send = await screen.findByRole('button', { name: 'Send (1)' });
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(send);
    await waitFor(async () => expect((await getOrder(ID))?.lines[0]?.status).toBe('sent'));
  });

  it('the bottom row parks the bill, sends the new lines, and the charge button shows the amount', async () => {
    bindTablet();
    await seed();
    const ctx = pageCtx(posClient(baseTables()), { path: `/order/${ID}` });
    mountEn(<OrderPage ctx={ctx} orderId={ID} />);
    await userEvent.click(await screen.findByRole('button', { name: /^ผัดไทย/ }));
    const charge = await screen.findByRole('button', { name: /^Take payment/ });
    await waitFor(() => expect(charge.textContent).toMatch(/^Take payment ฿88/)); // the bill with its service charge
    expect(screen.getAllByRole('button', { name: /^Send \(/ })).toHaveLength(1); // one row, never twice
    await userEvent.click(screen.getByRole('button', { name: 'Park bill' }));
    expect(ctx.navigate).toHaveBeenCalledWith('/tables');
    expect((await getOrder(ID))?.lines[0]?.status).toBe('new'); // parked: nothing was sent
  });

  it('a phone-sized screen shows the menu as a list (photo left, name right) until the device chooses tiles', async () => {
    const mm = vi.fn((q: string) => ({ matches: q.includes('max-width: 599px') }));
    vi.stubGlobal('matchMedia', mm);
    try {
      bindTablet();
      await seed();
      mount();
      expect(
        (await screen.findAllByRole('button', { name: 'Add Pad Thai to the bill' })).length,
      ).toBe(1);
      const views = screen.getByRole('group', { name: 'Show the menu as' });
      expect(
        within(views).getByRole('button', { name: 'A list (retail)' }).getAttribute('aria-pressed'),
      ).toBe('true');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the floor plan can ask the bill to open straight on paying', async () => {
    bindTablet();
    await seed();
    setTillIntent(ID, 'more');
    mount();
    // the bill tools drawer is open: its parts are there and the drawer carries the open class
    const drawer = (await screen.findByLabelText('Move to table')).closest('.till-drawer');
    expect(drawer?.className).toContain('is-open');
    expect(sessionStorage.getItem('bestie-till-intent')).toBeNull(); // read once
  });
});
