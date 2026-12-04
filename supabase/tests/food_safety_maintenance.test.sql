-- Migration 112: food-safety checklists (module food.safety) and the equipment maintenance log (module equipment.maint).
-- Rights, append-only history, slots / overdue notices, failed critical items, plans and due notices, breakdowns, the P&L posting.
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

-- ══ 1 · FOOD-SAFETY CHECKLISTS ══
select t_rows(null, 'service_role', $$select 1 where not public.food_safety_enabled(t_store()::uuid)$$, 1, 'food-safety checklists are off by default');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.add_food_safety_preset(jsonb_build_object('store_id', t_store(), 'preset', 'opening'))$$, '0A000', 'no checklist while the module is off');
update public.stores set module_overrides = module_overrides || '{"food.safety": true, "equipment.maint": false}'::jsonb where id = (select v::uuid from t_out where k='store');
select t_rows(null, 'service_role', $$select 1 where public.food_safety_enabled(t_store()::uuid) and not public.equipment_enabled(t_store()::uuid)$$, 1, 'switched on (the module guard knows both new ids)');
select t_err(null, 'service_role', $$update public.stores set module_overrides = module_overrides || '{"food.unknown": true}'::jsonb where id = t_store()::uuid$$, '23514', 'an unknown module id is still refused');

select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.add_food_safety_preset(jsonb_build_object('store_id', t_store(), 'preset', 'opening'))$$, '42501', 'a cashier cannot set checklists up');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.add_food_safety_preset(jsonb_build_object('store_id', t_store(), 'preset', 'nope'))$$, '22023', 'an unknown ready-made checklist');
select t_rows(null, 'service_role', $$select 1 where jsonb_array_length(public.food_safety_presets()) = 8$$, 1, 'eight ready-made Thai checklists');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.add_food_safety_preset(jsonb_build_object('store_id', t_store(), 'preset', x ->> 'preset')) from jsonb_array_elements(public.food_safety_presets()) x$$, 8, 'the owner adds every one of them in one tap each');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_templates where store_id = t_store()::uuid and preset is not null$$, 8, 'eight checklists');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_items i join public.food_safety_templates t on t.id = i.template_id where t.preset = 'hot_food' and i.kind = 'number' and i.min_v in (750, 630) and i.critical$$, 2, 'hot food: core 75 °C and hot holding 63 °C, both critical');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_items i join public.food_safety_templates t on t.id = i.template_id where t.preset = 'dishwashing' and i.unit = 'ppm' and i.min_v = 500 and i.max_v = 1000$$, 1, 'dishwashing: chlorine 50–100 ppm');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.add_food_safety_preset(jsonb_build_object('store_id', t_store(), 'preset', 'opening'))$$, '23505', 'a ready-made checklist is added once');
select t_rows(null, 'service_role', $$select 1 from public.audit_log where action = 'settings.change' and entity = 'food_safety_templates'$$, 8, 'checklist settings are audited');

-- shape rules
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_food_safety_template(jsonb_build_object('store_id', t_store(), 'name', 'Weekly', 'schedule', 'weekly', 'items', '[{"kind":"yesno","label":"x"}]'::jsonb))$$, '23514', 'a weekly checklist needs its weekday');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_food_safety_template(jsonb_build_object('store_id', t_store(), 'name', 'N', 'schedule', 'daily', 'items', '[{"kind":"number","label":"t","unit":"c"}]'::jsonb))$$, '23514', 'a number item needs its allowed range');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_food_safety_template(jsonb_build_object('store_id', t_store(), 'name', 'N', 'schedule', 'every_hours', 'every_hours', 2, 'from_time', '22:00', 'to_time', '10:00', 'items', '[{"kind":"yesno","label":"x"}]'::jsonb))$$, '23514', 'a window starts before it ends');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_food_safety_template(jsonb_build_object('store_id', t_store(), 'name', 'N', 'schedule', 'daily', 'items', '[]'::jsonb))$$, '22023', 'a checklist has at least one item');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_food_safety_template(jsonb_build_object('store_id', t_store(), 'name', 'N', 'schedule', 'daily', 'due_time', '25:99', 'items', '[{"kind":"yesno","label":"x"}]'::jsonb))$$, '22023', 'a time that is not a time');

