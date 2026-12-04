import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isEnabledForStore } from '@bestie/core';
import type { BusinessProfile, ModuleId, Permission } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { createBrowserClient, readPublicEnv } from '@bestie/supabase';
import type { PublicEnv } from '@bestie/supabase';
import { AppRoot, AsyncButton, Icon, Spinner } from '@bestie/ui';
import { trackPage } from './useUsageTracking';
import type { AppId } from '@bestie/ui';
import {
  AccountPage,
  AuthFrame,
  LoginPage,
  Notice,
  OnboardingPage,
  SsoCallbackPage,
} from './components';
import { AuthProvider, useAuth } from './context';
import { NotificationBell, NotificationsPage } from './Notifications';
import { useBrand } from './useBrand';
import { useStoreTheme } from './useStoreTheme';
import { useCardImages } from './useCardImages';
import { appRoleFor, pickStore } from './myContext';
import type { Membership } from './myContext';
import { roleDisplay } from './roleLabel';
import { switchableStores, useShopChoice } from './shopChoice';
import { ShopSwitcher } from './ShopSwitcher';
import { effectiveActing, withActing } from './acting';
import type { ActingIdentity } from './acting';

/** What a back-office page needs to know about who is looking at it and where. */
export type PageContext = {
  path: string;
  navigate: (path: string) => void;
  client: SupabaseClient;
  orgId: string;
  storeId: string | null;
  permissions: readonly Permission[];
  isOwner: boolean;
  isPlatformAdmin: boolean;
  /** The person acting right now (the PIN-unlocked staff member on a till, else the signed-in account's own staff row). */
  staffId?: string;
  /** Display name of that person (for receipts). */
  staffName?: string;
  /** The shop this person works in (their own, else the org's first) — never null for a signed-in member with a shop. */
  homeStoreId?: string | null;
  /** Is this module on in the person's shop (registry + the owner's switches + plan + legal gates)? Absent = no information, treat as on. */
  isModuleOn?: (id: ModuleId) => boolean;
  /** The kind of business of the shop shown (decides the page a till opens on). */
  profile?: BusinessProfile;
  /**
   * The SIGNED-IN account's own role, whoever unlocked the till with a PIN: the database applies this account's
   * rights to everything, so a till signed in as the owner hands the owner's rights to whoever holds it.
   */
  account?: Pick<Membership, 'roleBuiltIn' | 'roleName' | 'permissions'>;
};

/** Tablet mode (apps/pos): a lock screen in front of the app, the acting person's role, extra header controls. */
/** Takes the app to the home page once (after a sign-in from the login screen). */
function GoHome({
  path,
  navigate,
  onDone,
}: {
  path: string;
  navigate: (p: string) => void;
  onDone: () => void;
}) {
  useEffect(() => {
    if (path !== '/') navigate('/');
    onDone();
  }, [path, navigate, onDone]);
  return <Loading />;
}

/** Pages of the guest role (`/g/…`): no shop, no account. */
export type GuestPages = (p: {
  path: string;
  navigate: (path: string) => void;
}) => ReactNode | null;

export type DeviceMode = {
  /** Full-screen takeover (device not set up / locked). Return null once someone is working. */
  gate: (ctx: PageContext, acting: ActingIdentity | null) => ReactNode | null;
  /** What the app remembers; an unlock that belongs to another account is ignored. */
  acting: ActingIdentity | null;
  headerExtra?: ReactNode;
  /** The shop this device is set up as: its sales screens stay with that shop whatever the shop switcher shows. */
  boundStoreId?: string | null;
  /** Phones: rows for the top of the "More" sheet (lock this device / set it up to switch person with a PIN). */
  moreExtra?: (go: (path: string) => void) => ReactNode;
};

/**
 * A page mounted afresh for each shop (so it never shows one shop's data under another's name). No page stays
 * null, because null is what tells the shell to show the role home.
 */
export function keyedPage(page: ReactNode | null | undefined, shopKey: string): ReactNode | null {
  return page ? <Fragment key={shopKey}>{page}</Fragment> : null;
}

function AccountLink() {
  const { t } = useI18n();
  return (
    <a className="icon-button" href="/account" aria-label={t.navAccount} title={t.navAccount}>
      <Icon name="account" />
    </a>
  );
}

/** Who is working and in which role (the person who unlocked the till, or the signed-in account), always visible in the top bar. */
export function RoleChip({
  membership,
  place,
  platformAdmin,
}: {
  membership: Membership;
  place: string;
  platformAdmin: boolean;
}) {
  const { t } = useI18n();
  // a stronger person on a weaker device account: their own role, and what this device lets them do
  const capped = membership.cappedFrom;
  const role = roleDisplay(capped ?? membership, t);
  const where = capped ? fmt(t.roleCappedAs, { role: roleDisplay(membership, t) }) : place;
  const full = [role, where, platformAdmin ? t.acctPlatformAdmin : ''].filter(Boolean).join(' · ');
  return (
    <span className="role-chip" title={full} aria-label={`${t.headerRoleLabel}: ${full}`}>
      <strong>{role}</strong>
      {where ? <span className="role-chip-place">{where}</span> : null}
    </span>
  );
}

