-- Migration 116: food-safety checks filled offline (device time, bounded) and recipes imported from a CSV file.
\set ON_ERROR_STOP on
\set QUIET on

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
create or replace function t_k(key_ text) returns text language sql as $$ select v from t_out where k = key_ $$;
grant execute on function t_k(text) to authenticated, service_role;

-- ── people: owner, manager, cook, cashier of one restaurant; another business ──
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000b2', 'manager@example.test'),
  ('00000000-0000-0000-0000-0000000000c3', 'kitchen@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Acme Co','Acme','restaurant')$$, 1, 'the owner creates a restaurant');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other Co','Other','cafe')$$, 1, 'another business exists');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, u.uid, u.name, r.id from public.orgs o
  join (values ('00000000-0000-0000-0000-0000000000b2'::uuid, 'Manager', 'manager'), ('00000000-0000-0000-0000-0000000000c3'::uuid, 'Cook', 'kitchen'),
               ('00000000-0000-0000-0000-0000000000d4'::uuid, 'Cashier', 'cashier')) as u(uid, name, built) on true
  join public.roles r on r.org_id = o.id and r.built_in = u.built where o.name = 'Acme Co';
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'org', $$select id::text from public.orgs where name = 'Acme Co'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'store', $$select id::text from public.stores where name = 'Acme'$$);
select t_val('00000000-0000-0000-0000-0000000000e5', 'authenticated', 'other_store', $$select id::text from public.stores where name = 'Other'$$);
update public.stores set module_overrides = module_overrides || '{"food.safety": true}'::jsonb where id = t_k('store')::uuid;

-- ══ 1 · FOOD-SAFETY CHECKS FILLED OFFLINE ══
-- an hourly kitchen check all day, 30 minutes of grace, no photo item; it existed three days ago
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'tpl', $$select public.save_food_safety_template(jsonb_build_object('store_id', t_k('store'), 'name', 'Hourly walk-in', 'schedule', 'every_hours',
  'every_hours', 1, 'from_time', '00:00', 'to_time', '23:59', 'grace_min', 30, 'role', 'kitchen', 'items', jsonb_build_array(
    jsonb_build_object('kind', 'yesno', 'label', 'Door seals clean'),
    jsonb_build_object('kind', 'number', 'label', 'Walk-in', 'unit', 'c', 'max_v', 50, 'critical', true))))::text$$);
update public.food_safety_templates set created_at = now() - interval '3 days' where id = t_k('tpl')::uuid;
create or replace function t_answers() returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('item_id', (select id from public.food_safety_items where template_id = t_k('tpl')::uuid and kind = 'yesno'), 'yes', true),
    jsonb_build_object('item_id', (select id from public.food_safety_items where template_id = t_k('tpl')::uuid and kind = 'number'), 'value_v', 30)) $$;
create or replace function t_run(p_id text, p_slot text, p_filled text) returns text language sql as $$
  select public.submit_food_safety_run(jsonb_build_object('client_id', p_id, 'template_id', t_k('tpl'), 'slot_at', p_slot, 'filled_at', p_filled,
    'answers', t_answers()))::text $$;
grant execute on function t_answers(), t_run(text, text, text) to authenticated, service_role;
-- due times: the one about 5 hours ago, 6 hours ago, 7 hours ago, and one about 40 hours ago
create or replace function t_slot(p_hours int) returns text language sql as $$
  select max(x)::text from public.food_safety_templates t,
         generate_series((now() at time zone 'Asia/Bangkok')::date - 2, (now() at time zone 'Asia/Bangkok')::date, interval '1 day') d,
         public.fs_slots(t, d::date) x
   where t.id = t_k('tpl')::uuid and x <= now() - make_interval(hours => p_hours) $$;
grant execute on function t_slot(int) to authenticated, service_role;
select t_val(null, 'service_role', 's5', $$select t_slot(5)$$);
select t_val(null, 'service_role', 's6', $$select t_slot(6)$$);
select t_val(null, 'service_role', 's7', $$select t_slot(7)$$);
select t_val(null, 'service_role', 's8', $$select t_slot(8)$$);
select t_val(null, 'service_role', 's40', $$select t_slot(40)$$);

