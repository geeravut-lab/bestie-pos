import { useEffect, useRef, useState } from 'react';
import {
  FS_PRESETS,
  addDays,
  bangkokDate,
  bangkokTime,
  formatValueTenths,
  fsLabel,
  fsSentLater,
  parseFsLog,
  slotsOnDay,
} from '@bestie/core';
import type { FsPreset, FsRun, FsSlotStatus, FsTemplate } from '@bestie/core';
import { fmt, formatDateTime, useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice, useLiveSync } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { cachedRead, useOnline } from '@bestie/offline';
import { QueuedChecks, useQueuedChecks } from './FoodSafetyQueue';
import { FoodSafetyRunForm } from './FoodSafetyRunForm';
import { FoodSafetySheet } from './FoodSafetySheet';
import { FoodSafetyTemplateForm } from './FoodSafetyTemplateForm';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

const STATUS_BADGE: Record<FsSlotStatus, string> = {
  done: 'badge',
  late: 'badge badge-warn',
  missed: 'badge badge-warn',
  due: 'badge',
  upcoming: 'badge',
};

/** When a checklist is due, in words ("Every 2 hours 10:00–22:00", "Every Monday 09:00"). */
export function scheduleText(t: Dict, tpl: FsTemplate): string {
  if (tpl.schedule === 'every_hours')
    return fmt(t.fsSchedEveryLine, {
      n: tpl.everyHours ?? 1,
      from: tpl.fromTime ?? '',
      to: tpl.toTime ?? '',
    });
  if (tpl.schedule === 'weekly') return `${tx(t, `fsWeekday_${tpl.weekday ?? 1}`)} ${tpl.dueTime}`;
  return `${tx(t, `fsSched_${tpl.schedule}`)} ${tpl.dueTime}`;
}

