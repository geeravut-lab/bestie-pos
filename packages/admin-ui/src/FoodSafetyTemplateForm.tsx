import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  FS_KINDS,
  FS_MAX_ITEMS,
  FS_ROLES,
  FS_SCHEDULES,
  FS_UNITS,
  formatValueTenths,
  parseValueTenths,
} from '@bestie/core';
import type { FsKind, FsRole, FsSchedule, FsTemplate, FsUnit } from '@bestie/core';
import { useI18n } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { tx } from './stockInput';

type DraftItem = {
  key: string;
  id: string | null;
  kind: FsKind;
  label: string;
  labelEn: string;
  unit: FsUnit;
  min: string;
  max: string;
  critical: boolean;
};
type Draft = {
  name: string;
  nameEn: string;
  schedule: FsSchedule;
  dueTime: string;
  weekday: string;
  everyHours: string;
  fromTime: string;
  toTime: string;
  grace: string;
  role: FsRole;
  active: boolean;
  items: DraftItem[];
};

const newKey = () => globalThis.crypto.randomUUID();
const blankItem = (): DraftItem => ({
  key: newKey(),
  id: null,
  kind: 'yesno',
  label: '',
  labelEn: '',
  unit: 'c',
  min: '',
  max: '',
  critical: false,
});

function toDraft(tpl: FsTemplate | null): Draft {
  if (!tpl)
    return {
      name: '',
      nameEn: '',
      schedule: 'daily',
      dueTime: '10:00',
      weekday: '1',
      everyHours: '2',
      fromTime: '10:00',
      toTime: '22:00',
      grace: '30',
      role: 'any',
      active: true,
      items: [blankItem()],
    };
  return {
    name: tpl.name,
    nameEn: tpl.nameEn ?? '',
    schedule: tpl.schedule,
    dueTime: tpl.dueTime,
    weekday: String(tpl.weekday ?? 1),
    everyHours: String(tpl.everyHours ?? 2),
    fromTime: tpl.fromTime ?? '10:00',
    toTime: tpl.toTime ?? '22:00',
    grace: String(tpl.graceMin),
    role: tpl.role,
    active: tpl.active,
    items: tpl.items.map((i) => ({
      key: i.id,
      id: i.id,
      kind: i.kind,
      label: i.label,
      labelEn: i.labelEn ?? '',
      unit: i.unit ?? 'c',
      min: i.minV === null ? '' : formatValueTenths(i.minV),
      max: i.maxV === null ? '' : formatValueTenths(i.maxV),
      critical: i.critical,
    })),
  };
}

