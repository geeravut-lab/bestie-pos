import { useState } from 'react';
import {
  FRIDGE_DEFAULT_RANGE,
  FRIDGE_KINDS,
  FRIDGE_SENSOR_SAMPLE,
  addDays,
  bangkokDate,
  formatTenths,
  fridgeTimeInRange,
  inRangeBps,
  outOfRange,
  parseFridgeKpis,
  parseFridgeLog,
  parseTenths,
  readingsOnDay,
} from '@bestie/core';
import type { Fridge, FridgeKind } from '@bestie/core';
import { fmt, formatDateTime, useI18n } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice, useLiveSync } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { FridgeKpiView } from './FridgeKpiView';
import { FridgeLogSheet } from './FridgeLogSheet';
import { bpsToPct } from './StockLots';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

type Draft = {
  id: string | null;
  name: string;
  kind: FridgeKind;
  min: string;
  max: string;
  perDay: string;
  active: boolean;
};
type Reading = { temp: string; note: string; action: string };
const blankReading: Reading = { temp: '', note: '', action: '' };

/** Fridges and freezers of the shop, today's readings, open alerts and the log (module `fridge.log`). */
export function FridgesPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const has = (p: string) => ctx.isOwner || ctx.permissions.includes(p as never);
  const canManage = has('stock.manage') || has('report.view');
  const moduleOn = ctx.isModuleOn ? ctx.isModuleOn('fridge.log') : true;
  const [today] = useState(() => bangkokDate(Date.now()));
  const [from, setFrom] = useState(() => addDays(today, -6));
  const [to, setTo] = useState(today);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [reading, setReading] = useState<{ id: string; r: Reading } | null>(null);
  const [ackNote, setAckNote] = useState('');
  const [key, setKey] = useState<{ id: string; value: string } | null>(null);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success' | 'info'; text: string } | null>(null);

  const data = useRemote(async () => {
    if (!storeId) throw new Error('shop');
    const [r, st, k] = await Promise.all([
      ctx.client.rpc('fridge_log', { p: { store_id: storeId, from, to } }),
      ctx.client.from('stores').select('name').eq('id', storeId).maybeSingle(),
      ctx.client.rpc('fridge_kpis', { p: { store_id: storeId, from, to } }),
    ]);
    if (r.error) throw new Error('load');
    return {
      ...parseFridgeLog(r.data),
      shop: (st.data as { name?: string } | null)?.name ?? '',
      kpis: k.error ? [] : parseFridgeKpis(k.data),
      loadedAt: Date.now(),
    };
  }, `${storeId}:${from}:${to}`);
  const { reload } = data;
  useLiveSync(ctx.client, storeId ? [`store:${storeId}`] : [], reload);
  if (!storeId) return <Notice kind="error">{t.err_load_failed}</Notice>;
  const log = data.data;
  const shop = log?.shop ?? '';
  const origin = globalThis.location?.origin ?? '';
  const nameOf = (id: string) => log?.fridges.find((f) => f.id === id)?.name ?? '';

  const fail = (code?: string) =>
    setMsg({
      kind: 'error',
      text:
        code === '42501'
          ? t.err_forbidden
          : code === '0A000'
            ? t.frOff
            : code === '23514' || code === '22023'
              ? t.frBadRange
              : t.err_save_failed,
    });

  const saveFridge = async () => {
    if (!draft) return;
    const min = parseTenths(draft.min);
    const max = parseTenths(draft.max);
    const perDay = Number(draft.perDay);
    if (
      !draft.name.trim() ||
      min === null ||
      max === null ||
      min >= max ||
      !Number.isInteger(perDay) ||
      perDay < 0 ||
      perDay > 24
    )
      return setMsg({ kind: 'error', text: t.frBadRange });
    setMsg(null);
    const r = await ctx.client.rpc('save_fridge', {
      p: {
        store_id: storeId,
        id: draft.id,
        name: draft.name.trim(),
        kind: draft.kind,
        min_t: min,
        max_t: max,
        per_day: perDay,
        active: draft.active,
      },
    });
    if (r.error) return fail(r.error.code);
    setDraft(null);
    setMsg({ kind: 'success', text: t.pfSaved });
    reload();
  };

  const record = (f: Fridge) => async () => {
    if (!reading || reading.id !== f.id) return;
    const temp = parseTenths(reading.r.temp);
    if (temp === null) return setMsg({ kind: 'error', text: t.frBadTemp });
    const out = outOfRange(temp, f);
    if (out && reading.r.action.trim().length < 3)
      return setMsg({ kind: 'error', text: t.frNeedAction });
    setMsg(null);
    const r = await ctx.client.rpc('record_fridge_reading', {
      p: {
        fridge_id: f.id,
        temp_t: temp,
        note: reading.r.note.trim() || null,
        action: reading.r.action.trim() || null,
        client_id: globalThis.crypto.randomUUID(),
      },
    });
    if (r.error)
      return r.error.code === '23514'
        ? setMsg({ kind: 'error', text: t.frNeedAction })
        : fail(r.error.code);
    setReading(null);
    setMsg({ kind: out ? 'info' : 'success', text: out ? t.frSavedAlert : t.frSaved });
    reload();
  };

  const ack = (readingId: string) => async () => {
    setMsg(null);
    const r = await ctx.client.rpc('ack_fridge_alert', {
      p: { reading_id: readingId, note: ackNote.trim() || null },
    });
    if (r.error) return fail(r.error.code);
    setAckNote('');
    setMsg({ kind: 'success', text: fmt(t.frAcked, { n: Number(r.data ?? 0) }) });
    reload();
  };

  const makeKey = (id: string) => async () => {
    setMsg(null);
    const r = await ctx.client.rpc('rotate_fridge_key', { p_fridge: id });
    if (r.error) return fail(r.error.code);
    if (typeof r.data === 'string') setKey({ id, value: r.data });
    reload();
  };

  const at = (iso: string) => formatDateTime(lang, iso);

  return (
    <div className="admin-page">
      <h1>{t.frTitle}</h1>
      <Notice kind="info">{t.frIntro}</Notice>
      {!moduleOn ? <Notice kind="info">{t.frOff}</Notice> : null}
      {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}

      {canManage ? (
        <div className="actions">
          <AsyncButton
            variant="secondary"
            onClick={async () => {
              const d = FRIDGE_DEFAULT_RANGE.fridge;
              setDraft({
                id: null,
                name: '',
                kind: 'fridge',
                min: formatTenths(d.min),
                max: formatTenths(d.max),
                perDay: '2',
                active: true,
              });
            }}
          >
            {t.frAdd}
          </AsyncButton>
        </div>
      ) : null}
      {draft ? (
        <form
          className="card admin-card auth-form"
          onSubmit={(e) => e.preventDefault()}
          aria-label={draft.id ? t.frEdit : t.frAdd}
        >
          <div className="form-row">
            <label className="label" htmlFor="fr-name">
              {t.frName}
            </label>
            <input
              id="fr-name"
              className="field"
              maxLength={40}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="fr-kind">
              {t.frKind}
            </label>
            <select
              id="fr-kind"
              className="field"
              value={draft.kind}
              onChange={(e) => {
                const kind = e.target.value as FridgeKind;
                const d = FRIDGE_DEFAULT_RANGE[kind];
                setDraft({ ...draft, kind, min: formatTenths(d.min), max: formatTenths(d.max) });
              }}
            >
              {FRIDGE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {tx(t, `frKind_${k}`)}
                </option>
              ))}
            </select>
          </div>
          {(
            [
              ['fr-min', t.frMin, 'min'],
              ['fr-max', t.frMax, 'max'],
              ['fr-perday', t.frPerDay, 'perDay'],
            ] as const
          ).map(([id, label, field]) => (
            <div key={id} className="form-row">
              <label className="label" htmlFor={id}>
                {label}
              </label>
              <input
                id={id}
                className="field"
                inputMode="decimal"
                value={draft[field]}
                onChange={(e) => setDraft({ ...draft, [field]: e.target.value })}
              />
            </div>
          ))}
          <label className="check">
            <input
              type="checkbox"
              checked={draft.active}
              onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
            />{' '}
            {t.frActive}
          </label>
          <div className="actions">
            <AsyncButton type="submit" onClick={saveFridge}>
              {t.frSave}
            </AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setDraft(null)}>
              {t.menuCancel}
            </button>
          </div>
        </form>
      ) : null}

      {log && log.fridges.length === 0 ? <p className="muted">{t.frNone}</p> : null}
      <ul className="member-list">
        {(log?.fridges ?? []).map((f) => {
          const todays = readingsOnDay(log?.readings ?? [], f.id, today);
          const open = reading?.id === f.id;
          // today so far, from the readings already on screen (the log reaches today)
          const todayKpi =
            to === today
              ? fridgeTimeInRange(
                  (log?.readings ?? []).filter((x) => x.fridgeId === f.id),
                  {
                    minT: f.minT,
                    maxT: f.maxT,
                    maxGapMin: log?.kpis.find((k) => k.id === f.id)?.maxGapMin ?? null,
                  },
                  today,
                  today,
                  log?.loadedAt ?? 0,
                )[0]
              : undefined;
          const todayBps = todayKpi ? inRangeBps(todayKpi) : null;
          return (
            <li key={f.id} className={`member-row${f.openAlert ? ' stock-active' : ''}`}>
              <div className="member-head">
                <strong>{f.name}</strong>
                <span className="muted">{tx(t, `frKind_${f.kind}`)}</span>
                <span className="badge">
                  {fmt(t.frRange, { min: formatTenths(f.minT), max: formatTenths(f.maxT) })}
                </span>
                {!f.active ? <span className="muted">—</span> : null}
              </div>
              <p className="muted">
                {f.last?.outOfRange ? <span className="badge badge-warn">{t.frOut}</span> : null}{' '}
                {f.last
                  ? fmt(t.frLast, { temp: formatTenths(f.last.tempT), time: at(f.last.at) })
                  : t.frNoReading}
                {f.perDay > 0 ? ` · ${fmt(t.frToday, { n: todays.length, need: f.perDay })}` : null}
                {todayBps !== null && todays.length > 0
                  ? ` · ${fmt(t.frKpiToday, { pct: bpsToPct(todayBps) })}`
                  : null}
              </p>
              {f.openAlert ? (
                <div className="card" role="alert">
                  <p>
                    <strong>{t.frAlertOpen}</strong>
                  </p>
                  {canManage ? (
                    <>
                      <div className="form-row">
                        <label className="label" htmlFor={`fr-ack-${f.id}`}>
                          {t.frAckNote}
                        </label>
                        <input
                          id={`fr-ack-${f.id}`}
                          className="field"
                          maxLength={200}
                          value={ackNote}
                          onChange={(e) => setAckNote(e.target.value)}
                        />
                      </div>
                      <div className="actions">
                        <AsyncButton onClick={ack(f.openAlert)}>{t.frAck}</AsyncButton>
                      </div>
                    </>
                  ) : null}
                </div>
              ) : null}
              {open ? (
                <form
                  className="auth-form stock-panel"
                  onSubmit={(e) => e.preventDefault()}
                  aria-label={t.frRecord}
                >
                  <div className="form-row">
                    <label className="label" htmlFor={`fr-temp-${f.id}`}>
                      {t.frTemp}
                    </label>
                    <input
                      id={`fr-temp-${f.id}`}
                      className="field"
                      inputMode="decimal"
                      value={reading.r.temp}
                      onChange={(e) =>
                        setReading({ id: f.id, r: { ...reading.r, temp: e.target.value } })
                      }
                    />
                  </div>
                  <div className="form-row">
                    <label className="label" htmlFor={`fr-action-${f.id}`}>
                      {t.frAction}
                    </label>
                    <input
                      id={`fr-action-${f.id}`}
                      className="field"
                      maxLength={200}
                      value={reading.r.action}
                      onChange={(e) =>
                        setReading({ id: f.id, r: { ...reading.r, action: e.target.value } })
                      }
                    />
                  </div>
                  <div className="form-row">
                    <label className="label" htmlFor={`fr-note-${f.id}`}>
                      {t.frNote}
                    </label>
                    <input
                      id={`fr-note-${f.id}`}
                      className="field"
                      maxLength={200}
                      value={reading.r.note}
                      onChange={(e) =>
                        setReading({ id: f.id, r: { ...reading.r, note: e.target.value } })
                      }
                    />
                  </div>
                  <div className="actions">
                    <AsyncButton type="submit" onClick={record(f)}>
                      {t.frRecord}
                    </AsyncButton>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setReading(null)}
                    >
                      {t.menuCancel}
                    </button>
                  </div>
                </form>
              ) : null}
              {key?.id === f.id ? (
                <div className="card" role="status">
                  <p>
                    <strong>{t.frKeyShown}</strong>
                  </p>
                  <input
                    className="field mono"
                    readOnly
                    aria-label={t.frKeyMake}
                    value={key.value}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <p className="muted">{t.frKeyHow}</p>
                  <code className="mono">{`POST ${origin}/api/fridge/reading`}</code>
                  <pre className="mono">{JSON.stringify(FRIDGE_SENSOR_SAMPLE)}</pre>
                </div>
              ) : null}
              <div className="actions">
                {f.active && moduleOn ? (
                  <AsyncButton
                    variant={open ? 'secondary' : 'primary'}
                    onClick={async () => setReading(open ? null : { id: f.id, r: blankReading })}
                  >
                    {t.frRecord}
                  </AsyncButton>
                ) : null}
                {canManage ? (
                  <>
                    <AsyncButton
                      variant="secondary"
                      onClick={async () =>
                        setDraft({
                          id: f.id,
                          name: f.name,
                          kind: f.kind,
                          min: formatTenths(f.minT),
                          max: formatTenths(f.maxT),
                          perDay: String(f.perDay),
                          active: f.active,
                        })
                      }
                    >
                      {t.frEdit}
                    </AsyncButton>
                    <AsyncButton variant="secondary" onClick={makeKey(f.id)}>
                      {t.frKeyMake}
                    </AsyncButton>
                  </>
                ) : null}
              </div>
              <p className="muted">
                {f.keyHint ? fmt(t.frKeyHint, { hint: f.keyHint }) : t.frKeyNone}
              </p>
            </li>
          );
        })}
      </ul>

      <section className="card admin-card" aria-label={t.frLog}>
        <h2>{t.frLog}</h2>
        <div className="form-row">
          <label className="label" htmlFor="fr-from">
            {t.frFrom}
          </label>
          <input
            id="fr-from"
            className="field"
            type="date"
            value={from}
            max={to}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
          />
          <label className="label" htmlFor="fr-to">
            {t.frTo}
          </label>
          <input
            id="fr-to"
            className="field"
            type="date"
            value={to}
            min={from}
            onChange={(e) => e.target.value && setTo(e.target.value)}
          />
        </div>
        {log && log.readings.length === 0 ? <p className="muted">{t.frNoRows}</p> : null}
        {log && log.readings.length > 0 ? (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t.frColTime}</th>
                    <th>{t.frColFridge}</th>
                    <th>{t.frColTemp}</th>
                    <th>{t.frColBy}</th>
                    <th>{t.frColAction}</th>
                    <th>{t.frColAck}</th>
                  </tr>
                </thead>
                <tbody>
                  {log.readings.map((r) => (
                    <tr key={r.id}>
                      <td>{at(r.at)}</td>
                      <td>{nameOf(r.fridgeId)}</td>
                      <td className="tabular">
                        {formatTenths(r.tempT)}{' '}
                        {r.outOfRange ? <span className="badge badge-warn">{t.frOut}</span> : null}
                      </td>
                      <td>{r.source === 'sensor' ? t.frSensor : (r.by ?? '')}</td>
                      <td>{[r.action, r.note].filter(Boolean).join(' · ')}</td>
                      <td>
                        {r.ackAt ? `${at(r.ackAt)} ${r.ackBy ?? ''}` : ''}
                        {r.escalated ? ` · ${t.frEscalated}` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="actions">
              <button type="button" className="btn btn-secondary" onClick={() => window.print()}>
                {t.frPrint}
              </button>
            </div>
            <FridgeLogSheet
              shop={shop}
              from={from}
              to={to}
              readings={log.readings}
              nameOf={nameOf}
              kpis={log.kpis}
            />
          </>
        ) : null}
      </section>
      {log ? (
        <FridgeKpiView ctx={ctx} kpis={log.kpis} canManage={canManage} onSaved={reload} />
      ) : null}
    </div>
  );
}
