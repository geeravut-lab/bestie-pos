// Local rig check of the 4 Dec evening fixes (phone): the order screen's send button with nothing to send, and the
// area / floor picker in "Arrange the rooms".
const { job } = require('./ops-lib.cjs');
const ORDER = process.env.ORDER;
(async () => {
  await job(
    {
      email: 'cashier.kitchen.demo',
      shop: 'Island Kitchen',
      device: 'Counter 1',
      vp: 'phone',
      pick: /Demo Cashier \(Kitchen\)/,
    },
    async ({ page, go, snap, step, unlock }) => {
      await unlock();
      await step('order', async () => {
        await go('/order/' + ORDER, 3500);
        await snap('fix-send');
      });
    },
  );
  await job(
    { email: 'owner.demo', shop: 'Palm Resort', vp: 'phone' },
    async ({ page, go, snap, step, buttons }) => {
      await step('rooms', async () => {
        await go('/folio', 3500);
        await page.getByRole('button', { name: 'ผัง', exact: true }).first().click();
        await page.waitForTimeout(500);
        await page.getByRole('button', { name: 'จัดผังห้อง' }).first().click();
        await page.waitForTimeout(800);
        const room = page.locator('.plan-edit-table').filter({ hasText: '102' }).first();
        await room.dispatchEvent('pointerdown').catch(() => {});
        await room.click({ force: true });
        await page.waitForTimeout(600);
        const sel = page.locator('select[id^="room-zone-"]');
        await sel.scrollIntoViewIfNeeded();
        console.log('options:', (await sel.locator('option').allInnerTexts()).join(' | '));
        await snap('fix-zone');
        await sel.selectOption({ label: 'Garden' });
        await page.waitForTimeout(300);
        console.log('picked:', await sel.inputValue());
        await snap('fix-zone-picked');
        await sel.selectOption({ index: (await sel.locator('option').count()) - 1 });
        await page.waitForTimeout(400);
        await page.locator('input[id$="-new"]').fill('ชั้น 2');
        await snap('fix-zone-new');
      });
    },
  );
})();
