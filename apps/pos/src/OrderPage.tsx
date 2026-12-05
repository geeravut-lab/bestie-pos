import { useEffect, useRef, useState } from 'react';
import {
  addLine,
  addOffMenuLine,
  fixedPartsFor,
  optionDishFor,
  formatTHB,
  hasUnsent,
  isOrderOpen,
  setSeat,
  liveLines,
  localizedName,
  menuImageUrl,
  moveToTable,
  orderBill,
  removeNewLine,
  sendNew,
  setCovers,
  setParty,
  partyHeads,
  setNote,
  setQuantity,
  parsePassScan,
  resolveScan,
  buildSections,
  minutesSeated,
  searchMenu,
  validateSelection,
  voidSentLine,
} from '@bestie/core';
import type {
  Channel,
  LineDoc,
  OrderDoc,
  OrderGroupInput,
  OrderItemInput,
  RoundingRule,
  Satang,
  TillCategory,
} from '@bestie/core';
import type { Item, Menu } from '@bestie/admin-ui';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { Dict, ErrorKey } from '@bestie/i18n';
import { AsyncButton, ScanButton, useBackLayer } from '@bestie/ui';
import {
  BarButton,
  ItemRows,
  SearchResults,
  TillDrawer,
  TillIcon,
  TillTile,
  tileTone,
  useScannerWedge,
  useSwipeRemove,
} from './Till';
import type { TillTool } from './Till';
import { printBillCheck } from './checkPrint';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import {
  isPractice,
  useOnline,
  useOpenOrders,
  useOpenShift,
  useOrder,
  useOutboxCounts,
  usePractice,
} from '@bestie/offline';
import { DishRateStaff } from './DishRateStaff';
import { NoteTranslate } from './NoteTranslate';
import { PartyChips } from './PartyChips';
import { useOpenStays } from './useOpenStays';
import { billConfigFor, usePosData } from './posData';
import type { PosTable } from './posData';
import { changeOrder, mergeBills, payCash, splitBill } from './orderActions';
import { SplitSheet } from './SplitSheet';
import { LoadFailed, Loading, Page, seatedText } from './PosBits';
import { ModifierSheet } from './ModifierSheet';
import { ManagerVoid } from './ManagerVoid';
import { OrderCustomer } from './OrderCustomer';
import { OrderDelivery, useDeliveryBill } from './OrderDelivery';
import { OrderPromo, useOrderExtras } from './OrderPromo';
import { OrderDiscount } from './OrderDiscount';
import { OrderComp } from './OrderComp';
import { OrderStamps } from './OrderStamps';
import { DisplayFeed } from './customerDisplay';
import { OffMenuForm } from './OffMenuForm';
import type { DisplayMsg } from './customerDisplay';
import { PaySheet } from './PaySheet';
import { useSplitInfo } from './useSplitInfo';
import {
  cancelOnlinePayment,
  chargeOrderToRoom,
  chargePartToRoom,
  closeDeliveryOrder,
  closeSplitPayment,
  findLiveAttempt,
  finishOnlinePayment,
  readAttempt,
  startOnlinePayment,
} from './onlinePay';
import type { OnlinePay } from './onlinePay';
import { usePosStore } from './posData';
import { latestTicketLines, printTickets, ticketPrinters } from './printing/kitchenPrint';

const OTHER = '__other';
const VIEW_KEY = 'bestie-till-view';
/** A phone-sized screen (the same width at which the floor plan starts as a list). */
const narrowScreen = () => globalThis.matchMedia?.('(max-width: 599px)').matches === true;
const INTENT_KEY = 'bestie-till-intent';
/** What the floor plan asked this screen to open first (pay, the bill tools), read once. */
function takeIntent(orderId: string): 'pay' | 'more' | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(INTENT_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { orderId?: string; tool?: string };
    if (v.orderId !== orderId) return null;
    globalThis.sessionStorage?.removeItem(INTENT_KEY);
    return v.tool === 'pay' || v.tool === 'more' ? v.tool : null;
  } catch {
    return null;
  }
}
/** The floor plan's table sheet: open this bill and go straight to paying / the bill tools. */
export function setTillIntent(orderId: string, tool: 'pay' | 'more') {
  try {
    globalThis.sessionStorage?.setItem(INTENT_KEY, JSON.stringify({ orderId, tool }));
  } catch {
    /* storage blocked: the bill simply opens on the menu */
  }
}

const channelText = (t: Dict, c: Channel): string =>
  (t as Record<string, string>)[`channel_${c.replace('-', '_')}`] ?? c;

const groupInput = (menu: Menu, id: string): OrderGroupInput | null => {
  const g = menu.groups.find((x) => x.id === id);
  if (!g) return null;
  return {
    id: g.id,
    name: g.name,
    min: g.min_select,
    max: g.max_select,
    options: menu.opts
      .filter((o) => o.group_id === g.id && o.active)
      .map((o) => ({
        id: o.id,
        name: o.name,
        priceDelta: o.price_delta,
        channelDelta: o.channel_delta as Partial<Record<Channel, number>>,
        dish: optionDishFor(o.id, menu.sets, menu.items),
      })),
  };
};
const itemInput = (i: Item, menu?: Menu): OrderItemInput => {
  // a set menu carries its dishes, so the kitchen / bar tickets this tablet prints already show them
  const parts = fixedPartsFor(i.id, menu?.sets, menu?.items ?? []);
  return {
    id: i.id,
    name: i.name,
    prices: i.prices,
    station: i.station,
    ...(parts.length > 0 ? { parts } : {}),
  };
};

