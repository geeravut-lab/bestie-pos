import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { StockPage } from './StockPage';
import { fakeDb } from './fakeDb';

afterEach(cleanup);
const item = (o: Record<string, unknown>) => ({
  unit: 'g',
  quantity: 0,
  cost_per_1000: 0,
  low_at: 0,
  active: true,
  kind: 'raw',
  ...o,
});
const base = () => ({
  stock_items: [
    item({
      id: 'beef',
      name: { th: 'เนื้อ', en: 'Beef' },
      quantity: 5000,
      cost_per_1000: 30000,
      count_tolerance_bps: 500,
    }),
    item({ id: 'sauce', name: { th: 'น้ำปลา', en: 'Fish sauce' }, quantity: 700, tare_g: 180 }),
  ],
  stock_places: [
    {
      id: 'pl1',
      name: { th: 'ครัวพนักงาน', en: 'Staff kitchen' },
      purpose: 'staff_food',
      active: true,
    },
  ],
  stock_place_items: [{ place_id: 'pl1', item_id: 'beef', quantity: 1200, par_level: 2000 }],
  stock_lots: [],
  stock_requisitions: [],
  stock_count_plans: [
    {
      id: 'cp1',
      name: 'Fridge daily',
      frequency: 'daily',
      item_ids: [],
      blind: false,
      active: true,
    },
  ],
  stock_counts: [],
  stock_packs: [{ id: 'pk1', item_id: 'beef', name: 'Bag 1 kg', qty: 1000, active: true }],
  stock_shelf_classes: [],
  recipe_lines: [],
  menu_items: [],
  stock_moves: [],
  stores: [{ vat_registered: false, price_mode: 'inclusive' }],
});
const ctx = (
  client: unknown,
  permissions: PageContext['permissions'] = ['stock.manage'],
): PageContext => ({
  path: '/stock',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions,
  isOwner: false,
  isPlatformAdmin: false,
});
const mount = (c: PageContext) =>
  render(
    <I18nProvider initialLang="en">
      <StockPage ctx={c} />
    </I18nProvider>,
  );

describe('places, counts, expiry and reports (round 2)', () => {
  it('issues goods from the main store to a place in one requisition', async () => {
    const db = fakeDb(base());
    mount(ctx(db.client));
    await screen.findByText('Beef');
    await userEvent.click(screen.getByRole('tab', { name: 'Places' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const panel = await screen.findByRole('region', { name: 'Place: Staff kitchen' });
    expect(within(panel).getByText('Below par')).toBeTruthy();
    await userEvent.click(within(panel).getByRole('button', { name: 'Issue from the main store' }));
    await userEvent.type(within(panel).getByLabelText('Quantity (kg)'), '1.5');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save the requisition' }));
    await waitFor(() => expect(db.rpcs).toHaveLength(1));
    expect(db.rpcs[0]).toMatchObject({
      fn: 'stock_requisition',
      args: {
        p: { place_id: 'pl1', direction: 'issue', lines: [{ item_id: 'beef', quantity: 1500 }] },
      },
    });
  });

  it('never issues more than the main store holds', async () => {
    const db = fakeDb(base());
    mount(ctx(db.client));
    await screen.findByText('Beef');
    await userEvent.click(screen.getByRole('tab', { name: 'Places' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const panel = await screen.findByRole('region', { name: 'Place: Staff kitchen' });
    await userEvent.click(within(panel).getByRole('button', { name: 'Issue from the main store' }));
    await userEvent.type(within(panel).getByLabelText('Quantity (kg)'), '6');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save the requisition' }));
    expect(await within(panel).findByText(/Please check the quantities/)).toBeTruthy();
    expect(db.rpcs).toHaveLength(0);
  });

  it('a count adds packs and a weighed container, and asks for a reason outside the tolerance', async () => {
    const db = fakeDb(base());
    mount(ctx(db.client));
    await screen.findByText('Beef');
    await userEvent.click(screen.getByRole('tab', { name: 'Counts' }));
    expect(await screen.findByText('Due')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Start counting' }));
    const sheet = await screen.findByRole('form', { name: 'Count sheet' });
    // beef: 4 bags + 0.5 kg = 4.5 kg against 5 kg = 10 % off (5 % allowed)
    await userEvent.type(within(sheet).getByLabelText('Beef: number of Bag 1 kg'), '4');
    await userEvent.type(within(sheet).getByLabelText('Beef: loose (kg)'), '0.5');
    // fish sauce: weighed at 620 g, the empty bottle 180 g = 440 g
    await userEvent.type(
      within(sheet).getByLabelText('Fish sauce: weight with container (g, empty 180 g)'),
      '620',
    );
    expect(within(sheet).getByText('Outside tolerance')).toBeTruthy();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save the count' }));
    expect(
      await within(sheet).findByText(/Beef is outside the acceptable difference/),
    ).toBeTruthy();
    expect(db.rpcs).toHaveLength(0);
    await userEvent.type(within(sheet).getByLabelText('Beef: reason'), 'bag torn, recounted');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save the count' }));
    await waitFor(() => expect(db.rpcs).toHaveLength(1));
    expect(db.rpcs[0]).toMatchObject({
      fn: 'stock_count_submit',
      args: {
        p: {
          store_id: 's1',
          plan_id: 'cp1',
          lines: [
            {
              item_id: 'beef',
              counted: 4500,
              reason: 'bag torn, recounted',
              breakdown: { packs: 4, loose: 500 },
            },
            { item_id: 'sauce', counted: 440, breakdown: { gross: 620, tare: 180 } },
          ],
        },
      },
    });
  });

  it('lots about to expire offer the actions, and freeze stays within the class ceiling', async () => {
    const db = fakeDb(base(), {
      rpc: {
        stock_expiring: {
          data: [
            {
              lot_id: 'l1',
              item_id: 'beef',
              name: { th: 'เนื้อ', en: 'Beef' },
              unit: 'g',
              qty_left: 800,
              value: 24000,
              expires_on: '2026-12-05',
              days_left: 1,
              can_extend: true,
              max_expires_on: '2027-01-04',
            },
          ],
        },
      },
    });
    mount(ctx(db.client));
    await screen.findByText('Beef');
    await userEvent.click(screen.getByRole('tab', { name: 'Expiry' }));
    expect(await screen.findByText('1 days left')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Freeze (push the date)' }));
    const form = await screen.findByRole('form', { name: 'Freeze (push the date)' });
    expect(
      (within(form).getByLabelText('New expiry date (not after 2027-01-04)') as HTMLInputElement)
        .max,
    ).toBe('2027-01-04');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'stock_lot_action')).toBe(true));
    expect(db.rpcs.find((r) => r.fn === 'stock_lot_action')).toMatchObject({
      args: { p: { lot_id: 'l1', action: 'freeze', new_expires_on: '2027-01-04' } },
    });
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Add the usual classes (7 days, chilled 30 days, date on the pack, 6 months, 12 months; all editable)',
      }),
    );
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'seed_shelf_classes')).toBe(true));
  });

  it('the monthly report shows the whiteboard columns and totals', async () => {
    const db = fakeDb(base(), {
      rpc: {
        stock_month_report: {
          data: {
            month: '2026-11',
            items: [
              {
                item_id: 'beef',
                name: { th: 'เนื้อ', en: 'Beef' },
                unit: 'g',
                opening_qty: 1000,
                in_qty: 5000,
                usage_qty: 3000,
                issued_qty: 1500,
                closing_qty: 1500,
                closing_value: 45000,
              },
            ],
            totals: { opening_value: 30000, closing_value: 45000 },
          },
        },
        stock_variance_report: { data: [] },
        prep_plan: { data: [] },
      },
    });
    mount(ctx(db.client));
    await screen.findByText('Beef');
    await userEvent.click(screen.getByRole('tab', { name: 'Stock reports' }));
    expect(await screen.findByRole('columnheader', { name: 'Opening' })).toBeTruthy();
    const row = screen.getAllByRole('row').find((r) => within(r).queryByText('Beef'))!;
    expect(within(row).getByText('5 kg')).toBeTruthy();
    expect(within(row).getAllByText('1.5 kg')).toHaveLength(2);
  });
});

