import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@bestie/i18n';

/**
 * Choose a name that is already in use (an area / floor, a table zone, a menu section) or type a new one
 * (owner report 4 Dec 2026: the `<input list>` + `<datalist>` box could not be tapped on an Android phone — the list
 * popped up but a choice did nothing). This is a real `<select>` of the names in use, plus "Type a new name…", which
 * shows a text box under it. Nothing here depends on the browser's datalist support.
 */
export interface PickOrTypeProps {
  /** id of the `<select>`; a `<label htmlFor={id}>` outside names it. The text box gets `${id}-new`. */
  id: string;
  value: string;
  /** The names already in use ('' is ignored: `emptyLabel` stands for it). */
  options: readonly string[];
  onChange: (value: string) => void;
  /** Text of the '' choice (e.g. "General"); leave out when '' is not allowed. */
  emptyLabel?: string;
  maxLength?: number;
  className?: string;
}

const NEW = '\u0000new';

export function PickOrType({
  id,
  value,
  options,
  onChange,
  emptyLabel,
  maxLength = 40,
  className,
}: PickOrTypeProps) {
  const { t } = useI18n();
  const names = [...new Set(options.map((o) => o.trim()).filter(Boolean))];
  const known = (v: string) => (v === '' ? emptyLabel !== undefined : names.includes(v));
  const [typingChosen, setTyping] = useState(false);
  // A value that is not in the list (typed before, or set from outside) always shows the text box.
  const typing = typingChosen || !known(value);
  const box = useRef<HTMLInputElement>(null);
  const focusNext = useRef(false);

  useEffect(() => {
    if (typing && focusNext.current) {
      focusNext.current = false;
      box.current?.focus();
    }
  }, [typing]);

  const selected = typing ? NEW : value;
  return (
    <div className={`pick-or-type${className ? ` ${className}` : ''}`}>
      <select
        id={id}
        className="field"
        value={selected}
        onChange={(e) => {
          const v = e.target.value;
          if (v === NEW) {
            focusNext.current = true;
            setTyping(true);
            onChange('');
          } else {
            setTyping(false);
            onChange(v);
          }
        }}
      >
        {emptyLabel !== undefined ? <option value="">{emptyLabel}</option> : null}
        {names.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
        <option value={NEW}>{t.pickOrTypeNew}</option>
      </select>
      {typing ? (
        <input
          ref={box}
          id={`${id}-new`}
          className="field"
          aria-label={t.pickOrTypeNewLabel}
          placeholder={t.pickOrTypeNewLabel}
          maxLength={maxLength}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : null}
    </div>
  );
}
