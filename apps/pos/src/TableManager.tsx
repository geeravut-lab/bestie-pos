import { useState } from 'react';
import { errorText, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import type { OrderDoc } from '@bestie/core';
import type { PosTable } from './posData';
import { TableQr } from './TableQr';

const writeError = (code: string | undefined): ErrorKey =>
  code === '42501'
    ? 'err_forbidden'
    : code === '23505' || code === '23514'
      ? 'err_table_invalid'
      : 'err_save_failed';

/** The zones in use (non-empty names) with how many tables each holds, in the plan's order. */
export function zonesInUse(tables: readonly PosTable[]): { zone: string; count: number }[] {
  const m = new Map<string, number>();
  for (const tb of [...tables].sort((a, b) => a.sort - b.sort)) {
    if (tb.zone) m.set(tb.zone, (m.get(tb.zone) ?? 0) + 1);
  }
  return [...m.entries()].map(([zone, count]) => ({ zone, count }));
}

/**
 * Add, rename and remove tables and zones. Needs `menu.edit` and a connection (the floor plan is shop setup, not till work).
 * A zone is the text on its tables: renaming one rewrites it on every table of the zone, removing one moves them to "General".
 */
export function TableManager({
  ctx,
  storeId,
  tables,
  orders,
  onChanged,
  open,
  onOpen,
}: {
  ctx: PageContext;
  storeId: string;
  tables: PosTable[];
  orders: OrderDoc[];
  onChanged: () => void;
  open: boolean;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const zones = zonesInUse(tables);
  return (
    <section className="card admin-card" id="table-manager">
      <h2>{t.tablesManage}</h2>
      <p className="muted">{t.tablesManageHint}</p>
      {!open ? (
        <button type="button" className="btn btn-secondary" onClick={onOpen}>
          {t.tablesManageOpen}
        </button>
      ) : (
        <>
          <ul className="member-list">
            {tables.map((tb) => (
              <TableRow
                key={tb.id}
                ctx={ctx}
                table={tb}
                zones={zones}
                busy={orders.some((o) => o.tableId === tb.id)}
                onChanged={onChanged}
              />
            ))}
          </ul>
          <TableForm
            idPrefix="tbl-new"
            label={t.tableAdd}
            zones={zones}
            onSave={async (v) => {
              const { error } = await ctx.client.from('dining_tables').insert({
                id: crypto.randomUUID(),
                org_id: ctx.orgId,
                store_id: storeId,
                name: v.name,
                zone: v.zone,
                seats: v.seats,
                sort: Math.max(0, ...tables.map((x) => x.sort)) + 10,
              });
              if (error) return writeError(error.code);
              onChanged();
              return null;
            }}
            clearOnSave
          />
          <h3>{t.zonesTitle}</h3>
          <p className="muted">{t.zonesHint}</p>
          {zones.length === 0 ? (
            <p className="muted">{t.zoneNone}</p>
          ) : (
            <ul className="member-list">
              {zones.map((z, i) => (
                <ZoneRow
                  key={z.zone}
                  idx={i}
                  ctx={ctx}
                  storeId={storeId}
                  zone={z.zone}
                  count={z.count}
                  onChanged={onChanged}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** One zone: rename it on every table, or remove it (its tables move to "General"; nothing is deleted). */
function ZoneRow({
  idx,
  ctx,
  storeId,
  zone,
  count,
  onChanged,
}: {
  idx: number;
  ctx: PageContext;
  storeId: string;
  zone: string;
  count: number;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(zone);
  const [error, setError] = useState<ErrorKey | null>(null);

  const setZone = async (to: string) => {
    const { error: err } = await ctx.client
      .from('dining_tables')
      .update({ zone: to })
      .eq('store_id', storeId)
      .eq('zone', zone)
      .is('deleted_at', null)
      .select('id');
    return err ? writeError(err.code) : null;
  };
  const rename = async () => {
    setError(null);
    const to = name.trim();
    if (to.length < 1 || to.length > 40) return setError('err_table_invalid');
    if (to === zone) return setRenaming(false);
    const err = await setZone(to);
    if (err) return setError(err);
    setRenaming(false);
    onChanged();
  };
  const remove = async () => {
    setError(null);
    const err = await setZone('');
    if (err) return setError(err);
    onChanged();
  };

  return (
    <li className="member-row">
      <div className="member-head">
        <strong>{zone}</strong>
        <span className="muted">{t.zoneTables.replace('{n}', String(count))}</span>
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
          {t.zoneRemove}
        </AsyncButton>
      </div>
      {renaming ? (
        <form className="auth-form" onSubmit={(e) => e.preventDefault()}>
          <div className="form-row">
            <label className="label" htmlFor={`zone-name-${idx}`}>
              {t.zoneNewName}
            </label>
            <input
              id={`zone-name-${idx}`}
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

function TableRow({
  ctx,
  table,
  zones,
  busy,
  onChanged,
}: {
  ctx: PageContext;
  table: PosTable;
  zones: { zone: string }[];
  busy: boolean;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [blocked, setBlocked] = useState(false);

  const remove = async () => {
    setError(null);
    if (busy) return setBlocked(true);
    setBlocked(false);
    const { data, error: err } = await ctx.client
      .from('dining_tables')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', table.id)
      .select('id');
    if (err || data?.length !== 1) return setError(writeError(err?.code));
    onChanged();
  };

  return (
    <li className="member-row">
      <div className="member-head">
        <strong>{table.name}</strong>
        <span className="muted">{table.zone}</span>
        <button type="button" className="btn btn-secondary" onClick={() => setEditing(!editing)}>
          {t.menuEdit}
        </button>
        <TableQr ctx={ctx} table={table} />
        <AsyncButton variant="secondary" onClick={remove}>
          {t.tableRemove}
        </AsyncButton>
      </div>
      {blocked ? <Notice kind="error">{t.tableRemoveBlocked}</Notice> : null}
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {editing ? (
        <TableForm
          idPrefix={`tbl-${table.id}`}
          label={t.tableSave}
          zones={zones}
          initial={table}
          onSave={async (v) => {
            const { data, error: err } = await ctx.client
              .from('dining_tables')
              .update({ name: v.name, zone: v.zone, seats: v.seats })
              .eq('id', table.id)
              .select('id');
            if (err || data?.length !== 1) return writeError(err?.code);
            setEditing(false);
            onChanged();
            return null;
          }}
        />
      ) : null}
    </li>
  );
}

function TableForm({
  idPrefix,
  label,
  initial,
  zones,
  onSave,
  clearOnSave = false,
}: {
  idPrefix: string;
  label: string;
  initial?: PosTable;
  zones: { zone: string }[];
  onSave: (v: { name: string; zone: string; seats: number }) => Promise<ErrorKey | null>;
  clearOnSave?: boolean;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? '');
  const [zone, setZone] = useState(initial?.zone ?? '');
  const [seats, setSeats] = useState(String(initial?.seats ?? 2));
  const [error, setError] = useState<ErrorKey | null>(null);

  const save = async () => {
    setError(null);
    const n = /^\d{1,2}$/.test(seats.trim()) ? Number(seats) : NaN;
    if (
      name.trim().length < 1 ||
      name.trim().length > 40 ||
      zone.length > 40 ||
      !(n >= 1 && n <= 50)
    )
      return setError('err_table_invalid');
    const err = await onSave({ name: name.trim(), zone: zone.trim(), seats: n });
    if (err) return setError(err);
    if (clearOnSave) {
      setName('');
      setZone('');
    }
  };

  return (
    <form className="auth-form" onSubmit={(e) => e.preventDefault()}>
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor={`${idPrefix}-name`}>
            {t.tableName}
          </label>
          <input
            id={`${idPrefix}-name`}
            className="field"
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label className="label" htmlFor={`${idPrefix}-zone`}>
            {t.tableZone}
          </label>
          <input
            id={`${idPrefix}-zone`}
            className="field"
            value={zone}
            maxLength={40}
            list={`${idPrefix}-zones`}
            onChange={(e) => setZone(e.target.value)}
          />
          <datalist id={`${idPrefix}-zones`}>
            {zones.map((z) => (
              <option key={z.zone} value={z.zone} />
            ))}
          </datalist>
        </div>
        <div className="form-row">
          <label className="label" htmlFor={`${idPrefix}-seats`}>
            {t.tableSeatsLabel}
          </label>
          <input
            id={`${idPrefix}-seats`}
            className="field tabular"
            inputMode="numeric"
            value={seats}
            onChange={(e) => setSeats(e.target.value)}
          />
        </div>
      </div>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      <AsyncButton type="submit" onClick={save}>
        {label}
      </AsyncButton>
    </form>
  );
}
