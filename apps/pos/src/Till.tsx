// Pieces of the full-screen till (owner order 2 Dec 2026, inspired by how fast Wongnai POS is at the counter):
// a dark top bar with the table and icon tools, photo tiles with the Thai name, the English name under it and a big price,
// the "Items N" counter, drawers for the less frequent tools, a full-screen menu search, and a hardware-scanner listener.
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { formatTHB, localizedName, menuImageUrl, searchMenu } from '@bestie/core';
import type { Channel } from '@bestie/core';
import type { Item } from '@bestie/admin-ui';
import { fmt, useI18n } from '@bestie/i18n';
import { useBackLayer } from '@bestie/ui';

export type TillTool = 'search' | 'customer' | 'discount' | 'more' | null;

type IconName = 'back' | 'search' | 'person' | 'tag' | 'print' | 'more' | 'close' | 'plus';
const PATHS: Record<IconName, string> = {
  back: 'M15 5l-7 7 7 7',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  person: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21c1-4 4-6 8-6s7 2 8 6',
  tag: 'M3 12V4h8l10 10-8 8zM7.5 6.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2z',
  print: 'M7 8V3h10v5M7 17H4v-7h16v7h-3M7 14h10v7H7z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  close: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
};

export function TillIcon({ name }: { name: IconName }) {
  return (
    <svg
      className="till-ico"
      viewBox="0 0 24 24"
      width="22"
      height="22"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** One square icon button of the top bar. */
export function BarButton({
  icon,
  label,
  onClick,
  pressed,
  badge,
  disabled,
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
  pressed?: boolean;
  badge?: string | null;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="till-iconbtn"
      aria-label={label}
      title={label}
      aria-pressed={pressed === undefined ? undefined : pressed}
      disabled={disabled}
      onClick={onClick}
    >
      <TillIcon name={icon} />
      {badge ? <span className="till-iconbadge">{badge}</span> : null}
    </button>
  );
}

/** A stable soft tint (one of five theme fills) for a dish or category without a picture, so tiles never look empty. */
export const tileTone = (id: string): number => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 9973;
  return h % 5;
};

/**
 * One dish on the till: picture (or a coloured letter), the Thai name, the English name under it (owner's choice), the price
 * big in the corner, "×2" when it is already on the bill, "Options" when tapping asks for a choice, "Sold out" when off.
 */
export function TillTile({
  item,
  channel,
  inBill,
  hasOptions,
  disabled,
  onAdd,
}: {
  item: Item;
  channel: Channel;
  inBill: number;
  hasOptions: boolean;
  disabled: boolean;
  onAdd: () => void;
}) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const pic = menuImageUrl(item.id, item.image_v);
  const th = item.name.th;
  const en = item.name.en && item.name.en !== th ? item.name.en : null;
  return (
    <button
      type="button"
      className="till-tile"
      data-out={!item.available || undefined}
      disabled={disabled}
      onClick={onAdd}
    >
      <span className="till-tile-pic" data-tone={pic ? undefined : tileTone(item.id)}>
        {pic ? (
          <img src={pic} alt="" loading="lazy" />
        ) : (
          <span className="till-tile-letter" aria-hidden="true">
            {localizedName(item.name, lang).slice(0, 1)}
          </span>
        )}
      </span>
      <span className="till-tile-name">{th}</span>
      {en ? <span className="till-tile-en">{en}</span> : null}
      <span className="till-tile-price tabular">
        {formatTHB(item.prices[channel] ?? item.prices.base, locale)}
      </span>
      {!item.available ? <span className="till-tile-out">{t.orderSoldOutHint}</span> : null}
      {inBill > 0 ? (
        <span className="till-tile-qty" aria-label={fmt(t.tillInBill, { n: inBill })}>
          ×{inBill}
        </span>
      ) : null}
      {hasOptions && item.available ? (
        <span className="till-tile-opt">{t.tillHasOptions}</span>
      ) : null}
    </button>
  );
}

/**
 * A drawer of less frequent tools (customer, discounts, more). It stays MOUNTED while closed (its parts keep their state and
 * their data loads once); CSS hides it until it is opened.
 */
