import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { PageContext } from '@bestie/auth';
import { bangkokDate, parseFsLog } from '@bestie/core';
import { I18nProvider } from '@bestie/i18n';
import { fakeDb } from './fakeDb';
import { FoodSafetyPage, scheduleText } from './FoodSafetyPage';
import { dict } from '@bestie/i18n';

afterEach(cleanup);
const ctx = (client: unknown, over: Partial<PageContext> = {}): PageContext => ({
  path: '/food-safety',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['kds.use'],
  isOwner: false,
  isPlatformAdmin: false,
  ...over,
});
const wrap = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);
// a due time of today, 10:00 Bangkok
const today = bangkokDate(Date.now());
const slot = new Date(Date.parse(`${today}T03:00:00Z`)).toISOString();
const template = {
  id: 't1',
  name: 'Hot food',
  name_en: 'Hot food temperatures',
  schedule: 'every_hours',
  every_hours: 2,
  from_time: '11:00',
  to_time: '21:00',
  due_time: '10:00',
  grace_min: 30,
  role: 'kitchen',
  preset: 'hot_food',
  active: true,
  can_fill: true,
  items: [
    { id: 'i1', kind: 'yesno', label: 'Line clean', label_en: 'Line clean' },
    {
      id: 'i2',
      kind: 'number',
      label: 'Core',
      label_en: 'Core temperature',
      unit: 'c',
      min_v: 750,
      critical: true,
    },
  ],
};
const log = (over: Record<string, unknown> = {}) => ({
  templates: [template],
  slots: [{ template_id: 't1', slot_at: slot, due_by: slot, status: 'due', run_id: null }],
  runs: [
    {
      id: 'r0',
      template_id: 't1',
      name: 'Hot food',
      slot_at: null,
      at: slot,
      on_time: null,
      failed: 1,
      critical_failed: 1,
      by: 'Cook',
      answers: [
        {
          id: 'a1',
          item_id: 'i2',
          kind: 'number',
          label: 'Core',
          label_en: 'Core temperature',
          unit: 'c',
          min_v: 750,
          critical: true,
          value_v: 680,
          passed: false,
          action: 'redo',
          action_note: 'reheated to 80',
        },
      ],
    },
  ],
  can_manage: false,
  summary: {
    due: 3,
    on_time: 2,
    late: 0,
    missed: 1,
    open: 1,
    on_time_bps: 6667,
    failed: 1,
    critical_failed: 1,
  },
  ...over,
});
const db = (
  rpc: Record<string, { data?: unknown; error?: { code: string } | null }> = {},
  l = log(),
) =>
  fakeDb(
    { stores: [{ name: 'Island Kitchen' }] },
    { rpc: { food_safety_log: { data: l }, ...rpc } },
  );

