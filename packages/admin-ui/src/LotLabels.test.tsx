import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { StockPage } from './StockPage';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
let printed: string[] = [];
beforeEach(() => {
  printed = [];
  vi.spyOn(window, 'print').mockImplementation(() => {
    printed.push(document.getElementById('print-root')?.textContent ?? '');
  });
});

const lot = (o: Record<string, unknown>) => ({
  item_id: 'prawn',
  source: 'receive',
  qty_in: 2000,
  qty_left: 2000,
  cost_per_1000: 30000,
  ...o,
});
const tables = () => ({
  stock_items: [
    {
      id: 'prawn',
      name: { th: 'กุ้ง', en: 'Prawns' },
      unit: 'g',
      quantity: 3500,
      cost_per_1000: 32000,
      low_at: 0,
      active: true,
      kind: 'raw',
    },
  ],
  stock_lots: [
    lot({
      id: 'aaaaaaaa-1111-4111-8111-000000000001',
      move_id: 'mv1',
      received_at: '2026-12-01T03:00:00Z',
      qty_left: 1500,
      expires_on: '2026-12-04',
      supplier_id: 'mk',
    }),
    lot({
      id: 'bbbbbbbb-2222-4222-8222-000000000002',
      move_id: 'mv2',
      received_at: '2026-12-03T03:00:00Z',
      cost_per_1000: 34000,
      code: 'MK-0312',
    }),
  ],
  stock_lot_uses: [
    {
      lot_id: 'aaaaaaaa-1111-4111-8111-000000000001',
      qty: 400,
      created_at: '2026-12-02T05:00:00Z',
      stock_moves: { kind: 'sale' },
    },
    {
      lot_id: 'aaaaaaaa-1111-4111-8111-000000000001',
      qty: 100,
      created_at: '2026-12-02T09:00:00Z',
      stock_moves: { kind: 'waste' },
    },
  ],
  suppliers: [{ id: 'mk', name: 'Makro' }],
  stock_moves: [{ id: 'mv1', receipt_id: 'gr1' }],
  stock_receipts: [{ id: 'gr1', number: 'GR-000007' }],
  stock_places: [],
  recipe_lines: [],
  menu_items: [],
  stores: [{ name: 'Island Kitchen', vat_registered: false, price_mode: 'inclusive' }],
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

describe('lot labels and the lot code (5 Dec 2026)', () => {
  it('the lots table shows each lot code, marks the oldest "Use first" and prints a label for one lot', async () => {
    mount(ctx(fakeDb(tables()).client));
    const card = (await screen.findByText('Prawns')).closest('li')!;
    await userEvent.click(within(card).getByRole('button', { name: /Details/ }));
    const panel = await screen.findByRole('region', { name: 'Details: Prawns' });
    expect(await within(panel).findByText('L-AAAAAAAA')).toBeTruthy();
    expect(within(panel).getByText('MK-0312')).toBeTruthy();
    const first = within(panel).getByText('L-AAAAAAAA').closest('tr')!;
    expect(within(first).getByText('Use first')).toBeTruthy();
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Print the label of lot MK-0312' }),
    );
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toContain('Island Kitchen');
    expect(printed[0]).toContain('Prawns');
    expect(printed[0]).toContain('MK-0312');
    expect(printed[0]).not.toContain('L-AAAAAAAA');
    // the paper is gone again once printed
    await waitFor(() => expect(document.getElementById('print-root')).toBeNull());
  });

  it('after goods in the form stays open with the new lot and prints as many labels as packs', async () => {
    const db = fakeDb(
      {
        ...tables(),
        stock_packs: [{ id: 'p1', item_id: 'prawn', name: 'Box 1 kg', qty: 1000, active: true }],
      },
      { rpc: { receive_stock: { data: { move_id: 'mv1' } } } },
    );
    mount(ctx(db.client));
    const card = (await screen.findByText('Prawns')).closest('li')!;
    await userEvent.click(within(card).getByRole('button', { name: 'Goods in' }));
    await userEvent.clear(screen.getByLabelText('Number of packs'));
    await userEvent.type(screen.getByLabelText('Number of packs'), '3');
    await userEvent.type(screen.getByLabelText('Total paid (baht)'), '900');
    await userEvent.click(screen.getByRole('button', { name: 'Save goods in' }));
    expect(await screen.findByText(/Goods in saved: .* · lot L-AAAAAAAA/)).toBeTruthy();
    expect((screen.getByLabelText('Labels per lot') as HTMLInputElement).value).toBe('3');
    await userEvent.click(screen.getByRole('button', { name: 'Print the lot label' }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]!.match(/L-AAAAAAAA/g)).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/Goods in saved/)).toBeNull();
  });
});

describe('stock by lot report', () => {
  it('lists each lot oldest first with where it went, what is left at its own cost and the expiry', async () => {
    mount(ctx(fakeDb(tables()).client));
    await screen.findByText('Prawns');
    await userEvent.click(screen.getByRole('tab', { name: 'Stock reports' }));
    const report = await screen.findByRole('region', { name: 'Stock by lot' });
    const row = (await within(report).findByText('L-AAAAAAAA')).closest('tr')!;
    expect(within(row).getByText('Use first')).toBeTruthy();
    expect(within(row).getByText('GR-000007')).toBeTruthy();
    expect(within(row).getByText('Makro')).toBeTruthy();
    expect(within(row).getByText('Sold 400 g · Wasted 100 g')).toBeTruthy();
    expect(within(row).getByText('1.5 kg')).toBeTruthy();
    // 1,500 g at 300.00 per kg
    expect(within(row).getByText('฿450')).toBeTruthy();
    const second = within(report).getByText('MK-0312').closest('tr')!;
    expect(within(second).getByText('฿680')).toBeTruthy();
    // the item's subtotal: 3.5 kg worth 1,130.00
    const head = within(report)
      .getByText(/2 lots/)
      .closest('tr')!;
    expect(within(head).getByText('3.5 kg')).toBeTruthy();
    expect(within(head).getByText('฿1,130')).toBeTruthy();
  });

  it('finds a lot by its code (typed or scanned from the label)', async () => {
    mount(ctx(fakeDb(tables()).client));
    await screen.findByText('Prawns');
    await userEvent.click(screen.getByRole('tab', { name: 'Stock reports' }));
    const report = await screen.findByRole('region', { name: 'Stock by lot' });
    await within(report).findByText('L-AAAAAAAA');
    await userEvent.type(
      within(report).getByLabelText('Find an ingredient or a lot code'),
      'mk-03',
    );
    expect(within(report).queryByText('L-AAAAAAAA')).toBeNull();
    expect(within(report).getByText('MK-0312')).toBeTruthy();
  });
});
