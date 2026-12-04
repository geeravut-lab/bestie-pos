/**
 * ONE navigation list (RESPONSIVE-WEB / NAVIGATION knowledge): the sidebar, rail, bottom bar, "More" sheet and the
 * role-home cards are all built from `NAV_ITEMS`. Add a page in this file and it appears everywhere.
 *
 * Gating: an item whose module is off for the store is left out of the home cards, the sidebar and the "More" sheet
 * (owner order 3 Dec 2026, round 1: show only what this shop uses, like Toast / Clover); the owner's home says how many are
 * off and links to the shop's feature page. The bottom-bar tabs keep their place and turn grey. Role order lives in
 * `ROLE_LAYOUT`; the "More" sheet and the sidebar group items by `NAV_GROUP`.
 */
import { isEnabled } from '@bestie/core';
import type {
  DeviceModuleConfig,
  ModuleId,
  RoleModuleConfig,
  StoreModuleConfig,
} from '@bestie/core';
import type { Dict } from '@bestie/i18n';

export type NavLabelKey = Extract<keyof Dict, `nav${string}`>;
export type NavHintKey = Extract<keyof Dict, `hint${string}`>;

export const APP_ROLES = [
  'cashier',
  'waiter',
  'kitchen',
  'manager',
  'owner',
  'platformAdmin',
  'guest',
] as const;
export type AppRole = (typeof APP_ROLES)[number];
export type RoleLabelKey = `role${Capitalize<AppRole>}` & keyof Dict;
export const roleLabelKey = (r: AppRole): RoleLabelKey =>
  `role${r[0]!.toUpperCase()}${r.slice(1)}` as RoleLabelKey;

export const ART_IDS = [
  'sell',
  'tables',
  'queue',
  'orders',
  'customers',
  'shift',
  'receipts',
  'takeOrder',
  'ready',
  'kitchen',
  'menu',
  'stock',
  'staff',
  'reports',
  'credit',
  'points',
  'modules',
  'devices',
  'dashboard',
  'ai',
  'branding',
  'flags',
  'audit',
  'line',
  'analytics',
  'platformAdmins',
  'orgMembers',
  'guestMenu',
  'pass',
  'book',
  'calendar',
  'karaoke',
  'translate',
  'folio',
  'pay',
  'waitlist',
  'timeclock',
  'tours',
  'stamps',
  'marketing',
  'hub',
  'flows',
  'home',
  'account',
  'billing',
] as const;
export type ArtId = (typeof ART_IDS)[number];

export type NavItem = {
  id: ArtId; // one id for nav item + illustration + icon
  path: string;
  label: NavLabelKey;
  hint?: NavHintKey;
  /** Item is usable only if at least one of these modules is enabled. Empty/absent = always. */
  anyModule?: readonly ModuleId[];
};

const item = (
  id: ArtId,
  path: string,
  label: NavLabelKey,
  hint?: NavHintKey,
  anyModule?: readonly ModuleId[],
): NavItem => ({
  id,
  path,
  label,
  hint,
  anyModule,
});

