import { useEffect, useRef, useState } from 'react';
import { guestName, rateLinkUrl, statusStep } from '@bestie/core';
import type { GuestOrderStatus } from '@bestie/core';
import { fmt, formatDateTime, useI18n } from '@bestie/i18n';
import { QrSvg } from '@bestie/ui';
import { GuestParts } from './GuestParts';
import { loadOrderStatus, makeOrderRateLink } from './guestApi';

const POLL_MS = 5_000;
const origin = (): string => globalThis.location?.origin ?? '';

/**
 * Under the queue number of a kiosk / online order (migration 115): what was ordered (a set with its dishes) and, once the cashier
 * has taken payment, a QR + link to rate each dish from the customer's own phone (`/rate/<token>`). A kiosk is a shared screen, so
 * the stars are never given ON it; the link lives 24 hours after payment. The page asks every few seconds while it is visible and
 * stops once the order is paid (or void). Before migration 115 the server knows no order status and this shows nothing.
 */
export function KioskOrder({ token, orderId }: { token: string; orderId: string }) {
  const { t, lang } = useI18n();
  const [status, setStatus] = useState<GuestOrderStatus | null>(null);
  const [link, setLink] = useState<{ token: string; expiresAt: string } | null>(null);
  const asked = useRef(false);

  useEffect(() => {
    let alive = true;
    let done = false;
    const tick = async () => {
      if (done || globalThis.document?.visibilityState === 'hidden') return;
      const s = await loadOrderStatus(token, orderId);
      if (!alive) return;
      if (s) setStatus(s);
      if (s && s.status !== 'open') done = true;
      if (s?.status === 'paid' && s.rate && !asked.current) {
        asked.current = true;
        const l = await makeOrderRateLink(token, orderId);
        if (alive && l) setLink(l);
      }
    };
    void tick();
    const id = setInterval(() => void tick(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [token, orderId]);

  if (!status) return null;
  const url = link ? rateLinkUrl(origin(), link.token) : null;
  return (
    <div className="kiosk-order">
      {status.bill.lines.length > 0 ? (
        <>
          <h3>{t.rlYourOrder}</h3>
          <ul className="guest-bill">
            {status.bill.lines.map((l, i) => (
              <li key={i}>
                <span>
                  {l.quantity} × {guestName(l.name, lang)}
                  <GuestParts parts={l.parts} times={l.quantity} />
                </span>
                <span className="muted">
                  {status.status === 'paid'
                    ? t.rlOrderPaid
                    : (t as Record<string, string>)[`gsStep_${statusStep(l.status)}`]}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {url && link ? (
        <section className="rate-qr" aria-label={t.rlQrTitle}>
          <h3>{t.rlQrTitle}</h3>
          <QrSvg value={url} label={t.rlQrAlt} />
          <p className="muted">
            {fmt(t.rlQrScan, { until: link.expiresAt ? formatDateTime(lang, link.expiresAt) : '' })}
          </p>
          <a className="qr-link" href={url}>
            {t.rlOpenLink}
          </a>
        </section>
      ) : null}
    </div>
  );
}
