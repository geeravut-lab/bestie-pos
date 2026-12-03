import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { fmt, useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice, saveShopChoice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { setDeviceBinding, useDeviceBinding } from '@bestie/offline';

type DeviceRow = {
  id: string;
  store_id: string;
  name: string;
  code: string | null;
  role: 'cashier' | 'staff' | 'kds';
  station: 'kitchen' | 'bar' | null;
  revenue_pos_id: string | null;
  reader_id: string | null;
};

/**
 * "Which shop device is this?" (owner order 3 Dec 2026, round 4: ask once, on the screen where it is needed). Choosing a
 * device only changes this browser, like the button on Shop devices, so anyone who can open the page may do it.
 * `kitchen`: offer kitchen screens instead of tills.
 */
export function DeviceChoices({
  ctx,
  storeId,
  kitchen = false,
  all = false,
  onPicked,
}: {
  ctx: PageContext;
  storeId: string;
  kitchen?: boolean;
  /** Every active device of the shop, till and kitchen screens together, each with its kind (moving a device). */
  all?: boolean;
  onPicked?: () => void;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<DeviceRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      const q = ctx.client
        .from('devices')
        .select('id, store_id, name, code, role, station, revenue_pos_id, reader_id')
        .eq('store_id', storeId)
        .eq('active', true);
      const r = await (all ? q : kitchen ? q.eq('role', 'kds') : q.neq('role', 'kds')).order(
        'name',
      );
      if (!live) return;
      if (r.error) setFailed(true);
      else setRows((r.data ?? []) as unknown as DeviceRow[]);
    })();
    return () => {
      live = false;
    };
  }, [ctx.client, storeId, kitchen, all]);
  const use = async (d: DeviceRow) => {
    setDeviceBinding({
      deviceId: d.id,
      storeId: d.store_id,
      orgId: ctx.orgId,
      name: d.name,
      code: d.code ?? 'A',
      role: d.role,
      station: d.station,
      posId: d.revenue_pos_id,
      reader: d.reader_id !== null,
    });
    onPicked?.();
  };
  return (
    <>
      {failed ? <Notice kind="error">{t.planPickFailed}</Notice> : null}
      {rows === null && !failed ? <Spinner /> : null}
      {rows && rows.length === 0 ? <Notice kind="info">{t.planPickNone}</Notice> : null}
      <div className="plan-actions">
        {(rows ?? []).map((d) => (
          <AsyncButton key={d.id} onClick={() => use(d)}>
            {fmt(t.planPickUse, { name: d.name })}
            {all ? ` · ${(t as Record<string, string>)[`deviceRole_${d.role}`] ?? d.role}` : ''}
          </AsyncButton>
        ))}
        <AsyncButton variant="secondary" onClick={() => ctx.navigate('/devices')}>
          {t.posGoDevices}
        </AsyncButton>
      </div>
    </>
  );
}

/** A till screen that needs this tablet to be set up as a device (its code makes order numbers unique): ask here. */
export function NeedsDevice({ ctx, kitchen = false }: { ctx: PageContext; kitchen?: boolean }) {
  const { t } = useI18n();
  const storeId = ctx.homeStoreId ?? ctx.storeId;
  return (
    <div className="admin-page device-question">
      <h2>{t.planPickTitle}</h2>
      <Notice kind="info">{t.posNeedsDevice}</Notice>
      {storeId ? (
        <DeviceChoices ctx={ctx} storeId={storeId} kitchen={kitchen} />
      ) : (
        <div className="actions">
          <AsyncButton onClick={() => ctx.navigate('/devices')}>{t.posGoDevices}</AsyncButton>
        </div>
      )}
    </div>
  );
}

/**
 * A till screen always works for the shop the DEVICE is set up as (its bill numbers, receipt series and POS ID belong
 * to that shop). When the owner chose another shop in the shop switcher, say so at the top of the till screen and
 * offer the two ways out: move this device to the chosen shop, or look at the device's own shop (owner report 3 Dec
 * 2026: "after switching shop the Orders page still shows the restaurant's orders").
 */
export function OtherShopNotice({ ctx }: { ctx: PageContext }) {
  const { t } = useI18n();
  const binding = useDeviceBinding();
  const viewed = ctx.homeStoreId ?? null;
  const differs = Boolean(binding && viewed && binding.storeId !== viewed);
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!differs || !binding || !viewed) return;
    let live = true;
    void ctx.client
      .from('stores')
      .select('id, name')
      .in('id', [binding.storeId, viewed])
      .then((r) => {
        if (!live || r.error) return;
        setNames(
          Object.fromEntries(
            ((r.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]),
          ),
        );
      });
    return () => {
      live = false;
    };
  }, [differs, binding, viewed, ctx.client]);
  if (!differs || !binding || !viewed) return null;
  const own = names[binding.storeId] ?? '…';
  const view = names[viewed] ?? '…';
  return (
    <section className="card device-question other-shop" aria-labelledby="other-shop">
      <h2 id="other-shop">{fmt(t.posOtherShopTitle, { shop: own })}</h2>
      <p className="muted">{fmt(t.posOtherShopHint, { shop: own, view, device: binding.name })}</p>
      <DeviceChoices ctx={ctx} storeId={viewed} all />
      <div className="actions">
        <AsyncButton
          variant="secondary"
          onClick={async () => {
            const { data } = await ctx.client.auth.getSession();
            const user = data.session?.user.id;
            if (user) saveShopChoice(user, ctx.orgId, binding.storeId);
          }}
        >
          {fmt(t.posOtherShopBack, { shop: own })}
        </AsyncButton>
      </div>
    </section>
  );
}

export function Loading() {
  const { t } = useI18n();
  return (
    <p className="sso-working" role="status">
      <Spinner /> {t.loading}
    </p>
  );
}

export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="admin-page">
      <Notice kind="error">{t.err_load_failed}</Notice>
      <AsyncButton variant="secondary" onClick={onRetry}>
        {t.retry}
      </AsyncButton>
    </div>
  );
}

export function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="admin-page">
      <h1>{title}</h1>
      {children}
    </div>
  );
}

/** How long a table has been seated, short: "25 min", "2 h 5 min", "9 d 20 h" (a bill left open for days stays readable). */
export function seatedText(t: Dict, minutes: number): string {
  if (minutes < 60) return fmt(t.tillMinutes, { n: minutes });
  if (minutes < 24 * 60)
    return fmt(t.tillHoursMin, { h: Math.floor(minutes / 60), m: minutes % 60 });
  return fmt(t.tillDaysHours, {
    d: Math.floor(minutes / 1440),
    h: Math.floor((minutes % 1440) / 60),
  });
}
