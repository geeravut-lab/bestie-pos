// The floor plan's drawing pieces, shared by every "map" of the system (owner orders 2 Dec 2026): the restaurant's
// tables, the karaoke rooms and the resort's rooms are placed where they really are, drawn to scale on the same canvas,
// arranged with the same editor (drag, arrow keys, size) and coloured with the same status words.
import { useRef, useState } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react';
import { PLAN_W, layoutZone, planHeight, seatDots, snapBox } from '@bestie/core';
import type { TableBox, TableShape } from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton, RoomBoard } from '@bestie/ui';
import type { BoardItem } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';

/** Something that can stand on a plan: a table (with seats) or a room (no seats, a bigger first size). */
export type PlanThing = {
  id: string;
  name: string;
  seats?: number;
  box: TableBox | null;
  size?: Pick<TableBox, 'w' | 'h' | 'shape'>;
};

/** The box as drawn: a thing turned by 90° / 270° swaps its width and height. */
export const drawnBox = (b: TableBox): TableBox =>
  b.rotation === 90 || b.rotation === 270 ? { ...b, w: b.h, h: b.w } : b;

export const placeAll = (things: readonly PlanThing[], fresh = false) =>
  layoutZone(
    things.map((x) => ({
      id: x.id,
      seats: x.seats ?? 0,
      box: fresh ? null : x.box,
      size: x.size,
    })),
  );

/** Everything drawn to scale: every thing at its saved spot (or a free one), the canvas as tall as they need. */
export function PlanCanvas<T extends PlanThing>({
  things,
  render,
  boxes,
}: {
  things: readonly T[];
  render: (x: T, box: TableBox) => ReactNode;
  boxes?: Map<string, TableBox>;
}) {
  const placed = boxes ?? placeAll(things);
  const height = planHeight([...placed.values()].map(drawnBox));
  return (
    <div
      className="plan-canvas"
      style={{ aspectRatio: `${PLAN_W} / ${height}`, '--plan-h': height } as CSSProperties}
    >
      {things.map((x) => {
        const b = placed.get(x.id);
        if (!b) return null;
        const d = drawnBox(b);
        return (
          <div
            key={x.id}
            className="plan-slot"
            style={{
              left: `${(d.x / PLAN_W) * 100}%`,
              top: `${(d.y / height) * 100}%`,
              width: `${(d.w / PLAN_W) * 100}%`,
              height: `${(d.h / height) * 100}%`,
            }}
          >
            {render(x, d)}
          </div>
        );
      })}
    </div>
  );
}

/** Seat dots around a table. */
export function PlanSeats({ box, seats }: { box: TableBox; seats: number }) {
  return (
    <>
      {seatDots(box, seats).map((p, i) => (
        <span
          key={i}
          className="plan-seat"
          aria-hidden="true"
          style={{ left: `${(p.x / box.w) * 100}%`, top: `${(p.y / box.h) * 100}%` }}
        />
      ))}
    </>
  );
}

export type PlanEditorTexts = { title: string; hint: string; selected: string; keys: string };

/**
 * Arrange the plan: drag a thing (or select it and use the arrow keys, Shift for bigger steps), change its size and — for
 * tables — its shape and rotation, then save. Only changed things are handed to `onSave`; nothing is saved before that.
 */
