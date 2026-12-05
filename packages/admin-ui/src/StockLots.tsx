import { useState } from 'react';
import {
  costedQty,
  formatPctX10,
  inputUnitsFor,
  localizedName,
  fifoOrder,
  lotRef,
  lotsOnHand,
  normalizeBarcode,
  packReceipt,
  parsePriceInput,
  parseQty,
  parseStockLots,
  splitQty,
  whereUsed,
  yieldFromTest,
} from '@bestie/core';
import type { InputUnit, PrepLine, RecipeLine, StockItem, StockLot, StockPack } from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import { AsyncButton, Spinner, ScanButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { bigUnit, fromCost1000, tx } from './stockInput';
import { LotLabelOptions, useLotLabels } from './LotLabels';
import type { LotLabel } from './LotLabels';
import { useRemote } from './useRemote';

type MenuRow = { id: string; name: { th: string; en?: string } };

/** "75" or "75.5" percent → basis points (7550), or null. */
export function pctToBps(text: string): number | null {
  const m = /^\s*(\d{1,3})(?:[.,](\d{1,2}))?\s*$/.exec(text);
  if (!m) return null;
  const v = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0);
  return v > 10_000 ? null : v;
}
export const bpsToPct = (bps: number): string => {
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  return frac ? `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}` : String(whole);
};
const qtyText = (t: Record<string, string>, q: number, unit: StockItem['unit']) => {
  const s = splitQty(q, unit);
  return `${s.value} ${t[`stockU_${s.unit}`] ?? s.unit}`;
};