export const NAV_ITEMS: readonly NavItem[] = [
  item('home', '/', 'navHome'),
  item('account', '/account', 'navAccount'),
  item('billing', '/settings/billing', 'navBilling', 'hintBilling'),
  item('sell', '/sell', 'navSell', 'hintSell'),
  item('tables', '/tables', 'navTables', 'hintTables', ['tables.floorplan']),
  item('queue', '/queue', 'navQueue', 'hintQueue', ['queue.call']),
  item('orders', '/orders', 'navOrders', 'hintOrders'),
  item('customers', '/customers', 'navCustomers', 'hintCustomers', ['loyalty.network']),
  item('shift', '/shift', 'navShift', 'hintShift'),
  item('receipts', '/receipts', 'navReceipts', 'hintReceipts'),
  item('takeOrder', '/take-order', 'navTakeOrder', 'hintTakeOrder'),
  item('ready', '/ready', 'navReady', 'hintReady', ['kds']),
  item('kitchen', '/kds', 'navKitchen', 'hintKitchen', ['kds']),
  item('menu', '/menu', 'navMenu', 'hintMenu'),
  item('stock', '/stock', 'navStock', 'hintStock', ['stock']),
  item('staff', '/staff', 'navStaff', 'hintStaff'),
  item('reports', '/reports', 'navReports', 'hintReports'),
  item('credit', '/credit', 'navCredit', 'hintCredit', ['tender.credit']),
  item('points', '/points', 'navPoints', 'hintPoints', ['tender.points']),
  item('modules', '/modules', 'navModules', 'hintModules'),
  item('devices', '/devices', 'navDevices', 'hintDevices'),
  item('dashboard', '/dashboard', 'navDashboard', 'hintDashboard'),
  item('ai', '/ai', 'navAi', 'hintAi', ['ai.assistant']),
  item('branding', '/admin/branding', 'navBranding', 'hintBranding'),
  item('flags', '/admin/flags', 'navFlags', 'hintFlags'),
  item('audit', '/admin/audit', 'navAudit', 'hintAudit'),
  item('line', '/admin/line', 'navLine', 'hintLine'),
  item('analytics', '/admin/analytics', 'navAnalytics', 'hintAnalytics'),
  item('platformAdmins', '/admin/platform-admins', 'navPlatformAdmins', 'hintPlatformAdmins'),
  item('orgMembers', '/admin/org-members', 'navOrgMembers', 'hintOrgMembers'),
  item('guestMenu', '/g/menu', 'navGuestMenu', 'hintGuestMenu'),
  item('pass', '/g/pass', 'navPass', 'hintPass', ['loyalty.network']),
  item('book', '/g/book', 'navBook', 'hintBook', ['appointments']),
  item('calendar', '/calendar', 'navCalendar', 'hintCalendar', ['appointments']),
  item('karaoke', '/karaoke', 'navKaraoke', 'hintKaraoke', ['karaoke.rooms']),
  item('translate', '/translate', 'navTranslate', 'hintTranslate', ['ai.translate']),
  item('folio', '/folio', 'navFolio', 'hintFolio', ['folio']),
  item('pay', '/g/pay', 'navPay', 'hintPay', ['tender.promptpay']),
  item('waitlist', '/waitlist', 'navWaitlist', 'hintWaitlist', ['waitlist']),
  item('timeclock', '/timeclock', 'navTimeclock', 'hintTimeclock', ['timeclock']),
  item('tours', '/tours', 'navTours', 'hintTours', ['slots.booking']),
  item('stamps', '/stamps', 'navStamps', 'hintStamps', ['stamps']),
  item('marketing', '/marketing', 'navMarketing', 'hintMarketing', ['marketing']),
  item('hub', '/integrations', 'navHub', 'hintHub'),
  item('flows', '/help/flows', 'navFlows', 'hintFlows'),
];

export const NAV_BY_ID: Readonly<Record<ArtId, NavItem>> = Object.fromEntries(
  NAV_ITEMS.map((n) => [n.id, n]),
) as Record<ArtId, NavItem>;

export type RoleLayout = {
  /** Cards on the role home, in order. */
  cards: readonly ArtId[];
  /** Raised centre action of the bottom bar (the role's main job). */
  center?: ArtId;
  /** Bottom-bar tabs: first two left of the centre action, last one right of it; "More" is always the 5th slot. */
  tabs: readonly [ArtId, ArtId, ArtId];
};

