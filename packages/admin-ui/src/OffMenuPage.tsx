import { useState } from 'react';
import {
  formatTHB,
  parseOffMenuQueue,
  parsePriceInput,
  priceInputValue,
  suggestMenuItem,
} from '@bestie/core';
import type { OffMenuGroup } from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { bpsToPct, pctToBps } from './StockLots';
import { useRemote } from './useRemote';

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
const shift = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
type Named = { id: string; name: { th?: string; en?: string } };
type Ing = { itemId: string; qty: string };
type Panel = { key: string; mode: 'costed' | 'menu' };

/**
 * Dishes keyed at the till that are not on the menu (round 4, item 10): grouped by name, each costs the shop's estimate until
 * the kitchen accepts it, costs it with its real ingredients (booked on the bill's day) or turns it into a real menu item.
 */
export function OffMenuPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(n, locale);
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const canSee =
    ctx.isOwner ||
    ctx.permissions.includes('stock.manage') ||
    ctx.permissions.includes('stock.view') ||
    ctx.permissions.includes('report.view');
  const canEdit = ctx.isOwner || ctx.permissions.includes('stock.manage');
  const canMenu = ctx.isOwner || ctx.permissions.includes('menu.edit');
  const [from, setFrom] = useState(() => shift(today(), -30));
  const [to, setTo] = useState(today);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [bpsText, setBpsText] = useState<string | null>(null);
  const fail = (code?: string) => setError(code === '42501' ? 'err_forbidden' : 'err_save_failed');

  const data = useRemote(async () => {
    const [q, stock, cats] = await Promise.all([
      ctx.client.rpc('offmenu_queue', { p: { store_id: storeId, from, to } }),
      ctx.client
        .from('stock_items')
        .select('id, name, unit')
        .eq('store_id', storeId ?? '')
        .is('deleted_at', null)
        .order('created_at'),
      ctx.client
        .from('menu_categories')
        .select('id, name')
        .eq('store_id', storeId ?? '')
        .is('deleted_at', null)
        .order('sort'),
    ]);
    if (q.error) throw new Error('load');
    return {
      queue: parseOffMenuQueue(q.data),
      stock: (stock.data ?? []) as (Named & { unit: string })[],
      cats: (cats.data ?? []) as Named[],
    };
  }, `offmenu:${storeId}:${from}:${to}`);

  if (!canSee || !storeId)
    return (
      <div className="admin-page">
        <Notice kind="error">{errorText('err_forbidden', t)}</Notice>
      </div>
    );
  const q = data.data?.queue;
  const nameOf = (n: Named['name']) => (lang === 'en' && n.en ? n.en : (n.th ?? ''));

  const review = async (g: OffMenuGroup, body: Record<string, unknown>) => {
    const r = await ctx.client.rpc('review_offmenu', { p: { line_ids: g.open, ...body } });
    if (r.error) return fail(r.error.code);
    setError(null);
    setPanel(null);
    setNote(fmt(t.omvDone, { name: g.name }));
    data.reload();
  };
  const saveBps = async () => {
    const v = pctToBps(bpsText ?? '');
    if (v === null) return setError('err_invalid_input');
    const r = await ctx.client.rpc('set_offmenu_bps', { p: { store_id: storeId, bps: v } });
    if (r.error) return fail(r.error.code);
    setError(null);
    setBpsText(null);
    setNote(t.omvBpsSaved);
    data.reload();
  };

  return (
    <div className="admin-page">
      <h1>{t.omvTitle}</h1>
      <Notice kind="info">{t.omvIntro}</Notice>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {note ? <Notice kind="success">{note}</Notice> : null}
      <div className="form-grid">
        <div className="form-row">
          <label className="label" htmlFor="omv-from">
            {t.omvFrom}
          </label>
          <input
            id="omv-from"
            type="date"
            className="field"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="omv-to">
            {t.omvTo}
          </label>
          <input
            id="omv-to"
            type="date"
            className="field"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        {q ? (
          <div className="form-row">
            <label className="label" htmlFor="omv-bps">
              {t.omvBps}
            </label>
            <input
              id="omv-bps"
              className="field tabular"
              inputMode="decimal"
              disabled={!canEdit}
              value={bpsText ?? bpsToPct(q.bps)}
              onChange={(e) => setBpsText(e.target.value)}
            />
            {canEdit && bpsText !== null ? (
              <AsyncButton variant="secondary" onClick={saveBps}>
                {t.evSave}
              </AsyncButton>
            ) : null}
          </div>
        ) : null}
      </div>
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {q && q.groups.length === 0 ? <p className="muted">{t.omvNone}</p> : null}
      {q && q.groups.length > 0 ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t.omvName}</th>
                <th>{t.omvTimes}</th>
                <th>{t.omvSales}</th>
                <th>{t.omvCost}</th>
                <th>{t.omvState}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {q.groups.map((g) => (
                <GroupRows
                  key={g.key}
                  g={g}
                  money={money}
                  canEdit={canEdit}
                  canMenu={canMenu}
                  panel={panel?.key === g.key ? panel.mode : null}
                  onPanel={(mode) =>
                    setPanel(
                      mode && !(panel?.key === g.key && panel.mode === mode)
                        ? { key: g.key, mode }
                        : null,
                    )
                  }
                  stock={data.data?.stock ?? []}
                  cats={data.data?.cats ?? []}
                  nameOf={nameOf}
                  review={review}
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

function GroupRows({
  g,
  money,
  canEdit,
  canMenu,
  panel,
  onPanel,
  stock,
  cats,
  nameOf,
  review,
}: {
  g: OffMenuGroup;
  money: (n: number) => string;
  canEdit: boolean;
  canMenu: boolean;
  panel: 'costed' | 'menu' | null;
  onPanel: (mode: 'costed' | 'menu' | null) => void;
  stock: (Named & { unit: string })[];
  cats: Named[];
  nameOf: (n: Named['name']) => string;
  review: (g: OffMenuGroup, body: Record<string, unknown>) => Promise<void>;
}) {
  const { t } = useI18n();
  const [ings, setIngs] = useState<Ing[]>([{ itemId: '', qty: '' }]);
  const [cat, setCat] = useState('');
  const [th, setTh] = useState(g.name);
  const [en, setEn] = useState(g.nameEn ?? '');
  const [price, setPrice] = useState(priceInputValue(g.unitPrice));
  const [problem, setProblem] = useState<string | null>(null);
  const open = g.open.length > 0;
  const ingredients = () => {
    const rows = ings.filter((i) => i.itemId || i.qty.trim());
    if (rows.some((i) => !i.itemId || !/^\d{1,9}$/.test(i.qty.trim()) || Number(i.qty) < 1))
      return null;
    return rows.map((i) => ({ item_id: i.itemId, qty: Number(i.qty) }));
  };
  const submitCosted = async () => {
    const list = ingredients();
    if (!list || list.length === 0) return setProblem(t.omvNeedIngredients);
    setProblem(null);
    await review(g, { decision: 'costed', ingredients: list });
  };
  const submitMenu = async () => {
    const list = ingredients();
    const p = parsePriceInput(price);
    if (!cat || !th.trim() || p === null || list === null) return setProblem(t.err_invalid_input);
    setProblem(null);
    await review(g, {
      decision: 'menu',
      ingredients: list,
      menu: { category_id: cat, th: th.trim(), en: en.trim() || null, price: p },
    });
  };
  return (
    <>
      <tr className={panel ? 'stock-active' : undefined}>
        <td>
          {g.name}
          {suggestMenuItem(g) ? <span className="badge">{t.omvSuggestMenu}</span> : null}
        </td>
        <td className="tabular">{fmt(t.omvTimesN, { lines: g.lines, units: g.units })}</td>
        <td className="tabular">{money(g.sales)}</td>
        <td className="tabular">{money(g.cost)}</td>
        <td>
          {g.reviewedAll ? t.omvReviewed : fmt(t.omvOpenN, { n: g.open.length })}
          {g.based > 0 ? (
            <>
              <br />
              <span className="badge">{fmt(t.omvBasedN, { n: g.based })}</span>
            </>
          ) : null}
          {g.approved > 0 ? (
            <>
              <br />
              <span className="muted">{fmt(t.omvApprovedN, { n: g.approved })}</span>
            </>
          ) : null}
        </td>
        <td>
          {canEdit && open ? (
            <div className="actions">
              <AsyncButton variant="secondary" onClick={() => review(g, { decision: 'estimate' })}>
                {t.omvAccept}
              </AsyncButton>
              <button
                type="button"
                className="btn btn-secondary"
                aria-expanded={panel === 'costed'}
                onClick={() => onPanel('costed')}
              >
                {t.omvCostIt}
              </button>
              {canMenu ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  aria-expanded={panel === 'menu'}
                  onClick={() => onPanel('menu')}
                >
                  {t.omvMakeMenu}
                </button>
              ) : null}
            </div>
          ) : null}
        </td>
      </tr>
      {panel ? (
        <tr>
          <td colSpan={6}>
            <div className="stock-panel stack">
              <p className="muted">{panel === 'costed' ? t.omvCostHint : t.omvMenuHint}</p>
              {ings.map((i, n) => (
                <div key={n} className="form-grid">
                  <div className="form-row">
                    <label className="label" htmlFor={`omv-ing-${g.key}-${n}`}>
                      {t.omvIngredient}
                    </label>
                    <select
                      id={`omv-ing-${g.key}-${n}`}
                      className="field"
                      value={i.itemId}
                      onChange={(e) =>
                        setIngs(
                          ings.map((x, j) => (j === n ? { ...x, itemId: e.target.value } : x)),
                        )
                      }
                    >
                      <option value="">—</option>
                      {stock.map((s) => (
                        <option key={s.id} value={s.id}>
                          {nameOf(s.name)} ({s.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="form-row">
                    <label className="label" htmlFor={`omv-qty-${g.key}-${n}`}>
                      {t.omvQtyPerPlate}
                    </label>
                    <input
                      id={`omv-qty-${g.key}-${n}`}
                      className="field tabular"
                      inputMode="numeric"
                      value={i.qty}
                      onChange={(e) =>
                        setIngs(ings.map((x, j) => (j === n ? { ...x, qty: e.target.value } : x)))
                      }
                    />
                  </div>
                </div>
              ))}
              <button
                type="button"
                className="btn btn-secondary"
                disabled={ings.length >= 30}
                onClick={() => setIngs([...ings, { itemId: '', qty: '' }])}
              >
                {t.omvAddIngredient}
              </button>
              {panel === 'menu' ? (
                <div className="form-grid">
                  <div className="form-row">
                    <label className="label" htmlFor={`omv-cat-${g.key}`}>
                      {t.omvCategory}
                    </label>
                    <select
                      id={`omv-cat-${g.key}`}
                      className="field"
                      value={cat}
                      onChange={(e) => setCat(e.target.value)}
                    >
                      <option value="">—</option>
                      {cats.map((c) => (
                        <option key={c.id} value={c.id}>
                          {nameOf(c.name)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="form-row">
                    <label className="label" htmlFor={`omv-th-${g.key}`}>
                      {t.omvNameTh}
                    </label>
                    <input
                      id={`omv-th-${g.key}`}
                      className="field"
                      maxLength={80}
                      value={th}
                      onChange={(e) => setTh(e.target.value)}
                    />
                  </div>
                  <div className="form-row">
                    <label className="label" htmlFor={`omv-en-${g.key}`}>
                      {t.omvNameEn}
                    </label>
                    <input
                      id={`omv-en-${g.key}`}
                      className="field"
                      maxLength={80}
                      value={en}
                      onChange={(e) => setEn(e.target.value)}
                    />
                  </div>
                  <div className="form-row">
                    <label className="label" htmlFor={`omv-price-${g.key}`}>
                      {t.omvPrice}
                    </label>
                    <input
                      id={`omv-price-${g.key}`}
                      className="field tabular"
                      inputMode="decimal"
                      value={price}
                      onChange={(e) => setPrice(e.target.value)}
                    />
                  </div>
                </div>
              ) : null}
              {problem ? (
                <p className="alert alert-error" role="alert">
                  {problem}
                </p>
              ) : null}
              <div className="actions">
                <AsyncButton onClick={panel === 'costed' ? submitCosted : submitMenu}>
                  {panel === 'costed' ? t.omvSaveCost : t.omvSaveMenu}
                </AsyncButton>
                <button type="button" className="btn btn-secondary" onClick={() => onPanel(null)}>
                  {t.evClose}
                </button>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}
