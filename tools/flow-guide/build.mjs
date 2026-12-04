// Builds docs/SYSTEM-FLOWS.html and docs/SYSTEM-FLOWS.pdf (Thai, A4 portrait) from tools/flow-guide/flows/*.mjs.
// Run: node tools/flow-guide/build.mjs   (needs Playwright's Chromium; `pnpm install` brings the fonts)
//
// Steps: validate every flow → measure node text in Chromium (real Thai line breaks) → lay out and draw each part's
// swimlane as SVG → put every block on fixed A4 pages in Chromium (so the table of contents gets real page numbers and no
// diagram is cut) → save the paged HTML and print the PDF.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ROOT, loadFlows, validate } from './validate.mjs';
import { readTokens, mix, contrast } from './theme.mjs';
import { LANES, LANE_BY_ID, KINDS, TYPES, SECTIONS, sectionOf, laneColors } from './vocab.mjs';
import { plan, layout, svg } from './layout.mjs';
import { measure, paginate } from './paginate.mjs';
import {
  DOC,
  HOW_TO,
  LEGEND,
  LANE_NOTES,
  APPX_A_NOTE,
  APPX_B_NOTE,
  BASE_FLOWS,
} from './content.mjs';

// ── data ──────────────────────────────────────────────────────────────────────────────────────────────────────
const { flows, planned } = await loadFlows();
const { errors, warns } = validate(flows, planned);
for (const w of warns) console.warn('warn  ' + w);
if (errors.length) {
  for (const e of errors) console.error('ERROR ' + e);
  console.error(`${errors.length} errors — fix the flows first`);
  process.exit(1);
}
const tk = readTokens(ROOT);
const colors = laneColors(tk, mix, contrast);
const byCode = new Map(flows.map((f) => [f.code, f]));
const plannedBy = new Map(planned.map((p) => [p.code, p]));

