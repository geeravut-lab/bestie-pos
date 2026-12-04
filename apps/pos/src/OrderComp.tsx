import { useState } from 'react';
import { COMP_GUEST_MAX, COMP_PURPOSE_MAX, COMP_REASONS, compFormProblem } from '@bestie/core';
import type { CompReason } from '@bestie/core';
import { errorText, useI18n } from '@bestie/i18n';
import type { Dict, ErrorKey } from '@bestie/i18n';
import { flush, outboxCounts, pullOrderNow } from '@bestie/offline';
import { useRemote } from '@bestie/admin-ui';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';

type Approver = { id: string; name: string };
const reasonLabel = (t: Dict, r: CompReason): string =>
  (t as Record<string, string>)[`compReason_${r}`] ?? r;

/**
 * Give the whole bill away (a comp) with a reason, approved by the PIN of a person who may approve comps (`order.comp`; before
 * migration 114, `order.discount`), online only. Anyone who can take payment may ASK; the approver's PIN decides. The
 * server sets every line to 0 and keeps its list price and who asked / approved; then this till closes the bill with nothing to
 * pay through its normal closing (`onComped`), so the receipt series, the stock deduction and the reports stay the same.
 */
export function OrderComp({
  ctx,
  orderId,
  storeId,
  online,
  onComped,
}: {
  ctx: PageContext;
  orderId: string;
  storeId: string;
  online: boolean;
  /** Close the bill (now worth 0) through the till's normal cash closing; returns an error key or null. */
  onComped: () => Promise<ErrorKey | null>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<CompReason | ''>('');
  const [guest, setGuest] = useState('');
  const [purpose, setPurpose] = useState('');
  const [manager, setManager] = useState('');
  const [pin, setPin] = useState('');
  const [note, setNote] = useState<'pin' | 'reason' | 'long' | 'cannot' | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);

  const approvers = useRemote(async (): Promise<Approver[]> => {
    if (!open || !online) return [];
    // people with `order.comp` (migration 114); a database without it still approves comps by `order.discount`
    let r = await ctx.client.rpc('comp_approvers', { p_store: storeId });
    if (r.error && r.error.code !== '42501')
      r = await ctx.client.rpc('discount_approvers', { p_store: storeId });
    const { data, error: err } = r;
    if (err || !Array.isArray(data)) return [];
    return (data as Approver[]).filter(
      (a) => typeof a.id === 'string' && typeof a.name === 'string',
    );
  }, `${open}:${online}:${storeId}`);

  if (!open)
    return (
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setNote(null);
            setError(null);
            setOpen(true);
          }}
        >
          {t.compButton}
        </button>
      </div>
    );
  if (!online) return <Notice kind="info">{t.compOnline}</Notice>;

  const chosen = manager || approvers.data?.[0]?.id || '';
  const approve = async () => {
    setError(null);
    setNote(null);
    const problem = compFormProblem({ reason, guestName: guest, purpose });
    if (problem === 'reason') return setNote('reason');
    if (problem) return setNote('long');
    await flush(ctx.client as never); // the server must see the bill exactly as the tablet does
    if ((await outboxCounts()).pending > 0) return setError('err_pay_sync');
    const { data, error: err } = await ctx.client.rpc('comp_order_with_manager', {
      p: {
        order_id: orderId,
        reason,
        guest_name: guest.trim() || null,
        purpose: purpose.trim() || null,
        staff_id: ctx.staffId ?? null,
        manager_id: chosen,
        manager_pin: pin,
      },
    });
    setPin('');
    if (err) {
      if (err.code === '42501') return setError('err_forbidden');
      if (err.code === '55000' || err.code === '55006') return setNote('cannot');
      return setError('err_save_failed');
    }
    const out = (data ?? {}) as { ok?: boolean };
    if (out.ok !== true) return setNote('pin');
    await pullOrderNow(ctx.client as never, orderId);
    const closeErr = await onComped();
    if (closeErr) return setError(closeErr);
    setOpen(false);
  };

  return (
    <div className="confirm-box">
      <h4>{t.compTitle}</h4>
      <p className="muted">{t.compIntro}</p>
      {approvers.data && approvers.data.length === 0 ? (
        <Notice kind="info">{t.voidMgrNoApprovers}</Notice>
      ) : null}
      <div className="form-row">
        <label className="label" htmlFor="comp-reason">
          {t.compReason}
        </label>
        <select
          id="comp-reason"
          className="field"
          value={reason}
          onChange={(e) => setReason(e.target.value as CompReason | '')}
        >
          <option value="">{t.pickPlaceholder}</option>
          {COMP_REASONS.map((r) => (
            <option key={r} value={r}>
              {reasonLabel(t, r)}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label className="label" htmlFor="comp-guest">
          {t.compGuest}
        </label>
        <input
          id="comp-guest"
          className="field"
          maxLength={COMP_GUEST_MAX}
          value={guest}
          onChange={(e) => setGuest(e.target.value)}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor="comp-purpose">
          {t.compPurpose}
        </label>
        <input
          id="comp-purpose"
          className="field"
          maxLength={COMP_PURPOSE_MAX}
          value={purpose}
          onChange={(e) => setPurpose(e.target.value)}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor="comp-who">
          {t.voidMgrApprover}
        </label>
        <select
          id="comp-who"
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
        <label className="label" htmlFor="comp-pin">
          {t.voidMgrPin}
        </label>
        <input
          id="comp-pin"
          // a PIN is not the account password: a text field masked by CSS keeps the browser from offering to save it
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
      {note === 'pin' ? <Notice kind="error">{t.voidMgrBadPin}</Notice> : null}
      {note === 'reason' ? <Notice kind="error">{t.compNeedReason}</Notice> : null}
      {note === 'long' ? <Notice kind="error">{t.compTooLong}</Notice> : null}
      {note === 'cannot' ? <Notice kind="error">{t.compCannot}</Notice> : null}
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      <div className="actions">
        <AsyncButton disabled={chosen === '' || pin.length < 4} onClick={approve}>
          {t.compConfirm}
        </AsyncButton>
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
          {t.menuCancel}
        </button>
      </div>
    </div>
  );
}
