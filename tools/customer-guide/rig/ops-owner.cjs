// Owner / manager back-office screens of the restaurant-operations chapters (tablet, Island Kitchen).
const { job, scrollToLoc } = require('./ops-lib.cjs');
(async () => {
  await job(
    { email: 'owner.demo', shop: 'Island Kitchen', vp: 'tablet', mode: 'back' },
    async ({ page, go, snap, step, buttons }) => {
      const btn = async (name, w = 2200) => {
        await page.getByRole('button', { name, exact: true }).first().click();
        await page.waitForTimeout(w);
      };
      const tabOrBtn = async (name, w = 2400) => {
        const t = page.getByRole('tab', { name, exact: true });
        if (await t.count()) await t.first().click();
        else await page.getByRole('button', { name, exact: true }).first().click();
        await page.waitForTimeout(w);
      };
      const below = async (loc, n, off = 110) => {
        await scrollToLoc(page, loc, off);
        await snap(n);
      };
      await step('pnl', async () => {
        await go('/pnl', 3500);
        await below(page.getByRole('table').first(), 'r-pnl-days', 150);
        for (const [t, n] of [
          ['ค่าใช้จ่ายร้าน', 'r-pnl-expenses'],
          ['เป้าและการเตือน', 'r-pnl-targets'],
          ['เงินจูงใจ', 'r-pnl-incentive'],
        ]) {
          await go('/pnl', 3000);
          await tabOrBtn(t);
          await below(
            page
              .getByRole('tab', { name: t, exact: true })
              .or(page.getByRole('button', { name: t, exact: true })),
            n,
          );
        }
      });
      await step('exceptions', async () => {
        await go('/exceptions', 3500);
        await below(page.getByRole('table').first(), 'r-exceptions', 230);
        await tabOrBtn('เลี้ยงรับรอง');
        await below(
          page
            .getByRole('tab', { name: 'เลี้ยงรับรอง', exact: true })
            .or(page.getByRole('button', { name: 'เลี้ยงรับรอง', exact: true })),
          'r-comps-report',
        );
      });
      await step('events', async () => {
        await go('/events', 3500);
        await snap('r-events');
        await page.getByRole('button', { name: 'เปิดดู' }).nth(1).click();
        await page.waitForTimeout(2800);
        console.log('event:', (await buttons()).slice(5, 60).join(' | '));
        await snap('r-event-open');
        await page.mouse.wheel(0, 700);
        await snap('r-event-open2');
        await page.mouse.wheel(0, 700);
        await snap('r-event-open3');
        await go('/events', 3000);
        await page.getByRole('button', { name: 'เปิดดู' }).first().click();
        await page.waitForTimeout(2800);
        console.log('event0:', (await buttons()).slice(5, 60).join(' | '));
        await snap('r-event-chef');
      });
      await step('offmenu', async () => {
        await go('/offmenu', 3500);
        await snap('r-offmenu');
      });
      await step('guests', async () => {
        await go('/guests-zones', 3500);
        await snap('r-party');
        await tabOrBtn('โซน / ชั้น');
        await snap('r-zones');
        await page.mouse.wheel(0, 600);
        await snap('r-zones2');
      });
      await step('lenses', async () => {
        for (const [t, n] of [
          ['กำไรต่อนาทีครัว', 'r-lens-minute'],
          ['สั่งคู่กัน', 'r-lens-pairs'],
          ['ขายไม่ได้เพราะของหมด', 'r-lens-soldout'],
          ['ตัวเลือกเสริม', 'r-lens-addons'],
          ['คะแนนรีวิว', 'r-lens-ratings'],
        ]) {
          await go('/menu-lenses', 3200);
          await tabOrBtn(t, 2800);
          await below(
            page
              .getByRole('tab', { name: t, exact: true })
              .or(page.getByRole('button', { name: t, exact: true })),
            n,
          );
        }
      });
      await step('fridges', async () => {
        await go('/fridges', 3500);
        await snap('r-fridges');
        await below(page.getByRole('button', { name: 'รายวัน', exact: true }), 'r-fridge-kpi', 200);
      });
      await step('portal', async () => {
        await go('/portal', 3500);
        await snap('r-portal');
      });
      await step('labour', async () => {
        await go('/labour', 4000);
        await snap('r-labour');
        await page.mouse.wheel(0, 650);
        await snap('r-labour2');
      });
      await step('food-safety', async () => {
        await go('/food-safety', 3500);
        await snap('r-food-safety');
        await page.mouse.wheel(0, 700);
        await snap('r-food-safety2');
      });
      await step('equipment', async () => {
        await go('/equipment', 3500);
        await snap('r-equipment');
        await page.mouse.wheel(0, 700);
        await snap('r-equipment2');
      });
      await step('delivery', async () => {
        await go('/delivery', 3500);
        await below(page.getByRole('button', { name: 'อ่านไฟล์' }), 'r-delivery-statement', 300);
        await page.getByRole('button', { name: 'เปิดดูการเทียบยอด' }).first().click();
        await page.waitForTimeout(2500);
        await snap('r-delivery-recon');
      });
      await step('reports', async () => {
        await go('/reports', 3500);
        console.log('reports:', (await buttons()).slice(5, 40).join(' | '));
        await snap('r-reports-top');
      });
    },
  );
})();