/** Create or change a checklist: when it is due, who fills it, its items. Items left out are retired; answers keep their copy. */
export function FoodSafetyTemplateForm({
  ctx,
  storeId,
  template,
  onSaved,
  onCancel,
}: {
  ctx: PageContext;
  storeId: string;
  template: FsTemplate | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [d, setD] = useState<Draft>(() => toDraft(template));
  const [error, setError] = useState<string | null>(null);
  const setItem = (key: string, patch: Partial<DraftItem>) =>
    setD((x) => ({ ...x, items: x.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) }));

  const save = async () => {
    const items: Record<string, unknown>[] = [];
    for (const i of d.items) {
      const min = i.min.trim() === '' ? null : parseValueTenths(i.min);
      const max = i.max.trim() === '' ? null : parseValueTenths(i.max);
      if (!i.label.trim()) return setError(t.fsTplBad);
      if (i.kind === 'number') {
        if ((i.min.trim() !== '' && min === null) || (i.max.trim() !== '' && max === null))
          return setError(t.fsTplBad);
        if (min === null && max === null) return setError(t.fsTplNeedRange);
        if (min !== null && max !== null && min >= max) return setError(t.fsTplNeedRange);
      }
      items.push({
        ...(i.id ? { id: i.id } : {}),
        kind: i.kind,
        label: i.label.trim(),
        label_en: i.labelEn.trim() || null,
        unit: i.kind === 'number' ? i.unit : null,
        min_v: i.kind === 'number' ? min : null,
        max_v: i.kind === 'number' ? max : null,
        critical: i.critical,
      });
    }
    const grace = Number(d.grace);
    if (
      !d.name.trim() ||
      items.length === 0 ||
      !Number.isInteger(grace) ||
      grace < 0 ||
      grace > 240
    )
      return setError(t.fsTplBad);
    setError(null);
    const r = await ctx.client.rpc('save_food_safety_template', {
      p: {
        store_id: storeId,
        ...(template ? { id: template.id } : {}),
        name: d.name.trim(),
        name_en: d.nameEn.trim() || null,
        schedule: d.schedule,
        due_time: d.dueTime,
        weekday: d.schedule === 'weekly' ? Number(d.weekday) : null,
        every_hours: d.schedule === 'every_hours' ? Number(d.everyHours) : null,
        from_time: d.schedule === 'every_hours' ? d.fromTime : null,
        to_time: d.schedule === 'every_hours' ? d.toTime : null,
        grace_min: grace,
        role: d.role,
        active: d.active,
        items,
      },
    });
    if (r.error)
      return setError(
        r.error.code === '42501'
          ? t.err_forbidden
          : r.error.code === '0A000'
            ? t.fsOff
            : r.error.code === '23514' || r.error.code === '22023'
              ? t.fsTplBad
              : t.err_save_failed,
      );
    onSaved();
  };

  const field = (id: string, label: string, el: ReactNode) => (
    <div className="form-row">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {el}
    </div>
  );

  return (
    <form
      className="card admin-card auth-form"
      onSubmit={(e) => e.preventDefault()}
      aria-label={template ? t.fsTplEdit : t.fsTplNew}
    >
      <h3>{template ? t.fsTplEdit : t.fsTplNew}</h3>
      {field(
        'fst-name',
        t.fsTplName,
        <input
          id="fst-name"
          className="field"
          maxLength={80}
          value={d.name}
          onChange={(e) => setD({ ...d, name: e.target.value })}
        />,
      )}
      {field(
        'fst-name-en',
        t.fsTplNameEn,
        <input
          id="fst-name-en"
          className="field"
          maxLength={80}
          value={d.nameEn}
          onChange={(e) => setD({ ...d, nameEn: e.target.value })}
        />,
      )}
      {field(
        'fst-sched',
        t.fsTplSchedule,
        <select
          id="fst-sched"
          className="field"
          value={d.schedule}
          onChange={(e) => setD({ ...d, schedule: e.target.value as FsSchedule })}
        >
          {FS_SCHEDULES.map((s) => (
            <option key={s} value={s}>
              {tx(t, `fsSched_${s}`)}
            </option>
          ))}
        </select>,
      )}
      {d.schedule === 'every_hours' ? (
        <>
          {field(
            'fst-every',
            t.fsTplEveryHours,
            <input
              id="fst-every"
              className="field"
              type="number"
              min={1}
              max={12}
              value={d.everyHours}
              onChange={(e) => setD({ ...d, everyHours: e.target.value })}
            />,
          )}
          {field(
            'fst-from',
            t.fsTplFrom,
            <input
              id="fst-from"
              className="field"
              type="time"
              value={d.fromTime}
              onChange={(e) => setD({ ...d, fromTime: e.target.value })}
            />,
          )}
          {field(
            'fst-to',
            t.fsTplTo,
            <input
              id="fst-to"
              className="field"
              type="time"
              value={d.toTime}
              onChange={(e) => setD({ ...d, toTime: e.target.value })}
            />,
          )}
        </>
      ) : (
        field(
          'fst-due',
          t.fsTplDueTime,
          <input
            id="fst-due"
            className="field"
            type="time"
            value={d.dueTime}
            onChange={(e) => setD({ ...d, dueTime: e.target.value })}
          />,
        )
      )}
      {d.schedule === 'weekly'
        ? field(
            'fst-wd',
            t.fsTplWeekday,
            <select
              id="fst-wd"
              className="field"
              value={d.weekday}
              onChange={(e) => setD({ ...d, weekday: e.target.value })}
            >
              {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                <option key={n} value={String(n)}>
                  {tx(t, `fsWeekday_${n}`)}
                </option>
              ))}
            </select>,
          )
        : null}
      {field(
        'fst-grace',
        t.fsTplGrace,
        <input
          id="fst-grace"
          className="field"
          type="number"
          min={0}
          max={240}
          value={d.grace}
          onChange={(e) => setD({ ...d, grace: e.target.value })}
        />,
      )}
      {field(
        'fst-role',
        t.fsTplRole,
        <select
          id="fst-role"
          className="field"
          value={d.role}
          onChange={(e) => setD({ ...d, role: e.target.value as FsRole })}
        >
          {FS_ROLES.map((r) => (
            <option key={r} value={r}>
              {tx(t, `fsRole_${r}`)}
            </option>
          ))}
        </select>,
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={d.active}
          onChange={(e) => setD({ ...d, active: e.target.checked })}
        />{' '}
        {t.fsTplActive}
      </label>

      <h4>{t.fsTplItems}</h4>
      {d.items.map((i, n) => (
        <fieldset key={i.key} className="fs-item">
          <legend>{`${n + 1}.`}</legend>
          {field(
            `fsi-kind-${i.key}`,
            t.fsItemKind,
            <select
              id={`fsi-kind-${i.key}`}
              className="field"
              value={i.kind}
              onChange={(e) => setItem(i.key, { kind: e.target.value as FsKind })}
            >
              {FS_KINDS.map((k) => (
                <option key={k} value={k}>
                  {tx(t, `fsKind_${k}`)}
                </option>
              ))}
            </select>,
          )}
          {field(
            `fsi-label-${i.key}`,
            t.fsItemLabel,
            <input
              id={`fsi-label-${i.key}`}
              className="field"
              maxLength={160}
              value={i.label}
              onChange={(e) => setItem(i.key, { label: e.target.value })}
            />,
          )}
          {field(
            `fsi-label-en-${i.key}`,
            t.fsItemLabelEn,
            <input
              id={`fsi-label-en-${i.key}`}
              className="field"
              maxLength={160}
              value={i.labelEn}
              onChange={(e) => setItem(i.key, { labelEn: e.target.value })}
            />,
          )}
          {i.kind === 'number' ? (
            <>
              {field(
                `fsi-unit-${i.key}`,
                t.fsItemUnit,
                <select
                  id={`fsi-unit-${i.key}`}
                  className="field"
                  value={i.unit}
                  onChange={(e) => setItem(i.key, { unit: e.target.value as FsUnit })}
                >
                  {FS_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {tx(t, `fsUnit_${u}`)}
                    </option>
                  ))}
                </select>,
              )}
              {field(
                `fsi-min-${i.key}`,
                t.fsItemMin,
                <input
                  id={`fsi-min-${i.key}`}
                  className="field"
                  inputMode="decimal"
                  value={i.min}
                  onChange={(e) => setItem(i.key, { min: e.target.value })}
                />,
              )}
              {field(
                `fsi-max-${i.key}`,
                t.fsItemMax,
                <input
                  id={`fsi-max-${i.key}`}
                  className="field"
                  inputMode="decimal"
                  value={i.max}
                  onChange={(e) => setItem(i.key, { max: e.target.value })}
                />,
              )}
            </>
          ) : null}
          <label className="check">
            <input
              type="checkbox"
              checked={i.critical}
              onChange={(e) => setItem(i.key, { critical: e.target.checked })}
            />{' '}
            {t.fsItemCritical}
          </label>
          {d.items.length > 1 ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setD({ ...d, items: d.items.filter((x) => x.key !== i.key) })}
            >
              {t.fsItemRemove}
            </button>
          ) : null}
        </fieldset>
      ))}
      {d.items.length < FS_MAX_ITEMS ? (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setD({ ...d, items: [...d.items, blankItem()] })}
        >
          {t.fsItemAdd}
        </button>
      ) : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="actions">
        <AsyncButton type="submit" onClick={save}>
          {t.fsTplSave}
        </AsyncButton>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          {t.menuCancel}
        </button>
      </div>
    </form>
  );
}
