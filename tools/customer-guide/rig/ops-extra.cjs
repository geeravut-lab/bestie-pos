// Extra screens: delivery money box on the till, set sales spread in Reports, AI recipe draft box, manager home.
const { job, scrollToLoc } = require('./ops-lib.cjs');
(async () => {
  await job(
    {
      email: 'cashier.kitchen.demo',
      shop: 'Island Kitchen',
      device: 'Counter 1',
      vp: 'tablet',
      pick: /Demo Cashier \(Kitchen\)/,
    },
    async ({ page, go, snap, step, unlock, buttons }) => {
      await unlock();
      await step('delivery', async () => {
        await go('/sell', 3000);
        await page.getByRole('button', { name: 'ออเดอร์เดลิเวอรี่ใหม่' }).click();
        await page.waitForTimeout(2600);
        const tiles = page.locator('.till-tile:not([disabled])');
        await tiles.nth(1).click();
        await page.waitForTimeout(500);
        if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'เครื่องมืออื่น' }).click();
        await page.waitForTimeout(900);
        const promo = page.getByLabel('โปรที่ร้านออก (บาท)');
        await promo.scrollIntoViewIfNeeded();
        await page
          .getByText(/LINE MAN|Grab/)
          .first()
          .scrollIntoViewIfNeeded()
          .catch(() => {});
        console.log('dlv:', (await buttons()).join(' | ').slice(0, 700));
        await snap('r-delivery-box');
      });
    },
  );
  await job(
    { email: 'owner.demo', shop: 'Island Kitchen', vp: 'tablet', mode: 'back' },
    async ({ page, go, snap, step }) => {
      await step('spread', async () => {
        await go('/reports', 3500);
        await page
          .getByRole('button', { name: '7 วันล่าสุด' })
          .click()
          .catch(() => {});
        await page
          .getByRole('tab', { name: 'ตามเมนู', exact: true })
          .or(page.getByRole('button', { name: 'ตามเมนู', exact: true }))
          .first()
          .click();
        await page.waitForTimeout(2500);
        await page.getByText('กระจายยอดขายเซ็ตไปยังเมนูลูก').click();
        await page.waitForTimeout(2500);
        await scrollToLoc(page, page.getByText('กระจายยอดขายเซ็ตไปยังเมนูลูก'), 640);
        await snap('r-report-sets');
      });
      await step('ai-recipe', async () => {
        await go('/stock', 3200);
        await page.getByRole('tab', { name: 'สูตรและต้นทุน', exact: true }).click();
        await page.waitForTimeout(2000);
        await page.getByLabel('เลือกเมนู').selectOption({ label: 'แกงเขียวหวานไก่' });
        await page.waitForTimeout(2000);
        await page
          .getByRole('button', { name: /ร่างสูตรด้วย AI/ })
          .first()
          .click();
        await page.waitForTimeout(1000);
        await scrollToLoc(page, page.getByText(/AI/).last(), 300);
        await snap('r-ai-recipe');
      });
    },
  );
  await job(
    { email: 'manager.demo', shop: 'Island Kitchen', vp: 'tablet', mode: 'back' },
    async ({ go, snap, step, page }) => {
      await step('home', async () => {
        await go('/', 3800);
        await snap('r-manager-home');
        await page.mouse.wheel(0, 600);
        await snap('r-manager-home2');
      });
    },
  );
})();