select t_rows(null, 'service_role', $$select 1 where public.fs_filled_at('{}'::jsonb) = now() and public.fs_filled_at('{"filled_at": "not a time"}'::jsonb) = now()
  and public.fs_filled_at(jsonb_build_object('filled_at', now() - interval '3 days')) = now()
  and public.fs_filled_at(jsonb_build_object('filled_at', now() + interval '1 hour')) = now()
  and public.fs_filled_at(jsonb_build_object('filled_at', now() + interval '2 minutes')) = now()
  and public.fs_filled_at(jsonb_build_object('filled_at', now() - interval '47 hours')) = now() - interval '47 hours'$$, 1,
  'the device time counts only within the last 48 hours; a time ahead is capped at now, a wrong one is replaced by now');

-- filled on the device 10 minutes after the due time, sent 5 hours later: on time, both moments kept
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'r1', $$select t_run('41000000-0000-4000-8000-000000000001', t_k('s5'), (t_k('s5')::timestamptz + interval '10 minutes')::text)$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'r1' and (v::jsonb ->> 'on_time') = 'true' and (v::jsonb ->> 'replay') = 'false'$$, 1, 'a check filled offline in time counts as on time');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_runs where id = '41000000-0000-4000-8000-000000000001'
  and filled_at = t_k('s5')::timestamptz + interval '10 minutes' and created_at > filled_at + interval '4 hours'$$, 1, 'the run keeps when it was filled and when it arrived');
-- the outbox replays it (the first answer was lost): the same id returns the first answer, no second run
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'r1b', $$select t_run('41000000-0000-4000-8000-000000000001', t_k('s5'), (t_k('s5')::timestamptz + interval '10 minutes')::text)$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'r1b' and (v::jsonb ->> 'replay') = 'true' and (v::jsonb ->> 'on_time') = 'true'$$, 1, 'a replay returns the first answer');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_runs where template_id = t_k('tpl')::uuid$$, 1, 'one run');
-- a second device filled the same due time offline too: refused, visible on that device
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select t_run('41000000-0000-4000-8000-000000000009', t_k('s5'), (t_k('s5')::timestamptz + interval '12 minutes')::text)$$, '23505', 'a due time is still filled once');

-- no device time (an online save, or an old app): timed by the server as before → late
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'r2', $$select t_run('41000000-0000-4000-8000-000000000002', t_k('s6'), null)$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'r2' and (v::jsonb ->> 'on_time') = 'false'$$, 1, 'without a device time the check is timed on arrival (late)');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_runs where id = '41000000-0000-4000-8000-000000000002' and filled_at = created_at$$, 1, 'and its filled moment is its arrival');
-- a device clock set to the future does not make it later or earlier than now
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'r3', $$select t_run('41000000-0000-4000-8000-000000000003', t_k('s7'), (now() + interval '3 hours')::text)$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'r3' and (v::jsonb ->> 'on_time') = 'false'$$, 1, 'a device time in the future is not believed');
-- a device clock three days behind cannot make a late check "on time"
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'r4', $$select t_run('41000000-0000-4000-8000-000000000004', t_k('s8'), (now() - interval '3 days')::text)$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'r4' and (v::jsonb ->> 'on_time') = 'false'$$, 1, 'a device time older than 48 hours is not believed');
-- a check of the day before yesterday's evening, filled in time but sent 40 hours later: still accepted, on time
select t_err('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select t_run('41000000-0000-4000-8000-000000000005', t_k('s40'), null)$$, '22023', 'online, a due time 40 hours ago is too old to fill');
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'r5', $$select t_run('41000000-0000-4000-8000-000000000005', t_k('s40'), (t_k('s40')::timestamptz + interval '5 minutes')::text)$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'r5' and (v::jsonb ->> 'on_time') = 'true'$$, 1, 'filled offline at the time: the window is measured from the device time');
-- an extra check (no due time) keeps its device time too
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'r6', $$select t_run('41000000-0000-4000-8000-000000000006', null, (now() - interval '2 hours')::text)$$);
select t_rows(null, 'service_role', $$select 1 from public.food_safety_runs where id = '41000000-0000-4000-8000-000000000006' and on_time is null and filled_at < now() - interval '119 minutes'$$, 1, 'an extra check keeps its device time');
select t_err(null, 'service_role', $$update public.food_safety_runs set filled_at = now() where id = '41000000-0000-4000-8000-000000000006'$$, '23514', 'the filled moment cannot be changed afterwards');