/** The bill of one table / counter order: tap the menu to add, send to the kitchen, change before it is sent. */
export function OrderPage({ ctx, orderId }: { ctx: PageContext; orderId: string }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const order = useOrder(orderId);
  const remote = usePosData(ctx, order?.storeId ?? null);
  const extras = useOrderExtras(ctx, order?.storeId ?? '');
  const openOrders = useOpenOrders(order?.storeId ?? null);
  const { pending } = useOutboxCounts();
  const netUp = useOnline();
  const [ticketNote, setTicketNote] = useState<{
    kind: 'info' | 'error' | 'success';
    text: string;
  } | null>(null);
  const [cat, setCat] = useState('');
  // '' = every section; OTHER = the categories that have no section
  const [section, setSection] = useState('');
  const [tool, setTool] = useState<TillTool>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  // the bill slides over the menu only in portrait / narrow screens; there Back closes it instead of leaving the bill
  const [panelIsSheet, setPanelIsSheet] = useState(
    () => !globalThis.matchMedia?.('(orientation: landscape) and (min-width: 900px)').matches,
  );
  useEffect(() => {
    const mq = globalThis.matchMedia?.('(orientation: landscape) and (min-width: 900px)');
    if (!mq) return;
    const on = () => setPanelIsSheet(!mq.matches);
    // older Safari (and test doubles) only have the deprecated addListener
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', on);
      return () => mq.removeEventListener('change', on);
    }
    mq.addListener?.(on);
    return () => mq.removeListener?.(on);
  }, []);
  useBackLayer(panelOpen && panelIsSheet, () => setPanelOpen(false));
  const [checkNote, setCheckNote] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );
  const [printingCheck, setPrintingCheck] = useState(false);
  // tiles (restaurants, cafés) or a list (retail: most items have a barcode); remembered per device once chosen
  const [viewChoice, setViewChoice] = useState<'tiles' | 'list' | null>(() => {
    try {
      const v = globalThis.localStorage?.getItem(VIEW_KEY);
      return v === 'tiles' || v === 'list' ? v : null;
    } catch {
      return null;
    }
  });
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const i = setInterval(() => setNowMs(Date.now()), 60_000); // minutes seated + category schedules
    return () => clearInterval(i);
  }, []);

  const [scan, setScan] = useState('');
  const [scanNote, setScanNote] = useState<{ kind: 'info' | 'success'; text: string } | null>(null);
  // a handheld scanner's answer also shows above the bottom row (the search drawer is closed then); it fades after 6 s
  const [wedgeToast, setWedgeToast] = useState(false);
  useEffect(() => {
    if (!wedgeToast || !scanNote) return;
    const id = window.setTimeout(() => setWedgeToast(false), 6000);
    return () => window.clearTimeout(id);
  }, [wedgeToast, scanNote]);
  const scanBox = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState<{ item: Item; groups: OrderGroupInput[] } | null>(null);
  const [paying, setPaying] = useState(false);
  const practice = usePractice();
  // PromptPay / card shares already paid and held on this bill (the bill is locked until it closes or a manager releases them)
  const [heldTotal, setHeldTotal] = useState(0);
  // ...and whether all of it is a DEPOSIT taken before the visit (that does not lock the bill, and "give up" is not for it)
  const [heldDeposit, setHeldDeposit] = useState(false);
  useEffect(() => {
    if (!paying) return;
    let alive = true;
    void (async () => {
      try {
        const r = await ctx.client
          .from('order_partial_payments')
          .select('amount, kind')
          .eq('order_id', orderId)
          .eq('status', 'held');
        if (alive && !r.error && Array.isArray(r.data)) {
          const rows = r.data as { amount: number; kind?: string }[];
          setHeldTotal(rows.reduce((a, x) => a + Number(x.amount), 0));
          setHeldDeposit(rows.length > 0 && rows.every((x) => x.kind === 'deposit'));
        }
      } catch {
        /* offline: the pay sheet then opens as for a bill with nothing held, and the server refuses anything that does not add up */
      }
    })();
    return () => {
      alive = false;
    };
  }, [paying, ctx.client, orderId]);
  const splitInfo = useSplitInfo(ctx, orderId, netUp, paying);
  const roomStays = useOpenStays(ctx, paying && netUp);
  const deliveryOn =
    order?.channel === 'delivery' && (ctx.isModuleOn?.('delivery') ?? false) && netUp;
  const deliveryBill = useDeliveryBill(ctx, orderId, deliveryOn);
  const [splitting, setSplitting] = useState(false);
  const [mergeInto, setMergeInto] = useState('');
  const { binding } = usePosStore(ctx);
  const shift = useOpenShift(binding?.deviceId ?? null);
  const [error, setError] = useState<ErrorKey | null>(null);
  // the floor plan may ask to open straight on paying / the bill tools (read once per bill)
  const [intentFor, setIntentFor] = useState<string | null>(null);
  useEffect(() => {
    if (!order || intentFor === order.id) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads a one-time hand-over from the floor plan (sessionStorage)
    setIntentFor(order.id);
    const it = takeIntent(order.id);
    if (it === 'more') setTool('more');
    else if (it === 'pay') setPaying(true);
  }, [order, intentFor]);

  if (order === undefined || (order && (openOrders === undefined || remote.status === 'loading')))
    return <Loading />;
  if (order === null)
    return (
      <Page title={t.ordersTitle}>
        <Notice kind="error">{t.orderNotFound}</Notice>
        <AsyncButton variant="secondary" onClick={() => ctx.navigate('/orders')}>
          {t.ordersTitle}
        </AsyncButton>
      </Page>
    );
  if (remote.status === 'error' || !remote.data || openOrders === undefined)
    return <LoadFailed onRetry={remote.reload} />;

  const { menu, tables, config, stale } = remote.data;
  const open = isOrderOpen(order);
  const canEdit = open && (ctx.isOwner || ctx.permissions.includes('order.create'));
  const canVoid = open && (ctx.isOwner || ctx.permissions.includes('order.void'));
  // a dish that is not on the menu needs the right to set a price (the database checks it again)
  const canOffMenu = canEdit && (ctx.isOwner || ctx.permissions.includes('price.override'));
  const canPay =
    open && (ctx.isOwner || ctx.permissions.includes('payment.take')) && binding !== null;
  const bill = orderBill(order, billConfigFor(config, order.channel));
  const tableName = tables.find((x) => x.id === order.tableId)?.name;
  const displayMsg: DisplayMsg =
    !open && order.receipt
      ? { kind: 'thanks', number: order.number, total: bill.total }
      : {
          kind: 'bill',
          number: order.number,
          lines: order.lines
            .filter((l) => l.status !== 'void')
            .map((l) => ({ name: l.name, qty: l.quantity, amount: l.unitPrice * l.quantity })),
          total: bill.total,
          pointsDiscount: bill.pointsDiscount,
        };
  const openDisplay = () => {
    globalThis.open?.('/display', 'bestie-display', 'popup,width=960,height=720');
  };
  const takenTables = new Set(openOrders.filter((o) => o.id !== order.id).map((o) => o.tableId));
  const freeTables: PosTable[] = tables.filter(
    (x) => !takenTables.has(x.id) && x.id !== order.tableId,
  );

  const siblings = openOrders.filter(
    (o) => o.id !== order.id && o.tableId !== null && o.tableId === order.tableId,
  );
  const mergeCandidates = openOrders.filter(
    (o) => o.id !== order.id && o.storeId === order.storeId,
  );
  const lineCount = liveLines(order).reduce((a, l) => a + l.quantity, 0);

  /** Print the kitchen / bar tickets for these lines on the shop's ticket printers. Never blocks the order; says what happened. */
  const printLines = async (o: OrderDoc, lines: LineDoc[], quiet: boolean) => {
    if (lines.length === 0) return;
    if (isPractice()) return; // practice: the kitchen must never get a paper ticket for a pretend bill
    const printers = await ticketPrinters(ctx.client, o.storeId);
    if (printers.length === 0) {
      if (!quiet) setTicketNote({ kind: 'info', text: t.ticketNoPrinter });
      return;
    }
    const results = await printTickets({
      order: o,
      lines,
      printers,
      tableName: tables.find((x) => x.id === o.tableId)?.name ?? null,
    });
    const failed = results.filter((r) => !r.ok);
    if (failed.length > 0)
      setTicketNote({
        kind: 'error',
        text: failed.map((r) => fmt(t.ticketFailed, { name: r.printer.name })).join(' '),
      });
    else if (results.length > 0 && !quiet)
      setTicketNote({ kind: 'success', text: t.ticketPrinted });
    else setTicketNote(null);
  };
  const printLatest = async (quiet: boolean) => {
    setTicketNote(null);
    await printLines(order, latestTicketLines(order), quiet);
  };
  const sendToKitchen = async () => {
    setError(null);
    setTicketNote(null);
    let sent: LineDoc[] = [];
    const err = await changeOrder(order.id, (o) => {
      const r = sendNew(o, Date.now());
      sent = r.sent;
      return r.order;
    });
    if (err) return setError(err);
    await printLines(order, sent, true);
  };

  const apply = async (fn: (o: OrderDoc) => OrderDoc) => {
    setError(null);
    const err = await changeOrder(order.id, fn);
    if (err) setError(err);
  };

  const addItem = (item: Item) => {
    const groups = item.modifier_group_ids
      .map((id) => groupInput(menu, id))
      .filter((g): g is OrderGroupInput => g !== null);
    if (groups.some((g) => g.options.length > 0)) return setPicking({ item, groups });
    return apply((o) =>
      addLine(o, {
        lineId: crypto.randomUUID(),
        item: itemInput(item, menu),
        groups,
        selected: [],
        quantity: 1,
        staffId: ctx.staffId,
      }),
    );
  };

  // A barcode scanner types the code and presses Enter; the same box works for typing a code by hand. Works offline (the cached menu).
  const doScan = async (typed?: string) => {
    if (typed === undefined) setWedgeToast(false);
    const code = (typed ?? scan).trim();
    setScan('');
    setScanNote(null);
    // what was read stays visible: a success says it in the note (the box is emptied for the next scan), anything else
    // keeps the code in the box, selected, so the person sees it and the next scan replaces it (owner report 5 Dec 2026)
    const keep = () => {
      setScan(code);
      requestAnimationFrame(() => scanBox.current?.select());
    };
    // A Tourist Pass QR / code is not a product: hand it to the customer panel (online; it finds or makes the member and puts it on the bill).
    if (parsePassScan(code)) {
      window.dispatchEvent(new CustomEvent('bestie:pass-code', { detail: parsePassScan(code) }));
      scanBox.current?.focus();
      return;
    }
    const r = resolveScan(menu, code);
    if (r.kind === 'not_found') {
      // not a code: the search box also takes a name; one match is added, several are listed to tap
      const found = searchMenu(
        menu.items.filter((i) => cats.some((c) => c.id === i.category_id) && i.available),
        code,
      );
      if (found.length === 1 && found[0]) {
        setScan(code);
        await addItem(found[0]);
        setScanNote({
          kind: 'success',
          text: fmt(t.tillSearchAdded, { name: localizedName(found[0].name, lang) }),
        });
      } else if (found.length > 1) {
        setScan(code);
        setScanNote({ kind: 'info', text: t.tillSearchPick });
      } else {
        keep();
        setScanNote({ kind: 'info', text: fmt(t.scanNotFound, { code }) });
      }
    } else if (r.kind === 'sold_out') {
      keep();
      setScanNote({ kind: 'info', text: fmt(t.scanSoldOut, { code }) });
    } else if (r.kind === 'ambiguous') {
      keep();
      setScanNote({ kind: 'info', text: fmt(t.scanAmbiguous, { code }) });
    } else {
      const item = menu.items.find((i) => i.id === r.itemId);
      if (item) {
        const groups = item.modifier_group_ids
          .map((id) => groupInput(menu, id))
          .filter((g): g is OrderGroupInput => g !== null);
        const selected = r.optionId ? [r.optionId] : [];
        if (validateSelection(groups, selected).length > 0) {
          setPicking({ item, groups }); // other choices are still needed: the person finishes on the sheet
        } else {
          await apply((o) =>
            addLine(o, {
              lineId: crypto.randomUUID(),
              item: itemInput(item, menu),
              groups,
              selected,
              quantity: 1,
              staffId: ctx.staffId,
            }),
          );
          setScanNote({
            kind: 'success',
            text: fmt(t.scanAdded, { name: localizedName(item.name, lang), code }),
          });
        }
      }
    }
    scanBox.current?.focus();
  };

  const cats = menu.cats.filter((c) => c.active);
  /** Print the bill (check) for the guests and mark the table "waiting to pay" on the floor plan. */
  const printCheck = async () => {
    setCheckNote(null);
    setPrintingCheck(true);
    const r = await printBillCheck({
      ctx,
      order,
      config,
      tableName: tableName ?? null,
      lang: config.defaultLang,
    });
    setPrintingCheck(false);
    setCheckNote(
      r.ok
        ? { kind: 'success', text: r.pdf ? t.tillCheckPdf : t.tillCheckPrinted }
        : { kind: 'error', text: errorText(r.error, t) },
    );
  };

  const visibleCats: TillCategory[] = cats.map((c) => ({
    id: c.id,
    name: c.name,
    section: c.section ?? null,
    schedule: c.schedule ?? null,
  }));
  const sections = buildSections(visibleCats, nowMs);
  const twoLevel = sections.length > 1 || (sections[0]?.label ?? null) !== null;
  const activeSection = sections.find((x) => (x.key || OTHER) === section) ?? null;
  const catIdsShown = new Set(
    activeSection ? activeSection.categoryIds : sections.flatMap((x) => x.categoryIds),
  );
  const catRow = cats.filter((c) => catIdsShown.has(c.id));
  const tiles = menu.items.filter(
    (i) => catIdsShown.has(i.category_id) && (cat === '' || i.category_id === cat),
  );
  const inBill = new Map<string, number>();
  for (const l of liveLines(order))
    if (l.itemId) inBill.set(l.itemId, (inBill.get(l.itemId) ?? 0) + l.quantity);
  const unsent = order.lines.filter((l) => l.status === 'new').reduce((a, l) => a + l.quantity, 0);
  const catPic = (catId: string) => {
    const it = menu.items.find((i) => i.category_id === catId && i.image_v);
    return it ? menuImageUrl(it.id, it.image_v) : null;
  };
  const optionsOf = (i: Item) =>
    i.modifier_group_ids.some((id) => menu.opts.some((o) => o.group_id === id && o.active));
  const seated = minutesSeated([order], nowMs);
  const where = tableName
    ? fmt(t.orderAtTable, { name: tableName })
    : channelText(t, order.channel);
  const close = () => setTool(null);
  const withCode = menu.items.filter((i) => i.barcode).length;
  const listView = viewChoice
    ? viewChoice === 'list'
    : // a phone (photo left, name right: easier to read and tap than two narrow tiles, owner order 3 Dec) or a shop that
      // sells mostly scanned products (retail): 10+ items, 4 out of 5 with a barcode
      narrowScreen() || (menu.items.length >= 10 && withCode * 5 >= menu.items.length * 4);
  const chooseView = (v: 'tiles' | 'list') => {
    setViewChoice(v);
    try {
      globalThis.localStorage?.setItem(VIEW_KEY, v);
    } catch {
      /* storage blocked: the choice lasts for this visit */
    }
  };
  const catName = (id: string) => {
    const c = cats.find((x) => x.id === id);
    return c ? localizedName(c.name, lang) : '';
  };
  const backTo = order.tableId ? '/tables' : '/orders';

  const newLines = order.lines.filter((l) => l.status === 'new');
  const sentLines = order.lines.filter((l) => l.status !== 'new' && l.status !== 'void');
  const baseNameOf = (l: LineDoc) => {
    const b = l.offMenuBase ? menu.items.find((i) => i.id === l.offMenuBase?.itemId) : undefined;
    return b ? localizedName(b.name, lang) : null;
  };
  const lineRow = (l: LineDoc) => (
    <LineRow
      key={l.id}
      line={l}
      locale={locale}
      canEdit={canEdit}
      canVoid={canVoid}
      mgrVoid={open && !canVoid && canEdit ? { ctx, orderId: order.id, online: netUp } : null}
      apply={apply}
      seatsOn={canEdit}
      translate={{ ctx, storeId: order.storeId }}
      baseName={baseNameOf(l)}
    />
  );

  /**
   * The three buttons staff use most, in the words Thai tills use (owner order 3 Dec, round 1): park the bill (leave it
   * open and go back), send the new lines, and charge — the charge button shows the amount. The same row sits at the
   * bottom of the screen in portrait and at the foot of the bill column in landscape.
   */
  const actionRow = (cls: string) => (
    <div
      className={cls}
      data-n={(open ? 1 : 0) + (canEdit ? 1 : 0) + (canPay || (!open && order.receipt) ? 1 : 0)}
    >
      {open ? (
        <AsyncButton variant="secondary" className="till-park" onClick={() => ctx.navigate(backTo)}>
          {t.tillPark}
        </AsyncButton>
      ) : null}
      {canEdit ? (
        <AsyncButton
          variant={hasUnsent(order) ? 'primary' : 'secondary'}
          className="till-send"
          disabled={!hasUnsent(order)}
          onClick={sendToKitchen}
        >
          {hasUnsent(order) ? (
            fmt(t.tillQuickSend, { n: unsent })
          ) : (
            <span className="till-send-none">
              <span>{t.tillSendNone1}</span> <span>{t.tillSendNone2}</span>
            </span>
          )}
        </AsyncButton>
      ) : null}
      {!open && order.receipt ? (
        <AsyncButton onClick={() => ctx.navigate(`/receipt/${order.id}`)}>
          {t.payViewReceipt}
        </AsyncButton>
      ) : null}
      {canPay ? (
        <AsyncButton
          className="btn-accent till-charge"
          disabled={liveLines(order).length === 0 || bill.total === 0}
          onClick={() => setPaying(true)}
        >
          <span>{t.payButton}</span>{' '}
          <span className="tabular">{formatTHB(bill.total, locale)}</span>
        </AsyncButton>
      ) : null}
    </div>
  );

  return (
    <div className="till" data-panel={panelOpen ? 'open' : 'closed'}>
      <DisplayFeed msg={displayMsg} />
      {canEdit ? (
        <ScannerWedge
          onCode={(c) => {
            setWedgeToast(true);
            void doScan(c);
          }}
        />
      ) : null}
      <header className="till-bar">
        <BarButton
          icon="back"
          label={order.tableId ? t.tillBackTables : t.tillBackOrders}
          onClick={() => ctx.navigate(backTo)}
        />
        <h1 className="till-chip">
          <span className="till-chip-main">{where}</span>
          <span className="till-chip-sub">
            {order.number}
            {order.covers ? ` · ${fmt(t.tillGuests, { n: order.covers })}` : ''}
            {seated !== null && open ? ` · ${seatedText(t, seated)}` : ''}
            {pending > 0 ? ` · ${t.orderWaitingSync}` : ''}
          </span>
        </h1>
        <div className="till-icons">
          <BarButton icon="search" label={t.tillSearch} onClick={() => setTool('search')} />
          <BarButton icon="person" label={t.tillCustomer} onClick={() => setTool('customer')} />
          {canEdit ? (
            <BarButton icon="tag" label={t.tillDiscount} onClick={() => setTool('discount')} />
          ) : null}
          {open ? (
            <BarButton
              icon="print"
              label={t.tillPrintCheck}
              disabled={liveLines(order).length === 0 || printingCheck}
              onClick={() => void printCheck()}
            />
          ) : null}
          <BarButton icon="more" label={t.tillMore} onClick={() => setTool('more')} />
        </div>
      </header>

      {stale || !open || !canEdit || error || checkNote || practice ? (
        <div className="till-notes">
          {practice ? <Notice kind="info">{t.practiceOrder}</Notice> : null}
          {stale ? <Notice kind="info">{t.orderStale}</Notice> : null}
          {!open ? (
            <Notice kind="info">{t.orderClosed}</Notice>
          ) : !canEdit ? (
            <Notice kind="info">{t.orderReadOnly}</Notice>
          ) : null}
          {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
          {checkNote ? <Notice kind={checkNote.kind}>{checkNote.text}</Notice> : null}
        </div>
      ) : null}

      <div className="till-tabsrow">
        <div
          className="till-tabs"
          role="group"
          aria-label={twoLevel ? t.tillSections : t.tillCategories}
        >
          <button
            type="button"
            className="till-tab"
            aria-pressed={twoLevel ? section === '' : cat === ''}
            onClick={() => {
              setSection('');
              setCat('');
            }}
          >
            {t.menuAll}
          </button>
          {twoLevel
            ? sections.map((x) => (
                <button
                  key={x.key || '-'}
                  type="button"
                  className="till-tab"
                  aria-pressed={section === (x.key || OTHER)}
                  onClick={() => {
                    setSection(x.key || OTHER);
                    setCat('');
                  }}
                >
                  {x.label ? localizedName(x.label, lang) : t.tillOther}
                </button>
              ))
            : catRow.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="till-tab"
                  aria-pressed={cat === c.id}
                  onClick={() => setCat(c.id)}
                >
                  {localizedName(c.name, lang)}
                </button>
              ))}
        </div>
        <button
          type="button"
          className="till-count"
          aria-expanded={panelOpen}
          aria-label={fmt(t.tillCountOpen, { n: lineCount })}
          onClick={() => setPanelOpen((v) => !v)}
        >
          <span className="till-count-label">{t.tillCount}</span>
          <span className="till-count-n tabular">{lineCount}</span>
          {unsent > 0 ? (
            <span className="till-count-sub">{fmt(t.tillUnsent, { n: unsent })}</span>
          ) : null}
        </button>
      </div>
      {twoLevel ? (
        <div className="till-cats" role="group" aria-label={t.tillCategories}>
          {catRow.map((c) => {
            const pic = catPic(c.id);
            return (
              <button
                key={c.id}
                type="button"
                className="till-cat"
                aria-pressed={cat === c.id}
                onClick={() => setCat(cat === c.id ? '' : c.id)}
              >
                <span className="till-cat-pic" data-tone={pic ? undefined : tileTone(c.id)}>
                  {pic ? <img src={pic} alt="" loading="lazy" /> : null}
                </span>
                <span className="till-cat-name">{localizedName(c.name, lang)}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="till-main">
        {listView ? (
          <section className="till-list" aria-label={t.orderItems}>
            <ItemRows
              items={tiles}
              channel={order.channel}
              catName={catName}
              canEdit={canEdit}
              inBill={(id) => inBill.get(id) ?? 0}
              onAdd={(i) => void addItem(i)}
            />
          </section>
        ) : (
          <section className="till-grid" aria-label={t.orderItems}>
            {tiles.map((i) => (
              <TillTile
                key={i.id}
                item={i}
                channel={order.channel}
                inBill={inBill.get(i.id) ?? 0}
                hasOptions={optionsOf(i)}
                disabled={!canEdit || !i.available}
                onAdd={() => void addItem(i)}
              />
            ))}
          </section>
        )}

        <aside className="till-panel" aria-label={t.orderLines}>
          <div className="till-panel-head">
            <h2>{fmt(t.tillLinesTitle, { name: tableName ?? order.number })}</h2>
            <button
              type="button"
              className="till-iconbtn till-iconbtn-light till-panel-close"
              aria-label={`${t.tillClose} ${t.orderLines}`}
              onClick={() => setPanelOpen(false)}
            >
              <TillIcon name="close" />
            </button>
          </div>
          <div className="till-panel-body">
            {canEdit && extras ? (
              <OrderPromo order={order} menu={menu} extras={extras} apply={apply} onAdd={addItem} />
            ) : null}
            {order.lines.every((l) => l.status === 'void') ? (
              <p className="muted">{t.orderEmpty}</p>
            ) : null}
            {newLines.length > 0 ? (
              <>
                <h3 className="till-group">{t.tillGroupNew}</h3>
                {canEdit ? <p className="till-swipe-hint">{t.tillSwipeHint}</p> : null}
                <ul className="till-lines">{newLines.map(lineRow)}</ul>
              </>
            ) : null}
            {sentLines.length > 0 ? (
              <>
                <h3 className="till-group">{t.tillGroupSent}</h3>
                <ul className="till-lines">{sentLines.map(lineRow)}</ul>
              </>
            ) : null}
            {ticketNote ? <Notice kind={ticketNote.kind}>{ticketNote.text}</Notice> : null}
          </div>
          <div className="till-panel-foot">
            <dl className="preview-list tabular">
              <div>
                <dt>{t.previewSubtotal}</dt>
                <dd>{formatTHB(bill.discountedSubtotal + bill.pointsDiscount, locale)}</dd>
              </div>
              {bill.pointsDiscount > 0 ? (
                <div>
                  <dt>{t.previewPoints}</dt>
                  <dd>−{formatTHB(bill.pointsDiscount, locale)}</dd>
                </div>
              ) : null}
              {bill.serviceCharge > 0 ? (
                <div>
                  <dt>{t.previewService}</dt>
                  <dd>{formatTHB(bill.serviceCharge, locale)}</dd>
                </div>
              ) : null}
              {bill.vat > 0 ? (
                <div>
                  <dt>{t.previewVat}</dt>
                  <dd>{formatTHB(bill.vat, locale)}</dd>
                </div>
              ) : null}
              <div className="till-total">
                <dt>
                  <strong>{t.previewTotal}</strong>
                </dt>
                <dd>
                  <strong>{formatTHB(bill.total, locale)}</strong>
                </dd>
              </div>
            </dl>
          </div>
        </aside>
      </div>

      {scanNote && wedgeToast && tool !== 'search' ? (
        // a handheld scanner works with the search closed: its answer (item + code, or the code not found) shows here,
        // above the bottom row, so a scan is never silent (5 Dec 2026)
        <div className="till-scan-toast">
          <Notice kind={scanNote.kind}>{scanNote.text}</Notice>
        </div>
      ) : null}
      {actionRow('till-paybar')}

      <TillDrawer open={tool === 'search'} title={t.tillSearch} onClose={close} wide>
        <form className="form-row" onSubmit={(e) => e.preventDefault()}>
          <label className="label" htmlFor="order-scan">
            {t.tillSearchLabel}
          </label>
          <input
            id="order-scan"
            ref={scanBox}
            className="field till-search-field"
            type="search"
            autoComplete="off"
            enterKeyHint="search"
            maxLength={60}
            value={scan}
            onChange={(e) => {
              setScan(e.target.value);
              setScanNote(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && scan.trim() !== '') {
                e.preventDefault();
                void doScan();
              }
            }}
          />
          {scanNote ? <Notice kind={scanNote.kind}>{scanNote.text}</Notice> : null}
          {canEdit ? (
            <ScanButton
              field={t.scanLabel}
              continuous
              onCode={(c) => {
                setWedgeToast(false);
                return doScan(c);
              }}
            />
          ) : null}
        </form>
        <SearchResults
          items={menu.items.filter((i) => cats.some((c) => c.id === i.category_id))}
          query={scan}
          channel={order.channel}
          catName={catName}
          canEdit={canEdit}
          onAdd={(i) => {
            void addItem(i);
            setScanNote({
              kind: 'success',
              text: fmt(t.tillSearchAdded, { name: localizedName(i.name, lang) }),
            });
          }}
        />
      </TillDrawer>

      <TillDrawer open={tool === 'customer'} title={t.tillCustomer} onClose={close}>
        <OrderCustomer ctx={ctx} orderId={order.id} open={open} online={netUp} />
        {open && canEdit && (ctx.isModuleOn?.('stamps') ?? false) ? (
          <OrderStamps ctx={ctx} orderId={order.id} storeId={order.storeId} online={netUp} />
        ) : null}
      </TillDrawer>

      {open && canEdit ? (
        <TillDrawer open={tool === 'discount'} title={t.tillDiscount} onClose={close}>
          <OrderDiscount ctx={ctx} orderId={order.id} storeId={order.storeId} online={netUp} />
        </TillDrawer>
      ) : null}

      <TillDrawer open={tool === 'more'} title={t.tillMore} onClose={close}>
        <div className="chips" role="group" aria-label={t.tillView}>
          <button
            type="button"
            className="chip"
            aria-pressed={!listView}
            onClick={() => chooseView('tiles')}
          >
            {t.tillViewTiles}
          </button>
          <button
            type="button"
            className="chip"
            aria-pressed={listView}
            onClick={() => chooseView('list')}
          >
            {t.tillViewList}
          </button>
        </div>
        {siblings.length > 0 ? (
          <div className="chips" role="group" aria-label={t.splitSiblings}>
            {siblings.map((o) => (
              <button
                key={o.id}
                type="button"
                className="chip"
                onClick={() => ctx.navigate(`/order/${o.id}`)}
              >
                {o.number}
              </button>
            ))}
          </div>
        ) : null}
        {order.channel === 'delivery' &&
        (ctx.isModuleOn?.('delivery') ?? false) &&
        deliveryBill.data ? (
          <OrderDelivery
            key={`${deliveryBill.data.info.platformId}|${deliveryBill.data.info.ref}`}
            ctx={ctx}
            orderId={order.id}
            bill={deliveryBill.data}
            reload={deliveryBill.reload}
            online={netUp}
          />
        ) : null}
        <div className="actions no-print">
          <button type="button" className="btn btn-secondary" onClick={() => openDisplay()}>
            {t.cdOpen}
          </button>
          {open ? (
            <AsyncButton
              variant="secondary"
              disabled={liveLines(order).length === 0}
              onClick={printCheck}
            >
              {t.tillPrintCheck}
            </AsyncButton>
          ) : null}
        </div>
        {canEdit && canPay && binding ? (
          <OrderComp
            ctx={ctx}
            orderId={order.id}
            storeId={order.storeId}
            online={netUp}
            onComped={async () => {
              // the bill is now worth 0: close it through the normal cash closing with nothing to pay
              const err = await payCash({
                orderId: order.id,
                tendered: 0,
                binding,
                billConfig: billConfigFor(config, order.channel),
                roundingRule: config.cashRounding,
                seller: {
                  sellerName: config.sellerName,
                  sellerTaxId: config.sellerTaxId,
                  branchCode: config.branchCode,
                  vatRegistered: config.vatRegistered,
                },
                staffId: ctx.staffId,
                staffName: ctx.staffName,
                lang: config.defaultLang,
              });
              if (!err) ctx.navigate(`/receipt/${order.id}`);
              return err;
            }}
          />
        ) : null}
        {canEdit ? (
          // with price.override the dish goes on the bill here (works offline); otherwise a manager's PIN, checked by the server
          <OffMenuForm
            ctx={ctx}
            storeId={order.storeId}
            orderId={order.id}
            online={netUp}
            canOverride={canOffMenu}
            menu={menu.items}
            onAdd={async (p) => {
              await apply((o) =>
                addOffMenuLine(o, { lineId: crypto.randomUUID(), ...p, staffId: ctx.staffId }),
              );
              close();
            }}
            onAdded={close}
          />
        ) : null}
        {canEdit ? (
          <>
            {latestTicketLines(order).length > 0 ? (
              <AsyncButton variant="secondary" onClick={() => printLatest(false)}>
                {t.ticketReprint}
              </AsyncButton>
            ) : null}
            {lineCount >= 2 ? (
              <AsyncButton variant="secondary" onClick={() => setSplitting(true)}>
                {t.splitButton}
              </AsyncButton>
            ) : null}
            {mergeCandidates.length > 0 && lineCount >= 1 ? (
              <div className="form-row">
                <label className="label" htmlFor="order-merge">
                  {t.mergeTitle}
                </label>
                <select
                  id="order-merge"
                  className="field"
                  value={mergeInto}
                  onChange={(e) => setMergeInto(e.target.value)}
                >
                  <option value="">—</option>
                  {mergeCandidates.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.number}
                      {o.tableId ? ` · ${tables.find((x) => x.id === o.tableId)?.name ?? ''}` : ''}
                    </option>
                  ))}
                </select>
                {mergeInto ? <p className="muted">{t.mergeNote}</p> : null}
                {mergeInto ? (
                  <AsyncButton
                    variant="danger"
                    onClick={async () => {
                      const err = await mergeBills({ sourceId: order.id, targetId: mergeInto });
                      if (err) return setError(err);
                      ctx.navigate(`/order/${mergeInto}`);
                    }}
                  >
                    {t.mergeConfirm}
                  </AsyncButton>
                ) : null}
              </div>
            ) : null}
            <div className="filters">
              {order.channel === 'dine-in' ? (
                <div className="form-row">
                  <label className="label" htmlFor="order-move">
                    {t.orderMoveTable}
                  </label>
                  <select
                    id="order-move"
                    className="field"
                    value=""
                    onChange={(e) => {
                      const id = e.target.value; // read NOW: the controlled select resets before the change is applied
                      if (id) void apply((o) => moveToTable(o, id));
                    }}
                  >
                    <option value="">{tableName ?? '—'}</option>
                    {freeTables.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="form-row">
                <label className="label" htmlFor="order-covers">
                  {t.orderCovers}
                </label>
                <input
                  id="order-covers"
                  className="field tabular"
                  inputMode="numeric"
                  defaultValue={order.covers ?? ''}
                  key={order.covers ?? 'none'}
                  onBlur={(e) => {
                    const n = Number(e.target.value);
                    if (e.target.value !== '' && Number.isFinite(n) && n !== order.covers)
                      void apply((o) => setCovers(o, n));
                  }}
                />
              </div>
            </div>
            {config.partyChips ? (
              <PartyChips
                idPrefix={`order-${order.id}`}
                party={order.party ?? null}
                gender={config.genderChips === true}
                onChange={(p) =>
                  void apply((o) => {
                    const next = setParty(o, p, { gender: config.genderChips === true });
                    // the guest count follows the chips' adults + children
                    const heads = partyHeads(next.party, null);
                    return heads > 0 && heads !== next.covers ? setCovers(next, heads) : next;
                  })
                }
              />
            ) : null}
          </>
        ) : null}
      </TillDrawer>

      {splitting && binding ? (
        <SplitSheet
          order={order}
          onClose={() => setSplitting(false)}
          onSplit={async (picks) => {
            const r = await splitBill({ orderId: order.id, picks, binding, staffId: ctx.staffId });
            if ('error' in r) return r.error;
            setSplitting(false);
            ctx.navigate(`/order/${r.id}`);
            return null;
          }}
        />
      ) : null}
      {paying && binding ? (
        <PaySheet
          shiftBlocked={config.shiftRequired && shift === null}
          onOpenShift={() => ctx.navigate('/shift')}
          total={bill.total}
          rule={config.cashRounding}
          methods={{
            promptpay: ctx.isModuleOn?.('tender.promptpay') ?? true,
            gateway: ctx.isModuleOn?.('tender.gateway') ?? true,
          }}
          online={onlinePay(
            ctx,
            order.id,
            binding,
            billConfigFor(config, order.channel),
            config.defaultLang,
            netUp,
            () => ctx.navigate(`/receipt/${order.id}`),
            {
              rule: config.cashRounding,
              creditBalance: splitInfo.data ? splitInfo.data.balance : null,
            },
          )}
          onClose={() => setPaying(false)}
          splitCredit={
            splitInfo.data ? { name: splitInfo.data.name, balance: splitInfo.data.balance } : null
          }
          held={heldTotal}
          heldDeposit={heldDeposit}
          onRelease={
            !heldDeposit && (ctx.isOwner || ctx.permissions.includes('refund.create'))
              ? async () => {
                  const { error: e } = await ctx.client.rpc('release_partial_payments', {
                    p_order: order.id,
                    p_note: null,
                  });
                  if (e) return e.code === '42501' ? 'err_forbidden' : 'err_pay_failed';
                  setHeldTotal(0);
                  setPaying(false);
                  return null;
                }
              : undefined
          }
          platform={
            deliveryBill.data && deliveryOn
              ? (() => {
                  const pl = deliveryBill.data.platforms.find(
                    (x) => x.id === deliveryBill.data?.info.platformId,
                  );
                  return { name: pl?.name ?? null, commissionBps: pl?.commissionBps ?? 0 };
                })()
              : null
          }
          onPlatformClose={async () => {
            const err = await closeDeliveryOrder({
              client: ctx.client,
              orderId: order.id,
              binding,
              billConfig: billConfigFor(config, order.channel),
              staffId: ctx.staffId,
              lang: config.defaultLang,
            });
            if (!err) ctx.navigate(`/receipt/${order.id}`);
            return err;
          }}
          roomStays={roomStays}
          onRoomCharge={async (folioId, amount) => {
            const billTotal = orderBill(order, billConfigFor(config, order.channel)).total;
            const common = {
              client: ctx.client,
              orderId: order.id,
              binding,
              billConfig: billConfigFor(config, order.channel),
              folioId,
              staffId: ctx.staffId,
              lang: config.defaultLang,
            };
            // the whole bill on the room, or part on the room and the rest in cash
            const err =
              amount >= billTotal
                ? await chargeOrderToRoom(common)
                : await chargePartToRoom({ ...common, roomAmount: amount });
            if (!err) ctx.navigate(`/receipt/${order.id}`);
            return err;
          }}
          onSplitPay={async (legs, heldNow) => {
            const err = await closeSplitPayment({
              client: ctx.client,
              orderId: order.id,
              binding,
              billConfig: billConfigFor(config, order.channel),
              rule: config.cashRounding,
              legs,
              held: heldNow,
              creditBalance: splitInfo.data ? splitInfo.data.balance : null,
              staffId: ctx.staffId,
              lang: config.defaultLang,
            });
            if (!err) ctx.navigate(`/receipt/${order.id}`);
            return err;
          }}
          onPay={async (tendered) => {
            const err = await payCash({
              orderId: order.id,
              tendered,
              binding,
              billConfig: billConfigFor(config, order.channel),
              roundingRule: config.cashRounding,
              seller: {
                sellerName: config.sellerName,
                sellerTaxId: config.sellerTaxId,
                branchCode: config.branchCode,
                vatRegistered: config.vatRegistered,
              },
              staffId: ctx.staffId,
              staffName: ctx.staffName,
              lang: config.defaultLang,
            });
            if (!err) ctx.navigate(`/receipt/${order.id}`);
            return err;
          }}
        />
      ) : null}
      {picking ? (
        <ModifierSheet
          item={itemInput(picking.item, menu)}
          groups={picking.groups}
          channel={order.channel}
          onClose={() => setPicking(null)}
          onAdd={async (selected, quantity, note) => {
            await apply((o) =>
              addLine(o, {
                lineId: crypto.randomUUID(),
                item: itemInput(picking.item, menu),
                groups: picking.groups,
                selected,
                quantity,
                note,
                staffId: ctx.staffId,
              }),
            );
            setPicking(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** A handheld scanner works on the till without opening the search first. */
function ScannerWedge({ onCode }: { onCode: (code: string) => void }) {
  useScannerWedge(onCode, true);
  return null;
}

function LineRow({
  line,
  locale,
  canEdit,
  canVoid,
  mgrVoid,
  apply,
  seatsOn,
  translate,
  baseName = null,
}: {
  line: LineDoc;
  locale: 'th-TH' | 'en-GB';
  canEdit: boolean;
  canVoid: boolean;
  /** Set for people who cannot void on their own: a manager's PIN approves it instead. */
  mgrVoid: { ctx: PageContext; orderId: string; online: boolean } | null;
  apply: (fn: (o: OrderDoc) => OrderDoc) => Promise<void>;
  seatsOn: boolean;
  translate: { ctx: PageContext; storeId: string };
  /** The menu item an off-menu dish is based on (its name), when it has one. */
  baseName?: string | null;
}) {
  const { t, lang } = useI18n();
  const name = localizedName(line.name, lang);
  const isNew = line.status === 'new';
  const [voiding, setVoiding] = useState(false);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const swipe = useSwipeRemove(
    () => void apply((o) => removeNewLine(o, line.id)),
    isNew && canEdit,
  );
  const tag =
    line.status === 'new'
      ? t.orderNewTag
      : line.status === 'sent'
        ? t.orderSentTag
        : line.status === 'ready'
          ? t.orderReadyTag
          : t.orderServedTag;
  return (
    <li
      className="till-line"
      data-status={line.status}
      data-open={open || voiding || undefined}
      style={swipe.dx ? { transform: `translateX(${swipe.dx}px)` } : undefined}
      {...swipe.handlers}
    >
      <div className="member-head till-line-head">
        <span className="till-line-qty tabular" aria-hidden="true">
          {line.quantity}×
        </span>
        <strong>{name}</strong>
        {line.offMenu ? <span className="badge">{t.offMenuTag}</span> : null}
        {line.offMenu && baseName ? (
          <span className="muted">{fmt(t.offMenuBasedTag, { name: baseName })}</span>
        ) : null}
        <span className="till-line-tag" data-status={line.status}>
          {tag}
        </span>
        {line.seat ? (
          <span className="till-line-seat">{fmt(t.tillSeatN, { n: line.seat })}</span>
        ) : null}
        <span className="tabular line-total">
          {formatTHB(line.unitPrice * line.quantity, locale)}
        </span>
        <button
          type="button"
          className="till-line-toggle"
          aria-expanded={open}
          aria-label={fmt(t.tillLineEdit, { name })}
          title={t.tillLineEditShort}
          onClick={() => setOpen((v) => !v)}
        >
          <span aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button>
      </div>
      {line.modifiers.length > 0 ? (
        <p className="muted till-line-mods">
          {line.modifiers.map((m) => localizedName(m.name, lang)).join(', ')}
        </p>
      ) : null}
      {line.note && (!isNew || !canEdit) ? (
        <p className="muted till-line-mods">{line.note}</p>
      ) : null}
      <div className="till-line-more">
        {seatsOn ? (
          <div className="form-row">
            <label className="label" htmlFor={`seat-${line.id}`}>
              {fmt(t.orderSeat, { name })}
            </label>
            <select
              id={`seat-${line.id}`}
              className="field"
              value={line.seat ?? ''}
              onChange={(e) => {
                const v = e.target.value; // read NOW (the select is controlled)
                void apply((o) => setSeat(o, line.id, v === '' ? null : Number(v)));
              }}
            >
              <option value="">{t.orderSeatNone}</option>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                <option key={n} value={n}>
                  {fmt(t.tillSeatN, { n })}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {isNew && canEdit ? (
          <>
            <div className="qty-stepper" role="group" aria-label={fmt(t.orderQty, { name })}>
              <button
                type="button"
                aria-label={fmt(t.orderLess, { name })}
                onClick={() => void apply((o) => setQuantity(o, line.id, line.quantity - 1))}
              >
                −
              </button>
              <output className="tabular">{line.quantity}</output>
              <button
                type="button"
                aria-label={fmt(t.orderMore, { name })}
                disabled={line.quantity >= 99}
                onClick={() => void apply((o) => setQuantity(o, line.id, line.quantity + 1))}
              >
                +
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void apply((o) => removeNewLine(o, line.id))}
              >
                {t.orderRemove}
              </button>
            </div>
            <input
              className="field"
              aria-label={fmt(t.orderNoteFor, { name })}
              placeholder={t.orderNote}
              maxLength={200}
              defaultValue={line.note ?? ''}
              onBlur={(e) => {
                const text = e.target.value;
                if (text.trim() !== (line.note ?? '')) void apply((o) => setNote(o, line.id, text));
              }}
            />
          </>
        ) : (
          <>
            <p className="muted tabular visually-hidden">
              × {line.quantity}
              {line.note ? ` · ${line.note}` : ''}
            </p>
            {line.note ? (
              <NoteTranslate ctx={translate.ctx} storeId={translate.storeId} text={line.note} />
            ) : null}
            {line.itemId && (line.status === 'ready' || line.status === 'served') ? (
              <DishRateStaff ctx={translate.ctx} lineId={line.id} name={name} />
            ) : null}
            {canVoid && !isNew ? (
              voiding ? (
                <div className="confirm-box">
                  <div className="form-row">
                    <label className="label" htmlFor={`void-${line.id}`}>
                      {t.orderVoidReason}
                    </label>
                    <input
                      id={`void-${line.id}`}
                      className="field"
                      value={reason}
                      maxLength={100}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </div>
                  <div className="actions">
                    <AsyncButton
                      variant="danger"
                      onClick={() => apply((o) => voidSentLine(o, line.id, reason))}
                    >
                      {t.orderVoidConfirm}
                    </AsyncButton>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setVoiding(false)}
                    >
                      {t.menuCancel}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setVoiding(true)}
                >
                  {t.orderVoid}
                </button>
              )
            ) : mgrVoid && !isNew && line.status !== 'void' ? (
              <ManagerVoid
                ctx={mgrVoid.ctx}
                orderId={mgrVoid.orderId}
                lineId={line.id}
                online={mgrVoid.online}
              />
            ) : null}
          </>
        )}
      </div>
    </li>
  );
}

/** The online payment functions of one bill (PromptPay QR / card reader), wired to the signed-in client. */
function onlinePay(
  ctx: PageContext,
  orderId: string,
  binding: NonNullable<ReturnType<typeof usePosStore>['binding']>,
  billConfig: ReturnType<typeof billConfigFor>,
  lang: 'th' | 'en',
  available: boolean,
  done: () => void,
  split?: { rule: RoundingRule; creditBalance: Satang | null },
): OnlinePay {
  return {
    available,
    hasReader: binding.reader === true,
    start: (tender, step) =>
      startOnlinePayment({
        client: ctx.client,
        orderId,
        tender,
        binding,
        billConfig,
        staffId: ctx.staffId,
        lang,
        split:
          step && split
            ? { ...split, legs: step.legs, step: step.step, held: step.held }
            : undefined,
      }),
    cancel: (attemptId) => cancelOnlinePayment(ctx.client, attemptId),
    status: (attemptId) => readAttempt(ctx.client, attemptId),
    findLive: () => findLiveAttempt(ctx.client, orderId),
    finish: async () => {
      await finishOnlinePayment(ctx.client, orderId);
      done();
    },
  };
}
