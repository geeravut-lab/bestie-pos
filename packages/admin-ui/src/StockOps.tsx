import { useCallback, useState } from 'react';
import {
  countOver,
  countTotal,
  expiryLevel,
  localizedName,
  lotsOnHand,
  monthBack,
  parseCountPlans,
  parseExpiring,
  parseMonthReport,
  parsePlaceItems,
  parsePlaces,
  parsePrepPlan,
  parseQty,
  parseShelfClasses,
  parseStockLots,
  parseStockPacks,
  parseVariance,
  planDue,
  planItems,
  satangDecimal,
  splitQty,
  toCsv,
  COUNT_FREQUENCIES,
  LOT_ACTIONS,
  PLACE_PURPOSES,
  WASTE_REASONS,
} from '@bestie/core';
import type {
  CountFrequency,
  CountPlan,
  ExpiringLot,
  PlacePurpose,
  ShelfClass,
  StockItem,
  StockPlace,
} from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { PlanCountSheet } from './CountSheet';
import { bpsToPct, pctToBps } from './StockLots';
import { bigUnit, tx } from './stockInput';
import { StockLotReport } from './StockLotReport';
import { useRemote } from './useRemote';

type Common = {
  ctx: PageContext;
  storeId: string;
  items: StockItem[];
  canEdit: boolean;
  money: (n: number) => string;
  fail: (code?: string) => void;
  done: () => void;
  /** the shop's name, for printed sheets */
  shop?: string;
};

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
const newId = () => crypto.randomUUID();

function useQtyText() {
  const { t } = useI18n();
  return (n: number, unit: StockItem['unit']) => {
    const q = splitQty(n, unit);
    return `${q.value} ${tx(t, `stockU_${q.unit}`)}`;
  };
}

function Loading({ show }: { show: boolean }) {
  const { t } = useI18n();
  return show ? (
    <p className="sso-working" role="status">
      <Spinner /> {t.loading}
    </p>
  ) : null;
}

// ── places (cost centres that hold stock) and requisitions ─────────────────────
type PlacesData = {
  places: StockPlace[];
  held: ReturnType<typeof parsePlaceItems>;
  lots: ReturnType<typeof parseStockLots>;
  reqs: {
    id: string;
    place_id: string;
    direction: string;
    number: string;
    value: number;
    created_at: string;
  }[];
};
type DraftLine = { itemId: string; qty: string };

