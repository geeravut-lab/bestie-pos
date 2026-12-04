/* global document */
// Builds the Bestie POS infographics: node tools/infographics/build.mjs  (from the repository root)
// One document only: node tools/infographics/build.mjs all-phases   (or overview / comparison)
// 1. three Python scripts write HTML pages into tools/infographics/out/
// 2. Chromium (pre-installed Playwright) renders each page to PNG and the whole document to PDF in docs/infographics/
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const out = path.join(here, 'out');
const docs = path.join(root, 'docs/infographics');
mkdirSync(path.join(docs, 'full'), { recursive: true });

const only = process.argv[2] ?? null;
const SCRIPT = { overview: 'base.py', 'all-phases': 'all_phases.py', comparison: 'comparison.py' };
if (only && !SCRIPT[only]) throw new Error(`unknown document ${only}`);
for (const py of only ? [SCRIPT[only]] : ['base.py', 'all_phases.py', 'comparison.py']) {
  execFileSync('python3', [path.join(here, py)], { cwd: here, stdio: 'inherit' });
}

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const jobs = [
  {
    html: 'overview.html',
    png: 'bestie-pos-infographic-',
    pdf: 'bestie-pos-infographic.pdf',
    dir: docs,
  },
  {
    html: 'all-phases.html',
    png: 'bestie-pos-all-phases-',
    pdf: 'bestie-pos-all-phases.pdf',
    dir: path.join(docs, 'full'),
  },
  { html: 'comparison.html', png: 'bestie-pos-comparison-', pdf: null, dir: docs },
];
const browser = await chromium.launch();
for (const j of jobs.filter((x) => !only || x.html === `${only}.html`)) {
  const page = await browser.newPage({
    viewport: { width: 1414, height: 2000 },
    deviceScaleFactor: 1.5,
  });
  await page.goto('file://' + path.join(out, j.html));
  await page.evaluate(() => document.fonts.ready);
  // content that runs past its page (or under the footer) is a layout bug: report how far each page's content reaches
  const reach = await page.evaluate(() =>
    [...document.querySelectorAll('.page')].map((pg) => {
      const top = pg.getBoundingClientRect().top;
      let max = 0;
      for (const el of pg.querySelectorAll('.body > *')) {
        max = Math.max(max, el.getBoundingClientRect().bottom - top);
      }
      return Math.round(max);
    }),
  );
  console.log(j.html, 'content reaches', JSON.stringify(reach), '(page height 2000)');
  const pages = await page.$$('.page');
  for (let i = 0; i < pages.length; i++) {
    await pages[i].screenshot({ path: path.join(j.dir, `${j.png}${i + 1}.png`) });
  }
  if (j.pdf) {
    await page.pdf({
      path: path.join(j.dir, j.pdf),
      width: '1414px',
      height: '2000px',
      printBackground: true,
    });
  }
  await page.close();
}
await browser.close();
