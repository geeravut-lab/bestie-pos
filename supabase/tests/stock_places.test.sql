-- Places, requisitions, counts, expiry, reports (migration 100).
\set ON_ERROR_STOP on
\set QUIET on
alter table public.orgs alter column credit_terms_required set default false;   -- these tests are about the ledger, not the terms (credit_terms.test.sql covers them)

create or replace function t_exec(uid uuid, role_name text, q text) returns bigint language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  perform set_config('request.jwt.claim.role', role_name, true);
  execute format('set local role %I', role_name);
  execute q;
  get diagnostics n = row_count;
  execute 'reset role';
  return n;
end $$;
create or replace function t_rows(uid uuid, role_name text, q text, expected bigint, label text) returns void language plpgsql as $$
declare n bigint;
begin
  n := t_exec(uid, role_name, q);
  if n is distinct from expected then raise exception 'FAIL % — expected % rows, got %', label, expected, n; end if;
  raise notice 'PASS %', label;
end $$;
create or replace function t_err(uid uuid, role_name text, q text, state text, label text) returns void language plpgsql as $$
begin
  begin
    perform t_exec(uid, role_name, q);
  exception when others then
    if sqlstate = state then raise notice 'PASS %', label; return; end if;
    raise exception 'FAIL % — expected SQLSTATE %, got % (%)', label, state, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL % — expected an error (%), none raised', label, state;
end $$;

-- text-returning helper: run a query as a user, store its single value
create table t_out (k text primary key, v text);
create or replace function t_val(uid uuid, role_name text, key_ text, q text) returns void language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  perform set_config('request.jwt.claim.role', role_name, true);
  execute format('set local role %I', role_name);
  execute q into r;
  execute 'reset role';
  insert into t_out values (key_, r) on conflict (k) do update set v = excluded.v;
end $$;
grant all on t_out to authenticated, service_role;
grant execute on function t_val(uuid, text, text, text) to authenticated, service_role;
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Acme Co','Acme','restaurant')$$, 1, 'owner creates a restaurant');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other','Other','cafe')$$, 1, 'a second org exists');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, '00000000-0000-0000-0000-0000000000d4', 'Cashier', r.id from public.orgs o join public.roles r on r.org_id = o.id and r.built_in = 'cashier' where o.name = 'Acme Co';
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'org', $$select id::text from public.orgs where name = 'Acme Co'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'store', $$select id::text from public.stores where name = 'Acme'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'dev', $$insert into public.devices (org_id, store_id, name, role) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Counter', 'cashier') returning id::text$$);
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'cashier_staff', $$select id::text from public.staff where display_name = 'Cashier'$$);
select t_val(null, 'service_role', 'cat', $$insert into public.menu_categories (org_id, store_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"จาน"}') returning id::text$$);
-- helpers: an item, a dish with a recipe, a paid bill
create or replace function t_item(th text, unit text, cost bigint, kind text default 'raw', mode text default null, batch bigint default null) returns text language sql as $f$
  insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000, kind, prep_mode, batch_qty)
  values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), jsonb_build_object('th', th), unit, cost, kind, mode, batch) returning id::text $f$;
create or replace function t_dish(th text) returns text language sql as $f$
  insert into public.menu_items (org_id, store_id, category_id, name, prices) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='cat'), jsonb_build_object('th', th), '{"base": 10000}') returning id::text $f$;
create or replace function t_line(dish text, item text, q bigint) returns void language sql as $f$
  insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), dish::uuid, item::uuid, q) $f$;
create or replace function t_prep(prep text, item text, q bigint) returns void language sql as $f$
  insert into public.prep_lines (org_id, store_id, prep_item_id, item_id, quantity) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), prep::uuid, item::uuid, q) $f$;
create or replace function t_in(item text, q bigint, cost bigint) returns void language sql as $f$
  insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), item::uuid, 'receive', q, cost) $f$;
