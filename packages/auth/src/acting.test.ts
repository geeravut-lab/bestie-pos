import { describe, expect, it } from 'vitest';
import { effectiveActing, exceedsAccount, withActing } from './acting';
import type { ActingIdentity } from './acting';
import type { Membership } from './myContext';

const acting: ActingIdentity = {
  staffId: 'nok',
  accountId: 'u1',
  displayName: 'Nok',
  roleName: 'Cashier',
  roleBuiltIn: 'cashier',
  permissions: ['payment.take'],
  hiddenModules: ['kiosk'],
};
const account: Membership = {
  staffId: 'tablet',
  orgId: 'o1',
  orgName: 'Acme',
  storeId: 's1',
  displayName: 'Tablet account',
  roleBuiltIn: 'manager',
  roleName: 'Manager',
  permissions: ['staff.manage', 'menu.edit', 'payment.take'],
  hiddenModules: [],
  legalSignOff: { cryptoTopup: false },
};

describe('acting identity', () => {
  it('counts only for the account that unlocked', () => {
    expect(effectiveActing(acting, 'u1')).toBe(acting);
    expect(effectiveActing(acting, 'someone-else')).toBeNull();
    expect(effectiveActing(acting, undefined)).toBeNull();
    expect(effectiveActing(null, 'u1')).toBeNull();
  });
  it("the acting person's role replaces the account's role — they never get MORE than their own permissions", () => {
    const m = withActing(account, acting)!;
    expect(m.permissions).toEqual(['payment.take']);
    expect(m.roleBuiltIn).toBe('cashier');
    expect(m.hiddenModules).toEqual(['kiosk']);
    expect(m.orgId).toBe('o1'); // still the same shop
    expect(m.legalSignOff).toEqual({ cryptoTopup: false });
  });
  it('without an acting person the account is used as it is', () => {
    expect(withActing(account, null)).toBe(account);
    expect(withActing(undefined, acting)).toBeUndefined();
  });
  it('a person stronger than the device account works within the account: its role and screens, the rights both hold', () => {
    const cashierAccount: Membership = {
      ...account,
      roleBuiltIn: 'cashier',
      roleName: 'Cashier',
      permissions: ['order.create', 'payment.take', 'drawer.open'],
    };
    const owner: ActingIdentity = {
      ...acting,
      staffId: 'boss',
      displayName: 'Demo Owner',
      roleBuiltIn: 'owner',
      roleName: 'Owner',
      permissions: ['order.create', 'payment.take', 'module.toggle', 'staff.manage'],
      hiddenModules: [],
    };
    const m = withActing(cashierAccount, owner)!;
    expect(m.roleBuiltIn).toBe('cashier'); // the owner's home and menus would only offer pages the database refuses
    expect(m.permissions).toEqual(['order.create', 'payment.take']);
    expect(m.displayName).toBe('Demo Owner'); // still the person who is acting
    expect(m.staffId).toBe('boss');
    expect(m.cappedFrom).toEqual({ roleBuiltIn: 'owner', roleName: 'Owner' });

    const manager: ActingIdentity = {
      ...owner,
      roleBuiltIn: 'manager',
      roleName: 'Manager',
      permissions: ['payment.take', 'refund.create'],
    };
    expect(withActing(cashierAccount, manager)!.permissions).toEqual(['payment.take']);
    expect(withActing(cashierAccount, manager)!.cappedFrom?.roleBuiltIn).toBe('manager');
  });
  it('who exceeds the account: never on an owner account; an owner, or anyone with a right the account lacks, on others', () => {
    const ownerAccount = { roleBuiltIn: 'owner' as const, permissions: [] };
    const cashierAccount = {
      roleBuiltIn: 'cashier' as const,
      permissions: ['order.create', 'payment.take'] as Membership['permissions'],
    };
    expect(
      exceedsAccount(ownerAccount, { roleBuiltIn: 'owner', permissions: ['module.toggle'] }),
    ).toBe(false);
    expect(exceedsAccount(cashierAccount, { roleBuiltIn: 'owner', permissions: [] })).toBe(true);
    expect(
      exceedsAccount(cashierAccount, { roleBuiltIn: 'waiter', permissions: ['order.create'] }),
    ).toBe(false);
    expect(
      exceedsAccount(cashierAccount, { roleBuiltIn: 'manager', permissions: ['refund.create'] }),
    ).toBe(true);
    // a waiter on a cashier account keeps the waiter's own (smaller) role and screens
    const waiter: ActingIdentity = {
      ...acting,
      roleBuiltIn: 'waiter',
      roleName: 'Waiter',
      permissions: ['order.create'],
    };
    const m = withActing({ ...account, ...cashierAccount, roleName: 'Cashier' }, waiter)!;
    expect(m.roleBuiltIn).toBe('waiter');
    expect(m.cappedFrom).toBeUndefined();
  });
});
