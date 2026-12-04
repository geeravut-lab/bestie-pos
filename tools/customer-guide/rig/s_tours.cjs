// Tour booking page (customer guide t01–t03): pick a tour, seats, name + phone, book.
const { T, BASE, open, shot, pick } = require('./lib.cjs');
(async () => {
  const { browser, page } = await open();
  await page.goto(`${BASE}/tour/${T.stores.find((s) => s.name === 'Island Tours').tour}`);
  await page.waitForTimeout(2500);
  await shot(page, 't01-tours');
  const v = await page.$eval(
    '#tbk-slot',
    (e) => [...e.options].find((o) => o.value && !o.disabled)?.value,
  );
  await page.locator('#tbk-slot').selectOption(v);
  await page.waitForTimeout(400);
  await page.locator('#tbk-seats').fill('2');
  await page.locator('#tbk-name').fill('Lena Hoffmann');
  await page.locator('#tbk-phone').fill('0891234588');
  await shot(page, 't02-filled', { full: true });
  await page.locator('button[type=submit]').first().click();
  await page.waitForTimeout(2500);
  await shot(page, 't03-done', { full: true });
  await browser.close();
})();