export function PlanEditor<T extends PlanThing>({
  things,
  texts,
  shapes,
  rotate,
  draft,
  setDraft,
  onSave,
  onDone,
  selectedExtra,
  extraDirty = false,
}: {
  things: readonly T[];
  texts: PlanEditorTexts;
  /** More controls for the selected thing (a room's area / floor). */
  selectedExtra?: (id: string) => ReactNode;
  /** Something besides positions changed (the save button is enabled). */
  extraDirty?: boolean;
  /** The shapes offered (tables); none = rectangles only (rooms). */
  shapes?: readonly TableShape[];
  rotate?: boolean;
  draft: Map<string, TableBox>;
  setDraft: (m: Map<string, TableBox>) => void;
  onSave: (changed: Map<string, TableBox>) => Promise<ErrorKey | null>;
  onDone: (saved: boolean) => void;
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; x: number; y: number; box: TableBox } | null>(null);
  const boxes = new Map(placeAll(things));
  for (const [id, b] of draft) boxes.set(id, b);
  const sel = selected ? (boxes.get(selected) ?? null) : null;
  const selThing = things.find((x) => x.id === selected) ?? null;

  const put = (id: string, b: TableBox) => {
    const next = new Map(draft);
    next.set(id, snapBox(b));
    setDraft(next);
  };
  const scale = () => PLAN_W / (canvas.current?.clientWidth || PLAN_W);

  const onDown = (id: string) => (e: ReactPointerEvent) => {
    setSelected(id);
    const b = boxes.get(id);
    if (!b) return;
    drag.current = { id, x: e.clientX, y: e.clientY, box: b };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const k = scale();
    const next = new Map(draft);
    next.set(d.id, {
      ...d.box,
      x: d.box.x + (e.clientX - d.x) * k,
      y: d.box.y + (e.clientY - d.y) * k,
    });
    setDraft(next);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d) {
      const b = draft.get(d.id);
      if (b) put(d.id, b);
    }
  };
  const onKey = (id: string) => (e: ReactKeyboardEvent) => {
    const b = boxes.get(id);
    if (!b) return;
    const step = e.shiftKey ? 50 : 10;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    setSelected(id);
    put(id, { ...b, x: b.x + m[0], y: b.y + m[1] });
  };

  const save = async () => {
    setError(null);
    const changed = new Map<string, TableBox>();
    for (const [id, b] of draft) changed.set(id, snapBox(b));
    const err = await onSave(changed);
    if (err) return setError(err);
    onDone(true);
  };

  return (
    <section className="card admin-card plan-card" aria-label={texts.title}>
      <h2>{texts.title}</h2>
      <p className="muted">{texts.hint}</p>
      <p className="visually-hidden">{texts.keys}</p>
      <div
        className="plan-editor"
        ref={canvas}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <PlanCanvas
          things={things}
          boxes={boxes}
          render={(x, d) => (
            <button
              type="button"
              className="plan-table plan-edit-table"
              data-shape={boxes.get(x.id)?.shape ?? 'rect'}
              aria-pressed={selected === x.id}
              aria-label={fmt(texts.selected, { name: x.name })}
              onPointerDown={onDown(x.id)}
              onKeyDown={onKey(x.id)}
              onClick={() => setSelected(x.id)}
            >
              {x.seats ? <PlanSeats box={d} seats={x.seats} /> : null}
              <strong>{x.name}</strong>
            </button>
          )}
        />
      </div>
      {sel && selThing ? (
        <div
          className="plan-tools"
          role="group"
          aria-label={fmt(texts.selected, { name: selThing.name })}
        >
          {shapes && shapes.length > 0 ? (
            <div className="chips" role="group" aria-label={t.planShape}>
              {shapes.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="chip"
                  aria-pressed={sel.shape === s}
                  onClick={() => put(selThing.id, { ...sel, shape: s })}
                >
                  {(t as Record<string, string>)[`planShape_${s}`]}
                </button>
              ))}
            </div>
          ) : null}
          {selectedExtra ? selectedExtra(selThing.id) : null}
          <div className="actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => put(selThing.id, { ...sel, w: sel.w + 20 })}
            >
              {t.planWider}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => put(selThing.id, { ...sel, w: sel.w - 20 })}
            >
              {t.planNarrower}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => put(selThing.id, { ...sel, h: sel.h + 20 })}
            >
              {t.planTaller}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => put(selThing.id, { ...sel, h: sel.h - 20 })}
            >
              {t.planShorter}
            </button>
            {rotate ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() =>
                  put(selThing.id, {
                    ...sel,
                    rotation: ((sel.rotation + 90) % 360) as TableBox['rotation'],
                  })
                }
              >
                {t.planRotate}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {draft.size > 0 || extraDirty ? <Notice kind="info">{t.planUnsaved}</Notice> : null}
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      <div className="actions">
        <AsyncButton disabled={draft.size === 0 && !extraDirty} onClick={save}>
          {t.planSave}
        </AsyncButton>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setDraft(new Map(placeAll(things, true)))}
        >
          {t.planAuto}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => onDone(false)}>
          {t.planCancelEdit}
        </button>
      </div>
    </section>
  );
}

