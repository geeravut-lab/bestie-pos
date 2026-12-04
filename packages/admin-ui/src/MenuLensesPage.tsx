import { useState } from 'react';
import {
  formatTHB,
  lostValue,
  pairStats,
  parseMenuLenses,
  priceEffect,
  profitPerKitchenMinute,
  unitProfit,
} from '@bestie/core';
import { errorText, useI18n } from '@bestie/i18n';
import { Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { AddonsLens } from './AddonsLens';
import { DishRatingsLens } from './DishRatingsLens';
import { bpsToPct } from './StockLots';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

type Tab = 'kitchen' | 'pairs' | 'lost' | 'prices' | 'voids' | 'addons' | 'ratings';
const TABS: readonly Tab[] = ['kitchen', 'pairs', 'lost', 'prices', 'voids', 'addons', 'ratings'];
/** tabs with their own report (migration 110); the others read `menu_lenses` */
const OWN: readonly Tab[] = ['addons', 'ratings'];
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
const shift = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Menu lenses (restaurant ops round 5): five views of the paid bills of a period; report.view. */
export function MenuLensesPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(n, locale);
  const ratio = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const canSee = ctx.isOwner || ctx.permissions.includes('report.view');
  const [tab, setTab] = useState<Tab>('kitchen');
  const day = today();
  const [from, setFrom] = useState(shift(day, -29));
  const [to, setTo] = useState(day);
  const own = OWN.includes(tab);
  const data = useRemote(
    async () => {
      if (!storeId || own) return null;
      const r = await ctx.client.rpc('menu_lenses', { p: { store_id: storeId, from, to } });
      if (r.error) throw new Error('load');
      return parseMenuLenses(r.data);
    },
    `${storeId}:${from}:${to}:${own ? 'own' : 'lenses'}`,
  );
  if (!canSee || !storeId)
    return (
      <div className="admin-page">
        <Notice kind="error">{errorText('err_forbidden', t)}</Notice>
      </div>
    );
  const rep = data.data ?? null;
  const name = (n: { th: string; en?: string }) => (lang === 'en' && n.en ? n.en : n.th);
  const nameById = new Map((rep?.items ?? []).map((i) => [i.itemId, name(i.name)]));
  const dateText = (iso: string) =>
    iso
      ? new Intl.DateTimeFormat(locale, {
          timeZone: 'Asia/Bangkok',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(iso))
      : '';
  const help: Record<Tab, string> = {
    kitchen: t.mlKitchenHelp,
    pairs: t.mlPairsHelp,
    lost: t.mlLostHelp,
    prices: t.mlPricesHelp,
    voids: t.mlVoidsHelp,
    addons: t.mlAddonsHelp,
    ratings: t.mlRatingsHelp,
  };

  const kitchen = (rep?.items ?? [])
    .filter((i) => i.qty > 0)
    .map((i) => ({ i, per: profitPerKitchenMinute(i), unit: unitProfit(i) }))
    .sort((a, b) => (b.per ?? -Infinity) - (a.per ?? -Infinity));
  const lost = (rep?.items ?? []).filter((i) => i.outHours > 0);
  const voids = (rep?.items ?? []).filter((i) => i.voidLines > 0);

  return (
    <div className="admin-page">
      <h1>{t.mlTitle}</h1>
      <Notice kind="info">{t.mlIntro}</Notice>
      <div className="tabs" role="tablist">
        {TABS.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            className="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
          >
            {tx(t, `mlTab_${k}`)}
          </button>
        ))}
      </div>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="ml-from">
            {t.pnlFrom}
          </label>
          <input
            id="ml-from"
            type="date"
            className="field"
            value={from}
            min={shift(to, -61)}
            max={to}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="ml-to">
            {t.pnlTo}
          </label>
          <input
            id="ml-to"
            type="date"
            className="field"
            value={to}
            min={from}
            max={day}
            onChange={(e) => e.target.value && setTo(e.target.value)}
          />
        </div>
      </div>
      <p className="muted">{help[tab]}</p>
      {own ? (
        <section className="card admin-card">
          {tab === 'addons' ? (
            <AddonsLens ctx={ctx} storeId={storeId} from={from} to={to} />
          ) : (
            <DishRatingsLens ctx={ctx} storeId={storeId} from={from} to={to} />
          )}
        </section>
      ) : null}
      {!own && data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {rep ? (
        <section className="card admin-card">
          {tab === 'kitchen' ? (
            kitchen.length === 0 ? (
              <p className="muted">{t.pzNoData}</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">{t.mlColDish}</th>
                      <th scope="col">{t.mlColQty}</th>
                      <th scope="col">{t.mlColUnitProfit}</th>
                      <th scope="col">{t.mlColKitchen}</th>
                      <th scope="col">{t.mlColPerMinute}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kitchen.map(({ i, per, unit }) => (
                      <tr key={i.itemId}>
                        <th scope="row">{name(i.name)}</th>
                        <td className="tabular">{i.qty}</td>
                        <td className="tabular">{unit === null ? '—' : money(unit)}</td>
                        <td className="tabular">{i.kitchenMinutes ?? '—'}</td>
                        <td className="tabular">{per === null ? '—' : money(per)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
          {tab === 'pairs' ? (
            rep.pairs.length === 0 ? (
              <p className="muted">{t.pzNoData}</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">{t.mlColPair}</th>
                      <th scope="col">{t.mlColTogether}</th>
                      <th scope="col">{t.mlColSupport}</th>
                      <th scope="col">{t.mlColLift}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rep.pairs.map((p) => {
                      const s = pairStats(p, rep.bills);
                      return (
                        <tr key={`${p.a}:${p.b}`}>
                          <th scope="row">{`${name(p.aName)} + ${name(p.bName)}`}</th>
                          <td className="tabular">{p.together}</td>
                          <td className="tabular">{`${bpsToPct(s.supportBps)} %`}</td>
                          <td className="tabular">{ratio.format(s.lift)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
          {tab === 'lost' ? (
            lost.length === 0 ? (
              <p className="muted">{t.pzNoData}</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">{t.mlColDish}</th>
                      <th scope="col">{t.mlColOutHours}</th>
                      <th scope="col">{t.mlColLost}</th>
                      <th scope="col">{t.mlColLostValue}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lost.map((i) => (
                      <tr key={i.itemId}>
                        <th scope="row">{name(i.name)}</th>
                        <td className="tabular">{i.outHours}</td>
                        <td className="tabular">{i.lostUnits}</td>
                        <td className="tabular">{money(lostValue(i))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
          {tab === 'prices' ? (
            rep.prices.length === 0 ? (
              <p className="muted">{t.pzNoData}</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">{t.mlColDish}</th>
                      <th scope="col">{t.mlColWhen}</th>
                      <th scope="col">{t.mlColPrice}</th>
                      <th scope="col">{t.mlColBefore}</th>
                      <th scope="col">{t.mlColAfter}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rep.prices.map((p) => {
                      const e = priceEffect(p);
                      return (
                        <tr key={`${p.itemId}:${p.at}`}>
                          <th scope="row">{name(p.name)}</th>
                          <td className="tabular">{dateText(p.at)}</td>
                          <td className="tabular">
                            {`${p.oldPrice === null ? '—' : money(p.oldPrice)} → ${p.newPrice === null ? '—' : money(p.newPrice)}`}
                          </td>
                          <td className="tabular">{e.perDayBefore}</td>
                          <td className="tabular">{e.perDayAfter ?? t.mlTooSoon}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
          {tab === 'voids' ? (
            voids.length === 0 ? (
              <p className="muted">{t.pzNoData}</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">{t.mlColDish}</th>
                      <th scope="col">{t.mlColVoids}</th>
                      <th scope="col">{t.mlColVoidValue}</th>
                      <th scope="col">{t.mlColReasons}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {voids.map((i) => (
                      <tr key={i.itemId}>
                        <th scope="row">{nameById.get(i.itemId) ?? name(i.name)}</th>
                        <td className="tabular">{i.voidLines}</td>
                        <td className="tabular">{money(i.voidValue)}</td>
                        <td>
                          {rep.voidReasons
                            .filter((r) => r.itemId === i.itemId)
                            .map((r) => `${r.reason || t.mlNoReason} (${r.lines})`)
                            .join(', ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
