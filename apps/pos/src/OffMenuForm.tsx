import { useState } from 'react';
import {
  OFF_MENU_NAME_MAX,
  OFF_MENU_PRICE_MAX,
  offMenuBaseFrom,
  offMenuBaseToRow,
  parseBaht,
  recipeByItem,
  validOffMenuBase,
} from '@bestie/core';
import type { BaseRecipeLine, IngredientChoice, OffMenuAdd, OffMenuBase } from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { flush, outboxCounts, pullOrderNow } from '@bestie/offline';
import { useRemote } from '@bestie/admin-ui';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';

type Named = { id: string; name: { th?: string; en?: string } };
type StockOpt = Named & { unit: string };
type Approver = { id: string; name: string };
export type OffMenuDraft = {
  name: string;
  unitPrice: number;
  quantity: number;
  station: 'kitchen' | 'bar' | null;
  note: string;
  /** Based on a menu item with its ingredient changes (only when one was chosen). */
  base?: OffMenuBase;
};

const label = (n: Named['name'], lang: string) => (lang === 'en' && n.en ? n.en : (n.th ?? ''));
const wholeQty = (s: string): number | null =>
  /^\d{1,9}$/.test(s.trim()) && Number(s) >= 1 && Number(s) <= 100_000_000 ? Number(s) : null;

/**
 * A dish that is not on the menu (owner request, round 4 item 10; part 2 adds the manager PIN and the base dish).
 * - A person with `price.override` adds it straight to the bill (works offline, as before).
 * - Anybody else who may take orders sees "Add an off-menu dish (manager PIN)": a person who may set prices picks their name and
 *   types their PIN; the SERVER checks the PIN (lock-out after 5 wrong tries), adds the line on the cashier's behalf and records the
 *   approver. Online only; nothing stays unlocked on the tablet.
 * - Optionally the dish is BASED ON a menu item: the recipe of that dish is listed and each ingredient can be kept, left out or
 *   swapped for another stock item with its own amount, and ingredients can be added. The line then costs that recipe (not the
 *   estimate %) and takes it out of stock when the bill is paid.
 */
