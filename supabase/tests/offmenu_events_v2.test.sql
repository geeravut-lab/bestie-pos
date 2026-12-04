-- Off-menu dishes and events, part 2 (migration 108): the manager PIN for an off-menu dish, swapping ingredients from a base dish,
-- linking an event to a tour slot.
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
create or replace function t(k text) returns text language sql as $$ select v from t_out where t_out.k = $1 $$;
grant execute on function t(text) to authenticated, service_role;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000b2', 'manager@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Acme Co','Acme','restaurant')$$, 1, 'owner creates a restaurant');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other','Other','cafe')$$, 1, 'a second org exists');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, u.id, u.n, r.id from public.orgs o
  join (values ('00000000-0000-0000-0000-0000000000d4'::uuid, 'Cashier', 'cashier'),
               ('00000000-0000-0000-0000-0000000000b2'::uuid, 'Manager', 'manager')) as u(id, n, b) on true
  join public.roles r on r.org_id = o.id and r.built_in = u.b
 where o.name = 'Acme Co';
-- the built-in manager role has no price.override: the shop gives its head chef a role of its own that has it
insert into public.roles (org_id, name, permissions)
select o.id, 'Head chef', array['order.create','price.override','stock.manage'] from public.orgs o where o.name = 'Acme Co';
update public.staff set role_id = (select id from public.roles where name = 'Head chef') where display_name = 'Manager';
select t_val(null, 'service_role', 'org', $$select id::text from public.orgs where name = 'Acme Co'$$);
select t_val(null, 'service_role', 'store', $$select id::text from public.stores where name = 'Acme'$$);
select t_val(null, 'service_role', 'ostore', $$select id::text from public.stores where name = 'Other'$$);
select t_val(null, 'service_role', 'cashier', $$select id::text from public.staff where display_name = 'Cashier'$$);
select t_val(null, 'service_role', 'mgr', $$select id::text from public.staff where display_name = 'Manager'$$);
select t_val(null, 'service_role', 'cashier_override', $$select ('price.override' = any (r.permissions))::text from public.roles r join public.staff s on s.role_id = r.id where s.display_name = 'Cashier'$$);
select t_val(null, 'service_role', 'mgr_override', $$select ('price.override' = any (r.permissions))::text from public.roles r join public.staff s on s.role_id = r.id where s.display_name = 'Manager'$$);
do $$ begin
  if t('cashier_override') <> 'false' or t('mgr_override') <> 'true' then raise exception 'FAIL fixture: the cashier must lack and the manager hold price.override'; end if;
end $$;
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_staff_pin((select t('mgr')::uuid), '4321')$$, 1, 'the manager has a PIN');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_staff_pin((select t('cashier')::uuid), '1111')$$, 1, 'the cashier has a PIN too');
select t_val(null, 'service_role', 'cat', $$insert into public.menu_categories (org_id, store_id, name) values (t('org')::uuid, t('store')::uuid, '{"th":"จาน"}') returning id::text$$);

-- stock: beef 1,000 / kg, chicken 500 / kg, basil 200 / kg, eggs 5.00 each (lots on hand); a dish "kaprao": 150 g beef + 10 g basil
create or replace function t_item(th text, unit text, cost bigint, store text default null) returns text language sql as $f$
  insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000)
  values ((select org_id from public.stores where id = coalesce(store, t('store'))::uuid), coalesce(store, t('store'))::uuid, jsonb_build_object('th', th), unit, cost) returning id::text $f$;
create or replace function t_in(item text, q bigint, cost bigint) returns void language sql as $f$
  insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000) values (t('org')::uuid, t('store')::uuid, item::uuid, 'receive', q, cost) $f$;
