import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { PageContext } from '@bestie/auth';
import { I18nProvider } from '@bestie/i18n';
import { fakeDb } from './fakeDb';
import { FridgesPage } from './FridgesPage';

afterEach(cleanup);
const ctx = (client: unknown, over: Partial<PageContext> = {}): PageContext => ({
  path: '/fridges',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['stock.manage', 'report.view'],
  isOwner: false,
  isPlatformAdmin: false,
  ...over,
});
const wrap = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);
const log = {
  fridges: [
    {
      id: 'f1',
      name: 'Walk-in',
      kind: 'fridge',
      min_t: 0,
      max_t: 50,
      per_day: 2,
      active: true,
      key_hint: null,
      last: { temp_t: 80, at: '2026-12-04T02:00:00Z', out_of_range: true },
      open_alert: 'r9',
    },
  ],
  readings: [
    {
      id: 'r9',
      fridge_id: 'f1',
      temp_t: 80,
      source: 'manual',
      out_of_range: true,
      action: 'Door was open',
      at: '2026-12-04T02:00:00Z',
      by: 'Cashier',
      alerted: true,
    },
  ],
};
const db = (rpc: Record<string, { data?: unknown; error?: { code: string } | null }> = {}) =>
  fakeDb({ stores: [{ name: 'Island Kitchen' }] }, { rpc: { fridge_log: { data: log }, ...rpc } });

describe('<FridgesPage>', () => {
  it('shows each fridge with its range, last reading, the open alert and the log', async () => {
    const d = db();
    wrap(<FridgesPage ctx={ctx(d.client)} />);
    expect((await screen.findAllByText('Walk-in')).length).toBeGreaterThan(0);
    expect(screen.getByText('Allowed 0.0 to 5.0 °C')).toBeTruthy();
    expect(screen.getAllByRole('table').length).toBeGreaterThan(0);
    expect(screen.getByText('An alert nobody has acknowledged yet')).toBeTruthy();
    expect(screen.getAllByText('Door was open').length).toBeGreaterThan(0);
  });
  it('an out-of-range reading needs the corrective action before it is sent', async () => {
    const d = db({
      record_fridge_reading: { data: { id: 'r10', out_of_range: true, alerted: true } },
    });
    wrap(<FridgesPage ctx={ctx(d.client, { permissions: ['kds.use'] })} />);
    await screen.findByText('Allowed 0.0 to 5.0 °C');
    await userEvent.click(screen.getByRole('button', { name: 'Log the temperature' }));
    await userEvent.type(screen.getByLabelText('Temperature read (°C)'), '8.2');
    const form = screen.getByRole('form', { name: 'Log the temperature' });
    await userEvent.click(form.querySelector('button[type="submit"]') as HTMLButtonElement);
    expect(await screen.findByText('Out of range: write the corrective action.')).toBeTruthy();
    expect(d.rpcs.some((r) => r.fn === 'record_fridge_reading')).toBe(false);
    await userEvent.type(
      screen.getByLabelText('Corrective action (needed when out of range)'),
      'Moved the fish',
    );
    await userEvent.click(form.querySelector('button[type="submit"]') as HTMLButtonElement);
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'record_fridge_reading')).toBe(true));
    const call = d.rpcs.find((r) => r.fn === 'record_fridge_reading')!.args as {
      p: Record<string, unknown>;
    };
    expect(call.p).toMatchObject({ fridge_id: 'f1', temp_t: 82, action: 'Moved the fish' });
    expect(typeof call.p.client_id).toBe('string');
    expect(
      await screen.findByText('Logged. Out of range: the managers have been told.'),
    ).toBeTruthy();
  });
  it('kitchen staff log but do not acknowledge or set fridges up', async () => {
    const d = db();
    wrap(<FridgesPage ctx={ctx(d.client, { permissions: ['kds.use'] })} />);
    await screen.findByText('Allowed 0.0 to 5.0 °C');
    expect(screen.queryByRole('button', { name: 'Acknowledge the alert' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a fridge' })).toBeNull();
  });
  it('a manager acknowledges the alert', async () => {
    const d = db({ ack_fridge_alert: { data: 1 } });
    wrap(<FridgesPage ctx={ctx(d.client)} />);
    await screen.findByText('Allowed 0.0 to 5.0 °C');
    await userEvent.type(screen.getByLabelText('Acknowledgement note (optional)'), 'back to 4');
    await userEvent.click(screen.getByRole('button', { name: 'Acknowledge the alert' }));
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'ack_fridge_alert')).toBe(true));
    expect(d.rpcs.find((r) => r.fn === 'ack_fridge_alert')!.args).toEqual({
      p: { reading_id: 'r9', note: 'back to 4' },
    });
    expect(await screen.findByText('Acknowledged (1)')).toBeTruthy();
  });
  it('adds a fridge with the defaults of its kind, in tenths of a degree', async () => {
    const d = db({ save_fridge: { data: 'f2' } });
    wrap(<FridgesPage ctx={ctx(d.client)} />);
    await screen.findByText('Allowed 0.0 to 5.0 °C');
    await userEvent.click(screen.getByRole('button', { name: 'Add a fridge' }));
    await userEvent.type(screen.getByLabelText('Name'), 'Freezer 1');
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'freezer');
    await userEvent.click(screen.getByRole('button', { name: 'Save the fridge' }));
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'save_fridge')).toBe(true));
    expect((d.rpcs.find((r) => r.fn === 'save_fridge')!.args as { p: unknown }).p).toMatchObject({
      store_id: 's1',
      name: 'Freezer 1',
      kind: 'freezer',
      min_t: -300,
      max_t: -180,
      per_day: 2,
    });
  });
  it('shows a new sensor key once with where the sensor posts', async () => {
    const d = db({ rotate_fridge_key: { data: 'k'.repeat(64) } });
    wrap(<FridgesPage ctx={ctx(d.client)} />);
    await screen.findByText('Allowed 0.0 to 5.0 °C');
    await userEvent.click(screen.getByRole('button', { name: 'Make a new sensor key' }));
    expect(await screen.findByDisplayValue('k'.repeat(64))).toBeTruthy();
    expect(screen.getByText(/\/api\/fridge\/reading/)).toBeTruthy();
  });
});
