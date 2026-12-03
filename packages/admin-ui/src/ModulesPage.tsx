import { useState } from 'react';
import {
  SELECTABLE_PROFILES,
  applyQuickSetup,
  cleanModuleOverrides,
  moduleRows,
  normalizeOverrides,
  quickAnswersFor,
  toggleModule,
} from '@bestie/core';
import type {
  ModuleId,
  ModuleRow,
  PlanTier,
  QuickAnswers,
  QuickSetupResult,
  StoreModuleConfig,
} from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { Dict, ErrorKey } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { useRemote } from './useRemote';

type StoreRow = {
  id: string;
  name: string;
  profile: StoreModuleConfig['profile'];
  plan: PlanTier;
  module_overrides: unknown;
};

const tx = (t: Dict, key: string): string => (t as Record<string, string>)[key] ?? key;
const modName = (t: Dict, id: ModuleId): string => tx(t, `mod_${id}`);
const PLAN_NAME = (t: Dict, plan: PlanTier): string =>
  plan === 'basic' ? t.planBasic : plan === 'pro' ? t.planPro : t.planResort;

/** Owner: which modules each shop uses (store level of the toggle matrix), plus adding a shop to the group. */
export function ModulesPage({ ctx }: { ctx: PageContext }) {
  const { t } = useI18n();
  const canEdit = ctx.isOwner || ctx.permissions.includes('settings.manage');
  const { status, data, reload } = useRemote(async () => {
    const [stores, org] = await Promise.all([
      ctx.client
        .from('stores')
        .select('id, name, profile, plan, module_overrides')
        .eq('org_id', ctx.orgId)
        .is('deleted_at', null)
        .order('created_at'),
      ctx.client.from('orgs').select('legal_sign_off').eq('id', ctx.orgId).maybeSingle(),
    ]);
    if (stores.error || org.error) throw new Error('load');
    const sign = ((org.data as { legal_sign_off?: { cryptoTopup?: unknown } } | null)
      ?.legal_sign_off ?? {}) as { cryptoTopup?: unknown };
    return {
      stores: (stores.data ?? []) as StoreRow[],
      legal: { cryptoTopup: sign.cryptoTopup === true }, // only an explicit true opens the gate
    };
  }, ctx.orgId);

  if (status === 'loading')
    return (
      <p className="sso-working" role="status">
        <Spinner /> {t.loading}
      </p>
    );
  if (status === 'error' || !data) {
    return (
      <div className="admin-page">
        <Notice kind="error">{t.err_load_failed}</Notice>
        <AsyncButton variant="secondary" onClick={reload}>
          {t.retry}
        </AsyncButton>
      </div>
    );
  }
  return (
    <div className="admin-page">
      <h1>{t.modulesTitle}</h1>
      <Notice kind="info">{t.modulesIntro}</Notice>
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/settings/tenders')}
        >
          {t.tendersTitle}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/settings/theme')}
        >
          {t.themeTitle}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/ai/usage')}
        >
          {t.aiUsageTitle}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => ctx.navigate('/ask')}>
          {t.askShopTitle}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/settings/info')}
        >
          {t.infoTitle}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/feedback')}
        >
          {t.feedbackTitle}
        </button>
      </div>
      {!canEdit ? <Notice kind="info">{t.modulesReadOnly}</Notice> : null}
      {data.stores.length > 0 ? (
        <ModuleToggles
          ctx={ctx}
          stores={data.stores}
          legal={data.legal}
          canEdit={canEdit}
          onSaved={reload}
        />
      ) : null}
      {canEdit ? <AddShopCard ctx={ctx} onAdded={reload} /> : null}
    </div>
  );
}