create or replace function t_qty(item text) returns bigint language sql as $f$ select quantity from public.stock_items where id = item::uuid $f$;
select t_val(null, 'service_role', 'beef', $$select t_item('เนื้อ', 'g', 100000)$$);
select t_val(null, 'service_role', 'chicken', $$select t_item('ไก่', 'g', 50000)$$);
select t_val(null, 'service_role', 'basil', $$select t_item('กะเพรา', 'g', 20000)$$);
select t_val(null, 'service_role', 'egg', $$select t_item('ไข่', 'pcs', 500000)$$);
select t_val(null, 'service_role', 'foreign', $$select t_item('ของร้านอื่น', 'g', 1000, t('ostore'))$$);
select t_in(t('beef'), 5000, 100000);
select t_in(t('chicken'), 5000, 50000);
select t_in(t('basil'), 1000, 20000);
select t_in(t('egg'), 30, 500000);
select t_val(null, 'service_role', 'dish', $$insert into public.menu_items (org_id, store_id, category_id, name, prices) values (t('org')::uuid, t('store')::uuid, t('cat')::uuid, '{"th":"กะเพราเนื้อ"}', '{"base": 12000}') returning id::text$$);
select t_val(null, 'service_role', 'bare', $$insert into public.menu_items (org_id, store_id, category_id, name, prices) values (t('org')::uuid, t('store')::uuid, t('cat')::uuid, '{"th":"ไม่มีสูตร"}', '{"base": 5000}') returning id::text$$);
insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity) values
  (t('org')::uuid, t('store')::uuid, t('dish')::uuid, t('beef')::uuid, 150),
  (t('org')::uuid, t('store')::uuid, t('dish')::uuid, t('basil')::uuid, 10);

-- ═══ the shape of a base-dish change ═══
do $$ begin
  if not public.offmenu_base_ok(jsonb_build_object('item_id', t('dish'), 'swaps', jsonb_build_array(jsonb_build_object('from', t('beef'), 'to', t('chicken'), 'qty', 160)),
                                                   'add', jsonb_build_array(jsonb_build_object('item_id', t('egg'), 'qty', 1)), 'remove', jsonb_build_array(t('basil')))) then raise exception 'FAIL a full change'; end if;
  if not public.offmenu_base_ok(jsonb_build_object('item_id', t('dish'))) then raise exception 'FAIL the dish as it is'; end if;
  if public.offmenu_base_ok(jsonb_build_object('item_id', t('dish'), 'price', 1)) then raise exception 'FAIL an unknown key'; end if;
  if public.offmenu_base_ok(jsonb_build_object('swaps', '[]'::jsonb)) then raise exception 'FAIL no base dish'; end if;
  if public.offmenu_base_ok(jsonb_build_object('item_id', 'nope')) then raise exception 'FAIL not an id'; end if;
  if public.offmenu_base_ok(jsonb_build_object('item_id', t('dish'), 'swaps', jsonb_build_array(jsonb_build_object('from', t('beef'), 'to', t('beef'))))) then raise exception 'FAIL a swap to itself'; end if;
  if public.offmenu_base_ok(jsonb_build_object('item_id', t('dish'), 'swaps', jsonb_build_array(jsonb_build_object('from', t('beef'), 'to', t('chicken')), jsonb_build_object('from', t('beef'), 'to', t('egg'))))) then raise exception 'FAIL two swaps of one ingredient'; end if;
  if public.offmenu_base_ok(jsonb_build_object('item_id', t('dish'), 'swaps', jsonb_build_array(jsonb_build_object('from', t('beef'), 'to', t('chicken'), 'qty', 0)))) then raise exception 'FAIL a zero quantity'; end if;
  if public.offmenu_base_ok(jsonb_build_object('item_id', t('dish'), 'swaps', jsonb_build_array(jsonb_build_object('from', t('beef'), 'to', t('chicken'), 'qty', 1.5)))) then raise exception 'FAIL a fraction'; end if;
  if public.offmenu_base_ok(jsonb_build_object('item_id', t('dish'), 'add', jsonb_build_array(jsonb_build_object('item_id', t('egg'))))) then raise exception 'FAIL an addition without a quantity'; end if;
  if public.offmenu_base_ok(jsonb_build_object('item_id', t('dish'), 'remove', jsonb_build_array(5))) then raise exception 'FAIL a removal that is not an id'; end if;
  if public.offmenu_base_ok('[]'::jsonb) then raise exception 'FAIL an array'; end if;
  raise notice 'PASS the base-dish change has a closed shape';
end $$;

