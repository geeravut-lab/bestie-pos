// Lot labels and stock by lot (5 Dec 2026): screenshots for STAFF-GUIDE ch. 17 and E2E flow T72. Run from this folder
// after the demo steps (rig README); writes /tmp/cm/sg/l-*.png, then shrink to 900 px JPEGs in tools/staff-guide/shots.
const { job, VP } = require('./sg.cjs');
VP.labels = { width: 1024, height: 768, dsf: 2.5 };
const stub = () =>
  (window.print = () => {
    document.getElementById('print-copy')?.remove();
    const r = document.getElementById('print-root');
    const c = r.cloneNode(true);
    c.id = 'print-copy';
    c.style.cssText =
      'display:block;position:fixed;top:0;left:0;z-index:99999;background:#fff;padding:8px';
    document.body.appendChild(c);
  });
const openDetail = async (page, go) => {
  await go('/stock', 3500);
  const li = page.locator('li.member-row').filter({ hasText: 'กุ้งสด' }).first();
  await li.getByRole('button', { name: /รายละเอียด/ }).click();
  await page.waitForTimeout(2500);
  return li;
};
(async () => {
  await job({ email: 'stockkeeper.demo', vp: 'tablet' }, async ({ page, snap, go }) => {
    await openDetail(page, go);
    await page
      .getByRole('heading', { name: 'ล็อตที่มีอยู่ (ใช้จากเก่าไปใหม่)' })
      .evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await page.evaluate(() => window.scrollBy(0, -90));
    await page.waitForTimeout(500);
    await snap('l-lot-table');
    await page.getByText('ตั้งค่าฉลากล็อต (กระดาษ จำนวนต่อล็อต)').click();
    await page.waitForTimeout(500);
    await page
      .getByText('ตั้งค่าฉลากล็อต (กระดาษ จำนวนต่อล็อต)')
      .evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(400);
    await snap('l-lot-label-settings');
  });
  await job({ email: 'stockkeeper.demo', vp: 'labels' }, async ({ page, go }) => {
    await page.addInitScript(() => {
      try {
        localStorage.setItem('bestie-lot-label-size', 'a4-3x8');
      } catch {}
    });
    await openDetail(page, go);
    await page.evaluate(stub);
    await page.evaluate(() =>
      [...document.querySelectorAll('button')]
        .find((b) => /^พิมพ์ฉลากทุกล็อต/.test(b.innerText))
        ?.click(),
    );
    await page.waitForTimeout(900);
    const labs = page.locator('#print-copy .lot-label');
    const a = await labs.nth(0).boundingBox();
    const b = await labs.nth(Math.min(5, (await labs.count()) - 1)).boundingBox();
    await page.screenshot({
      path: '/tmp/cm/sg/l-lot-labels.png',
      clip: {
        x: a.x - 6,
        y: a.y - 6,
        width: b.x + b.width - a.x + 12,
        height: b.y + b.height - a.y + 12,
      },
    });
    console.log('shot l-lot-labels');
  });
  await job({ email: 'stockkeeper.demo', vp: 'tablet' }, async ({ page, snap, go }) => {
    await go('/stock', 3500);
    const li = page.locator('li.member-row').filter({ hasText: 'กุ้งสด' }).first();
    await li.getByRole('button', { name: 'รับของเข้า' }).click();
    await page.waitForTimeout(1200);
    const packs = page.getByLabel('จำนวนแพ็ก');
    await packs.fill('3');
    await page.getByLabel('ยอดที่จ่ายรวม (บาท)').fill('960');
    await page
      .getByLabel('รหัสล็อต (ไม่บังคับ)')
      .fill('MK-0512')
      .catch(() => {});
    await page.getByRole('button', { name: 'บันทึกรับของ' }).click();
    await page.waitForTimeout(2500);
    await page
      .getByRole('button', { name: 'พิมพ์ฉลากล็อต' })
      .evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(400);
    await snap('l-receive-saved');
  });
  await job({ email: 'stockkeeper.demo', vp: 'tablet' }, async ({ page, snap, go }) => {
    await go('/stock', 3000);
    await page.getByRole('tab', { name: 'รายงานคลัง' }).click();
    await page.waitForTimeout(4500);
    const rep = page.getByRole('region', { name: 'สต็อกรายล็อต' });
    await rep.evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await page.evaluate(() => window.scrollBy(0, -80));
    await page.waitForTimeout(600);
    await snap('l-lot-report');
    await rep.getByLabel('ค้นหาวัตถุดิบหรือรหัสล็อต').fill('กุ้ง');
    await page.waitForTimeout(800);
    await rep.evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await page.evaluate(() => window.scrollBy(0, -80));
    await page.waitForTimeout(400);
    await snap('l-lot-report-find');
  });
})();
