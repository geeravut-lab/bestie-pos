import {
  addonMargin,
  attachBps,
  costPerUse,
  formatTHB,
  hiddenPerUse,
  marginPerUse,
  parseAddonReport,
  satangDecimal,
  toCsv,
} from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { bpsToPct } from './StockLots';
import { useRemote } from './useRemote';

/** Popular add-ons with their cost (migration 110): one tab of the menu lenses; report.view. */
export function AddonsLens({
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
  const money = (n: number) => formatTHB(n, lang === 'th' ? 'th-TH' : 'en-GB');
  const name = (n: { th: string; en?: string }) => (lang === 'en' && n.en ? n.en : n.th);
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('addon_report', { p: { store_id: storeId, from, to } });
    if (r.error) throw new Error('load');
    return parseAddonReport(r.data);
  }, `addons:${storeId}:${from}:${to}`);
  const rep = data.data ?? null;
  // the hidden-cost part exists once migration 114 is live; before it the column is left out
  const withHidden = !!rep && rep.options.some((o) => o.hiddenCost !== null);

  const exportCsv = async () => {
    if (!rep) return;
    const csv = toCsv(
      [
        t.adColOption,
        t.adColGroup,
        t.adColTimes,
        t.adColAttach,
        t.adColRevenue,
        t.adColCostUse,
        t.adColMarginUse,
        t.adColMargin,
        t.adFreeWithCost,
        ...(withHidden ? [t.adColHidden] : []),
      ],
      rep.options.map((o) => {
        const cu = costPerUse(o);
        const mu = marginPerUse(o);
        const m = addonMargin(o);
        const hu = hiddenPerUse(o);
        return [
          name(o.name),
          name(o.groupName),
          o.times,
          bpsToPct(attachBps(o)),
          satangDecimal(o.revenue),
          cu === null ? '' : satangDecimal(cu),
          mu === null ? '' : satangDecimal(mu),
          m === null ? '' : satangDecimal(m),
          o.freeWithCost ? t.adFreeWithCost : '',
          ...(withHidden ? [hu === null ? '' : satangDecimal(hu)] : []),
        ];
      }),
    );
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `addons-${from}-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (data.status === 'loading' && !rep)
    return (
      <p className="sso-working" role="status">
        <Spinner /> {t.loading}
      </p>
    );
  if (data.status === 'error') return <Notice kind="error">{t.err_load_failed}</Notice>;
  if (!rep || rep.options.length === 0) return <p className="muted">{t.pzNoData}</p>;
  return (
    <>
      <p className="muted">{fmt(t.adSummary, { bills: rep.bills, lines: rep.lines })}</p>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">{t.adColOption}</th>
              <th scope="col">{t.adColGroup}</th>
              <th scope="col">{t.adColTimes}</th>
              <th scope="col">{t.adColAttach}</th>
              <th scope="col">{t.adColRevenue}</th>
              <th scope="col">{t.adColCostUse}</th>
              <th scope="col">{t.adColMarginUse}</th>
              <th scope="col">{t.adColMargin}</th>
            </tr>
          </thead>
          <tbody>
            {rep.options.map((o) => {
              const cu = costPerUse(o);
              const mu = marginPerUse(o);
              const m = addonMargin(o);
              const hu = hiddenPerUse(o);
              return (
                <tr key={o.optionId}>
                  <th scope="row">
                    {name(o.name)}{' '}
                    {o.freeWithCost ? (
                      <span className="badge badge-warn">{t.adFreeWithCost}</span>
                    ) : null}
                  </th>
                  <td>{name(o.groupName)}</td>
                  <td className="tabular">{o.times}</td>
                  <td className="tabular">{`${bpsToPct(attachBps(o))} %`}</td>
                  <td className="tabular">{money(o.revenue)}</td>
                  <td className="tabular">
                    {cu === null ? t.adNoCost : money(cu)}
                    {cu !== null && hu !== null ? (
                      <span className="muted"> {fmt(t.adHiddenPart, { amount: money(hu) })}</span>
                    ) : null}
                  </td>
                  <td className="tabular">{mu === null ? '—' : money(mu)}</td>
                  <td className="tabular">{m === null ? '—' : money(m)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="actions">
        <AsyncButton variant="secondary" onClick={exportCsv}>
          {t.adExport}
        </AsyncButton>
      </div>
      <h3>{t.adTopTitle}</h3>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">{t.mlColDish}</th>
              <th scope="col">{t.mlColQty}</th>
              <th scope="col">{t.adColOption}</th>
            </tr>
          </thead>
          <tbody>
            {rep.dishes.map((d) => (
              <tr key={d.itemId}>
                <th scope="row">{name(d.name)}</th>
                <td className="tabular">{d.qty}</td>
                <td>
                  {d.top
                    .map((x) =>
                      fmt(t.adTopLine, {
                        name: name(x.name),
                        pct: bpsToPct(d.lines > 0 ? Math.round((x.lines * 10_000) / d.lines) : 0),
                      }),
                    )
                    .join(', ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
