-- Expenses, daily P&L, incentive pool (migration 102).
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
-- a paid bill today with net 1,000.00 (food cost from a recipe: 300 g of beef at ฿1,000/kg = ฿300)
select t_val(null, 'service_role', 'beef', $$select t_item('เนื้อ', 'g', 1000000)$$);
select t_in((select v from t_out where k='beef'), 1000, 100000);
select t_val(null, 'service_role', 'dish', $$select t_dish('สเต็ก')$$);
select t_line((select v from t_out where k='dish'), (select v from t_out where k='beef'), 300);
select t_sell('44444444-4444-4444-4444-444444444444', 'A001', (select v from t_out where k='dish'), 1);
insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
select (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '44444444-4444-4444-4444-444444444444', 'A-000001', 'Acme', '00000', false, 0, 0, 'inclusive', 100000, 0, 0, 100000, 100000, 100000, now();

-- expenses: rent 30,000 a month, staff meal 50 a head (one person clocked in), card fees 2 % of sales, a one-off repair today
select t_err(:'C', 'authenticated', $$insert into public.shop_expenses (org_id, store_id, name, driver, amount) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'x', 'monthly', 100)$$, '42501', 'a cashier cannot add expenses');
select t_rows(:'O', 'authenticated', $$insert into public.shop_expenses (org_id, store_id, name, category, driver, amount, from_date) values
  ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'ค่าเช่า', 'rent', 'monthly', 3000000, '2026-01-01'),
  ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'อาหารพนักงาน', 'staff_meal', 'per_head', 5000, '2026-01-01')$$, 2, 'monthly and per-head expenses');
select t_rows(:'O', 'authenticated', $$insert into public.shop_expenses (org_id, store_id, name, category, driver, bps, from_date) values
  ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'ค่าธรรมเนียมบัตร', 'card_fees', 'pct_sales', 200, '2026-01-01')$$, 1, 'a share of sales');
select t_rows(:'O', 'authenticated', format($$insert into public.shop_expenses (org_id, store_id, name, category, driver, amount, on_date, from_date) values
  ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'ซ่อมตู้เย็น', 'repairs', 'one_off', 150000, %L, '2026-01-01')$$, (now() at time zone 'Asia/Bangkok')::date), 1, 'a one-off');
select t_err(:'O', 'authenticated', $$insert into public.shop_expenses (org_id, store_id, name, driver, bps) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'bad', 'monthly', 100)$$, '23514', 'a monthly expense needs an amount');
insert into public.time_entries (org_id, store_id, staff_id, clock_in) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='cashier_staff'), now());

do $$
declare e public.shop_expenses; d date := '2026-02-01'; total bigint := 0;
begin
  -- a monthly amount over a month adds up exactly (30,000.00 over 28 days)
  select * into e from public.shop_expenses where name = 'ค่าเช่า';
  while d < '2026-03-01' loop total := total + public.expense_on_day(e, d, 0, 0, 0); d := d + 1; end loop;
  if total <> 3000000 then raise exception 'FAIL monthly spread %', total; end if;
  raise notice 'PASS a monthly expense spreads over its month to the satang';
end $$;

