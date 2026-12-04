// Builds docs/STAFF-QUICK-GUIDES.pdf (one A5 page per role: cashier, waiter, kitchen, manager, front desk, stock keeper
// (two pages: daily work; purchase orders, count sheets and new items), manager's daily control) and
// docs/staff-quick-guides/*.jpg. Each page points to its STAFF-GUIDE chapters and E2E flows.
// Screenshots come from tools/staff-guide/shots. Run: node tools/quick-guides/build-staff.mjs
import { readFileSync, existsSync, mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const require = createRequire(import.meta.url);
const fontDir = join(
  root,
  'node_modules/.pnpm/@fontsource-variable+noto-sans-thai@5.3.0/node_modules/@fontsource-variable/noto-sans-thai/files',
);
const b64 = (p) => readFileSync(p).toString('base64');
const img = (n) => {
  const p = join(root, 'tools/staff-guide/shots', `${n}.jpg`);
  if (!existsSync(p)) throw new Error(`missing ${n}`);
  return `data:image/jpeg;base64,${b64(p)}`;
};

// ref: [STAFF-GUIDE chapters, E2E-TEST-GUIDE flows]
const PAGES = [
  {
    key: 'cashier',
    icon: '💵',
    title: 'แคชเชียร์',
    sub: 'แท็บเล็ตที่เคาน์เตอร์ · เปิดกะ ขาย รับชำระ ปิดกะ',
    layout: 'grid',
    shots: [
      ['t02-pin', 'แตะชื่อ ใส่ PIN'],
      ['till-order', 'หน้าสั่งอาหาร: แตะรูปเมนู'],
      ['r-till-scan', 'ค้นหาเมนู หรือ 📷 สแกน ด้วยกล้อง'],
      ['r-till-more', 'เครื่องมืออื่น: เลี้ยงรับรอง เมนูนอกรายการ'],
    ],
    steps: [
      '<b>เข้าใช้งาน:</b> แตะชื่อตัวเอง ใส่ PIN → "กะ" ใส่เงินในลิ้นชักแล้วกด "เปิดกะ" (หรือกดจากแถบบนผังโต๊ะ)',
      '<b>เปิดบิล:</b> โต๊ะ → แตะโต๊ะว่าง เลือกจำนวนคน (กด "ข้อมูลแขกเพิ่ม" ใส่ผู้ใหญ่/เด็ก เลือกกลุ่มแขกจากช่อง drop-down ได้ ไม่บังคับ) → "เริ่มสั่งอาหาร" หรือ ขาย → "ออเดอร์ใหม่" (คาเฟ่: เลขบิลคือเลขคิว)',
      '<b>หาเมนู:</b> แตะรูป หรือแว่นขยาย พิมพ์ชื่อไทย/อังกฤษ · บาร์โค้ด: เครื่องสแกน หรือปุ่ม <b>📷 สแกน</b> เปิดกล้อง (iPhone/iPad ก็ได้) · สมาชิก: ค้นเบอร์/รหัส หรือสแกน QR บัตร',
      'แถวล่าง: <b>ส่งรายการ</b> (ส่งแล้วแก้ไม่ได้) · <b>พักบิล</b> · <b>เก็บเงิน</b> · แขกขอบิล: แตะโต๊ะ → <b>พิมพ์ใบแจ้งยอด</b> · เงินสด: ยอดเร็วหรือแป้นตัวเลข เงินทอนบนแถบเหลือง · PromptPay/บัตร: <b>รอระบบยืนยันเอง</b> ห้ามปิดบิลจากสลิป',
      '<b>เครื่องมืออื่น (⋯):</b> "เพิ่มเมนูนอกรายการ (PIN ผู้จัดการ)" ใส่ชื่อ ราคา ส่งครัว/บาร์ แล้วให้ผู้จัดการแตะชื่อใส่ PIN · "เลี้ยงรับรองบิลนี้" เลือกเหตุผล ผู้อนุมัติใส่ PIN บิลปิดเป็น 0 บาท',
      'ก่อนเดินออก กด <b>ล็อกเครื่อง</b> · ปิดกะ: นับเงินจริงใส่ในหน้า "กะ" ส่วนต่างไปถึงผู้จัดการ · มีเช็กลิสต์หน้าร้านถึงเวลา ทำจากเมนู เช็กลิสต์ความปลอดภัยอาหาร',
    ],
    ask: '<b>ขอผู้จัดการ (ใส่ PIN):</b> ยกเลิกรายการที่ส่งแล้ว · <b>ยกเลิกโต๊ะทั้งบิล</b> · ส่วนลด · <b>เลี้ยงรับรอง</b> · <b>เมนูนอกรายการ</b> · คืนเงิน/คืนสินค้า · <b>ไม่เคยมีปุ่มถอน Credit เป็นเงินสด</b> และ Credit ใช้ได้เฉพาะร้านของบริษัทเดียวกัน',
    ref: ['บท 3, 4, 18', 'T02–T04 T50 T57 T58 T60 T62'],
  },
  {
    key: 'waiter',
    icon: '🍽️',
    title: 'พนักงานเสิร์ฟ / รับออเดอร์',
    sub: 'มือถือหรือแท็บเล็ตเล็ก · เปิดโต๊ะ สั่ง ส่งครัว เสิร์ฟ',
    layout: 'phones',
    shots: [
      ['r-waiter-home', 'หน้าแรก: เงินจูงใจของร้าน'],
      ['w02-tables', 'ผังโต๊ะ'],
      ['w03-table-order', 'สั่งอาหาร'],
      ['r-ready', 'พร้อมเสิร์ฟ: จานในเซ็ต'],
    ],
    steps: [
      '<b>เข้าใช้งาน:</b> แตะชื่อ ใส่ PIN เมนูอยู่แถบล่าง (หน้าแรก โต๊ะ สั่ง พร้อมเสิร์ฟ เพิ่มเติม) · หน้าแรกมี<b>เงินจูงใจของร้าน</b> (วันชนะ และส่วนโดยประมาณของคุณ)',
      '<b>โต๊ะ:</b> สีบอกสถานะ ว่าง · รออาหาร · เสิร์ฟครบ · พิมพ์บิลแล้ว · แขกสั่งผ่าน QR · แดง = <b>แขกเรียก</b> ไปถึงแล้วกด "รับทราบ"',
      '<b>สั่ง:</b> แตะโต๊ะว่าง เลือกจำนวนคน ("ข้อมูลแขกเพิ่ม": ผู้ใหญ่/เด็ก และช่อง drop-down กลุ่มแขก มาจากไหน ไม่บังคับ ไม่มีเน็ตก็บันทึกได้) แตะรูปเมนู ใส่โน้ตเรื่องแพ้อาหาร แล้วกด <b>ส่งรายการ</b>',
      'ออเดอร์ที่แขกสั่งเองผ่าน QR ขึ้นเป็น "รายการจากแขก" ให้ตรวจแล้วกดส่ง',
      '<b>พร้อมเสิร์ฟ:</b> ครัวกดเสร็จแล้ว รายการขึ้นที่นี่ (เซ็ตแสดงจานในเซ็ตใต้ชื่อ) เสิร์ฟแล้วกด "เสิร์ฟแล้ว"',
      '<b>ลูกค้าบอกคะแนน:</b> บิล → บรรทัดที่เสิร์ฟแล้ว → <b>"บันทึกดาวที่ลูกค้าให้"</b> 1–5 ดาว (แขกให้ดาวเองจาก QR ที่โต๊ะได้ด้วย)',
    ],
    ask: '<b>เสิร์ฟไม่มีสิทธิ์:</b> รับชำระเงิน · ยกเลิกรายการที่ส่งแล้ว · ลดราคา · ดูรายงาน ให้ขอผู้จัดการ/แคชเชียร์ · เน็ตหลุดสั่งและส่งครัวได้ รอซิงก์ทีหลัง (ดูจุดสถานะบนแถบบน)',
    ref: ['บท 5, 18, 19', 'T04 T08 T56 T60–T62'],
  },
  {
    key: 'kitchen',
    icon: '👨‍🍳',
    title: 'ครัวและบาร์',
    sub: 'แท็บเล็ตติดผนัง · จอครัว ตั๋วครัว เช็กลิสต์ และแจ้งเสีย',
    layout: 'wide',
    shots: [
      ['r-kds-sets', 'จอครัว: จานในเซ็ตเยื้องใต้ชื่อเซ็ต และปุ่มด้านบน'],
      ['r-fs-run', 'เช็กลิสต์ความปลอดภัยอาหาร: ตอบทีละข้อ'],
    ],
    steps: [
      '<b>เข้าใช้งาน:</b> บัญชีครัว/บาร์ประจำเครื่อง เห็นเฉพาะตั๋วของสถานีตัวเอง ตั๋วเรียงเก่าก่อน <b>ตั๋วใหม่ต้องมีเน็ต</b> ถ้าจอแจ้งออฟไลน์ ให้ต่อเน็ตก่อน',
      'ทำเสร็จกด <b>"เสร็จแล้ว"</b> → ขึ้นที่ "พร้อมเสิร์ฟ" กดผิดกด "ย้อนกลับ" ได้ 1 ขั้น · สีบอกเวลารอ: เหลือง 8 นาที แดง 15 นาที ทำสีแดงก่อน · แสงจ้ากด "จอสีเข้ม"',
      '<b>เซ็ต:</b> จานในเซ็ตเยื้องใต้ชื่อเซ็ต (จำนวนเซ็ต × จำนวนต่อเซ็ต) ครัวเห็นอาหาร บาร์เห็นเครื่องดื่ม กดเสร็จแล้วทั้งบรรทัดของเซ็ต',
      '<b>"เช็กลิสต์ความปลอดภัยอาหาร"</b> (ปุ่มบนจอ): ถึงเวลาแล้วกด "ทำเช็กลิสต์" ตอบใช่/ไม่ใช่ หรือใส่อุณหภูมิ ข้อไม่ผ่านต้องเลือกวิธีแก้และเขียนหมายเหตุ ข้อสำคัญไม่ผ่าน ผู้จัดการได้แจ้งทันที · จากหน้านั้นกด "บันทึกอุณหภูมิตู้เย็น" ตามรอบ',
      '<b>"แจ้งอุปกรณ์เสีย"</b> (ปุ่มบนจอ): เลือกอุปกรณ์ เขียนว่าเสียอย่างไร ติ๊ก "ด่วน" ถ้าทำงานต่อไม่ได้ ผู้จัดการได้แจ้ง',
      '<b>ตั๋วพิมพ์:</b> ถ้ามีเครื่องพิมพ์ครัว ตั๋วภาษาไทยไม่มีราคาออกเอง · ออเดอร์ QR ที่ส่งอัตโนมัติพิมพ์ที่ "สถานีพิมพ์" (เปิดค้างไว้)',
    ],
    ask: '<b>จอครัวไม่เห็นตั๋วของเมนูไหน?</b> เมนูนั้นยังไม่ได้ตั้งสถานี บอกผู้จัดการ · จอครัวไม่รับออเดอร์ ไม่แก้ราคา · เครื่องพิมพ์เสียไม่ขวางการส่งออเดอร์ · เช็กลิสต์ยังทำตอนออฟไลน์ไม่ได้',
    ref: ['บท 6, 18, 21', 'T04 T37 T62 T64–T66'],
  },
  {
    key: 'manager',
    icon: '🧑‍💼',
    title: 'ผู้จัดการ',
    sub: 'แท็บเล็ตหรือคอมพิวเตอร์ · อนุมัติ รายงาน ทีมงาน คืนเงิน',
    layout: 'grid',
    shots: [
      ['g01-home', 'หน้าแรกของผู้จัดการ'],
      ['r-offmenu-pin', 'เมนูนอกรายการ: ชื่อ ราคา เมนูตั้งต้น'],
      ['g04-receipt-open', 'ใบเสร็จ: พิมพ์ ใบกำกับภาษี คืนสินค้า'],
      ['g05-staff', 'ทีมงาน PIN บทบาท'],
    ],
    steps: [
      '<b>อนุมัติหน้าเครื่องแคชเชียร์:</b> แตะชื่อตัวเองแล้วพิมพ์ PIN เมื่อแคชเชียร์ขอ: ยกเลิกรายการที่ส่งแล้ว / <b>ยกเลิกโต๊ะทั้งบิล</b> / ส่วนลด / <b>เลี้ยงรับรอง</b> / <b>เมนูนอกรายการ</b> ระบบบันทึกชื่อผู้อนุมัติ · PIN ผิด 5 ครั้งล็อก 15 นาที',
      '<b>เมนูนอกรายการเอง:</b> ผู้จัดการมีสิทธิ์ตั้งราคาแล้ว (ตั้งแต่ 4 ธ.ค.) เครื่องมืออื่น → "เพิ่มเมนูนอกรายการ" เลือก "ทำจากเมนูตั้งต้น" เพื่อสลับวัตถุดิบ ต้นทุนจะถูก',
      '<b>คืนเงิน/คืนสินค้า:</b> ใบเสร็จ → คืนสินค้า เลือกรายการ เหตุผล และเส้นทาง (เงินสด / Credit ของสมาชิก / PromptPay-บัตรคืนมือใน Stripe) ยอดคำนวณโดยระบบ',
      '<b>เงินที่รอตรวจ:</b> แจ้งเตือน "ต้องตรวจ" = PromptPay/บัตรที่ยอดไม่ตรง เปิดที่ กระทบยอด ห้ามปิดบิลเองจากสลิป · <b>จัดผังโต๊ะ / เพิ่ม-ลบโต๊ะและโซน</b> ที่ผังโต๊ะ (บนเครื่องที่ล็อกอินด้วยบัญชีของตัวเอง)',
      '<b>ทีมงาน:</b> เชิญด้วยรหัสครั้งเดียว ตั้ง PIN เปลี่ยนบทบาท ปิดการใช้งาน · สร้างบทบาทเองได้แต่มอบสิทธิ์ที่ตัวเองไม่มีไม่ได้ · งานประจำวันเรื่องเงินและครัว ดูหน้า "ผู้จัดการ: คุมงานประจำวัน"',
    ],
    ask: '<b>ผู้จัดการทำไม่ได้:</b> เปิดหน้า Crypto (เจ้าของเท่านั้น) · หน้าของผู้ดูแลแพลตฟอร์ม · ตั้งค่าภาษี/บิลและแต้ม/นโยบายบัญชี/โมดูล/ส่งข้อมูลให้บริษัทแม่ (เจ้าของ) · <b>Credit ถอนเป็นเงินสดไม่ได้เลย</b>',
    ref: ['บท 7, 18, 20', 'T09 T10 T14 T50 T57 T58'],
  },
  {
    key: 'frontdesk',
    icon: '💇',
    title: 'ต้อนรับ ซาลอน / สปา',
    sub: 'แท็บเล็ตที่เคาน์เตอร์ · นัดหมาย มัดจำ เปิดบิล แฟ้มลูกค้า',
    layout: 'grid',
    shots: [
      ['calendar-legend', 'ปฏิทิน: คำและสีสถานะ'],
      ['f03-salon-booking-open', 'เปิดนัด: มัดจำ ทิป เปิดบิล'],
      ['f05-spa-calendar', 'ปฏิทินสปา ห้อง/เตียง'],
      ['f04-client-record', 'แฟ้มลูกค้า ฟอร์มสุขภาพ'],
    ],
    steps: [
      '<b>จอง:</b> ปฏิทิน → แตะช่องของช่าง/ห้อง เลือกบริการ (ความยาวและราคาเติมให้) ใส่ชื่อลูกค้า (เลือกเป็นสมาชิกได้) ถ้าเวลาชนกับนัด/วันหยุด/พัก ระบบปฏิเสธ (ติดกันได้)',
      '<b>มัดจำ:</b> กด "รับมัดจำ" (แนะนำ 30%) เงินสดเข้าลิ้นชัก / PromptPay-โอน / บัตร ได้ใบรับมัดจำ DP-… พิมพ์ 80 มม.',
      '<b>วันนัด:</b> สถานะเดินหน้าอย่างเดียว ยืนยัน → มาถึง → กำลังบริการ → เสร็จ · มาถึงแล้วกด <b>เปิดบิล</b> (AP001…) มัดจำหักเป็นส่วนที่จ่ายแล้ว รับชำระส่วนที่เหลือ',
      '<b>เตือนลูกค้า:</b> ใส่อีเมล หรือกด "รหัสครั้งเดียว" ให้ลูกค้าส่งใน LINE ของร้าน ระบบเตือนก่อนนัดแล้วลบข้อมูลติดต่อ · จองเป็นกลุ่ม 2–8 คน ที่ "จองกลุ่ม"',
      '<b>สปา:</b> กรอกฟอร์มสุขภาพ<b>พร้อมลูกค้า</b> (ติ๊กยินยอม พิมพ์ชื่อเต็มเป็นลายเซ็น) แก้ไม่ได้ ถ้าต้องแก้ให้ทำฉบับใหม่ · รูปก่อน/หลัง ต้องติ๊กยินยอมของลูกค้าก่อนเสมอ',
    ],
    ask: '<b>ขอผู้จัดการ:</b> ยึดมัดจำของนัดที่ยกเลิก/ไม่มา หรือคืนมัดจำ · ลบแฟ้ม/ฟอร์มสุขภาพตามคำขอลูกค้า · ตั้งวันหยุดช่าง · อัตราคอมมิชชัน · รูปผมที่ลูกค้าส่งถูกลบเองหลังนัดจบ ห้ามเก็บสำเนาไว้ที่อื่น',
    ref: ['บท 10', 'T20–T23 T43 T50'],
  },
  {
    key: 'stockkeeper',
    icon: '📦',
    title: 'ผู้ดูแลสต็อก',
    sub: 'แท็บเล็ตหรือมือถือในห้องเก็บของ · รับของ นับ หมดอายุ เบิก',
    layout: 'grid',
    shots: [
      ['r-stock-receive', 'รับของเข้าตามแพ็ก: ยอดที่จ่ายรวม'],
      ['r-receive-batch', 'รับหลายรายการ: สแกนฉลาก ใบส่งของ'],
      ['r-count-sheet', 'นับตามแผน: แพ็ก + เศษ หรือชั่ง'],
      ['r-expiry', 'ล็อตใกล้หมดอายุ: ใช้ก่อน แช่แข็ง ทิ้ง'],
    ],
    steps: [
      '<b>เข้าใช้งาน:</b> บัญชีที่มีสิทธิ์สต็อก (บทบาท "ผู้ดูแลสต็อก") → เมนู <b>สต็อก</b> ร้านอาหาร/คาเฟ่เปิดสต็อกให้เองแล้ว · หลักเดียว: ของเข้าเป็น <b>ล็อตที่มีต้นทุนตายตัว</b> ของออกหยิบล็อตเก่าก่อน (FIFO)',
      '<b>รับของเข้า 1 รายการ:</b> รายการ → "รับของเข้า" เลือกแพ็ก จำนวนแพ็ก <b>ยอดที่จ่ายจริงรวม</b> วันหมดอายุ ระบบคิดต้นทุนต่อ กก./ลิตร/ชิ้น และเตือนเมื่อแพงกว่าราคาล่าสุด · สแกนบาร์โค้ดแพ็ก (เครื่องสแกนหรือ 📷 สแกน) เปิดกล่องรับของให้',
      '<b>ใบส่งของ / ตลาดเช้า:</b> "รับหลายรายการ (ใบส่งของ / ตลาด)" เลือกผู้ขายหรือรายการประจำ สแกนฉลาก (ตาชั่ง GS1 รหัสย่อ) ใส่ยอดต่อบรรทัด แนบรูปใบส่งของ · ไม่มีเน็ตก็บันทึกได้ ส่งเองเมื่อเน็ตกลับ · AI อ่านใบส่งของได้ แต่ต้องติ๊กทุกบรรทัด',
      '<b>นับ:</b> การนับ → "เริ่มนับ" ตามแผน กรอกแพ็ก + เศษ หรือชั่งภาชนะ (หักน้ำหนักภาชนะให้) ส่วนต่างเกินที่ยอมรับต้องใส่เหตุผล',
      '<b>ทุกเช้า:</b> แท็บ ใกล้หมดอายุ → ใช้ก่อน / ทำโปร / แปรรูป / แช่แข็ง (เลื่อนวันได้ไม่เกินเพดาน) / ทิ้งล็อตนี้ · ของเสียบันทึกพร้อมเหตุผล',
      '<b>เบิกของ:</b> ที่เก็บแยก (อาหารพนักงาน Chef\'s Table) → "เบิกของจากคลังหลัก" (RQ-…) ของย้ายพร้อมต้นทุนจริง ที่นั่นบันทึกใช้ไป ของเสีย และนับของตัวเอง',
    ],
    ask: '<b>ผู้ดูแลสต็อกทำไม่ได้:</b> ขาย รับเงิน ดูรายงานยอดขาย/กำไรขาดทุน · <b>ต้นทุนของล็อตแก้ไม่ได้หลังบันทึก</b> ตรวจยอดที่จ่ายก่อนกดบันทึก · สต็อกติดลบไม่ขวางการขาย แต่ให้รีบรับของ/นับให้ตรง',
    ref: ['บท 17', 'T16 T51–T54 T58 T59'],
  },
  {
    key: 'stockkeeper-order',
    icon: '🧾',
    title: 'ผู้ดูแลสต็อก: สั่งซื้อ ใบนับ สินค้าใหม่',
    sub: 'ของใกล้หมด → ร่างใบสั่งซื้อ · พิมพ์ใบนับตามแผน · สแกนบาร์โค้ดเพิ่มสินค้า',
    layout: 'grid',
    shots: [
      ['n-stock-sister', 'เพิ่มรายการ: สแกนบาร์โค้ดก่อน ระบบเติมชื่อและหน่วย'],
      ['n-reorder-btn', 'ปุ่ม "สร้างใบสั่งซื้อสินค้าใกล้หมด"'],
      ['n-reorder-draft', 'ร่างใบสั่งซื้อ 1 จาก 2: ตรวจแล้วกดบันทึกร่าง'],
      ['n-count-print', 'ใบนับของแผน: แพ็ก เศษ ชั่ง รวมที่นับได้'],
    ],
    steps: [
      '<b>เพิ่มสินค้าใหม่:</b> สต็อก → "เพิ่มรายการสต็อก" ช่องแรกคือ<b>บาร์โค้ด</b> สแกน (เครื่องสแกนหรือ 📷 สแกน) หรือพิมพ์แล้วกด Enter / "ค้นหาข้อมูลสินค้า"',
      'ระบบหาให้ตามลำดับ: <b>มีในร้านนี้แล้ว</b> (กด "เปิดรายการนี้" ไม่ต้องสร้างซ้ำ) → <b>ร้านอื่นของธุรกิจเดียวกัน</b> → <b>Open Food Facts</b> · ชื่อ หน่วย ขนาดบรรจุที่เติมให้เป็น<b>แค่ร่าง</b> ตรวจและแก้ก่อนบันทึก ไม่พบก็กรอกเอง',
      '<b>สั่งของที่ใกล้หมด:</b> แท็บ สต็อก → <b>"สร้างใบสั่งซื้อสินค้าใกล้หมด (N รายการ)"</b> (ผู้มีสิทธิ์จัดการสต็อก) ได้<b>ร่าง 1 ใบต่อผู้ขายประจำ</b> ("ร่างใบสั่งซื้อ 1 จาก 2")',
      'จำนวนเติมถึง<b>ระดับที่ควรมี</b> (ไม่ได้ตั้ง ใช้ค่ามากสุด หรือ 2 เท่าของจุดเตือน) ปัดขึ้นเป็นแพ็กเต็ม ที่ราคาล่าสุดของผู้ขาย แก้ได้ แล้วกด <b>"บันทึกร่าง"</b> ทีละใบ (ปิด = ข้ามใบนั้น) · ยังไม่รู้ผู้ขาย ให้เลือกก่อนบันทึก',
      '<b>พิมพ์ใบนับ:</b> แท็บ การนับ → แผนที่จะนับ → "พิมพ์ใบนับสต็อก" มีเฉพาะรายการของแผนนั้น เรียงตามหน้าจอนับ ช่องเขียน แพ็ก / เศษ / ชั่ง (รวม − ภาชนะเปล่า) / รวมที่นับได้ ท้ายใบมีผู้นับ ผู้ตรวจ',
      'แผน<b>นับแบบไม่เห็นยอด</b>: ใบไม่มีช่อง "ในระบบ" และ "ผลต่าง" · นับเสร็จกด "เริ่มนับ" กรอกตัวเลขจากใบ ระบบบันทึกส่วนต่างให้',
    ],
    ask: '<b>ข้อควรรู้:</b> ปุ่มสั่งซื้อแค่สร้างร่าง ไม่ส่งอะไรถึงผู้ขาย (ส่งใบสั่งซื้อและรับของตามขั้นเดิม) · ค้น Open Food Facts ต้องมีเน็ต ส่งไปแค่เลขบาร์โค้ด ไม่ส่งข้อมูลร้าน · ใบนับเป็นกระดาษช่วยนับ ตัวเลขเข้าระบบเมื่อกรอกที่ "เริ่มนับ" เท่านั้น',
    ref: ['บท 17', 'T53 T69'],
  },
  {
    key: 'manager-daily',
    icon: '📊',
    title: 'ผู้จัดการ: คุมงานประจำวัน',
    sub: 'เช้าและสิ้นวัน · กำไรขาดทุน ข้อยกเว้น เงินจูงใจ ความปลอดภัยอาหาร',
    layout: 'grid',
    shots: [
      ['r-manager-home', 'หน้าแรก: ต้องดูวันนี้'],
      ['r-pnl-days', 'กำไรขาดทุนรายวัน'],
      ['r-exceptions', 'ข้อยกเว้นรายคน / รายกะ'],
      ['r-comps-report', 'เลี้ยงรับรอง: ตามเหตุผลและผู้อนุมัติ'],
    ],
    steps: [
      '<b>เช้า:</b> หน้าแรก <b>"ต้องดูวันนี้"</b> เช็กลิสต์ที่เลยเวลาหรือไม่ผ่าน อุปกรณ์ถึงกำหนด/เสีย เมนูคะแนนต่ำ เงินรอตรวจ ของใกล้หมด · 06:00 มีแจ้งเตือนถ้าเมื่อวานขาดทุนหรือต้นทุนอาหารเกินเป้า',
      '<b>กำไรขาดทุนรายวัน</b> (รายงาน): ยอดขายก่อน VAT ต้นทุนอาหาร (ล็อต FIFO) ของเสีย อาหารพนักงาน เลี้ยงรับรอง ค่าใช้จ่ายร้าน กำไรสุทธิ แถบเหลือง = ต้องดู · ตัวเลขของวันที่ผ่านไปไม่เปลี่ยน',
      '<b>ข้อยกเว้นรายคน:</b> ต่อคนหรือต่อกะ ยกเลิกหลังส่งครัว ส่วนลด เลี้ยงรับรอง นอกเมนู เปิดลิ้นชักไม่ขาย คืนเงิน เงินขาด/เกิน แถวที่เกินเกณฑ์ขึ้นก่อน คุยกับพนักงาน',
      '<b>เลี้ยงรับรอง:</b> แท็บ เลี้ยงรับรอง ตามเหตุผล ผู้อนุมัติ และบิล ต้นทุนแยกจากต้นทุนอาหาร · ตรวจเมนูนอกรายการที่ /offmenu (ผู้มีสิทธิ์สต็อก)',
      '<b>เงินจูงใจ:</b> แท็บ เงินจูงใจ วันชนะ ส่วนของแต่ละคนตามวันทำงาน สิ้นเดือนกดบันทึก (ครั้งเดียว) แล้วดาวน์โหลดไฟล์เงินเดือน · วันที่เปลี่ยนหลังปิดยอดต้องยืนยันก่อน',
      '<b>ความปลอดภัยอาหาร:</b> ประวัติเช็กลิสต์ ตรงเวลา/สาย/ขาด พิมพ์ A4 ให้ผู้ตรวจ · ตู้เย็นนอกช่วงต้องกดรับทราบใน 30 นาที ไม่งั้นแจ้งเจ้าของ · คำตอบเช็กลิสต์สุขอนามัยพนักงานเห็นเฉพาะผู้จัดการ',
    ],
    ask: '<b>ข้อควรรู้:</b> เงินจูงใจระบบแค่คำนวณและบันทึก ไม่ได้จ่ายเงิน (นักบัญชียืนยันเรื่องภาษี) · ข้อยกเว้นนับตามบัญชีที่ล็อกอิน เครื่องที่ใช้บัญชีร่วมกันนับเป็นคนเดียว · ตั้งค่าใช้จ่ายร้าน เป้า และเกณฑ์ ที่แท็บของแต่ละหน้า (มีบันทึกการแก้ไข)',
    ref: ['บท 19, 20, 21', 'T55–T58 T61 T64–T67'],
  },
];

const css = `
@font-face{font-family:'NST';src:url(data:font/woff2;base64,${b64(join(fontDir, 'noto-sans-thai-thai-wght-normal.woff2'))}) format('woff2');font-weight:100 900;unicode-range:U+0E01-0E5B,U+200C-200D,U+25CC}
@font-face{font-family:'NST';src:url(data:font/woff2;base64,${b64(join(fontDir, 'noto-sans-thai-latin-wght-normal.woff2'))}) format('woff2');font-weight:100 900;unicode-range:U+0000-00FF,U+2000-206F,U+2190-21FF,U+25A0-25FF}
@page{size:A5;margin:0}
:root{--p:#00796f;--ink:#0f2d4a;--bg:#f3fbfb;--acc:#ff7a59;--sun:#ffcb3d}
*{box-sizing:border-box}html,body{margin:0}body{font-family:'NST','Noto Sans Thai',sans-serif;color:var(--ink);font-size:9.6pt;line-height:1.5}
.page{width:148mm;height:210mm;padding:0 9mm 7mm;page-break-after:always;overflow:hidden;position:relative;background:#fff}
.head{margin:0 -9mm;padding:7mm 9mm 4mm;background:linear-gradient(135deg,#0f2d4a,#1d5b86);color:#fff;border-bottom:3mm solid var(--sun)}
.head .t{font-size:19pt;font-weight:800;line-height:1.15}.head .s{font-size:10pt;opacity:.95;margin-top:1mm}
.shots{display:flex;gap:3mm;margin:3.5mm 0 2mm}.shots figure{margin:0;flex:1;min-width:0}
.frame{border:1px solid #bcd3d1;border-radius:2.5mm;overflow:hidden;box-shadow:0 1px 3px rgba(15,45,74,.2)}.frame img{width:100%;display:block}
.grid{flex-wrap:wrap;row-gap:1.5mm}.grid figure{flex:0 0 calc(50% - 1.5mm)}.grid .frame{height:34mm}.grid img{object-fit:cover;object-position:top}
.phones .frame{height:82mm}.phones img{object-fit:cover;object-position:top;height:100%}
.wide{flex-direction:row}.wide .frame{height:60mm}.wide img{object-fit:cover;object-position:top}
figcaption{font-size:7.2pt;text-align:center;color:#33495e;margin-top:.8mm;line-height:1.2}
ol{margin:1mm 0 0;padding:0;list-style:none;counter-reset:s}ol li{counter-increment:s;position:relative;padding-left:7.5mm;margin:1.1mm 0;font-size:8.8pt;line-height:1.37}
ol li::before{content:counter(s);position:absolute;left:0;top:0;width:5.4mm;height:5.4mm;border-radius:50%;background:var(--acc);color:#fff;font-weight:800;font-size:8pt;text-align:center;line-height:5.4mm}
.ask{position:absolute;left:9mm;right:9mm;bottom:16mm;background:#fff6e0;border:1px solid #f1d28a;border-left:3pt solid #e8a400;border-radius:2mm;padding:1.6mm 3mm;font-size:7.7pt;line-height:1.36}
.ref{position:absolute;left:9mm;right:9mm;bottom:10.5mm;font-size:7.4pt;color:var(--p);font-weight:600}
.foot{position:absolute;left:9mm;right:9mm;bottom:5mm;display:flex;justify-content:space-between;font-size:7.3pt;color:#566}
`;
const html = `<!doctype html><html lang="th"><head><meta charset="utf-8"><title>คู่มือสั้นสำหรับพนักงาน Bestie POS</title><style>${css}</style></head><body>${PAGES.map(
  (
    pg,
  ) => `<div class="page" data-key="${pg.key}"><div class="head"><div class="t">${pg.icon} ${pg.title}</div><div class="s">${pg.sub}</div></div>
<div class="shots ${pg.layout === 'grid' ? 'grid' : pg.layout}">${pg.shots.map(([n, c]) => `<figure><div class="frame"><img src="${img(n)}"></div><figcaption>${c}</figcaption></figure>`).join('')}</div>
<ol>${pg.steps.map((s) => `<li>${s}</li>`).join('')}</ol>
<div class="ask">${pg.ask}</div>
<div class="ref">อ่านต่อ: STAFF-GUIDE.pdf ${pg.ref[0]} · ทดสอบ: E2E-TEST-GUIDE.pdf ${pg.ref[1]}</div>
<div class="foot"><span>ร้าน: ____________________________</span><span>Bestie POS · คู่มือพนักงานฉบับสั้น</span></div></div>`,
).join('')}</body></html>`;

const out = join(root, 'docs');
const picDir = join(out, 'staff-quick-guides');
mkdirSync(picDir, { recursive: true });
const { chromium } = require(
  process.env.PW_PATH || join(root, 'node_modules/.pnpm/playwright@1.63.0/node_modules/playwright'),
);
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(html, { waitUntil: 'load' });
await page.evaluate(() => globalThis.document.fonts.ready);
// the steps must end above the "ask" box: stop the build instead of printing a page whose text runs under it
const clash = await page.evaluate(() =>
  [...globalThis.document.querySelectorAll('.page')]
    .filter((p) => {
      const ol = p.querySelector('ol').getBoundingClientRect();
      return ol.bottom > p.querySelector('.ask').getBoundingClientRect().top - 2;
    })
    .map((p) => p.dataset.key),
);
if (clash.length) {
  await browser.close();
  throw new Error(`steps run under the box on: ${clash.join(', ')}`);
}
await page.pdf({
  path: join(out, 'STAFF-QUICK-GUIDES.pdf'),
  width: '148mm',
  height: '210mm',
  printBackground: true,
});
await browser.close();
// one picture per page for LINE; earlier pictures are removed first so a renumbered page leaves nothing stale behind
for (const f of readdirSync(picDir))
  if (/^(\d+-.*|_p.*)\.jpg$/.test(f)) unlinkSync(join(picDir, f));
execFileSync('pdftoppm', [
  '-r',
  '150',
  '-jpeg',
  '-jpegopt',
  'quality=85',
  join(out, 'STAFF-QUICK-GUIDES.pdf'),
  join(picDir, '_p'),
]);
const files = readdirSync(picDir)
  .filter((f) => f.startsWith('_p'))
  .sort();
files.forEach((f, i) => renameSync(join(picDir, f), join(picDir, `${i + 1}-${PAGES[i].key}.jpg`)));
console.log('done', PAGES.length, 'pages');
