#!/usr/bin/env node
// Demo data for showing Bestie POS to a company owner: accounts for every role, four shops, a catalogue, customers, bookings and
// 37 paid bills made by the real database functions AS each person (RLS and permission checks apply). Everything is tagged
// "[DEMO]" / the e-mail domain below, and `cleanup` removes all of it before go-live.
//
//   DEMO_PASSWORD='…' SUPABASE_ACCESS_TOKEN=sbp_… node tools/demo-data/run.mjs remote setup simulate
//   node tools/demo-data/run.mjs remote cleanup                     (add --yes to really delete)
//   LOCAL_PSQL="psql -h /tmp/devpg -p 54998 -U postgres -d demo" node tools/demo-data/run.mjs local setup simulate
//
// steps: setup (accounts, shops, catalogue …) · simulate (shifts, bills, bookings …) · cleanup (delete everything demo)
// The password is NOT in this repository: pass it with DEMO_PASSWORD. Never use these accounts or that password for real people.
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const [target, ...rest] = process.argv.slice(2);
const steps = rest.filter((a) => !a.startsWith('--'));
const yes = rest.includes('--yes');
if (!['local', 'remote'].includes(target) || steps.length === 0) {
  console.error(
    'usage: run.mjs <local|remote> <setup|simulate|retail|network|phase4|extras|growth|full|cleanup>… [--yes]',
  );
  process.exit(2);
}
const ref = process.env.SUPABASE_PROJECT_REF || 'pqomylchauwecpgqxoad';
const token = process.env.SUPABASE_ACCESS_TOKEN;
let password = process.env.DEMO_PASSWORD;

const files = (prefix) =>
  readdirSync(join(here, 'sql'))
    .filter((f) => f.endsWith('.sql') && f.startsWith(prefix))
    .sort();
const STEP_FILES = {
  setup: () => ['00_helpers.sql', ...files('1')],
  simulate: () => ['00_helpers.sql', ...files('2')],
  // an extra shop (Retail) with sales and product returns, added to an existing demo; safe to run again (it skips what exists)
  retail: () => ['00_helpers.sql', '20_sim_helpers.sql', ...files('3')],
  // the island network: a second business, Tourist Passes, Points earned at one business and spent at the other (needs migration 63; safe to run again)
  network: () => ['00_helpers.sql', '20_sim_helpers.sql', ...files('4')],
  // a karaoke shop (needs migrations 70 + 73) and a resort with room charges (needs migration 74); safe to run again
  phase4: () => ['00_helpers.sql', '20_sim_helpers.sql', ...files('5')],
  // the newest modules (delivery, tax invoice, kiosk, folio nights, split to a room, karaoke online booking; needs migrations 75–81 and the phase4 step); safe to run again
  extras: () => ['00_helpers.sql', '20_sim_helpers.sql', ...files('6')],
  // sets A–D and tours online (needs migrations 82–88 and the setup step); safe to run again
  growth: () => ['00_helpers.sql', '20_sim_helpers.sql', ...files('7')],
  // more people and real transactions at the newest shops, and the data every module needs to be clicked through (needs setup, phase4, extras and growth; safe to run again)
  full: () => ['00_helpers.sql', '20_sim_helpers.sql', ...files('8')],
  // the till redesign: menu sections, Island Kitchen's floor plan, karaoke / resort room plans (needs migrations 94 + 96); safe to run again
  till: () => ['00_helpers.sql', 't1_till_layout.sql', 't2_room_layout.sql'],
  // real photos (tools/demo-data/photos, fetch-photos.mjs) saved over the placeholder pictures; safe to run again
  photos: () => ['00_helpers.sql'],
  // a recipe for every menu item of the food and drink shops (Island Kitchen, Breeze Café, Palm Beach Café), so Menu profitability shows the whole menu; safe to run again
  recipes: () => ['00_helpers.sql', 'r1_recipes.sql'],
  // areas / floors for rooms and the spa's room plan (needs migration 97); safe to run again
  zones: () => ['00_helpers.sql', 't3_room_zones.sql'],
  // restaurant ops round 1: packs, goods in by pack (FIFO lots, a price rise), yield tests, preps, set menus, hidden cost (needs migrations 98 + 99); safe to run again
  cost: () => ['00_helpers.sql', 'r1_recipes.sql', 'r2_cost.sql'],
  // restaurant ops round 2: places + requisitions, count plans + a count, shelf-life classes + expiring lots, a goods-in batch with a photo (needs migrations 100 + 101 and the `cost` step); safe to run again
  stockops: () => ['00_helpers.sql', 'r3_stock_ops.sql'],
  // restaurant ops round 3: shop expenses, targets, time-clock days for the incentive pool (needs migration 102); safe to run again
  pnl: () => ['00_helpers.sql', '20_sim_helpers.sql', 'r4_pnl.sql', 'r5_pnl_history.sql'],
  // restaurant ops round 4: a Chef's Table with stock issued and bills counted, a buffet with production sheets, off-menu dishes (needs migration 104 and the `pnl` step); safe to run again
  events: () => ['00_helpers.sql', '20_sim_helpers.sql', 'r8_events.sql'],
  // restaurant ops round 5: party chips on Island Kitchen's table bills, kitchen "ready" times, a few sold-out evenings and a price change (needs migration 105); safe to run again
  party: () => ['00_helpers.sql', 'r6_party_zones.sql'],
  // restaurant ops round 6: the fridge log (two fridges, a week of readings, one alert acknowledged), two more LINE MAN orders with a promotion, handover stamps and an imported statement, the holding-company feed (switched off) (needs migration 106); safe to run again
  ops6: () => ['00_helpers.sql', '20_sim_helpers.sql', 'r7_fridge_delivery.sql'],
  // 4 Dec batch (migrations 107–112; each safe to run again):
  // comps closed at 0, a manager discount, a PIN void, drawer openings, exception thresholds and incentive gates (needs `pnl`; `recipes` for comp costs)
  comps: () => ['00_helpers.sql', '20_sim_helpers.sql', 'r9a_comps_exceptions.sql'],
  // an off-menu dish approved by PIN and based on a menu item with swaps, the Chef's Table copy linked to a tour slot (needs `events`; switches slots.booking on)
  offmenu2: () => ['00_helpers.sql', '20_sim_helpers.sql', 'r9b_offmenu_events.sql'],
  // a lunch set with a drink for the bar and food for the kitchen, set bills, a market supplier with a check-digit scale layout (needs `recipes`)
  sets: () => ['00_helpers.sql', '20_sim_helpers.sql', 'r9c_sets_receiving.sql'],
  // café option stock and two weeks of sales with options, three weeks of dish ratings, fridge gap + a freezer defrost excursion (needs `full` and `ops6`)
  ratings: () => ['00_helpers.sql', '20_sim_helpers.sql', 'r9d_addons_ratings_fridge.sql'],
  // staffing rules + settings, a planned shift, a second supplier, supplier quotes (needs `cost`)
  labour: () => ['00_helpers.sql', '20_sim_helpers.sql', 'r9e_labour_vendor.sql'],
  // a week of food-safety checks (late, missed, a critical failure), four pieces of equipment, services and breakdowns (needs `setup`)
  safety: () => ['00_helpers.sql', '20_sim_helpers.sql', 'r9f_safety_maintenance.sql'],
  cleanup: () => ['00_helpers.sql', ...files('9')],
};

