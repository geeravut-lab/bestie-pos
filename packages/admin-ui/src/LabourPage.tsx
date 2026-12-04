import { useMemo, useState } from 'react';
import {
  addDaysIso,
  bkkIso,
  clockOf,
  closeFromInput,
  coverShifts,
  dayShift,
  daySlots,
  forecastWeek,
  formatTHB,
  labourCost,
  labourCostBps,
  mondayOf,
  parseLabourCostSetup,
  parseLabourHistory,
  parseLabourSettings,
  parsePriceInput,
  parseStaffingRules,
  plannedHoursByRole,
  plannedPerHour,
  priceInputValue,
  suggestedPerHour,
} from '@bestie/core';
import type { ForecastDay, LabourSettings, PlannedShift, StaffingRule } from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { Dict, ErrorKey } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { bpsToPct } from './StockLots';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

type RoleRow = { id: string; name: string; built_in: string | null };
type StaffRow = { id: string; display_name: string; role_id: string; store_id: string | null };
type EditBlock = { key: string; roleId: string; start: number; end: number; staffId: string };
type Loaded = {
  settings: LabourSettings;
  rules: StaffingRule[];
  roles: RoleRow[];
  staff: StaffRow[];
  week: ForecastDay[];
  weeks: number;
  planned: PlannedShift[];
};

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
const roleLabel = (t: Dict, r: RoleRow | undefined): string =>
  !r
    ? '—'
    : r.built_in === 'owner'
      ? t.roleOwner
      : r.built_in === 'manager'
        ? t.roleManager
        : r.built_in === 'cashier'
          ? t.roleCashier
          : r.built_in === 'waiter'
            ? t.roleWaiter
            : r.built_in === 'kitchen'
              ? t.roleKitchen
              : r.name;
/** 18 → "18:00"; a slot past midnight shows its clock hour and +1 (26 → "02:00 +1", the next morning). */
const hh = (h: number) => `${String(clockOf(h)).padStart(2, '0')}:00${h >= 24 ? ' +1' : ''}`;
const pct = (bps: number | null) => (bps === null ? '—' : `${bpsToPct(bps)} %`);
const wholeOrNull = (v: string): number | null | 'bad' => {
  const x = v.trim();
  if (x === '') return null;
  return /^\d{1,4}$/.test(x) ? Number(x) : 'bad';
};

/** Suggested shift blocks per role for one day: they cover what the rules need minus what is already planned. */
function suggestBlocks(
  day: ForecastDay,
  rules: readonly StaffingRule[],
  s: LabourSettings,
  planned: Record<string, number[]>,
): EditBlock[] {
  const need = suggestedPerHour(day, rules, s);
  const out: EditBlock[] = [];
  for (const r of rules) {
    const gap = (need[r.roleId] ?? []).map((n, h) =>
      Math.max(0, n - (planned[r.roleId]?.[h] ?? 0)),
    );
    coverShifts(gap, s.openHour, s.closeHour, s.minShiftHours, s.maxShiftHours).forEach((b, i) =>
      out.push({
        key: `${r.roleId}:${i}`,
        roleId: r.roleId,
        start: b.start,
        end: b.end,
        staffId: '',
      }),
    );
  }
  return out;
}

