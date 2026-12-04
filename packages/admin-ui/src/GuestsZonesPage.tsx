import { useState } from 'react';
import {
  avgSeatedMinutes,
  formatTHB,
  occupancyBps,
  parsePartyReport,
  parseZoneReport,
  revpash,
  shareBps,
  spendPerHead,
} from '@bestie/core';
import type { PartyGroup } from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { bpsToPct } from './StockLots';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

type Tab = 'party' | 'zones';
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
const shift = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const pct = (bps: number | null) => (bps === null ? '—' : `${bpsToPct(bps)} %`);

/** Guests by party type and origin, and zones / floors with RevPASH (restaurant ops round 5; report.view). */
export function GuestsZonesPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(n, locale);
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const canSee = ctx.isOwner || ctx.permissions.includes('report.view');
  const [tab, setTab] = useState<Tab>('party');
  const day = today();
  const [from, setFrom] = useState(shift(day, -29));
  const [to, setTo] = useState(day);
  if (!canSee || !storeId)
    return (
      <div className="admin-page">
        <Notice kind="error">{errorText('err_forbidden', t)}</Notice>
      </div>
    );
  return (
    <div className="admin-page">
      <h1>{t.pzTitle}</h1>
      <Notice kind="info">{t.pzIntro}</Notice>
      <div className="tabs" role="tablist">
        {(['party', 'zones'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            className="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
          >
            {tx(t, `pzTab_${k}`)}
          </button>
        ))}
      </div>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="gz-from">
            {t.pnlFrom}
          </label>
          <input
            id="gz-from"
            type="date"
            className="field"
            value={from}
            min={shift(to, -61)}
            max={to}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="gz-to">
            {t.pnlTo}
          </label>
          <input
            id="gz-to"
            type="date"
            className="field"
            value={to}
            min={from}
            max={day}
            onChange={(e) => e.target.value && setTo(e.target.value)}
          />
        </div>
      </div>
      {tab === 'party' ? (
        <PartyTab ctx={ctx} storeId={storeId} from={from} to={to} money={money} />
      ) : (
        <ZonesTab ctx={ctx} storeId={storeId} from={from} to={to} money={money} />
      )}
    </div>
  );
}