insert into public.orders (id, org_id, store_id, number, business_date, channel, status)
values ('99999999-0000-0000-0000-000000000001', t('org')::uuid, t('store')::uuid, 'F001', (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open'),
       ('99999999-0000-0000-0000-000000000002', t('org')::uuid, t('store')::uuid, 'F002', (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open'),
       ('99999999-0000-0000-0000-000000000003', t('org')::uuid, t('store')::uuid, 'F003', (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open');
create or replace function t_line_sql(id text, base jsonb, extra text default '') returns text language sql as $f$
  select format($q$insert into public.order_lines (id, org_id, store_id, order_id, name, unit_price, quantity, modifiers, status, off_menu, offmenu_base %s)
    values (%L, %L, %L, '99999999-0000-0000-0000-000000000001', '{"th":"กะเพราพิเศษ"}', 15000, 2, '[]', 'new', true, %L %s)$q$,
    case when extra = '' then '' else ', offmenu_approved_by' end, id, t('org'), t('store'), base, case when extra = '' then '' else ', ' || quote_literal(extra) end) $f$;
grant execute on function t_line_sql(text, jsonb, text) to authenticated, service_role;
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', t_line_sql('aaaaaaaa-0000-0000-0000-0000000000f1', jsonb_build_object('item_id', t('dish'), 'oops', true)), '23514', 'a malformed change is refused');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', t_line_sql('aaaaaaaa-0000-0000-0000-0000000000f2', jsonb_build_object('item_id', t('dish'), 'add', jsonb_build_array(jsonb_build_object('item_id', t('foreign'), 'qty', 5)))), '23514', 'an ingredient of another shop is refused');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', t_line_sql('aaaaaaaa-0000-0000-0000-0000000000f3', jsonb_build_object('item_id', gen_random_uuid())), '23514', 'a base dish of no shop is refused');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', t_line_sql('aaaaaaaa-0000-0000-0000-0000000000f4', jsonb_build_object('item_id', t('dish')), t('mgr')), '42501', 'nobody names an approver by hand');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.order_lines (org_id, store_id, order_id, name, unit_price, quantity, modifiers, status, offmenu_base) values (t('org')::uuid, t('store')::uuid, '99999999-0000-0000-0000-000000000001', '{"th":"x"}', 1, 1, '[]', 'new', jsonb_build_object('item_id', t('dish')))$$, '23514', 'only an off-menu line has a base dish');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', t_line_sql('aaaaaaaa-0000-0000-0000-0000000000f5', jsonb_build_object('item_id', t('dish'))), '42501', 'a cashier without price.override cannot key an off-menu dish');

-- unpaid: the line costs its base dish with the changes (lots on hand): 2 × (160 g chicken 80.00 + 1 egg 5.00) = 170.00
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', t_line_sql('aaaaaaaa-0000-0000-0000-000000000001',
  jsonb_build_object('item_id', t('dish'), 'swaps', jsonb_build_array(jsonb_build_object('from', t('beef'), 'to', t('chicken'), 'qty', 160)),
                     'add', jsonb_build_array(jsonb_build_object('item_id', t('egg'), 'qty', 1)), 'remove', jsonb_build_array(t('basil')))), 1, 'the owner keys kaprao with chicken, an egg and no basil');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$update public.order_lines set offmenu_base = jsonb_build_object('item_id', t('dish')) where id = 'aaaaaaaa-0000-0000-0000-000000000001'$$, '23514', 'the base cannot change afterwards');
do $$ begin
  if round(public.offmenu_line_cost('aaaaaaaa-0000-0000-0000-000000000001')) <> 17000 then raise exception 'FAIL unpaid base cost %', public.offmenu_line_cost('aaaaaaaa-0000-0000-0000-000000000001'); end if;
  if (select count(*) from public.offmenu_base_lines(jsonb_build_object('item_id', t('dish')))) <> 2 then raise exception 'FAIL the plain recipe'; end if;
  raise notice 'PASS an unpaid line costs its base dish with the swaps (lots on hand), not the estimate';
end $$;

-- the till's picker: the recipe and the items, for the front of house too; not for another business
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'ch', $$select public.offmenu_base_choices(jsonb_build_object('store_id', t('store'), 'item_id', t('dish')))::text$$);
do $$ declare c jsonb := t('ch')::jsonb; begin
  if jsonb_array_length(c -> 'recipe') <> 2 or jsonb_array_length(c -> 'items') <> 4 or (c -> 'items' -> 0) ? 'cost_per_1000' then raise exception 'FAIL choices %', c; end if;
  raise notice 'PASS the cashier gets the base recipe and the stock items (names only)';
