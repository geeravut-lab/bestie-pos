import { GENDER_KEYS, PARTY_ORIGINS, PARTY_TYPES, genderRoom } from '@bestie/core';
import type { GenderKey, Party } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';

type CountKey = 'adults' | 'children' | GenderKey;

/**
 * Party chips (restaurant ops round 5): who sits at the table as GROUP counts — adults, children, the kind of party and
 * where the guests come from; gender counts only when the shop's switch is on. Never a name or anything about one person.
 * Kind of party and origin are labelled drop-downs (owner order 4 Dec 2026). Every change hands the whole new party to `onChange` (the till saves it locally and queues it like the guest count).
 */
export function PartyChips({
  party,
  gender,
  onChange,
  idPrefix,
}: {
  party: Party | null;
  gender: boolean;
  onChange: (p: Party | null) => void;
  idPrefix: string;
}) {
  const { t } = useI18n();
  const p: Party = party ?? {};
  const heads = (p.adults ?? 0) + (p.children ?? 0);
  const set = (patch: Party) => onChange({ ...p, ...patch });
  const setCount = (k: CountKey, n: number) => set({ [k]: n } as Party);
  const label = (k: CountKey) =>
    k === 'adults' ? t.pzAdults : k === 'children' ? t.pzChildren : t[`pzGender_${k}`];
  const stepper = (k: CountKey, max: number) => {
    const n = p[k] ?? 0;
    return (
      <div className="party-count" key={k}>
        <span id={`${idPrefix}-${k}`}>{label(k)}</span>
        <div className="qty-stepper" role="group" aria-labelledby={`${idPrefix}-${k}`}>
          <button
            type="button"
            aria-label={fmt(t.pzLess, { name: label(k) })}
            disabled={n <= 0}
            onClick={() => setCount(k, n - 1)}
          >
            −
          </button>
          <output className="tabular">{n}</output>
          <button
            type="button"
            aria-label={fmt(t.pzMoreOf, { name: label(k) })}
            disabled={n >= max}
            onClick={() => setCount(k, n + 1)}
          >
            +
          </button>
        </div>
      </div>
    );
  };
  return (
    <div className="party-chips">
      <div className="party-counts">
        {stepper('adults', 99)}
        {stepper('children', 99)}
      </div>
      <div className="form-row">
        <label className="label" htmlFor={`${idPrefix}-type`}>
          {t.pzType}
        </label>
        <select
          id={`${idPrefix}-type`}
          className="field"
          value={p.type ?? ''}
          onChange={(e) =>
            set({ type: e.target.value ? (e.target.value as Party['type']) : undefined })
          }
        >
          <option value="">{t.pzNotSet}</option>
          {PARTY_TYPES.map((k) => (
            <option key={k} value={k}>
              {t[`pzType_${k}`]}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label className="label" htmlFor={`${idPrefix}-origin`}>
          {t.pzOrigin}
        </label>
        <select
          id={`${idPrefix}-origin`}
          className="field"
          value={p.origin ?? ''}
          onChange={(e) =>
            set({ origin: e.target.value ? (e.target.value as Party['origin']) : undefined })
          }
        >
          <option value="">{t.pzNotSet}</option>
          {PARTY_ORIGINS.map((k) => (
            <option key={k} value={k}>
              {t[`pzOrigin_${k}`]}
            </option>
          ))}
        </select>
      </div>
      {gender ? (
        <>
          <p className="label">{t.pzGender}</p>
          <div className="party-counts">
            {GENDER_KEYS.map((k) => stepper(k, (p[k] ?? 0) + genderRoom(p, heads)))}
          </div>
        </>
      ) : null}
      {party ? (
        <button type="button" className="btn btn-secondary" onClick={() => onChange(null)}>
          {t.pzClear}
        </button>
      ) : null}
    </div>
  );
}