function Loading() {
  const { t } = useI18n();
  return (
    <AuthFrame>
      <p className="sso-working" role="status">
        <Spinner /> {t.appLoading}
      </p>
    </AuthFrame>
  );
}

function LoadFailed({ onRetry }: { onRetry: () => Promise<void> }) {
  const { t } = useI18n();
  return (
    <AuthFrame>
      <section className="card auth-card">
        <Notice kind="error">{t.err_load_failed}</Notice>
        <AsyncButton onClick={onRetry}>{t.retry}</AsyncButton>
      </section>
    </AuthFrame>
  );
}

function Inner({
  app,
  env,
  pages,
  guestPages,
  deviceMode,
  homeExtra,
}: {
  app: AppId;
  env: PublicEnv | undefined;
  pages?: (ctx: PageContext) => ReactNode | null;
  guestPages?: GuestPages;
  deviceMode?: DeviceMode;
  homeExtra?: (ctx: PageContext) => ReactNode;
}) {
  const auth = useAuth();
  const { my } = auth;
  // The person who unlocked the till (PIN) replaces the account's own role — but only for THIS signed-in account.
  const acting = effectiveActing(deviceMode?.acting, auth.user?.id);
  const baseMembership = my.data?.memberships[0];
  const membership = useMemo(() => withActing(baseMembership, acting), [baseMembership, acting]);
  // A member of every shop chooses which one the app shows (kept on this device); others always see their own shop.
  const [chosenShop, chooseShop] = useShopChoice(auth.user?.id, membership?.orgId);
  const store = useMemo(
    () => (my.data ? pickStore(my.data, membership, chosenShop) : undefined),
    [my.data, membership, chosenShop],
  );
  const switchable = useMemo(
    () => (my.data ? switchableStores(my.data, membership) : []),
    [my.data, membership],
  );
  const pageContext = useCallback(
    (path: string, navigate: (p: string) => void): PageContext | null =>
      auth.client && membership && my.data
        ? {
            path,
            navigate,
            client: auth.client,
            orgId: membership.orgId,
            storeId: membership.storeId,
            permissions: membership.permissions,
            isOwner: membership.roleBuiltIn === 'owner',
            isPlatformAdmin: my.data.isPlatformAdmin,
            staffId: membership.staffId,
            staffName: membership.displayName,
            homeStoreId: store?.id ?? membership.storeId,
            account: baseMembership
              ? {
                  roleBuiltIn: baseMembership.roleBuiltIn,
                  roleName: baseMembership.roleName,
                  permissions: baseMembership.permissions,
                }
              : undefined,
            isModuleOn: store ? (id: ModuleId) => isEnabledForStore(store, id) : undefined,
            profile: store?.profile,
          }
        : null,
    [auth.client, membership, baseMembership, my.data, store],
  );
  const brand = useBrand(auth.client, auth.status === 'signedIn');
  const cardImages = useCardImages(auth.client, auth.status === 'signedIn');
  useStoreTheme(store?.theme);
  const public_ = app === 'guest'; // guest pages need no account
  // Signing in from the login screen always starts on the home page (owner order 3 Dec 2026): the login screen
  // shows on whatever address was open (often /account, where people sign out), and that page used to stay.
  const [fromLogin, setFromLogin] = useState(false);
  if (auth.status === 'signedOut' && !fromLogin) setFromLogin(true);
  const homeDone = useCallback(() => setFromLogin(false), []);

  const gate = useCallback(
    ({ path, navigate }: { path: string; navigate: (p: string) => void }) => {
      if (!env || public_) return null; // preview mode / public app
      if (path.startsWith('/sso/callback')) {
        return (
          <SsoCallbackPage
            search={window.location.search}
            pathname={path}
            onDone={() => navigate('/')}
            onBack={() => navigate('/')}
          />
        );
      }
      if (auth.status === 'loading') return <Loading />;
      if (auth.status === 'signedOut') return <LoginPage env={env} />;
      if (fromLogin) return <GoHome path={path} navigate={navigate} onDone={homeDone} />;
      if (my.status === 'idle' || my.status === 'loading') return <Loading />;
      if (my.status === 'error' || !my.data) return <LoadFailed onRetry={my.reload} />;
      if (my.data.memberships.length === 0 && !my.data.isPlatformAdmin)
        return <OnboardingPage onCreated={my.reload} />;
      if (deviceMode) {
        const ctx = pageContext(path, navigate);
        if (ctx) return deviceMode.gate(ctx, acting);
      }
      return null;
    },
    [
      env,
      public_,
      auth.status,
      fromLogin,
      homeDone,
      my.status,
      my.data,
      my.reload,
      deviceMode,
      pageContext,
      acting,
    ],
  );

  const live = useMemo(() => {
    if (!env || public_ || auth.status !== 'signedIn' || !my.data) return undefined;
    if (!store && !my.data.isPlatformAdmin) return undefined;
    const role = appRoleFor(membership, { app, isPlatformAdmin: my.data.isPlatformAdmin });
    return {
      role,
      roleName: membership?.roleBuiltIn ? null : (membership?.roleName ?? null),
      platformAdmin: my.data.isPlatformAdmin,
      ctx: {
        store: store ?? {
          profile: 'restaurant' as const,
          plan: 'basic' as const,
          moduleOverrides: {},
          legalSignOff: { cryptoTopup: false },
        },
        role: { hiddenModules: membership?.hiddenModules ?? [] },
        // a role the shop made itself: its own rights decide its cards (a stock keeper gets Stock, not the kitchen screen)
        permissions: membership && !membership.roleBuiltIn ? membership.permissions : null,
      },
    };
  }, [env, public_, app, auth.status, my.data, membership, store]);

  return (
    <AppRoot
      app={app}
      brand={brand}
      cardImages={cardImages}
      live={live}
      gate={gate}
      onPathChange={(p) => trackPage(auth.client, p)}
      renderPage={({ path, navigate }) => {
        // the guest role's cards (/g/…) need no shop and no sign-in
        if (path.startsWith('/g/')) return guestPages?.({ path, navigate }) ?? null;
        if (!live || !my.data) return null;
        if (path === '/account') return <AccountPage />;
        if (path === '/notifications') return <NotificationsPage />;
        const ctx = pageContext(path, navigate);
        // a page is mounted afresh for each shop, so it never shows one shop's data under another's name
        return keyedPage(ctx ? pages?.(ctx) : null, store?.id ?? 'none');
      }}
      moreExtra={live ? deviceMode?.moreExtra : undefined}
      // a till starts at the front of house; an owner at a desk starts in the back office
      defaultWorkMode={deviceMode?.boundStoreId ? 'front' : 'back'}
      homeExtra={
        live && homeExtra
          ? (navigate) => {
              const ctx = pageContext('/', navigate);
              return ctx ? <Fragment key={store?.id ?? 'none'}>{homeExtra(ctx)}</Fragment> : null;
            }
          : undefined
      }
      shopRow={
        live && switchable.length > 1 ? (
          <ShopSwitcher
            variant="row"
            stores={switchable}
            currentId={store?.id}
            onPick={chooseShop}
            boundStoreId={deviceMode?.boundStoreId}
          />
        ) : null
      }
      headerExtra={
        live ? (
          <>
            {deviceMode?.headerExtra}
            {switchable.length > 1 ? (
              <ShopSwitcher
                variant="bar"
                stores={switchable}
                currentId={store?.id}
                onPick={chooseShop}
                boundStoreId={deviceMode?.boundStoreId}
              />
            ) : null}
            {membership ? (
              <RoleChip
                membership={membership}
                place={switchable.length > 1 ? '' : (store?.name ?? membership.orgName)}
                platformAdmin={Boolean(my.data?.isPlatformAdmin)}
              />
            ) : null}
            <NotificationBell />
            <AccountLink />
          </>
        ) : null
      }
    />
  );
}

