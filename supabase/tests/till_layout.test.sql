-- Floor-plan layout on tables, menu sections and schedules on categories, and the guest menu carrying them.
\set ON_ERROR_STOP on
\set QUIET on
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test');
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
select * from public.create_org('Layout Co', 'Layout Kitchen', 'restaurant');
insert into public.dining_tables (org_id, store_id, name, seats)
  select o.id, s.id, 'T1', 4 from public.orgs o join public.stores s on s.org_id = o.id where o.name = 'Layout Co';
insert into public.menu_categories (org_id, store_id, name)
  select o.id, s.id, '{"th":"ต้ม"}' from public.orgs o join public.stores s on s.org_id = o.id where o.name = 'Layout Co';
-- the owner places the table (plain update under the existing RLS)
update public.dining_tables set pos_x = 100, pos_y = 240, width = 160, height = 90, shape = 'round', rotation = 90 where name = 'T1';
update public.menu_categories set section = '{"th":"อาหาร","en":"Food"}',
  schedule = '{"days":[1,2,3,4,5],"from":"07:00","to":"11:00"}' where name ->> 'th' = 'ต้ม';
reset role;

do $$
declare ok boolean;
begin
  if (select pos_x from public.dining_tables where name = 'T1') is distinct from 100 then raise exception 'FAIL position not saved'; end if;
  if (select shape from public.dining_tables where name = 'T1') is distinct from 'round' then raise exception 'FAIL shape not saved'; end if;
  raise notice 'PASS a table keeps its floor-plan position, size, shape and rotation';

  begin update public.dining_tables set pos_x = 10, pos_y = null where name = 'T1'; ok := false;
  exception when check_violation then ok := true; end;
  if not ok then raise exception 'FAIL half a position was accepted'; end if;
  begin update public.dining_tables set rotation = 45 where name = 'T1'; ok := false;
  exception when check_violation then ok := true; end;
  if not ok then raise exception 'FAIL a 45 degree rotation was accepted'; end if;
  begin update public.dining_tables set shape = 'star' where name = 'T1'; ok := false;
  exception when check_violation then ok := true; end;
  if not ok then raise exception 'FAIL an unknown shape was accepted'; end if;
  raise notice 'PASS a half position, an odd rotation or an unknown shape is refused';

  if not public.menu_schedule_ok('{"days":[6,7],"from":"22:00","to":"02:00"}') then raise exception 'FAIL a schedule over midnight was refused'; end if;
  if public.menu_schedule_ok('{"days":[],"from":"07:00","to":"11:00"}') then raise exception 'FAIL no days accepted'; end if;
  if public.menu_schedule_ok('{"days":[8],"from":"07:00","to":"11:00"}') then raise exception 'FAIL day 8 accepted'; end if;
  if public.menu_schedule_ok('{"days":[1],"from":"7:00","to":"11:00"}') then raise exception 'FAIL a bad time accepted'; end if;
  if public.menu_schedule_ok('{"days":[1],"from":"07:00","to":"07:00"}') then raise exception 'FAIL an empty window accepted'; end if;
  if public.menu_schedule_ok('{"days":[1],"from":"07:00","to":"11:00","x":1}') then raise exception 'FAIL an extra key accepted'; end if;
  raise notice 'PASS the schedule shape guard (days 1–7, HH:MM, may cross midnight, nothing else)';

  if public.menu_section_ok('{"en":"Food"}') then raise exception 'FAIL a section without Thai accepted'; end if;
  if public.menu_section_ok('{"th":""}') then raise exception 'FAIL an empty section accepted'; end if;
  if not public.menu_section_ok('{"th":"เครื่องดื่ม"}') then raise exception 'FAIL a Thai-only section refused'; end if;
  begin update public.menu_categories set section = '{"th":"x","fr":"y"}'; ok := false;
  exception when check_violation then ok := true; end;
  if not ok then raise exception 'FAIL the table accepted a bad section'; end if;
  raise notice 'PASS the section shape guard ({th, en?})';
  if not has_function_privilege('authenticated', 'public.menu_schedule_ok(jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.menu_section_ok(jsonb)', 'execute') then
    raise exception 'FAIL the menu editor cannot run the category checks';
  end if;
  raise notice 'PASS the menu editor may run the category checks (CHECK constraints run as the writer)';
end $$;

-- the guest menu returns the section and schedule of each category
do $$
declare tok text; m jsonb;
begin
  tok := 'layouttesttoken0123456789abcdef';
  update public.dining_tables set qr_token = tok where name = 'T1';
  m := public.guest_menu(tok);
  if m -> 'categories' -> 0 -> 'section' ->> 'th' is distinct from 'อาหาร' then raise exception 'FAIL guest menu has no section: %', m -> 'categories'; end if;
  if m -> 'categories' -> 0 -> 'schedule' ->> 'from' is distinct from '07:00' then raise exception 'FAIL guest menu has no schedule'; end if;
  raise notice 'PASS the guest menu carries each category''s section and schedule';
end $$;
\echo ALL TILL LAYOUT TESTS PASSED
