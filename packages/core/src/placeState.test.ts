import { describe, expect, it } from 'vitest';
import { placeState } from './appointments';

const at = (hhmm: string) => `2026-12-03T${hhmm}:00+07:00`;
const appt = (placeId: string, from: string, to: string, status: string) => ({
  placeId,
  startsAt: at(from),
  endsAt: at(to),
  status: status as 'booked',
});
const now = Date.parse(at('14:00'));

describe('placeState (room plan of a spa / salon)', () => {
  it('a room with a guest in service is busy until the booking ends', () => {
    const s = placeState([appt('r1', '13:30', '14:30', 'in_service')], 'r1', now);
    expect(s).toEqual({ state: 'in_service', until: Date.parse(at('14:30')) });
  });
  it('an arrived guest, then a booking starting soon, then free with the next start', () => {
    expect(placeState([appt('r1', '14:00', '15:00', 'arrived')], 'r1', now).state).toBe('arrived');
    expect(placeState([appt('r1', '14:20', '15:00', 'confirmed')], 'r1', now)).toEqual({
      state: 'soon',
      at: Date.parse(at('14:20')),
    });
    expect(placeState([appt('r1', '16:00', '17:00', 'booked')], 'r1', now)).toEqual({
      state: 'free',
      next: Date.parse(at('16:00')),
    });
  });
  it('ignores other rooms and bookings that are over, cancelled or no-shows', () => {
    const list = [
      appt('r2', '13:30', '14:30', 'in_service'),
      appt('r1', '10:00', '11:00', 'booked'),
      appt('r1', '14:10', '15:00', 'cancelled'),
      appt('r1', '14:10', '15:00', 'no_show'),
      appt('r1', '13:00', '14:00', 'done'),
    ];
    expect(placeState(list, 'r1', now)).toEqual({ state: 'free', next: null });
  });
});
