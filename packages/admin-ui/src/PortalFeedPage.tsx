import { useState } from 'react';
import {
  PORTAL_PUSH_SAMPLE,
  addDays,
  bangkokDate,
  dailySummaryCsv,
  parseDailySummaries,
  parsePortalFeed,
  webhookUrlOk,
} from '@bestie/core';
import { fmt, formatDateTime, useI18n } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

const download = (name: string, body: string, type: string) => {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
};

/** The owner's daily feed to the holding company: push address, pull instructions, the latest pushes and a file (migration 106). */
export function PortalFeedPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const [today] = useState(() => bangkokDate(Date.now()));
  const [url, setUrl] = useState<string | null>(null);
  const [daysBack, setDaysBack] = useState<string | null>(null);
  const [active, setActive] = useState<boolean | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [from, setFrom] = useState(() => addDays(today, -7));
  const [to, setTo] = useState(() => addDays(today, -1));
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const data = useRemote(async () => {
    if (!ctx.isOwner) return null;
    const r = await ctx.client.rpc('portal_feed_get', { p_org: ctx.orgId });
    if (r.error) throw new Error('load');
    return parsePortalFeed(r.data);
  }, `${ctx.orgId}:${ctx.isOwner}`);
  const { reload } = data;

  if (!ctx.isOwner)
    return (
      <div className="admin-page">
        <h1>{t.pfTitle}</h1>
        <Notice kind="info">{t.pfOwnerOnly}</Notice>
      </div>
    );
  const feed = data.data?.feed ?? null;
  const vUrl = url ?? feed?.url ?? '';
  const vDays = daysBack ?? String(feed?.daysBack ?? 7);
  const vActive = active ?? feed?.active ?? true;
  const origin = globalThis.location?.origin ?? '';
  const fail = (code?: string) =>
    setMsg({
      kind: 'error',
      text:
        code === '42501'
          ? t.err_forbidden
          : code === '0A000'
            ? t.pfOff
            : code === '22023' || code === '23514'
              ? t.pfInvalid
              : t.err_save_failed,
    });

  const save = (rotate: boolean) => async () => {
    setMsg(null);
    setSecret(null);
    const n = Number(vDays);
    if ((vUrl.trim() && !webhookUrlOk(vUrl.trim())) || !Number.isInteger(n) || n < 1 || n > 31)
      return setMsg({ kind: 'error', text: t.pfInvalid });
    const r = await ctx.client.rpc('save_portal_feed', {
      p: { org_id: ctx.orgId, url: vUrl.trim() || null, days_back: n, active: vActive, rotate },
    });
    if (r.error) return fail(r.error.code);
    const o = (r.data ?? {}) as { secret?: string };
    if (o.secret) setSecret(o.secret);
    setMsg({ kind: 'success', text: t.pfSaved });
    setUrl(null);
    setDaysBack(null);
    setActive(null);
    reload();
  };

  const exportFile = (kind: 'csv' | 'json') => async () => {
    setMsg(null);
    const r = await ctx.client.rpc('portal_export', { p: { org_id: ctx.orgId, from, to } });
    if (r.error) return fail(r.error.code);
    const rows = parseDailySummaries(r.data);
    if (rows.length === 0) return setMsg({ kind: 'success', text: t.pfFileEmpty });
    if (kind === 'csv')
      download(`bestie-daily-${from}-${to}.csv`, dailySummaryCsv(rows), 'text/csv;charset=utf-8');
    else
      download(
        `bestie-daily-${from}-${to}.json`,
        JSON.stringify(r.data, null, 2),
        'application/json',
      );
    setMsg({ kind: 'success', text: fmt(t.pfFileDone, { n: rows.length }) });
  };

  return (
    <div className="admin-page">
      <h1>{t.pfTitle}</h1>
      <Notice kind="info">{t.pfIntro}</Notice>
      {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {feed && (!feed.active || feed.failCount > 0) ? (
        <Notice kind="info">
          {!feed.active ? t.pfPaused : fmt(t.pfFailing, { n: feed.failCount })}
        </Notice>
      ) : null}

      <section className="card admin-card" aria-label={t.pfTitle}>
        <form className="auth-form" onSubmit={(e) => e.preventDefault()}>
          <div className="form-row">
            <label className="label" htmlFor="pf-url">
              {t.pfUrl}
            </label>
            <input
              id="pf-url"
              className="field"
              type="url"
              value={vUrl}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="pf-days">
              {t.pfDaysBack}
            </label>
            <input
              id="pf-days"
              className="field"
              inputMode="numeric"
              value={vDays}
              onChange={(e) => setDaysBack(e.target.value)}
            />
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={vActive}
              onChange={(e) => setActive(e.target.checked)}
            />{' '}
            {t.pfActive}
          </label>
          <div className="actions">
            <AsyncButton type="submit" onClick={save(false)}>
              {t.pfSave}
            </AsyncButton>
            {feed ? (
              <AsyncButton variant="secondary" onClick={save(true)}>
                {t.pfRotate}
              </AsyncButton>
            ) : null}
          </div>
        </form>
        {secret ? (
          <div className="card" role="status">
            <p>
              <strong>{t.pfSecretShown}</strong>
            </p>
            <input
              className="field mono"
              readOnly
              aria-label={t.pfRotate}
              value={secret}
              onFocus={(e) => e.currentTarget.select()}
            />
          </div>
        ) : null}
        <details>
          <summary>{t.pfSample}</summary>
          <pre className="mono">{JSON.stringify(PORTAL_PUSH_SAMPLE, null, 2)}</pre>
        </details>
      </section>

      <section className="card admin-card" aria-label={t.pfRuns}>
        <h2>{t.pfRuns}</h2>
        {data.data && data.data.runs.length === 0 ? <p className="muted">{t.pfNoRuns}</p> : null}
        {data.data && data.data.runs.length > 0 ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t.pfColDay}</th>
                  <th>{t.pfColShop}</th>
                  <th>{t.pfColVersion}</th>
                  <th>{t.pfColStatus}</th>
                </tr>
              </thead>
              <tbody>
                {data.data.runs.map((r) => (
                  <tr key={r.id}>
                    <td>{r.day}</td>
                    <td>{r.store}</td>
                    <td className="tabular">{r.version}</td>
                    <td>
                      {tx(t, `pfStatus_${r.status}`)}
                      {r.sentAt ? ` · ${formatDateTime(lang, r.sentAt)}` : ''}
                      {r.lastStatus && r.status !== 'sent' ? ` · ${r.lastStatus}` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section className="card admin-card" aria-label={t.pfPull}>
        <h2>{t.pfPull}</h2>
        <p className="muted">{t.pfPullHow}</p>
        <code className="mono">{`GET ${origin}/api/v1/daily?date=${addDays(today, -1)}`}</code>
        <div className="actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => ctx.navigate('/integrations')}
          >
            {t.hubTitle}
          </button>
        </div>
      </section>

      <section className="card admin-card" aria-label={t.pfFile}>
        <h2>{t.pfFile}</h2>
        <div className="form-row">
          <label className="label" htmlFor="pf-from">
            {t.pfFrom}
          </label>
          <input
            id="pf-from"
            className="field"
            type="date"
            value={from}
            max={to}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
          />
          <label className="label" htmlFor="pf-to">
            {t.pfTo}
          </label>
          <input
            id="pf-to"
            className="field"
            type="date"
            value={to}
            min={from}
            max={today}
            onChange={(e) => e.target.value && setTo(e.target.value)}
          />
        </div>
        <div className="actions">
          <AsyncButton variant="secondary" onClick={exportFile('csv')}>
            {t.pfCsv}
          </AsyncButton>
          <AsyncButton variant="secondary" onClick={exportFile('json')}>
            {t.pfJson}
          </AsyncButton>
        </div>
      </section>
    </div>
  );
}
