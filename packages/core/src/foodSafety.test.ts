import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FS_ACTIONS,
  FS_PRESETS,
  answerPasses,
  answerPayload,
  bangkokTime,
  formatValueTenths,
  fsLabel,
  fsOfflineOk,
  fsSentLater,
  parseFsLog,
  parseValueTenths,
  runProblems,
  slotsOnDay,
} from './foodSafety';
import type { FsItem } from './foodSafety';
import { MODULE_BY_ID, PLAN_RANK } from './modules/registry';

const item = (over: Partial<FsItem>): FsItem => ({
  id: 'i1',
  kind: 'yesno',
  label: 'x',
  labelEn: null,
  unit: null,
  minV: null,
  maxV: null,
  critical: false,
  ...over,
});
const core = item({ id: 'core', kind: 'number', unit: 'c', minV: 750, critical: true });
const fridge = item({ id: 'fr', kind: 'number', unit: 'c', maxV: 50 });
const chlorine = item({ id: 'cl', kind: 'number', unit: 'ppm', minV: 500, maxV: 1000 });

describe('numbers in tenths', () => {
  it('reads what a person types', () => {
    expect(parseValueTenths('75')).toBe(750);
    expect(parseValueTenths('-18.5')).toBe(-185);
    expect(parseValueTenths('4,5')).toBe(45);
    expect(parseValueTenths(' 82 °C ')).toBe(820);
    expect(parseValueTenths('100 ppm')).toBe(1000);
    expect(parseValueTenths('0.05')).toBeNull();
    expect(parseValueTenths('abc')).toBeNull();
    expect(parseValueTenths('')).toBeNull();
    expect(parseValueTenths('9999999')).toBeNull();
  });
  it('prints them with one decimal', () => {
    expect(formatValueTenths(750)).toBe('75.0');
    expect(formatValueTenths(-185)).toBe('-18.5');
    expect(formatValueTenths(5)).toBe('0.5');
  });
});

describe('answers', () => {
  it('pass or fail like the database', () => {
    expect(answerPasses(item({}), { yes: true })).toBe(true);
    expect(answerPasses(item({}), { yes: false })).toBe(false);
    expect(answerPasses(item({}), { yes: null })).toBeNull();
    expect(answerPasses(core, { value: '74.9' })).toBe(false);
    expect(answerPasses(core, { value: '75' })).toBe(true);
    expect(answerPasses(fridge, { value: '5.1' })).toBe(false);
    expect(answerPasses(fridge, { value: '-1' })).toBe(true);
    expect(answerPasses(chlorine, { value: '49' })).toBe(false);
    expect(answerPasses(chlorine, { value: '100' })).toBe(true);
    expect(answerPasses(chlorine, { value: '101' })).toBe(false);
    expect(answerPasses(item({ kind: 'text' }), { text: '  ' })).toBeNull();
    expect(answerPasses(item({ kind: 'photo' }), { photo: true })).toBe(true);
    expect(answerPasses(item({ kind: 'photo' }), undefined)).toBeNull();
  });
  it('a failed item needs an action and a note of 3 characters', () => {
    const items = [item({ id: 'a' }), core, item({ id: 't', kind: 'text' })];
    expect(runProblems(items, {})).toEqual({ missing: ['a', 'core', 't'], needAction: [] });
    expect(
      runProblems(items, { a: { yes: true }, core: { value: '60' }, t: { text: 'curry' } }),
    ).toEqual({ missing: [], needAction: ['core'] });
    expect(
      runProblems(items, {
        a: { yes: true },
        core: { value: '60', action: 'redo', actionNote: 'ok' },
        t: { text: 'curry' },
      }).needAction,
    ).toEqual(['core']);
    expect(
      runProblems(items, {
        a: { yes: true },
        core: { value: '60', action: 'redo', actionNote: 'cooked again to 80' },
        t: { text: 'curry' },
      }),
    ).toEqual({ missing: [], needAction: [] });
  });
  it('builds the payload the database checks', () => {
    expect(answerPayload(core, { value: '60', action: 'redo', actionNote: ' again ' })).toEqual({
      item_id: 'core',
      value_v: 600,
      action: 'redo',
      action_note: 'again',
    });
    expect(answerPayload(core, { value: '80', action: 'redo', actionNote: 'x' })).toEqual({
      item_id: 'core',
      value_v: 800,
    });
    expect(answerPayload(item({}), { yes: true })).toEqual({ item_id: 'i1', yes: true });
    expect(answerPayload(item({ kind: 'text' }), { text: ' Curry ' })).toEqual({
      item_id: 'i1',
      text: 'Curry',
    });
  });
});