end $$;
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.offmenu_base_choices(jsonb_build_object('store_id', t('store')))$$, '42501', 'another business cannot read the picker');

-- ═══ the manager PIN ═══
create or replace function t_pin(pin text, line text, ord text default '99999999-0000-0000-0000-000000000002', approver text default null) returns jsonb language sql as $f$
  select jsonb_build_object('order_id', ord, 'line_id', line, 'name', '  ต้มยำ   พิเศษ ', 'unit_price', 25000, 'quantity', 2, 'station', 'kitchen',
    'staff_id', t('cashier'), 'manager_id', coalesce(approver, t('mgr')), 'manager_pin', pin,
    'base', jsonb_build_object('item_id', t('dish'), 'swaps', jsonb_build_array(jsonb_build_object('from', t('beef'), 'to', t('chicken'))))) $f$;
grant execute on function t_pin(text, text, text, text) to authenticated;
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'appr', $$select public.offmenu_approvers(t('store')::uuid)::text$$);
do $$ begin
  if jsonb_array_length(t('appr')::jsonb) <> 1 or t('appr')::jsonb -> 0 ->> 'id' <> t('mgr') then raise exception 'FAIL approvers %', t('appr'); end if;
  raise notice 'PASS the approver list has the people with price.override and a PIN';
end $$;
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.offmenu_approvers(t('store')::uuid)$$, '42501', 'another business cannot list approvers');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.add_offmenu_with_manager(t_pin('1111', 'bbbbbbbb-0000-0000-0000-000000000001', approver => t('cashier')))$$, '28000', 'a person without price.override cannot approve');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'wrong', $$select public.add_offmenu_with_manager(t_pin('9999', 'bbbbbbbb-0000-0000-0000-000000000001'))::text$$);
do $$ begin
  if t('wrong')::jsonb ->> 'ok' <> 'false' or t('wrong')::jsonb ->> 'reason' <> 'wrong' then raise exception 'FAIL wrong PIN answer %', t('wrong'); end if;
  if exists (select 1 from public.order_lines where id = 'bbbbbbbb-0000-0000-0000-000000000001') then raise exception 'FAIL a line was added with a wrong PIN'; end if;
  if (select failed_attempts from public.staff_pins where staff_id = t('mgr')::uuid) <> 1 then raise exception 'FAIL the wrong PIN was not counted'; end if;
  raise notice 'PASS a wrong PIN is an answer, adds nothing and is counted';
end $$;
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'right', $$select public.add_offmenu_with_manager(t_pin('4321', 'bbbbbbbb-0000-0000-0000-000000000001'))::text$$);
do $$ declare l public.order_lines%rowtype; begin
  select * into l from public.order_lines where id = 'bbbbbbbb-0000-0000-0000-000000000001';
  if t('right')::jsonb ->> 'ok' <> 'true' or not found then raise exception 'FAIL the right PIN %', t('right'); end if;
  if not l.off_menu or l.created_by <> t('cashier')::uuid or l.offmenu_approved_by <> t('mgr')::uuid or l.name ->> 'th' <> 'ต้มยำ พิเศษ'
     or l.unit_price <> 25000 or l.quantity <> 2 or l.status <> 'new' or l.offmenu_base ->> 'item_id' <> t('dish') then raise exception 'FAIL the line %', to_jsonb(l); end if;
  if (select failed_attempts from public.staff_pins where staff_id = t('mgr')::uuid) <> 0 then raise exception 'FAIL the counter was not reset'; end if;
  if not exists (select 1 from public.audit_log where action = 'order.price_override' and entity_id = 'bbbbbbbb-0000-0000-0000-000000000001'
                   and detail ->> 'approved_by' = t('mgr') and (detail ->> 'unit_price')::bigint = 25000) then raise exception 'FAIL no audit naming the approver'; end if;
  raise notice 'PASS the manager PIN adds the line for the cashier and the audit names the approver';
end $$;
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'again', $$select public.add_offmenu_with_manager(t_pin('0000', 'bbbbbbbb-0000-0000-0000-000000000001'))::text$$);
do $$ begin
  if t('again')::jsonb ->> 'replay' <> 'true' or (select count(*) from public.order_lines where order_id = '99999999-0000-0000-0000-000000000002') <> 1 then raise exception 'FAIL replay %', t('again'); end if;
  raise notice 'PASS the same approval sent again adds nothing';
