import { avgSeconds, formatTenths, inRangeBps, sumKpiDays } from '@bestie/core';
import type { FridgeKpi, FridgeReading } from '@bestie/core';
import { durationText } from './FridgeKpiView';
import { bpsToPct } from './StockLots';
import { fmt, formatDateTime, useI18n } from '@bestie/i18n';
import { PrintPortal } from './PrintPortal';

/** The A4 temperature log for the inspector's folder: every reading of the period, oldest first, with a signature line. */
export function FridgeLogSheet({
  shop,
  from,
  to,
  readings,
  nameOf,
  kpis = [],
}: {
  shop: string;
  from: string;
  to: string;
  readings: FridgeReading[];
  nameOf: (fridgeId: string) => string;
  /** the period's KPIs per fridge (migration 110): one summary row each above the readings */
  kpis?: FridgeKpi[];
}) {
  const { t, lang } = useI18n();
  return (
    <PrintPortal pageCss="@page { size: A4; margin: 10mm; }">
      <div className="count-sheet">
        <h1>{fmt(t.frSheetTitle, { shop })}</h1>
        <p>
          {from} – {to}
        </p>
        {kpis.length > 0 ? (
          <>
            <h2>{t.frKpiSheet}</h2>
            <table>
              <thead>
                <tr>
                  <th>{t.frColFridge}</th>
                  <th>{t.frKpiColIn}</th>
                  <th>{t.frKpiColNoData}</th>
                  <th>{t.frKpiColExc}</th>
                  <th>{t.frKpiColLongest}</th>
                  <th>{t.frKpiColRecovery}</th>
                  <th>{t.frKpiColReadings}</th>
                  <th>{t.frKpiColAlerts}</th>
                </tr>
              </thead>
              <tbody>
                {kpis.map((f) => {
                  const s = sumKpiDays(f.days);
                  const b = inRangeBps(s);
                  return (
                    <tr key={f.id}>
                      <td>{f.name}</td>
                      <td className="tabular">{b === null ? '—' : `${bpsToPct(b)} %`}</td>
                      <td className="tabular">{durationText(t, s.noDataS)}</td>
                      <td className="tabular">{s.excursions}</td>
                      <td className="tabular">
                        {s.excursions > 0 ? durationText(t, s.excLongS) : '—'}
                      </td>
                      <td className="tabular">
                        {durationText(t, avgSeconds(s.recoveryS, s.recoveries))}
                      </td>
                      <td className="tabular">{`${s.readings} / ${s.missed}`}</td>
                      <td className="tabular">{s.alerts}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        ) : null}
        <table>
          <thead>
            <tr>
              <th>{t.frColTime}</th>
              <th>{t.frColFridge}</th>
              <th>{t.frColTemp}</th>
              <th>{t.frColBy}</th>
              <th>{t.frColAction}</th>
              <th>{t.frColAck}</th>
            </tr>
          </thead>
          <tbody>
            {[...readings].reverse().map((r) => (
              <tr key={r.id}>
                <td>{formatDateTime(lang, r.at)}</td>
                <td>{nameOf(r.fridgeId)}</td>
                <td className="tabular">
                  {formatTenths(r.tempT)}
                  {r.outOfRange ? ` (${t.frOut})` : ''}
                </td>
                <td>{r.source === 'sensor' ? t.frSensor : (r.by ?? '')}</td>
                <td>{[r.action, r.note].filter(Boolean).join(' · ')}</td>
                <td>{r.ackAt ? (r.ackBy ?? '✓') : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>{t.frSheetSign}</p>
      </div>
    </PrintPortal>
  );
}
