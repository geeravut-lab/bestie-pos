import { useEffect, useState } from 'react';
import { countSheetRows, splitQty } from '@bestie/core';
import type { StockItem, StockPack } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { PrintPortal } from './PrintPortal';
import { bigUnit, tx } from './stockInput';

const SHEET_PAGE = '@page { size: A4; margin: 10mm; }';

/** The paper a person walks the shelves with: every stock item, what the system thinks is there (or not, for a blind count), and empty boxes to write in. */
export function CountSheet({ items, shop }: { items: StockItem[]; shop: string }) {
  const { t, lang } = useI18n();
  const [blind, setBlind] = useState(false);
  // the paper is in #print-root only while printing, so another sheet printed from the same page never comes out with it
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    const id = window.setTimeout(() => {
      window.print();
      setPrinting(false);
    }, 80);
    return () => window.clearTimeout(id);
  }, [printing]);
  const rows = countSheetRows(
    items.map((i) => ({
      id: i.id,
      name: i.name,
      unit: i.unit,
      quantity: i.quantity,
      barcode: i.barcode,
    })),
    { blind, lang: lang === 'th' ? 'th' : 'en' },
  );
  const byId = new Map(items.map((i) => [i.id, i]));
  const today = new Date().toLocaleDateString(lang === 'th' ? 'th-TH' : 'en-GB');
  return (
    <section className="card admin-card" aria-label={t.stockCountSheet}>
      <div className="form-row">
        <label className="label" htmlFor="count-blind">
          <input
            id="count-blind"
            type="checkbox"
            checked={blind}
            onChange={(e) => setBlind(e.target.checked)}
          />{' '}
          {t.stockCountBlind}
        </label>
      </div>
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={rows.length === 0 || printing}
          onClick={() => setPrinting(true)}
        >
          {t.stockCountSheet}
        </button>
      </div>
      {printing && rows.length > 0 ? (
        <PrintPortal pageCss={SHEET_PAGE}>
          <div className="count-sheet">
            <h1>{t.stockCountSheetTitle}</h1>
            <p>
              {shop} · {today}
            </p>
            <table>
              <thead>
                <tr>
                  <th>{t.stockCountColItem}</th>
                  <th>{t.stockCountColBarcode}</th>
                  <th>{t.stockCountColUnit}</th>
                  {blind ? null : <th>{t.stockCountColSystem}</th>}
                  <th>{t.stockCountColCounted}</th>
                  {blind ? null : <th>{t.stockCountColDiff}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const it = byId.get(r.id)!;
                  const q = splitQty(it.quantity, it.unit);
                  return (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td className="tabular">{r.barcode}</td>
                      <td>{tx(t, `stockU_${it.unit}`)}</td>
                      {blind ? null : (
                        <td className="tabular">
                          {q.value} {tx(t, `stockU_${q.unit}`)}
                        </td>
                      )}
                      <td className="write" />
                      {blind ? null : <td className="write" />}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p>{t.stockCountSign}</p>
          </div>
        </PrintPortal>
      ) : (
        <p className="muted">{t.stockCountEmpty}</p>
      )}
    </section>
  );
}

/**
 * The paper of ONE count plan (Stock → Counts → a plan → Print the count sheet): only the plan's items in the order the counting
 * screen shows them, with boxes for packs, loose units and a weighed part-used container (gross − the empty container), the
 * counted total, the system quantity and the difference unless the plan is blind, and who counted / checked. Prints once when
 * mounted and tells the parent when it is done (mounted only while printing, so two sheets never print together).
 */
export function PlanCountSheet({
  plan,
  place,
  shop,
  blind,
  items,
  expected,
  packOf,
  onDone,
}: {
  plan: string;
  place: string;
  shop: string;
  blind: boolean;
  /** the plan's items, already filtered to the place, in the counting screen's order */
  items: StockItem[];
  expected: (it: StockItem) => number;
  packOf: (it: StockItem) => StockPack | null;
  onDone: () => void;
}) {
  const { t, lang } = useI18n();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- wait one paint so the sheet is in #print-root before the dialog opens
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    const id = window.setTimeout(() => {
      window.print();
      onDone();
    }, 80);
    return () => window.clearTimeout(id);
  }, [ready, onDone]);
  const rows = countSheetRows(
    items.map((i) => ({
      id: i.id,
      name: i.name,
      unit: i.unit,
      quantity: expected(i),
      barcode: i.barcode,
    })),
    { blind, lang: lang === 'th' ? 'th' : 'en', keepOrder: true },
  );
  const byId = new Map(items.map((i) => [i.id, i]));
  const qtyText = (n: number, unit: StockItem['unit']) => {
    const q = splitQty(n, unit);
    return `${q.value} ${tx(t, `stockU_${q.unit}`)}`;
  };
  const today = new Date().toLocaleDateString(lang === 'th' ? 'th-TH' : 'en-GB');
  return (
    <PrintPortal pageCss={SHEET_PAGE}>
      <div className="count-sheet plan-sheet">
        <h1>
          {t.stockCountSheetTitle} · {plan}
        </h1>
        <p>
          {shop} · {place} · {today}
          {blind ? ` · ${t.soBlind}` : ''}
        </p>
        <table>
          <thead>
            <tr>
              <th>{t.stockCountColItem}</th>
              {blind ? null : <th>{t.stockCountColSystem}</th>}
              <th>{t.soPacks}</th>
              <th>{t.soLoose}</th>
              <th>{t.soSheetWeighed}</th>
              <th>{t.soCounted}</th>
              {blind ? null : <th>{t.stockCountColDiff}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const it = byId.get(r.id)!;
              const pk = packOf(it);
              return (
                <tr key={r.id}>
                  <td>
                    {r.name}
                    {r.barcode ? <small className="tabular"> · {r.barcode}</small> : null}
                  </td>
                  {r.expected === null ? null : (
                    <td className="tabular">{qtyText(r.expected, it.unit)}</td>
                  )}
                  <td className="write">
                    {pk ? (
                      <small>
                        × {pk.name} ({qtyText(pk.qty, it.unit)})
                      </small>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="write">
                    <small>{tx(t, `stockU_${bigUnit(it.unit)}`)}</small>
                  </td>
                  <td className="write">
                    {it.unit === 'g' && it.tareG ? (
                      <small>{fmt(t.soSheetTare, { tare: String(it.tareG) })}</small>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="write" />
                  {blind ? null : <td className="write" />}
                </tr>
              );
            })}
          </tbody>
        </table>
        <p>{t.stockCountSign}</p>
      </div>
    </PrintPortal>
  );
}