describe('the printed sheet of a count plan', () => {
  const withPlans = () => ({
    ...base(),
    stores: [{ name: 'Island Kitchen', vat_registered: false, price_mode: 'inclusive' }],
    stock_count_plans: [
      ...base().stock_count_plans,
      {
        id: 'cp2',
        name: 'Staff kitchen weekly',
        place_id: 'pl1',
        frequency: 'weekly',
        weekday: 1,
        item_ids: [],
        blind: true,
        active: true,
      },
    ],
  });
  // the sheet exists only while it prints: read the paper when the print dialog opens
  const capture = () => {
    const seen: { text: string; heads: number; rows: string[] }[] = [];
    vi.stubGlobal(
      'print',
      vi.fn(() => {
        const paper = document.getElementById('print-root')!;
        seen.push({
          text: paper.textContent ?? '',
          heads: paper.querySelectorAll('thead th').length,
          rows: [...paper.querySelectorAll('tbody tr')].map((r) => r.textContent ?? ''),
        });
      }),
    );
    return seen;
  };
  afterEach(() => vi.unstubAllGlobals());

  it('prints only the plan’s items in the counting order with packs, loose, weighed and the system quantity', async () => {
    const seen = capture();
    mount(ctx(fakeDb(withPlans()).client));
    await screen.findByText('Beef');
    await userEvent.click(screen.getByRole('tab', { name: 'Counts' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Print the count sheet of Fridge daily' }),
    );
    await waitFor(() => expect(seen).toHaveLength(1));
    const s = seen[0]!;
    expect(s.text).toContain('Fridge daily');
    expect(s.text).toContain('Island Kitchen');
    expect(s.text).toContain('Main store');
    expect(s.text).toContain('Counted by');
    expect(s.heads).toBe(7); // item, system, packs, loose, weighed, counted, difference
    expect(s.rows).toHaveLength(2);
    expect(s.rows[0]).toContain('Beef'); // the counting screen's order, not the alphabet
    expect(s.rows[0]).toContain('5 kg');
    expect(s.rows[0]).toContain('Bag 1 kg');
    expect(s.rows[1]).toContain('Fish sauce');
    expect(s.rows[1]).toContain('empty 180 g');
    // printed once, then the sheet is gone again
    await waitFor(() => expect(document.getElementById('print-root')).toBeNull());
  });

  it('a blind plan of a place: only what the place holds, no system quantity, no difference', async () => {
    const seen = capture();
    mount(ctx(fakeDb(withPlans()).client, ['stock.view']));
    await screen.findByText('Beef');
    await userEvent.click(screen.getByRole('tab', { name: 'Counts' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Print the count sheet of Staff kitchen weekly' }),
    );
    // a viewer can print the paper but cannot start a count
    expect(screen.queryByRole('button', { name: 'Start counting' })).toBeNull();
    await waitFor(() => expect(seen).toHaveLength(1));
    const s = seen[0]!;
    expect(s.text).toContain('Staff kitchen');
    expect(s.heads).toBe(5);
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toContain('Beef');
    expect(s.rows[0]).not.toContain('1.2 kg');
  });
});
