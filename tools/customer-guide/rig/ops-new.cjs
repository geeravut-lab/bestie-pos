// Screens of the 4 Dec 2026 additions: scan to fill a new stock item (owner, tablet, Island Kitchen), the guest table
// page's dish search (phone, no account) and the system-flows menu item (owner tablet, waiter phone).
// Local rig only (see README.md). Writes ONE temporary barcode on a Breeze Café stock item and removes it again.
const { job, q, scrollToLoc, BASE } = require('./ops-lib.cjs');
const TOKEN = q(
  `select t.qr_token from dining_tables t join stores s on s.id=t.store_id where s.name='Island Kitchen' and t.name='T1'`,
);
const SISTER = '8851234567895';
const setSister = (v) =>
  q(
    `update stock_items i set barcode=${v ? `'${v}'` : 'null'} from stores s where s.id=i.store_id and s.name='Breeze Café' and i.name->>'th'='นมโอ๊ต'`,
  );
(async () => {
  await job(
    { email: 'owner.demo', shop: 'Island Kitchen', vp: 'tablet', mode: 'back' },
    async ({ page, go, snap, step }) => {
      const openAdd = async () => {
        await go('/stock', 3500);
        await page.getByRole('button', { name: 'เพิ่มรายการสต็อก', exact: true }).first().click();
        await page.waitForTimeout(900);
        const form = page.getByRole('form', { name: 'เพิ่มรายการสต็อก' });
        await scrollToLoc(page, form, 160);
        return form;
      };
      const lookup = async (form, code) => {
        await form.locator('#st-barcode').fill(code);
        await form.locator('#st-barcode').press('Enter');
        await page.waitForTimeout(code === SISTER ? 2500 : 9000);
      };
      await step('form', async () => {
        await openAdd();
        await snap('n-stock-add');
      });
      await step('exists', async () => {
        const form = await openAdd();
        await lookup(form, '8851234500017');
        await snap('n-stock-exists');
      });
      await step('sister', async () => {
        setSister(SISTER);
        try {
          const form = await openAdd();
          await lookup(form, SISTER);
          await snap('n-stock-sister');
        } finally {
          setSister(null);
        }
      });
      await step('unknown', async () => {
        const form = await openAdd();
        await lookup(form, '8850000000017');
        await snap('n-stock-unknown');
      });
      await step('flows menu', async () => {
        await go('/', 3000);
        const g = page.getByText('คู่มือ', { exact: true }).first();
        await g.scrollIntoViewIfNeeded().catch(() => {});
        await page.waitForTimeout(500);
        await snap('n-flows-sidebar');
        await go('/help/flows', 6000);
        await snap('n-flows-page');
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
    async ({ page, go, snap, step, unlock }) => {
      await unlock();
      await step('more', async () => {
        await go('/', 2500);
        await page.getByRole('button', { name: /เพิ่มเติม/ }).last().click();
        await page.waitForTimeout(900);
        const item = page.locator('.more-sheet').getByText('ผังขั้นตอนการทำงาน').first();
        await item.scrollIntoViewIfNeeded();
        await page.waitForTimeout(700);
        await snap('n-flows-more');
        await page.locator('#more-search').fill('ผัง');
        await page.waitForTimeout(700);
        await snap('n-flows-more-search');
      });
    },
  );
  await job({ email: 'waiter.kitchen.demo', vp: 'phone' }, async ({ page, snap, step }) => {
    const box = () => page.locator('#gs-info-q');
    const search = async (text) => {
      await box().fill(text);
      await page.getByRole('button', { name: 'ค้นหา', exact: true }).click();
      await page.waitForTimeout(1500);
    };
    await step('guest search', async () => {
      await page.evaluate(() => localStorage.removeItem('sb-127-auth-token')).catch(() => {});
      await page.goto(BASE + '/t/' + TOKEN);
      await page.waitForTimeout(4500);
      await scrollToLoc(page, box(), 120);
      await snap('n-guest-box');
      await search('เขียวหวาน');
      await scrollToLoc(page, box(), 120);
      await snap('n-guest-found');
      await search('ต้มยำ');
      await scrollToLoc(page, page.locator('.guest-search-bar'), 140);
      await snap('n-guest-found2');
      await search('พิซซ่า');
      await scrollToLoc(page, box(), 120);
      await snap('n-guest-none');
      await search('ไวไฟ');
      await scrollToLoc(page, box(), 120);
      await snap('n-guest-info');
    });
  });
})();
