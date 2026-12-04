/**
 * Orders — the pure rules (no React, no I/O). An order is ONE document (`OrderDoc`) on the tablet: screens change it with
 * the functions below, then `diffOrder(before, after)` says which writes the server needs (they go into the outbox).
 * Money is integer satang; sent lines are history; nothing here knows what "paid" means (that is the payment function).
 */
import { computeBill } from './tax';
import type { BillBreakdown, BillOptions, PriceMode } from './tax';
import { validateSelection } from './menu';
import { MoneyError } from './money';
import type { Satang } from './money';
import type { OutboxOp } from './outbox';
import type { Channel, ChannelPrices, LocalizedText, OrderStatus } from './types';
import type { ReceiptDoc } from './payments';
import { receiptFromRows } from './receiptRows';
import { normalizeParty, partyFromRow, sameParty } from './party';
import type { Party } from './party';
import { offMenuBaseToRow, parseOffMenuBase, validOffMenuBase } from './offMenuBase';
import type { OffMenuBase } from './offMenuBase';
import { parseLineParts } from './setLines';
import type { LinePart } from './setLines';

export type LineStatus = 'new' | 'sent' | 'ready' | 'served' | 'void';
export type LineModifier = { id: string; name: LocalizedText; priceDelta: Satang };

export type LineDoc = {
  id: string;
  itemId: string | null;
  /** Snapshot: menu edits never rewrite an old bill. */
  name: LocalizedText;
  /** Per unit, already including the chosen options. */
  unitPrice: Satang;
  quantity: number;
  modifiers: LineModifier[];
  note: string | null;
  station: 'kitchen' | 'bar' | null;
  status: LineStatus;
  seat: number | null;
  voidReason: string | null;
  sentAt: string | null;
  createdBy: string | null;
  /** The price before a promotion lowered it (null = no promotion), and which promotion. Only lines that are not sent yet can carry a promotion. */
  listPrice?: Satang | null;
  promoId?: string | null;
  /** A dish that is not on the menu, typed at the till (needs `price.override`); costed by an estimate until reviewed. */
  offMenu?: boolean;
  /** The menu item an off-menu dish is based on, with its swapped / removed / added ingredients (costed and deducted from it). */
  offMenuBase?: OffMenuBase | null;
  /** Who approved an off-menu dish with their PIN (staff id; set by the server only). */
  offMenuApprovedBy?: string | null;
  /** A set menu: the dishes inside it (fixed parts + dishes chosen through options), each routed by its own station. */
  parts?: LinePart[];
};

export type OrderDoc = {
  id: string;
  orgId: string;
  storeId: string;
  number: string;
  businessDate: string; // YYYY-MM-DD, Asia/Bangkok
  channel: Channel;
  status: OrderStatus;
  tableId: string | null;
  /** Who the bill belongs to (earns / uses Bestie Points). Set online by the server; never written by the till. */
  customerId?: string | null;
  /** Points reserved on this bill and the discount they give (satang). Server-managed (`set_order_points`). */
  pointsUsed?: number;
  pointsDiscount?: Satang;
  covers: number | null;
  /** Who sits at the table as group counts (adults / children, kind of party, origin; gender only when the shop allows it). */
  party?: Party | null;
  /** When the bill (check) was last printed for the guests; the floor plan then shows "waiting to pay". */
  billPrintedAt?: string | null;
  note: string | null;
  openedBy: string | null;
  deviceId: string | null;
  createdAt: string;
  closedAt: string | null;
  lines: LineDoc[];
  /** Present once the bill is paid. */
  receipt?: ReceiptDoc | null;
};

export const MAX_QTY = 99;

export class OrderError extends Error {
  constructor(
    readonly code:
      'closed' | 'selection' | 'quantity' | 'not_found' | 'sent_locked' | 'split' | 'name' | 'base',
    message?: string,
  ) {
    super(message ?? code);
  }
}

