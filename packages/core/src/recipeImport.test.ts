import { describe, expect, it } from 'vitest';
import {
  exactMatch,
  parseRecipeCsv,
  planRecipeImport,
  readRecipeUnit,
  recipeImportPayload,
} from './recipeImport';
import type { StockUnit } from './stock';

const menu = [
  { id: 'm-fried', name: { th: 'ข้าวผัด', en: 'Fried rice' } },
  { id: 'm-omelette', name: { th: 'ไข่เจียว', en: 'Omelette' } },
  { id: 'm-soup', name: { th: 'ต้มยำ', en: 'Tom yum' } },
];
const items: { id: string; name: { th: string; en?: string }; unit: StockUnit }[] = [
  { id: 'rice', name: { th: 'ข้าวสวย', en: 'Cooked rice' }, unit: 'g' },
  { id: 'egg', name: { th: 'ไข่ไก่', en: 'Egg' }, unit: 'pcs' },
  { id: 'sauce', name: { th: 'น้ำปลา', en: 'Fish sauce' }, unit: 'ml' },
  { id: 'sugar', name: { th: 'น้ำตาล', en: 'Sugar' }, unit: 'g' },
];

describe('recipe units', () => {
  it('reads Thai and English unit words, spoons and cups included', () => {
    expect(readRecipeUnit('กรัม')).toBe('g');
    expect(readRecipeUnit('kg')).toBe('kg');
    expect(readRecipeUnit('กก.')).toBe('kg');
    expect(readRecipeUnit('มล.')).toBe('ml');
    expect(readRecipeUnit('ลิตร')).toBe('l');
    expect(readRecipeUnit('ฟอง')).toBe('pcs');
    expect(readRecipeUnit('ช้อนโต๊ะ')).toBe('tbsp');
    expect(readRecipeUnit('Tablespoon')).toBe('tbsp');
    expect(readRecipeUnit('ช้อนชา')).toBe('tsp');
    expect(readRecipeUnit('tsp')).toBe('tsp');
    expect(readRecipeUnit('ถ้วย')).toBe('cup');
    expect(readRecipeUnit('handful')).toBeNull();
    expect(readRecipeUnit('')).toBeNull();
  });
});

describe('parseRecipeCsv', () => {
  it('finds the columns by their Thai header and reads every row', () => {
    const p = parseRecipeCsv(
      '\uFEFFเมนู,วัตถุดิบ,ปริมาณ,หน่วย,จำนวนที่,ใช้ได้ %\n' +
        'ข้าวผัด,ข้าวสวย,800,กรัม,4,\n' +
        'ข้าวผัด,น้ำปลา,2,ช้อนโต๊ะ,4,90%\n',
    );
    expect(p.missing).toEqual([]);
    expect(p.problems).toEqual([]);
    expect(p.rows).toEqual([
      {
        line: 2,
        dish: 'ข้าวผัด',
        ingredient: 'ข้าวสวย',
        qty: 800,
        unit: 'g',
        portions: 4,
        yieldBps: null,
      },
      {
        line: 3,
        dish: 'ข้าวผัด',
        ingredient: 'น้ำปลา',
        qty: 2,
        unit: 'tbsp',
        portions: 4,
        yieldBps: 9000,
      },
    ]);
  });

  it('English headers; portions default to 1; every bad row is listed by its line', () => {
    const p = parseRecipeCsv(
      'Dish,Ingredient,Qty,Unit,Portions,Usable %\n' +
        'Omelette,Egg,2,pcs,,\n' +
        ',Egg,2,pcs,,\n' +
        'Omelette,,2,pcs,,\n' +
        'Omelette,Egg,abc,pcs,,\n' +
        'Omelette,Egg,0,pcs,,\n' +
        'Omelette,Egg,2,handful,,\n' +
        'Omelette,Egg,2,pcs,0,\n' +
        'Omelette,Egg,2,pcs,1,140\n',
    );
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({ dish: 'Omelette', portions: 1, yieldBps: null });
    expect(p.problems).toEqual([
      { line: 3, reason: 'dish' },
      { line: 4, reason: 'ingredient' },
      { line: 5, reason: 'number' },
      { line: 6, reason: 'number' },
      { line: 7, reason: 'unit' },
      { line: 8, reason: 'portions' },
      { line: 9, reason: 'yield' },
    ]);
  });

  it('says which required columns are missing and reads nothing then', () => {
    const p = parseRecipeCsv('Dish,Ingredient,Unit\nOmelette,Egg,pcs\n');
    expect(p.missing).toEqual(['quantity']);
    expect(p.rows).toEqual([]);
  });

  it('stops at the row limit and says so', () => {
    const body = Array.from({ length: 5 }, () => 'Omelette,Egg,2,pcs').join('\n');
    const p = parseRecipeCsv(`Dish,Ingredient,Quantity,Unit\n${body}\n`, 3);
    expect(p.rows).toHaveLength(3);
    expect(p.tooMany).toBe(true);
  });
});

