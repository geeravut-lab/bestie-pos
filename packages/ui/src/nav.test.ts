import { describe, expect, it } from 'vitest';
import { MODULE_IDS } from '@bestie/core';
import type { StoreModuleConfig } from '@bestie/core';
import { dict } from '@bestie/i18n';
import {
  APP_ROLES,
  ART_IDS,
  NAV_BY_ID,
  NAV_ITEMS,
  PLATFORM_CARDS,
  ROLE_LAYOUT,
  activeNavId,
  wideCards,
  disabledNavIds,
  layoutFor,
  moreItems,
  navItemEnabled,
  roleLabelKey,
  ungatePlatform,
} from './nav';
import type { ArtId } from './nav';

const store = (over: Partial<StoreModuleConfig> = {}): StoreModuleConfig => ({
  profile: 'cafe',
  plan: 'pro',
  moduleOverrides: {},
  legalSignOff: { cryptoTopup: false },
  ...over,
});

describe('nav list', () => {
  it('has exactly one item per art id and unique paths', () => {
    expect(NAV_ITEMS.map((n) => n.id).sort()).toEqual([...ART_IDS].sort());
    expect(new Set(NAV_ITEMS.map((n) => n.path)).size).toBe(NAV_ITEMS.length);
  });

  it('every label and hint exists in BOTH languages', () => {
    for (const lang of ['th', 'en'] as const) {
      for (const n of NAV_ITEMS) {
        expect(dict[lang][n.label], `${lang}.${n.label}`).toBeTruthy();
        if (n.hint) expect(dict[lang][n.hint], `${lang}.${n.hint}`).toBeTruthy();
      }
      for (const r of APP_ROLES)
        expect(dict[lang][roleLabelKey(r)], `${lang}.${roleLabelKey(r)}`).toBeTruthy();
    }
  });

  it('only references real modules', () => {
    for (const n of NAV_ITEMS) for (const m of n.anyModule ?? []) expect(MODULE_IDS).toContain(m);
  });

  it('every role layout points at real items and has a hint for each card', () => {
    for (const role of APP_ROLES) {
      const l = ROLE_LAYOUT[role];
      for (const id of [...l.cards, ...l.tabs, ...(l.center ? [l.center] : [])])
        expect(NAV_BY_ID[id], `${role}:${id}`).toBeDefined();
      for (const id of l.cards)
        expect(NAV_BY_ID[id].hint, `${role}:${id} needs a hint`).toBeTruthy();
    }
  });
});

describe('module gating', () => {
  it('greys out items whose module is off, keeps always-on items', () => {
    const grey = disabledNavIds({ store: store() }); // cafe: no floor plan, no AI; stock is on (owner decision 4 Dec)
    expect(grey.has('tables')).toBe(true);
    expect(grey.has('stock')).toBe(false);
    expect(
      disabledNavIds({ store: store({ moduleOverrides: { stock: false } }) }).has('stock'),
    ).toBe(true); // a shop that switched stock off keeps its choice
    expect(grey.has('credit')).toBe(true); // Credit is opt-in
    expect(grey.has('sell')).toBe(false);
    expect(grey.has('queue')).toBe(false); // cafe has queue
  });

  it('follows store overrides and device allow-lists', () => {
    expect(
      navItemEnabled(NAV_BY_ID.tables, {
        store: store({ moduleOverrides: { 'tables.floorplan': true } }),
      }),
    ).toBe(true);
    expect(
      navItemEnabled(NAV_BY_ID.queue, { store: store(), device: { moduleAllowList: ['kds'] } }),
    ).toBe(false);
  });
});

describe('activeNavId', () => {
  it('picks the longest matching path', () => {
    expect(activeNavId('/')).toBe('home');
    expect(activeNavId('/tables/12')).toBe('tables');
    expect(activeNavId('/admin/audit/settings')).toBe('audit');
    expect(activeNavId('/nope')).toBeUndefined();
  });
});

describe('moreItems', () => {
  it('lists role cards not already on the bar', () => {
    const more = moreItems('cashier');
    expect(more).not.toContain('sell'); // centre
    expect(more).not.toContain('orders'); // tab
    expect(more).toContain('shift');
  });
});

