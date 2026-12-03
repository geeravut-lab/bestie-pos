import { useState } from 'react';
import { parseStockCsv, splitQty } from '@bestie/core';
import type { StockImportParse } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { fromCost1000, tx } from './stockInput';

/** Stock items from a spreadsheet saved as CSV, e.g. an export of another POS (round 1c). Existing items are never overwritten. */
export function StockImport({
  ctx,
  storeId,
  money,
  fail,
  done,
}: {
  ctx: PageContext;
  storeId: string;
  money: (n: number) => string;
  fail: (code?: string) => void;
  done: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [parsed, setParsed] = useState<StockImportParse | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const read = async (file: File | undefined) => {
    setResult(null);
    if (!file) return;
    setParsed(parseStockCsv(await file.text()));
  };
  const run = async () => {
    if (!parsed || parsed.rows.length === 0) return;
    const { data, error } = await ctx.client.rpc('import_stock_items', {
      p: {
        store_id: storeId,
        rows: parsed.rows.map((r) => ({
          th: r.th,
          en: r.en,
          unit: r.unit,
          cost_per_1000: r.costPer1000,
          quantity: r.quantity,
          low_at: r.lowAt,
          barcode: r.barcode,
        })),
      },
    });
    if (error) return fail(error.code);
    const r = (data ?? {}) as { created?: number; skipped?: number };
    setResult(
      fmt(t.siImportDone, { created: String(r.created ?? 0), skipped: String(r.skipped ?? 0) }),
    );
    setParsed(null);
    done();
  };
  if (!open)
    return (
      <div className="actions">
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
          {t.siImportOpen}
        </button>
        {result ? <span className="muted">{result}</span> : null}
      </div>
    );
  return (
    <section className="card admin-card" aria-label={t.siImportTitle}>
      <h3>{t.siImportTitle}</h3>
      <p className="muted">{t.siImportHint}</p>
      <div className="form-row">
        <label className="label" htmlFor="si-file">
          {t.siImportFile}
        </label>
        <input
          id="si-file"
          type="file"
          accept=".csv,text/csv"
          className="field"
          onChange={(e) => void read(e.target.files?.[0])}
        />
      </div>
      {parsed ? (
        <>
          <p className="tabular" role="status">
            {fmt(t.siImportFound, {
              n: String(parsed.rows.length),
              bad: String(parsed.problems.length),
            })}
          </p>
          {parsed.tooMany ? <Notice kind="error">{t.siImportTooMany}</Notice> : null}
          {parsed.problems.length > 0 ? (
            <p className="muted">
              {parsed.problems
                .slice(0, 12)
                .map((p) =>
                  fmt(t.siImportProblem, {
                    line: String(p.line),
                    reason: tx(t, `siImportWhy_${p.reason}`),
                  }),
                )
                .join(' · ')}
            </p>
          ) : null}
          {parsed.rows.length > 0 ? (
            <div className="table-wrap">
              <table className="table tabular">
                <thead>
                  <tr>
                    <th>{t.stockNameTh}</th>
                    <th>{t.stockUnit}</th>
                    <th>{t.siImportCost}</th>
                    <th>{t.stockQty}</th>
                  </tr>
                </thead>
                <tbody>
                  {parsed.rows.slice(0, 8).map((r, i) => {
                    const q = splitQty(r.quantity, r.unit);
                    return (
                      <tr key={`${r.th}-${i}`}>
                        <td>{r.th}</td>
                        <td>{tx(t, `stockU_${r.unit}`)}</td>
                        <td>
                          {money(fromCost1000(r.costPer1000, r.unit))} /{' '}
                          {tx(t, `stockPer_${r.unit}`)}
                        </td>
                        <td>
                          {q.value} {tx(t, `stockU_${q.unit}`)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
          <div className="actions">
            <AsyncButton disabled={parsed.rows.length === 0} onClick={run}>
              {fmt(t.siImportRun, { n: String(parsed.rows.length) })}
            </AsyncButton>
          </div>
        </>
      ) : null}
      <div className="actions">
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
          {t.slClose}
        </button>
      </div>
    </section>
  );
}
