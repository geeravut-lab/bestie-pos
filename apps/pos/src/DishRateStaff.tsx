import { useState } from 'react';
import { RATING_COMMENT_MAX } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import type { PageContext } from '@bestie/auth';

/**
 * Staff record the stars a guest gave a dish at the table (migration 110, `record_dish_rating`, order.create). One rating per
 * line, online only (the line must already be on the server); a 1–2 star rating tells the managers once per bill.
 */
export function DishRateStaff({
  ctx,
  lineId,
  name,
}: {
  ctx: PageContext;
  lineId: string;
  name: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [note, setNote] = useState<'saved' | 'dup' | 'failed' | null>(null);
  if (!ctx.isOwner && !ctx.permissions.includes('order.create')) return null;
  if (note === 'saved' || note === 'dup')
    return (
      <p className="muted" role="status">
        {note === 'saved' ? t.drStaffSaved : t.drStaffDup}
      </p>
    );
  if (!open)
    return (
      <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
        {t.drStaffRate}
      </button>
    );
  const save = async () => {
    try {
      const r = await ctx.client.rpc('record_dish_rating', {
        p: { line_id: lineId, rating, comment: comment.trim() || null },
      });
      if (r.error) return setNote('failed');
      setNote((r.data as { saved?: unknown } | null)?.saved === true ? 'saved' : 'dup');
    } catch {
      setNote('failed');
    }
  };
  return (
    <div className="confirm-box">
      <div className="chips" role="group" aria-label={t.drStaffRate}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            className="chip"
            aria-pressed={rating === n}
            aria-label={`${fmt(t.drStars, { n })}: ${name}`}
            onClick={() => setRating(n)}
          >
            {'★'.repeat(n)}
          </button>
        ))}
      </div>
      <input
        className="field"
        aria-label={t.drStaffComment}
        placeholder={t.drStaffComment}
        maxLength={RATING_COMMENT_MAX}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
      <div className="actions">
        <AsyncButton disabled={rating === 0} onClick={save}>
          {t.drStaffSave}
        </AsyncButton>
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
          {t.menuCancel}
        </button>
      </div>
      {note === 'failed' ? <p role="alert">{t.drStaffFailed}</p> : null}
    </div>
  );
}
