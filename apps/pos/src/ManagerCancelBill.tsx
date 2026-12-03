import { useState } from 'react';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { flush, outboxCounts, pullOrderNow } from '@bestie/offline';
import { useRemote } from '@bestie/admin-ui';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';

type Approver = { id: string; name: string };

/**
 * Cancel a whole open bill (the table becomes free) with a manager's / the owner's PIN — like Wongnai's "cancel table",
 * always with a PIN. The server checks the PIN (lock-out rules included), refuses a bill that holds money, cancels the bill
 * and every line in one step and records who approved it. Online only; nothing stays unlocked on the tablet.
 */
export function ManagerCancelBill({
  ctx,
  orderId,
  number,
  online,
  onDone,
}: {
  ctx: PageContext;
  orderId: string;
  number: string;
  online: boolean;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [manager, setManager] = useState('');
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState<'pin' | 'reason' | 'held' | 'paid' | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);

  const approvers = useRemote(async (): Promise<Approver[]> => {
    if (!open || !online) return [];
    const { data, error: err } = await ctx.client.rpc('void_approvers', { p_org: ctx.orgId });
    if (err || !Array.isArray(data)) return [];
    return (data as Approver[]).filter(
      (a) => typeof a.id === 'string' && typeof a.name === 'string',
    );
  }, `${open}:${online}:${ctx.orgId}`);

  if (!open)
    return (
      <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
        {t.cancelBill}
      </button>
    );
  if (!online) return <Notice kind="info">{t.voidMgrOnline}</Notice>;

  const chosen = manager || approvers.data?.[0]?.id || '';
  const approve = async () => {
    setError(null);
    setNote(null);
    if (reason.trim().length === 0) return setNote('reason');
    // the server must see the bill exactly as the tablet does
    await flush(ctx.client as never);
    if ((await outboxCounts()).pending > 0) return setError('err_pay_sync');
    const { data, error: err } = await ctx.client.rpc('void_order_with_manager', {
      p: { order_id: orderId, reason: reason.trim(), manager_id: chosen, manager_pin: pin },
    });
    setPin('');
    if (err) {
      if (err.code === '55006') return setNote('held');
      if (err.code === '23514') return setNote('paid');
      return setError(err.code === '42501' ? 'err_forbidden' : 'err_save_failed');
    }
    if ((data as { ok?: boolean } | null)?.ok !== true) return setNote('pin');
    await pullOrderNow(ctx.client as never, orderId);
    setOpen(false);
    onDone();
  };
  const id = `cb-${orderId}`;

  return (
    <div className="confirm-box">
      <h4>{fmt(t.cancelBillTitle, { number })}</h4>
      <p className="muted">{t.cancelBillHint}</p>
      {approvers.data && approvers.data.length === 0 ? (
        <Notice kind="info">{t.voidMgrNoApprovers}</Notice>
      ) : null}
      <div className="form-row">
        <label className="label" htmlFor={`${id}-who`}>
          {t.voidMgrApprover}
        </label>
        <select
          id={`${id}-who`}
          className="field"
          value={chosen}
          onChange={(e) => setManager(e.target.value)}
        >
          {(approvers.data ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label className="label" htmlFor={`${id}-pin`}>
          {t.voidMgrPin}
        </label>
        <input
          id={`${id}-pin`}
          // a PIN is not the account password: a text field masked by CSS keeps the browser from offering to save it
          // as (or over) the signed-in account's password (owner report 3 Dec 2026)
          className="field tabular pin-field"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          data-form-type="other"
          maxLength={8}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor={`${id}-reason`}>
          {t.voidMgrReason}
        </label>
        <input
          id={`${id}-reason`}
          className="field"
          maxLength={100}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      {note === 'pin' ? <Notice kind="error">{t.voidMgrBadPin}</Notice> : null}
      {note === 'reason' ? <Notice kind="error">{t.voidMgrNeedReason}</Notice> : null}
      {note === 'held' ? <Notice kind="error">{t.cancelBillHeld}</Notice> : null}
      {note === 'paid' ? <Notice kind="error">{t.cancelBillPaid}</Notice> : null}
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      <div className="actions">
        <AsyncButton variant="danger" disabled={chosen === '' || pin.length < 4} onClick={approve}>
          {t.cancelBillConfirm}
        </AsyncButton>
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
          {t.menuCancel}
        </button>
      </div>
    </div>
  );
}