-- the test checklist: every hour all day, kitchen, generous grace; four kinds of item
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'tpl', $$select public.save_food_safety_template(jsonb_build_object('store_id', t_store(), 'name', 'Hourly line check', 'schedule', 'every_hours',
  'every_hours', 1, 'from_time', '00:00', 'to_time', '23:59', 'grace_min', 240, 'role', 'kitchen', 'items', jsonb_build_array(
    jsonb_build_object('kind', 'yesno', 'label', 'Line clean'),
    jsonb_build_object('kind', 'number', 'label', 'Walk-in', 'unit', 'c', 'max_v', 50, 'critical', true),
    jsonb_build_object('kind', 'text', 'label', 'Dish'),
    jsonb_build_object('kind', 'photo', 'label', 'Photo'))))::text$$);
update public.food_safety_templates set created_at = now() - interval '2 days' where id = (select v::uuid from t_out where k = 'tpl');
select t_val(null, 'service_role', 'slot', $$select max(x)::text from public.food_safety_templates t, public.fs_slots(t, (now() at time zone 'Asia/Bangkok')::date) x where t.id = t_k('tpl')::uuid and x <= now()$$);
select t_rows(null, 'service_role', $$select 1 from public.food_safety_templates t, public.fs_slots(t, current_date) x where t.id = t_k('tpl')::uuid$$, 24, 'every hour from 00:00 to 23:00 is a due time');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_templates t, public.fs_slots(t, date '2026-12-07') x where t.preset = 'opening' and x = timestamptz '2026-12-07 10:00+07'$$, 1, 'opening is due at 10:00 Bangkok time');

create or replace function t_answers(p_temp int, p_action text default null, p_photo jsonb default null) returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('item_id', (select id from public.food_safety_items where template_id = t_k('tpl')::uuid and kind = 'yesno'), 'yes', true),
    jsonb_build_object('item_id', (select id from public.food_safety_items where template_id = t_k('tpl')::uuid and kind = 'number'), 'value_v', p_temp,
                       'action', p_action, 'action_note', case when p_action is not null then 'moved the fish to the freezer' end),
    jsonb_build_object('item_id', (select id from public.food_safety_items where template_id = t_k('tpl')::uuid and kind = 'text'), 'text', 'Green curry'),
    jsonb_build_object('item_id', (select id from public.food_safety_items where template_id = t_k('tpl')::uuid and kind = 'photo'), 'photo', coalesce(p_photo, t_jpeg()))) $$;
grant execute on function t_answers(int, text, jsonb) to authenticated, service_role;
create or replace function t_run(p_id text, p_answers jsonb, p_slot text default null) returns text language sql as $$
  select public.submit_food_safety_run(jsonb_build_object('client_id', p_id, 'template_id', t_k('tpl'), 'slot_at', p_slot, 'answers', p_answers))::text $$;
grant execute on function t_run(text, jsonb, text) to authenticated, service_role;

select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select t_run('30000000-0000-4000-8000-000000000001', t_answers(40), t_k('slot'))$$, '42501', 'a kitchen checklist is not for the cashier');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select t_run('30000000-0000-4000-8000-000000000001', t_answers(40), t_k('slot'))$$, '42501', 'another business cannot fill it');
select t_err('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select t_run('30000000-0000-4000-8000-000000000001', t_answers(40) - 2, t_k('slot'))$$, '23514', 'every item needs an answer');
select t_err('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select t_run('30000000-0000-4000-8000-000000000001', (t_answers(40) - 2) || jsonb_build_array(t_answers(40) -> 0), t_k('slot'))$$, '23514', 'and only one');
select t_err('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select t_run('30000000-0000-4000-8000-000000000001', t_answers(82), t_k('slot'))$$, '23514', 'a failed item needs the corrective action and a note');
select t_err('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select t_run('30000000-0000-4000-8000-000000000001', t_answers(40, null, t_fake()), t_k('slot'))$$, '22023', 'a photo must really be a picture');
select t_err('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select t_run('30000000-0000-4000-8000-000000000001', t_answers(40), (t_k('slot')::timestamptz + interval '17 minutes')::text)$$, '22023', 'only a real due time of the checklist');
select t_rows(null, 'service_role', $$select 1 where not exists (select 1 from public.food_safety_runs) and not exists (select 1 from public.food_safety_answers)$$, 1, 'nothing was written by the refusals');

select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'run1', $$select t_run('30000000-0000-4000-8000-000000000001', t_answers(82, 'moved'), t_k('slot'))$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='run1' and (v::jsonb ->> 'failed') = '1' and (v::jsonb ->> 'critical_failed') = '1' and (v::jsonb ->> 'on_time') = 'true' and (v::jsonb ->> 'replay') = 'false'$$, 1, 'the cook fills the due check: 8.2 °C fails a critical item, on time');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_runs where id = '30000000-0000-4000-8000-000000000001' and staff_id = t_k('cook')::uuid and template_name = 'Hourly line check'$$, 1, 'the run names the cook and keeps the checklist name');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_answers where run_id = '30000000-0000-4000-8000-000000000001' and kind = 'number' and value_v = 82 and not passed and action = 'moved' and max_v = 50$$, 1, 'the answer keeps its own copy of the item and the action');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.app_notifications where kind = 'food_safety.fail'$$, 1, 'the owner (a manager) is told at once');
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'run1b', $$select t_run('30000000-0000-4000-8000-000000000001', t_answers(82, 'moved'), t_k('slot'))$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='run1b' and (v::jsonb ->> 'replay') = 'true'$$, 1, 'sending the same check again returns the first answer');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_runs$$, 1, 'one run');
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select t_run('30000000-0000-4000-8000-000000000002', t_answers(40), t_k('slot'))$$, '23505', 'a due time is filled once');
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'run2', $$select t_run('30000000-0000-4000-8000-000000000002', t_answers(41))$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='run2' and (v::jsonb ->> 'failed') = '0' and (v::jsonb -> 'on_time') = 'null'::jsonb$$, 1, 'an extra check (no due time) by the manager passes');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.app_notifications where kind = 'food_safety.fail'$$, 1, 'a passing check tells nobody');