select t_val(:'O', 'authenticated', 'pnl', $$select public.daily_pnl(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (now() at time zone 'Asia/Bangkok')::date, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare d jsonb := (select (v::jsonb) -> 'days' -> 0 from t_out where k='pnl'); rent bigint;
begin
  rent := 3000000 / extract(day from (date_trunc('month', now() at time zone 'Asia/Bangkok') + interval '1 month - 1 day'))::bigint;
  if (d ->> 'sales')::bigint <> 100000 or (d ->> 'food_cost')::bigint <> 30000 or (d ->> 'heads')::int <> 1 then raise exception 'FAIL day figures %', d; end if;
  -- expenses: rent share (+1 satang on early days) + 50 + 2 % of 1,000 = 20 + repair 1,500
  if (d ->> 'expenses')::bigint not between rent + 5000 + 2000 + 150000 and rent + 1 + 5000 + 2000 + 150000 then raise exception 'FAIL expenses %', d; end if;
  if (d ->> 'net')::bigint <> 100000 - 30000 - (d ->> 'expenses')::bigint then raise exception 'FAIL net %', d; end if;
  if (d ->> 'food_cost_bps')::int <> 3000 or not (d -> 'flags') ? 'loss' then raise exception 'FAIL ratios / flags %', d; end if;
  raise notice 'PASS the daily P&L (sales, FIFO food cost, heads, the four drivers, net, flags)';
end $$;
select t_err(:'C', 'authenticated', $$select public.daily_pnl(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', '2026-01-01', 'to', '2026-01-01'))$$, '42501', 'a cashier cannot read the P&L');

-- the incentive: a winning day = net margin >= target and food cost <= target; make today win with the shop's own targets
insert into public.store_pnl_settings (store_id, org_id, net_margin_target_bps, food_cost_target_bps, win_rule, incentive_per_day)
values ((select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='org'), -10000, 5000, 'food_cost', 50000);
do $$ begin
  if not (public.pnl_day_core((select v::uuid from t_out where k='store'), (now() at time zone 'Asia/Bangkok')::date) ->> 'win')::boolean then raise exception 'FAIL today wins'; end if;
  raise notice 'PASS a day wins by the shop''s own rule';
end $$;
-- last month: three people worked one day each; one winning day (50,000.00 of sales) makes a pool of 500.00 → 166.67 / 166.67 / 166.66
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, null, x.n, r.id from public.orgs o join public.roles r on r.org_id = o.id and r.built_in = 'waiter', (values ('W1'), ('W2')) x(n) where o.name = 'Acme Co';
insert into public.time_entries (org_id, store_id, staff_id, clock_in, clock_out)
select (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), st.id,
       ((date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month')::date::timestamp + interval '10 hours') at time zone 'Asia/Bangkok',
       ((date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month')::date::timestamp + interval '18 hours') at time zone 'Asia/Bangkok'
  from public.staff st where st.display_name in ('Cashier', 'W1', 'W2');
insert into public.orders (id, org_id, store_id, number, business_date, channel, status)
values ('55555555-5555-5555-5555-555555555555', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'A002', (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open');
insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, created_at, issued_at)
values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '55555555-5555-5555-5555-555555555555', 'A-000002', 'Acme', '00000', false, 0, 0, 'inclusive', 5000000, 0, 0, 5000000, 5000000, 5000000,
        ((date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month')::date::timestamp + interval '12 hours') at time zone 'Asia/Bangkok',
        ((date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month')::date::timestamp + interval '12 hours') at time zone 'Asia/Bangkok');
select t_val(:'O', 'authenticated', 'inc', $$select public.incentive_month(jsonb_build_object('store_id', (select v from t_out where k='store'), 'month', to_char(now() at time zone 'Asia/Bangkok' - interval '1 month', 'YYYY-MM')))::text$$);
do $$ declare v jsonb := (select v::jsonb from t_out where k='inc'); a bigint[];
begin
  if (v ->> 'wins')::int <> 1 or (v ->> 'pool')::bigint <> 50000 or (v ->> 'days_total')::int <> 3 then raise exception 'FAIL pool %', v; end if;
  select array_agg((x ->> 'amount')::bigint order by (x ->> 'amount')::bigint desc) into a from jsonb_array_elements(v -> 'shares') x;
  if a <> array[16667, 16667, 16666]::bigint[] then raise exception 'FAIL split %', a; end if;
  raise notice 'PASS the pool splits by days worked, exact to the satang';
end $$;
select t_err(:'C', 'authenticated', $$select public.record_incentive(jsonb_build_object('store_id', (select v from t_out where k='store'), 'month', to_char(now() at time zone 'Asia/Bangkok' - interval '1 month', 'YYYY-MM')))$$, '42501', 'a cashier cannot record the incentive');
select t_err(:'O', 'authenticated', $$select public.record_incentive(jsonb_build_object('store_id', (select v from t_out where k='store'), 'month', to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM')))$$, '55000', 'this month is not over yet');
select t_val(:'O', 'authenticated', 'rec', $$select public.record_incentive(jsonb_build_object('store_id', (select v from t_out where k='store'), 'month', to_char(now() at time zone 'Asia/Bangkok' - interval '1 month', 'YYYY-MM')))::text$$);
select t_val(:'O', 'authenticated', 'rec2', $$select public.record_incentive(jsonb_build_object('store_id', (select v from t_out where k='store'), 'month', to_char(now() at time zone 'Asia/Bangkok' - interval '1 month', 'YYYY-MM')))::text$$);
do $$ begin
  if (select sum(amount) from public.incentive_payouts) <> 50000 or (select count(*) from public.incentive_payouts) <> 3 then raise exception 'FAIL recorded'; end if;
  if not ((select v::jsonb from t_out where k='rec2') ->> 'already')::boolean then raise exception 'FAIL once per month'; end if;
  raise notice 'PASS the month is recorded once, as history';
end $$;
select t_err(null, 'service_role', $$update public.incentive_payouts set amount = 1$$, '23514', 'payouts are history');

-- 06:00 notices for yesterday: put a loss yesterday
insert into public.orders (id, org_id, store_id, number, business_date, channel, status)
values ('66666666-6666-6666-6666-666666666666', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'A003', (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open');
insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, created_at, issued_at)
values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '66666666-6666-6666-6666-666666666666', 'A-000003', 'Acme', '00000', false, 0, 0, 'inclusive', 100, 0, 0, 100, 100, 100, now() - interval '1 day', now() - interval '1 day');
select t_rows(null, 'service_role', $$select public.pnl_daily_notices()$$, 1, 'the 06:00 P&L check runs');
do $$ begin
  if not exists (select 1 from public.app_notifications where kind = 'pnl.alert') then raise exception 'FAIL a loss yesterday tells the managers'; end if;
  raise notice 'PASS a loss yesterday tells the managers';
end $$;
-- migration 103: a bill closed on an offline till 3 days ago and synced now belongs to the day it was ISSUED, cost and all
select t_sell('77777777-7777-7777-7777-777777777777', 'A004', (select v from t_out where k='dish'), 1);
insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
select (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '77777777-7777-7777-7777-777777777777', 'A-000004', 'Acme', '00000', false, 0, 0, 'inclusive', 100000, 0, 0, 100000, 100000, 100000, now() - interval '3 days';
select t_val(:'O', 'authenticated', 'pnl3', $$select public.daily_pnl(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 3, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare r jsonb := (select v::jsonb from t_out where k='pnl3');
begin
  if (r -> 'days' -> 0 ->> 'sales')::bigint <> 100000 or (r -> 'days' -> 0 ->> 'food_cost')::bigint <> 30000 then raise exception 'FAIL offline bill day %', r -> 'days' -> 0; end if;
  if (r -> 'days' -> 3 ->> 'sales')::bigint <> 100000 or (r -> 'days' -> 3 ->> 'food_cost')::bigint <> 30000 then raise exception 'FAIL today changed %', r -> 'days' -> 3; end if;
  raise notice 'PASS an offline bill counts on the day it was issued, with its food cost';
end $$;
select 'ALL DAILY PNL TESTS PASSED';
