import { describe, expect, it } from 'vitest';
import { parseGuestBill } from './guestCart';
import {
  isRateToken,
  parseGuestOrderStatus,
  parseGuestParts,
  parseRateLink,
  parseRatingLinkAnswer,
  rateLinkUrl,
  rateTokenFromPath,
} from './rateLink';

const T = '0123456789abcdef0123456789abcdef';

describe('rating link paths', () => {
  it('reads the token of /rate/<token> only', () => {
    expect(rateTokenFromPath(`/rate/${T}`)).toBe(T);
    expect(rateTokenFromPath(`/rate/${T}/`)).toBe(T);
    expect(rateTokenFromPath('/rate/short')).toBeNull();
    expect(rateTokenFromPath(`/t/${T}`)).toBeNull();
    expect(rateLinkUrl('https://x.test/', T)).toBe(`https://x.test/rate/${T}`);
    expect(isRateToken(T)).toBe(true);
    expect(isRateToken(T.toUpperCase())).toBe(false);
  });
});

describe('set parts for guests', () => {
  it('keeps names and quantities, drops anything else', () => {
    expect(
      parseGuestParts([
        { name: { th: 'ข้าวผัด', en: 'Fried rice' }, quantity: 1, station: 'kitchen' },
        { name: { th: 'ชา' }, quantity: 2 },
        { quantity: 3 },
        'x',
      ]),
    ).toEqual([
      { name: { th: 'ข้าวผัด', en: 'Fried rice' }, quantity: 1 },
      { name: { th: 'ชา' }, quantity: 2 },
    ]);
    expect(parseGuestParts(null)).toEqual([]);
    expect(parseGuestParts([{ name: { th: 'x' }, quantity: 0 }])[0]!.quantity).toBe(1);
  });
  it('the table bill carries them (and none before migration 115)', () => {
    const bill = parseGuestBill({
      order_id: 'o',
      lines: [
        {
          name: { th: 'ชุด' },
          quantity: 2,
          status: 'sent',
          amount: 30000,
          parts: [{ name: { th: 'ชา' }, quantity: 2 }],
        },
        { name: { th: 'ข้าว' }, quantity: 1, status: 'new', amount: 10000 },
      ],
    });
    expect(bill.lines[0]!.parts).toEqual([{ name: { th: 'ชา' }, quantity: 2 }]);
    expect(bill.lines[1]!.parts).toEqual([]);
  });
});

describe('the rating page', () => {
  it('reads an open link with its dishes', () => {
    const p = parseRateLink({
      enabled: true,
      expired: false,
      store_name: 'Acme',
      number: 'KS001',
      expires_at: '2026-12-05T10:00:00Z',
      lines: [
        {
          id: 'l1',
          name: { th: 'ชุด', en: 'Set' },
          quantity: 1,
          rated: false,
          parts: [{ name: { th: 'ชา' }, quantity: 2 }],
        },
        { id: '', name: { th: 'x' } },
      ],
    });
    expect(p).toEqual({
      state: 'open',
      storeName: 'Acme',
      number: 'KS001',
      expiresAt: '2026-12-05T10:00:00Z',
      lines: [
        {
          id: 'l1',
          name: { th: 'ชุด', en: 'Set' },
          quantity: 1,
          rated: false,
          parts: [{ name: { th: 'ชา' }, quantity: 2 }],
        },
      ],
    });
  });
  it('tells an expired link from a switched-off shop, and an unknown link is null', () => {
    expect(parseRateLink({ enabled: false, expired: true, lines: [{ id: 'x' }] })).toMatchObject({
      state: 'expired',
      lines: [],
    });
    expect(parseRateLink({ enabled: false, expired: false })!.state).toBe('off');
    expect(parseRateLink(null)).toBeNull();
  });
});

describe('the kiosk order status', () => {
  it('reads the order, its lines and whether it may be rated', () => {
    const s = parseGuestOrderStatus({
      order_id: 'o1',
      number: 'KS001',
      status: 'paid',
      rate: true,
      lines: [
        {
          name: { th: 'ชุด' },
          quantity: 1,
          status: 'sent',
          amount: 15000,
          parts: [{ name: { th: 'ข้าว' }, quantity: 1 }],
        },
      ],
    })!;
    expect(s.status).toBe('paid');
    expect(s.rate).toBe(true);
    expect(s.bill.lines[0]!.parts).toHaveLength(1);
    expect(parseGuestOrderStatus({ status: 'open' })).toBeNull();
    expect(parseGuestOrderStatus({ order_id: 'o', status: 'weird' })!.status).toBe('open');
  });
  it('accepts only a real token as a new link', () => {
    expect(parseRatingLinkAnswer({ token: T, expires_at: 'z' })).toEqual({
      token: T,
      expiresAt: 'z',
    });
    expect(parseRatingLinkAnswer({ token: 'nope' })).toBeNull();
  });
});
