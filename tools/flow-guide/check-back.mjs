#!/usr/bin/env node
// Checks the back-office and system flow data (flows/back.mjs, flows/system.mjs, codes R40–R89) against the format
// rules of the flow document and against the routes the apps really declare. Run: node tools/flow-guide/check-back.mjs
// Exit code 0 = clean; otherwise every problem is printed, one per line.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLOWS as BACK } from './flows/back.mjs';
import { FLOWS as SYSTEM } from './flows/system.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

const LANES = new Set([
  'guest',
  'cashier',
  'waiter',
  'kitchen',
  'manager',
  'owner',
  'stock',
  'platform',
  'system',
  'external',
]);
const KINDS = new Set(['start', 'step', 'decision', 'system', 'link', 'end']);
const TYPES = new Set([
  'restaurant',
  'cafe',
  'salon',
  'spa',
  'retail',
  'karaoke',
  'resort',
  'tours',
]);
// front-of-house flows written by the other helper (planned codes given in the brief)
const FRONT = new Set([
  'R01',
  'R05',
  'R06',
  'R08',
  'R10',
  'R12',
  'R14',
  'R16',
  'R20',
  'R21',
  'R24',
  'R30',
  'R34',
  'R36',
]);
const MIN = 40;
const MAX = 89;

const problems = [];
const bad = (where, msg) => problems.push(`${where}: ${msg}`);
const codeNum = (c) => (/^R\d\d$/.test(c) ? Number(c.slice(1)) : NaN);

// ── routes the apps declare ───────────────────────────────────────────────────────────────────────────────────
function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

