import { useState } from 'react';
import { EMPTY_FILTER, formatTHB } from '@bestie/core';
import type { DietFilter, DietTag } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import { AsyncButton, useBackLayer } from '@bestie/ui';
import { askGuestAi } from './guestApi';

const COMMON_EXCLUDE: readonly DietTag[] = [
  'contains_pork',
  'contains_seafood',
  'contains_shellfish',
  'contains_egg',
  'contains_dairy',
  'contains_gluten',
  'contains_peanut',
];
const COMMON_REQUIRE: readonly DietTag[] = ['vegetarian', 'vegan', 'halal'];

export const dietName = (t: Dict, tag: DietTag): string =>
  (t as Record<string, string>)[`dietTag_${tag}`] ?? tag;

const toggle = <T,>(list: readonly T[], v: T): T[] =>
  list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
const union = <T,>(a: readonly T[], b: readonly T[]): T[] => [
  ...a,
  ...b.filter((x) => !a.includes(x)),
];

/** How many conditions the guest picked (shown on the button). */
export function filterCount(f: DietFilter): number {
  return (
    f.exclude.length +
    f.require.length +
    (f.maxSpice !== null ? 1 : 0) +
    (f.maxPrice !== null ? 1 : 0) +
    f.keywords.length
  );
}

/**
 * "Find food that suits you": one button (owner report 4 Dec 2026: the chips took half a phone screen) that opens a sheet with the
 * choices — toggle buttons that work with no AI at all and, when the shop switched the assistant on, a box where the guest types it
 * in their own words. The choices are a draft until "Confirm"; closing the sheet keeps what was there. "Clear filters" sits next
 * to the button while anything is picked. Either way the result is the same `DietFilter`, applied to the menu by plain code.
 */
export function FoodFilter({
  token,
  ai,
  filter,
  onChange,
}: {
  token: string;
  ai: boolean;
  filter: DietFilter;
  onChange: (f: DietFilter) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const n = filterCount(filter);
  return (
    <section className="guest-filter-bar" aria-label={t.gsFilterTitle}>
      <button
        type="button"
        className="btn btn-secondary"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span aria-hidden="true">🥗</span> {t.gsFilterTitle}
        {n > 0 ? <span className="badge">{fmt(t.gsFilterActive, { n })}</span> : null}
      </button>
      {n > 0 ? (
        <button type="button" className="btn btn-secondary" onClick={() => onChange(EMPTY_FILTER)}>
          {t.gsFilterClear}
        </button>
      ) : null}
      {open ? (
        <FilterSheet
          token={token}
          ai={ai}
          initial={filter}
          onConfirm={(f) => {
            onChange(f);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </section>
  );
}

function FilterSheet({
  token,
  ai,
  initial,
  onConfirm,
  onClose,
}: {
  token: string;
  ai: boolean;
  initial: DietFilter;
  onConfirm: (f: DietFilter) => void;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  useBackLayer(true, onClose);
  const locale = lang === 'th' ? 'th-TH' : 'en-GB';
  const [filter, onChange] = useState<DietFilter>(initial);
  const [text, setText] = useState('');
  const [note, setNote] = useState<'failed' | 'not_understood' | null>(null);

  const excludeChips = union(COMMON_EXCLUDE, filter.exclude);
  const requireChips = union(COMMON_REQUIRE, filter.require);
  const active = filterCount(filter) > 0;

  const ask = async () => {
    const q = text.trim();
    if (q.length < 2) return;
    setNote(null);
    const a = await askGuestAi(token, q);
    if (a.kind === 'filter') onChange(a.filter);
    else setNote(a.kind === 'not_understood' ? 'not_understood' : 'failed');
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet guest-filter"
        role="dialog"
        aria-modal="true"
        aria-label={t.gsFilterTitle}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2>{t.gsFilterTitle}</h2>
          <button type="button" className="sheet-close" aria-label={t.gsClose} onClick={onClose}>
            ✕
          </button>
        </div>
        <p className="muted">{t.gsFilterHint}</p>
        <div className="chips" role="group" aria-label={t.gsFilterTitle}>
          {excludeChips.map((tag) => (
            <button
              key={tag}
              type="button"
              className="chip"
              aria-pressed={filter.exclude.includes(tag)}
              onClick={() => onChange({ ...filter, exclude: toggle(filter.exclude, tag) })}
            >
              {fmt(t.gsFilterNo, { x: dietName(t, tag) })}
            </button>
          ))}
          {requireChips.map((tag) => (
            <button
              key={tag}
              type="button"
              className="chip"
              aria-pressed={filter.require.includes(tag)}
              onClick={() => onChange({ ...filter, require: toggle(filter.require, tag) })}
            >
              {dietName(t, tag)}
            </button>
          ))}
          <button
            type="button"
            className="chip"
            aria-pressed={filter.maxSpice === 0}
            onClick={() => onChange({ ...filter, maxSpice: filter.maxSpice === 0 ? null : 0 })}
          >
            {t.gsFilterNoSpice}
          </button>
          {filter.maxSpice !== null && filter.maxSpice > 0 ? (
            <button
              type="button"
              className="chip"
              aria-pressed
              onClick={() => onChange({ ...filter, maxSpice: null })}
            >
              {fmt(t.gsSpiceLevel, { n: filter.maxSpice })}
            </button>
          ) : null}
          {filter.maxPrice !== null ? (
            <button
              type="button"
              className="chip"
              aria-pressed
              onClick={() => onChange({ ...filter, maxPrice: null })}
            >
              {fmt(t.gsFilterBudget, { price: formatTHB(filter.maxPrice, locale) })}
            </button>
          ) : null}
          {filter.keywords.map((k) => (
            <button
              key={k}
              type="button"
              className="chip"
              aria-pressed
              onClick={() =>
                onChange({ ...filter, keywords: filter.keywords.filter((x) => x !== k) })
              }
            >
              {`“${k}”`}
            </button>
          ))}
        </div>
        {ai ? (
          <form
            className="guest-ask"
            onSubmit={(e) => {
              e.preventDefault();
            }}
          >
            <input
              className="field"
              type="text"
              value={text}
              maxLength={300}
              aria-label={t.gsAskLabel}
              placeholder={t.gsAskPlaceholder}
              onChange={(e) => setText(e.target.value)}
            />
            <AsyncButton variant="secondary" onClick={ask} disabled={text.trim().length < 2}>
              {t.gsAskButton}
            </AsyncButton>
            {note ? (
              <p className="notice notice-error" role="alert">
                {note === 'failed' ? t.gsAskFailed : t.gsAskNotUnderstood}
              </p>
            ) : null}
          </form>
        ) : null}
        <div className="actions">
          {active ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onChange(EMPTY_FILTER)}
            >
              {t.gsFilterClear}
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" onClick={() => onConfirm(filter)}>
            {t.gsFilterConfirm}
          </button>
        </div>
      </div>
    </div>
  );
}