describe('a platform administrator in a shop app', () => {
  it('gets the platform pages next to the pages of the shop role', () => {
    const plain = layoutFor('owner').cards;
    expect(plain).not.toContain('branding');
    const pa = layoutFor('owner', true).cards;
    for (const id of PLATFORM_CARDS) expect(pa).toContain(id);
    expect(pa).toContain('dashboard'); // the shop role's own cards stay
    expect(new Set(pa).size).toBe(pa.length); // no card twice ('ai' was already an owner card)
    expect(moreItems('owner', true)).toContain('line');
  });
  it('never greys the platform pages because of a shop module switch', () => {
    const off = new Set<ArtId>(['ai', 'tables']);
    expect(ungatePlatform(new Set(off), true).has('ai')).toBe(false);
    expect(ungatePlatform(new Set(off), true).has('tables')).toBe(true);
    expect(ungatePlatform(new Set(off), false).has('ai')).toBe(true);
  });
});

describe('the shop type leads (owner report 3 Dec 2026)', () => {
  it('puts the main page first, in the first group, and in the floor plan tab', async () => {
    const { PROFILE_MAIN, mainFirst, groupNavIds, tabsForProfile } = await import('./nav');
    expect(PROFILE_MAIN.resort).toBe('folio');
    expect(mainFirst(['sell', 'tables', 'folio'], 'folio')).toEqual(['folio', 'sell', 'tables']);
    expect(mainFirst(['sell', 'tables'], 'folio')).toEqual(['sell', 'tables']);
    const groups = groupNavIds(['sell', 'tables', 'calendar', 'folio', 'customers'], 'folio');
    expect(groups[0]!.ids[0]).toBe('folio');
    expect(groups.flatMap((g) => g.ids).filter((id) => id === 'folio')).toHaveLength(1);
    expect(tabsForProfile(['home', 'orders', 'tables'], 'folio', new Set())).toEqual([
      'home',
      'orders',
      'folio',
    ]);
    // switched off, or the shop works from its tables: unchanged
    expect(tabsForProfile(['home', 'orders', 'tables'], 'folio', new Set(['folio']))).toEqual([
      'home',
      'orders',
      'tables',
    ]);
    // a cafe's main page is the sell button in the middle: no second copy in the tabs
    expect(tabsForProfile(['home', 'orders', 'tables'], 'sell', new Set(), 'sell')).toEqual([
      'home',
      'orders',
      'tables',
    ]);
    expect(tabsForProfile(['home', 'orders', 'tables'], 'tables', new Set())).toEqual([
      'home',
      'orders',
      'tables',
    ]);
  });
});

describe('home cards leave no holes in the 2-column phone grid (owner report 3 Dec 2026)', () => {
  // every row is either one wide card or two normal cards
  const rows = (ids: ArtId[]) => {
    const wide = wideCards(ids);
    const out: number[] = [];
    let open = 0;
    for (const id of ids) {
      if (wide.has(id)) {
        expect(open).toBe(0); // a wide card never starts next to a card on its left
        out.push(1);
      } else if (open === 0) open = 1;
      else {
        out.push(2);
        open = 0;
      }
    }
    expect(open).toBe(0); // nothing alone at the end
    return out;
  };

  it('a wide card after a single card takes that card to a full row too', () => {
    expect([...wideCards(['tables', 'takeOrder', 'ready', 'customers'])]).toEqual([
      'tables',
      'takeOrder',
    ]);
  });

  it('the last card alone spans its row', () => {
    expect(wideCards(['ready', 'customers', 'timeclock']).has('timeclock')).toBe(true);
  });

  it('every role layout fills its rows', () => {
    for (const role of Object.keys(ROLE_LAYOUT) as (keyof typeof ROLE_LAYOUT)[]) {
      const cards = ROLE_LAYOUT[role].cards;
      for (let n = 1; n <= cards.length; n++) rows(cards.slice(0, n));
      // and with any one card hidden (a switched-off feature)
      cards.forEach((_, i) => rows(cards.filter((__, j) => j !== i)));
    }
  });
});