describe('the record from the database', () => {
  const log = parseFsLog({
    templates: [
      {
        id: 't1',
        name: 'เปิดร้าน',
        name_en: 'Opening checks',
        schedule: 'opening',
        due_time: '10:00',
        grace_min: 30,
        role: 'any',
        preset: 'opening',
        active: true,
        can_fill: true,
        items: [
          { id: 'i1', kind: 'number', label: 'fridge', unit: 'c', max_v: 50, critical: true },
        ],
      },
      { id: '', name: 'broken' },
    ],
    slots: [
      {
        template_id: 't1',
        slot_at: '2026-12-04T03:00:00+00:00',
        due_by: '2026-12-04T03:30:00+00:00',
        status: 'done',
        run_id: 'r1',
      },
      { template_id: 't1', slot_at: '2026-12-03T03:00:00+00:00', status: 'missed' },
      { template_id: 't1', slot_at: '2026-12-04T17:30:00+00:00', status: 'weird' },
    ],
    runs: [
      {
        id: 'r1',
        template_id: 't1',
        name: 'เปิดร้าน',
        slot_at: '2026-12-04T03:00:00+00:00',
        at: '2026-12-04T03:05:00+00:00',
        on_time: true,
        failed: 1,
        critical_failed: 1,
        by: 'Cook',
        answers: [
          {
            id: 'a1',
            item_id: 'i1',
            kind: 'number',
            label: 'fridge',
            unit: 'c',
            max_v: 50,
            critical: true,
            value_v: 82,
            passed: false,
            action: 'moved',
            action_note: 'moved the fish',
            has_photo: true,
          },
        ],
      },
    ],
    can_manage: true,
    summary: {
      due: 2,
      on_time: 1,
      late: 0,
      missed: 1,
      open: 0,
      on_time_bps: 5000,
      failed: 1,
      critical_failed: 1,
    },
  });
  it('keeps what it knows and drops the rest', () => {
    expect(log.templates).toHaveLength(1);
    expect(log.templates[0]).toMatchObject({ schedule: 'opening', canFill: true, graceMin: 30 });
    expect(log.templates[0]!.items[0]).toMatchObject({
      kind: 'number',
      maxV: 50,
      minV: null,
      critical: true,
    });
    expect(log.slots.map((s) => s.status)).toEqual(['done', 'missed', 'upcoming']);
    expect(log.runs[0]!.answers[0]).toMatchObject({
      id: 'a1',
      itemId: 'i1',
      valueV: 82,
      passed: false,
      action: 'moved',
      hasPhoto: true,
    });
    expect(log.summary).toMatchObject({ onTimeBps: 5000, missed: 1 });
    expect(parseFsLog(null).summary.onTimeBps).toBeNull();
  });
  it('groups slots by the Bangkok day', () => {
    expect(slotsOnDay(log.slots, '2026-12-04').map((s) => s.status)).toEqual(['done']);
    expect(slotsOnDay(log.slots, '2026-12-05').map((s) => s.status)).toEqual(['upcoming']);
    expect(bangkokTime('2026-12-04T03:00:00+00:00')).toBe('10:00');
  });
  it('shows English names when there are some', () => {
    expect(fsLabel('เปิดร้าน', 'Opening checks', 'en')).toBe('Opening checks');
    expect(fsLabel('เปิดร้าน', null, 'en')).toBe('เปิดร้าน');
    expect(fsLabel('เปิดร้าน', 'Opening checks', 'th')).toBe('เปิดร้าน');
  });
});

describe('food.safety and equipment.maint in the database mirror the registry', () => {
  const dir = new URL('../../../supabase/migrations/', import.meta.url);
  const file = readdirSync(dir).find((f) => f.endsWith('_food_safety_maintenance.sql')) ?? '';
  const sql = readFileSync(new URL(file, dir), 'utf8');
  for (const id of ['food.safety', 'equipment.maint'] as const) {
    const marker = new RegExp(
      `-- registry:${id.replace('.', '\\.')} profiles=([a-z,]*) plan=([a-z,]+) depends=([a-z.]*)`,
    ).exec(sql);
    it(`${id}: off for every profile, no dependencies, same plans`, () => {
      expect(MODULE_BY_ID[id].defaultProfiles).toEqual([]);
      expect(marker![1]).toBe('');
      expect(MODULE_BY_ID[id].dependsOn).toEqual([]);
      expect(marker![3]).toBe('');
      const allowed = (Object.keys(PLAN_RANK) as (keyof typeof PLAN_RANK)[]).filter(
        (p) => PLAN_RANK[p] >= PLAN_RANK[MODULE_BY_ID[id].plan],
      );
      expect(marker![2]!.split(',').sort()).toEqual(allowed.sort());
      expect(sql).toContain(`module_killed('${id}')`);
    });
  }
  it('the module guard learns both ids', () => {
    expect(sql).toMatch(/'fridge\.log','food\.safety','equipment\.maint'/);
  });
  it('the ready-made checklists and the corrective actions are the same lists', () => {
    const presets = [...sql.matchAll(/\{"preset": "([a-z_]+)"/g)].map((m) => m[1]);
    expect(presets).toEqual([...FS_PRESETS]);
    const actions = /action in \(([^)]+)\)\),/
      .exec(sql)![1]!
      .match(/'([a-z_]+)'/g)!
      .map((x) => x.slice(1, -1));
    expect(actions).toEqual([...FS_ACTIONS]);
  });
});

describe('checks filled with no signal', () => {
  it('a checklist with a photo item needs signal; the others can be saved offline', () => {
    const tpls = parseFsLog({
      templates: [
        { id: 't', items: [{ id: 'a', kind: 'yesno', label: 'x' }] },
        {
          id: 'p',
          items: [
            { id: 'a', kind: 'yesno', label: 'x' },
            { id: 'b', kind: 'photo', label: 'y' },
          ],
        },
      ],
    }).templates;
    expect(fsOfflineOk(tpls[0]!)).toBe(true);
    expect(fsOfflineOk(tpls[1]!)).toBe(false);
  });

  it('reads when a run was filled and when it reached the server; says when it was sent later', () => {
    const run = parseFsLog({
      runs: [{ id: 'r', at: '2026-12-04T03:10:00Z', received_at: '2026-12-04T08:00:00Z' }],
    }).runs[0]!;
    expect(run.receivedAt).toBe('2026-12-04T08:00:00Z');
    expect(fsSentLater(run)).toBe(true);
    expect(fsSentLater({ at: run.at, receivedAt: '2026-12-04T03:12:00Z' })).toBe(false);
    // a database before migration 116 sends no arrival time
    expect(parseFsLog({ runs: [{ id: 'r', at: run.at }] }).runs[0]!.receivedAt).toBeNull();
    expect(fsSentLater({ at: run.at, receivedAt: null })).toBe(false);
  });
});
