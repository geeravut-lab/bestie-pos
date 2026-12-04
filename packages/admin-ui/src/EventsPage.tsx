import { useState } from 'react';
import {
  EVENT_COST_KINDS,
  EVENT_KINDS,
  EVENT_STATUSES,
  ROUND_UNITS,
  formatTHB,
  parseEventCosts,
  parseEventItems,
  parseEventReport,
  parseEvents,
  parsePriceInput,
  priceInputValue,
  suggestNextQuantity,
} from '@bestie/core';
import type { EventCostKind, EventKind, EventRow, EventStatus, RoundUnit } from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { EventMenuAiDraft, EventSlotPanel } from './EventsExtras';
import { bpsToPct } from './StockLots';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
type Named = { id: string; name: { th?: string; en?: string } };
const label = (n: Named['name'], lang: string) => (lang === 'en' && n.en ? n.en : (n.th ?? ''));

type Form = {
  name: string;
  kind: EventKind;
  date: string;
  price: string;
  seats: string;
  guests: string;
  estHead: string;
  budget: string;
  status: EventStatus;
  note: string;
};
const blank = (): Form => ({
  name: '',
  kind: 'chef_table',
  date: today(),
  price: '',
  seats: '',
  guests: '',
  estHead: '',
  budget: '',
  status: 'planned',
  note: '',
});
const toForm = (e: EventRow): Form => ({
  name: e.name,
  kind: e.kind,
  date: e.date,
  price: priceInputValue(e.pricePerHead),
  seats: String(e.seatsPlanned),
  guests: e.guestsActual === null ? '' : String(e.guestsActual),
  estHead: e.estCostPerHead === null ? '' : priceInputValue(e.estCostPerHead),
  budget: e.budget === null ? '' : priceInputValue(e.budget),
  status: e.status,
  note: e.note ?? '',
});
const int = (s: string) => (/^\d{1,5}$/.test(s.trim()) ? Number(s.trim()) : null);
const money = (s: string) => (s.trim() === '' ? null : parsePriceInput(s));

/**
 * Events (a monthly Chef's Table, a private buffet, any one-off) as costing units — restaurant ops round 4, items 6 and 7.
 * The menu can be costed roughly (a figure per head), per course (typed), from recipes, or from the stock the event really
 * took; buffet production sheets show what was eaten per head and how much to make next time.
 */