/** A room's first size on the plan (bigger than a table: it carries a name, a timer or a guest, and a word). */
export const ROOM_SIZE: Pick<TableBox, 'w' | 'h' | 'shape'> = { w: 280, h: 180, shape: 'rect' };

/** Read a saved room position from a database row (null = not placed yet: the plan finds it a free spot). */
export function roomBox(r: Record<string, unknown>): TableBox | null {
  const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  if (typeof r.pos_x !== 'number' || typeof r.pos_y !== 'number') return null;
  return {
    x: r.pos_x,
    y: r.pos_y,
    w: n(r.width, ROOM_SIZE.w),
    h: n(r.height, ROOM_SIZE.h),
    shape: 'rect',
    rotation: 0,
  };
}

type View = 'plan' | 'list';
function firstView(key: string): View {
  try {
    const v = globalThis.localStorage?.getItem(key);
    if (v === 'plan' || v === 'list') return v;
  } catch {
    /* storage blocked */
  }
  return globalThis.matchMedia?.('(max-width: 599px)').matches ? 'list' : 'plan';
}

export type RoomPlanItem = BoardItem & { box: TableBox | null };

/**
 * Rooms placed where they really are (karaoke rooms, resort rooms, spa / salon rooms, beds and chairs): the same canvas,
 * tiles and words as the tables, one tab per area / floor (owner order 3 Dec 2026), a list on a narrow phone, and — for
 * people who may change the rooms — "Arrange the rooms" with the floor plan's editor, where a selected room can also be
 * moved to another area or a new one.
 */
