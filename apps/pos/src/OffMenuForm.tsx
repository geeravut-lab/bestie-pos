import { useState } from 'react';
import { OFF_MENU_NAME_MAX, OFF_MENU_PRICE_MAX, parseBaht } from '@bestie/core';
import { useI18n } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';

/**
 * A dish that is not on the menu (owner request, round 4 item 10): name, price, how many and which station. Only people with
 * `price.override` see it (the database checks again). Until the kitchen reviews it, the dish costs the shop's estimate.
 */
export function OffMenuForm({
  onAdd,
}: {
  onAdd: (p: {
    name: string;
    unitPrice: number;
    quantity: number;
    station: 'kitchen' | 'bar' | null;
    note: string;
  }) => Promise<void>;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('1');
  const [station, setStation] = useState<'kitchen' | 'bar' | ''>('kitchen');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    let unitPrice: number;
    try {
      unitPrice = parseBaht(price);
    } catch {
      return setError(t.offMenuBadPrice);
    }
    const quantity = Number(qty);
    if (!name.trim() || name.trim().length > OFF_MENU_NAME_MAX) return setError(t.offMenuBadName);
    if (unitPrice > OFF_MENU_PRICE_MAX) return setError(t.offMenuBadPrice);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99)
      return setError(t.offMenuBadQty);
    await onAdd({ name, unitPrice, quantity, station: station || null, note });
    setName('');
    setPrice('');
    setQty('1');
    setNote('');
  };

  return (
    <section className="card stack" aria-labelledby="offmenu-title">
      <h3 id="offmenu-title">{t.offMenuTitle}</h3>
      <p className="muted">{t.offMenuHint}</p>
      <div className="form-row">
        <label className="label" htmlFor="offmenu-name">
          {t.offMenuName}
        </label>
        <input
          id="offmenu-name"
          className="field"
          value={name}
          maxLength={OFF_MENU_NAME_MAX}
          placeholder={t.offMenuNamePlaceholder}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="form-grid">
        <div className="form-row">
          <label className="label" htmlFor="offmenu-price">
            {t.offMenuPrice}
          </label>
          <input
            id="offmenu-price"
            className="field tabular"
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="offmenu-qty">
            {t.offMenuQty}
          </label>
          <input
            id="offmenu-qty"
            className="field tabular"
            inputMode="numeric"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor="offmenu-station">
            {t.offMenuStation}
          </label>
          <select
            id="offmenu-station"
            className="field"
            value={station}
            onChange={(e) => setStation(e.target.value as 'kitchen' | 'bar' | '')}
          >
            <option value="kitchen">{t.deviceStation_kitchen}</option>
            <option value="bar">{t.deviceStation_bar}</option>
            <option value="">{t.offMenuNoStation}</option>
          </select>
        </div>
      </div>
      <div className="form-row">
        <label className="label" htmlFor="offmenu-note">
          {t.offMenuNote}
        </label>
        <input
          id="offmenu-note"
          className="field"
          value={note}
          maxLength={200}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      {error ? (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      ) : null}
      <AsyncButton onClick={submit}>{t.offMenuAdd}</AsyncButton>
    </section>
  );
}
