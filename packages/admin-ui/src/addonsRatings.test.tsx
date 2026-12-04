import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { MenuLensesPage } from './MenuLensesPage';
import { MenuProfitPage } from './MenuProfitPage';
import { FridgeKpiView } from './FridgeKpiView';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
const ctx = (client: unknown, over: Partial<PageContext> = {}): PageContext => ({
  path: '/menu-lenses',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['report.view'],
  isOwner: false,
  isPlatformAdmin: false,
  ...over,
});
const wrap = (node: React.ReactNode) =>
  render(<I18nProvider initialLang="en">{node}</I18nProvider>);

const addons = {
  bills: 2,
  lines: 4,
  options: [
    {
      option_id: 'oat',
      name: { th: 'นมโอ๊ต', en: 'Oat milk' },
      group_name: { th: 'นม', en: 'Milk' },
      price_delta: 1500,
      times: 2,
      lines: 1,
      offer_lines: 3,
      offer_qty: 4,
      revenue: 3000,
      cost_known: true,
      cost: 3600,
      free_with_cost: false,
    },
    {
      option_id: 'cream',
      name: { th: 'วิป', en: 'Whipped cream' },
      group_name: { th: 'เพิ่ม', en: 'Extras' },
      price_delta: 0,
      times: 1,
      lines: 1,
      offer_lines: 3,
      offer_qty: 4,
      revenue: 0,
      cost_known: true,
      cost: 600,
      free_with_cost: true,
    },
  ],
  dishes: [
    {
      item_id: 'latte',
      name: { th: 'ลาเต้', en: 'Latte' },
      lines: 3,
      qty: 4,
      top: [{ option_id: 'oat', name: { th: 'นมโอ๊ต', en: 'Oat milk' }, times: 2, lines: 1 }],
    },
  ],
};
const ratings = {
  rule: { low_avg_x100: 350, min_count: 5, guest_on: true },
  totals: { count: 12, avg: 3.4, prev_count: 4, prev_avg: 4.5, guest: 11 },
  items: [
    {
      item_id: 'mocha',
      name: { th: 'มอคค่า', en: 'Mocha' },
      count: 10,
      avg: 3.2,
      low: 3,
      prev_count: 4,
      prev_avg: 4.5,
      flagged: true,
      comments: [{ rating: 2, comment: 'too bitter', at: '2026-12-03T10:00:00Z', source: 'guest' }],
    },
  ],
};

