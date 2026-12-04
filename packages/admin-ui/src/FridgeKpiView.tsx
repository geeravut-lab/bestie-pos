import { useState } from 'react';
import { avgSeconds, formatTenths, secondsToHm, inRangeBps, kpiWeeks } from '@bestie/core';
import type { FridgeKpi, FridgeKpiDay } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { bpsToPct } from './StockLots';

/** 5400 s → "1 h 30 min", 600 s → "10 min" */
export function durationText(t: Dict, s: number | null): string {
  if (s === null) return '—';
  const { h, m } = secondsToHm(s);
  return h > 0 ? fmt(t.frKpiHm, { h, m }) : fmt(t.frKpiMin, { m });
}
const pct = (part: number, all: number) => (all > 0 ? Math.round((part * 10_000) / all) : 0);

/** One stacked bar: in range / out of range / no data, with the same figures as words for screen readers. */
export function KpiBar({ d }: { d: Pick<FridgeKpiDay, 'inS' | 'outS' | 'noDataS'> }) {
  const { t } = useI18n();
  const all = d.inS + d.outS + d.noDataS;
  const inB = pct(d.inS, all);
  const outB = pct(d.outS, all);
  const gapB = Math.max(10_000 - inB - outB, 0);
  return (
    <span
      className="kpi-bar"
      role="img"
      aria-label={fmt(t.frKpiBar, { in: bpsToPct(inB), out: bpsToPct(outB), gap: bpsToPct(gapB) })}
    >
      <span className="kpi-bar-in" style={{ width: `${inB / 100}%` }} />
      <span className="kpi-bar-out" style={{ width: `${outB / 100}%` }} />
      <span className="kpi-bar-gap" style={{ width: `${gapB / 100}%` }} />
    </span>
  );
}

/** KPIs per fridge per day or week (migration 110) and, for managers, how long one reading may stand for the fridge. */
export function FridgeKpiView({
  ctx,
  kpis,
  canManage,
  onSaved,
}: {
  ctx: PageContext;
  kpis: FridgeKpi[];
  canManage: boolean;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [byWeek, setByWeek] = useState(false);
  return (
    <section className="card admin-card" aria-label={t.frKpiTitle}>
      <h2>{t.frKpiTitle}</h2>
      <p className="muted">{t.frKpiIntro}</p>
      <div className="chips" role="group" aria-label={t.frKpiTitle}>
        <button
          type="button"
          className="chip"
          aria-pressed={!byWeek}
          onClick={() => setByWeek(false)}
        >
          {t.frKpiByDay}
        </button>
        <button
          type="button"
          className="chip"
          aria-pressed={byWeek}
          onClick={() => setByWeek(true)}
        >
          {t.frKpiByWeek}
        </button>
      </div>
      {kpis.length === 0 ? <p className="muted">{t.frKpiNone}</p> : null}
      {kpis.map((f) => {
        const rows = byWeek ? kpiWeeks(f.days) : f.days;
        return (
          <div key={f.id} className="fridge-kpi">
            <h3>{f.name}</h3>
            {rows.length === 0 ? (
              <p className="muted">{t.frKpiNone}</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">{byWeek ? t.frKpiColWeek : t.frKpiColDay}</th>
                      <th scope="col">{t.frKpiColIn}</th>
                      <th scope="col">{t.frKpiColOut}</th>
                      <th scope="col">{t.frKpiColNoData}</th>
                      <th scope="col">{t.frKpiColExc}</th>
                      <th scope="col">{t.frKpiColLongest}</th>
                      <th scope="col">{t.frKpiColRecovery}</th>
                      <th scope="col">{t.frKpiColTemp}</th>
                      <th scope="col">{t.frKpiColReadings}</th>
                      <th scope="col">{t.frKpiColAlerts}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((d) => {
                      const b = inRangeBps(d);
                      return (
                        <tr key={d.day}>
                          <th scope="row">{d.day}</th>
                          <td className="tabular">
                            {b === null ? '—' : `${bpsToPct(b)} %`} <KpiBar d={d} />
                          </td>
                          <td className="tabular">{durationText(t, d.outS)}</td>
                          <td className="tabular">{durationText(t, d.noDataS)}</td>
                          <td className="tabular">{d.excursions}</td>
                          <td className="tabular">
                            {d.excursions > 0 ? durationText(t, d.excLongS) : '—'}
                          </td>
                          <td className="tabular">
                            {durationText(t, avgSeconds(d.recoveryS, d.recoveries))}
                          </td>
                          <td className="tabular">
                            {d.avgT === null
                              ? '—'
                              : `${formatTenths(d.avgT)} / ${formatTenths(d.minT ?? d.avgT)} / ${formatTenths(d.maxT ?? d.avgT)}`}
                          </td>
                          <td className="tabular">{`${d.readings} / ${d.missed}`}</td>
                          <td className="tabular">
                            {`${d.alerts} / ${durationText(t, avgSeconds(d.ackS, d.acked))}`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {canManage ? (
              <GapForm
                key={String(f.maxGapMin)}
                ctx={ctx}
                fridgeId={f.id}
                value={f.maxGapMin}
                onSaved={onSaved}
              />
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

function GapForm({
  ctx,
  fridgeId,
  value,
  onSaved,
}: {
  ctx: PageContext;
  fridgeId: string;
  value: number | null;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [v, setV] = useState(value === null ? '' : String(value));
  const [msg, setMsg] = useState<string | null>(null);
  const save = async () => {
    const s = v.trim();
    const n = s === '' ? null : Number(s);
    if (n !== null && (!Number.isInteger(n) || n < 5 || n > 1440)) return setMsg(t.frKpiGapBad);
    setMsg(null);
    const r = await ctx.client.rpc('set_fridge_gap', { p_fridge: fridgeId, p_minutes: n });
    if (r.error) return setMsg(r.error.code === '42501' ? t.err_forbidden : t.err_save_failed);
    onSaved();
  };
  return (
    <form className="form-row" onSubmit={(e) => e.preventDefault()}>
      <label className="label" htmlFor={`fr-gap-${fridgeId}`}>
        {t.frKpiGap}
      </label>
      <input
        id={`fr-gap-${fridgeId}`}
        className="field"
        inputMode="numeric"
        placeholder={t.frKpiGapHint}
        value={v}
        onChange={(e) => setV(e.target.value)}
      />
      <AsyncButton type="submit" variant="secondary" onClick={save}>
        {t.frKpiGapSave}
      </AsyncButton>
      {msg ? <Notice kind="error">{msg}</Notice> : null}
    </form>
  );
}
