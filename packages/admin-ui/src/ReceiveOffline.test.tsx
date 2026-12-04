import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import type { OutboxEntry } from '@bestie/core';
import { ean13Check } from '@bestie/core';
import type * as Offline from '@bestie/offline';
import { StockPage } from './StockPage';
import { fakeDb } from './fakeDb';

type OfflineModule = typeof Offline;

// the outbox is mocked: what matters here is what the screen hands to it, and what it shows of it
const net = vi.hoisted(() => ({
  online: true,
  entries: [] as OutboxEntry[],
  enqueue: vi.fn(async () => 'q1'),
  flush: vi.fn(async () => ({ sent: 0, pending: 0, dead: 0, blocked: false })),
  retryDead: vi.fn(async () => 1),
  discardDead: vi.fn(async () => undefined),
}));
vi.mock('@bestie/offline', async (orig) => ({
  ...(await orig<OfflineModule>()),
  useOnline: () => net.online,
  useOutboxEntries: () => net.entries,
  enqueue: net.enqueue,
  flush: net.flush,
  retryDead: net.retryDead,
  discardDead: net.discardDead,
  cachedRead: async <T,>(_k: string, load: () => Promise<T>) => ({
    data: await load(),
    stale: false,
  }),
}));

beforeEach(() => {
  net.online = true;
  net.entries = [];
  net.enqueue.mockClear();
  net.flush.mockClear();
  net.retryDead.mockClear();
  net.discardDead.mockClear();
});
afterEach(() => cleanup());

const item = (o: Record<string, unknown>) => ({
  unit: 'g',
  quantity: 0,
  cost_per_1000: 0,
  low_at: 0,
  active: true,
  kind: 'raw',
  ...o,
});
const tables = () => ({
  stock_items: [
    item({ id: 'prawn', name: { th: 'กุ้ง', en: 'Prawns' }, short_code: 'PRW', scale_plu: '123' }),
    item({ id: 'milk', name: { th: 'นม', en: 'Milk' }, unit: 'ml', barcode: '8850123456787' }),
  ],
  stock_packs: [
    {
      id: 'pk',
      item_id: 'milk',
      name: 'Bottle 2 l',
      qty: 2000,
      barcode: '09506000134352',
      active: true,
    },
  ],
  suppliers: [
    {
      id: 'mk',
      name: 'Market',
      scale_layout: { prefix: '20', item_digits: 5, value: 'weight', value_digits: 5, decimals: 3 },
    },
  ],
  stock_receive_templates: [],
  recipe_lines: [],
  menu_items: [],
  stock_moves: [],
  stock_lots: [],
  stores: [{ vat_registered: false, price_mode: 'inclusive' }],
});
const ctx = (client: unknown): PageContext => ({
  path: '/stock',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['stock.manage'],
  isOwner: false,
  isPlatformAdmin: false,
});
const mount = (c: PageContext) =>
  render(
    <I18nProvider initialLang="en">
      <StockPage ctx={c} />
    </I18nProvider>,
  );
const open = async () => {
  await screen.findByText('Prawns');
  await userEvent.click(
    screen.getByRole('button', { name: 'Receive several items (delivery note / market)' }),
  );
  return screen.findByRole('region', { name: 'Receive several items' });
};
const oneLine = async (panel: HTMLElement) => {
  await userEvent.type(within(panel).getByLabelText('Scan or type a code'), 'prw{Enter}');
  await userEvent.type(within(panel).getByLabelText('Prawns: amount (kg)'), '2');
  await userEvent.type(within(panel).getByLabelText('Prawns: paid (baht)'), '560');
};

