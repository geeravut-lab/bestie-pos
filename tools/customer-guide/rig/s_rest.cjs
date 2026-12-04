const { T, BASE, open, shot, buttons } = require('./lib.cjs');
(async () => {
  const { browser, page } = await open();
  const tok = T.tables.find((t) => t.store === 'Island Kitchen' && t.name === 'T3').token;
  await page.goto(`${BASE}/t/${tok}`);
  await page.waitForTimeout(2000);
  await shot(page, 'r01-table-top');
  await page
    .getByRole('button', { name: /เลือกอาหารที่เหมาะกับคุณ/ })
    .first()
    .click();
  await page.waitForTimeout(500);
  await page.getByRole('dialog').getByRole('button', { name: 'ไม่มีหมู' }).click();
  await shot(page, 'r02a-filter-sheet', { wait: 600 });
  await page.getByRole('dialog').getByRole('button', { name: 'ยืนยัน' }).click();
  await page
    .locator('.guest-filter-bar')
    .evaluate((e) => e.scrollIntoView({ block: 'start' }))
    .catch(() => {});
  await page.evaluate(() => window.scrollBy(0, -12));
  await shot(page, 'r02-filter', { wait: 900 });
  await page.getByRole('button', { name: 'ล้างตัวกรอง' }).first().click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /ผัดไทยกุ้งสด/ }).click();
  await shot(page, 'r03-options');
  await page.getByText('ไข่ดาว').click();
  await page.getByRole('button', { name: /ใส่ตะกร้า/ }).click();
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: /ชาเย็น/ }).click();
  await page.waitForTimeout(500);
  const b1 = await buttons(page);
  console.log('sheet2:', b1.slice(-8).join(' | '));
  await page.getByRole('button', { name: /ใส่ตะกร้า/ }).click();
  await page.waitForTimeout(800);
  console.log('after add:', (await buttons(page)).slice(-10).join(' | '));
  await page
    .getByText('ตะกร้าของคุณ')
    .first()
    .evaluate((e) => e.scrollIntoView({ block: 'start' }))
    .catch(() => {});
  await page.evaluate(() => window.scrollBy(0, -220));
  await shot(page, 'r04-basket');
  await page.getByRole('button', { name: /สั่งอาหาร \(2\)/ }).click();
  await page.waitForTimeout(1800);
  console.log('after send:', (await buttons(page)).slice(0, 14).join(' | '));
  await shot(page, 'r05-sent');
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'r05b-sent-top');
  const call = page.getByRole('button', { name: 'เรียกพนักงาน' });
  await call.click();
  await page.waitForTimeout(1200);
  await shot(page, 'r06-call');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('button', { name: 'ขอเช็คบิล' }).click();
  await page.waitForTimeout(1200);
  console.log('bill:', (await buttons(page)).slice(0, 20).join(' | '));
  await shot(page, 'r07-bill');
  await page.evaluate(() => window.scrollTo(0, 99999));
  await shot(page, 'r08-bottom');
  await browser.close();
})();
