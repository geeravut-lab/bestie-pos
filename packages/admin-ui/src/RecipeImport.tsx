import { useMemo, useState } from 'react';
import { parseRecipeCsv, planRecipeImport, recipeImportPayload, splitQty } from '@bestie/core';
import type { LocalizedText, RecipeCsvParse, StockItem } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { tx } from './stockInput';

/** The database does not have the function yet (migration 116 not applied): PostgREST says so with one of these. */
const missingFunction = (code?: string) => code === 'PGRST202' || code === '42883';

/**
 * Recipes from a spreadsheet saved as CSV (one row per ingredient). The file is read and matched on the device and shown as a
 * preview; nothing is saved until the person presses import. Each dish in the file gets its recipe REPLACED; a dish with any
 * problem row is left out so a good recipe is never replaced by a short one.
 */
export function RecipeImport({
  ctx,
  storeId,
  menu,
  items,
  recipes,
  done,
}: {
  ctx: PageContext;
  storeId: string;
  menu: readonly { id: string; name: LocalizedText }[];
  items: readonly StockItem[];
  /** the shop's recipe lines now (which dishes already have a recipe) */
  recipes: readonly { menuItemId: string }[];
  done: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [parsed, setParsed] = useState<RecipeCsvParse | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const plan = useMemo(
    () =>
      parsed
        ? planRecipeImport(parsed, menu, items, new Set(recipes.map((r) => r.menuItemId)))
        : null,
    [parsed, menu, items, recipes],
  );
  const read = async (file: File | undefined) => {
    setResult(null);
    setError(null);
    if (!file) return;
    setParsed(parseRecipeCsv(await file.text()));
  };
  const run = async () => {
    if (!plan || plan.dishes.length === 0) return;
    setError(null);
    const { data, error: e } = await ctx.client.rpc('import_recipes', {
      p: recipeImportPayload(storeId, plan.dishes),
    });
    if (e)
      return setError(
        missingFunction(e.code)
          ? t.riNotYet
          : e.code === '42501'
            ? t.err_forbidden
            : t.err_save_failed,
      );
    const r = (data ?? {}) as { dishes?: number; lines?: number; replaced?: number };
    setResult(
      fmt(t.riDone, {
        dishes: String(r.dishes ?? 0),
        lines: String(r.lines ?? 0),
        replaced: String(r.replaced ?? 0),
      }),
    );
    setParsed(null);
    setOpen(false);
    done();
  };
  if (!open)
    return (
      <div className="actions">
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
          {t.riOpen}
        </button>
        {result ? <span className="muted">{result}</span> : null}
      </div>
    );
  const lines = plan ? plan.dishes.reduce((a, d) => a + d.lines.length, 0) : 0;
  const replacing = plan ? plan.dishes.filter((d) => d.replaces).length : 0;
  return (
    <section className="card admin-card" aria-label={t.riTitle}>
      <h3>{t.riTitle}</h3>
      <p className="muted">{t.riHint}</p>
      <div className="form-row">
        <label className="label" htmlFor="ri-file">
          {t.riFile}
        </label>
        <input
          id="ri-file"
          type="file"
          accept=".csv,text/csv"
          className="field"
          onChange={(e) => void read(e.target.files?.[0])}
        />
      </div>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {parsed && parsed.missing.length > 0 ? (
        <Notice kind="error">{fmt(t.riMissing, { cols: parsed.missing.join(', ') })}</Notice>
      ) : null}
      {parsed && plan && parsed.missing.length === 0 ? (
        <>
          <p className="tabular" role="status">
            {fmt(t.riFound, {
              dishes: String(plan.dishes.length),
              lines: String(lines),
              bad: String(new Set(plan.problems.map((p) => p.line)).size),
            })}
          </p>
          {parsed.tooMany ? <Notice kind="error">{t.riTooMany}</Notice> : null}
          {plan.tooManyDishes ? <Notice kind="error">{t.riTooManyDishes}</Notice> : null}
          {plan.problems.length > 0 ? (
            <ul className="muted" aria-label={t.riProblems}>
              {plan.problems.slice(0, 40).map((p) => (
                <li key={`${p.line}-${p.reason}`}>
                  {fmt(t.riProblem, { line: String(p.line), reason: tx(t, `riWhy_${p.reason}`) })}
                </li>
              ))}
            </ul>
          ) : null}
          {plan.skipped.length > 0 ? (
            <Notice kind="info">{fmt(t.riSkipped, { names: plan.skipped.join(', ') })}</Notice>
          ) : null}
          {replacing > 0 ? (
            <Notice kind="info">{fmt(t.riReplaceCount, { n: String(replacing) })}</Notice>
          ) : null}
          {plan.dishes.length > 0 ? (
            <div className="table-wrap">
              <table className="table tabular">
                <thead>
                  <tr>
                    <th>{t.riColDish}</th>
                    <th>{t.riColIngredient}</th>
                    <th>{t.riColQty}</th>
                    <th>{t.riColYield}</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.dishes.slice(0, 30).flatMap((d) =>
                    d.lines.map((l, i) => {
                      const q = splitQty(l.quantity, l.unit);
                      return (
                        <tr key={`${d.menuItemId}-${l.itemId}`}>
                          <td>
                            {i === 0 ? (
                              <>
                                {d.dish}{' '}
                                <span className={d.replaces ? 'badge badge-warn' : 'badge'}>
                                  {d.replaces ? t.riReplaces : t.riNew}
                                </span>
                              </>
                            ) : null}
                          </td>
                          <td>{l.ingredient}</td>
                          <td>
                            {q.value} {tx(t, `stockU_${q.unit}`)}
                          </td>
                          <td>{l.yieldBps === null ? t.riOwnYield : `${l.yieldBps / 100}%`}</td>
                        </tr>
                      );
                    }),
                  )}
                </tbody>
              </table>
            </div>
          ) : null}
          <div className="actions">
            <AsyncButton disabled={plan.dishes.length === 0} onClick={run}>
              {fmt(t.riRun, { n: String(plan.dishes.length) })}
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
