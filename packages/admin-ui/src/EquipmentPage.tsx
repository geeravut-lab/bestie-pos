import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  EQUIPMENT_KINDS,
  MENU_IMAGE_MAX_BYTES,
  SERVICE_KINDS,
  bahtToSatang,
  costByEquipment,
  dueList,
  formatTHB,
  nextDueAfter,
  parseEquipmentView,
  underWarranty,
} from '@bestie/core';
import type { Equipment, EquipmentKind, EquipmentPlan, ServiceKind } from '@bestie/core';
import { fmt, formatDate, formatDateTime, useI18n } from '@bestie/i18n';
import { AsyncButton, Spinner, ScanButton } from '@bestie/ui';
import { Notice, useLiveSync } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { preparePicture } from './imagePrep';
import type { PreparedPicture } from './imagePrep';
import { tx } from './stockInput';
import { useRemote } from './useRemote';

type EqDraft = {
  id: string | null;
  name: string;
  kind: EquipmentKind;
  zone: string;
  brand: string;
  model: string;
  serial: string;
  boughtOn: string;
  warrantyUntil: string;
  vendor: string;
  fridgeId: string;
  note: string;
  active: boolean;
};
type PlanDraft = {
  equipmentId: string;
  task: string;
  every: string;
  unit: 'days' | 'months';
  firstDue: string;
};
type ServiceDraft = {
  clientId: string;
  equipmentId: string;
  planId: string;
  breakdownId: string;
  doneOn: string;
  kind: ServiceKind;
  doneBy: string;
  technician: string;
  cost: string;
  parts: string;
  note: string;
  photo: PreparedPicture | null;
};
type Panel =
  | { kind: 'edit'; equipmentId: string | null }
  | { kind: 'plan'; equipmentId: string }
  | { kind: 'service'; equipmentId: string };

const blankEq = (): EqDraft => ({
  id: null,
  name: '',
  kind: 'other',
  zone: '',
  brand: '',
  model: '',
  serial: '',
  boughtOn: '',
  warrantyUntil: '',
  vendor: '',
  fridgeId: '',
  note: '',
  active: true,
});
const eqDraft = (e: Equipment): EqDraft => ({
  id: e.id,
  name: e.name,
  kind: e.kind,
  zone: e.zone,
  brand: e.brand ?? '',
  model: e.model ?? '',
  serial: e.serial ?? '',
  boughtOn: e.boughtOn ?? '',
  warrantyUntil: e.warrantyUntil ?? '',
  vendor: e.vendor ?? '',
  fridgeId: e.fridgeId ?? '',
  note: e.note ?? '',
  active: e.active,
});

