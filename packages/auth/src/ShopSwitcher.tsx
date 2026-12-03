import { useEffect, useId, useRef, useState } from 'react';
import type { BusinessProfile } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import { Icon } from '@bestie/ui';
import type { StoreInfo } from './myContext';

const PROFILE_LABEL: Record<BusinessProfile, keyof Dict> = {
  restaurant: 'profileRestaurant',
  cafe: 'profileCafe',
  salon: 'profileSalon',
  spa: 'profileSpa',
  resort: 'profileResort',
  retail: 'profileRetail',
  tours: 'profileTours',
  karaoke: 'profileKaraoke',
};

export type ShopSwitcherProps = {
  stores: StoreInfo[];
  currentId: string | undefined;
  onPick: (storeId: string) => void;
  /**
   * `bar`: a chip in the top bar with a drop-down list (computers and tablets).
   * `row`: a full-width row that opens the list under itself (phones: home page and the "More" sheet).
   */
  variant: 'bar' | 'row';
  /** The shop this device is set up as (a till). Its sales screens stay with that shop whatever is chosen here. */
  boundStoreId?: string | null;
};

/** Lets a member of every shop of a business choose which shop the app shows. Nothing is written to the shop. */
export function ShopSwitcher({
  stores,
  currentId,
  onPick,
  variant,
  boundStoreId,
}: ShopSwitcherProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const current = stores.find((s) => s.id === currentId) ?? stores[0];

  useEffect(() => {
    if (!open || variant !== 'bar') return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, variant]);

  if (!current || stores.length < 2) return null;

  const pick = (id: string) => {
    setOpen(false);
    if (id !== current.id) onPick(id);
    if (variant === 'bar') button.current?.focus();
  };
  const bound = boundStoreId ? stores.find((s) => s.id === boundStoreId) : undefined;

  const list = (
    <div id={listId} className="shop-list" role="group" aria-label={t.shopSwitchListLabel}>
      {stores.map((s) => {
        const on = s.id === current.id;
        return (
          <button
            key={s.id}
            type="button"
            className={`shop-opt${on ? ' is-current' : ''}`}
            aria-pressed={on}
            onClick={() => pick(s.id)}
          >
            <span className="shop-opt-text">
              <span className="shop-opt-name">{s.name}</span>
              <span className="shop-opt-kind">{t[PROFILE_LABEL[s.profile]]}</span>
            </span>
            {on ? (
              <span className="shop-opt-check" aria-hidden="true">
                <Icon name="check" size={18} />
              </span>
            ) : null}
          </button>
        );
      })}
      {bound && bound.id !== current.id ? (
        <p className="shop-note">{fmt(t.shopSwitchDeviceNote, { name: bound.name })}</p>
      ) : (
        <p className="shop-note">{t.shopSwitchHint}</p>
      )}
    </div>
  );

  if (variant === 'row') {
    return (
      <div className="shop-row-wrap" ref={wrap}>
        <button
          type="button"
          className="shop-row"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="shop-row-icon" aria-hidden="true">
            <Icon name="shop" size={20} />
          </span>
          <span className="shop-row-text">
            <span className="shop-row-label">{t.shopSwitchLabel}</span>
            <span className="shop-row-name">{current.name}</span>
          </span>
          <span className="shop-row-action">
            {t.shopSwitchChange}
            <span className="shop-chevron" aria-hidden="true">
              <Icon name="chevron" size={16} />
            </span>
          </span>
        </button>
        {open ? list : null}
      </div>
    );
  }

  return (
    <div className="shop-switch" ref={wrap}>
      <button
        ref={button}
        type="button"
        className="shop-switch-btn"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`${t.shopSwitchLabel}: ${current.name} — ${t.shopSwitchChange}`}
        title={current.name}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="shop" size={18} />
        <span className="shop-switch-name">{current.name}</span>
        <span className="shop-chevron" aria-hidden="true">
          <Icon name="chevron" size={16} />
        </span>
      </button>
      {open ? (
        <div className="shop-switch-pop">
          <p className="shop-pop-title">{t.shopSwitchListLabel}</p>
          {list}
        </div>
      ) : null}
    </div>
  );
}
