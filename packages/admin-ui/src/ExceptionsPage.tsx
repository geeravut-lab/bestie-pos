import { useState } from 'react';
import {
  exceptionsCsv,
  formatTHB,
  parseCompsReport,
  parseExceptionThresholds,
  parseExceptions,
  parsePriceInput,
  priceInputValue,
  thresholdsPayload,
} from '@bestie/core';
import type { ExceptionFlag, ExceptionThresholds } from '@bestie/core';
import { errorText, formatDateTime, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { bpsToPct, pctToBps } from './StockLots';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

type Tab = 'people' | 'comps' | 'thresholds';
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
const shiftDay = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Exceptions per person (and per closed shift), the comps report and the shop's thresholds (restaurant ops round 3). */
export function ExceptionsPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(n, locale);
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const canSee =
    ctx.isOwner ||
    ctx.permissions.includes('report.view') ||
    ctx.permissions.includes('staff.manage');
  const canEdit = ctx.isOwner || ctx.permissions.includes('staff.manage');
  const [tab, setTab] = useState<Tab>('people');
  const day = today();
  const [from, setFrom] = useState(shiftDay(day, -6));
  const [to, setTo] = useState(day);
  if (!canSee || !storeId)
    return (
      <div className="admin-page">
        <Notice kind="error">{errorText('err_forbidden', t)}</Notice>
      </div>
    );
  return (
    <div className="admin-page">
      <h1>{t.excTitle}</h1>
      <Notice kind="info">{t.excIntro}</Notice>
      <div className="actions">
        <button type="button" className="btn btn-secondary" onClick={() => ctx.navigate('/pnl')}>
          {t.pnlLink}
        </button>
      </div>
      <div className="tabs" role="tablist">
        {(['people', 'comps', 'thresholds'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            className="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
          >
            {tx(t, `excTab_${k}`)}
          </button>
        ))}
      </div>
      {tab !== 'thresholds' ? (
        <div className="filters">
          <div className="form-row">
            <label className="label" htmlFor="ex-from">
              {t.pnlFrom}
            </label>
            <input
              id="ex-from"
              type="date"
              className="field"
              value={from}
              max={to}
              onChange={(e) => e.target.value && setFrom(e.target.value)}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="ex-to">
              {t.pnlTo}
            </label>
            <input
              id="ex-to"
              type="date"
              className="field"
              value={to}
              min={from}
              max={day}
              onChange={(e) => e.target.value && setTo(e.target.value)}
            />
          </div>
        </div>
      ) : null}
      {tab === 'people' ? (
        <PeopleTab ctx={ctx} storeId={storeId} from={from} to={to} money={money} />
      ) : null}
      {tab === 'comps' ? (
        <CompsTab ctx={ctx} storeId={storeId} from={from} to={to} money={money} />
      ) : null}
      {tab === 'thresholds' ? (
        <ThresholdsTab ctx={ctx} storeId={storeId} canEdit={canEdit} money={money} />
      ) : null}
    </div>
  );
}

type TabProps = {
  ctx: PageContext;
  storeId: string;
  from: string;
  to: string;
  money: (n: number) => string;
};