export function PlacesTab({ ctx, storeId, items, canEdit, money, fail, done }: Common) {
  const { t, lang } = useI18n();
  const qtyText = useQtyText();
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState<{ th: string; en: string; purpose: PlacePurpose } | null>(null);
  const [req, setReq] = useState<{
    dir: 'issue' | 'return';
    note: string;
    lines: DraftLine[];
  } | null>(null);
  const [mv, setMv] = useState<{
    itemId: string;
    kind: 'use' | 'waste' | 'count';
    qty: string;
    reason: string;
  } | null>(null);
  const [problem, setProblem] = useState(false);
  const data = useRemote<PlacesData>(async () => {
    const [places, held, lots, reqs] = await Promise.all([
      ctx.client.from('stock_places').select('*').eq('store_id', storeId).order('sort'),
      ctx.client.from('stock_place_items').select('*').eq('store_id', storeId),
      ctx.client
        .from('stock_lots')
        .select('*')
        .eq('store_id', storeId)
        .not('place_id', 'is', null)
        .gt('qty_left', 0),
      ctx.client
        .from('stock_requisitions')
        .select('id, place_id, direction, number, value, created_at')
        .eq('store_id', storeId)
        .order('created_at', { ascending: false })
        .limit(40),
    ]);
    if (places.error) throw new Error('load');
    return {
      places: parsePlaces(places.data),
      held: parsePlaceItems(held.data),
      lots: parseStockLots(lots.data),
      reqs: (reqs.data ?? []) as PlacesData['reqs'],
    };
  }, storeId);
  const d = data.data;
  const itemOf = (id: string) => items.find((i) => i.id === id);
  const place = d?.places.find((p) => p.id === open) ?? null;
  const placeLots = (id: string) => (d?.lots ?? []).filter((l) => l.placeId === id);
  const valueOf = (id: string) => lotsOnHand(placeLots(id)).value;

  const savePlace = async () => {
    if (!form) return;
    setProblem(false);
    if (!form.th.trim()) return setProblem(true);
    const { error } = await ctx.client.from('stock_places').insert({
      org_id: ctx.orgId,
      store_id: storeId,
      name: { th: form.th.trim(), ...(form.en.trim() ? { en: form.en.trim() } : {}) },
      purpose: form.purpose,
    });
    if (error) return fail(error.code);
    setForm(null);
    data.reload();
    done();
  };
  const sendReq = async () => {
    if (!req || !place) return;
    setProblem(false);
    const lines: { item_id: string; quantity: number }[] = [];
    for (const l of req.lines) {
      const it = itemOf(l.itemId);
      const q = it ? parseQty(l.qty, bigUnit(it.unit)) : null;
      const have =
        req.dir === 'issue'
          ? (it?.quantity ?? 0)
          : (d?.held.find((h) => h.placeId === place.id && h.itemId === l.itemId)?.quantity ?? 0);
      if (!it || q === null || q < 1 || q > have) return setProblem(true);
      lines.push({ item_id: it.id, quantity: q });
    }
    if (lines.length === 0) return setProblem(true);
    const { error } = await ctx.client.rpc('stock_requisition', {
      p: {
        client_id: newId(),
        place_id: place.id,
        direction: req.dir,
        note: req.note.trim() || undefined,
        lines,
      },
    });
    if (error) return fail(error.code);
    setReq(null);
    data.reload();
    done();
  };
  const saveMove = async () => {
    if (!mv || !place) return;
    setProblem(false);
    const it = itemOf(mv.itemId);
    const q = it ? parseQty(mv.qty, bigUnit(it.unit)) : null;
    if (!it || q === null || q < 0 || (mv.kind !== 'count' && q === 0)) return setProblem(true);
    const { error } = await ctx.client.rpc('stock_place_move', {
      p: {
        place_id: place.id,
        item_id: it.id,
        kind: mv.kind,
        quantity: q,
        ...(mv.kind === 'waste' && mv.reason ? { reason: mv.reason } : {}),
      },
    });
    if (error) return fail(error.code);
    setMv(null);
    data.reload();
    done();
  };
  const setPar = async (itemId: string, text: string) => {
    if (!place) return;
    const it = itemOf(itemId);
    const q = it && text.trim() ? parseQty(text, bigUnit(it.unit)) : null;
    const { error } = await ctx.client.rpc('set_place_par', {
      p: { place_id: place.id, item_id: itemId, par_level: q },
    });
    if (error) return fail(error.code);
    data.reload();
    done();
  };
  const setLine = (i: number, patch: Partial<DraftLine>) =>
    setReq((r) =>
      r ? { ...r, lines: r.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) } : r,
    );

  return (
    <>
      <Notice kind="info">{t.soPlacesIntro}</Notice>
      <Loading show={data.status === 'loading'} />
      {d && d.places.length === 0 ? <p className="muted">{t.soPlacesEmpty}</p> : null}
      <ul className="member-list">
        {(d?.places ?? []).map((p) => (
          <li key={p.id} className="member-row">
            <div className="member-head">
              <strong>{localizedName(p.name, lang)}</strong>
              <span className="badge">{tx(t, `soPurpose_${p.purpose}`)}</span>
              <span className="tabular">
                {fmt(t.soPlaceValue, { amount: money(valueOf(p.id)) })}
              </span>
            </div>
            <div className="actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setOpen(open === p.id ? null : p.id)}
              >
                {open === p.id ? t.soClose : t.soOpenPlace}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {canEdit && !form ? (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setForm({ th: '', en: '', purpose: 'staff_food' })}
        >
          {t.soAddPlace}
        </button>
      ) : null}
      {form ? (
        <form
          className="card admin-card auth-form"
          aria-label={t.soAddPlace}
          onSubmit={(e) => e.preventDefault()}
        >
          <div className="form-row">
            <label className="label" htmlFor="pl-th">
              {t.soPlaceNameTh}
            </label>
            <input
              id="pl-th"
              className="field"
              maxLength={60}
              value={form.th}
              onChange={(e) => setForm({ ...form, th: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="pl-en">
              {t.soPlaceNameEn}
            </label>
            <input
              id="pl-en"
              className="field"
              maxLength={60}
              value={form.en}
              onChange={(e) => setForm({ ...form, en: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="pl-purpose">
              {t.soPurpose}
            </label>
            <select
              id="pl-purpose"
              className="field"
              value={form.purpose}
              onChange={(e) => setForm({ ...form, purpose: e.target.value as PlacePurpose })}
            >
              {PLACE_PURPOSES.map((k) => (
                <option key={k} value={k}>
                  {tx(t, `soPurpose_${k}`)}
                </option>
              ))}
            </select>
          </div>
          {problem ? <Notice kind="error">{t.soCheckFields}</Notice> : null}
          <div className="actions">
            <AsyncButton onClick={savePlace}>{t.soSave}</AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setForm(null)}>
              {t.soCancel}
            </button>
          </div>
        </form>
      ) : null}

      {place && d ? (
        <section
          className="card admin-card"
          aria-label={fmt(t.soPlaceDetail, { name: localizedName(place.name, lang) })}
        >
          <h2>{localizedName(place.name, lang)}</h2>
          {canEdit ? (
            <div className="actions">
              <button
                type="button"
                className="btn"
                onClick={() =>
                  setReq({
                    dir: 'issue',
                    note: '',
                    lines: [{ itemId: items[0]?.id ?? '', qty: '' }],
                  })
                }
              >
                {t.soIssue}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() =>
                  setReq({
                    dir: 'return',
                    note: '',
                    lines: [
                      {
                        itemId:
                          d.held.find((h) => h.placeId === place.id && h.quantity > 0)?.itemId ??
                          '',
                        qty: '',
                      },
                    ],
                  })
                }
              >
                {t.soReturn}
              </button>
            </div>
          ) : null}
          {req ? (
            <form
              className="auth-form"
              aria-label={req.dir === 'issue' ? t.soIssue : t.soReturn}
              onSubmit={(e) => e.preventDefault()}
            >
              {req.lines.map((l, i) => {
                const it = itemOf(l.itemId);
                const choices =
                  req.dir === 'issue'
                    ? items.filter(
                        (x) => x.quantity > 0 && !(x.kind === 'prep' && x.prepMode === 'simple'),
                      )
                    : items.filter(
                        (x) =>
                          (d.held.find((h) => h.placeId === place.id && h.itemId === x.id)
                            ?.quantity ?? 0) > 0,
                      );
                return (
                  <div key={i} className="filters">
                    <div className="form-row">
                      <label className="label" htmlFor={`rq-i-${i}`}>
                        {t.soItem}
                      </label>
                      <select
                        id={`rq-i-${i}`}
                        className="field"
                        value={l.itemId}
                        onChange={(e) => setLine(i, { itemId: e.target.value })}
                      >
                        {choices.map((x) => (
                          <option key={x.id} value={x.id}>
                            {localizedName(x.name, lang)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="form-row">
                      <label className="label" htmlFor={`rq-q-${i}`}>
                        {fmt(t.soQtyIn, { unit: it ? tx(t, `stockU_${bigUnit(it.unit)}`) : '' })}
                      </label>
                      <input
                        id={`rq-q-${i}`}
                        className="field tabular"
                        inputMode="decimal"
                        value={l.qty}
                        onChange={(e) => setLine(i, { qty: e.target.value })}
                      />
                    </div>
                  </div>
                );
              })}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setReq({ ...req, lines: [...req.lines, { itemId: '', qty: '' }] })}
              >
                {t.soAddLine}
              </button>
              <div className="form-row">
                <label className="label" htmlFor="rq-note">
                  {t.stockNote}
                </label>
                <input
                  id="rq-note"
                  className="field"
                  maxLength={200}
                  value={req.note}
                  onChange={(e) => setReq({ ...req, note: e.target.value })}
                />
              </div>
              {problem ? <Notice kind="error">{t.soCheckQty}</Notice> : null}
              <div className="actions">
                <AsyncButton onClick={sendReq}>
                  {req.dir === 'issue' ? t.soIssueSave : t.soReturnSave}
                </AsyncButton>
                <button type="button" className="btn btn-secondary" onClick={() => setReq(null)}>
                  {t.soCancel}
                </button>
              </div>
            </form>
          ) : null}
          <h3>{t.soHeld}</h3>
          {d.held.filter((h) => h.placeId === place.id && h.quantity !== 0).length === 0 ? (
            <p className="muted">{t.soHeldEmpty}</p>
          ) : null}
          <ul className="member-list">
            {d.held
              .filter((h) => h.placeId === place.id && (h.quantity !== 0 || h.parLevel !== null))
              .map((h) => {
                const it = itemOf(h.itemId);
                if (!it) return null;
                return (
                  <li key={h.itemId} className="member-row">
                    <div className="member-head">
                      <strong>{localizedName(it.name, lang)}</strong>
                      <span className="tabular">{qtyText(h.quantity, it.unit)}</span>
                      {h.parLevel !== null && h.quantity < h.parLevel ? (
                        <span className="badge">{t.soBelowPar}</span>
                      ) : null}
                    </div>
                    {canEdit ? (
                      <div className="actions">
                        {(['use', 'waste', 'count'] as const).map((k) => (
                          <button
                            key={k}
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => setMv({ itemId: it.id, kind: k, qty: '', reason: '' })}
                          >
                            {tx(t, `soMove_${k}`)}
                          </button>
                        ))}
                        <ParInput
                          label={fmt(t.soPar, { unit: tx(t, `stockU_${bigUnit(it.unit)}`) })}
                          initial={h.parLevel === null ? '' : splitQty(h.parLevel, it.unit).value}
                          onSave={(v) => setPar(it.id, v)}
                        />
                      </div>
                    ) : null}
                    {mv && mv.itemId === it.id ? (
                      <form
                        className="auth-form"
                        aria-label={tx(t, `soMove_${mv.kind}`)}
                        onSubmit={(e) => e.preventDefault()}
                      >
                        <div className="form-row">
                          <label className="label" htmlFor="pm-q">
                            {mv.kind === 'count'
                              ? fmt(t.soCountedIn, { unit: tx(t, `stockU_${bigUnit(it.unit)}`) })
                              : fmt(t.soQtyIn, { unit: tx(t, `stockU_${bigUnit(it.unit)}`) })}
                          </label>
                          <input
                            id="pm-q"
                            className="field tabular"
                            inputMode="decimal"
                            value={mv.qty}
                            onChange={(e) => setMv({ ...mv, qty: e.target.value })}
                          />
                        </div>
                        {mv.kind === 'waste' ? (
                          <div className="form-row">
                            <label className="label" htmlFor="pm-r">
                              {t.soReason}
                            </label>
                            <select
                              id="pm-r"
                              className="field"
                              value={mv.reason}
                              onChange={(e) => setMv({ ...mv, reason: e.target.value })}
                            >
                              <option value="">—</option>
                              {WASTE_REASONS.map((r) => (
                                <option key={r} value={r}>
                                  {tx(t, `siReason_${r}`)}
                                </option>
                              ))}
                            </select>
                          </div>
                        ) : null}
                        {problem ? <Notice kind="error">{t.soCheckQty}</Notice> : null}
                        <div className="actions">
                          <AsyncButton onClick={saveMove}>{t.soSave}</AsyncButton>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => setMv(null)}
                          >
                            {t.soCancel}
                          </button>
                        </div>
                      </form>
                    ) : null}
                  </li>
                );
              })}
          </ul>
          <h3>{t.soReqHistory}</h3>
          {d.reqs.filter((r) => r.place_id === place.id).length === 0 ? (
            <p className="muted">{t.soReqEmpty}</p>
          ) : null}
          <ul className="member-list">
            {d.reqs
              .filter((r) => r.place_id === place.id)
              .map((r) => (
                <li key={r.id} className="member-row">
                  <div className="member-head">
                    <strong>{r.number}</strong>
                    <span className="badge">
                      {r.direction === 'issue' ? t.soDirIssue : t.soDirReturn}
                    </span>
                    <span className="tabular">{money(r.value)}</span>
                  </div>
                  <p className="muted">
                    {new Intl.DateTimeFormat(lang === 'th' ? 'th-TH' : 'en-GB', {
                      timeZone: 'Asia/Bangkok',
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(new Date(r.created_at))}
                  </p>
                </li>
              ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function ParInput({
  label,
  initial,
  onSave,
}: {
  label: string;
  initial: string;
  onSave: (v: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [v, setV] = useState(initial);
  const id = `par-${label.length}-${initial}`;
  return (
    <span className="filters">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="field tabular"
        inputMode="decimal"
        value={v}
        onChange={(e) => setV(e.target.value)}
      />
      <AsyncButton variant="secondary" onClick={() => onSave(v)}>
        {t.soSave}
      </AsyncButton>
    </span>
  );
}

// ── count plans and count sessions ─────────────────────────────────────────────
type CountsData = {
  plans: CountPlan[];
  places: StockPlace[];
  held: ReturnType<typeof parsePlaceItems>;
  packs: ReturnType<typeof parseStockPacks>;
  counts: {
    id: string;
    plan_id: string | null;
    place_id: string | null;
    lines: number;
    diff_value: number;
    over_count: number;
    created_at: string;
  }[];
};
type Entry = { packs: string; loose: string; gross: string; reason: string };

export function CountsTab({ ctx, storeId, items, canEdit, money, fail, done, shop = '' }: Common) {
  const { t, lang } = useI18n();
  const qtyText = useQtyText();
  // the plan whose paper is printing right now (the sheet is mounted only while it prints)
  const [printing, setPrinting] = useState<CountPlan | null>(null);
  const printed = useCallback(() => setPrinting(null), []);
  const [planForm, setPlanForm] = useState<{
    name: string;
    placeId: string;
    frequency: CountFrequency;
    weekday: string;
    monthDay: string;
    blind: boolean;
  } | null>(null);
  const [session, setSession] = useState<{
    plan: CountPlan | null;
    placeId: string | null;
    entries: Record<string, Entry>;
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const data = useRemote<CountsData>(async () => {
    const [plans, places, held, packs, counts] = await Promise.all([
      ctx.client.from('stock_count_plans').select('*').eq('store_id', storeId).order('created_at'),
      ctx.client.from('stock_places').select('*').eq('store_id', storeId).order('sort'),
      ctx.client.from('stock_place_items').select('*').eq('store_id', storeId),
      ctx.client.from('stock_packs').select('*').eq('store_id', storeId),
      ctx.client
        .from('stock_counts')
        .select('id, plan_id, place_id, lines, diff_value, over_count, created_at')
        .eq('store_id', storeId)
        .order('created_at', { ascending: false })
        .limit(40),
    ]);
    if (plans.error) throw new Error('load');
    return {
      plans: parseCountPlans(plans.data),
      places: parsePlaces(places.data),
      held: parsePlaceItems(held.data),
      packs: parseStockPacks(packs.data),
      counts: (counts.data ?? []) as CountsData['counts'],
    };
  }, storeId);
  const d = data.data;
  const day = today();
  const lastOf = (planId: string) =>
    d?.counts.find((c) => c.plan_id === planId)?.created_at ?? null;
  const placeName = (id: string | null) => {
    const p = d?.places.find((x) => x.id === id);
    return p ? localizedName(p.name, lang) : t.soMainStore;
  };
  const expectedOf = (it: StockItem, placeId: string | null) =>
    placeId === null
      ? it.quantity
      : (d?.held.find((h) => h.placeId === placeId && h.itemId === it.id)?.quantity ?? 0);
  const packOf = (it: StockItem) => d?.packs.find((p) => p.itemId === it.id && p.active) ?? null;
  // the counting screen and the printed sheet show the same lines in the same order
  const planLines = (plan: CountPlan | null, placeId: string | null) =>
    planItems(plan ?? { itemIds: [] }, items).filter(
      (it) =>
        placeId === null ||
        (d?.held.some((h) => h.placeId === placeId && h.itemId === it.id) ?? false),
    );
  const lineItems = (s: NonNullable<typeof session>) => planLines(s.plan, s.placeId);
  const totalOf = (it: StockItem, e: Entry | undefined): number | null => {
    if (!e || (!e.packs.trim() && !e.loose.trim() && !e.gross.trim())) return null;
    const loose = e.loose.trim() ? parseQty(e.loose, bigUnit(it.unit)) : 0;
    const packs = e.packs.trim() ? Number(e.packs) : 0;
    const gross = e.gross.trim() ? Number(e.gross) : undefined;
    if (loose === null) return null;
    return countTotal({
      packs,
      packQty: packOf(it)?.qty ?? 0,
      loose,
      ...(gross !== undefined ? { gross, tare: it.tareG ?? 0 } : {}),
    });
  };

  const savePlan = async () => {
    if (!planForm) return;
    setProblem(null);
    if (!planForm.name.trim()) return setProblem(t.soCheckFields);
    const { error } = await ctx.client.from('stock_count_plans').insert({
      org_id: ctx.orgId,
      store_id: storeId,
      place_id: planForm.placeId || null,
      name: planForm.name.trim(),
      frequency: planForm.frequency,
      weekday: planForm.frequency === 'weekly' ? Number(planForm.weekday) : null,
      month_day: planForm.frequency === 'monthly' ? Number(planForm.monthDay) : null,
      blind: planForm.blind,
    });
    if (error) return fail(error.code);
    setPlanForm(null);
    data.reload();
    done();
  };
  const submit = async () => {
    if (!session) return;
    setProblem(null);
    const lines: {
      item_id: string;
      counted: number;
      reason?: string;
      breakdown?: Record<string, number>;
    }[] = [];
    for (const it of lineItems(session)) {
      const e = session.entries[it.id];
      const total = totalOf(it, e);
      if (total === null) {
        if (e && (e.packs.trim() || e.loose.trim() || e.gross.trim()))
          return setProblem(t.soCheckQty);
        continue;
      }
      const over = countOver(expectedOf(it, session.placeId), total, it.countToleranceBps);
      if (over && !e?.reason.trim())
        return setProblem(fmt(t.soNeedReason, { name: localizedName(it.name, lang) }));
      lines.push({
        item_id: it.id,
        counted: total,
        ...(e?.reason.trim() ? { reason: e.reason.trim() } : {}),
        breakdown: {
          ...(e?.packs.trim() ? { packs: Number(e.packs) } : {}),
          ...(e?.loose.trim() ? { loose: parseQty(e.loose, bigUnit(it.unit)) ?? 0 } : {}),
          ...(e?.gross.trim() ? { gross: Number(e.gross), tare: it.tareG ?? 0 } : {}),
        },
      });
    }
    if (lines.length === 0) return setProblem(t.soCountNothing);
    const { error } = await ctx.client.rpc('stock_count_submit', {
      p: {
        client_id: newId(),
        store_id: storeId,
        ...(session.placeId ? { place_id: session.placeId } : {}),
        ...(session.plan ? { plan_id: session.plan.id } : {}),
        lines,
      },
    });
    if (error) return fail(error.code);
    setSession(null);
    data.reload();
    done();
  };
  const setEntry = (id: string, patch: Partial<Entry>) =>
    setSession((s) =>
      s
        ? {
            ...s,
            entries: {
              ...s.entries,
              [id]: { packs: '', loose: '', gross: '', reason: '', ...s.entries[id], ...patch },
            },
          }
        : s,
    );

  return (
    <>
      <Notice kind="info">{t.soCountsIntro}</Notice>
      <Loading show={data.status === 'loading'} />
      {d && d.plans.length === 0 ? <p className="muted">{t.soPlansEmpty}</p> : null}
      <ul className="member-list">
        {(d?.plans ?? []).map((p) => {
          const due = planDue(p, lastOf(p.id), day);
          return (
            <li key={p.id} className="member-row">
              <div className="member-head">
                <strong>{p.name}</strong>
                <span className="badge">{tx(t, `soFreq_${p.frequency}`)}</span>
                <span className="muted">{placeName(p.placeId)}</span>
                {p.blind ? <span className="badge">{t.soBlind}</span> : null}
                {due ? <span className="badge">{t.soDue}</span> : null}
              </div>
              <div className="actions">
                {canEdit ? (
                  <button
                    type="button"
                    className={due ? 'btn' : 'btn btn-secondary'}
                    onClick={() => setSession({ plan: p, placeId: p.placeId, entries: {} })}
                  >
                    {t.soStartCount}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-secondary"
                  aria-label={fmt(t.soPrintSheetOf, { name: p.name })}
                  disabled={printing !== null || planLines(p, p.placeId).length === 0}
                  onClick={() => setPrinting(p)}
                >
                  {t.stockCountSheet}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {canEdit ? (
        <div className="actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setSession({ plan: null, placeId: null, entries: {} })}
          >
            {t.soCountAll}
          </button>
          {!planForm ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                setPlanForm({
                  name: '',
                  placeId: '',
                  frequency: 'daily',
                  weekday: '1',
                  monthDay: '1',
                  blind: false,
                })
              }
            >
              {t.soAddPlan}
            </button>
          ) : null}
        </div>
      ) : null}
      {planForm ? (
        <form
          className="card admin-card auth-form"
          aria-label={t.soAddPlan}
          onSubmit={(e) => e.preventDefault()}
        >
          <div className="form-row">
            <label className="label" htmlFor="cp-name">
              {t.soPlanName}
            </label>
            <input
              id="cp-name"
              className="field"
              maxLength={60}
              value={planForm.name}
              onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="cp-place">
              {t.soWhere}
            </label>
            <select
              id="cp-place"
              className="field"
              value={planForm.placeId}
              onChange={(e) => setPlanForm({ ...planForm, placeId: e.target.value })}
            >
              <option value="">{t.soMainStore}</option>
              {(d?.places ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {localizedName(p.name, lang)}
                </option>
              ))}
            </select>
          </div>
          <div className="form-row">
            <label className="label" htmlFor="cp-freq">
              {t.soFrequency}
            </label>
            <select
              id="cp-freq"
              className="field"
              value={planForm.frequency}
              onChange={(e) =>
                setPlanForm({ ...planForm, frequency: e.target.value as CountFrequency })
              }
            >
              {COUNT_FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {tx(t, `soFreq_${f}`)}
                </option>
              ))}
            </select>
          </div>
          {planForm.frequency === 'weekly' ? (
            <div className="form-row">
              <label className="label" htmlFor="cp-wd">
                {t.soWeekday}
              </label>
              <select
                id="cp-wd"
                className="field"
                value={planForm.weekday}
                onChange={(e) => setPlanForm({ ...planForm, weekday: e.target.value })}
              >
                {[1, 2, 3, 4, 5, 6, 7].map((w) => (
                  <option key={w} value={w}>
                    {tx(t, `soWd_${w}`)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {planForm.frequency === 'monthly' ? (
            <div className="form-row">
              <label className="label" htmlFor="cp-md">
                {t.soMonthDay}
              </label>
              <input
                id="cp-md"
                className="field tabular"
                inputMode="numeric"
                value={planForm.monthDay}
                onChange={(e) =>
                  setPlanForm({
                    ...planForm,
                    monthDay: e.target.value.replace(/\D/g, '').slice(0, 2),
                  })
                }
              />
            </div>
          ) : null}
          <label className="check">
            <input
              type="checkbox"
              checked={planForm.blind}
              onChange={(e) => setPlanForm({ ...planForm, blind: e.target.checked })}
            />{' '}
            {t.soBlindHint}
          </label>
          {problem ? <Notice kind="error">{problem}</Notice> : null}
          <div className="actions">
            <AsyncButton onClick={savePlan}>{t.soSave}</AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setPlanForm(null)}>
              {t.soCancel}
            </button>
          </div>
        </form>
      ) : null}
      {session && d ? (
        <form
          className="card admin-card auth-form"
          aria-label={t.soCountSheet}
          onSubmit={(e) => e.preventDefault()}
        >
          <h2>
            {session.plan ? session.plan.name : t.soCountAll} · {placeName(session.placeId)}
          </h2>
          <p className="muted">{t.soCountHint}</p>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t.soItem}</th>
                  {session.plan?.blind ? null : <th>{t.soExpected}</th>}
                  <th>{t.soPacks}</th>
                  <th>{t.soLoose}</th>
                  <th>{t.soWeigh}</th>
                  <th>{t.soCounted}</th>
                  {session.plan?.blind ? null : <th>{t.soDiff}</th>}
                  <th>{t.soReason}</th>
                </tr>
              </thead>
              <tbody>
                {lineItems(session).map((it) => {
                  const e = session.entries[it.id];
                  const total = totalOf(it, e);
                  const exp = expectedOf(it, session.placeId);
                  const over = total !== null && countOver(exp, total, it.countToleranceBps);
                  const pk = packOf(it);
                  const nm = localizedName(it.name, lang);
                  return (
                    <tr key={it.id}>
                      <td>{nm}</td>
                      {session.plan?.blind ? null : (
                        <td className="tabular">{qtyText(exp, it.unit)}</td>
                      )}
                      <td>
                        {pk ? (
                          <input
                            aria-label={fmt(t.soPacksOf, { name: nm, pack: pk.name })}
                            className="field tabular"
                            inputMode="numeric"
                            value={e?.packs ?? ''}
                            onChange={(ev) =>
                              setEntry(it.id, { packs: ev.target.value.replace(/\D/g, '') })
                            }
                          />
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <input
                          aria-label={fmt(t.soLooseOf, {
                            name: nm,
                            unit: tx(t, `stockU_${bigUnit(it.unit)}`),
                          })}
                          className="field tabular"
                          inputMode="decimal"
                          value={e?.loose ?? ''}
                          onChange={(ev) => setEntry(it.id, { loose: ev.target.value })}
                        />
                      </td>
                      <td>
                        {it.unit === 'g' && it.tareG ? (
                          <input
                            aria-label={fmt(t.soWeighOf, { name: nm, tare: String(it.tareG) })}
                            className="field tabular"
                            inputMode="numeric"
                            value={e?.gross ?? ''}
                            onChange={(ev) =>
                              setEntry(it.id, { gross: ev.target.value.replace(/\D/g, '') })
                            }
                          />
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="tabular">{total === null ? '—' : qtyText(total, it.unit)}</td>
                      {session.plan?.blind ? null : (
                        <td className="tabular">
                          {total === null
                            ? '—'
                            : `${total - exp > 0 ? '+' : total - exp < 0 ? '−' : ''}${qtyText(Math.abs(total - exp), it.unit)}`}
                          {over ? <span className="badge">{t.soOver}</span> : null}
                        </td>
                      )}
                      <td>
                        <input
                          aria-label={fmt(t.soReasonOf, { name: nm })}
                          className="field"
                          maxLength={120}
                          value={e?.reason ?? ''}
                          onChange={(ev) => setEntry(it.id, { reason: ev.target.value })}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {problem ? <Notice kind="error">{problem}</Notice> : null}
          <div className="actions">
            <AsyncButton onClick={submit}>{t.soSubmitCount}</AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setSession(null)}>
              {t.soCancel}
            </button>
          </div>
        </form>
      ) : null}
      {printing && d ? (
        <PlanCountSheet
          plan={printing.name}
          place={placeName(printing.placeId)}
          shop={shop}
          blind={printing.blind}
          items={planLines(printing, printing.placeId)}
          expected={(it) => expectedOf(it, printing.placeId)}
          packOf={packOf}
          onDone={printed}
        />
      ) : null}
      <h3>{t.soCountHistory}</h3>
      {d && d.counts.length === 0 ? <p className="muted">{t.soCountHistoryEmpty}</p> : null}
      <ul className="member-list">
        {(d?.counts ?? []).map((c) => (
          <li key={c.id} className="member-row">
            <div className="member-head">
              <strong>{d?.plans.find((p) => p.id === c.plan_id)?.name ?? t.soCountAll}</strong>
              <span className="muted">{placeName(c.place_id)}</span>
              <span className="tabular">{fmt(t.soCountLines, { n: String(c.lines) })}</span>
              <span className="tabular">{fmt(t.soCountDiff, { amount: money(c.diff_value) })}</span>
              {c.over_count > 0 ? (
                <span className="badge">{fmt(t.soCountOver, { n: String(c.over_count) })}</span>
              ) : null}
            </div>
            <p className="muted">
              {new Intl.DateTimeFormat(lang === 'th' ? 'th-TH' : 'en-GB', {
                timeZone: 'Asia/Bangkok',
                dateStyle: 'medium',
                timeStyle: 'short',
              }).format(new Date(c.created_at))}
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}

// ── expiry: shelf-life classes and lots about to expire ────────────────────────
type ExpiryData = { classes: ShelfClass[]; lots: ExpiringLot[] };

export function ExpiryTab({ ctx, storeId, canEdit, money, fail, done }: Common) {
  const { t, lang } = useI18n();
  const qtyText = useQtyText();
  const [classForm, setClassForm] = useState<{
    id: string | null;
    th: string;
    days: string;
    warn: string;
    extend: string;
  } | null>(null);
  const [freeze, setFreeze] = useState<{ lot: ExpiringLot; date: string } | null>(null);
  const [problem, setProblem] = useState(false);
  const data = useRemote<ExpiryData>(async () => {
    const [classes, lots] = await Promise.all([
      ctx.client.from('stock_shelf_classes').select('*').eq('store_id', storeId).order('sort'),
      ctx.client.rpc('stock_expiring', { p: { store_id: storeId, days: 7 } }),
    ]);
    if (classes.error) throw new Error('load');
    return {
      classes: parseShelfClasses(classes.data),
      lots: lots.error ? [] : parseExpiring(lots.data),
    };
  }, storeId);
  const d = data.data;

  const seed = async () => {
    const { error } = await ctx.client.rpc('seed_shelf_classes', { p_store: storeId });
    if (error) return fail(error.code);
    data.reload();
    done();
  };
  const saveClass = async () => {
    if (!classForm) return;
    setProblem(false);
    const days = classForm.days.trim() ? Number(classForm.days) : null;
    const warn = Number(classForm.warn || '0');
    const ext = Number(classForm.extend || '0');
    if (
      !classForm.th.trim() ||
      (days !== null && !(days >= 1 && days <= 3650)) ||
      !(warn >= 0 && warn <= 365) ||
      !(ext >= 0 && ext <= 365)
    )
      return setProblem(true);
    const values = {
      name: { th: classForm.th.trim() },
      days,
      warn_days: warn,
      max_extend_days: ext,
    };
    const r = classForm.id
      ? await ctx.client
          .from('stock_shelf_classes')
          .update(values)
          .eq('id', classForm.id)
          .select('id')
      : await ctx.client
          .from('stock_shelf_classes')
          .insert({ org_id: ctx.orgId, store_id: storeId, ...values });
    if (r.error) return fail(r.error.code);
    setClassForm(null);
    data.reload();
    done();
  };
  const act = async (lot: ExpiringLot, action: string, extra: Record<string, unknown> = {}) => {
    const { error } = await ctx.client.rpc('stock_lot_action', {
      p: { lot_id: lot.lotId, action, ...extra },
    });
    if (error) return fail(error.code);
    setFreeze(null);
    data.reload();
    done();
  };

  return (
    <>
      <Notice kind="info">{t.soExpiryIntro}</Notice>
      <Loading show={data.status === 'loading'} />
      <h3>{t.soExpiring}</h3>
      {d && d.lots.length === 0 ? <p className="muted">{t.soExpiringEmpty}</p> : null}
      <ul className="member-list">
        {(d?.lots ?? []).map((l) => {
          const lvl = expiryLevel(l.daysLeft);
          return (
            <li key={l.lotId} className="member-row">
              <div className="member-head">
                <strong>{localizedName(l.name, lang)}</strong>
                <span className="tabular">{qtyText(l.qtyLeft, l.unit)}</span>
                <span className="tabular">{money(l.value)}</span>
                <span className="badge">
                  {lvl === 'expired'
                    ? t.soExpired
                    : lvl === 'today'
                      ? t.soExpiresToday
                      : fmt(t.soExpiresIn, { n: String(l.daysLeft) })}
                </span>
                {l.lastAction ? (
                  <span className="badge">{tx(t, `soAction_${l.lastAction}`)}</span>
                ) : null}
              </div>
              <p className="muted">
                {fmt(t.soExpiresOn, { date: l.expiresOn })}
                {l.placeName ? ` · ${localizedName(l.placeName, lang)}` : ` · ${t.soMainStore}`}
                {l.className ? ` · ${localizedName(l.className, lang)}` : ''}
              </p>
              {canEdit ? (
                <div className="actions">
                  {LOT_ACTIONS.filter((a) => a !== 'freeze' || l.canExtend).map((a) => (
                    <AsyncButton
                      key={a}
                      variant="secondary"
                      onClick={async () =>
                        a === 'freeze'
                          ? setFreeze({ lot: l, date: l.maxExpiresOn ?? l.expiresOn })
                          : act(l, a)
                      }
                    >
                      {tx(t, `soAction_${a}`)}
                    </AsyncButton>
                  ))}
                </div>
              ) : null}
              {freeze && freeze.lot.lotId === l.lotId ? (
                <form
                  className="auth-form"
                  aria-label={t.soAction_freeze}
                  onSubmit={(e) => e.preventDefault()}
                >
                  <div className="form-row">
                    <label className="label" htmlFor="fz-date">
                      {fmt(t.soNewDate, { max: l.maxExpiresOn ?? '' })}
                    </label>
                    <input
                      id="fz-date"
                      type="date"
                      className="field"
                      max={l.maxExpiresOn ?? undefined}
                      value={freeze.date}
                      onChange={(e) => setFreeze({ ...freeze, date: e.target.value })}
                    />
                  </div>
                  <div className="actions">
                    <AsyncButton onClick={() => act(l, 'freeze', { new_expires_on: freeze.date })}>
                      {t.soSave}
                    </AsyncButton>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setFreeze(null)}
                    >
                      {t.soCancel}
                    </button>
                  </div>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
      <h3>{t.soClasses}</h3>
      <p className="muted">{t.soClassesHint}</p>
      {d && d.classes.length === 0 && canEdit ? (
        <AsyncButton onClick={seed}>{t.soSeedClasses}</AsyncButton>
      ) : null}
      <ul className="member-list">
        {(d?.classes ?? []).map((c) => (
          <li key={c.id} className="member-row">
            <div className="member-head">
              <strong>{localizedName(c.name, lang)}</strong>
              <span className="muted">
                {c.days === null ? t.soClassPrinted : fmt(t.soClassDays, { n: String(c.days) })} ·{' '}
                {fmt(t.soClassWarn, { n: String(c.warnDays) })} ·{' '}
                {c.maxExtendDays > 0
                  ? fmt(t.soClassExtend, { n: String(c.maxExtendDays) })
                  : t.soClassNoExtend}
              </span>
            </div>
            {canEdit ? (
              <div className="actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() =>
                    setClassForm({
                      id: c.id,
                      th: c.name.th,
                      days: c.days === null ? '' : String(c.days),
                      warn: String(c.warnDays),
                      extend: String(c.maxExtendDays),
                    })
                  }
                >
                  {t.soEdit}
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit && !classForm ? (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setClassForm({ id: null, th: '', days: '', warn: '2', extend: '0' })}
        >
          {t.soAddClass}
        </button>
      ) : null}
      {classForm ? (
        <form
          className="card admin-card auth-form"
          aria-label={t.soAddClass}
          onSubmit={(e) => e.preventDefault()}
        >
          <div className="form-row">
            <label className="label" htmlFor="sc-th">
              {t.soClassName}
            </label>
            <input
              id="sc-th"
              className="field"
              maxLength={60}
              value={classForm.th}
              onChange={(e) => setClassForm({ ...classForm, th: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="sc-days">
              {t.soClassDaysLabel}
            </label>
            <input
              id="sc-days"
              className="field tabular"
              inputMode="numeric"
              value={classForm.days}
              onChange={(e) =>
                setClassForm({ ...classForm, days: e.target.value.replace(/\D/g, '') })
              }
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="sc-warn">
              {t.soClassWarnLabel}
            </label>
            <input
              id="sc-warn"
              className="field tabular"
              inputMode="numeric"
              value={classForm.warn}
              onChange={(e) =>
                setClassForm({ ...classForm, warn: e.target.value.replace(/\D/g, '') })
              }
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="sc-ext">
              {t.soClassExtendLabel}
            </label>
            <input
              id="sc-ext"
              className="field tabular"
              inputMode="numeric"
              value={classForm.extend}
              onChange={(e) =>
                setClassForm({ ...classForm, extend: e.target.value.replace(/\D/g, '') })
              }
            />
          </div>
          <p className="muted">{t.soClassExtendHint}</p>
          {problem ? <Notice kind="error">{t.soCheckFields}</Notice> : null}
          <div className="actions">
            <AsyncButton onClick={saveClass}>{t.soSave}</AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setClassForm(null)}>
              {t.soCancel}
            </button>
          </div>
        </form>
      ) : null}
    </>
  );
}

// ── reports: the monthly stock report, actual vs theoretical, the prep plan ────
export function ReportsTab({ ctx, storeId, items, money, fail }: Common) {
  const { t, lang } = useI18n();
  const qtyText = useQtyText();
  const day = today();
  const [month, setMonth] = useState(monthBack(day, Number(day.slice(8, 10)) <= 5 ? 1 : 0));
  const [placeId, setPlaceId] = useState('');
  const [from, setFrom] = useState(() => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 29);
    return d.toISOString().slice(0, 10);
  });
  const [to, setTo] = useState(day);
  const places = useRemote(async () => {
    const r = await ctx.client
      .from('stock_places')
      .select('*')
      .eq('store_id', storeId)
      .order('sort');
    return parsePlaces(r.data);
  }, storeId);
  const report = useRemote(async () => {
    const r = await ctx.client.rpc('stock_month_report', {
      p: { store_id: storeId, month, ...(placeId ? { place_id: placeId } : {}) },
    });
    if (r.error) throw new Error('load');
    return parseMonthReport(r.data);
  }, `${storeId}:${month}:${placeId}`);
  const variance = useRemote(async () => {
    const r = await ctx.client.rpc('stock_variance_report', { p: { store_id: storeId, from, to } });
    if (r.error) throw new Error('load');
    return parseVariance(r.data);
  }, `${storeId}:${from}:${to}`);
  const plan = useRemote(async () => {
    const r = await ctx.client.rpc('prep_plan', { p: { store_id: storeId } });
    return r.error ? [] : parsePrepPlan(r.data);
  }, storeId);
  const rep = report.data;

  const exportCsv = async () => {
    if (!rep) return;
    const csv = toCsv(
      [
        t.soItem,
        t.soUnit,
        t.soOpening,
        t.soOpeningValue,
        t.soIn,
        t.soInValue,
        t.soUsed,
        t.soUsedValue,
        t.soIssued,
        t.soIssuedValue,
        t.soWaste,
        t.soWasteValue,
        t.soCountDiffCol,
        t.soCountDiffValue,
        t.soClosing,
        t.soClosingValue,
      ],
      rep.lines.map((l) => [
        localizedName(l.name, lang),
        l.unit,
        l.openingQty,
        satangDecimal(l.openingValue),
        l.inQty,
        satangDecimal(l.inValue),
        l.usageQty,
        satangDecimal(l.usageValue),
        l.issuedQty,
        satangDecimal(l.issuedValue),
        l.wasteQty,
        satangDecimal(l.wasteValue),
        l.countQty,
        satangDecimal(l.countValue),
        l.closingQty,
        satangDecimal(l.closingValue),
      ]),
    );
    try {
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `stock-${month}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      fail();
    }
  };

  return (
    <>
      <h3>{t.soMonthTitle}</h3>
      <p className="muted">{t.soMonthHint}</p>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="mr-month">
            {t.soMonth}
          </label>
          <input
            id="mr-month"
            type="month"
            className="field"
            value={month}
            max={day.slice(0, 7)}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="mr-place">
            {t.soWhere}
          </label>
          <select
            id="mr-place"
            className="field"
            value={placeId}
            onChange={(e) => setPlaceId(e.target.value)}
          >
            <option value="">{t.soMainStore}</option>
            {(places.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {localizedName(p.name, lang)}
              </option>
            ))}
          </select>
        </div>
        <AsyncButton variant="secondary" onClick={exportCsv}>
          {t.soCsv}
        </AsyncButton>
      </div>
      <Loading show={report.status === 'loading'} />
      {report.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {rep ? (
        <>
          <dl className="summary-list">
            <div>
              <dt>{t.soOpeningValue}</dt>
              <dd className="tabular">{money(rep.totals.openingValue)}</dd>
            </div>
            <div>
              <dt>{t.soInValue}</dt>
              <dd className="tabular">{money(rep.totals.inValue)}</dd>
            </div>
            <div>
              <dt>{t.soUsedValue}</dt>
              <dd className="tabular">{money(rep.totals.usageValue)}</dd>
            </div>
            <div>
              <dt>{t.soIssuedValue}</dt>
              <dd className="tabular">{money(rep.totals.issuedValue)}</dd>
            </div>
            <div>
              <dt>{t.soWasteValue}</dt>
              <dd className="tabular">{money(rep.totals.wasteValue)}</dd>
            </div>
            <div>
              <dt>{t.soCountDiffValue}</dt>
              <dd className="tabular">{money(rep.totals.countValue)}</dd>
            </div>
            <div>
              <dt>{t.soClosingValue}</dt>
              <dd className="tabular">{money(rep.totals.closingValue)}</dd>
            </div>
          </dl>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t.soItem}</th>
                  <th>{t.soOpening}</th>
                  <th>{t.soIn}</th>
                  <th>{t.soUsed}</th>
                  <th>{t.soIssued}</th>
                  <th>{t.soWaste}</th>
                  <th>{t.soCountDiffCol}</th>
                  <th>{t.soClosing}</th>
                  <th>{t.soClosingValue}</th>
                </tr>
              </thead>
              <tbody>
                {rep.lines.map((l) => (
                  <tr key={l.itemId}>
                    <td>{localizedName(l.name, lang)}</td>
                    <td className="tabular">{qtyText(l.openingQty, l.unit)}</td>
                    <td className="tabular">{qtyText(l.inQty, l.unit)}</td>
                    <td className="tabular">{qtyText(l.usageQty, l.unit)}</td>
                    <td className="tabular">{qtyText(l.issuedQty, l.unit)}</td>
                    <td className="tabular">{qtyText(l.wasteQty, l.unit)}</td>
                    <td className="tabular">
                      {l.countQty < 0 ? '−' : ''}
                      {qtyText(Math.abs(l.countQty), l.unit)}
                    </td>
                    <td className="tabular">{qtyText(l.closingQty, l.unit)}</td>
                    <td className="tabular">{money(l.closingValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <h3>{t.soVarianceTitle}</h3>
      <p className="muted">{t.soVarianceHint}</p>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="vr-from">
            {t.soFrom}
          </label>
          <input
            id="vr-from"
            type="date"
            className="field"
            value={from}
            max={to}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="vr-to">
            {t.soTo}
          </label>
          <input
            id="vr-to"
            type="date"
            className="field"
            value={to}
            min={from}
            max={day}
            onChange={(e) => e.target.value && setTo(e.target.value)}
          />
        </div>
      </div>
      <Loading show={variance.status === 'loading'} />
      {variance.data && variance.data.length === 0 ? (
        <p className="muted">{t.soVarianceEmpty}</p>
      ) : null}
      {variance.data && variance.data.length > 0 ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t.soItem}</th>
                <th>{t.soUsed}</th>
                <th>{t.soCountDiffCol}</th>
                <th>{t.soCountDiffValue}</th>
                <th>{t.soVariancePct}</th>
                <th>{t.soWaste}</th>
              </tr>
            </thead>
            <tbody>
              {variance.data.map((v) => (
                <tr key={v.itemId}>
                  <td>{localizedName(v.name, lang)}</td>
                  <td className="tabular">{qtyText(v.usedQty, v.unit)}</td>
                  <td className="tabular">
                    {v.countQty < 0 ? '−' : ''}
                    {qtyText(Math.abs(v.countQty), v.unit)}
                  </td>
                  <td className="tabular">{money(v.countValue)}</td>
                  <td className="tabular">
                    {v.varianceBps === null
                      ? '—'
                      : `${v.varianceBps < 0 ? '−' : ''}${bpsToPct(Math.abs(v.varianceBps))} %`}
                  </td>
                  <td className="tabular">{money(v.wasteValue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <h3>{t.soPrepPlanTitle}</h3>
      <p className="muted">{t.soPrepPlanHint}</p>
      {plan.data && plan.data.length === 0 ? <p className="muted">{t.soPrepPlanEmpty}</p> : null}
      <ul className="member-list">
        {(plan.data ?? []).map((p) => (
          <li key={p.itemId} className="member-row">
            <div className="member-head">
              <strong>{localizedName(p.name, lang)}</strong>
              <span className="badge">{fmt(t.soBatches, { n: String(p.batches) })}</span>
            </div>
            <p className="muted">
              {fmt(t.soPrepPlanLine, {
                onHand: qtyText(p.onHand, p.unit),
                forecast: qtyText(p.forecast, p.unit),
                par: qtyText(p.par, p.unit),
                batch: qtyText(p.batchQty, p.unit),
              })}
            </p>
          </li>
        ))}
      </ul>
      <StockLotReport
        ctx={ctx}
        storeId={storeId}
        items={items}
        places={places.data ?? []}
        money={money}
        fail={fail}
      />
    </>
  );
}

// ── per item: acceptable count difference, par / max, container weight, shelf-life class ──
export function ItemOpsSettings({
  ctx,
  storeId,
  item,
  canEdit,
  fail,
  done,
}: {
  ctx: PageContext;
  storeId: string;
  item: StockItem;
  canEdit: boolean;
  fail: (code?: string) => void;
  done: () => void;
}) {
  const { t, lang } = useI18n();
  const big = bigUnit(item.unit);
  const show = (n: number | null | undefined) =>
    n === null || n === undefined ? '' : splitQty(n, item.unit).value;
  const [f, setF] = useState({
    tol:
      item.countToleranceBps === null || item.countToleranceBps === undefined
        ? ''
        : bpsToPct(item.countToleranceBps),
    par: show(item.parLevel),
    max: show(item.maxLevel),
    tare: item.tareG ? String(item.tareG) : '',
    cls: item.shelfClassId ?? '',
    short: item.shortCode ?? '',
    plu: item.scalePlu ?? '',
  });
  const [problem, setProblem] = useState(false);
  const classes = useRemote(async () => {
    const r = await ctx.client
      .from('stock_shelf_classes')
      .select('*')
      .eq('store_id', storeId)
      .order('sort');
    return parseShelfClasses(r.data);
  }, storeId);
  const save = async () => {
    setProblem(false);
    const tol = f.tol.trim() ? pctToBps(f.tol) : null;
    const par = f.par.trim() ? parseQty(f.par, big) : null;
    const max = f.max.trim() ? parseQty(f.max, big) : null;
    const tare = f.tare.trim() ? Number(f.tare) : null;
    if (
      (f.short.trim() && !/^[0-9A-Za-z]{2,12}$/.test(f.short.trim())) ||
      (f.plu.trim() && !/^[0-9]{1,6}$/.test(f.plu.trim())) ||
      (f.tol.trim() && tol === null) ||
      (f.par.trim() && par === null) ||
      (f.max.trim() && max === null) ||
      (tare !== null && !(tare >= 1 && tare <= 100000))
    )
      return setProblem(true);
    const { error } = await ctx.client
      .from('stock_items')
      .update({
        count_tolerance_bps: tol,
        par_level: par,
        max_level: max,
        tare_g: tare,
        shelf_class_id: f.cls || null,
        short_code: f.short.trim() || null,
        scale_plu: f.plu.trim() || null,
      })
      .eq('id', item.id)
      .select('id');
    if (error) return fail(error.code);
    done();
  };
  return (
    <section className="card admin-card" aria-label={t.soItemSettings}>
      <h3>{t.soItemSettings}</h3>
      <div className="form-row">
        <label className="label" htmlFor="io-tol">
          {t.soTolerance}
        </label>
        <input
          id="io-tol"
          className="field tabular"
          inputMode="decimal"
          disabled={!canEdit}
          value={f.tol}
          onChange={(e) => setF({ ...f, tol: e.target.value })}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor="io-par">
          {fmt(t.soPar, { unit: tx(t, `stockU_${big}`) })}
        </label>
        <input
          id="io-par"
          className="field tabular"
          inputMode="decimal"
          disabled={!canEdit}
          value={f.par}
          onChange={(e) => setF({ ...f, par: e.target.value })}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor="io-max">
          {fmt(t.soMax, { unit: tx(t, `stockU_${big}`) })}
        </label>
        <input
          id="io-max"
          className="field tabular"
          inputMode="decimal"
          disabled={!canEdit}
          value={f.max}
          onChange={(e) => setF({ ...f, max: e.target.value })}
        />
      </div>
      {item.unit === 'g' ? (
        <div className="form-row">
          <label className="label" htmlFor="io-tare">
            {t.soTare}
          </label>
          <input
            id="io-tare"
            className="field tabular"
            inputMode="numeric"
            disabled={!canEdit}
            value={f.tare}
            onChange={(e) => setF({ ...f, tare: e.target.value.replace(/\D/g, '') })}
          />
        </div>
      ) : null}
      <div className="form-row">
        <label className="label" htmlFor="io-short">
          {t.rbShortCode}
        </label>
        <input
          id="io-short"
          className="field tabular"
          maxLength={12}
          disabled={!canEdit}
          value={f.short}
          onChange={(e) => setF({ ...f, short: e.target.value })}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor="io-plu">
          {t.rbScalePlu}
        </label>
        <input
          id="io-plu"
          className="field tabular"
          inputMode="numeric"
          maxLength={6}
          disabled={!canEdit}
          value={f.plu}
          onChange={(e) => setF({ ...f, plu: e.target.value.replace(/\D/g, '') })}
        />
      </div>
      <div className="form-row">
        <label className="label" htmlFor="io-cls">
          {t.soShelfClass}
        </label>
        <select
          id="io-cls"
          className="field"
          disabled={!canEdit}
          value={f.cls}
          onChange={(e) => setF({ ...f, cls: e.target.value })}
        >
          <option value="">—</option>
          {(classes.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {localizedName(c.name, lang)}
            </option>
          ))}
        </select>
      </div>
      {problem ? <Notice kind="error">{t.soCheckFields}</Notice> : null}
      {canEdit ? <AsyncButton onClick={save}>{t.soSave}</AsyncButton> : null}
    </section>
  );
}
