import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { StoreModuleConfig } from '@bestie/core';
import { AppShell } from './AppShell';
import { APP_ROLES, ROLE_LAYOUT, layoutFor, navSide, roleHasModes } from './nav';
import { CARD_PHOTOS } from './cardPhotos';
import { RoleHome } from './RoleHome';

afterEach(cleanup);

const store = (profile: StoreModuleConfig['profile']): StoreModuleConfig => ({
  profile,
  plan: 'pro',
  moduleOverrides: {},
  legalSignOff: { cryptoTopup: false },
});

const wrap = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);

describe('<RoleHome>', () => {
  it('renders one illustrated card per role card and leaves out modules that are off', () => {
    wrap(<RoleHome role="cashier" ctx={{ store: store('restaurant') }} onNavigate={() => {}} />);
    const cards = screen.getAllByRole('link');
    expect(cards.length).toBeGreaterThan(3);
    expect(cards.length).toBeLessThan(ROLE_LAYOUT.cashier.cards.length);
    expect(screen.queryByRole('link', { name: /Queue/ })).toBeNull(); // restaurant has no queue module
    const sell = cards.find((c) => within(c).queryByText('Sell'))!;
    expect(sell.getAttribute('href')).toBe('/sell');
    // the big cards carry a realistic photo in the theme's colours
    expect(sell.querySelector('img')?.getAttribute('src')).toBe(CARD_PHOTOS.sell);
    expect(screen.queryByRole('link', { name: 'Turn on more features' })).toBeNull(); // not the owner
  });

  it('the owner is told how many are hidden and gets one link to switch them on', async () => {
    const onNavigate = vi.fn();
    wrap(<RoleHome role="owner" ctx={{ store: store('restaurant') }} onNavigate={onNavigate} />);
    expect(screen.getByText(/hidden because this shop has not switched them on/)).toBeTruthy();
    await userEvent.click(screen.getByRole('link', { name: 'Turn on more features' }));
    expect(onNavigate).toHaveBeenCalledWith('/modules');
  });

  it('uses an admin-uploaded image instead of the built-in illustration', () => {
    wrap(
      <RoleHome
        role="cashier"
        ctx={{ store: store('cafe') }}
        onNavigate={() => {}}
        imageUrls={{ sell: '/img/sell.png' }}
      />,
    );
    const img = screen.getByRole('img', { name: /Illustration for Sell/ });
    expect(img.getAttribute('src')).toBe('/img/sell.png');
  });

  it('has a photo for every big card of the till roles and the guest', () => {
    for (const role of ['cashier', 'waiter', 'kitchen', 'guest'] as const)
      for (const id of ROLE_LAYOUT[role].cards)
        expect(CARD_PHOTOS[id], `${role}: ${id}`).toBeTruthy();
  });

  it('has a photo for every card of a big-card home, platform administrators and custom roles included (owner report 4 Dec)', () => {
    const everything = [
      'order.create',
      'payment.take',
      'customer.view',
      'menu.edit',
      'report.view',
      'stock.view',
      'kds.use',
    ];
    for (const role of APP_ROLES)
      for (const pa of [false, true]) {
        if (roleHasModes(role, pa)) continue; // owner / manager / platform: small tiles with icons
        for (const perms of [null, everything])
          for (const id of layoutFor(role, pa, perms).cards)
            expect(
              CARD_PHOTOS[id],
              `${role}${pa ? ' + platform' : ''}${perms ? ' (custom)' : ''}: ${id}`,
            ).toBeTruthy();
      }
  });

  it('a role the shop made itself gets the cards its rights open (a stock keeper gets Stock first)', () => {
    const cards = layoutFor('kitchen', false, ['stock.view', 'stock.manage']).cards;
    expect(cards[0]).toBe('stock');
    expect(cards).not.toContain('kitchen'); // no kds.use: the kitchen screen would refuse it
    expect(cards).toContain('timeclock');
    expect(layoutFor('kitchen', false, ['stock.view']).tabs).not.toContain('kitchen');
  });

  it('navigates on tap and shows a spinner on the pending card', async () => {
    const onNavigate = vi.fn();
    const { rerender } = wrap(
      <RoleHome role="cashier" ctx={{ store: store('restaurant') }} onNavigate={onNavigate} />,
    );
    await userEvent.click(screen.getByRole('link', { name: /Sell/ }));
    expect(onNavigate).toHaveBeenCalledWith('/sell');

    rerender(
      <I18nProvider initialLang="en">
        <RoleHome
          role="cashier"
          ctx={{ store: store('restaurant') }}
          onNavigate={onNavigate}
          pendingPath="/orders"
        />
      </I18nProvider>,
    );
    const orders = screen.getByRole('link', { name: /Orders/ });
    expect(orders.getAttribute('aria-busy')).toBe('true');
    expect(orders.querySelector('.spinner')).not.toBeNull();
    await userEvent.click(orders);
    expect(onNavigate).toHaveBeenCalledTimes(1); // no double navigation while pending
  });
});