function ModuleToggles({
  ctx,
  stores,
  legal,
  canEdit,
  onSaved,
}: {
  ctx: PageContext;
  stores: StoreRow[];
  legal: { cryptoTopup: boolean };
  canEdit: boolean;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [storeId, setStoreId] = useState(
    stores.find((s) => s.id === ctx.homeStoreId)?.id ?? stores[0]!.id,
  );
  const store = stores.find((s) => s.id === storeId) ?? stores[0]!;
  const config: StoreModuleConfig = {
    profile: store.profile,
    plan: store.plan,
    moduleOverrides: cleanModuleOverrides(store.module_overrides),
    legalSignOff: legal,
  };
  const rows = moduleRows(config);
  const [pendingOff, setPendingOff] = useState<ModuleRow | null>(null);
  const [message, setMessage] = useState<{ kind: 'success' | 'info'; text: string } | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);

  const apply = async (id: ModuleId, on: boolean) => {
    setError(null);
    setMessage(null);
    const res = toggleModule(config, id, on);
    if (!res.ok) return setError('err_forbidden');
    const overrides = normalizeOverrides(store.profile, res.overrides);
    const { data: saved, error: err } = await ctx.client
      .from('stores')
      .update({ module_overrides: overrides })
      .eq('id', store.id)
      .select('id');
    if (err || saved?.length !== 1)
      return setError(err?.code === '42501' ? 'err_forbidden' : 'err_save_failed');
    setPendingOff(null);
    setMessage(
      res.autoEnabled.length > 0
        ? {
            kind: 'info',
            text: fmt(t.modulesAutoOn, {
              list: res.autoEnabled.map((m) => modName(t, m)).join(', '),
            }),
          }
        : { kind: 'success', text: t.modulesSaved },
    );
    onSaved();
  };

  /** The three first-day questions answered: one save, then say what else changed and what the plan does not allow. */
  const saveOverrides = async (
    overrides: StoreModuleConfig['moduleOverrides'],
    r: QuickSetupResult,
  ) => {
    setError(null);
    setMessage(null);
    const { data: saved, error: err } = await ctx.client
      .from('stores')
      .update({ module_overrides: overrides })
      .eq('id', store.id)
      .select('id');
    if (err || saved?.length !== 1)
      return setError(err?.code === '42501' ? 'err_forbidden' : 'err_save_failed');
    const parts = [t.modulesSaved];
    if (r.autoEnabled.length > 0)
      parts.push(
        fmt(t.modulesAutoOn, { list: r.autoEnabled.map((m) => modName(t, m)).join(', ') }),
      );
    if (r.refused.length > 0)
      parts.push(fmt(t.quickRefused, { list: r.refused.map((m) => modName(t, m)).join(', ') }));
    setMessage({ kind: r.refused.length > 0 ? 'info' : 'success', text: parts.join(' ') });
    onSaved();
  };

  const onSwitch = (row: ModuleRow, on: boolean) => {
    setMessage(null);
    if (!on && row.dependents.length > 0) return setPendingOff(row); // warn first, then confirm
    void apply(row.id, on);
  };

  return (
    <section className="card admin-card">
      {stores.length > 1 ? (
        <div className="form-row">
          <label className="label" htmlFor="mod-store">
            {t.modulesStore}
          </label>
          <select
            id="mod-store"
            className="field"
            value={storeId}
            onChange={(e) => {
              setStoreId(e.target.value);
              setPendingOff(null);
              setMessage(null);
              setError(null);
            }}
          >
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <h2>{store.name}</h2>
      )}

      {canEdit ? (
        <QuickSetup key={store.id} config={config} onApply={(o, r) => saveOverrides(o, r)} />
      ) : null}

      <ul className="module-list">
        {rows.map((row) => {
          const name = modName(t, row.id);
          const note =
            row.locked === 'plan'
              ? fmt(t.modulesNeedsPlan, { plan: PLAN_NAME(t, row.plan) })
              : row.locked === 'legal'
                ? t.modulesNeedsLegal
                : row.chosen && !row.effective
                  ? t.modulesWaiting
                  : null;
          return (
            <li key={row.id} className="module-row">
              <label className="switch-row">
                <input
                  type="checkbox"
                  role="switch"
                  checked={row.chosen}
                  disabled={!canEdit || (row.locked !== null && !row.chosen)}
                  onChange={(e) => onSwitch(row, e.target.checked)}
                />
                <span className="switch-text">{name}</span>
                <span className="badge">{PLAN_NAME(t, row.plan)}</span>
              </label>
              {note ? <p className="muted module-note">{note}</p> : null}
              {row.dependsOn.length > 0 ? (
                <p className="muted module-note">
                  {fmt(t.modulesDependsOn, {
                    list: row.dependsOn.map((m) => modName(t, m)).join(', '),
                  })}
                </p>
              ) : null}
              {pendingOff?.id === row.id ? (
                <div className="confirm-box" role="alertdialog" aria-label={name}>
                  <p>
                    {fmt(t.modulesConfirmOff, {
                      name,
                      list: row.dependents.map((m) => modName(t, m)).join(', '),
                    })}
                  </p>
                  <div className="actions">
                    <AsyncButton variant="danger" onClick={() => apply(row.id, false)}>
                      {t.modulesConfirmButton}
                    </AsyncButton>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setPendingOff(null)}
                    >
                      {t.modulesCancel}
                    </button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
    </section>
  );
}

function AddShopCard({ ctx, onAdded }: { ctx: PageContext; onAdded: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [profile, setProfile] = useState<string>('restaurant');
  const [error, setError] = useState<ErrorKey | null>(null);
  const [done, setDone] = useState(false);
  const names: Record<string, string> = {
    restaurant: t.profileRestaurant,
    cafe: t.profileCafe,
    salon: t.profileSalon,
    spa: t.profileSpa,
    resort: t.profileResort,
    retail: t.profileRetail,
    tours: t.profileTours,
    karaoke: t.profileKaraoke,
  };

  const add = async () => {
    setError(null);
    setDone(false);
    if (name.trim().length < 1) return setError('err_shop_invalid');
    const { error: err } = await ctx.client.rpc('create_store', {
      p_org: ctx.orgId,
      p_name: name.trim(),
      p_profile: profile,
    });
    if (err) {
      console.error('[shops] create_store failed', err.code ?? 'unknown');
      return setError(err.code === '42501' ? 'err_forbidden' : 'err_save_failed');
    }
    setName('');
    setDone(true);
    onAdded();
  };

  return (
    <section className="card admin-card">
      <h2>{t.shopsTitle}</h2>
      <p className="muted">{t.shopsIntro}</p>
      <form className="auth-form" onSubmit={(e) => e.preventDefault()}>
        <div className="filters">
          <div className="form-row">
            <label className="label" htmlFor="shop-name">
              {t.shopsName}
            </label>
            <input
              id="shop-name"
              className="field"
              value={name}
              maxLength={120}
              onChange={(e) => {
                setName(e.target.value);
                setDone(false);
              }}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="shop-profile">
              {t.shopsProfile}
            </label>
            <select
              id="shop-profile"
              className="field"
              value={profile}
              onChange={(e) => setProfile(e.target.value)}
            >
              {SELECTABLE_PROFILES.map((p) => (
                <option key={p} value={p}>
                  {names[p]}
                </option>
              ))}
            </select>
          </div>
        </div>
        {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
        {done ? <Notice kind="success">{t.shopsAdded}</Notice> : null}
        <AsyncButton type="submit" onClick={add}>
          {t.shopsAdd}
        </AsyncButton>
      </form>
    </section>
  );
}

/** Three yes / no questions instead of forty switches (owner order 3 Dec 2026, round 4). */
function QuickSetup({
  config,
  onApply,
}: {
  config: StoreModuleConfig;
  onApply: (overrides: StoreModuleConfig['moduleOverrides'], r: QuickSetupResult) => Promise<void>;
}) {
  const { t } = useI18n();
  const [a, setA] = useState<QuickAnswers>(() => quickAnswersFor(config));
  const q: { key: keyof QuickAnswers; label: string; hint: string }[] = [
    { key: 'tables', label: t.quickTables, hint: t.quickTablesHint },
    { key: 'kitchen', label: t.quickKitchen, hint: t.quickKitchenHint },
    { key: 'booking', label: t.quickBooking, hint: t.quickBookingHint },
  ];
  return (
    <section className="quick-setup" aria-labelledby="quick-title">
      <h3 id="quick-title">{t.quickTitle}</h3>
      <p className="muted">{t.quickIntro}</p>
      <ol className="quick-list">
        {q.map((x) => (
          <li key={x.key}>
            <span className="quick-text">
              <strong>{x.label}</strong>
              <small>{x.hint}</small>
            </span>
            <span className="chips" role="group" aria-label={x.label}>
              <button
                type="button"
                className="chip"
                aria-pressed={a[x.key]}
                onClick={() => setA({ ...a, [x.key]: true })}
              >
                {t.quickYes}
              </button>
              <button
                type="button"
                className="chip"
                aria-pressed={!a[x.key]}
                onClick={() => setA({ ...a, [x.key]: false })}
              >
                {t.quickNo}
              </button>
            </span>
          </li>
        ))}
      </ol>
      <AsyncButton
        onClick={() => {
          const r = applyQuickSetup(config, a);
          return onApply(r.overrides, r);
        }}
      >
        {t.quickApply}
      </AsyncButton>
    </section>
  );
}
