import { useEffect, useState } from 'react';
import { RATING_COMMENT_MAX, guestName, ratingsToSend } from '@bestie/core';
import type { GuestDishLines } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { GuestParts } from './GuestParts';
import { loadDishLines, sendDishRatings } from './guestApi';
import type { DishRatingResult } from './guestApi';

type Picked = Record<string, { rating: number; comment: string }>;
type Ratings = { line_id: string; rating: number; comment: string | null }[];
/** Where the dishes come from and where the stars go: the table page (default) or a bill's rating link (migration 115). */
export type RatingSource = {
  load: () => Promise<GuestDishLines>;
  send: (ratings: Ratings) => Promise<DishRatingResult>;
};

/**
 * Stars per dish on the guest table page (migration 110): once a dish has reached the table (or the bill was paid here in the
 * last few hours) the guest may give it 1–5 stars and a short comment. One rating per dish; the database decides which dishes
 * this table may rate. Shown only when the shop has guest stars on. `refresh` changes when the bill changes (a dish was served).
 */
export function DishRatings({
  token,
  refresh,
  source,
}: {
  token: string;
  refresh: number;
  source?: RatingSource;
}) {
  const { t, lang } = useI18n();
  const load = source?.load ?? (() => loadDishLines(token));
  const sendTo = source?.send ?? ((r: Ratings) => sendDishRatings(token, r));
  const [data, setData] = useState<GuestDishLines>({ enabled: false, lines: [] });
  const [picked, setPicked] = useState<Picked>({});
  const [note, setNote] = useState<DishRatingResult | null>(null);

  useEffect(() => {
    let alive = true;
    void load().then((d) => {
      if (alive) setData(d);
    });
    return () => {
      alive = false;
    };
    // `source` is a fresh object every render: the token and `refresh` decide when to read again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, refresh]);

  if (!data.enabled || data.lines.length === 0) return null;
  const toSend = ratingsToSend(picked, data.lines);
  const allRated = data.lines.every((l) => l.rated);
  const send = async () => {
    const r = await sendTo(toSend);
    setNote(r);
    if (r === 'sent') {
      setPicked({});
      setData(await load());
    }
  };

  return (
    <section className="guest-feedback dish-ratings" aria-label={t.gsRateTitle}>
      <h2>{t.gsRateTitle}</h2>
      {allRated ? null : <p className="muted">{t.gsRateIntro}</p>}
      <ul className="guest-bill">
        {data.lines.map((l) => {
          const name = guestName(l.name, lang);
          const p = picked[l.id];
          return (
            <li key={l.id} className="dish-rate">
              <span>
                {l.quantity} × {name}
                <GuestParts parts={l.parts} times={l.quantity} />
              </span>
              {l.rated ? (
                <span className="muted">{t.gsRateDone}</span>
              ) : (
                <>
                  <span className="chips" role="group" aria-label={name}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className="chip"
                        aria-pressed={p?.rating === n}
                        aria-label={fmt(t.gsRateStars, { n, name })}
                        onClick={() =>
                          setPicked({ ...picked, [l.id]: { rating: n, comment: p?.comment ?? '' } })
                        }
                      >
                        {'★'.repeat(n)}
                      </button>
                    ))}
                  </span>
                  {p ? (
                    <input
                      className="field"
                      aria-label={`${t.gsRateComment}: ${name}`}
                      placeholder={t.gsRateComment}
                      maxLength={RATING_COMMENT_MAX}
                      value={p.comment}
                      onChange={(e) =>
                        setPicked({ ...picked, [l.id]: { ...p, comment: e.target.value } })
                      }
                    />
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {allRated ? null : (
        <AsyncButton disabled={toSend.length === 0} onClick={send}>
          {t.gsRateSend}
        </AsyncButton>
      )}
      {note === 'sent' ? (
        <p className="notice notice-success" role="status">
          {t.gsRateThanks}
        </p>
      ) : null}
      {note === 'too_many' || note === 'failed' || note === 'expired' ? (
        <p className="notice notice-error" role="alert">
          {note === 'too_many'
            ? t.gsRateTooMany
            : note === 'expired'
              ? t.rlExpired
              : t.gsRateFailed}
        </p>
      ) : null}
    </section>
  );
}
