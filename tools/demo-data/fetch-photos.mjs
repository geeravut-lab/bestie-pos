#!/usr/bin/env node
// Real photos for the demo menu (owner order 2 Dec 2026: "make real menu pictures for the demo").
// Searches Wikimedia Commons for each demo item, keeps only openly licensed photos (CC0, public domain, CC BY, CC BY-SA),
// downloads a 500 px copy into tools/demo-data/photos/NN.jpg and writes manifest.json (same shape as images/manifest.json)
// plus CREDITS.md (title, author, licence, link) — CC BY / BY-SA require that attribution.
// Run from the repo root (needs network access to commons.wikimedia.org and upload.wikimedia.org):
//   node tools/demo-data/fetch-photos.mjs
// The demo tool's `photos` step saves them over the placeholder pictures: node tools/demo-data/run.mjs remote photos
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'photos');
mkdirSync(out, { recursive: true });
const UA = 'BestieDemoMenu/1.0 (demo data tool)';
const OK_LICENCE = /^(CC0|Public domain|PD|CC BY(-SA)? [0-9.]+)/i;

// [shop, Thai name, Commons search terms]
const ITEMS = [
  ['Island Kitchen', 'ปอเปี๊ยะทอด', 'fried spring rolls thai'],
  ['Island Kitchen', 'ผัดไทยกุ้งสด', 'pad thai shrimp'],
  ['Island Kitchen', 'น้ำเปล่า', 'glass of water'],
  ['Island Kitchen', 'ข้าวเหนียวมะม่วง', 'mango sticky rice'],
  ['Island Kitchen', 'เบียร์ช้าง', 'chang beer'],
  ['Island Kitchen', 'แกงเขียวหวานไก่', 'green curry chicken thai'],
  ['Island Kitchen', 'ส้มตำไทย', 'som tam papaya salad'],
  ['Island Kitchen', 'ไอศกรีมกะทิ', 'coconut ice cream'],
  ['Island Kitchen', 'น้ำมะพร้าว', 'coconut water drink'],
  ['Island Kitchen', 'ข้าวกะเพราหมูสับ', 'pad kra pao rice fried egg'],
  ['Island Kitchen', 'ต้มยำกุ้ง', 'tom yum goong'],
  ['Island Kitchen', 'ปลาทอดราดซอสมะขาม', 'deep fried whole fish thai'],
  ['Island Kitchen', 'ชาเย็น', 'thai iced tea'],
  ['Island Kitchen', 'น้ำดื่ม 600 มล.', 'water bottle table'],
  ['Breeze Café', 'เอสเปรสโซ', 'espresso shot crema'],
  ['Breeze Café', 'ชาเขียวมัทฉะ', 'matcha latte'],
  ['Breeze Café', 'ครัวซองต์เนยสด', 'croissant'],
  ['Breeze Café', 'ชาไทยเย็น', 'thai tea iced glass'],
  ['Breeze Café', 'อเมริกาโน่', 'americano coffee'],
  ['Breeze Café', 'บราวนี่', 'chocolate brownie'],
  ['Breeze Café', 'น้ำส้มคั้น', 'orange juice glass'],
  ['Breeze Café', 'ลาเต้', 'latte coffee glass'],
  ['Breeze Café', 'แซนด์วิชแฮมชีส', 'ham cheese sandwich'],
  ['Breeze Café', 'คาปูชิโน่', 'cappuccino'],
  ['Breeze Café', 'เมล็ดกาแฟคั่ว 250 ก.', 'roasted coffee beans'],
  ['Sunset Salon', 'ตัดผมชาย', 'barber haircut'],
  ['Sunset Salon', 'ตัดผมหญิง', 'hairdresser scissors haircut'],
  ['Sunset Salon', 'สระ ไดร์ จัดทรง', 'hair dryer salon'],
  ['Sunset Salon', 'ทำสีผมทั้งศีรษะ', 'hair coloring salon'],
  ['Sunset Salon', 'ทรีตเมนต์บำรุงผม', 'hair treatment salon'],
  ['Sunset Salon', 'แชมพูสมุนไพร 250 มล.', 'shampoo'],
  ['Sunset Salon', 'เซรั่มบำรุงผม 50 มล.', 'hair serum'],
  ['Lotus Spa', 'นวดไทย 60 นาที', 'thai massage'],
  ['Lotus Spa', 'นวดไทย 90 นาที', 'traditional thai massage'],
  ['Lotus Spa', 'นวดน้ำมัน 60 นาที', 'back massage'],
  ['Lotus Spa', 'นวดเท้า 45 นาที', 'reflexology foot massage'],
  ['Lotus Spa', 'อโรมาเธอราปี 90 นาที', 'essential oil aromatherapy bottles'],
  ['Lotus Spa', 'ประคบสมุนไพร 90 นาที', 'herbal compress'],
  ['Lotus Spa', 'น้ำมันนวดอโรมา 100 มล.', 'aroma oil spa'],
  ['Lotus Spa', 'ลูกประคบสมุนไพร', 'herbal ball massage'],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = (h) =>
  String(h ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

async function get(url, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    if (r.status === 429 || r.status >= 500) {
      // Commons asks anonymous tools to slow down: wait longer each time (5 s, 10 s, 20 s …)
      await sleep(15000 * 2 ** i);
      continue;
    }
    return r;
  }
  throw new Error(`gave up on ${url}`);
}

const used = new Set();
async function find(terms) {
  const u = new URL('https://commons.wikimedia.org/w/api.php');
  u.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    generator: 'search',
    gsrnamespace: '6',
    gsrlimit: '15',
    gsrsearch: `${terms} filetype:bitmap`,
    prop: 'imageinfo',
    iiprop: 'url|extmetadata|mime|size',
  }).toString();
  const d = await (await get(u)).json();
  const pages = Object.values(d.query?.pages ?? {}).sort((a, b) => a.index - b.index);
  for (const p of pages) {
    const ii = p.imageinfo?.[0];
    const m = ii?.extmetadata ?? {};
    const licence = strip(m.LicenseShortName?.value);
    if (ii?.mime !== 'image/jpeg' || !OK_LICENCE.test(licence) || used.has(p.title)) continue;
    if (
      ii.width < 600 ||
      ii.height < 400 ||
      ii.width / ii.height > 2.2 ||
      ii.height / ii.width > 1.6
    )
      continue;
    // a 500 px thumbnail on upload.wikimedia.org (Commons serves standard thumbnail widths only)
    const path = new URL(ii.url).pathname.replace('/wikipedia/commons/', '');
    const name = path.split('/').pop();
    const thumb = `https://upload.wikimedia.org/wikipedia/commons/thumb/${path}/500px-${name}`;
    return {
      title: p.title.replace(/^File:/, ''),
      author: strip(m.Artist?.value) || 'unknown',
      licence,
      page: ii.descriptionurl,
      thumb,
    };
  }
  return null;
}

