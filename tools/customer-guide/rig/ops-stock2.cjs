// Stock screens part 2: import, receiving several items, label tester, recipe, place, count (tablet, Island Kitchen).
const { job, scrollToLoc } = require('./ops-lib.cjs');
(async () => {
  await job(
    { email: 'stockkeeper.demo', shop: 'Island Kitchen', vp: 'tablet', mode: 'back' },
    async ({ page, go, snap, step, buttons }) => {
      const tab = async (t) => {
        await page.getByRole('tab', { name: t, exact: true }).first().click();
        await page.waitForTimeout(2400);
      };
      await step('import', async () => {
        await go('/stock', 3500);
        await page.getByRole('button', { name: 'นำเข้ารายการสต็อกจากไฟล์' }).click();
        await page.waitForTimeout(1200);
        await scrollToLoc(page, page.getByText('นำเข้ารายการสต็อกจากไฟล์ CSV'), 110);
        await snap('r-stock-import');
      });
      await step('batch', async () => {
        await go('/stock', 3500);
        await page.getByRole('button', { name: /รับของหลายรายการ/ }).click();
        await page.waitForTimeout(1500);
        const h = page.getByRole('heading', { name: 'รับของหลายรายการ', exact: true });
        await scrollToLoc(page, h, 110);
        console.log('batch:', (await buttons()).slice(20, 60).join(' | '));
        const scan = page.getByLabel(/สแกน/).last();
        await scan.fill('8851234500017');
        await scan.press('Enter');
        await page.waitForTimeout(1200);
        await scrollToLoc(page, h, 110);
        await snap('r-receive-batch');
        await page.getByRole('button', { name: 'ทดลองสแกนฉลาก' }).first().click();
        await page.waitForTimeout(900);
        const inp = page.getByLabel('สแกนฉลากที่นี่');
        await inp.fill(']C1010885123450001717261210310300150010LOT7');
        await inp.press('Enter');
        await page.waitForTimeout(1200);
        await scrollToLoc(page, page.getByText('ทดลองสแกนฉลาก').last(), 110);
        await snap('r-label-tester');
      });
      await step('recipe', async () => {
        await go('/stock', 3200);
        await tab('สูตรและต้นทุน');
        const sel = page.getByLabel('เลือกเมนู');
        await sel.selectOption({ label: 'ต้มยำกุ้ง' });
        await page.waitForTimeout(2200);
        await scrollToLoc(page, sel, 120);
        await snap('r-recipe');
        await page.mouse.wheel(0, 700);
        await snap('r-recipe2');
      });
      await step('place', async () => {
        await go('/stock', 3200);
        await tab('ที่เก็บแยก');
        await page.getByRole('button', { name: 'เปิดดู' }).first().click();
        await page.waitForTimeout(2200);
        await scrollToLoc(page, page.getByText('ครัวอาหารพนักงาน').first(), 110);
        await snap('r-place-open');
        console.log('place:', (await buttons()).slice(20, 50).join(' | '));
      });
      await step('count', async () => {
        await go('/stock', 3200);
        await tab('การนับ');
        await page.getByRole('button', { name: 'เริ่มนับ' }).first().click();
        await page.waitForTimeout(2200);
        await scrollToLoc(page, page.getByText('ตู้เย็นทุกวัน (เนื้อสัตว์)').first(), 110);
        await snap('r-count-sheet');
      });
    },
  );
})();
