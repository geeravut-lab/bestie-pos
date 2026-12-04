import { describe, expect, it } from 'vitest';
import { searchMenuItems } from './guestCart';

const menu = {
  categories: [
    { id: 'c-main', name: { th: 'แกง', en: 'Curries' } },
    { id: 'c-drink', name: { th: 'เครื่องดื่ม', en: 'Drinks' } },
  ],
  items: [
    { id: 'tom', categoryId: 'c-main', name: { th: 'ต้มยำกุ้ง', en: 'Tom yum goong' } },
    {
      id: 'green',
      categoryId: 'c-main',
      name: { th: 'แกงเขียวหวานไก่', en: 'Green curry with chicken' },
    },
    { id: 'red', categoryId: 'c-main', name: { th: 'แกงแดง', en: 'Red curry' } },
    { id: 'tea', categoryId: 'c-drink', name: { th: 'ชาเย็น', en: 'Thai iced tea' } },
  ],
};

describe('searchMenuItems (the guest page search finds dishes, no AI)', () => {
  it('finds a Thai word inside a Thai name', () => {
    expect(searchMenuItems(menu, 'เขียวหวาน')).toEqual(['green']);
  });
  it('ignores case, spaces and punctuation in English', () => {
    expect(searchMenuItems(menu, ' GREEN-curry ')).toEqual(['green']);
  });
  it('puts names that start with the words first, then contains, then the category', () => {
    expect(searchMenuItems(menu, 'แกง')).toEqual(['green', 'red', 'tom']);
    expect(searchMenuItems(menu, 'curr')).toEqual(['green', 'red', 'tom']); // "Curries" is the category
  });
  it('leaves out categories the page may not show now, and caps the list', () => {
    expect(searchMenuItems(menu, 'tea', new Set(['c-main']))).toEqual([]);
    expect(searchMenuItems(menu, 'แกง', undefined, 1)).toEqual(['green']);
  });
  it('an empty query finds nothing', () => {
    expect(searchMenuItems(menu, '  ')).toEqual([]);
  });
});
