import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { askOpenOnArrival, takeOpenOnArrival } from '@bestie/ui';
import { TableManager, zonesInUse } from './TableManager';
import { mountEn, pageCtx } from './testKit';

afterEach(cleanup);

const tb = (id: string, zone: string, sort: number) => ({
  id,
  name: id.toUpperCase(),
  zone,
  seats: 2,
  sort,
  box: null,
});
const TABLES = [
  tb('t1', 'Garden', 1),
  tb('t2', 'Indoor', 2),
  tb('t3', 'Garden', 3),
  tb('t4', '', 4),
];

function client(error: { code: string } | null = null) {
  const calls: { update?: unknown; eq: [string, unknown][]; is: [string, unknown][] }[] = [];
  const from = vi.fn(() => {
    const call: (typeof calls)[number] = { eq: [], is: [] };
    calls.push(call);
    const c: Record<string, unknown> = {};
    c.update = (v: unknown) => ((call.update = v), c);
    c.eq = (k: string, v: unknown) => (call.eq.push([k, v]), c);
    c.is = (k: string, v: unknown) => (call.is.push([k, v]), c);
    c.select = async () => ({ data: error ? null : [{ id: 'x' }], error });
    c.insert = async () => ({ error });
    return c;
  });
  return { client: { from } as never, calls };
}

describe('zonesInUse', () => {
  it('lists the named zones in plan order with their table count, leaving out "General"', () => {
    expect(zonesInUse(TABLES)).toEqual([
      { zone: 'Garden', count: 2 },
      { zone: 'Indoor', count: 1 },
    ]);
    expect(zonesInUse([])).toEqual([]);
  });
});

describe('open on arrival', () => {
  it('is read once', () => {
    askOpenOnArrival('table-manager');
    expect(takeOpenOnArrival('table-manager')).toBe(true);
    expect(takeOpenOnArrival('table-manager')).toBe(false);
  });
});

describe('<TableManager> zones', () => {
  const mount = (c: never, onChanged = vi.fn()) =>
    mountEn(
      <TableManager
        ctx={pageCtx(c)}
        storeId="s1"
        tables={TABLES}
        orders={[]}
        onChanged={onChanged}
        open
        onOpen={() => undefined}
      />,
    );

  it('renames a zone on every live table of that shop', async () => {
    const { client: c, calls } = client();
    const onChanged = vi.fn();
    mount(c, onChanged);
    expect(screen.getByText('2 tables')).toBeTruthy();
    await userEvent.click(screen.getAllByRole('button', { name: 'Rename zone' })[0]!);
    const field = screen.getByLabelText('New zone name');
    await userEvent.clear(field);
    await userEvent.type(field, 'Terrace');
    await userEvent.click(screen.getByRole('button', { name: 'Save zone name' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const call = calls.at(-1)!;
    expect(call.update).toEqual({ zone: 'Terrace' });
    expect(call.eq).toEqual([
      ['store_id', 's1'],
      ['zone', 'Garden'],
    ]);
    expect(call.is).toEqual([['deleted_at', null]]);
  });

  it('removing a zone moves its tables to "General" and deletes none', async () => {
    const { client: c, calls } = client();
    const onChanged = vi.fn();
    mount(c, onChanged);
    await userEvent.click(screen.getAllByRole('button', { name: /Remove zone/ })[1]!);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls.at(-1)!.update).toEqual({ zone: '' });
    expect(calls.at(-1)!.eq).toContainEqual(['zone', 'Indoor']);
  });

  it('an empty new name is refused before anything is sent', async () => {
    const { client: c, calls } = client();
    mount(c);
    await userEvent.click(screen.getAllByRole('button', { name: 'Rename zone' })[0]!);
    await userEvent.clear(screen.getByLabelText('New zone name'));
    await userEvent.click(screen.getByRole('button', { name: 'Save zone name' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(calls.length).toBe(0);
  });

  it('a refused write shows an error', async () => {
    const { client: c } = client({ code: '42501' });
    mount(c);
    await userEvent.click(screen.getAllByRole('button', { name: /Remove zone/ })[0]!);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('closed, it shows one button that asks to open it', async () => {
    const onOpen = vi.fn();
    mountEn(
      <TableManager
        ctx={pageCtx(client().client)}
        storeId="s1"
        tables={TABLES}
        orders={[]}
        onChanged={() => undefined}
        open={false}
        onOpen={onOpen}
      />,
    );
    expect(screen.queryByText('Zones')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add or remove tables and zones' }));
    expect(onOpen).toHaveBeenCalled();
  });
});
