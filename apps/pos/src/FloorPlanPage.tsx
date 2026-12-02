import { GuestCalls } from './GuestCalls';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react';
import {
  PLAN_W,
  formatTHB,
  itemCount,
  layoutZone,
  liveLines,
  minutesSeated,
  orderBill,
  planHeight,
  seatDots,
  snapBox,
  tableStatus,
} from '@bestie/core';
import type { OrderDoc, TableBox, TableShape, TableStatus } from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { Dict, ErrorKey } from '@bestie/i18n';
import { AsyncButton, Spinner, useAsyncAction } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { useOnline, useOpenOrders } from '@bestie/offline';
import { billConfigFor, usePosData, usePosStore } from './posData';
import type { PosConfig, PosTable } from './posData';
import { openOrder } from './orderActions';
import { setTillIntent } from './OrderPage';
import { LoadFailed, Loading, NeedsDevice, Page } from './PosBits';
import { TableManager } from './TableManager';
import { TableQr } from './TableQr';
import { ManagerCancelBill } from './ManagerCancelBill';
import { printBillCheck } from './checkPrint';

type View = 'plan' | 'list';
const VIEW_KEY = 'bestie-floor-view';
const STATUSES: TableStatus[] = ['free', 'seated', 'waiting', 'served', 'bill', 'qr', 'call'];
const SHAPES: TableShape[] = ['rect', 'round', 'sofa', 'bar'];

/** Plan on a tablet / computer, a list on a narrow phone, unless this device was told otherwise. */
function firstView(): View {
  try {
    const v = globalThis.localStorage?.getItem(VIEW_KEY);
    if (v === 'plan' || v === 'list') return v;
  } catch {
    /* storage blocked */
  }
  return globalThis.matchMedia?.('(max-width: 599px)').matches ? 'list' : 'plan';
}

const statusText = (t: Dict, s: TableStatus) =>
  (t as Record<string, string>)[`planStatus_${s}`] ?? s;

/** The box as drawn: a table turned by 90° / 270° swaps its width and height. */
const drawn = (b: TableBox): TableBox =>
  b.rotation === 90 || b.rotation === 270 ? { ...b, w: b.h, h: b.w } : b;

/**
 * The floor plan (owner order 2 Dec 2026): each zone a tab, tables where they really stand, a colour + word for every state
 * (free, seated, waiting for food, all served, bill printed, guest QR order, calling). Tapping a free table asks how many
 * guests and opens the bill; tapping a busy one offers what can be done with it. The owner / a manager arranges the plan by
 * dragging. A narrow phone shows the same tables as a list. Works with no signal from the last saved copy.
 */
