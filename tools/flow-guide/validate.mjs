// Checks every flow of tools/flow-guide/flows/*.mjs before the document is built (also runnable alone:
// `node tools/flow-guide/validate.mjs`). Errors stop the build; the list says flow code + node number.
//
// Checks: unique codes; nodes numbered 1..n without gaps across the parts of a flow; every `to` points at a node of the
// any part (a jump to another part is tagged "↳ N"); lanes and kinds from the vocabulary; every node except an end has an exit; a decision has ≥ 2 labelled exits;
// a link node names an existing flow (or a planned one, planned.mjs); related codes exist; every route named in a `screen`
// exists in the apps (routers, nav.ts, guest page paths, Vercel Functions under apps/pos/api).
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LANE_IDS, KINDS, TYPE_IDS, SECTIONS, sectionOf } from './vocab.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(here, '../..');

/** Load every flows/*.mjs (sorted by file name) and planned.mjs. */
export async function loadFlows() {
  const dir = join(here, 'flows');
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.mjs'))
    .sort();
  const flows = [];
  for (const f of files) {
    const mod = await import(pathToFileURL(join(dir, f)).href);
    for (const fl of mod.FLOWS ?? []) flows.push({ ...fl, _file: f });
  }
  flows.sort(byCode);
  const written = new Set(flows.map((f) => f.code));
  // a planned flow that has been written meanwhile (another file of this round) is simply the flow now
  const planned = (await import(pathToFileURL(join(here, 'planned.mjs')).href)).PLANNED.filter(
    (p) => !written.has(p.code),
  );
  return { flows, planned };
}
/** Reading order: by section (vocab.mjs SECTIONS), then by number. */
export const byCode = (a, b) =>
  sectionOf(a.code) - sectionOf(b.code) ||
  Number(String(a.code).replace(/\D/g, '')) - Number(String(b.code).replace(/\D/g, ''));

// ── routes known to the apps ────────────────────────────────────────────────────────────────────────────────────
function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else yield full;
  }
}

/** Literal paths and path regexes found in the routers, nav.ts and the guest path parsers, plus the API routes. */
export function knownRoutes(root = ROOT) {
  const literals = new Set(['/']);
  const prefixes = new Set();
  const patterns = [];
  const srcDirs = ['packages', 'apps'].map((d) => join(root, d));
  for (const base of srcDirs) {
    for (const file of walk(base)) {
      const r = relative(root, file).split(sep).join('/');
      if (!/\/src\/.*\.(ts|tsx)$/.test(r) || /\.(test|spec)\.tsx?$/.test(r)) continue;
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/path\s*===\s*'(\/[^']*)'/g)) literals.add(m[1]);
      for (const m of text.matchAll(/path\.startsWith\('(\/[^']*)'\)/g)) prefixes.add(m[1]);
      for (const m of text.matchAll(/\bitem\(\s*'[a-zA-Z]+',\s*'(\/[^']*)'/g)) literals.add(m[1]);
      for (const m of text.matchAll(/\/\^\\\/((?:\\.|[^/\\\n])*)\/[a-z]*/g)) {
        try {
          patterns.push(new RegExp('^\\/' + m[1]));
        } catch {
          /* not a path regex */
        }
      }
    }
  }
  const api = join(root, 'apps/pos/api');
  if (existsSync(api))
    for (const file of walk(api)) {
      const r = relative(api, file).split(sep).join('/');
      if (r.endsWith('.ts') && !r.endsWith('.test.ts'))
        literals.add('/api/' + r.replace(/\.ts$/, ''));
    }
  return { literals, prefixes, patterns };
}

const SAMPLES = [
  '0123abcd-0123-4abc-8def-0123456789ab',
  '0123456789abcdef0123456789abcdef',
  '0123456789abcdef0123456789abcdef01234567',
  'koh-phangan',
];

/** Route-like tokens in a `screen` text: `/tables`, `/order/<id>`, `/api/stripe/webhook` … */
export function routesIn(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(
    /(?:^|[\s(,·])(\/(?:[a-z0-9<>_-]+)(?:\/[a-z0-9<>_-]+)*)/gi,
  ))
    out.push(m[1]);
  return out;
}

export function routeExists(route, known) {
  const clean = route.replace(/\/$/, '') || '/';
  if (known.literals.has(clean)) return true;
  if (!clean.includes('<')) {
    if ([...known.prefixes].some((p) => clean.startsWith(p))) return true;
    return known.patterns.some((re) => re.test(clean));
  }
  return SAMPLES.some((s) => {
    const p = clean.replace(/<[^>]*>/g, s);
    return (
      known.literals.has(p) ||
      [...known.prefixes].some((x) => p.startsWith(x)) ||
      known.patterns.some((re) => re.test(p))
    );
  });
}

