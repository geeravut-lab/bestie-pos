import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { StockPage } from './StockPage';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
const item = (o: Record<string, unknown>) => ({
  unit: 'g',
  quantity: 1000,
  cost_per_1000: 10000,
  low_at: 0,
  active: true,
  kind: 'raw',
  ...o,
});
const tables = () => ({
  stock_items: [
    item({ id: 'pork', name: { th: 'หมูสับ', en: 'Minced pork' } }),
    item({ id: 'lime', name: { th: 'มะนาว', en: 'Lime' } }),
  ],
  recipe_lines: [],
  menu_items: [],
  stock_moves: [],
  stock_lots: [],
  stock_packs: [],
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
const mount = () =>
  render(
    <I18nProvider initialLang="en">
      <StockPage ctx={ctx(fakeDb(tables()).client)} />
    </I18nProvider>,
  );
const row = (name: string) => screen.getByText(name, { selector: 'strong' }).closest('li')!;

describe('one box at a time, under its item (owner report 4 Dec 2026)', () => {
  it('the add button sits above the list', async () => {
    mount();
    await screen.findByText('Minced pork');
    const add = screen.getByRole('button', { name: 'Add a stock item' });
    const list = row('Minced pork');
    expect(add.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a box opens inside the item it belongs to, and the item is highlighted', async () => {
    mount();
    await screen.findByText('Minced pork');
    await userEvent.click(within(row('Minced pork')).getByRole('button', { name: 'Waste' }));
    const pork = row('Minced pork');
    expect(pork.className).toContain('stock-active');
    expect(within(pork).getByRole('form', { name: 'Waste' })).toBeTruthy();
    expect(row('Lime').className).not.toContain('stock-active');
  });

  it('pressing another button shows only the new box', async () => {
    mount();
    await screen.findByText('Minced pork');
    await userEvent.click(within(row('Minced pork')).getByRole('button', { name: 'Waste' }));
    await userEvent.click(within(row('Minced pork')).getByRole('button', { name: 'Count' }));
    expect(screen.queryByRole('form', { name: 'Waste' })).toBeNull();
    expect(within(row('Minced pork')).getByRole('form', { name: 'Count' })).toBeTruthy();
    // and the same button again closes it
    await userEvent.click(within(row('Minced pork')).getByRole('button', { name: 'Count' }));
    expect(screen.queryByRole('form', { name: 'Count' })).toBeNull();
  });

  it('changes not saved yet keep the box open and say so until Close', async () => {
    mount();
    await screen.findByText('Minced pork');
    await userEvent.click(within(row('Minced pork')).getByRole('button', { name: 'Waste' }));
    await userEvent.type(screen.getByLabelText('Quantity'), '2');
    await userEvent.click(within(row('Lime')).getByRole('button', { name: 'Count' }));
    expect(screen.getByText(/changes that are not saved yet/)).toBeTruthy();
    expect(within(row('Minced pork')).getByRole('form', { name: 'Waste' })).toBeTruthy();
    expect(within(row('Lime')).queryByRole('form', { name: 'Count' })).toBeNull();
    await userEvent.click(within(row('Minced pork')).getByRole('button', { name: 'Close' }));
    await userEvent.click(within(row('Lime')).getByRole('button', { name: 'Count' }));
    expect(within(row('Lime')).getByRole('form', { name: 'Count' })).toBeTruthy();
    expect(screen.queryByText(/changes that are not saved yet/)).toBeNull();
  });
});
