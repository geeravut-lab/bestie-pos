// Screenshots for the quick guides (4 Dec 2026): the guest table page's set menu ("choose a main") and dish stars
// (phone, Island Kitchen, no account) and the cashier's search drawer with the 📷 Scan button (tablet, Counter 1).
// Local rig only (see README.md). Shots: q-set-tiles, q-set-options2, q-rate2 → tools/customer-guide/shots/q01–q03;
// r-till-scan → tools/staff-guide/shots.
const { job, q, BASE, scrollToLoc } = require('./ops-lib.cjs');
const tok = (t) =>
  q(
    `select t.qr_token from dining_tables t join stores s on s.id=t.store_id where s.name='Island Kitchen' and t.name='${t}'`,
  );
const SET_TBL = process.env.SET_TBL || 'T3'; // any table: the set is only put in the basket, never ordered
const RATE_TBL = process.env.RATE_TBL || 'T1'; // a bill with served lines not rated yet (ops-till / ops-kitchen leave one)
const SCAN_TBL = process.env.SCAN_TBL || 'T2'; // an open bill
(async () => {
  await job({ email: 'waiter.kitchen.demo', vp: 'phone' }, async ({ page, snap, step }) => {
    await step('set', async () => {
      await page.goto(BASE + '/t/' + tok(SET_TBL));
      await page.waitForTimeout(4500);
      await page.evaluate(() => localStorage.removeItem('sb-127-auth-token')).catch(() => {});
      const tile = page.getByText('ชุดกลางวันเลือกจานหลัก').first();
      await scrollToLoc(page, tile, 260);
      await snap('q-set-tiles');
      await tile.click();
      await page.waitForTimeout(1200);
      await page.getByText('ผัดไทยกุ้งสด').last().click();
      await snap('q-set-options2');
    });
    await step('rate', async () => {
      await page.goto(BASE + '/t/' + tok(RATE_TBL));
      await page.waitForTimeout(4500);
      await scrollToLoc(page, page.getByText('ให้คะแนนอาหาร', { exact: true }), 230);
      await page
        .getByRole('button', { name: /^5 ดาว/ })
        .first()
        .click();
      await page
        .getByRole('button', { name: /^4 ดาว/ })
        .nth(1)
        .click()
        .catch(() => {});
      await snap('q-rate2'); // not sent: the stars stay unrated for the next run
    });
  });
  const order = q(
    `select o.id from orders o join dining_tables t on t.id=o.table_id join stores s on s.id=o.store_id where s.name='Island Kitchen' and t.name='${SCAN_TBL}' and o.status='open' limit 1`,
  );
  await job(
    {
      email: 'cashier.kitchen.demo',
      shop: 'Island Kitchen',
      device: 'Counter 1',
      vp: 'tablet',
      pick: /Demo Cashier \(Kitchen\)/,
    },
    async ({ page, go, snap, step, unlock }) => {
      await unlock();
      await step('scan', async () => {
        await go('/order/' + order, 3500);
        await page.getByRole('button', { name: 'ค้นหาเมนู' }).first().click();
        await page.waitForTimeout(900);
        await page.locator('#order-scan').fill('ผัด');
        await snap('r-till-scan');
      });
    },
  );
})();
