import { formatTHB, parseMyIncentive } from '@bestie/core';
import type { MyIncentive, WinMiss } from '@bestie/core';
import { fmt, formatDate, useI18n } from '@bestie/i18n';
import { Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

type SetUp = Extract<MyIncentive, { setUp: true }>;

/** What this person sees of the shop's incentive pool (`my_incentive`): never sales, costs or anybody else's share. */
function useMyIncentive(ctx: PageContext) {
  const storeId = ctx.homeStoreId ?? ctx.storeId ?? null;
  return useRemote(
    async () => {
      if (!storeId) return null;
      const r = await ctx.client.rpc('my_incentive', {
        p: { store_id: storeId, staff_id: ctx.staffId ?? null },
      });
      if (r.error) return null;
      return parseMyIncentive(r.data);
    },
    `${storeId ?? ''}:${ctx.staffId ?? ''}`,
  );
}

function Summary({ m, ctx, link }: { m: SetUp; ctx: PageContext; link: boolean }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(n, locale);
  const why = (misses: WinMiss[]) => misses.map((x) => tx(t, `incMiss_${x}`)).join(' · ');
  return (
    <>
      <div className="setup-head">
        <h2 id="inc-title">{t.incTitle}</h2>
        {m.provisional ? <span className="badge">{t.incProvisional}</span> : null}
      </div>
      <p className="today-row">
        <span className="today-main tabular">{money(m.pool)}</span>
        <span className="today-side">
          <span className="tabular">{fmt(t.incWins, { wins: m.wins, days: m.days })}</span>
        </span>
      </p>
      {!m.released ? <Notice kind="info">{t.incHeld}</Notice> : null}
      {m.lastDay ? (
        <p>
          {m.lastDay.win
            ? fmt(t.incLastWon, { date: formatDate(lang, `${m.lastDay.day}T12:00:00+07:00`) })
            : fmt(t.incLastLost, {
                date: formatDate(lang, `${m.lastDay.day}T12:00:00+07:00`),
                why: why(m.lastDay.misses),
              })}
        </p>
      ) : null}
      <p className="tabular">
        {fmt(t.incMyDays, { n: m.myDays, total: m.daysTotal })} ·{' '}
        <strong>{fmt(t.incMyShare, { amount: money(m.myShare) })}</strong>
      </p>
      {link ? (
        <div className="actions">
          <a
            className="btn btn-secondary"
            href="/incentive"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              ctx.navigate('/incentive');
            }}
          >
            {t.incMore}
          </a>
        </div>
      ) : null}
    </>
  );
}

/** The small card on every staff member's home page; nothing at all when the shop has no pool. */
export function IncentiveCard({ ctx }: { ctx: PageContext }) {
  const data = useMyIncentive(ctx);
  const m = data.data;
  if (!m || !m.setUp) return null;
  return (
    <section className="card incentive-card" aria-labelledby="inc-title">
      <Summary m={m} ctx={ctx} link />
    </section>
  );
}

/** `/incentive`: the same figures with how the pool works, for every member of the shop. */
export function IncentivePage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const data = useMyIncentive(ctx);
  const m = data.data;
  return (
    <div className="admin-page">
      <h1>{t.incPageTitle}</h1>
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status !== 'loading' && (!m || !m.setUp) ? (
        <Notice kind="info">{t.incNone}</Notice>
      ) : null}
      {m && m.setUp ? (
        <>
          <section className="card admin-card" aria-labelledby="inc-title">
            <Summary m={m} ctx={ctx} link={false} />
          </section>
          <section className="card admin-card" aria-labelledby="inc-how">
            <h2 id="inc-how">{t.incHowTitle}</h2>
            <p>{fmt(t.incHow, { amount: formatTHB(m.perDay, locale) })}</p>
            <p className="muted">{t.incHowGates}</p>
          </section>
        </>
      ) : null}
    </div>
  );
}