describe('receiving with no signal', () => {
  it('shows the cost the line will book, computed like the server (560.00 for 2 kg = 280.00 per kg)', async () => {
    const db = fakeDb(tables());
    mount(ctx(db.client));
    const panel = await open();
    await oneLine(panel);
    expect(within(panel).getByText(/Cost \D*280(\.00)? per kg/)).toBeTruthy();
  });

  it('offline: the batch goes into the outbox with a client id, nothing is sent now', async () => {
    net.online = false;
    const db = fakeDb(tables());
    mount(ctx(db.client));
    const panel = await open();
    await oneLine(panel);
    await userEvent.click(within(panel).getByRole('button', { name: 'Receive 1 lines' }));
    await waitFor(() => expect(net.enqueue).toHaveBeenCalledTimes(1));
    const op = (net.enqueue.mock.calls[0] as unknown[])[0] as {
      kind: string;
      fn: string;
      args: { p: Record<string, unknown> };
    };
    expect(op).toMatchObject({
      kind: 'rpc',
      fn: 'receive_batch',
      args: { p: { store_id: 's1', lines: [{ item_id: 'prawn', quantity: 2000, paid: 56000 }] } },
    });
    expect(typeof op.args.p.client_id).toBe('string');
    expect(op.args.p.photo).toBeUndefined();
    expect(db.rpcs).toHaveLength(0);
    expect(
      await within(panel).findByText(
        '1 lines are kept on this device and will be sent when the signal returns',
      ),
    ).toBeTruthy();
  });

  it('the signal drops while saving: the same batch is queued; a refusal is not', async () => {
    const lost = fakeDb(tables(), {
      rpc: { receive_batch: { error: { code: '', message: 'Failed to fetch' } } },
    });
    mount(ctx(lost.client));
    let panel = await open();
    await oneLine(panel);
    await userEvent.click(within(panel).getByRole('button', { name: 'Receive 1 lines' }));
    await waitFor(() => expect(net.enqueue).toHaveBeenCalledTimes(1));
    const sent = (lost.rpcs[0]!.args as { p: { client_id: string } }).p.client_id;
    const queued = (
      (net.enqueue.mock.calls[0] as unknown[])[0] as { args: { p: { client_id: string } } }
    ).args.p.client_id;
    expect(queued).toBe(sent);
    cleanup();

    const refused = fakeDb(tables(), { rpc: { receive_batch: { error: { code: '42501' } } } });
    mount(ctx(refused.client));
    panel = await open();
    await oneLine(panel);
    await userEvent.click(within(panel).getByRole('button', { name: 'Receive 1 lines' }));
    await waitFor(() => expect(refused.rpcs).toHaveLength(1));
    expect(net.enqueue).toHaveBeenCalledTimes(1);
  });

  it('lists the batches waiting to be sent; a refused one can be tried again or discarded', async () => {
    const batch = (id: string, status: 'pending' | 'dead'): OutboxEntry => ({
      id,
      op: {
        kind: 'rpc',
        fn: 'receive_batch',
        args: { p: { store_id: 's1', lines: [{ item_id: 'prawn', quantity: 1000, paid: 28000 }] } },
      },
      createdAt: Date.UTC(2026, 11, 4, 3, 0),
      attempts: status === 'dead' ? 1 : 0,
      nextTryAt: 0,
      status,
    });
    net.entries = [
      batch('a', 'pending'),
      batch('b', 'dead'),
      { ...batch('c', 'pending'), op: { kind: 'rpc', fn: 'other', args: {} } },
    ];
    const db = fakeDb(tables());
    mount(ctx(db.client));
    const list = await screen.findByRole('region', { name: 'Deliveries waiting to be sent' });
    expect(within(list).getByText('Waiting to send')).toBeTruthy();
    expect(within(list).getByText('Could not be sent')).toBeTruthy();
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    // online with something waiting: the screen nudges the queue itself
    await waitFor(() => expect(net.flush).toHaveBeenCalled());
    await userEvent.click(within(list).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(net.retryDead).toHaveBeenCalledWith('b'));
    await userEvent.click(within(list).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(net.discardDead).toHaveBeenCalledWith('b'));
  });
});

describe('the label tester', () => {
  it('shows how a GS1 label and a scale label read, and what they match, without saving anything', async () => {
    const db = fakeDb(tables());
    mount(ctx(db.client));
    const panel = await open();
    await userEvent.click(within(panel).getByRole('button', { name: 'Try a label' }));
    const tester = within(panel).getByRole('region', { name: 'Try a label' });
    const input = within(tester).getByLabelText('Scan a label here');
    await userEvent.type(input, '(01)09506000134352(10)L7(17)261231');
    expect(within(tester).getByText('GS1 (label with data)')).toBeTruthy();
    expect(within(tester).getByText('Correct')).toBeTruthy();
    expect(within(tester).getByText('2026-12-31')).toBeTruthy();
    expect(within(tester).getByText(/Milk · pack Bottle 2 l · from the GS1 label/)).toBeTruthy();

    await userEvent.click(within(tester).getByRole('button', { name: 'Clear' }));
    const first12 = '200012301250';
    await userEvent.type(input, `${first12}${ean13Check(first12)}`);
    expect(within(tester).getByText(/Prawns · from the scale label/)).toBeTruthy();
    const layouts = within(tester).getByRole('table', { name: 'Read with a scale layout' });
    expect(within(layouts).getAllByText('item 123 · 1.25 kg').length).toBeGreaterThan(0);
    expect(db.rpcs).toHaveLength(0);
    expect(db.writes).toHaveLength(0);
  });
});