-- the record shows the filled moment and the arrival
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'log', $$select public.food_safety_log(jsonb_build_object('store_id', t_k('store'), 'from', ((now() at time zone 'Asia/Bangkok')::date - 2)::text, 'to', (now() at time zone 'Asia/Bangkok')::date::text))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out o, jsonb_array_elements(o.v::jsonb -> 'runs') r where o.k = 'log' and r ->> 'id' = '41000000-0000-4000-8000-000000000001'
  and (r ->> 'at')::timestamptz = t_k('s5')::timestamptz + interval '10 minutes' and (r ->> 'received_at')::timestamptz > (r ->> 'at')::timestamptz + interval '4 hours'$$, 1, 'the record: filled at the device time, received later');
select t_rows(null, 'service_role', $$select 1 from t_out o, jsonb_array_elements(o.v::jsonb -> 'slots') x where o.k = 'log' and (x ->> 'slot_at')::timestamptz = t_k('s5')::timestamptz and x ->> 'status' = 'done'$$, 1, 'the due time it was filled for is done (on time)');

-- ══ 2 · RECIPES FROM A CSV FILE ══
select t_val(null, 'service_role', 'cat', $$insert into public.menu_categories (org_id, store_id, name) values (t_k('org')::uuid, t_k('store')::uuid, '{"th":"จาน"}') returning id::text$$);
create or replace function t_item(p_store text, th text, unit text) returns text language sql as $f$
  insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000)
  values ((select org_id from public.stores where id = p_store::uuid), p_store::uuid, jsonb_build_object('th', th), unit, 10000) returning id::text $f$;
create or replace function t_dish(th text) returns text language sql as $f$
  insert into public.menu_items (org_id, store_id, category_id, name, prices) values (t_k('org')::uuid, t_k('store')::uuid, t_k('cat')::uuid, jsonb_build_object('th', th), '{"base": 10000}') returning id::text $f$;
select t_val(null, 'service_role', 'rice', $$select t_item(t_k('store'), 'ข้าว', 'g')$$);
select t_val(null, 'service_role', 'egg', $$select t_item(t_k('store'), 'ไข่', 'pcs')$$);
select t_val(null, 'service_role', 'sauce', $$select t_item(t_k('store'), 'น้ำปลา', 'ml')$$);
select t_val(null, 'service_role', 'foreign', $$select t_item(t_k('other_store'), 'ข้าว', 'g')$$);
select t_val(null, 'service_role', 'fried', $$select t_dish('ข้าวผัด')$$);
select t_val(null, 'service_role', 'omelette', $$select t_dish('ไข่เจียว')$$);
select t_val(null, 'service_role', 'untouched', $$select t_dish('ต้มยำ')$$);
insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity)
values (t_k('org')::uuid, t_k('store')::uuid, t_k('fried')::uuid, t_k('sauce')::uuid, 99),
       (t_k('org')::uuid, t_k('store')::uuid, t_k('untouched')::uuid, t_k('sauce')::uuid, 20);

create or replace function t_payload(p_dishes jsonb) returns jsonb language sql as $$ select jsonb_build_object('store_id', t_k('store'), 'dishes', p_dishes) $$;
create or replace function t_good() returns jsonb language sql as $$ select t_payload(jsonb_build_array(
  jsonb_build_object('menu_item_id', t_k('fried'), 'lines', jsonb_build_array(
    jsonb_build_object('item_id', t_k('rice'), 'quantity', 200), jsonb_build_object('item_id', t_k('egg'), 'quantity', 1),
    jsonb_build_object('item_id', t_k('sauce'), 'quantity', 15, 'yield_bps', 9000))),
  jsonb_build_object('menu_item_id', t_k('omelette'), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('egg'), 'quantity', 2))))) $$;
grant execute on function t_payload(jsonb), t_good() to authenticated, service_role;

