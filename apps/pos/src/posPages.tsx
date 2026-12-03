import type { ReactNode } from 'react';
import { HelpPage, adminPages } from '@bestie/admin-ui';
import type { PageContext } from '@bestie/auth';
import { FloorPlanPage } from './FloorPlanPage';
import { OrderPage } from './OrderPage';
import { KitchenPage, QueueDisplayPage, QueuePage, ReadyPage } from './KitchenPages';
import { OrdersPage } from './OrdersPage';
import { ShiftPage } from './ShiftPage';
import { ReceiptPage, ReceiptsPage } from './ReceiptPages';
import { ReturnPage } from './ReturnPage';
import { PrintersPage } from './printing/PrintersPage';
import { PrintStationPage } from './printing/PrintStationPage';
import { CustomerDisplayPage } from './customerDisplay';
import { PracticeCard } from './PracticeCard';
import { OtherShopNotice } from './PosBits';

/** Till screens first, then the back-office pages (a manager at the till can still open /menu, /staff …). */
export function posPages(ctx: PageContext): ReactNode | null {
  const page = tillPage(ctx);
  // a till screen of a device set up for another shop than the one chosen says so, with the way to move the device
  return page && TILL_LISTS.has(ctx.path) ? (
    <>
      <OtherShopNotice ctx={ctx} />
      {page}
    </>
  ) : (
    page
  );
}

/** The till screens that list one shop's work (full-screen and single-bill screens are left alone). */
const TILL_LISTS = new Set([
  '/tables',
  '/take-order',
  '/kds',
  '/ready',
  '/queue',
  '/sell',
  '/orders',
  '/shift',
  '/receipts',
]);

function tillPage(ctx: PageContext): ReactNode | null {
  if (ctx.path === '/tables' || ctx.path === '/take-order') return <FloorPlanPage ctx={ctx} />;
  if (ctx.path === '/kds') return <KitchenPage ctx={ctx} />;
  if (ctx.path === '/ready') return <ReadyPage ctx={ctx} />;
  if (ctx.path === '/queue') return <QueuePage ctx={ctx} />;
  if (ctx.path === '/queue/display') return <QueueDisplayPage ctx={ctx} />;
  if (ctx.path === '/sell' || ctx.path === '/orders')
    return <OrdersPage ctx={ctx} mode={ctx.path === '/sell' ? 'sell' : 'list'} />;
  const m = /^\/order\/([0-9a-f-]{36})$/.exec(ctx.path);
  if (m) return <OrderPage ctx={ctx} orderId={m[1]!} />;
  if (ctx.path === '/shift') return <ShiftPage ctx={ctx} />;
  if (ctx.path === '/receipts') return <ReceiptsPage ctx={ctx} />;
  if (ctx.path === '/settings/printers') return <PrintersPage ctx={ctx} />;
  if (ctx.path === '/print-station') return <PrintStationPage ctx={ctx} />;
  if (ctx.path === '/display') return <CustomerDisplayPage />;
  if (ctx.path === '/help') return <HelpPage ctx={ctx} top={<PracticeCard ctx={ctx} />} />;
  const rt = /^\/return\/([0-9a-f-]{36})$/.exec(ctx.path);
  if (rt) return <ReturnPage ctx={ctx} orderId={rt[1]!} />;
  const r = /^\/receipt\/([0-9a-f-]{36})$/.exec(ctx.path);
  if (r) return <ReceiptPage ctx={ctx} orderId={r[1]!} />;
  return adminPages(ctx);
}
