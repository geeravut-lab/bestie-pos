import { InstallAppButton } from './InstallApp';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useI18n } from '@bestie/i18n';
import { Icon } from './Icons';
import { Brand } from './Logo';
import {
  NAV_BY_ID,
  activeNavId,
  disabledNavIds,
  isFocusPath,
  idsForMode,
  layoutFor,
  menuExtraIds,
  moreItems,
  ungatePlatform,
  groupNavIds,
  PROFILE_MAIN,
  tabsForProfile,
  navGroupLabelKey,
  navMatches,
} from './nav';
import type { AppRole, ArtId, NavContext, NavGroup, NavItem, WorkMode } from './nav';
import { WorkModeSwitch } from './WorkModeSwitch';
import { Spinner } from './Spinner';
import { useBackClosableSheet } from './useBackClosableSheet';

export type ShellProps = {
  role: AppRole;
  /** A platform administrator also reaches the platform pages (AI provider, branding, flags …) from any app. */
  platformAdmin?: boolean;
  ctx: NavContext;
  path: string;
  /** Called when an item is tapped. May return a promise / start a transition; use `pendingPath` to show progress. */
  /** `replace`: a page opened from the "More" sheet takes the place of the history entry the sheet reserved. */
  onNavigate: (path: string, replace?: boolean) => void;
  /** Path being loaded right now → spinner on that item + progress bar (spinner rule). */
  pendingPath?: string | null;
  /** Shown at the top of the phone "More" sheet (the shop switcher of a member of several shops). */
  moreTop?: ReactNode;
  /** More rows for the top of the "More" sheet that navigate: `go` closes the sheet and opens the path. */
  moreExtra?: (go: (path: string) => void) => ReactNode;
  /** Right side of the top bar (language switch, bell, …). */
  headerRight?: ReactNode;
  /** Front of house / back office (owner, manager): the sidebar and "More" show that half; absent = everything. */
  workMode?: WorkMode | null;
  onWorkMode?: (m: WorkMode) => void;
  children: ReactNode;
};

/** Every id the role can reach, in a stable order: home first, then bar items, then the rest. */
export function roleNavIds(
  role: AppRole,
  platformAdmin = false,
  permissions: readonly string[] | null = null,
): ArtId[] {
  const l = layoutFor(role, platformAdmin, permissions);
  return [
    ...new Set<ArtId>([
      'home',
      ...l.tabs,
      ...(l.center ? [l.center] : []),
      ...l.cards,
      ...menuExtraIds(role),
    ]),
  ];
}

function NavLink({
  navItem,
  active,
  disabled,
  pending,
  onNavigate,
  className,
  children,
}: {
  navItem: NavItem;
  active: boolean;
  disabled: boolean;
  pending: boolean;
  onNavigate: (p: string) => void;
  className: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const label = t[navItem.label];
  if (disabled) {
    return (
      <span
        className={`${className} is-disabled`}
        role="link"
        aria-disabled="true"
        title={t.navDisabled}
        aria-label={`${label} — ${t.navDisabled}`}
      >
        {children}
      </span>
    );
  }
  return (
    <a
      className={`${className}${active ? ' is-active' : ''}`}
      href={navItem.path}
      aria-current={active ? 'page' : undefined}
      aria-busy={pending || undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // let "open in new tab" work
        e.preventDefault();
        if (!pending && !active) onNavigate(navItem.path);
      }}
    >
      {children}
      {pending ? <Spinner className="nav-spinner" /> : null}
    </a>
  );
}

/**
 * One shell, three layouts (single breakpoint 768 px, tablet rail is CSS only):
 * phone = top bar + bottom bar (4 tabs + raised centre action + More sheet); tablet = icon rail; desktop = sidebar.
 */