/** See docs/UX-DESIGN.md §7. Order = importance for that role. */
export const ROLE_LAYOUT: Readonly<Record<AppRole, RoleLayout>> = {
  cashier: {
    center: 'sell',
    tabs: ['home', 'orders', 'tables'],
    cards: [
      'sell',
      'tables',
      'queue',
      'orders',
      'customers',
      'shift',
      'receipts',
      'calendar',
      'waitlist',
      'tours',
      'karaoke',
      'folio',
      'translate',
      'timeclock',
    ],
  },
  waiter: {
    center: 'takeOrder',
    tabs: ['home', 'tables', 'ready'],
    cards: [
      'takeOrder',
      'tables',
      'ready',
      'customers',
      'calendar',
      'waitlist',
      'translate',
      'timeclock',
    ],
  },
  kitchen: { tabs: ['home', 'kitchen', 'ready'], cards: ['kitchen', 'timeclock'] },
  manager: {
    center: 'sell',
    tabs: ['home', 'orders', 'reports'],
    cards: [
      'reports',
      'sell',
      'tables',
      'queue',
      'customers',
      'shift',
      'receipts',
      'calendar',
      'waitlist',
      'tours',
      'karaoke',
      'folio',
      'menu',
      'stock',
      'stamps',
      'marketing',
      'staff',
      'timeclock',
      'translate',
      'credit',
      'points',
      'audit',
    ],
  },
  owner: {
    center: 'dashboard',
    tabs: ['home', 'reports', 'menu'],
    cards: [
      'dashboard',
      'reports',
      'modules',
      'menu',
      'staff',
      'devices',
      'sell',
      'orders',
      'tables',
      'queue',
      'customers',
      'shift',
      'receipts',
      'calendar',
      'waitlist',
      'tours',
      'karaoke',
      'folio',
      'stock',
      'stamps',
      'marketing',
      'timeclock',
      'translate',
      'credit',
      'points',
      'ai',
      'hub',
      'billing',
      'audit',
    ],
  },
  platformAdmin: {
    tabs: ['home', 'branding', 'flags'],
    cards: ['branding', 'flags', 'ai', 'line', 'analytics', 'platformAdmins', 'orgMembers'],
  },
  guest: {
    center: 'guestMenu',
    tabs: ['home', 'pass', 'book'],
    cards: ['guestMenu', 'pass', 'book', 'pay'],
  },
};

// Cards whose illustration should span the full row on a phone.
export const WIDE_CARDS: ReadonlySet<ArtId> = new Set([
  'sell',
  'takeOrder',
  'kitchen',
  'dashboard',
  'branding',
  'guestMenu',
]);

/**
 * Which cards span the full row in the 2-column phone grid, for the cards in THIS order. A card from WIDE_CARDS that
 * would start in the right-hand column takes the card before it to a full row too, and a card that would sit alone in
 * the last row spans it — so the grid never has a hole next to a card (owner report 3 Dec 2026).
 */
export function wideCards(ids: readonly ArtId[]): Set<ArtId> {
  const wide = new Set<ArtId>();
  let col = 0; // 0 = the next card starts a row, 1 = it goes on the right
  ids.forEach((id, i) => {
    const last = i === ids.length - 1;
    if (WIDE_CARDS.has(id)) {
      if (col === 1) wide.add(ids[i - 1]!); // the card alone on the left fills its row instead of leaving a hole
      wide.add(id);
      col = 0;
    } else if (col === 0 && last) {
      wide.add(id);
    } else {
      col = col === 0 ? 1 : 0;
    }
  });
  return wide;
}

export type NavContext = {
  store: StoreModuleConfig;
  device?: DeviceModuleConfig;
  role?: RoleModuleConfig;
  /** Only for a role the shop made itself: its permissions decide which cards it gets (built-in roles have fixed layouts). */
  permissions?: readonly string[] | null;
};

/** Is this nav item usable right now? Items without module requirements always are. */
export function navItemEnabled(navItem: NavItem, ctx: NavContext): boolean {
  if (!navItem.anyModule || navItem.anyModule.length === 0) return true;
  return navItem.anyModule.some((m) => isEnabled(ctx.store, m, ctx.device, ctx.role));
}