select t_err(null, 'service_role', $$update public.food_safety_runs set failed = 0 where id = '30000000-0000-4000-8000-000000000001'$$, '23514', 'a run cannot be changed');
select t_err(null, 'service_role', $$delete from public.food_safety_runs where id = '30000000-0000-4000-8000-000000000001'$$, '23514', 'nor deleted');
select t_err(null, 'service_role', $$update public.food_safety_answers set passed = true where run_id = '30000000-0000-4000-8000-000000000001'$$, '23514', 'an answer cannot be changed');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.food_safety_photos$$, '42501', 'the browser never reads the photo table');
select t_rows('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select 1 where (public.food_safety_photo((select id from public.food_safety_answers where run_id = '30000000-0000-4000-8000-000000000001' and kind = 'photo')) ->> 'mime') = 'image/jpeg'$$, 1, 'the cook sees the photo through the function');
select t_val(null, 'service_role', 'ans', $$select id::text from public.food_safety_answers where run_id = '30000000-0000-4000-8000-000000000001' and kind = 'photo'$$);
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.food_safety_photo(t_k('ans')::uuid)$$, '42501', 'another business cannot');

-- the record
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'log', $$select public.food_safety_log(jsonb_build_object('store_id', t_store(), 'from', ((now() at time zone 'Asia/Bangkok')::date - 1)::text, 'to', (now() at time zone 'Asia/Bangkok')::date::text))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='log' and jsonb_array_length(v::jsonb -> 'templates') = 9 and jsonb_array_length(v::jsonb -> 'runs') = 2
  and exists (select 1 from jsonb_array_elements(v::jsonb -> 'slots') x where x ->> 'status' = 'done' and (x ->> 'slot_at')::timestamptz = t_k('slot')::timestamptz)
  and exists (select 1 from jsonb_array_elements(v::jsonb -> 'slots') x where x ->> 'status' = 'missed')
  and (v::jsonb -> 'summary' ->> 'on_time')::int = 1 and (v::jsonb -> 'summary' ->> 'failed')::int = 1 and (v::jsonb -> 'summary' ->> 'critical_failed')::int = 1$$, 1, 'the record: nine checklists, two runs, the filled slot done, older slots missed, one failed item');
select t_rows(null, 'service_role', $$select 1 from t_out where k='log' and exists (select 1 from jsonb_array_elements(v::jsonb -> 'runs') r, jsonb_array_elements(r -> 'answers') a where a ->> 'kind' = 'photo' and (a ->> 'has_photo')::boolean)$$, 1, 'the record says which answer has a photo');
select t_rows(null, 'service_role', $$select 1 from t_out where k='log' and (select (x ->> 'can_fill')::boolean from jsonb_array_elements(v::jsonb -> 'templates') x where x ->> 'preset' = 'toilet') = false
  and (select (x ->> 'can_fill')::boolean from jsonb_array_elements(v::jsonb -> 'templates') x where x ->> 'preset' = 'receiving') = true$$, 1, 'the cook may fill kitchen checklists, not the front-of-house one');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.food_safety_log(jsonb_build_object('store_id', t_store(), 'from', current_date::text, 'to', current_date::text))$$, '42501', 'another business cannot read the record');