describe('front of house / back office', () => {
  it('only a role with pages on both sides gets the switch', () => {
    expect(roleHasModes('owner')).toBe(true);
    expect(roleHasModes('manager')).toBe(true);
    expect(roleHasModes('cashier')).toBe(false);
    expect(roleHasModes('kitchen')).toBe(false);
    expect(navSide('sell')).toBe('front');
    expect(navSide('menu')).toBe('back');
    expect(navSide('customers')).toBe('both');
  });

  it('the owner home in the back office shows grouped tiles of that half and the extra part on top', async () => {
    const onWorkMode = vi.fn();
    wrap(
      <RoleHome
        role="owner"
        ctx={{ store: store('restaurant') }}
        onNavigate={() => {}}
        workMode="back"
        onWorkMode={onWorkMode}
        extra={<p>today figures</p>}
      />,
    );
    expect(screen.getByText('today figures')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Team and settings' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Staff/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Sell/ })).toBeNull(); // selling is front of house
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Front of house or back office' })).getByRole(
        'button',
        { name: 'Front of house' },
      ),
    );
    expect(onWorkMode).toHaveBeenCalledWith('front');
  });

  it('the sidebar and "More" follow the mode', async () => {
    wrap(
      <AppShell
        role="owner"
        ctx={{ store: store('restaurant') }}
        path="/"
        onNavigate={() => {}}
        workMode="front"
        onWorkMode={() => {}}
      >
        <p>content</p>
      </AppShell>,
    );
    const side = screen.getAllByRole('navigation')[0]!;
    expect(within(side).getByRole('link', { name: /Tables/ })).toBeTruthy();
    expect(within(side).queryByRole('link', { name: /Shop features/ })).toBeNull();
  });
});