describe('menu lenses: add-ons and ratings', () => {
  it('shows each add-on with its attach rate, cost per use and margin, and flags a free one that costs', async () => {
    const db = fakeDb({}, { rpc: { menu_lenses: { data: null }, addon_report: { data: addons } } });
    wrap(<MenuLensesPage ctx={ctx(db.client)} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Add-ons' }));
    expect(await screen.findByText('Oat milk')).toBeTruthy();
    expect(screen.getAllByText('33.33 %')).toHaveLength(2);
    expect(screen.getByText('Free but costs money')).toBeTruthy();
    expect(screen.getByText('Oat milk 33.33 %')).toBeTruthy(); // top options of the latte
    expect(db.rpcs.some((r) => r.fn === 'addon_report')).toBe(true);
    const createObjectURL = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(createObjectURL).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it('shows the hidden-cost part of an option once the database gives it (migration 114), and nothing before', async () => {
    const withHidden = {
      ...addons,
      options: addons.options.map((o) =>
        o.option_id === 'oat' ? { ...o, cost: 3960, hidden_cost: 360 } : { ...o, hidden_cost: 0 },
      ),
    };
    const db = fakeDb(
      {},
      { rpc: { menu_lenses: { data: null }, addon_report: { data: withHidden } } },
    );
    wrap(<MenuLensesPage ctx={ctx(db.client)} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Add-ons' }));
    expect(await screen.findByText(/incl\. hidden cost/)).toBeTruthy();
    expect(screen.getAllByText(/incl\. hidden cost/)).toHaveLength(1); // the cream has no hidden part
    cleanup();
    const old = fakeDb(
      {},
      { rpc: { menu_lenses: { data: null }, addon_report: { data: addons } } },
    );
    wrap(<MenuLensesPage ctx={ctx(old.client)} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Add-ons' }));
    expect(await screen.findByText('Oat milk')).toBeTruthy();
    expect(screen.queryByText(/incl\. hidden cost/)).toBeNull();
  });

  it('lists dish ratings with the low-rated flag; the owner can change the rule', async () => {
    const db = fakeDb(
      {},
      {
        rpc: {
          menu_lenses: { data: null },
          dish_ratings_report: { data: ratings },
          save_dish_rating_settings: { data: null },
        },
      },
    );
    wrap(<MenuLensesPage ctx={ctx(db.client, { isOwner: true })} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Ratings' }));
    expect(await screen.findByText('Mocha')).toBeTruthy();
    expect(screen.getByText('Low rated')).toBeTruthy();
    expect(screen.getByText('-1.30')).toBeTruthy(); // 3.20 against 4.50
    expect(screen.getByText('★★ too bitter')).toBeTruthy();
    const low = screen.getByLabelText('Average below (1.00–5.00)');
    await userEvent.clear(low);
    await userEvent.type(low, '9');
    await userEvent.click(screen.getByRole('button', { name: 'Save the rule' }));
    expect(await screen.findByText('Type 1.00–5.00 and a count of 1–100')).toBeTruthy();
    await userEvent.clear(low);
    await userEvent.type(low, '3.8');
    await userEvent.click(screen.getByRole('button', { name: 'Save the rule' }));
    expect(await screen.findByText('Rule saved')).toBeTruthy();
    expect(db.rpcs.find((r) => r.fn === 'save_dish_rating_settings')?.args).toEqual({
      p: { store_id: 's1', low_avg_x100: 380, min_count: 5, guest_on: true },
    });
  });

  it('the owner switches the rating QR on paper receipts on (migration 115), and it is hidden before the migration', async () => {
    const db = fakeDb(
      { dish_rating_settings: [{ receipt_qr: false }] },
      {
        rpc: {
          menu_lenses: { data: null },
          dish_ratings_report: { data: ratings },
          save_dish_rating_settings: { data: null },
          set_rating_receipt_qr: { data: null },
        },
      },
    );
    wrap(<MenuLensesPage ctx={ctx(db.client, { isOwner: true })} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Ratings' }));
    const box = await screen.findByRole('checkbox', {
      name: 'Print a QR to rate the food on paper receipts',
    });
    expect((box as HTMLInputElement).checked).toBe(false);
    // saving without touching it does not call the switch
    await userEvent.click(screen.getByRole('button', { name: 'Save the rule' }));
    expect(await screen.findByText('Rule saved')).toBeTruthy();
    expect(db.rpcs.some((r) => r.fn === 'set_rating_receipt_qr')).toBe(false);
    await userEvent.click(
      await screen.findByRole('checkbox', {
        name: 'Print a QR to rate the food on paper receipts',
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save the rule' }));
    await vi.waitFor(() =>
      expect(db.rpcs.find((r) => r.fn === 'set_rating_receipt_qr')?.args).toEqual({
        p: { store_id: 's1', on: true },
      }),
    );
    cleanup();

    // before migration 115 the column does not exist: the select answers an error and the box stays hidden
    const old = fakeDb(
      {},
      { rpc: { menu_lenses: { data: null }, dish_ratings_report: { data: ratings } } },
    );
    const base = old.client as unknown as Record<string, unknown> & {
      from: (t: string) => unknown;
    };
    const client = {
      ...base,
      from: (table: string) => {
        if (table !== 'dish_rating_settings') return base.from(table);
        const c: Record<string, unknown> = {};
        for (const m of ['select', 'eq']) c[m] = () => c;
        c.maybeSingle = async () => ({ data: null, error: { code: '42703' } });
        return c;
      },
    };
    wrap(<MenuLensesPage ctx={ctx(client, { isOwner: true })} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Ratings' }));
    expect(await screen.findByRole('button', { name: 'Save the rule' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /rate the food on paper/ })).toBeNull();
  });

  it('a report reader without menu.edit sees no rule form', async () => {
    const db = fakeDb(
      {},
      { rpc: { menu_lenses: { data: null }, dish_ratings_report: { data: ratings } } },
    );
    wrap(<MenuLensesPage ctx={ctx(db.client)} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Ratings' }));
    expect(await screen.findByText('Mocha')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save the rule' })).toBeNull();
  });

  it('menu profitability shows the guest rating of each dish', async () => {
    const db = fakeDb(
      {},
      {
        rpc: {
          menu_profit_report: {
            data: [
              {
                item_id: 'mocha',
                name: { th: 'มอคค่า', en: 'Mocha' },
                qty: 10,
                revenue: 70_000,
                cost_unit: 2000,
              },
            ],
          },
          dish_ratings_report: { data: ratings },
        },
      },
    );
    wrap(<MenuProfitPage ctx={ctx(db.client, { path: '/menu-profit' })} />);
    expect(await screen.findByText('Guest rating')).toBeTruthy();
    expect(await screen.findByText('3.20 (10)')).toBeTruthy();
  });
});

describe('<FridgeKpiView>', () => {
  const kpis = [
    {
      id: 'f1',
      name: 'Walk-in',
      minT: 0,
      maxT: 50,
      perDay: 2,
      active: true,
      maxGapMin: null,
      days: [
        {
          day: '2026-11-10',
          lenS: 86_400,
          inS: 19_200,
          outS: 4_800,
          noDataS: 62_400,
          excursions: 2,
          excS: 8_400,
          excLongS: 5_400,
          recoveries: 2,
          recoveryS: 9_000,
          recoveryMaxS: 5_400,
          readings: 5,
          sumT: 195,
          avgT: 39,
          minT: -5,
          maxT: 80,
          expected: 2,
          missed: 0,
          alerts: 1,
          acked: 1,
          ackS: 900,
          ackMaxS: 900,
        },
      ],
    },
  ];
  it('shows a day with its share in range, a bar and the durations; a manager sets the gap', async () => {
    const db = fakeDb({}, { rpc: { set_fridge_gap: { data: 60 } } });
    const saved = vi.fn();
    wrap(<FridgeKpiView ctx={ctx(db.client)} kpis={kpis} canManage onSaved={saved} />);
    expect(screen.getByText('22.22 %')).toBeTruthy();
    expect(
      screen.getByRole('img', { name: 'In range 22.22 %, out of range 5.56 %, no data 72.22 %' }),
    ).toBeTruthy();
    expect(screen.getByText('1 h 30 min')).toBeTruthy(); // the longest excursion
    expect(screen.getByText('1 h 15 min')).toBeTruthy(); // average recovery
    expect(screen.getByText('3.9 / -0.5 / 8.0')).toBeTruthy();
    expect(screen.getByText('1 / 15 min')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'By week' }));
    expect(screen.getByText('2026-11-09')).toBeTruthy(); // the week's Monday
    const gap = screen.getByLabelText('Count as "no data" after (minutes)');
    await userEvent.type(gap, '2');
    await userEvent.click(screen.getByRole('button', { name: 'Save the gap' }));
    expect(await screen.findByText('Type 5–1440 minutes or leave it empty')).toBeTruthy();
    await userEvent.clear(gap);
    await userEvent.type(gap, '60');
    await userEvent.click(screen.getByRole('button', { name: 'Save the gap' }));
    expect(saved).toHaveBeenCalled();
    expect(db.rpcs.find((r) => r.fn === 'set_fridge_gap')?.args).toEqual({
      p_fridge: 'f1',
      p_minutes: 60,
    });
  });
  it('a cook sees the figures without the gap form', () => {
    const db = fakeDb({});
    wrap(<FridgeKpiView ctx={ctx(db.client)} kpis={kpis} canManage={false} onSaved={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Save the gap' })).toBeNull();
  });
});
