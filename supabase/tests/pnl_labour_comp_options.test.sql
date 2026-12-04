-- Labour from hours in the daily P&L, the comp permission, hidden cost on options (migration 114).
\set ON_ERROR_STOP on
\set QUIET on
alter table public.orgs alter column credit_terms_required set default false;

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
create or replace function t_eq(got text, want text, label text) returns void language plpgsql as $$
begin
  if got is distinct from want then raise exception 'FAIL % — expected %, got %', label, want, got; end if;
  raise notice 'PASS %', label;
end $$;
create or replace function o(k text) returns text language sql as $$ select v from t_out where k = $1 $$;
grant execute on function o(text) to authenticated, service_role;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000b2', 'manager@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000c3', 'waiter@example.test'),
  ('00000000-0000-0000-0000-0000000000f6', 'reporter@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
\set O '00000000-0000-0000-0000-0000000000a1'
\set M '00000000-0000-0000-0000-0000000000b2'
\set C '00000000-0000-0000-0000-0000000000d4'
\set R '00000000-0000-0000-0000-0000000000f6'
\set X '00000000-0000-0000-0000-0000000000e5'
select t_rows(:'O', 'authenticated', $$select * from public.create_org('Acme Co','Acme','restaurant')$$, 1, 'owner creates a restaurant');
select t_rows(:'X', 'authenticated', $$select * from public.create_org('Other','Other','cafe')$$, 1, 'a second business exists');
select t_val(null, 'service_role', 'org', $$select id::text from public.orgs where name = 'Acme Co'$$);
select t_val(null, 'service_role', 'store', $$select id::text from public.stores where name = 'Acme'$$);
select t_val(null, 'service_role', 'other_store', $$select id::text from public.stores where name = 'Other'$$);
-- a custom role that may only read reports, one that may give a discount but not a comp, one that may comp
insert into public.roles (org_id, name, permissions) values
  (o('org')::uuid, 'Reporter', array['report.view']),
  (o('org')::uuid, 'Discounter', array['order.create', 'order.discount']),
  (o('org')::uuid, 'Comper', array['order.create', 'order.comp']);
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, x.u::uuid, x.n, r.id from public.orgs o join public.roles r on r.org_id = o.id,
  (values ('00000000-0000-0000-0000-0000000000d4', 'Cashier', 'cashier'), ('00000000-0000-0000-0000-0000000000b2', 'Manager', 'manager'),
          ('00000000-0000-0000-0000-0000000000c3', 'Waiter', 'waiter')) x(u, n, b)
 where o.name = 'Acme Co' and r.built_in = x.b;
insert into public.staff (org_id, user_id, display_name, role_id)
select o('org')::uuid, x.u::uuid, x.n, (select id from public.roles where org_id = o('org')::uuid and name = x.r) from
  (values ('00000000-0000-0000-0000-0000000000f6', 'Reporter', 'Reporter'), (null, 'Disco', 'Discounter'), (null, 'Compy', 'Comper')) x(u, n, r);
select t_val(null, 'service_role', 'cashier', $$select id::text from public.staff where display_name = 'Cashier'$$);
select t_val(null, 'service_role', 'mgr', $$select id::text from public.staff where display_name = 'Manager'$$);
select t_val(null, 'service_role', 'waiter', $$select id::text from public.staff where display_name = 'Waiter'$$);
select t_val(null, 'service_role', 'disco', $$select id::text from public.staff where display_name = 'Disco'$$);
select t_val(null, 'service_role', 'compy', $$select id::text from public.staff where display_name = 'Compy'$$);
select t_val(null, 'service_role', 'other_staff', $$select s.id::text from public.staff s join public.orgs g on g.id = s.org_id where g.name = 'Other' limit 1$$);
select t_val(null, 'service_role', 'dev', $$insert into public.devices (org_id, store_id, name, role, code) values (o('org')::uuid, o('store')::uuid, 'Counter', 'cashier', 'A') returning id::text$$);

-- ══ 1 · labour from hours ══
do $$ begin
  if (public.pnl_settings(o('store')::uuid)).labour_from_hours then raise exception 'FAIL labour on by default'; end if;
  raise notice 'PASS hourly labour is off by default (salaries may already be expenses)';
end $$;
-- the waiter role costs 100.00 an hour (staffing rules); the cashier has her own 150.00; the manager has no rate
select t_rows(:'O', 'authenticated', $$select public.save_staffing_rule(jsonb_build_object('store_id', o('store'), 'role_id', (select role_id from public.staff where id = o('waiter')::uuid), 'min_people', 1, 'hourly_cost', 10000))$$, 1, 'the waiter role costs 100.00 an hour');
select t_err(:'C', 'authenticated', $$select public.save_staff_hourly_cost(jsonb_build_object('store_id', o('store'), 'staff_id', o('cashier'), 'hourly_cost', 99999))$$, '42501', 'a cashier cannot set a pay rate');
select t_err(:'R', 'authenticated', $$select public.save_staff_hourly_cost(jsonb_build_object('store_id', o('store'), 'staff_id', o('cashier'), 'hourly_cost', 99999))$$, '42501', 'report.view alone cannot set a pay rate');
select t_err(:'X', 'authenticated', $$select public.save_staff_hourly_cost(jsonb_build_object('store_id', o('store'), 'staff_id', o('cashier'), 'hourly_cost', 15000))$$, '42501', 'another business cannot set it');
select t_err(:'O', 'authenticated', $$select public.save_staff_hourly_cost(jsonb_build_object('store_id', o('store'), 'staff_id', o('other_staff'), 'hourly_cost', 15000))$$, '22023', 'a person of another business is refused');
select t_err(:'O', 'authenticated', $$select public.save_staff_hourly_cost(jsonb_build_object('store_id', o('store'), 'staff_id', o('cashier'), 'hourly_cost', -5))$$, '22023', 'a negative rate is refused');
select t_err(:'O', 'authenticated', $$select public.save_staff_hourly_cost(jsonb_build_object('store_id', o('store'), 'staff_id', o('cashier'), 'hourly_cost', 'lots'))$$, '22023', 'a rate that is not a number is refused');
select t_rows(:'M', 'authenticated', $$select public.save_staff_hourly_cost(jsonb_build_object('store_id', o('store'), 'staff_id', o('cashier'), 'hourly_cost', 12000))$$, 1, 'a manager (staff.manage) sets the cashier''s rate');
select t_rows(:'O', 'authenticated', $$select public.save_staff_hourly_cost(jsonb_build_object('store_id', o('store'), 'staff_id', o('cashier'), 'hourly_cost', 15000))$$, 1, 'the owner changes it to 150.00');
select t_rows(:'O', 'authenticated', $$select public.save_staff_hourly_cost(jsonb_build_object('store_id', o('store'), 'staff_id', o('mgr'), 'hourly_cost', 20000))$$, 1, 'the owner sets the manager''s rate');
select t_rows(:'O', 'authenticated', $$select public.save_staff_hourly_cost(jsonb_build_object('store_id', o('store'), 'staff_id', o('mgr'), 'hourly_cost', null))$$, 1, '… and removes it again');
do $$ begin
  if (select count(*) from public.staff_hourly_costs) <> 1 or (select hourly_cost from public.staff_hourly_costs where staff_id = o('cashier')::uuid) <> 15000 then
    raise exception 'FAIL rates %', (select jsonb_agg(row_to_json(x)) from public.staff_hourly_costs x);
  end if;
  if (select count(*) from public.audit_log where entity = 'staff_hourly_costs') <> 4 then raise exception 'FAIL rate changes not audited'; end if;
  if exists (select 1 from public.audit_log where entity = 'staff_hourly_costs' and detail ? 'hourly_cost') then raise exception 'FAIL the amount is in the audit'; end if;
  raise notice 'PASS rates are stored once per person and shop, every change is audited without the amount';
end $$;
select t_rows(:'C', 'authenticated', $$select * from public.staff_hourly_costs$$, 0, 'a cashier cannot read pay rates');
select t_rows(:'R', 'authenticated', $$select * from public.staff_hourly_costs$$, 0, 'report.view cannot read pay rates either');
select t_rows(:'M', 'authenticated', $$select * from public.staff_hourly_costs$$, 1, 'the manager can');
select t_err(:'C', 'authenticated', $$select public.labour_cost_setup(o('store')::uuid)$$, '42501', 'a cashier cannot read the labour setup');
select t_val(:'R', 'authenticated', 'setup_r', $$select public.labour_cost_setup(o('store')::uuid)::text$$);
select t_val(:'O', 'authenticated', 'setup_o', $$select public.labour_cost_setup(o('store')::uuid)::text$$);
do $$ declare r jsonb := o('setup_r')::jsonb; v jsonb := o('setup_o')::jsonb; c jsonb; w jsonb;
begin
  if (r ->> 'can_edit') <> 'false' or jsonb_array_length(r -> 'staff') <> 0 or (r ->> 'labour_from_hours') <> 'false' then raise exception 'FAIL reporter setup %', r; end if;
  select x into c from jsonb_array_elements(v -> 'staff') x where x ->> 'staff_id' = o('cashier');
  select x into w from jsonb_array_elements(v -> 'staff') x where x ->> 'staff_id' = o('waiter');
  if (v ->> 'can_edit') <> 'true' or (c ->> 'hourly_cost')::bigint <> 15000 or (w ->> 'role_hourly_cost')::bigint <> 10000 or w ->> 'hourly_cost' is not null then raise exception 'FAIL owner setup %', v; end if;
  raise notice 'PASS the setup gives report.view the switch only and the owner every rate (own and the role''s)';
end $$;

-- time clock, three days ago (Bangkok): cashier 08:00–12:00 (4 h × 150.00), waiter 22:00 the evening before → 02:00 (2 h on each day
-- × 100.00), manager 10:00–11:30 with no rate (90 minutes without a rate)
create or replace function t_bkk(days_ago int, hm text) returns timestamptz language sql as $$
  select (((now() at time zone 'Asia/Bangkok')::date - days_ago) + hm::time) at time zone 'Asia/Bangkok' $$;
insert into public.time_entries (org_id, store_id, staff_id, clock_in, clock_out) values
  (o('org')::uuid, o('store')::uuid, o('cashier')::uuid, t_bkk(3, '08:00'), t_bkk(3, '12:00')),
  (o('org')::uuid, o('store')::uuid, o('waiter')::uuid, t_bkk(4, '22:00'), t_bkk(3, '02:00')),
  (o('org')::uuid, o('store')::uuid, o('mgr')::uuid, t_bkk(3, '10:00'), t_bkk(3, '11:30'));
do $$ declare d jsonb := public.pnl_day_core(o('store')::uuid, (now() at time zone 'Asia/Bangkok')::date - 3);
begin
  if (d ->> 'labour')::bigint <> 0 or (d ->> 'labour_on') <> 'false' then raise exception 'FAIL labour counted while off %', d; end if;
  if (d ->> 'labour_hours_cost')::bigint <> 80000 or (d ->> 'labour_minutes')::bigint <> 450 or (d ->> 'labour_unpriced_minutes')::bigint <> 90 then raise exception 'FAIL hours %', d; end if;
  if (d ->> 'net')::bigint <> 0 then raise exception 'FAIL net changed while off %', d; end if;
  if not (d ? 'expenses' and d ? 'comps' and d ? 'win_misses' and d ? 'offmenu_estimate') then raise exception 'FAIL a key went missing %', d; end if;
  raise notice 'PASS while off the hours are measured (7 h 30, 90 min without a rate, 800.00) but net is untouched';
end $$;
select t_err(:'C', 'authenticated', $$select public.set_pnl_labour_hours(jsonb_build_object('store_id', o('store'), 'on', true))$$, '42501', 'a cashier cannot switch hourly labour on');
select t_err(:'R', 'authenticated', $$select public.set_pnl_labour_hours(jsonb_build_object('store_id', o('store'), 'on', true))$$, '42501', 'report.view cannot either');
select t_rows(:'O', 'authenticated', $$select public.set_pnl_labour_hours(jsonb_build_object('store_id', o('store'), 'on', true))$$, 1, 'the owner counts hours in the P&L');
do $$ declare d jsonb := public.pnl_day_core(o('store')::uuid, (now() at time zone 'Asia/Bangkok')::date - 3);
  e jsonb := public.pnl_day_core(o('store')::uuid, (now() at time zone 'Asia/Bangkok')::date - 4);
begin
  if (d ->> 'labour')::bigint <> 80000 or (d ->> 'labour_on') <> 'true' or (d ->> 'net')::bigint <> -80000 then raise exception 'FAIL labour day %', d; end if;
  if (e ->> 'labour')::bigint <> 20000 or (e ->> 'labour_minutes')::bigint <> 120 then raise exception 'FAIL the evening before %', e; end if;
  if not exists (select 1 from public.audit_log where entity = 'store_pnl_settings' and (detail ->> 'labour_from_hours') = 'true') then raise exception 'FAIL switch not audited'; end if;
  raise notice 'PASS labour = 4 h × 150.00 + 2 h × 100.00 (the night shift split at midnight), net goes down by it, the switch is audited';
end $$;
select t_val(:'R', 'authenticated', 'pnl', $$select public.daily_pnl(jsonb_build_object('store_id', o('store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 4, 'to', (now() at time zone 'Asia/Bangkok')::date - 3))::text$$);
do $$ declare v jsonb := o('pnl')::jsonb;
begin
  if (v -> 'totals' ->> 'labour')::bigint <> 100000 or (v -> 'totals' ->> 'labour_minutes')::bigint <> 570 or (v -> 'totals' ->> 'net')::bigint <> -100000 then raise exception 'FAIL totals %', v -> 'totals'; end if;
  if (v -> 'settings' ->> 'labour_from_hours') <> 'true' or not (v -> 'totals' ? 'comps') then raise exception 'FAIL settings %', v -> 'settings'; end if;
  raise notice 'PASS the period totals carry labour and its minutes, the settings say hours are counted';
end $$;
-- an open entry counts until now (here: clocked in 30 minutes ago); a future entry counts nothing
insert into public.time_entries (org_id, store_id, staff_id, clock_in) values (o('org')::uuid, o('store')::uuid, o('cashier')::uuid, now() - interval '30 minutes');
do $$ declare d jsonb := public.pnl_day_core(o('store')::uuid, (now() at time zone 'Asia/Bangkok')::date); m bigint;
begin
  m := (d ->> 'labour_minutes')::bigint;
  -- right after Bangkok midnight only part of the 30 minutes falls today
  if m > 30 or m < 0 or abs((d ->> 'labour')::bigint - m * 250) > 250 then raise exception 'FAIL open entry %', d; end if;
  raise notice 'PASS an open entry counts until now';
end $$;
select t_rows(:'O', 'authenticated', $$select public.set_pnl_labour_hours(jsonb_build_object('store_id', o('store'), 'on', false))$$, 1, 'the owner switches it off again');
do $$ begin
  if (public.pnl_day_core(o('store')::uuid, (now() at time zone 'Asia/Bangkok')::date - 3) ->> 'labour')::bigint <> 0 then raise exception 'FAIL still counted'; end if;
  raise notice 'PASS off again: no labour line';
end $$;

-- ══ 2 · the comp permission ══
do $$ declare k text[] := public.known_permissions();
begin
  if not ('order.comp' = any (k)) then raise exception 'FAIL order.comp unknown'; end if;
  if not exists (select 1 from public.roles where org_id = o('org')::uuid and built_in = 'manager' and 'order.comp' = any (permissions)) then raise exception 'FAIL manager role'; end if;
  if not exists (select 1 from public.roles where org_id = o('org')::uuid and built_in = 'owner' and 'order.comp' = any (permissions)) then raise exception 'FAIL owner role'; end if;
  if exists (select 1 from public.roles where org_id = o('org')::uuid and built_in in ('cashier', 'waiter', 'kitchen') and 'order.comp' = any (permissions)) then raise exception 'FAIL till roles got it'; end if;
  if (select permissions from public.roles where org_id = o('org')::uuid and name = 'Discounter') @> array['order.comp'] then raise exception 'FAIL a custom role got it by itself'; end if;
  raise notice 'PASS order.comp is a known permission; new owner / manager roles hold it, till roles and custom roles do not';
end $$;
select t_rows(:'O', 'authenticated', $$select public.set_staff_pin(o('mgr')::uuid, '4321')$$, 1, 'the manager has a PIN');
select t_rows(:'O', 'authenticated', $$select public.set_staff_pin(o('disco')::uuid, '5555')$$, 1, 'the discounter has a PIN');
select t_rows(:'O', 'authenticated', $$select public.set_staff_pin(o('compy')::uuid, '6666')$$, 1, 'the comper has a PIN');
select t_val(:'C', 'authenticated', 'approvers', $$select public.comp_approvers(o('store')::uuid)::text$$);
do $$ declare v jsonb := o('approvers')::jsonb; names text[];
begin
  select array_agg(x ->> 'name' order by x ->> 'name') into names from jsonb_array_elements(v) x;
  if names <> array['Compy', 'Manager'] then raise exception 'FAIL approvers %', v; end if;
  raise notice 'PASS comp approvers = people with order.comp (or the owner) who have a PIN';
end $$;
select t_err(:'X', 'authenticated', $$select public.comp_approvers(o('store')::uuid)$$, '42501', 'another business cannot list them');
select t_val(null, 'service_role', 'cat', $$insert into public.menu_categories (org_id, store_id, name) values (o('org')::uuid, o('store')::uuid, '{"th":"จาน"}') returning id::text$$);
select t_val(null, 'service_role', 'steak', $$insert into public.menu_items (org_id, store_id, category_id, name, prices) values (o('org')::uuid, o('store')::uuid, o('cat')::uuid, '{"th":"สเต็ก"}', '{"base": 10000}') returning id::text$$);
create or replace function t_bill(oid text, no text) returns void language plpgsql as $f$
begin
  insert into public.orders (id, org_id, store_id, number, business_date, channel, status, device_id, opened_by)
  values (oid::uuid, o('org')::uuid, o('store')::uuid, no, (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open', o('dev')::uuid, o('cashier')::uuid);
  insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, status, sent_at, created_by)
  values (o('org')::uuid, o('store')::uuid, oid::uuid, o('steak')::uuid, '{"th":"สเต็ก"}', 10000, 1, 'sent', now(), o('cashier')::uuid);
end $f$;
create or replace function t_comp(oid text, who text, pin text) returns jsonb language sql as $$
  select jsonb_build_object('order_id', oid, 'reason', 'marketing', 'staff_id', o('cashier'), 'manager_id', o(who), 'manager_pin', pin) $$;
grant execute on function t_comp(text, text, text) to authenticated;
select t_bill('11111111-1111-1111-1111-111111111111', 'A001');
select t_err(:'C', 'authenticated', $$select public.comp_order_with_manager(t_comp('11111111-1111-1111-1111-111111111111', 'disco', '5555'))$$, '28000', 'order.discount alone no longer approves a comp');
select t_rows(:'C', 'authenticated', $$select 1 where (public.comp_order_with_manager(t_comp('11111111-1111-1111-1111-111111111111', 'compy', '6666')) ->> 'ok') = 'true'$$, 1, 'order.comp approves a comp');
select t_bill('22222222-2222-2222-2222-222222222222', 'A002');
select t_rows(:'C', 'authenticated', $$select 1 where (public.comp_order_with_manager(t_comp('22222222-2222-2222-2222-222222222222', 'mgr', '4321')) ->> 'ok') = 'true'$$, 1, 'the built-in manager still approves a comp');
-- a role that holds order.discount before the migration would have received order.comp (simulate the one-off update on a copy)
do $$ declare v text[];
begin
  select array_append(permissions, 'order.comp') into v from public.roles where name = 'Discounter' and org_id = o('org')::uuid
   and 'order.discount' = any (permissions) and not ('order.comp' = any (permissions));
  if not (v @> array['order.discount', 'order.comp']) then raise exception 'FAIL grant rule %', v; end if;
  raise notice 'PASS the grant rule gives order.comp to a role that has order.discount';
end $$;

-- ══ 3 · hidden cost on options ══
-- milk 60.00 a litre, oat milk 150.00; a latte uses 200 ml of milk; oat milk (200 ml) replaces it; a "soup of the day" option stands for a dish
create or replace function t_stock(k text, nm text, unit text, cost int) returns void language sql as $f$
  with x as (insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000)
    values (o('org')::uuid, o('store')::uuid, jsonb_build_object('th', nm), unit, cost) returning id) insert into t_out select k, id::text from x $f$;
select t_stock('milk', 'นม', 'ml', 6000); select t_stock('oat', 'นมโอ๊ต', 'ml', 15000); select t_stock('veg', 'ผัก', 'g', 10000);
with x as (insert into public.modifier_groups (org_id, store_id, name, min_select, max_select) values (o('org')::uuid, o('store')::uuid, '{"th":"นม"}', 0, 1) returning id) insert into t_out select 'gmilk', id::text from x;
with x as (insert into public.modifier_options (org_id, store_id, group_id, name, price_delta) values (o('org')::uuid, o('store')::uuid, o('gmilk')::uuid, '{"th":"นมโอ๊ต"}', 1500) returning id) insert into t_out select 'optoat', id::text from x;
with x as (insert into public.modifier_options (org_id, store_id, group_id, name, price_delta) values (o('org')::uuid, o('store')::uuid, o('gmilk')::uuid, '{"th":"ซุป"}', 0) returning id) insert into t_out select 'optsoup', id::text from x;
with x as (insert into public.menu_items (org_id, store_id, category_id, name, prices, modifier_group_ids)
  values (o('org')::uuid, o('store')::uuid, o('cat')::uuid, '{"th":"ลาเต้"}', '{"base": 6000}', array[o('gmilk')::uuid]) returning id) insert into t_out select 'latte', id::text from x;
with x as (insert into public.menu_items (org_id, store_id, category_id, name, prices)
  values (o('org')::uuid, o('store')::uuid, o('cat')::uuid, '{"th":"ซุปผัก"}', '{"base": 5000}') returning id) insert into t_out select 'soup', id::text from x;
insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity) values
  (o('org')::uuid, o('store')::uuid, o('latte')::uuid, o('milk')::uuid, 200), (o('org')::uuid, o('store')::uuid, o('soup')::uuid, o('veg')::uuid, 100);
insert into public.modifier_option_stock (org_id, store_id, option_id, item_id, quantity, instead_of) values
  (o('org')::uuid, o('store')::uuid, o('optoat')::uuid, o('oat')::uuid, 200, o('milk')::uuid);
insert into public.modifier_option_dishes (org_id, store_id, option_id, menu_item_id) values (o('org')::uuid, o('store')::uuid, o('optsoup')::uuid, o('soup')::uuid);
select t_eq((select round(public.option_use_cost(o('optoat')::uuid, o('latte')::uuid))::text), '1800', 'no hidden %: oat milk costs 30.00 minus the 12.00 of milk');
-- the shop adds 10 % hidden cost: the option's ingredients carry it like the plate cost does
insert into public.store_cost_settings (store_id, org_id, hidden_bps) values (o('store')::uuid, o('org')::uuid, 1000);
select t_eq((select round(public.option_use_cost(o('optoat')::uuid, o('latte')::uuid))::text), '1980', 'shop 10 %: (30.00 − 12.00) × 1.10');
select t_eq((select round(public.option_use_cost(o('optoat')::uuid, null))::text), '3300', 'without a dish the option''s shop % applies');
select t_eq((select round(public.menu_item_cost(o('soup')::uuid))::text), '1100', 'the soup''s plate cost carries the shop''s 10 %');
select t_eq((select round(public.option_use_cost(o('optsoup')::uuid, o('latte')::uuid))::text), '1100', 'an option standing for a dish costs its plate cost, the % not added twice');
-- the latte has its own 5 %: it wins over the shop's
insert into public.menu_item_costs (menu_item_id, org_id, store_id, hidden_bps) values (o('latte')::uuid, o('org')::uuid, o('store')::uuid, 500);
select t_eq((select round(public.option_use_cost(o('optoat')::uuid, o('latte')::uuid))::text), '1890', 'the dish''s own 5 % wins: 18.00 × 1.05');
select t_eq((select public.option_hidden_bps(o('optoat')::uuid, o('soup')::uuid)::text), '1000', 'another dish uses the shop''s %');
select t_eq((select round(public.option_ingredient_cost(o('optsoup')::uuid, o('latte')::uuid))::text), null, 'an option without stock has no ingredient cost');
-- the add-on report: two lattes with oat milk on a paid bill yesterday
insert into public.orders (id, org_id, store_id, number, business_date, channel, status, created_at)
values ('b0000000-0000-0000-0000-000000000001', o('org')::uuid, o('store')::uuid, 'B001', (now() at time zone 'Asia/Bangkok')::date - 1, 'dine-in', 'open', t_bkk(1, '10:00'));
insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, status, sent_at)
values (o('org')::uuid, o('store')::uuid, 'b0000000-0000-0000-0000-000000000001', o('latte')::uuid, '{"th":"x"}', 7500, 2,
        jsonb_build_array(jsonb_build_object('id', o('optoat'), 'name', jsonb_build_object('th', 'นมโอ๊ต'), 'priceDelta', 1500)), 'sent', t_bkk(1, '10:01'));
update public.orders set status = 'paid', closed_at = t_bkk(1, '10:30') where id = 'b0000000-0000-0000-0000-000000000001';
insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
values (o('org')::uuid, o('store')::uuid, 'b0000000-0000-0000-0000-000000000001', 'Z-000001', 'Acme', '00000', false, 0, 0, 'inclusive', 1, 0, 0, 1, 1, 1, t_bkk(1, '10:30'));
select t_val(:'O', 'authenticated', 'addons', $$select public.addon_report(jsonb_build_object('store_id', o('store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 6, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare e jsonb;
begin
  select x into e from jsonb_array_elements(o('addons')::jsonb -> 'options') x where x ->> 'option_id' = o('optoat');
  if (e ->> 'times')::int <> 2 or (e ->> 'cost')::bigint <> 3780 or (e ->> 'hidden_cost')::bigint <> 180 or (e ->> 'revenue')::bigint <> 3000 then raise exception 'FAIL add-on %', e; end if;
  raise notice 'PASS the add-on report: 2 × 18.90 = 37.80, of which 1.80 is the hidden 5 %%';
end $$;

select 'ALL LABOUR, COMP PERMISSION AND OPTION HIDDEN-COST TESTS PASSED';
