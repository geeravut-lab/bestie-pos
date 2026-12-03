import { useState } from 'react';
import { draftRows, localizedName, parsePriceInput, parseQty, perPortion } from '@bestie/core';
import type { DraftRow, InputUnit, SetPart, StockItem } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { draftRecipe } from './aiApi';
import { bpsToPct, pctToBps } from './StockLots';
import { tx } from './stockInput';

type MenuRow = { id: string; name: { th: string; en?: string } };

/** The parts of a set menu (fixed dishes × quantity): stock and cost come from each dish's own recipe (round 1b, item 17). */
export function SetPartsEditor({
  ctx,
  storeId,
  setItemId,
  menu,
  parts,
  canEdit,
  fail,
  done,
}: {
  ctx: PageContext;
  storeId: string;
  setItemId: string;
  menu: MenuRow[];
  parts: SetPart[];
  canEdit: boolean;
  fail: (code?: string) => void;
  done: () => void;
}) {
  const { t, lang } = useI18n();
  const mine = parts.filter((p) => p.setItemId === setItemId);
  const partOfOther = new Set(parts.map((p) => p.partItemId));
  const isSet = new Set(parts.map((p) => p.setItemId));
  const [part, setPart] = useState('');
  const [qty, setQty] = useState('1');
  const [bad, setBad] = useState(false);
  const name = (id: string) => {
    const m = menu.find((x) => x.id === id);
    return m ? localizedName(m.name, lang) : '—';
  };
  const add = async () => {
    setBad(false);
    const n = /^\d{1,2}$/.test(qty.trim()) ? Number(qty.trim()) : 0;
    if (!part || n < 1 || n > 20) return setBad(true);
    const { error } = await ctx.client.from('menu_set_parts').insert({
      org_id: ctx.orgId,
      store_id: storeId,
      set_item_id: setItemId,
      part_item_id: part,
      quantity: n,
    });
    if (error)
      return error.code === '23514' || error.code === '23505' ? setBad(true) : fail(error.code);
    setPart('');
    setQty('1');
    done();
  };
  const remove = async (partId: string) => {
    const { error } = await ctx.client
      .from('menu_set_parts')
      .delete()
      .eq('set_item_id', setItemId)
      .eq('part_item_id', partId);
    if (error) return fail(error.code);
    done();
  };
  // a set cannot be a part, and a dish that is already a part of a set cannot become a set
  if (partOfOther.has(setItemId)) return null;
  return (
    <section className="card admin-card" aria-label={t.ppSetTitle}>
      <h3>{t.ppSetTitle}</h3>
      <p className="muted">{t.ppSetHint}</p>
      {mine.length === 0 ? <p className="muted">{t.ppSetNone}</p> : null}
      <ul className="member-list">
        {mine.map((p) => (
          <li key={p.partItemId} className="member-row">
            <strong>{fmt(t.ppSetRow, { name: name(p.partItemId), n: String(p.quantity) })}</strong>
            {canEdit ? (
              <div className="actions">
                <AsyncButton variant="secondary" onClick={() => remove(p.partItemId)}>
                  {t.stockRemoveLine}
                </AsyncButton>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit ? (
        <form className="auth-form" onSubmit={(e) => e.preventDefault()} aria-label={t.ppSetAdd}>
          <div className="form-row">
            <label className="label" htmlFor="sp-part">
              {t.ppSetPart}
            </label>
            <select
              id="sp-part"
              className="field"
              value={part}
              onChange={(e) => setPart(e.target.value)}
            >
              <option value="">—</option>
              {menu
                .filter((m) => m.id !== setItemId && !isSet.has(m.id))
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {localizedName(m.name, lang)}
                  </option>
                ))}
            </select>
          </div>
          <div className="form-row">
            <label className="label" htmlFor="sp-qty">
              {t.ppSetQty}
            </label>
            <input
              id="sp-qty"
              className="field tabular"
              inputMode="numeric"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
          </div>
          {bad ? <Notice kind="error">{t.stockInvalid}</Notice> : null}
          <div className="actions">
            <AsyncButton type="submit" variant="secondary" onClick={add}>
              {t.ppSetAdd}
            </AsyncButton>
          </div>
        </form>
      ) : null}
    </section>
  );
}

/** Hidden cost (seasoning, frying oil) and energy per portion for the shop, with a suggestion from the shop's own figures. */
export function ShopCostSettings({
  ctx,
  storeId,
  costs,
  canEdit,
  money,
  fail,
  done,
}: {
  ctx: PageContext;
  storeId: string;
  costs: { hiddenBps: number; energy: number };
  canEdit: boolean;
  money: (n: number) => string;
  fail: (code?: string) => void;
  done: () => void;
}) {
  const { t } = useI18n();
  const [hidden, setHidden] = useState(bpsToPct(costs.hiddenBps));
  const [energy, setEnergy] = useState(costs.energy ? String(costs.energy / 100) : '');
  const [bad, setBad] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const save = async () => {
    setBad(false);
    const h = pctToBps(hidden || '0');
    const e = energy.trim() ? parsePriceInput(energy) : 0;
    if (h === null || h > 5000 || e === null || e > 100_000) return setBad(true);
    const { error } = await ctx.client
      .from('store_cost_settings')
      .upsert({ store_id: storeId, org_id: ctx.orgId, hidden_bps: h, energy_per_portion: e });
    if (error) return fail(error.code);
    done();
  };
  const suggest = async () => {
    const { data, error } = await ctx.client.rpc('hidden_cost_suggestion', {
      p: { store_id: storeId, days: 30 },
    });
    if (error) return fail(error.code);
    const r = (data ?? {}) as {
      suggested_bps?: number | null;
      hidden_bought?: number;
      ingredients_used?: number;
    };
    if (r.suggested_bps === null || r.suggested_bps === undefined) return setHint(t.ppSuggestNone);
    setHidden(bpsToPct(r.suggested_bps));
    setHint(
      fmt(t.ppSuggestResult, {
        bought: money(r.hidden_bought ?? 0),
        used: money(r.ingredients_used ?? 0),
        pct: bpsToPct(r.suggested_bps),
      }),
    );
  };
  return (
    <section className="card admin-card" aria-label={t.ppShopCostTitle}>
      <h3>{t.ppShopCostTitle}</h3>
      <p className="muted">{t.ppShopCostHint}</p>
      {canEdit ? (
        <form
          className="auth-form"
          onSubmit={(e) => e.preventDefault()}
          aria-label={t.ppShopCostTitle}
        >
          <div className="form-row">
            <label className="label" htmlFor="cs-hidden">
              {t.ppHiddenPct}
            </label>
            <input
              id="cs-hidden"
              className="field tabular"
              inputMode="decimal"
              value={hidden}
              onChange={(e) => setHidden(e.target.value)}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="cs-energy">
              {t.ppEnergy}
            </label>
            <input
              id="cs-energy"
              className="field tabular"
              inputMode="decimal"
              value={energy}
              onChange={(e) => setEnergy(e.target.value)}
            />
          </div>
          {hint ? (
            <p className="muted" role="status">
              {hint}
            </p>
          ) : null}
          {bad ? <Notice kind="error">{t.stockInvalid}</Notice> : null}
          <div className="actions">
            <AsyncButton type="submit" variant="secondary" onClick={save}>
              {t.stockSaveMove}
            </AsyncButton>
            <AsyncButton variant="secondary" onClick={suggest}>
              {t.ppSuggest}
            </AsyncButton>
          </div>
        </form>
      ) : (
        <p className="tabular">
          {fmt(t.ppHiddenLine, { pct: bpsToPct(costs.hiddenBps) })} · {money(costs.energy)}
        </p>
      )}
    </section>
  );
}

/** This dish's own hidden % and energy (empty = the shop's figures). */
export function DishCostOverride({
  ctx,
  storeId,
  menuItemId,
  current,
  fail,
  done,
}: {
  ctx: PageContext;
  storeId: string;
  menuItemId: string;
  current: { hiddenBps: number | null; energy: number | null } | undefined;
  fail: (code?: string) => void;
  done: () => void;
}) {
  const { t } = useI18n();
  const [hidden, setHidden] = useState(
    current?.hiddenBps === null || current?.hiddenBps === undefined
      ? ''
      : bpsToPct(current.hiddenBps),
  );
  const [energy, setEnergy] = useState(
    current?.energy === null || current?.energy === undefined ? '' : String(current.energy / 100),
  );
  const [bad, setBad] = useState(false);
  const save = async () => {
    setBad(false);
    const h = hidden.trim() ? pctToBps(hidden) : null;
    const e = energy.trim() ? parsePriceInput(energy) : null;
    if (
      (hidden.trim() && (h === null || h > 5000)) ||
      (energy.trim() && (e === null || e > 100_000))
    )
      return setBad(true);
    const { error } = await ctx.client.from('menu_item_costs').upsert({
      menu_item_id: menuItemId,
      org_id: ctx.orgId,
      store_id: storeId,
      hidden_bps: h,
      energy_cost: e,
    });
    if (error) return fail(error.code);
    done();
  };
  return (
    <form className="auth-form" onSubmit={(e) => e.preventDefault()} aria-label={t.ppDishCostTitle}>
      <h4>{t.ppDishCostTitle}</h4>
      <div className="form-row">
        <label className="label" htmlFor="dc-hidden">
          {t.ppHiddenPct}
        </label>
        <input
          id="dc-hidden"
          className="field tabular"
          inputMode="decimal"
          value={hidden}
          onChange={(e) => setHidden(e.target.value)}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor="dc-energy">
          {t.ppEnergy}
        </label>
        <input
          id="dc-energy"
          className="field tabular"
          inputMode="decimal"
          value={energy}
          onChange={(e) => setEnergy(e.target.value)}
        />
      </div>
      {bad ? <Notice kind="error">{t.stockInvalid}</Notice> : null}
      <div className="actions">
        <AsyncButton type="submit" variant="secondary" onClick={save}>
          {t.stockSaveMove}
        </AsyncButton>
      </div>
    </form>
  );
}

/** Frying oil per portion from the oil change: what one change uses ÷ the portions fried before it is changed. */
export function OilHelper({
  item,
  onUse,
}: {
  item: Pick<StockItem, 'unit'> | undefined;
  onUse: (perPortionBase: number) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [change, setChange] = useState('');
  const [portions, setPortions] = useState('');
  const unit: InputUnit = item?.unit === 'g' ? 'kg' : item?.unit === 'ml' ? 'l' : 'pcs';
  const q = parseQty(change, unit);
  const n = /^\d{1,6}$/.test(portions.trim()) ? Number(portions.trim()) : 0;
  const per = q !== null ? perPortion(q, n) : null;
  if (!item) return null;
  if (!open)
    return (
      <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
        {t.ppOil}
      </button>
    );
  return (
    <fieldset className="card">
      <legend>{t.ppOil}</legend>
      <div className="form-row">
        <label className="label" htmlFor="oil-change">
          {fmt(t.ppOilPerChange, { unit: tx(t, `stockU_${unit}`) })}
        </label>
        <input
          id="oil-change"
          className="field tabular"
          inputMode="decimal"
          value={change}
          onChange={(e) => setChange(e.target.value)}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor="oil-portions">
          {t.ppOilPortions}
        </label>
        <input
          id="oil-portions"
          className="field tabular"
          inputMode="numeric"
          value={portions}
          onChange={(e) => setPortions(e.target.value)}
        />
      </div>
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={per === null}
          onClick={() => {
            if (per !== null) onUse(per);
            setOpen(false);
          }}
        >
          {per !== null
            ? fmt(t.ppOilApply, { qty: String(per), unit: tx(t, `stockU_${item.unit}`) })
            : t.ppOilApplyEmpty}
        </button>
      </div>
    </fieldset>
  );
}

/**
 * AI recipe draft (round 1c): the cook pastes a recipe as they wrote it; the model returns names, amounts and units; code
 * matches the shop's items and converts to an amount per portion; the person ticks the lines to keep (and fixes what is
 * unmatched) before anything is saved.
 */
export function RecipeDraftPanel({
  ctx,
  storeId,
  dishId,
  items,
  existing,
  fail,
  done,
}: {
  ctx: PageContext;
  storeId: string;
  dishId: string;
  items: StockItem[];
  existing: string[];
  fail: (code?: string) => void;
  done: () => void;
}) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [rows, setRows] = useState<(DraftRow & { keep: boolean; qtyText: string })[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const ask = async () => {
    setNote(null);
    try {
      const r = await draftRecipe(ctx.client, storeId, text);
      if (!r.available) return setNote(t.rdNotAvailable);
      const d = draftRows(r.draft, items);
      setRows(
        d.map((x) => ({
          ...x,
          keep: !!x.itemId && x.perPortion !== null && !existing.includes(x.itemId),
          qtyText: x.perPortion === null ? '' : String(x.perPortion),
        })),
      );
      if (d.length === 0) setNote(t.rdEmpty);
    } catch {
      setNote(t.rdFailed);
    }
  };
  const save = async () => {
    if (!rows) return;
    const pick = rows.filter(
      (r) => r.keep && r.itemId && /^\d{1,9}$/.test(r.qtyText.trim()) && Number(r.qtyText) > 0,
    );
    const seen = new Set(existing);
    const values = pick
      .filter((r) => !seen.has(r.itemId!) && (seen.add(r.itemId!), true))
      .map((r) => ({
        org_id: ctx.orgId,
        store_id: storeId,
        menu_item_id: dishId,
        item_id: r.itemId!,
        quantity: Number(r.qtyText.trim()),
      }));
    if (values.length === 0) return setNote(t.rdNothing);
    const { error } = await ctx.client.from('recipe_lines').insert(values);
    if (error) return fail(error.code);
    setRows(null);
    setText('');
    setOpen(false);
    done();
  };
  if (!open)
    return (
      <div className="actions">
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
          {t.rdOpen}
        </button>
      </div>
    );
  return (
    <section className="card admin-card" aria-label={t.rdTitle}>
      <h3>{t.rdTitle}</h3>
      <p className="muted">{t.rdHint}</p>
      <div className="form-row">
        <label className="label" htmlFor="rd-text">
          {t.rdText}
        </label>
        <textarea
          id="rd-text"
          className="field"
          rows={6}
          maxLength={4000}
          value={text}
          placeholder={t.rdPlaceholder}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <div className="actions">
        <AsyncButton variant="secondary" disabled={text.trim().length < 3} onClick={ask}>
          {t.rdAsk}
        </AsyncButton>
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
          {t.slClose}
        </button>
      </div>
      {note ? <Notice kind="info">{note}</Notice> : null}
      {rows && rows.length > 0 ? (
        <>
          <p className="muted">{t.rdCheck}</p>
          <ul className="member-list">
            {rows.map((r, i) => {
              const it = items.find((x) => x.id === r.itemId);
              return (
                <li key={`${r.name}-${i}`} className="member-row">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={r.keep}
                      onChange={(e) =>
                        setRows(
                          rows.map((x, j) => (j === i ? { ...x, keep: e.target.checked } : x)),
                        )
                      }
                    />{' '}
                    <strong>{r.name}</strong>{' '}
                    <span className="muted tabular">
                      {r.qty} {r.unit}
                    </span>
                  </label>
                  <div className="form-row">
                    <select
                      aria-label={fmt(t.rdItemFor, { name: r.name })}
                      className="field"
                      value={r.itemId ?? ''}
                      onChange={(e) =>
                        setRows(
                          rows.map((x, j) =>
                            j === i ? { ...x, itemId: e.target.value || null } : x,
                          ),
                        )
                      }
                    >
                      <option value="">{t.rdNoMatch}</option>
                      {items.map((x) => (
                        <option key={x.id} value={x.id}>
                          {localizedName(x.name, lang)}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={fmt(t.rdQtyFor, { name: r.name })}
                      className="field tabular"
                      inputMode="numeric"
                      value={r.qtyText}
                      onChange={(e) =>
                        setRows(
                          rows.map((x, j) => (j === i ? { ...x, qtyText: e.target.value } : x)),
                        )
                      }
                    />
                    <span className="muted">{it ? tx(t, `stockU_${it.unit}`) : ''}</span>
                  </div>
                  {r.itemId && existing.includes(r.itemId) ? (
                    <p className="muted">{t.rdAlready}</p>
                  ) : null}
                  {r.perPortion === null && r.itemId ? (
                    <p className="muted">{t.rdUnitCheck}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <div className="actions">
            <AsyncButton onClick={save}>{t.rdSave}</AsyncButton>
          </div>
        </>
      ) : null}
    </section>
  );
}
