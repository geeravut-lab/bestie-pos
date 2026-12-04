import { useState } from 'react';
import {
  EXPENSE_CATEGORIES,
  EXPENSE_DRIVERS,
  WIN_RULES,
  formatTHB,
  hoursAndMinutes,
  incentiveCsv,
  parseExpenses,
  parseIncentive,
  parseIncentiveGates,
  parseLabourCostSetup,
  parsePnl,
  parsePnlSettings,
  parsePriceInput,
  priceInputValue,
} from '@bestie/core';
import type { ExpenseCategory, ExpenseDriver, ShopExpense, WinRule } from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { bpsToPct, pctToBps } from './StockLots';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

type Tab = 'days' | 'expenses' | 'targets' | 'incentive';
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
const shift = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const pct = (bps: number | null) =>
  bps === null ? '—' : `${bps < 0 ? '−' : ''}${bpsToPct(Math.abs(bps))} %`;

/** Daily profit and loss, shop expenses with four drivers, targets and alerts, the incentive pool (restaurant ops round 3). */
export function PnlPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(n, locale);
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const canSee =
    ctx.isOwner ||
    ctx.permissions.includes('report.view') ||
    ctx.permissions.includes('staff.manage');
  const canEdit = ctx.isOwner || ctx.permissions.includes('staff.manage');
  const [tab, setTab] = useState<Tab>('days');
  const [error, setError] = useState<ErrorKey | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const fail = (code?: string) => setError(code === '42501' ? 'err_forbidden' : 'err_save_failed');
  const done = () => {
    setError(null);
    setNote(t.pnlSaved);
  };
  if (!canSee || !storeId)
    return (
      <div className="admin-page">
        <Notice kind="error">{errorText('err_forbidden', t)}</Notice>
      </div>
    );
  return (
    <div className="admin-page">
      <h1>{t.pnlTitle}</h1>
      <Notice kind="info">{t.pnlIntro}</Notice>
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/exceptions')}
        >
          {t.excLink}
        </button>
      </div>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {note ? <Notice kind="success">{note}</Notice> : null}
      <div className="tabs" role="tablist">
        {(['days', 'expenses', 'targets', 'incentive'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            className="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
          >
            {tx(t, `pnlTab_${k}`)}
          </button>
        ))}
      </div>
      {tab === 'days' ? <DaysTab ctx={ctx} storeId={storeId} money={money} /> : null}
      {tab === 'expenses' ? (
        <ExpensesTab
          ctx={ctx}
          storeId={storeId}
          canEdit={canEdit}
          money={money}
          fail={fail}
          done={done}
        />
      ) : null}
      {tab === 'targets' ? (
        <>
          <TargetsTab
            ctx={ctx}
            storeId={storeId}
            canEdit={canEdit}
            money={money}
            fail={fail}
            done={done}
          />
          <GatesForm ctx={ctx} storeId={storeId} canEdit={canEdit} fail={fail} done={done} />
          <LabourHoursCard ctx={ctx} storeId={storeId} fail={fail} done={done} />
        </>
      ) : null}
      {tab === 'incentive' ? (
        <IncentiveTab
          ctx={ctx}
          storeId={storeId}
          canEdit={canEdit}
          money={money}
          fail={fail}
          done={done}
        />
      ) : null}
    </div>
  );
}