/** Goods in by pack (or by base units) with what was paid: the database converts and makes a lot (restaurant plan round 1a). */
export function ReceiveForm({
  ctx,
  shop,
  onSaved,
  item,
  packs,
  initialPack,
  money,
  onClose,
  onDone,
  fail,
}: {
  ctx: PageContext;
  item: StockItem;
  packs: StockPack[];
  initialPack?: string;
  money: (n: number) => string;
  /** the shop's name, printed on the lot label */
  shop?: string;
  onClose: () => void;
  onDone: () => void;
  /** after a save the form stays open with the lot label to print; without it the form closes (onDone) */
  onSaved?: () => void;
  fail: (code?: string) => void;
}) {
  const { t, lang } = useI18n();
  const mine = packs.filter((p) => p.itemId === item.id && p.active);
  const [pack, setPack] = useState(initialPack ?? mine[0]?.id ?? '');
  const [count, setCount] = useState('1');
  const [qty, setQty] = useState('');
  const [unit, setUnit] = useState<InputUnit>(bigUnit(item.unit));
  const [paid, setPaid] = useState('');
  const [expires, setExpires] = useState('');
  const [lotCode, setLotCode] = useState('');
  const [bad, setBad] = useState(false);
  const [clientId] = useState(() => crypto.randomUUID());
  const [savedLot, setSavedLot] = useState<LotLabel | null>(null);
  const labels = useLotLabels(shop ?? '', 1);
  const picked = mine.find((p) => p.id === pack);
  const paidSatang = parsePriceInput(paid);
  const n = /^\d{1,6}$/.test(count.trim()) ? Number(count.trim()) : NaN;
  const base = picked ? picked.qty * n : parseQty(qty, unit);
  const preview =
    base !== null && Number.isFinite(base) && paidSatang !== null
      ? packReceipt(base, 1, paidSatang)
      : null;
  const perUnit = preview ? fromCost1000(preview.costPer1000, item.unit) : null;
  const latest = fromCost1000(item.costPer1000, item.unit);
  const change =
    preview && item.costPer1000 > 0
      ? Math.round(((preview.costPer1000 - item.costPer1000) * 1000) / item.costPer1000)
      : null;

  const save = async () => {
    setBad(false);
    if (!preview || paidSatang === null || (picked && !(n >= 1))) return setBad(true);
    const { data, error } = await ctx.client.rpc('receive_stock', {
      p: {
        item_id: item.id,
        ...(picked ? { pack_id: picked.id, packs: n } : { quantity: preview.quantity }),
        paid: paidSatang,
        ...(expires ? { expires_on: expires } : {}),
        ...(lotCode.trim() ? { lot_code: lotCode.trim() } : {}),
        client_id: clientId,
      },
    });
    if (error) return error.code === '22023' ? setBad(true) : fail(error.code);
    if (!onSaved) return onDone();
    // the lot this goods in made, for its label (the label still prints from the form's own values if the read fails)
    const moveId = (data as { move_id?: string } | null)?.move_id;
    const lot = moveId
      ? await ctx.client.from('stock_lots').select('*').eq('move_id', moveId).maybeSingle()
      : null;
    const row = lot?.data ? parseStockLots([lot.data])[0] : undefined;
    labels.setCopies(picked && n >= 1 ? n : 1);
    setSavedLot({
      id: row?.id ?? clientId,
      ref: row ? lotRef(row) : lotCode.trim() || lotRef({ id: clientId }),
      name: item.name,
      receivedAt: row?.receivedAt || new Date().toISOString(),
      expiresOn: row?.expiresOn ?? (expires || null),
      qtyIn: row?.qtyIn ?? preview.quantity,
      unit: item.unit,
    });
    onSaved();
  };

  if (savedLot)
    return (
      <section
        className="card admin-card"
        aria-label={fmt(t.slReceiveTitle, { name: localizedName(item.name, lang) })}
      >
        <h2>{fmt(t.slReceiveTitle, { name: localizedName(item.name, lang) })}</h2>
        <Notice kind="success">
          {fmt(t.lotReceivedSaved, {
            qty: qtyText(t, savedLot.qtyIn, item.unit),
            ref: savedLot.ref,
          })}
        </Notice>
        <p className="muted">{t.lotLabelHint}</p>
        <LotLabelOptions {...labels} />
        <div className="actions">
          <AsyncButton onClick={() => labels.print([savedLot])}>{t.lotLabelPrint}</AsyncButton>
          <button type="button" className="btn btn-secondary" onClick={onDone}>
            {t.slClose}
          </button>
        </div>
        {labels.portal}
      </section>
    );

  return (
    <form
      className="card admin-card auth-form"
      onSubmit={(e) => e.preventDefault()}
      aria-label={fmt(t.slReceiveTitle, { name: localizedName(item.name, lang) })}
    >
      <h2>{fmt(t.slReceiveTitle, { name: localizedName(item.name, lang) })}</h2>
      <p className="muted">{t.slReceiveNote}</p>
      <div className="form-row">
        <label className="label" htmlFor="rv-pack">
          {t.slPack}
        </label>
        <select
          id="rv-pack"
          className="field"
          value={pack}
          onChange={(e) => setPack(e.target.value)}
        >
          {mine.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({qtyText(t, p.qty, item.unit)})
            </option>
          ))}
          <option value="">{t.slLoose}</option>
        </select>
      </div>
      {picked ? (
        <div className="form-row">
          <label className="label" htmlFor="rv-count">
            {t.slPacks}
          </label>
          <input
            id="rv-count"
            className="field tabular"
            inputMode="numeric"
            value={count}
            onChange={(e) => setCount(e.target.value)}
          />
        </div>
      ) : (
        <div className="form-row">
          <label className="label" htmlFor="rv-qty">
            {t.stockQty}
          </label>
          <input
            id="rv-qty"
            className="field tabular"
            inputMode="decimal"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
          />
          {inputUnitsFor(item.unit).length > 1 ? (
            <select
              aria-label={t.stockUnit}
              className="field"
              value={unit}
              onChange={(e) => setUnit(e.target.value as InputUnit)}
            >
              {inputUnitsFor(item.unit).map((u) => (
                <option key={u} value={u}>
                  {tx(t, `stockU_${u}`)}
                </option>
              ))}
            </select>
          ) : (
            <span className="muted">{tx(t, `stockU_${item.unit}`)}</span>
          )}
        </div>
      )}
      <div className="form-row">
        <label className="label" htmlFor="rv-paid">
          {t.slPaid}
        </label>
        <input
          id="rv-paid"
          className="field tabular"
          inputMode="decimal"
          value={paid}
          onChange={(e) => setPaid(e.target.value)}
        />
      </div>
      {preview && perUnit !== null ? (
        <p className="tabular" role="status">
          {fmt(t.slUnitCost, {
            qty: qtyText(t, preview.quantity, item.unit),
            amount: money(perUnit),
            unit: tx(t, `stockPer_${item.unit}`),
          })}
          {change !== null && item.costPer1000 > 0 ? (
            <span className={change > 0 ? ' badge' : ' muted'}>
              {' '}
              {fmt(t.slVsLatest, {
                amount: money(latest),
                change: `${change > 0 ? '+' : ''}${formatPctX10(change)}%`,
              })}
            </span>
          ) : null}
        </p>
      ) : null}
      <div className="form-row">
        <label className="label" htmlFor="rv-exp">
          {t.slExpires}
        </label>
        <input
          id="rv-exp"
          type="date"
          className="field"
          value={expires}
          onChange={(e) => setExpires(e.target.value)}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor="rv-lot">
          {t.slLotCode}
        </label>
        <div className="scan-row">
          <input
            id="rv-lot"
            className="field"
            maxLength={40}
            value={lotCode}
            onChange={(e) => setLotCode(e.target.value)}
          />
          <ScanButton field={t.slLotCode} onCode={setLotCode} />
        </div>
      </div>
      {bad ? <Notice kind="error">{t.stockInvalid}</Notice> : null}
      <div className="actions">
        <AsyncButton type="submit" onClick={save}>
          {t.slReceiveSave}
        </AsyncButton>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          {t.slCancel}
        </button>
      </div>
    </form>
  );
}