// ── the checks ──────────────────────────────────────────────────────────────────────────────────────────────────
export function validate(flows, planned, known = knownRoutes()) {
  const errors = [];
  const warns = [];
  const err = (f, msg) => errors.push(`${f?.code ?? '?'}: ${msg}`);
  // FLOW_LOOSE=1 (while writing flows): a link to a flow nobody has written yet is only a warning
  const soft = (f, msg) =>
    (process.env.FLOW_LOOSE ? warns : errors).push(`${f?.code ?? '?'}: ${msg}`);
  const codes = new Set();
  const plannedCodes = new Set(planned.map((p) => p.code));
  for (const f of flows) {
    if (!/^[A-Z]{1,3}\d{2}$/.test(f.code ?? '')) err(f, `bad code "${f.code}"`);
    else if (sectionOf(f.code) < 0)
      err(
        f,
        `code letters must be one of ${SECTIONS.map((s) => s.prefix).join(' ')} (vocab.mjs SECTIONS)`,
      );
    if (codes.has(f.code)) err(f, 'duplicate code');
    if (plannedCodes.has(f.code)) err(f, 'code is also listed in planned.mjs');
    codes.add(f.code);
  }
  for (const f of flows) {
    for (const k of ['group', 'title', 'summary'])
      if (typeof f[k] !== 'string' || !f[k].trim()) err(f, `missing ${k}`);
    if (!Array.isArray(f.types) || f.types.length === 0) err(f, 'missing types');
    for (const t of f.types ?? [])
      if (!TYPE_IDS.includes(t)) err(f, `unknown business type "${t}"`);
    if (!Array.isArray(f.parts) || f.parts.length === 0) {
      err(f, 'no parts');
      continue;
    }
    if (!Array.isArray(f.rules)) err(f, 'rules must be a list');
    let expect = 1;
    const all = new Map();
    f.parts.forEach((p, pi) => {
      if (!p.title) err(f, `part ${pi + 1} has no title`);
      if (!Array.isArray(p.nodes) || p.nodes.length === 0)
        return err(f, `part ${pi + 1} has no nodes`);
      for (const n of p.nodes) {
        if (n.n !== expect)
          err(f, `node numbers must run 1..n without gaps: expected ${expect}, got ${n.n}`);
        expect = (typeof n.n === 'number' ? n.n : expect) + 1;
        all.set(n.n, { node: n, part: pi });
      }
    });
    for (const [num, { node: n }] of all) {
      const at = `node ${num}`;
      if (!LANE_IDS.includes(n.lane)) err(f, `${at}: unknown lane "${n.lane}"`);
      if (!KINDS[n.kind]) err(f, `${at}: unknown kind "${n.kind}"`);
      if (!n.title || !String(n.title).trim()) err(f, `${at}: no title`);
      const to = (n.to ?? []).map((x) => (Array.isArray(x) ? { n: x[0], label: x[1] } : { n: x }));
      if (n.kind === 'end' && to.length) err(f, `${at}: an end node has no exits`);
      if (n.kind !== 'end' && to.length === 0)
        err(f, `${at}: no exit (add "to" or make it an end)`);
      if (n.kind === 'decision') {
        if (to.length < 2) err(f, `${at}: a decision needs at least two exits`);
        if (to.some((x) => !x.label)) err(f, `${at}: every exit of a decision needs a label`);
      }
      for (const x of to) {
        const target = all.get(x.n);
        if (!target) err(f, `${at}: "to" ${x.n} does not exist`);
        // an exit into another part is allowed: the diagram tags the node "↳ N", the table names the step
        if (x.n === num) err(f, `${at}: points at itself`);
      }
      if (n.kind === 'link') {
        if (!n.flow) err(f, `${at}: a link node needs "flow"`);
        else if (!codes.has(n.flow) && !plannedCodes.has(n.flow))
          soft(f, `${at}: links to unknown flow ${n.flow}`);
      } else if (n.flow) err(f, `${at}: only link nodes carry "flow"`);
      for (const r of routesIn(n.screen))
        if (!routeExists(r, known)) err(f, `${at}: route ${r} is not in the apps' routers`);
      if ((n.kind === 'step' || n.kind === 'system') && !n.detail)
        warns.push(`${f.code}: node ${num} has no detail`);
    }
    for (const r of f.related ?? [])
      if (!codes.has(r) && !plannedCodes.has(r)) soft(f, `related ${r} does not exist`);
  }
  return { errors, warns };
}

// CLI
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { flows, planned } = await loadFlows();
  const { errors, warns } = validate(flows, planned);
  for (const w of warns) console.warn('warn  ' + w);
  for (const e of errors) console.error('ERROR ' + e);
  console.log(`${flows.length} flows, ${errors.length} errors, ${warns.length} warnings`);
  process.exit(errors.length ? 1 : 0);
}
