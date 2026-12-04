import { useState } from 'react';
import {
  formatTHB,
  localizedName,
  parsePriceInput,
  parseQty,
  parseVendorCompare,
  pricePerBigUnit,
  quoteCost1000,
  splitQty,
  trendOf,
  vendorCsv,
} from '@bestie/core';
import type { StockUnit, VendorCompare, VendorItem, VendorSupplierRow } from '@bestie/core';
import { errorText, fmt, formatDateTime, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { bpsToPct, pctToBps } from './StockLots';
import { bigUnit, tx } from './stockInput';
import { useRemote } from './useRemote';

type ItemRow = { id: string; name: { th: string; en?: string }; unit: StockUnit };
type SupplierRow = { id: string; name: string };
type PackRow = { id: string; item_id: string; name: string; qty: number };
type QuoteRow = {
  id: string;
  supplier_id: string;
  item_id: string;
  pack_id: string | null;
  price: number;
  per_qty: number;
  cost_per_1000: number;
  valid_from: string;
  valid_to: string | null;
};
type Loaded = {
  cmp: VendorCompare;
  items: ItemRow[];
  suppliers: SupplierRow[];
  packs: PackRow[];
  quotes: QuoteRow[];
};
const PERIODS = [30, 90, 180, 365] as const;
const CSV_HEADER = [
  'item',
  'unit',
  'supplier',
  'deliveries',
  'last_price',
  'last_date',
  'average',
  'lowest',
  'trend_pct',
  'quote',
  'flags',
  'cheapest',
  'saving_estimate',
] as const;

/** Compare supplier prices (restaurant ops, migration 111): every delivery normalised per kg / litre / piece, quotes, flags, CSV. */
export function VendorPricesPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(Math.round(n), locale);
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const canSee =
    ctx.isOwner ||
    ctx.permissions.includes('stock.view') ||
    ctx.permissions.includes('stock.manage');
  const canEdit = ctx.isOwner || ctx.permissions.includes('stock.manage');
  const [days, setDays] = useState<number>(90);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const data = useRemote<Loaded>(async () => {
    if (!storeId) throw new Error('no store');
    const [cmp, items, sup, packs, quotes] = await Promise.all([
      ctx.client.rpc('vendor_price_compare', { p: { store_id: storeId, days } }),
      ctx.client
        .from('stock_items')
        .select('id, name, unit')
        .eq('store_id', storeId)
        .is('deleted_at', null)
        .order('name'),
      ctx.client
        .from('suppliers')
        .select('id, name')
        .eq('store_id', storeId)
        .is('deleted_at', null)
        .order('name'),
      ctx.client
        .from('stock_packs')
        .select('id, item_id, name, qty')
        .eq('store_id', storeId)
        .eq('active', true),
      ctx.client
        .from('supplier_quotes')
        .select(
          'id, supplier_id, item_id, pack_id, price, per_qty, cost_per_1000, valid_from, valid_to',
        )
        .eq('store_id', storeId)
        .order('valid_from', { ascending: false }),
    ]);
    if (cmp.error) throw new Error(cmp.error.code ?? 'load');
    return {
      cmp: parseVendorCompare(cmp.data),
      items: (items.data ?? []) as ItemRow[],
      suppliers: (sup.data ?? []) as SupplierRow[],
      packs: (packs.data ?? []) as PackRow[],
      quotes: (quotes.data ?? []) as QuoteRow[],
    };
  }, `${storeId}:${days}`);
  const d = data.data;
  const fail = (code?: string) => setError(code === '42501' ? 'err_forbidden' : 'err_save_failed');
  const done = () => {
    setError(null);
    setNote(t.vpSaved);
    data.reload();
  };
  if (!canSee || !storeId)
    return (
      <div className="admin-page">
        <Notice kind="error">{errorText('err_forbidden', t)}</Notice>
      </div>
    );

  const perUnit = (c: number | null, unit: StockUnit) =>
    c === null
      ? '—'
      : `${money(pricePerBigUnit(c, unit))}${fmt(t.vpPer, { unit: tx(t, `stockPer_${unit}`) })}`;
  const qtyText = (q: number, unit: StockUnit) => {
    const s = splitQty(q, unit);
    return `${s.value} ${tx(t, `stockU_${s.unit}`)}`;
  };
  const download = async () => {
    if (!d) return;
    const csv = vendorCsv(d.cmp, (i) => localizedName(i.name, lang), CSV_HEADER);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `supplier-prices-${days}d.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="admin-page">
      <h1>{t.vpTitle}</h1>
      <Notice kind="info">{t.vpIntro}</Notice>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {note ? <Notice kind="success">{note}</Notice> : null}
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="vp-days">
            {t.vpPeriod}
          </label>
          <select
            id="vp-days"
            className="field"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {PERIODS.map((n) => (
              <option key={n} value={n}>
                {fmt(t.vpDays, { n })}
              </option>
            ))}
          </select>
        </div>
        <div className="actions">
          <AsyncButton variant="secondary" onClick={download} disabled={!d}>
            {t.vpCsv}
          </AsyncButton>
        </div>
      </div>
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {d && d.cmp.items.length === 0 ? <p className="muted">{t.vpNone}</p> : null}
      {d?.cmp.items.map((i) => (
        <ItemCard key={i.itemId} i={i} money={money} perUnit={perUnit} qtyText={qtyText} />
      ))}
      {d && canEdit ? (
        <ToleranceCard
          ctx={ctx}
          storeId={storeId}
          bps={d.cmp.toleranceBps}
          done={done}
          fail={fail}
        />
      ) : null}
      {d ? (
        <QuotesCard ctx={ctx} d={d} canEdit={canEdit} money={money} done={done} fail={fail} />
      ) : null}
    </div>
  );
}

function ItemCard({
  i,
  money,
  perUnit,
  qtyText,
}: {
  i: VendorItem;
  money: (n: number) => string;
  perUnit: (c: number | null, u: StockUnit) => string;
  qtyText: (q: number, u: StockUnit) => string;
}) {
  const { t, lang } = useI18n();
  const name = localizedName(i.name, lang);
  const cheapest = i.suppliers.find((s) => s.supplierId === i.cheapestSupplierId);
  const trend = (s: VendorSupplierRow) => {
    const k = trendOf(s.trendBps);
    if (k === null || s.trendBps === null) return '—';
    const p = `${bpsToPct(Math.abs(s.trendBps))} %`;
    return k === 'up'
      ? fmt(t.vpTrendUp, { pct: p })
      : k === 'down'
        ? fmt(t.vpTrendDown, { pct: p })
        : t.vpTrendFlat;
  };
  const flags = (s: VendorSupplierRow) => {
    const out: string[] = [];
    if (s.aboveQuoteBps !== null)
      out.push(fmt(t.vpFlagAbove, { pct: `${bpsToPct(s.aboveQuoteBps)} %` }));
    if (s.quoteBeatenBy !== null)
      out.push(fmt(t.vpFlagBeaten, { price: perUnit(s.quoteBeatenBy, i.unit) }));
    return out;
  };
  return (
    <section className="card admin-card" aria-label={name}>
      <h2>{name}</h2>
      {i.boughtQty > 0 ? (
        <p className="muted">
          {fmt(t.vpBought, { qty: qtyText(i.boughtQty, i.unit), amount: money(i.spent) })}
        </p>
      ) : null}
      {cheapest ? (
        <p>{fmt(t.vpCheapest, { name: cheapest.name, price: perUnit(i.cheapestCost, i.unit) })}</p>
      ) : null}
      {i.saving > 0 ? (
        <Notice kind="info">{fmt(t.vpSaving, { amount: money(i.saving) })}</Notice>
      ) : null}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t.vpColSupplier}</th>
              <th>{t.vpColLast}</th>
              <th>{t.vpColLastDate}</th>
              <th>{t.vpColAvg}</th>
              <th>{t.vpColMin}</th>
              <th>{t.vpColDeliveries}</th>
              <th>{t.vpColTrend}</th>
              <th>{t.vpColQuote}</th>
              <th>{t.vpColFlag}</th>
            </tr>
          </thead>
          <tbody>
            {i.suppliers.map((s) => (
              <tr key={s.supplierId}>
                <td>
                  {s.name}
                  {s.supplierId === i.cheapestSupplierId ? (
                    <span className="badge"> {t.vpCheapestBadge}</span>
                  ) : null}
                </td>
                <td className="tabular">{perUnit(s.lastCost, i.unit)}</td>
                <td className="tabular">{s.lastAt ? formatDateTime(lang, s.lastAt) : '—'}</td>
                <td className="tabular">{perUnit(s.avgCost, i.unit)}</td>
                <td className="tabular">{perUnit(s.minCost, i.unit)}</td>
                <td className="tabular">{s.deliveries}</td>
                <td className="tabular">{trend(s)}</td>
                <td className="tabular">{s.quote ? perUnit(s.quote.cost1000, i.unit) : '—'}</td>
                <td>
                  {flags(s).map((f) => (
                    <span key={f} className="badge">
                      {f}
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ToleranceCard({
  ctx,
  storeId,
  bps,
  done,
  fail,
}: {
  ctx: PageContext;
  storeId: string;
  bps: number;
  done: () => void;
  fail: (code?: string) => void;
}) {
  const { t } = useI18n();
  const [v, setV] = useState(bpsToPct(bps));
  const save = async () => {
    const b = pctToBps(v);
    if (b === null || b > 5000) return fail();
    const r = await ctx.client.rpc('save_vendor_settings', {
      p: { store_id: storeId, quote_tolerance_bps: b },
    });
    if (r.error) return fail(r.error.code);
    done();
  };
  return (
    <section className="card admin-card" aria-label={t.vpTolerance}>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="vp-tol">
            {t.vpTolerance}
          </label>
          <input
            id="vp-tol"
            className="field tabular"
            inputMode="decimal"
            value={v}
            onChange={(e) => setV(e.target.value)}
          />
        </div>
        <AsyncButton onClick={save}>{t.vpSaveTolerance}</AsyncButton>
      </div>
    </section>
  );
}

function QuotesCard({
  ctx,
  d,
  canEdit,
  money,
  done,
  fail,
}: {
  ctx: PageContext;
  d: Loaded;
  canEdit: boolean;
  money: (n: number) => string;
  done: () => void;
  fail: (code?: string) => void;
}) {
  const { t, lang } = useI18n();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
  const [f, setF] = useState({
    itemId: d.items[0]?.id ?? '',
    supplierId: d.suppliers[0]?.id ?? '',
    packId: '',
    qty: '1',
    price: '',
    from: today,
    to: '',
  });
  const [bad, setBad] = useState(false);
  const item = d.items.find((x) => x.id === f.itemId);
  const packs = d.packs.filter((p) => p.item_id === f.itemId);
  const unit = item?.unit ?? 'pcs';
  const perQty = f.packId
    ? (packs.find((p) => p.id === f.packId)?.qty ?? null)
    : parseQty(f.qty, bigUnit(unit));
  const price = parsePriceInput(f.price);
  const preview = perQty !== null && price !== null ? quoteCost1000(price, perQty) : null;
  const itemName = (id: string) => {
    const it = d.items.find((x) => x.id === id);
    return it ? localizedName(it.name, lang) : '—';
  };
  const save = async () => {
    setBad(false);
    if (!item || !f.supplierId || perQty === null || perQty < 1 || price === null || price < 1)
      return setBad(true);
    const r = await ctx.client.rpc('save_supplier_quote', {
      p: {
        item_id: item.id,
        supplier_id: f.supplierId,
        ...(f.packId ? { pack_id: f.packId } : { quantity: perQty }),
        price,
        valid_from: f.from || today,
        valid_to: f.to || null,
      },
    });
    if (r.error) return r.error.code === '22023' ? setBad(true) : fail(r.error.code);
    setF({ ...f, price: '' });
    done();
  };
  const remove = async (id: string) => {
    const r = await ctx.client.rpc('delete_supplier_quote', { p_id: id });
    if (r.error) return fail(r.error.code);
    done();
  };
  return (
    <section className="card admin-card" aria-label={t.vpQuotes}>
      <h2>{t.vpQuotes}</h2>
      <p className="muted">{t.vpQuotesIntro}</p>
      {d.quotes.length === 0 ? <p className="muted">{t.vpQuoteNone}</p> : null}
      <ul className="member-list">
        {d.quotes.map((q) => {
          const it = d.items.find((x) => x.id === q.item_id);
          return (
            <li key={q.id}>
              <strong>{itemName(q.item_id)}</strong> ·{' '}
              {d.suppliers.find((s) => s.id === q.supplier_id)?.name ?? '—'} · {money(q.price)}{' '}
              <span className="muted">
                {fmt(t.vpQuoteNormalised, {
                  price: money(pricePerBigUnit(q.cost_per_1000, it?.unit ?? 'pcs')),
                  unit: tx(t, `stockPer_${it?.unit ?? 'pcs'}`),
                })}{' '}
                {fmt(t.vpQuoteValid, { from: q.valid_from, to: q.valid_to ?? t.vpQuoteOpenEnd })}
              </span>
              {canEdit ? (
                <AsyncButton variant="secondary" onClick={() => remove(q.id)}>
                  {t.vpQuoteDelete}
                </AsyncButton>
              ) : null}
            </li>
          );
        })}
      </ul>
      {canEdit ? (
        d.suppliers.length === 0 ? (
          <Notice kind="info">{t.vpNeedSupplier}</Notice>
        ) : (
          <>
            <div className="filters">
              <div className="form-row">
                <label className="label" htmlFor="vq-item">
                  {t.vpQuoteItem}
                </label>
                <select
                  id="vq-item"
                  className="field"
                  value={f.itemId}
                  onChange={(e) => setF({ ...f, itemId: e.target.value, packId: '' })}
                >
                  {d.items.map((x) => (
                    <option key={x.id} value={x.id}>
                      {localizedName(x.name, lang)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label className="label" htmlFor="vq-sup">
                  {t.vpQuoteSupplier}
                </label>
                <select
                  id="vq-sup"
                  className="field"
                  value={f.supplierId}
                  onChange={(e) => setF({ ...f, supplierId: e.target.value })}
                >
                  {d.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label className="label" htmlFor="vq-pack">
                  {t.vpQuotePack}
                </label>
                <select
                  id="vq-pack"
                  className="field"
                  value={f.packId}
                  onChange={(e) => setF({ ...f, packId: e.target.value })}
                >
                  <option value="">{t.vpQuoteCustomQty}</option>
                  {packs.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              {f.packId ? null : (
                <div className="form-row">
                  <label className="label" htmlFor="vq-qty">
                    {fmt(t.vpQuoteQty, { unit: tx(t, `stockU_${bigUnit(unit)}`) })}
                  </label>
                  <input
                    id="vq-qty"
                    className="field tabular"
                    inputMode="decimal"
                    value={f.qty}
                    onChange={(e) => setF({ ...f, qty: e.target.value })}
                  />
                </div>
              )}
              <div className="form-row">
                <label className="label" htmlFor="vq-price">
                  {t.vpQuotePrice}
                </label>
                <input
                  id="vq-price"
                  className="field tabular"
                  inputMode="decimal"
                  value={f.price}
                  onChange={(e) => setF({ ...f, price: e.target.value })}
                />
              </div>
              <div className="form-row">
                <label className="label" htmlFor="vq-from">
                  {t.vpQuoteFrom}
                </label>
                <input
                  id="vq-from"
                  className="field"
                  type="date"
                  value={f.from}
                  onChange={(e) => setF({ ...f, from: e.target.value })}
                />
              </div>
              <div className="form-row">
                <label className="label" htmlFor="vq-to">
                  {t.vpQuoteTo}
                </label>
                <input
                  id="vq-to"
                  className="field"
                  type="date"
                  value={f.to}
                  onChange={(e) => setF({ ...f, to: e.target.value })}
                />
              </div>
            </div>
            {preview !== null ? (
              <p className="muted">
                {fmt(t.vpQuoteNormalised, {
                  price: money(pricePerBigUnit(preview, unit)),
                  unit: tx(t, `stockPer_${unit}`),
                })}
              </p>
            ) : null}
            {bad ? <Notice kind="error">{t.vpQuoteInvalid}</Notice> : null}
            <AsyncButton onClick={save}>{t.vpQuoteSave}</AsyncButton>
          </>
        )
      ) : null}
    </section>
  );
}
