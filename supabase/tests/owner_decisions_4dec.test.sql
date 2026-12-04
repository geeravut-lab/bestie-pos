-- Migration 113: owner decisions of 4 Dec — the built-in Manager holds price.override; restricted food-safety checklists
-- (the ready-made staff-hygiene list) whose answers only checklist managers can read.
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

-- ── people: owner, manager, cashier, kitchen of one café; another business ──
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000b2', 'manager@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000c3', 'kitchen@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Cafe Co','Palm Cafe','cafe')$$, 1, 'the owner creates a cafe');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other Co','Other','cafe')$$, 1, 'another business exists');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, u.uid, u.name, r.id from public.orgs o
  join (values ('00000000-0000-0000-0000-0000000000b2'::uuid, 'Manager', 'manager'), ('00000000-0000-0000-0000-0000000000d4'::uuid, 'Cashier', 'cashier'),
               ('00000000-0000-0000-0000-0000000000c3'::uuid, 'Cook', 'kitchen')) as u(uid, name, built) on true
  join public.roles r on r.org_id = o.id and r.built_in = u.built where o.name = 'Cafe Co';
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'org', $$select id::text from public.orgs where name = 'Cafe Co'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'store', $$select id::text from public.stores where name = 'Palm Cafe'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'cook', $$select id::text from public.staff where display_name = 'Cook'$$);

create or replace function t_store() returns text language sql as $$ select v from t_out where k = 'store' $$;
create or replace function t_k(key_ text) returns text language sql as $$ select v from t_out where k = key_ $$;
grant execute on function t_store(), t_k(text) to authenticated, service_role;
-- a tiny "JPEG" (right first bytes, 204 bytes) and a fake one
create or replace function t_jpeg() returns jsonb language sql as $$
  select jsonb_build_object('mime', 'image/jpeg', 'data', encode('\xffd8ffe0'::bytea || decode(repeat('00', 200), 'hex'), 'base64')) $$;
create or replace function t_fake() returns jsonb language sql as $$
  select jsonb_build_object('mime', 'image/jpeg', 'data', encode(decode(repeat('41', 200), 'hex'), 'base64')) $$;
grant execute on function t_jpeg(), t_fake() to authenticated, service_role;


-- ══ 1 · MANAGER MAY OVERRIDE PRICES ══
select t_rows(null, 'service_role', $$select 1 from public.roles r join public.orgs o on o.id = r.org_id where o.name = 'Cafe Co' and r.built_in = 'manager' and 'price.override' = any (r.permissions)$$, 1, 'a new business''s Manager role holds price.override');
select t_rows(null, 'service_role', $$select 1 from public.roles r join public.orgs o on o.id = r.org_id where o.name = 'Cafe Co' and r.built_in = 'cashier' and 'price.override' = any (r.permissions)$$, 0, 'the Cashier role still does not');
select t_rows('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select 1 where public.has_permission(t_k('org')::uuid, 'price.override')$$, 1, 'so the manager may add an off-menu dish and approve one with a PIN');

-- ══ 2 · RESTRICTED CHECKLISTS ══
update public.stores set module_overrides = module_overrides || '{"food.safety": true}'::jsonb where id = (select v::uuid from t_out where k='store');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'hyg', $$select public.add_food_safety_preset(jsonb_build_object('store_id', t_store(), 'preset', 'hygiene'))::text$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'open', $$select public.add_food_safety_preset(jsonb_build_object('store_id', t_store(), 'preset', 'opening'))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.food_safety_templates where id = t_k('hyg')::uuid and restricted$$, 1, 'the ready-made staff-hygiene checklist starts restricted');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_templates where id = t_k('open')::uuid and not restricted$$, 1, 'other checklists do not');