function PeopleTab({ ctx, storeId, from, to, money }: TabProps) {
  const { t, lang } = useI18n();
  const [shiftId, setShiftId] = useState('');
  const [exportError, setExportError] = useState<ErrorKey | null>(null);
  const shifts = useRemote(async () => {
    const r = await ctx.client
      .from('shifts')
      .select('id, opened_at, closed_at')
      .eq('store_id', storeId)
      .eq('status', 'closed')
      .gte('closed_at', `${from}T00:00:00+07:00`)
      .lte('closed_at', `${to}T23:59:59+07:00`)
      .order('closed_at', { ascending: false })
      .limit(60);
    if (r.error) return [];
    return (Array.isArray(r.data) ? r.data : []) as {
      id: string;
      opened_at: string;
      closed_at: string;
    }[];
  }, `${storeId}:${from}:${to}`);
  const data = useRemote(async () => {
    const p = shiftId ? { store_id: storeId, shift_id: shiftId } : { store_id: storeId, from, to };
    const r = await ctx.client.rpc('exceptions_report', { p });
    if (r.error) throw new Error('load');
    return parseExceptions(r.data);
  }, `${storeId}:${from}:${to}:${shiftId}`);
  const rep = data.data;
  const flag = (f: ExceptionFlag) => tx(t, `excFlag_${f}`);
  const download = async () => {
    if (!rep) return;
    setExportError(null);
    const csv = exceptionsCsv(
      rep.rows,
      [
        t.excPerson,
        t.excBills,
        t.excSales,
        t.excVoids,
        t.excVoidsValue,
        t.excDiscounts,
        t.excDiscountsValue,
        t.excComps,
        t.excCompsValue,
        t.excOffmenu,
        t.excDrawer,
        t.excReturns,
        t.excReturnsValue,
        t.excVariance,
        t.excApprovals,
        t.excFlags,
      ],
      { unknown: t.excUnknown, flag },
    );
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `exceptions-${shiftId ? `shift-${shiftId.slice(0, 8)}` : `${from}_${to}`}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    const { error } = await ctx.client.rpc('write_audit', {
      p_org: ctx.orgId,
      p_store: storeId,
      p_action: 'export.report',
      p_entity: 'exceptions_report',
      p_entity_id: shiftId || null,
      p_detail: shiftId ? { shift: shiftId } : { from, to },
    });
    if (error) setExportError('err_load_failed');
  };
  const count = (n: number, value?: number) =>
    n === 0 ? '—' : value === undefined ? String(n) : `${n} · ${money(value)}`;
  return (
    <>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="ex-shift">
            {t.excShift}
          </label>
          <select
            id="ex-shift"
            className="field"
            value={shiftId}
            onChange={(e) => setShiftId(e.target.value)}
          >
            <option value="">{t.excShiftAll}</option>
            {(shifts.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {formatDateTime(lang, s.opened_at)} – {formatDateTime(lang, s.closed_at)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="muted">{t.excWho}</p>
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {exportError ? <Notice kind="error">{errorText(exportError, t)}</Notice> : null}
      {rep && rep.rows.length === 0 ? <p className="muted">{t.excNone}</p> : null}
      {rep && rep.rows.length > 0 ? (
        <>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t.excPerson}</th>
                  <th>{t.excBills}</th>
                  <th>{t.excVoids}</th>
                  <th>{t.excDiscounts}</th>
                  <th>{t.excComps}</th>
                  <th>{t.excOffmenu}</th>
                  <th>{t.excDrawer}</th>
                  <th>{t.excReturns}</th>
                  <th>{t.excVariance}</th>
                  <th>{t.excApprovals}</th>
                  <th>{t.excFlags}</th>
                </tr>
              </thead>
              <tbody>
                {rep.rows.map((r) => (
                  <tr
                    key={r.staffId ?? 'unknown'}
                    className={r.flags.length > 0 ? 'is-flagged' : ''}
                  >
                    <td>{r.name ?? t.excUnknown}</td>
                    <td className="tabular">{count(r.bills, r.sales)}</td>
                    <td className="tabular">
                      {count(r.voidLines + r.voidBills, r.voidLinesValue + r.voidBillsValue)}
                    </td>
                    <td className="tabular">{count(r.discounts, r.discountsValue)}</td>
                    <td className="tabular">{count(r.comps, r.compsValue)}</td>
                    <td className="tabular">{count(r.offmenu, r.offmenuValue)}</td>
                    <td className="tabular">{count(r.drawer)}</td>
                    <td className="tabular">{count(r.returns, r.returnsValue)}</td>
                    <td className="tabular">{r.shifts === 0 ? '—' : money(r.varianceNet)}</td>
                    <td className="tabular">{count(r.approvals)}</td>
                    <td>
                      {r.flags.map((f) => (
                        <span key={f} className="badge">
                          {flag(f)}
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="actions">
            <AsyncButton variant="secondary" onClick={download}>
              {t.excCsv}
            </AsyncButton>
          </div>
        </>
      ) : null}
    </>
  );
}

function CompsTab({ ctx, storeId, from, to, money }: TabProps) {
  const { t, lang } = useI18n();
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('comps_report', { p: { store_id: storeId, from, to } });
    if (r.error) throw new Error('load');
    return parseCompsReport(r.data);
  }, `${storeId}:${from}:${to}`);
  const rep = data.data;
  if (data.status === 'loading')
    return (
      <p className="sso-working" role="status">
        <Spinner /> {t.loading}
      </p>
    );
  if (data.status === 'error' || !rep) return <Notice kind="error">{t.err_load_failed}</Notice>;
  return (
    <>
      <p className="muted">{t.compsHint}</p>
      <dl className="summary-list">
        <div>
          <dt>{t.compsCount}</dt>
          <dd className="tabular">{String(rep.totals.comps)}</dd>
        </div>
        <div>
          <dt>{t.compsMenuValue}</dt>
          <dd className="tabular">{money(rep.totals.menuValue)}</dd>
        </div>
        <div>
          <dt>{t.compsCost}</dt>
          <dd className="tabular">{money(rep.totals.cost)}</dd>
        </div>
      </dl>
      {rep.comps.length === 0 ? <p className="muted">{t.compsNone}</p> : null}
      {rep.byReason.length > 0 ? (
        <section aria-labelledby="comps-reason">
          <h2 id="comps-reason">{t.compsByReason}</h2>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t.compReason}</th>
                  <th>{t.compsCount}</th>
                  <th>{t.compsMenuValue}</th>
                  <th>{t.compsCost}</th>
                </tr>
              </thead>
              <tbody>
                {rep.byReason.map((r) => (
                  <tr key={r.reason}>
                    <td>{tx(t, `compReason_${r.reason}`)}</td>
                    <td className="tabular">{r.comps}</td>
                    <td className="tabular">{money(r.menuValue)}</td>
                    <td className="tabular">{money(r.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {rep.byApprover.length > 0 ? (
        <section aria-labelledby="comps-approver">
          <h2 id="comps-approver">{t.compsByApprover}</h2>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t.compsApprovedBy}</th>
                  <th>{t.compsCount}</th>
                  <th>{t.compsMenuValue}</th>
                </tr>
              </thead>
              <tbody>
                {rep.byApprover.map((r) => (
                  <tr key={r.staffId}>
                    <td>{r.name}</td>
                    <td className="tabular">{r.comps}</td>
                    <td className="tabular">{money(r.menuValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {rep.comps.length > 0 ? (
        <section aria-labelledby="comps-list">
          <h2 id="comps-list">{t.compsList}</h2>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t.compsWhen}</th>
                  <th>{t.compsBill}</th>
                  <th>{t.compReason}</th>
                  <th>{t.compGuest}</th>
                  <th>{t.compPurpose}</th>
                  <th>{t.compsAskedBy}</th>
                  <th>{t.compsApprovedBy}</th>
                  <th>{t.compsMenuValue}</th>
                  <th>{t.compsCost}</th>
                </tr>
              </thead>
              <tbody>
                {rep.comps.map((c) => (
                  <tr key={c.id}>
                    <td>{formatDateTime(lang, c.at)}</td>
                    <td>
                      {c.number}
                      {c.paid ? null : <span className="badge">{t.compsUnpaid}</span>}
                    </td>
                    <td>{tx(t, `compReason_${c.reason}`)}</td>
                    <td>{c.guestName ?? '—'}</td>
                    <td>{c.purpose ?? '—'}</td>
                    <td>{c.requestedBy ?? '—'}</td>
                    <td>{c.approvedBy ?? '—'}</td>
                    <td className="tabular">{money(c.menuValue)}</td>
                    <td className="tabular">{c.paid ? money(c.cost) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}

const THRESHOLD_KEYS = [
  'voidRateBps',
  'discountBps',
  'compBps',
  'returnBps',
  'offmenuMax',
  'drawerMax',
  'varianceMax',
] as const;
type ThresholdKey = (typeof THRESHOLD_KEYS)[number];
const isPct = (k: ThresholdKey) =>
  k === 'voidRateBps' || k === 'discountBps' || k === 'compBps' || k === 'returnBps';

function ThresholdsTab({
  ctx,
  storeId,
  canEdit,
  money,
}: {
  ctx: PageContext;
  storeId: string;
  canEdit: boolean;
  money: (n: number) => string;
}) {
  const { t } = useI18n();
  const [form, setForm] = useState<Record<ThresholdKey, string> | null>(null);
  const [problem, setProblem] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('exception_settings', { p_store: storeId });
    if (r.error) throw new Error('load');
    return parseExceptionThresholds(r.data);
  }, storeId);
  const toText = (s: ExceptionThresholds): Record<ThresholdKey, string> =>
    Object.fromEntries(
      THRESHOLD_KEYS.map((k) => {
        const v = s[k];
        if (v === null) return [k, ''];
        if (k === 'varianceMax') return [k, priceInputValue(v)];
        return [k, isPct(k) ? bpsToPct(v) : String(v)];
      }),
    ) as Record<ThresholdKey, string>;
  if (data.status === 'loading' && !data.data)
    return (
      <p className="sso-working" role="status">
        <Spinner /> {t.loading}
      </p>
    );
  if (!data.data) return <Notice kind="error">{t.err_load_failed}</Notice>;
  const f = form ?? toText(data.data);
  const save = async () => {
    setProblem(false);
    setNote(null);
    setError(null);
    const out: Partial<ExceptionThresholds> = {};
    for (const k of THRESHOLD_KEYS) {
      const raw = f[k].trim();
      if (raw === '') {
        out[k] = null;
        continue;
      }
      const v =
        k === 'varianceMax'
          ? parsePriceInput(raw)
          : isPct(k)
            ? pctToBps(raw)
            : /^\d{1,6}$/.test(raw)
              ? Number(raw)
              : null;
      if (v === null) return setProblem(true);
      out[k] = v;
    }
    const r = await ctx.client.rpc('save_exception_settings', {
      p: thresholdsPayload(storeId, out as ExceptionThresholds),
    });
    if (r.error) return setError(r.error.code === '42501' ? 'err_forbidden' : 'err_save_failed');
    setForm(null);
    data.reload();
    setNote(t.pnlSaved);
  };
  return (
    <form
      className="card admin-card auth-form"
      aria-label={t.excTab_thresholds}
      onSubmit={(e) => e.preventDefault()}
    >
      <p className="muted">{t.excThrHint}</p>
      {THRESHOLD_KEYS.map((k) => (
        <div className="form-row" key={k}>
          <label className="label" htmlFor={`ex-thr-${k}`}>
            {tx(t, `excThr_${k}`)}
          </label>
          <input
            id={`ex-thr-${k}`}
            className="field tabular"
            inputMode="decimal"
            disabled={!canEdit}
            placeholder={t.excThrOff}
            value={f[k]}
            onChange={(e) => setForm({ ...f, [k]: e.target.value })}
          />
        </div>
      ))}
      <p className="muted">
        {data.data.varianceMax === null
          ? t.excThrOff
          : `${t.excThr_varianceMax}: ${money(data.data.varianceMax)}`}
      </p>
      {problem ? <Notice kind="error">{t.pnlCheckFields}</Notice> : null}
      {note ? <Notice kind="success">{note}</Notice> : null}
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {canEdit ? <AsyncButton onClick={save}>{t.pnlSave}</AsyncButton> : null}
    </form>
  );
}
