import { describe, expect, it } from 'vitest';
import {
  addonMargin,
  attachBps,
  costPerUse,
  formatStars,
  hiddenPerUse,
  isLowRated,
  lowShareBps,
  marginPerUse,
  parseAddonReport,
  parseDishRatings,
  parseGuestDishLines,
  parseStars,
  ratingTrend,
  ratingsToSend,
} from './addonsRatings';

describe('add-on report', () => {
  const rep = parseAddonReport({
    bills: 2,
    lines: 4,
    options: [
      {
        option_id: 'oat',
        name: { th: 'oat' },
        group_name: { th: 'milk' },
        price_delta: 1500,
        times: 2,
        lines: 1,
        offer_lines: 3,
        offer_qty: 4,
        revenue: 3000,
        cost_known: true,
        cost: 3600,
        free_with_cost: false,
      },
      {
        option_id: 'cream',
        name: { th: 'cream', en: 'Cream' },
        group_name: { th: 'extra' },
        price_delta: 0,
        times: 1,
        lines: 1,
        offer_lines: 3,
        offer_qty: 4,
        revenue: 0,
        cost_known: true,
        cost: 600,
        free_with_cost: true,
      },
      {
        option_id: 'sweet',
        name: { th: 'less sweet' },
        group_name: { th: 'sweet' },
        times: '3',
        lines: 3,
        offer_lines: 0,
        revenue: 0,
        cost_known: false,
        cost: 0,
      },
    ],
    dishes: [
      {
        item_id: 'latte',
        name: { th: 'latte' },
        lines: 3,
        qty: 4,
        top: [{ option_id: 'oat', name: { th: 'oat' }, times: 2, lines: 1 }],
      },
    ],
  })!;
  it('parses the database answer', () => {
    expect(rep.options).toHaveLength(3);
    expect(rep.options[1]?.name).toEqual({ th: 'cream', en: 'Cream' });
    expect(rep.options[2]?.times).toBe(3);
    expect(rep.dishes[0]?.top[0]?.optionId).toBe('oat');
    expect(parseAddonReport('nope')).toBeNull();
  });
  it('computes attach rate, cost and margin per use', () => {
    const [oat, cream, sweet] = rep.options;
    expect(attachBps(oat!)).toBe(3_333);
    expect(attachBps(sweet!)).toBe(0);
    expect(costPerUse(oat!)).toBe(1_800);
    expect(costPerUse(sweet!)).toBeNull(); // unknown, not free
    expect(addonMargin(oat!)).toBe(-600);
    expect(marginPerUse(oat!)).toBe(-300);
    expect(marginPerUse(cream!)).toBe(-600);
    expect(marginPerUse(sweet!)).toBeNull();
    expect(cream!.freeWithCost).toBe(true);
  });
});

describe('dish ratings', () => {
  const rep = parseDishRatings({
    rule: { low_avg_x100: 400, min_count: 2, guest_on: true },
    totals: { count: 33, avg: 3.85, prev_count: 1, prev_avg: '5.00', guest: 32 },
    items: [
      {
        item_id: 'm',
        name: { th: 'mocha' },
        count: 32,
        avg: 3.88,
        low: 1,
        prev_count: 1,
        prev_avg: 5,
        flagged: true,
        comments: [{ rating: 3, comment: 'salty', at: '2026-12-04T10:00:00Z', source: 'staff' }],
      },
      {
        item_id: 'l',
        name: { th: 'latte' },
        count: 1,
        avg: 2,
        low: 1,
        prev_count: 0,
        prev_avg: null,
        flagged: false,
        comments: [],
      },
    ],
  })!;
  it('keeps averages as hundredths of a star', () => {
    expect(rep.totals.avgX100).toBe(385);
    expect(rep.totals.prevAvgX100).toBe(500);
    expect(rep.items[0]?.avgX100).toBe(388);
    expect(rep.items[1]?.prevAvgX100).toBeNull();
    expect(rep.items[0]?.comments[0]?.source).toBe('staff');
    expect(parseDishRatings(null)).toBeNull();
    expect(parseDishRatings({})?.rule).toEqual({ lowAvgX100: 350, minCount: 5, guestOn: true });
  });
  it('applies the shop rule like the database', () => {
    expect(isLowRated(rep.items[0]!, rep.rule)).toBe(true);
    expect(isLowRated(rep.items[1]!, rep.rule)).toBe(false); // too few ratings
    expect(isLowRated({ count: 9, avgX100: 400 }, rep.rule)).toBe(false); // exactly on the line is not low
    expect(lowShareBps(rep.items[0]!)).toBe(313);
    expect(ratingTrend(rep.items[0]!)).toBe(-112);
    expect(ratingTrend(rep.items[1]!)).toBeNull();
  });
  it('formats and reads star averages without floats', () => {
    expect(formatStars(388)).toBe('3.88');
    expect(formatStars(-112)).toBe('-1.12');
    expect(formatStars(500)).toBe('5.00');
    expect(formatStars(5)).toBe('0.05');
    expect(parseStars('3.5')).toBe(350);
    expect(parseStars('3,75')).toBe(375);
    expect(parseStars('0.9')).toBeNull();
    expect(parseStars('5.01')).toBeNull();
    expect(parseStars('abc')).toBeNull();
  });
  it('prepares what the guest sends: only open lines, whole stars, comments cut', () => {
    const lines = parseGuestDishLines({
      enabled: true,
      lines: [
        { id: 'a', name: { th: 'a' }, quantity: 1, rated: false },
        { id: 'b', name: { th: 'b' }, quantity: 2, rated: true },
        { name: { th: 'no id' } },
      ],
    });
    expect(lines.lines).toHaveLength(2);
    expect(parseGuestDishLines(null)).toEqual({ enabled: false, lines: [] });
    expect(
      ratingsToSend(
        {
          a: { rating: 4, comment: `  ${'x'.repeat(250)} ` },
          b: { rating: 5, comment: '' },
          z: { rating: 3, comment: '' },
        },
        lines.lines,
      ),
    ).toEqual([{ line_id: 'a', rating: 4, comment: 'x'.repeat(200) }]);
    expect(ratingsToSend({ a: { rating: 0, comment: '' } }, lines.lines)).toEqual([]);
  });
});

describe('hidden cost on options (migration 114)', () => {
  const opt = (o: Record<string, unknown>) =>
    parseAddonReport({
      options: [
        {
          option_id: 'x',
          name: { th: 'x' },
          group_name: { th: 'g' },
          times: 2,
          cost_known: true,
          cost: 3780,
          ...o,
        },
      ],
    })!.options[0]!;
  it('reads the hidden part and gives it per use', () => {
    const o = opt({ hidden_cost: 180 });
    expect(o.hiddenCost).toBe(180);
    expect(hiddenPerUse(o)).toBe(90);
  });
  it('is unknown before the migration and nothing when there is no hidden %', () => {
    expect(opt({}).hiddenCost).toBeNull();
    expect(hiddenPerUse(opt({}))).toBeNull();
    expect(hiddenPerUse(opt({ hidden_cost: 0 }))).toBeNull();
    expect(hiddenPerUse(opt({ hidden_cost: 50, cost_known: false }))).toBeNull();
  });
});
