import { useState } from 'react';
import { formatStars, lowShareBps, parseDishRatings, parseStars, ratingTrend } from '@bestie/core';
import type { DishRatingRule } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { bpsToPct } from './StockLots';
import { useRemote } from './useRemote';

/** Guest ratings per dish (migration 110): one tab of the menu lenses; report.view reads, owner / menu.edit sets the rule. */
export function DishRatingsLens({
  ctx,
  storeId,
  from,
  to,
}: {
  ctx: PageContext;
  storeId: string;
  from: string;
  to: string;
}) {
  const { t, lang } = useI18n();
  const name = (n: { th: string; en?: string }) => (lang === 'en' && n.en ? n.en : n.th);
  const canEdit = ctx.isOwner || ctx.permissions.includes('menu.edit');
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('dish_ratings_report', { p: { store_id: storeId, from, to } });
    if (r.error) throw new Error('load');
    return parseDishRatings(r.data);
  }, `ratings:${storeId}:${from}:${to}`);
  const rep = data.data ?? null;

  if (data.status === 'loading' && !rep)
    return (
      <p className="sso-working" role="status">
        <Spinner /> {t.loading}
      </p>
    );
  if (data.status === 'error') return <Notice kind="error">{t.err_load_failed}</Notice>;
  if (!rep) return <p className="muted">{t.pzNoData}</p>;
  const stars = (x: number | null) => (x === null ? '—' : formatStars(x));
  return (
    <>
      <p className="muted">
        {fmt(t.drTotals, {
          n: rep.totals.count,
          avg: stars(rep.totals.avgX100),
          prev: stars(rep.totals.prevAvgX100),
        })}
      </p>
      {rep.items.length === 0 ? (
        <p className="muted">{t.pzNoData}</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">{t.mlColDish}</th>
                <th scope="col">{t.drColAvg}</th>
                <th scope="col">{t.drColCount}</th>
                <th scope="col">{t.drColLow}</th>
                <th scope="col">{t.drColTrend}</th>
                <th scope="col">{t.drColComments}</th>
              </tr>
            </thead>
            <tbody>
              {rep.items.map((i) => {
                const trend = ratingTrend(i);
                return (
                  <tr key={i.itemId}>
                    <th scope="row">
                      {name(i.name)}{' '}
                      {i.flagged ? <span className="badge badge-warn">{t.drFlagged}</span> : null}
                    </th>
                    <td className="tabular">{stars(i.avgX100)}</td>
                    <td className="tabular">{i.count}</td>
                    <td className="tabular">{`${bpsToPct(lowShareBps(i))} %`}</td>
                    <td className="tabular">
                      {trend === null ? '—' : `${trend > 0 ? '+' : ''}${formatStars(trend)}`}
                    </td>
                    <td>
                      {i.comments.map((c, k) => (
                        <p key={k} className="muted">
                          {`${'★'.repeat(c.rating)} ${c.comment}`}
                          {c.source === 'staff' ? ` (${t.drByStaff})` : ''}
                        </p>
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {canEdit ? (
        <RuleForm
          key={`${rep.rule.lowAvgX100}:${rep.rule.minCount}:${String(rep.rule.guestOn)}`}
          ctx={ctx}
          storeId={storeId}
          rule={rep.rule}
          onSaved={data.reload}
        />
      ) : null}
    </>
  );
}

function RuleForm({
  ctx,
  storeId,
  rule,
  onSaved,
}: {
  ctx: PageContext;
  storeId: string;
  rule: DishRatingRule;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [low, setLow] = useState(formatStars(rule.lowAvgX100));
  const [min, setMin] = useState(String(rule.minCount));
  const [guest, setGuest] = useState(rule.guestOn);
  // the receipt QR switch (migration 115): null = the database does not have it yet, so the box stays hidden
  const qr = useRemote(async () => {
    const r = await ctx.client
      .from('dish_rating_settings')
      .select('receipt_qr')
      .eq('store_id', storeId)
      .maybeSingle();
    if (r.error) return null;
    return (r.data as { receipt_qr?: unknown } | null)?.receipt_qr === true;
  }, `receipt-qr:${storeId}`);
  const [receiptQr, setReceiptQr] = useState<boolean | null>(null);
  const qrValue = receiptQr ?? qr.data ?? false;
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const save = async () => {
    const lowX = parseStars(low);
    const minN = Number(min);
    if (lowX === null || !Number.isInteger(minN) || minN < 1 || minN > 100)
      return setMsg({ kind: 'error', text: t.drRuleBad });
    const r = await ctx.client.rpc('save_dish_rating_settings', {
      p: { store_id: storeId, low_avg_x100: lowX, min_count: minN, guest_on: guest },
    });
    if (r.error)
      return setMsg({
        kind: 'error',
        text: r.error.code === '42501' ? t.err_forbidden : t.err_save_failed,
      });
    if (typeof qr.data === 'boolean' && qrValue !== qr.data) {
      const q = await ctx.client.rpc('set_rating_receipt_qr', {
        p: { store_id: storeId, on: qrValue },
      });
      if (q.error)
        return setMsg({
          kind: 'error',
          text: q.error.code === '42501' ? t.err_forbidden : t.err_save_failed,
        });
      qr.reload();
    }
    setMsg({ kind: 'success', text: t.drRuleSaved });
    onSaved();
  };
  return (
    <form className="card admin-card auth-form" onSubmit={(e) => e.preventDefault()}>
      <h3>{t.drRuleTitle}</h3>
      {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
      <div className="form-row">
        <label className="label" htmlFor="dr-low">
          {t.drRuleLow}
        </label>
        <input
          id="dr-low"
          className="field"
          inputMode="decimal"
          value={low}
          onChange={(e) => setLow(e.target.value)}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor="dr-min">
          {t.drRuleMin}
        </label>
        <input
          id="dr-min"
          className="field"
          inputMode="numeric"
          value={min}
          onChange={(e) => setMin(e.target.value)}
        />
      </div>
      <label className="check">
        <input type="checkbox" checked={guest} onChange={(e) => setGuest(e.target.checked)} />{' '}
        {t.drRuleGuest}
      </label>
      {typeof qr.data === 'boolean' ? (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={qrValue}
              onChange={(e) => setReceiptQr(e.target.checked)}
            />{' '}
            {t.rlReceiptQr}
          </label>
          <p className="muted">{t.rlReceiptQrHint}</p>
        </>
      ) : null}
      <div className="actions">
        <AsyncButton type="submit" onClick={save}>
          {t.drRuleSave}
        </AsyncButton>
      </div>
    </form>
  );
}
