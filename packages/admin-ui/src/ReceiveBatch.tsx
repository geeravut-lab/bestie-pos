import { useState } from 'react';
import {
  localizedName,
  noteRows,
  parsePriceInput,
  parseQty,
  parseStockPacks,
  resolveReceiveScan,
  satangDecimal,
  scaleLayoutFrom,
  splitQty,
} from '@bestie/core';
import type { ScaleLayout, StockItem, StockPack } from '@bestie/core';
import { AppError, errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { readDeliveryNote } from './aiApi';
import { preparePicture } from './imagePrep';
import { bigUnit, tx } from './stockInput';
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
  onClose,
  onDone,
}: {
  ctx: PageContext;
  storeId: string;
  items: StockItem[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, lang } = useI18n();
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
  const data = useRemote(async () => {
    const [sup, packs, tpl] = await Promise.all([
      ctx.client
        .from('suppliers')
        .select('id, name, scale_layout')
        .eq('store_id', storeId)
        .order('name'),
      ctx.client.from('stock_packs').select('*').eq('store_id', storeId),
      ctx.client.from('stock_receive_templates').select('*').eq('store_id', storeId).order('name'),
    ]);
    return {
      suppliers: (sup.data ?? []) as Supplier[],
      packs: parseStockPacks(packs.data),
      templates: (tpl.error ? [] : (tpl.data ?? [])) as Template[],
    };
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

  const addScan = () => {
    const hit = resolveReceiveScan(scan, { items, packs: d?.packs ?? [], layouts });
    if (!hit) return setMsg(t.rbScanNone);
    const it = itemOf(hit.itemId);
    setMsg(null);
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
    const out: Record<string, unknown>[] = [];
    for (const l of lines) {
      const it = itemOf(l.itemId);
      if (!it) return setProblem(t.rbPickItem);
      if (l.ai && !l.ai.checked) return setProblem(t.rbTickAi);
      const paid = parsePriceInput(l.paid || '0');
      const pk = packsOf(it.id).find((p) => p.id === l.packId);
      const packs = pk ? Number(l.packs) : null;
      const qty = pk ? null : parseQty(l.qty, bigUnit(it.unit));
      if (
        paid === null ||
        (pk ? !(Number.isInteger(packs) && packs! >= 1) : qty === null || qty < 1)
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
    const { error: e } = await ctx.client.rpc('receive_batch', {
      p: {
        client_id: crypto.randomUUID(),
        store_id: storeId,
        ...(supplierId ? { supplier_id: supplierId } : {}),
        ...(photo ? { photo: { mime: photo.mime, data: photo.base64 } } : {}),
        ai_drafted: aiUsed,
        lines: out,
      },
    });
    if (e) return setError(e.code === '42501' ? 'err_forbidden' : 'err_save_failed');
    onDone();
    onClose();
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

  return (
    <section className="card admin-card" aria-label={t.rbTitle}>
      <h2>{t.rbTitle}</h2>
      <p className="muted">{t.rbIntro}</p>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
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
          <div className="actions">
            <AsyncButton onClick={saveLayout}>{t.soSave}</AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setLayout(null)}>
              {t.soCancel}
            </button>
          </div>
        </form>
      ) : null}

      <form className="filters" onSubmit={(e) => e.preventDefault()}>
        <div className="form-row">
          <label className="label" htmlFor="rb-scan">
            {t.rbScan}
          </label>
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
        </div>
        <button type="button" className="btn btn-secondary" onClick={addScan}>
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
          <AsyncButton variant="secondary" onClick={readAi}>
            {t.rbReadAi}
          </AsyncButton>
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