// ── numbers & dates ─────────────────────────────────────────────────────────
/** Order number = device code + running number for the business day: A001, A002 … B001 (devices never collide). */
export const formatOrderNumber = (deviceCode: string, seq: number): string =>
  `${deviceCode}${String(seq).padStart(3, '0')}`;

export { bangkokDate } from './bangkokDate';
import { bangkokDate } from './bangkokDate';

// ── building an order ───────────────────────────────────────────────────────
export function newOrder(p: {
  id: string;
  orgId: string;
  storeId: string;
  number: string;
  channel: Channel;
  tableId?: string | null;
  covers?: number | null;
  openedBy?: string | null;
  deviceId?: string | null;
  now: number;
}): OrderDoc {
  return {
    id: p.id,
    orgId: p.orgId,
    storeId: p.storeId,
    number: p.number,
    businessDate: bangkokDate(p.now),
    channel: p.channel,
    status: 'open',
    tableId: p.tableId ?? null,
    covers: p.covers ?? null,
    note: null,
    openedBy: p.openedBy ?? null,
    deviceId: p.deviceId ?? null,
    createdAt: new Date(p.now).toISOString(),
    closedAt: null,
    lines: [],
  };
}

export type OrderItemInput = {
  id: string;
  name: LocalizedText;
  prices: ChannelPrices;
  station: 'kitchen' | 'bar' | null;
  /** The fixed parts of a set menu (setLines.fixedPartsFor); absent for an ordinary dish. */
  parts?: readonly LinePart[];
};
export type OrderGroupInput = {
  id: string;
  /** Shown on the picking sheet; the order itself only keeps the chosen options. */
  name?: LocalizedText;
  min: number;
  max: number;
  options: readonly {
    id: string;
    name: LocalizedText;
    priceDelta: Satang;
    channelDelta?: Partial<Record<Channel, Satang>>;
    /** The dish this option stands for in a set ("one curry of three"; setLines.optionDishFor). */
    dish?: Omit<LinePart, 'quantity'> | null;
  }[];
};

const isOpen = (o: OrderDoc) => o.status !== 'paid' && o.status !== 'void';
const assertOpen = (o: OrderDoc) => {
  if (!isOpen(o)) throw new OrderError('closed');
};
const live = (o: OrderDoc) => o.lines.filter((l) => l.status !== 'void');
const sameMods = (a: readonly LineModifier[], b: readonly LineModifier[]) =>
  a.length === b.length &&
  [...a]
    .map((m) => m.id)
    .sort()
    .join() ===
    [...b]
      .map((m) => m.id)
      .sort()
      .join();

/**
 * Add what the guest asked for. The options must satisfy every group's min / max; the unit price is the channel price
 * plus the chosen options' price changes (never below zero). An identical unsent line just gets a higher quantity.
 */