export function AppShell({
  role,
  platformAdmin = false,
  ctx,
  path,
  onNavigate,
  pendingPath = null,
  headerRight,
  moreTop,
  moreExtra,
  workMode = null,
  onWorkMode,
  children,
}: ShellProps) {
  const { t } = useI18n();
  const [moreOpen, setMoreOpen] = useState(false);
  const sheet = useBackClosableSheet(moreOpen, () => setMoreOpen(false));

  const layout = layoutFor(role, platformAdmin, ctx.permissions ?? null);
  const disabled = ungatePlatform(disabledNavIds(ctx), platformAdmin);
  const active = activeNavId(path);
  const pendingId = pendingPath ? activeNavId(pendingPath) : undefined;
  // switched-off modules are left out of the lists (the bottom-bar tabs keep their place and turn grey)
  const more = idsForMode(moreItems(role, platformAdmin, ctx.permissions ?? null), workMode).filter(
    (id) => !disabled.has(id),
  );
  const moreActive = active !== undefined && more.includes(active);
  const [query, setQuery] = useState('');
  const found = more.filter((id) => {
    const n = NAV_BY_ID[id];
    return navMatches(t[n.label], n.hint ? t[n.hint] : undefined, query);
  });

  const link = (id: ArtId, className: string, content: (n: NavItem) => ReactNode) => {
    const n = NAV_BY_ID[id];
    return (
      <NavLink
        key={id}
        navItem={n}
        active={active === id}
        disabled={disabled.has(id)}
        pending={pendingId === id}
        onNavigate={(p) => {
          if (moreOpen) {
            sheet.keepEntry();
            setMoreOpen(false);
            onNavigate(p, true);
          } else onNavigate(p);
        }}
        className={className}
      >
        {content(n)}
      </NavLink>
    );
  };

  // sidebar: home first, then the role's pages in their groups (switched-off modules left out)
  const sideIds = idsForMode(
    roleNavIds(role, platformAdmin, ctx.permissions ?? null),
    workMode,
  ).filter((id) => !disabled.has(id));
  const sideGroups: { group: NavGroup | null; ids: ArtId[] }[] = [
    { group: null, ids: sideIds.filter((id) => id === 'home') },
    ...groupNavIds(
      sideIds.filter((id) => id !== 'home'),
      PROFILE_MAIN[ctx.store.profile],
    ),
  ];

  // a resort / spa / karaoke works from its own main page: it takes the floor plan's tab
  const tabs = tabsForProfile(
    layout.tabs,
    PROFILE_MAIN[ctx.store.profile],
    disabled,
    layout.center,
  );
  const barItem = (id: ArtId) =>
    link(id, 'bar-item', (n) => (
      <>
        <Icon name={id} />
        <span className="bar-label">{t[n.label]}</span>
      </>
    ));

  return (
    <div className={`shell${isFocusPath(path) ? ' is-focus' : ''}`}>
      <a className="skip-link" href="#main">
        {t.skipToContent}
      </a>
      {pendingPath ? (
        <div className="nav-progress" role="progressbar" aria-label={t.navOpening} />
      ) : null}

      <aside className="sidebar" aria-label={t.navMain}>
        <div className="sidebar-brand">
          <Brand />
        </div>
        <nav className="sidebar-nav">
          {sideGroups.map((g, i) => (
            <Fragment key={g.group ?? i}>
              {g.group ? (
                <p className="side-group" aria-hidden="true">
                  {t[navGroupLabelKey(g.group)]}
                </p>
              ) : null}
              {g.ids.map((id) =>
                link(id, 'side-item', (n) => (
                  <>
                    <Icon name={id} />
                    <span className="side-label">{t[n.label]}</span>
                  </>
                )),
              )}
            </Fragment>
          ))}
        </nav>
      </aside>

      <div className="shell-body">
        <header className="topbar">
          <span className="topbar-brand">
            <Brand />
          </span>
          <div className="topbar-right">
            {workMode && onWorkMode ? (
              <WorkModeSwitch mode={workMode} onChange={onWorkMode} className="work-switch-bar" />
            ) : null}
            <InstallAppButton onShowSteps={() => onNavigate('/account')} />
            {headerRight}
          </div>
        </header>
        <main id="main" className="shell-main">
          {children}
        </main>
      </div>

      <nav className="bar" aria-label={t.navMain}>
        {barItem(tabs[0])}
        {barItem(tabs[1])}
        {layout.center ? (
          link(layout.center, 'bar-item bar-center', (n) => (
            <>
              <span className="bar-center-disc">
                <Icon name={layout.center!} size={28} />
              </span>
              <span className="bar-label">{t[n.label]}</span>
            </>
          ))
        ) : (
          <span className="bar-spacer" aria-hidden="true" />
        )}
        {barItem(tabs[2])}
        {more.length > 0 ? (
          <button
            type="button"
            className={`bar-item${moreActive ? ' is-active' : ''}`}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            onClick={() => {
              setQuery('');
              setMoreOpen(true);
            }}
          >
            <Icon name="more" />
            <span className="bar-label">{t.navMore}</span>
          </button>
        ) : (
          <span className="bar-spacer" aria-hidden="true" />
        )}
      </nav>

      {moreOpen ? (
        <div className="more-root">
          <button
            type="button"
            className="more-backdrop"
            aria-label={t.navMoreClose}
            onClick={() => setMoreOpen(false)}
          />
          <div className="more-sheet" role="dialog" aria-modal="true" aria-label={t.navMore}>
            <div className="sheet-head">
              <h2>{t.navMore}</h2>
              <button
                type="button"
                className="sheet-close"
                aria-label={t.navMoreClose}
                onClick={() => setMoreOpen(false)}
              >
                <Icon name="close" />
              </button>
            </div>
            {moreTop || moreExtra || (workMode && onWorkMode) ? (
              <div className="more-top">
                {workMode && onWorkMode ? (
                  <WorkModeSwitch
                    mode={workMode}
                    onChange={onWorkMode}
                    className="work-switch-wide"
                  />
                ) : null}
                {moreTop}
                {moreExtra?.((p) => {
                  sheet.keepEntry();
                  setMoreOpen(false);
                  onNavigate(p, true);
                })}
              </div>
            ) : null}
            {more.length > 6 ? (
              <div className="more-search">
                <label className="visually-hidden" htmlFor="more-search">
                  {t.navSearch}
                </label>
                <input
                  id="more-search"
                  className="field"
                  type="search"
                  autoComplete="off"
                  enterKeyHint="search"
                  placeholder={t.navSearch}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
            ) : null}
            <MoreList key={query === '' ? 'all' : 'found'}>
              {found.length === 0 ? <p className="sheet-empty">{t.navSearchNone}</p> : null}
              {groupNavIds(found).map((g) => (
                <section
                  key={g.group}
                  className="sheet-group"
                  aria-label={t[navGroupLabelKey(g.group)]}
                >
                  <h3 className="sheet-group-title">{t[navGroupLabelKey(g.group)]}</h3>
                  {g.ids.map((id) =>
                    link(id, 'sheet-item', (n) => (
                      <>
                        <Icon name={id} />
                        <span className="sheet-text">
                          <span className="sheet-title">{t[n.label]}</span>
                          {n.hint ? <span className="sheet-hint">{t[n.hint]}</span> : null}
                        </span>
                      </>
                    )),
                  )}
                </section>
              ))}
            </MoreList>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The scrolling list of the "More" sheet. When it opens it scrolls the page the person is on into view, and while items are hidden
 * above or below it shows a tappable ↑ / ↓ hint at that edge, so nobody thinks the list ends where the screen does.
 */
function MoreList({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ up: false, down: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const up = el.scrollTop > 4;
    const down = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setEdges((e) => (e.up === up && e.down === down ? e : { up, down }));
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    const current = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (el && current) {
      // centre the current page in the list (no smooth scroll: the sheet should open already showing it)
      const top = current.offsetTop - el.offsetTop - (el.clientHeight - current.offsetHeight) / 2;
      el.scrollTop = Math.max(0, top);
    }
    measure();
  }, [measure]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [measure]);

  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    const by = dir * el.clientHeight * 0.7;
    if (typeof el.scrollBy === 'function') el.scrollBy({ top: by, behavior: 'smooth' });
    else el.scrollTop += by;
  };

  return (
    <div
      className="sheet-scroll"
      data-up={edges.up || undefined}
      data-down={edges.down || undefined}
    >
      <div ref={ref} className="sheet-list">
        {children}
      </div>
      {edges.up ? (
        <button type="button" className="sheet-more-hint is-up" onClick={() => page(-1)}>
          <span aria-hidden="true">↑</span> {t.navMoreAbove}
        </button>
      ) : null}
      {edges.down ? (
        <button type="button" className="sheet-more-hint is-down" onClick={() => page(1)}>
          <span aria-hidden="true">↓</span> {t.navMoreBelow}
        </button>
      ) : null}
    </div>
  );
}
