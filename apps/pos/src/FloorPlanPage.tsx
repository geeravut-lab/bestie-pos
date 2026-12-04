import { GuestCalls } from './GuestCalls';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatTHB,
  normalizeParty,
  partyHeads,
  itemCount,
  liveLines,
  minutesSeated,
  orderBill,
  tableStatus,
} from '@bestie/core';
import type { OrderDoc, Party, TableBox, TableShape, TableStatus } from '@bestie/core';
import { PartyChips } from './PartyChips';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { Dict, ErrorKey } from '@bestie/i18n';
import {
  AsyncButton,
  Spinner,
  dropReturn,
  keepLayerForReturn,
  takeOpenOnArrival,
  pendingReturn,
  useAsyncAction,
  useBackLayer,
} from '@bestie/ui';
import { Notice } from '@bestie/auth';
import { PlanCanvas, PlanEditor, PlanSeats, drawnBox } from '@bestie/admin-ui';
import type { PageContext } from '@bestie/auth';
import { useOnline, useOpenOrders } from '@bestie/offline';
import { billConfigFor, usePosData, usePosStore } from './posData';
import type { PosConfig, PosTable } from './posData';
import { openOrder } from './orderActions';
import { setTillIntent } from './OrderPage';
import { DeviceChoices, LoadFailed, Loading, NeedsDevice, Page, seatedText } from './PosBits';
import { ShiftOpenBar } from './ShiftPage';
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
  const [picking, setPicking] = useState<PosTable | null>(null);
  const [acting, setActing] = useState<PosTable | null>(null);
  const [editing, setEditing] = useState(false);
  // "Add or remove tables and zones" (owner report 4 Dec 2026: nobody found the card at the bottom of the page)
  const [managing, setManaging] = useState(() => takeOpenOnArrival('table-manager'));
  const openManager = useCallback(() => {
    setManaging(true);
    requestAnimationFrame(() => {
      const el = document.getElementById('table-manager');
      if (typeof el?.scrollIntoView === 'function')
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, []);
  const askedManager = useRef(managing);
  useEffect(() => {
    if (askedManager.current && canManage) openManager();
    askedManager.current = false;
  }, [canManage, openManager]);
  const [draft, setDraft] = useState<Map<string, TableBox>>(() => new Map());
  // Back from a bill opened from a table's sheet brings that sheet back (owner report 3 Dec 2026)
  const returnSeen = useRef(false);
  const loadedTables = remote.data?.tables;
  useEffect(() => {
    if (returnSeen.current || !loadedTables || orders === undefined) return;
    const asked = pendingReturn() as { table?: unknown } | null;
    if (!asked) return;
    returnSeen.current = true;
    const back = loadedTables.find((x) => x.id === asked.table);
    // the bill may have been paid or moved meanwhile: then the plan simply shows as it is
    queueMicrotask(() =>
      back && orders.some((o) => o.tableId === back.id) ? setActing(back) : dropReturn(),
    );
  }, [loadedTables, orders]);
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

  const pendingId = binding && !opening && !picking ? takePending() : null;
  const pending = pendingId ? (tables.find((x) => x.id === pendingId) ?? null) : null;
  if (pending) queueMicrotask(() => setOpening(pending));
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
    // every table answers a tap: one that is not set up as a shop device yet first asks which device it is
    if (binding) setOpening(tb);
    else setPicking(tb);
  };
  const open = async (tb: PosTable, covers: number | null, party: Party | null = null) => {
    if (!binding) return;
    const id = await openOrder({
      binding,
      staffId: ctx.staffId,
      channel: 'dine-in',
      tableId: tb.id,
      covers,
      party,
      gender: config.genderChips === true,
    });
    keepLayerForReturn({ table: tb.id });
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
        onTap={() => tap(tb)}
      />
    );
  };

  return (
    <Page title={t.tablesTitle}>
      {stale ? <Notice kind="info">{t.tableStale}</Notice> : null}
      <GuestCalls ctx={ctx} storeId={storeId} onCalls={onCalls} />
      {!binding ? <NeedsDevice ctx={ctx} /> : null}
      <ShiftOpenBar ctx={ctx} />
      {tables.length === 0 ? <Notice kind="info">{t.tablesEmpty}</Notice> : null}
      {canManage && !editing ? (
        <div className="actions">
          <button type="button" className="btn btn-secondary" onClick={openManager}>
            {t.tablesManageOpen}
          </button>
        </div>
      ) : null}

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
            things={zones.get(currentZone) ?? []}
            texts={{
              title: t.planEdit,
              hint: t.planEditHint,
              selected: t.planSelected,
              keys: t.planMoveKeys,
            }}
            shapes={SHAPES}
            rotate
            draft={draft}
            setDraft={setDraft}
            onSave={(changed) => savePlan(ctx, changed)}
            onDone={(saved) => {
              setEditing(false);
              setDraft(new Map());
              if (saved) remote.reload();
            }}
          />
        ) : (
          <section className="card admin-card plan-card" aria-label={zoneName(currentZone)}>
            <h2 className="visually-hidden">{zoneName(currentZone)}</h2>
            <PlanCanvas things={zones.get(currentZone) ?? []} render={tableCard} />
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
          open={managing}
          onOpen={() => setManaging(true)}
        />
      ) : (
        <p className="muted">{t.tablesManageWho}</p>
      )}

      {picking && storeId ? (
        <PickDeviceSheet
          ctx={ctx}
          storeId={storeId}
          table={picking}
          onClose={() => setPicking(null)}
          onPicked={() => {
            // choosing a device may bring up "Who's working?" first: remember the table and open it right after
            rememberPending(picking.id);
            setOpening(picking);
            setPicking(null);
          }}
        />
      ) : null}
      {opening ? (
        <OpenTableSheet
          table={opening}
          onClose={() => setOpening(null)}
          partyChips={config.partyChips === true}
          gender={config.genderChips === true}
          onOpen={(covers, party) => open(opening, covers, party)}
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

function TableCard({
  table,
  orders,
  status,
  minutes,
  config,
  onTap,
}: {
  table: PosTable;
  orders: OrderDoc[];
  status: TableStatus;
  minutes: number | null;
  config: PosConfig;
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
              minutes !== null ? seatedText(t, minutes) : null,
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
      onClick={onTap}
    >
      {table.box ? <PlanSeats box={drawnBox(table.box)} seats={table.seats} /> : null}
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
  partyChips,
  gender,
  onClose,
  onOpen,
}: {
  table: PosTable;
  partyChips: boolean;
  gender: boolean;
  onClose: () => void;
  onOpen: (covers: number | null, party: Party | null) => Promise<void>;
}) {
  const { t } = useI18n();
  const [n, setN] = useState<number | null>(Math.min(2, table.seats));
  // party chips stay folded away: the two-tap "how many → start" flow is unchanged unless staff open them
  const [showParty, setShowParty] = useState(false);
  const [party, setPartyState] = useState<Party | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  // the guest count follows the chips when they hold adults / children, and the chips start from the count
  const covers = party && (party.adults || party.children) ? partyHeads(party, n) : n;
  const { run, pending } = useAsyncAction(
    () => onOpen(covers, showParty ? normalizeParty(party, { gender }) : null),
    { onError: setError },
  );
  const choices = Array.from({ length: Math.max(8, Math.min(table.seats, 12)) }, (_, i) => i + 1);
  useBackLayer(true, onClose);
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
              onClick={() => {
                setN(c);
                // a new count resets the chips' adults so the two never disagree
                if (party)
                  setPartyState({ ...party, adults: Math.max(c - (party.children ?? 0), 0) });
              }}
            >
              {c}
            </button>
          ))}
        </div>
        {partyChips && !showParty ? (
          <button
            type="button"
            className="btn btn-secondary party-toggle"
            onClick={() => {
              setShowParty(true);
              setPartyState(party ?? { adults: n ?? 1 });
            }}
          >
            {t.pzMore}
          </button>
        ) : null}
        {partyChips && showParty ? (
          <PartyChips
            idPrefix={`open-${table.id}`}
            party={party}
            gender={gender}
            onChange={setPartyState}
          />
        ) : null}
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
              void onOpen(null, null);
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
  useBackLayer(true, onClose);
  const go = (o: OrderDoc, tool?: 'pay' | 'more') => {
    if (tool) setTillIntent(o.id, tool);
    keepLayerForReturn({ table: table.id });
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

/** Save the changed table positions of one zone (owner / manager, online; RLS decides who may). */
async function savePlan(
  ctx: PageContext,
  changed: Map<string, TableBox>,
): Promise<ErrorKey | null> {
  for (const [id, b] of changed) {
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
    if (err) return err.code === '42501' ? 'err_forbidden' : 'err_save_failed';
  }
  return null;
}

const PENDING_KEY = 'bestie-pending-table';
/** The table tapped while choosing this device: "Who's working?" may come in between, so it is kept for this tab only. */
function rememberPending(id: string) {
  try {
    globalThis.sessionStorage?.setItem(PENDING_KEY, id);
  } catch {
    /* storage blocked: the table is simply tapped again */
  }
}
function takePending(): string | null {
  try {
    const v = globalThis.sessionStorage?.getItem(PENDING_KEY) ?? null;
    if (v) globalThis.sessionStorage?.removeItem(PENDING_KEY);
    return v;
  } catch {
    return null;
  }
}

/**
 * A tap on a table of a phone / tablet that is not set up as a shop device yet (owner report 2 Dec 2026: free and
 * calling tables "did nothing"). Choosing the device only changes this browser, like the button on the Shop devices
 * page, so anyone who can open the floor plan may do it; then the table opens as usual.
 */
function PickDeviceSheet({
  ctx,
  storeId,
  table,
  onClose,
  onPicked,
}: {
  ctx: PageContext;
  storeId: string;
  table: PosTable;
  onClose: () => void;
  onPicked: () => void;
}) {
  const { t } = useI18n();
  useBackLayer(true, onClose);
  return (
    <div className="sheet-backdrop">
      <div className="sheet" role="dialog" aria-modal="true" aria-label={t.planPickTitle}>
        <h2>{t.planPickTitle}</h2>
        <p className="muted">{fmt(t.planPickIntro, { table: table.name })}</p>
        <DeviceChoices ctx={ctx} storeId={storeId} onPicked={onPicked} />
        <div className="plan-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t.menuCancel}
          </button>
        </div>
      </div>
    </div>
  );
}
