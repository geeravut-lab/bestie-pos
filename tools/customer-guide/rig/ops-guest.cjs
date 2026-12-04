// Waiter phone (staff incentive card, served lines) and the guest table page's dish stars (phone, Island Kitchen).
const { job, q, BASE } = require('./ops-lib.cjs');
const TBL = process.env.TBL || 'T1';
const NUM = q(
  `select o.number from orders o join dining_tables t on t.id=o.table_id join stores s on s.id=o.store_id where s.name='Island Kitchen' and t.name='${TBL}' and o.status='open' limit 1`,
);
const TOKEN = q(
  `select t.qr_token from dining_tables t join stores s on s.id=t.store_id where s.name='Island Kitchen' and t.name='${TBL}'`,
);
(async () => {
  for (const [email, device, pick] of [
    ['bar.kitchen.demo', 'Bar screen', /Demo Bar screen/],
    ['kds.kitchen.demo', 'Kitchen screen', /Demo Kitchen screen/],
  ])
    await job(
      { email, shop: 'Island Kitchen', device, vp: 'tablet', pick },
      async ({ page, go, step, unlock }) => {
        await unlock();
        await step('bump ' + email, async () => {
          await go('/kds', 3500);
          const card = page
            .locator('article, li, section, div.kds-ticket')
            .filter({ hasText: NUM });
          const b = card.last().getByRole('button', { name: 'เสร็จแล้ว' });
          if (await b.count()) await b.first().click();
          await page.waitForTimeout(1500);
        });
      },
    );
  await job(
    {
      email: 'waiter.kitchen.demo',
      shop: 'Island Kitchen',
      device: 'Waiter handheld',
      vp: 'phone',
      pick: /Demo Waiter/,
    },
    async ({ page, go, snap, step, unlock, buttons }) => {
      await unlock();
      await step('home', async () => {
        await go('/', 3000);
        await snap('r-waiter-home');
        await page.mouse.wheel(0, 500);
        await snap('r-waiter-home2');
      });
      await step('incentive', async () => {
        await go('/incentive', 3000);
        await snap('r-incentive-phone');
      });
      await step('ready', async () => {
        await go('/ready', 3000);
        console.log('ready:', (await buttons()).join(' | ').slice(0, 400));
        await snap('r-ready');
        const b = page.getByRole('button', { name: /เสิร์ฟแล้ว/ });
        const n = await b.count();
        for (let i = 0; i < n; i++) {
          await b
            .first()
            .click()
            .catch(() => {});
          await page.waitForTimeout(900);
        }
      });
    },
  );
  await job(
    { email: 'waiter.kitchen.demo', vp: 'phone' },
    async ({ page, snap, step, buttons }) => {
      await step('guest', async () => {
        await page.evaluate(() => localStorage.removeItem('sb-127-auth-token')).catch(() => {});
        await page.goto(BASE + '/t/' + TOKEN);
        await page.waitForTimeout(4000);
        console.log('guest:', (await buttons()).join(' | ').slice(0, 900));
        const h = page.getByText(/ให้ดาว|รีวิว|คะแนน/).first();
        await h.scrollIntoViewIfNeeded().catch(() => {});
        await page.waitForTimeout(500);
        await snap('r-guest-rate');
      });
    },
  );
})();