select t_err('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select public.food_safety_log(jsonb_build_object('store_id', t_store(), 'from', '2026-01-01', 'to', '2026-12-31'))$$, '22023', 'at most 62 days');

-- the tick: due times nobody filled tell the managers once
select t_val(null, 'service_role', 'late', $$select public.food_safety_overdue_check()::text$$);
select t_rows(null, 'service_role', $$select 1 where t_k('late')::int > 0 and t_k('late')::int = (select count(*) from public.food_safety_late)$$, 1, 'every due time past its grace in the last 24 hours is reported');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_late where slot_at = t_k('slot')::timestamptz$$, 0, 'the filled one is not');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_late l join public.food_safety_templates t on t.id = l.template_id where t.preset is not null$$, 0, 'checklists added today report nothing from before they existed');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.app_notifications where kind = 'food_safety.late' having count(*) = t_k('late')::int$$, 1, 'the owner gets one notice per missed due time');
select t_rows(null, 'service_role', $$select 1 where public.food_safety_overdue_check() = 0$$, 1, 'and only once');

-- editing keeps the history: an item left out is retired, the run keeps its copy
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_food_safety_template(jsonb_build_object('store_id', t_store(), 'id', t_k('tpl'), 'name', 'Hourly line check', 'schedule', 'every_hours',
  'every_hours', 1, 'from_time', '00:00', 'to_time', '23:59', 'grace_min', 240, 'role', 'kitchen', 'items', jsonb_build_array(
    jsonb_build_object('id', (select id from public.food_safety_items where template_id = t_k('tpl')::uuid and kind = 'yesno'), 'kind', 'yesno', 'label', 'Line clean and dry'))))$$, 1, 'the owner trims the checklist to one item');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_items where template_id = t_k('tpl')::uuid and active$$, 1, 'one active item, three retired');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_answers where run_id = '30000000-0000-4000-8000-000000000001'$$, 4, 'the old run still has its four answers');

-- the manager's home (checklists)
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 where (public.ops_safety_home(t_store()::uuid) -> 'fs' ->> 'failed_today')::int >= 0 and public.ops_safety_home(t_store()::uuid) -> 'eq' = 'null'::jsonb$$, 1, 'the owner sees the checklists line; the maintenance line is off');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 where public.ops_safety_home(t_store()::uuid) = '{"fs": null, "eq": null}'::jsonb$$, 1, 'a cashier sees nothing there');

-- ══ 2 · EQUIPMENT MAINTENANCE LOG ══
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_equipment(jsonb_build_object('store_id', t_store(), 'name', 'Fryer'))$$, '0A000', 'no equipment while the module is off');
update public.stores set module_overrides = module_overrides || '{"equipment.maint": true, "fridge.log": true}'::jsonb where id = (select v::uuid from t_out where k='store');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.save_equipment(jsonb_build_object('store_id', t_store(), 'name', 'Fryer'))$$, '42501', 'a cashier cannot keep the register');
select t_err('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select public.save_equipment(jsonb_build_object('store_id', t_store(), 'name', 'Fryer'))$$, '42501', 'nor the cook');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'fr', $$select public.save_fridge(jsonb_build_object('store_id', t_store(), 'name', 'Walk-in', 'min_t', 0, 'max_t', 50))::text$$);
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_equipment(jsonb_build_object('store_id', t_store(), 'name', 'Walk-in', 'fridge_id', gen_random_uuid()))$$, '22023', 'a fridge of another shop cannot be linked');
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'eq1', $$select public.save_equipment(jsonb_build_object('store_id', t_store(), 'name', 'Fryer', 'kind', 'fryer', 'zone', 'Kitchen',
  'brand', 'Electrolux', 'model', 'F-12', 'serial', 'SN-1', 'bought_on', '2025-01-10', 'warranty_until', '2027-01-10', 'vendor', 'Somchai 081 234 5678'))::text$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'eq2', $$select public.save_equipment(jsonb_build_object('store_id', t_store(), 'name', 'Walk-in', 'kind', 'fridge', 'fridge_id', t_k('fr')))::text$$);
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_equipment(jsonb_build_object('store_id', t_store(), 'name', 'Fryer'))$$, '23505', 'one name per shop');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_equipment(jsonb_build_object('store_id', t_store(), 'name', 'Oven', 'bought_on', '2026-05-01', 'warranty_until', '2026-01-01'))$$, '23514', 'a warranty cannot end before the purchase');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_equipment(jsonb_build_object('store_id', t_store(), 'name', 'Oven', 'kind', 'spaceship'))$$, '23514', 'only the known kinds');
select t_rows(null, 'service_role', $$select 1 from public.audit_log where entity = 'equipment'$$, 2, 'the register is audited');
select t_rows('00000000-0000-0000-0000-0000000000c3', 'authenticated', $$select 1 from public.equipment$$, 2, 'the cook sees the register (to report a breakdown)');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select 1 from public.equipment$$, 0, 'another business sees none');