async function exec(sql, name) {
  if (target === 'local') {
    const cmd = (process.env.LOCAL_PSQL || '').split(' ').filter(Boolean);
    if (cmd.length === 0) throw new Error('set LOCAL_PSQL');
    const out = execFileSync(cmd[0], [...cmd.slice(1), '-v', 'ON_ERROR_STOP=1', '-q', '-At'], {
      input: sql,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    });
    return out.trim();
  }
  if (!token) throw new Error('set SUPABASE_ACCESS_TOKEN (personal access token)');
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name}: ${res.status} ${text.slice(0, 600)}`);
  return text.length > 400 ? `${text.slice(0, 400)}…` : text;
}

// the demo menu pictures (tools/demo-data/images, drawn by make-images.mjs), saved as the owner would upload them;
// `photos` = the real photos of tools/demo-data/photos, saved even over a picture that is already there
async function seedImages(dir = 'images', replace = false) {
  const manifest = JSON.parse(readFileSync(join(here, dir, 'manifest.json'), 'utf8'));
  const owner = 'owner.demo@bestiedemo.example';
  for (let i = 0; i < manifest.length; i += 8) {
    const sql = manifest
      .slice(i, i + 8)
      .map((m) => {
        const b64 = readFileSync(join(here, dir, m.file)).toString('base64');
        const lit = (x) => `'${x.replaceAll("'", "''")}'`;
        return `do $$ begin if ${replace ? 'true' : 'false'} or (select image_v from public.menu_items where id = demo.item(${lit(m.store)}, ${lit(m.item)})) is null then
  perform demo.val(${lit(owner)}, format($q$select public.save_menu_image(%L, 'image/jpeg', %L)::text$q$, demo.item(${lit(m.store)}, ${lit(m.item)}), ${lit(b64)}));
end if; end $$;`;
      })
      .join('\n');
    await exec(sql, `images ${i}`);
  }
  console.log(`▶ ${dir} … ok (${manifest.length} pictures)`);
}

async function main() {
  for (const step of steps) {
    if (!STEP_FILES[step]) throw new Error(`unknown step ${step}`);
    if ((step === 'setup' || step === 'retail') && !password)
      throw new Error('set DEMO_PASSWORD (the password every demo account gets)');
    if (step === 'network' && !password) {
      // only the two accounts of the second business are new: without the shared demo password they get a random one nobody knows (set a password for them in Supabase Auth, or run this step again after cleanup with DEMO_PASSWORD)
      password = randomBytes(18).toString('base64url');
      console.log(
        '▶ network: DEMO_PASSWORD is not set — the two new Palm Beach accounts get a random password (not shown)',
      );
    }
    if (step === 'cleanup' && !yes) {
      console.log(
        'cleanup is DESTRUCTIVE (deletes the demo organisation, its accounts and every record). Re-run with --yes to do it.',
      );
      continue;
    }
    for (const f of STEP_FILES[step]()) {
      const raw = readFileSync(join(here, 'sql', f), 'utf8');
      const sql = raw.replaceAll('__DEMO_PASSWORD__', (password ?? '').replaceAll("'", "''"));
      const t0 = Date.now();
      process.stdout.write(`▶ ${step}/${f} … `);
      const out = await exec(sql, f);
      console.log(`ok (${((Date.now() - t0) / 1000).toFixed(1)}s)${out ? `\n${out}` : ''}`);
    }
    if (step === 'setup') await seedImages();
    if (step === 'photos') await seedImages('photos', true);
  }
}
// the helpers (demo.*) can act as any demo user: they must not outlive the run, whatever happened
const dropHelpers = () =>
  exec('drop schema if exists demo cascade', 'drop helpers').catch(() => {});

main()
  .then(dropHelpers)
  .catch(async (e) => {
    await dropHelpers();
    console.error('\n✖', e.message);
    process.exit(1);
  });
