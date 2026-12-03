import { useEffect, useState } from 'react';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton, QrSvg, Spinner, useBackLayer } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import type { PosTable } from './posData';

export { QrSvg };

/** The address a guest's phone opens. Built from the token only; nothing about the shop is in the link. */
export const tableLink = (origin: string, token: string): string => `${origin}/t/${token}`;

/**
 * The QR of one table (owner report 3 Dec 2026: on a phone the QR used to open inside the table sheet's button grid
 * and looked broken). The button opens the QR in its own sheet: the code big in the middle, the link with a Copy
 * button, Print, and "Make a new code" behind one confirming press because the old code stops working at once.
 * Back closes this sheet only.
 */
export function TableQr({ ctx, table }: { ctx: PageContext; table: PosTable }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
        {t.tableQr}
      </button>
      {open ? <TableQrSheet ctx={ctx} table={table} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function TableQrSheet({
  ctx,
  table,
  onClose,
}: {
  ctx: PageContext;
  table: PosTable;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [rotated, setRotated] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);
  useBackLayer(true, onClose);

  useEffect(() => {
    let live = true;
    void ctx.client
      .from('dining_tables')
      .select('qr_token')
      .eq('id', table.id)
      .maybeSingle()
      .then(({ data, error: err }) => {
        if (!live) return;
        const tok = (data as { qr_token?: unknown } | null)?.qr_token;
        if (err || typeof tok !== 'string') setError('err_load_failed');
        else setToken(tok);
      });
    return () => {
      live = false;
    };
  }, [ctx.client, table.id]);

  const rotate = async () => {
    setError(null);
    setRotated(false);
    const { data, error: err } = await ctx.client.rpc('rotate_table_qr', { p_table: table.id });
    setConfirming(false);
    if (err || typeof data !== 'string')
      return setError(err?.code === '42501' ? 'err_forbidden' : 'err_save_failed');
    setToken(data);
    setRotated(true);
    setCopied(false);
  };

  const link = token ? tableLink(window.location.origin, token) : null;
  const title = fmt(t.tableQrTitle, { table: table.name });
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet qr-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2>{title}</h2>
          <button type="button" className="sheet-close" aria-label={t.gsClose} onClick={onClose}>
            ✕
          </button>
        </div>
        {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
        {rotated ? <Notice kind="success">{t.tableQrRotated}</Notice> : null}
        {!link ? (
          error ? null : (
            <p className="sso-working" role="status">
              <Spinner /> {t.loading}
            </p>
          )
        ) : (
          <>
            <div className="qr-print">
              <h3>{title}</h3>
              <QrSvg value={link} label={title} />
              <p className="muted mono qr-link">{link}</p>
            </div>
            <div className="qr-copy">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={async () => {
                  try {
                    await globalThis.navigator?.clipboard?.writeText(link);
                    setCopied(true);
                  } catch {
                    setCopied(false);
                  }
                }}
              >
                {copied ? t.kiCopied : t.kiCopy}
              </button>
            </div>
            <p className="muted qr-hint">{t.tableQrHint}</p>
            <div className="qr-actions">
              <button type="button" className="btn" onClick={() => window.print()}>
                {t.tableQrPrint}
              </button>
              {confirming ? (
                <AsyncButton variant="danger" onClick={rotate}>
                  {t.tableQrRotateConfirm}
                </AsyncButton>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setConfirming(true)}
                >
                  {t.tableQrRotate}
                </button>
              )}
            </div>
            {confirming ? <p className="muted qr-hint">{t.tableQrRotateWarn}</p> : null}
          </>
        )}
        <button type="button" className="btn btn-secondary qr-close" onClick={onClose}>
          {t.gsClose}
        </button>
      </div>
    </div>
  );
}
