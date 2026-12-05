// Every scan box writes what the camera read into its own box (5 Dec 2026, E2E flow T73): the real 📷 Scan button of
// each box is pressed with a fake camera (a canvas stream + a detector that "reads" a known code), then the box is
// photographed and its value checked. Local rig only (see README.md). Shots → /tmp/cm/ops (s2-*.png).
const { job, q, scrollToLoc } = require('./ops-lib.cjs');

const fakeCamera = () => {
  window.__scanCode = null;
  class FakeDetector {
    static async getSupportedFormats() {
      return ['qr_code', 'code_128', 'ean_13', 'data_matrix'];
    }
    async detect() {
      const c = window.__scanCode;
      if (!c) return [];
      window.__scanCode = null;
      return [{ rawValue: c, format: 'code_128' }];
    }
  }
  window.BarcodeDetector = FakeDetector;
  const md = navigator.mediaDevices || {};
  md.getUserMedia = async () => {
    const cv = document.createElement('canvas');
    cv.width = 320;
    cv.height = 240;
    const g = cv.getContext('2d');
    let n = 0;
    setInterval(() => {
      g.fillStyle = n++ % 2 ? '#334' : '#445';
      g.fillRect(0, 0, 320, 240);
    }, 50);
    return cv.captureStream(15);
  };
  try {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: md });
  } catch {
    /* already there */
  }
};

const results = [];
const scanner =
  (page) =>
  async (field, code, expect = code) => {
    const btn = page.getByRole('button', { name: `สแกน ${field} ด้วยกล้อง` }).first();
    await scrollToLoc(page, btn, 220);
    await page.evaluate((c) => (window.__scanCode = c), code);
    await btn.click();
    await page.waitForTimeout(1600);
    const value = await btn.evaluate(
      (b) => (b.closest('.scan-row') || b.parentElement).querySelector('input')?.value ?? '',
    );
    const ok = value === expect;
    results.push([field, code, value, ok]);
    console.log(ok ? 'OK  ' : 'BAD ', field, '→', JSON.stringify(value));
    await scrollToLoc(page, btn, 220);
  };

