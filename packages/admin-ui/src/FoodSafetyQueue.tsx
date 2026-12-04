import { useEffect } from 'react';
import type { OutboxEntry } from '@bestie/core';
import { fmt, formatDateTime, useI18n } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import type { PageContext } from '@bestie/auth';
import { discardDead, flush, retryDead, useOnline, useOutboxEntries } from '@bestie/offline';
import { FS_SUBMIT_FN } from './FoodSafetyRunForm';

export type QueuedCheck = {
  store_id?: string;
  template_id?: string;
  slot_at?: string | null;
  filled_at?: string;
};

/** The checks of this shop saved on this device and not on the server yet (waiting, or refused). */
export function useQueuedChecks(storeId: string): { entry: OutboxEntry; p: QueuedCheck }[] {
  return useOutboxEntries()
    .filter((e) => e.op.kind === 'rpc' && e.op.fn === FS_SUBMIT_FN)
    .map((e) => ({
      entry: e,
      p: ((e.op.kind === 'rpc' ? e.op.args.p : undefined) ?? {}) as QueuedCheck,
    }))
    .filter((x) => x.p.store_id === storeId);
}

/**
 * Checks saved with no signal: the ones still in the outbox ("waiting to send") and the ones the server refused ("could not
 * be sent", a dead letter a person tries again or discards). Like the goods-in list, it nudges the queue when the signal is
 * back, so a screen without the till's sync loop still sends them.
 */
export function QueuedChecks({
  ctx,
  storeId,
  nameOf,
}: {
  ctx: PageContext;
  storeId: string;
  nameOf: (templateId: string) => string;
}) {
  const { t, lang } = useI18n();
  const online = useOnline();
  const entries = useQueuedChecks(storeId);
  const pending = entries.filter((x) => x.entry.status === 'pending').length;
  useEffect(() => {
    if (online && pending > 0) void flush(ctx.client);
  }, [online, pending, ctx.client]);
  if (entries.length === 0) return null;
  return (
    <section className="card admin-card" aria-label={t.fsoQueueTitle}>
      <h2>{t.fsoQueueTitle}</h2>
      <ul className="member-list">
        {entries.map(({ entry: e, p }) => (
          <li key={e.id} className="member-row">
            <strong>{e.status === 'dead' ? t.fsoQueueDead : t.fsoQueuePending}</strong>{' '}
            {fmt(t.fsoQueueLine, {
              name: nameOf(p.template_id ?? ''),
              when: formatDateTime(lang, p.filled_at ? Date.parse(p.filled_at) : e.createdAt),
            })}
            {e.status === 'dead' ? (
              <>
                <p className="muted">{t.fsoQueueDeadHint}</p>
                <div className="actions">
                  <AsyncButton
                    variant="secondary"
                    onClick={async () => {
                      await retryDead(e.id);
                      await flush(ctx.client);
                    }}
                  >
                    {t.fsoQueueRetry}
                  </AsyncButton>
                  <AsyncButton variant="secondary" onClick={() => discardDead(e.id)}>
                    {t.fsoQueueDiscard}
                  </AsyncButton>
                </div>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
