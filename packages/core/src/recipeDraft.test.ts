import { describe, expect, it } from 'vitest';
import { draftRows, matchItem, parseRecipeDraft, toBase } from './recipeDraft';

const items = [
  { id: 'fs', name: { th: 'น้ำปลา', en: 'Fish sauce' }, unit: 'ml' as const },
  { id: 'pr', name: { th: 'น้ำปลาร้า' }, unit: 'ml' as const },
  { id: 'chili', name: { th: 'พริกขี้หนู' }, unit: 'g' as const },
  { id: 'egg', name: { th: 'ไข่ไก่', en: 'Egg' }, unit: 'pcs' as const },
];

describe('recipe draft (round 1c)', () => {
  it('reads only the JSON shape and drops anything else', () => {
    const d = parseRecipeDraft(
      'Sure! {"portions": 4, "lines": [{"name": "น้ำปลา", "qty": 4, "unit": "tbsp"}, {"name": "salt", "qty": "a pinch", "unit": "g"}, {"name": "x", "qty": 1, "unit": "oz"}]}',
    );
    expect(d).toEqual({ portions: 4, lines: [{ name: 'น้ำปลา', qty: 4, unit: 'tbsp' }] });
    expect(parseRecipeDraft('no json here')).toBeNull();
  });
  it('converts honestly: spoons only into millilitres, never grams', () => {
    expect(toBase(2, 'tbsp', 'ml')).toBe(30);
    expect(toBase(2, 'tbsp', 'g')).toBeNull();
    expect(toBase(0.25, 'kg', 'g')).toBe(250);
    expect(toBase(1, 'pcs', 'g')).toBeNull();
  });
  it('matches the most specific name of the shop', () => {
    expect(matchItem('น้ำปลา', items)?.id).toBe('fs');
    expect(matchItem('น้ำปลาร้าต้มสุก', items)?.id).toBe('pr');
    expect(matchItem('fish sauce', items)?.id).toBe('fs');
    expect(matchItem('กระเทียม', items)).toBeNull();
  });
  it('gives the amount per portion in the item unit, and leaves what it cannot place for a person', () => {
    const rows = draftRows(
      {
        portions: 4,
        lines: [
          { name: 'น้ำปลา', qty: 4, unit: 'tbsp' },
          { name: 'พริกขี้หนู', qty: 2, unit: 'tbsp' },
          { name: 'ไข่ไก่', qty: 4, unit: 'pcs' },
          { name: 'กระเทียม', qty: 20, unit: 'g' },
        ],
      },
      items,
    );
    expect(rows.map((r) => [r.itemId, r.perPortion])).toEqual([
      ['fs', 15],
      ['chili', null],
      ['egg', 1],
      [null, null],
    ]);
  });
});