(async () => {
  const lotCode = q(
    "select l.code from stock_lots l join stores s on s.id=l.store_id where s.name='Island Kitchen' and l.code is not null limit 1",
  );
  const member = q('select member_code from customers where member_code is not null limit 1');
  await job(
    { email: 'owner.demo', shop: 'Island Kitchen', vp: 'tablet', mode: 'back' },
    async ({ page, go, snap, step, buttons }) => {
      await page.addInitScript(fakeCamera);
      const scan = scanner(page);
      const tab = async (t) => {
        await page.getByRole('tab', { name: t, exact: true }).first().click();
        await page.waitForTimeout(2400);
      };
      const ready = () =>
        page
          .getByRole('button', { name: /^ใช้ใน \d+ เมนู/ })
          .first()
          .waitFor({ timeout: 15000 });
      await step('lot report', async () => {
        await go('/stock', 3000);
        await tab('รายงานคลัง');
        await scan('ค้นหาวัตถุดิบหรือรหัสล็อต', lotCode);
        await snap('s2-lot-report');
      });
      await step('goods-in lot code', async () => {
        await go('/stock', 3000);
        await ready();
        await page.getByRole('button', { name: 'รับของเข้า', exact: true }).first().click();
        await page.waitForTimeout(900);
        await scan('รหัสล็อต (ไม่บังคับ)', 'MK-0605');
        await snap('s2-goodsin-lot');
      });
      await step('pack barcode', async () => {
        await go('/stock', 3000);
        await ready();
        await page
          .getByRole('button', { name: /^ใช้ใน \d+ เมนู/ })
          .first()
          .click();
        await page.waitForTimeout(1500);
        await scan('บาร์โค้ดของแพ็ก (ไม่บังคับ)', '8850000123457');
        await snap('s2-pack-barcode');
      });
      await step('label tester', async () => {
        await go('/stock', 3000);
        await page.getByRole('button', { name: /รับของหลายรายการ/ }).click();
        await page.waitForTimeout(1200);
        await page.getByRole('button', { name: 'ทดลองสแกนฉลาก' }).first().click();
        await page.waitForTimeout(800);
        await scan('สแกนฉลากที่นี่', ']C1010885123450001717261210310300150010LOT7');
        await page.waitForTimeout(600);
        await snap('s2-label-tester');
      });
      await step('insights lot', async () => {
        await go('/stock/insights', 3500);
        await page.getByRole('tab', { name: 'ล็อตและวันหมดอายุ' }).first().click();
        await page.waitForTimeout(1500);
        await scan('รหัสล็อต (ถ้ามี)', 'EXP-0605');
        await snap('s2-insights-lot');
      });
      await step('equipment serial', async () => {
        await go('/equipment', 3500);
        const add = page.getByRole('button', { name: 'เพิ่มอุปกรณ์' }).first();
        if (await add.isVisible().catch(() => false)) {
          await add.click();
          await page.waitForTimeout(700);
        }
        await scan('หมายเลขเครื่อง', 'SN-7781-2026');
        await snap('s2-equipment-serial');
      });
      await step('member search', async () => {
        await go('/customers', 3000);
        await scan('ค้นหาสมาชิก', member);
        await page.waitForTimeout(1200);
        await snap('s2-member-search');
      });
      console.log('buttons sample:', (await buttons()).slice(0, 5).join(' | '));
    },
  );
  await job(
    { email: 'owner.demo', shop: 'Island Mart', vp: 'tablet', mode: 'back' },
    async ({ page, go, snap, step, buttons }) => {
      await page.addInitScript(fakeCamera);
      const scan = scanner(page);
      await step('menu item barcode + sku', async () => {
        await go('/menu', 3500);
        const row = page.locator('li', { hasText: 'ครีมกันแดด' }).first();
        await row.getByRole('button', { name: 'แก้ไข', exact: true }).click();
        await page.waitForTimeout(1200);
        await scan('บาร์โค้ด (สแกนที่เครื่องรับเงิน)', '8851111222333');
        await scan('รหัส SKU (รหัสสินค้าของร้าน)', 'MART-TEST-1');
        await snap('s2-menu-codes');
      });
      console.log('mart buttons:', (await buttons()).slice(0, 30).join(' | '));
    },
  );
  await job(
    { email: 'owner.demo', shop: 'Breeze Café', vp: 'tablet', mode: 'back' },
    async ({ page, go, snap, step }) => {
      await page.addInitScript(fakeCamera);
      const scan = scanner(page);
      await step('option barcode', async () => {
        await go('/menu', 3500);
        await page.getByRole('tab', { name: 'ตัวเลือกเสริม' }).first().click();
        await page.waitForTimeout(1500);
        await page.getByRole('button', { name: 'แก้ไข', exact: true }).first().click();
        await page.waitForTimeout(1000);
        await page.getByRole('button', { name: 'แก้ไข', exact: true }).nth(1).click();
        await page.waitForTimeout(1000);
        await scan('บาร์โค้ด (สแกนที่เครื่องรับเงิน)', '8852222333440');
        await snap('s2-option-barcode');
      });
    },
  );
  const order = q(
    "select o.id from orders o join dining_tables t on t.id=o.table_id join stores s on s.id=o.store_id where s.name='Island Kitchen' and t.name='T2' and o.status='open' limit 1",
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
      await page.addInitScript(fakeCamera);
      const scan = scanner(page);
      await unlock();
      await step('promo code', async () => {
        await go('/order/' + order, 3500);
        await scan('พิมพ์รหัสโปรโมชัน', 'welcome10', 'WELCOME10');
        await snap('s2-promo-code');
      });
    },
  );
  console.log('RESULTS', JSON.stringify(results));
})();
