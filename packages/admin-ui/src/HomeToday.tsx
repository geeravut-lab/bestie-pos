import { useState } from 'react';
import { addDays, bangkokDate, formatTHB, parseDishRatings, parseSalesReport } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { Spinner } from '@bestie/ui';
import { IncentiveCard } from './IncentivePage';
import { useRemote } from './useRemote';

/**
 * The top of an owner's / manager's home (owner order 3 Dec 2026, rounds 2 and 4): today's figures of the shop on screen,
 * the few things that need a look today, and — until it is done — the first-day checklist. Every number comes from the
 * database with the person's own rights; anything they may not read is simply left out.
 */
export type HomeTodayData = {
  sales: { payable: number; bills: number; average: number } | null;
  review: number;
  lowStock: number;
  badFeedback: number;
  /** dishes below the shop's rating rule over the last 30 days */
  lowRated: number;
  /** food-safety checks past due today / failed items today; maintenance plans due / breakdowns open (0 when the module is off) */
  safety: { fsOverdue: number; fsFailed: number; eqDue: number; eqOpen: number };
  setup: { menu: boolean; staff: boolean; device: boolean } | null;
};

const SETUP_HIDE = 'bestie-setup-hidden:';

type Count = { count: number | null; error: unknown };

/** What the home page reads. Each query fails on its own (no right, module off): that part is left out. */
export async function loadHomeToday(ctx: PageContext): Promise<HomeTodayData> {
  const store = ctx.homeStoreId;
  const today = bangkokDate(Date.now());
  const can = (p: PageContext['permissions'][number]) => ctx.isOwner || ctx.permissions.includes(p);
  const on = (m: Parameters<NonNullable<PageContext['isModuleOn']>>[0]) =>
    ctx.isModuleOn ? ctx.isModuleOn(m) : false;
  const none = Promise.resolve(null);
  const [rep, review, stock, feedback, menu, pins, devices, ratings, safety] = await Promise.all([
    can('report.view') && store
      ? ctx.client.rpc('sales_report', {
          p: { org_id: ctx.orgId, store_id: store, from: today, to: today },
        })
      : none,
    can('report.view') && store
      ? ctx.client
          .from('payment_attempts')
          .select('id', { count: 'exact', head: true })
          .eq('store_id', store)
          .eq('status', 'needs_review')
      : none,
    on('stock') && store && (can('stock.view') || can('stock.manage'))
      ? ctx.client
          .from('stock_items')
          .select('quantity, low_at')
          .eq('store_id', store)
          .is('deleted_at', null)
          .eq('active', true)
          .limit(1000)
      : none,
    can('report.view') && store
      ? ctx.client
          .from('guest_feedback')
          .select('id', { count: 'exact', head: true })
          .eq('store_id', store)
          .eq('handled', false)
          .lte('rating', 2)
      : none,
    ctx.isOwner && store
      ? ctx.client
          .from('menu_items')
          .select('id', { count: 'exact', head: true })
          .eq('store_id', store)
          .is('deleted_at', null)
      : none,
    ctx.isOwner ? ctx.client.rpc('staff_with_pin', { p_org: ctx.orgId }) : none,
    ctx.isOwner && store
      ? ctx.client
          .from('devices')
          .select('id', { count: 'exact', head: true })
          .eq('store_id', store)
          .eq('active', true)
      : none,
    can('report.view') && store
      ? ctx.client.rpc('dish_ratings_report', {
          p: { store_id: store, from: addDays(today, -29), to: today },
        })
      : none,
    store && (on('food.safety') || on('equipment.maint'))
      ? ctx.client.rpc('ops_safety_home', { p_store: store })
      : none,
  ]);
  const ok = <T,>(r: { data?: T; error: unknown } | null): T | null =>
    r && !r.error ? (r.data ?? null) : null;
  const count = (r: Count | null): number => (r && !r.error ? (r.count ?? 0) : 0);
  const report = ok(rep as { data?: unknown; error: unknown } | null);
  const totals = report ? parseSalesReport(report).totals : null;
  const stockRows = ok(
    stock as { data?: { quantity: number; low_at: number }[]; error: unknown } | null,
  );
  const pinRows = ok(pins as { data?: unknown[]; error: unknown } | null);
  const sf = ok(
    safety as {
      data?: {
        fs?: { overdue?: number; failed_today?: number } | null;
        eq?: { overdue?: number; open?: number } | null;
      };
      error: unknown;
    } | null,
  );
  return {
    sales: totals
      ? { payable: totals.payable, bills: totals.bills, average: totals.average }
      : null,
    review: count(review as Count | null),
    lowStock: (stockRows ?? []).filter(
      (s) => Number(s.low_at) > 0 && Number(s.quantity) <= Number(s.low_at),
    ).length,
    badFeedback: count(feedback as Count | null),
    lowRated: (
      parseDishRatings(ok(ratings as { data?: unknown; error: unknown } | null))?.items ?? []
    ).filter((i) => i.flagged).length,
    safety: {
      fsOverdue: Number(sf?.fs?.overdue ?? 0),
      fsFailed: Number(sf?.fs?.failed_today ?? 0),
      eqDue: Number(sf?.eq?.overdue ?? 0),
      eqOpen: Number(sf?.eq?.open ?? 0),
    },
    setup: ctx.isOwner
      ? {
          menu: count(menu as Count | null) > 0,
          staff: (pinRows ?? []).length > 0,
          device: count(devices as Count | null) > 0,
        }
      : null,
  };
}