/** Equipment register, service plans, service records, breakdowns and the month's cost (module `equipment.maint`). */
export function EquipmentPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const moduleOn = ctx.isModuleOn ? ctx.isModuleOn('equipment.maint') : true;
  const [month, setMonth] = useState<string>('');
  const [panel, setPanel] = useState<Panel | null>(null);
  const [eq, setEq] = useState<EqDraft>(blankEq);
  const [plan, setPlan] = useState<PlanDraft | null>(null);
  const [sv, setSv] = useState<ServiceDraft | null>(null);
  const [report, setReport] = useState({ equipmentId: '', problem: '', urgent: false });
  const [reportId, setReportId] = useState(() => globalThis.crypto.randomUUID());
  const [bill, setBill] = useState<{ id: string; src: string } | null>(null);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success' | 'info'; text: string } | null>(null);

  const data = useRemote(async () => {
    if (!storeId) throw new Error('shop');
    const [r, staff, fridges] = await Promise.all([
      ctx.client.rpc('equipment_view', { p: { store_id: storeId, ...(month ? { month } : {}) } }),
      ctx.client
        .from('staff')
        .select('id, display_name')
        .eq('org_id', ctx.orgId)
        .eq('active', true),
      ctx.client.from('fridges').select('id, name').eq('store_id', storeId),
    ]);
    if (r.error) throw new Error('load');
    return {
      ...parseEquipmentView(r.data),
      staff: ((staff.data ?? []) as { id: string; display_name: string }[]).map((s) => ({
        id: s.id,
        name: s.display_name,
      })),
      fridges: (fridges.data ?? []) as { id: string; name: string }[],
    };
  }, `${storeId}:${month}`);
  const { reload } = data;
  useLiveSync(ctx.client, storeId ? [`store:${storeId}`] : [], reload);
  if (!storeId) return <Notice kind="error">{t.err_load_failed}</Notice>;
  const v = data.data;
  const today = v?.today ?? '';
  const nameOf = (id: string) => v?.equipment.find((e) => e.id === id)?.name ?? '';
  const money = (s: number) => formatTHB(s, locale);
  const fail = (code?: string) =>
    setMsg({
      kind: 'error',
      text:
        code === '42501'
          ? t.err_forbidden
          : code === '0A000'
            ? t.eqOff
            : code === '23505'
              ? t.eqNameTwice
              : code === '23514' || code === '22023'
                ? t.eqBad
                : t.err_save_failed,
    });

  const saveEq = async () => {
    if (!eq.name.trim()) return setMsg({ kind: 'error', text: t.eqBad });
    setMsg(null);
    const r = await ctx.client.rpc('save_equipment', {
      p: {
        store_id: storeId,
        ...(eq.id ? { id: eq.id } : {}),
        name: eq.name.trim(),
        kind: eq.kind,
        zone: eq.zone.trim(),
        brand: eq.brand.trim() || null,
        model: eq.model.trim() || null,
        serial: eq.serial.trim() || null,
        bought_on: eq.boughtOn || null,
        warranty_until: eq.warrantyUntil || null,
        vendor: eq.vendor.trim() || null,
        fridge_id: eq.fridgeId || null,
        note: eq.note.trim() || null,
        active: eq.active,
      },
    });
    if (r.error) return fail(r.error.code);
    setPanel(null);
    setMsg({ kind: 'success', text: t.eqSaved });
    reload();
  };

  const savePlan = async () => {
    if (!plan) return;
    const n = Number(plan.every);
    if (
      !plan.task.trim() ||
      !Number.isInteger(n) ||
      n < 1 ||
      n > (plan.unit === 'days' ? 3650 : 120)
    )
      return setMsg({ kind: 'error', text: t.eqBad });
    setMsg(null);
    const r = await ctx.client.rpc('save_equipment_plan', {
      p: {
        equipment_id: plan.equipmentId,
        task: plan.task.trim(),
        every_days: plan.unit === 'days' ? n : null,
        every_months: plan.unit === 'months' ? n : null,
        first_due: plan.firstDue || today,
      },
    });
    if (r.error) return fail(r.error.code);
    setPanel(null);
    setMsg({ kind: 'success', text: t.eqPlanSaved });
    reload();
  };

  const openService = (equipmentId: string, over: Partial<ServiceDraft> = {}) => {
    setSv({
      clientId: globalThis.crypto.randomUUID(),
      equipmentId,
      planId: '',
      breakdownId: '',
      doneOn: today,
      kind: 'planned',
      doneBy: '',
      technician: '',
      cost: '',
      parts: '',
      note: '',
      photo: null,
      ...over,
    });
    setPanel({ kind: 'service', equipmentId });
  };

  const saveService = async () => {
    if (!sv) return;
    const cost = sv.cost.trim() === '' ? 0 : bahtToSatang(sv.cost);
    if (cost === null || !sv.doneOn) return setMsg({ kind: 'error', text: t.eqBad });
    setMsg(null);
    const r = await ctx.client.rpc('record_equipment_service', {
      p: {
        client_id: sv.clientId,
        equipment_id: sv.equipmentId,
        plan_id: sv.planId || null,
        breakdown_id: sv.breakdownId || null,
        done_on: sv.doneOn,
        kind: sv.kind,
        done_by: sv.doneBy || null,
        technician: sv.technician.trim() || null,
        cost,
        parts: sv.parts.trim() || null,
        note: sv.note.trim() || null,
        ...(sv.photo ? { photo: { mime: sv.photo.mime, data: sv.photo.base64 } } : {}),
      },
    });
    if (r.error) return fail(r.error.code);
    setPanel(null);
    setSv(null);
    setMsg({ kind: 'success', text: t.eqServiceSaved });
    reload();
  };

  const sendReport = async () => {
    if (!report.equipmentId || report.problem.trim().length < 3)
      return setMsg({ kind: 'error', text: t.eqReportNeed });
    setMsg(null);
    const r = await ctx.client.rpc('report_breakdown', {
      p: {
        client_id: reportId,
        equipment_id: report.equipmentId,
        problem: report.problem.trim(),
        urgent: report.urgent,
      },
    });
    if (r.error) return fail(r.error.code);
    setReport({ equipmentId: '', problem: '', urgent: false });
    setReportId(globalThis.crypto.randomUUID());
    setMsg({ kind: 'success', text: t.eqReported });
    reload();
  };

  const moveBreakdown = (id: string, status: 'in_repair' | 'fixed') => async () => {
    setMsg(null);
    const r = await ctx.client.rpc('set_breakdown_status', { p: { id, status } });
    if (r.error) return fail(r.error.code);
    reload();
  };

  const post = async () => {
    setMsg(null);
    const r = await ctx.client.rpc('post_maintenance_expense', {
      p: { store_id: storeId, month: v?.month },
    });
    if (r.error) return fail(r.error.code);
    const d = (r.data ?? {}) as { amount?: number };
    setMsg({ kind: 'success', text: fmt(t.eqPosted, { amount: money(Number(d.amount ?? 0)) }) });
    reload();
  };

  const showBill = (id: string) => async () => {
    const r = await ctx.client.rpc('equipment_service_photo', { p_service: id });
    const d = r.data as { mime?: string; data?: string } | null;
    if (r.error || !d?.data) return setMsg({ kind: 'error', text: t.fsPhotoGone });
    setBill({ id, src: `data:${d.mime ?? 'image/jpeg'};base64,${d.data}` });
  };

  const field = (id: string, label: string, el: ReactNode) => (
    <div className="form-row">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {el}
    </div>
  );
  const text = (id: string, label: string, value: string, set: (x: string) => void, max = 80) =>
    field(
      id,
      label,
      <input
        id={id}
        className="field"
        maxLength={max}
        value={value}
        onChange={(e) => set(e.target.value)}
      />,
    );
  const date = (id: string, label: string, value: string, set: (x: string) => void) =>
    field(
      id,
      label,
      <input
        id={id}
        className="field"
        type="date"
        value={value}
        onChange={(e) => set(e.target.value)}
      />,
    );

  const eqForm = (
    <form
      className="auth-form stock-panel"
      onSubmit={(e) => e.preventDefault()}
      aria-label={eq.id ? t.eqEdit : t.eqAdd}
    >
      {text('eq-name', t.eqName, eq.name, (x) => setEq({ ...eq, name: x }))}
      {field(
        'eq-kind',
        t.eqKind,
        <select
          id="eq-kind"
          className="field"
          value={eq.kind}
          onChange={(e) => setEq({ ...eq, kind: e.target.value as EquipmentKind })}
        >
          {EQUIPMENT_KINDS.map((k) => (
            <option key={k} value={k}>
              {tx(t, `eqKind_${k}`)}
            </option>
          ))}
        </select>,
      )}
      {text('eq-zone', t.eqZone, eq.zone, (x) => setEq({ ...eq, zone: x }), 40)}
      {text('eq-brand', t.eqBrand, eq.brand, (x) => setEq({ ...eq, brand: x }), 60)}
      {text('eq-model', t.eqModel, eq.model, (x) => setEq({ ...eq, model: x }), 60)}
      {field(
        'eq-serial',
        t.eqSerial,
        <div className="scan-row">
          <input
            id="eq-serial"
            className="field"
            maxLength={60}
            value={eq.serial}
            onChange={(e) => setEq({ ...eq, serial: e.target.value })}
          />
          <ScanButton
            field={t.eqSerial}
            onCode={(c) => setEq((q) => ({ ...q, serial: c.slice(0, 60) }))}
          />
        </div>,
      )}
      {date('eq-bought', t.eqBought, eq.boughtOn, (x) => setEq({ ...eq, boughtOn: x }))}
      {date('eq-warranty', t.eqWarranty, eq.warrantyUntil, (x) =>
        setEq({ ...eq, warrantyUntil: x }),
      )}
      {text('eq-vendor', t.eqVendor, eq.vendor, (x) => setEq({ ...eq, vendor: x }), 200)}
      {(v?.fridges.length ?? 0) > 0
        ? field(
            'eq-fridge',
            t.eqFridge,
            <select
              id="eq-fridge"
              className="field"
              value={eq.fridgeId}
              onChange={(e) => setEq({ ...eq, fridgeId: e.target.value })}
            >
              <option value="">{t.eqFridgeNone}</option>
              {v?.fridges.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>,
          )
        : null}
      {text('eq-note', t.eqNote, eq.note, (x) => setEq({ ...eq, note: x }), 300)}
      <label className="check">
        <input
          type="checkbox"
          checked={eq.active}
          onChange={(e) => setEq({ ...eq, active: e.target.checked })}
        />{' '}
        {t.eqActive}
      </label>
      <div className="actions">
        <AsyncButton type="submit" onClick={saveEq}>
          {t.eqSave}
        </AsyncButton>
        <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
          {t.menuCancel}
        </button>
      </div>
    </form>
  );

  const planForm = (e: Equipment) =>
    plan ? (
      <form
        className="auth-form stock-panel"
        onSubmit={(x) => x.preventDefault()}
        aria-label={t.eqPlanAdd}
      >
        {text(
          `eqp-task-${e.id}`,
          t.eqPlanTask,
          plan.task,
          (x) => setPlan({ ...plan, task: x }),
          120,
        )}
        {field(
          `eqp-every-${e.id}`,
          t.eqPlanEvery,
          <input
            id={`eqp-every-${e.id}`}
            className="field"
            type="number"
            min={1}
            value={plan.every}
            onChange={(x) => setPlan({ ...plan, every: x.target.value })}
          />,
        )}
        {field(
          `eqp-unit-${e.id}`,
          t.eqPlanUnit,
          <select
            id={`eqp-unit-${e.id}`}
            className="field"
            value={plan.unit}
            onChange={(x) => setPlan({ ...plan, unit: x.target.value as 'days' | 'months' })}
          >
            <option value="days">{t.eqPlanDays}</option>
            <option value="months">{t.eqPlanMonths}</option>
          </select>,
        )}
        {date(`eqp-first-${e.id}`, t.eqPlanFirst, plan.firstDue, (x) =>
          setPlan({ ...plan, firstDue: x }),
        )}
        <div className="actions">
          <AsyncButton type="submit" onClick={savePlan}>
            {t.eqPlanSave}
          </AsyncButton>
          <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
            {t.menuCancel}
          </button>
        </div>
      </form>
    ) : null;

  const serviceForm = (e: Equipment) => {
    if (!sv) return null;
    const pl = e.plans.find((p) => p.id === sv.planId);
    const openBd =
      v?.breakdowns.filter((b) => b.equipmentId === e.id && b.status !== 'fixed') ?? [];
    return (
      <form
        className="auth-form stock-panel"
        onSubmit={(x) => x.preventDefault()}
        aria-label={t.eqServiceAdd}
      >
        {date(`eqs-on-${e.id}`, t.eqServiceDate, sv.doneOn, (x) => setSv({ ...sv, doneOn: x }))}
        {field(
          `eqs-kind-${e.id}`,
          t.eqServiceKind,
          <select
            id={`eqs-kind-${e.id}`}
            className="field"
            value={sv.kind}
            onChange={(x) => setSv({ ...sv, kind: x.target.value as ServiceKind })}
          >
            {SERVICE_KINDS.map((k) => (
              <option key={k} value={k}>
                {tx(t, `eqService_${k}`)}
              </option>
            ))}
          </select>,
        )}
        {e.plans.length > 0
          ? field(
              `eqs-plan-${e.id}`,
              t.eqServicePlan,
              <select
                id={`eqs-plan-${e.id}`}
                className="field"
                value={sv.planId}
                onChange={(x) => setSv({ ...sv, planId: x.target.value })}
              >
                <option value="">{t.eqServiceNoPlan}</option>
                {e.plans
                  .filter((p) => p.active)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.task}
                    </option>
                  ))}
              </select>,
            )
          : null}
        {pl && sv.doneOn ? (
          <p className="muted">
            {fmt(t.eqNextDuePreview, { date: formatDate(lang, nextDueAfter(pl, sv.doneOn)) })}
          </p>
        ) : null}
        {openBd.length > 0
          ? field(
              `eqs-bd-${e.id}`,
              t.eqServiceBreakdown,
              <select
                id={`eqs-bd-${e.id}`}
                className="field"
                value={sv.breakdownId}
                onChange={(x) => setSv({ ...sv, breakdownId: x.target.value })}
              >
                <option value="">{t.eqServiceNoBreakdown}</option>
                {openBd.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.problem}
                  </option>
                ))}
              </select>,
            )
          : null}
        {field(
          `eqs-by-${e.id}`,
          t.eqServiceBy,
          <select
            id={`eqs-by-${e.id}`}
            className="field"
            value={sv.doneBy}
            onChange={(x) => setSv({ ...sv, doneBy: x.target.value })}
          >
            <option value="">{t.eqServiceByNone}</option>
            {v?.staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>,
        )}
        {text(
          `eqs-tech-${e.id}`,
          t.eqServiceTech,
          sv.technician,
          (x) => setSv({ ...sv, technician: x }),
          120,
        )}
        {field(
          `eqs-cost-${e.id}`,
          t.eqServiceCost,
          <input
            id={`eqs-cost-${e.id}`}
            className="field"
            inputMode="decimal"
            value={sv.cost}
            onChange={(x) => setSv({ ...sv, cost: x.target.value })}
          />,
        )}
        {text(
          `eqs-parts-${e.id}`,
          t.eqServiceParts,
          sv.parts,
          (x) => setSv({ ...sv, parts: x }),
          200,
        )}
        {text(`eqs-note-${e.id}`, t.eqNote, sv.note, (x) => setSv({ ...sv, note: x }), 500)}
        {field(
          `eqs-photo-${e.id}`,
          t.eqServicePhoto,
          <input
            id={`eqs-photo-${e.id}`}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="field"
            onChange={(x) => {
              const file = x.target.files?.[0];
              if (!file) return;
              preparePicture(file, { maxSide: 1600, maxBytes: MENU_IMAGE_MAX_BYTES }).then(
                (photo) => setSv((s) => (s ? { ...s, photo } : s)),
                () => setMsg({ kind: 'error', text: t.fsPhotoBad }),
              );
            }}
          />,
        )}
        {sv.photo ? (
          <p className="muted">
            {fmt(t.fsPhotoReady, { kb: String(Math.round(sv.photo.bytes / 1024)) })}
          </p>
        ) : null}
        <div className="actions">
          <AsyncButton type="submit" onClick={saveService}>
            {t.eqServiceSave}
          </AsyncButton>
          <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
            {t.menuCancel}
          </button>
        </div>
      </form>
    );
  };

  const due = v ? dueList(v.equipment, today) : [];
  const active = v?.equipment.filter((e) => e.active) ?? [];
  const planLine = (p: EquipmentPlan) =>
    fmt(p.everyDays !== null ? t.eqEveryDays : t.eqEveryMonths, {
      n: p.everyDays ?? p.everyMonths ?? 0,
    });

  return (
    <div className="admin-page">
      <h1>{t.eqTitle}</h1>
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/food-safety')}
        >
          {t.fsLink}
        </button>
      </div>
      <Notice kind="info">{t.eqIntro}</Notice>
      {!moduleOn ? <Notice kind="info">{t.eqOff}</Notice> : null}
      {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}

      {moduleOn && active.length > 0 ? (
        <form
          className="card admin-card auth-form"
          onSubmit={(e) => e.preventDefault()}
          aria-label={t.eqReport}
        >
          <h2>{t.eqReport}</h2>
          {field(
            'eqr-eq',
            t.eqReportWhich,
            <select
              id="eqr-eq"
              className="field"
              value={report.equipmentId}
              onChange={(e) => setReport({ ...report, equipmentId: e.target.value })}
            >
              <option value="">{t.eqReportPick}</option>
              {active.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.zone ? `${e.name} · ${e.zone}` : e.name}
                </option>
              ))}
            </select>,
          )}
          {text(
            'eqr-problem',
            t.eqReportProblem,
            report.problem,
            (x) => setReport({ ...report, problem: x }),
            300,
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={report.urgent}
              onChange={(e) => setReport({ ...report, urgent: e.target.checked })}
            />{' '}
            {t.eqReportUrgent}
          </label>
          <div className="actions">
            <AsyncButton type="submit" onClick={sendReport}>
              {t.eqReportSend}
            </AsyncButton>
          </div>
        </form>
      ) : null}

      <section className="card admin-card" aria-label={t.eqBreakdowns}>
        <h2>{t.eqBreakdowns}</h2>
        {v && v.breakdowns.length === 0 ? <p className="muted">{t.eqNoBreakdowns}</p> : null}
        <ul className="member-list">
          {(v?.breakdowns ?? []).map((b) => (
            <li key={b.id} className="member-row">
              <div className="member-head">
                <strong>{nameOf(b.equipmentId)}</strong>
                {b.urgent ? <span className="badge badge-warn">{t.eqUrgent}</span> : null}
                <span className="badge">{tx(t, `eqStatus_${b.status}`)}</span>
              </div>
              <p>{b.problem}</p>
              <p className="muted">
                {fmt(t.eqReportedBy, { by: b.by ?? '', time: formatDateTime(lang, b.reportedAt) })}
                {b.statusNote ? ` · ${b.statusNote}` : ''}
              </p>
              {v?.canManage && b.status !== 'fixed' ? (
                <div className="actions">
                  {b.status === 'open' ? (
                    <AsyncButton variant="secondary" onClick={moveBreakdown(b.id, 'in_repair')}>
                      {t.eqInRepair}
                    </AsyncButton>
                  ) : null}
                  <AsyncButton
                    variant="secondary"
                    onClick={async () =>
                      openService(b.equipmentId, { kind: 'repair', breakdownId: b.id })
                    }
                  >
                    {t.eqRecordRepair}
                  </AsyncButton>
                  <AsyncButton variant="secondary" onClick={moveBreakdown(b.id, 'fixed')}>
                    {t.eqFixed}
                  </AsyncButton>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="card admin-card" aria-label={t.eqDue}>
        <h2>{t.eqDue}</h2>
        {v && due.length === 0 ? <p className="muted">{t.eqNothingDue}</p> : null}
        <ul className="member-list">
          {due.map((r) => (
            <li key={r.plan.id} className="member-row">
              <div className="member-head">
                <strong>{r.equipment.name}</strong>
                <span>{r.plan.task}</span>
                <span className={r.state === 'overdue' ? 'badge badge-warn' : 'badge'}>
                  {tx(t, `eqPlan_${r.state}`)}
                </span>
              </div>
              <p className="muted">
                {fmt(t.eqNextDue, { date: formatDate(lang, r.plan.nextDue) })}
              </p>
              {v?.canManage && moduleOn ? (
                <div className="actions">
                  <AsyncButton
                    variant="secondary"
                    onClick={async () =>
                      openService(r.equipment.id, { planId: r.plan.id, kind: 'planned' })
                    }
                  >
                    {t.eqRecordDone}
                  </AsyncButton>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="card admin-card" aria-label={t.eqRegister}>
        <h2>{t.eqRegister}</h2>
        {v?.canManage && moduleOn ? (
          <div className="actions">
            <AsyncButton
              variant="secondary"
              onClick={async () => {
                setEq(blankEq());
                setPanel({ kind: 'edit', equipmentId: null });
              }}
            >
              {t.eqAdd}
            </AsyncButton>
          </div>
        ) : null}
        {panel?.kind === 'edit' && panel.equipmentId === null ? eqForm : null}
        {v && v.equipment.length === 0 ? <p className="muted">{t.eqNone}</p> : null}
        <ul className="member-list">
          {(v?.equipment ?? []).map((e) => {
            const here = panel?.equipmentId === e.id ? panel : null;
            const warranty = underWarranty(e, today);
            return (
              <li key={e.id} className={`member-row${here ? ' stock-active' : ''}`}>
                <div className="member-head">
                  <strong>{e.name}</strong>
                  <span className="muted">{tx(t, `eqKind_${e.kind}`)}</span>
                  {e.zone ? <span className="badge">{e.zone}</span> : null}
                  {!e.active ? <span className="muted">{t.eqInactive}</span> : null}
                  {warranty === true ? <span className="badge">{t.eqUnderWarranty}</span> : null}
                </div>
                <p className="muted">
                  {[e.brand, e.model, e.serial ? fmt(t.eqSerialShort, { serial: e.serial }) : null]
                    .filter(Boolean)
                    .join(' · ')}
                  {e.warrantyUntil
                    ? ` · ${fmt(t.eqWarrantyUntil, { date: formatDate(lang, e.warrantyUntil) })}`
                    : ''}
                  {e.fridge ? ` · ${fmt(t.eqLinkedFridge, { name: e.fridge })}` : ''}
                </p>
                {e.vendor ? (
                  <p className="muted">{fmt(t.eqVendorLine, { vendor: e.vendor })}</p>
                ) : null}
                {e.plans.length > 0 ? (
                  <ul className="plain-list">
                    {e.plans.map((p) => (
                      <li key={p.id} className={p.active ? undefined : 'muted'}>
                        {p.task} · {planLine(p)} ·{' '}
                        {fmt(t.eqNextDue, { date: formatDate(lang, p.nextDue) })}
                        {p.lastDone
                          ? ` · ${fmt(t.eqLastDone, { date: formatDate(lang, p.lastDone) })}`
                          : ''}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {v?.canManage && moduleOn ? (
                  <div className="actions">
                    <AsyncButton
                      variant="secondary"
                      onClick={async () => {
                        setEq(eqDraft(e));
                        setPanel({ kind: 'edit', equipmentId: e.id });
                      }}
                    >
                      {t.eqEdit}
                    </AsyncButton>
                    <AsyncButton
                      variant="secondary"
                      onClick={async () => {
                        setPlan({
                          equipmentId: e.id,
                          task: '',
                          every: '30',
                          unit: 'days',
                          firstDue: today,
                        });
                        setPanel({ kind: 'plan', equipmentId: e.id });
                      }}
                    >
                      {t.eqPlanAdd}
                    </AsyncButton>
                    <AsyncButton variant="secondary" onClick={async () => openService(e.id)}>
                      {t.eqServiceAdd}
                    </AsyncButton>
                  </div>
                ) : null}
                {here?.kind === 'edit' ? eqForm : null}
                {here?.kind === 'plan' ? planForm(e) : null}
                {here?.kind === 'service' ? serviceForm(e) : null}
              </li>
            );
          })}
        </ul>
      </section>

      {v?.services && v.cost ? (
        <section className="card admin-card" aria-label={t.eqCost}>
          <h2>{t.eqCost}</h2>
          <div className="form-row">
            <label className="label" htmlFor="eq-month">
              {t.eqMonth}
            </label>
            <input
              id="eq-month"
              className="field"
              type="month"
              value={month || v.month}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
            />
          </div>
          <p>
            {fmt(t.eqCostLine, {
              total: money(v.cost.total),
              posted: money(v.cost.posted),
              unposted: money(v.cost.unposted),
            })}
          </p>
          {v.services.length === 0 ? <p className="muted">{t.eqNoServices}</p> : null}
          {v.services.length > 0 ? (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t.eqColDate}</th>
                    <th>{t.eqColEquipment}</th>
                    <th>{t.eqColKind}</th>
                    <th>{t.eqColBy}</th>
                    <th>{t.eqColCost}</th>
                    <th>{t.eqColPosted}</th>
                  </tr>
                </thead>
                <tbody>
                  {v.services.map((s) => (
                    <tr key={s.id}>
                      <td>{formatDate(lang, s.doneOn)}</td>
                      <td>
                        {nameOf(s.equipmentId)}
                        {s.parts ? ` · ${s.parts}` : ''}
                        {s.hasPhoto ? (
                          <>
                            {' '}
                            <AsyncButton variant="secondary" onClick={showBill(s.id)}>
                              {t.eqShowBill}
                            </AsyncButton>
                          </>
                        ) : null}
                      </td>
                      <td>{tx(t, `eqService_${s.kind}`)}</td>
                      <td>{s.technician ?? s.by ?? ''}</td>
                      <td className="tabular">{money(s.cost)}</td>
                      <td>{s.posted ? t.eqPostedYes : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {v.services.length > 0 ? (
            <ul className="plain-list">
              {costByEquipment(v.services).map((c) => (
                <li key={c.equipmentId}>
                  {fmt(t.eqCostPer, {
                    name: nameOf(c.equipmentId),
                    amount: money(c.cost),
                    n: c.count,
                  })}
                </li>
              ))}
            </ul>
          ) : null}
          {bill ? (
            <figure className="card">
              <img src={bill.src} alt={t.eqBillAlt} className="fs-photo" />
              <button type="button" className="btn btn-secondary" onClick={() => setBill(null)}>
                {t.fsPhotoClose}
              </button>
            </figure>
          ) : null}
          {v.canPost && v.cost.unposted > 0 && moduleOn ? (
            <div className="actions">
              <AsyncButton onClick={post}>
                {fmt(t.eqPost, { amount: money(v.cost.unposted) })}
              </AsyncButton>
            </div>
          ) : null}
          <p className="muted">{t.eqPostHint}</p>
        </section>
      ) : null}
    </div>
  );
}
