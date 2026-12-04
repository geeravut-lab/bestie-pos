import { Fragment, useState } from 'react';
import {
  COMMON_SCALE_LAYOUTS,
  formatTHB,
  localizedName,
  parseScaleBarcode,
  readLabel,
  resolveReceiveScan,
  splitQty,
} from '@bestie/core';
import type { ScaleLayout, StockItem, StockPack } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import { tx } from './stockInput';
import { ScanButton } from '@bestie/ui';

/**
 * "Try a label" (goods in): staff scan any label — a supplier's scale label, a GS1-128 / DataMatrix / QR, a Digital Link, an
 * EAN / UPC — and see exactly how it is read and what it matches in the shop. Nothing is saved and nothing is sent anywhere.
 */
export function LabelTester({
  items,
  packs,
  supplierLayouts,
}: {
  items: readonly StockItem[];
  packs: readonly StockPack[];
  supplierLayouts: readonly ScaleLayout[];
}) {
  const { t, lang } = useI18n();
  const [text, setText] = useState('');
  const money = (n: number) => formatTHB(n, lang === 'th' ? 'th-TH' : 'en-GB');
  const r = readLabel(text);
  const hit = r ? resolveReceiveScan(text, { items, packs, layouts: supplierLayouts }) : null;
  const item = hit ? items.find((i) => i.id === hit.itemId) : undefined;
  const pack = hit?.packId ? packs.find((p) => p.id === hit.packId) : undefined;
  const grams = (g: number) => {
    const q = splitQty(g, 'g');
    return `${q.value} ${tx(t, `stockU_${q.unit}`)}`;
  };
  const rows: [string, string][] = [];
  if (r) {
    rows.push([t.lbtRaw, r.raw]);
    rows.push([t.lbtKind, tx(t, `lbtKind_${r.kind}`)]);
    if (r.symbology) rows.push([t.lbtSymbology, r.symbology]);
    if (r.gtin) rows.push([t.lbtGtin, r.gtin]);
    if (r.checkOk !== undefined) rows.push([t.lbtCheck, r.checkOk ? t.lbtCheckOk : t.lbtCheckBad]);
    if (r.netGrams) rows.push([t.lbtWeight, grams(r.netGrams)]);
    if (r.priceSatang) rows.push([t.lbtPrice, money(r.priceSatang)]);
    if (r.lot) rows.push([t.lbtLot, r.lot]);
    if (r.serial) rows.push([t.lbtSerial, r.serial]);
    if (r.expiresOn) rows.push([t.lbtExpires, r.expiresOn]);
    if (r.bestBefore) rows.push([t.lbtBestBefore, r.bestBefore]);
    if (r.packedOn) rows.push([t.lbtPacked, r.packedOn]);
    if (r.count !== undefined) rows.push([t.lbtCount, String(r.count)]);
    if (r.elements)
      rows.push([t.lbtElements, r.elements.map((e) => `(${e.ai}) ${e.value}`).join('  ')]);
    rows.push([
      t.lbtMatch,
      item
        ? `${
            pack
              ? fmt(t.lbtMatchPack, { item: localizedName(item.name, lang), pack: pack.name })
              : localizedName(item.name, lang)
          } · ${tx(t, `lbtVia_${hit!.via}`)}`
        : t.lbtMatchNone,
    ]);
  }
  const tryLayouts: { layout: ScaleLayout; own: boolean }[] = [
    ...supplierLayouts.map((layout) => ({ layout, own: true })),
    ...COMMON_SCALE_LAYOUTS.map((layout) => ({ layout, own: false })),
  ];

  return (
    <section className="card admin-card" aria-label={t.lbtTitle}>
      <h3>{t.lbtTitle}</h3>
      <p className="muted">{t.lbtIntro}</p>
      <form className="filters" onSubmit={(e) => e.preventDefault()}>
        <div className="form-row">
          <label className="label" htmlFor="lbt-in">
            {t.lbtInput}
          </label>
          <div className="scan-row">
            <input
              id="lbt-in"
              className="field tabular"
              autoComplete="off"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <ScanButton field={t.lbtInput} onCode={setText} />
          </div>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => setText('')}>
          {t.lbtClear}
        </button>
      </form>
      {r ? (
        <dl className="kv" aria-label={t.lbtTitle}>
          {rows.map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd className="tabular">{v}</dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      {r?.inStore ? (
        <>
          <p className="muted">{t.lbtInStore}</p>
          <div className="table-wrap">
            <table className="data-table" aria-label={t.lbtLayouts}>
              <tbody>
                {tryLayouts.map(({ layout, own }, i) => {
                  const sc = parseScaleBarcode(r.code, layout);
                  return (
                    <tr key={i}>
                      <td>{own ? t.lbtLayoutSupplier : t.lbtLayoutCommon}</td>
                      <td>{layoutText(t, layout)}</td>
                      <td className="tabular">
                        {sc
                          ? fmt(t.lbtLayoutFits, {
                              plu: sc.plu,
                              value: sc.grams ? grams(sc.grams) : money(sc.priceSatang ?? 0),
                            })
                          : t.lbtLayoutNo}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}

const layoutText = (t: Dict, l: ScaleLayout) =>
  fmt(t.lbtLayoutDesc, {
    prefix: l.prefix,
    item: String(l.item_digits),
    value: l.value === 'weight' ? t.rbLayoutWeight : t.rbLayoutPrice,
    digits: String(l.value_digits),
    dec: String(l.decimals),
    check: l.value_check ? t.lbtLayoutCheck : '',
  });
