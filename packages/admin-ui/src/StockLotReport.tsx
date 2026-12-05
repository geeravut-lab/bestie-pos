import { useMemo, useState } from 'react';
import {
  LOT_USE_GROUPS,
  localizedName,
  lotRef,
  lotReport,
  lotTotals,
  parseStockLots,
  satangDecimal,
  splitQty,
  toCsv,
} from '@bestie/core';
import type { LotReportRow, LotUse, StockItem, StockLot } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { AsyncButton, ScanButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { fromCost1000, tx } from './stockInput';
import { useRemote } from './useRemote';

/**
 * Stock by lot (owner order 5 Dec 2026): for a chosen day, every lot of the main store or of one place, what it received,
 * where its quantity went (sold, wasted, issued, …), what is left at the lot's own cost, its age and its expiry. Read from
 * the append-only lots and lot uses, so a past day always gives the same figures.
 */
const PAGE = 1000;
const MAX_ROWS = 20_000;
const CHUNK = 150;

type Query = {
  range: (a: number, b: number) => PromiseLike<{ data: unknown; error: unknown }>;
};

async function fetchAll(make: () => Query): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const r = await make().range(from, from + PAGE - 1);
    if (r.error) throw new Error('load');
    const rows = Array.isArray(r.data) ? (r.data as Record<string, unknown>[]) : [];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

const chunks = <T,>(list: T[]): T[][] =>
  Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) =>
    list.slice(i * CHUNK, (i + 1) * CHUNK),
  );

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());

type Loaded = {
  asOf: string;
  lots: StockLot[];
  uses: LotUse[];
  suppliers: Map<string, string>;
  /** lot id → goods-in batch number (GR-…) */
  batch: Map<string, string>;
};