export function EventsPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const fmtMoney = (n: number) => formatTHB(n, locale);
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const canSee =
    ctx.isOwner ||
    ctx.permissions.includes('stock.manage') ||
    ctx.permissions.includes('stock.view') ||
    ctx.permissions.includes('report.view');
  const canEdit = ctx.isOwner || ctx.permissions.includes('stock.manage');
  const [selected, setSelected] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const fail = (code?: string) => setError(code === '42501' ? 'err_forbidden' : 'err_save_failed');
  const ok = () => {
    setError(null);
    setNote(t.evSaved);
  };

  const list = useRemote(async () => {
    const r = await ctx.client
      .from('events')
      .select('*')
      .eq('store_id', storeId ?? '')
      .order('event_date', { ascending: false })
      .limit(100);
    if (r.error) throw new Error('load');
    return parseEvents(r.data);
  }, `events:${storeId}`);

  if (!canSee || !storeId)
    return (
      <div className="admin-page">
        <Notice kind="error">{errorText('err_forbidden', t)}</Notice>
      </div>
    );
  const events = list.data ?? [];
  const current = events.find((e) => e.id === selected) ?? null;

  const saveEvent = async () => {
    if (!form) return;
    const price = money(form.price);
    const seats = int(form.seats || '0');
    const guests = form.guests.trim() === '' ? null : int(form.guests);
    const est = money(form.estHead);
    const budget = money(form.budget);
    if (
      !form.name.trim() ||
      !form.date ||
      price === null ||
      seats === null ||
      (form.guests.trim() !== '' && guests === null) ||
      (form.estHead.trim() !== '' && est === null) ||
      (form.budget.trim() !== '' && budget === null)
    )
      return setError('err_invalid_input');
    const row = {
      name: form.name.trim(),
      kind: form.kind,
      event_date: form.date,
      price_per_head: price,
      seats_planned: seats,
      guests_actual: guests,
      est_cost_per_head: est,
      budget,
      status: form.status,
      note: form.note.trim() || null,
    };
    const r = current
      ? await ctx.client.from('events').update(row).eq('id', current.id)
      : await ctx.client
          .from('events')
          .insert({ ...row, org_id: ctx.orgId, store_id: storeId })
          .select('id')
          .single();
    if (r.error) return fail(r.error.code);
    if (!current && r.data && typeof (r.data as { id?: unknown }).id === 'string')
      setSelected((r.data as { id: string }).id);
    setForm(null);
    ok();
    list.reload();
  };

  return (
    <div className="admin-page">
      <h1>{t.evTitle}</h1>
      <Notice kind="info">{t.evIntro}</Notice>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {note ? <Notice kind="success">{note}</Notice> : null}
      {canEdit ? (
        <div className="actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setSelected(null);
              setForm(blank());
            }}
          >
            {t.evNew}
          </button>
        </div>
      ) : null}
      {form ? (
        <section className="card stack stock-panel" aria-label={current ? t.evEdit : t.evNew}>
          <h2>{current ? t.evEdit : t.evNew}</h2>
          <div className="form-grid">
            <Field id="ev-name" label={t.evName}>
              <input
                id="ev-name"
                className="field"
                value={form.name}
                maxLength={80}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field id="ev-kind" label={t.evKind}>
              <select
                id="ev-kind"
                className="field"
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as EventKind })}
              >
                {EVENT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {tx(t, `evKind_${k}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field id="ev-date" label={t.evDate}>
              <input
                id="ev-date"
                type="date"
                className="field"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
              />
            </Field>
            <Field id="ev-price" label={t.evPricePerHead}>
              <input
                id="ev-price"
                className="field tabular"
                inputMode="decimal"
                value={form.price}
                onChange={(e) => setForm({ ...form, price: e.target.value })}
              />
            </Field>
            <Field id="ev-seats" label={t.evSeats}>
              <input
                id="ev-seats"
                className="field tabular"
                inputMode="numeric"
                value={form.seats}
                onChange={(e) => setForm({ ...form, seats: e.target.value })}
              />
            </Field>
            <Field id="ev-guests" label={t.evGuests}>
              <input
                id="ev-guests"
                className="field tabular"
                inputMode="numeric"
                value={form.guests}
                onChange={(e) => setForm({ ...form, guests: e.target.value })}
              />
            </Field>
            <Field id="ev-est" label={t.evEstPerHead}>
              <input
                id="ev-est"
                className="field tabular"
                inputMode="decimal"
                value={form.estHead}
                onChange={(e) => setForm({ ...form, estHead: e.target.value })}
              />
            </Field>
            <Field id="ev-budget" label={t.evBudget}>
              <input
                id="ev-budget"
                className="field tabular"
                inputMode="decimal"
                value={form.budget}
                onChange={(e) => setForm({ ...form, budget: e.target.value })}
              />
            </Field>
            <Field id="ev-status" label={t.evStatus}>
              <select
                id="ev-status"
                className="field"
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as EventStatus })}
              >
                {EVENT_STATUSES.map((k) => (
                  <option key={k} value={k}>
                    {tx(t, `evStatus_${k}`)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field id="ev-note" label={t.evNote}>
            <input
              id="ev-note"
              className="field"
              value={form.note}
              maxLength={500}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
            />
          </Field>
          <div className="actions">
            <AsyncButton onClick={saveEvent}>{t.evSave}</AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setForm(null)}>
              {t.evClose}
            </button>
          </div>
        </section>
      ) : null}
      {list.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {list.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {list.status === 'ready' && events.length === 0 ? <p className="muted">{t.evNone}</p> : null}
      {events.length > 0 ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t.evDate}</th>
                <th>{t.evName}</th>
                <th>{t.evKind}</th>
                <th>{t.evSeats}</th>
                <th>{t.evStatus}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id} className={e.id === selected ? 'stock-active' : undefined}>
                  <td>{e.date}</td>
                  <td>{e.name}</td>
                  <td>{tx(t, `evKind_${e.kind}`)}</td>
                  <td className="tabular">
                    {e.guestsActual ?? '—'} / {e.seatsPlanned}
                  </td>
                  <td>{tx(t, `evStatus_${e.status}`)}</td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      aria-expanded={e.id === selected}
                      onClick={() => {
                        setForm(null);
                        setSelected(e.id === selected ? null : e.id);
                      }}
                    >
                      {t.evOpen}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {current ? (
        <EventDetail
          key={current.id}
          ctx={ctx}
          ev={current}
          storeId={storeId}
          canEdit={canEdit}
          money={fmtMoney}
          lang={lang}
          onEdit={() => setForm(toForm(current))}
          onChanged={() => {
            ok();
            list.reload();
          }}
          onCopied={(id) => {
            ok();
            setSelected(id);
            list.reload();
          }}
          fail={fail}
        />
      ) : null}
    </div>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="form-row">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {children}
    </div>
  );
}

type DetailProps = {
  ctx: PageContext;
  ev: EventRow;
  storeId: string;
  canEdit: boolean;
  money: (n: number) => string;
  lang: string;
  onEdit: () => void;
  onChanged: () => void;
  onCopied: (id: string) => void;
  fail: (code?: string) => void;
};

function EventDetail({
  ctx,
  ev,
  storeId,
  canEdit,
  money,
  lang,
  onEdit,
  onChanged,
  onCopied,
  fail,
}: DetailProps) {
  const { t } = useI18n();
  const [tick, setTick] = useState(0);
  const refresh = () => {
    setTick((n) => n + 1);
    onChanged();
  };
  const data = useRemote(async () => {
    const [items, costs, rep, menu, stock] = await Promise.all([
      ctx.client.from('event_items').select('*').eq('event_id', ev.id),
      ctx.client.from('event_costs').select('*').eq('event_id', ev.id),
      ctx.client.rpc('event_report', { p: { event_id: ev.id } }),
      ctx.client
        .from('menu_items')
        .select('id, name')
        .eq('store_id', storeId)
        .is('deleted_at', null)
        .order('created_at'),
      ctx.client
        .from('stock_items')
        .select('id, name, unit')
        .eq('store_id', storeId)
        .is('deleted_at', null)
        .order('created_at'),
    ]);
    if (items.error || costs.error || rep.error) throw new Error('load');
    return {
      items: parseEventItems(items.data),
      costs: parseEventCosts(costs.data),
      report: parseEventReport(rep.data),
      menu: (menu.data ?? []) as Named[],
      stock: (stock.data ?? []) as (Named & { unit: string })[],
    };
  }, `event:${ev.id}:${tick}`);
  const d = data.data;
  const rep = d?.report ?? null;
  const [line, setLine] = useState({
    course: '',
    name: '',
    menuItemId: '',
    portions: '',
    cost: '',
  });
  const [cost, setCost] = useState({ kind: 'chef_fee' as EventCostKind, name: '', amount: '' });
  const [stockLine, setStockLine] = useState({
    itemId: '',
    qty: '',
    kind: 'issue' as 'issue' | 'return',
  });
  const [bill, setBill] = useState('');
  const [copyDate, setCopyDate] = useState('');
  const [round, setRound] = useState<{
    heads: string;
    lines: {
      menuItemId: string;
      name: string;
      unit: RoundUnit;
      produced: string;
      left: string;
      reusable: boolean;
    }[];
  }>({
    heads: '',
    lines: [{ menuItemId: '', name: '', unit: 'portion', produced: '', left: '', reusable: false }],
  });
  const [problem, setProblem] = useState<string | null>(null);

  const addLine = async () => {
    const portions = line.portions.trim() === '' ? null : int(line.portions);
    const c = line.cost.trim() === '' ? null : parsePriceInput(line.cost);
    const mi = d?.menu.find((m) => m.id === line.menuItemId);
    const name = line.name.trim() || (mi ? label(mi.name, 'th') : '');
    if (
      !name ||
      (line.portions.trim() !== '' && portions === null) ||
      (line.cost.trim() !== '' && c === null)
    )
      return setProblem(t.err_invalid_input);
    const r = await ctx.client.from('event_items').insert({
      event_id: ev.id,
      org_id: ctx.orgId,
      store_id: storeId,
      course: line.course.trim() || null,
      name,
      menu_item_id: line.menuItemId || null,
      portions,
      cost_total: c,
      sort: (d?.items.length ?? 0) + 1,
    });
    if (r.error) return fail(r.error.code);
    setProblem(null);
    setLine({ course: '', name: '', menuItemId: '', portions: '', cost: '' });
    refresh();
  };
  const addCost = async () => {
    const a = parsePriceInput(cost.amount);
    if (!cost.name.trim() || a === null) return setProblem(t.err_invalid_input);
    const r = await ctx.client.from('event_costs').insert({
      event_id: ev.id,
      org_id: ctx.orgId,
      store_id: storeId,
      kind: cost.kind,
      name: cost.name.trim(),
      amount: a,
    });
    if (r.error) return fail(r.error.code);
    setProblem(null);
    setCost({ kind: 'chef_fee', name: '', amount: '' });
    refresh();
  };
  const remove = async (table: 'event_items' | 'event_costs', id: string) => {
    const r = await ctx.client.from(table).delete().eq('id', id);
    if (r.error) return fail(r.error.code);
    refresh();
  };
  const moveStock = async () => {
    const q = /^\d{1,9}$/.test(stockLine.qty.trim()) ? Number(stockLine.qty) : 0;
    if (!stockLine.itemId || q < 1) return setProblem(t.err_invalid_input);
    const r = await ctx.client.rpc('event_stock', {
      p: {
        event_id: ev.id,
        kind: stockLine.kind,
        client_id: crypto.randomUUID(),
        lines: [{ item_id: stockLine.itemId, qty: q }],
      },
    });
    if (r.error)
      return r.error.code === '23514' ? setProblem(t.evReturnTooMuch) : fail(r.error.code);
    setProblem(null);
    setStockLine({ itemId: '', qty: '', kind: stockLine.kind });
    refresh();
  };
  const tagBill = async () => {
    const no = bill.trim().toUpperCase();
    if (!no) return;
    const o = await ctx.client
      .from('orders')
      .select('id')
      .eq('store_id', storeId)
      .eq('number', no)
      .gte('business_date', shiftDate(ev.date, -1))
      .lte('business_date', shiftDate(ev.date, 1))
      .limit(1);
    const id = (o.data as { id: string }[] | null)?.[0]?.id;
    if (!id) return setProblem(fmt(t.evBillNotFound, { no }));
    const r = await ctx.client.rpc('set_order_event', { p: { order_id: id, event_id: ev.id } });
    if (r.error) return fail(r.error.code);
    setProblem(null);
    setBill('');
    refresh();
  };
  const saveRound = async () => {
    const heads = int(round.heads);
    const lines = round.lines
      .filter((l) => l.menuItemId || l.name.trim())
      .map((l) => ({
        menu_item_id: l.menuItemId || null,
        name: l.name.trim() || null,
        unit: l.unit,
        produced: int(l.produced),
        left_over: l.left.trim() === '' ? 0 : int(l.left),
        reusable: l.reusable,
      }));
    if (
      heads === null ||
      lines.length === 0 ||
      lines.some((l) => l.produced === null || l.left_over === null)
    )
      return setProblem(t.err_invalid_input);
    if (lines.some((l) => (l.left_over ?? 0) > (l.produced ?? 0)))
      return setProblem(t.evLeftTooMuch);
    const next = rep?.nextRound ?? 1;
    const r = await ctx.client.rpc('record_event_round', {
      p: { event_id: ev.id, round_no: next, heads, lines },
    });
    if (r.error) return fail(r.error.code);
    setProblem(null);
    setRound({
      heads: '',
      lines: [
        { menuItemId: '', name: '', unit: 'portion', produced: '', left: '', reusable: false },
      ],
    });
    refresh();
  };
  const copy = async () => {
    if (!copyDate) return setProblem(t.err_invalid_input);
    const r = await ctx.client.rpc('copy_event', { p: { event_id: ev.id, date: copyDate } });
    if (r.error) return fail(r.error.code);
    const id = (r.data as { id?: string } | null)?.id;
    if (id) onCopied(id);
  };

  return (
    <section className="card stack stock-panel" aria-label={ev.name}>
      <div className="member-head">
        <h2>{ev.name}</h2>
        {canEdit ? (
          <button type="button" className="btn btn-secondary" onClick={onEdit}>
            {t.evEdit}
          </button>
        ) : null}
      </div>
      {problem ? (
        <p className="alert alert-error" role="alert">
          {problem}
        </p>
      ) : null}
      {data.status === 'loading' && !d ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {rep ? (
        <>
          {rep.incomplete ? (
            <Notice kind="warning">
              {rep.level === 'none'
                ? t.evNoCost
                : fmt(t.evIncomplete, { names: rep.missing.join(', ') })}
            </Notice>
          ) : null}
          <dl className="summary-list">
            <div>
              <dt>{t.evRevenue}</dt>
              <dd className="tabular">
                {money(rep.revenue)}{' '}
                <span className="muted">
                  {rep.revenueSource === 'bills'
                    ? fmt(t.evBillsN, { n: rep.bills })
                    : t.evRevenuePlanned}
                </span>
              </dd>
            </div>
            <div>
              <dt>{t.evGuests}</dt>
              <dd className="tabular">{String(rep.guests)}</dd>
            </div>
            <div>
              <dt>{t.evFoodCost}</dt>
              <dd className="tabular">
                {money(rep.foodCost)} <span className="badge">{tx(t, `evLevel_${rep.level}`)}</span>
              </dd>
            </div>
            {rep.foodActual !== null ? (
              <div>
                <dt>{t.evFoodPlanned}</dt>
                <dd className="tabular">{money(rep.foodPlanned)}</dd>
              </div>
            ) : null}
            <div>
              <dt>{t.evOtherCosts}</dt>
              <dd className="tabular">{money(rep.otherCosts)}</dd>
            </div>
            <div>
              <dt>{t.evProfit}</dt>
              <dd className="tabular">
                <strong>{money(rep.profit)}</strong>{' '}
                <span className="muted">
                  {rep.costBps === null ? '' : fmt(t.evCostPct, { pct: bpsToPct(rep.costBps) })}
                </span>
              </dd>
            </div>
            <div>
              <dt>{t.evPerGuest}</dt>
              <dd className="tabular">{rep.perGuest === null ? '—' : money(rep.perGuest)}</dd>
            </div>
            {rep.budgetLeft !== null ? (
              <div>
                <dt>{t.evBudgetLeft}</dt>
                <dd className="tabular">{money(rep.budgetLeft)}</dd>
              </div>
            ) : null}
          </dl>
        </>
      ) : null}

      <h3>{t.evMenu}</h3>
      {d && d.items.length > 0 ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t.evCourse}</th>
                <th>{t.evDish}</th>
                <th>{t.evPortions}</th>
                <th>{t.evLineCost}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {d.items.map((i) => {
                const r = rep?.items.find((x) => x.id === i.id);
                return (
                  <tr key={i.id}>
                    <td>{i.course ?? '—'}</td>
                    <td>{i.name}</td>
                    <td className="tabular">{r?.portions ?? i.portions ?? '—'}</td>
                    <td className="tabular">
                      {r?.cost === null || r?.cost === undefined ? (
                        <span className="badge">{t.evNoLineCost}</span>
                      ) : (
                        <>
                          {money(r.cost)}{' '}
                          <span className="muted">{tx(t, `evSource_${r.source ?? 'typed'}`)}</span>
                        </>
                      )}
                    </td>
                    <td>
                      {canEdit ? (
                        <AsyncButton
                          variant="secondary"
                          onClick={() => remove('event_items', i.id)}
                        >
                          {t.evRemove}
                        </AsyncButton>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">{t.evMenuEmpty}</p>
      )}
      {canEdit && d ? (
        <div className="form-grid">
          <Field id="evl-course" label={t.evCourse}>
            <input
              id="evl-course"
              className="field"
              maxLength={40}
              value={line.course}
              onChange={(e) => setLine({ ...line, course: e.target.value })}
            />
          </Field>
          <Field id="evl-menu" label={t.evFromMenu}>
            <select
              id="evl-menu"
              className="field"
              value={line.menuItemId}
              onChange={(e) => setLine({ ...line, menuItemId: e.target.value })}
            >
              <option value="">—</option>
              {d.menu.map((m) => (
                <option key={m.id} value={m.id}>
                  {label(m.name, lang)}
                </option>
              ))}
            </select>
          </Field>
          <Field id="evl-name" label={t.evDish}>
            <input
              id="evl-name"
              className="field"
              maxLength={80}
              value={line.name}
              onChange={(e) => setLine({ ...line, name: e.target.value })}
            />
          </Field>
          <Field id="evl-portions" label={t.evPortionsHint}>
            <input
              id="evl-portions"
              className="field tabular"
              inputMode="numeric"
              value={line.portions}
              onChange={(e) => setLine({ ...line, portions: e.target.value })}
            />
          </Field>
          <Field id="evl-cost" label={t.evTypedCost}>
            <input
              id="evl-cost"
              className="field tabular"
              inputMode="decimal"
              value={line.cost}
              onChange={(e) => setLine({ ...line, cost: e.target.value })}
            />
          </Field>
          <div className="form-row">
            <AsyncButton onClick={addLine}>{t.evAddDish}</AsyncButton>
          </div>
        </div>
      ) : null}
      {canEdit && d ? (
        <EventMenuAiDraft
          ctx={ctx}
          ev={ev}
          storeId={storeId}
          menu={d.menu}
          nextSort={d.items.length + 1}
          onSaved={refresh}
        />
      ) : null}

      <h3>{t.evOtherCosts}</h3>
      {d && d.costs.length > 0 ? (
        <ul className="plain-list">
          {d.costs.map((c) => (
            <li key={c.id} className="member-head">
              <span>
                {tx(t, `evCost_${c.kind}`)} · {c.name}
              </span>
              <span className="tabular">{money(c.amount)}</span>
              {canEdit ? (
                <AsyncButton variant="secondary" onClick={() => remove('event_costs', c.id)}>
                  {t.evRemove}
                </AsyncButton>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {canEdit ? (
        <div className="form-grid">
          <Field id="evc-kind" label={t.evCostKind}>
            <select
              id="evc-kind"
              className="field"
              value={cost.kind}
              onChange={(e) => setCost({ ...cost, kind: e.target.value as EventCostKind })}
            >
              {EVENT_COST_KINDS.map((k) => (
                <option key={k} value={k}>
                  {tx(t, `evCost_${k}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field id="evc-name" label={t.evCostName}>
            <input
              id="evc-name"
              className="field"
              maxLength={80}
              value={cost.name}
              onChange={(e) => setCost({ ...cost, name: e.target.value })}
            />
          </Field>
          <Field id="evc-amount" label={t.evCostAmount}>
            <input
              id="evc-amount"
              className="field tabular"
              inputMode="decimal"
              value={cost.amount}
              onChange={(e) => setCost({ ...cost, amount: e.target.value })}
            />
          </Field>
          <div className="form-row">
            <AsyncButton onClick={addCost}>{t.evAddCost}</AsyncButton>
          </div>
        </div>
      ) : null}

      {canEdit && d ? (
        <>
          <h3>{t.evStock}</h3>
          <p className="muted">{t.evStockHint}</p>
          <div className="form-grid">
            <Field id="evs-kind" label={t.evStockKind}>
              <select
                id="evs-kind"
                className="field"
                value={stockLine.kind}
                onChange={(e) =>
                  setStockLine({ ...stockLine, kind: e.target.value as 'issue' | 'return' })
                }
              >
                <option value="issue">{t.evIssue}</option>
                <option value="return">{t.evReturn}</option>
              </select>
            </Field>
            <Field id="evs-item" label={t.evStockItem}>
              <select
                id="evs-item"
                className="field"
                value={stockLine.itemId}
                onChange={(e) => setStockLine({ ...stockLine, itemId: e.target.value })}
              >
                <option value="">—</option>
                {d.stock.map((s) => (
                  <option key={s.id} value={s.id}>
                    {label(s.name, lang)} ({s.unit})
                  </option>
                ))}
              </select>
            </Field>
            <Field id="evs-qty" label={t.evStockQty}>
              <input
                id="evs-qty"
                className="field tabular"
                inputMode="numeric"
                value={stockLine.qty}
                onChange={(e) => setStockLine({ ...stockLine, qty: e.target.value })}
              />
            </Field>
            <div className="form-row">
              <AsyncButton onClick={moveStock}>{t.evStockSave}</AsyncButton>
            </div>
          </div>
        </>
      ) : null}

      {ctx.isOwner || ctx.permissions.includes('order.create') ? (
        <>
          <h3>{t.evBills}</h3>
          <p className="muted">{t.evBillsHint}</p>
          <div className="form-grid">
            <Field id="evb-no" label={t.evBillNo}>
              <input
                id="evb-no"
                className="field"
                value={bill}
                maxLength={20}
                onChange={(e) => setBill(e.target.value)}
              />
            </Field>
            <div className="form-row">
              <AsyncButton onClick={tagBill}>{t.evTagBill}</AsyncButton>
            </div>
          </div>
        </>
      ) : null}

      <EventSlotPanel ctx={ctx} ev={ev} canEdit={canEdit} onChanged={refresh} />

      {ev.kind === 'buffet' || (rep?.rounds.length ?? 0) > 0 ? (
        <>
          <h3>{t.evRounds}</h3>
          <p className="muted">{t.evRoundsHint}</p>
          {rep && rep.rounds.length > 0 ? (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t.evDish}</th>
                    <th>{t.evProduced}</th>
                    <th>{t.evLeft}</th>
                    <th>{t.evPerHead}</th>
                    <th>{t.evWaste}</th>
                    <th>{t.evNextTime}</th>
                  </tr>
                </thead>
                <tbody>
                  {rep.rounds.map((r) => {
                    const next = suggestNextQuantity(r, ev.seatsPlanned);
                    return (
                      <tr key={`${r.name}|${r.unit}`}>
                        <td>{r.name}</td>
                        <td className="tabular">
                          {r.produced} {tx(t, `evUnit_${r.unit}`)}
                        </td>
                        <td className="tabular">{r.leftOver}</td>
                        <td className="tabular">
                          {r.perHeadMilli === null ? '—' : milliText(r.perHeadMilli)}
                        </td>
                        <td className="tabular">
                          {r.wasteBps === null ? '—' : `${bpsToPct(r.wasteBps)} %`}
                        </td>
                        <td className="tabular">
                          {next === null
                            ? '—'
                            : fmt(t.evNextFor, {
                                n: next,
                                unit: tx(t, `evUnit_${r.unit}`),
                                guests: ev.seatsPlanned,
                              })}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
          {canEdit && d ? (
            <div className="stack">
              <Field id="evr-heads" label={t.evHeads}>
                <input
                  id="evr-heads"
                  className="field tabular"
                  inputMode="numeric"
                  value={round.heads}
                  onChange={(e) => setRound({ ...round, heads: e.target.value })}
                />
              </Field>
              {round.lines.map((l, i) => {
                const set = (patch: Partial<typeof l>) =>
                  setRound({
                    ...round,
                    lines: round.lines.map((x, j) => (j === i ? { ...x, ...patch } : x)),
                  });
                return (
                  <div key={i} className="form-grid">
                    <Field id={`evr-menu-${i}`} label={t.evFromMenu}>
                      <select
                        id={`evr-menu-${i}`}
                        className="field"
                        value={l.menuItemId}
                        onChange={(e) => set({ menuItemId: e.target.value })}
                      >
                        <option value="">—</option>
                        {d.menu.map((m) => (
                          <option key={m.id} value={m.id}>
                            {label(m.name, lang)}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field id={`evr-name-${i}`} label={t.evDish}>
                      <input
                        id={`evr-name-${i}`}
                        className="field"
                        maxLength={80}
                        value={l.name}
                        onChange={(e) => set({ name: e.target.value })}
                      />
                    </Field>
                    <Field id={`evr-unit-${i}`} label={t.evUnit}>
                      <select
                        id={`evr-unit-${i}`}
                        className="field"
                        value={l.unit}
                        onChange={(e) => set({ unit: e.target.value as RoundUnit })}
                      >
                        {ROUND_UNITS.map((u) => (
                          <option key={u} value={u}>
                            {tx(t, `evUnit_${u}`)}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field id={`evr-prod-${i}`} label={t.evProduced}>
                      <input
                        id={`evr-prod-${i}`}
                        className="field tabular"
                        inputMode="numeric"
                        value={l.produced}
                        onChange={(e) => set({ produced: e.target.value })}
                      />
                    </Field>
                    <Field id={`evr-left-${i}`} label={t.evLeft}>
                      <input
                        id={`evr-left-${i}`}
                        className="field tabular"
                        inputMode="numeric"
                        value={l.left}
                        onChange={(e) => set({ left: e.target.value })}
                      />
                    </Field>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={l.reusable}
                        onChange={(e) => set({ reusable: e.target.checked })}
                      />{' '}
                      {t.evReusable}
                    </label>
                  </div>
                );
              })}
              <div className="actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={round.lines.length >= 40}
                  onClick={() =>
                    setRound({
                      ...round,
                      lines: [
                        ...round.lines,
                        {
                          menuItemId: '',
                          name: '',
                          unit: 'portion',
                          produced: '',
                          left: '',
                          reusable: false,
                        },
                      ],
                    })
                  }
                >
                  {t.evAddRoundLine}
                </button>
                <AsyncButton onClick={saveRound}>{t.evSaveRound}</AsyncButton>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {canEdit ? (
        <>
          <h3>{t.evCopy}</h3>
          <div className="form-grid">
            <Field id="evcp-date" label={t.evCopyDate}>
              <input
                id="evcp-date"
                type="date"
                className="field"
                value={copyDate}
                onChange={(e) => setCopyDate(e.target.value)}
              />
            </Field>
            <div className="form-row">
              <AsyncButton variant="secondary" onClick={copy}>
                {t.evCopyButton}
              </AsyncButton>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}

const shiftDate = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** 1,700 thousandths → "1.70" (integer maths: no floating-point rounding). */
const milliText = (m: number) => {
  const hundredths = Math.round(m / 10);
  return `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, '0')}`;
};