export function addLine(
  o: OrderDoc,
  p: {
    lineId: string;
    item: OrderItemInput;
    groups: readonly OrderGroupInput[];
    selected: readonly string[];
    quantity: number;
    note?: string | null;
    seat?: number | null;
    staffId?: string | null;
  },
): OrderDoc {
  assertOpen(o);
  if (!Number.isInteger(p.quantity) || p.quantity < 1 || p.quantity > MAX_QTY)
    throw new OrderError('quantity');
  if (validateSelection(p.groups, p.selected).length > 0) throw new OrderError('selection');

  const chosen = p.groups.flatMap((g) => g.options).filter((opt) => p.selected.includes(opt.id));
  const base = p.item.prices[o.channel] ?? p.item.prices.base;
  const modifiers: LineModifier[] = chosen.map((m) => ({
    id: m.id,
    name: m.name,
    priceDelta: m.channelDelta?.[o.channel] ?? m.priceDelta,
  }));
  const unitPrice = base + modifiers.reduce((a, m) => a + m.priceDelta, 0);
  if (unitPrice < 0) throw new MoneyError('line price cannot be negative');
  const note = p.note?.trim() ? p.note.trim().slice(0, 200) : null;
  const parts: LinePart[] = [
    ...(p.item.parts ?? []),
    ...chosen.flatMap((m) => (m.dish ? [{ ...m.dish, quantity: 1, chosen: true }] : [])),
  ];

  const same = o.lines.find(
    (l) =>
      l.status === 'new' &&
      l.itemId === p.item.id &&
      l.note === note &&
      l.seat === (p.seat ?? null) &&
      l.unitPrice === unitPrice &&
      sameMods(l.modifiers, modifiers),
  );
  if (same) {
    const quantity = Math.min(MAX_QTY, same.quantity + p.quantity);
    return { ...o, lines: o.lines.map((l) => (l.id === same.id ? { ...l, quantity } : l)) };
  }
  const line: LineDoc = {
    id: p.lineId,
    itemId: p.item.id,
    name: p.item.name,
    unitPrice,
    quantity: p.quantity,
    modifiers,
    note,
    station: p.item.station,
    ...(parts.length > 0 ? { parts } : {}),
    status: 'new',
    seat: p.seat ?? null,
    voidReason: null,
    sentAt: null,
    createdBy: p.staffId ?? null,
  };
  return { ...o, lines: [...o.lines, line] };
}

/** The longest name of an off-menu dish (the database allows the same as any menu name). */
export const OFF_MENU_NAME_MAX = 80;
/** The highest price the till lets staff type for one off-menu dish (100,000.00). */
export const OFF_MENU_PRICE_MAX = 10_000_000;

/**
 * A dish that is not on the menu: the person types its name and price (it needs `price.override`, checked again by the
 * database). It never merges with another line, carries no options and goes to the station the person picks.
 */
export function addOffMenuLine(
  o: OrderDoc,
  p: {
    lineId: string;
    name: string;
    unitPrice: Satang;
    quantity: number;
    station: 'kitchen' | 'bar' | null;
    note?: string | null;
    seat?: number | null;
    staffId?: string | null;
    /** Based on a menu item with its ingredient changes (optional). */
    base?: OffMenuBase | null;
  },
): OrderDoc {
  assertOpen(o);
  if (p.base && !validOffMenuBase(p.base)) throw new OrderError('base');
  const name = p.name.trim().replace(/\s+/g, ' ');
  if (!name || name.length > OFF_MENU_NAME_MAX) throw new OrderError('name');
  if (!Number.isInteger(p.unitPrice) || p.unitPrice < 0 || p.unitPrice > OFF_MENU_PRICE_MAX)
    throw new MoneyError('an off-menu price is a whole number of satang');
  if (!Number.isInteger(p.quantity) || p.quantity < 1 || p.quantity > MAX_QTY)
    throw new OrderError('quantity');
  const line: LineDoc = {
    id: p.lineId,
    itemId: null,
    name: { th: name },
    unitPrice: p.unitPrice,
    quantity: p.quantity,
    modifiers: [],
    note: p.note?.trim() ? p.note.trim().slice(0, 200) : null,
    station: p.station,
    status: 'new',
    seat: p.seat ?? null,
    voidReason: null,
    sentAt: null,
    createdBy: p.staffId ?? null,
    offMenu: true,
    ...(p.base ? { offMenuBase: p.base } : {}),
  };
  return { ...o, lines: [...o.lines, line] };
}

const lineOf = (o: OrderDoc, id: string): LineDoc => {
  const l = o.lines.find((x) => x.id === id);
  if (!l) throw new OrderError('not_found');
  return l;
};

/** Quantity of a line that has NOT been sent. 0 removes it. Sent lines are history (void them instead). */
export function setQuantity(o: OrderDoc, lineId: string, quantity: number): OrderDoc {
  assertOpen(o);
  const l = lineOf(o, lineId);
  if (l.status !== 'new') throw new OrderError('sent_locked');
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QTY)
    throw new OrderError('quantity');
  if (quantity === 0) return removeNewLine(o, lineId);
  return { ...o, lines: o.lines.map((x) => (x.id === lineId ? { ...x, quantity } : x)) };
}