export function StockLotReport({
  ctx,
  storeId,
  items,
  places,
  money,
  fail,
}: {
  ctx: PageContext;
  storeId: string;
  items: StockItem[];
  places: { id: string; name: { th: string; en?: string } }[];
  money: (n: number) => string;
  fail: (code?: string) => void;
}) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? 'th-TH' : 'en-GB';
  const [asOfDay, setAsOfDay] = useState(today);
  const [placeId, setPlaceId] = useState('');
  const [withEmpty, setWithEmpty] = useState(false);
  const [find, setFind] = useState('');
  const data = useRemote<Loaded>(async () => {
    // the end of the chosen Bangkok day (today = now)
    const asOf = asOfDay >= today() ? new Date().toISOString() : `${asOfDay}T23:59:59.999+07:00`;
    const c = ctx.client;
    const lotQuery = () => {
      let q = c
        .from('stock_lots')
        .select('*')
        .eq('store_id', storeId)
        .lte('received_at', asOf)
        .order('received_at');
      q = placeId ? q.eq('place_id', placeId) : q.is('place_id', null);
      return q;
    };
    // lots holding stock now, plus lots that were used after the chosen day (they may have held stock then), plus — when
    // asked — lots received in the 90 days before it that are empty
    const open = await fetchAll(() => lotQuery().gt('qty_left', 0) as unknown as Query);
    const later = await fetchAll(
      () =>
        c
          .from('stock_lot_uses')
          .select('lot_id')
          .eq('store_id', storeId)
          .gt('created_at', asOf)
          .not('lot_id', 'is', null) as unknown as Query,
    );
    const known = new Set(open.map((r) => String(r.id)));
    const extraIds = [
      ...new Set(later.map((r) => String(r.lot_id)).filter((id) => !known.has(id))),
    ];
    const extra: Record<string, unknown>[] = [];
    for (const ids of chunks(extraIds)) {
      const r = await lotQuery().in('id', ids);
      if (r.error) throw new Error('load');
      extra.push(...((r.data ?? []) as Record<string, unknown>[]));
    }
    if (withEmpty) {
      const since = new Date(Date.parse(asOf) - 90 * 86_400_000).toISOString();
      const empty = await fetchAll(
        () => lotQuery().eq('qty_left', 0).gte('received_at', since) as unknown as Query,
      );
      extra.push(...empty);
    }
    const byId = new Map<string, Record<string, unknown>>();
    for (const r of [...open, ...extra]) byId.set(String(r.id), r);
    const lots = parseStockLots([...byId.values()]);

    const uses: LotUse[] = [];
    for (const ids of chunks(lots.map((l) => l.id))) {
      const rows = await fetchAll(
        () =>
          c
            .from('stock_lot_uses')
            .select('lot_id, qty, created_at, stock_moves(kind)')
            .in('lot_id', ids)
            .lte('created_at', asOf) as unknown as Query,
      );
      for (const r of rows) {
        const mv = r.stock_moves as { kind?: unknown } | { kind?: unknown }[] | null;
        const kind = Array.isArray(mv) ? mv[0]?.kind : mv?.kind;
        uses.push({
          lotId: String(r.lot_id),
          qty: Number(r.qty) || 0,
          at: String(r.created_at),
          kind: typeof kind === 'string' ? kind : 'other',
        });
      }
    }

    const suppliers = new Map<string, string>();
    const sup = await c.from('suppliers').select('id, name').eq('store_id', storeId);
    for (const s of (sup.data ?? []) as { id: string; name: string }[]) suppliers.set(s.id, s.name);

    // goods-in batch numbers: lot → its move → the move's batch
    const batch = new Map<string, string>();
    const moveOf = new Map<string, string>();
    for (const r of byId.values())
      if (typeof r.move_id === 'string') moveOf.set(String(r.id), r.move_id);
    const receiptOf = new Map<string, string>();
    for (const ids of chunks([...new Set(moveOf.values())])) {
      const r = await c.from('stock_moves').select('id, receipt_id').in('id', ids);
      for (const m of (r.data ?? []) as { id: string; receipt_id: string | null }[])
        if (m.receipt_id) receiptOf.set(m.id, m.receipt_id);
    }
    const numberOf = new Map<string, string>();
    for (const ids of chunks([...new Set(receiptOf.values())])) {
      const r = await c.from('stock_receipts').select('id, number').in('id', ids);
      for (const g of (r.data ?? []) as { id: string; number: string }[])
        numberOf.set(g.id, g.number);
    }
    for (const [lot, mv] of moveOf) {
      const no = numberOf.get(receiptOf.get(mv) ?? '');
      if (no) batch.set(lot, no);
    }
    return { asOf, lots, uses, suppliers, batch };
  }, `${storeId}:${asOfDay}:${placeId}:${withEmpty}`);

  const itemOf = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const rows = useMemo(() => {
    if (!data.data) return [];
    const all = lotReport(data.data.lots, data.data.uses, data.data.asOf, {
      includeEmpty: withEmpty,
    });
    const f = find.trim().toLowerCase();
    if (!f) return all;
    return all.filter((r) => {
      const it = itemOf.get(r.lot.itemId);
      return (
        lotRef(r.lot).toLowerCase().includes(f) ||
        (it?.name.th ?? '').toLowerCase().includes(f) ||
        (it?.name.en ?? '').toLowerCase().includes(f) ||
        (it?.barcode ?? '').toLowerCase() === f
      );
    });
  }, [data.data, withEmpty, find, itemOf]);

  const groups = useMemo(() => {
    const out: { item: StockItem | undefined; itemId: string; rows: LotReportRow[] }[] = [];
    for (const r of rows) {
      const last = out[out.length - 1];
      if (last && last.itemId === r.lot.itemId) last.rows.push(r);
      else out.push({ item: itemOf.get(r.lot.itemId), itemId: r.lot.itemId, rows: [r] });
    }
    return out;
  }, [rows, itemOf]);
  const total = lotTotals(rows);

  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Bangkok', dateStyle: 'medium' }).format(
      new Date(iso),
    );
  const qty = (q: number, it?: StockItem) => {
    if (!it) return String(q);
    const s = splitQty(q, it.unit);
    return `${s.value} ${tx(t, `stockU_${s.unit}`)}`;
  };
  const name = (it?: StockItem) => (it ? localizedName(it.name, lang) : '—');
  const used = (r: LotReportRow, it?: StockItem) =>
    LOT_USE_GROUPS.filter((g) => r.used[g] > 0)
      .map((g) => `${tx(t, `lotUse_${g}`)} ${qty(r.used[g], it)}`)
      .join(' · ') || '—';

  const exportCsv = async () => {
    const csv = toCsv(
      [
        t.soItem,
        t.lotColRef,
        t.slColReceived,
        t.lotColSupplier,
        t.lotColBatch,
        t.soUnit,
        t.lotColIn,
        ...LOT_USE_GROUPS.map((g) => tx(t, `lotUse_${g}`)),
        t.lotColLeftNow,
        t.lotColCostPer1000,
        t.lotColValue,
        t.slColExpires,
        t.lotColDaysToExpiry,
        t.lotColAge,
      ],
      rows.map((r) => {
        const it = itemOf.get(r.lot.itemId);
        return [
          name(it),
          lotRef(r.lot),
          r.lot.receivedAt.slice(0, 10),
          data.data?.suppliers.get(r.lot.supplierId ?? '') ?? '',
          data.data?.batch.get(r.lot.id) ?? '',
          it?.unit ?? '',
          r.lot.qtyIn,
          ...LOT_USE_GROUPS.map((g) => r.used[g]),
          r.left,
          satangDecimal(r.lot.costPer1000),
          satangDecimal(r.value),
          r.lot.expiresOn ?? '',
          r.daysToExpiry ?? '',
          r.daysOnHand,
        ];
      }),
    );
    try {
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `stock-lots-${asOfDay}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      fail();
    }
  };

  return (
    <section className="lot-report" aria-label={t.lotReportTitle}>
      <h3>{t.lotReportTitle}</h3>
      <p className="muted">{t.lotReportHint}</p>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="lr-day">
            {t.lotReportAsOf}
          </label>
          <input
            id="lr-day"
            type="date"
            className="field"
            value={asOfDay}
            max={today()}
            onChange={(e) => e.target.value && setAsOfDay(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="lr-place">
            {t.soWhere}
          </label>
          <select
            id="lr-place"
            className="field"
            value={placeId}
            onChange={(e) => setPlaceId(e.target.value)}
          >
            <option value="">{t.soMainStore}</option>
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {localizedName(p.name, lang)}
              </option>
            ))}
          </select>
        </div>
        <div className="form-row">
          <label className="label" htmlFor="lr-find">
            {t.lotReportFind}
          </label>
          <div className="scan-row">
            <input
              id="lr-find"
              className="field"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
            <ScanButton field={t.lotReportFind} onCode={setFind} />
          </div>
        </div>
        <label className="label" htmlFor="lr-empty">
          <input
            id="lr-empty"
            type="checkbox"
            checked={withEmpty}
            onChange={(e) => setWithEmpty(e.target.checked)}
          />{' '}
          {t.lotReportWithEmpty}
        </label>
        <AsyncButton variant="secondary" onClick={exportCsv} disabled={rows.length === 0}>
          {t.soCsv}
        </AsyncButton>
      </div>
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {data.data ? (
        <>
          <dl className="summary-list">
            <div>
              <dt>{t.lotReportLots}</dt>
              <dd className="tabular">{total.lots}</dd>
            </div>
            <div>
              <dt>{t.lotColValue}</dt>
              <dd className="tabular">{money(total.value)}</dd>
            </div>
          </dl>
          {rows.length === 0 ? <p className="muted">{t.lotReportNone}</p> : null}
          {rows.length > 0 ? (
            <div className="table-wrap">
              <table className="data-table lot-report-table">
                <thead>
                  <tr>
                    <th>{t.lotColRef}</th>
                    <th>{t.slColReceived}</th>
                    <th>{t.lotColSupplier}</th>
                    <th>{t.lotColIn}</th>
                    <th>{t.lotColUsed}</th>
                    <th>{t.lotColLeftNow}</th>
                    <th>{t.lotColCost}</th>
                    <th>{t.lotColValue}</th>
                    <th>{t.slColExpires}</th>
                    <th>{t.lotColAge}</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => {
                    const sub = lotTotals(g.rows);
                    return [
                      <tr key={`h-${g.itemId}`} className="lot-report-item">
                        <th colSpan={5} scope="rowgroup">
                          {name(g.item)}{' '}
                          <span className="muted">
                            {fmt(t.lotReportItemLots, { n: String(sub.lots) })}
                          </span>
                        </th>
                        <td className="tabular">
                          <strong>{qty(sub.left, g.item)}</strong>
                        </td>
                        <td />
                        <td className="tabular">
                          <strong>{money(sub.value)}</strong>
                        </td>
                        <td colSpan={2} />
                      </tr>,
                      ...g.rows.map((r, i) => (
                        <tr
                          key={r.lot.id}
                          className={i === 0 && r.left > 0 ? 'lot-first' : undefined}
                        >
                          <td className="lot-ref">
                            {lotRef(r.lot)}
                            {i === 0 && r.left > 0 ? (
                              <>
                                {' '}
                                <span className="badge">{t.lotUseFirst}</span>
                              </>
                            ) : null}
                            {data.data?.batch.get(r.lot.id) ? (
                              <div className="muted">{data.data.batch.get(r.lot.id)}</div>
                            ) : null}
                          </td>
                          <td>{r.lot.receivedAt ? day(r.lot.receivedAt) : '—'}</td>
                          <td>{data.data?.suppliers.get(r.lot.supplierId ?? '') ?? '—'}</td>
                          <td className="tabular">{qty(r.lot.qtyIn, g.item)}</td>
                          <td>{used(r, g.item)}</td>
                          <td className="tabular">{qty(r.left, g.item)}</td>
                          <td className="tabular">
                            {g.item
                              ? `${money(fromCost1000(r.lot.costPer1000, g.item.unit))} / ${tx(t, `stockPer_${g.item.unit}`)}`
                              : '—'}
                          </td>
                          <td className="tabular">{money(r.value)}</td>
                          <td>
                            {r.lot.expiresOn ? day(`${r.lot.expiresOn}T00:00:00+07:00`) : '—'}
                            {r.daysToExpiry !== null ? (
                              <div className={r.daysToExpiry < 0 ? 'lot-expired' : 'muted'}>
                                {r.daysToExpiry < 0
                                  ? fmt(t.lotExpiredDays, { n: String(-r.daysToExpiry) })
                                  : fmt(t.lotDaysLeft, { n: String(r.daysToExpiry) })}
                              </div>
                            ) : null}
                          </td>
                          <td className="tabular">
                            {fmt(t.lotAgeDays, { n: String(r.daysOnHand) })}
                          </td>
                        </tr>
                      )),
                    ];
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
