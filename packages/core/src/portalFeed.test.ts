import { describe, expect, it } from 'vitest';
import { dailySummaryCsv, parseDailySummaries, parsePortalFeed } from './portalFeed';

describe('the portal feed', () => {
  const rows = parseDailySummaries([
    {
      store_id: 's1',
      store: 'Island Kitchen',
      date: '2026-12-03',
      version: 2,
      sales_before_vat: 1234500,
      gross: '1320900',
      bills: 41,
      covers: 96,
      avg_bill: 32217,
      payments: { cash: 820900, promptpay: 500000 },
      food_cost: 401200,
      net: null,
    },
    { store: 'no id' },
  ]);
  it('reads the daily summaries', () => {
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      version: 2,
      gross: 1320900,
      foodCost: 401200,
      net: null,
      payments: { cash: 820900 },
    });
  });
  it('writes the file in baht with two decimals, an empty cell where the P&L had nothing', () => {
    const csv = dailySummaryCsv(rows);
    const [head, line] = csv.replace(String.fromCharCode(0xfeff), '').trim().split('\r\n');
    expect(head).toBe(
      'date,store_id,store,version,sales_before_vat,gross,bills,covers,avg_bill,paid_cash,paid_promptpay,paid_gateway,paid_credit,paid_room,paid_platform,food_cost,net',
    );
    expect(line).toBe(
      '2026-12-03,s1,Island Kitchen,2,12345.00,13209.00,41,96,322.17,8209.00,5000.00,0.00,0.00,0.00,0.00,4012.00,',
    );
  });
  it('reads the settings and the runs (no feed yet = null)', () => {
    expect(parsePortalFeed({ feed: null, runs: [] })).toEqual({ feed: null, runs: [] });
    const p = parsePortalFeed({
      feed: { url: 'https://hq.example/x', active: true, days_back: 3, fail_count: 0 },
      runs: [
        {
          id: 'r',
          store: 'IK',
          day: '2026-12-03',
          version: 2,
          status: 'sent',
          tries: 1,
          last_status: 200,
        },
        { id: 'q', status: 'odd' },
      ],
    });
    expect(p.feed).toMatchObject({ url: 'https://hq.example/x', daysBack: 3 });
    expect(p.runs.map((r) => r.status)).toEqual(['sent', 'queued']);
    expect(p.runs[0]!.lastStatus).toBe(200);
  });
});