export function setNote(o: OrderDoc, lineId: string, note: string): OrderDoc {
  assertOpen(o);
  const l = lineOf(o, lineId);
  if (l.status !== 'new') throw new OrderError('sent_locked');
  const clean = note.trim() ? note.trim().slice(0, 200) : null;
  return { ...o, lines: o.lines.map((x) => (x.id === lineId ? { ...x, note: clean } : x)) };
}

/** Take back a line that was never sent: it stays in the document as `void` (the server row, if any, is closed the same way). */
export function removeNewLine(o: OrderDoc, lineId: string): OrderDoc {
  assertOpen(o);
  const l = lineOf(o, lineId);
  if (l.status !== 'new') throw new OrderError('sent_locked');
  return {
    ...o,
    lines: o.lines.map((x) =>
      x.id === lineId ? { ...x, status: 'void' as const, voidReason: 'removed' } : x,
    ),
  };
}

/** Cancel something already sent. The caller must have checked the person may do this (server checks `order.void` too). */
export function voidSentLine(o: OrderDoc, lineId: string, reason: string): OrderDoc {
  assertOpen(o);
  const l = lineOf(o, lineId);
  if (l.status === 'new') return removeNewLine(o, lineId);
  if (l.status === 'void') return o;
  return {
    ...o,
    lines: o.lines.map((x) =>
      x.id === lineId
        ? { ...x, status: 'void' as const, voidReason: reason.trim().slice(0, 100) || 'void' }
        : x,
    ),
  };
}

/** Everything new goes to the kitchen / bar; returns which lines were sent (for the ticket). */
export function sendNew(o: OrderDoc, now: number): { order: OrderDoc; sent: LineDoc[] } {
  assertOpen(o);
  const at = new Date(now).toISOString();
  const sent: LineDoc[] = [];
  const lines = o.lines.map((l) => {
    if (l.status !== 'new') return l;
    const s: LineDoc = { ...l, status: 'sent', sentAt: at };
    sent.push(s);
    return s;
  });
  return { order: { ...o, lines }, sent };
}

export function moveToTable(o: OrderDoc, tableId: string | null): OrderDoc {
  assertOpen(o);
  return { ...o, tableId };
}
/** The check was printed for the guests (or printed again): the floor plan shows the table as waiting to pay. */
export function markBillPrinted(o: OrderDoc, now: number): OrderDoc {
  assertOpen(o);
  return { ...o, billPrintedAt: new Date(now).toISOString() };
}
/** Party chips (group counts only). The till passes whether the shop's gender switch is on; null clears the chips. */
export function setParty(o: OrderDoc, party: Party | null, opts: { gender: boolean }): OrderDoc {
  assertOpen(o);
  return { ...o, party: normalizeParty(party, opts) };
}
export function setCovers(o: OrderDoc, covers: number | null): OrderDoc {
  assertOpen(o);
  return { ...o, covers: covers === null ? null : Math.min(99, Math.max(1, Math.round(covers))) };
}

// ── totals ──────────────────────────────────────────────────────────────────
export type BillConfig = {
  priceMode: PriceMode;
  vatBps: number;
  serviceChargeBps: number;
  options?: Partial<BillOptions>;
};

/** What the screen shows: the bill as the owner's billing options compute it, over the lines that still count. */
export function orderBill(o: OrderDoc, cfg: BillConfig): BillBreakdown {
  return computeBill({
    lines: live(o).map((l) => ({ unitPrice: l.unitPrice, quantity: l.quantity })),
    // Bestie Points redeemed on this bill: a discount (reserved by the server), capped by computeBill at what is left
    pointsDiscount: o.pointsDiscount ?? 0,
    priceMode: cfg.priceMode,
    vatBps: cfg.vatBps,
    // a takeaway / delivery bill carries no table service charge unless the shop's service-charge module says so
    serviceChargeBps: cfg.serviceChargeBps,
    options: cfg.options,
  });
}

