import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageContext } from '@bestie/auth';
import { I18nProvider } from '@bestie/i18n';
import { fakeDb } from './fakeDb';
import { KaraokePage } from './KaraokePage';

afterEach(cleanup);

const ctx = (
  client: unknown,
  over: Partial<PageContext> = {},
  nav: (p: string) => void = () => {},
): PageContext => ({
  path: '/karaoke',
  navigate: nav,
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: ['order.create', 'menu.edit'],
  isOwner: true,
  isPlatformAdmin: false,
  ...over,
});
/** The fake client plus a Realtime stand-in (subscribing reports SUBSCRIBED; nothing is pushed). */
const liveDb = (...args: Parameters<typeof fakeDb>) => {
  const db = fakeDb(...args);
  const channel = vi.fn(() => {
    const ch: Record<string, unknown> = {};
    ch.on = () => ch;
    ch.subscribe = (cb?: (s: string) => void) => {
      cb?.('SUBSCRIBED');
      return ch;
    };
    return ch;
  });
  Object.assign(db.client as object, { channel, removeChannel: vi.fn(async () => 'ok') });
  return db;
};
const wrap = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);
const room = (id: string, name: string) => ({
  id,
  name,
  rate_per_hour: 30000,
  min_minutes: 60,
  step_minutes: 15,
  active: true,
  sort: 1,
});
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

