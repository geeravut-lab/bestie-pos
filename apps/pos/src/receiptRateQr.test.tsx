import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addLine, buildCashReceipt, newOrder, orderBill, sendNew } from '@bestie/core';
import type { BillConfig, OrderDoc } from '@bestie/core';
import { ReceiptRateQr, receiptRateUrl } from './ReceiptRateQr';
import { ReceiptView } from './ReceiptView';
import { qrModules } from './printing/canvas';
import { buildReceiptRows } from './printing/rows';
import { mountEn, pageCtx, posClient } from './testKit';

afterEach(cleanup);

const RATE = '0123456789abcdef0123456789abcdef';
const cfg: BillConfig = { priceMode: 'inclusive', vatBps: 700, serviceChargeBps: 0 };
/** a paid bill with a lunch set (fried rice + 2 iced teas per set) × 2 */
const paidSet = (closedAt: string | null = new Date().toISOString()): OrderDoc => {
  const o = sendNew(
    addLine(
      newOrder({
        id: 'o1',
        orgId: 'org',
        storeId: 'store-1',
        number: 'A001',
        channel: 'takeaway',
        now: Date.UTC(2026, 11, 4, 5),
      }),
      {
        lineId: 'l1',
        item: {
          id: 'set',
          name: { th: 'ชุด', en: 'Lunch set' },
          prices: { base: 15000 },
          station: 'kitchen',
        },
        groups: [],
        selected: [],
        quantity: 2,
      },
    ),
    1,
  ).order;
  return {
    ...o,
    status: 'paid',
    closedAt,
    lines: o.lines.map((l) => ({
      ...l,
      parts: [
        {
          itemId: 'r',
          name: { th: 'ข้าวผัด', en: 'Fried rice' },
          quantity: 1,
          station: 'kitchen' as const,
        },
        {
          itemId: 't',
          name: { th: 'ชาเย็น', en: 'Iced tea' },
          quantity: 2,
          station: 'bar' as const,
        },
      ],
    })),
  };
};
const receiptOf = (o: OrderDoc) =>
  buildCashReceipt({
    order: o,
    bill: orderBill(o, cfg),
    billConfig: cfg,
    roundingRule: 'none',
    tendered: 30000,
    number: 'A-000001',
    paymentId: 'p1',
    seller: {
      sellerName: 'Acme Co',
      sellerTaxId: null,
      branchCode: '00000',
      posId: 'POS-1',
      vatRegistered: true,
      staffName: 'Nok',
    },
    lang: 'en',
    now: Date.UTC(2026, 11, 4, 5, 30),
  });

describe('set parts on the receipt (migration 115)', () => {
  it("the receipt on screen lists the set's dishes under it, without prices", () => {
    const o = paidSet();
    mountEn(<ReceiptView order={o} receipt={receiptOf(o)} lang="en" />);
    const parts = screen.getByRole('list', { name: 'In this set' });
    expect(within(parts).getByText('2 × Fried rice')).toBeTruthy();
    expect(within(parts).getByText('4 × Iced tea')).toBeTruthy();
  });
  it('the printed receipt has them as indented rows, and the rating QR only when asked for', () => {
    const o = paidSet();
    const rows = buildReceiptRows(o, receiptOf(o), 'en');
    const line = rows.find((r) => r.kind === 'row' && r.left === '2 × Lunch set');
    expect(line && line.kind === 'row' && line.parts).toEqual(['2 × Fried rice', '4 × Iced tea']);
    expect(rows.some((r) => r.kind === 'qr')).toBe(false);
    const withQr = buildReceiptRows(o, receiptOf(o), 'en', `https://x.test/rate/${RATE}`);
    expect(withQr.at(-1)).toEqual({ kind: 'qr', value: `https://x.test/rate/${RATE}` });
    expect(withQr.at(-2)).toEqual({
      kind: 'note',
      text: 'Scan to rate your food (within 24 hours)',
    });
  });
});