/** Ids that must be shown grey and not clickable. */
export const disabledNavIds = (
  ctx: NavContext,
  items: readonly NavItem[] = NAV_ITEMS,
): Set<ArtId> => new Set(items.filter((n) => !navItemEnabled(n, ctx)).map((n) => n.id));

/** Screens that take the whole screen (no sidebar / top bar / bottom bar): the till's order screen. */
export const isFocusPath = (pathname: string): boolean => pathname.startsWith('/order/');

/** The item a path belongs to: the longest matching `path` wins ("/admin/audit/settings" → audit). */
export function activeNavId(
  pathname: string,
  items: readonly NavItem[] = NAV_ITEMS,
): ArtId | undefined {
  let best: NavItem | undefined;
  for (const n of items) {
    const match =
      n.path === '/' ? pathname === '/' : pathname === n.path || pathname.startsWith(`${n.path}/`);
    if (match && (!best || n.path.length > best.path.length)) best = n;
  }
  return best?.id;
}

/** The platform administrator's pages, reachable from any app: they are not tied to a shop or to its modules. */
export const PLATFORM_CARDS: readonly ArtId[] = [
  'branding',
  'flags',
  'ai',
  'line',
  'analytics',
  'platformAdmins',
  'orgMembers',
];

/**
 * What a page checks before it shows its content ([] = any signed-in member of the shop; 'owner' = the owner only).
 * A page not listed here needs nothing beyond membership or is a platform page. roleAudit.test.ts holds every built-in
 * role to it; a role the shop made itself gets its cards from it (customRoleCards).
 */
export const NAV_NEEDS: Partial<Record<ArtId, readonly string[] | 'owner'>> = {
  sell: ['order.create'],
  takeOrder: ['order.create'],
  tables: ['order.create'],
  queue: ['order.create'],
  orders: ['order.create'],
  customers: ['customer.view'],
  shift: ['shift.open_close'],
  receipts: [],
  ready: [],
  kitchen: ['kds.use'],
  calendar: ['order.create'],
  waitlist: ['order.create'],
  tours: ['order.create'],
  karaoke: ['order.create'],
  folio: ['order.create'],
  translate: ['order.create'],
  timeclock: [],
  menu: ['menu.edit'],
  stock: ['stock.view'],
  stamps: ['menu.edit'],
  marketing: ['menu.edit'],
  staff: ['staff.manage'],
  reports: ['report.view'],
  credit: ['report.view'],
  points: ['customer.view'],
  dashboard: ['report.view'],
  ai: ['report.view'],
  audit: ['audit.view'],
  modules: 'owner',
  devices: 'owner',
  billing: 'owner',
  hub: 'owner',
};
/** Back-office pages a role the shop made itself is given when it holds their rights (a stock keeper gets Stock). */
const CUSTOM_EXTRA_CARDS: readonly ArtId[] = ['stock', 'menu', 'reports', 'customers'];

const allowed = (id: ArtId, permissions: readonly string[]): boolean => {
  const need = NAV_NEEDS[id];
  if (need === undefined) return true;
  if (need === 'owner') return false;
  return need.every((p) => permissions.includes(p));
};

/** The cards of a role the shop made itself: its closest built-in layout without what it may not open, plus what its rights open. */
export function customRoleCards(base: readonly ArtId[], permissions: readonly string[]): ArtId[] {
  const kept = base.filter((id) => allowed(id, permissions));
  const extra = CUSTOM_EXTRA_CARDS.filter((id) => !kept.includes(id) && allowed(id, permissions));
  // the work this role exists for comes first (a stock keeper's Stock before the time clock)
  return [...extra.filter((id) => !base.includes(id)), ...kept];
}

