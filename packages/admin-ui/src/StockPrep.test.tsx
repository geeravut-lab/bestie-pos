import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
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
    item({
      id: 'leaf',
      name: { th: 'ใบชา', en: 'Tea leaves' },
      cost_per_1000: 50000,
      quantity: 1000,
    }),
    item({
      id: 'bones',
      name: { th: 'โครงไก่', en: 'Chicken bones' },
      cost_per_1000: 3000,
      quantity: 5000,
    }),
    item({
      id: 'soup',
      name: { th: 'น้ำซุป', en: 'Soup stock' },
      unit: 'ml',
      kind: 'prep',
      prep_mode: 'batch',
      batch_qty: 5000,
    }),
  ],
  prep_lines: [{ prep_item_id: 'soup', item_id: 'bones', quantity: 2000 }],
  recipe_lines: [{ menu_item_id: 'tea', item_id: 'leaf', quantity: 10 }],
  menu_items: [
    { id: 'tea', name: { th: 'ชาไทย', en: 'Thai tea' }, prices: { base: 5000 } },
    { id: 'lunch', name: { th: 'ชุดกลางวัน', en: 'Lunch set' }, prices: { base: 15000 } },
  ],
  menu_set_parts: [{ set_item_id: 'lunch', part_item_id: 'tea', quantity: 2 }],
  store_cost_settings: [{ store_id: 's1', hidden_bps: 1000, energy_per_portion: 300 }],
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

