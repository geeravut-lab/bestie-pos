import type { Membership } from './myContext';

/** Who is acting on a shared till right now (chosen with a PIN). Replaces the signed-in account's own role for screens. */
export type ActingIdentity = Pick<
  Membership,
  'staffId' | 'displayName' | 'roleBuiltIn' | 'roleName' | 'permissions' | 'hiddenModules'
> & {
  /** The signed-in account this PIN unlock belongs to: an unlock never survives a different account. */
  accountId: string;
};

/** An unlock counts only for the account that made it (sign out + sign in as someone else = locked again). */
export const effectiveActing = (
  acting: ActingIdentity | null | undefined,
  accountId: string | undefined,
): ActingIdentity | null => (acting && accountId && acting.accountId === accountId ? acting : null);

/**
 * Does this person hold more than the signed-in account? The database only knows the account (RLS and every
 * permission check run as it), so a stronger person on a weaker device account could never use their extra rights.
 * An owner ACCOUNT can do everything, so nobody exceeds it.
 */
export const exceedsAccount = (
  base: Pick<Membership, 'roleBuiltIn' | 'permissions'>,
  person: Pick<Membership, 'roleBuiltIn' | 'permissions'>,
): boolean =>
  base.roleBuiltIn !== 'owner' &&
  (person.roleBuiltIn === 'owner' || person.permissions.some((p) => !base.permissions.includes(p)));

/**
 * The membership the screens use: the account's own, with the acting person on top — never MORE than the account:
 * a person stronger than the device account works with the account's role (its home cards and menus) and the
 * permissions both hold, keeps their own name for "who is acting", and `cappedFrom` remembers their own role.
 */
export const withActing = (
  base: Membership | undefined,
  acting: ActingIdentity | null,
): Membership | undefined => {
  if (!base || !acting) return base;
  if (!exceedsAccount(base, acting)) return { ...base, ...acting };
  return {
    ...base,
    staffId: acting.staffId,
    displayName: acting.displayName,
    permissions: acting.permissions.filter((p) => base.permissions.includes(p)),
    hiddenModules: [...new Set([...base.hiddenModules, ...acting.hiddenModules])],
    cappedFrom: { roleBuiltIn: acting.roleBuiltIn, roleName: acting.roleName },
  };
};