type Detail = { lots: StockLot[]; prices: StockLot[] };

/** One ingredient in depth: packs, lots on hand, price history, yield and the dishes that use it. */
export function StockItemDetail({
  ctx,
  storeId,
  item,
  packs,
  recipes,
  menu,
  items,
  costed,
  prepLines,
  canEdit,
  money,
  shop,
  onClose,
  onDone,
  onOpenDish,
  fail,
}: {
  ctx: PageContext;
  storeId: string;
  /** the shop's name, printed on lot labels */
  shop?: string;
  item: StockItem;
  packs: StockPack[];
  recipes: RecipeLine[];
  menu: MenuRow[];
  items: StockItem[];
  costed: StockItem[];
  prepLines: PrepLine[];
  canEdit: boolean;
  money: (n: number) => string;
  onClose: () => void;
  onDone: () => void;
  onOpenDish: (menuItemId: string) => void;
  fail: (code?: string) => void;
}) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? 'th-TH' : 'en-GB';
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Bangkok', dateStyle: 'medium' }).format(
      new Date(iso),
    );
  const detail = useRemote<Detail>(async () => {
    const [open, prices] = await Promise.all([
      ctx.client
        .from('stock_lots')
        .select('*')
        .eq('item_id', item.id)
        .gt('qty_left', 0)
        .order('received_at'),
      ctx.client
        .from('stock_lots')
        .select('*')
        .eq('item_id', item.id)
        .in('source', ['receive', 'transfer_in'])
        .order('received_at', { ascending: false })
        .limit(12),
    ]);
    if (open.error || prices.error) throw new Error('load');
    return { lots: parseStockLots(open.data), prices: parseStockLots(prices.data) };
  }, `${item.id}:${item.quantity}:${item.costPer1000}`);
  const mine = packs.filter((p) => p.itemId === item.id);
  const used = whereUsed(item.id, recipes);
  const onHand = detail.data ? lotsOnHand(detail.data.lots) : null;
  const order = detail.data ? fifoOrder(detail.data.lots) : new Map<string, number>();
  const labels = useLotLabels(shop ?? '', 1);
  const labelOf = (l: StockLot): LotLabel => ({
    id: l.id,
    ref: lotRef(l),
    name: item.name,
    receivedAt: l.receivedAt,
    expiresOn: l.expiresOn,
    qtyIn: l.qtyIn,
    unit: item.unit,
  });
  const per = tx(t, `stockPer_${item.unit}`);
  const simple = item.kind === 'prep' && item.prepMode === 'simple';
  const recipeCost = costed.find((c) => c.id === item.id)?.costPer1000 ?? item.costPer1000;
  const unitCost = simple ? recipeCost : (onHand?.costPer1000 ?? item.costPer1000);

  // packs
  const [pName, setPName] = useState('');
  const [pQty, setPQty] = useState('');
  const [pUnit, setPUnit] = useState<InputUnit>(bigUnit(item.unit));
  const [pCode, setPCode] = useState('');
  const [pBad, setPBad] = useState<string | null>(null);
  const addPack = async () => {
    setPBad(null);
    const q = parseQty(pQty, pUnit);
    const code = pCode.trim() ? normalizeBarcode(pCode) : null;
    if (!pName.trim() || q === null || q < 1 || (pCode.trim() && !code))
      return setPBad(t.stockInvalid);
    const { error } = await ctx.client.from('stock_packs').insert({
      org_id: ctx.orgId,
      store_id: storeId,
      item_id: item.id,
      name: pName.trim(),
      qty: q,
      barcode: code,
    });
    if (error) return error.code === '23505' ? setPBad(t.slBarcodeTaken) : fail(error.code);
    setPName('');
    setPQty('');
    setPCode('');
    onDone();
  };
  const stopPack = async (id: string) => {
    const { error } = await ctx.client.from('stock_packs').update({ active: false }).eq('id', id);
    if (error) return fail(error.code);
    onDone();
  };

  // yield and price alert
  const [y, setY] = useState(bpsToPct(item.yieldBps));
  const [r, setR] = useState(bpsToPct(item.reuseBps));
  const [a, setA] = useState(bpsToPct(item.priceAlertBps));
  const [yBad, setYBad] = useState(false);
  const saveYield = async () => {
    setYBad(false);
    const yb = pctToBps(y);
    const rb = pctToBps(r || '0');
    const ab = pctToBps(a || '0');
    if (yb === null || rb === null || ab === null || yb < 100 || yb + rb > 10_000)
      return setYBad(true);
    const { error } = await ctx.client
      .from('stock_items')
      .update({ yield_bps: yb, reuse_bps: rb, price_alert_bps: ab })
      .eq('id', item.id)
      .select('id');
    if (error) return error.code === '23514' ? setYBad(true) : fail(error.code);
    onDone();
  };

  // yield test
  const [tb, setTb] = useState('');
  const [tu, setTu] = useState('');
  const [tr, setTr] = useState('');
  const [tUnit, setTUnit] = useState<InputUnit>(inputUnitsFor(item.unit)[0]!);
  const before = parseQty(tb, tUnit);
  const usable = parseQty(tu, tUnit);
  const reuse = tr.trim() ? parseQty(tr, tUnit) : 0;
  const test =
    before !== null && usable !== null && reuse !== null
      ? yieldFromTest(before, usable, reuse)
      : null;
  const saveTest = async () => {
    if (!test || before === null || usable === null) return;
    const { error } = await ctx.client.rpc('record_yield_test', {
      p: { item_id: item.id, before, usable, reuse: reuse ?? 0, apply: true },
    });
    if (error) return fail(error.code);
    setTb('');
    setTu('');
    setTr('');
    setY(bpsToPct(test.yieldBps));
    setR(bpsToPct(test.reuseBps));
    onDone();
  };

  return (
    <section
      className="card admin-card"
      aria-label={fmt(t.slDetailTitle, { name: localizedName(item.name, lang) })}
    >
      <div className="member-head">
        <h2>{fmt(t.slDetailTitle, { name: localizedName(item.name, lang) })}</h2>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          {t.slClose}
        </button>
      </div>
      {simple ? (
        <p className="tabular">
          {fmt(t.ppRecipeCost, { amount: money(fromCost1000(recipeCost, item.unit)), unit: per })}
        </p>
      ) : (
        <p className="tabular">
          {qtyText(t, item.quantity, item.unit)} ·{' '}
          {fmt(t.slLatestCost, {
            amount: money(fromCost1000(item.costPer1000, item.unit)),
            unit: per,
          })}
          {onHand?.costPer1000 != null
            ? ` · ${fmt(t.slLotCost, { amount: money(fromCost1000(onHand.costPer1000, item.unit)), unit: per })}`
            : ''}
        </p>
      )}

      {item.kind === 'prep' ? (
        <PrepSection
          ctx={ctx}
          storeId={storeId}
          item={item}
          items={items}
          costed={costed}
          prepLines={prepLines}
          canEdit={canEdit}
          money={money}
          onDone={onDone}
          fail={fail}
        />
      ) : null}
      {(() => {
        const inPreps = prepLines.filter((l) => l.itemId === item.id);
        return inPreps.length > 0 ? (
          <p className="muted">
            {fmt(t.ppUsedInPreps, {
              list: inPreps
                .map((l) => {
                  const pi = items.find((x) => x.id === l.prepItemId);
                  return pi ? localizedName(pi.name, lang) : '—';
                })
                .join(', '),
            })}
          </p>
        ) : null;
      })()}
      <h3>{fmt(t.slUsedIn, { n: String(used.dishes.length) })}</h3>
      {used.dishes.length === 0 ? <p className="muted">{t.slWhereNone}</p> : null}
      <ul className="member-list">
        {used.dishes.map((u) => {
          const dish = menu.find((m) => m.id === u.menuItemId);
          const line = recipes.find((x) => x.menuItemId === u.menuItemId && x.itemId === item.id);
          const cost = Math.round(
            (costedQty(u.quantity, line?.yieldBps ?? item.yieldBps, item.reuseBps) * unitCost) /
              1000,
          );
          return (
            <li key={u.menuItemId} className="member-row">
              <strong>{dish ? localizedName(dish.name, lang) : '—'}</strong>{' '}
              <span className="muted tabular">
                {fmt(t.slWhereRow, { qty: qtyText(t, u.quantity, item.unit), amount: money(cost) })}
              </span>
              <div className="actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => onOpenDish(u.menuItemId)}
                >
                  {t.slOpenRecipe}
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {item.kind !== 'prep' ? (
        <>
          <h3>{t.slPacksTitle}</h3>
          {mine.filter((p) => p.active).length === 0 ? (
            <p className="muted">{t.slPacksNone}</p>
          ) : null}
          <ul className="member-list">
            {mine
              .filter((p) => p.active)
              .map((p) => (
                <li key={p.id} className="member-row">
                  <strong>{p.name}</strong>{' '}
                  <span className="tabular">{qtyText(t, p.qty, item.unit)}</span>
                  {p.barcode ? <span className="muted tabular">{p.barcode}</span> : null}
                  {canEdit ? (
                    <div className="actions">
                      <AsyncButton variant="secondary" onClick={() => stopPack(p.id)}>
                        {t.slPackOff}
                      </AsyncButton>
                    </div>
                  ) : null}
                </li>
              ))}
          </ul>
          {canEdit ? (
            <form
              className="auth-form"
              onSubmit={(e) => e.preventDefault()}
              aria-label={t.slPackAdd}
            >
              <div className="form-row">
                <label className="label" htmlFor="pk-name">
                  {t.slPackName}
                </label>
                <input
                  id="pk-name"
                  className="field"
                  maxLength={40}
                  value={pName}
                  placeholder={t.slPackNameHint}
                  onChange={(e) => setPName(e.target.value)}
                />
              </div>
              <div className="form-row">
                <label className="label" htmlFor="pk-qty">
                  {t.slPackQty}
                </label>
                <input
                  id="pk-qty"
                  className="field tabular"
                  inputMode="decimal"
                  value={pQty}
                  onChange={(e) => setPQty(e.target.value)}
                />
                {inputUnitsFor(item.unit).length > 1 ? (
                  <select
                    aria-label={t.stockUnit}
                    className="field"
                    value={pUnit}
                    onChange={(e) => setPUnit(e.target.value as InputUnit)}
                  >
                    {inputUnitsFor(item.unit).map((u) => (
                      <option key={u} value={u}>
                        {tx(t, `stockU_${u}`)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="muted">{tx(t, `stockU_${item.unit}`)}</span>
                )}
              </div>
              <div className="form-row">
                <label className="label" htmlFor="pk-code">
                  {t.slPackBarcode}
                </label>
                <div className="scan-row">
                  <input
                    id="pk-code"
                    className="field tabular"
                    value={pCode}
                    onChange={(e) => setPCode(e.target.value)}
                  />
                  <ScanButton field={t.slPackBarcode} onCode={setPCode} />
                </div>
              </div>
              {pBad ? <Notice kind="error">{pBad}</Notice> : null}
              <div className="actions">
                <AsyncButton type="submit" variant="secondary" onClick={addPack}>
                  {t.slPackAdd}
                </AsyncButton>
              </div>
            </form>
          ) : null}
        </>
      ) : null}
      {!simple ? (
        <>
          <h3>{t.slLotsTitle}</h3>
          {detail.status === 'loading' ? (
            <p className="sso-working" role="status">
              <Spinner /> {t.loading}
            </p>
          ) : null}
          {detail.status === 'error' ? (
            <Notice kind="error">{errorText('err_load_failed', t)}</Notice>
          ) : null}
          {detail.data && detail.data.lots.length === 0 ? (
            <p className="muted">{t.slLotsNone}</p>
          ) : null}
          {detail.data && detail.data.lots.length > 0 ? (
            <div className="table-wrap">
              <table className="table tabular">
                <thead>
                  <tr>
                    <th>{t.lotColOrder}</th>
                    <th>{t.lotColRef}</th>
                    <th>{t.slColReceived}</th>
                    <th>{t.slColLeft}</th>
                    <th>{fmt(t.slColCost, { unit: per })}</th>
                    <th>{t.slColExpires}</th>
                    <th>{t.slColSource}</th>
                    <th>{t.lotColLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.data.lots.map((l) => (
                    <tr key={l.id} className={order.get(l.id) === 1 ? 'lot-first' : undefined}>
                      <td className="lot-ref">
                        {order.get(l.id) === 1 ? (
                          <span className="badge">{t.lotUseFirst}</span>
                        ) : (
                          (order.get(l.id) ?? '—')
                        )}
                      </td>
                      <td className="lot-ref">{lotRef(l)}</td>
                      <td>{l.receivedAt ? day(l.receivedAt) : '—'}</td>
                      <td>
                        {qtyText(t, l.qtyLeft, item.unit)} / {qtyText(t, l.qtyIn, item.unit)}
                      </td>
                      <td>{money(fromCost1000(l.costPer1000, item.unit))}</td>
                      <td>{l.expiresOn ? day(`${l.expiresOn}T00:00:00+07:00`) : '—'}</td>
                      <td>{tx(t, `slSource_${l.source}`)}</td>
                      <td>
                        <AsyncButton
                          variant="secondary"
                          aria-label={fmt(t.lotLabelPrintOf, { ref: lotRef(l) })}
                          onClick={() => labels.print([labelOf(l)])}
                        >
                          {t.lotLabelShort}
                        </AsyncButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {detail.data && detail.data.lots.length > 0 ? (
            <details className="lot-label-box">
              <summary>{t.lotLabelSettings}</summary>
              <LotLabelOptions {...labels} />
              <div className="actions">
                <AsyncButton
                  variant="secondary"
                  onClick={() => labels.print(detail.data!.lots.map(labelOf))}
                >
                  {fmt(t.lotLabelPrintAll, { n: detail.data.lots.length })}
                </AsyncButton>
              </div>
            </details>
          ) : null}
          {labels.portal}
          {onHand && onHand.qty > 0 ? (
            <p className="muted tabular">{fmt(t.slLotsValue, { amount: money(onHand.value) })}</p>
          ) : null}

          <h3>{t.slPriceTitle}</h3>
          {detail.data && detail.data.prices.length === 0 ? (
            <p className="muted">{t.slPriceNone}</p>
          ) : null}
          {detail.data && detail.data.prices.length > 0 ? (
            <div className="table-wrap">
              <table className="table tabular">
                <thead>
                  <tr>
                    <th>{t.slColReceived}</th>
                    <th>{fmt(t.slColCost, { unit: per })}</th>
                    <th>{t.slColChange}</th>
                    <th>{t.stockQty}</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.data.prices.map((l, i, all) => {
                    const prev = all[i + 1];
                    const ch =
                      prev && prev.costPer1000 > 0
                        ? Math.round(((l.costPer1000 - prev.costPer1000) * 1000) / prev.costPer1000)
                        : null;
                    return (
                      <tr key={l.id}>
                        <td>{day(l.receivedAt)}</td>
                        <td>{money(fromCost1000(l.costPer1000, item.unit))}</td>
                        <td>{ch === null ? '—' : `${ch > 0 ? '+' : ''}${formatPctX10(ch)}%`}</td>
                        <td>{qtyText(t, l.qtyIn, item.unit)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}

          <h3>{t.slYieldTitle}</h3>
          <p className="muted">{t.slYieldHint}</p>
          {canEdit ? (
            <>
              <form
                className="auth-form"
                onSubmit={(e) => e.preventDefault()}
                aria-label={t.slYieldTitle}
              >
                <div className="form-row">
                  <label className="label" htmlFor="yl-y">
                    {t.slYield}
                  </label>
                  <input
                    id="yl-y"
                    className="field tabular"
                    inputMode="decimal"
                    value={y}
                    onChange={(e) => setY(e.target.value)}
                  />
                </div>
                <div className="form-row">
                  <label className="label" htmlFor="yl-r">
                    {t.slReuse}
                  </label>
                  <input
                    id="yl-r"
                    className="field tabular"
                    inputMode="decimal"
                    value={r}
                    onChange={(e) => setR(e.target.value)}
                  />
                </div>
                <div className="form-row">
                  <label className="label" htmlFor="yl-a">
                    {t.slAlert}
                  </label>
                  <input
                    id="yl-a"
                    className="field tabular"
                    inputMode="decimal"
                    value={a}
                    onChange={(e) => setA(e.target.value)}
                  />
                  <span className="muted">{t.slAlertOff}</span>
                </div>
                {yBad ? <Notice kind="error">{t.slYieldBad}</Notice> : null}
                <div className="actions">
                  <AsyncButton type="submit" variant="secondary" onClick={saveYield}>
                    {t.stockSaveMove}
                  </AsyncButton>
                </div>
              </form>
              <form
                className="auth-form"
                onSubmit={(e) => e.preventDefault()}
                aria-label={t.slTestTitle}
              >
                <h4>{t.slTestTitle}</h4>
                {(
                  [
                    ['yt-b', t.slTestBefore, tb, setTb],
                    ['yt-u', t.slTestUsable, tu, setTu],
                    ['yt-r', t.slTestReuse, tr, setTr],
                  ] as const
                ).map(([id, label, value, set]) => (
                  <div className="form-row" key={id}>
                    <label className="label" htmlFor={id}>
                      {label}
                    </label>
                    <input
                      id={id}
                      className="field tabular"
                      inputMode="decimal"
                      value={value}
                      onChange={(e) => set(e.target.value)}
                    />
                    <span className="muted">{tx(t, `stockU_${tUnit}`)}</span>
                  </div>
                ))}
                {inputUnitsFor(item.unit).length > 1 ? (
                  <div className="form-row">
                    <label className="label" htmlFor="yt-unit">
                      {t.stockUnit}
                    </label>
                    <select
                      id="yt-unit"
                      className="field"
                      value={tUnit}
                      onChange={(e) => setTUnit(e.target.value as InputUnit)}
                    >
                      {inputUnitsFor(item.unit).map((u) => (
                        <option key={u} value={u}>
                          {tx(t, `stockU_${u}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                {test ? (
                  <p className="tabular" role="status">
                    {fmt(t.slTestResult, {
                      y: bpsToPct(test.yieldBps),
                      r: bpsToPct(test.reuseBps),
                    })}
                  </p>
                ) : null}
                <div className="actions">
                  <AsyncButton
                    type="submit"
                    variant="secondary"
                    disabled={!test}
                    onClick={saveTest}
                  >
                    {t.slTestSave}
                  </AsyncButton>
                </div>
              </form>
            </>
          ) : (
            <p className="tabular">
              {fmt(t.slTestResult, { y: bpsToPct(item.yieldBps), r: bpsToPct(item.reuseBps) })}
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}

type Run = {
  id: string;
  batches: number;
  made_qty: number;
  cost_total: number;
  created_at: string;
};

/** A prep item's own recipe (what one batch uses) and, for batches kept in stock, "make a batch" (round 1b, items 4 and 5). */
function PrepSection({
  ctx,
  storeId,
  item,
  items,
  costed,
  prepLines,
  canEdit,
  money,
  onDone,
  fail,
}: {
  ctx: PageContext;
  storeId: string;
  item: StockItem;
  items: StockItem[];
  costed: StockItem[];
  prepLines: PrepLine[];
  canEdit: boolean;
  money: (n: number) => string;
  onDone: () => void;
  fail: (code?: string) => void;
}) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? 'th-TH' : 'en-GB';
  const lines = prepLines.filter((l) => l.prepItemId === item.id);
  const batch = item.batchQty ?? 1;
  const costOf = (l: PrepLine) => {
    const c = costed.find((x) => x.id === l.itemId);
    return c
      ? Math.round(
          (costedQty(l.quantity, l.yieldBps ?? c.yieldBps, c.reuseBps) * c.costPer1000) / 1000,
        )
      : 0;
  };
  const batchCost = lines.reduce((a, l) => a + costOf(l), 0);
  const [ing, setIng] = useState('');
  const [qty, setQty] = useState('');
  const picked = items.find((x) => x.id === ing);
  const [unit, setUnit] = useState<InputUnit>('g');
  const [bad, setBad] = useState(false);
  const add = async () => {
    setBad(false);
    const q = parseQty(qty, unit);
    if (!picked || q === null || q < 1) return setBad(true);
    const { error } = await ctx.client.from('prep_lines').insert({
      org_id: ctx.orgId,
      store_id: storeId,
      prep_item_id: item.id,
      item_id: picked.id,
      quantity: q,
    });
    if (error)
      return error.code === '23514' || error.code === '23505' ? setBad(true) : fail(error.code);
    setQty('');
    onDone();
  };
  const remove = async (itemId: string) => {
    const { error } = await ctx.client
      .from('prep_lines')
      .delete()
      .eq('prep_item_id', item.id)
      .eq('item_id', itemId);
    if (error) return fail(error.code);
    onDone();
  };

  // make a batch
  const [batches, setBatches] = useState('1');
  const [made, setMade] = useState('');
  const [madeUnit, setMadeUnit] = useState<InputUnit>(bigUnit(item.unit));
  const [exp, setExp] = useState('');
  const [mBad, setMBad] = useState(false);
  const [clientId, setClientId] = useState(() => crypto.randomUUID());
  const runs = useRemote<Run[]>(async () => {
    if (item.prepMode !== 'batch') return [];
    const r = await ctx.client
      .from('production_runs')
      .select('id, batches, made_qty, cost_total, created_at')
      .eq('item_id', item.id)
      .order('created_at', { ascending: false })
      .limit(5);
    return r.error ? [] : ((r.data ?? []) as Run[]);
  }, `${item.id}:${item.quantity}`);
  const make = async () => {
    setMBad(false);
    const n = /^\d{1,4}$/.test(batches.trim()) ? Number(batches.trim()) : 0;
    const m = made.trim() ? parseQty(made, madeUnit) : null;
    if (n < 1 || (made.trim() && (m === null || m < 1))) return setMBad(true);
    const { error } = await ctx.client.rpc('produce_prep', {
      p: {
        item_id: item.id,
        batches: n,
        ...(m !== null ? { made: m } : {}),
        ...(exp ? { expires_on: exp } : {}),
        client_id: clientId,
      },
    });
    if (error) return error.code === '22023' ? setMBad(true) : fail(error.code);
    setClientId(crypto.randomUUID());
    setMade('');
    onDone();
  };
  const name = (id: string) => {
    const x = items.find((i) => i.id === id);
    return x ? localizedName(x.name, lang) : '—';
  };

  return (
    <section aria-label={t.ppRecipeTitleShort}>
      <h3>{fmt(t.ppRecipeTitle, { qty: qtyText(t, batch, item.unit) })}</h3>
      <p className="muted">{item.prepMode === 'batch' ? t.ppMakeHint : t.ppSimpleHint}</p>
      {lines.length === 0 ? <p className="muted">{t.ppRecipeNone}</p> : null}
      <ul className="member-list">
        {lines.map((l) => {
          const c = items.find((x) => x.id === l.itemId);
          return (
            <li key={l.itemId} className="member-row">
              <strong>{name(l.itemId)}</strong>{' '}
              <span className="tabular">{c ? qtyText(t, l.quantity, c.unit) : l.quantity}</span>{' '}
              <span className="muted tabular">{money(costOf(l))}</span>
              {canEdit ? (
                <div className="actions">
                  <AsyncButton variant="secondary" onClick={() => remove(l.itemId)}>
                    {t.stockRemoveLine}
                  </AsyncButton>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {lines.length > 0 ? (
        <p className="tabular">
          {fmt(t.ppBatchCost, {
            amount: money(batchCost),
            unit: tx(t, `stockPer_${item.unit}`),
            per: money(fromCost1000(Math.round((batchCost * 1000) / batch), item.unit)),
          })}
        </p>
      ) : null}
      {canEdit ? (
        <form className="auth-form" onSubmit={(e) => e.preventDefault()} aria-label={t.ppAddLine}>
          <div className="form-row">
            <label className="label" htmlFor="pp-ing">
              {t.stockIngredient}
            </label>
            <select
              id="pp-ing"
              className="field"
              value={ing}
              onChange={(e) => {
                setIng(e.target.value);
                const it = items.find((x) => x.id === e.target.value);
                if (it) setUnit(inputUnitsFor(it.unit)[0]!);
              }}
            >
              <option value="">—</option>
              {items
                .filter((x) => x.id !== item.id)
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {localizedName(x.name, lang)}
                  </option>
                ))}
            </select>
          </div>
          <div className="form-row">
            <label className="label" htmlFor="pp-qty">
              {t.ppPerBatch}
            </label>
            <input
              id="pp-qty"
              className="field tabular"
              inputMode="decimal"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
            {picked && inputUnitsFor(picked.unit).length > 1 ? (
              <select
                aria-label={t.stockUnit}
                className="field"
                value={unit}
                onChange={(e) => setUnit(e.target.value as InputUnit)}
              >
                {inputUnitsFor(picked.unit).map((u) => (
                  <option key={u} value={u}>
                    {tx(t, `stockU_${u}`)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="muted">{picked ? tx(t, `stockU_${picked.unit}`) : ''}</span>
            )}
          </div>
          {bad ? <Notice kind="error">{t.stockInvalid}</Notice> : null}
          <div className="actions">
            <AsyncButton type="submit" variant="secondary" onClick={add}>
              {t.ppAddLine}
            </AsyncButton>
          </div>
        </form>
      ) : null}
      {item.prepMode === 'batch' && canEdit && lines.length > 0 ? (
        <form className="auth-form" onSubmit={(e) => e.preventDefault()} aria-label={t.ppMakeTitle}>
          <h4>{t.ppMakeTitle}</h4>
          <div className="form-row">
            <label className="label" htmlFor="pp-batches">
              {t.ppBatches}
            </label>
            <input
              id="pp-batches"
              className="field tabular"
              inputMode="numeric"
              value={batches}
              onChange={(e) => setBatches(e.target.value)}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="pp-made">
              {t.ppMade}
            </label>
            <input
              id="pp-made"
              className="field tabular"
              inputMode="decimal"
              value={made}
              onChange={(e) => setMade(e.target.value)}
            />
            {inputUnitsFor(item.unit).length > 1 ? (
              <select
                aria-label={t.stockUnit}
                className="field"
                value={madeUnit}
                onChange={(e) => setMadeUnit(e.target.value as InputUnit)}
              >
                {inputUnitsFor(item.unit).map((u) => (
                  <option key={u} value={u}>
                    {tx(t, `stockU_${u}`)}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <div className="form-row">
            <label className="label" htmlFor="pp-exp">
              {t.slExpires}
            </label>
            <input
              id="pp-exp"
              type="date"
              className="field"
              value={exp}
              onChange={(e) => setExp(e.target.value)}
            />
          </div>
          {mBad ? <Notice kind="error">{t.stockInvalid}</Notice> : null}
          <div className="actions">
            <AsyncButton type="submit" onClick={make}>
              {t.ppMakeSave}
            </AsyncButton>
          </div>
        </form>
      ) : null}
      {runs.data && runs.data.length > 0 ? (
        <>
          <h4>{t.ppRunsTitle}</h4>
          <ul className="member-list">
            {runs.data.map((r) => (
              <li key={r.id} className="member-row tabular">
                {fmt(t.ppRunRow, {
                  date: new Intl.DateTimeFormat(locale, {
                    timeZone: 'Asia/Bangkok',
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }).format(new Date(r.created_at)),
                  batches: String(r.batches),
                  qty: qtyText(t, r.made_qty, item.unit),
                  amount: money(r.cost_total),
                })}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