export function OffMenuForm({
  ctx,
  storeId,
  orderId,
  online = true,
  canOverride = true,
  menu = [],
  onAdd,
  onAdded,
}: {
  ctx?: PageContext;
  storeId?: string;
  orderId?: string;
  online?: boolean;
  /** The person may set prices: the dish is added on the tablet (offline-capable). Otherwise a manager PIN is asked. */
  canOverride?: boolean;
  /** The menu items a dish may be based on (the till's cached menu). */
  menu?: readonly Named[];
  onAdd?: (p: OffMenuDraft) => Promise<void>;
  /** After the server added a PIN-approved line (the order has been pulled again). */
  onAdded?: () => void;
}) {
  const { t, lang } = useI18n();
  const pinMode = !canOverride;
  const [openPin, setOpenPin] = useState(false);
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('1');
  const [station, setStation] = useState<'kitchen' | 'bar' | ''>('kitchen');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [errKey, setErrKey] = useState<ErrorKey | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [baseId, setBaseId] = useState('');
  const [choices, setChoices] = useState<Record<string, { to: string; qty: string }>>({});
  const [added, setAdded] = useState<{ itemId: string; qty: string }[]>([]);
  const [addPick, setAddPick] = useState({ itemId: '', qty: '' });
  const [manager, setManager] = useState('');
  const [pin, setPin] = useState('');
  const [badPin, setBadPin] = useState(false);
  const canBase = !!ctx && !!storeId && menu.length > 0;

  // the base dish's recipe and the shop's stock items (names and units; the server checks order.create)
  const choicesRemote = useRemote(async () => {
    if (!ctx || !storeId || !baseId || !online) return null;
    const { data, error: err } = await ctx.client.rpc('offmenu_base_choices', {
      p: { store_id: storeId, item_id: baseId },
    });
    if (err) throw new Error('load');
    const d = (data ?? {}) as { items?: unknown; recipe?: unknown };
    const items = (Array.isArray(d.items) ? d.items : []).filter(
      (i): i is StockOpt =>
        !!i && typeof (i as StockOpt).id === 'string' && typeof (i as StockOpt).unit === 'string',
    );
    const recipe: BaseRecipeLine[] = (Array.isArray(d.recipe) ? d.recipe : []).flatMap((r) => {
      const x = r as { item_id?: unknown; qty?: unknown; yield_bps?: unknown };
      const q = typeof x.qty === 'string' ? Number(x.qty) : x.qty;
      return typeof x.item_id === 'string' && typeof q === 'number' && Number.isFinite(q)
        ? [
            {
              itemId: x.item_id,
              qty: Math.round(q),
              yieldBps: typeof x.yield_bps === 'number' ? x.yield_bps : null,
            },
          ]
        : [];
    });
    return { items, recipe };
  }, `${baseId}:${online}:${storeId}`);

  const approvers = useRemote(async (): Promise<Approver[]> => {
    if (!pinMode || !openPin || !online || !ctx || !storeId) return [];
    const { data, error: err } = await ctx.client.rpc('offmenu_approvers', { p_store: storeId });
    if (err || !Array.isArray(data)) return [];
    return (data as Approver[]).filter(
      (a) => typeof a.id === 'string' && typeof a.name === 'string',
    );
  }, `${pinMode}:${openPin}:${online}:${storeId}`);

  const reset = () => {
    setName('');
    setPrice('');
    setQty('1');
    setNote('');
    setBaseId('');
    setChoices({});
    setAdded([]);
    setPin('');
  };

  if (pinMode && !openPin)
    return (
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setDone(null);
            setOpenPin(true);
          }}
        >
          {t.offMenuPinButton}
        </button>
        {done ? <span role="status">{done}</span> : null}
      </div>
    );

  const stockName = (id: string) => {
    const it = choicesRemote.data?.items.find((i) => i.id === id);
    return it ? `${label(it.name, lang)} (${it.unit})` : '?';
  };
  const unitOf = (id: string) => choicesRemote.data?.items.find((i) => i.id === id)?.unit ?? '';

  /** The base change, or an error text, or null when no base dish was chosen. */
  const buildBase = (): OffMenuBase | string | null => {
    if (!baseId) return null;
    const recipe = choicesRemote.data?.recipe ?? [];
    const picked: Record<string, IngredientChoice> = {};
    for (const r of recipeByItem(recipe)) {
      const c = choices[r.itemId];
      if (!c) continue;
      const q = c.to === 'out' ? r.qty : wholeQty(c.qty);
      if (q === null) return t.offMenuBadSwap;
      picked[r.itemId] = { to: c.to, qty: q };
    }
    const adds: OffMenuAdd[] = [];
    for (const a of added) {
      const q = wholeQty(a.qty);
      if (q === null) return t.offMenuBadSwap;
      adds.push({ itemId: a.itemId, qty: q });
    }
    const b = offMenuBaseFrom(baseId, recipe, picked, adds);
    return validOffMenuBase(b) ? b : t.offMenuBadSwap;
  };

  const submit = async () => {
    setError(null);
    setErrKey(null);
    setBadPin(false);
    let unitPrice: number;
    try {
      unitPrice = parseBaht(price);
    } catch {
      return setError(t.offMenuBadPrice);
    }
    const quantity = Number(qty);
    if (!name.trim() || name.trim().length > OFF_MENU_NAME_MAX) return setError(t.offMenuBadName);
    if (unitPrice > OFF_MENU_PRICE_MAX) return setError(t.offMenuBadPrice);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99)
      return setError(t.offMenuBadQty);
    const base = buildBase();
    if (typeof base === 'string') return setError(base);
    const draft: OffMenuDraft = {
      name,
      unitPrice,
      quantity,
      station: station || null,
      note,
      ...(base ? { base } : {}),
    };
    if (!pinMode) {
      await onAdd?.(draft);
      reset();
      return;
    }
    if (!ctx || !orderId) return;
    const chosen = manager || approvers.data?.[0]?.id || '';
    // the server must see the bill exactly as the tablet does
    await flush(ctx.client as never);
    if ((await outboxCounts()).pending > 0) return setErrKey('err_pay_sync');
    const { data, error: err } = await ctx.client.rpc('add_offmenu_with_manager', {
      p: {
        order_id: orderId,
        line_id: crypto.randomUUID(),
        name: name.trim(),
        unit_price: unitPrice,
        quantity,
        station: station || null,
        note: note.trim() || null,
        staff_id: ctx.staffId ?? null,
        manager_id: chosen,
        manager_pin: pin,
        ...(base ? { base: offMenuBaseToRow(base) } : {}),
      },
    });
    setPin('');
    if (err)
      return setErrKey(
        err.code === '42501'
          ? 'err_forbidden'
          : err.code === '55006'
            ? 'err_pay_pending'
            : err.code === '23514'
              ? 'err_order_closed'
              : 'err_save_failed',
      );
    if ((data as { ok?: unknown } | null)?.ok !== true) return setBadPin(true);
    await pullOrderNow(ctx.client as never, orderId);
    const who = approvers.data?.find((a) => a.id === chosen)?.name ?? '';
    setDone(fmt(t.offMenuPinDone, { name: name.trim(), who }));
    reset();
    setOpenPin(false);
    onAdded?.();
  };

  if (pinMode && !online)
    return (
      <section className="card stack" aria-labelledby="offmenu-title">
        <h3 id="offmenu-title">{t.offMenuPinButton}</h3>
        <Notice kind="info">{t.offMenuPinOnline}</Notice>
        <button type="button" className="btn btn-secondary" onClick={() => setOpenPin(false)}>
          {t.menuCancel}
        </button>
      </section>
    );

  const recipeRows = recipeByItem(choicesRemote.data?.recipe ?? []);
  const chosenManager = manager || approvers.data?.[0]?.id || '';

  return (
    <section className="card stack" aria-labelledby="offmenu-title">
      <h3 id="offmenu-title">{pinMode ? t.offMenuPinButton : t.offMenuTitle}</h3>
      <p className="muted">{pinMode ? t.offMenuPinIntro : t.offMenuHint}</p>
      <div className="form-row">
        <label className="label" htmlFor="offmenu-name">
          {t.offMenuName}
        </label>
        <input
          id="offmenu-name"
          className="field"
          value={name}
          maxLength={OFF_MENU_NAME_MAX}
          placeholder={t.offMenuNamePlaceholder}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="form-grid">
        <div className="form-row">
          <label className="label" htmlFor="offmenu-price">
            {t.offMenuPrice}
          </label>
          <input
            id="offmenu-price"
            className="field tabular"
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="offmenu-qty">
            {t.offMenuQty}
          </label>
          <input
            id="offmenu-qty"
            className="field tabular"
            inputMode="numeric"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="offmenu-station">
            {t.offMenuStation}
          </label>
          <select
            id="offmenu-station"
            className="field"
            value={station}
            onChange={(e) => setStation(e.target.value as 'kitchen' | 'bar' | '')}
          >
            <option value="kitchen">{t.deviceStation_kitchen}</option>
            <option value="bar">{t.deviceStation_bar}</option>
            <option value="">{t.offMenuNoStation}</option>
          </select>
        </div>
      </div>
      <div className="form-row">
        <label className="label" htmlFor="offmenu-note">
          {t.offMenuNote}
        </label>
        <input
          id="offmenu-note"
          className="field"
          value={note}
          maxLength={200}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      {canBase ? (
        <div className="form-row">
          <label className="label" htmlFor="offmenu-base">
            {t.offMenuBasedOn}
          </label>
          <select
            id="offmenu-base"
            className="field"
            value={baseId}
            onChange={(e) => {
              setBaseId(e.target.value);
              setChoices({});
              setAdded([]);
            }}
          >
            <option value="">{t.offMenuBaseNone}</option>
            {menu.map((m) => (
              <option key={m.id} value={m.id}>
                {label(m.name, lang)}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {baseId ? (
        <div className="stack" aria-label={t.offMenuSwapTitle}>
          <h4>{t.offMenuSwapTitle}</h4>
          <p className="muted">{t.offMenuSwapHint}</p>
          {!online || choicesRemote.status === 'error' ? (
            <Notice kind="info">{t.offMenuBaseOffline}</Notice>
          ) : null}
          {choicesRemote.data && recipeRows.length === 0 ? (
            <p className="muted">{t.offMenuNoRecipe}</p>
          ) : null}
          {recipeRows.map((r) => {
            const c = choices[r.itemId] ?? { to: 'keep', qty: String(r.qty) };
            const set = (patch: Partial<typeof c>) =>
              setChoices({ ...choices, [r.itemId]: { ...c, ...patch } });
            const target = c.to === 'keep' || c.to === 'out' ? r.itemId : c.to;
            return (
              <div key={r.itemId} className="form-grid">
                <div className="form-row">
                  <label className="label" htmlFor={`offmenu-swap-${r.itemId}`}>
                    {stockName(r.itemId)}
                  </label>
                  <select
                    id={`offmenu-swap-${r.itemId}`}
                    className="field"
                    value={c.to}
                    onChange={(e) => set({ to: e.target.value })}
                  >
                    <option value="keep">{t.offMenuSwapKeep}</option>
                    <option value="out">{t.offMenuLeaveOut}</option>
                    {(choicesRemote.data?.items ?? [])
                      .filter((i) => i.id !== r.itemId)
                      .map((i) => (
                        <option key={i.id} value={i.id}>
                          {t.offMenuSwapTo}: {label(i.name, lang)} ({i.unit})
                        </option>
                      ))}
                  </select>
                </div>
                {c.to !== 'out' ? (
                  <div className="form-row">
                    <label className="label" htmlFor={`offmenu-swapqty-${r.itemId}`}>
                      {fmt(t.offMenuSwapQty, { unit: unitOf(target) })}
                    </label>
                    <input
                      id={`offmenu-swapqty-${r.itemId}`}
                      className="field tabular"
                      inputMode="numeric"
                      value={c.qty}
                      onChange={(e) => set({ qty: e.target.value })}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
          {added.length > 0 ? (
            <ul className="plain-list">
              {added.map((a, i) => (
                <li key={`${a.itemId}-${i}`} className="member-head">
                  <span>
                    + {stockName(a.itemId)} · {a.qty}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setAdded(added.filter((_, j) => j !== i))}
                  >
                    {t.offMenuRemoveAdded}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {choicesRemote.data ? (
            <div className="form-grid">
              <div className="form-row">
                <label className="label" htmlFor="offmenu-add-item">
                  {t.offMenuAddIng}
                </label>
                <select
                  id="offmenu-add-item"
                  className="field"
                  value={addPick.itemId}
                  onChange={(e) => setAddPick({ ...addPick, itemId: e.target.value })}
                >
                  <option value="">—</option>
                  {choicesRemote.data.items.map((i) => (
                    <option key={i.id} value={i.id}>
                      {label(i.name, lang)} ({i.unit})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label className="label" htmlFor="offmenu-add-qty">
                  {t.offMenuAddIngQty}
                </label>
                <input
                  id="offmenu-add-qty"
                  className="field tabular"
                  inputMode="numeric"
                  value={addPick.qty}
                  onChange={(e) => setAddPick({ ...addPick, qty: e.target.value })}
                />
              </div>
              <div className="form-row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!addPick.itemId || wholeQty(addPick.qty) === null}
                  onClick={() => {
                    setAdded([...added, addPick]);
                    setAddPick({ itemId: '', qty: '' });
                  }}
                >
                  {t.offMenuAddIngButton}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {pinMode ? (
        <>
          {approvers.data && approvers.data.length === 0 ? (
            <Notice kind="info">{t.voidMgrNoApprovers}</Notice>
          ) : null}
          <div className="form-grid">
            <div className="form-row">
              <label className="label" htmlFor="offmenu-who">
                {t.voidMgrApprover}
              </label>
              <select
                id="offmenu-who"
                className="field"
                value={chosenManager}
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
              <label className="label" htmlFor="offmenu-pin">
                {t.voidMgrPin}
              </label>
              <input
                id="offmenu-pin"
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
          </div>
          {badPin ? <Notice kind="error">{t.voidMgrBadPin}</Notice> : null}
        </>
      ) : null}
      {error ? (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      ) : null}
      {errKey ? <Notice kind="error">{errorText(errKey, t)}</Notice> : null}
      <div className="actions">
        {pinMode ? (
          <>
            <AsyncButton disabled={chosenManager === '' || pin.length < 4} onClick={submit}>
              {t.offMenuPinConfirm}
            </AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setOpenPin(false)}>
              {t.menuCancel}
            </button>
          </>
        ) : (
          <AsyncButton onClick={submit}>{t.offMenuAdd}</AsyncButton>
        )}
      </div>
    </section>
  );
}