describe('<AppShell>', () => {
  const props = {
    role: 'cashier' as const,
    ctx: { store: store('cafe') },
    path: '/',
    onNavigate: () => {},
  };

  it('bottom bar = 2 tabs, raised centre action, 1 tab, More', () => {
    wrap(
      <AppShell {...props}>
        <p>content</p>
      </AppShell>,
    );
    const bar = screen.getByRole('navigation', { name: 'Main menu' });
    expect(bar.className).toContain('bar');
    expect(bar.children).toHaveLength(5);
    expect(within(bar).getByRole('link', { name: /Sell/ }).className).toContain('bar-center');
    expect(within(bar).getByRole('link', { name: /Home/ }).getAttribute('aria-current')).toBe(
      'page',
    );
  });

  it('shows a progress bar and spinner on the tapped menu item while the next screen loads', () => {
    wrap(
      <AppShell {...props} pendingPath="/orders">
        <p>content</p>
      </AppShell>,
    );
    expect(screen.getByRole('progressbar')).toBeTruthy();
    expect(document.querySelectorAll('[aria-busy="true"] .spinner').length).toBeGreaterThan(0);
  });

  it('More sheet lists the remaining items, closes with ✕ and Esc, and picking an item closes it', async () => {
    const onNavigate = vi.fn();
    wrap(
      <AppShell {...props} onNavigate={onNavigate}>
        <p>content</p>
      </AppShell>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Shift')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('link', { name: /Shift/ }));
    expect(onNavigate).toHaveBeenCalledWith('/shift', true); // replaces the entry the sheet reserved
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('More sheet groups its items under headings, leaves out switched-off modules and can be searched', async () => {
    const onNavigate = vi.fn();
    wrap(
      <AppShell
        {...props}
        role="owner"
        ctx={{ store: store('restaurant') }}
        onNavigate={onNavigate}
      >
        <p>content</p>
      </AppShell>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Front of house' })).toBeTruthy();
    expect(within(dialog).getByRole('heading', { name: 'Team and settings' })).toBeTruthy();
    expect(within(dialog).queryByRole('link', { name: /Queue/ })).toBeNull(); // no queue module in a restaurant
    await userEvent.type(
      within(dialog).getByRole('searchbox', { name: 'Search the menu' }),
      'staff',
    );
    expect(within(dialog).getByRole('link', { name: /Staff/ })).toBeTruthy();
    expect(within(dialog).queryByRole('link', { name: /Shop devices/ })).toBeNull();
    await userEvent.clear(within(dialog).getByRole('searchbox', { name: 'Search the menu' }));
    await userEvent.type(
      within(dialog).getByRole('searchbox', { name: 'Search the menu' }),
      'zzzz',
    );
    expect(within(dialog).getByText('Nothing matches that')).toBeTruthy();
  });

  it('More sheet shows an extra control from the app (the phone lock row) that can close the sheet and navigate', async () => {
    const onNavigate = vi.fn();
    wrap(
      <AppShell
        {...props}
        onNavigate={onNavigate}
        moreExtra={(go) => (
          <button type="button" onClick={() => go('/devices')}>
            Lock this device
          </button>
        )}
      >
        <p>content</p>
      </AppShell>,
    );
    expect(screen.queryByRole('button', { name: 'Lock this device' })).toBeNull(); // only inside the sheet
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Lock this device' }),
    );
    expect(onNavigate).toHaveBeenCalledWith('/devices', true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('More sheet opens on the current page and shows ↑ / ↓ hints while items are hidden above or below', async () => {
    // jsdom has no layout: give the list a fixed size (100 px window over 400 px of items)
    const proto = HTMLElement.prototype;
    const saved = ['clientHeight', 'scrollHeight', 'offsetHeight', 'offsetTop'].map(
      (k) => [k, Object.getOwnPropertyDescriptor(proto, k)] as const,
    );
    Object.defineProperty(proto, 'clientHeight', {
      configurable: true,
      get() {
        return (this as HTMLElement).classList.contains('sheet-list') ? 100 : 0;
      },
    });
    Object.defineProperty(proto, 'scrollHeight', {
      configurable: true,
      get() {
        return (this as HTMLElement).classList.contains('sheet-list') ? 400 : 0;
      },
    });
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get: () => 20 });
    Object.defineProperty(proto, 'offsetTop', {
      configurable: true,
      get() {
        return (this as HTMLElement).getAttribute('aria-current') === 'page' ? 300 : 0;
      },
    });
    try {
      wrap(
        <AppShell {...props} path="/shift">
          <p>content</p>
        </AppShell>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'More' }));
      const list = document.querySelector('.sheet-list') as HTMLElement;
      expect(list.scrollTop).toBe(260); // the current page (Shift) is centred: 300 - (100 - 20) / 2
      expect(screen.getByRole('button', { name: /More above/ })).toBeTruthy();
      expect(screen.getByRole('button', { name: /More below/ })).toBeTruthy();

      list.scrollTop = 0;
      list.dispatchEvent(new Event('scroll'));
      expect(await screen.findByRole('button', { name: /More below/ })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /More above/ })).toBeNull();

      list.scrollTop = 300; // at the end: nothing hidden below
      list.dispatchEvent(new Event('scroll'));
      expect(await screen.findByRole('button', { name: /More above/ })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /More below/ })).toBeNull();
    } finally {
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(proto, k, d);
        else delete (proto as unknown as Record<string, unknown>)[k];
      }
    }
  });
});