function PartyTab({
  ctx,
  storeId,
  from,
  to,
  money,
}: {
  ctx: PageContext;
  storeId: string;
  from: string;
  to: string;
  money: (n: number) => string;
}) {
  const { t } = useI18n();
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('party_report', { p: { store_id: storeId, from, to } });
    if (r.error) throw new Error('load');
    return parsePartyReport(r.data);
  }, `${storeId}:${from}:${to}`);
  const rep = data.data;
  const table = (title: string, prefix: 'pzType_' | 'pzOrigin_', rows: PartyGroup[]) => (
    <section className="card admin-card">
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p className="muted">{t.pzNoData}</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">{t.pzColGroup}</th>
                <th scope="col">{t.pzColBills}</th>
                <th scope="col">{t.pzColHeads}</th>
                <th scope="col">{t.pzColChildren}</th>
                <th scope="col">{t.pzColRevenue}</th>
                <th scope="col">{t.pzColPerHead}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => {
                const per = spendPerHead(g.revenue, g.heads);
                return (
                  <tr key={g.key}>
                    <th scope="row">{tx(t, `${prefix}${g.key}`)}</th>
                    <td className="tabular">{g.bills}</td>
                    <td className="tabular">{g.heads}</td>
                    <td className="tabular">{g.children}</td>
                    <td className="tabular">{money(g.revenue)}</td>
                    <td className="tabular">{per === null ? '—' : money(per)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
  return (
    <>
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {rep ? (
        <>
          <dl className="summary-list">
            <div>
              <dt>{t.pzColBills}</dt>
              <dd className="tabular">
                {fmt(t.pzCoverage, { n: rep.totals.withParty, total: rep.totals.bills })}
              </dd>
            </div>
            <div>
              <dt>{t.pzColHeads}</dt>
              <dd className="tabular">{rep.totals.adults + rep.totals.children}</dd>
            </div>
            <div>
              <dt>{t.pzChildShare}</dt>
              <dd className="tabular">
                {pct(shareBps(rep.totals.children, rep.totals.adults + rep.totals.children))}
              </dd>
            </div>
            <div>
              <dt>{t.pzColPerHead}</dt>
              <dd className="tabular">
                {(() => {
                  const per = spendPerHead(
                    rep.totals.revenueCounted,
                    rep.totals.adults + rep.totals.children,
                  );
                  return per === null ? '—' : money(per);
                })()}
              </dd>
            </div>
          </dl>
          {table(t.pzByType, 'pzType_', rep.byType)}
          {table(t.pzByOrigin, 'pzOrigin_', rep.byOrigin)}
          {rep.gender ? (
            <section className="card admin-card">
              <h2>{t.pzGenderTitle}</h2>
              <dl className="summary-list">
                {(['male', 'female', 'lgbtq'] as const).map((k) => (
                  <div key={k}>
                    <dt>{t[`pzGender_${k}`]}</dt>
                    <dd className="tabular">{rep.gender?.[k] ?? 0}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
          <GenderSwitch
            ctx={ctx}
            storeId={storeId}
            on={rep.genderOn}
            onChanged={() => data.reload()}
          />
        </>
      ) : null}
    </>
  );
}

/** The gender switch: off by default; only the owner or a platform administrator changes it (the database checks too). */
function GenderSwitch({
  ctx,
  storeId,
  on,
  onChanged,
}: {
  ctx: PageContext;
  storeId: string;
  on: boolean;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<ErrorKey | null>(null);
  const [saved, setSaved] = useState(false);
  const canSwitch = ctx.isOwner || ctx.isPlatformAdmin;
  return (
    <section className="card admin-card">
      <h2>{t.pzSwitchTitle}</h2>
      <p className="muted">{t.pzSwitchHelp}</p>
      <p>
        <strong>{on ? t.pzSwitchState_on : t.pzSwitchState_off}</strong>
      </p>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {saved ? <Notice kind="success">{t.pzSwitched}</Notice> : null}
      {canSwitch ? (
        <AsyncButton
          variant={on ? 'secondary' : 'primary'}
          onClick={async () => {
            setError(null);
            setSaved(false);
            const r = await ctx.client.rpc('set_guest_gender_chips', {
              p_store: storeId,
              p_on: !on,
            });
            if (r.error) {
              setError(r.error.code === '42501' ? 'err_forbidden' : 'err_save_failed');
              return;
            }
            setSaved(true);
            onChanged();
          }}
        >
          {on ? t.pzSwitchOff : t.pzSwitchOn}
        </AsyncButton>
      ) : null}
    </section>
  );
}

function ZonesTab({
  ctx,
  storeId,
  from,
  to,
  money,
}: {
  ctx: PageContext;
  storeId: string;
  from: string;
  to: string;
  money: (n: number) => string;
}) {
  const { t } = useI18n();
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('zone_report', { p: { store_id: storeId, from, to } });
    if (r.error) throw new Error('load');
    return parseZoneReport(r.data);
  }, `${storeId}:${from}:${to}`);
  const rep = data.data;
  const zoneName = (z: string) => (z === '' ? t.pzNoZone : z);
  const seatsOf = new Map((rep?.zones ?? []).map((z) => [z.zone, z.seats]));
  const hours = [...new Set((rep?.hours ?? []).map((h) => h.hour))].sort((a, b) => a - b);
  const zones = (rep?.zones ?? []).filter((z) => z.seats > 0 || z.bills > 0);
  return (
    <>
      <p className="muted">{t.pzZonesHelp}</p>
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {rep ? (
        <>
          <p>{fmt(t.pzOpenHours, { n: rep.openHours })}</p>
          {zones.length === 0 ? (
            <p className="muted">{t.pzNoData}</p>
          ) : (
            <section className="card admin-card">
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">{t.pzColZone}</th>
                      <th scope="col">{t.pzColTables}</th>
                      <th scope="col">{t.pzColSeats}</th>
                      <th scope="col">{t.pzColBills}</th>
                      <th scope="col">{t.pzColCovers}</th>
                      <th scope="col">{t.pzColRevenue}</th>
                      <th scope="col">{t.pzColRevpash}</th>
                      <th scope="col">{t.pzColOccupancy}</th>
                      <th scope="col">{t.pzColSeated}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {zones.map((z) => {
                      const rp = revpash(z.revenue, z.seats, rep.openHours);
                      const stay = avgSeatedMinutes(z.billMinutes, z.bills);
                      return (
                        <tr key={z.zone}>
                          <th scope="row">{zoneName(z.zone)}</th>
                          <td className="tabular">{z.tables}</td>
                          <td className="tabular">{z.seats}</td>
                          <td className="tabular">{z.bills}</td>
                          <td className="tabular">{z.covers}</td>
                          <td className="tabular">{money(z.revenue)}</td>
                          <td className="tabular">{rp === null ? '—' : money(rp)}</td>
                          <td className="tabular">
                            {pct(occupancyBps(z.seatMinutes, z.seats, rep.openHours))}
                          </td>
                          <td className="tabular">{stay ?? '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {hours.length > 0 ? (
            <section className="card admin-card">
              <h2>{t.pzHourMatrix}</h2>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">{t.pzColHour}</th>
                      {zones.map((z) => (
                        <th scope="col" key={z.zone}>
                          {zoneName(z.zone)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {hours.map((h) => (
                      <tr key={h}>
                        <th
                          scope="row"
                          className="tabular"
                        >{`${String(h).padStart(2, '0')}:00`}</th>
                        {zones.map((z) => {
                          const cell = rep.hours.find((x) => x.zone === z.zone && x.hour === h);
                          const rp = cell
                            ? revpash(cell.revenue, seatsOf.get(z.zone) ?? 0, cell.openHours)
                            : null;
                          return (
                            <td className="tabular" key={z.zone}>
                              {rp === null ? '—' : money(rp)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </>
      ) : null}
    </>
  );
}