end $$;
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.add_offmenu_with_manager(t_pin('4321', 'bbbbbbbb-0000-0000-0000-000000000001', '99999999-0000-0000-0000-000000000003'))$$, '23505', 'a line id of another bill is refused');
-- a bill that holds money is refused; a paid bill too; another business cannot ask
insert into public.order_partial_payments (id, org_id, store_id, order_id, amount, tender, kind, status, provider_ref)
  values (gen_random_uuid(), t('org')::uuid, t('store')::uuid, '99999999-0000-0000-0000-000000000003', 5000, 'cash', 'deposit', 'held', 'deposit:test');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.add_offmenu_with_manager(t_pin('4321', 'bbbbbbbb-0000-0000-0000-000000000002', '99999999-0000-0000-0000-000000000003'))$$, '55006', 'a bill holding money is refused');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.add_offmenu_with_manager(t_pin('4321', 'bbbbbbbb-0000-0000-0000-000000000002'))$$, '42501', 'another business cannot add a line');
-- five wrong PINs lock it; the right one is then refused too
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.add_offmenu_with_manager(t_pin('0000', 'bbbbbbbb-0000-0000-0000-000000000003')) from generate_series(1, 5)$$, 5, 'five wrong tries');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'locked', $$select public.add_offmenu_with_manager(t_pin('4321', 'bbbbbbbb-0000-0000-0000-000000000003'))::text$$);
do $$ begin
  if t('locked')::jsonb ->> 'reason' <> 'locked' or exists (select 1 from public.order_lines where id = 'bbbbbbbb-0000-0000-0000-000000000003') then raise exception 'FAIL lock-out %', t('locked'); end if;
  raise notice 'PASS five wrong PINs lock the approver out';
end $$;
update public.staff_pins set failed_attempts = 0, locked_until = null where staff_id = t('mgr')::uuid;

-- a split that moves part of an off-menu line keeps it off-menu with its base and approver (the cashier has no price.override)
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.move_order_lines(jsonb_build_object('from_order', '99999999-0000-0000-0000-000000000002', 'to_order', '99999999-0000-0000-0000-000000000001',
  'moves', jsonb_build_array(jsonb_build_object('line_id', 'bbbbbbbb-0000-0000-0000-000000000001', 'qty', 1, 'new_line_id', 'bbbbbbbb-0000-0000-0000-0000000000aa'))))$$, 1, 'the cashier splits one portion to another bill');
do $$ declare l public.order_lines%rowtype; begin
  select * into l from public.order_lines where id = 'bbbbbbbb-0000-0000-0000-0000000000aa';
  if not l.off_menu or l.offmenu_base is null or l.offmenu_approved_by <> t('mgr')::uuid then raise exception 'FAIL the moved part %', to_jsonb(l); end if;
  raise notice 'PASS the moved part stays off-menu with its base and approver';
end $$;