const fixed = new Set(['/']);
const prefixes = new Set(['/g/']);
const sources = [
  ...walk(join(root, 'packages', 'admin-ui', 'src')),
  ...walk(join(root, 'apps', 'pos', 'src')),
  ...walk(join(root, 'apps', 'admin', 'src')),
  ...walk(join(root, 'apps', 'guest', 'src')),
  ...walk(join(root, 'packages', 'auth', 'src')),
  ...walk(join(root, 'packages', 'guest-ui', 'src')),
  ...walk(join(root, 'packages', 'core', 'src')),
  join(root, 'packages', 'ui', 'src', 'nav.ts'),
];
for (const file of sources) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(/\bpath\s*===\s*'(\/[^']*)'/g)) fixed.add(m[1]);
  for (const m of text.matchAll(/\bpath\.startsWith\('(\/[^']*)'\)/g)) prefixes.add(m[1]);
  for (const m of text.matchAll(/\/\^((?:\\\/[a-z0-9-]+)+)\\\/\(/g))
    prefixes.add(m[1].replaceAll('\\/', '/') + '/');
  if (file.endsWith('nav.ts'))
    for (const m of text.matchAll(/item\(\s*'[A-Za-z]+',\s*'(\/[^']*)'/g)) fixed.add(m[1]);
}
const apiRoutes = new Set(
  walk(join(root, 'apps', 'pos', 'api')).map(
    (p) =>
      '/' +
      relative(join(root, 'apps', 'pos'), p)
        .replace(/\\/g, '/')
        .replace(/\.ts$/, ''),
  ),
);

function routeKnown(route) {
  const r = route.replace(/[?#].*$/, '');
  if (r.startsWith('/api/')) return apiRoutes.has(r);
  if (fixed.has(r)) return true;
  // a dynamic segment written as <id>, <token>, … matches a declared prefix
  for (const p of prefixes) if (r.startsWith(p) && r.length > p.length) return true;
  return false;
}
const routesIn = (text) =>
  [
    ...String(text ?? '').matchAll(
      /(?:^|[\s(,])(\/[A-Za-z0-9_\-/<>.]*[A-Za-z0-9_\->]|\/)(?=$|[\s),;·]|\?)/g,
    ),
  ].map((m) => m[1]);

// ── the flows ─────────────────────────────────────────────────────────────────────────────────────────────────
const all = [...BACK.map((f) => ['back', f]), ...SYSTEM.map((f) => ['system', f])];
const mine = new Set();
for (const [file, f] of all) {
  const n = codeNum(f.code);
  if (!(n >= MIN && n <= MAX)) bad(`${file}:${f.code}`, `code outside R${MIN}–R${MAX}`);
  if (mine.has(f.code)) bad(`${file}:${f.code}`, 'code used twice');
  mine.add(f.code);
}
const linkable = (c) => {
  const n = codeNum(c);
  if (Number.isNaN(n) || n < 1 || n > MAX) return false;
  return n >= MIN ? mine.has(c) : FRONT.has(c);
};

let nodeCount = 0;
for (const [file, f] of all) {
  const at = `${file}:${f.code}`;
  for (const k of ['group', 'title', 'summary'])
    if (typeof f[k] !== 'string' || !f[k].trim()) bad(at, `missing ${k}`);
  if (!Array.isArray(f.types) || f.types.length === 0) bad(at, 'missing types');
  else for (const t of f.types) if (!TYPES.has(t)) bad(at, `unknown business type ${t}`);
  if (!Array.isArray(f.parts) || f.parts.length < 1 || f.parts.length > 4)
    bad(at, 'needs 1–4 parts');
  if (!Array.isArray(f.rules) || f.rules.length === 0) bad(at, 'needs at least one rule');
  if (!Array.isArray(f.related)) bad(at, 'related must be a list');
  else for (const c of f.related) if (!linkable(c)) bad(at, `related ${c} is not a known flow`);

  const nodes = (f.parts ?? []).flatMap((p, i) => {
    if (typeof p.title !== 'string' || !p.title.trim()) bad(at, `part ${i + 1} has no title`);
    if (!Array.isArray(p.nodes) || p.nodes.length === 0) bad(at, `part ${i + 1} has no nodes`);
    return p.nodes ?? [];
  });
  nodeCount += nodes.length;
  const numbers = nodes.map((x) => x.n);
  numbers.forEach((num, i) => {
    if (num !== i + 1)
      bad(at, `node numbers must run 1..n in order (found ${num} at position ${i + 1})`);
  });
  const exists = new Set(numbers);
  const starts = nodes.filter((x) => x.kind === 'start').length;
  if (starts === 0) bad(at, 'no start node');
  if (!nodes.some((x) => x.kind === 'end')) bad(at, 'no end node');
  for (const x of nodes) {
    const w = `${at} node ${x.n}`;
    if (!LANES.has(x.lane)) bad(w, `unknown lane ${x.lane}`);
    if (!KINDS.has(x.kind)) bad(w, `unknown kind ${x.kind}`);
    if (typeof x.title !== 'string' || !x.title.trim()) bad(w, 'missing title');
    if (x.kind !== 'link' && (typeof x.detail !== 'string' || !x.detail.trim()))
      bad(w, 'missing detail');
    if (x.kind === 'step' && (typeof x.screen !== 'string' || typeof x.notify !== 'string'))
      bad(w, 'a step needs screen and notify');
    const exits = Array.isArray(x.to) ? x.to : [];
    if (x.kind === 'end') {
      if (exits.length) bad(w, 'an end node has no exits');
    } else if (exits.length === 0) bad(w, 'no exit');
    for (const e of exits) {
      const target = Array.isArray(e) ? e[0] : e;
      if (!exists.has(target)) bad(w, `exit to missing node ${target}`);
      if (target === x.n) bad(w, 'exit to itself');
      if (Array.isArray(e) && (typeof e[1] !== 'string' || !e[1].trim()))
        bad(w, 'exit label is empty');
    }
    if (x.kind === 'decision') {
      if (exits.length < 2) bad(w, 'a decision needs at least two exits');
      if (exits.some((e) => !Array.isArray(e))) bad(w, 'every decision exit needs a label');
    }
    if (x.kind === 'link') {
      if (!linkable(x.flow)) bad(w, `link to unknown flow ${x.flow}`);
      if (x.flow === f.code) bad(w, 'link to the same flow');
    } else if (x.flow !== undefined) bad(w, 'only a link node carries flow');
    for (const r of routesIn(x.screen))
      if (!routeKnown(r)) bad(w, `screen route ${r} is not declared by any app`);
    for (const r of routesIn(x.detail))
      if (r.startsWith('/api/') && !routeKnown(r))
        bad(w, `API route ${r} does not exist in apps/pos/api`);
  }
  // every node can be reached from a start node (a node nobody points at must itself be a start)
  const pointed = new Set(
    nodes.flatMap((x) => (x.to ?? []).map((e) => (Array.isArray(e) ? e[0] : e))),
  );
  for (const x of nodes)
    if (x.kind !== 'start' && !pointed.has(x.n))
      bad(`${at} node ${x.n}`, 'nothing leads here and it is not a start');
}

if (problems.length) {
  for (const p of problems) console.error(p);
  console.error(`\n${problems.length} problem(s) in ${all.length} flows`);
  process.exit(1);
}
console.log(
  `ok: ${all.length} flows (${[...mine].sort().join(' ')}), ${nodeCount} nodes; ${fixed.size} routes + ${prefixes.size} route prefixes known`,
);
