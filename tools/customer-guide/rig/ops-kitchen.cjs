// Kitchen side of the restaurant-operations chapters: a set's dishes on the kitchen and bar screens, the kitchen
// screen's food-safety and breakdown buttons (tablet, Island Kitchen).
const { job, q } = require('./ops-lib.cjs');
const TBL = process.env.TBL || 'T1';
(async () => {
  const orderId = q(
    `select o.id from orders o join dining_tables t on t.id=o.table_id join stores s on s.id=o.store_id where s.name='Island Kitchen' and t.name='${TBL}' and o.status='open' limit 1`,
  );
  await job(
    {
      email: 'cashier.kitchen.demo',
      shop: 'Island Kitchen',
      device: 'Counter 1',
      vp: 'tablet',
      pick: /Demo Cashier \(Kitchen\)/,
    },
    async ({ page, go, step, unlock }) => {
      await unlock();
      await step('send', async () => {
        await go('/order/' + orderId, 3000);
        await page
          .getByRole('button', { name: /ส่งรายการ/ })
          .last()
          .click();
        await page.waitForTimeout(3000);
      });
    },
  );
  await job(
    {
      email: 'kds.kitchen.demo',
      shop: 'Island Kitchen',
      device: 'Kitchen screen',
      vp: 'tablet',
      pick: /Demo Kitchen screen/,
    },
    async ({ page, go, snap, step, unlock, buttons }) => {
      await unlock();
      await step('kds', async () => {
        await go('/kds', 4000);
        console.log('kds:', (await buttons()).join(' | ').slice(0, 700));
        await snap('r-kds-sets');
      });
      await step('breakdown', async () => {
        await page.getByRole('button', { name: 'แจ้งอุปกรณ์เสีย' }).first().click();
        await page.waitForTimeout(2500);
        await snap('r-kds-breakdown');
      });
      await step('fs', async () => {
        await go('/kds', 3500);
        await page.getByRole('button', { name: 'เช็กลิสต์ความปลอดภัยอาหาร' }).first().click();
        await page.waitForTimeout(2800);
        await page.getByRole('button', { name: 'ทำเช็กลิสต์' }).first().click();
        await page.waitForTimeout(1500);
        console.log('fs:', (await buttons()).join(' | ').slice(0, 600));
        await snap('r-fs-run');
      });
      await step('ready', async () => {
        await go('/kds', 3500);
        const ready = page.getByRole('button', { name: /พร้อม/ });
        const n = await ready.count();
        console.log('ready buttons', n);
      });
    },
  );
  await job(
    {
      email: 'bar.kitchen.demo',
      shop: 'Island Kitchen',
      device: 'Bar screen',
      vp: 'tablet',
      pick: /Demo Bar screen/,
    },
    async ({ page, go, snap, step, unlock }) => {
      await unlock();
      await step('bar', async () => {
        await go('/kds', 4000);
        await snap('r-kds-bar');
      });
    },
  );
})();
