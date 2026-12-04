import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import type { OutboxEntry } from '@bestie/core';
import { bangkokDate } from '@bestie/core';
import type * as Offline from '@bestie/offline';
import { FoodSafetyPage } from './FoodSafetyPage';
import { fakeDb } from './fakeDb';

type OfflineModule = typeof Offline;

// the outbox is mocked: what matters here is what the screen hands to it, and what it shows of it
const net = vi.hoisted(() => ({
  online: true,
  entries: [] as OutboxEntry[],
  enqueue: vi.fn(async () => 'q1'),
  flush: vi.fn(async () => ({ sent: 0, pending: 0, dead: 0, blocked: false })),
  retryDead: vi.fn(async () => 1),
  discardDead: vi.fn(async () => undefined),
}));
vi.mock('@bestie/offline', async (orig) => ({
  ...(await orig<OfflineModule>()),
  useOnline: () => net.online,
  useOutboxEntries: () => net.entries,
  enqueue: net.enqueue,
  flush: net.flush,
  retryDead: net.retryDead,
  discardDead: net.discardDead,
  cachedRead: async <T,>(_k: string, load: () => Promise<T>) => ({
    data: await load(),
    stale: false,
  }),
}));

vi.mock('./imagePrep', () => ({
  preparePicture: async () => ({ mime: 'image/jpeg', base64: 'AAAA', bytes: 3 }),
}));

beforeEach(() => {
  net.online = true;
  net.entries = [];
  net.enqueue.mockClear();
  net.flush.mockClear();
  net.retryDead.mockClear();
  net.discardDead.mockClear();
});
afterEach(() => cleanup());

const ctx = (client: unknown): PageContext => ({
  path: '/food-safety',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['kds.use'],
  isOwner: false,
  isPlatformAdmin: false,
});
const today = bangkokDate(Date.now());
const slot = new Date(Date.parse(`${today}T03:00:00Z`)).toISOString();
const tpl = (items: Record<string, unknown>[]) => ({
  id: 't1',
  name: 'Walk-in',
  name_en: 'Walk-in check',
  schedule: 'daily',
  due_time: '10:00',
  grace_min: 30,
  role: 'kitchen',
  active: true,
  can_fill: true,
  items,
});
const yesno = { id: 'i1', kind: 'yesno', label: 'Door clean', label_en: 'Door clean' };
const photo = { id: 'i2', kind: 'photo', label: 'Photo', label_en: 'Photo of the shelf' };
const log = (items: Record<string, unknown>[], runs: unknown[] = []) => ({
  templates: [tpl(items)],
  slots: [{ template_id: 't1', slot_at: slot, due_by: slot, status: 'due', run_id: null }],
  runs,
  can_manage: false,
  summary: {},
});
const db = (l: unknown, rpc: Record<string, { data?: unknown; error?: unknown }> = {}) =>
  fakeDb(
    { stores: [{ name: 'Island Kitchen' }] },
    { rpc: { food_safety_log: { data: l }, ...rpc } },
  );
const mount = (c: PageContext) =>
  render(
    <I18nProvider initialLang="en">
      <FoodSafetyPage ctx={c} />
    </I18nProvider>,
  );
const fill = async () => {
  await screen.findByText('Due now');
  await userEvent.click(screen.getByRole('button', { name: 'Fill in' }));
  const form = screen.getByRole('form', { name: 'Walk-in check' });
  await userEvent.click(within(form).getByRole('button', { name: 'Yes' }));
  return form;
};
const save = (form: HTMLElement) =>
  userEvent.click(within(form).getByRole('button', { name: 'Save the checklist' }));
type Op = { kind: string; fn: string; args: { p: Record<string, unknown> } };
const queuedOp = () => (net.enqueue.mock.calls[0] as unknown[])[0] as Op;

