// STAFF-QUICK-GUIDES pictures of the stock keeper's second page (4 Dec 2026): the low-items purchase-order shortcut and its
// first draft, the count plans with their print buttons, and a printed count sheet (normal and blind). Stock keeper on a
// tablet at Island Kitchen; local rig only (see README.md). Nothing is saved: the drafts are closed unsaved and printing is
// stubbed (the sheet's HTML is kept and shown again under print media for the picture). Shots go to $OUT.
const { job, scrollToLoc } = require('./ops-lib.cjs');
(async () => {
  await job(
    { email: 'stockkeeper.demo', shop: 'Island Kitchen', vp: 'tablet', mode: 'back' },
    async ({ page, go, snap, step }) => {
      // the sheet is mounted only while it prints: keep its HTML when the page asks to print
      await page.addInitScript(() => {
        window.print = () => {
          const el = document.getElementById('print-root');
          window.__sheets = (window.__sheets || []).concat(el ? el.outerHTML : '');
        };
      });
      // a picture the guide shows at about 1.9 : 1, starting just above `loc`
      const snapFrom = async (name, loc, above = 24) => {
        const b = await loc.first().boundingBox();
        const y = Math.max(0, Math.round(b.y - above));
        await snap(name, { clip: { x: 100, y, width: 924, height: Math.min(486, 768 - y) } });
      };
      const tab = async (name) => {
        await page.getByRole('tab', { name, exact: true }).first().click();
        await page.waitForTimeout(1500);
      };
      await step('reorder', async () => {
        await go('/stock', 3500);
        const btn = page.getByRole('button', { name: /สร้างใบสั่งซื้อสินค้าใกล้หมด/ });
        const add = page.getByRole('button', { name: 'เพิ่มรายการสต็อก', exact: true });
        await scrollToLoc(page, add, 150);
        await snapFrom('n-reorder-btn', add);
        await btn.first().click();
        await page.waitForTimeout(2500);
        const note = page.getByText(/ร่างใบสั่งซื้อ \d+ จาก \d+/);
        await scrollToLoc(page, note, 110);
        await snapFrom('n-reorder-draft', note, 30);
      });
      await step('count plans', async () => {
        await go('/stock', 3500);
        await tab('การนับ');
        const plans = page.getByText(/ตั้งแผนการนับรายวัน/);
        await scrollToLoc(page, plans, 110);
        await snapFrom('n-count-plans', plans, 20);
      });
      const printSheet = async (plan, name) => {
        await go('/stock', 3500);
        await tab('การนับ');
        await page.evaluate(() => (window.__sheets = []));
        await page.getByRole('button', { name: `พิมพ์ใบนับของแผน ${plan}` }).click();
        await page.waitForTimeout(1200);
        const html = await page.evaluate(() => (window.__sheets || []).pop() || '');
        if (!html) throw new Error('no sheet printed for ' + plan);
        await page.evaluate((h) => {
          const box = document.createElement('div');
          box.innerHTML = h;
          const root = box.firstElementChild;
          // the picture shows the sheet as it is meant to print: on a white A4 width with its 10 mm margin.
          // NOTE: shell.css's receipt / QR print rules hide `body *` and nothing makes #print-root visible again, so the
          // app's own print came out blank when this was written (reported); the override below is for the picture only.
          const st = document.createElement('style');
          st.textContent =
            '#print-root, #print-root * { visibility: visible !important } #print-root { padding: 38px; background: #fff }';
          root.appendChild(st);
          document.body.appendChild(root);
        }, html);
        await page.setViewportSize({ width: 794, height: 1123 });
        await page.emulateMedia({ media: 'print' });
        await page.evaluate(() => window.scrollTo(0, 0));
        await snap(name, { clip: { x: 0, y: 0, width: 794, height: 600 } });
        await page.emulateMedia({ media: 'screen' });
        await page.setViewportSize({ width: 1024, height: 768 });
      };
      await step('sheet', () => printSheet('ตู้เย็นทุกวัน (เนื้อสัตว์)', 'n-count-print'));
      await step('sheet blind', () => printSheet('ของแห้งทุกวันจันทร์', 'n-count-print-blind'));
    },
  );
})();