describe('<FoodSafetyPage>', () => {
  it("shows today's due checks, the checklists and the record with the failed item and its action", async () => {
    wrap(<FoodSafetyPage ctx={ctx(db().client)} />);
    expect((await screen.findAllByText('Hot food temperatures')).length).toBeGreaterThan(0);
    // the due list and the record load separately: wait for each
    expect(await screen.findByText('Due now')).toBeTruthy();
    // the summary also appears on the printable record
    expect(
      (await screen.findAllByText(/3 due · 2 on time · 0 late · 1 missed · 1 failed items/)).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/67% on time/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/reheated to 80/).length).toBeGreaterThan(0);
    // the cook may not set checklists up
    expect(screen.queryByRole('button', { name: 'Add this checklist' })).toBeNull();
  });

  it('a failed item needs the corrective action and a note before it is sent', async () => {
    const d = db({ submit_food_safety_run: { data: { id: 'r1', failed: 1, critical_failed: 1 } } });
    wrap(<FoodSafetyPage ctx={ctx(d.client)} />);
    await screen.findByText('Due now');
    await userEvent.click(screen.getByRole('button', { name: 'Fill in' }));
    const form = screen.getByRole('form', { name: 'Hot food temperatures' });
    const submit = () =>
      userEvent.click(within(form).getByRole('button', { name: 'Save the checklist' }));
    await submit();
    expect(await screen.findByText('Answer every item first.')).toBeTruthy();
    await userEvent.click(within(form).getByRole('button', { name: 'Yes' }));
    await userEvent.type(within(form).getByLabelText('Allowed 75.0 °C or above'), '68');
    await submit();
    expect(
      await screen.findByText('A failed item needs the corrective action and a note.'),
    ).toBeTruthy();
    expect(d.rpcs.some((r) => r.fn === 'submit_food_safety_run')).toBe(false);
    await userEvent.selectOptions(within(form).getByLabelText('Corrective action'), 'redo');
    await userEvent.type(
      within(form).getByLabelText('What was done (at least 3 characters)'),
      'reheated to 82',
    );
    await submit();
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'submit_food_safety_run')).toBe(true));
    const call = d.rpcs.find((r) => r.fn === 'submit_food_safety_run')!.args as {
      p: {
        answers: Record<string, unknown>[];
        slot_at: string;
        template_id: string;
        client_id: string;
      };
    };
    expect(call.p.template_id).toBe('t1');
    expect(call.p.slot_at).toBe(slot);
    expect(typeof call.p.client_id).toBe('string');
    expect(call.p.answers).toEqual([
      { item_id: 'i1', yes: true },
      { item_id: 'i2', value_v: 680, action: 'redo', action_note: 'reheated to 82' },
    ]);
    expect(
      await screen.findByText('Saved. A critical item failed: the managers have been told.'),
    ).toBeTruthy();
  });

  it('a manager adds a ready-made checklist in one tap', async () => {
    const d = db({ add_food_safety_preset: { data: 't9' } }, log({ can_manage: true }));
    wrap(<FoodSafetyPage ctx={ctx(d.client, { permissions: ['report.view'] })} />);
    await screen.findByText('Due now');
    await userEvent.selectOptions(screen.getByLabelText('Ready-made checklist'), 'dishwashing');
    await userEvent.click(screen.getByRole('button', { name: 'Add this checklist' }));
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'add_food_safety_preset')).toBe(true));
    expect(d.rpcs.find((r) => r.fn === 'add_food_safety_preset')!.args).toEqual({
      p: { store_id: 's1', preset: 'dishwashing' },
    });
    expect(
      await screen.findByText('Added. Change its times and items to fit the shop.'),
    ).toBeTruthy();
  });

  it('a restricted checklist says so, and a manager can show its answers to everyone or keep them for managers', async () => {
    const d = db(
      { set_food_safety_restricted: { data: null } },
      log({ can_manage: true, templates: [{ ...template, restricted: true }] }),
    );
    wrap(<FoodSafetyPage ctx={ctx(d.client, { permissions: ['report.view'] })} />);
    expect((await screen.findAllByText('Answers for managers only')).length).toBeGreaterThan(0);
    await userEvent.click(
      screen.getByRole('button', { name: 'Show the answers to everyone in the shop' }),
    );
    await waitFor(() =>
      expect(d.rpcs.find((r) => r.fn === 'set_food_safety_restricted')?.args).toEqual({
        p_template: 't1',
        p_restricted: false,
      }),
    );
  });

  it('the cook sees no switch for who reads the answers', async () => {
    wrap(<FoodSafetyPage ctx={ctx(db().client)} />);
    await screen.findByText('Due now');
    expect(screen.queryByRole('button', { name: /Show the answers to/ })).toBeNull();
  });

  it('a manager makes a checklist with a number item in tenths', async () => {
    const d = db({ save_food_safety_template: { data: 't2' } }, log({ can_manage: true }));
    wrap(<FoodSafetyPage ctx={ctx(d.client, { permissions: ['report.view'] })} />);
    await screen.findByText('Due now');
    await userEvent.click(screen.getByRole('button', { name: 'New checklist' }));
    const form = screen.getByRole('form', { name: 'New checklist' });
    await userEvent.type(within(form).getByLabelText('Name'), 'Rinse');
    await userEvent.selectOptions(within(form).getByLabelText('Kind'), 'number');
    await userEvent.type(within(form).getByLabelText('Question'), 'Final rinse');
    await userEvent.type(within(form).getByLabelText('Lowest allowed (optional)'), '82');
    await userEvent.click(within(form).getByRole('button', { name: 'Save the checklist' }));
    await waitFor(() =>
      expect(d.rpcs.some((r) => r.fn === 'save_food_safety_template')).toBe(true),
    );
    const p = (
      d.rpcs.find((r) => r.fn === 'save_food_safety_template')!.args as {
        p: Record<string, unknown>;
      }
    ).p;
    expect(p).toMatchObject({
      store_id: 's1',
      name: 'Rinse',
      schedule: 'daily',
      due_time: '10:00',
      grace_min: 30,
    });
    expect(p.items).toEqual([
      {
        kind: 'number',
        label: 'Final rinse',
        label_en: null,
        unit: 'c',
        min_v: 820,
        max_v: null,
        critical: false,
      },
    ]);
  });

  it('describes when a checklist is due', () => {
    const base = parseFsLog({ templates: [template] }).templates[0]!;
    expect(scheduleText(dict.en, { ...base, fromTime: '10:00', toTime: '22:00' })).toBe(
      'Every 2 h 10:00–22:00',
    );
    expect(
      scheduleText(dict.en, { ...base, schedule: 'weekly', weekday: 1, dueTime: '09:00' }),
    ).toBe('Every Monday 09:00');
    expect(scheduleText(dict.en, { ...base, schedule: 'opening', dueTime: '10:00' })).toBe(
      'At opening 10:00',
    );
  });
});