/** Schedule by sales: the forecast of a week by hour, people per role from the shop's rules, suggested shifts the manager saves (restaurant ops, migration 111). */
export function LabourPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(Math.round(n), locale);
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const canSee =
    ctx.isOwner ||
    ctx.permissions.includes('report.view') ||
    ctx.permissions.includes('staff.manage');
  const canEdit = ctx.isOwner || ctx.permissions.includes('staff.manage');
  const [week, setWeek] = useState(() => addDaysIso(mondayOf(today()), 7));
  const [dayIx, setDayIx] = useState(0);
  const [edits, setEdits] = useState<Record<string, EditBlock[]>>({});
  const [error, setError] = useState<ErrorKey | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const data = useRemote<Loaded>(async () => {
    if (!storeId) throw new Error('no store');
    const [set, rules, roles, staff, hist, plan] = await Promise.all([
      ctx.client
        .from('store_labour_settings')
        .select('weeks, open_hour, close_hour, closed_days, min_shift_hours, max_shift_hours')
        .eq('store_id', storeId),
      ctx.client
        .from('staffing_rules')
        .select(
          'id, role_id, bills_per_person, sales_per_person, min_people, max_people, hourly_cost',
        )
        .eq('store_id', storeId),
      ctx.client
        .from('roles')
        .select('id, name, built_in')
        .eq('org_id', ctx.orgId ?? '')
        .order('name'),
      ctx.client
        .from('staff')
        .select('id, display_name, role_id, store_id')
        .eq('active', true)
        .order('display_name'),
      ctx.client.rpc('labour_history', { p: { store_id: storeId, week_start: week } }),
      ctx.client
        .from('staff_schedule')
        .select('id, staff_id, starts_at, ends_at')
        .eq('store_id', storeId)
        .gte('starts_at', bkkIso(week, 0))
        // a shop that closes after midnight: the last business day runs into the next morning
        .lt('starts_at', bkkIso(addDaysIso(week, 7), 6)),
    ]);
    if (hist.error) throw new Error(hist.error.code ?? 'load');
    const settings = parseLabourSettings(((set.data ?? []) as unknown[])[0] ?? null);
    const history = parseLabourHistory(hist.data);
    return {
      settings,
      rules: parseStaffingRules(rules.data),
      roles: (roles.data ?? []) as RoleRow[],
      staff: ((staff.data ?? []) as StaffRow[]).filter(
        (s) => !s.store_id || s.store_id === storeId,
      ),
      week: forecastWeek(history, week, settings),
      weeks: history.weeks,
      planned: (
        (plan.data ?? []) as { staff_id: string; starts_at: string; ends_at: string }[]
      ).map((r) => ({ staffId: r.staff_id, startsAt: r.starts_at, endsAt: r.ends_at })),
    };
  }, `${storeId}:${week}`);
  const d = data.data;
  const roleOf = (staffId: string) => d?.staff.find((s) => s.id === staffId)?.role_id ?? null;
  const roleName = (id: string) =>
    roleLabel(
      t,
      d?.roles.find((r) => r.id === id),
    );

  const perDay = useMemo(() => {
    if (!d) return [];
    return d.week.map((day) => {
      const need = suggestedPerHour(day, d.rules, d.settings);
      const planned = plannedPerHour(
        d.planned,
        day.date,
        (id) => d.staff.find((s) => s.id === id)?.role_id ?? null,
        daySlots(d.settings),
      );
      return { day, need, planned, suggested: suggestBlocks(day, d.rules, d.settings, planned) };
    });
  }, [d]);

  const summary = useMemo(() => {
    if (!d) return null;
    const needHours: Record<string, number> = {};
    for (const x of perDay)
      for (const [role, hours] of Object.entries(x.need))
        needHours[role] = (needHours[role] ?? 0) + hours.reduce((a, b) => a + b, 0);
    const plannedHours = plannedHoursByRole(
      d.planned,
      d.week.map((w) => w.date),
      (id) => d.staff.find((s) => s.id === id)?.role_id ?? null,
      dayShift(d.settings),
    );
    const sales = d.week.reduce((a, w) => a + w.sales, 0);
    const bills = Math.round(d.week.reduce((a, w) => a + w.bills, 0));
    const hasCost = d.rules.some((r) => r.hourlyCost !== null);
    const costS = labourCost(needHours, d.rules);
    const costP = labourCost(plannedHours, d.rules);
    return {
      sales,
      bills,
      needH: Object.values(needHours).reduce((a, b) => a + b, 0),
      planH: Math.round(Object.values(plannedHours).reduce((a, b) => a + b, 0) * 10) / 10,
      hasCost,
      costS,
      costP,
      bpsS: labourCostBps(costS, sales),
      bpsP: labourCostBps(costP, sales),
    };
  }, [d, perDay]);

  if (!canSee || !storeId)
    return (
      <div className="admin-page">
        <Notice kind="error">{errorText('err_forbidden', t)}</Notice>
      </div>
    );

  const cur = perDay[dayIx];
  const blocks = cur ? (edits[cur.day.date] ?? cur.suggested) : [];
  const setBlocks = (next: EditBlock[]) => cur && setEdits({ ...edits, [cur.day.date]: next });
  const fail = (code?: string) => setError(code === '42501' ? 'err_forbidden' : 'err_save_failed');

  const saveDay = async () => {
    if (!cur) return;
    setError(null);
    setNote(null);
    const chosen = blocks.filter((b) => b.staffId && b.end > b.start);
    if (chosen.length === 0) return setNote(t.lbNothingToSave);
    let n = 0;
    for (const b of chosen) {
      const r = await ctx.client.rpc('save_planned_shift', {
        p: {
          store_id: storeId,
          staff_id: b.staffId,
          starts_at: bkkIso(cur.day.date, b.start),
          ends_at: bkkIso(cur.day.date, b.end),
        },
      });
      if (r.error) {
        fail(r.error.code);
        break;
      }
      n++;
    }
    if (n > 0) {
      const rest = { ...edits };
      delete rest[cur.day.date];
      setEdits(rest);
      setNote(fmt(t.lbSavedN, { n }));
      data.reload();
    }
  };

  return (
    <div className="admin-page">
      <h1>{t.lbTitle}</h1>
      <Notice kind="info">{t.lbIntro}</Notice>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {note ? <Notice kind="success">{note}</Notice> : null}

      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="lb-week">
            {t.lbWeek}
          </label>
          <input
            id="lb-week"
            className="field"
            type="date"
            value={week}
            onChange={(e) => e.target.value && setWeek(mondayOf(e.target.value))}
          />
        </div>
        <div className="actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setWeek(addDaysIso(week, -7))}
          >
            {t.lbPrevWeek}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setWeek(addDaysIso(week, 7))}
          >
            {t.lbNextWeek}
          </button>
        </div>
      </div>

      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}

      {d && summary ? (
        <section className="card admin-card" aria-label={t.lbSummary}>
          <h2>{t.lbSummary}</h2>
          <p className="muted">{fmt(t.lbEstimate, { n: d.weeks })}</p>
          <ul className="member-list">
            <li>
              {t.lbForecastSales}: <strong className="tabular">{money(summary.sales)}</strong>
            </li>
            <li>
              {t.lbForecastBills}: <strong className="tabular">{summary.bills}</strong>
            </li>
            <li>
              {t.lbSuggestedHours}:{' '}
              <strong className="tabular">{fmt(t.lbHoursN, { h: summary.needH })}</strong>
            </li>
            <li>
              {t.lbPlannedHours}:{' '}
              <strong className="tabular">{fmt(t.lbHoursN, { h: summary.planH })}</strong>
            </li>
            {summary.hasCost ? (
              <>
                <li>
                  {fmt(t.lbCostSuggested, { amount: money(summary.costS), pct: pct(summary.bpsS) })}
                </li>
                <li>
                  {fmt(t.lbCostPlanned, { amount: money(summary.costP), pct: pct(summary.bpsP) })}
                </li>
              </>
            ) : (
              <li className="muted">{t.lbNoCost}</li>
            )}
          </ul>
        </section>
      ) : null}

      {d ? (
        <>
          <div className="tabs" role="tablist">
            {d.week.map((w, i) => (
              <button
                key={w.date}
                type="button"
                role="tab"
                className="tab"
                aria-selected={i === dayIx}
                onClick={() => setDayIx(i)}
              >
                {tx(t, `lbDow_${w.dow}`)} {w.date.slice(8)}
              </button>
            ))}
          </div>
          {cur ? (
            <DayView
              cur={cur}
              d={d}
              blocks={blocks}
              setBlocks={setBlocks}
              canEdit={canEdit}
              money={money}
              roleName={roleName}
              roleOf={roleOf}
              onRecalc={() => {
                const rest = { ...edits };
                delete rest[cur.day.date];
                setEdits(rest);
              }}
              onSave={saveDay}
            />
          ) : null}
        </>
      ) : null}

      {d && canEdit ? (
        <>
          <SettingsCard
            ctx={ctx}
            storeId={storeId}
            settings={d.settings}
            onSaved={() => {
              setNote(t.lbSaved);
              data.reload();
            }}
            fail={fail}
          />
          <RulesCard
            ctx={ctx}
            storeId={storeId}
            rules={d.rules}
            roles={d.roles}
            roleName={roleName}
            onSaved={() => {
              setNote(t.lbSaved);
              data.reload();
            }}
            fail={fail}
          />
          <StaffRatesCard
            ctx={ctx}
            storeId={storeId}
            roleName={roleName}
            onSaved={(name) => setNote(fmt(t.lbRatesSaved, { name }))}
            fail={fail}
          />
        </>
      ) : null}
    </div>
  );
}