-- plans
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_equipment_plan(jsonb_build_object('equipment_id', t_k('eq1'), 'task', 'Change the oil', 'every_days', 7, 'every_months', 1))$$, '23514', 'a plan has one interval');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.save_equipment_plan(jsonb_build_object('equipment_id', t_k('eq1'), 'task', 'Change the oil', 'every_days', 7))$$, '42501', 'a cashier cannot plan maintenance');
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'pl1', $$select public.save_equipment_plan(jsonb_build_object('equipment_id', t_k('eq1'), 'task', 'Change the oil', 'every_days', 7, 'first_due', ((now() at time zone 'Asia/Bangkok')::date)::text))::text$$);
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'pl2', $$select public.save_equipment_plan(jsonb_build_object('equipment_id', t_k('eq2'), 'task', 'Clean the condenser', 'every_months', 3, 'first_due', ((now() at time zone 'Asia/Bangkok')::date - 10)::text))::text$$);
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'pl3', $$select public.save_equipment_plan(jsonb_build_object('equipment_id', t_k('eq2'), 'task', 'Door seal', 'every_months', 6, 'first_due', ((now() at time zone 'Asia/Bangkok')::date + 20)::text))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.equipment_plans where id = t_k('pl2')::uuid and next_due = (now() at time zone 'Asia/Bangkok')::date - 10$$, 1, 'before it was ever done, a plan is due on its first date');
select t_rows(null, 'service_role', $$select 1 where public.equipment_due_check() = 2$$, 1, 'the 06:00 tick: two plans are due (one today, one overdue), the third is not');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.app_notifications where kind = 'equipment.due'$$, 2, 'the owner is told about each');
select t_rows(null, 'service_role', $$select 1 where public.equipment_due_check() = 0$$, 1, 'once per due date');

-- service records
create or replace function t_service(p_id text, extra jsonb) returns text language sql as $$
  select public.record_equipment_service(jsonb_build_object('client_id', p_id, 'done_on', ((now() at time zone 'Asia/Bangkok')::date)::text) || extra)::text $$;
grant execute on function t_service(text, jsonb) to authenticated, service_role;
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select t_service('40000000-0000-4000-8000-000000000001', jsonb_build_object('equipment_id', t_k('eq1'), 'kind', 'planned'))$$, '42501', 'a cashier cannot record a service');
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select t_service('40000000-0000-4000-8000-000000000001', jsonb_build_object('equipment_id', t_k('eq1'), 'kind', 'planned', 'done_on', '2099-01-01'))$$, '22023', 'not in the future');
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select t_service('40000000-0000-4000-8000-000000000001', jsonb_build_object('equipment_id', t_k('eq1'), 'kind', 'planned', 'plan_id', t_k('pl2')))$$, '22023', 'the plan of other equipment');
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select t_service('40000000-0000-4000-8000-000000000001', jsonb_build_object('equipment_id', t_k('eq1'), 'kind', 'polish'))$$, '22023', 'only the known kinds of service');
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select t_service('40000000-0000-4000-8000-000000000001', jsonb_build_object('equipment_id', t_k('eq1'), 'kind', 'planned', 'cost', -5))$$, '22023', 'no negative cost');
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'sv1', $$select t_service('40000000-0000-4000-8000-000000000001', jsonb_build_object('equipment_id', t_k('eq1'), 'kind', 'planned', 'plan_id', t_k('pl1'),
  'done_by', t_k('cook'), 'cost', 50000, 'parts', '20 l oil', 'photo', t_jpeg()))$$);
