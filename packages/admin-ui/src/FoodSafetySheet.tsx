import { formatValueTenths, fsLabel } from '@bestie/core';
import type { FsAnswer, FsRun, FsSlot, FsSummary } from '@bestie/core';
import { fmt, formatDateTime, useI18n } from '@bestie/i18n';
import { PrintPortal } from './PrintPortal';
import { tx } from './stockInput';

/** The A4 food-safety record for the inspector's folder: every check of the period with every answer, missed due times, a signature line. */
export function FoodSafetySheet({
  shop,
  from,
  to,
  runs,
  missed,
  summary,
  nameOf,
}: {
  shop: string;
  from: string;
  to: string;
  runs: FsRun[];
  missed: FsSlot[];
  summary: FsSummary;
  nameOf: (templateId: string) => string;
}) {
  const { t, lang } = useI18n();
  const answer = (a: FsAnswer): string => {
    const v =
      a.kind === 'yesno'
        ? a.yes
          ? t.fsYes
          : t.fsNo
        : a.kind === 'number'
          ? `${formatValueTenths(a.valueV ?? 0)} ${tx(t, `fsUnit_${a.unit ?? 'other'}`)}`
          : a.kind === 'text'
            ? (a.text ?? '')
            : a.hasPhoto
              ? t.fsPhotoTaken
              : t.fsPhotoGone;
    return a.passed
      ? v
      : `${v} (${t.fsFailed}: ${tx(t, `fsAction_${a.action ?? 'other'}`)} — ${a.actionNote ?? ''})`;
  };
  return (
    <PrintPortal pageCss="@page { size: A4; margin: 10mm; }">
      <div className="count-sheet">
        <h1>{fmt(t.fsSheetTitle, { shop })}</h1>
        <p>
          {from} – {to} ·{' '}
          {fmt(t.fsSummaryLine, {
            due: summary.due,
            onTime: summary.onTime,
            late: summary.late,
            missed: summary.missed,
            failed: summary.failed,
          })}
        </p>
        <table>
          <thead>
            <tr>
              <th>{t.fsColTime}</th>
              <th>{t.fsColChecklist}</th>
              <th>{t.fsColBy}</th>
              <th>{t.fsColAnswers}</th>
            </tr>
          </thead>
          <tbody>
            {[...runs].reverse().map((r) => (
              <tr key={r.id}>
                <td>
                  {formatDateTime(lang, r.at)}
                  {r.onTime === false ? ` (${t.fsLate})` : ''}
                </td>
                <td>{r.name}</td>
                <td>{r.by ?? ''}</td>
                <td>
                  {r.answers.map((a) => (
                    <div key={a.id}>
                      {fsLabel(a.label, a.labelEn, lang)}: {answer(a)}
                    </div>
                  ))}
                  {r.note ? <div>{r.note}</div> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {missed.length > 0 ? (
          <>
            <h2>{t.fsMissedTitle}</h2>
            <ul>
              {missed.map((s) => (
                <li key={`${s.templateId}:${s.slotAt}`}>
                  {formatDateTime(lang, s.slotAt)} · {nameOf(s.templateId)}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <p>{t.frSheetSign}</p>
      </div>
    </PrintPortal>
  );
}