/** Food-safety checklists of the shop (module `food.safety`): today's due checks, filling one, the checklists, the record. */
export function FoodSafetyPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const moduleOn = ctx.isModuleOn ? ctx.isModuleOn('food.safety') : true;
  const [today] = useState(() => bangkokDate(Date.now()));
  const [from, setFrom] = useState(() => addDays(today, -6));
  const [to, setTo] = useState(today);
  const [filling, setFilling] = useState<{ templateId: string; slotAt: string | null } | null>(
    null,
  );
  const [editing, setEditing] = useState<FsTemplate | 'new' | null>(null);
  const [preset, setPreset] = useState<FsPreset>('opening');
  const [photo, setPhoto] = useState<{ id: string; src: string } | null>(null);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success' | 'info'; text: string } | null>(null);

  // network first, the last good copy without signal (a check can be filled offline and waits in the outbox)
  const data = useRemote(async () => {
    if (!storeId) throw new Error('shop');
    const { data: raw, stale } = await cachedRead(`fs-log:${storeId}:${from}:${to}`, async () => {
      const [r, st] = await Promise.all([
        ctx.client.rpc('food_safety_log', { p: { store_id: storeId, from, to } }),
        ctx.client.from('stores').select('name').eq('id', storeId).maybeSingle(),
      ]);
      if (r.error) throw new Error('load');
      return { log: r.data as unknown, shop: (st.data as { name?: string } | null)?.name ?? '' };
    });
    return { ...parseFsLog(raw.log), shop: raw.shop, stale };
  }, `${storeId}:${from}:${to}`);
  const { reload } = data;
  useLiveSync(ctx.client, storeId ? [`store:${storeId}`] : [], reload);
  const online = useOnline();
  const queued = useQueuedChecks(storeId ?? '');
  const waiting = queued.filter((x) => x.entry.status === 'pending');
  // a queued check that went through: read the record again
  const waitingN = useRef(waiting.length);
  useEffect(() => {
    if (waiting.length < waitingN.current) reload();
    waitingN.current = waiting.length;
  }, [waiting.length, reload]);
  if (!storeId) return <Notice kind="error">{t.err_load_failed}</Notice>;
  const log = data.data;
  const tplOf = (id: string) => log?.templates.find((x) => x.id === id);
  const nameOf = (id: string) => {
    const x = tplOf(id);
    return x ? fsLabel(x.name, x.nameEn, lang) : '';
  };
  const runOf = (id: string | null): FsRun | undefined =>
    id ? log?.runs.find((r) => r.id === id) : undefined;
  const todays = log ? slotsOnDay(log.slots, today) : [];
  const canManage = log?.canManage ?? false;

  const addPreset = async () => {
    setMsg(null);
    const r = await ctx.client.rpc('add_food_safety_preset', {
      p: { store_id: storeId, preset },
    });
    if (r.error)
      return setMsg({
        kind: 'error',
        text:
          r.error.code === '23505'
            ? t.fsPresetTwice
            : r.error.code === '42501'
              ? t.err_forbidden
              : r.error.code === '0A000'
                ? t.fsOff
                : t.err_save_failed,
      });
    setMsg({ kind: 'success', text: t.fsPresetAdded });
    reload();
  };

  const showPhoto = (answerId: string) => async () => {
    const r = await ctx.client.rpc('food_safety_photo', { p_answer: answerId });
    const d = r.data as { mime?: string; data?: string } | null;
    if (r.error || !d?.data) return setMsg({ kind: 'error', text: t.fsPhotoGone });
    setPhoto({ id: answerId, src: `data:${d.mime ?? 'image/jpeg'};base64,${d.data}` });
  };

  const runForm = (templateId: string, slotAt: string | null) => {
    const tpl = tplOf(templateId);
    if (!tpl || filling?.templateId !== templateId || filling.slotAt !== slotAt) return null;
    return (
      <FoodSafetyRunForm
        ctx={ctx}
        storeId={storeId}
        template={tpl}
        slotAt={slotAt}
        onCancel={() => setFilling(null)}
        onQueued={(at) => {
          setFilling(null);
          setMsg({ kind: 'info', text: fmt(t.fsoQueued, { time: formatDateTime(lang, at) }) });
        }}
        onDone={(res) => {
          setFilling(null);
          setMsg(
            res.criticalFailed > 0
              ? { kind: 'info', text: t.fsSavedCritical }
              : res.failed > 0
                ? { kind: 'info', text: fmt(t.fsSavedFailed, { n: res.failed }) }
                : { kind: 'success', text: t.fsSaved },
          );
          reload();
        }}
      />
    );
  };

  const missedInPeriod = log?.slots.filter((s) => s.status === 'missed') ?? [];

  return (
    <div className="admin-page">
      <h1>{t.fsTitle}</h1>
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/equipment')}
        >
          {t.eqLink}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/fridges')}
        >
          {t.frLink}
        </button>
      </div>
      <Notice kind="info">{t.fsIntro}</Notice>
      {!moduleOn ? <Notice kind="info">{t.fsOff}</Notice> : null}
      {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {log?.stale ? <Notice kind="info">{t.fsoStale}</Notice> : null}
      {!online ? <p className="muted hint">{t.fsoOfflineNote}</p> : null}
      <QueuedChecks ctx={ctx} storeId={storeId} nameOf={nameOf} />

      <section className="card admin-card" aria-label={t.fsToday}>
        <h2>{t.fsToday}</h2>
        {log && todays.length === 0 ? <p className="muted">{t.fsNothingToday}</p> : null}
        <ul className="member-list">
          {todays.map((s) => {
            const tpl = tplOf(s.templateId);
            if (!tpl) return null;
            const run = runOf(s.runId);
            const onDevice = waiting.some(
              (x) => x.p.template_id === s.templateId && x.p.slot_at === s.slotAt,
            );
            const open = filling?.templateId === s.templateId && filling.slotAt === s.slotAt;
            return (
              <li
                key={`${s.templateId}:${s.slotAt}`}
                className={`member-row${open ? ' stock-active' : ''}`}
              >
                <div className="member-head">
                  <strong className="tabular">{bangkokTime(s.slotAt)}</strong>
                  <strong>{fsLabel(tpl.name, tpl.nameEn, lang)}</strong>
                  {onDevice && !run ? (
                    <span className="badge">{t.fsoWaiting}</span>
                  ) : (
                    <span className={STATUS_BADGE[s.status]}>{tx(t, `fsStatus_${s.status}`)}</span>
                  )}
                  <span className="muted">{tx(t, `fsRole_${tpl.role}`)}</span>
                </div>
                {run ? (
                  <p className="muted">
                    {fmt(t.fsDoneBy, { by: run.by ?? '', time: formatDateTime(lang, run.at) })}
                    {run.failed > 0 ? ` · ${fmt(t.fsFailedN, { n: run.failed })}` : ''}
                  </p>
                ) : null}
                {!run &&
                !onDevice &&
                tpl.canFill &&
                moduleOn &&
                (s.status === 'due' || s.status === 'missed') ? (
                  <div className="actions">
                    <AsyncButton
                      variant={open ? 'secondary' : 'primary'}
                      onClick={async () =>
                        setFilling(open ? null : { templateId: s.templateId, slotAt: s.slotAt })
                      }
                    >
                      {t.fsFill}
                    </AsyncButton>
                  </div>
                ) : null}
                {runForm(s.templateId, s.slotAt)}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card admin-card" aria-label={t.fsChecklists}>
        <h2>{t.fsChecklists}</h2>
        {canManage && moduleOn ? (
          <div className="form-row">
            <label className="label" htmlFor="fs-preset">
              {t.fsPresetPick}
            </label>
            <select
              id="fs-preset"
              className="field"
              value={preset}
              onChange={(e) => setPreset(e.target.value as FsPreset)}
            >
              {FS_PRESETS.map((p) => (
                <option key={p} value={p}>
                  {tx(t, `fsPreset_${p}`)}
                </option>
              ))}
            </select>
            <div className="actions">
              <AsyncButton onClick={addPreset}>{t.fsPresetAdd}</AsyncButton>
              <AsyncButton variant="secondary" onClick={async () => setEditing('new')}>
                {t.fsTplNew}
              </AsyncButton>
            </div>
          </div>
        ) : null}
        {editing === 'new' ? (
          <FoodSafetyTemplateForm
            ctx={ctx}
            storeId={storeId}
            template={null}
            onCancel={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              setMsg({ kind: 'success', text: t.fsTplSaved });
              reload();
            }}
          />
        ) : null}
        {log && log.templates.length === 0 ? <p className="muted">{t.fsNoChecklists}</p> : null}
        <ul className="member-list">
          {(log?.templates ?? []).map((tpl) => (
            <li key={tpl.id} className="member-row">
              <div className="member-head">
                <strong>{fsLabel(tpl.name, tpl.nameEn, lang)}</strong>
                <span className="badge">{scheduleText(t, tpl)}</span>
                <span className="muted">{tx(t, `fsRole_${tpl.role}`)}</span>
                {!tpl.active ? <span className="muted">{t.fsTplOff}</span> : null}
                {tpl.restricted ? <span className="badge">{t.fsRestrictedBadge}</span> : null}
              </div>
              <p className="muted">
                {fmt(t.fsItemsN, {
                  n: tpl.items.length,
                  critical: tpl.items.filter((i) => i.critical).length,
                })}
              </p>
              <div className="actions">
                {tpl.active && tpl.canFill && moduleOn ? (
                  <AsyncButton
                    variant="secondary"
                    onClick={async () =>
                      setFilling(
                        filling?.templateId === tpl.id && filling.slotAt === null
                          ? null
                          : { templateId: tpl.id, slotAt: null },
                      )
                    }
                  >
                    {t.fsFillExtra}
                  </AsyncButton>
                ) : null}
                {canManage ? (
                  <AsyncButton variant="secondary" onClick={async () => setEditing(tpl)}>
                    {t.fsTplEdit}
                  </AsyncButton>
                ) : null}
                {canManage ? (
                  // owner decision 4 Dec: hygiene answers are for managers; any checklist can be switched
                  <AsyncButton
                    variant="secondary"
                    onClick={async () => {
                      const r = await ctx.client.rpc('set_food_safety_restricted', {
                        p_template: tpl.id,
                        p_restricted: !tpl.restricted,
                      });
                      if (r.error)
                        return setMsg({
                          kind: 'error',
                          text: r.error.code === '42501' ? t.err_forbidden : t.err_save_failed,
                        });
                      setMsg({ kind: 'success', text: t.fsTplSaved });
                      reload();
                    }}
                  >
                    {tpl.restricted ? t.fsRestrictOff : t.fsRestrictOn}
                  </AsyncButton>
                ) : null}
              </div>
              {runForm(tpl.id, null)}
              {editing !== 'new' && editing?.id === tpl.id ? (
                <FoodSafetyTemplateForm
                  ctx={ctx}
                  storeId={storeId}
                  template={tpl}
                  onCancel={() => setEditing(null)}
                  onSaved={() => {
                    setEditing(null);
                    setMsg({ kind: 'success', text: t.fsTplSaved });
                    reload();
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="card admin-card" aria-label={t.fsRecord}>
        <h2>{t.fsRecord}</h2>
        <div className="form-row">
          <label className="label" htmlFor="fs-from">
            {t.frFrom}
          </label>
          <input
            id="fs-from"
            className="field"
            type="date"
            value={from}
            max={to}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
          />
          <label className="label" htmlFor="fs-to">
            {t.frTo}
          </label>
          <input
            id="fs-to"
            className="field"
            type="date"
            value={to}
            min={from}
            onChange={(e) => e.target.value && setTo(e.target.value)}
          />
        </div>
        {log ? (
          <p>
            {fmt(t.fsSummaryLine, {
              due: log.summary.due,
              onTime: log.summary.onTime,
              late: log.summary.late,
              missed: log.summary.missed,
              failed: log.summary.failed,
            })}
            {log.summary.onTimeBps !== null
              ? ` · ${fmt(t.fsOnTimePct, { pct: Math.round(log.summary.onTimeBps / 100) })}`
              : ''}
          </p>
        ) : null}
        {log && log.runs.length === 0 ? <p className="muted">{t.fsNoRuns}</p> : null}
        {log && log.runs.length > 0 ? (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t.fsColTime}</th>
                    <th>{t.fsColChecklist}</th>
                    <th>{t.fsColBy}</th>
                    <th>{t.fsColResult}</th>
                    <th>{t.fsColFailed}</th>
                  </tr>
                </thead>
                <tbody>
                  {log.runs.map((r) => (
                    <tr key={r.id}>
                      <td>
                        {formatDateTime(lang, r.at)}
                        {r.slotAt ? ` (${t.fsDue} ${bangkokTime(r.slotAt)})` : ''}
                        {fsSentLater(r) && r.receivedAt ? (
                          <div className="muted">
                            {fmt(t.fsoSentLater, { when: formatDateTime(lang, r.receivedAt) })}
                          </div>
                        ) : null}
                      </td>
                      <td>{nameOf(r.templateId) || r.name}</td>
                      <td>{r.by ?? ''}</td>
                      <td>
                        {r.onTime === null ? (
                          <span className="badge">{t.fsExtra}</span>
                        ) : r.onTime ? (
                          <span className="badge">{t.fsOnTime}</span>
                        ) : (
                          <span className="badge badge-warn">{t.fsLate}</span>
                        )}
                      </td>
                      <td>
                        {r.answers
                          .filter((a) => !a.passed)
                          .map((a) => (
                            <div key={a.id}>
                              {fsLabel(a.label, a.labelEn, lang)}
                              {a.valueV !== null ? ` ${formatValueTenths(a.valueV)}` : ''} ·{' '}
                              {tx(t, `fsAction_${a.action ?? 'other'}`)}: {a.actionNote}
                            </div>
                          ))}
                        {r.answers
                          .filter((a) => a.hasPhoto)
                          .map((a) => (
                            <AsyncButton key={a.id} variant="secondary" onClick={showPhoto(a.id)}>
                              {fmt(t.fsShowPhoto, { item: fsLabel(a.label, a.labelEn, lang) })}
                            </AsyncButton>
                          ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {photo ? (
              <figure className="card">
                <img src={photo.src} alt={t.fsPhotoAlt} className="fs-photo" />
                <button type="button" className="btn btn-secondary" onClick={() => setPhoto(null)}>
                  {t.fsPhotoClose}
                </button>
              </figure>
            ) : null}
            <div className="actions">
              <button type="button" className="btn btn-secondary" onClick={() => window.print()}>
                {t.fsPrint}
              </button>
            </div>
            <FoodSafetySheet
              shop={log.shop}
              from={from}
              to={to}
              runs={log.runs}
              missed={missedInPeriod}
              summary={log.summary}
              nameOf={nameOf}
            />
          </>
        ) : null}
      </section>
    </div>
  );
}