/** The cards of a role; a platform administrator also gets the platform pages next to the ones of their shop role. */
export function layoutFor(
  role: AppRole,
  platformAdmin = false,
  permissions: readonly string[] | null = null,
): RoleLayout {
  const own = ROLE_LAYOUT[role];
  let base: RoleLayout = own;
  if (permissions) {
    const cards = customRoleCards(own.cards, permissions);
    // a tab it may not open gives its place to one of its own cards (the bar keeps its three slots)
    const spare = cards.filter((id) => !own.tabs.includes(id));
    const [a, b, c] = own.tabs.map((id) =>
      allowed(id, permissions) ? id : (spare.shift() ?? 'home'),
    );
    const { center, ...rest } = own;
    base = {
      ...rest,
      ...(center && allowed(center, permissions) ? { center } : {}),
      tabs: [a!, b!, c!],
      cards,
    };
  }
  if (!platformAdmin) return base;
  return { ...base, cards: [...new Set<ArtId>([...base.cards, ...PLATFORM_CARDS])] };
}

/** Items shown in the "More" sheet = everything the role can reach that is not already a tab / the centre action. */
export function moreItems(
  role: AppRole,
  platformAdmin = false,
  permissions: readonly string[] | null = null,
): ArtId[] {
  const layout = layoutFor(role, platformAdmin, permissions);
  const shown = new Set<ArtId>([...layout.tabs, ...(layout.center ? [layout.center] : [])]);
  return [...layout.cards.filter((id) => !shown.has(id)), ...menuExtraIds(role)];
}

/**
 * Menu-only items (sidebar and "More", never a home card): the system flow book for every staff role (owner order
 * 4 Dec 2026: "everyone can open it from the app") — not for the guest role, who never works the system.
 */
export const MENU_EXTRA_IDS: readonly ArtId[] = ['flows'];
export const menuExtraIds = (role: AppRole): readonly ArtId[] =>
  role === 'guest' ? [] : MENU_EXTRA_IDS;

/** Platform pages are never greyed out by a shop's module switches (the AI provider page has nothing to do with one shop's modules). */
export function ungatePlatform(disabled: Set<ArtId>, platformAdmin: boolean): Set<ArtId> {
  if (platformAdmin) for (const id of PLATFORM_CARDS) disabled.delete(id);
  return disabled;
}

/** Groups of the "More" sheet and the sidebar, in this order (owner order 3 Dec 2026, round 1). */
export const NAV_GROUPS = [
  'front',
  'booking',
  'menu',
  'customers',
  'reports',
  'team',
  'platform',
  'help',
] as const;
export type NavGroup = (typeof NAV_GROUPS)[number];
export type NavGroupLabelKey = `navGroup_${NavGroup}` & keyof Dict;
export const navGroupLabelKey = (g: NavGroup): NavGroupLabelKey =>
  `navGroup_${g}` as NavGroupLabelKey;

export const NAV_GROUP: Readonly<Record<ArtId, NavGroup>> = {
  home: 'front',
  account: 'team',
  sell: 'front',
  takeOrder: 'front',
  tables: 'front',
  orders: 'front',
  queue: 'front',
  shift: 'front',
  receipts: 'front',
  kitchen: 'front',
  ready: 'front',
  translate: 'front',
  guestMenu: 'front',
  pay: 'front',
  pass: 'customers',
  book: 'booking',
  calendar: 'booking',
  waitlist: 'booking',
  tours: 'booking',
  karaoke: 'booking',
  folio: 'booking',
  menu: 'menu',
  stock: 'menu',
  customers: 'customers',
  points: 'customers',
  credit: 'customers',
  stamps: 'customers',
  marketing: 'customers',
  dashboard: 'reports',
  reports: 'reports',
  ai: 'reports',
  staff: 'team',
  timeclock: 'team',
  devices: 'team',
  billing: 'team',
  modules: 'team',
  hub: 'team',
  audit: 'team',
  branding: 'platform',
  flags: 'platform',
  line: 'platform',
  analytics: 'platform',
  platformAdmins: 'platform',
  orgMembers: 'platform',
  flows: 'help',
};