describe('prep items, batches, sets and hidden cost (round 1b)', () => {
  it('a new prep item made to order needs what one batch makes', async () => {
    const db = fakeDb(tables());
    mount(ctx(db.client));
    await userEvent.click(await screen.findByRole('button', { name: 'Add a stock item' }));
    await userEvent.type(screen.getByLabelText('Name (Thai)'), 'พริกน้ำปลา');
    await userEvent.selectOptions(screen.getByLabelText('Unit'), 'ml');
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'simple');
    await userEvent.type(screen.getByLabelText(/One batch makes/), '1');
    await userEvent.click(screen.getByRole('button', { name: 'Save item' }));
    await waitFor(() => expect(db.writes.some((w) => w.table === 'stock_items')).toBe(true));
    expect(db.writes.find((w) => w.table === 'stock_items')?.values).toMatchObject({
      kind: 'prep',
      prep_mode: 'simple',
      batch_qty: 1000,
    });
  });

  it('a prep item kept in batches shows its recipe and cost, and saves a batch', async () => {
    const db = fakeDb(tables());
    mount(ctx(db.client));
    const card = (await screen.findByText('Soup stock')).closest('li')!;
    await userEvent.click(within(card).getByRole('button', { name: /Details/ }));
    const panel = await screen.findByRole('region', { name: 'Details: Soup stock' });
    expect(within(panel).getByText('Prep recipe: one batch makes 5 l')).toBeTruthy();
    expect(within(panel).getByText('Chicken bones', { selector: 'strong' })).toBeTruthy();
    expect(within(panel).getByText(/Cost per batch ฿60 · per litre ฿12/)).toBeTruthy();
    await userEvent.clear(within(panel).getByLabelText('Batches'));
    await userEvent.type(within(panel).getByLabelText('Batches'), '2');
    await userEvent.type(
      within(panel).getByLabelText('Actually made (optional, when not as planned)'),
      '9',
    );
    await userEvent.click(within(panel).getByRole('button', { name: 'Save the batch' }));
    await waitFor(() => expect(db.rpcs).toHaveLength(1));
    expect(db.rpcs[0]).toMatchObject({
      fn: 'produce_prep',
      args: { p: { item_id: 'soup', batches: 2, made: 9000 } },
    });
  });

  it('a set costs its parts, with the shop hidden % on top and energy shown apart', async () => {
    const db = fakeDb(tables());
    mount(ctx(db.client));
    await screen.findByText('Tea leaves');
    await userEvent.click(screen.getByRole('tab', { name: 'Recipes and cost' }));
    await userEvent.selectOptions(screen.getByLabelText('Pick a menu item'), 'lunch');
    expect(await screen.findByText('Thai tea × 2')).toBeTruthy();
    // 2 × 10 g × 500.00 / kg = 10.00; +10 % hidden = 11.00
    const list = screen.getByText('Cost per portion').closest('dl')!;
    expect(within(list).getByText('Hidden cost 10 %')).toBeTruthy();
    expect(within(list).getByText('฿11')).toBeTruthy();
    expect(screen.getByText(/Energy \(apart from food cost\): ฿3/)).toBeTruthy();
  });

  it('an option can stand for a dish', async () => {
    const db = fakeDb({
      ...tables(),
      modifier_groups: [{ id: 'g1', name: { th: 'เลือกแกง', en: 'Choose a curry' } }],
      modifier_options: [{ id: 'o1', group_id: 'g1', name: { th: 'ชาไทย', en: 'Tea choice' } }],
      modifier_option_stock: [],
      modifier_option_dishes: [],
    });
    mount(ctx(db.client));
    await screen.findByText('Tea leaves');
    await userEvent.click(screen.getByRole('tab', { name: 'Options using stock' }));
    await userEvent.selectOptions(await screen.findByLabelText('This option is the dish'), 'tea');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(db.writes.some((w) => w.table === 'modifier_option_dishes' && w.op === 'insert')).toBe(
        true,
      ),
    );
    expect(
      db.writes.find((w) => w.table === 'modifier_option_dishes' && w.op === 'insert')?.values,
    ).toMatchObject({ option_id: 'o1', menu_item_id: 'tea' });
  });

  it('AI drafts a recipe from text; only the ticked, matched lines are added', async () => {
    const db = fakeDb(tables());
    const client = {
      ...(db.client as object),
      auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
    };
    const f = vi.fn(async () =>
      Response.json({
        available: true,
        portions: 2,
        lines: [
          { name: 'ใบชา', qty: 40, unit: 'g' },
          { name: 'นมข้นหวาน', qty: 4, unit: 'tbsp' },
        ],
      }),
    );
    vi.stubGlobal('fetch', f);
    mount(ctx(client));
    await screen.findByText('Tea leaves');
    await userEvent.click(screen.getByRole('tab', { name: 'Recipes and cost' }));
    await userEvent.selectOptions(screen.getByLabelText('Pick a menu item'), 'lunch');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Draft the recipe with AI from text' }),
    );
    await userEvent.type(
      screen.getByLabelText('Recipe (text)'),
      'ชาเย็น 2 แก้ว ใบชา 40 กรัม นมข้น 4 ช้อนโต๊ะ',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Ask AI for a draft' }));
    // tea leaves matched, 40 g ÷ 2 portions = 20 g; the condensed milk has no shop item and stays unticked
    expect(
      ((await screen.findByLabelText('Amount per portion of ใบชา')) as HTMLInputElement).value,
    ).toBe('20');
    expect((screen.getByLabelText('Shop item for นมข้นหวาน') as HTMLSelectElement).value).toBe('');
    await userEvent.click(
      screen.getByRole('button', { name: 'Add the ticked lines to the recipe' }),
    );
    await waitFor(() => expect(db.writes.some((w) => w.table === 'recipe_lines')).toBe(true));
    expect(db.writes.find((w) => w.table === 'recipe_lines')?.values).toEqual([
      { org_id: 'o1', store_id: 's1', menu_item_id: 'lunch', item_id: 'leaf', quantity: 20 },
    ]);
  });

  it('imports stock items from a CSV in one call, after showing what it found', async () => {
    const db = fakeDb(tables());
    mount(ctx(db.client));
    await screen.findByText('Tea leaves');
    await userEvent.click(screen.getByRole('button', { name: 'Import stock items from a file' }));
    const file = new File(
      ['name,unit,price,stock\nPop chicken,g,0.12,1000\nBad,ounce,1,1\n'],
      'items.csv',
      {
        type: 'text/csv',
      },
    );
    await userEvent.upload(screen.getByLabelText('Choose a CSV file'), file);
    expect(await screen.findByText('1 items can be imported · 1 rows have a problem')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Import 1 items' }));
    await waitFor(() => expect(db.rpcs).toHaveLength(1));
    expect(db.rpcs[0]).toMatchObject({
      fn: 'import_stock_items',
      args: {
        p: {
          store_id: 's1',
          rows: [{ th: 'Pop chicken', unit: 'g', cost_per_1000: 12000, quantity: 1000 }],
        },
      },
    });
  });
});