/**
 * Owner, manager and anyone who reads reports see today's figures; every member of the shop sees the incentive card (only when
 * the shop has a pool, and only their own share).
 */
export function HomeToday({ ctx }: { ctx: PageContext }) {
  const figures = ctx.isOwner || ctx.permissions.includes('report.view');
  return (
    <>
      {figures ? <HomeTodayInner ctx={ctx} /> : null}
      <IncentiveCard ctx={ctx} />
    </>
  );
}

function HomeTodayInner({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const data = useRemote(() => loadHomeToday(ctx), `${ctx.orgId}|${ctx.homeStoreId ?? ''}`);
  const setupKey = SETUP_HIDE + (ctx.homeStoreId ?? ctx.orgId);
  const [setupHidden, setSetupHidden] = useState(() => {
    try {
      return globalThis.localStorage?.getItem(setupKey) === '1';
    } catch {
      return false;
    }
  });
  const d = data.data;
  if (data.status === 'loading' && !d)
    return (
      <div className="home-today is-loading" aria-busy="true">
        <Spinner />
      </div>
    );
  if (!d) return null;

  const todo: { key: keyof Dict; n: number; path: string }[] = [
    { key: 'homeTodoReview' as const, n: d.review, path: '/reconcile' },
    { key: 'homeTodoLowStock' as const, n: d.lowStock, path: '/stock' },
    { key: 'homeTodoFeedback' as const, n: d.badFeedback, path: '/feedback' },
    { key: 'homeTodoLowRated' as const, n: d.lowRated, path: '/menu-lenses' },
    { key: 'homeTodoFsLate' as const, n: d.safety.fsOverdue, path: '/food-safety' },
    { key: 'homeTodoFsFailed' as const, n: d.safety.fsFailed, path: '/food-safety' },
    { key: 'homeTodoEqDue' as const, n: d.safety.eqDue, path: '/equipment' },
    { key: 'homeTodoEqOpen' as const, n: d.safety.eqOpen, path: '/equipment' },
  ].filter((x) => x.n > 0);
  const steps = d.setup
    ? [
        { done: d.setup.menu, label: t.setupStepMenu, hint: t.setupStepMenuHint, path: '/menu' },
        {
          done: d.setup.staff,
          label: t.setupStepStaff,
          hint: t.setupStepStaffHint,
          path: '/staff',
        },
        {
          done: d.setup.device,
          label: t.setupStepDevice,
          hint: t.setupStepDeviceHint,
          path: '/devices',
        },
      ]
    : [];
  const stepsLeft = steps.filter((s) => !s.done).length;
  const go = (path: string) => (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    ctx.navigate(path);
  };

  return (
    <div className="home-today">
      {steps.length > 0 && stepsLeft > 0 && !setupHidden ? (
        <section className="card setup-card" aria-labelledby="setup-title">
          <div className="setup-head">
            <h2 id="setup-title">{t.setupTitle}</h2>
            <span className="badge">{fmt(t.setupLeft, { n: stepsLeft })}</span>
          </div>
          <p className="muted">{t.setupIntro}</p>
          <ol className="setup-steps">
            {steps.map((s, i) => (
              <li key={s.path} className={s.done ? 'is-done' : undefined}>
                <span className="setup-n" aria-hidden="true">
                  {s.done ? '✓' : i + 1}
                </span>
                <span className="setup-text">
                  <a href={s.path} onClick={go(s.path)}>
                    {s.label}
                  </a>
                  <small>{s.done ? t.setupDone : s.hint}</small>
                </span>
              </li>
            ))}
          </ol>
          <div className="actions">
            <a className="btn btn-secondary" href="/help" onClick={go('/help')}>
              {t.helpOpen}
            </a>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setSetupHidden(true);
                try {
                  globalThis.localStorage?.setItem(setupKey, '1');
                } catch {
                  /* hidden for this visit */
                }
              }}
            >
              {t.setupHide}
            </button>
          </div>
        </section>
      ) : null}

      {d.sales ? (
        <a className="card today-figures" href="/reports" onClick={go('/reports')}>
          <span className="today-label">{t.homeTodaySales}</span>
          <span className="today-row">
            <span className="today-main tabular">{formatTHB(d.sales.payable, locale)}</span>
            <span className="today-side">
              <span className="tabular">{fmt(t.homeTodayBills, { n: d.sales.bills })}</span>
              <span className="tabular">
                {fmt(t.homeTodayAverage, { amount: formatTHB(d.sales.average, locale) })}
              </span>
            </span>
          </span>
        </a>
      ) : null}

      {todo.length > 0 ? (
        <section className="card today-todo" aria-labelledby="todo-title">
          <h2 id="todo-title">{fmt(t.homeTodoTitle, { n: todo.length })}</h2>
          <ul>
            {todo.map((x) => (
              <li key={x.key}>
                <a href={x.path} onClick={go(x.path)}>
                  {fmt(t[x.key], { n: x.n })}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