/** Ids split into their groups (group order fixed, the role's order kept inside a group); empty groups are left out. */
export function groupNavIds(
  ids: readonly ArtId[],
  main?: ArtId | null,
): { group: NavGroup; ids: ArtId[] }[] {
  const groups = NAV_GROUPS.map((group) => ({
    group,
    ids: ids.filter((id) => NAV_GROUP[id] === group && id !== main),
  }));
  // the shop type's main page leads the first group (a resort's rooms, a spa's appointments)
  if (main && ids.includes(main)) {
    const first = groups.find((g) => g.ids.length > 0) ?? groups[0]!;
    first.ids.unshift(main);
  }
  return groups.filter((g) => g.ids.length > 0);
}

/**
 * The page a shop type works from (owner report 3 Dec 2026: "a resort shows a restaurant's menu"): it comes first on
 * the home page, takes the floor plan's place in the bottom bar and is where a till opens after the PIN.
 */
export const PROFILE_MAIN: Readonly<Record<StoreModuleConfig['profile'], ArtId>> = {
  restaurant: 'tables',
  cafe: 'sell',
  salon: 'calendar',
  spa: 'calendar',
  resort: 'folio',
  retail: 'sell',
  tours: 'tours',
  karaoke: 'karaoke',
};

/** The list with the shop type's main page first (unchanged when the list does not hold it). */
export const mainFirst = (ids: readonly ArtId[], main: ArtId | null | undefined): ArtId[] =>
  main && ids.includes(main) ? [main, ...ids.filter((id) => id !== main)] : [...ids];

/** Bottom-bar tabs for a shop type: the floor plan's slot shows the main page when the shop works from another one. */
export function tabsForProfile(
  tabs: RoleLayout['tabs'],
  main: ArtId | null | undefined,
  disabled: ReadonlySet<ArtId>,
  center?: ArtId,
): RoleLayout['tabs'] {
  if (!main || main === 'tables' || main === center || tabs.includes(main) || disabled.has(main))
    return tabs;
  return tabs.map((id) => (id === 'tables' ? main : id)) as unknown as RoleLayout['tabs'];
}

/** Does a nav item match what was typed in the "More" sheet's search box (its label or its hint, any letter case)? */
export function navMatches(label: string, hint: string | undefined, query: string): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (q === '') return true;
  return label.toLocaleLowerCase().includes(q) || (hint ?? '').toLocaleLowerCase().includes(q);
}

/**
 * Front of house / back office (owner order 3 Dec 2026, round 2): an owner or manager works in one of two modes, like a
 * till and its back office in other POS systems. Front = selling and bookings; back = menu, reports, team and settings.
 * Customers and the time clock belong to both.
 */
export type WorkMode = 'front' | 'back';
export type NavSide = WorkMode | 'both';
const BOTH_IDS: ReadonlySet<ArtId> = new Set<ArtId>([
  'home',
  'account',
  'customers',
  'timeclock',
  'flows',
]);
export function navSide(id: ArtId): NavSide {
  if (BOTH_IDS.has(id)) return 'both';
  const g = NAV_GROUP[id];
  return g === 'front' || g === 'booking' ? 'front' : g === 'customers' ? 'both' : 'back';
}
/** Keep the ids that belong to this mode (no mode = keep all). */
export const idsForMode = (ids: readonly ArtId[], mode: WorkMode | null | undefined): ArtId[] =>
  mode ? ids.filter((id) => navSide(id) === 'both' || navSide(id) === mode) : [...ids];
/** A role whose pages fall on both sides (owner, manager, platform administrator) gets the switch; a till role does not. */
export function roleHasModes(role: AppRole, platformAdmin = false): boolean {
  const cards = layoutFor(role, platformAdmin).cards;
  return (
    cards.filter((id) => navSide(id) === 'front').length >= 2 &&
    cards.filter((id) => navSide(id) === 'back').length >= 2
  );
}