export function RoomPlan({
  label,
  items,
  zones = {},
  onPick,
  viewKey,
  canArrange,
  onSaveLayout,
  onSaved,
  onManage,
  manageLabel,
}: {
  label: string;
  items: readonly RoomPlanItem[];
  /** The area / floor of each room by id ('' or missing = no area). */
  zones?: Readonly<Record<string, string>>;
  onPick: (id: string) => void;
  viewKey: string;
  canArrange: boolean;
  onSaveLayout: (
    changed: Map<string, TableBox>,
    zoneChanges: Map<string, string>,
  ) => Promise<ErrorKey | null>;
  onSaved: () => void;
  /** "Add or remove rooms and areas": takes the person to where the page adds / removes rooms (owner report 4 Dec 2026). */
  onManage?: () => void;
  manageLabel?: string;
}) {
  const { t } = useI18n();
  const [view, setView] = useState<View>(() => firstView(viewKey));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Map<string, TableBox>>(() => new Map());
  const [zoneDraft, setZoneDraft] = useState<Map<string, string>>(() => new Map());
  const [zone, setZone] = useState<string | null>(null);
  const zoneOf = (id: string) => (zones[id] ?? '').trim();
  const zoneKeys = [...new Set(items.map((x) => zoneOf(x.id)))];
  const currentZone = zone !== null && zoneKeys.includes(zone) ? zone : (zoneKeys[0] ?? '');
  const zoneName = (z: string) => z || t.tablesNoZone;
  const showZones = zoneKeys.length > 1 || (zoneKeys.length === 1 && zoneKeys[0] !== '');
  const things: (PlanThing & { item: RoomPlanItem })[] = items
    .filter((x) => zoneOf(x.id) === currentZone)
    .map((x) => ({ id: x.id, name: x.name, box: x.box, size: ROOM_SIZE, item: x }));
  const choose = (v: View) => {
    setView(v);
    try {
      globalThis.localStorage?.setItem(viewKey, v);
    } catch {
      /* storage blocked: the choice lasts for this visit */
    }
  };
  const zoneChanges = new Map(
    [...zoneDraft].filter(([id, z]) => z.trim() !== zoneOf(id)).map(([id, z]) => [id, z.trim()]),
  );
  const save = (changed: Map<string, TableBox>) => {
    // a room that only changed area still sends its spot (the database writes both together)
    const all = new Map(changed);
    const placed = new Map(placeAll(things));
    for (const id of zoneChanges.keys()) {
      const b = all.get(id) ?? placed.get(id);
      if (b) all.set(id, b);
    }
    return onSaveLayout(all, zoneChanges);
  };
  return (
    <div className="room-plan">
      <div className="plan-toolbar">
        {showZones ? (
          <div className="plan-zones" role="group" aria-label={t.roomZones}>
            {zoneKeys.map((z) => (
              <button
                key={z || '-'}
                type="button"
                className="chip"
                aria-pressed={z === currentZone}
                disabled={editing}
                onClick={() => setZone(z)}
              >
                {zoneName(z)}
              </button>
            ))}
          </div>
        ) : null}
        <div className="plan-view" role="group" aria-label={t.planView}>
          <button
            type="button"
            className="chip"
            aria-pressed={view === 'plan'}
            disabled={editing}
            onClick={() => choose('plan')}
          >
            {t.planViewPlan}
          </button>
          <button
            type="button"
            className="chip"
            aria-pressed={view === 'list'}
            disabled={editing}
            onClick={() => choose('list')}
          >
            {t.planViewList}
          </button>
        </div>
        {canArrange && view === 'plan' && !editing ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setDraft(new Map());
              setZoneDraft(new Map());
              setEditing(true);
            }}
          >
            {t.roomPlanEdit}
          </button>
        ) : null}
        {canArrange && onManage && !editing ? (
          <button type="button" className="btn btn-secondary" onClick={onManage}>
            {manageLabel ?? t.roomsManageOpen}
          </button>
        ) : null}
      </div>
      {view === 'list' ? (
        <RoomBoard
          label={label}
          items={items.filter((x) => zoneOf(x.id) === currentZone)}
          onPick={onPick}
        />
      ) : null}
      {view === 'plan' && editing ? (
        <PlanEditor
          things={things}
          texts={{
            title: t.roomPlanEdit,
            hint: t.roomPlanEditHint,
            selected: t.roomPlanSelected,
            keys: t.roomPlanMoveKeys,
          }}
          draft={draft}
          setDraft={setDraft}
          extraDirty={zoneChanges.size > 0}
          selectedExtra={(id) => (
            <div className="field room-zone-field">
              <label htmlFor={`room-zone-${id}`}>{t.roomZoneLabel}</label>
              <input
                id={`room-zone-${id}`}
                list="room-zone-list"
                maxLength={40}
                value={zoneDraft.get(id) ?? zoneOf(id)}
                onChange={(e) => {
                  const next = new Map(zoneDraft);
                  next.set(id, e.target.value);
                  setZoneDraft(next);
                }}
              />
              <datalist id="room-zone-list">
                {zoneKeys
                  .filter((z) => z)
                  .map((z) => (
                    <option key={z} value={z} />
                  ))}
              </datalist>
              <small className="muted">{t.roomZoneHint}</small>
            </div>
          )}
          onSave={save}
          onDone={(saved) => {
            setEditing(false);
            setDraft(new Map());
            setZoneDraft(new Map());
            if (saved) onSaved();
          }}
        />
      ) : null}
      {view === 'plan' && !editing ? (
        <section className="card admin-card plan-card" aria-label={label}>
          <h2 className="visually-hidden">{showZones ? zoneName(currentZone) : label}</h2>
          <PlanCanvas
            things={things}
            render={(x) => (
              <button
                type="button"
                className="table-card plan-table room-tile"
                data-status={x.item.status === 'off' ? undefined : x.item.status}
                disabled={x.item.status === 'off'}
                onClick={() => onPick(x.id)}
              >
                <strong>{x.name}</strong>
                {x.item.tag ? <span className="plan-tag">{x.item.tag}</span> : null}
                <span className="plan-status">{x.item.word}</span>
                {x.item.sub ? <span className="room-sub">{x.item.sub}</span> : null}
              </button>
            )}
          />
        </section>
      ) : null}
      {canArrange && !editing ? (
        <RoomZoneManager
          items={items}
          zoneOf={zoneOf}
          onSave={async (zoneName, to) => {
            // every room of the area keeps its spot (placed ones as drawn) and gets the new area name
            const inZone = items.filter((x) => zoneOf(x.id) === zoneName);
            const placed = new Map(
              placeAll(
                inZone.map((x) => ({ id: x.id, name: x.name, box: x.box, size: ROOM_SIZE })),
              ),
            );
            const boxes = new Map<string, TableBox>();
            const changes = new Map<string, string>();
            for (const x of inZone) {
              const b = x.box ?? placed.get(x.id);
              if (b) boxes.set(x.id, b);
              changes.set(x.id, to);
            }
            const err = await onSaveLayout(boxes, changes);
            if (!err) onSaved();
            return err;
          }}
        />
      ) : null}
      {!canArrange ? <p className="muted">{t.roomsManageWho}</p> : null}
    </div>
  );
}

