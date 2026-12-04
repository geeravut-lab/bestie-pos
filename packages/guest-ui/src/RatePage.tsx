import { useEffect, useState } from 'react';
import type { RateLinkPage } from '@bestie/core';
import { GUEST_LANGS, fmt, useI18n } from '@bestie/i18n';
import { AsyncButton, LangSwitch, Spinner } from '@bestie/ui';
import { DishRatings } from './DishRatings';
import { loadRateLink, loadRateLinkLines, sendRateLink } from './guestApi';
import type { RateLinkLoad } from './guestApi';

/**
 * `/rate/<token>`: the dishes of ONE paid bill, each rated once with 1–5 stars and a short comment (migration 115). The link was
 * made for a kiosk / online-order customer, shown by staff on the receipt screen, or printed on the receipt; it works for 24 hours
 * after payment. No account: the token is the only key, and the database applies the table page's rules and limits.
 */
export function RatePage({ token }: { token: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<RateLinkLoad | 'loading'>('loading');
  useEffect(() => {
    let alive = true;
    void loadRateLink(token).then((r) => alive && setState(r));
    return () => {
      alive = false;
    };
  }, [token]);

  if (state === 'loading')
    return (
      <p className="sso-working" role="status">
        <Spinner /> {t.gsLoading}
      </p>
    );
  if (!state.ok)
    return (
      <div className="guest-page">
        <RateHead />
        <p className="notice notice-error" role="alert">
          {state.reason === 'not_found' ? t.rlNotFound : t.gsLoadFailed}
        </p>
        {state.reason === 'failed' ? (
          <AsyncButton
            variant="secondary"
            onClick={async () => {
              setState('loading');
              setState(await loadRateLink(token));
            }}
          >
            {t.gsRetry}
          </AsyncButton>
        ) : null}
      </div>
    );
  return <RateBody token={token} page={state.page} />;
}

function RateHead({ page }: { page?: RateLinkPage }) {
  const { t } = useI18n();
  return (
    <header className="guest-head">
      <div>
        <h1>{page?.storeName || t.appName}</h1>
        {page?.number ? (
          <p className="muted">{fmt(t.rlBillOf, { number: page.number, store: page.storeName })}</p>
        ) : null}
      </div>
      <LangSwitch langs={GUEST_LANGS} />
    </header>
  );
}

function RateBody({ token, page }: { token: string; page: RateLinkPage }) {
  const { t } = useI18n();
  return (
    <div className="guest-page">
      <RateHead page={page} />
      {page.state === 'expired' ? (
        <p className="notice notice-info" role="status">
          {t.rlExpired}
        </p>
      ) : page.state === 'off' ? (
        <p className="notice notice-info" role="status">
          {t.rlOff}
        </p>
      ) : page.lines.length === 0 ? (
        <p className="muted">{t.rlNothing}</p>
      ) : (
        <DishRatings
          token={token}
          refresh={0}
          source={{
            load: () => loadRateLinkLines(token),
            send: (ratings) => sendRateLink(token, ratings),
          }}
        />
      )}
    </div>
  );
}