export function FloorPlanPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? 'th-TH' : 'en-GB';
  const { storeId, binding } = usePosStore(ctx);
  const remote = usePosData(ctx, storeId);
  const orders = useOpenOrders(storeId);
  const canManage = ctx.isOwner || ctx.permissions.includes('menu.edit');
  const canPay = ctx.isOwner || ctx.permissions.includes('payment.take');
  const [view, setView] = useState<View>(firstView);
  const [zone, setZone] = useState<string | null>(null);
  const [calling, setCalling] = useState<Set<string>>(() => new Set());
  const onCalls = useCallback((ids: Set<string>) => setCalling(ids), []);
  const [opening, setOpening] = useState<PosTable | null>(null);
  const [acting, setActing] = useState<PosTable | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Map<string, TableBox>>(() => new Map());
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const i = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(i);
  }, []);

  if (!storeId)
    return (
      <Page title={t.tablesTitle}>
        <Notice kind="error">{t.posNoShop}</Notice>
      </Page>
    );
  if (remote.status === 'loading' || orders === undefined) return <Loading />;
  if (remote.status === 'error' || !remote.data) return <LoadFailed onRetry={remote.reload} />;
  const { tables, config, stale } = remote.data;

  const ordersOf = (tableId: string): OrderDoc[] => orders.filter((o) => o.tableId === tableId);
  const zones = new Map<string, PosTable[]>();
  for (const tb of tables) zones.set(tb.zone, [...(zones.get(tb.zone) ?? []), tb]);
  const zoneKeys = [...zones.keys()];
  const currentZone = zone !== null && zones.has(zone) ? zone : (zoneKeys[0] ?? '');
  const zoneName = (z: string) => z || t.tablesNoZone;

  const chooseView = (v: View) => {
    setView(v);
    try {
      globalThis.localStorage?.setItem(VIEW_KEY, v);
    } catch {
      /* storage blocked: the choice lasts for this visit */
    }
  };
  const tap = (tb: PosTable) => {
    if (ordersOf(tb.id).length > 0) return setActing(tb);
    if (binding) setOpening(tb);
  };
  const open = async (tb: PosTable, covers: number | null) => {
    if (!binding) return;
    const id = await openOrder({
      binding,
      staffId: ctx.staffId,
      channel: 'dine-in',
      tableId: tb.id,
      covers,
    });
    ctx.navigate(`/order/${id}`);
  };

  const tableCard = (tb: PosTable) => {
    const mine = ordersOf(tb.id);
    return (
      <TableCard
        key={tb.id}
        table={tb}
        orders={mine}
        status={tableStatus(mine, calling.has(tb.id))}
        minutes={minutesSeated(mine, nowMs)}
        config={config}
        canOpen={binding !== null}
        onTap={() => tap(tb)}
      />
    );
  };

  return (
    <Page title={t.tablesTitle}>
      {stale ? <Notice kind="info">{t.tableStale}</Notice> : null}
      <GuestCalls ctx={ctx} storeId={storeId} onCalls={onCalls} />
      {!binding ? <NeedsDevice ctx={ctx} /> : null}
      {tables.length === 0 ? <Notice kind="info">{t.tablesEmpty}</Notice> : null}

      {tables.length > 0 ? (
        <div className="plan-toolbar">
          {view === 'plan' ? (
            <div className="plan-zones" role="group" aria-label={t.planZones}>
              {zoneKeys.map((z) => (
                <button
                  key={z || '-'}
                  type="button"
                  className="chip"
                  aria-pressed={z === currentZone}
                  disabled={editing && z !== currentZone}
                  onClick={() => setZone(z)}
                >
                  {zoneName(z)}
                </button>
              ))}
            </div>
          ) : null}
          <div className="plan-view" role="group" aria-label={t.planView}>
            <button
              type="button"
              className="chip"
              aria-pressed={view === 'plan'}
              disabled={editing}
              onClick={() => chooseView('plan')}
            >
              {t.planViewPlan}
            </button>
            <button
              type="button"
              className="chip"
              aria-pressed={view === 'list'}
              disabled={editing}
              onClick={() => chooseView('list')}
            >
              {t.planViewList}
            </button>
          </div>
          {canManage && view === 'plan' && !editing ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setDraft(new Map());
                setEditing(true);
              }}
            >
              {t.planEdit}
            </button>
          ) : null}
        </div>
      ) : null}

      {view === 'plan' && tables.length > 0 ? (
        editing ? (
          <PlanEditor
            ctx={ctx}
            tables={zones.get(currentZone) ?? []}
            draft={draft}
            setDraft={setDraft}
            onDone={(saved) => {
              setEditing(false);
              setDraft(new Map());
              if (saved) remote.reload();
            }}
          />
        ) : (
          <section className="card admin-card plan-card" aria-label={zoneName(currentZone)}>
            <h2 className="visually-hidden">{zoneName(currentZone)}</h2>
            <PlanCanvas tables={zones.get(currentZone) ?? []} render={tableCard} />
          </section>
        )
      ) : null}

      {view === 'list'
        ? [...zones.entries()].map(([z, list]) => (
            <section key={z} className="card admin-card">
              <h2>{zoneName(z)}</h2>
              <div className="table-grid">{list.map(tableCard)}</div>
            </section>
          ))
        : null}

      {tables.length > 0 && !editing ? (
        <details className="plan-legend">
          <summary>{t.planLegend}</summary>
          <ul>
            {STATUSES.map((s) => (
              <li key={s}>
                <span className="plan-swatch" data-status={s} aria-hidden="true" />
                {statusText(t, s)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {canManage ? (
        <TableManager
          ctx={ctx}
          storeId={storeId}
          tables={tables}
          orders={orders}
          onChanged={remote.reload}
        />
      ) : null}

      {opening ? (
        <OpenTableSheet
          table={opening}
          onClose={() => setOpening(null)}
          onOpen={(covers) => open(opening, covers)}
        />
      ) : null}
      {acting ? (
        <TableSheet
          ctx={ctx}
          table={acting}
          orders={ordersOf(acting.id)}
          config={config}
          locale={locale}
          canPay={canPay && binding !== null}
          canOpen={binding !== null}
          onClose={() => setActing(null)}
          onNewBill={() => open(acting, null)}
        />
      ) : null}
    </Page>
  );
}

/** The zone drawn to scale: every table at its saved spot (or a free one), the canvas as tall as the tables need. */
function PlanCanvas({
  tables,
  render,
  boxes,
}: {
  tables: PosTable[];
  render: (tb: PosTable, box: TableBox) => ReactNode;
  boxes?: Map<string, TableBox>;
}) {
  const placed = boxes ?? layoutZone(tables.map((x) => ({ id: x.id, seats: x.seats, box: x.box })));
  const height = planHeight([...placed.values()].map(drawn));
  return (
    <div className="plan-canvas" style={{ aspectRatio: `${PLAN_W} / ${height}` }}>
      {tables.map((tb) => {
        const b = placed.get(tb.id);
        if (!b) return null;
        const d = drawn(b);
        return (
          <div
            key={tb.id}
            className="plan-slot"
            style={{
              left: `${(d.x / PLAN_W) * 100}%`,
              top: `${(d.y / height) * 100}%`,
              width: `${(d.w / PLAN_W) * 100}%`,
              height: `${(d.h / height) * 100}%`,
            }}
          >
            {render(tb, d)}
          </div>
        );
      })}
    </div>
  );
}

function Seats({ box, seats }: { box: TableBox; seats: number }) {
  return (
    <>
      {seatDots(box, seats).map((p, i) => (
        <span
          key={i}
          className="plan-seat"
          aria-hidden="true"
          style={{ left: `${(p.x / box.w) * 100}%`, top: `${(p.y / box.h) * 100}%` }}
        />
      ))}
    </>
  );
}

function TableCard({
  table,
  orders,
  status,
  minutes,
  config,
  canOpen,
  onTap,
}: {
  table: PosTable;
  orders: OrderDoc[];
  status: TableStatus;
  minutes: number | null;
  config: PosConfig;
  canOpen: boolean;
  onTap: () => void;
}) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? 'th-TH' : 'en-GB';
  const order = orders[0];
  const busy = order !== undefined;
  const covers = orders.reduce((a, o) => a + (o.covers ?? 0), 0);
  const total = orders.reduce(
    (a, o) => a + orderBill(o, billConfigFor(config, o.channel)).total,
    0,
  );
  const tag =
    status === 'call'
      ? t.planCalling
      : status === 'bill'
        ? formatTHB(total, locale)
        : busy
          ? [
              covers > 0 ? fmt(t.tillGuests, { n: covers }) : null,
              minutes !== null ? fmt(t.tillMinutes, { n: minutes }) : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : '';
  const shape = table.box?.shape ?? 'rect';
  return (
    <button
      type="button"
      className="table-card plan-table"
      data-state={busy ? 'busy' : 'free'}
      data-status={status}
      data-shape={shape}
      data-bills={orders.length > 1 || undefined}
      disabled={!busy && !canOpen}
      onClick={onTap}
    >
      {table.box ? <Seats box={drawn(table.box)} seats={table.seats} /> : null}
      <strong>{table.name}</strong>
      {tag ? <span className="plan-tag">{tag}</span> : null}
      <span className="plan-state">
        {orders.length > 1
          ? fmt(t.tablesBills, { n: orders.length })
          : busy
            ? t.tablesBusy
            : t.tablesFree}
      </span>
      <span className="plan-status">{statusText(t, status)}</span>
      {busy ? (
        <span className="tabular plan-sum">
          {fmt(t.planSum, {
            n: orders.reduce((a, o) => a + itemCount(o), 0),
            total: formatTHB(total, locale),
          })}
        </span>
      ) : (
        <span className="muted plan-seats">{fmt(t.tablesSeats, { n: table.seats })}</span>
      )}
    </button>
  );
}

/** A free table: how many guests, then straight into ordering (two taps). */
function OpenTableSheet({
  table,
  onClose,
  onOpen,
}: {
  table: PosTable;
  onClose: () => void;
  onOpen: (covers: number | null) => Promise<void>;
}) {
  const { t } = useI18n();
  const [n, setN] = useState<number | null>(Math.min(2, table.seats));
  const [error, setError] = useState<ErrorKey | null>(null);
  const { run, pending } = useAsyncAction(() => onOpen(n), { onError: setError });
  const choices = Array.from({ length: Math.max(8, Math.min(table.seats, 12)) }, (_, i) => i + 1);
  return (
    <div className="sheet-backdrop">
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={fmt(t.planOpenTitle, { name: table.name, seats: table.seats })}
      >
        <h2>{fmt(t.planOpenTitle, { name: table.name, seats: table.seats })}</h2>
        <div className="plan-pax" role="group" aria-label={t.planHowMany}>
          {choices.map((c) => (
            <button
              key={c}
              type="button"
              className="chip"
              aria-pressed={n === c}
              onClick={() => setN(c)}
            >
              {c}
            </button>
          ))}
        </div>
        {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
        <div className="actions">
          <button
            type="button"
            className="btn"
            aria-busy={pending || undefined}
            disabled={pending}
            onClick={() => void run()}
          >
            {pending ? <Spinner /> : null}
            {t.planStart}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={pending}
            onClick={() => {
              setN(null);
              void onOpen(null);
            }}
          >
            {t.planSkipCount}
          </button>
          <button type="button" className="btn btn-secondary" disabled={pending} onClick={onClose}>
            {t.menuCancel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A table with a bill: everything that can be done with it in one place, big buttons. */
function TableSheet({
  ctx,
  table,
  orders,
  config,
  locale,
  canPay,
  canOpen,
  onClose,
  onNewBill,
}: {
  ctx: PageContext;
  table: PosTable;
  orders: OrderDoc[];
  config: PosConfig;
  locale: 'th-TH' | 'en-GB';
  canPay: boolean;
  canOpen: boolean;
  onClose: () => void;
  onNewBill: () => Promise<void>;
}) {
  const { t } = useI18n();
  const online = useOnline();
  const canEdit = ctx.isOwner || ctx.permissions.includes('order.create');
  const [notes, setNotes] = useState<
    Record<string, { kind: 'success' | 'error'; text: string } | null>
  >({});
  const [cancelled, setCancelled] = useState(false);
  const onCancelled = () => setCancelled(true);
  const go = (o: OrderDoc, tool?: 'pay' | 'more') => {
    if (tool) setTillIntent(o.id, tool);
    ctx.navigate(`/order/${o.id}`);
  };
  return (
    <div className="sheet-backdrop">
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={fmt(t.planTableTitle, { name: table.name })}
      >
        <h2>{fmt(t.planTableTitle, { name: table.name })}</h2>
        {cancelled ? <Notice kind="success">{t.cancelBillDone}</Notice> : null}
        {orders.map((o) => (
          <div key={o.id} className="plan-bill">
            <p className="tabular">
              <strong>{o.number}</strong>
              {o.covers ? ` · ${fmt(t.tillGuests, { n: o.covers })}` : ''} ·{' '}
              {fmt(t.planSum, {
                n: itemCount(o),
                total: formatTHB(orderBill(o, billConfigFor(config, o.channel)).total, locale),
              })}
            </p>
            <div className="plan-actions">
              <button type="button" className="btn" onClick={() => go(o)}>
                {t.planOrderMore}
              </button>
              {canPay ? (
                <button type="button" className="btn btn-accent" onClick={() => go(o, 'pay')}>
                  {t.payButton}
                </button>
              ) : null}
              <AsyncButton
                variant="secondary"
                disabled={liveLines(o).length === 0}
                onClick={async () => {
                  setNotes((n) => ({ ...n, [o.id]: null }));
                  const r = await printBillCheck({
                    ctx,
                    order: o,
                    config,
                    tableName: table.name,
                    lang: config.defaultLang,
                  });
                  setNotes((n) => ({
                    ...n,
                    [o.id]: r.ok
                      ? { kind: 'success', text: r.pdf ? t.tillCheckPdf : t.tillCheckPrinted }
                      : { kind: 'error', text: errorText(r.error, t) },
                  }));
                }}
              >
                {t.tillPrintCheck}
              </AsyncButton>
              <button type="button" className="btn btn-secondary" onClick={() => go(o, 'more')}>
                {t.planBillTools}
              </button>
            </div>
            {notes[o.id] ? <Notice kind={notes[o.id]!.kind}>{notes[o.id]!.text}</Notice> : null}
            {canEdit ? (
              <ManagerCancelBill
                ctx={ctx}
                orderId={o.id}
                number={o.number}
                online={online}
                onDone={onCancelled}
              />
            ) : null}
          </div>
        ))}
        <div className="plan-actions">
          <TableQr ctx={ctx} table={table} />
          {canOpen ? (
            <AsyncButton variant="secondary" onClick={onNewBill}>
              {t.planNewBill}
            </AsyncButton>
          ) : null}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t.tillClose}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Arranging one zone (owner / manager, online): drag a table to where it stands, tap to pick it and change its shape, size or
 * rotation (arrow keys move it too), then save. Only changed tables are written; nothing is saved until "Save the plan".
 */
function PlanEditor({
  ctx,
  tables,
  draft,
  setDraft,
  onDone,
}: {
  ctx: PageContext;
  tables: PosTable[];
  draft: Map<string, TableBox>;
  setDraft: (m: Map<string, TableBox>) => void;
  onDone: (saved: boolean) => void;
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; x: number; y: number; box: TableBox } | null>(null);
  const base = layoutZone(tables.map((x) => ({ id: x.id, seats: x.seats, box: x.box })));
  const boxes = new Map(base);
  for (const [id, b] of draft) boxes.set(id, b);
  const sel = selected ? (boxes.get(selected) ?? null) : null;
  const selTable = tables.find((x) => x.id === selected) ?? null;

  const put = (id: string, b: TableBox) => {
    const next = new Map(draft);
    next.set(id, snapBox(b));
    setDraft(next);
  };
  const scale = () => PLAN_W / (canvas.current?.clientWidth || PLAN_W);

  const onDown = (id: string) => (e: ReactPointerEvent) => {
    setSelected(id);
    const b = boxes.get(id);
    if (!b) return;
    drag.current = { id, x: e.clientX, y: e.clientY, box: b };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const k = scale();
    const next = new Map(draft);
    next.set(d.id, {
      ...d.box,
      x: d.box.x + (e.clientX - d.x) * k,
      y: d.box.y + (e.clientY - d.y) * k,
    });
    setDraft(next);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d) {
      const b = draft.get(d.id);
      if (b) put(d.id, b);
    }
  };
  const onKey = (id: string) => (e: ReactKeyboardEvent) => {
    const b = boxes.get(id);
    if (!b) return;
    const step = e.shiftKey ? 50 : 10;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    setSelected(id);
    put(id, { ...b, x: b.x + m[0], y: b.y + m[1] });
  };

  const save = async () => {
    setError(null);
    for (const [id, b0] of draft) {
      const b = snapBox(b0);
      const { error: err } = await ctx.client
        .from('dining_tables')
        .update({
          pos_x: b.x,
          pos_y: b.y,
          width: b.w,
          height: b.h,
          shape: b.shape,
          rotation: b.rotation,
        })
        .eq('id', id);
      if (err) return setError(err.code === '42501' ? 'err_forbidden' : 'err_save_failed');
    }
    onDone(true);
  };

  return (
    <section className="card admin-card plan-card" aria-label={t.planEdit}>
      <h2>{t.planEdit}</h2>
      <p className="muted">{t.planEditHint}</p>
      <p className="visually-hidden">{t.planMoveKeys}</p>
      <div
        className="plan-editor"
        ref={canvas}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <PlanCanvas
          tables={tables}
          boxes={boxes}
          render={(tb, d) => (
            <button
              type="button"
              className="plan-table plan-edit-table"
              data-shape={boxes.get(tb.id)?.shape ?? 'rect'}
              aria-pressed={selected === tb.id}
              aria-label={fmt(t.planSelected, { name: tb.name })}
              onPointerDown={onDown(tb.id)}
              onKeyDown={onKey(tb.id)}
              onClick={() => setSelected(tb.id)}
            >
              <Seats box={d} seats={tb.seats} />
              <strong>{tb.name}</strong>
            </button>
          )}
        />
      </div>
      {sel && selTable ? (
        <div
          className="plan-tools"
          role="group"
          aria-label={fmt(t.planSelected, { name: selTable.name })}
        >
          <div className="chips" role="group" aria-label={t.planShape}>
            {SHAPES.map((s) => (
              <button
                key={s}
                type="button"
                className="chip"
                aria-pressed={sel.shape === s}
                onClick={() => put(selTable.id, { ...sel, shape: s })}
              >
                {(t as Record<string, string>)[`planShape_${s}`]}
              </button>
            ))}
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => put(selTable.id, { ...sel, w: sel.w + 20 })}
            >
              {t.planWider}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => put(selTable.id, { ...sel, w: sel.w - 20 })}
            >
              {t.planNarrower}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => put(selTable.id, { ...sel, h: sel.h + 20 })}
            >
              {t.planTaller}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => put(selTable.id, { ...sel, h: sel.h - 20 })}
            >
              {t.planShorter}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                put(selTable.id, {
                  ...sel,
                  rotation: ((sel.rotation + 90) % 360) as TableBox['rotation'],
                })
              }
            >
              {t.planRotate}
            </button>
          </div>
        </div>
      ) : null}
      {draft.size > 0 ? <Notice kind="info">{t.planUnsaved}</Notice> : null}
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      <div className="actions">
        <AsyncButton disabled={draft.size === 0} onClick={save}>
          {t.planSave}
        </AsyncButton>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            const fresh = layoutZone(tables.map((x) => ({ id: x.id, seats: x.seats, box: null })));
            setDraft(new Map(fresh));
          }}
        >
          {t.planAuto}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => onDone(false)}>
          {t.planCancelEdit}
        </button>
      </div>
    </section>
  );
}
