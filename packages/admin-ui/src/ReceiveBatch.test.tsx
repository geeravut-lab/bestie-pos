import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { ean13Check } from '@bestie/core';
import { StockPage } from './StockPage';
import { fakeDb } from './fakeDb';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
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
    item({ id: 'milk', name: { th: 'นม', en: 'Milk' }, unit: 'ml' }),
  ],
  stock_packs: [
    { id: 'pk', item_id: 'milk', name: 'Bottle 2 l', qty: 2000, barcode: 'MILK2L', active: true },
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

describe('receiving several items at once (round 2c)', () => {
  it('a scale label, a pack barcode and a short code become lines; one batch is saved', async () => {
    const db = fakeDb(tables());
    mount(ctx(db.client));
    const panel = await open();
    await userEvent.selectOptions(within(panel).getByLabelText('Supplier'), 'mk');
    const scan = within(panel).getByLabelText('Scan or type a code');
    const first12 = '200012301250';
    await userEvent.type(scan, `${first12}${ean13Check(first12)}{Enter}`);
    await userEvent.type(scan, 'MILK2L{Enter}');
    await userEvent.type(scan, 'prw{Enter}');
    expect(
      (within(panel).getAllByLabelText('Prawns: amount (kg)')[0] as HTMLInputElement).value,
    ).toBe('1.25');
    expect((within(panel).getByLabelText('Milk: packs') as HTMLInputElement).value).toBe('1');
    const paid = within(panel).getAllByLabelText('Prawns: paid (baht)');
    await userEvent.type(paid[0]!, '350');
    await userEvent.type(within(panel).getByLabelText('Milk: paid (baht)'), '130');
    // the third line (short code) has no amount yet
    await userEvent.click(within(panel).getByRole('button', { name: 'Receive 3 lines' }));
    expect(await within(panel).findByText('Check the amount or the money of Prawns')).toBeTruthy();
    await userEvent.click(
      within(panel).getAllByRole('button', { name: 'Remove the line Prawns' })[1]!,
    );
    await userEvent.click(within(panel).getByRole('button', { name: 'Receive 2 lines' }));
    await waitFor(() => expect(db.rpcs).toHaveLength(1));
    expect(db.rpcs[0]).toMatchObject({
      fn: 'receive_batch',
      args: {
        p: {
          store_id: 's1',
          supplier_id: 'mk',
          ai_drafted: false,
          lines: [
            { item_id: 'prawn', quantity: 1250, paid: 35000 },
            { item_id: 'milk', pack_id: 'pk', packs: 1, paid: 13000 },
          ],
        },
      },
    });
  });

  it('an unknown code says so', async () => {
    const db = fakeDb(tables());
    mount(ctx(db.client));
    const panel = await open();
    await userEvent.type(within(panel).getByLabelText('Scan or type a code'), 'nothing{Enter}');
    expect(
      await within(panel).findByText('No item of this shop has the code nothing'),
    ).toBeTruthy();
    // the code stays in the box so the person sees what was read
    expect((within(panel).getByLabelText('Scan or type a code') as HTMLInputElement).value).toBe(
      'nothing',
    );
  });

  it('AI lines from the note photo must be ticked before the delivery is saved', async () => {
    const db = fakeDb(tables());
    const client = {
      ...(db.client as object),
      auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          available: true,
          supplier: 'Market',
          date: '2026-12-04',
          lines: [{ name: 'กุ้ง', qty: 2, unit: 'kg', total: 56000 }],
        }),
      ),
    );
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 800, height: 1200, close() {} })),
    );
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({ drawImage() {} })) as never;
    HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback) {
      cb(new Blob([new Uint8Array(5000)], { type: 'image/jpeg' }));
    };
    mount(ctx(client));
    const panel = await open();
    await userEvent.upload(
      within(panel).getByLabelText('Photo of the delivery note or market receipt (optional)'),
      new File(['x'], 'note.jpg', { type: 'image/jpeg' }),
    );
    await userEvent.click(
      await within(panel).findByRole('button', { name: 'Let AI read the note (draft)' }),
    );
    expect(
      ((await within(panel).findByLabelText('Prawns: amount (kg)')) as HTMLInputElement).value,
    ).toBe('2');
    expect((within(panel).getByLabelText('Prawns: paid (baht)') as HTMLInputElement).value).toBe(
      '560.00',
    );
    expect((within(panel).getByLabelText('Supplier') as HTMLSelectElement).value).toBe('mk');
    await userEvent.click(within(panel).getByRole('button', { name: 'Receive 1 lines' }));
    expect(await within(panel).findByText('A line AI read is not ticked yet')).toBeTruthy();
    await userEvent.click(within(panel).getByLabelText(/Checked: กุ้ง/));
    await userEvent.click(within(panel).getByRole('button', { name: 'Receive 1 lines' }));
    await waitFor(() => expect(db.rpcs).toHaveLength(1));
    expect(db.rpcs[0]).toMatchObject({
      fn: 'receive_batch',
      args: {
        p: {
          ai_drafted: true,
          photo: { mime: 'image/jpeg' },
          lines: [{ item_id: 'prawn', quantity: 2000, paid: 56000 }],
        },
      },
    });
  });
});
