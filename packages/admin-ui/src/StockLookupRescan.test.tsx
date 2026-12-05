import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { StockPage } from './StockPage';
import { fakeDb } from './fakeDb';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const products: Record<string, unknown> = {
  '8850180060019': {
    source: 'off',
    name: { th: 'กะปิ - 90 g' },
    brand: 'Shrimp',
    unit: 'g',
    packQty: 90,
  },
  '8850424002096': {
    source: 'off',
    name: { en: 'Sky Cereals Breakfast' },
    brand: null,
    unit: 'g',
    packQty: null,
  },
};

const mount = () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const code = new URL(url, 'http://x').searchParams.get('code') ?? '';
      const product = products[code];
      return new Response(JSON.stringify(product ? { found: true, product } : { found: false }));
    }),
  );
  const db = fakeDb({ stock_items: [], stores: [{ name: 'Island Kitchen' }] });
  const client = {
    ...(db.client as object),
    auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) },
  };
  const ctx: PageContext = {
    path: '/stock',
    navigate: () => {},
    client: client as never,
    orgId: 'o1',
    storeId: 's1',
    permissions: ['stock.manage'],
    isOwner: false,
    isPlatformAdmin: false,
  };
  render(
    <I18nProvider initialLang="en">
      <StockPage ctx={ctx} />
    </I18nProvider>,
  );
};

const scan = async (code: string) => {
  const box = screen.getByLabelText('Barcode (optional)');
  await userEvent.clear(box);
  await userEvent.type(box, `${code}{Enter}`);
};
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

describe('scanning a second product on Add a stock item (owner report 5 Dec 2026)', () => {
  it("clears the first product's name instead of leaving it next to the second one", async () => {
    mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Add a stock item' }));
    await scan('8850180060019');
    await waitFor(() => expect(value('Name (Thai)')).toBe('กะปิ - 90 g'));
    await scan('8850424002096');
    await waitFor(() => expect(value('Name (English, optional)')).toBe('Sky Cereals Breakfast'));
    expect(value('Name (Thai)')).toBe('');
  });

  it('keeps a name the person typed or changed', async () => {
    mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Add a stock item' }));
    await scan('8850180060019');
    await waitFor(() => expect(value('Name (Thai)')).toBe('กะปิ - 90 g'));
    await userEvent.type(screen.getByLabelText('Name (Thai)'), ' ตราชั่ง');
    await scan('8850424002096');
    await waitFor(() => expect(value('Name (English, optional)')).toBe('Sky Cereals Breakfast'));
    expect(value('Name (Thai)')).toBe('กะปิ - 90 g ตราชั่ง');
  });

  it('an unknown second code still clears what the first lookup filled in', async () => {
    mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Add a stock item' }));
    await scan('8850180060019');
    await waitFor(() => expect(value('Name (Thai)')).toBe('กะปิ - 90 g'));
    await scan('8851234567895');
    await waitFor(() => expect(value('Name (Thai)')).toBe(''));
  });
});