// resumable: what was already found is kept in cache.json and not asked again
const cacheFile = join(out, 'cache.json');
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {};
const manifest = [];
const credits = [];
let i = 0;
for (const [store, item, terms] of ITEMS) {
  i += 1;
  const file = `${String(i).padStart(2, '0')}.jpg`;
  if (cache[file] && existsSync(join(out, file))) {
    const hit = cache[file];
    used.add(`File:${hit.title}`);
    manifest.push({ store, item, file });
    credits.push(
      `| ${file} | ${store} · ${item} | ${hit.title} | ${hit.author} | ${hit.licence} | ${hit.page} |`,
    );
    continue;
  }
  const hit = await find(terms);
  await sleep(6000);
  if (!hit) {
    console.log(`✗ ${item} (${terms}): no openly licensed photo found`);
    continue;
  }
  const r = await get(hit.thumb);
  if (!r.ok || !String(r.headers.get('content-type')).startsWith('image/jpeg')) {
    console.log(`✗ ${item}: download ${r.status}`);
    continue;
  }
  writeFileSync(join(out, file), Buffer.from(await r.arrayBuffer()));
  used.add(`File:${hit.title}`);
  cache[file] = hit;
  writeFileSync(cacheFile, `${JSON.stringify(cache, null, 2)}\n`);
  await sleep(6000);
  manifest.push({ store, item, file });
  credits.push(
    `| ${file} | ${store} · ${item} | ${hit.title} | ${hit.author} | ${hit.licence} | ${hit.page} |`,
  );
  console.log(`✓ ${file} ${item} ← ${hit.title} (${hit.licence})`);
}
writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(
  join(out, 'CREDITS.md'),
  `# Demo menu photos — credits\n\nPhotos from Wikimedia Commons, used under the licence shown (CC BY / CC BY-SA: attribution required; the photos are\nshrunk, not otherwise changed). They are DEMO data only; a real shop uploads its own pictures. Items without a row keep\nthe drawn placeholder picture (no suitable openly licensed photo was found).\n\n| File | Demo item | Commons file | Author | Licence | Source |\n|---|---|---|---|---|---|\n${credits.join('\n')}\n`,
);
console.log(`${manifest.length} of ${ITEMS.length} photos written to ${out}`);
