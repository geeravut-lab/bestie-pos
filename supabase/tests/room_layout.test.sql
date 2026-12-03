-- Room plan: karaoke and resort rooms get a position through save_room_layout (menu.edit in that shop only).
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



insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000c9', 'waiter@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Acme Co','Acme','restaurant')$$, 1, 'owner creates a restaurant');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other','Other','cafe')$$, 1, 'a second org exists');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, u.id, u.n, r.id from public.orgs o
  join (values ('00000000-0000-0000-0000-0000000000d4'::uuid, 'Cashier', 'cashier'),
               ('00000000-0000-0000-0000-0000000000c9'::uuid, 'Waiter', 'waiter')) as u(id, n, b) on true
  join public.roles r on r.org_id = o.id and r.built_in = u.b
 where o.name = 'Acme Co';
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'org', $$select id::text from public.orgs where name = 'Acme Co'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'store', $$select id::text from public.stores where name = 'Acme'$$);
select t_val('00000000-0000-0000-0000-0000000000e5', 'authenticated', 'ostore', $$select id::text from public.stores where name = 'Other'$$);
-- rooms made directly (the room functions have their own tests)
insert into public.karaoke_rooms (id, org_id, store_id, name, rate_per_hour) values
  ('30000000-0000-4000-8000-000000000001', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'K1', 30000),
  ('30000000-0000-4000-8000-000000000002', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'K2', 30000);
insert into public.folio_rooms (id, org_id, store_id, name) values
  ('30000000-0000-4000-8000-000000000011', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '101');
insert into public.karaoke_rooms (id, org_id, store_id, name, rate_per_hour)
  select '30000000-0000-4000-8000-000000000099', org_id, id, 'Theirs', 1000 from public.stores where name = 'Other';

select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 where public.save_room_layout(jsonb_build_object('kind','karaoke','store_id',(select v from t_out where k='store'),'rooms',jsonb_build_array(jsonb_build_object('id','30000000-0000-4000-8000-000000000001','x',40,'y',60,'w',280,'h',180),jsonb_build_object('id','30000000-0000-4000-8000-000000000002','x',360,'y',60,'w',300,'h',200)))) = 2$$, 1, 'the owner places two karaoke rooms');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.karaoke_rooms where id = '30000000-0000-4000-8000-000000000002' and pos_x = 360 and pos_y = 60 and width = 300 and height = 200$$, 1, 'a cashier of the shop reads the positions');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 where public.save_room_layout(jsonb_build_object('kind','folio','store_id',(select v from t_out where k='store'),'rooms',jsonb_build_array(jsonb_build_object('id','30000000-0000-4000-8000-000000000011','x',0,'y',0,'w',200,'h',160)))) = 1$$, 1, 'the owner places a resort room');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.folio_rooms where id = '30000000-0000-4000-8000-000000000011' and pos_x = 0 and width = 200$$, 1, 'the resort room keeps its spot');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.save_room_layout(jsonb_build_object('kind','karaoke','store_id',(select v from t_out where k='store'),'rooms','[]'::jsonb))$$, '42501', 'a cashier cannot arrange the rooms');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.save_room_layout(jsonb_build_object('kind','karaoke','store_id',(select id from public.stores where name='Acme'),'rooms','[]'::jsonb))$$, '42501', 'another business cannot arrange them');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_room_layout(jsonb_build_object('kind','karaoke','store_id',(select v from t_out where k='store'),'rooms',jsonb_build_array(jsonb_build_object('id','30000000-0000-4000-8000-000000000099','x',0,'y',0,'w',200,'h',160))))$$, '22023', 'a room of another shop is refused');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_room_layout(jsonb_build_object('kind','tables','store_id',(select v from t_out where k='store'),'rooms','[]'::jsonb))$$, '22023', 'an unknown kind is refused');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_room_layout(jsonb_build_object('kind','karaoke','store_id',(select v from t_out where k='store'),'rooms',jsonb_build_array(jsonb_build_object('id','30000000-0000-4000-8000-000000000001','x',0,'y',0,'w',9000,'h',160))))$$, '23514', 'a size off the plan is refused');
select t_err(null, 'anon', $$select public.save_room_layout('{}'::jsonb)$$, '42501', 'anon cannot call it');
do $$ begin
  if (select count(*) from public.audit_log where action = 'settings.change' and entity in ('karaoke_rooms','folio_rooms') and detail ? 'room_layout') < 2 then
    raise exception 'FAIL layout changes are audited';
  end if;
  raise notice 'PASS layout changes are audited';
end $$;

-- migration 97: areas / floors, and spa / salon resources on the plan
update public.stores set module_overrides = module_overrides || '{"appointments": true, "resources": true}'::jsonb where name = 'Acme';
insert into public.resources (id, org_id, store_id, name, kind) values
  ('30000000-0000-4000-8000-000000000021', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Bed 1', 'bed'),
  ('30000000-0000-4000-8000-000000000022', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Mia', 'stylist');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 where public.save_room_layout(jsonb_build_object('kind','karaoke','store_id',(select v from t_out where k='store'),'rooms',jsonb_build_array(jsonb_build_object('id','30000000-0000-4000-8000-000000000001','x',40,'y',60,'w',280,'h',180,'zone','  2nd floor  ')))) = 1$$, 1, 'a karaoke room is moved to an area');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.karaoke_rooms where id = '30000000-0000-4000-8000-000000000001' and zone = '2nd floor'$$, 1, 'the area is trimmed and readable by the till');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 where public.save_room_layout(jsonb_build_object('kind','karaoke','store_id',(select v from t_out where k='store'),'rooms',jsonb_build_array(jsonb_build_object('id','30000000-0000-4000-8000-000000000001','x',80,'y',60,'w',280,'h',180)))) = 1$$, 1, 'moving without a zone keeps the area');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.karaoke_rooms where id = '30000000-0000-4000-8000-000000000001' and zone = '2nd floor' and pos_x = 80$$, 1, 'the area stays when only the spot changes');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 where public.save_room_layout(jsonb_build_object('kind','folio','store_id',(select v from t_out where k='store'),'rooms',jsonb_build_array(jsonb_build_object('id','30000000-0000-4000-8000-000000000011','x',0,'y',0,'w',200,'h',160,'zone',repeat('x',60))))) = 1$$, 1, 'a long area name is accepted');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.folio_rooms where id = '30000000-0000-4000-8000-000000000011' and length(zone) = 40$$, 1, 'and cut to 40 characters');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 where public.save_room_layout(jsonb_build_object('kind','resource','store_id',(select v from t_out where k='store'),'rooms',jsonb_build_array(jsonb_build_object('id','30000000-0000-4000-8000-000000000021','x',120,'y',40,'w',200,'h',120,'zone','Garden')))) = 1$$, 1, 'a spa bed is placed in the Garden area');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.resources where id = '30000000-0000-4000-8000-000000000021' and pos_x = 120 and zone = 'Garden'$$, 1, 'the till reads the bed on the plan');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.save_room_layout(jsonb_build_object('kind','resource','store_id',(select v from t_out where k='store'),'rooms','[]'::jsonb))$$, '42501', 'a cashier cannot arrange the beds');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$update public.resources set pos_y = null where id = '30000000-0000-4000-8000-000000000021'$$, '23514', 'a resource position needs both x and y');
do $$ begin
  if (select count(*) from public.audit_log where action = 'settings.change' and entity = 'resources' and detail ? 'room_layout') < 1 then
    raise exception 'FAIL resource layout changes are audited';
  end if;
  raise notice 'PASS resource layout changes are audited';
end $$;
\echo ALL ROOM LAYOUT TESTS PASSED
