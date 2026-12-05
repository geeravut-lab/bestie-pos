# Screenshot rig (local only)

Takes the screenshots of `docs/CUSTOMER-GUIDE.pdf` from the **real apps** running against **demo data on a local Postgres**.
It never touches the hosted Supabase project, Vercel or any real key: the JWT secret in these files is a throw-away local string.

What runs:

1. a throw-away Postgres with the repo's migrations (`/tmp/devpg.sh`-style: `supabase/tests/local_stub.sql` + every migration), then
   `LOCAL_PSQL="psql -h /tmp/devpg -p 54998 -U postgres -d demo" DEMO_PASSWORD=x node tools/demo-data/run.mjs local setup simulate retail network phase4 extras growth full`
   and, so the stub reads PostgREST's claims, `create or replace function auth.uid()` / `auth.role()` to read `request.jwt.claims` too;
2. **PostgREST** (official release, `pgrst.conf` here) on port 3011;
3. the Vercel Functions of `apps/pos/api` bundled with `node build-api.mjs` (run it from `apps/pos`) into `/tmp/api-dist`;
4. `shim-server.mjs` on port 54321: serves the built app (`/tmp/pos-dist`), forwards `/rest/v1` to PostgREST, answers `/auth/v1/user` from the local `auth.users` and runs the functions;
5. the app built with `VITE_SUPABASE_URL=http://127.0.0.1:54321 VITE_SUPABASE_ANON_KEY=<anon JWT signed with the local secret> VITE_SITE_URL=http://127.0.0.1:54321 pnpm --filter ./apps/pos exec vite build --outDir /tmp/pos-dist`;
6. the scripts here (`node s_salon.cjs` …) with Playwright; `tokens.sql` makes the `tokens.json` they read. Staff screens use a 390 × 844 phone viewport (`VP=tablet` for a tablet).

Resize the PNGs to JPEG into `../shots` and run `node ../build.mjs`.

## Restaurant-operations screenshots (STAFF-GUIDE ch. 17–21, E2E flows T51–T68)

`ops-lib.cjs` is the shared helper (one account per job, viewport per role, the shop chosen through the shop switcher's
own storage key; shots go to `$OUT`, default `/tmp/cm/ops`). Run, in this order (the kitchen / guest scripts send and
serve the bill the till script opened on table T1 of Island Kitchen — they write only to the local demo database):

    node ops-stock.cjs && node ops-stock2.cjs && node ops-owner.cjs
    TBL=T1 node ops-till.cjs && node ops-kitchen.cjs && node ops-guest.cjs && node ops-guest2.cjs && node ops-extra.cjs

Then shrink the `r-*.png` files to JPEG in `tools/staff-guide/shots` (tablet 900 px wide, phone 460 px, quality 76) and
run `node tools/staff-guide/build.mjs` and `node tools/e2e-guide/build.mjs`.

## Quick-guide screenshots (CUSTOMER-QUICK-GUIDES / STAFF-QUICK-GUIDES, 4 Dec 2026)

`node ops-quick.cjs` (after the scripts above) takes the guest table page's set menu and dish stars (phone) and the
cashier's search drawer with the 📷 Scan button (tablet). Shrink `q-set-tiles`, `q-set-options2`, `q-rate2` to
`../shots/q01-set-tiles.jpg`, `q02-set-options.jpg`, `q03-rate.jpg` (520 px wide, quality 82) and `r-till-scan` to
`tools/staff-guide/shots/r-till-scan.jpg` (900 px, quality 76), then run `node tools/quick-guides/build.mjs` and
`node tools/quick-guides/build-staff.mjs`.

## Scan-to-fill stock, guest dish search, system flows (4 Dec 2026)

`OUT=/tmp/cm/new node ops-new.cjs` takes the *Add a stock item* form (barcode first; a code this shop uses; a code of
another shop of the business — the script sets a temporary barcode on Breeze Café's oat milk and removes it again; a code
the outside source cannot answer), the system-flows menu item and page (owner tablet, waiter phone) and the guest table
page's dish search (phone). Shrink `n-stock-*`, `n-flows-sidebar`, `n-flows-page` to `tools/staff-guide/shots` (900 px,
quality 76), `n-flows-more` and `n-guest-found` / `-none` / `-info` there too (460 px), and `n-guest-box` / `-found` /
`-none` / `-info` to `../shots/z11-search-box.jpg`, `z12-search-found.jpg`, `z14-search-none.jpg`,
`z15-search-info.jpg` (520 px, quality 82). Open Food Facts is not reachable from the sandbox, so no shot shows its fill.

## Stock keeper's second quick-guide page (4 Dec 2026)

`OUT=/tmp/cm/q2 node ops-quick2.cjs` (stock keeper, tablet, Island Kitchen) takes the *Make a purchase order for low
items* button and its first draft (closed unsaved), the count plans with their print buttons and a printed count sheet of a
normal and of a blind plan (`window.print` is stubbed; the sheet's HTML is shown again under print media on an A4 width).
Shrink `n-reorder-btn`, `n-reorder-draft`, `n-count-plans` to `tools/staff-guide/shots` (900 px, quality 76) and crop
`n-count-print` / `n-count-print-blind` to 1.9 : 1 from the top before shrinking, then run
`node tools/quick-guides/build-staff.mjs`. The page also uses `n-stock-sister` from `ops-new.cjs`.

## Lot labels and stock by lot (5 Dec 2026)

`node lot-shots.cjs` (helper `sg.cjs`, account `stockkeeper.demo`, tablet) writes `l-lot-table`, `l-lot-label-settings`,
`l-lot-labels`, `l-receive-saved` (it books one goods in of prawns on the local demo), `l-lot-report` and
`l-lot-report-find` to `/tmp/cm/sg`; shrink to 900 px JPEGs (quality 78) in `tools/staff-guide/shots`, then run
`node tools/staff-guide/build.mjs`, `node tools/e2e-guide/build.mjs` and `node tools/accounts-guide/build.mjs`.