create or replace function t_sell(oid text, no text, dish text, q integer, mods jsonb default '[]') returns void language plpgsql as $f$
begin
  insert into public.orders (id, org_id, store_id, number, business_date, channel, status) values (oid::uuid, (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), no, (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open');
  insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, status, sent_at) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), oid::uuid, dish::uuid, '{"th":"x"}', 10000, q, mods, 'sent', now());
  update public.orders set status = 'paid' where id = oid::uuid;
end $f$;
create or replace function t_qty(item text) returns bigint language sql as $f$ select quantity from public.stock_items where id = item::uuid $f$;
create or replace function t_place_qty(place text, item text) returns bigint language sql as $f$ select coalesce((select quantity from public.stock_place_items where place_id = place::uuid and item_id = item::uuid), 0) $f$;
create or replace function t_lots_left(item text, place text) returns bigint language sql as $f$ select coalesce(sum(qty_left), 0) from public.stock_lots where item_id = item::uuid and place_id is not distinct from place::uuid $f$;
\set O '00000000-0000-0000-0000-0000000000a1'
\set C '00000000-0000-0000-0000-0000000000d4'

-- ── a place, and an item received in two lots (100 at ฿10/kg, then 100 at ฿20/kg) ──
select t_val(null, 'service_role', 'beef', $$select t_item('เนื้อ', 'g', 10000)$$);
select t_in((select v from t_out where k='beef'), 100, 10000);
select t_in((select v from t_out where k='beef'), 100, 20000);
select t_val(:'O', 'authenticated', 'staff_place', $$insert into public.stock_places (org_id, store_id, name, purpose) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"ครัวพนักงาน"}', 'staff_food') returning id::text$$);
select t_err(:'C', 'authenticated', $$insert into public.stock_places (org_id, store_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"x"}')$$, '42501', 'a cashier cannot make a place');

-- ── requisition: 150 g to the staff kitchen carries the FIFO cost (100 × 10 + 50 × 20 = 2,000 per 150 → value 2) ──
select t_val(:'O', 'authenticated', 'rq1', format($$select public.stock_requisition(jsonb_build_object('client_id', '11111111-1111-1111-1111-111111111111', 'place_id', %L, 'direction', 'issue',
  'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 150))))::text$$, (select v from t_out where k='staff_place'), (select v from t_out where k='beef')));
do $$ begin
  if (select (v::jsonb) ->> 'number' from t_out where k='rq1') <> 'RQ-000001' then raise exception 'FAIL requisition number'; end if;
  if t_qty((select v from t_out where k='beef')) <> 50 then raise exception 'FAIL main store keeps 50, got %', t_qty((select v from t_out where k='beef')); end if;
  if t_place_qty((select v from t_out where k='staff_place'), (select v from t_out where k='beef')) <> 150 then raise exception 'FAIL place holds 150'; end if;
  if t_lots_left((select v from t_out where k='beef'), null) <> 50 or t_lots_left((select v from t_out where k='beef'), (select v from t_out where k='staff_place')) <> 150 then raise exception 'FAIL lots follow the goods'; end if;
  if (select cost_per_1000 from public.stock_lots where place_id = (select v::uuid from t_out where k='staff_place')) <> 13333 then
    raise exception 'FAIL the place lot costs what left the main store (13333 per 1000), got %', (select cost_per_1000 from public.stock_lots where place_id = (select v::uuid from t_out where k='staff_place'));
  end if;
  raise notice 'PASS issue moves goods and their FIFO cost to the place';
end $$;
select t_val(:'O', 'authenticated', 'rq1b', format($$select public.stock_requisition(jsonb_build_object('client_id', '11111111-1111-1111-1111-111111111111', 'place_id', %L, 'direction', 'issue',
  'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 150))))::text$$, (select v from t_out where k='staff_place'), (select v from t_out where k='beef')));
do $$ begin
  if t_qty((select v from t_out where k='beef')) <> 50 then raise exception 'FAIL a repeated requisition moved twice'; end if;
  raise notice 'PASS a repeated requisition returns the first answer';
end $$;
select t_err(:'O', 'authenticated', format($$select public.stock_requisition(jsonb_build_object('place_id', %L, 'direction', 'issue', 'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 51))))$$,
  (select v from t_out where k='staff_place'), (select v from t_out where k='beef')), '22023', 'never more than the main store holds');
select t_err(:'C', 'authenticated', format($$select public.stock_requisition(jsonb_build_object('place_id', %L, 'direction', 'issue', 'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 1))))$$,
  (select v from t_out where k='staff_place'), (select v from t_out where k='beef')), '42501', 'a cashier cannot issue');

-- ── the place uses 40 (staff meal), counts 100 (10 missing), returns 20 to the main store ──
select t_val(:'O', 'authenticated', 'use', format($$select public.stock_place_move(jsonb_build_object('place_id', %L, 'item_id', %L, 'kind', 'use', 'quantity', 40))::text$$,
  (select v from t_out where k='staff_place'), (select v from t_out where k='beef')));
select t_val(:'O', 'authenticated', 'pcount', format($$select public.stock_place_move(jsonb_build_object('place_id', %L, 'item_id', %L, 'kind', 'count', 'quantity', 100))::text$$,
  (select v from t_out where k='staff_place'), (select v from t_out where k='beef')));
select t_val(:'O', 'authenticated', 'rq2', format($$select public.stock_requisition(jsonb_build_object('place_id', %L, 'direction', 'return',
  'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 20))))::text$$, (select v from t_out where k='staff_place'), (select v from t_out where k='beef')));
do $$ begin
  if t_place_qty((select v from t_out where k='staff_place'), (select v from t_out where k='beef')) <> 80 then raise exception 'FAIL place now 80'; end if;
  if t_qty((select v from t_out where k='beef')) <> 70 then raise exception 'FAIL main store back to 70'; end if;
  if (select count(*) from public.stock_moves where place_id is not null and kind = 'use') <> 1 then raise exception 'FAIL the staff meal is a use move'; end if;
  raise notice 'PASS a place uses, counts and returns on its own';
end $$;

-- ── count session: tolerance 5 %; a big difference needs a reason ──
update public.stock_items set count_tolerance_bps = 500 where id = (select v::uuid from t_out where k='beef');
select t_err(:'O', 'authenticated', format($$select public.stock_count_submit(jsonb_build_object('store_id', %L, 'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'counted', 60))))$$,
  (select v from t_out where k='store'), (select v from t_out where k='beef')), '22023', 'a count outside the acceptable difference needs a reason');
select t_val(:'O', 'authenticated', 'cnt', format($$select public.stock_count_submit(jsonb_build_object('client_id', '22222222-2222-2222-2222-222222222222', 'store_id', %L,
  'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'counted', 60, 'reason', 'counted twice', 'breakdown', jsonb_build_object('packs', 0, 'loose', 60)))))::text$$,
  (select v from t_out where k='store'), (select v from t_out where k='beef')));
do $$ declare r jsonb := (select v::jsonb from t_out where k='cnt'); begin
  if t_qty((select v from t_out where k='beef')) <> 60 then raise exception 'FAIL the count set the quantity'; end if;
  if (r ->> 'over_count')::int <> 1 or (r ->> 'diff_value')::bigint >= 0 then raise exception 'FAIL count result %', r; end if;
  if (select over from public.stock_count_lines) is not true then raise exception 'FAIL the line is flagged'; end if;
  raise notice 'PASS a count session books the difference and keeps the proof';
end $$;
select t_err(:'O', 'authenticated', $$update public.stock_counts set lines = 9$$, '42501', 'counts are history (no update grant)');
select t_err(null, 'service_role', $$update public.stock_counts set lines = 9$$, '23514', 'counts are history (guard)');

-- ── shelf-life classes, default expiry, lot actions ──
select t_rows(:'O', 'authenticated', format($$select public.seed_shelf_classes(%L)$$, (select v from t_out where k='store')), 1, 'the usual classes are added');
do $$ begin
  if (select count(*) from public.stock_shelf_classes) <> 5 then raise exception 'FAIL five classes'; end if;
  raise notice 'PASS five shelf-life classes';
end $$;
select t_val(null, 'service_role', 'milk', $$select t_item('นม', 'ml', 5000)$$);
update public.stock_items set shelf_class_id = (select id from public.stock_shelf_classes where days = 7) where id = (select v::uuid from t_out where k='milk');
select t_in((select v from t_out where k='milk'), 1000, 5000);
do $$ begin
  if (select expires_on from public.stock_lots where item_id = (select v::uuid from t_out where k='milk')) <> (now() at time zone 'Asia/Bangkok')::date + 7 then
    raise exception 'FAIL goods in without a date takes the class days';
  end if;
  raise notice 'PASS goods in without a date expires after the class days';
end $$;
select t_val(:'O', 'authenticated', 'expiring', format($$select public.stock_expiring(jsonb_build_object('store_id', %L, 'days', 7))::text$$, (select v from t_out where k='store')));
do $$ begin
  if jsonb_array_length((select v::jsonb from t_out where k='expiring')) <> 1 then raise exception 'FAIL one lot expires within 7 days'; end if;
  raise notice 'PASS the expiry list';
end $$;
select t_err(:'O', 'authenticated', format($$select public.stock_lot_action(jsonb_build_object('lot_id', (select id from public.stock_lots where item_id = %L), 'action', 'freeze', 'new_expires_on', (now() + interval '30 days')::date))$$,
  (select v from t_out where k='milk')), '22023', 'a date cannot be pushed beyond the class ceiling');
update public.stock_shelf_classes set max_extend_days = 30 where days = 7;
select t_rows(:'O', 'authenticated', format($$select public.stock_lot_action(jsonb_build_object('lot_id', (select id from public.stock_lots where item_id = %L), 'action', 'freeze', 'new_expires_on', ((now() at time zone 'Asia/Bangkok')::date + 30)))$$,
  (select v from t_out where k='milk')), 1, 'freezing pushes the date within the ceiling');
-- a second lot, then waste THE FIRST lot (not FIFO order would pick it anyway: waste the newer one instead)
select t_in((select v from t_out where k='milk'), 500, 6000);
select t_rows(:'O', 'authenticated', format($$select public.stock_lot_action(jsonb_build_object('lot_id', (select id from public.stock_lots where item_id = %L and qty_in = 500), 'action', 'waste', 'quantity', 200))$$,
  (select v from t_out where k='milk')), 1, 'waste a chosen lot');
do $$ begin
  if (select qty_left from public.stock_lots where item_id = (select v::uuid from t_out where k='milk') and qty_in = 500) <> 300
     or (select qty_left from public.stock_lots where item_id = (select v::uuid from t_out where k='milk') and qty_in = 1000) <> 1000 then
    raise exception 'FAIL the waste took the chosen lot';
  end if;
  if (select count(*) from public.stock_lot_actions) <> 2 then raise exception 'FAIL two actions kept'; end if;
  raise notice 'PASS waste takes the chosen lot, not the oldest';
end $$;
select t_err(:'O', 'authenticated', format($$update public.stock_lots set expires_on = '2030-01-01' where item_id = %L$$, (select v from t_out where k='milk')), '42501', 'no direct writes to lots');

-- ── reports: monthly report and variance ──
select t_val(:'O', 'authenticated', 'month', format($$select public.stock_month_report(jsonb_build_object('store_id', %L, 'month', to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM')))::text$$, (select v from t_out where k='store')));
do $$ declare r jsonb := (select v::jsonb from t_out where k='month'); b jsonb; begin
  select x into b from jsonb_array_elements(r -> 'items') x where x ->> 'item_id' = (select v from t_out where k='beef');
  if (b ->> 'opening_qty')::bigint <> 0 or (b ->> 'in_qty')::bigint <> 220 or (b ->> 'issued_qty')::bigint <> 150 or (b ->> 'closing_qty')::bigint <> 60 then
    raise exception 'FAIL beef month line %', b;
  end if;
  -- closing value = the lots left in the main store
  if (b ->> 'closing_value')::bigint <> (select round(sum(qty_left * cost_per_1000)::numeric / 1000) from public.stock_lots where item_id = (select v::uuid from t_out where k='beef') and place_id is null) then
    raise exception 'FAIL closing value %', b;
  end if;
  raise notice 'PASS the monthly report (opening, in, issues, closing)';
end $$;
select t_val(:'O', 'authenticated', 'pmonth', format($$select public.stock_month_report(jsonb_build_object('store_id', %L, 'place_id', %L, 'month', to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM')))::text$$,
  (select v from t_out where k='store'), (select v from t_out where k='staff_place')));
do $$ declare b jsonb; begin
  select x into b from jsonb_array_elements((select v::jsonb from t_out where k='pmonth') -> 'items') x;
  if (b ->> 'in_qty')::bigint <> 150 or (b ->> 'production_qty')::bigint <> 40 or (b ->> 'issued_qty')::bigint <> 20 or (b ->> 'count_qty')::bigint <> -10 or (b ->> 'closing_qty')::bigint <> 80 then
    raise exception 'FAIL place month line %', b;
  end if;
  raise notice 'PASS the monthly report of a place (cost centre)';
end $$;
select t_val(:'O', 'authenticated', 'var', format($$select public.stock_variance_report(jsonb_build_object('store_id', %L, 'from', (now() at time zone 'Asia/Bangkok')::date, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$, (select v from t_out where k='store')));
do $$ declare b jsonb; begin
  select x into b from jsonb_array_elements((select v::jsonb from t_out where k='var')) x where x ->> 'item_id' = (select v from t_out where k='beef');
  if (b ->> 'count_qty')::bigint <> -10 then raise exception 'FAIL variance %', b; end if;
  raise notice 'PASS actual vs theoretical variance';
end $$;

-- ── prep plan and the plate cost ignores place lots ──
select t_val(null, 'service_role', 'soup', $$select t_item('ซุป', 'ml', 0, 'prep', 'batch', 5000)$$);
update public.stock_items set par_level = 3000 where id = (select v::uuid from t_out where k='soup');
select t_val(:'O', 'authenticated', 'plan', format($$select public.prep_plan(jsonb_build_object('store_id', %L))::text$$, (select v from t_out where k='store')));
do $$ declare b jsonb := (select (v::jsonb) -> 0 from t_out where k='plan'); begin
  if (b ->> 'need')::bigint <> 3000 or (b ->> 'batches')::int <> 1 then raise exception 'FAIL prep plan %', b; end if;
  raise notice 'PASS the prep plan in whole batches';
end $$;
do $$ begin
  if round(public.stock_unit_cost((select v::uuid from t_out where k='beef'))) <> (select round(sum(qty_left * cost_per_1000)::numeric / sum(qty_left)) from public.stock_lots where item_id = (select v::uuid from t_out where k='beef') and place_id is null and qty_left > 0) then
    raise exception 'FAIL the plate cost reads the main store lots only';
  end if;
  raise notice 'PASS the plate cost reads the main store';
end $$;

-- ── notices: a lot that expires tomorrow ──
insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000, expires_on)
values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='beef'), 'receive', 10, 10000, (now() at time zone 'Asia/Bangkok')::date + 1);
select t_rows(null, 'service_role', $$select public.stock_daily_notices()$$, 1, 'daily notices run');
do $$ begin
  if not exists (select 1 from public.app_notifications where kind = 'stock.expiry') then raise exception 'FAIL an expiry notice'; end if;
  raise notice 'PASS the managers hear about lots that expire soon';
end $$;
select 'ALL STOCK PLACES TESTS PASSED';
