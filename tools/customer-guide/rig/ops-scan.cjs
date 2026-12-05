// Scan feedback screenshots (5 Dec 2026): every scan shows the code it read.
// Stock scan box (found + not found), receive several items (line added), retail till (added + not found).
// Local rig only (see README.md). Shots → /tmp/cm/sg (then shrunk into tools/staff-guide/shots).
const { job, scrollToLoc } = require('./ops-lib.cjs');
(async () => {
  await job(
    { email: 'stockkeeper.demo', shop: 'Island Kitchen', vp: 'tablet', mode: 'back' },
    async ({ page, go, snap, step }) => {
      const box = () => page.getByRole('textbox', { name: 'สแกนหรือพิมพ์บาร์โค้ด' });
      const ready = () =>
        page
          .getByRole('button', { name: 'ใช้ใน 4 เมนู · รายละเอียด' })
          .first()
          .waitFor({ timeout: 15000 });
      await step('stock-found', async () => {
        await go('/stock', 3500);
        await ready();
        await box().fill('IK-OIL-1L');
        await box().press('Enter');
        await page.waitForTimeout(1800);
        await scrollToLoc(page, box(), 110);
        await snap('s-stock-scan-found');
        await scrollToLoc(page, page.getByText(/^รับของเข้า: /).first(), 110);
        await snap('s-stock-scan-goodsin');
      });
      await step('stock-none', async () => {
        await go('/stock', 3500);
        await ready();
        await box().fill('8850000000017');
        await box().press('Enter');
        await page.waitForTimeout(1200);
        await scrollToLoc(page, box(), 110);
        await snap('s-stock-scan-none');
      });
      await step('batch', async () => {
        await go('/stock', 3500);
        await page.getByRole('button', { name: /รับของหลายรายการ/ }).click();
        await page.waitForTimeout(1500);
        const h = page.getByRole('heading', { name: 'รับของหลายรายการ', exact: true });
        const scan = page.locator('#rb-scan');
        await scan.fill(process.env.BATCH_CODE || '8851234500017');
        await scan.press('Enter');
        await page.waitForTimeout(1200);
        await scrollToLoc(page, h, 110);
        await snap('r-receive-batch');
      });
    },
  );
  await job(
    {
      email: 'cashier.retail.demo',
      shop: 'Island Mart',
      device: 'Mart counter',
      vp: 'tablet',
      pick: /Demo Cashier \(Mart\)/,
    },
    async ({ page, go, snap, step, unlock }) => {
      await unlock();
      await step('till', async () => {
        await go('/sell', 3000);
        await page.getByRole('button', { name: 'เปิดออเดอร์ใหม่' }).click();
        await page.waitForTimeout(2500);
        await page.getByRole('button', { name: 'ค้นหาเมนู' }).first().click();
        await page.waitForTimeout(900);
        const scan = page.locator('#order-scan');
        await scan.fill('BTL-0001');
        await scan.press('Enter');
        await page.waitForTimeout(1200);
        await snap('s-till-scan-added');
        await scan.fill('9990000000');
        await scan.press('Enter');
        await page.waitForTimeout(1200);
        await snap('s-till-scan-none');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(1200);
        await snap('f06-retail-order');
        // a handheld scanner types the code + Enter with the search closed: the answer shows above the bottom row
        await page.evaluate(() => document.activeElement?.blur());
        await page.keyboard.type('SUN-0001', { delay: 15 });
        await page.keyboard.press('Enter');
        await page.waitForTimeout(900);
        await snap('s-till-wedge');
      });
    },
  );
})();