describe('<ReceiptRateQr> on the receipt screen', () => {
  const client = (
    rpc = vi.fn(async () => ({
      data: { token: RATE, expires_at: '2026-12-05T10:00:00Z' },
      error: null,
    })),
  ) => ({
    ...posClient({ dish_rating_settings: [{ guest_on: true, receipt_qr: false }] }),
    rpc,
  });
  it('shows a QR and the link for this bill', async () => {
    const c = client();
    mountEn(<ReceiptRateQr ctx={pageCtx(c)} order={paidSet()} online />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show the rating QR' }));
    expect(await screen.findByRole('img', { name: 'QR code to rate the food' })).toBeTruthy();
    expect(screen.getByRole('link').textContent).toMatch(new RegExp(`/rate/${RATE}$`));
    expect(c.rpc).toHaveBeenCalledWith('create_rating_link', { p: { order_id: 'o1' } });
  });
  it('explains a bill that is too old', async () => {
    const c = client(vi.fn(async () => ({ data: null, error: { code: '55000' } })) as never);
    mountEn(<ReceiptRateQr ctx={pageCtx(c)} order={paidSet()} online />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show the rating QR' }));
    expect(await screen.findByText(/more than 24 hours ago/)).toBeTruthy();
  });
  it('is hidden offline, for a bill paid over a day ago, with guest stars off, and before migration 115', async () => {
    mountEn(<ReceiptRateQr ctx={pageCtx(client())} order={paidSet()} online={false} />);
    mountEn(
      <ReceiptRateQr
        ctx={pageCtx(client())}
        order={paidSet(new Date(Date.now() - 25 * 3600_000).toISOString())}
        online
      />,
    );
    mountEn(
      <ReceiptRateQr
        ctx={pageCtx(posClient({ dish_rating_settings: [{ guest_on: false, receipt_qr: false }] }))}
        order={paidSet()}
        online
      />,
    );
    // the column receipt_qr does not exist yet: the select answers an error
    const old = posClient({});
    const broken = {
      ...old,
      from: () => {
        const c: Record<string, unknown> = {};
        for (const m of ['select', 'eq']) c[m] = () => c;
        c.maybeSingle = async () => ({ data: null, error: { code: '42703' } });
        return c;
      },
    };
    mountEn(<ReceiptRateQr ctx={pageCtx(broken)} order={paidSet()} online />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: 'Show the rating QR' })).toBeNull();
  });
});

describe('receiptRateUrl (the printed QR)', () => {
  it('makes a printed link only when the shop switched the receipt QR on', async () => {
    const off = { ...posClient({ dish_rating_settings: [{ guest_on: true, receipt_qr: false }] }) };
    expect(await receiptRateUrl(pageCtx(off), paidSet())).toBeNull();
    expect(off.rpc).not.toHaveBeenCalled();
    const on = posClient({ dish_rating_settings: [{ guest_on: true, receipt_qr: true }] });
    on.rpc.mockResolvedValueOnce({ data: { token: RATE, expires_at: 'z' }, error: null } as never);
    expect(await receiptRateUrl(pageCtx(on), paidSet())).toMatch(new RegExp(`/rate/${RATE}$`));
    expect(on.rpc).toHaveBeenCalledWith('create_rating_link', {
      p: { order_id: 'o1', printed: true },
    });
    // refused (offline, too old): the receipt prints without the QR
    const refused = posClient({ dish_rating_settings: [{ guest_on: true, receipt_qr: true }] });
    refused.rpc.mockResolvedValueOnce({ data: null, error: { code: '55000' } } as never);
    expect(await receiptRateUrl(pageCtx(refused), paidSet())).toBeNull();
  });
});

describe('the printed QR', () => {
  it('is a square grid of modules the canvas draws dot by dot', () => {
    const m = qrModules(`https://bestie-pos.vercel.app/rate/${RATE}`);
    expect(m.length).toBeGreaterThanOrEqual(21);
    expect(m.every((row) => row.length === m.length)).toBe(true);
    expect(m[0]!.slice(0, 7).every(Boolean)).toBe(true); // the finder pattern's top edge
  });
});