function DaysTab({
  ctx,
  storeId,
  money,
}: {
  ctx: PageContext;
  storeId: string;
  money: (n: number) => string;
}) {
  const { t, lang } = useI18n();
  const day = today();
  const [from, setFrom] = useState(shift(day, -6));
  const [to, setTo] = useState(day);
  const [only, setOnly] = useState(false);
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('daily_pnl', { p: { store_id: storeId, from, to } });
    if (r.error) throw new Error('load');
    return parsePnl(r.data);
  }, `${storeId}:${from}:${to}`);
  const rep = data.data;
  // the labour line (migration 114) shows once the shop counts hours on any day of the period
  const labourOn = !!rep && rep.days.some((d) => d.labourOn);
  const hm = (minutes: number) => fmt(t.pnlLabourHm, hoursAndMinutes(minutes));
  const days = (rep?.days ?? [])
    .filter((d) => !only || d.flags.length > 0)
    .slice()
    .reverse();
  const dateText = (iso: string) =>
    new Intl.DateTimeFormat(lang === 'th' ? 'th-TH' : 'en-GB', {
      timeZone: 'UTC',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }).format(new Date(`${iso}T00:00:00Z`));
  return (
    <>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="pl-from">
            {t.pnlFrom}
          </label>
          <input
            id="pl-from"
            type="date"
            className="field"
            value={from}
            max={to}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="pl-to">
            {t.pnlTo}
          </label>
          <input
            id="pl-to"
            type="date"
            className="field"
            value={to}
            min={from}
            max={day}
            onChange={(e) => e.target.value && setTo(e.target.value)}
          />
        </div>
        <label className="check">
          <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />{' '}
          {t.pnlOnlyFlags}
        </label>
      </div>
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {rep ? (
        <dl className="summary-list">
          <div>
            <dt>{t.pnlSales}</dt>
            <dd className="tabular">{money(rep.totals.sales ?? 0)}</dd>
          </div>
          <div>
            <dt>{t.pnlFoodCost}</dt>
            <dd className="tabular">{money(rep.totals.food_cost ?? 0)}</dd>
          </div>
          <div>
            <dt>{t.pnlGross}</dt>
            <dd className="tabular">{money(rep.totals.gross ?? 0)}</dd>
          </div>
          <div>
            <dt>{t.pnlComps}</dt>
            <dd className="tabular">{money(rep.totals.comps ?? 0)}</dd>
          </div>
          <div>
            <dt>{t.pnlExpenses}</dt>
            <dd className="tabular">{money(rep.totals.expenses ?? 0)}</dd>
          </div>
          {labourOn ? (
            <div>
              <dt>{t.pnlLabour}</dt>
              <dd className="tabular">
                {money(rep.totals.labour ?? 0)}{' '}
                <span className="muted">{hm(rep.totals.labour_minutes ?? 0)}</span>
              </dd>
            </div>
          ) : null}
          <div>
            <dt>{t.pnlNet}</dt>
            <dd className="tabular">{money(rep.totals.net ?? 0)}</dd>
          </div>
          <div>
            <dt>{t.pnlWins}</dt>
            <dd className="tabular">{String(rep.totals.wins ?? 0)}</dd>
          </div>
        </dl>
      ) : null}
      {rep && days.length === 0 ? <p className="muted">{t.pnlNoDays}</p> : null}
      {days.length > 0 ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t.pnlDay}</th>
                <th>{t.pnlSales}</th>
                <th>{t.pnlFoodCost}</th>
                <th>{t.pnlWaste}</th>
                <th>{t.pnlStaffFood}</th>
                <th>{t.pnlPlaces}</th>
                <th>{t.pnlShrinkage}</th>
                <th>{t.pnlComps}</th>
                <th>{t.pnlExpenses}</th>
                {labourOn ? <th>{t.pnlLabour}</th> : null}
                <th>{t.pnlNet}</th>
                <th>{t.pnlFlags}</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.day}>
                  <td>
                    {dateText(d.day)}
                    {d.win ? <span className="badge">{t.pnlWin}</span> : null}
                  </td>
                  <td className="tabular">{money(d.sales)}</td>
                  <td className="tabular">
                    {money(d.foodCost)} <span className="muted">{pct(d.foodCostBps)}</span>
                    {d.offmenuEstimate > 0 ? (
                      <span className="muted">
                        {' '}
                        {fmt(t.pnlOffMenuEst, { amount: money(d.offmenuEstimate) })}
                      </span>
                    ) : null}
                  </td>
                  <td className="tabular">{money(d.waste)}</td>
                  <td className="tabular">{money(d.staffFood)}</td>
                  <td className="tabular">
                    {money(d.places)}
                    {d.events > 0 ? (
                      <span className="muted">
                        {' '}
                        {fmt(t.pnlEventsPart, { amount: money(d.events) })}
                      </span>
                    ) : null}
                  </td>
                  <td className="tabular">{money(d.shrinkage)}</td>
                  <td className="tabular">
                    {money(d.comps)}
                    {d.comps > 0 ? (
                      <span className="muted">
                        {' '}
                        {Object.entries(d.compsByReason)
                          .map(([k, v]) => `${tx(t, `compReason_${k}`)} ${money(v ?? 0)}`)
                          .join(' · ')}
                      </span>
                    ) : null}
                  </td>
                  <td className="tabular">{money(d.expenses)}</td>
                  {labourOn ? (
                    <td className="tabular">
                      {money(d.labour)} <span className="muted">{hm(d.labourMinutes)}</span>
                      {d.labourUnpricedMinutes > 0 ? (
                        <span className="muted">
                          {' '}
                          {fmt(t.pnlLabourUnpriced, hoursAndMinutes(d.labourUnpricedMinutes))}
                        </span>
                      ) : null}
                    </td>
                  ) : null}
                  <td className="tabular">
                    <strong>{money(d.net)}</strong> <span className="muted">{pct(d.netBps)}</span>
                  </td>
                  <td>
                    {d.flags.map((f) => (
                      <span key={f} className="badge">
                        {tx(t, `pnlFlag_${f}`)}
                      </span>
                    ))}
                    {!d.win && d.winMisses.length > 0 && d.sales > 0 ? (
                      <span className="muted">
                        {' '}
                        {d.winMisses.map((x) => tx(t, `incMiss_${x}`)).join(' · ')}
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}

type Common = {
  ctx: PageContext;
  storeId: string;
  canEdit: boolean;
  money: (n: number) => string;
  fail: (code?: string) => void;
  done: () => void;
};
type ExpenseForm = {
  id: string | null;
  name: string;
  category: ExpenseCategory;
  driver: ExpenseDriver;
  amount: string;
  pct: string;
  onDate: string;
  fromDate: string;
  toDate: string;
};

function ExpensesTab({ ctx, storeId, canEdit, money, fail, done }: Common) {
  const { t } = useI18n();
  const [form, setForm] = useState<ExpenseForm | null>(null);
  const [problem, setProblem] = useState(false);
  const data = useRemote(async () => {
    const r = await ctx.client
      .from('shop_expenses')
      .select('*')
      .eq('store_id', storeId)
      .order('created_at');
    if (r.error) throw new Error('load');
    return parseExpenses(r.data);
  }, storeId);
  const fromRow = (e: ShopExpense): ExpenseForm => ({
    id: e.id,
    name: e.name,
    category: e.category,
    driver: e.driver,
    amount: e.amount === null ? '' : priceInputValue(e.amount),
    pct: e.bps === null ? '' : bpsToPct(e.bps),
    onDate: e.onDate ?? '',
    fromDate: e.fromDate,
    toDate: e.toDate ?? '',
  });
  const save = async () => {
    if (!form) return;
    setProblem(false);
    const usesAmount =
      form.driver === 'monthly' || form.driver === 'per_head' || form.driver === 'one_off';
    const amount = usesAmount ? parsePriceInput(form.amount) : null;
    const bps = usesAmount ? null : pctToBps(form.pct);
    if (
      !form.name.trim() ||
      (usesAmount ? !amount : !bps) ||
      (form.driver === 'one_off' && !form.onDate) ||
      !form.fromDate
    )
      return setProblem(true);
    const values = {
      name: form.name.trim(),
      category: form.category,
      driver: form.driver,
      amount,
      bps,
      on_date: form.driver === 'one_off' ? form.onDate : null,
      from_date: form.fromDate,
      to_date: form.toDate || null,
    };
    const r = form.id
      ? await ctx.client.from('shop_expenses').update(values).eq('id', form.id).select('id')
      : await ctx.client
          .from('shop_expenses')
          .insert({ org_id: ctx.orgId, store_id: storeId, ...values });
    if (r.error) return fail(r.error.code);
    setForm(null);
    data.reload();
    done();
  };
  const toggle = async (e: ShopExpense) => {
    const r = await ctx.client
      .from('shop_expenses')
      .update({ active: !e.active })
      .eq('id', e.id)
      .select('id');
    if (r.error) return fail(r.error.code);
    data.reload();
    done();
  };
  const describe = (e: ShopExpense) =>
    e.driver === 'pct_sales' || e.driver === 'pct_purchases'
      ? fmt(tx(t, `pnlDriverShow_${e.driver}`), { pct: bpsToPct(e.bps ?? 0) })
      : fmt(tx(t, `pnlDriverShow_${e.driver}`), {
          amount: money(e.amount ?? 0),
          date: e.onDate ?? '',
        });
  return (
    <>
      <p className="muted">{t.pnlExpensesHint}</p>
      {data.data && data.data.length === 0 ? <p className="muted">{t.pnlExpensesEmpty}</p> : null}
      <ul className="member-list">
        {(data.data ?? []).map((e) => (
          <li key={e.id} className="member-row">
            <div className="member-head">
              <strong>{e.name}</strong>
              <span className="badge">{tx(t, `pnlCat_${e.category}`)}</span>
              {!e.active ? <span className="badge">{t.pnlOff}</span> : null}
            </div>
            <p className="muted">
              {describe(e)} · {fmt(t.pnlSince, { date: e.fromDate })}
              {e.toDate ? ` · ${fmt(t.pnlUntil, { date: e.toDate })}` : ''}
            </p>
            {canEdit ? (
              <div className="actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setForm(fromRow(e))}
                >
                  {t.pnlEdit}
                </button>
                <AsyncButton variant="secondary" onClick={() => toggle(e)}>
                  {e.active ? t.pnlSwitchOff : t.pnlSwitchOn}
                </AsyncButton>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit && !form ? (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() =>
            setForm({
              id: null,
              name: '',
              category: 'rent',
              driver: 'monthly',
              amount: '',
              pct: '',
              onDate: '',
              fromDate: today(),
              toDate: '',
            })
          }
        >
          {t.pnlAddExpense}
        </button>
      ) : null}
      {form ? (
        <form
          className="card admin-card auth-form"
          aria-label={t.pnlAddExpense}
          onSubmit={(e) => e.preventDefault()}
        >
          <div className="form-row">
            <label className="label" htmlFor="ex-name">
              {t.pnlExpenseName}
            </label>
            <input
              id="ex-name"
              className="field"
              maxLength={80}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="ex-cat">
              {t.pnlCategory}
            </label>
            <select
              id="ex-cat"
              className="field"
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value as ExpenseCategory })}
            >
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {tx(t, `pnlCat_${c}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="form-row">
            <label className="label" htmlFor="ex-driver">
              {t.pnlDriver}
            </label>
            <select
              id="ex-driver"
              className="field"
              value={form.driver}
              onChange={(e) => setForm({ ...form, driver: e.target.value as ExpenseDriver })}
            >
              {EXPENSE_DRIVERS.map((d) => (
                <option key={d} value={d}>
                  {tx(t, `pnlDriver_${d}`)}
                </option>
              ))}
            </select>
          </div>
          <p className="muted">{tx(t, `pnlDriverHint_${form.driver}`)}</p>
          {form.driver === 'pct_sales' || form.driver === 'pct_purchases' ? (
            <div className="form-row">
              <label className="label" htmlFor="ex-pct">
                {t.pnlPct}
              </label>
              <input
                id="ex-pct"
                className="field tabular"
                inputMode="decimal"
                value={form.pct}
                onChange={(e) => setForm({ ...form, pct: e.target.value })}
              />
            </div>
          ) : (
            <div className="form-row">
              <label className="label" htmlFor="ex-amount">
                {tx(t, `pnlAmount_${form.driver}`)}
              </label>
              <input
                id="ex-amount"
                className="field tabular"
                inputMode="decimal"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            </div>
          )}
          {form.driver === 'one_off' ? (
            <div className="form-row">
              <label className="label" htmlFor="ex-on">
                {t.pnlOnDate}
              </label>
              <input
                id="ex-on"
                type="date"
                className="field"
                value={form.onDate}
                onChange={(e) => setForm({ ...form, onDate: e.target.value })}
              />
            </div>
          ) : null}
          <div className="form-row">
            <label className="label" htmlFor="ex-from">
              {t.pnlFromDate}
            </label>
            <input
              id="ex-from"
              type="date"
              className="field"
              value={form.fromDate}
              onChange={(e) => setForm({ ...form, fromDate: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="ex-to">
              {t.pnlToDate}
            </label>
            <input
              id="ex-to"
              type="date"
              className="field"
              value={form.toDate}
              onChange={(e) => setForm({ ...form, toDate: e.target.value })}
            />
          </div>
          {problem ? <Notice kind="error">{t.pnlCheckFields}</Notice> : null}
          <div className="actions">
            <AsyncButton onClick={save}>{t.pnlSave}</AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setForm(null)}>
              {t.pnlCancel}
            </button>
          </div>
        </form>
      ) : null}
    </>
  );
}

function TargetsTab({ ctx, storeId, canEdit, money, fail, done }: Common) {
  const { t } = useI18n();
  const [f, setF] = useState<Record<string, string> | null>(null);
  const [problem, setProblem] = useState(false);
  const data = useRemote(async () => {
    const r = await ctx.client
      .from('store_pnl_settings')
      .select('*')
      .eq('store_id', storeId)
      .maybeSingle();
    return parsePnlSettings(r.error ? null : r.data);
  }, storeId);
  const s = data.data;
  const form =
    f ??
    (s
      ? {
          food: bpsToPct(s.foodCostTargetBps),
          net: `${s.netMarginTargetBps < 0 ? '-' : ''}${bpsToPct(Math.abs(s.netMarginTargetBps))}`,
          wasteLow: bpsToPct(s.wasteLowBps),
          wasteHigh: bpsToPct(s.wasteHighBps),
          sales: s.salesTarget ? priceInputValue(s.salesTarget) : '',
          rule: s.winRule,
          perDay: priceInputValue(s.incentivePerDay),
          alerts: s.alerts ? '1' : '',
        }
      : null);
  const save = async () => {
    if (!form) return;
    setProblem(false);
    const neg = form.net!.trim().startsWith('-');
    const netAbs = pctToBps(form.net!.replace('-', ''));
    const food = pctToBps(form.food!);
    const wl = pctToBps(form.wasteLow!);
    const wh = pctToBps(form.wasteHigh!);
    const sales = form.sales!.trim() ? parsePriceInput(form.sales!) : 0;
    const perDay = parsePriceInput(form.perDay!);
    if (
      food === null ||
      netAbs === null ||
      wl === null ||
      wh === null ||
      wl > wh ||
      sales === null ||
      perDay === null
    )
      return setProblem(true);
    const row = {
      store_id: storeId,
      org_id: ctx.orgId,
      food_cost_target_bps: food,
      net_margin_target_bps: neg ? -netAbs : netAbs,
      waste_low_bps: wl,
      waste_high_bps: wh,
      sales_target: sales,
      win_rule: form.rule as WinRule,
      incentive_per_day: perDay,
      alerts: form.alerts === '1',
      updated_at: new Date().toISOString(),
    };
    const r = await ctx.client.from('store_pnl_settings').upsert(row, { onConflict: 'store_id' });
    if (r.error) return fail(r.error.code);
    setF(null);
    data.reload();
    done();
  };
  if (!form)
    return (
      <p className="sso-working" role="status">
        <Spinner /> {t.loading}
      </p>
    );
  const set = (k: string, v: string) => setF({ ...form, [k]: v } as Record<string, string>);
  const field = (k: string, label: string) => (
    <div className="form-row">
      <label className="label" htmlFor={`pt-${k}`}>
        {label}
      </label>
      <input
        id={`pt-${k}`}
        className="field tabular"
        inputMode="decimal"
        disabled={!canEdit}
        value={form[k] ?? ''}
        onChange={(e) => set(k, e.target.value)}
      />
    </div>
  );
  return (
    <form
      className="card admin-card auth-form"
      aria-label={t.pnlTab_targets}
      onSubmit={(e) => e.preventDefault()}
    >
      <p className="muted">{t.pnlTargetsHint}</p>
      {field('food', t.pnlFoodTarget)}
      {field('net', t.pnlNetTarget)}
      {field('wasteLow', t.pnlWasteLow)}
      {field('wasteHigh', t.pnlWasteHigh)}
      {field('sales', t.pnlSalesTarget)}
      <div className="form-row">
        <label className="label" htmlFor="pt-rule">
          {t.pnlWinRule}
        </label>
        <select
          id="pt-rule"
          className="field"
          disabled={!canEdit}
          value={form.rule}
          onChange={(e) => set('rule', e.target.value)}
        >
          {WIN_RULES.map((r) => (
            <option key={r} value={r}>
              {tx(t, `pnlWinRule_${r}`)}
            </option>
          ))}
        </select>
      </div>
      {field('perDay', t.pnlPerDay)}
      <p className="muted">
        {fmt(t.pnlPerDayHint, { amount: money(parsePriceInput(form.perDay ?? '') ?? 0) })}
      </p>
      <label className="check">
        <input
          type="checkbox"
          disabled={!canEdit}
          checked={form.alerts === '1'}
          onChange={(e) => set('alerts', e.target.checked ? '1' : '')}
        />{' '}
        {t.pnlAlerts}
      </label>
      {problem ? <Notice kind="error">{t.pnlCheckFields}</Notice> : null}
      {canEdit ? <AsyncButton onClick={save}>{t.pnlSave}</AsyncButton> : null}
    </form>
  );
}

/** The quality gates of the incentive (food-cost floor, feedback cap, cut-off): data, owner / staff.manage, audited. */
function GatesForm({ ctx, storeId, canEdit, fail, done }: Omit<Common, 'money'>) {
  const { t } = useI18n();
  const [f, setF] = useState<{ floor: string; cap: string; freeze: string } | null>(null);
  const [problem, setProblem] = useState(false);
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('incentive_gates', { p_store: storeId });
    return parseIncentiveGates(r.error ? null : r.data);
  }, storeId);
  const g = data.data;
  const form =
    f ??
    (g
      ? {
          floor: g.foodCostFloorBps === null ? '' : bpsToPct(g.foodCostFloorBps),
          cap: g.feedbackCapBps === null ? '' : bpsToPct(g.feedbackCapBps),
          freeze: g.freezeDays === null ? '' : String(g.freezeDays),
        }
      : null);
  if (!form) return null;
  const save = async () => {
    setProblem(false);
    const floor = form.floor.trim() ? pctToBps(form.floor) : null;
    const cap = form.cap.trim() ? pctToBps(form.cap) : null;
    const freeze = form.freeze.trim() ? Number(form.freeze.trim()) : null;
    if (
      (form.floor.trim() && (floor === null || floor < 1)) ||
      (form.cap.trim() && cap === null) ||
      (freeze !== null && !(Number.isInteger(freeze) && freeze >= 0 && freeze <= 14))
    )
      return setProblem(true);
    const r = await ctx.client.rpc('save_incentive_gates', {
      p: {
        store_id: storeId,
        food_cost_floor_bps: floor,
        feedback_cap_bps: cap,
        freeze_days: freeze,
      },
    });
    if (r.error) return fail(r.error.code);
    setF(null);
    data.reload();
    done();
  };
  const field = (k: 'floor' | 'cap' | 'freeze', label: string, hint: string) => (
    <div className="form-row">
      <label className="label" htmlFor={`pg-${k}`}>
        {label}
      </label>
      <input
        id={`pg-${k}`}
        className="field tabular"
        inputMode="decimal"
        disabled={!canEdit}
        placeholder={t.excThrOff}
        value={form[k]}
        onChange={(e) => setF({ ...form, [k]: e.target.value })}
      />
      <small className="muted">{hint}</small>
    </div>
  );
  return (
    <form
      className="card admin-card auth-form"
      aria-label={t.pnlGatesTitle}
      onSubmit={(e) => e.preventDefault()}
    >
      <h2>{t.pnlGatesTitle}</h2>
      <p className="muted">{t.pnlGatesHint}</p>
      {field('floor', t.pnlGateFloor, t.pnlGateFloorHint)}
      {field('cap', t.pnlGateCap, t.pnlGateCapHint)}
      {field('freeze', t.pnlGateFreeze, t.pnlGateFreezeHint)}
      {problem ? <Notice kind="error">{t.pnlCheckFields}</Notice> : null}
      {canEdit ? <AsyncButton onClick={save}>{t.pnlSave}</AsyncButton> : null}
    </form>
  );
}

function IncentiveTab({ ctx, storeId, canEdit, money, fail, done }: Common) {
  const { t } = useI18n();
  const day = today();
  const lastMonth = shift(`${day.slice(0, 7)}-01`, -1).slice(0, 7);
  const [month, setMonth] = useState(lastMonth);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('incentive_month', { p: { store_id: storeId, month } });
    if (r.error) throw new Error('load');
    return parseIncentive(r.data);
  }, `${storeId}:${month}`);
  const m = data.data;
  const record = async () => {
    const r = await ctx.client.rpc('record_incentive', {
      p: { store_id: storeId, month, confirm_days: confirmed },
    });
    if (r.error) return fail(r.error.code);
    setConfirmed([]);
    data.reload();
    done();
  };
  const download = async () => {
    if (!m) return;
    try {
      const csv = incentiveCsv(m, [t.pnlCsvMonth, t.pnlCsvName, t.pnlCsvDays, t.pnlCsvAmount]);
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `incentive-${month}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      fail();
    }
  };
  return (
    <>
      <p className="muted">{t.pnlIncentiveHint}</p>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="in-month">
            {t.pnlMonth}
          </label>
          <input
            id="in-month"
            type="month"
            className="field"
            value={month}
            max={day.slice(0, 7)}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
          />
        </div>
      </div>
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {m ? (
        <>
          <dl className="summary-list">
            <div>
              <dt>{t.pnlWinDays}</dt>
              <dd className="tabular">{String(m.wins)}</dd>
            </div>
            <div>
              <dt>{t.pnlPool}</dt>
              <dd className="tabular">{money(m.pool)}</dd>
            </div>
            <div>
              <dt>{t.pnlDaysWorked}</dt>
              <dd className="tabular">{String(m.daysTotal)}</dd>
            </div>
          </dl>
          {!m.released ? (
            <Notice kind="info">
              {fmt(t.pnlHeld, {
                amount: money(m.poolEarned),
                low: m.feedback.low,
                total: m.feedback.total,
                pct: bpsToPct(m.feedback.shareBps ?? 0),
                cap: bpsToPct(m.feedback.capBps ?? 0),
              })}
            </Notice>
          ) : null}
          {!m.recorded && m.changedDays.length > 0 ? (
            <fieldset className="card admin-card">
              <legend>{t.pnlChangedTitle}</legend>
              <p className="muted">{t.pnlChangedHint}</p>
              {m.changedDays.map((c) => (
                <label key={c.day} className="check">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={confirmed.includes(c.day)}
                    onChange={(e) =>
                      setConfirmed((x) =>
                        e.target.checked ? [...x, c.day] : x.filter((d) => d !== c.day),
                      )
                    }
                  />{' '}
                  {fmt(t.pnlChangedDay, {
                    date: c.day,
                    frozen: c.frozenWin ? t.pnlWin : t.pnlNotWin,
                    live: c.liveWin ? t.pnlWin : t.pnlNotWin,
                  })}
                </label>
              ))}
            </fieldset>
          ) : null}
          {m.recorded ? (
            <Notice kind="success">{t.pnlRecorded}</Notice>
          ) : !m.complete ? (
            <Notice kind="info">{t.pnlMonthOpen}</Notice>
          ) : null}
          {m.shares.length === 0 ? <p className="muted">{t.pnlNoShares}</p> : null}
          {m.shares.length > 0 ? (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t.pnlCsvName}</th>
                    <th>{t.pnlCsvDays}</th>
                    <th>{t.pnlCsvAmount}</th>
                  </tr>
                </thead>
                <tbody>
                  {m.shares.map((s) => (
                    <tr key={s.staffId}>
                      <td>{s.name}</td>
                      <td className="tabular">{s.days}</td>
                      <td className="tabular">{money(s.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <div className="actions">
            {canEdit && m.complete && !m.recorded && m.shares.length > 0 ? (
              <AsyncButton
                disabled={m.changedDays.some((c) => !confirmed.includes(c.day))}
                onClick={record}
              >
                {t.pnlRecord}
              </AsyncButton>
            ) : null}
            {m.shares.length > 0 ? (
              <AsyncButton variant="secondary" onClick={download}>
                {t.pnlCsv}
              </AsyncButton>
            ) : null}
          </div>
        </>
      ) : null}
    </>
  );
}

/**
 * Labour from hours worked (migration 114): the shop's switch and a link to the rates per person. Before the migration (no
 * `labour_cost_setup`) the card is not shown at all.
 */
function LabourHoursCard({ ctx, storeId, fail, done }: Omit<Common, 'money' | 'canEdit'>) {
  const { t } = useI18n();
  const [on, setOn] = useState<boolean | null>(null);
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('labour_cost_setup', { p_store: storeId });
    return r.error ? null : parseLabourCostSetup(r.data);
  }, `labour:${storeId}`);
  const setup = data.data;
  if (!setup) return null;
  const value = on ?? setup.labourFromHours;
  const save = async () => {
    const r = await ctx.client.rpc('set_pnl_labour_hours', { p: { store_id: storeId, on: value } });
    if (r.error) return fail(r.error.code);
    setOn(null);
    data.reload();
    done();
  };
  return (
    <section className="card admin-card" aria-label={t.pnlLabourTitle}>
      <h2>{t.pnlLabourTitle}</h2>
      <p className="muted">{t.pnlLabourHint}</p>
      <label className="check">
        <input
          type="checkbox"
          disabled={!setup.canEdit}
          checked={value}
          onChange={(e) => setOn(e.target.checked)}
        />{' '}
        {t.pnlLabourSwitch}
      </label>
      <div className="actions">
        {setup.canEdit ? (
          <AsyncButton disabled={value === setup.labourFromHours} onClick={save}>
            {t.pnlSave}
          </AsyncButton>
        ) : null}
        {setup.canEdit ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => ctx.navigate('/labour')}
          >
            {t.pnlLabourRates}
          </button>
        ) : null}
      </div>
    </section>
  );
}
