import { markBillPrinted, orderBill } from '@bestie/core';
import type { Lang, OrderDoc } from '@bestie/core';
import type { PageContext } from '@bestie/auth';
import type { ErrorKey } from '@bestie/i18n';
import { changeOrder } from './orderActions';
import { billConfigFor } from './posData';
import type { PosConfig } from './posData';
import { browserDeps } from './printing/browser';
import { buildCheckRows } from './printing/checkRows';
import { printPicture } from './printing/print';
import { printErrorKey } from './printing/PrintButton';
import { billPrinterNow } from './printing/usePrinters';

/**
 * Print the bill (check) of one order on this tablet's bill printer (PDF when there is none) and mark the order
 * `bill_printed_at` (the floor plan then shows "bill printed, waiting to pay"). Used by the order screen and the
 * floor plan's table sheet. Returns where it went, or the error to show.
 */
export async function printBillCheck(p: {
  ctx: PageContext;
  order: OrderDoc;
  config: PosConfig;
  tableName: string | null;
  lang: Lang;
}): Promise<{ ok: true; pdf: boolean } | { ok: false; error: ErrorKey }> {
  try {
    const printer = await billPrinterNow(p.ctx.client, p.order.storeId);
    const now = Date.now();
    const rows = buildCheckRows({
      order: p.order,
      bill: orderBill(p.order, billConfigFor(p.config, p.order.channel)),
      sellerName: p.config.sellerName,
      tableName: p.tableName,
      lang: p.lang,
      now,
    });
    await printPicture(printer, `bill-${p.order.number}`, browserDeps(rows));
    const err = await changeOrder(p.order.id, (o) => markBillPrinted(o, now));
    if (err) return { ok: false, error: err };
    return { ok: true, pdf: printer.kind === 'pdf' };
  } catch (e) {
    return { ok: false, error: printErrorKey(e) };
  }
}
