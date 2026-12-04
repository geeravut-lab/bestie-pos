import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { fmt, useI18n } from '@bestie/i18n';
import { useBackLayer } from './useBackClosableSheet';

/**
 * Pick several things from a list without the list filling the page (owner order 4 Dec 2026, first done on the guest
 * page's food filter): ONE button with a "N selected" badge opens a sheet; what is ticked in the sheet is a DRAFT until
 * Confirm, closing the sheet (✕, the backdrop, Esc or the phone's Back) keeps the earlier choice, and a Clear button
 * sits next to the button while anything is chosen.
 *
 * `DraftSheet` is the shape (button, badge, Clear, the sheet and its draft) with any body; `ChoiceSheet` is the usual
 * body: toggle chips for a list of options.
 */
export interface DraftSheetProps<T> {
  /** Button text and the sheet's heading. */
  label: string;
  /** Shown before the label on the button (decorative). */
  icon?: ReactNode;
  value: T;
  /** How many things `value` holds (the badge; 0 = no badge, no Clear button). */
  count: (v: T) => number;
  /** The value with nothing chosen (what Clear sets). */
  empty: T;
  onChange: (v: T) => void;
  /** One line under the sheet's heading; defaults to "tap as many as you like, then Confirm". */
  hint?: string;
  clearLabel?: string;
  confirmLabel?: string;
  /** Badge text; defaults to "{n} selected". */
  countLabel?: (n: number) => string;
  /** A short line under the button (e.g. the chosen names), so the choice can be read without opening the sheet. */
  summary?: ReactNode;
  disabled?: boolean;
  /** Extra class on the sheet. */
  sheetClassName?: string;
  /** The sheet's body; `draft` is what Confirm will apply. */
  children: (draft: T, setDraft: (v: T) => void) => ReactNode;
}

export function DraftSheet<T>({
  label,
  icon,
  value,
  count,
  empty,
  onChange,
  hint,
  clearLabel,
  confirmLabel,
  countLabel,
  summary,
  disabled,
  sheetClassName,
  children,
}: DraftSheetProps<T>) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const n = count(value);
  const badge = countLabel ? countLabel(n) : fmt(t.choiceCount, { n });
  return (
    <div className="choice-sheet">
      <div className="choice-sheet-bar">
        <button
          type="button"
          className="btn btn-secondary"
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen(true)}
        >
          {icon ? <span aria-hidden="true">{icon}</span> : null} {label}
          {n > 0 ? <span className="badge">{badge}</span> : null}
        </button>
        {n > 0 && !disabled ? (
          <button type="button" className="btn btn-secondary" onClick={() => onChange(empty)}>
            {clearLabel ?? t.choiceClear}
          </button>
        ) : null}
      </div>
      {summary ? <p className="choice-sheet-summary muted">{summary}</p> : null}
      {open ? (
        <Sheet
          label={label}
          hint={hint ?? t.choiceHint}
          initial={value}
          count={count}
          empty={empty}
          clearLabel={clearLabel ?? t.choiceClear}
          confirmLabel={confirmLabel ?? t.choiceConfirm}
          className={sheetClassName}
          onConfirm={(v) => {
            onChange(v);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        >
          {children}
        </Sheet>
      ) : null}
    </div>
  );
}

function Sheet<T>({
  label,
  hint,
  initial,
  count,
  empty,
  clearLabel,
  confirmLabel,
  className,
  onConfirm,
  onClose,
  children,
}: {
  label: string;
  hint: string;
  initial: T;
  count: (v: T) => number;
  empty: T;
  clearLabel: string;
  confirmLabel: string;
  className?: string;
  onConfirm: (v: T) => void;
  onClose: () => void;
  children: (draft: T, setDraft: (v: T) => void) => ReactNode;
}) {
  const { t } = useI18n();
  useBackLayer(true, onClose);
  const [draft, setDraft] = useState<T>(initial);
  const headId = useId();
  // the backdrop is position: fixed, so it covers the screen even when the button sits inside another sheet
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className={`sheet choice-sheet-body${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headId}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2 id={headId}>{label}</h2>
          <button
            type="button"
            className="sheet-close"
            aria-label={t.choiceClose}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <p className="muted">{hint}</p>
        {children(draft, setDraft)}
        <div className="actions">
          {count(draft) > 0 ? (
            <button type="button" className="btn btn-secondary" onClick={() => setDraft(empty)}>
              {clearLabel}
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" onClick={() => onConfirm(draft)}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface ChoiceOption<V extends string> {
  value: V;
  label: string;
}

export interface ChoiceSheetProps<V extends string> {
  /** Button text and the sheet's heading: say WHAT is picked ("Food tags", "Areas to focus on"). */
  label: string;
  icon?: ReactNode;
  options: readonly ChoiceOption<V>[];
  value: readonly V[];
  onChange: (v: V[]) => void;
  hint?: string;
  clearLabel?: string;
  confirmLabel?: string;
  countLabel?: (n: number) => string;
  /** Show the chosen names under the button (default on). */
  showSummary?: boolean;
  /** At most this many; the other chips are greyed while the draft holds that many. */
  max?: number;
  disabled?: boolean;
}

/** Several choices from a list: one button + a sheet of toggle chips with Confirm / Clear (see `DraftSheet`). */
export function ChoiceSheet<V extends string>({
  label,
  icon,
  options,
  value,
  onChange,
  hint,
  clearLabel,
  confirmLabel,
  countLabel,
  showSummary = true,
  max,
  disabled,
}: ChoiceSheetProps<V>) {
  const chosen = options.filter((o) => value.includes(o.value));
  return (
    <DraftSheet<readonly V[]>
      label={label}
      icon={icon}
      value={value}
      count={(v) => v.length}
      empty={[]}
      onChange={(v) => {
        const known = options.map((o) => o.value);
        // keep the list's order; a value the list does not know (an old tag) is kept at the end
        onChange([...known.filter((x) => v.includes(x)), ...v.filter((x) => !known.includes(x))]);
      }}
      hint={hint}
      clearLabel={clearLabel}
      confirmLabel={confirmLabel}
      countLabel={countLabel}
      disabled={disabled}
      summary={showSummary && chosen.length > 0 ? chosen.map((o) => o.label).join(', ') : null}
    >
      {(draft, setDraft) => (
        <div className="chips" role="group" aria-label={label}>
          {options.map((o) => {
            const on = draft.includes(o.value);
            return (
              <button
                key={o.value}
                type="button"
                className="chip"
                aria-pressed={on}
                disabled={!on && max !== undefined && draft.length >= max}
                onClick={() =>
                  setDraft(on ? draft.filter((x) => x !== o.value) : [...draft, o.value])
                }
              >
                {o.label}
              </button>
            );
          })}
        </div>
      )}
    </DraftSheet>
  );
}
