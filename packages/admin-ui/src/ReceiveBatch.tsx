import { useEffect, useState } from 'react';
import {
  classifyFailure,
  formatTHB,
  localizedName,
  lotRef,
  noteRows,
  parsePriceInput,
  parseQty,
  parseStockLots,
  parseStockPacks,
  RECEIVE_BATCH_MAX_LINES,
  receiveLine,
  resolveReceiveScan,
  satangDecimal,
  scaleLayoutFrom,
  splitQty,
} from '@bestie/core';
import type { OutboxOp, ScaleLayout, StockItem, StockPack } from '@bestie/core';
import { AppError, errorText, fmt, formatDateTime, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton, ScanButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import {
  cachedRead,
  discardDead,
  enqueue,
  flush,
  retryDead,
  useOnline,
  useOutboxEntries,
} from '@bestie/offline';
import { readDeliveryNote } from './aiApi';
import { LabelTester } from './LabelTester';
import { LotLabelOptions, useLotLabels } from './LotLabels';
import type { LotLabel } from './LotLabels';
import { preparePicture } from './imagePrep';
import { bigUnit, fromCost1000, tx } from './stockInput';
import { useRemote } from './useRemote';

type Supplier = { id: string; name: string; scale_layout: unknown };
type Template = { id: string; name: string; supplier_id: string | null; item_ids: string[] };
type Line = {
  key: string;
  itemId: string;
  packId: string;
  packs: string;
  qty: string;
  paid: string;
  expires: string;
  lot: string;
  /** an AI-read line: a person must tick it before the delivery can be saved */
  ai?: { name: string; checked: boolean };
};

const PHOTO_MAX = 400 * 1024;
let seq = 0;
const blank = (o: Partial<Line> = {}): Line => ({
  key: `l${++seq}`,
  itemId: '',
  packId: '',
  packs: '',
  qty: '',
  paid: '',
  expires: '',
  lot: '',
  ...o,
});

/** Many lines received at once from one supplier: scan / type / AI-read, a photo of the note, one batch number. */
export function ReceiveBatch({
  ctx,
  storeId,
  items,
  shop = '',
  onClose,
  onDone,
}: {
  ctx: PageContext;
  storeId: string;
  items: StockItem[];
  /** the shop's name, printed on the lot labels */
  shop?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, lang } = useI18n();
  const labels = useLotLabels(shop, 1);
  const [saved, setSaved] = useState<{ number: string; lots: LotLabel[] } | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [scan, setScan] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [photo, setPhoto] = useState<{ mime: string; base64: string; bytes: number } | null>(null);
  const [aiUsed, setAiUsed] = useState(false);
  const [tplName, setTplName] = useState('');
  const [layout, setLayout] = useState<Record<string, string> | null>(null);
  const online = useOnline();
  const [tester, setTester] = useState(false);
  // network first, the last good copy without signal: goods in can be typed with no signal (the batch waits in the outbox)
  const data = useRemote(async () => {
    const load = async () => {
      const [sup, packs, tpl] = await Promise.all([
        ctx.client
          .from('suppliers')
          .select('id, name, scale_layout')
          .eq('store_id', storeId)
          .order('name'),
        ctx.client.from('stock_packs').select('*').eq('store_id', storeId),
        ctx.client
          .from('stock_receive_templates')
          .select('*')
          .eq('store_id', storeId)
          .order('name'),
      ]);
      if (sup.error || packs.error) throw new Error('load');
      return {
        suppliers: (sup.data ?? []) as Supplier[],
        packs: parseStockPacks(packs.data),
        templates: (tpl.error ? [] : (tpl.data ?? [])) as Template[],
      };
    };
    return (await cachedRead(`receive:${storeId}`, load)).data;
  }, storeId);
  const d = data.data;
  const live = items.filter((i) => i.active && !(i.kind === 'prep' && i.prepMode === 'simple'));
  const itemOf = (id: string) => items.find((i) => i.id === id);
  const packsOf = (id: string): StockPack[] =>
    (d?.packs ?? []).filter((p) => p.itemId === id && p.active);
  const layouts = (d?.suppliers ?? [])
    .filter((s) => !supplierId || s.id === supplierId)
    .map((s) => scaleLayoutFrom(s.scale_layout))
    .filter((l): l is ScaleLayout => l !== null);
  const setLine = (key: string, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const addScan = (typed?: string) => {
    const code = (typed ?? scan).trim();
    const hit = resolveReceiveScan(code, { items, packs: d?.packs ?? [], layouts });
    // the code that was read is always shown: kept in the box when nothing matched, named in the note when a line
    // was added (the box is emptied for the next scan) — owner report 5 Dec 2026
    if (!hit) {
      setScan(code);
      return setMsg(fmt(t.rbScanNone, { code }));
    }
    const it = itemOf(hit.itemId);
    setMsg(it ? fmt(t.rbScanAdded, { name: localizedName(it.name, lang), code }) : null);
    setScan('');
    setLines((ls) => [
      ...ls,
      blank({
        itemId: hit.itemId,
        packId: hit.packId ?? '',
        packs: hit.packId && hit.quantity === undefined ? '1' : '',
        qty: hit.quantity !== undefined && it ? splitQty(hit.quantity, it.unit).value : '',
        paid: hit.paid !== undefined ? satangDecimal(hit.paid) : '',
        expires: hit.expiresOn ?? '',
        lot: hit.lot ?? '',
      }),
    ]);
  };
  const applyTemplate = (id: string) => {
    const tp = d?.templates.find((x) => x.id === id);
    if (!tp) return;
    if (tp.supplier_id) setSupplierId(tp.supplier_id);
    setLines((ls) => [
      ...ls,
      ...tp.item_ids
        .filter((i) => itemOf(i))
        .map((itemId) => blank({ itemId, packId: packsOf(itemId)[0]?.id ?? '' })),
    ]);
  };
  const attach = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      setPhoto(await preparePicture(file, { maxSide: 1600, maxBytes: PHOTO_MAX }));
    } catch {
      setError('err_save_failed');
    }
  };
  const readAi = async () => {
    if (!photo) return;
    setError(null);
    try {
      const a = await readDeliveryNote(ctx.client, storeId, photo);
      if (!a.available) return setMsg(t.rbAiOff);
      const rows = noteRows(a.note, live);
      if (a.note.supplier && !supplierId) {
        const s = d?.suppliers.find((x) => x.name.toLowerCase() === a.note.supplier!.toLowerCase());
        if (s) setSupplierId(s.id);
      }
      setAiUsed(true);
      setMsg(fmt(t.rbAiRead, { n: String(rows.length) }));
      setLines((ls) => [
        ...ls,
        ...rows.map((r) => {
          const it = r.itemId ? itemOf(r.itemId) : undefined;
          return blank({
            itemId: r.itemId ?? '',
            qty: r.quantity !== null && it ? splitQty(r.quantity, it.unit).value : '',
            paid: r.total !== null ? satangDecimal(r.total) : '',
            ai: { name: `${r.name} · ${r.qty} ${r.unit}`, checked: false },
          });
        }),
      ]);
    } catch (e) {
      setError(e instanceof AppError ? e.code : 'err_unknown');
    }
  };

  const save = async () => {
    setProblem(null);
    setError(null);
    setMsg(null);
    const out: Record<string, unknown>[] = [];
    if (lines.length > RECEIVE_BATCH_MAX_LINES)
      return setProblem(fmt(t.rbTooMany, { n: String(RECEIVE_BATCH_MAX_LINES) }));
    for (const l of lines) {
      const it = itemOf(l.itemId);
      if (!it) return setProblem(t.rbPickItem);
      if (l.ai && !l.ai.checked) return setProblem(t.rbTickAi);
      const paid = parsePriceInput(l.paid || '0');
      const pk = packsOf(it.id).find((p) => p.id === l.packId);
      const packs = pk ? Number(l.packs) : null;
      const qty = pk ? null : parseQty(l.qty, bigUnit(it.unit));
      // the same arithmetic and limits as receive_stock, so a batch saved offline is not refused later for a typo
      if (
        paid === null ||
        !receiveLine(pk ? { packQty: pk.qty, packs, paid } : { quantity: qty, paid })
      )
        return setProblem(fmt(t.rbCheckLine, { name: localizedName(it.name, lang) }));
      out.push({
        item_id: it.id,
        ...(pk ? { pack_id: pk.id, packs } : { quantity: qty }),
        paid,
        ...(l.expires ? { expires_on: l.expires } : {}),
        ...(l.lot.trim() ? { lot_code: l.lot.trim() } : {}),
      });
    }
    if (out.length === 0) return setProblem(t.rbNoLines);
    // the photo is proof that goes with the batch: it needs signal (the device queue is no place for it)
    if (!online && photo) return setProblem(t.rbOfflinePhoto);
    const p = {
      client_id: crypto.randomUUID(),
      store_id: storeId,
      ...(supplierId ? { supplier_id: supplierId } : {}),
      ai_drafted: aiUsed,
      lines: out,
    };
    const op: OutboxOp = { kind: 'rpc', fn: 'receive_batch', args: { p } };
    const queue = async () => {
      await enqueue(op);
      setLines([]);
      setAiUsed(false);
      setMsg(fmt(t.rbOfflineQueued, { n: String(out.length) }));
    };
    if (!online) return queue();
    let e: { code?: string; message?: string } | null;
    let res: { id?: string; number?: string } | null = null;
    try {
      const r = await ctx.client.rpc('receive_batch', {
        p: { ...p, ...(photo ? { photo: { mime: photo.mime, data: photo.base64 } } : {}) },
      });
      e = r.error;
      res = r.data as { id?: string; number?: string } | null;
    } catch {
      e = { message: 'network' };
    }
    if (e) {
      // the signal dropped while saving: keep the batch (same client id, so a copy that did arrive is not booked twice)
      if (classifyFailure(op, e) === 'retry') return photo ? setProblem(t.rbOfflinePhoto) : queue();
      return setError(e.code === '42501' ? 'err_forbidden' : 'err_save_failed');
    }
    onDone();
    // stay open with the lot labels of this batch (one lot per line), so the boxes are labelled before they go on the shelf
    setSaved({ number: res?.number ?? '', lots: res?.id ? await batchLots(res.id) : [] });
  };
  const batchLots = async (receiptId: string): Promise<LotLabel[]> => {
    try {
      const mv = await ctx.client.from('stock_moves').select('id').eq('receipt_id', receiptId);
      const ids = ((mv.data ?? []) as { id: string }[]).map((m) => m.id);
      if (ids.length === 0) return [];
      const lots = await ctx.client.from('stock_lots').select('*').in('move_id', ids);
      return parseStockLots(lots.data ?? []).flatMap((l) => {
        const it = itemOf(l.itemId);
        return it
          ? [
              {
                id: l.id,
                ref: lotRef(l),
                name: it.name,
                receivedAt: l.receivedAt,
                expiresOn: l.expiresOn,
                qtyIn: l.qtyIn,
                unit: it.unit,
              },
            ]
          : [];
      });
    } catch {
      return [];
    }
  };
  const saveTemplate = async () => {
    if (!tplName.trim() || lines.length === 0) return setProblem(t.rbTemplateNeeds);
    const { error: e } = await ctx.client.from('stock_receive_templates').insert({
      org_id: ctx.orgId,
      store_id: storeId,
      name: tplName.trim(),
      supplier_id: supplierId || null,
      item_ids: [...new Set(lines.map((l) => l.itemId).filter(Boolean))],
    });
    if (e) return setError('err_save_failed');
    setTplName('');
    data.reload();
  };
  const saveLayout = async () => {
    if (!layout || !supplierId) return;
    const value = {
      prefix: layout.prefix ?? '',
      item_digits: Number(layout.item_digits),
      value: layout.value === 'price' ? 'price' : 'weight',
      value_digits: Number(layout.value_digits),
      decimals: Number(layout.decimals),
      ...(layout.value_check === 'true' ? { value_check: true } : {}),
    };
    if (!scaleLayoutFrom(value)) return setProblem(t.rbLayoutBad);
    const { error: e } = await ctx.client
      .from('suppliers')
      .update({ scale_layout: value })
      .eq('id', supplierId)
      .select('id');
    if (e) return setError('err_save_failed');
    setLayout(null);
    data.reload();
  };
  const sup = d?.suppliers.find((s) => s.id === supplierId);

  if (saved)
    return (
      <section className="card admin-card" aria-label={t.rbTitle}>
        <h2>{t.rbTitle}</h2>
        <Notice kind="success">
          {fmt(t.lotBatchSaved, { number: saved.number, n: String(saved.lots.length) })}
        </Notice>
        {saved.lots.length > 0 ? (
          <>
            <p className="muted">{t.lotLabelHint}</p>
            <ul className="lot-batch-list">
              {saved.lots.map((l) => (
                <li key={l.id}>
                  <strong>{l.ref}</strong> · {localizedName(l.name, lang)}
                </li>
              ))}
            </ul>
            <LotLabelOptions {...labels} />
          </>
        ) : null}
        <div className="actions">
          {saved.lots.length > 0 ? (
            <AsyncButton onClick={() => labels.print(saved.lots)}>
              {fmt(t.lotLabelPrintAll, { n: saved.lots.length })}
            </AsyncButton>
          ) : null}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t.slClose}
          </button>
        </div>
        {labels.portal}
      </section>
    );

  return (
    <section className="card admin-card" aria-label={t.rbTitle}>
      <h2>{t.rbTitle}</h2>
      <p className="muted">{t.rbIntro}</p>
      <p className="muted hint">{t.rbOfflineNote}</p>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      <QueuedReceipts ctx={ctx} storeId={storeId} />
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          aria-expanded={tester}
          onClick={() => setTester((x) => !x)}
        >
          {tester ? t.lbtClose : t.lbtOpen}
        </button>
      </div>
      {tester ? (
        <LabelTester items={items} packs={d?.packs ?? []} supplierLayouts={layouts} />
      ) : null}
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="rb-sup">
            {t.rbSupplier}
          </label>
          <select
            id="rb-sup"
            className="field"
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            <option value="">—</option>
            {(d?.suppliers ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        {d && d.templates.length > 0 ? (
          <div className="form-row">
            <label className="label" htmlFor="rb-tpl">
              {t.rbTemplate}
            </label>
            <select
              id="rb-tpl"
              className="field"
              value=""
              onChange={(e) => applyTemplate(e.target.value)}
            >
              <option value="">—</option>
              {d.templates.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      {sup ? (
        <p className="muted">
          {scaleLayoutFrom(sup.scale_layout) ? t.rbLayoutSet : t.rbLayoutNone}{' '}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              const l = scaleLayoutFrom(sup.scale_layout);
              setLayout({
                prefix: l?.prefix ?? '20',
                item_digits: String(l?.item_digits ?? 5),
                value: l?.value ?? 'weight',
                value_digits: String(l?.value_digits ?? 5),
                decimals: String(l?.decimals ?? 3),
                value_check: l?.value_check ? 'true' : '',
              });
            }}
          >
            {t.rbLayoutEdit}
          </button>
        </p>
      ) : null}
      {layout ? (
        <form
          className="auth-form"
          aria-label={t.rbLayoutEdit}
          onSubmit={(e) => e.preventDefault()}
        >
          <p className="muted">{t.rbLayoutHint}</p>
          {(['prefix', 'item_digits', 'value_digits', 'decimals'] as const).map((k) => (
            <div key={k} className="form-row">
              <label className="label" htmlFor={`rb-l-${k}`}>
                {tx(t, `rbLayout_${k}`)}
              </label>
              <input
                id={`rb-l-${k}`}
                className="field tabular"
                inputMode="numeric"
                value={layout[k] ?? ''}
                onChange={(e) => setLayout({ ...layout, [k]: e.target.value.replace(/\D/g, '') })}
              />
            </div>
          ))}
          <div className="form-row">
            <label className="label" htmlFor="rb-l-value">
              {t.rbLayout_value}
            </label>
            <select
              id="rb-l-value"
              className="field"
              value={layout.value}
              onChange={(e) => setLayout({ ...layout, value: e.target.value })}
            >
              <option value="weight">{t.rbLayoutWeight}</option>
              <option value="price">{t.rbLayoutPrice}</option>
            </select>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={layout.value_check === 'true'}
              onChange={(e) =>
                setLayout({ ...layout, value_check: e.target.checked ? 'true' : '' })
              }
            />{' '}
            {t.rbLayout_value_check}
          </label>
          <div className="actions">
            <AsyncButton onClick={saveLayout}>{t.soSave}</AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setLayout(null)}>
              {t.soCancel}
            </button>
          </div>
        </form>
      ) : null}

      <form className="filters rb-scan-bar" onSubmit={(e) => e.preventDefault()}>
        <div className="form-row">
          <label className="label" htmlFor="rb-scan">
            {t.rbScan}
          </label>
          <div className="scan-row">
            <input
              id="rb-scan"
              className="field tabular"
              autoComplete="off"
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addScan();
                }
              }}
            />
            <ScanButton field={t.rbScan} continuous onCode={(c) => addScan(c)} />
          </div>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => addScan()}>
          {t.rbScanAdd}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setLines((ls) => [...ls, blank()])}
        >
          {t.soAddLine}
        </button>
      </form>
      {msg ? <Notice kind="info">{msg}</Notice> : null}

      <div className="form-row">
        <label className="label" htmlFor="rb-photo">
          {t.rbPhoto}
        </label>
        <input
          id="rb-photo"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="field"
          onChange={(e) => void attach(e.target.files?.[0])}
        />
      </div>
      {photo ? (
        <p className="muted">
          {fmt(t.rbPhotoReady, { kb: String(Math.round(photo.bytes / 1024)) })}{' '}
          <AsyncButton variant="secondary" onClick={readAi} disabled={!online}>
            {t.rbReadAi}
          </AsyncButton>{' '}
          <button type="button" className="btn btn-secondary" onClick={() => setPhoto(null)}>
            {t.rbRemovePhoto}
          </button>
        </p>
      ) : null}

      {lines.length > 0 ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t.soItem}</th>
                <th>{t.rbPack}</th>
                <th>{t.rbAmount}</th>
                <th>{t.rbPaid}</th>
                <th>{t.rbExpires}</th>
                <th>{t.rbLot}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const it = itemOf(l.itemId);
                const pks = it ? packsOf(it.id) : [];
                const nm = it ? localizedName(it.name, lang) : String(i + 1);
                return (
                  <tr key={l.key}>
                    <td>
                      {l.ai ? (
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={l.ai.checked}
                            onChange={(e) =>
                              setLine(l.key, { ai: { ...l.ai!, checked: e.target.checked } })
                            }
                          />{' '}
                          {fmt(t.rbAiLine, { text: l.ai.name })}
                        </label>
                      ) : null}
                      <select
                        aria-label={fmt(t.rbItemOf, { n: String(i + 1) })}
                        className="field"
                        value={l.itemId}
                        onChange={(e) => setLine(l.key, { itemId: e.target.value, packId: '' })}
                      >
                        <option value="">—</option>
                        {live.map((x) => (
                          <option key={x.id} value={x.id}>
                            {localizedName(x.name, lang)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {pks.length > 0 ? (
                        <select
                          aria-label={fmt(t.rbPackOf, { name: nm })}
                          className="field"
                          value={l.packId}
                          onChange={(e) => setLine(l.key, { packId: e.target.value })}
                        >
                          <option value="">{t.rbNoPack}</option>
                          {pks.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {l.packId ? (
                        <input
                          aria-label={fmt(t.rbPacksOf, { name: nm })}
                          className="field tabular"
                          inputMode="numeric"
                          value={l.packs}
                          onChange={(e) =>
                            setLine(l.key, { packs: e.target.value.replace(/\D/g, '') })
                          }
                        />
                      ) : (
                        <input
                          aria-label={fmt(t.rbQtyOf, {
                            name: nm,
                            unit: it ? tx(t, `stockU_${bigUnit(it.unit)}`) : '',
                          })}
                          className="field tabular"
                          inputMode="decimal"
                          value={l.qty}
                          onChange={(e) => setLine(l.key, { qty: e.target.value })}
                        />
                      )}
                    </td>
                    <td>
                      <input
                        aria-label={fmt(t.rbPaidOf, { name: nm })}
                        className="field tabular"
                        inputMode="decimal"
                        value={l.paid}
                        onChange={(e) => setLine(l.key, { paid: e.target.value })}
                      />
                      {it ? <LineCost line={l} item={it} packs={pks} /> : null}
                    </td>
                    <td>
                      <input
                        aria-label={fmt(t.rbExpiresOf, { name: nm })}
                        type="date"
                        className="field"
                        value={l.expires}
                        onChange={(e) => setLine(l.key, { expires: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={fmt(t.rbLotOf, { name: nm })}
                        className="field"
                        maxLength={40}
                        value={l.lot}
                        onChange={(e) => setLine(l.key, { lot: e.target.value })}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        aria-label={fmt(t.rbRemoveOf, { name: nm })}
                        onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">{t.rbEmpty}</p>
      )}
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      <div className="actions">
        <AsyncButton onClick={save}>{fmt(t.rbSave, { n: String(lines.length) })}</AsyncButton>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          {t.soCancel}
        </button>
      </div>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="rb-tplname">
            {t.rbTemplateName}
          </label>
          <input
            id="rb-tplname"
            className="field"
            maxLength={60}
            value={tplName}
            onChange={(e) => setTplName(e.target.value)}
          />
        </div>
        <AsyncButton variant="secondary" onClick={saveTemplate}>
          {t.rbTemplateSave}
        </AsyncButton>
      </div>
    </section>
  );
}

/** The cost per kg / litre / piece this line will book, computed on the device the same way the server does. */
function LineCost({ line, item, packs }: { line: Line; item: StockItem; packs: StockPack[] }) {
  const { t, lang } = useI18n();
  const paid = parsePriceInput(line.paid || '');
  const pk = packs.find((p) => p.id === line.packId);
  const qty = pk ? null : parseQty(line.qty, bigUnit(item.unit));
  const r =
    paid === null
      ? null
      : receiveLine(
          pk ? { packQty: pk.qty, packs: Number(line.packs), paid } : { quantity: qty, paid },
        );
  if (!r) return null;
  return (
    <small className="muted tabular">
      {fmt(t.rbUnitCost, {
        cost: formatTHB(fromCost1000(r.costPer1000, item.unit), lang === 'th' ? 'th-TH' : 'en-GB'),
        unit: tx(t, `stockU_${bigUnit(item.unit)}`),
      })}
    </small>
  );
}

type QueuedBatch = { lines?: { paid?: number }[]; store_id?: string };

/**
 * Goods in saved without signal: the batches of this shop still in the outbox ("waiting to send"), and the ones the server
 * refused ("could not be sent", a dead letter a person retries or discards). It also nudges the queue when the signal is back,
 * so a back-office screen without the till's sync loop still sends them.
 */
export function QueuedReceipts({ ctx, storeId }: { ctx: PageContext; storeId: string }) {
  const { t, lang } = useI18n();
  const online = useOnline();
  const entries = useOutboxEntries().filter(
    (e) =>
      e.op.kind === 'rpc' &&
      e.op.fn === 'receive_batch' &&
      (e.op.args.p as QueuedBatch | undefined)?.store_id === storeId,
  );
  const pending = entries.filter((e) => e.status === 'pending').length;
  useEffect(() => {
    if (online && pending > 0) void flush(ctx.client);
  }, [online, pending, ctx.client]);
  if (entries.length === 0) return null;
  const money = (n: number) => formatTHB(n, lang === 'th' ? 'th-TH' : 'en-GB');
  return (
    <section aria-label={t.rbQueueTitle}>
      <h3>{t.rbQueueTitle}</h3>
      <ul className="member-list">
        {entries.map((e) => {
          const p = (e.op.kind === 'rpc' ? e.op.args.p : undefined) as QueuedBatch | undefined;
          const ls = p?.lines ?? [];
          const paid = ls.reduce((a, l) => a + (typeof l.paid === 'number' ? l.paid : 0), 0);
          return (
            <li key={e.id} className="member-row">
              <strong>{e.status === 'dead' ? t.rbQueueDead : t.rbQueuePending}</strong>{' '}
              {fmt(t.rbQueueLine, {
                when: formatDateTime(lang, e.createdAt),
                n: String(ls.length),
                paid: money(paid),
              })}
              {e.status === 'dead' ? (
                <>
                  <p className="muted">{t.rbQueueDeadHint}</p>
                  <div className="actions">
                    <AsyncButton
                      variant="secondary"
                      onClick={async () => {
                        await retryDead(e.id);
                        await flush(ctx.client);
                      }}
                    >
                      {t.rbQueueRetry}
                    </AsyncButton>
                    <AsyncButton variant="secondary" onClick={() => discardDead(e.id)}>
                      {t.rbQueueDiscard}
                    </AsyncButton>
                  </div>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