// ── helpers ───────────────────────────────────────────────────────────────────────────────────────────────────
const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
/** Escaped text with `code` spans. */
const rich = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
/** Routes in a screen text get their own style. */
const screenHtml = (s) =>
  s
    ? rich(s).replace(
        /(^|[\s(,·])(\/[a-z0-9&;_/-]+)/gi,
        (m, pre, r) => `${pre}<span class="rt">${r}</span>`,
      )
    : '—';
const exitsOf = (n) =>
  (n.to ?? []).map((x) => (Array.isArray(x) ? { n: x[0], label: x[1] } : { n: x }));
const flowTitle = (code) => byCode.get(code)?.title ?? plannedBy.get(code)?.title ?? '';
const flowRef = (code) =>
  byCode.has(code)
    ? `<a href="#flow-${code}">${esc(code)} · ${esc(flowTitle(code))}</a>`
    : `<span class="planned">${esc(code)} · ${esc(flowTitle(code))} (เอกสารรอบถัดไป)</span>`;
const chip = (lane) =>
  `<span class="chip" style="background:${colors[lane].solid};color:${colors[lane].text}">${esc(LANE_BY_ID[lane].label)}</span>`;
const nodeHtml = (n) => {
  let h = `<div class="tt">${rich(n.title)}</div>`;
  if (n.kind === 'link') h += `<div class="ln">↗ ${esc(n.flow)} · ${esc(flowTitle(n.flow))}</div>`;
  return h;
};

// ── fonts and Chromium ───────────────────────────────────────────────────────────────────────────────────────
const pnpm = join(ROOT, 'node_modules/.pnpm');
const pkgDir = (prefix, sub) => {
  const d = readdirSync(pnpm).find((x) => x.startsWith(prefix));
  if (!d) throw new Error(`${prefix} not found in node_modules/.pnpm — run pnpm install`);
  return join(pnpm, d, 'node_modules', sub);
};
const plex = join(
  pkgDir('@fontsource+ibm-plex-sans-thai@', '@fontsource/ibm-plex-sans-thai'),
  'files',
);
const inter = join(pkgDir('@fontsource-variable+inter@', '@fontsource-variable/inter'), 'files');
const b64 = (p) => readFileSync(p).toString('base64');
const fontCss = [
  ...[400, 600, 700].map(
    (w) =>
      `@font-face{font-family:'Plex Thai';src:url(data:font/woff2;base64,${b64(join(plex, `ibm-plex-sans-thai-thai-${w}-normal.woff2`))}) format('woff2');font-weight:${w};unicode-range:U+0E01-0E5B,U+200C-200D,U+25CC}`,
  ),
  ...[400, 600, 700].map(
    (w) =>
      `@font-face{font-family:'Plex Thai';src:url(data:font/woff2;base64,${b64(join(plex, `ibm-plex-sans-thai-latin-${w}-normal.woff2`))}) format('woff2');font-weight:${w};unicode-range:U+0000-00FF,U+2000-206F,U+2190-21FF,U+2212,U+25A0-25FF}`,
  ),
  `@font-face{font-family:'Inter';src:url(data:font/woff2;base64,${b64(join(inter, 'inter-latin-wght-normal.woff2'))}) format('woff2');font-weight:100 900;unicode-range:U+0000-00FF,U+2000-206F,U+2190-21FF,U+2212}`,
].join('\n');

const require = createRequire(import.meta.url);
const pwDir = readdirSync(pnpm).find((x) => /^playwright@\d/.test(x));
const { chromium } = require(
  process.env.PW_PATH || (pwDir ? join(pnpm, pwDir, 'node_modules/playwright') : 'playwright'),
);

// ── phone / narrow screen (owner report 4 Dec: the A4 pages were wider than a phone) ─────────────────────────────
// Only `@media screen` narrower than an A4 page; printing and the PDF never see it, and pagination runs at 900 px, so
// the page breaks are the same. The fixed A4 pages become plain blocks, text reflows at a phone size, step-table rows
// become cards with labels, diagrams fit the width and a tap shows them bigger (scroll sideways), and a sticky
// drop-down jumps to any flow. The diagrams' own text (`.nt`, measured into the SVG) is never resized here.
const NARROW = 820;
const MOBILE_CSS = `
@media screen and (max-width:${NARROW}px){
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{padding:0;background:${tk.surface};font-size:14.5px;line-height:1.6}
[id]{scroll-margin-top:64px}
.mnav{display:flex;position:sticky;top:0;z-index:5;gap:8px;align-items:center;padding:8px 16px;background:${tk.navy};color:${tk.surface};box-shadow:${tk.ink}33 0 2px 6px}
.mnav label{font-size:13px;font-weight:600;white-space:nowrap}
.mnav select{flex:1 1 auto;min-width:0;width:100%;font:inherit;font-size:16px;padding:6px 8px;border-radius:8px;border:1px solid ${tk.line};background:${tk.surface};color:${tk.ink}}
.page{width:auto;height:auto;overflow:visible;margin:0;box-shadow:none;break-after:auto}
.page-body{position:static;overflow:visible;padding:0 16px}
.page:first-child .page-body{padding:0}
.foot{display:none}
code{font-size:0.88em}
h1.pt{font-size:21px;margin:22px 0 10px}
h2.sec{font-size:17px;margin:18px 0 8px}
.cover{height:auto}
.cover .band{position:static;height:auto;border-radius:0;padding:32px 20px 24px}
.cover img{width:72px;height:72px;border-radius:16px;padding:6px;box-shadow:0 5px 0 ${tk.gold}}
.cover h1{font-size:25px;margin:24px 0 10px}
.cover .sub{font-size:15px;max-width:none}
.cover .types{margin-top:16px;max-width:none}.cover .types span{font-size:13px;padding:2px 10px}
.cover .stats{margin-top:18px;font-size:14px}
.cover .meta{position:static;margin-top:24px;padding-top:12px;font-size:13px}
.bases{font-size:13px}
.legend{grid-template-columns:1fr;gap:10px}.legend .it{font-size:14px}
.chip{font-size:12px;padding:1px 9px}
.code{font-size:12px;padding:0 9px}
.toc td{padding:7px 0;font-size:14.5px}
.toc td.c{width:58px}.toc td.p{display:none}
.toc tr.g td{font-size:16px;padding:16px 0 4px}
.toc tr.s span{font-size:16px;padding:7px 12px}
.fh{flex-wrap:wrap;margin:26px 0 8px;padding:12px 14px}
.fh .code{font-size:13px}.fh .g{font-size:12px}.fh .t{font-size:18px}
.fh .ch{margin-left:0;max-width:100%;justify-content:flex-start;flex-basis:100%;gap:4px}
.summary{margin:0 0 10px}
.part h3{font-size:16px;margin:14px 0 6px}
.part h3::after{content:'  · แตะแผนภาพเพื่อขยาย / ย่อ';font-weight:400;font-size:12px;color:${tk.muted}}
.part .dg{display:block;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;margin:0 -16px;padding:4px 8px 8px;cursor:zoom-in;border-top:1px solid ${tk.line};border-bottom:1px solid ${tk.line};background:${tk['disabled-bg']}55}
.part .dg svg.swim{display:block;margin:0 auto;max-width:100%;height:auto}
.part .dg.zoom{cursor:zoom-out}
.part .dg.zoom svg.swim{max-width:none;margin:0}
h3.st{font-size:16px;margin:18px 0 8px}
table.steps,table.steps tbody{display:block;width:100%}
table.steps thead,table.steps colgroup{display:none}
table.steps tr{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 10px;align-items:center;padding:10px 12px;margin:0 0 10px;border:1px solid ${tk.line};border-radius:10px;background:${tk.surface}}
table.steps tr.k-decision{background:${tk['warning-bg']}55}
table.steps tr.k-end{background:${tk['danger-bg']}88}
table.steps tr.k-start{background:${tk['success-bg']}88}
table.steps tr.k-system{background:${tk['disabled-bg']}88}
table.steps tr[class] td{background:none}
table.steps td{display:block;border:0;padding:0;font-size:14px;line-height:1.55;min-width:0}
table.steps td:nth-child(1){white-space:nowrap}
table.steps td:nth-child(2){display:flex;align-items:center;gap:8px;flex-wrap:wrap}
table.steps td:nth-child(2) .kw{display:inline;margin:0;font-size:12.5px}
table.steps td:nth-child(n+3){grid-column:1/-1}
table.steps td:nth-child(n+4){position:relative;padding:6px 0 0 7.2em;border-top:1px dashed ${tk.line}}
table.steps td:nth-child(n+4)::before{position:absolute;left:0;top:7px;color:${tk.muted};font-size:12.5px;font-weight:600}
table.steps td.e{display:none}
table.steps td:nth-child(4)::before{content:'เมนูที่ใช้'}
table.steps td:nth-child(5)::before{content:'แจ้งเตือน / ผล'}
table.steps td:nth-child(6)::before{content:'ไปต่อ'}
table.steps .num{width:24px;height:24px;font-size:11.5px}
.what b{font-size:15px;margin-bottom:3px}
.rules{padding:10px 14px;margin:14px 0 8px}.rules h4{font-size:15px}
.rel{font-size:14px;margin:8px 0 0}
table.ap,table.ap tbody,table.ap tr,table.ap td{display:block;width:auto}
table.ap thead{display:none}
table.ap tr{padding:10px 0;border-bottom:1px solid ${tk.line}}
table.ap td,table.ap th{border:0;padding:2px 0;font-size:14px}
table.ap td.fls{column-count:1}
table.ap .fl{padding:3px 0}
.note{padding:10px 12px}
}
`;

// ── CSS (every colour from theme.css) ────────────────────────────────────────────────────────────────────────
const css = `
${fontCss}
@page{size:A4;margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:'Inter','Plex Thai',sans-serif;color:${tk.ink};font-size:9.4px;line-height:1.5;background:${tk['disabled-bg']}}
code{font-family:ui-monospace,'DejaVu Sans Mono',monospace;font-size:0.9em;background:${tk['info-bg']};padding:0 2px;border-radius:2px;word-break:break-word}
a{color:${tk.primary};text-decoration:none}
.page{width:210mm;height:297mm;position:relative;background:${tk.surface};overflow:hidden;break-after:page;margin:0 auto}
.page-body{position:absolute;left:12mm;right:12mm;top:11mm;bottom:15mm;overflow:hidden}
.foot{position:absolute;left:12mm;right:12mm;bottom:7mm;display:flex;justify-content:space-between;font-size:8.5px;color:${tk.primary}}
@media screen{body{padding:10px 0}.page{margin:0 auto 10px;box-shadow:${tk.ink}22 0 2px 8px}}
h1.pt{font-size:19px;color:${tk.primary};margin:0 0 10px;padding-bottom:6px;border-bottom:2px solid ${tk.gold}}
h2.sec{font-size:12.5px;color:${tk.primary};margin:12px 0 6px}
.cover{height:266mm;position:relative}
.cover .band{position:absolute;left:0;right:0;top:4mm;height:200mm;border-radius:14px;background:linear-gradient(160deg,${tk.navy},${tk.primary});color:${tk.surface};padding:28mm 16mm 0}
.cover img{width:26mm;height:26mm;border-radius:6mm;background:${tk.surface};padding:2mm;box-shadow:0 2mm 0 ${tk.gold}}
.cover h1{font-size:27px;line-height:1.3;margin:16mm 0 4mm}
.cover .sub{font-size:12px;opacity:.92;max-width:150mm}
.cover .meta{position:absolute;left:16mm;right:16mm;bottom:14mm;border-top:1px solid ${mix(tk.surface, tk.primary, 0.4)};padding-top:4mm;font-size:9.5px;line-height:1.7}
.cover .gold{color:${tk.sun}}
.cover .stats{margin-top:8mm;font-size:10.5px}
.cover .types{margin-top:5mm;display:flex;flex-wrap:wrap;gap:4px;max-width:160mm}.cover .types span{border:1px solid ${mix(tk.surface, tk.primary, 0.4)};border-radius:10px;padding:1px 9px;font-size:10px}
.bases{font-size:8.4px;color:${tk.muted}}.bases a{color:${tk.muted}}
.how ul{margin:0 0 6px;padding-left:16px}.how li{margin:0 0 3px}
.legend{display:grid;grid-template-columns:1fr 1fr;gap:7px 18px;margin:6px 0 4px}
.legend .it{display:flex;gap:8px;align-items:center}.legend svg{flex:0 0 auto}.legend .sl{font-family:'Inter','Plex Thai',sans-serif;font-size:9.4px;font-weight:600;fill:${tk.ink}}
.lanes{display:flex;flex-wrap:wrap;gap:5px;margin:4px 0}
.chip{display:inline-block;border-radius:999px;padding:1px 8px;font-size:8.6px;font-weight:600;white-space:nowrap;line-height:1.6}
.toc table{width:100%;border-collapse:collapse}
.toc td{padding:2.5px 0;border-bottom:1px dotted ${tk.line};vertical-align:top}
.toc tr.g td{border:0;padding:9px 0 3px;font-weight:700;font-size:11px;color:${tk.primary}}
.toc tr.s td{border:0;padding:12px 0 2px}.toc tr.s span{display:block;background:${tk.navy};color:${tk.surface};border-radius:6px;padding:4px 10px;font-size:12px;font-weight:700}
.toc td.c{width:44px}.toc td.p{width:48px;text-align:right;color:${tk.primary};white-space:nowrap}
.code{display:inline-block;background:${tk.primary};color:${tk.surface};font-weight:700;border-radius:999px;padding:0 8px;font-size:8.6px;line-height:1.7}
.fh{background:linear-gradient(120deg,${tk.navy},${tk.primary});color:${tk.surface};border-radius:10px;padding:8px 12px;display:flex;align-items:center;gap:10px;margin-bottom:6px}
.fh .code{background:${tk.surface};color:${tk.primary};font-size:11px;padding:2px 10px}
.fh .g{font-size:8.5px;opacity:.85}.fh .t{font-size:13.5px;font-weight:700;line-height:1.3}
.fh .ch{margin-left:auto;display:flex;flex-wrap:wrap;gap:3px;justify-content:flex-end;max-width:46%}
.fh .chip{box-shadow:0 0 0 1px ${tk.surface}55}
.summary{margin:0 0 6px}
.part h3{font-size:10.5px;color:${tk.primary};margin:6px 0 4px}
.part .dg{display:flex;justify-content:center}
svg.swim .lh{font-family:'Inter','Plex Thai',sans-serif;font-size:9.6px;font-weight:700}
svg.swim .lb{font-family:'Inter','Plex Thai',sans-serif;font-size:8.2px;font-weight:600}
svg.swim .nc{font-family:'Inter','Plex Thai',sans-serif;font-size:8.6px;font-weight:700}
.nt{font-size:9.6px;line-height:1.32;text-align:center;color:${tk.ink};overflow-wrap:anywhere}
.nt.k-start .tt,.nt.k-end .tt,.nt.k-decision .tt{font-weight:600}
.nt.k-system{color:${tk.ink}}
.nt .ln{font-size:8.4px;font-weight:700;color:${tk.primary};margin-top:2px}
.nt code{font-size:8.4px;padding:0 1px}
.lbm{font-size:8.2px;font-weight:600}
h3.st{font-size:11px;color:${tk.primary};margin:8px 0 4px}
table.steps{width:100%;border-collapse:collapse;table-layout:fixed}
table.steps th{background:${tk.primary};color:${tk.surface};text-align:left;font-size:8.6px;padding:4px 5px}
table.steps td{border-bottom:1px solid ${tk.line};padding:4px 5px;vertical-align:top;font-size:8.6px;line-height:1.45;overflow-wrap:anywhere}
table.steps tr.k-decision td{background:${tk['warning-bg']}55}
table.steps tr.k-end td{background:${tk['danger-bg']}88}
table.steps tr.k-start td{background:${tk['success-bg']}88}
table.steps tr.k-system td{background:${tk['disabled-bg']}88}
table.steps col.c1{width:34px}table.steps col.c2{width:76px}table.steps col.c4{width:118px}table.steps col.c5{width:104px}table.steps col.c6{width:70px}
.num{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;color:${tk.surface};font-weight:700;font-size:8px}
.sym{color:${tk.muted};margin-left:2px}
.kw{display:block;color:${tk.muted};font-size:8px;margin-top:2px}
.what b{display:block;margin-bottom:1px}
.rt{font-family:ui-monospace,'DejaVu Sans Mono',monospace;font-size:0.92em;color:${tk.muted}}
.go .br{color:${tk['danger-fg']};font-weight:600}
.go .endw{color:${tk.muted}}
.rules{background:${tk['danger-bg']};border:1px solid ${mix(tk['danger-bg'], tk['danger-fg'], 0.25)};border-radius:8px;padding:6px 12px 6px;margin:10px 0 6px}
.rules h4{margin:0 0 3px;color:${tk['danger-fg']};font-size:10px}
.rules ul{margin:0;padding-left:16px}.rules li{margin:0 0 2px}
.rel{font-size:8.8px;margin:4px 0 0}
.rel a{text-decoration:underline}
.planned{color:${tk.muted}}
table.ap{width:100%;border-collapse:collapse}
table.ap td,table.ap th{border-bottom:1px solid ${tk.line};padding:4px 6px;vertical-align:top;text-align:left;font-size:8.8px}
table.ap th{background:${tk.primary};color:${tk.surface}}
table.ap td.r{width:120px}
table.ap .fl{display:block;break-inside:avoid}table.ap td.fls{column-count:2;column-gap:16px}
.note{background:${tk['info-bg']};border-radius:8px;padding:6px 10px;margin:4px 0 8px}
.mnav{display:none}
${MOBILE_CSS}
`;

// ── measure node text and labels in Chromium ─────────────────────────────────────────────────────────────────
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(
  `<!doctype html><html lang="th"><head><meta charset="utf-8"><style>${css}</style></head><body></body></html>`,
);
await page.evaluate(() => globalThis.document.fonts.ready);

const parts = [];
for (const f of flows) f.parts.forEach((p, i) => parts.push({ f, p, i, pl: plan(p) }));
const items = [];
for (const x of parts)
  for (const n of x.p.nodes) {
    const s = x.pl.nodes.find((m) => m.n === n.n);
    items.push({ html: nodeHtml(n), width: s.textW, cls: `nt k-${n.kind}` });
  }
const labelTexts = [
  ...new Set(
    flows.flatMap((f) =>
      f.parts.flatMap((p) =>
        p.nodes.flatMap((n) =>
          exitsOf(n)
            .map((x) => x.label)
            .filter(Boolean),
        ),
      ),
    ),
  ),
];
for (const l of labelTexts) items.push({ html: esc(l), cls: 'lbm' });
const t0 = Date.now();
const sizes = await page.evaluate(measure, items);
console.log(`measured ${items.length} boxes in ${Math.round((Date.now() - t0) / 1000)} s`);
let k = 0;
for (const x of parts) {
  x.h = new Map();
  for (const n of x.p.nodes) x.h.set(n.n, sizes[k++].h);
}
const labelW = new Map(labelTexts.map((l) => [l, sizes[k++].w]));

// ── blocks ────────────────────────────────────────────────────────────────────────────────────────────────────
let unrouted = 0;
const partSvg = (x) => {
  const L = layout(
    x.p,
    x.pl,
    (n) => x.h.get(n),
    (t) => labelW.get(t) ?? t.length * 5,
  );
  unrouted += L.unrouted;
  if (L.unrouted)
    console.warn(
      `warn  ${x.f.code} part ${x.i + 1}: arrow(s) ${L.edges
        .filter((e) => !e.ok)
        .map((e) => `${e.from}→${e.to}`)
        .join(', ')} could not avoid every box`,
    );
  return svg(L, nodeHtml, colors, tk);
};

const blocks = [];
const add = (html) => blocks.push(html);

// cover
const icon = join(ROOT, 'packages/ui/brand/icon-512.png');
const lanesUsed = LANES.filter((l) =>
  flows.some((f) => f.parts.some((p) => p.nodes.some((n) => n.lane === l.id))),
);
add(`<div class="cover" id="cover" data-break="page"><div class="band">
${existsSync(icon) ? `<img src="data:image/png;base64,${b64(icon)}" alt="">` : ''}
<h1>${DOC.title.split(' — ').map(esc).join('<br>')}</h1><div class="sub">${esc(DOC.subtitle)}</div>
<div class="types">${TYPES.map((t) => `<span>${esc(t.label)}</span>`).join('')}</div>
<div class="stats">${flows.length} flow · ${flows.reduce((s, f) => s + f.parts.length, 0)} แผนภาพ · ${flows.reduce((s, f) => s + f.parts.reduce((t, p) => t + p.nodes.length, 0), 0)} ขั้นตอน · ${lanesUsed.length} บทบาท/ระบบ</div>
<div class="meta">${esc(DOC.forWhom)}<br>${esc(DOC.basis)}<br><span class="gold">จัดทำ ${new Date().toISOString().slice(0, 10)}</span></div></div></div>`);

// how to read
const swatch = (kind, word) => {
  const W = 104;
  const H = 34;
  const c = colors.cashier.solid;
  const t = `<text x="${W / 2}" y="${H / 2 + 3.5}" text-anchor="middle" class="sl">${esc(word)}</text>`;
  const shape = {
    start: `<rect x="1" y="2" width="${W - 2}" height="${H - 4}" rx="15" fill="${tk['success-bg']}" stroke="${tk.primary}" stroke-width="1.2"/><path d="M16,2 A15,15 0 0 0 16,${H - 2}" fill="none" stroke="${c}" stroke-width="5"/>`,
    step: `<rect x="1" y="2" width="${W - 2}" height="${H - 4}" rx="5" fill="${tk.surface}" stroke="${c}" stroke-opacity="0.7"/><rect x="1" y="2" width="5" height="${H - 4}" rx="2" fill="${c}"/>`,
    decision: `<polygon points="${W / 2},1 ${W - 1},${H / 2} ${W / 2},${H - 1} 1,${H / 2}" fill="${tk['warning-bg']}" stroke="${tk['gold-ink']}" stroke-width="1.3"/>`,
    system: `<rect x="1" y="2" width="${W - 2}" height="${H - 4}" rx="5" fill="${tk['disabled-bg']}" stroke="${tk.muted}" stroke-dasharray="4 3"/>`,
    link: `<rect x="1" y="2" width="${W - 2}" height="${H - 4}" rx="5" fill="${tk.surface}" stroke="${c}" stroke-width="1.2"/><rect x="4" y="5" width="${W - 8}" height="${H - 10}" rx="3" fill="none" stroke="${c}" stroke-width="0.9"/>`,
    end: `<rect x="1" y="2" width="${W - 2}" height="${H - 4}" rx="15" fill="${tk['danger-bg']}" stroke="${tk['danger-fg']}" stroke-width="1.2"/><path d="M16,2 A15,15 0 0 0 16,${H - 2}" fill="none" stroke="${c}" stroke-width="5"/>`,
  }[kind];
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${shape}${t}</svg>`;
};
const legend = LEGEND.map(
  ([kind, word, text]) => `<div class="it">${swatch(kind, word)}<div>${esc(text)}</div></div>`,
).join('');
add(`<div class="how" data-break="page"><h1 class="pt" id="how">วิธีอ่านเอกสารนี้</h1><ul>${HOW_TO.map((h) => `<li>${h}</li>`).join('')}</ul>
<h2 class="sec">สัญลักษณ์ในแผนภาพ</h2><div class="legend">${legend}</div>
<h2 class="sec">แถวสี (lane) = ใครเป็นคนลงมือทำ</h2>
<div class="lanes">${LANES.map((l) => chip(l.id)).join('')}</div>
<p>lane "ระบบ (อัตโนมัติ)" คือสิ่งที่ระบบทำเอง (ฟังก์ชันในฐานข้อมูล งานตามเวลา ตัวส่งแจ้งเตือน) ไม่มีคนกด · lane "ภายนอก" คือคนหรือบริการนอกระบบ: ${esc(LANE_BY_ID.external.hint)}</p>
<p>แต่ละแผนภาพแสดงเฉพาะ lane ที่ใช้ในแผนภาพนั้น เรียงซ้ายไปขวาตามลำดับด้านบนเสมอ</p>
<table class="ap lanes-t"><thead><tr><th>lane</th><th>คือใคร ใช้เครื่องอะไร มีสิทธิ์อะไร</th></tr></thead><tbody>${LANES.map((l) => `<tr><td class="r">${chip(l.id)}</td><td>${rich(LANE_NOTES[l.id] ?? '')}</td></tr>`).join('')}</tbody></table></div>`);

// table of contents: one band per business-type section, then the topic groups of that section
const tocRows = SECTIONS.map((sec, si) => {
  const inSec = flows.filter((f) => sectionOf(f.code) === si);
  if (!inSec.length) return '';
  const groups = [...new Set(inSec.map((f) => f.group))];
  return (
    `<tr class="s" data-keepnext="1"><td colspan="3"><span>${esc(sec.label)}</span></td></tr>` +
    groups
      .map(
        (g) =>
          `<tr class="g" data-keepnext="1"><td colspan="3">${esc(g)}</td></tr>` +
          inSec
            .filter((f) => f.group === g)
            .map(
              (f) =>
                `<tr><td class="c"><span class="code">${f.code}</span></td><td><a href="#flow-${f.code}">${esc(f.title)}</a></td><td class="p">หน้า <span data-pageof="flow-${f.code}">00</span></td></tr>`,
            )
            .join(''),
      )
      .join('')
  );
}).join('');
add(`<div class="toc" data-break="page" data-split="rows"><h1 class="pt" id="toc" data-head="1">สารบัญ flow</h1><table><thead></thead><tbody>${tocRows}
<tr class="g" data-keepnext="1"><td colspan="3">ภาคผนวก</td></tr>
<tr><td class="c"><span class="code">ก</span></td><td><a href="#appx-a">บทบาท → flow ที่เกี่ยวข้อง</a></td><td class="p">หน้า <span data-pageof="appx-a">00</span></td></tr>
<tr><td class="c"><span class="code">ข</span></td><td><a href="#appx-b">ประเภทร้าน → flow</a></td><td class="p">หน้า <span data-pageof="appx-b">00</span></td></tr>
</tbody></table></div>`);

// flows
for (const f of flows) {
  const lanes = LANES.filter((l) => f.parts.some((p) => p.nodes.some((n) => n.lane === l.id))).map(
    (l) => l.id,
  );
  const head = `<div class="fh" id="flow-${f.code}"><span class="code">${f.code}</span><div><div class="g">${esc(SECTIONS[sectionOf(f.code)].label)} · ${esc(f.group)}</div><div class="t">${esc(f.title)}</div></div><div class="ch">${lanes.map(chip).join('')}</div></div>
<p class="summary">${rich(f.summary)}</p>`;
  f.parts.forEach((p, i) => {
    const x = parts.find((q) => q.f === f && q.i === i);
    add(
      `<div class="part" data-code="${f.code}"${i === 0 ? ' data-break="page"' : ''}>${i === 0 ? head : ''}<h3>${esc(p.title)}</h3><div class="dg">${partSvg(x)}</div></div>`,
    );
  });
  const rows = f.parts
    .flatMap((p) => p.nodes)
    .map((n) => {
      const c = colors[n.lane];
      const ex = exitsOf(n);
      let go;
      if (n.kind === 'end') go = '<span class="endw">จบ</span>';
      else
        go =
          (n.kind === 'link' ? `<div><a href="#flow-${n.flow}">↗ ${esc(n.flow)}</a></div>` : '') +
          ex
            .map((e) =>
              e.label
                ? `<div><span class="br">${esc(e.label)}</span> → ${e.n}</div>`
                : `<div>${e.n}</div>`,
            )
            .join('');
      const detail =
        n.kind === 'link' && !n.detail ? `ไปทำต่อใน ${flowRef(n.flow)}` : rich(n.detail ?? '');
      return `<tr class="k-${n.kind}"><td><span class="num" style="background:${n.lane === 'system' ? tk.muted : c.solid}">${n.n}</span><span class="sym">${KINDS[n.kind].sym}</span></td>
<td>${chip(n.lane)}<span class="kw">${KINDS[n.kind].word}</span></td>
<td class="what"><b>${rich(n.title)}</b>${detail}</td><td${n.screen ? '' : ' class="e"'}>${screenHtml(n.screen)}</td><td${n.notify ? '' : ' class="e"'}>${n.notify ? rich(n.notify) : '—'}</td><td class="go">${go}</td></tr>`;
    })
    .join('');
  add(`<div data-split="rows"><h3 class="st" data-head="1">ขั้นตอนทีละจุด — ใครทำอะไร ใช้เมนูไหน</h3><table class="steps"><colgroup><col class="c1"><col class="c2"><col class="c3"><col class="c4"><col class="c5"><col class="c6"></colgroup>
<thead><tr><th>#</th><th>ใคร</th><th>ทำอะไร</th><th>เมนูที่ใช้</th><th>แจ้งเตือน / ผลที่ตามมา</th><th>ไปต่อ</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  if (f.rules?.length)
    add(
      `<div class="rules" data-split="list"><h4 data-head="1">กติกาและข้อควรระวัง</h4><ul>${f.rules.map((r) => `<li>${rich(r)}</li>`).join('')}</ul></div>`,
    );
  if (f.related?.length) add(`<p class="rel">เกี่ยวข้อง: ${f.related.map(flowRef).join(' · ')}</p>`);
}

// appendix A: role → flows
const roleRows = LANES.map((l) => {
  const list = flows.filter((f) => f.parts.some((p) => p.nodes.some((n) => n.lane === l.id)));
  if (!list.length) return '';
  return `<tr><td class="r">${chip(l.id)}</td><td class="fls">${list.map((f) => `<span class="fl"><a href="#flow-${f.code}"><b>${f.code}</b> ${esc(f.title)}</a></span>`).join('')}</td></tr>`;
}).join('');
add(`<div data-break="page" data-split="rows"><h1 class="pt" id="appx-a" data-head="1">ภาคผนวก ก · บทบาท → flow ที่เกี่ยวข้อง</h1><p class="note" data-head="1">${esc(APPX_A_NOTE)}</p>
<table class="ap"><thead><tr><th>บทบาท</th><th>flow ที่บทบาทนี้ลงมือทำ (มีขั้นตอนใน lane ของบทบาทนี้)</th></tr></thead><tbody>${roleRows}</tbody></table></div>`);

// appendix B: business type → its own flows, plus the generic flows every other type uses as they are
const fl = (f) =>
  `<span class="fl"><a href="#flow-${f.code}"><b>${f.code}</b> ${esc(f.title)}</a></span>`;
const bases = BASE_FLOWS.filter((c) => byCode.has(c));
const typeRows = TYPES.map((t) => {
  const own = flows.filter((f) => f.types.includes(t.id));
  const generic = sectionOf(own[0]?.code ?? 'R00') === 0 && own.length > 0;
  const body = own.length
    ? own.map(fl).join('')
    : '<span class="planned">ยังไม่มี flow เฉพาะของประเภทนี้ในเอกสารนี้</span>';
  const baseRow =
    !generic && bases.length
      ? `<tr><td class="r"></td><td class="bases">flow พื้นฐานที่ใช้ร่วมกัน: ${bases.map((c) => `<a href="#flow-${c}">${c}</a>`).join(' · ')}</td></tr>`
      : '';
  return `<tr><td class="r"><b>${esc(t.label)}</b><br><span class="kw">${own.length} flow</span></td><td class="${own.length ? 'fls' : ''}">${body}</td></tr>${baseRow}`;
}).join('');
add(`<div data-break="page" data-split="rows"><h1 class="pt" id="appx-b" data-head="1">ภาคผนวก ข · ประเภทร้าน → flow</h1><p class="note" data-head="1">${esc(APPX_B_NOTE)}</p>
<table class="ap"><thead><tr><th>ประเภทร้าน</th><th>flow</th></tr></thead><tbody>${typeRows}</tbody></table></div>`);

// ── phone navigation: a sticky jump-to-flow drop-down and tap-to-zoom diagrams (shown only on narrow screens) ────────
const navOptions = [
  `<optgroup label="ส่วนต้นและภาคผนวก"><option value="cover">หน้าปก</option><option value="how">วิธีอ่านเอกสารนี้</option><option value="toc">สารบัญ flow</option><option value="appx-a">ภาคผนวก ก · บทบาท → flow</option><option value="appx-b">ภาคผนวก ข · ประเภทร้าน → flow</option></optgroup>`,
  ...SECTIONS.map((sec, si) => {
    const inSec = flows.filter((f) => sectionOf(f.code) === si);
    if (!inSec.length) return '';
    return `<optgroup label="${esc(sec.label)}">${inSec.map((f) => `<option value="flow-${f.code}">${f.code} · ${esc(f.title)}</option>`).join('')}</optgroup>`;
  }),
].join('');
const mnav = `<nav class="mnav" aria-label="ไปที่ flow"><label for="mnav-s">ไปที่</label><select id="mnav-s"><option value="">— เลือก flow หรือหัวข้อ —</option>${navOptions}</select></nav>`;
// Listeners only: the build page runs this script too, and the DOM it saves must stay the paginated one.
const mnavJs = `<script>
(function(){
  var narrow = window.matchMedia('screen and (max-width:${NARROW}px)');
  document.addEventListener('change', function (e) {
    if (e.target.id !== 'mnav-s' || !e.target.value) return;
    var t = document.getElementById(e.target.value);
    if (t) t.scrollIntoView({ block: 'start' });
    e.target.selectedIndex = 0;
  });
  document.addEventListener('click', function (e) {
    if (!narrow.matches || e.target.closest('a')) return;
    var dg = e.target.closest('.dg');
    if (!dg) return;
    var svg = dg.querySelector('svg.swim');
    if (!svg) return;
    var top = dg.getBoundingClientRect().top;
    if (dg.classList.toggle('zoom')) {
      // bigger than the A4 drawing, so the node text reads on a phone; the box scrolls sideways
      var vb = svg.viewBox.baseVal;
      svg.style.width = Math.round(Math.max(vb.width * 1.25, dg.clientWidth)) + 'px';
    } else {
      svg.style.width = '';
      dg.scrollLeft = 0;
    }
    window.scrollBy(0, dg.getBoundingClientRect().top - top);
  });
})();
</script>`;

// ── page it, save, print ─────────────────────────────────────────────────────────────────────────────────────
const html = `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(DOC.title)}</title><style>${css}</style></head>
<body data-foot="${esc(DOC.foot)}">${mnav}<div id="out"></div><div id="src">${blocks.join('\n')}</div>${mnavJs}</body></html>`;
await page.setViewportSize({ width: 900, height: 1200 });
await page.setContent(html, { waitUntil: 'load' });
await page.evaluate(() => globalThis.document.fonts.ready);
page.on('console', (m) => console.log(m.text()));
console.log('setContent done');
const t1 = Date.now();
const res = await page.evaluate(paginate);
console.log(`paginated in ${Math.round((Date.now() - t1) / 1000)} s`);
const out = join(ROOT, 'docs');
writeFileSync(
  join(out, `${DOC.file}.html`),
  '<!doctype html>\n' + (await page.evaluate(() => globalThis.document.documentElement.outerHTML)),
);
await page.emulateMedia({ media: 'print' });
await page.pdf({
  path: join(out, `${DOC.file}.pdf`),
  preferCSSPageSize: true,
  printBackground: true,
});
await browser.close();
console.log(
  `done: ${flows.length} flows, ${res.total} pages${res.scaled.length ? `, scaled diagrams ${res.scaled.join(' ')}` : ''}${res.overflow.length ? `, overflowing pages ${res.overflow.join(' ')}` : ''}${unrouted ? `, ${unrouted} arrows through boxes` : ''}`,
);
