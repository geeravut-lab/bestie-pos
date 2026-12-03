import { useCallback, useMemo, useState } from 'react';
import { AuthApp, useAuth } from '@bestie/auth';
import type { ActingIdentity, DeviceMode } from '@bestie/auth';
import { guestHubPages } from '@bestie/guest-ui';
import { useI18n } from '@bestie/i18n';
import { AsyncButton, Icon } from '@bestie/ui';
import { SyncIndicator, useDeviceBinding, useOutboxSync } from '@bestie/offline';
import { loadActing, saveActing, useIdleLock } from './acting';
import { LockScreen } from './LockScreen';
import { posPages } from './posPages';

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
  return (
    <>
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

// Public build-time config only (VITE_ prefix). See docs/ENVIRONMENT.md.
export function App() {
  const binding = useDeviceBinding();
  const [acting, setActing] = useState<ActingIdentity | null>(() => loadActing());
  // "nobody has a PIN yet": the account may work (and go set PINs) until someone does
  const [setupMode, setSetupMode] = useState(false);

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
              saveActing(a);
              setActing(a);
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
    />
  );
}
