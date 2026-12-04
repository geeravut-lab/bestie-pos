// Which dictionary keys can a GUEST see, and which of them are still missing in the four extra guest languages (ru, he, de, zh)?
//
//   node tools/i18n/guest-coverage.mjs            list the missing keys per language (exit 1 when any is missing)
//   node tools/i18n/guest-coverage.mjs --keys     print every guest key with its English text
//   node tools/i18n/guest-coverage.mjs --json     the missing keys as JSON { lang: { key: English } } (handy for translating)
//
// A guest key is a key used by the guest pages (packages/guest-ui/src, tests excluded), by the @bestie/ui components those pages
// import (AsyncButton, LangSwitch, ChoiceSheet …) and by the i18n helpers they call (hairLabels.ts). It is found in the source as
//   t.someKey · t['someKey'] · a quoted literal that is a key and looks like one (a capital letter or an underscore, e.g. the
//   Record<…, keyof Dict> maps) · a template literal `prefix_${x}` (every key starting with that prefix, e.g. `spaFlag_${f}`).
// A key that only reaches a guest some other way can be added to EXTRA_KEYS below. The same functions are used by
// packages/i18n/src/guest-coverage.test.ts, so a new guest string fails the tests until it is translated.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(here, '../..');
export const GUEST_EXTRA_LANGS = ['ru', 'he', 'de', 'zh'];

/** Keys a guest sees that the scan cannot find in the source (none today). */
const EXTRA_KEYS = [];
/** Guest keys that are the same in every language on purpose (the product name, each language's own name): never "missing". */
export const SAME_EVERYWHERE = [
  'appName',
  'langTh',
  'langEn',
  'langRu',
  'langHe',
  'langDe',
  'langZh',
];

const read = (p) => readFileSync(join(ROOT, p), 'utf8');

/** The English dictionary as a plain object, read from dict.ts (the `en` block is a plain object literal). */
export function englishDict() {
  const src = read('packages/i18n/src/dict.ts');
  const start = src.indexOf('\nconst en = {');
  const end = src.indexOf('\n} satisfies Dict;', start);
  if (start < 0 || end < 0)
    throw new Error('dict.ts: the `const en = { … } satisfies Dict;` block was not found');
  return new Function(`return {${src.slice(src.indexOf('{', start) + 1, end)}\n};`)();
}

/** The guest overlays { ru, he, de, zh } as plain objects, read from guest-langs.ts. */
export function guestOverlays() {
  const src = read('packages/i18n/src/guest-langs.ts');
  const m = /export const guestOverlays\b[^=]*=\s*\{/.exec(src);
  if (!m) throw new Error('guest-langs.ts: `export const guestOverlays … = {` was not found');
  const body = src.slice(m.index + m[0].length - 1).replace(/;\s*$/, '');
  return new Function(`return ${body};`)();
}

/** The source files a guest page runs: guest-ui (no tests), the @bestie/ui components it imports, the i18n helpers it calls. */
export function guestSourceFiles() {
  const dir = 'packages/guest-ui/src';
  const files = readdirSync(join(ROOT, dir))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
    .map((f) => `${dir}/${f}`);
  // names imported from @bestie/ui → the file that exports them (packages/ui/src/index.ts)
  const uiIndex = read('packages/ui/src/index.ts');
  const uiFileOf = new Map();
  for (const m of uiIndex.matchAll(/export\s*\{([^}]*)\}\s*from\s*'\.\/(\w+)'/g)) {
    for (const name of m[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean))
      uiFileOf.set(name, m[2]);
  }
  const ui = new Set();
  for (const f of files) {
    for (const m of read(f).matchAll(/import\s*\{([^}]*)\}\s*from\s*'@bestie\/ui'/g)) {
      for (const name of m[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)) {
        const file = uiFileOf.get(name);
        if (file) ui.add(`packages/ui/src/${file}.tsx`);
      }
    }
  }
  return [...files, ...[...ui].sort(), 'packages/i18n/src/hairLabels.ts'];
}

/** Every dictionary key a guest page can show, sorted. */
export function guestKeys(en = englishDict()) {
  const all = Object.keys(en);
  const has = new Set(all);
  const found = new Set(EXTRA_KEYS);
  for (const file of guestSourceFiles()) {
    let src;
    try {
      src = read(file);
    } catch {
      continue; // a ui component written as .ts
    }
    for (const m of src.matchAll(/\bt\.([A-Za-z_]\w*)/g)) if (has.has(m[1])) found.add(m[1]);
    for (const m of src.matchAll(/\bt\[\s*['"]([\w.]+)['"]\s*\]/g))
      if (has.has(m[1])) found.add(m[1]);
    for (const m of src.matchAll(/['"]([A-Za-z][\w.]*)['"]/g)) {
      if (has.has(m[1]) && /[A-Z_]/.test(m[1])) found.add(m[1]);
    }
    for (const m of src.matchAll(/`([A-Za-z]\w*)\$\{/g)) {
      const prefix = m[1];
      if (prefix.length < 3) continue;
      for (const k of all) if (k.startsWith(prefix)) found.add(k);
    }
  }
  return [...found].sort();
}

/** { lang: [missing keys] } for ru, he, de, zh. */
export function missingGuestKeys() {
  const en = englishDict();
  const keys = guestKeys(en);
  const overlays = guestOverlays();
  const out = {};
  const need = keys.filter((k) => !SAME_EVERYWHERE.includes(k));
  for (const lang of GUEST_EXTRA_LANGS)
    out[lang] = need.filter((k) => !(k in (overlays[lang] ?? {})));
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const en = englishDict();
  const arg = process.argv[2];
  if (arg === '--keys') {
    for (const k of guestKeys(en)) console.log(`${k}\t${en[k]}`);
  } else {
    const missing = missingGuestKeys();
    if (arg === '--json') {
      const out = {};
      for (const [lang, keys] of Object.entries(missing))
        out[lang] = Object.fromEntries(keys.map((k) => [k, en[k]]));
      console.log(JSON.stringify(out, null, 2));
    } else {
      const total = guestKeys(en).length;
      let any = false;
      for (const [lang, keys] of Object.entries(missing)) {
        console.log(
          `${lang}: ${keys.length} of ${total} guest keys missing (${SAME_EVERYWHERE.length} need none)`,
        );
        for (const k of keys) console.log(`  ${k}\t${en[k]}`);
        if (keys.length) any = true;
      }
      process.exitCode = any ? 1 : 0;
    }
  }
}