select t_rows(null, 'service_role', $$select 1 from public.equipment_plans where id = t_k('pl1')::uuid and last_done = (now() at time zone 'Asia/Bangkok')::date and next_due = (now() at time zone 'Asia/Bangkok')::date + 7$$, 1, 'the oil change moves the plan a week on');
select t_rows('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select 1 where (t_service('40000000-0000-4000-8000-000000000001', jsonb_build_object('equipment_id', t_k('eq1'), 'kind', 'planned'))::jsonb ->> 'replay') = 'true'$$, 1, 'a repeated record returns the first answer');
select t_err(null, 'service_role', $$update public.equipment_services set cost = 1 where id = '40000000-0000-4000-8000-000000000001'$$, '23514', 'a service record cannot be changed');
select t_err(null, 'service_role', $$delete from public.equipment_services where id = '40000000-0000-4000-8000-000000000001'$$, '23514', 'nor deleted');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select cost from public.equipment_services$$, '42501', 'the browser reads service costs only through the view');
select t_rows('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select 1 where (public.equipment_service_photo('40000000-0000-4000-8000-000000000001') ->> 'mime') = 'image/jpeg'$$, 1, 'the manager sees the bill');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.equipment_service_photo('40000000-0000-4000-8000-000000000001')$$, '42501', 'a cashier does not');

-- breakdowns
create or replace function t_bd(p_id text, p_problem text, p_urgent boolean) returns text language sql as $$
  select public.report_breakdown(jsonb_build_object('client_id', p_id, 'equipment_id', t_k('eq1'), 'problem', p_problem, 'urgent', p_urgent))::text $$;
grant execute on function t_bd(text, text, boolean) to authenticated, service_role;
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select t_bd('50000000-0000-4000-8000-000000000001', 'Not heating', true)$$, '42501', 'another business cannot report');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select t_bd('50000000-0000-4000-8000-000000000001', 'x', true)$$, '23514', 'say what is wrong');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'bd1', $$select t_bd('50000000-0000-4000-8000-000000000001', 'Not heating, smells of burning', true)$$);
select t_val('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'bd2', $$select t_bd('50000000-0000-4000-8000-000000000002', 'Basket handle loose', false)$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k in ('bd1', 'bd2') and (v::jsonb ->> 'replay') = 'false'$$, 2, 'the cashier and the cook both report a breakdown');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 where (t_bd('50000000-0000-4000-8000-000000000001', 'again', true)::jsonb ->> 'replay') = 'true'$$, 1, 'a repeated report returns the first answer');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.app_notifications where kind = 'equipment.breakdown'$$, 2, 'the owner is told about both');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.set_breakdown_status(jsonb_build_object('id', '50000000-0000-4000-8000-000000000001', 'status', 'in_repair'))$$, '42501', 'a cashier cannot move a breakdown on');
select t_rows('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select public.set_breakdown_status(jsonb_build_object('id', '50000000-0000-4000-8000-000000000001', 'status', 'in_repair', 'note', 'Technician on the way'))$$, 1, 'the manager marks it in repair');
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select public.set_breakdown_status(jsonb_build_object('id', '50000000-0000-4000-8000-000000000001', 'status', 'open'))$$, '23514', 'never back to open');
select t_err(null, 'service_role', $$update public.equipment_breakdowns set problem = 'nothing' where id = '50000000-0000-4000-8000-000000000001'$$, '23514', 'the report itself cannot be changed');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'sv2', $$select t_service('40000000-0000-4000-8000-000000000002', jsonb_build_object('equipment_id', t_k('eq1'), 'kind', 'repair',
  'breakdown_id', '50000000-0000-4000-8000-000000000001', 'technician', 'Somchai Service', 'cost', 150000, 'parts', 'thermostat'))$$);
select t_rows(null, 'service_role', $$select 1 from public.equipment_breakdowns where id = '50000000-0000-4000-8000-000000000001' and status = 'fixed' and service_id = '40000000-0000-4000-8000-000000000002'$$, 1, 'the repair closes the breakdown it fixed');
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select public.set_breakdown_status(jsonb_build_object('id', '50000000-0000-4000-8000-000000000001', 'status', 'in_repair'))$$, '23514', 'a fixed breakdown stays fixed');

