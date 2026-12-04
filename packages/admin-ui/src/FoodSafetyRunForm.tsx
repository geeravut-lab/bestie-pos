import { useState } from 'react';
import {
  FS_ACTIONS,
  MENU_IMAGE_MAX_BYTES,
  answerPasses,
  answerPayload,
  formatValueTenths,
  fsLabel,
  runProblems,
} from '@bestie/core';
import type { FsAction, FsDraftAnswer, FsItem, FsTemplate } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { preparePicture } from './imagePrep';
import type { PreparedPicture } from './imagePrep';
import { tx } from './stockInput';

/** The allowed range of a number item in words ("75.0 °C or above", "50.0 to 100.0 ppm"). */
export function rangeText(t: Dict, it: FsItem): string {
  const unit = tx(t, `fsUnit_${it.unit ?? 'other'}`);
  if (it.minV !== null && it.maxV !== null)
    return fmt(t.fsRangeBoth, {
      min: formatValueTenths(it.minV),
      max: formatValueTenths(it.maxV),
      unit,
    });
  if (it.minV !== null) return fmt(t.fsRangeMin, { min: formatValueTenths(it.minV), unit });
  return fmt(t.fsRangeMax, { max: formatValueTenths(it.maxV ?? 0), unit });
}

/** One checklist filled on a tablet / phone: a tap per yes-no, a number field, a photo; a failed item asks what was done. */
export function FoodSafetyRunForm({
  ctx,
  template,
  slotAt,
  onDone,
  onCancel,
}: {
  ctx: PageContext;
  template: FsTemplate;
  slotAt: string | null;
  onDone: (result: { failed: number; criticalFailed: number }) => void;
  onCancel: () => void;
}) {
  const { t, lang } = useI18n();
  const [answers, setAnswers] = useState<Record<string, FsDraftAnswer>>({});
  const [photos, setPhotos] = useState<Record<string, PreparedPicture>>({});
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [clientId] = useState(() => globalThis.crypto.randomUUID());
  const set = (id: string, patch: FsDraftAnswer) =>
    setAnswers((a) => ({ ...a, [id]: { ...a[id], ...patch } }));

  const attach = async (it: FsItem, file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const pic = await preparePicture(file, { maxSide: 1280, maxBytes: MENU_IMAGE_MAX_BYTES });
      setPhotos((p) => ({ ...p, [it.id]: pic }));
      set(it.id, { photo: true });
    } catch {
      setError(t.fsPhotoBad);
    }
  };

  const submit = async () => {
    const { missing, needAction } = runProblems(template.items, answers);
    if (missing.length > 0) return setError(t.fsMissing);
    if (needAction.length > 0) return setError(t.fsNeedAction);
    setError(null);
    const r = await ctx.client.rpc('submit_food_safety_run', {
      p: {
        client_id: clientId,
        template_id: template.id,
        slot_at: slotAt,
        note: note.trim() || null,
        answers: template.items.map((it) => {
          const pic = photos[it.id];
          return {
            ...answerPayload(it, answers[it.id] ?? {}),
            ...(pic ? { photo: { mime: pic.mime, data: pic.base64 } } : {}),
          };
        }),
      },
    });
    if (r.error)
      return setError(
        r.error.code === '42501'
          ? t.fsNotYourRole
          : r.error.code === '23505'
            ? t.fsAlreadyDone
            : r.error.code === '0A000'
              ? t.fsOff
              : r.error.code === '23514'
                ? t.fsNeedAction
                : t.err_save_failed,
      );
    const d = (r.data ?? {}) as { failed?: number; critical_failed?: number };
    onDone({ failed: Number(d.failed ?? 0), criticalFailed: Number(d.critical_failed ?? 0) });
  };

  return (
    <form
      className="auth-form stock-panel"
      onSubmit={(e) => e.preventDefault()}
      aria-label={fsLabel(template.name, template.nameEn, lang)}
    >
      {template.items.map((it) => {
        const a = answers[it.id];
        const pass = answerPasses(it, a);
        const label = fsLabel(it.label, it.labelEn, lang);
        const fid = `fs-${template.id}-${it.id}`;
        return (
          <fieldset key={it.id} className={`fs-item${pass === false ? ' is-failed' : ''}`}>
            <legend>
              {label}{' '}
              {it.critical ? <span className="badge badge-warn">{t.fsCritical}</span> : null}
            </legend>
            {it.kind === 'yesno' ? (
              <div className="actions" role="group" aria-label={label}>
                <button
                  type="button"
                  className={`btn ${a?.yes === true ? 'btn-primary' : 'btn-secondary'}`}
                  aria-pressed={a?.yes === true}
                  onClick={() => set(it.id, { yes: true })}
                >
                  {t.fsYes}
                </button>
                <button
                  type="button"
                  className={`btn ${a?.yes === false ? 'btn-primary' : 'btn-secondary'}`}
                  aria-pressed={a?.yes === false}
                  onClick={() => set(it.id, { yes: false })}
                >
                  {t.fsNo}
                </button>
              </div>
            ) : null}
            {it.kind === 'number' ? (
              <div className="form-row">
                <label className="label" htmlFor={fid}>
                  {rangeText(t, it)}
                </label>
                <input
                  id={fid}
                  className="field"
                  inputMode="decimal"
                  value={a?.value ?? ''}
                  onChange={(e) => set(it.id, { value: e.target.value })}
                />
              </div>
            ) : null}
            {it.kind === 'text' ? (
              <input
                id={fid}
                className="field"
                aria-label={label}
                maxLength={300}
                value={a?.text ?? ''}
                onChange={(e) => set(it.id, { text: e.target.value })}
              />
            ) : null}
            {it.kind === 'photo' ? (
              <>
                <input
                  id={fid}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  capture="environment"
                  className="field"
                  aria-label={label}
                  onChange={(e) => void attach(it, e.target.files?.[0])}
                />
                {photos[it.id] ? (
                  <p className="muted">
                    {fmt(t.fsPhotoReady, { kb: String(Math.round(photos[it.id]!.bytes / 1024)) })}
                  </p>
                ) : null}
              </>
            ) : null}
            {pass === false ? (
              <div className="form-row">
                <label className="label" htmlFor={`${fid}-act`}>
                  {t.fsAction}
                </label>
                <select
                  id={`${fid}-act`}
                  className="field"
                  value={a?.action ?? ''}
                  onChange={(e) => set(it.id, { action: e.target.value as FsAction | '' })}
                >
                  <option value="">{t.fsActionPick}</option>
                  {FS_ACTIONS.map((x) => (
                    <option key={x} value={x}>
                      {tx(t, `fsAction_${x}`)}
                    </option>
                  ))}
                </select>
                <label className="label" htmlFor={`${fid}-note`}>
                  {t.fsActionNote}
                </label>
                <input
                  id={`${fid}-note`}
                  className="field"
                  maxLength={300}
                  value={a?.actionNote ?? ''}
                  onChange={(e) => set(it.id, { actionNote: e.target.value })}
                />
              </div>
            ) : null}
          </fieldset>
        );
      })}
      <div className="form-row">
        <label className="label" htmlFor={`fs-note-${template.id}`}>
          {t.fsRunNote}
        </label>
        <input
          id={`fs-note-${template.id}`}
          className="field"
          maxLength={300}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="actions">
        <AsyncButton type="submit" onClick={submit}>
          {t.fsSubmit}
        </AsyncButton>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          {t.menuCancel}
        </button>
      </div>
    </form>
  );
}
