import { useState } from 'react';
import { localizedName, scheduleOpenAt } from '@bestie/core';
import type { CategorySchedule, LocalizedText } from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { Dict, ErrorKey } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';

const DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const dayName = (t: Dict, d: number) => (t as Record<string, string>)[`prWday${d}`] ?? String(d);

/** "Mon Tue 07:00–11:00" for the category list. */
export function scheduleText(t: Dict, s: CategorySchedule): string {
  return fmt(t.catShownAt, {
    days: s.days.map((d) => dayName(t, d)).join(' '),
    from: s.from,
    to: s.to,
  });
}

/**
 * Where a category sits on the till (its section, the top row of a two-level menu) and when it is shown (days + a Thai time
 * window, e.g. breakfast). Both are optional data on the category; the till and the guest pages read them.
 */
export function CategoryDisplayForm({
  idPrefix,
  section,
  schedule,
  sections,
  onSave,
}: {
  idPrefix: string;
  section: LocalizedText | null;
  schedule: CategorySchedule | null;
  /** Section labels already used in this shop (offered as suggestions). */
  sections: LocalizedText[];
  onSave: (v: {
    section: LocalizedText | null;
    schedule: CategorySchedule | null;
  }) => Promise<ErrorKey | null>;
}) {
  const { t } = useI18n();
  const [th, setTh] = useState(section?.th ?? '');
  const [en, setEn] = useState(section?.en ?? '');
  const [timed, setTimed] = useState(schedule !== null);
  const [days, setDays] = useState<number[]>(schedule?.days ?? [1, 2, 3, 4, 5, 6, 7]);
  const [from, setFrom] = useState(schedule?.from ?? '07:00');
  const [to, setTo] = useState(schedule?.to ?? '11:00');
  const [error, setError] = useState<ErrorKey | null>(null);
  const [bad, setBad] = useState(false);
  const [saved, setSaved] = useState(false);

  const save = async () => {
    setError(null);
    setSaved(false);
    setBad(false);
    if (timed && (days.length === 0 || from === to || !from || !to)) return setBad(true);
    const sec = th.trim()
      ? en.trim()
        ? { th: th.trim(), en: en.trim() }
        : { th: th.trim() }
      : null;
    const sch = timed ? { days: [...days].sort(), from, to } : null;
    const err = await onSave({ section: sec, schedule: sch });
    if (err) return setError(err);
    setSaved(true);
  };
  const listId = `${idPrefix}-sections`;

  return (
    <form className="auth-form" onSubmit={(e) => e.preventDefault()}>
      <p className="muted">{t.catSectionHint}</p>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor={`${idPrefix}-sec-th`}>
            {t.catSection}
          </label>
          <input
            id={`${idPrefix}-sec-th`}
            className="field"
            list={listId}
            maxLength={40}
            value={th}
            onChange={(e) => {
              setTh(e.target.value);
              const known = sections.find((x) => x.th === e.target.value.trim());
              if (known?.en && !en) setEn(known.en);
            }}
          />
          <datalist id={listId}>
            {sections.map((x) => (
              <option key={x.th} value={x.th} />
            ))}
          </datalist>
        </div>
        <div className="form-row">
          <label className="label" htmlFor={`${idPrefix}-sec-en`}>
            {t.catSectionEn}
          </label>
          <input
            id={`${idPrefix}-sec-en`}
            className="field"
            maxLength={40}
            value={en}
            onChange={(e) => setEn(e.target.value)}
          />
        </div>
      </div>
      <label className="check-row" htmlFor={`${idPrefix}-timed`}>
        <input
          id={`${idPrefix}-timed`}
          type="checkbox"
          checked={timed}
          onChange={(e) => setTimed(e.target.checked)}
        />
        {t.catSchedule}
      </label>
      {timed ? (
        <>
          <p className="muted">{t.catScheduleHint}</p>
          <div className="chips" role="group" aria-label={t.catDays}>
            {DAYS.map((d) => (
              <button
                key={d}
                type="button"
                className="chip"
                aria-pressed={days.includes(d)}
                onClick={() =>
                  setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])
                }
              >
                {dayName(t, d)}
              </button>
            ))}
          </div>
          <div className="filters">
            <div className="form-row">
              <label className="label" htmlFor={`${idPrefix}-from`}>
                {t.catFrom}
              </label>
              <input
                id={`${idPrefix}-from`}
                className="field tabular"
                type="time"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <div className="form-row">
              <label className="label" htmlFor={`${idPrefix}-to`}>
                {t.catTo}
              </label>
              <input
                id={`${idPrefix}-to`}
                className="field tabular"
                type="time"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </div>
          </div>
        </>
      ) : null}
      {bad ? <Notice kind="error">{t.catScheduleBad}</Notice> : null}
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {saved ? <Notice kind="success">{t.menuSaved}</Notice> : null}
      <div className="actions">
        <AsyncButton type="submit" onClick={save}>
          {t.menuSave}
        </AsyncButton>
      </div>
    </form>
  );
}

/** The section chip and the "shown …" line of a category in the editor's list. */
export function CategoryDisplayInfo({
  section,
  schedule,
  now,
}: {
  section: LocalizedText | null;
  schedule: CategorySchedule | null;
  now: number;
}) {
  const { t, lang } = useI18n();
  if (!section && !schedule) return null;
  return (
    <p className="muted">
      {section ? <span className="badge">{localizedName(section, lang)}</span> : null}{' '}
      {schedule ? scheduleText(t, schedule) : null}
      {schedule && !scheduleOpenAt(schedule, now) ? ` · ${t.catNotNow}` : null}
    </p>
  );
}
