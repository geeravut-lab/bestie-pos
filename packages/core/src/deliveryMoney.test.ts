import { describe, expect, it } from 'vitest';
import {
  bahtCell,
  deliveryNet,
  parseDeliveryBillMoney,
  parseDeliveryCampaigns,
  parseStatementCsv,
  parseStatementView,
  pickupWaitMinutes,
  statementSummary,
  statementTotal,
} from './deliveryMoney';

describe('delivery money per bill', () => {
  it('the net a platform owes takes commission, promotion and fees off', () => {
    expect(deliveryNet({ gross: 20000, commission: 5000, promo: 2000, fees: 500 })).toBe(12500);
  });
  it('reads the money row of a bill (nothing recorded = zeros)', () => {
    expect(parseDeliveryBillMoney(null)).toEqual({
      promo: 0,
      fees: 0,
      campaign: null,
      handedOverAt: null,
      rider: null,
    });
    expect(
      parseDeliveryBillMoney({ promo: '2000', fees: 500, campaign: 'XMAS', rider: 'Bike 12' }),
    ).toMatchObject({ promo: 2000, fees: 500, campaign: 'XMAS', rider: 'Bike 12' });
  });
  it('reads campaign results', () => {
    expect(
      parseDeliveryCampaigns([
        {
          platform_id: 'g',
          name: 'Grab',
          campaign: 'XMAS',
          bills: 1,
          gross: 20000,
          promo: 2000,
          net: 12500,
        },
        { platform_id: 'g' },
      ]),
    ).toEqual([
      {
        platformId: 'g',
        name: 'Grab',
        campaign: 'XMAS',
        bills: 1,
        gross: 20000,
        promo: 2000,
        net: 12500,
      },
    ]);
  });
  it('pickup wait in whole minutes, none for a clock that went backwards', () => {
    expect(pickupWaitMinutes('2026-12-04T05:00:00Z', '2026-12-04T05:07:20Z')).toBe(7);
    expect(pickupWaitMinutes('2026-12-04T05:10:00Z', '2026-12-04T05:00:00Z')).toBeNull();
    expect(pickupWaitMinutes(null, '2026-12-04T05:00:00Z')).toBeNull();
  });
});

describe('a platform statement CSV', () => {
  it('reads baht cells as satang', () => {
    expect(bahtCell('1,234.50')).toBe(123450);
    expect(bahtCell('-12')).toBe(-1200);
    expect(bahtCell('(12.00)')).toBe(-1200);
    expect(bahtCell('฿ 80')).toBe(8000);
    expect(bahtCell('80 THB')).toBe(8000);
    expect(bahtCell('')).toBe(0);
    expect(bahtCell('lots')).toBeNull();
    expect(bahtCell('1.234')).toBeNull();
  });
  it('finds the columns by an English header and works out a missing net', () => {
    const r = parseStatementCsv(
      'Order ID,Gross Sales,Commission,Merchant Promo,Fees\nGF-77,200.00,50.00,20.00,5.00\nGF-78,"1,000",250,0,0\n',
    );
    expect(r.problems).toEqual([]);
    expect(r.columns.sort()).toEqual(['commission', 'fees', 'gross', 'promo', 'ref']);
    expect(r.lines).toEqual([
      { ref: 'GF-77', gross: 20000, commission: 5000, promo: 2000, fees: 500, net: 12500 },
      { ref: 'GF-78', gross: 100000, commission: 25000, promo: 0, fees: 0, net: 75000 },
    ]);
    expect(statementTotal(r.lines)).toBe(87500);
  });
  it('finds Thai headers too, takes the net as written and signs costs as amounts taken', () => {
    const header = ['เลขออเดอร์', 'ยอดขาย', 'ค่าคอมมิชชั่น', 'ยอดสุทธิ'].join(';');
    const r = parseStatementCsv(`${String.fromCharCode(0xfeff)}${header}\nLM-1;310;-93;217\n`);
    expect(r.lines).toEqual([
      { ref: 'LM-1', gross: 31000, commission: 9300, promo: 0, fees: 0, net: 21700 },
    ]);
  });
  it('lists problems instead of guessing', () => {
    const r = parseStatementCsv('order,gross,net\n,10,8\nA,ten,8\nB,10,8\nB,10,8\n');
    expect(r.lines.map((l) => l.ref)).toEqual(['B']);
    expect(r.problems).toEqual([
      { line: 2, reason: 'ref' },
      { line: 3, reason: 'number' },
      { line: 5, reason: 'duplicate' },
    ]);
  });
  it('stops at the limit and says so', () => {
    const rows = Array.from({ length: 5 }, (_, i) => `X${i},1,1`).join('\n');
    const r = parseStatementCsv(`order,gross,net\n${rows}\n`, 3);
    expect(r.lines).toHaveLength(3);
    expect(r.tooMany).toBe(true);
  });
});

describe('the reconciliation', () => {
  const view = parseStatementView({
    statement: { id: 's', platform_id: 'g', reference: 'W49', total_net: 12800, payout_id: null },
    lines: [
      {
        id: 'l1',
        ref: 'GF-77',
        gross: 20000,
        commission: 5000,
        promo: 2500,
        fees: 500,
        net: 12000,
        order_id: 'o1',
        number: 'A001',
        status: 'diff',
        bill: { gross: 20000, commission: 5000, promo: 2000, fees: 500, net: 12500 },
      },
      {
        id: 'l2',
        ref: 'GF-99',
        gross: 1000,
        net: 800,
        order_id: null,
        status: 'unknown',
        bill: null,
      },
      {
        id: 'l3',
        ref: 'GF-1',
        gross: 100,
        net: 70,
        order_id: 'o3',
        status: 'matched',
        bill: { net: 70 },
      },
    ],
    missing: [{ order_id: 'o9', number: 'DL001', ref: 'GF-5', date: '2026-12-01', net: 21700 }],
  })!;
  it('reads the view', () => {
    expect(view.statement).toMatchObject({ reference: 'W49', totalNet: 12800, payoutId: null });
    expect(view.lines.map((l) => l.status)).toEqual(['diff', 'unknown', 'matched']);
    expect(view.lines[1]!.bill).toBeNull();
    expect(view.missing[0]).toMatchObject({ number: 'DL001', net: 21700 });
    expect(parseStatementView({})).toBeNull();
  });
  it('sums the kinds and the money the differences amount to', () => {
    // diff: 120.00 − 125.00 = −5.00; unknown: +8.00; missing: −217.00
    expect(statementSummary(view)).toEqual({
      matched: 1,
      diff: 1,
      unknown: 1,
      missing: 1,
      difference: -500 + 800 - 21700,
    });
  });
});