describe('planRecipeImport', () => {
  it('matches by exact name, converts to the item unit per portion, and marks recipes it replaces', () => {
    const parsed = parseRecipeCsv(
      'dish,ingredient,quantity,unit,portions,yield\n' +
        'Fried rice,Cooked rice,0.8,kg,4,\n' +
        'Fried rice,ไข่ไก่,4,ฟอง,4,\n' +
        'Fried rice,fish  sauce,2,tbsp,4,85\n' +
        'ไข่เจียว,Egg,2,pcs,,\n',
    );
    const plan = planRecipeImport(parsed, menu, items, new Set(['m-fried']));
    expect(plan.problems).toEqual([]);
    expect(plan.skipped).toEqual([]);
    expect(plan.dishes).toEqual([
      {
        menuItemId: 'm-fried',
        dish: 'Fried rice',
        replaces: true,
        lines: [
          {
            line: 2,
            itemId: 'rice',
            ingredient: 'Cooked rice',
            quantity: 200,
            unit: 'g',
            yieldBps: null,
          },
          { line: 3, itemId: 'egg', ingredient: 'ไข่ไก่', quantity: 1, unit: 'pcs', yieldBps: null },
          // 2 tablespoons = 30 ml for 4 portions = 7.5 → 8 ml a portion
          {
            line: 4,
            itemId: 'sauce',
            ingredient: 'fish  sauce',
            quantity: 8,
            unit: 'ml',
            yieldBps: 8500,
          },
        ],
      },
      {
        menuItemId: 'm-omelette',
        dish: 'ไข่เจียว',
        replaces: false,
        lines: [
          { line: 5, itemId: 'egg', ingredient: 'Egg', quantity: 2, unit: 'pcs', yieldBps: null },
        ],
      },
    ]);
    expect(recipeImportPayload('s1', plan.dishes)).toEqual({
      store_id: 's1',
      dishes: [
        {
          menu_item_id: 'm-fried',
          lines: [
            { item_id: 'rice', quantity: 200 },
            { item_id: 'egg', quantity: 1 },
            { item_id: 'sauce', quantity: 8, yield_bps: 8500 },
          ],
        },
        { menu_item_id: 'm-omelette', lines: [{ item_id: 'egg', quantity: 2 }] },
      ],
    });
  });

  it('never guesses: a spoon of something kept in grams, an unknown name or a repeat leaves the whole dish out', () => {
    const parsed = parseRecipeCsv(
      'dish,ingredient,quantity,unit\n' +
        'Fried rice,Cooked rice,200,g\n' +
        'Fried rice,Sugar,1,tsp\n' +
        'Omelette,Egg,2,pcs\n' +
        'Omelette,Egg,1,pcs\n' +
        'Tom yum,Lemongrass,10,g\n' +
        'Pad thai,Egg,1,pcs\n',
    );
    const plan = planRecipeImport(parsed, menu, items);
    expect(plan.problems).toEqual([
      { line: 3, reason: 'convert' },
      { line: 5, reason: 'duplicate' },
      { line: 6, reason: 'no_item' },
      { line: 7, reason: 'no_dish' },
    ]);
    expect(plan.dishes).toEqual([]);
    expect(plan.skipped).toEqual(['Fried rice', 'Omelette', 'Tom yum']);
  });

  it('two dishes with the same name are not picked from', () => {
    const twice = [...menu, { id: 'm-fried-2', name: { th: 'ข้าวผัด' } }];
    expect(exactMatch('ข้าวผัด', twice)).toBe('ambiguous');
    expect(exactMatch('Fried Rice', menu)).toMatchObject({ id: 'm-fried' });
    // containing the name is not enough (fried rice with prawns is another dish)
    expect(exactMatch('ข้าว', menu)).toBeNull();
    const plan = planRecipeImport(
      parseRecipeCsv('dish,ingredient,quantity,unit\nข้าวผัด,Egg,1,pcs\n'),
      twice,
      items,
    );
    expect(plan.problems).toEqual([{ line: 2, reason: 'ambiguous' }]);
  });

  it('a dish with more than 60 ingredients is left out', () => {
    const many = Array.from({ length: 61 }, (_, i) => ({
      id: `i${i}`,
      name: { th: `x${i}` },
      unit: 'g' as StockUnit,
    }));
    const body = many.map((m) => `Omelette,${m.name.th},1,g`).join('\n');
    const plan = planRecipeImport(
      parseRecipeCsv(`dish,ingredient,quantity,unit\n${body}\n`),
      menu,
      many,
    );
    expect(plan.dishes).toEqual([]);
    expect(plan.problems).toEqual([{ line: 62, reason: 'too_many' }]);
  });
});