function DayView({
  cur,
  d,
  blocks,
  setBlocks,
  canEdit,
  money,
  roleName,
  roleOf,
  onRecalc,
  onSave,
}: {
  cur: { day: ForecastDay; need: Record<string, number[]>; planned: Record<string, number[]> };
  d: Loaded;
  blocks: EditBlock[];
  setBlocks: (b: EditBlock[]) => void;
  canEdit: boolean;
  money: (n: number) => string;
  roleName: (id: string) => string;
  roleOf: (id: string) => string | null;
  onRecalc: () => void;
  onSave: () => Promise<void>;
}) {
  const { t } = useI18n();
  const s = d.settings;
  const hours: number[] = [];
  for (let h = s.openHour; h < s.closeHour; h++) hours.push(h);
  const hourOpts: number[] = [];
  for (let h = s.openHour; h <= s.closeHour; h++) hourOpts.push(h);
  const update = (i: number, patch: Partial<EditBlock>) =>
    setBlocks(blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  return (
    <>
      <section className="card admin-card" aria-label={tx(t, `lbDow_${cur.day.dow}`)}>
        <h2>
          {tx(t, `lbDow_${cur.day.dow}`)} {cur.day.date}
        </h2>
        {cur.day.closed ? (
          <p className="muted">{t.lbClosed}</p>
        ) : (
          <>
            <p className="muted">
              {cur.day.basedOn > 0 ? fmt(t.lbBasedOn, { n: cur.day.basedOn }) : t.lbNoHistory}
            </p>
            {d.rules.length === 0 ? <Notice kind="info">{t.lbNoRules}</Notice> : null}
            <p className="muted">{t.lbCellLegend}</p>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t.lbHour}</th>
                    <th>{t.lbSales}</th>
                    <th>{t.lbBills}</th>
                    {d.rules.map((r) => (
                      <th key={r.roleId}>{roleName(r.roleId)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {hours.map((h) => (
                    <tr key={h}>
                      <td className="tabular">{hh(h)}</td>
                      <td className="tabular">{money(cur.day.hours[h]?.sales ?? 0)}</td>
                      <td className="tabular">{cur.day.hours[h]?.bills ?? 0}</td>
                      {d.rules.map((r) => {
                        const need = cur.need[r.roleId]?.[h] ?? 0;
                        const plan = cur.planned[r.roleId]?.[h] ?? 0;
                        return (
                          <td key={r.roleId} className="tabular">
                            {need} / {plan}
                            {plan < need ? <span title={t.lbShort}> !</span> : null}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {!cur.day.closed && d.rules.length > 0 ? (
        <section className="card admin-card" aria-label={t.lbShifts}>
          <h2>{t.lbShifts}</h2>
          <p className="muted">{t.lbShiftsIntro}</p>
          {blocks.length === 0 ? <p className="muted">{t.lbNoShifts}</p> : null}
          {blocks.map((b, i) => (
            <div key={b.key} className="filters">
              <strong>{roleName(b.roleId)}</strong>
              <div className="form-row">
                <label className="label" htmlFor={`lb-s-${i}`}>
                  {t.lbBlockStart}
                </label>
                <select
                  id={`lb-s-${i}`}
                  className="field"
                  value={b.start}
                  disabled={!canEdit}
                  onChange={(e) => update(i, { start: Number(e.target.value) })}
                >
                  {hourOpts.slice(0, -1).map((h) => (
                    <option key={h} value={h}>
                      {hh(h)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label className="label" htmlFor={`lb-e-${i}`}>
                  {t.lbBlockEnd}
                </label>
                <select
                  id={`lb-e-${i}`}
                  className="field"
                  value={b.end}
                  disabled={!canEdit}
                  onChange={(e) => update(i, { end: Number(e.target.value) })}
                >
                  {hourOpts.slice(1).map((h) => (
                    <option key={h} value={h}>
                      {hh(h)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label className="label" htmlFor={`lb-p-${i}`}>
                  {t.lbPickPerson}
                </label>
                <select
                  id={`lb-p-${i}`}
                  className="field"
                  value={b.staffId}
                  disabled={!canEdit}
                  onChange={(e) => update(i, { staffId: e.target.value })}
                >
                  <option value="">{t.lbPickPerson}</option>
                  {d.staff
                    .filter((p) => roleOf(p.id) === b.roleId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.display_name}
                      </option>
                    ))}
                </select>
              </div>
              {canEdit ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  aria-label={t.lbRemoveBlock}
                  onClick={() => setBlocks(blocks.filter((_, j) => j !== i))}
                >
                  ✕
                </button>
              ) : null}
            </div>
          ))}
          {canEdit ? (
            <div className="actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() =>
                  setBlocks([
                    ...blocks,
                    {
                      key: `add:${Date.now()}`,
                      roleId: d.rules[0]!.roleId,
                      start: s.openHour,
                      end: Math.min(s.closeHour, s.openHour + s.minShiftHours),
                      staffId: '',
                    },
                  ])
                }
              >
                {t.lbAddBlock}
              </button>
              <button type="button" className="btn btn-secondary" onClick={onRecalc}>
                {t.lbRecalc}
              </button>
              <AsyncButton onClick={onSave}>{t.lbSaveDay}</AsyncButton>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

function SettingsCard({
  ctx,
  storeId,
  settings,
  onSaved,
  fail,
}: {
  ctx: PageContext;
  storeId: string;
  settings: LabourSettings;
  onSaved: () => void;
  fail: (code?: string) => void;
}) {
  const { t } = useI18n();
  const [f, setF] = useState({
    weeks: String(settings.weeks),
    open: String(settings.openHour),
    close: String(clockOf(settings.closeHour)),
    min: String(settings.minShiftHours),
    max: String(settings.maxShiftHours),
    closed: settings.closedDays,
  });
  const save = async () => {
    const r = await ctx.client.rpc('save_labour_settings', {
      p: {
        store_id: storeId,
        weeks: Number(f.weeks),
        open_hour: Number(f.open),
        // a closing time at or before opening is the next morning (open 17, close 2 → 26)
        close_hour: closeFromInput(Number(f.open), Number(f.close)),
        min_shift_hours: Number(f.min),
        max_shift_hours: Number(f.max),
        closed_days: f.closed,
      },
    });
    if (r.error) return fail(r.error.code);
    onSaved();
  };
  const field = (id: string, label: string, key: 'weeks' | 'open' | 'close' | 'min' | 'max') => (
    <div className="form-row">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="field tabular"
        inputMode="numeric"
        value={f[key]}
        onChange={(e) => setF({ ...f, [key]: e.target.value })}
      />
    </div>
  );
  return (
    <section className="card admin-card" aria-label={t.lbSettings}>
      <h2>{t.lbSettings}</h2>
      <div className="filters">
        {field('lb-weeks', t.lbWeeks, 'weeks')}
        {field('lb-open', t.lbOpen, 'open')}
        {field('lb-close', t.lbClose, 'close')}
        {field('lb-min', t.lbMinShift, 'min')}
        {field('lb-max', t.lbMaxShift, 'max')}
      </div>
      <p className="muted">{t.lbCloseHint}</p>
      <fieldset className="form-row">
        <legend className="label">{t.lbClosedDays}</legend>
        {[1, 2, 3, 4, 5, 6, 7].map((n) => (
          <label key={n} className="check">
            <input
              type="checkbox"
              checked={f.closed.includes(n)}
              onChange={(e) =>
                setF({
                  ...f,
                  closed: e.target.checked
                    ? [...f.closed, n].sort()
                    : f.closed.filter((x) => x !== n),
                })
              }
            />{' '}
            {tx(t, `lbDow_${n}`)}
          </label>
        ))}
      </fieldset>
      <AsyncButton onClick={save}>{t.lbSaveSettings}</AsyncButton>
    </section>
  );
}

function RulesCard({
  ctx,
  storeId,
  rules,
  roles,
  roleName,
  onSaved,
  fail,
}: {
  ctx: PageContext;
  storeId: string;
  rules: StaffingRule[];
  roles: RoleRow[];
  roleName: (id: string) => string;
  onSaved: () => void;
  fail: (code?: string) => void;
}) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const blank = {
    roleId: roles.find((r) => r.built_in === 'waiter')?.id ?? roles[0]?.id ?? '',
    bills: '',
    sales: '',
    min: '0',
    max: '',
    cost: '',
  };
  const [f, setF] = useState(blank);
  const [bad, setBad] = useState(false);
  const save = async () => {
    setBad(false);
    const bills = wholeOrNull(f.bills);
    const min = wholeOrNull(f.min);
    const max = wholeOrNull(f.max);
    const sales = f.sales.trim() === '' ? null : parsePriceInput(f.sales);
    const cost = f.cost.trim() === '' ? null : parsePriceInput(f.cost);
    if (
      !f.roleId ||
      bills === 'bad' ||
      min === 'bad' ||
      max === 'bad' ||
      (f.sales.trim() !== '' && sales === null) ||
      (f.cost.trim() !== '' && cost === null) ||
      (bills === null && sales === null && !min)
    )
      return setBad(true);
    const r = await ctx.client.rpc('save_staffing_rule', {
      p: {
        store_id: storeId,
        role_id: f.roleId,
        bills_per_person: bills,
        sales_per_person: sales,
        min_people: min ?? 0,
        max_people: max,
        hourly_cost: cost,
      },
    });
    if (r.error) return r.error.code === '22023' ? setBad(true) : fail(r.error.code);
    setF(blank);
    onSaved();
  };
  const remove = async (id: string) => {
    const r = await ctx.client.rpc('delete_staffing_rule', { p_id: id });
    if (r.error) return fail(r.error.code);
    onSaved();
  };
  const text = (id: string, label: string, key: 'bills' | 'sales' | 'min' | 'max' | 'cost') => (
    <div className="form-row">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="field tabular"
        inputMode="decimal"
        value={f[key]}
        onChange={(e) => setF({ ...f, [key]: e.target.value })}
      />
    </div>
  );
  return (
    <section className="card admin-card" aria-label={t.lbRules}>
      <h2>{t.lbRules}</h2>
      <p className="muted">{t.lbRulesIntro}</p>
      {rules.length > 0 ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t.lbRole}</th>
                <th>{t.lbBillsPer}</th>
                <th>{t.lbSalesPer}</th>
                <th>{t.lbMinPeople}</th>
                <th>{t.lbMaxPeople}</th>
                <th>{t.lbHourlyCost}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id}>
                  <td>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() =>
                        setF({
                          roleId: r.roleId,
                          bills: r.billsPerPerson === null ? '' : String(r.billsPerPerson),
                          sales: r.salesPerPerson === null ? '' : priceInputValue(r.salesPerPerson),
                          min: String(r.minPeople),
                          max: r.maxPeople === null ? '' : String(r.maxPeople),
                          cost: r.hourlyCost === null ? '' : priceInputValue(r.hourlyCost),
                        })
                      }
                    >
                      {roleName(r.roleId)}
                    </button>
                  </td>
                  <td className="tabular">{r.billsPerPerson ?? '—'}</td>
                  <td className="tabular">
                    {r.salesPerPerson === null ? '—' : formatTHB(r.salesPerPerson, locale)}
                  </td>
                  <td className="tabular">{r.minPeople}</td>
                  <td className="tabular">{r.maxPeople ?? '—'}</td>
                  <td className="tabular">
                    {r.hourlyCost === null ? '—' : formatTHB(r.hourlyCost, locale)}
                  </td>
                  <td>
                    <AsyncButton variant="secondary" onClick={() => remove(r.id)}>
                      {t.lbDeleteRule}
                    </AsyncButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="filters">
        <div className="form-row">
          <label className="label" htmlFor="lb-role">
            {t.lbRole}
          </label>
          <select
            id="lb-role"
            className="field"
            value={f.roleId}
            onChange={(e) => setF({ ...f, roleId: e.target.value })}
          >
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {roleName(r.id)}
              </option>
            ))}
          </select>
        </div>
        {text('lb-bills', t.lbBillsPer, 'bills')}
        {text('lb-sales', t.lbSalesPer, 'sales')}
        {text('lb-minp', t.lbMinPeople, 'min')}
        {text('lb-maxp', t.lbMaxPeople, 'max')}
        {text('lb-cost', t.lbHourlyCost, 'cost')}
      </div>
      {bad ? <Notice kind="error">{t.lbRuleInvalid}</Notice> : null}
      <AsyncButton onClick={save}>{t.lbSaveRule}</AsyncButton>
    </section>
  );
}

/**
 * The cost per hour of each person (migration 114), used for labour from hours in the daily P&L; empty = the role's rate.
 * Only the owner / staff.manage see it; before the migration (no `labour_cost_setup`) the card is not shown.
 */
function StaffRatesCard({
  ctx,
  storeId,
  roleName,
  onSaved,
  fail,
}: {
  ctx: PageContext;
  storeId: string;
  roleName: (id: string) => string;
  onSaved: (name: string) => void;
  fail: (code?: string) => void;
}) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [bad, setBad] = useState<string | null>(null);
  const data = useRemote(async () => {
    const r = await ctx.client.rpc('labour_cost_setup', { p_store: storeId });
    return r.error ? null : parseLabourCostSetup(r.data);
  }, `rates:${storeId}`);
  const setup = data.data;
  if (!setup || !setup.canEdit || setup.staff.length === 0) return null;
  const save = async (staffId: string, name: string, current: number | null) => {
    setBad(null);
    const text = (typed[staffId] ?? (current === null ? '' : priceInputValue(current))).trim();
    const cost = text === '' ? null : parsePriceInput(text);
    if (text !== '' && cost === null) return setBad(staffId);
    const r = await ctx.client.rpc('save_staff_hourly_cost', {
      p: { store_id: storeId, staff_id: staffId, hourly_cost: cost },
    });
    if (r.error) return r.error.code === '22023' ? setBad(staffId) : fail(r.error.code);
    const rest = { ...typed };
    delete rest[staffId];
    setTyped(rest);
    data.reload();
    onSaved(name);
  };
  return (
    <section className="card admin-card" aria-label={t.lbRatesTitle}>
      <h2>{t.lbRatesTitle}</h2>
      <p className="muted">{t.lbRatesIntro}</p>
      {bad ? <Notice kind="error">{t.lbRatesInvalid}</Notice> : null}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t.lbRatesPerson}</th>
              <th>{t.lbRole}</th>
              <th>{t.lbRatesRole}</th>
              <th>{t.lbRatesOwn}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {setup.staff.map((p) => (
              <tr key={p.staffId}>
                <td>{p.name}</td>
                <td>{roleName(p.roleId)}</td>
                <td className="tabular">
                  {p.roleHourlyCost === null ? '—' : formatTHB(p.roleHourlyCost, locale)}
                </td>
                <td>
                  <input
                    className="field tabular"
                    inputMode="decimal"
                    aria-label={fmt(t.lbRatesOwnFor, { name: p.name })}
                    aria-invalid={bad === p.staffId}
                    value={
                      typed[p.staffId] ??
                      (p.hourlyCost === null ? '' : priceInputValue(p.hourlyCost))
                    }
                    onChange={(e) => setTyped({ ...typed, [p.staffId]: e.target.value })}
                  />
                </td>
                <td>
                  <AsyncButton
                    variant="secondary"
                    disabled={typed[p.staffId] === undefined}
                    onClick={() => save(p.staffId, p.name, p.hourlyCost)}
                  >
                    {t.lbRatesSave}
                  </AsyncButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