-- the view
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'vc', $$select public.equipment_view(jsonb_build_object('store_id', t_store()))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='vc' and jsonb_array_length(v::jsonb -> 'equipment') = 2 and jsonb_array_length(v::jsonb -> 'breakdowns') = 2
  and v::jsonb -> 'services' = 'null'::jsonb and v::jsonb -> 'cost' = 'null'::jsonb and (v::jsonb ->> 'can_manage') = 'false'$$, 1, 'a cashier sees the register and the breakdowns, never the costs');
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'vm', $$select public.equipment_view(jsonb_build_object('store_id', t_store()))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='vm' and jsonb_array_length(v::jsonb -> 'services') = 2 and (v::jsonb -> 'cost' ->> 'total') = '200000' and (v::jsonb -> 'cost' ->> 'unposted') = '200000'
  and (select x ->> 'fridge' from jsonb_array_elements(v::jsonb -> 'equipment') x where x ->> 'name' = 'Walk-in') = 'Walk-in'$$, 1, 'the manager sees this month''s two services, 2,000.00 not posted yet, and the linked fridge');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.equipment_view(jsonb_build_object('store_id', t_store()))$$, '42501', 'another business cannot read the log');
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select public.equipment_view(jsonb_build_object('store_id', t_store(), 'month', 'December'))$$, '22023', 'a month like 2026-12');

-- posting the month to the daily P&L
create or replace function t_month() returns text language sql as $$ select to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM') $$;
grant execute on function t_month() to authenticated, service_role;
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.post_maintenance_expense(jsonb_build_object('store_id', t_store(), 'month', t_month()))$$, '42501', 'a cashier cannot post expenses');
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'post', $$select public.post_maintenance_expense(jsonb_build_object('store_id', t_store(), 'month', t_month()))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='post' and (v::jsonb ->> 'amount') = '200000' and (v::jsonb ->> 'services') = '2'$$, 1, 'the manager posts 2,000.00 from two service records');
select t_rows(null, 'service_role', $$select 1 from public.shop_expenses e where e.id = (t_k('post')::jsonb ->> 'expense_id')::uuid and e.category = 'repairs' and e.driver = 'one_off'
  and public.expense_on_day(e, e.on_date, 0, 0, 0) = 200000 and public.expense_on_day(e, e.on_date + 1, 0, 0, 0) = 0$$, 1, 'one one-off repairs expense that the daily P&L counts on one day');
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select public.post_maintenance_expense(jsonb_build_object('store_id', t_store(), 'month', t_month()))$$, '22023', 'each record is posted once');
select t_rows(null, 'service_role', $$select 1 from public.audit_log where entity = 'shop_expenses' and detail ->> 'source' = 'maintenance'$$, 1, 'the posting is audited');
delete from public.shop_expenses where id = (select (v::jsonb ->> 'expense_id')::uuid from t_out where k = 'post');
select t_rows(null, 'service_role', $$select 1 from public.equipment_services where expense_id is null$$, 2, 'deleting that expense makes the records postable again');

-- the manager's home, the tidy
select t_rows('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select 1 where (public.ops_safety_home(t_store()::uuid) -> 'eq' ->> 'overdue')::int = 1 and (public.ops_safety_home(t_store()::uuid) -> 'eq' ->> 'open')::int = 1$$, 1, 'the manager''s home: one plan overdue, one breakdown open');
update public.food_safety_photos set expires_at = now() - interval '1 minute';
update public.equipment_service_photos set expires_at = now() - interval '1 minute';
select t_rows(null, 'service_role', $$select 1 where public.ops_photos_cleanup() = 3$$, 1, 'photos past their 13 months are erased');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_answers where has_photo$$, 2, 'the answers stay (it says a photo was taken)');
select t_err(null, 'authenticated', $$select public.food_safety_overdue_check()$$, '42501', 'the browser cannot run the tick');
select t_err(null, 'authenticated', $$select public.equipment_due_check()$$, '42501', 'nor the due check');

-- a deleted staff member leaves the history without a name (the history stays)
delete from public.staff where id = (select v::uuid from t_out where k = 'cook');
select t_rows(null, 'service_role', $$select 1 from public.food_safety_runs where staff_id is null$$, 1, 'the cook''s run stays, without the name');
select t_rows(null, 'service_role', $$select 1 from public.equipment_breakdowns where id = '50000000-0000-4000-8000-000000000002' and reported_by is null$$, 1, 'so does the cook''s breakdown report');
do $$ begin raise notice 'ALL FOOD SAFETY / MAINTENANCE TESTS PASSED'; end $$;
