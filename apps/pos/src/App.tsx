import { useCallback, useMemo, useRef, useState } from 'react';
import { AuthApp, exceedsAccount, useAuth } from '@bestie/auth';
import type { ActingIdentity, DeviceMode, PageContext } from '@bestie/auth';
import { HomeToday } from '@bestie/admin-ui';
import { guestHubPages } from '@bestie/guest-ui';
import { useI18n } from '@bestie/i18n';
import { AsyncButton, Icon } from '@bestie/ui';
import { SyncIndicator, useDeviceBinding, useOutboxSync, usePractice } from '@bestie/offline';
import type { DeviceBinding } from '@bestie/offline';
import { loadActing, saveActing, useIdleLock } from './acting';
import { LockScreen } from './LockScreen';
import { posPages } from './posPages';
import { DeviceChoices } from './PosBits';

/**
 * Phones: the same control at the top of the "More" sheet, where it has room for words. A device that is set up locks at
 * once (the lock screen then asks who is working); one that is not is sent to Shop devices to be set up first.
 */
export function MoreLock({
  tillMode,
  onLock,
  go,
}: {
  tillMode: boolean;
  onLock: () => void;
  go: (path: string) => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="more-lock"
      onClick={() => (tillMode ? onLock() : go('/devices'))}
    >
      <Icon name="lock" size={20} />
      <span>
        {tillMode ? t.lockSwitchPerson : t.lockSetUpFirst}
        <small>{tillMode ? t.lockSwitchPersonHint : t.lockSetUpFirstHint}</small>
      </span>
    </button>
  );
}

/** Sync status + lock button in the top bar (needs the signed-in client, so it lives inside the auth provider). */
function DeviceBar({ tillMode, onLock }: { tillMode: boolean; onLock: () => void }) {
  const { t } = useI18n();
  const { client } = useAuth();
  const sync = useOutboxSync(client);
  const practice = usePractice();
  return (
    <>
      {practice ? (
        <a className="practice-pill" href="/help" title={t.practiceOnHint}>
          {t.practiceOn}
        </a>
      ) : null}
      <SyncIndicator
        state={sync.state}
        pending={sync.pending}
        dead={sync.dead}
        onSyncNow={sync.syncNow}
      />
      {tillMode ? (
        <AsyncButton variant="secondary" className="lock-btn" onClick={onLock}>
          <span className="lock-btn-icon" aria-hidden="true">
            <Icon name="lock" size={20} />
          </span>
          <span className="lock-btn-text">{t.lockButton}</span>
        </AsyncButton>
      ) : null}
    </>
  );
}

/** The rights that decide where a person lands: their own, or the device account's when they hold more than it. */
type Landing = Pick<ActingIdentity, 'roleBuiltIn' | 'permissions'>;

/**
 * Where a till goes after the PIN (owner order 3 Dec 2026): a kitchen screen to its tickets; otherwise by the PERSON
 * who unlocked — a cook to the kitchen display, a waiter to taking orders, a cashier / manager / owner to the floor
 * plan when the shop seats guests, else the sell screen. A custom role is placed by what it may do.
 */
export function tillLanding(
  deviceRole: DeviceBinding['role'],
  person: Landing | null,
  isModuleOn: PageContext['isModuleOn'],
): string {
  if (deviceRole === 'kds') return '/kds';
  const tables = isModuleOn ? isModuleOn('tables.floorplan') : false;
  const role = person?.roleBuiltIn ?? null;
  const perms = person?.permissions ?? [];
  const sells = perms.includes('order.create') || perms.includes('payment.take');
  if (role === 'kitchen' || (!role && person && !sells && perms.includes('kds.use'))) return '/kds';
  if (role === 'waiter' || (!role && !person && deviceRole === 'staff'))
    return tables ? '/take-order' : '/sell';
  if (!role && person && !sells) return '/';
  return tables ? '/tables' : '/sell';
}

/** The rights a person works with on this device: never more than the signed-in account (see withActing). */
export function landingRights(account: PageContext['account'], person: ActingIdentity): Landing {
  return account && exceedsAccount(account, person) ? account : person;
}

/**
 * The extra part of the home page: "which shop device is this?" on a phone / tablet of a till role that is not set up
 * yet (asked once, owner order round 4), then today's figures, things to look at and the first-day checklist.
 */
function PosHome({ ctx }: { ctx: PageContext }) {
  const { t } = useI18n();
  const binding = useDeviceBinding();
  const storeId = ctx.homeStoreId ?? ctx.storeId;
  const tillRole = ctx.account?.roleBuiltIn ?? null;
  const asks =
    !binding &&
    storeId &&
    (tillRole === 'cashier' || tillRole === 'waiter' || tillRole === 'kitchen');
  return (
    <>
      {asks ? (
        <section className="card device-question" aria-labelledby="device-q">
          <h2 id="device-q">{t.planPickTitle}</h2>
          <p className="muted">{t.posNeedsDevice}</p>
          <DeviceChoices ctx={ctx} storeId={storeId} kitchen={tillRole === 'kitchen'} />
        </section>
      ) : null}
      <HomeToday ctx={ctx} />
    </>
  );
}

// Public build-time config only (VITE_ prefix). See docs/ENVIRONMENT.md.
export function App() {
  const binding = useDeviceBinding();
  const [acting, setActing] = useState<ActingIdentity | null>(() => loadActing());
  // "nobody has a PIN yet": the account may work (and go set PINs) until someone does
  const [setupMode, setSetupMode] = useState(false);
  // who unlocked last: a different person is taken to their own first page, the same person stays where they were
  const lastStaff = useRef<string | null>(acting?.staffId ?? null);

  const lock = useCallback(() => {
    saveActing(null);
    setActing(null);
    setSetupMode(false);
  }, []);
  useIdleLock(binding !== null && acting !== null, lock);

  const deviceMode = useMemo<DeviceMode>(
    () => ({
      acting,
      headerExtra: <DeviceBar tillMode={binding !== null} onLock={lock} />,
      boundStoreId: binding?.storeId ?? null,
      moreExtra: (go) => <MoreLock tillMode={binding !== null} onLock={lock} go={go} />,
      gate: (ctx, effective) => {
        if (!binding) return null; // not a till (an owner at a desk): normal back-office behaviour
        if (effective || setupMode) return null;
        // /account and the back-office pages stay behind the PIN too: whoever holds the till must identify themselves
        return (
          <LockScreen
            ctx={ctx}
            binding={binding}
            onUnlock={(a) => {
              if (a === 'open') return setSetupMode(true);
              const changed = lastStaff.current !== a.staffId;
              lastStaff.current = a.staffId;
              saveActing(a);
              setActing(a);
              // a till opens straight on the person's own work (owner order 3 Dec 2026); the same person unlocking
              // again (idle lock) stays on the page they were on
              if (ctx.path === '/' || changed)
                ctx.navigate(
                  tillLanding(binding.role, landingRights(ctx.account, a), ctx.isModuleOn),
                );
            }}
          />
        );
      },
    }),
    [acting, binding, lock, setupMode],
  );

  return (
    <AuthApp
      app="pos"
      rawEnv={import.meta.env}
      pages={posPages}
      guestPages={guestHubPages}
      deviceMode={deviceMode}
      homeExtra={(ctx) => <PosHome ctx={ctx} />}
    />
  );
}
