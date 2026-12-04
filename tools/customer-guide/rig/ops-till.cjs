// Till screens of the restaurant-operations chapters: party chips, comp, off-menu dish with a manager PIN
// (tablet, Island Kitchen, Counter 1, signed in as the cashier account).
const { job } = require('./ops-lib.cjs');
const TBL = process.env.TBL || 'T4';
(async () => {
  await job(
    {
      email: 'cashier.kitchen.demo',
      shop: 'Island Kitchen',
      device: 'Counter 1',
      vp: 'tablet',
      pick: /Demo Cashier \(Kitchen\)/,
    },
    async ({ page, go, snap, step, unlock, buttons }) => {
      await unlock();
      await step('party', async () => {
        await go('/tables', 3000);
        await page
          .getByRole('button', { name: new RegExp('^' + TBL) })
          .first()
          .click();
        await page.waitForTimeout(800);
        await page.getByRole('dialog').getByRole('button', { name: '4', exact: true }).click();
        await page.getByText('ข้อมูลแขกเพิ่ม (ไม่บังคับ)').click();
        await page.waitForTimeout(600);
        const kind = page.getByRole('dialog').locator('select[id$="-type"]');
        await kind.selectOption({ label: 'ครอบครัว' }).catch(() => {});
        await page
          .getByRole('dialog')
          .locator('select[id$="-origin"]')
          .selectOption({ label: 'ต่างชาติ' })
          .catch(() => {});
        await page.waitForTimeout(400);
        console.log('party:', (await buttons()).join(' | ').slice(0, 900));
        await snap('r-party-chips');
        await page.getByRole('button', { name: 'เริ่มสั่งอาหาร' }).click();
        await page.waitForTimeout(2600);
      });
      await step('order', async () => {
        const tiles = page.locator('.till-tile:not([disabled])');
        for (const i of [0, 2]) {
          await tiles.nth(i).click();
          await page.waitForTimeout(500);
          if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape');
        }
        await page.waitForTimeout(600);
        console.log('order:', (await buttons()).join(' | ').slice(0, 900));
        await page.getByRole('button', { name: 'เครื่องมืออื่น' }).first().click();
        await page.waitForTimeout(800);
        console.log('more:', (await buttons()).join(' | ').slice(0, 900));
        await snap('r-till-more');
      });
      await step('offmenu', async () => {
        await page.getByRole('button', { name: 'เพิ่มเมนูนอกรายการ (PIN ผู้จัดการ)' }).click();
        await page.waitForTimeout(1200);
        await page.getByLabel('ชื่อจาน').fill('กะเพราเนื้อไม่ใส่ถั่วฝักยาว');
        await page.getByLabel('ราคาต่อจาน (บาท)').fill('180');
        const base = page.getByLabel('ทำจากเมนูตั้งต้น (ไม่บังคับ)');
        const opts = await base.locator('option').allInnerTexts();
        console.log('base opts:', opts.join(' | ').slice(0, 400));
        const pick = opts.find((o) => /กะเพรา/.test(o)) || opts[1];
        await base.selectOption({ label: pick });
        await page.waitForTimeout(2000);
        console.log('offmenu:', (await buttons()).join(' | ').slice(0, 900));
        await snap('r-offmenu-pin');
        await page.getByText('สลับวัตถุดิบจากเมนูตั้งต้น').scrollIntoViewIfNeeded();
        await page
          .getByRole('combobox', { name: /ใช้แทนด้วย/ })
          .first()
          .selectOption({ index: 2 })
          .catch(() => {});
        await snap('r-offmenu-pin2');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
      });
      await step('comp', async () => {
        await page.getByRole('button', { name: 'เครื่องมืออื่น' }).first().click();
        await page.waitForTimeout(800);
        await page
          .getByRole('dialog')
          .getByRole('button', { name: 'ปิด', exact: true })
          .first()
          .click()
          .catch(() => {});
        await page.getByRole('button', { name: 'เลี้ยงรับรองบิลนี้' }).click();
        await page.waitForTimeout(1200);
        await page
          .locator('#comp-reason')
          .selectOption({ label: 'การตลาด / แขกพิเศษ / อินฟลูเอนเซอร์' })
          .catch((e) => console.log('comp reason:', String(e).slice(0, 160)));
        await page
          .getByText('เลี้ยงรับรองทั้งบิล (ผู้จัดการอนุมัติ)')
          .scrollIntoViewIfNeeded()
          .catch(() => {});
        await snap('r-comp-sheet');
        await page.keyboard.press('Escape');
      });
    },
  );
})();