/** Rename or remove an area / floor of the rooms in one go (owner report 4 Dec 2026). */
function RoomZoneManager({
  items,
  zoneOf,
  onSave,
}: {
  items: readonly RoomPlanItem[];
  zoneOf: (id: string) => string;
  onSave: (zone: string, to: string) => Promise<ErrorKey | null>;
}) {
  const { t } = useI18n();
  const counts = new Map<string, number>();
  for (const x of items) {
    const z = zoneOf(x.id);
    if (z) counts.set(z, (counts.get(z) ?? 0) + 1);
  }
  const zones = [...counts.entries()];
  return (
    <details className="room-zones">
      <summary>{t.roomZonesManage}</summary>
      <p className="muted">{t.roomZonesManageHint}</p>
      {zones.length === 0 ? <p className="muted">{t.roomZonesNone}</p> : null}
      <ul className="member-list">
        {zones.map(([z, n], i) => (
          <RoomZoneRow key={z} idx={i} zone={z} count={n} onSave={onSave} />
        ))}
      </ul>
    </details>
  );
}

function RoomZoneRow({
  idx,
  zone,
  count,
  onSave,
}: {
  idx: number;
  zone: string;
  count: number;
  onSave: (zone: string, to: string) => Promise<ErrorKey | null>;
}) {
  const { t } = useI18n();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(zone);
  const [error, setError] = useState<ErrorKey | null>(null);
  const rename = async () => {
    setError(null);
    const to = name.trim();
    if (to.length < 1 || to.length > 40) return setError('err_table_invalid');
    if (to === zone) return setRenaming(false);
    const err = await onSave(zone, to);
    if (err) return setError(err);
    setRenaming(false);
  };
  const remove = async () => {
    setError(null);
    const err = await onSave(zone, '');
    if (err) setError(err);
  };
  return (
    <li className="member-row">
      <div className="member-head">
        <strong>{zone}</strong>
        <span className="muted">{fmt(t.roomZoneCount, { n: count })}</span>
        <button
          type="button"
          className="btn btn-secondary"
          aria-expanded={renaming}
          onClick={() => {
            setName(zone);
            setRenaming(!renaming);
          }}
        >
          {t.zoneRename}
        </button>
        <AsyncButton variant="secondary" onClick={remove}>
          {t.roomZoneRemove}
        </AsyncButton>
      </div>
      {renaming ? (
        <form className="auth-form" onSubmit={(e) => e.preventDefault()}>
          <div className="form-row">
            <label className="label" htmlFor={`room-zone-name-${idx}`}>
              {t.zoneNewName}
            </label>
            <input
              id={`room-zone-name-${idx}`}
              className="field"
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <AsyncButton type="submit" onClick={rename}>
            {t.zoneRenameSave}
          </AsyncButton>
        </form>
      ) : null}
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
    </li>
  );
}

/** A room's area / floor from a database row ('' when the column is not there yet). */
export const roomZone = (r: Record<string, unknown>): string =>
  typeof r.zone === 'string' ? r.zone : '';

/** Save changed room positions through the one database door (`save_room_layout`: menu.edit in that shop, audited). */
export async function saveRoomLayout(
  client: PageContext['client'],
  kind: 'karaoke' | 'folio' | 'resource',
  storeId: string,
  changed: Map<string, TableBox>,
  zoneChanges: Map<string, string> = new Map(),
): Promise<ErrorKey | null> {
  const rooms = [...changed].map(([id, b]) => ({
    id,
    x: Math.round(b.x),
    y: Math.round(b.y),
    w: Math.round(b.w),
    h: Math.round(b.h),
    ...(zoneChanges.has(id) ? { zone: zoneChanges.get(id) } : {}),
  }));
  const r = await client.rpc('save_room_layout', {
    p: { kind, store_id: storeId, rooms },
  });
  if (!r.error) return null;
  return r.error.code === '42501' ? 'err_forbidden' : 'err_save_failed';
}
