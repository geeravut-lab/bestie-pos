import { formatTenths } from '@bestie/core';
import type { FridgeReading } from '@bestie/core';
import { fmt, formatDateTime, useI18n } from '@bestie/i18n';
import { PrintPortal } from './PrintPortal';

/** The A4 temperature log for the inspector's folder: every reading of the period, oldest first, with a signature line. */
export function FridgeLogSheet({
  shop,
  from,
  to,
  readings,
  nameOf,
}: {
  shop: string;
  from: string;
  to: string;
  readings: FridgeReading[];
  nameOf: (fridgeId: string) => string;
}) {
  const { t, lang } = useI18n();
  return (
    <PrintPortal pageCss="@page { size: A4; margin: 10mm; }">
      <div className="count-sheet">
        <h1>{fmt(t.frSheetTitle, { shop })}</h1>
        <p>
          {from} – {to}
        </p>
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