-- ═══ paying: the swapped recipe leaves stock, once, and the line counts as reviewed ═══
-- bill F001: kaprao(chicken, egg, no basil) × 2 by the owner + the moved part (chicken instead of beef, basil kept) × 1 + a real kaprao × 1
insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, status, sent_at)
values (t('org')::uuid, t('store')::uuid, '99999999-0000-0000-0000-000000000001', t('dish')::uuid, '{"th":"กะเพราเนื้อ"}', 12000, 1, '[]', 'sent', now());
-- a base dish with no recipe and nothing added: nothing to take, it stays at the estimate
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', t_line_sql('aaaaaaaa-0000-0000-0000-000000000002', jsonb_build_object('item_id', t('bare'))), 1, 'an off-menu line based on a dish with no recipe');
update public.order_lines set status = 'sent', sent_at = now() where order_id = '99999999-0000-0000-0000-000000000001';
update public.orders set status = 'paid' where id = '99999999-0000-0000-0000-000000000001';
update public.orders set status = 'paid' where id = '99999999-0000-0000-0000-000000000001';   -- no second transition: nothing again
insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
values (t('org')::uuid, t('store')::uuid, '99999999-0000-0000-0000-000000000001', 'A-000031', 'Acme', '00000', false, 0, 0, 'inclusive', 97000, 0, 0, 97000, 97000, 97000, now());
do $$ begin
  -- chicken: 2 × 160 (owner's line) + 1 × 150 (the moved part keeps the old quantity) = 470; eggs 2; beef only the real dish 150;
  -- basil: the real dish 10 + the moved part 10 = 20
  if t_qty(t('chicken')) <> 5000 - 470 or t_qty(t('egg')) <> 28 or t_qty(t('beef')) <> 5000 - 150 or t_qty(t('basil')) <> 1000 - 20 then
    raise exception 'FAIL stock chicken % egg % beef % basil %', t_qty(t('chicken')), t_qty(t('egg')), t_qty(t('beef')), t_qty(t('basil'));
  end if;
  if (select count(*) from public.stock_moves where order_line_id = 'aaaaaaaa-0000-0000-0000-000000000001' and kind = 'use') <> 2 then raise exception 'FAIL the moves of the line'; end if;
  if (select decision || ':' || cost from public.offmenu_reviews where line_id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 'base:17000' then raise exception 'FAIL the review of the line'; end if;
  if (select cost from public.offmenu_reviews where line_id = 'bbbbbbbb-0000-0000-0000-0000000000aa') <> 7500 + 200 then raise exception 'FAIL the moved part costs 150 g chicken + 10 g basil'; end if;
  if exists (select 1 from public.offmenu_reviews where line_id = 'aaaaaaaa-0000-0000-0000-000000000002') then raise exception 'FAIL a line with nothing to take was marked reviewed'; end if;
  if round(public.offmenu_line_cost('aaaaaaaa-0000-0000-0000-000000000001')) <> 17000 then raise exception 'FAIL paid cost'; end if;
  raise notice 'PASS a paid bill takes the swapped recipe out of stock once and marks the line reviewed with its cost';
end $$;

-- the queue says so; a later review leaves it alone; the daily P&L uses the real cost
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'q', $$select public.offmenu_queue(jsonb_build_object('store_id', t('store'), 'from', current_date - 1, 'to', current_date + 1))::text$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'rev', $$select public.review_offmenu(jsonb_build_object('line_ids', jsonb_build_array('aaaaaaaa-0000-0000-0000-000000000001'), 'decision', 'estimate'))::text$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'pnl', $$select public.daily_pnl(jsonb_build_object('store_id', t('store'), 'from', (now() at time zone 'Asia/Bangkok')::date, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare g jsonb; d jsonb := t('pnl')::jsonb -> 'days' -> 0; begin
  select e into g from jsonb_array_elements(t('q')::jsonb -> 'groups') e where e ->> 'name' = 'กะเพราพิเศษ';
  if (g ->> 'based')::int <> 1 or (g ->> 'reviewed')::int <> 1 or jsonb_array_length(g -> 'open') <> 1 then raise exception 'FAIL queue %', g; end if;
  select e into g from jsonb_array_elements(t('q')::jsonb -> 'groups') e where e ->> 'name' = 'ต้มยำ พิเศษ';
  if (g ->> 'based')::int <> 1 or (g ->> 'approved')::int <> 1 then raise exception 'FAIL queue approved %', g; end if;
  if (t('rev')::jsonb ->> 'lines')::int <> 0 then raise exception 'FAIL a based line was reviewed again'; end if;
  -- food cost: the real dish 150 + 2 (sale) + the base lines 170 + 77 + the bare line's estimate 35 % × 150 × 2 = 105
  if (d ->> 'food_cost')::bigint <> 15000 + 200 + 17000 + 7700 + 10500 or (d ->> 'offmenu_estimate')::bigint <> 10500 then raise exception 'FAIL P&L %', d; end if;
  raise notice 'PASS the queue counts lines costed from their base dish and the daily P&L uses that cost';
end $$;

-- ═══ events ↔ tour slots ═══
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'ev', $$insert into public.events (org_id, store_id, name, kind, event_date, price_per_head, seats_planned)
  values (t('org')::uuid, t('store')::uuid, 'Chef''s Table', 'chef_table', current_date + 3, 250000, 10) returning id::text$$);
select t_val(null, 'service_role', 'slot', $$insert into public.tour_slots (org_id, store_id, title, starts_at, duration_min, capacity, price) values (t('org')::uuid, t('store')::uuid, '{"th":"เชฟเทเบิล"}', now() + interval '3 days', 180, 12, 250000) returning id::text$$);
select t_val(null, 'service_role', 'far', $$insert into public.tour_slots (org_id, store_id, title, starts_at, duration_min, capacity, price) values (t('org')::uuid, t('store')::uuid, '{"th":"ไกล"}', now() + interval '60 days', 180, 12, 250000) returning id::text$$);
select t_val(null, 'service_role', 'oslot', $$insert into public.tour_slots (org_id, store_id, title, starts_at, duration_min, capacity, price) values ((select org_id from public.stores where id = t('ostore')::uuid), t('ostore')::uuid, '{"th":"ร้านอื่น"}', now() + interval '3 days', 60, 4, 1000) returning id::text$$);
select t_val(null, 'service_role', 'bk', $$insert into public.tour_bookings (org_id, store_id, slot_id, guest_name, seats) values (t('org')::uuid, t('store')::uuid, t('slot')::uuid, 'Anna', 3) returning id::text$$);
insert into public.tour_deposits (org_id, store_id, booking_id, amount, method) values (t('org')::uuid, t('store')::uuid, t('bk')::uuid, 150000, 'promptpay');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.link_event_slot(jsonb_build_object('event_id', t('ev'), 'slot_id', t('slot')))$$, '0A000', 'no link while the slot-booking module is off');
update public.stores set plan = 'pro', module_overrides = module_overrides || '{"slots.booking": true}'::jsonb where id = t('store')::uuid;
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.link_event_slot(jsonb_build_object('event_id', t('ev'), 'slot_id', t('slot')))$$, '42501', 'a cashier cannot link an event');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.link_event_slot(jsonb_build_object('event_id', t('ev'), 'slot_id', t('oslot')))$$, '23514', 'a slot of another shop is refused');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$update public.events set slot_id = t('slot')::uuid where id = t('ev')::uuid$$, '42501', 'the slot is not set by a plain update');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.events (org_id, store_id, name, event_date, slot_id) values (t('org')::uuid, t('store')::uuid, 'x', current_date, t('slot')::uuid)$$, '42501', 'nor by a plain insert');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$update public.events set guests_actual = 9 where id = t('ev')::uuid$$, 1, 'the other columns still change as before');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.link_event_slot(jsonb_build_object('event_id', t('ev'), 'slot_id', t('slot')))$$, 1, 'the owner links the event to the slot');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'sl', $$select public.event_slots(jsonb_build_object('event_id', t('ev')))::text$$);
do $$ declare s jsonb := t('sl')::jsonb; begin
  if (select slot_id from public.events where id = t('ev')::uuid) <> t('slot')::uuid then raise exception 'FAIL not linked'; end if;
  if not exists (select 1 from public.audit_log where entity = 'events' and entity_id = t('ev') and detail ->> 'slot_id' = t('slot')) then raise exception 'FAIL no audit'; end if;
  if s ->> 'enabled' <> 'true' or s -> 'linked' ->> 'id' <> t('slot') or (s -> 'linked' ->> 'seats')::int <> 3
     or (s -> 'linked' ->> 'deposits')::bigint <> 150000 or (s -> 'linked' ->> 'bookings')::int <> 1 then raise exception 'FAIL linked %', s; end if;
  if jsonb_array_length(s -> 'choices') <> 1 then raise exception 'FAIL only the slot near the date (not the far one, not another shop) %', s; end if;
  raise notice 'PASS the event is linked to the slot: seats sold and deposits held are shown, the choices are near the date';
end $$;
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.event_slots(jsonb_build_object('event_id', t('ev')))$$, '42501', 'a cashier cannot read the event''s slots');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.link_event_slot(jsonb_build_object('event_id', t('ev'), 'slot_id', null))$$, 1, 'the owner unlinks it');
do $$ begin
  if (select slot_id from public.events where id = t('ev')::uuid) is not null then raise exception 'FAIL still linked'; end if;
  raise notice 'PASS unlinked';
end $$;
select 'ALL OFF-MENU AND EVENTS V2 TESTS PASSED';
