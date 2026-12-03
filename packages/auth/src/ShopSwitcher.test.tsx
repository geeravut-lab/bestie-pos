import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { Membership, MyContext, StoreInfo } from './myContext';
import { readShopChoice, saveShopChoice, switchableStores, useShopChoice } from './shopChoice';
import { ShopSwitcher } from './ShopSwitcher';
import { keyedPage } from './AuthApp';

afterEach(cleanup);
beforeEach(() => localStorage.clear());

const shop = (id: string, name: string, profile: StoreInfo['profile'], orgId = 'o1') =>
  ({ id, name, profile, orgId }) as StoreInfo;
const stores = [shop('a', 'Island Kitchen', 'restaurant'), shop('b', 'Sea Salon', 'salon')];
const ctx = {
  profile: null,
  memberships: [],
  stores: [...stores, shop('c', 'Other Co', 'cafe', 'o2')],
  isPlatformAdmin: false,
} as MyContext;

describe('switchableStores', () => {
  it('lists every shop of the business for an all-shops member, nothing for a member of one shop', () => {
    expect(
      switchableStores(ctx, { orgId: 'o1', storeId: null } as Membership).map((s) => s.id),
    ).toEqual(['a', 'b']);
    expect(switchableStores(ctx, { orgId: 'o1', storeId: 'a' } as Membership)).toEqual([]);
    expect(switchableStores(ctx, undefined)).toEqual([]);
  });
});

describe('shop choice on this device', () => {
  it('is kept per account and business, and every user of the hook follows a change', () => {
    expect(readShopChoice('u1', 'o1')).toBeNull();
    saveShopChoice('u1', 'o1', 'b');
    expect(readShopChoice('u1', 'o1')).toBe('b');
    expect(readShopChoice('u2', 'o1')).toBeNull(); // another account on the same browser
    const one = renderHook(() => useShopChoice('u1', 'o1'));
    const two = renderHook(() => useShopChoice('u1', 'o1'));
    expect(one.result.current[0]).toBe('b');
    act(() => one.result.current[1]('a'));
    expect(one.result.current[0]).toBe('a');
    expect(two.result.current[0]).toBe('a');
  });
  it('still works for the session when the browser refuses storage', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    saveShopChoice('u9', 'o1', 'b');
    expect(readShopChoice('u9', 'o1')).toBe('b');
    spy.mockRestore();
  });
});

const mount = (props: Partial<React.ComponentProps<typeof ShopSwitcher>> = {}) => {
  const onPick = vi.fn();
  render(
    <I18nProvider initialLang="en">
      <ShopSwitcher variant="bar" stores={stores} currentId="a" onPick={onPick} {...props} />
    </I18nProvider>,
  );
  return onPick;
};

describe('<ShopSwitcher>', () => {
  it('top bar: shows the shop being viewed; the list names each shop and its kind and marks the current one', async () => {
    const onPick = mount();
    const btn = screen.getByRole('button', { name: /Shop you are viewing: Island Kitchen/ });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(
      screen
        .getByRole('button', { name: /Island Kitchen.*Restaurant/ })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: /Sea Salon/ }));
    expect(onPick).toHaveBeenCalledWith('b');
    expect(btn.getAttribute('aria-expanded')).toBe('false'); // closes after a pick
  });

  it('top bar: Esc and a tap outside close the list; picking the current shop changes nothing', async () => {
    const onPick = mount();
    const btn = screen.getByRole('button', { name: /Shop you are viewing/ });
    await userEvent.click(btn);
    await userEvent.keyboard('{Escape}');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(btn);
    await userEvent.click(document.body);
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(btn);
    await userEvent.click(screen.getByRole('button', { name: /Island Kitchen.*Restaurant/ }));
    expect(onPick).not.toHaveBeenCalled();
  });

  it('phone row: opens the list under itself', async () => {
    const onPick = mount({ variant: 'row' });
    const row = screen.getByRole('button', {
      name: /Shop you are viewing.*Island Kitchen.*Change shop/,
    });
    await userEvent.click(row);
    await userEvent.click(screen.getByRole('button', { name: /Sea Salon/ }));
    expect(onPick).toHaveBeenCalledWith('b');
  });

  it('says that a till keeps selling for the shop it is set up as', async () => {
    mount({ currentId: 'b', boundStoreId: 'a' });
    await userEvent.click(screen.getByRole('button', { name: /Shop you are viewing/ }));
    expect(screen.getByText(/set up as a device of Island Kitchen/)).toBeTruthy();
  });

  it('is not shown for a business with one shop', () => {
    mount({ stores: [stores[0]!] });
    expect(screen.queryByRole('button', { name: /Shop you are viewing/ })).toBeNull();
  });
});

describe('keyedPage', () => {
  it('keeps "no page" as null so the role home still shows, and keys a real page by the shop', () => {
    expect(keyedPage(null, 'a')).toBeNull();
    expect(keyedPage(undefined, 'a')).toBeNull();
    const el = keyedPage(<p>menu</p>, 'b') as { key: string };
    expect(el).not.toBeNull();
    expect(el.key).toBe('b');
  });
});
