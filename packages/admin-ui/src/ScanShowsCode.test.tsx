import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageContext } from '@bestie/auth';
import { I18nProvider } from '@bestie/i18n';
import { fakeDb } from './fakeDb';
import { StockPage } from './StockPage';

/**
 * Owner report 5 Dec 2026 (screen recording): the camera read a code on the stock page, but the box stayed empty and
 * nothing seemed to happen. Every scan must show the code it read.
 */
let codes: string[] = [];
beforeEach(() => {
  codes = [];
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: () => {} }] })) },
  });
  class FakeDetector {
    static getSupportedFormats = async () => ['qr_code', 'code_128', 'ean_13'];
    async detect() {
      const c = codes.shift();
      return c ? [{ rawValue: c }] : [];
    }
  }
  (window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = FakeDetector;
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
    configurable: true,
    get: () => 4,
  });
});
afterEach(() => {
  cleanup();
  delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
  delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector;
  vi.restoreAllMocks();
});

const tables = () => ({
  stock_items: [
    {
      id: 'milk',
      name: { th: 'นม', en: 'Milk' },
      barcode: '8851234567890',
      unit: 'ml',
      quantity: 6000,
      cost_per_1000: 6500,
      low_at: 0,
      active: true,
    },
  ],
  recipe_lines: [],
  menu_items: [],
  stock_moves: [],
  stores: [{ id: 's1', name: 'Cafe', vat_registered: false, price_mode: 'inclusive' }],
});
const ctx = (client: unknown, permissions: PageContext['permissions'] = ['stock.manage']) =>
  ({
    path: '/stock',
    navigate: () => {},
    client: client as never,
    orgId: 'o1',
    storeId: 's1',
    permissions,
    isOwner: false,
    isPlatformAdmin: false,
  }) as PageContext;
const mount = (c: PageContext) =>
  render(
    <I18nProvider initialLang="en">
      <StockPage ctx={c} />
    </I18nProvider>,
  );

const scanWithCamera = async (code: string) => {
  await userEvent.click(
    await screen.findByRole('button', { name: 'Scan Scan or type a barcode with the camera' }),
  );
  codes = [code];
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 3000 });
};
const box = () => screen.getByLabelText('Scan or type a barcode') as HTMLInputElement;

describe('a camera scan on the stock page shows the code it read', () => {
  it('a known code stays in the box, the answer names the item and the code, goods in opens', async () => {
    mount(ctx(fakeDb(tables()).client));
    await screen.findByText('Milk');
    await scanWithCamera('8851234567890');
    expect(box().value).toBe('8851234567890');
    expect(
      await screen.findByText('Found Milk (code 8851234567890) · goods in is open under that item'),
    ).toBeTruthy();
    expect(await screen.findByText(/Goods in: Milk/)).toBeTruthy();
  });

  it('an unknown code stays in the box and the answer names it', async () => {
    mount(ctx(fakeDb(tables()).client));
    await screen.findByText('Milk');
    await scanWithCamera('8850000000017');
    expect(box().value).toBe('8850000000017');
    expect(await screen.findByText('No item has the barcode 8850000000017')).toBeTruthy();
  });

  it('someone who may only look sees what was found, with the code', async () => {
    mount(ctx(fakeDb(tables()).client, ['stock.view']));
    await screen.findByText('Milk');
    await scanWithCamera('8851234567890');
    expect(box().value).toBe('8851234567890');
    expect(await screen.findByText('Found Milk (code 8851234567890)')).toBeTruthy();
  });
});