export const liveLines = live;
export const hasUnsent = (o: OrderDoc): boolean => o.lines.some((l) => l.status === 'new');
export const itemCount = (o: OrderDoc): number => live(o).reduce((a, l) => a + l.quantity, 0);
export const isOrderOpen = isOpen;

// ── database rows ↔ document ────────────────────────────────────────────────
export function orderToRow(o: OrderDoc): Record<string, unknown> {
  // the party is written only when the till holds one, so a bill without chips never names the column
  const extra = o.party ? { party: o.party } : {};
  return {
    ...extra,
    id: o.id,
    org_id: o.orgId,
    store_id: o.storeId,
    number: o.number,
    business_date: o.businessDate,
    channel: o.channel,
    status: o.status,
    table_id: o.tableId,
    covers: o.covers,
    note: o.note,
    opened_by: o.openedBy,
    device_id: o.deviceId,
    created_at: o.createdAt,
  };
}

export function lineToRow(o: OrderDoc, l: LineDoc): Record<string, unknown> {
  return {
    id: l.id,
    org_id: o.orgId,
    store_id: o.storeId,
    order_id: o.id,
    item_id: l.itemId,
    name: l.name,
    unit_price: l.unitPrice,
    quantity: l.quantity,
    modifiers: l.modifiers,
    note: l.note,
    station: l.station,
    status: l.status,
    sent_at: l.sentAt,
    void_reason: l.voidReason,
    seat: l.seat,
    created_by: l.createdBy,
    list_price: l.listPrice ?? null,
    promo_id: l.promoId ?? null,
    // only sent when true, so a till keeps working against a database that has not got the column yet
    ...(l.offMenu ? { off_menu: true } : {}),
    ...(l.offMenu && l.offMenuBase ? { offmenu_base: offMenuBaseToRow(l.offMenuBase) } : {}),
  };
}

type Row = Record<string, unknown>;
const partsOf = (raw: unknown): { parts?: LinePart[] } => {
  const parts = parseLineParts(raw);
  return parts ? { parts } : {};
};
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Lenient read of what the server sent; a damaged row is skipped, never allowed to break the till. */
export function rowsToOrder(
  r: Row,
  lineRows: readonly Row[],
  paid?: { receipt: Row | null; payments: readonly Row[] },
): OrderDoc | null {
  const id = str(r.id);
  const orgId = str(r.org_id);
  const storeId = str(r.store_id);
  const number = str(r.number);
  const date = str(r.business_date);
  const channel = str(r.channel);
  if (!id || !orgId || !storeId || !number || !date) return null;
  if (!['dine-in', 'takeaway', 'delivery', 'qr'].includes(channel ?? '')) return null;
  const lines: LineDoc[] = [];
  for (const l of lineRows) {
    const lid = str(l.id);
    const unit = int(l.unit_price);
    const qty = int(l.quantity);
    const name = l.name as LocalizedText | null;
    if (!lid || unit === null || qty === null || !name || typeof name.th !== 'string') continue;
    const status = str(l.status);
    if (!['new', 'sent', 'ready', 'served', 'void'].includes(status ?? '')) continue;
    lines.push({
      id: lid,
      itemId: str(l.item_id),
      name,
      unitPrice: unit,
      quantity: qty,
      modifiers: Array.isArray(l.modifiers) ? (l.modifiers as LineModifier[]) : [],
      note: str(l.note),
      station: l.station === 'kitchen' || l.station === 'bar' ? l.station : null,
      status: status as LineStatus,
      seat: int(l.seat),
      voidReason: str(l.void_reason),
      sentAt: str(l.sent_at),
      createdBy: str(l.created_by),
      listPrice: int(l.list_price),
      promoId: str(l.promo_id),
      ...(l.off_menu === true ? { offMenu: true } : {}),
      ...(l.off_menu === true && parseOffMenuBase(l.offmenu_base)
        ? { offMenuBase: parseOffMenuBase(l.offmenu_base) }
        : {}),
      ...(typeof l.offmenu_approved_by === 'string'
        ? { offMenuApprovedBy: l.offmenu_approved_by }
        : {}),
      ...partsOf(l.parts),
    });
  }
  lines.sort((a, b) => (a.sentAt ?? '9').localeCompare(b.sentAt ?? '9'));
  const st = str(r.status);
  return {
    id,
    orgId,
    storeId,
    number,
    businessDate: date,
    channel: channel as Channel,
    status: (['open', 'sent', 'ready', 'served', 'paid', 'void'].includes(st ?? '')
      ? st
      : 'open') as OrderStatus,
    tableId: str(r.table_id),
    customerId: str(r.customer_id),
    pointsUsed: int(r.points_used) ?? 0,
    pointsDiscount: int(r.points_discount) ?? 0,
    covers: int(r.covers),
    party: partyFromRow(r.party),
    billPrintedAt: str(r.bill_printed_at),
    note: str(r.note),
    openedBy: str(r.opened_by),
    deviceId: str(r.device_id),
    createdAt: str(r.created_at) ?? new Date(0).toISOString(),
    closedAt: str(r.closed_at),
    lines,
    receipt: paid?.receipt ? receiptFromRows(paid.receipt, paid.payments) : null,
  };
}

