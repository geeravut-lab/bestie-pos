import { useEffect, useState } from 'react';
import { bangkokDate, bangkokDayBounds, parseAppointments, placeState } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { Notice, useLiveSync } from '@bestie/auth';
import { Spinner } from '@bestie/ui';
import { useRemote } from './useRemote';
import { RoomPlan, roomBox, roomZone, saveRoomLayout } from './PlanBoard';
import type { RoomPlanItem } from './PlanBoard';

/** The places of a spa / salon that can stand on the plan (people are not drawn). */
const PLACE_KINDS = ['room', 'bed', 'chair'] as const;

type Row = Record<string, unknown> & { id: string; name: string; kind: string; active: boolean };

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Bangkok',
  });

/**
 * Rooms, beds and chairs of a spa / salon on the same plan as a restaurant's tables (owner order 3 Dec 2026): one tab per
 * area / floor, each place with what it is doing right now (in service until …, guest arrived, next booking soon, free).
 * People who may change the rooms (menu.edit) arrange them and move them between areas.
 */
export function ResourcePlan({
  ctx,
  storeId,
  onPick,
  onManage,
}: {
  ctx: PageContext;
  storeId: string;
  onPick?: (id: string) => void;
  /** where the page adds / removes rooms, beds and chairs (the resources list, or the resources page) */
  onManage?: () => void;
}) {
  const { t } = useI18n();
  const canArrange = ctx.isOwner || ctx.permissions.includes('menu.edit');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const data = useRemote(async () => {
    const day = bangkokDayBounds(bangkokDate(Date.now()));
    const placesQ = (cols: string) =>
      ctx.client
        .from('resources')
        .select(cols)
        .eq('store_id', storeId)
        .is('deleted_at', null)
        .in('kind', [...PLACE_KINDS])
        .order('sort');
    const [res, ap] = await Promise.all([
      placesQ('id, name, kind, active, sort, zone, pos_x, pos_y, width, height').then((r) =>
        r.error ? placesQ('id, name, kind, active, sort') : r,
      ),
      day
        ? ctx.client
            .from('appointments')
            .select('id, place_id, starts_at, ends_at, status, service_name, price, guest_name')
            .eq('store_id', storeId)
            .gte('starts_at', day.from)
            .lt('starts_at', day.to)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (res.error) throw new Error('load');
    return {
      // people are never drawn, whatever the query returned
      places: ((res.data ?? []) as unknown as Row[]).filter((r) =>
        (PLACE_KINDS as readonly string[]).includes(r.kind),
      ),
      appts: ap.error ? [] : parseAppointments(ap.data),
    };
  }, storeId);
  useLiveSync(ctx.client, [`store:${storeId}`], data.reload);

  if (data.status === 'loading' && !data.data)
    return (
      <p className="sso-working" role="status">
        <Spinner /> {t.loading}
      </p>
    );
  if (!data.data) return <Notice kind="error">{t.err_load_failed}</Notice>;
  const { places, appts } = data.data;
  if (places.length === 0) return <Notice kind="info">{t.resPlanEmpty}</Notice>;

  const kindWord = (k: string) => t[`resKind_${k}` as keyof Dict] as string | undefined;
  const items = places.map((p): RoomPlanItem => {
    const box = roomBox(p);
    const base = { id: p.id, box, name: p.name, sub: kindWord(p.kind) ?? null };
    if (p.active === false) return { ...base, status: 'off', word: t.resPlanOff };
    const s = placeState(appts, p.id, now);
    if (s.state === 'in_service')
      return {
        ...base,
        status: 'served',
        word: t.calStatus_in_service,
        tag: fmt(t.resPlanUntil, { time: clock(s.until) }),
      };
    if (s.state === 'arrived') return { ...base, status: 'seated', word: t.calStatus_arrived };
    if (s.state === 'soon')
      return {
        ...base,
        status: 'waiting',
        word: t.resPlanSoon,
        tag: clock(s.at),
      };
    return {
      ...base,
      status: 'free',
      word: t.resPlanFree,
      tag: s.next ? fmt(t.resPlanNext, { time: clock(s.next) }) : null,
    };
  });
  return (
    <RoomPlan
      label={t.resPlanTitle}
      viewKey="bestie-resource-plan-view"
      items={items}
      zones={Object.fromEntries(places.map((p) => [p.id, roomZone(p)]))}
      onPick={(id) => onPick?.(id)}
      canArrange={canArrange}
      onManage={onManage}
      manageLabel={t.roomsManageOpenPlaces}
      onSaveLayout={(changed, zones) =>
        saveRoomLayout(ctx.client, 'resource', storeId, changed, zones)
      }
      onSaved={data.reload}
    />
  );
}
