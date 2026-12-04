import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { StockPage } from './StockPage';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
const item = (o: Record<string, unknown>) => ({
  quantity: 0,
  cost_per_1000: 1000,
  low_at: 0,
  active: true,
  kind: 'raw',
  ...o,
});
const tables = () => ({
  stock_items: [
    item({ id: 'noodle', name: { th: 'เส้นจันท์', en: 'Rice noodles' }, unit: 'g' }),
    item({ id: 'egg', name: { th: 'ไข่', en: 'Egg' }, unit: 'pcs' }),
    item({ id: 'sauce', name: { th: 'น้ำปลา', en: 'Fish sauce' }, unit: 'ml' }),
    item({ id: 'sugar', name: { th: 'น้ำตาล', en: 'Sugar' }, unit: 'g' }),
  ],
  recipe_lines: [{ menu_item_id: 'padthai', item_id: 'noodle', quantity: 120 }],
  menu_items: [
    { id: 'padthai', name: { th: 'ผัดไทย', en: 'Pad Thai' }, prices: { base: 10700 } },
    { id: 'omelette', name: { th: 'ไข่เจียว', en: 'Omelette' }, prices: { base: 6000 } },
  ],
  stock_moves: [],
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
const CSV =
  'เมนู,วัตถุดิบ,ปริมาณ,หน่วย,จำนวนที่,ใช้ได้ %\n' +
  'ผัดไทย,เส้นจันท์,600,กรัม,4,\n' +
  'ผัดไทย,ไข่,4,ฟอง,4,\n' +
  'ผัดไทย,น้ำปลา,2,ช้อนโต๊ะ,4,90\n' +
  'Omelette,Egg,2,pcs,,\n' +
  'Omelette,Sugar,1,tsp,,\n' +
  'Tom yum,Lemongrass,10,g,,\n';
const open = async () => {
  await screen.findByText('Rice noodles');
  await userEvent.click(screen.getByRole('button', { name: 'Import recipes from a file' }));
  const panel = await screen.findByRole('region', { name: 'Import recipes from a CSV file' });
  await userEvent.upload(
    within(panel).getByLabelText('Choose a CSV file'),
    new File([CSV], 'recipes.csv', { type: 'text/csv' }),
  );
  return panel;
};

describe('recipe import from a CSV file', () => {
  it('shows a preview with every problem by row; a dish with a problem is left out; one call imports the rest', async () => {
    const db = fakeDb(tables(), {
      rpc: { import_recipes: { data: { dishes: 1, lines: 3, replaced: 1 } } },
    });
    mount(ctx(db.client));
    const panel = await open();
    expect(
      await within(panel).findByText(
        '1 dishes (3 ingredient lines) can be imported · 2 rows have a problem',
      ),
    ).toBeTruthy();
    const problems = within(panel).getByRole('list', { name: 'Problems in the file' });
    expect(
      within(problems).getByText(/row 6: this unit cannot be turned into the item's unit/),
    ).toBeTruthy();
    expect(within(problems).getByText('row 7: no dish of the menu has this name')).toBeTruthy();
    expect(
      within(panel).getByText(/Left out because a row has a problem .*: Omelette/),
    ).toBeTruthy();
    expect(within(panel).getByText(/1 dishes of the file already have a recipe/)).toBeTruthy();
    const table = within(panel).getByRole('table');
    expect(within(table).getByText('replaces the recipe')).toBeTruthy();
    // 600 g for 4 = 150 g; 4 eggs for 4 = 1; 2 tbsp = 30 ml for 4 = 7.5 → 8 ml, 90 % usable
    expect(within(table).getByText('150 g')).toBeTruthy();
    expect(within(table).getByText('90%')).toBeTruthy();
    expect(db.rpcs).toHaveLength(0);

    await userEvent.click(
      within(panel).getByRole('button', { name: 'Import the recipes of 1 dishes' }),
    );
    await waitFor(() => expect(db.rpcs).toHaveLength(1));
    expect(db.rpcs[0]).toEqual({
      fn: 'import_recipes',
      args: {
        p: {
          store_id: 's1',
          dishes: [
            {
              menu_item_id: 'padthai',
              lines: [
                { item_id: 'noodle', quantity: 150 },
                { item_id: 'egg', quantity: 1 },
                { item_id: 'sauce', quantity: 8, yield_bps: 9000 },
              ],
            },
          ],
        },
      },
    });
    expect(
      await screen.findByText('Imported the recipes of 1 dishes (3 lines; 1 recipes replaced).'),
    ).toBeTruthy();
  });

  it('before the database update: says the import is not available yet, nothing breaks', async () => {
    const db = fakeDb(tables(), {
      rpc: {
        import_recipes: { error: { code: 'PGRST202', message: 'Could not find the function' } },
      },
    });
    mount(ctx(db.client));
    const panel = await open();
    await userEvent.click(
      await within(panel).findByRole('button', { name: 'Import the recipes of 1 dishes' }),
    );
    expect(
      await within(panel).findByText(/Recipe import is not switched on in this system yet/),
    ).toBeTruthy();
    // the stock page itself still works
    expect(screen.getAllByText('Rice noodles').length).toBeGreaterThan(0);
  });

  it('a file without the needed columns says which ones', async () => {
    const db = fakeDb(tables());
    mount(ctx(db.client));
    await screen.findByText('Rice noodles');
    await userEvent.click(screen.getByRole('button', { name: 'Import recipes from a file' }));
    const panel = await screen.findByRole('region', { name: 'Import recipes from a CSV file' });
    await userEvent.upload(
      within(panel).getByLabelText('Choose a CSV file'),
      new File(['Dish,Ingredient,Unit\nOmelette,Egg,pcs\n'], 'r.csv', { type: 'text/csv' }),
    );
    expect(await within(panel).findByText('The file has no column for: quantity')).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: /Import the recipes/ })).toBeNull();
  });
});
