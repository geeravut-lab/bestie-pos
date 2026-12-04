// STAFF-GUIDE pictures of the two pick-several sheets (owner order 4 Dec): the menu item's food tags and a spa service's
// types. Owner on a tablet; local rig only (see README.md). Shots: r-food-tags, r-spa-types (OUT, default /tmp/cm/ops).
const { job } = require('./ops-lib.cjs');
(async () => {
  await job(
    { email: 'owner.demo', shop: 'Island Kitchen', vp: 'tablet' },
    async ({ page, go, snap, step, buttons }) => {
      await step('food-tags', async () => {
        await go('/menu', 3500);
        // the first four Edit buttons are the categories; the fifth is the first dish
        await page.getByRole('button', { name: 'แก้ไข', exact: true }).nth(4).click();
        await page.waitForTimeout(1200);
        await page
          .getByRole('button', { name: /ส่วนผสมและลักษณะอาหาร/ })
          .first()
          .click();
        await page.waitForTimeout(700);
        const d = page.getByRole('dialog');
        for (const n of ['กุ้ง/หอย/ปู', 'ไข่'])
          await d
            .getByRole('button', { name: n, exact: true })
            .click()
            .catch(() => {});
        await snap('r-food-tags');
        await d.getByRole('button', { name: 'ยืนยัน' }).click();
        await page.waitForTimeout(500);
        await page
          .getByText('ส่วนผสมและลักษณะอาหาร')
          .first()
          .evaluate((e) => e.scrollIntoView({ block: 'center' }));
        await snap('r-food-tags2');
      });
    },
  );
  await job(
    { email: 'owner.demo', shop: 'Lotus Spa', vp: 'tablet' },
    async ({ page, go, snap, step }) => {
      await step('spa-types', async () => {
        await go('/spa-advisor', 3500);
        const btn = page.locator('fieldset.form-row button').first();
        await btn.scrollIntoViewIfNeeded();
        await btn.click();
        await page.waitForTimeout(700);
        await snap('r-spa-types');
      });
    },
  );
})();