describe('<KaraokePage>', () => {
  it('draws the rooms like the floor plan: a free room says Free', async () => {
    const db = liveDb({ karaoke_rooms: [room('r1', 'VIP 1')], devices: [{ id: 'd1' }] });
    wrap(<KaraokePage ctx={ctx(db.client)} />);
    const board = await screen.findByRole('region', { name: 'Karaoke rooms at a glance' });
    const tile = within(board).getByRole('button', { name: /VIP 1/ });
    expect(tile.getAttribute('data-status')).toBe('free');
  });

  it('puts a room where it was placed and saves a new spot through save_room_layout', async () => {
    const db = liveDb({
      karaoke_rooms: [{ ...room('r1', 'VIP 1'), pos_x: 500, pos_y: 300, width: 300, height: 200 }],
      devices: [{ id: 'd1' }],
    });
    wrap(<KaraokePage ctx={ctx(db.client)} />);
    const board = await screen.findByRole('region', { name: 'Karaoke rooms at a glance' });
    const slot = within(board).getByRole('button', { name: /VIP 1/ }).parentElement!;
    expect(slot.style.left).toBe('50%');
    expect(slot.style.width).toBe('30%');
    await userEvent.click(screen.getByRole('button', { name: 'Arrange the rooms' }));
    const pick = screen.getByRole('button', { name: 'Selected room VIP 1' });
    pick.focus();
    await userEvent.keyboard('{ArrowRight}{ArrowDown}');
    await userEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'save_room_layout')).toBe(true));
    expect(db.rpcs.find((r) => r.fn === 'save_room_layout')!.args).toEqual({
      p: { kind: 'karaoke', store_id: 's1', rooms: [{ id: 'r1', x: 510, y: 310, w: 300, h: 200 }] },
    });
  });

  it('a person without menu.edit sees the plan but cannot arrange it', async () => {
    const db = liveDb({ karaoke_rooms: [room('r1', 'VIP 1')], devices: [{ id: 'd1' }] });
    wrap(<KaraokePage ctx={ctx(db.client, { isOwner: false, permissions: ['order.create'] })} />);
    await screen.findByRole('region', { name: 'Karaoke rooms at a glance' });
    expect(screen.queryByRole('button', { name: 'Arrange the rooms' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(screen.getByRole('group', { name: 'Karaoke rooms at a glance' })).toBeTruthy();
  });

  it('starts a free room with the number of guests', async () => {
    const db = liveDb({ karaoke_rooms: [room('r1', 'VIP 1')], devices: [{ id: 'd1' }] });
    wrap(<KaraokePage ctx={ctx(db.client)} />);
    expect((await screen.findAllByText('VIP 1'))[0]).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Guests (optional)'), '4');
    await userEvent.click(screen.getByRole('button', { name: 'Start the timer' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'karaoke_start')).toBe(true));
    expect(db.rpcs.find((r) => r.fn === 'karaoke_start')!.args).toEqual({
      p_room: 'r1',
      p_guests: 4,
      p_package: null,
    });
  });

  it('shows the running clock with the estimate and stops through the database', async () => {
    const db = liveDb({
      karaoke_rooms: [room('r1', 'VIP 1')],
      karaoke_sessions: [
        {
          id: 's9',
          room_id: 'r1',
          started_at: ago(70),
          ended_at: null,
          guests: 3,
          rate_per_hour: 30000,
          min_minutes: 60,
          step_minutes: 15,
          billed_minutes: null,
          amount: null,
          order_id: null,
        },
      ],
    });
    wrap(<KaraokePage ctx={ctx(db.client)} />);
    expect((await screen.findAllByText(/1:10:0\d/)).length).toBeGreaterThan(0);
    // 70 minutes at 300 baht an hour, rounded up to 75 minutes = 375 baht
    expect(screen.getByText(/Billed 75 minutes/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Stop and bill' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'karaoke_stop')).toBe(true));
    expect(db.rpcs.find((r) => r.fn === 'karaoke_stop')!.args).toEqual({ p_session: 's9' });
  });

  it('opens the bill of a stopped room on the till', async () => {
    const nav: string[] = [];
    const db = liveDb(
      {
        karaoke_rooms: [room('r1', 'VIP 1')],
        devices: [{ id: 'd1' }],
        karaoke_sessions: [
          {
            id: 's9',
            room_id: 'r1',
            started_at: ago(80),
            ended_at: ago(5),
            guests: null,
            rate_per_hour: 30000,
            min_minutes: 60,
            step_minutes: 15,
            billed_minutes: 75,
            amount: 37500,
            order_id: null,
          },
        ],
      },
      { rpc: { karaoke_to_order: { data: 'order-7' } } },
    );
    wrap(<KaraokePage ctx={ctx(db.client, {}, (p) => nav.push(p))} />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Open the bill to take payment' }),
    );
    await waitFor(() => expect(nav).toEqual(['/order/order-7']));
    expect(db.rpcs.find((r) => r.fn === 'karaoke_to_order')!.args).toEqual({
      p_session: 's9',
      p_device: 'd1',
    });
  });

  it('moves songs along and links to the video', async () => {
    const db = liveDb({
      karaoke_rooms: [room('r1', 'VIP 1')],
      karaoke_songs: [
        {
          id: 'g1',
          room_id: 'r1',
          video_id: 'dQw4w9WgXcQ',
          title: 'Song one',
          status: 'queued',
          source: 'guest',
        },
      ],
    });
    wrap(<KaraokePage ctx={ctx(db.client)} />);
    const link = await screen.findByRole('link', { name: 'Open on YouTube' });
    expect(link.getAttribute('href')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(link.getAttribute('rel')).toContain('noopener');
    await userEvent.click(screen.getByRole('button', { name: 'Play this song' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'karaoke_song_set')).toBe(true));
    expect(db.rpcs.find((r) => r.fn === 'karaoke_song_set')!.args).toEqual({
      p_song: 'g1',
      p_status: 'playing',
    });
  });

  it('saves a new room with the price in satang', async () => {
    const db = liveDb({ karaoke_rooms: [] });
    wrap(<KaraokePage ctx={ctx(db.client)} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add a room' }));
    const form = screen.getByRole('form', { name: 'Edit the room' });
    await userEvent.type(within(form).getByLabelText('Room name'), 'Party room');
    await userEvent.type(within(form).getByLabelText('Price per hour (baht)'), '450');
    await userEvent.click(within(form).getByRole('button', { name: 'Save the room' }));
    await waitFor(() => expect(db.rpcs.some((r) => r.fn === 'save_karaoke_room')).toBe(true));
    expect(db.rpcs.find((r) => r.fn === 'save_karaoke_room')!.args).toMatchObject({
      p: {
        store_id: 's1',
        id: null,
        name: 'Party room',
        rate_per_hour: 45000,
        min_minutes: 60,
        step_minutes: 15,
      },
    });
  });

  it('hides start and stop from a person who may not take orders', async () => {
    const db = liveDb({ karaoke_rooms: [room('r1', 'VIP 1')] });
    wrap(<KaraokePage ctx={ctx(db.client, { permissions: [], isOwner: false })} />);
    await screen.findAllByText('VIP 1');
    expect(screen.queryByRole('button', { name: 'Start the timer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a room' })).toBeNull();
  });
});
