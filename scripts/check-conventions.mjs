#!/usr/bin/env node
// Repo conventions that ESLint cannot express. Run via `pnpm check:conventions` (part of `pnpm lint`).
//
//  1. No hex / rgb() colours in source — every colour is a token from packages/ui/src/theme.css
//     (docs/UX-DESIGN.md §4; TYPOGRAPHY-COLOR-KNOWLEDGE.md §5.4).
//  2. No Thai literals in .ts/.tsx — every user-facing string lives in packages/i18n
//     (I18N-KNOWLEDGE.md §4.1; CLAUDE.md rule 8).
//  3. Server-only secrets never get a client-exposed prefix (SSO-Aivora-Supabase.md).
//  4. Every on-screen <table> sits in a `.table-wrap` (phones scroll it sideways; docs/UX-DESIGN.md §11).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.vercel', 'coverage']);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) yield* walk(full);
    else yield full;
  }
}

const rel = (f) => relative(ROOT, f).split(sep).join('/');
// test files and their shared fixtures (a file named testKit.ts[x] holds fixtures such as Thai menu names)
const isTest = (r) => /\.(test|spec)\.(ts|tsx)$/.test(r) || /(^|\/)testKit\.(ts|tsx)$/.test(r);

const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b(?![\w-])/;
const COLOR_FN = /\b(?:rgb|rgba|hsl|hsla)\(\s*\d/;
const THAI = /[฀-๿]/;
const SECRET_PREFIX =
  /\b(?:VITE|NEXT_PUBLIC|PUBLIC)_[A-Z0-9_]*(?:SERVICE_ROLE|SECRET|PRIVATE)[A-Z0-9_]*/;

/** Documents laid out for paper: their tables are never shown on a phone screen. */
const PRINT_ONLY = new Set([
  'apps/pos/src/ReturnSlip.tsx',
  'packages/admin-ui/src/CountSheet.tsx',
  'packages/admin-ui/src/DepositSlip.tsx',
  'packages/admin-ui/src/FridgeLogSheet.tsx',
  'packages/admin-ui/src/FoodSafetySheet.tsx',
]);

const problems = [];
const add = (file, line, msg) => problems.push(`${file}:${line}  ${msg}`);

for (const file of walk(ROOT)) {
  const r = rel(file);
  const isCode = /\.(ts|tsx|css)$/.test(r);
  const isSource = /\.(ts|tsx)$/.test(r);
  if (!isCode && !/\.(js|mjs|json|html|ya?ml|example)$/.test(r) && !r.endsWith('.env.example'))
    continue;

  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');

  // 3. secrets with a public prefix — checked everywhere except this script and docs.
  if (r !== 'scripts/check-conventions.mjs' && !isTest(r)) {
    lines.forEach((l, i) => {
      if (SECRET_PREFIX.test(l))
        add(r, i + 1, 'secret-looking variable has a client-exposed prefix');
    });
  }

  // 1. colours: only theme.css may contain them (and tests that verify contrast).
  // functions/src/brand.ts + core flex.ts: the web manifest / LINE Flex JSON need literal hex values (kept equal to the theme tokens by unit tests).
  if (
    isCode &&
    r !== 'packages/ui/src/theme.css' &&
    r !== 'functions/src/brand.ts' &&
    r !== 'packages/core/src/flex.ts' &&
    !isTest(r)
  ) {
    lines.forEach((l, i) => {
      if (HEX.test(l) || COLOR_FN.test(l)) add(r, i + 1, 'raw colour value — use a theme token');
    });
  }

  // 2. Thai literals in source: only the dictionary and tests may contain them.
  // aiPrompts.ts holds the prompt screener (Thai matching patterns); line-messages.ts is the LINE bot's own reply catalogue;
  // stockImport.ts matches Thai spreadsheet headers and unit words (input patterns, never shown on a screen); deliveryMoney.ts matches
  // the Thai column headers of a delivery platform's statement (input patterns too); recipeImport.ts matches the Thai headers and
  // unit words of a recipe spreadsheet (input patterns, never shown).
  if (
    isSource &&
    r !== 'packages/i18n/src/dict.ts' &&
    r !== 'packages/core/src/aiPrompts.ts' &&
    r !== 'functions/src/line-messages.ts' &&
    r !== 'packages/core/src/stockImport.ts' &&
    r !== 'packages/core/src/deliveryMoney.ts' &&
    r !== 'packages/core/src/recipeImport.ts' &&
    !isTest(r)
  ) {
    lines.forEach((l, i) => {
      if (THAI.test(l)) add(r, i + 1, 'Thai text in code — put it in packages/i18n/src/dict.ts');
    });
  }

  // 4. tables on screen: a table sits in a `.table-wrap` so a phone can scroll it sideways instead of squeezing
  // its columns. Printed documents (slips, the folio statement, the tax invoice) are laid out for paper.
  if (r.endsWith('.tsx') && !isTest(r) && !PRINT_ONLY.has(r)) {
    lines.forEach((l, i) => {
      if (!/<table\b/.test(l) || /folio-lines/.test(l)) return;
      const before = lines.slice(Math.max(0, i - 2), i).join('\n');
      if (!/table-wrap/.test(before))
        add(r, i + 1, 'table without a .table-wrap parent — phones cannot scroll it sideways');
    });
  }
}

if (problems.length) {
  console.error(
    `Convention check failed (${problems.length}):\n` + problems.map((p) => '  ' + p).join('\n'),
  );
  process.exit(1);
}
console.log('Convention check passed.');
