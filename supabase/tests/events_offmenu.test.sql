-- Events, buffet sheets and off-menu dishes (migration 104).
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
\set O '00000000-0000-0000-0000-0000000000a1'
\set C '00000000-0000-0000-0000-0000000000d4'
\set W '00000000-0000-0000-0000-0000000000e5'
select t_val(null, 'service_role', 'cashier_override', $$select ('price.override' = any (r.permissions))::text from public.roles r join public.staff s on s.role_id = r.id where s.display_name = 'Cashier'$$);

-- a dish with a recipe: 200 g beef at 1,000 / kg = 200.00 a portion
select t_val(null, 'service_role', 'beef', $$select t_item('เนื้อ', 'g', 1000000)$$);
select t_in((select v from t_out where k='beef'), 5000, 100000);
select t_val(null, 'service_role', 'dish', $$select t_dish('สเต็ก')$$);
select t_line((select v from t_out where k='dish'), (select v from t_out where k='beef'), 200);

-- ── events ──
select t_err(:'C', 'authenticated', $$insert into public.events (org_id, store_id, name, event_date) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'x', current_date)$$, '42501', 'a cashier cannot plan an event');
select t_val(:'O', 'authenticated', 'ev', $$insert into public.events (org_id, store_id, name, kind, event_date, price_per_head, seats_planned, budget)
  values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Chef''s Table', 'chef_table', current_date, 250000, 10, 1500000) returning id::text$$);
select t_rows(:'O', 'authenticated', $$insert into public.event_items (event_id, org_id, store_id, course, name, menu_item_id, portions, cost_total, sort) values
  ((select v::uuid from t_out where k='ev'), (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'main', 'สเต็ก', (select v::uuid from t_out where k='dish'), null, null, 1),
  ((select v::uuid from t_out where k='ev'), (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'starter', 'ซุป', null, null, 50000, 0),
  ((select v::uuid from t_out where k='ev'), (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'dessert', 'ของหวาน', null, null, null, 2)$$, 3, 'the event menu');
select t_rows(:'O', 'authenticated', $$insert into public.event_costs (event_id, org_id, store_id, kind, name, amount) values
  ((select v::uuid from t_out where k='ev'), (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'chef_fee', 'เชฟรับเชิญ', 300000)$$, 1, 'a guest chef''s fee');
select t_err(:'O', 'authenticated', $$insert into public.event_items (event_id, org_id, store_id, name) values ((select v::uuid from t_out where k='ev'), gen_random_uuid(), (select v::uuid from t_out where k='store'), 'x')$$, '23514', 'a line of another business is refused');

-- two paid bills of 8 guests tagged with the event: 2,000.00 net
select t_sell('88888888-8888-8888-8888-888888888881', 'E001', (select v from t_out where k='dish'), 4);
select t_sell('88888888-8888-8888-8888-888888888882', 'E002', (select v from t_out where k='dish'), 4);
update public.orders set covers = 4 where id in ('88888888-8888-8888-8888-888888888881', '88888888-8888-8888-8888-888888888882');
insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
select (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), x.id, x.no, 'Acme', '00000', false, 0, 0, 'inclusive', 100000, 0, 0, 100000, 100000, 100000, now()
  from (values ('88888888-8888-8888-8888-888888888881'::uuid, 'A-000011'), ('88888888-8888-8888-8888-888888888882'::uuid, 'A-000012')) as x(id, no);
select t_err(:'W', 'authenticated', $$select public.set_order_event(jsonb_build_object('order_id', '88888888-8888-8888-8888-888888888881', 'event_id', (select v from t_out where k='ev')))$$, '42501', 'another business cannot tag a bill');
select t_rows(:'C', 'authenticated', $$select public.set_order_event(jsonb_build_object('order_id', '88888888-8888-8888-8888-888888888881', 'event_id', (select v from t_out where k='ev')))$$, 1, 'the cashier tags a paid bill with the event');
select t_rows(:'C', 'authenticated', $$select public.set_order_event(jsonb_build_object('order_id', '88888888-8888-8888-8888-888888888882', 'event_id', (select v from t_out where k='ev')))$$, 1, 'a second bill');

-- level "menu": steak 8 guests × 200 + soup 500 typed; dessert has no cost → incomplete
select t_val(:'O', 'authenticated', 'r1', $$select public.event_report(jsonb_build_object('event_id', (select v from t_out where k='ev')))::text$$);
do $$ declare r jsonb := (select v::jsonb from t_out where k='r1');
begin
  if (r ->> 'revenue')::bigint <> 200000 or (r ->> 'guests')::int <> 8 or (r ->> 'bills')::int <> 2 or r ->> 'revenue_source' <> 'bills' then raise exception 'FAIL revenue / guests %', r; end if;
  if r ->> 'level' <> 'menu' or (r ->> 'food_cost')::bigint <> 8 * 20000 + 50000 then raise exception 'FAIL menu level %', r; end if;
  if not (r ->> 'incomplete')::boolean or r -> 'missing' ->> 0 <> 'ของหวาน' then raise exception 'FAIL incomplete %', r; end if;
  if (r ->> 'other_costs')::bigint <> 300000 or (r ->> 'profit')::bigint <> 200000 - 210000 - 300000 then raise exception 'FAIL profit %', r; end if;
  if (r ->> 'budget_left')::bigint <> 1500000 - 510000 then raise exception 'FAIL budget %', r; end if;
  raise notice 'PASS the event report at menu level says a dish has no cost';
end $$;
select t_err(:'C', 'authenticated', $$select public.event_report(jsonb_build_object('event_id', (select v from t_out where k='ev')))$$, '42501', 'a cashier cannot read the event''s P&L');

-- level "actual": 2 kg beef issued, 300 g back unopened → 1,700 g at 1,000 / kg
select t_err(:'C', 'authenticated', $$select public.event_stock(jsonb_build_object('event_id', (select v from t_out where k='ev'), 'kind', 'issue', 'lines', jsonb_build_array(jsonb_build_object('item_id', (select v from t_out where k='beef'), 'qty', 2000))))$$, '42501', 'a cashier cannot issue stock to an event');
select t_rows(:'O', 'authenticated', $$select public.event_stock(jsonb_build_object('event_id', (select v from t_out where k='ev'), 'kind', 'issue', 'client_id', 'i1', 'lines', jsonb_build_array(jsonb_build_object('item_id', (select v from t_out where k='beef'), 'qty', 2000))))$$, 1, 'stock issued to the event');
select t_val(:'O', 'authenticated', 'again', $$select public.event_stock(jsonb_build_object('event_id', (select v from t_out where k='ev'), 'kind', 'issue', 'client_id', 'i1', 'lines', jsonb_build_array(jsonb_build_object('item_id', (select v from t_out where k='beef'), 'qty', 2000))))::text$$);
select t_err(:'O', 'authenticated', $$select public.event_stock(jsonb_build_object('event_id', (select v from t_out where k='ev'), 'kind', 'return', 'lines', jsonb_build_array(jsonb_build_object('item_id', (select v from t_out where k='beef'), 'qty', 2001))))$$, '23514', 'more than the event took cannot come back');
select t_rows(:'O', 'authenticated', $$select public.event_stock(jsonb_build_object('event_id', (select v from t_out where k='ev'), 'kind', 'return', 'lines', jsonb_build_array(jsonb_build_object('item_id', (select v from t_out where k='beef'), 'qty', 300))))$$, 1, 'unopened stock comes back');
select t_val(:'O', 'authenticated', 'r2', $$select public.event_report(jsonb_build_object('event_id', (select v from t_out where k='ev')))::text$$);
do $$ declare r jsonb := (select v::jsonb from t_out where k='r2');
begin
  if not ((select v::jsonb from t_out where k='again') ->> 'already')::boolean then raise exception 'FAIL repeat issue'; end if;
  if r ->> 'level' <> 'actual' or (r ->> 'food_actual')::bigint <> 170000 or (r ->> 'food_cost')::bigint <> 170000 then raise exception 'FAIL actual level %', r; end if;
  if t_qty((select v from t_out where k='beef')) <> 5000 - 8 * 200 - 1700 then raise exception 'FAIL stock left %', t_qty((select v from t_out where k='beef')); end if;
  raise notice 'PASS the event costs what it really took (issued minus returned, FIFO)';
end $$;

-- the daily P&L counts the event's main-store stock in the places line, not as food cost
select t_val(:'O', 'authenticated', 'pnl', $$select public.daily_pnl(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (now() at time zone 'Asia/Bangkok')::date, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare d jsonb := (select (v::jsonb) -> 'days' -> 0 from t_out where k='pnl');
begin
  if (d ->> 'events')::bigint <> 170000 or (d ->> 'places')::bigint <> 170000 then raise exception 'FAIL events line %', d; end if;
  if (d ->> 'food_cost')::bigint <> 8 * 20000 then raise exception 'FAIL food cost unchanged %', d; end if;
  raise notice 'PASS the daily P&L puts event stock with the places';
end $$;

-- copy to next month: menu and costs come along, guests and stock do not
select t_val(:'O', 'authenticated', 'copy', $$select public.copy_event(jsonb_build_object('event_id', (select v from t_out where k='ev'), 'date', current_date + 30))::text$$);
do $$ declare v uuid := ((select v::jsonb from t_out where k='copy') ->> 'id')::uuid;
begin
  if (select count(*) from public.event_items where event_id = v) <> 3 or (select count(*) from public.event_costs where event_id = v) <> 1
     or exists (select 1 from public.stock_moves where event_id = v) then raise exception 'FAIL copy'; end if;
  raise notice 'PASS a copied event brings its menu and costs';
end $$;

-- ── buffet sheet: 40 portions out, 6 left (not reusable), 20 heads ──
select t_val(:'O', 'authenticated', 'buf', $$insert into public.events (org_id, store_id, name, kind, event_date, price_per_head, seats_planned)
  values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Wedding buffet', 'buffet', current_date, 60000, 20) returning id::text$$);
select t_rows(:'O', 'authenticated', $$select public.record_event_round(jsonb_build_object('event_id', (select v from t_out where k='buf'), 'round_no', 1, 'heads', 20,
  'lines', jsonb_build_array(jsonb_build_object('menu_item_id', (select v from t_out where k='dish'), 'unit', 'portion', 'produced', 40, 'left_over', 6, 'reusable', false),
                             jsonb_build_object('name', 'ข้าวสวย', 'unit', 'kg', 'produced', 8, 'left_over', 2, 'reusable', true))))$$, 1, 'a buffet round is recorded');
select t_err(:'O', 'authenticated', $$select public.record_event_round(jsonb_build_object('event_id', (select v from t_out where k='buf'), 'round_no', 1, 'heads', 20, 'lines', jsonb_build_array(jsonb_build_object('name', 'x', 'produced', 1))))$$, '23505', 'a round is recorded once');
select t_err(null, 'service_role', $$update public.event_rounds set produced = 1$$, '23514', 'a production sheet is history');
select t_val(:'O', 'authenticated', 'rb', $$select public.event_report(jsonb_build_object('event_id', (select v from t_out where k='buf')))::text$$);
do $$ declare r jsonb := (select v::jsonb from t_out where k='rb'); x jsonb;
begin
  -- no bill counted: revenue = 600.00 a head × 20 planned seats, said so
  if (r ->> 'revenue')::bigint <> 1200000 or r ->> 'revenue_source' <> 'planned' then raise exception 'FAIL planned revenue %', r; end if;
  -- food on the line is a cost: all 40 portions × 200 = 8,000.00
  if r ->> 'level' <> 'actual' or (r ->> 'food_cost')::bigint <> 40 * 20000 then raise exception 'FAIL buffet cost %', r; end if;
  select e into x from jsonb_array_elements(r -> 'rounds') e where e ->> 'name' = 'สเต็ก';
  if (x ->> 'per_head_milli')::int <> 1700 or (x ->> 'waste_bps')::int <> 1500 then raise exception 'FAIL per head / waste %', x; end if;
  select e into x from jsonb_array_elements(r -> 'rounds') e where e ->> 'name' = 'ข้าวสวย';
  if (x ->> 'wasted')::int <> 0 then raise exception 'FAIL reusable rice %', x; end if;
  raise notice 'PASS the buffet sheet: eaten per head, waste per dish, the line cost in stock';
end $$;

-- ── off-menu lines ──
insert into public.orders (id, org_id, store_id, number, business_date, channel, status)
values ('99999999-9999-9999-9999-999999999991', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'F001', (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open');
select t_err(:'C', 'authenticated', $$insert into public.order_lines (org_id, store_id, order_id, name, unit_price, quantity, modifiers, status, off_menu) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '99999999-9999-9999-9999-999999999991', '{"th":"ผัดพิเศษ"}', 20000, 1, '[]', 'new', true)$$,
  case when (select v from t_out where k='cashier_override') = 'true' then 'xxxxx' else '42501' end, 'an off-menu dish needs price.override');
select t_err(:'O', 'authenticated', $$insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, status, off_menu) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '99999999-9999-9999-9999-999999999991', (select v::uuid from t_out where k='dish'), '{"th":"x"}', 20000, 1, '[]', 'new', true)$$, '23514', 'an off-menu line has no menu item');
select t_rows(:'O', 'authenticated', $$insert into public.order_lines (id, org_id, store_id, order_id, name, unit_price, quantity, modifiers, status, off_menu) values
  ('aaaaaaaa-0000-0000-0000-000000000001', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '99999999-9999-9999-9999-999999999991', '{"th":"ผัดพิเศษ"}', 20000, 2, '[]', 'new', true),
  ('aaaaaaaa-0000-0000-0000-000000000002', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '99999999-9999-9999-9999-999999999991', '{"th":"ข้าวต้มพิเศษ"}', 10000, 1, '[]', 'new', true)$$, 2, 'the owner keys two off-menu dishes');
select t_err(:'O', 'authenticated', $$update public.order_lines set off_menu = false where id = 'aaaaaaaa-0000-0000-0000-000000000001'$$, '23514', 'an off-menu line stays off-menu');
update public.orders set status = 'paid' where id = '99999999-9999-9999-9999-999999999991';
insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
select (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '99999999-9999-9999-9999-999999999991', 'A-000021', 'Acme', '00000', false, 0, 0, 'inclusive', 50000, 0, 0, 50000, 50000, 50000, now();

-- the queue and the estimate (default 35 %): 400 × 35 % = 140, 100 × 35 % = 35
select t_val(:'O', 'authenticated', 'q', $$select public.offmenu_queue(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', current_date - 1, 'to', current_date + 1))::text$$);
select t_val(:'O', 'authenticated', 'pnl2', $$select public.daily_pnl(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (now() at time zone 'Asia/Bangkok')::date, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare q jsonb := (select v::jsonb from t_out where k='q'); d jsonb := (select (v::jsonb) -> 'days' -> 0 from t_out where k='pnl2');
begin
  if jsonb_array_length(q -> 'groups') <> 2 or (q ->> 'bps')::int <> 3500 then raise exception 'FAIL queue %', q; end if;
  if (d ->> 'offmenu_estimate')::bigint <> 14000 + 3500 or (d ->> 'food_cost')::bigint <> 8 * 20000 + 17500 then raise exception 'FAIL estimate in P&L %', d; end if;
  raise notice 'PASS off-menu lines are queued and cost the shop''s estimate in the P&L';
end $$;
select t_err(:'C', 'authenticated', $$select public.review_offmenu(jsonb_build_object('line_ids', jsonb_build_array('aaaaaaaa-0000-0000-0000-000000000001'), 'decision', 'estimate'))$$, '42501', 'a cashier cannot review');
-- cost the first with its real ingredients: 150 g beef a plate × 2 = 300 g = 300.00, booked on the bill's day
select t_rows(:'O', 'authenticated', $$select public.review_offmenu(jsonb_build_object('line_ids', jsonb_build_array('aaaaaaaa-0000-0000-0000-000000000001'), 'decision', 'costed',
  'ingredients', jsonb_build_array(jsonb_build_object('item_id', (select v from t_out where k='beef'), 'qty', 150))))$$, 1, 'an off-menu dish is costed with its ingredients');
-- the second becomes a real menu item
select t_val(:'O', 'authenticated', 'mk', $$select public.review_offmenu(jsonb_build_object('line_ids', jsonb_build_array('aaaaaaaa-0000-0000-0000-000000000002'), 'decision', 'menu',
  'menu', jsonb_build_object('category_id', (select v from t_out where k='cat'), 'th', 'ข้าวต้มพิเศษ', 'price', 10000)))::text$$);
select t_err(null, 'service_role', $$update public.offmenu_reviews set cost = 1$$, '23514', 'a review is history');
select t_val(:'O', 'authenticated', 'pnl3', $$select public.daily_pnl(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (now() at time zone 'Asia/Bangkok')::date, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare d jsonb := (select (v::jsonb) -> 'days' -> 0 from t_out where k='pnl3'); m uuid := ((select v::jsonb from t_out where k='mk') ->> 'menu_item_id')::uuid;
begin
  if m is null or not exists (select 1 from public.menu_items where id = m and name ->> 'th' = 'ข้าวต้มพิเศษ') then raise exception 'FAIL new menu item'; end if;
  -- food cost = steak sales 1,600 + costed off-menu 300 + reviewed estimate 35
  if (d ->> 'offmenu_estimate')::bigint <> 3500 or (d ->> 'food_cost')::bigint <> 8 * 20000 + 30000 + 3500 then raise exception 'FAIL costed in P&L %', d; end if;
  raise notice 'PASS a costed off-menu dish uses its ingredients; a new menu item can be made from it';
end $$;
select t_val(:'O', 'authenticated', 'rep', $$select public.review_offmenu(jsonb_build_object('line_ids', jsonb_build_array('aaaaaaaa-0000-0000-0000-000000000001'), 'decision', 'estimate'))::text$$);
do $$ begin
  if ((select v::jsonb from t_out where k='rep') ->> 'lines')::int <> 0 then raise exception 'FAIL reviewed twice'; end if;
  raise notice 'PASS a line is reviewed once';
end $$;
select t_rows(:'O', 'authenticated', $$select public.set_offmenu_bps(jsonb_build_object('store_id', (select v from t_out where k='store'), 'bps', 4000))$$, 1, 'the owner sets the off-menu cost %');
select t_err(:'C', 'authenticated', $$select public.set_offmenu_bps(jsonb_build_object('store_id', (select v from t_out where k='store'), 'bps', 4000))$$, '42501', 'a cashier cannot set it');
select 'ALL EVENTS AND OFF-MENU TESTS PASSED';