select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.import_recipes(t_good())$$, '42501', 'a cashier cannot import recipes');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.import_recipes(t_good())$$, '42501', 'nor another business');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.import_recipes(t_payload('[]'::jsonb))$$, '22023', 'a file with no dish');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.import_recipes(t_payload(jsonb_build_array(jsonb_build_object('menu_item_id', t_k('fried'), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('foreign'), 'quantity', 200))))))$$, '22023', 'an ingredient of another shop is refused');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.import_recipes(t_payload(jsonb_build_array(jsonb_build_object('menu_item_id', gen_random_uuid(), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('rice'), 'quantity', 200))))))$$, '22023', 'a dish that is not on the menu');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.import_recipes(t_payload(jsonb_build_array(jsonb_build_object('menu_item_id', t_k('fried'), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('rice'), 'quantity', 0))))))$$, '22023', 'a quantity of zero');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.import_recipes(t_payload(jsonb_build_array(jsonb_build_object('menu_item_id', t_k('fried'), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('rice'), 'quantity', 2.5))))))$$, '22023', 'a quantity that is not whole base units');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.import_recipes(t_payload(jsonb_build_array(jsonb_build_object('menu_item_id', t_k('fried'), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('rice'), 'quantity', 2, 'yield_bps', 20000))))))$$, '22023', 'a usable share above 100 %');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.import_recipes(t_payload(jsonb_build_array(jsonb_build_object('menu_item_id', t_k('fried'), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('rice'), 'quantity', 2), jsonb_build_object('item_id', t_k('rice'), 'quantity', 3))))))$$, '22023', 'one ingredient twice in a dish');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.import_recipes(t_payload(jsonb_build_array(
  jsonb_build_object('menu_item_id', t_k('omelette'), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('egg'), 'quantity', 2))),
  jsonb_build_object('menu_item_id', t_k('omelette'), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('egg'), 'quantity', 3))))))$$, '22023', 'one dish twice');
-- the second dish is broken: nothing at all is written
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.import_recipes(t_payload(jsonb_build_array(
  jsonb_build_object('menu_item_id', t_k('omelette'), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('egg'), 'quantity', 2))),
  jsonb_build_object('menu_item_id', t_k('fried'), 'lines', jsonb_build_array(jsonb_build_object('item_id', t_k('foreign'), 'quantity', 3))))))$$, '22023', 'one bad dish refuses the whole file');
select t_rows(null, 'service_role', $$select 1 from public.recipe_lines where menu_item_id = t_k('omelette')::uuid$$, 0, 'nothing was written by the refusals');

-- the manager (stock.manage) imports: the fried rice recipe is REPLACED, the omelette gets one, tom yum is left alone
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'imp', $$select public.import_recipes(t_good())::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'imp' and v::jsonb = '{"dishes": 2, "lines": 4, "replaced": 1}'::jsonb$$, 1, 'two dishes, four lines, one recipe replaced');
select t_rows(null, 'service_role', $$select 1 from public.recipe_lines where menu_item_id = t_k('fried')::uuid$$, 3, 'fried rice has exactly the three lines of the file');
select t_rows(null, 'service_role', $$select 1 from public.recipe_lines where menu_item_id = t_k('fried')::uuid and item_id = t_k('sauce')::uuid and quantity = 15 and yield_bps = 9000$$, 1, 'the old fish-sauce line was replaced, with its usable share');
select t_rows(null, 'service_role', $$select 1 from public.recipe_lines where menu_item_id = t_k('fried')::uuid and item_id = t_k('rice')::uuid and yield_bps is null$$, 1, 'no usable share = the ingredient''s own');
select t_rows(null, 'service_role', $$select 1 from public.recipe_lines where menu_item_id = t_k('untouched')::uuid and quantity = 20$$, 1, 'a dish the file does not list keeps its recipe');
select t_rows(null, 'service_role', $$select 1 from public.audit_log where action = 'settings.change' and entity = 'recipe_lines' and detail ->> 'import' = 'csv' and (detail ->> 'dishes')::int = 2$$, 1, 'the import is audited');
-- the same file again gives the same recipes
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'imp2', $$select public.import_recipes(t_good())::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'imp2' and v::jsonb = '{"dishes": 2, "lines": 4, "replaced": 2}'::jsonb$$, 1, 'importing the same file twice replaces, never doubles');
select t_rows(null, 'service_role', $$select 1 from public.recipe_lines where menu_item_id in (t_k('fried')::uuid, t_k('omelette')::uuid)$$, 4, 'still four lines');
select t_rows(null, 'service_role', $$select 1 where public.menu_item_cost(t_k('omelette')::uuid) is not null$$, 1, 'the imported recipe has a plate cost');

\echo ALL OFFLINE CHECKS / RECIPE IMPORT TESTS PASSED
