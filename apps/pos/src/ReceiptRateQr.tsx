import { useState } from 'react';
import { parseRatingLinkAnswer, rateLinkUrl } from '@bestie/core';
import type { OrderDoc } from '@bestie/core';
import { fmt, formatDateTime, useI18n } from '@bestie/i18n';
import { useRemote } from '@bestie/admin-ui';
import { AsyncButton, QrSvg } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';

const DAY_MS = 24 * 3600_000;
const origin = (): string => globalThis.location?.origin ?? '';

/**
 * The shop's rating switches as the till may read them (migration 115). Null when the database does not have them yet (the
 * column `receipt_qr` is new), so every rating-link control stays hidden before the migration is live.
 */
export async function loadRatingSwitches(
  ctx: PageContext,
  storeId: string,
): Promise<{ guestOn: boolean; receiptQr: boolean } | null> {
  try {
    const r = await ctx.client
      .from('dish_rating_settings')
      .select('guest_on, receipt_qr')
      .eq('store_id', storeId)
      .maybeSingle();
    if (r.error) return null;
    const row = r.data as { guest_on?: unknown; receipt_qr?: unknown } | null;
    return { guestOn: row?.guest_on !== false, receiptQr: row?.receipt_qr === true };
  } catch {
    return null;
  }
}

/** A fresh rating link for a paid bill (staff: order.create or payment.take), or the database's refusal code. */
export async function makeRatingLink(
  ctx: PageContext,
  orderId: string,
  printed = false,
): Promise<{ ok: true; url: string; expiresAt: string } | { ok: false; code: string }> {
  try {
    const r = await ctx.client.rpc('create_rating_link', {
      p: { order_id: orderId, ...(printed ? { printed: true } : {}) },
    });
    if (r.error) return { ok: false, code: r.error.code ?? '' };
    const link = parseRatingLinkAnswer(r.data);
    return link
      ? { ok: true, url: rateLinkUrl(origin(), link.token), expiresAt: link.expiresAt }
      : { ok: false, code: '' };
  } catch {
    return { ok: false, code: '' };
  }
}

/** For the printed receipt: the bill's rating link when the shop asked for a QR on paper, else null (offline, off, too old, no migration). */
export async function receiptRateUrl(ctx: PageContext, order: OrderDoc): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // a slow network never holds the printing up for more than a few seconds: the receipt then prints without the QR
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), 4_000);
  });
  const work = (async () => {
    const sw = await loadRatingSwitches(ctx, order.storeId);
    if (!sw || !sw.guestOn || !sw.receiptQr) return null;
    const r = await makeRatingLink(ctx, order.id, true);
    return r.ok ? r.url : null;
  })();
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * On the receipt screen: "Show the rating QR" — a link for THIS bill that the guest scans to rate each dish on their own phone
 * (works for 24 hours after payment). Hidden while offline, for a bill paid more than a day ago, when the shop has guest stars
 * off, and before migration 115.
 */
export function ReceiptRateQr({
  ctx,
  order,
  online,
}: {
  ctx: PageContext;
  order: OrderDoc;
  online: boolean;
}) {
  const { t, lang } = useI18n();
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const sw = useRemote(
    () => (online ? loadRatingSwitches(ctx, order.storeId) : Promise.resolve(null)),
    `${order.storeId}:${online}`,
  );
  const paidMs = order.closedAt ? Date.parse(order.closedAt) : NaN;
  const fresh = order.status === 'paid' && Number.isFinite(paidMs) && now - paidMs < DAY_MS;
  if (!online || !fresh || !sw.data || !sw.data.guestOn) return null;

  const show = async () => {
    setError(null);
    const r = await makeRatingLink(ctx, order.id);
    if (r.ok) return setLink({ url: r.url, expiresAt: r.expiresAt });
    setError(
      r.code === '55000' ? t.rlStaffExpired : r.code === '0A000' ? t.rlStaffOff : t.rlStaffFailed,
    );
  };

  return (
    <section className="card no-print" aria-label={t.rlShowQr}>
      {link ? (
        <div className="rate-qr">
          <p>{t.rlStaffIntro}</p>
          <QrSvg value={link.url} label={t.rlQrAlt} />
          <p className="muted">
            {fmt(t.rlQrScan, { until: link.expiresAt ? formatDateTime(lang, link.expiresAt) : '' })}
          </p>
          <a className="qr-link" href={link.url} target="_blank" rel="noreferrer">
            {link.url}
          </a>
        </div>
      ) : (
        <AsyncButton variant="secondary" onClick={show}>
          {t.rlShowQr}
        </AsyncButton>
      )}
      {error ? <Notice kind="error">{error}</Notice> : null}
    </section>
  );
}