-- the manager fills both (every item yes)
create or replace function t_fill(p_tpl text, p_id text) returns text language sql as $$
  select public.submit_food_safety_run(jsonb_build_object('client_id', p_id, 'template_id', p_tpl, 'note', 'one cook sent home',
    'answers', (select jsonb_agg(case i.kind when 'yesno' then jsonb_build_object('item_id', i.id, 'yes', true)
                                              when 'number' then jsonb_build_object('item_id', i.id, 'value_v', coalesce(i.min_v, i.max_v, 0))
                                              when 'text' then jsonb_build_object('item_id', i.id, 'text', 'ok')
                                              else jsonb_build_object('item_id', i.id, 'photo', t_jpeg()) end)
                  from public.food_safety_items i where i.template_id = p_tpl::uuid and i.active)))::text $$;
grant execute on function t_fill(text, text) to authenticated, service_role;
select t_rows('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select t_fill(t_k('hyg'), '40000000-0000-4000-8000-000000000001')$$, 1, 'the manager fills the hygiene check');
select t_rows('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select t_fill(t_k('open'), '40000000-0000-4000-8000-000000000002')$$, 1, 'and the opening check');

select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.food_safety_runs where template_id = t_k('hyg')::uuid$$, 0, 'a cashier cannot read the hygiene run');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.food_safety_answers a join public.food_safety_items i on i.id = a.item_id where i.template_id = t_k('hyg')::uuid$$, 0, 'nor its answers');
select t_rows('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select 1 from public.food_safety_answers a join public.food_safety_items i on i.id = a.item_id where i.template_id = t_k('hyg')::uuid$$, 0, 'nor can the kitchen');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.food_safety_answers a join public.food_safety_items i on i.id = a.item_id where i.template_id = t_k('open')::uuid$$, (select count(*) from public.food_safety_items where template_id = (select v::uuid from t_out where k = 'open') and active), 'the opening check''s answers stay readable for everyone in the shop');
select t_rows('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select 1 from public.food_safety_answers a join public.food_safety_items i on i.id = a.item_id where i.template_id = t_k('hyg')::uuid$$, 5, 'the manager reads the hygiene answers');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.food_safety_runs where template_id = t_k('hyg')::uuid$$, 1, 'so does the owner');

-- the record (security definer) applies the same rule
create or replace function t_log_runs(p_tpl text) returns int language sql as $$
  select count(*)::int from jsonb_array_elements(public.food_safety_log(jsonb_build_object('store_id', t_store(),
    'from', (now() at time zone 'Asia/Bangkok')::date - 1, 'to', (now() at time zone 'Asia/Bangkok')::date)) -> 'runs') x where x ->> 'template_id' = p_tpl $$;
grant execute on function t_log_runs(text) to authenticated, service_role;
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 where t_log_runs(t_k('hyg')) = 0 and t_log_runs(t_k('open')) = 1$$, 1, 'the cashier''s record leaves out the hygiene run but shows the opening run');
select t_rows('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select 1 where t_log_runs(t_k('hyg')) = 1$$, 1, 'the manager''s record shows it');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from jsonb_array_elements(public.food_safety_log(jsonb_build_object('store_id', t_store(), 'from', current_date - 1, 'to', current_date)) -> 'templates') x where x ->> 'id' = t_k('hyg') and (x ->> 'restricted')::boolean$$, 1, 'the record says which checklists are restricted');

-- switching it off and on
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.set_food_safety_restricted(t_k('hyg')::uuid, false)$$, '42501', 'a cashier cannot lift the restriction');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_food_safety_restricted(t_k('hyg')::uuid, false)$$, 1, 'the owner lifts it');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.food_safety_runs where template_id = t_k('hyg')::uuid$$, 1, 'now the cashier sees the run');
select t_rows('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select public.set_food_safety_restricted(t_k('open')::uuid, true)$$, 1, 'the manager restricts the opening check');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.food_safety_runs where template_id = t_k('open')::uuid$$, 0, 'and the cashier no longer reads it');
select t_rows(null, 'service_role', $$select 1 from public.audit_log where action = 'settings.change' and entity = 'food_safety_templates' and detail ? 'restricted'$$, 2, 'both changes are audited');

do $$ begin raise notice 'ALL OWNER DECISIONS 4 DEC TESTS PASSED'; end $$;
