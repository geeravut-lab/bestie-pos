// Stock keeper / owner screens of the restaurant-operations chapters (tablet, Island Kitchen).
const { job, scrollToLoc } = require('./ops-lib.cjs');
(async () => {
  await job(
    { email: 'stockkeeper.demo', shop: 'Island Kitchen', vp: 'tablet', mode: 'back' },
    async ({ page, go, snap, step }) => {
      const tab = async (t) => {
        await page.getByRole('tab', { name: t, exact: true }).first().click();
        await page.waitForTimeout(2400);
      };
      await step('list', async () => {
        await go('/stock', 3500);
        await snap('r-stock-top');
        await scrollToLoc(page, page.getByText('นำเข้ารายการสต็อกจากไฟล์'), 160);
        await snap('r-stock-list');
      });
      await step('detail', async () => {
        const row = page.locator('li.member-row', { hasText: 'กุ้งสด' }).first();
        await row.getByRole('button', { name: /ใช้ใน/ }).click();
        await page.waitForTimeout(2200);
        const panel = page.getByRole('region', { name: /รายละเอียด/ });
        await scrollToLoc(page, panel, 110);
        await snap('r-stock-detail');
        await page.mouse.wheel(0, 640);
        await snap('r-stock-detail2');
        await panel.getByRole('button', { name: 'ปิด', exact: true }).click();
        await page.waitForTimeout(500);
      });
      await step('receive', async () => {
        const row = page.locator('li.member-row', { hasText: 'กุ้งสด' }).first();
        await row.getByRole('button', { name: 'รับของเข้า' }).click();
        await page.waitForTimeout(900);
        await page.getByLabel('จำนวนแพ็ก').fill('2');
        await page.getByLabel('ยอดที่จ่ายรวม (บาท)').fill('720');
        await page.waitForTimeout(500);
        const form = page.getByRole('form', { name: /รับของเข้า/ });
        await scrollToLoc(page, form, 110);
        await snap('r-stock-receive');
        await form
          .getByRole('button', { name: 'ปิด', exact: true })
          .click()
          .catch(() => {});
        await page.waitForTimeout(500);
      });
      await step('import', async () => {
        await go('/stock', 3200);
        await page.getByRole('button', { name: 'นำเข้ารายการสต็อกจากไฟล์' }).click();
        await page.waitForTimeout(1000);
        await scrollToLoc(page, page.getByRole('button', { name: 'นำเข้ารายการสต็อกจากไฟล์' }), 110);
        await snap('r-stock-import');
      });
      await step('batch', async () => {
        await go('/stock', 3200);
        await page.getByRole('button', { name: /รับของหลายรายการ/ }).click();
        await page.waitForTimeout(1500);
        await scrollToLoc(page, page.getByRole('button', { name: /รับของหลายรายการ/ }), 110);
        await snap('r-receive-batch');
      });
      await step('recipes', async () => {
        await go('/stock', 3200);
        await tab('สูตรและต้นทุน');
        await snap('r-recipes-top');
      });
      for (const [t, n] of [
        ['ที่เก็บแยก', 'r-places'],
        ['การนับ', 'r-counts'],
        ['ใกล้หมดอายุ', 'r-expiry'],
        ['รายงานคลัง', 'r-stock-report'],
      ])
        await step(n, async () => {
          await go('/stock', 3200);
          await tab(t);
          await scrollToLoc(page, page.getByRole('tab', { name: t, exact: true }), 110);
          await snap(n);
        });
      await step('supplier', async () => {
        await go('/supplier-prices', 3500);
        await snap('r-supplier-prices');
      });
    },
  );
})();