describe('food-safety checks with no signal', () => {
  it('offline: the check goes into the outbox with its client id and the moment it was filled', async () => {
    net.online = false;
    const d = db(log([yesno]));
    mount(ctx(d.client));
    const before = Date.now();
    await save(await fill());
    await waitFor(() => expect(net.enqueue).toHaveBeenCalledTimes(1));
    const op = queuedOp();
    expect(op).toMatchObject({
      kind: 'rpc',
      fn: 'submit_food_safety_run',
      args: {
        p: {
          template_id: 't1',
          store_id: 's1',
          slot_at: slot,
          answers: [{ item_id: 'i1', yes: true }],
        },
      },
    });
    expect(typeof op.args.p.client_id).toBe('string');
    expect(Date.parse(String(op.args.p.filled_at))).toBeGreaterThanOrEqual(before - 1000);
    expect(d.rpcs.some((r) => r.fn === 'submit_food_safety_run')).toBe(false);
    expect(await screen.findByText(/Saved on this device \(filled at /)).toBeTruthy();
    expect(screen.getByText(/No signal\? A checklist can still be saved/)).toBeTruthy();
  });

  it('a checklist with a photo item needs signal: nothing is queued, the answers stay on the screen', async () => {
    net.online = false;
    mount(ctx(db(log([yesno, photo])).client));
    const form = await fill();
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'p.jpg', { type: 'image/jpeg' });
    await userEvent.upload(within(form).getByLabelText('Photo of the shelf'), file);
    expect(await within(form).findByText('Photo ready (0 KB)')).toBeTruthy();
    await save(form);
    expect(
      await screen.findByText(/This checklist has a photo item, so it needs signal/),
    ).toBeTruthy();
    expect(net.enqueue).not.toHaveBeenCalled();
    // still on the screen, answered
    expect(within(form).getByRole('button', { name: 'Yes' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('online with a photo: the photo is sent; if the signal drops it is not queued either', async () => {
    const lost = db(log([yesno, photo]), {
      submit_food_safety_run: { error: { code: '', message: 'Failed to fetch' } },
    });
    mount(ctx(lost.client));
    const form = await fill();
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'p.jpg', { type: 'image/jpeg' });
    await userEvent.upload(within(form).getByLabelText('Photo of the shelf'), file);
    await within(form).findByText('Photo ready (0 KB)');
    await save(form);
    expect(
      await screen.findByText(/This checklist has a photo item, so it needs signal/),
    ).toBeTruthy();
    const sent = (
      lost.rpcs.find((r) => r.fn === 'submit_food_safety_run')!.args as {
        p: { answers: Record<string, unknown>[] };
      }
    ).p;
    expect(sent.answers[1]).toEqual({ item_id: 'i2', photo: { mime: 'image/jpeg', data: 'AAAA' } });
    expect(net.enqueue).not.toHaveBeenCalled();
  });

  it('the signal drops while saving: the same check is queued; a refusal is shown, not queued', async () => {
    const lost = db(log([yesno]), {
      submit_food_safety_run: { error: { code: '', message: 'Failed to fetch' } },
    });
    mount(ctx(lost.client));
    await save(await fill());
    await waitFor(() => expect(net.enqueue).toHaveBeenCalledTimes(1));
    const sent = (
      lost.rpcs.find((r) => r.fn === 'submit_food_safety_run')!.args as {
        p: { client_id: string; filled_at?: string };
      }
    ).p;
    expect(queuedOp().args.p.client_id).toBe(sent.client_id);
    // an online save is timed by the server, never by the device
    expect(sent.filled_at).toBeUndefined();
    cleanup();

    const refused = db(log([yesno]), { submit_food_safety_run: { error: { code: '23505' } } });
    mount(ctx(refused.client));
    await save(await fill());
    expect(await screen.findByText('Somebody already filled this check.')).toBeTruthy();
    expect(net.enqueue).toHaveBeenCalledTimes(1);
  });

  it('lists the checks waiting to be sent; a refused one can be tried again or discarded; the due time says it is on the device', async () => {
    const entry = (id: string, status: 'pending' | 'dead', slotAt: string | null): OutboxEntry => ({
      id,
      op: {
        kind: 'rpc',
        fn: 'submit_food_safety_run',
        args: {
          p: { store_id: 's1', template_id: 't1', slot_at: slotAt, filled_at: slot, answers: [] },
        },
      },
      createdAt: Date.parse(slot),
      attempts: status === 'dead' ? 1 : 0,
      nextTryAt: 0,
      status,
    });
    net.entries = [
      entry('a', 'pending', slot),
      entry('b', 'dead', null),
      { ...entry('c', 'pending', null), op: { kind: 'rpc', fn: 'receive_batch', args: {} } },
      {
        ...entry('d', 'pending', null),
        op: { kind: 'rpc', fn: 'submit_food_safety_run', args: { p: { store_id: 's2' } } },
      },
    ];
    mount(ctx(db(log([yesno])).client));
    const list = await screen.findByRole('region', { name: 'Checks waiting to be sent' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('Waiting to send')).toBeTruthy();
    expect(within(list).getByText('Could not be sent')).toBeTruthy();
    expect(within(list).getAllByText(/Walk-in check · filled /)).toHaveLength(2);
    await waitFor(() => expect(net.flush).toHaveBeenCalled());
    // the due time filled on this device is not offered again
    const today_ = screen.getByRole('region', { name: 'Today' });
    expect(within(today_).getByText('Filled on this device · waiting to send')).toBeTruthy();
    expect(within(today_).queryByRole('button', { name: 'Fill in' })).toBeNull();
    await userEvent.click(within(list).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(net.retryDead).toHaveBeenCalledWith('b'));
    await userEvent.click(within(list).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(net.discardDead).toHaveBeenCalledWith('b'));
  });

  it('the record says when a check reached the system later than it was filled', async () => {
    const run = {
      id: 'r1',
      template_id: 't1',
      name: 'Walk-in',
      slot_at: slot,
      at: slot,
      received_at: new Date(Date.parse(slot) + 5 * 3_600_000).toISOString(),
      on_time: true,
      failed: 0,
      critical_failed: 0,
      by: 'Cook',
      answers: [],
    };
    mount(ctx(db(log([yesno], [run])).client));
    expect((await screen.findAllByText(/reached the system /)).length).toBeGreaterThan(0);
  });
});