/**
 * pos / admin / guest entry. Configured (Supabase env present) → sign-in → shop onboarding → live role home.
 * Not configured (local dev without keys) → the preview mode of AppRoot, so nothing crashes.
 */
export function AuthApp({
  app,
  rawEnv,
  pages,
  guestPages,
  deviceMode,
  homeExtra,
}: {
  app: AppId;
  rawEnv: Record<string, string | boolean | undefined>;
  pages?: (ctx: PageContext) => ReactNode | null;
  guestPages?: GuestPages;
  deviceMode?: DeviceMode;
  /** Owner / manager home: today's figures, things to look at, the first-day checklist. */
  homeExtra?: (ctx: PageContext) => ReactNode;
}) {
  const env = useMemo(() => {
    try {
      return readPublicEnv(rawEnv);
    } catch (e) {
      console.error('[env]', e instanceof Error ? e.message : 'invalid');
      return undefined;
    }
  }, [rawEnv]);
  const client = useMemo(() => (env ? createBrowserClient(env) : null), [env]);
  return (
    <AuthProvider client={client}>
      <Inner
        app={app}
        env={env}
        pages={pages}
        guestPages={guestPages}
        deviceMode={deviceMode}
        homeExtra={homeExtra}
      />
    </AuthProvider>
  );
}
