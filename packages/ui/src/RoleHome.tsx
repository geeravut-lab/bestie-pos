import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { fmt, useI18n } from '@bestie/i18n';
import { Illustration } from './Illustration';
import { CARD_PHOTOS } from './cardPhotos';
import { Icon } from './Icons';
import {
  NAV_BY_ID,
  wideCards,
  disabledNavIds,
  groupNavIds,
  idsForMode,
  layoutFor,
  mainFirst,
  PROFILE_MAIN,
  navGroupLabelKey,
  roleLabelKey,
  ungatePlatform,
} from './nav';
import type { AppRole, ArtId, NavContext, WorkMode } from './nav';
import { Spinner } from './Spinner';
import { WorkModeSwitch } from './WorkModeSwitch';

export type RoleHomeProps = {
  role: AppRole;
  ctx: NavContext;
  onNavigate: (path: string) => void;
  pendingPath?: string | null;
  /** Admin-uploaded replacements per card (docs/UX-DESIGN.md §7). Missing = built-in illustration. */
  imageUrls?: Partial<Record<ArtId, string>>;
  /** The name of a role the shop made itself; built-in roles use the translated label of `role`. */
  roleName?: string | null;
  /** A platform administrator also gets the platform cards. */
  platformAdmin?: boolean;
  /** Under the greeting (the shop switcher of a member of several shops, shown on phones). */
  top?: ReactNode;
  /** Front of house / back office for an owner or manager: the page shows that half as grouped tiles. */
  workMode?: WorkMode | null;
  onWorkMode?: (m: WorkMode) => void;
  /** Above the tiles: today's figures, things to look at, the first-day checklist (owner, manager). */
  extra?: ReactNode;
};

/**
 * The landing screen of every role: a greeting band and illustrated cards built from the same nav list as the
 * menus. Cards of switched-off modules are left out; the owner gets one line saying how many and a link to switch them on.
 */
export function RoleHome({
  role,
  ctx,
  onNavigate,
  pendingPath = null,
  imageUrls = {},
  roleName = null,
  platformAdmin = false,
  top,
  workMode = null,
  onWorkMode,
  extra,
}: RoleHomeProps) {
  const { t } = useI18n();
  const layout = layoutFor(role, platformAdmin, ctx.permissions ?? null);
  const disabled = ungatePlatform(disabledNavIds(ctx), platformAdmin);
  // only what this shop uses (owner order 3 Dec 2026, round 1); the owner is told how many are hidden and where to switch them on
  const main = PROFILE_MAIN[ctx.store.profile] ?? null;
  const shown = mainFirst(
    idsForMode(layout.cards, workMode).filter((id) => !disabled.has(id)),
    main,
  );
  // which cards take a whole row on a phone, so the 2-column grid has no holes
  const wide = wideCards(shown);
  const hidden = layout.cards.filter((id) => disabled.has(id)).length;
  const modulesPath = NAV_BY_ID.modules.path;
  const open = (path: string) => (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (pendingPath !== path) onNavigate(path);
  };

  return (
    <div className="home">
      <section className="home-hero">
        <p className="badge">{roleName ?? t[roleLabelKey(role)]}</p>
        <h1>{t.homeGreeting}</h1>
      </section>
      {top ? <div className="home-top">{top}</div> : null}
      {workMode && onWorkMode ? (
        <WorkModeSwitch mode={workMode} onChange={onWorkMode} className="work-switch-home" />
      ) : null}
      {extra}

      {workMode ? (
        // owner / manager: the pages of this half as small tiles in their groups (Wongnai / GPOS "menu by topic")
        groupNavIds(shown, main).map((g) => (
          <section key={g.group} className="home-group" aria-labelledby={`home-group-${g.group}`}>
            <h2 id={`home-group-${g.group}`} className="home-group-title">
              {t[navGroupLabelKey(g.group)]}
            </h2>
            <ul className="tile-grid">
              {g.ids.map((id) => {
                const n = NAV_BY_ID[id];
                const pending = pendingPath === n.path;
                return (
                  <li key={id}>
                    <a
                      className="tile nav-card"
                      href={n.path}
                      aria-busy={pending || undefined}
                      onClick={open(n.path)}
                    >
                      <span className="tile-icon" aria-hidden="true">
                        <Icon name={id} />
                      </span>
                      <span className="tile-text">
                        <span className="tile-title">
                          {t[n.label]}
                          {pending ? <Spinner /> : null}
                        </span>
                        {n.hint ? <span className="tile-hint">{t[n.hint]}</span> : null}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      ) : (
        <ul className="card-grid">
          {shown.map((id) => {
            const n = NAV_BY_ID[id];
            const off = disabled.has(id);
            const pending = pendingPath === n.path;
            const title = t[n.label];
            const body = (
              <>
                <span className="card-art">
                  {(imageUrls[id] ?? CARD_PHOTOS[id]) ? (
                    <img
                      src={imageUrls[id] ?? CARD_PHOTOS[id]}
                      alt={fmt(t.cardImageAlt, { name: title })}
                      loading="lazy"
                    />
                  ) : (
                    <Illustration art={id} />
                  )}
                  {off ? <span className="card-off">{t.navDisabled}</span> : null}
                </span>
                <span className="card-text">
                  <span className="card-title">
                    {title}
                    {pending ? <Spinner /> : null}
                  </span>
                  {n.hint ? <span className="card-hint">{t[n.hint]}</span> : null}
                </span>
              </>
            );
            return (
              <li key={id} className={`card-cell${wide.has(id) ? ' is-wide' : ''}`}>
                {off ? (
                  <span className="card nav-card is-disabled" role="link" aria-disabled="true">
                    {body}
                  </span>
                ) : (
                  <a
                    className="card nav-card"
                    href={n.path}
                    aria-busy={pending || undefined}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                      e.preventDefault();
                      if (!pending) onNavigate(n.path);
                    }}
                  >
                    {body}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {role === 'owner' && hidden > 0 ? (
        <p className="home-hidden">
          <span>{fmt(t.homeHiddenOff, { n: hidden })}</span>
          <a
            className="btn btn-secondary"
            href={modulesPath}
            aria-busy={pendingPath === modulesPath || undefined}
            onClick={open(modulesPath)}
          >
            {t.homeTurnOnMore}
            {pendingPath === modulesPath ? <Spinner /> : null}
          </a>
        </p>
      ) : null}
      {role !== 'guest' ? (
        <p className="home-help">
          <a href="/help" aria-busy={pendingPath === '/help' || undefined} onClick={open('/help')}>
            {t.helpOpen}
          </a>
        </p>
      ) : null}
      <ScrollHint />
    </div>
  );
}

/**
 * Floating "scroll down" for people who do not realise there are more cards below (RESPONSIVE knowledge §3.4), and — once the page has
 * been scrolled — a matching "scroll up" so the top of the home page is one tap away.
 */
function ScrollHint() {
  const { t } = useI18n();
  const sentinel = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([entry]) => setAtEnd(Boolean(entry?.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 240);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <>
      <div ref={sentinel} className="scroll-sentinel" />
      {!atEnd || scrolled ? (
        <div className="scroll-hints">
          {scrolled ? (
            <button
              type="button"
              className="scroll-hint"
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            >
              {t.scrollUp} <span aria-hidden="true">↑</span>
            </button>
          ) : null}
          {!atEnd ? (
            <button
              type="button"
              className="scroll-hint"
              onClick={() => window.scrollBy({ top: window.innerHeight * 0.7, behavior: 'smooth' })}
            >
              {t.scrollDown} <span aria-hidden="true">↓</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
