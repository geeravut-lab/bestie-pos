import { useEffect, useState, useTransition } from 'react';
import type { ReactNode } from 'react';
import { BrowserRouter, useLocation, useNavigate } from 'react-router';
import { ScrollToTop } from './ScrollToTop';
import { brandImageUrl } from '@bestie/core';
import type { Brand } from '@bestie/core';
import { I18nProvider, useI18n } from '@bestie/i18n';
import type { StoreModuleConfig } from '@bestie/core';
import { AppShell } from './AppShell';
import { LangSwitch } from './LangSwitch';
import { BrandProvider } from './Logo';
import { NAV_ITEMS, roleHasModes, roleLabelKey } from './nav';
import type { AppRole, NavContext, WorkMode } from './nav';
import { useWorkMode } from './workMode';
import { PageSoon } from './PageSoon';
import { RoleHome } from './RoleHome';

export type AppId = 'pos' | 'admin' | 'guest';

/** Real session data: replaces the preview chips (role + store come from the database, not from a picker). */
export type LiveSession = {
  role: AppRole;
  ctx: NavContext;
  /** The name of a role the shop made itself (null for the built-in roles). */
  roleName?: string | null;
  /** The signed-in person is a platform administrator (shown the platform pages in any app). */
  platformAdmin?: boolean;
};

export type AppRootProps = {
  app: AppId;
  /** Present = signed-in mode. Absent = preview mode (no backend configured). */
  live?: LiveSession;
  /** Takes over the whole screen before the shell (login, SSO callback, onboarding). Return null to continue. */
  gate?: (p: { path: string; navigate: (path: string) => void }) => ReactNode | null;
  /** Real pages; return null to fall back to the "being built" placeholder. */
  renderPage?: (p: { path: string; navigate: (path: string) => void }) => ReactNode | null;
  /** Extra controls on the right of the top bar (account link). */
  headerExtra?: ReactNode;
  /** Phones: under the home greeting and at the top of the "More" sheet (the shop switcher). */
  shopRow?: ReactNode;
  /** Phones: more rows for the top of the "More" sheet (lock / switch person). `go` closes the sheet and opens a path. */
  moreExtra?: (go: (path: string) => void) => ReactNode;
  /** Admin-chosen product name / logo / tab icon (BRANDING-KNOWLEDGE). Absent = Bestie defaults. */
  brand?: Brand;
  /** Admin-uploaded home-card pictures by card id (docs/UX-DESIGN.md §7). Missing = built-in illustration. */
  cardImages?: Record<string, string>;
  /** Called whenever the screen changes (usage analytics). */
  onPathChange?: (path: string) => void;
  /** Owner / manager home: today's figures, things to look at, the first-day checklist (above the tiles). */
  homeExtra?: (navigate: (path: string) => void) => ReactNode;
  /** Front of house or back office until the person picks one (a till starts at the front). */
  defaultWorkMode?: WorkMode;
};

/** Roles each app can preview until sign-in + roles arrive (Phase 1 §12). First = default. */
const APP_ROLES_PREVIEW: Record<AppId, readonly AppRole[]> = {
  pos: ['cashier', 'waiter', 'kitchen', 'manager'],
  admin: ['owner', 'manager', 'platformAdmin'],
  guest: ['guest'],
};

const PREVIEW_PROFILES = ['restaurant', 'cafe'] as const;
type PreviewProfile = (typeof PREVIEW_PROFILES)[number];

const ROLE_KEY = 'bestie-preview-role';
const PROFILE_KEY = 'bestie-preview-profile';

function stored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = globalThis.localStorage?.getItem(key);
    return (allowed as readonly string[]).includes(v ?? '') ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}
function remember(key: string, value: string) {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    /* best effort */
  }
}

const demoStore = (profile: PreviewProfile): StoreModuleConfig => ({
  profile,
  plan: 'pro',
  moduleOverrides: {},
  legalSignOff: { cryptoTopup: false },
});

