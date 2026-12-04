// Guest table page: rate the dishes that reached the table (phone, Island Kitchen, no account).
const { job, q, BASE } = require('./ops-lib.cjs');
const TBL = process.env.TBL || 'T1';
const TOKEN = q(
  `select t.qr_token from dining_tables t join stores s on s.id=t.store_id where s.name='Island Kitchen' and t.name='${TBL}'`,
);
(async () => {
  await job({ email: 'waiter.kitchen.demo', vp: 'phone' }, async ({ page, snap, step }) => {
    await step('guest', async () => {
      await page.evaluate(() => localStorage.removeItem('sb-127-auth-token')).catch(() => {});
      await page.goto(BASE + '/t/' + TOKEN);
      await page.waitForTimeout(4500);
      const h = page.getByText('ให้คะแนนอาหาร', { exact: true }).first();
      await h.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy(0, -60));
      await snap('r-guest-rate');
      await page
        .getByRole('button', { name: /^5 ดาว/ })
        .first()
        .click();
      await page
        .getByRole('button', { name: /^4 ดาว/ })
        .nth(1)
        .click()
        .catch(() => {});
      await page.waitForTimeout(500);
      await snap('r-guest-rate2');
    });
  });
})();
