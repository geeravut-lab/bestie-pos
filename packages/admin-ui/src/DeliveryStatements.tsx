import { useState } from 'react';
import {
  formatTHB,
  parseStatementCsv,
  parseStatementView,
  parseStatements,
  statementSummary,
  statementTotal,
} from '@bestie/core';
import type { DeliveryPlatform, StatementParse } from '@bestie/core';
import { fmt, formatDateTime, useI18n } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

/**
 * The platform's statement next to the shop's bills (migration 106): read the CSV, import it, see what matches, apply the
 * statement's promotion and fees to a bill, record the payout once. Needs payment.take + report.view (the database checks).
 */
export function DeliveryStatements({
  ctx,
  storeId,
  platforms,
  from,
  to,
  onChanged,
}: {
  ctx: PageContext;
  storeId: string;
  platforms: DeliveryPlatform[];
  from: string;
  to: string;
  onChanged: () => void;
}) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(n, locale);
  const [platformId, setPlatformId] = useState(platforms[0]?.id ?? '');
  const [reference, setReference] = useState('');
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<StatementParse | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const list = useRemote(async () => {
    const r = await ctx.client
      .from('delivery_statements')
      .select('id, platform_id, reference, period_from, period_to, payout_id, created_at')
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(20);
    if (r.error) throw new Error('load');
    return parseStatements(r.data);
  }, storeId);
  const view = useRemote(async () => {
    if (!openId) return null;
    const r = await ctx.client.rpc('delivery_statement_view', { p_id: openId });
    if (r.error) throw new Error('load');
    return parseStatementView(r.data);
  }, openId ?? '');

  const fail = (code?: string) =>
    setMsg({
      kind: 'error',
      text:
        code === '42501'
          ? t.err_forbidden
          : code === '23505'
            ? t.stmDup
            : code === '22023'
              ? t.stmNothingToPay
              : t.err_save_failed,
    });
  const pid = platformId || platforms[0]?.id || '';
  const nameOf = (id: string) => platforms.find((p) => p.id === id)?.name ?? '';

  const read = async () => {
    setMsg(null);
    const p = parseStatementCsv(text);
    setParsed(p);
    if (!p.columns.includes('ref') || !p.columns.includes('gross'))
      setMsg({ kind: 'error', text: t.stmNoColumns });
  };
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setText(await file.text());
    setParsed(null);
  };
  const doImport = async () => {
    if (!parsed || parsed.lines.length === 0 || !reference.trim() || !pid) return;
    setMsg(null);
    const r = await ctx.client.rpc('import_delivery_statement', {
      p: {
        platform_id: pid,
        reference: reference.trim(),
        period_from: from,
        period_to: to,
        lines: parsed.lines,
      },
    });
    if (r.error) return fail(r.error.code);
    setText('');
    setParsed(null);
    setReference('');
    list.reload();
    if (typeof r.data === 'string') setOpenId(r.data);
  };
  const apply = (lineId: string) => async () => {
    setMsg(null);
    const r = await ctx.client.rpc('apply_statement_line', { p_line: lineId });
    if (r.error) return fail(r.error.code);
    view.reload();
    onChanged();
  };
  const recordPayout = (id: string) => async () => {
    setMsg(null);
    const r = await ctx.client.rpc('record_statement_payout', { p_id: id });
    if (r.error) return fail(r.error.code);
    setMsg({ kind: 'success', text: t.dlPayoutSaved });
    view.reload();
    list.reload();
    onChanged();
  };
  const remove = (id: string) => async () => {
    setMsg(null);
    const r = await ctx.client.rpc('delete_delivery_statement', { p_id: id });
    if (r.error) return fail(r.error.code);
    setOpenId(null);
    list.reload();
  };
  const v = view.data;
  const sum = v ? statementSummary(v) : null;

  return (
    <section className="card admin-card" aria-label={t.stmTitle}>
      <h2>{t.stmTitle}</h2>
      <p className="muted">{t.stmIntro}</p>
      {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
      <form className="auth-form" onSubmit={(e) => e.preventDefault()}>
        <div className="form-row">
          <label className="label" htmlFor="stm-platform">
            {t.dlvPlatform}
          </label>
          <select
            id="stm-platform"
            className="field"
            value={pid}
            onChange={(e) => setPlatformId(e.target.value)}
          >
            {platforms.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div className="form-row">
          <label className="label" htmlFor="stm-ref">
            {t.stmReference}
          </label>
          <input
            id="stm-ref"
            className="field"
            maxLength={100}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="stm-file">
            {t.stmFile}
          </label>
          <input
            id="stm-file"
            className="field"
            type="file"
            accept=".csv,text/csv,text/plain"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="stm-text">
            {t.stmPaste}
          </label>
          <textarea
            id="stm-text"
            className="field mono"
            rows={4}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setParsed(null);
            }}
          />
        </div>
        <div className="actions">
          <AsyncButton variant="secondary" onClick={read} disabled={!text.trim()}>
            {t.stmRead}
          </AsyncButton>
          {parsed && parsed.lines.length > 0 ? (
            <AsyncButton onClick={doImport} disabled={!reference.trim() || !pid}>
              {t.stmImport}
            </AsyncButton>
          ) : null}
        </div>
        {parsed ? (
          <p className="muted" role="status">
            {fmt(t.stmPreview, {
              n: parsed.lines.length,
              total: money(statementTotal(parsed.lines)),
            })}
            {parsed.problems.length > 0
              ? ` · ${fmt(t.stmProblems, {
                  n: parsed.problems.length,
                  lines: parsed.problems
                    .slice(0, 8)
                    .map((x) => x.line)
                    .join(', '),
                })}`
              : ''}
          </p>
        ) : null}
      </form>

      <h3>{t.stmList}</h3>
      {list.data && list.data.length === 0 ? <p className="muted">{t.stmNone}</p> : null}
      <ul className="member-list">
        {(list.data ?? []).map((s) => (
          <li key={s.id} className={`member-row${openId === s.id ? ' stock-active' : ''}`}>
            <div className="member-head">
              <strong>{s.reference}</strong>
              <span className="muted">{nameOf(s.platformId)}</span>
              <span className="muted">{formatDateTime(lang, s.createdAt)}</span>
              {s.payoutId ? <span className="badge">{t.stmPaid}</span> : null}
            </div>
            <div className="actions">
              <AsyncButton
                variant="secondary"
                onClick={async () => setOpenId(openId === s.id ? null : s.id)}
              >
                {openId === s.id ? t.stmClose : t.stmOpen}
              </AsyncButton>
            </div>
            {openId === s.id && v ? (
              <div className="stock-panel">
                {sum ? (
                  <p role="status">
                    {fmt(t.stmSummary, sum)} ·{' '}
                    {fmt(t.stmDifference, { amount: money(sum.difference) })}
                  </p>
                ) : null}
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>{t.stmOrder}</th>
                        <th>{t.dlGross}</th>
                        <th>{t.dlCommissionCol}</th>
                        <th>{t.dlPromo}</th>
                        <th>{t.dlFees}</th>
                        <th>{t.stmStatement}</th>
                        <th>{t.stmBill}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {v.lines.map((l) => (
                        <tr key={l.id}>
                          <td>
                            {l.ref}
                            {l.number ? ` (${l.number})` : ''}
                          </td>
                          <td className="tabular">{money(l.gross)}</td>
                          <td className="tabular">{money(l.commission)}</td>
                          <td className="tabular">{money(l.promo)}</td>
                          <td className="tabular">{money(l.fees)}</td>
                          <td className="tabular">{money(l.net)}</td>
                          <td className="tabular">{l.bill ? money(l.bill.net) : '—'}</td>
                          <td>
                            <span className={l.status === 'matched' ? 'badge' : 'badge badge-warn'}>
                              {tx(t, `stmStatus_${l.status}`)}
                            </span>
                            {l.status === 'diff' ? (
                              <AsyncButton variant="secondary" onClick={apply(l.id)}>
                                {t.stmApply}
                              </AsyncButton>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {v.missing.length > 0 ? (
                  <>
                    <h4>{t.stmMissing}</h4>
                    <ul className="plain-list">
                      {v.missing.map((m) => (
                        <li key={m.orderId}>
                          {m.date} · {m.number} · {m.ref ?? '—'} · {money(m.net)}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                <div className="actions">
                  {!v.statement.payoutId && v.statement.totalNet > 0 ? (
                    <AsyncButton onClick={recordPayout(v.statement.id)}>
                      {fmt(t.stmRecordPayout, { amount: money(v.statement.totalNet) })}
                    </AsyncButton>
                  ) : null}
                  {!v.statement.payoutId ? (
                    <AsyncButton variant="secondary" onClick={remove(v.statement.id)}>
                      {t.stmDelete}
                    </AsyncButton>
                  ) : null}
                </div>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
