/**
 * Realistic photos for the big home cards (owner order 3 Dec 2026): the roles whose home shows big cards (cashier,
 * waiter, kitchen, guest) see these instead of the drawn illustrations. Since 4 Dec also the platform administrator's
 * cards (a platform administrator working as a till role sees them as big cards) and the back-office cards a role the
 * shop made itself may get (stock, menu, reports). Made with Canva's image generator in the
 * theme's colours (navy, emerald, ivory, gold), no people's faces and no text. A picture the platform administrator
 * uploads for a card (/admin/cards) still wins; a card without a photo keeps its drawing.
 */
import type { ArtId } from './nav';
import sellPhoto from './cards/sell.webp';
import tablesPhoto from './cards/tables.webp';
import queuePhoto from './cards/queue.webp';
import ordersPhoto from './cards/orders.webp';
import customersPhoto from './cards/customers.webp';
import shiftPhoto from './cards/shift.webp';
import receiptsPhoto from './cards/receipts.webp';
import calendarPhoto from './cards/calendar.webp';
import waitlistPhoto from './cards/waitlist.webp';
import toursPhoto from './cards/tours.webp';
import karaokePhoto from './cards/karaoke.webp';
import folioPhoto from './cards/folio.webp';
import translatePhoto from './cards/translate.webp';
import timeclockPhoto from './cards/timeclock.webp';
import takeOrderPhoto from './cards/takeOrder.webp';
import readyPhoto from './cards/ready.webp';
import kitchenPhoto from './cards/kitchen.webp';
import guestMenuPhoto from './cards/guestMenu.webp';
import passPhoto from './cards/pass.webp';
import bookPhoto from './cards/book.webp';
import payPhoto from './cards/pay.webp';
import brandingPhoto from './cards/branding.webp';
import flagsPhoto from './cards/flags.webp';
import aiPhoto from './cards/ai.webp';
import linePhoto from './cards/line.webp';
import analyticsPhoto from './cards/analytics.webp';
import platformAdminsPhoto from './cards/platformAdmins.webp';
import orgMembersPhoto from './cards/orgMembers.webp';
import stockPhoto from './cards/stock.webp';
import menuPhoto from './cards/menu.webp';
import reportsPhoto from './cards/reports.webp';

export const CARD_PHOTOS: Partial<Record<ArtId, string>> = {
  sell: sellPhoto,
  tables: tablesPhoto,
  queue: queuePhoto,
  orders: ordersPhoto,
  customers: customersPhoto,
  shift: shiftPhoto,
  receipts: receiptsPhoto,
  calendar: calendarPhoto,
  waitlist: waitlistPhoto,
  tours: toursPhoto,
  karaoke: karaokePhoto,
  folio: folioPhoto,
  translate: translatePhoto,
  timeclock: timeclockPhoto,
  takeOrder: takeOrderPhoto,
  ready: readyPhoto,
  kitchen: kitchenPhoto,
  guestMenu: guestMenuPhoto,
  pass: passPhoto,
  book: bookPhoto,
  pay: payPhoto,
  branding: brandingPhoto,
  flags: flagsPhoto,
  ai: aiPhoto,
  line: linePhoto,
  analytics: analyticsPhoto,
  platformAdmins: platformAdminsPhoto,
  orgMembers: orgMembersPhoto,
  stock: stockPhoto,
  menu: menuPhoto,
  reports: reportsPhoto,
};
