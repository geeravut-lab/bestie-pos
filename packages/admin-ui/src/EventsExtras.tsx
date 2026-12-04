import { useState } from 'react';
import { eventMenuRows, formatTHB, parseEventSlots, slotSeatsLeft } from '@bestie/core';
import type { EventMenuDraftRow, EventRow, EventSlot } from '@bestie/core';
import { AppError, errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { draftEventMenu } from './aiApi';
import { preparePicture } from './imagePrep';
import type { PreparedPicture } from './imagePrep';
import { useRemote } from './useRemote';

type Named = { id: string; name: { th?: string; en?: string } };
const PHOTO_MAX = 400 * 1024;
const slotTitle = (s: EventSlot, lang: string) =>
  lang === 'en' && s.title.en ? s.title.en : s.title.th;
const when = (iso: string, lang: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(lang === 'th' ? 'th-TH' : 'en-GB', {
    timeZone: 'Asia/Bangkok',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
};

/**
 * An event that sells its seats through a tour slot (round 4, part 2): the shop's open slots near the event date with what is
 * sold, linked / unlinked through `link_event_slot` (stock.manage, audited). The event report then counts the slot's paid bills.
 * Shown only while the slot-booking module is on (or when a slot is already linked).
 */
export function EventSlotPanel({
  ctx,
  ev,
  canEdit,
  onChanged,
}: {
  ctx: PageContext;
  ev: EventRow;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { t, lang } = useI18n();
  const moduleOn = ctx.isModuleOn ? ctx.isModuleOn('slots.booking') : true;
  const [tick, setTick] = useState(0);
  const [pick, setPick] = useState('');
  const [error, setError] = useState<ErrorKey | null>(null);
  const data = useRemote(async () => {
    if (!moduleOn && !ev.slotId) return null;
    const r = await ctx.client.rpc('event_slots', { p: { event_id: ev.id } });
    if (r.error) throw new Error('load');
    return parseEventSlots(r.data);
  }, `event-slots:${ev.id}:${ev.slotId}:${tick}:${moduleOn}`);
  const d = data.data;
  if (!d || (!d.enabled && !d.linked)) return null;
  const money = (n: number) => formatTHB(n, lang === 'th' ? 'th-TH' : 'en-GB');
  const choices = d.choices.filter((c) => c.id !== d.linked?.id);
  const chosen = pick || choices[0]?.id || '';

  const link = async (slotId: string | null) => {
    setError(null);
    const r = await ctx.client.rpc('link_event_slot', {
      p: { event_id: ev.id, slot_id: slotId },
    });
    if (r.error)
      return setError(
        r.error.code === '42501'
          ? 'err_forbidden'
          : r.error.code === '0A000'
            ? 'err_feature_off'
            : 'err_save_failed',
      );
    setPick('');
    setTick((n) => n + 1);
    onChanged();
  };

  return (
    <section className="stack" aria-label={t.evSlotTitle}>
      <h3>{t.evSlotTitle}</h3>
      <p className="muted">{t.evSlotHint}</p>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {d.linked ? (
        <div className="member-head">
          <div className="stack">
            <strong>
              {fmt(t.evSlotLinked, {
                title: slotTitle(d.linked, lang),
                when: when(d.linked.startsAt, lang),
              })}
            </strong>
            <span className="muted tabular">
              {fmt(t.evSlotStats, {
                seats: d.linked.seats,
                capacity: d.linked.capacity,
                bookings: d.linked.bookings,
                deposits: money(d.linked.deposits),
                bills: d.linked.paidBills,
              })}
            </span>
          </div>
          {canEdit ? (
            <AsyncButton variant="secondary" onClick={() => link(null)}>
              {t.evSlotUnlink}
            </AsyncButton>
          ) : null}
        </div>
      ) : (
        <p className="muted">{t.evSlotNotLinked}</p>
      )}
      {canEdit && d.enabled ? (
        choices.length === 0 ? (
          <p className="muted">{t.evSlotNone}</p>
        ) : (
          <div className="form-grid">
            <div className="form-row">
              <label className="label" htmlFor={`evslot-${ev.id}`}>
                {t.evSlotPick}
              </label>
              <select
                id={`evslot-${ev.id}`}
                className="field"
                value={chosen}
                onChange={(e) => setPick(e.target.value)}
              >
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {fmt(t.evSlotOption, {
                      when: when(c.startsAt, lang),
                      title: slotTitle(c, lang),
                      left: slotSeatsLeft(c),
                    })}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-row">
              <AsyncButton disabled={!chosen} onClick={() => link(chosen)}>
                {t.evSlotLink}
              </AsyncButton>
            </div>
          </div>
        )
      ) : null}
    </section>
  );
}

type DraftRow = EventMenuDraftRow & { use: boolean; portionsText: string };

/**
 * "Draft the event menu with AI" (round 4, part 2): the chef's text or a photo / picture of the PDF page goes to the server
 * (`/api/stock/event-menu-draft`); the answer is only courses and dish names, matched here to the shop's own menu items. Every
 * line starts UNticked: the person ticks, fixes and saves — nothing is saved by the AI.
 */
export function EventMenuAiDraft({
  ctx,
  ev,
  storeId,
  menu,
  nextSort,
  onSaved,
}: {
  ctx: PageContext;
  ev: EventRow;
  storeId: string;
  menu: readonly Named[];
  nextSort: number;
  onSaved: (n: number) => void;
}) {
  const { t, lang } = useI18n();
  const [text, setText] = useState('');
  const [photo, setPhoto] = useState<PreparedPicture | null>(null);
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const nameOf = (id: string) => {
    const m = menu.find((x) => x.id === id);
    return m ? (lang === 'en' && m.name.en ? m.name.en : (m.name.th ?? '')) : '';
  };

  const attach = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      setPhoto(await preparePicture(file, { maxSide: 1600, maxBytes: PHOTO_MAX }));
    } catch {
      setError('err_save_failed');
    }
  };
  const read = async () => {
    setError(null);
    setProblem(null);
    setMsg(null);
    if (!photo && text.trim().length < 3) return setProblem(t.evAiNeedInput);
    try {
      const a = await draftEventMenu(ctx.client, storeId, {
        ...(text.trim() ? { text: text.trim() } : {}),
        ...(photo ? { photo } : {}),
      });
      if (!a.available) return setMsg(t.evAiOff);
      const found = eventMenuRows(
        a.draft,
        menu.map((m) => ({
          id: m.id,
          name: { th: m.name.th ?? '', ...(m.name.en ? { en: m.name.en } : {}) },
        })),
      );
      if (found.length === 0) return setMsg(t.evAiNone);
      setRows(
        found.map((r) => ({
          ...r,
          use: false,
          portionsText: r.portions === null ? '' : String(r.portions),
        })),
      );
      setMsg(fmt(t.evAiFound, { n: found.length }));
    } catch (e) {
      setError(e instanceof AppError ? e.code : 'err_unknown');
    }
  };
  const save = async () => {
    setProblem(null);
    const ticked = rows.filter((r) => r.use);
    const bad = ticked.some(
      (r) =>
        !(r.name.trim() || r.menuItemId) ||
        (r.portionsText.trim() !== '' && !/^\d{1,4}$/.test(r.portionsText.trim())),
    );
    if (ticked.length === 0 || bad) return setProblem(t.evAiNeedTick);
    const ins = await ctx.client.from('event_items').insert(
      ticked.map((r, i) => ({
        event_id: ev.id,
        org_id: ctx.orgId,
        store_id: storeId,
        course: r.course?.trim() || null,
        name: (r.name.trim() || nameOf(r.menuItemId ?? '')).slice(0, 80),
        menu_item_id: r.menuItemId || null,
        portions: r.portionsText.trim() === '' ? null : Number(r.portionsText.trim()),
        cost_total: null,
        sort: nextSort + i,
      })),
    );
    if (ins.error)
      return setError(ins.error.code === '42501' ? 'err_forbidden' : 'err_save_failed');
    setRows([]);
    setText('');
    setPhoto(null);
    setMsg(fmt(t.evAiSaved, { n: ticked.length }));
    onSaved(ticked.length);
  };
  const set = (i: number, patch: Partial<DraftRow>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <section className="stack" aria-label={t.evAiTitle}>
      <h3>{t.evAiTitle}</h3>
      <p className="muted">{t.evAiHint}</p>
      <div className="form-row">
        <label className="label" htmlFor={`evai-text-${ev.id}`}>
          {t.evAiText}
        </label>
        <textarea
          id={`evai-text-${ev.id}`}
          className="field"
          rows={4}
          maxLength={6000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor={`evai-photo-${ev.id}`}>
          {t.evAiPhoto}
        </label>
        <input
          id={`evai-photo-${ev.id}`}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="field"
          onChange={(e) => void attach(e.target.files?.[0])}
        />
      </div>
      {photo ? (
        <p className="muted">
          {fmt(t.evAiPhotoReady, { kb: String(Math.round(photo.bytes / 1024)) })}
        </p>
      ) : null}
      <div className="actions">
        <AsyncButton variant="secondary" onClick={read}>
          {t.evAiRead}
        </AsyncButton>
      </div>
      {msg ? <Notice kind="info">{msg}</Notice> : null}
      {problem ? (
        <p className="alert alert-error" role="alert">
          {problem}
        </p>
      ) : null}
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {rows.length > 0 ? (
        <>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t.evAiUse}</th>
                  <th>{t.evCourse}</th>
                  <th>{t.evDish}</th>
                  <th>{t.evFromMenu}</th>
                  <th>{t.evPortions}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`${t.evAiUse} ${r.name}`}
                        checked={r.use}
                        onChange={(e) => set(i, { use: e.target.checked })}
                      />
                    </td>
                    <td>
                      <input
                        className="field"
                        aria-label={`${t.evCourse} ${r.name}`}
                        maxLength={40}
                        value={r.course ?? ''}
                        onChange={(e) => set(i, { course: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        className="field"
                        aria-label={`${t.evDish} ${i + 1}`}
                        maxLength={80}
                        value={r.name}
                        onChange={(e) => set(i, { name: e.target.value })}
                      />
                    </td>
                    <td>
                      <select
                        className="field"
                        aria-label={`${t.evFromMenu} ${r.name}`}
                        value={r.menuItemId ?? ''}
                        onChange={(e) => set(i, { menuItemId: e.target.value || null })}
                      >
                        <option value="">{t.evAiNoMatch}</option>
                        {menu.map((m) => (
                          <option key={m.id} value={m.id}>
                            {nameOf(m.id)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        className="field tabular"
                        aria-label={`${t.evPortions} ${r.name}`}
                        inputMode="numeric"
                        value={r.portionsText}
                        onChange={(e) => set(i, { portionsText: e.target.value })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="actions">
            <AsyncButton onClick={save}>{t.evAiSave}</AsyncButton>
          </div>
        </>
      ) : null}
    </section>
  );
}
