import { formatTHB, localizedName } from '@bestie/core';
import type { BillBreakdown, Lang, OrderDoc } from '@bestie/core';
import { dict, fmt, formatDateTime } from '@bestie/i18n';
import type { ReceiptRow } from './rows';

/**
 * The bill (check) printed for the guests before they pay: shop, table, bill number, every line with its price, the totals
 * and a clear "not a receipt" line. In the shop's guest language. It has no receipt number and moves no money.
 */
export function buildCheckRows(p: {
  order: OrderDoc;
  bill: BillBreakdown;
  sellerName: string;
  tableName: string | null;
  lang: Lang;
  now: number;
}): ReceiptRow[] {
  const d = dict[p.lang] ?? dict.en;
  const locale = p.lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(n, locale);
  const rows: ReceiptRow[] = [
    { kind: 'center', text: p.sellerName, strong: true, big: true },
    { kind: 'center', text: d.checkTitle, strong: true, big: true },
  ];
  if (p.tableName)
    rows.push({ kind: 'center', text: fmt(d.checkTable, { name: p.tableName }), strong: true });
  rows.push({ kind: 'center', text: fmt(d.checkBill, { number: p.order.number }) });
  if (p.order.covers)
    rows.push({ kind: 'center', text: fmt(d.checkGuests, { n: p.order.covers }) });
  rows.push({ kind: 'center', text: formatDateTime(p.lang, new Date(p.now).toISOString()) });
  rows.push({ kind: 'rule' });
  for (const l of p.order.lines) {
    if (l.status === 'void') continue;
    const mods = l.modifiers.map((m) => localizedName(m.name, p.lang)).join(', ');
    rows.push({
      kind: 'row',
      left: `${l.quantity} × ${localizedName(l.name, p.lang)}`,
      right: money(l.unitPrice * l.quantity),
      ...(mods ? { sub: mods } : {}),
    });
  }
  rows.push({ kind: 'rule' });
  rows.push({
    kind: 'row',
    left: d.previewSubtotal,
    right: money(p.bill.discountedSubtotal + p.bill.pointsDiscount),
  });
  if (p.bill.pointsDiscount > 0)
    rows.push({ kind: 'row', left: d.previewPoints, right: `−${money(p.bill.pointsDiscount)}` });
  if (p.bill.serviceCharge > 0)
    rows.push({ kind: 'row', left: d.previewService, right: money(p.bill.serviceCharge) });
  if (p.bill.vat > 0) rows.push({ kind: 'row', left: d.previewVat, right: money(p.bill.vat) });
  rows.push({ kind: 'row', left: d.previewTotal, right: money(p.bill.total), strong: true });
  rows.push({ kind: 'rule' });
  rows.push({ kind: 'center', text: d.checkNotReceipt, strong: true });
  return rows;
}
