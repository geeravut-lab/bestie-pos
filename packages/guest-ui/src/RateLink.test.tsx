import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import { GuestTablePage } from './GuestTablePage';
import { RatePage } from './RatePage';
import { guestEntry } from './index';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('crypto', {
    randomUUID: (() => {
      let n = 0;
      return () => `30000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    })(),
  });
});

const PAGE = 'b'.repeat(32);
const RATE = '0123456789abcdef0123456789abcdef';
const ORDER = '22222222-2222-4222-8222-222222222222';
const LINE = '11111111-1111-4111-8111-111111111111';
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const SET_PARTS = [
  { name: { th: 'ข้าวผัด', en: 'Fried rice' }, quantity: 1 },
  { name: { th: 'ชาเย็น', en: 'Iced tea' }, quantity: 2 },
];
const page = (kind: 'table' | 'kiosk' | 'web', lines: unknown[] = []) => ({
  store: { name: 'Palm Cafe' },
  table: { name: kind === 'table' ? 'T1' : 'Kiosk' },
  autoSend: false,
  kiosk: kind !== 'table',
  kind,
  menu: {
    categories: [{ id: 'c1', name: { th: 'อาหาร', en: 'Food' } }],
    items: [
      {
        id: 'i1',
        category_id: 'c1',
        name: { th: 'ชุด', en: 'Lunch set' },
        price: 15000,
        group_ids: [],
      },
    ],
    groups: [],
  },
  bill: { order_id: lines.length ? 'o1' : null, lines },
  pay: { enabled: false, total: 0, live: null, unconfirmed: false, pointsDiscount: 0 },
});
const status = (s: 'open' | 'paid', rate: boolean) => ({
  order_id: ORDER,
  number: 'KS007',
  status: s,
  rate,
  lines: [
    {
      name: { th: 'ชุด', en: 'Lunch set' },
      quantity: 2,
      status: 'sent',
      amount: 30000,
      parts: SET_PARTS,
    },
  ],
});
const mount = (ui: React.ReactElement) =>
  render(<I18nProvider initialLang="en">{ui}</I18nProvider>);
const orderOne = async () => {
  await userEvent.click(await screen.findByText('Lunch set'));
  await userEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: /Add to basket/ }),
  );
  await userEvent.click(screen.getByRole('button', { name: /Place order/ }));
};

describe('set parts on the table bill', () => {
  it("lists a set's dishes under the set line, multiplied by its quantity", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request) =>
        String(url).startsWith('/api/guest/menu')
          ? json(
              page('table', [
                {
                  name: { th: 'ชุด', en: 'Lunch set' },
                  quantity: 2,
                  status: 'sent',
                  amount: 30000,
                  parts: SET_PARTS,
                },
              ]),
            )
          : json(null, 404),
      ),
    );
    mount(<GuestTablePage token={PAGE} />);
    const parts = await screen.findByRole('list', { name: 'In this set' });
    expect(within(parts).getByText('2 × Fried rice')).toBeTruthy();
    expect(within(parts).getByText('4 × Iced tea')).toBeTruthy();
  });
  it('shows a bill without parts as before (no migration 115 yet)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request) =>
        String(url).startsWith('/api/guest/menu')
          ? json(
              page('table', [
                { name: { th: 'ชุด', en: 'Lunch set' }, quantity: 1, status: 'sent', amount: 15000 },
              ]),
            )
          : json(null, 404),
      ),
    );
    mount(<GuestTablePage token={PAGE} />);
    expect(await screen.findByText(/1 × Lunch set/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'In this set' })).toBeNull();
  });
});

describe('the kiosk / online order after it is placed', () => {
  function stub(
    kind: 'kiosk' | 'web',
    state: { paid: boolean; rate?: boolean; missing?: boolean },
  ) {
    const posts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        if (u.startsWith('/api/guest/menu')) return json(page(kind));
        if (u === '/api/guest/order')
          return json({ order_id: ORDER, number: 'KS007', lines: 1, status: 'waiting' });
        if (u.startsWith('/api/guest/order-status')) {
          if (init?.method === 'POST') {
            posts.push(String(init.body));
            return json({ token: RATE, expires_at: '2026-12-05T10:00:00Z' });
          }
          if (state.missing) return json({ error: 'not_found' }, 404);
          return json(status(state.paid ? 'paid' : 'open', state.rate ?? state.paid));
        }
        return json(null, 404);
      }),
    );
    return posts;
  }

  it("shows the order with the set's dishes, and no rating QR before payment", async () => {
    const posts = stub('kiosk', { paid: false });
    mount(<GuestTablePage token={PAGE} />);
    await orderOne();
    expect(await screen.findByText('Your order')).toBeTruthy();
    expect(screen.getByText('4 × Iced tea')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Rate your food' })).toBeNull();
    expect(posts).toHaveLength(0);
  });

  it("once paid, shows a QR and a link to rate the food on the customer's own phone", async () => {
    const posts = stub('kiosk', { paid: true });
    mount(<GuestTablePage token={PAGE} />);
    await orderOne();
    const qr = await screen.findByRole('region', { name: 'Rate your food' });
    expect(within(qr).getByRole('img', { name: 'QR code to rate the food' })).toBeTruthy();
    expect(
      within(qr).getByRole('link', { name: 'Open the rating link' }).getAttribute('href'),
    ).toMatch(new RegExp(`/rate/${RATE}$`));
    expect(JSON.parse(posts[0]!)).toEqual({ t: PAGE, o: ORDER });
    expect(screen.getAllByText('Paid').length).toBeGreaterThan(0);
  });

  it('a paid order that may not be rated (stars off, too old) shows no QR', async () => {
    const posts = stub('kiosk', { paid: true, rate: false });
    mount(<GuestTablePage token={PAGE} />);
    await orderOne();
    expect(await screen.findByText('Your order')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Rate your food' })).toBeNull();
    expect(posts).toHaveLength(0);
  });

  it('before migration 115 the server knows no order status: the queue number shows as before', async () => {
    stub('kiosk', { paid: false, missing: true });
    mount(<GuestTablePage token={PAGE} />);
    await orderOne();
    expect(await screen.findByText('KS007')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Your order')).toBeNull();
  });

  it('an online order is remembered on the phone, a kiosk order is not', async () => {
    stub('web', { paid: false });
    mount(<GuestTablePage token={PAGE} />);
    await userEvent.click(await screen.findByText('Lunch set'));
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: /Add to basket/ }),
    );
    await userEvent.type(screen.getByLabelText(/Your name/i), 'Ann');
    await userEvent.type(screen.getByLabelText(/phone/i), '0812345678');
    await userEvent.click(screen.getByRole('button', { name: /Place order/ }));
    expect(await screen.findByText('KS007')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(`bestie-guest-placed:${PAGE}`)!)).toMatchObject({
      orderId: ORDER,
    });
    cleanup();
    mount(<GuestTablePage token={PAGE} />);
    expect(await screen.findByText('KS007')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Start a new order' }));
    expect(localStorage.getItem(`bestie-guest-placed:${PAGE}`)).toBeNull();

    cleanup();
    localStorage.clear();
    stub('kiosk', { paid: false });
    mount(<GuestTablePage token={PAGE} />);
    await orderOne();
    expect(await screen.findByText('KS007')).toBeTruthy();
    expect(localStorage.getItem(`bestie-guest-placed:${PAGE}`)).toBeNull();
  });
});

describe('the rating page /rate/<token>', () => {
  const open = {
    enabled: true,
    expired: false,
    store_name: 'Palm Cafe',
    number: 'KS007',
    expires_at: '2026-12-05T10:00:00Z',
    lines: [
      {
        id: LINE,
        name: { th: 'ชุด', en: 'Lunch set' },
        quantity: 1,
        rated: false,
        parts: SET_PARTS,
      },
    ],
  };
  it('is the guest screen for /rate/<token>', () => {
    expect(guestEntry(`/rate/${RATE}`)).not.toBeNull();
    expect(guestEntry('/rate/nope')).toBeNull();
  });

  it("lists the bill's dishes with the set's dishes, and sends the stars", async () => {
    const sent: unknown[] = [];
    let rated = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).startsWith('/api/guest/rate?'))
          return json({ ...open, lines: [{ ...open.lines[0], rated }] });
        if (String(url) === '/api/guest/rate' && init?.method === 'POST') {
          sent.push(JSON.parse(String(init.body)));
          rated = true;
          return json({ saved: 1, skipped: 0 });
        }
        return json(null, 404);
      }),
    );
    mount(<RatePage token={RATE} />);
    expect(await screen.findByText('Bill KS007 · Palm Cafe')).toBeTruthy();
    expect(await screen.findByText('2 × Iced tea')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '5 stars: Lunch set' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send ratings' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ r: RATE, ratings: [{ line_id: LINE, rating: 5, comment: null }] });
    expect(await screen.findByText('Thank you for rating')).toBeTruthy();
    expect(await screen.findByText('Rated')).toBeTruthy();
  });

  it('says when the link has expired, is switched off, or does not exist', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ ...open, enabled: false, expired: true, lines: [] })),
    );
    mount(<RatePage token={RATE} />);
    expect(await screen.findByText(/has expired/)).toBeTruthy();
    cleanup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ ...open, enabled: false, expired: false, lines: [] })),
    );
    mount(<RatePage token={RATE} />);
    expect(await screen.findByText(/not taking dish ratings/)).toBeTruthy();
    cleanup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ error: 'not_found' }, 404)),
    );
    mount(<RatePage token={RATE} />);
    expect(await screen.findByText(/was not found/)).toBeTruthy();
  });
});
