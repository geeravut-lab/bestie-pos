import { useEffect, useState } from 'react';
import { FEEDBACK_TOPICS, guestName } from '@bestie/core';
import type { InfoCard } from '@bestie/core';
import { useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { askInfo, loadInfoCards, sendFeedback } from './guestApi';

const tx = (t: Dict, key: string): string => (t as Record<string, string>)[key] ?? key;

/** A dish the search found, ready for the list under the box (name in the guest's language, price already formatted). */
export interface FoundDish {
  id: string;
  name: string;
  price: string;
}

/**
 * The shop's own information cards (wifi, opening hours, check-out, tips) and ONE search box (owner report 4 Dec 2026: "green
 * curry" found nothing because the box only asked about the cards). The box first looks for DISHES — plain code over the menu,
 * no AI (`findDishes`, built on `searchMenuItems`) — and a tap opens the dish to order; then for the shop's cards: with the
 * assistant on it only POINTS at cards the shop wrote, without it a plain text match. What is shown is always the shop's own text.
 * When nothing fits, the page says so and points to the "Call the staff" button.
 */
export function ShopInfo({
  token,
  ai,
  findDishes,
  onOpenDish,
}: {
  token: string;
  ai: boolean;
  /** Dishes for a query; leave out on a page without a menu. */
  findDishes?: (query: string) => FoundDish[];
  onOpenDish?: (id: string) => void;
}) {
  const { t, lang } = useI18n();
  const [cards, setCards] = useState<InfoCard[] | null>(null);
  const [text, setText] = useState('');
  const [found, setFound] = useState<InfoCard[] | null>(null);
  const [dishes, setDishes] = useState<FoundDish[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void loadInfoCards(token).then((c) => alive && setCards(c ?? []));
    return () => {
      alive = false;
    };
  }, [token]);
  const hasCards = (cards?.length ?? 0) > 0;
  if (cards === null || (!hasCards && !findDishes)) return null;

  const ask = async () => {
    const q = text.trim();
    setFound(null);
    setDishes(findDishes ? findDishes(q) : []);
    if (!hasCards) return setFound([]);
    let r: InfoCard[] | null;
    if (ai) r = await askInfo(token, q);
    else {
      const needle = q.toLowerCase();
      r = cards.filter((c) =>
        [c.title, c.body].some((x) =>
          Object.values(x ?? {}).some(
            (v) => typeof v === 'string' && v.toLowerCase().includes(needle),
          ),
        ),
      );
    }
    setFound(r ?? []);
    if (r && r.length > 0) setOpen(r[0]!.id);
  };
  const shown = found && found.length > 0 ? found : cards;
  const nothing = found !== null && found.length === 0 && (dishes?.length ?? 0) === 0;

  return (
    <section className="guest-info" aria-label={t.gsInfoTitle}>
      {hasCards ? <h2>{t.gsInfoTitle}</h2> : null}
      <form
        className="form-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim().length >= 1) void ask();
        }}
      >
        <label className="label" htmlFor="gs-info-q">
          {t.gsInfoAskLabel}
        </label>
        <input
          id="gs-info-q"
          className="field"
          type="search"
          maxLength={300}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (!e.target.value.trim()) {
              setDishes(null);
              setFound(null);
            }
          }}
        />
        <AsyncButton variant="secondary" disabled={text.trim().length < 1} onClick={ask}>
          {t.gsInfoAskSend}
        </AsyncButton>
      </form>
      {dishes && dishes.length > 0 ? (
        <div className="guest-search-dishes">
          <p className="label">{t.gsSearchDishes}</p>
          <ul>
            {dishes.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => onOpenDish?.(d.id)}
                >
                  <span>{d.name}</span>
                  <span className="tabular">{d.price}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {nothing ? <p className="muted">{t.gsInfoNone}</p> : null}
      {hasCards ? (
        <ul className="guest-info-list">
          {shown.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="chip"
                aria-expanded={open === c.id}
                onClick={() => setOpen(open === c.id ? null : c.id)}
              >
                {guestName(c.title, lang)}
              </button>
              {open === c.id ? (
                <p style={{ whiteSpace: 'pre-wrap' }}>{guestName(c.body, lang)}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** A short feedback form: stars, a topic, an optional comment. No name, no contact details. */
export function FeedbackForm({ token }: { token: string }) {
  const { t } = useI18n();
  const [rating, setRating] = useState(0);
  const [topic, setTopic] = useState<string>('other');
  const [comment, setComment] = useState('');
  const [note, setNote] = useState<'sent' | 'too_many' | 'failed' | null>(null);

  if (note === 'sent')
    return (
      <p className="notice notice-success" role="status">
        {t.gsFbThanks}
      </p>
    );
  return (
    <section className="guest-feedback" aria-label={t.gsFbTitle}>
      <h2>{t.gsFbTitle}</h2>
      <div className="chips" role="group" aria-label={t.gsFbRating}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            className="chip"
            aria-pressed={rating === n}
            aria-label={`${n} / 5`}
            onClick={() => setRating(n)}
          >
            {'★'.repeat(n)}
          </button>
        ))}
      </div>
      <div className="form-row">
        <label className="label" htmlFor="gs-fb-topic">
          {t.gsFbTopic}
        </label>
        <select
          id="gs-fb-topic"
          className="field"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        >
          {FEEDBACK_TOPICS.map((k) => (
            <option key={k} value={k}>
              {tx(t, `gsFbTopic_${k}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label className="label" htmlFor="gs-fb-comment">
          {t.gsFbComment}
        </label>
        <textarea
          id="gs-fb-comment"
          className="field"
          rows={3}
          maxLength={500}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
      </div>
      <AsyncButton
        disabled={rating === 0}
        onClick={async () => setNote(await sendFeedback(token, { rating, topic, comment }))}
      >
        {t.gsFbSend}
      </AsyncButton>
      {note === 'too_many' || note === 'failed' ? (
        <p className="notice notice-error" role="alert">
          {note === 'too_many' ? t.gsFbTooMany : t.gsFbFailed}
        </p>
      ) : null}
    </section>
  );
}