export function TillDrawer({
  open,
  title,
  onClose,
  children,
  wide,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const { t } = useI18n();
  // Back closes the drawer, not the order screen under it
  useBackLayer(open, onClose);
  return (
    <div className={`till-drawer${open ? ' is-open' : ''}${wide ? ' is-wide' : ''}`}>
      <button
        type="button"
        className="till-drawer-backdrop"
        aria-label={t.tillClose}
        tabIndex={open ? 0 : -1}
        onClick={onClose}
      />
      <section className="till-drawer-sheet" aria-label={title}>
        <header className="till-drawer-head">
          <h2>{title}</h2>
          <button
            type="button"
            className="till-iconbtn till-iconbtn-light"
            aria-label={`${t.tillClose} ${title}`}
            tabIndex={open ? 0 : -1}
            onClick={onClose}
          >
            <TillIcon name="close" />
          </button>
        </header>
        <div className="till-drawer-body">{children}</div>
      </section>
    </div>
  );
}

/** The search results as rows: thumbnail, Thai + English name, price and category, a big + to add. */
export function SearchResults({
  items,
  query,
  channel,
  catName,
  canEdit,
  onAdd,
}: {
  items: readonly Item[];
  query: string;
  channel: Channel;
  catName: (id: string) => string;
  canEdit: boolean;
  onAdd: (i: Item) => void;
}) {
  const { t } = useI18n();
  if (query.trim() === '') return <p className="muted">{t.tillSearchHint}</p>;
  const found = searchMenu(items, query);
  if (found.length === 0) return <p className="muted">{t.tillSearchNone}</p>;
  return (
    <ItemRows items={found} channel={channel} catName={catName} canEdit={canEdit} onAdd={onAdd} />
  );
}

/** Dishes / products as rows (the search, and the menu itself for a shop that sells by barcode). */
export function ItemRows({
  items,
  channel,
  catName,
  canEdit,
  onAdd,
  inBill,
}: {
  items: readonly Item[];
  channel: Channel;
  catName: (id: string) => string;
  canEdit: boolean;
  onAdd: (i: Item) => void;
  inBill?: (id: string) => number;
}) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  return (
    <ul className="till-results">
      {items.map((i) => {
        const pic = menuImageUrl(i.id, i.image_v);
        const n = inBill?.(i.id) ?? 0;
        return (
          <li key={i.id} className="till-result" data-out={!i.available || undefined}>
            <span className="till-result-pic" data-tone={pic ? undefined : tileTone(i.id)}>
              {pic ? <img src={pic} alt="" loading="lazy" /> : null}
            </span>
            <span className="till-result-name">
              <strong>{i.name.th}</strong>
              {i.name.en ? <small>{i.name.en}</small> : null}
              {n > 0 ? <small className="till-result-in">{fmt(t.tillInBill, { n })}</small> : null}
            </span>
            <span className="till-result-price tabular">
              {formatTHB(i.prices[channel] ?? i.prices.base, locale)}
              <small className="till-result-cat">{catName(i.category_id)}</small>
            </span>
            <button
              type="button"
              className="till-result-add"
              aria-label={fmt(t.tillAddOne, { name: localizedName(i.name, lang) })}
              disabled={!canEdit || !i.available}
              onClick={() => onAdd(i)}
            >
              <TillIcon name="plus" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A handheld barcode scanner types the code fast and presses Enter. This listens on the whole page while nothing editable
 * has focus (so scanning works without opening the search first) and hands over codes of 4+ characters.
 */
export function useScannerWedge(onCode: (code: string) => void, enabled: boolean) {
  const cb = useRef(onCode);
  useEffect(() => {
    cb.current = onCode;
  }, [onCode]);
  useEffect(() => {
    if (!enabled) return;
    let buf = '';
    let last = 0;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.isContentEditable)
      )
        return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const now = Date.now();
      if (now - last > 80) buf = '';
      last = now;
      if (e.key === 'Enter') {
        if (buf.length >= 4) {
          e.preventDefault();
          cb.current(buf);
        }
        buf = '';
        return;
      }
      if (e.key.length === 1) buf += e.key;
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [enabled]);
}

/** Swipe a not-yet-sent line to the left to remove it (the Remove button does the same for keyboards and screen readers). */
export function useSwipeRemove(onRemove: () => void, enabled: boolean) {
  const [dx, setDx] = useState(0);
  const start = useRef<number | null>(null);
  if (!enabled) return { dx: 0, handlers: {} };
  return {
    dx,
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        if (e.pointerType === 'mouse') return;
        start.current = e.clientX;
      },
      onPointerMove: (e: React.PointerEvent) => {
        if (start.current === null) return;
        setDx(Math.max(-120, Math.min(0, e.clientX - start.current)));
      },
      onPointerUp: () => {
        if (start.current !== null && dx < -80) onRemove();
        start.current = null;
        setDx(0);
      },
      onPointerCancel: () => {
        start.current = null;
        setDx(0);
      },
    },
  };
}