function Frame({
  app,
  live,
  gate,
  renderPage,
  headerExtra,
  shopRow,
  moreExtra,
  cardImages,
  onPathChange,
  homeExtra,
  defaultWorkMode = 'back',
}: AppRootProps) {
  const { t } = useI18n();
  const location = useLocation();
  const liveNow = Boolean(live);
  useEffect(() => {
    if (liveNow) onPathChange?.(location.pathname);
    // the callback is created once per sign-in; re-running on the path (and on sign-in) is the contract
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, liveNow]);
  const navigate = useNavigate();
  const [pending, startTransition] = useTransition();
  const [target, setTarget] = useState<string | null>(null);
  const roles = APP_ROLES_PREVIEW[app];
  const [role, setRole] = useState<AppRole>(() => stored(ROLE_KEY + app, roles, roles[0]!));
  const [profile, setProfile] = useState<PreviewProfile>(() =>
    stored(PROFILE_KEY, PREVIEW_PROFILES, 'restaurant'),
  );

  const previewCtx: NavContext = { store: demoStore(profile) };
  const ctx = live?.ctx ?? previewCtx;
  const activeRole = live?.role ?? role;
  const [workModeChoice, setWorkMode] = useWorkMode(defaultWorkMode);
  // only a role with pages on both sides (owner, manager, platform administrator) has the switch
  const workMode = roleHasModes(activeRole, live?.platformAdmin ?? false) ? workModeChoice : null;
  // Spinner + progress bar from the moment an item is tapped until the next screen is ready.
  const go = (path: string, replace = false) => {
    setTarget(path);
    startTransition(() => navigate(path, replace ? { replace: true } : undefined));
  };
  const pendingPath = pending ? target : null;

  const profileLabel = { restaurant: t.profileRestaurant, cafe: t.profileCafe };
  const current = NAV_ITEMS.find((n) => n.path === location.pathname);

  const gated = gate?.({ path: location.pathname, navigate });
  if (gated) return <>{gated}</>;
  const page = renderPage?.({ path: location.pathname, navigate: go });

  return (
    <AppShell
      role={activeRole}
      platformAdmin={live?.platformAdmin ?? false}
      ctx={ctx}
      path={location.pathname}
      onNavigate={go}
      pendingPath={pendingPath}
      moreTop={shopRow}
      moreExtra={moreExtra}
      workMode={workMode}
      onWorkMode={setWorkMode}
      headerRight={
        <>
          {headerExtra}
          <LangSwitch />
        </>
      }
    >
      {live ? null : (
        <div className="preview-strip" role="group" aria-label={t.homePreviewNote}>
          <p className="muted preview-note">{t.homePreviewNote}</p>
          <div className="preview-picks">
            <div className="form-row">
              <label className="label" htmlFor="preview-role">
                {t.homePreviewLabel}
              </label>
              <select
                id="preview-role"
                className="field"
                value={role}
                onChange={(e) => {
                  const r = e.target.value as typeof role;
                  setRole(r);
                  remember(ROLE_KEY + app, r);
                }}
              >
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {t[roleLabelKey(r)]}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-row">
              <label className="label" htmlFor="preview-profile">
                {t.profileLabel}
              </label>
              <select
                id="preview-profile"
                className="field"
                value={profile}
                onChange={(e) => {
                  const p = e.target.value as typeof profile;
                  setProfile(p);
                  remember(PROFILE_KEY, p);
                }}
              >
                {PREVIEW_PROFILES.map((p) => (
                  <option key={p} value={p}>
                    {profileLabel[p]}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}
      {page ? (
        page
      ) : location.pathname === '/' ? (
        <RoleHome
          role={activeRole}
          ctx={ctx}
          onNavigate={go}
          pendingPath={pendingPath}
          imageUrls={cardImages}
          roleName={live?.roleName ?? null}
          platformAdmin={live?.platformAdmin ?? false}
          top={shopRow}
          workMode={workMode}
          onWorkMode={setWorkMode}
          extra={homeExtra?.(go)}
        />
      ) : (
        <PageSoon art={current?.id ?? 'home'} onNavigate={go} />
      )}
    </AppShell>
  );
}

/** Whole app frame shared by pos / admin / guest: i18n + router + shell + role home. */
export function AppRoot(props: AppRootProps) {
  return (
    <I18nProvider brand={props.brand}>
      <BrandProvider logoSrc={brandImageUrl('logo', props.brand?.logo)}>
        <DocumentBrand brand={props.brand} />
        <BrowserRouter>
          <ScrollToTop />
          <Frame {...props} />
        </BrowserRouter>
      </BrandProvider>
    </I18nProvider>
  );
}

/** Tab title and tab icon follow the admin's brand (the static index.html carries the defaults). */
function DocumentBrand({ brand }: { brand?: Brand }) {
  const { t } = useI18n();
  const favicon = brandImageUrl('favicon', brand?.favicon);
  useEffect(() => {
    document.title = t.appName;
  }, [t.appName]);
  useEffect(() => {
    if (!favicon) return;
    const links = document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]');
    const previous = [...links].map((l) => [l, l.href, l.type] as const);
    links.forEach((l) => {
      l.href = favicon;
      l.type = 'image/png';
    });
    return () =>
      previous.forEach(([l, href, type]) => {
        l.href = href;
        l.type = type;
      });
  }, [favicon]);
  return null;
}
