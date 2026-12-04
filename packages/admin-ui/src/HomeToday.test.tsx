import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageContext } from '@bestie/auth';
import { I18nProvider } from '@bestie/i18n';
import { HelpPage, LESSONS } from './HelpPage';
import { HomeToday } from './HomeToday';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** Each table answers with rows and / or a count; the sales report and the PIN list come from rpc. */
function client(
  answers: Record<string, { data?: unknown; count?: number }>,
  rpc: Record<string, unknown>,
) {
  return {
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'neq', 'is', 'lte', 'limit', 'order'])
        chain[m] = () => chain;
      chain.then = (res: (v: unknown) => unknown) =>
        Promise.resolve({
          data: answers[table]?.data ?? [],
          count: answers[table]?.count ?? 0,
          error: null,
        }).then(res);
      return chain;
    },
    rpc: vi.fn(async (fn: string) => ({ data: rpc[fn] ?? null, error: null })),
  };
}
const ctx = (c: unknown, over: Partial<PageContext> = {}): PageContext => ({
  path: '/',
  navigate: vi.fn(),
  client: c as never,
  orgId: 'o1',
  storeId: null,
  homeStoreId: 's1',
  permissions: [],
  isOwner: true,
  isPlatformAdmin: false,
  isModuleOn: () => true,
  ...over,
});
const wrap = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);
const report = { totals: { bills: 17, payable: 1038700, average: 61100 } };

describe('<HomeToday>', () => {
  it("shows today's sales, the things to look at, and the first-day steps still to do", async () => {
    const c = client(
      {
        payment_attempts: { count: 2 },
        guest_feedback: { count: 1 },
        stock_items: {
          data: [
            { quantity: 100, low_at: 500 },
            { quantity: 900, low_at: 500 },
          ],
        },
        menu_items: { count: 12 },
        devices: { count: 0 },
      },
      { sales_report: report, staff_with_pin: [] },
    );
    const cx = ctx(c);
    wrap(<HomeToday ctx={cx} />);
    expect(await screen.findByText('฿10,387')).toBeTruthy();
    expect(screen.getByText('17 bills')).toBeTruthy();
    expect(screen.getByText('2 payments waiting for a check')).toBeTruthy();
    expect(screen.getByText('1 ingredients running low')).toBeTruthy();
    const steps = screen.getByRole('region', { name: 'Get started in three steps' });
    expect(within(steps).getByText('2 left')).toBeTruthy(); // the menu is done; staff PINs and devices are not
    await userEvent.click(
      within(steps).getByRole('link', { name: 'Set up the shop devices and printers' }),
    );
    expect(cx.navigate).toHaveBeenCalledWith('/devices');
    await userEvent.click(within(steps).getByRole('button', { name: 'Hide this list' }));
    expect(screen.queryByRole('region', { name: 'Get started in three steps' })).toBeNull();
  });

  it('lists missed food-safety checks, failed items, maintenance due and open breakdowns (migration 112)', async () => {
    const c = client(
      { menu_items: { count: 1 }, devices: { count: 1 } },
      {
        sales_report: report,
        staff_with_pin: [{}],
        ops_safety_home: { fs: { overdue: 2, failed_today: 1 }, eq: { overdue: 3, open: 1 } },
      },
    );
    const cx = ctx(c);
    wrap(<HomeToday ctx={cx} />);
    expect(await screen.findByText('2 food-safety checks past due')).toBeTruthy();
    expect(screen.getByText('1 failed checklist items today')).toBeTruthy();
    expect(screen.getByText('3 maintenance tasks due')).toBeTruthy();
    await userEvent.click(screen.getByRole('link', { name: '1 breakdowns not fixed yet' }));
    expect(cx.navigate).toHaveBeenCalledWith('/equipment');
    expect(c.rpc).toHaveBeenCalledWith('ops_safety_home', { p_store: 's1' });
  });

  it('does not ask about checklists or maintenance when both modules are off', async () => {
    const c = client({}, { sales_report: report, staff_with_pin: [] });
    wrap(
      <HomeToday
        ctx={ctx(c, { isModuleOn: (m) => m !== 'food.safety' && m !== 'equipment.maint' })}
      />,
    );
    await screen.findByText('17 bills');
    expect(c.rpc).not.toHaveBeenCalledWith('ops_safety_home', expect.anything());
  });

  it('a till role without reports gets no figures (it only asks for its own incentive card)', async () => {
    const c = client({}, {});
    const { container } = wrap(
      <HomeToday ctx={ctx(c, { isOwner: false, permissions: ['order.create'] })} />,
    );
    expect(container.textContent).toBe('');
    // migration 107: every member may see the shop's incentive card (nothing here: the shop has no pool)
    await waitFor(() => expect(c.rpc).toHaveBeenCalled());
    expect(c.rpc.mock.calls.map((x: unknown[]) => x[0])).toEqual(['my_incentive']);
    expect(container.textContent).toBe('');
  });
});

describe('<HelpPage>', () => {
  it('lists every lesson in its level with numbered steps and a way to the page', async () => {
    const navigate = vi.fn();
    wrap(<HelpPage ctx={ctx(client({}, {}), { navigate })} />);
    expect(document.querySelectorAll('details')).toHaveLength(LESSONS.length);
    await userEvent.click(screen.getByText('Take cash'));
    const lesson = screen.getByText('Take cash').closest('details')!;
    expect(lesson.querySelectorAll('ol li').length).toBeGreaterThanOrEqual(3);
    await userEvent.click(
      within(lesson as HTMLElement).getByRole('button', { name: 'Open this page' }),
    );
    expect(navigate).toHaveBeenCalledWith('/orders');
  });
});