// ── what must be written to the server ──────────────────────────────────────
/**
 * The server writes that turn `prev` into `next`, in the order they must be applied (order first, then its lines).
 * `prev = null` means the order has never been saved. Sent lines only ever send their status changes (the database
 * freezes the rest), so replaying is safe.
 */
export function diffOrder(prev: OrderDoc | null, next: OrderDoc): OutboxOp[] {
  const ops: OutboxOp[] = [];
  if (!prev) {
    ops.push({ kind: 'insert', table: 'orders', values: orderToRow(next) });
  } else {
    const values: Record<string, unknown> = {};
    if (prev.tableId !== next.tableId) values.table_id = next.tableId;
    if (prev.covers !== next.covers) values.covers = next.covers;
    if (!sameParty(prev.party, next.party)) values.party = next.party ?? null;
    if ((prev.billPrintedAt ?? null) !== (next.billPrintedAt ?? null))
      values.bill_printed_at = next.billPrintedAt ?? null;
    if (prev.note !== next.note) values.note = next.note;
    // closing is the payment function's job (close_order), never a plain update
    if (prev.status !== next.status && next.status !== 'paid') values.status = next.status;
    if (Object.keys(values).length > 0)
      ops.push({ kind: 'update', table: 'orders', id: next.id, values });
  }
  const before = new Map((prev?.lines ?? []).map((l) => [l.id, l]));
  for (const l of next.lines) {
    const old = before.get(l.id);
    if (!old) {
      ops.push({ kind: 'insert', table: 'order_lines', values: lineToRow(next, l) });
      continue;
    }
    const values: Record<string, unknown> = {};
    if (old.status === 'new') {
      if (old.quantity !== l.quantity) values.quantity = l.quantity;
      if (old.note !== l.note) values.note = l.note;
    }
    if (old.seat !== l.seat) values.seat = l.seat; // who a line is for can be set at any time
    if (old.status !== l.status) values.status = l.status;
    if (old.sentAt !== l.sentAt) values.sent_at = l.sentAt;
    if (old.voidReason !== l.voidReason) values.void_reason = l.voidReason;
    if (Object.keys(values).length > 0)
      ops.push({ kind: 'update', table: 'order_lines', id: l.id, values });
  }
  return ops;
}
