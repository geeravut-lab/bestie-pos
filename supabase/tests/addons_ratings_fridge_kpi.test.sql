-- Popular add-ons with their cost, guest ratings per dish, fridge KPIs (migration 110).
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
create or replace function o(k text) returns uuid language sql as $$ select v::uuid from t_out where t_out.k = o.k $$;
grant execute on function o(text) to authenticated, service_role;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Acme Co','Acme','restaurant')$$, 1, 'owner creates a restaurant');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other','Other','cafe')$$, 1, 'a second org exists');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, '00000000-0000-0000-0000-0000000000d4', 'Cashier', r.id from public.orgs o join public.roles r on r.org_id = o.id and r.built_in = 'cashier' where o.name = 'Acme Co';
insert into t_out select 'org', id::text from public.orgs where name = 'Acme Co';
insert into t_out select 'store', id::text from public.stores where name = 'Acme';
insert into t_out select 'ostore', id::text from public.stores where name = 'Other';
\set O '00000000-0000-0000-0000-0000000000a1'
\set C '00000000-0000-0000-0000-0000000000d4'
\set X '00000000-0000-0000-0000-0000000000e5'
with x as (insert into public.menu_categories (org_id, store_id, name) values (o('org'), o('store'), '{"th":"เครื่องดื่ม"}') returning id) insert into t_out select 'cat', id::text from x;

-- ══ 1 · add-ons ══
-- stock: milk 60 THB / litre, oat milk 150, beans 500 / kg, cream 200 / kg
create or replace function t_stock(k text, nm text, unit text, cost int) returns void language sql as $f$
  with x as (insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000)
    values (o('org'), o('store'), jsonb_build_object('th', nm), unit, cost) returning id) insert into t_out select k, id::text from x $f$;
select t_stock('milk', 'นม', 'ml', 6000); select t_stock('oat', 'นมโอ๊ต', 'ml', 15000);
select t_stock('beans', 'เมล็ดกาแฟ', 'g', 50000); select t_stock('cream', 'วิปครีม', 'g', 20000);
with x as (insert into public.modifier_groups (org_id, store_id, name, min_select, max_select) values (o('org'), o('store'), '{"th":"นม"}', 0, 1) returning id) insert into t_out select 'gmilk', id::text from x;
with x as (insert into public.modifier_groups (org_id, store_id, name, min_select, max_select) values (o('org'), o('store'), '{"th":"เพิ่ม"}', 0, 2) returning id) insert into t_out select 'gshot', id::text from x;
with x as (insert into public.modifier_options (org_id, store_id, group_id, name, price_delta) values (o('org'), o('store'), o('gmilk'), '{"th":"นมโอ๊ต"}', 1500) returning id) insert into t_out select 'optoat', id::text from x;
with x as (insert into public.modifier_options (org_id, store_id, group_id, name, price_delta) values (o('org'), o('store'), o('gshot'), '{"th":"ช็อตเพิ่ม"}', 2000) returning id) insert into t_out select 'optshot', id::text from x;
with x as (insert into public.modifier_options (org_id, store_id, group_id, name, price_delta) values (o('org'), o('store'), o('gshot'), '{"th":"วิปครีม"}', 0) returning id) insert into t_out select 'optcream', id::text from x;
with x as (insert into public.menu_items (org_id, store_id, category_id, name, prices, modifier_group_ids)
  values (o('org'), o('store'), o('cat'), '{"th":"ลาเต้","en":"Latte"}', '{"base": 6000}', array[o('gmilk'), o('gshot')]) returning id) insert into t_out select 'latte', id::text from x;
with x as (insert into public.menu_items (org_id, store_id, category_id, name, prices)
  values (o('org'), o('store'), o('cat'), '{"th":"มอคค่า"}', '{"base": 7000}') returning id) insert into t_out select 'mocha', id::text from x;
insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity) values
  (o('org'), o('store'), o('latte'), o('milk'), 200), (o('org'), o('store'), o('latte'), o('beans'), 18);
insert into public.modifier_option_stock (org_id, store_id, option_id, item_id, quantity, instead_of) values
  (o('org'), o('store'), o('optoat'), o('oat'), 200, o('milk')),
  (o('org'), o('store'), o('optshot'), o('beans'), 9, null),
  (o('org'), o('store'), o('optcream'), o('cream'), 30, null);
select t_eq((select round(public.option_use_cost(o('optoat'), o('latte')))::text), '1800', 'oat milk costs 30.00 minus the 12.00 of milk it replaces');
select t_eq((select round(public.option_use_cost(o('optshot'), o('latte')))::text), '450', 'an extra shot costs 9 g of beans');
select t_eq((select round(public.option_use_cost(o('optoat'), null))::text), '3000', 'without a dish nothing is replaced');

-- paid bills yesterday (not VAT registered): B1 = 2 lattes with oat + shot, 1 plain latte; B2 = latte with cream + shot, mocha
create or replace function t_paid(oid text, no text, tbl uuid, at timestamptz, lines jsonb) returns void language plpgsql as $f$
declare l jsonb;
begin
  insert into public.orders (id, org_id, store_id, number, business_date, channel, status, table_id, created_at)
  values (oid::uuid, o('org'), o('store'), no, (at at time zone 'Asia/Bangkok')::date, 'dine-in', 'open', tbl, at);
  for l in select * from jsonb_array_elements(lines) loop
    insert into public.order_lines (id, org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, status, sent_at)
    values (coalesce((l ->> 'id')::uuid, gen_random_uuid()), o('org'), o('store'), oid::uuid, (l ->> 'item')::uuid, '{"th":"x"}', (l ->> 'price')::int, (l ->> 'qty')::int,
            coalesce(l -> 'mods', '[]'), 'sent', at + interval '1 minute');
  end loop;
  update public.orders set status = 'paid', closed_at = at + interval '30 minutes' where id = oid::uuid;
  insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
  values (o('org'), o('store'), oid::uuid, 'Z-' || lpad((select count(*) + 1 from public.receipts)::text, 6, '0'), 'Acme', '00000', false, 0, 0, 'inclusive', 1, 0, 0, 1, 1, 1, at + interval '30 minutes');
end $f$;
select t_paid('b0000000-0000-0000-0000-000000000001', 'B001', null, ((now() at time zone 'Asia/Bangkok')::date - 1 + time '10:00') at time zone 'Asia/Bangkok',
  jsonb_build_array(
    jsonb_build_object('item', o('latte'), 'price', 9500, 'qty', 2, 'mods', jsonb_build_array(
      jsonb_build_object('id', o('optoat'), 'name', jsonb_build_object('th', 'นมโอ๊ต'), 'priceDelta', 1500),
      jsonb_build_object('id', o('optshot'), 'name', jsonb_build_object('th', 'ช็อต'), 'priceDelta', 2000))),
    jsonb_build_object('item', o('latte'), 'price', 6000, 'qty', 1)));
select t_paid('b0000000-0000-0000-0000-000000000002', 'B002', null, ((now() at time zone 'Asia/Bangkok')::date - 1 + time '11:00') at time zone 'Asia/Bangkok',
  jsonb_build_array(
    jsonb_build_object('item', o('latte'), 'price', 8000, 'qty', 1, 'mods', jsonb_build_array(
      jsonb_build_object('id', o('optcream'), 'name', jsonb_build_object('th', 'วิป'), 'priceDelta', 0),
      jsonb_build_object('id', o('optshot'), 'name', jsonb_build_object('th', 'ช็อต'), 'priceDelta', 2000))),
    jsonb_build_object('item', o('mocha'), 'price', 7000, 'qty', 1)));

select t_err(:'C', 'authenticated', $$select public.addon_report(jsonb_build_object('store_id', o('store'), 'from', current_date - 7, 'to', current_date))$$, '42501', 'a cashier cannot read the add-on report');
select t_err(:'X', 'authenticated', $$select public.addon_report(jsonb_build_object('store_id', o('store'), 'from', current_date - 7, 'to', current_date))$$, '42501', 'another business cannot read it');
select t_err(:'O', 'authenticated', $$select public.addon_report(jsonb_build_object('store_id', o('store'), 'from', current_date - 90, 'to', current_date))$$, '22023', 'at most 62 days');
select t_val(:'O', 'authenticated', 'addons', $$select public.addon_report(jsonb_build_object('store_id', o('store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 6, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
create or replace function t_opt(k text) returns jsonb language sql as $$
  select e from jsonb_array_elements((select v::jsonb from t_out where t_out.k = 'addons') -> 'options') e where (e ->> 'option_id')::uuid = o(k) $$;
select t_eq((select concat_ws(',', t_opt('optoat') ->> 'times', t_opt('optoat') ->> 'lines', t_opt('optoat') ->> 'offer_lines', t_opt('optoat') ->> 'offer_qty')), '2,1,3,4',
  'oat milk: chosen on 2 portions in 1 line of the 3 latte lines (4 portions) that offer it');
select t_eq((select concat_ws(',', t_opt('optoat') ->> 'revenue', t_opt('optoat') ->> 'cost', t_opt('optoat') ->> 'free_with_cost')), '3000,3600,false',
  'oat milk: 30.00 extra revenue, 36.00 cost (loses money)');
select t_eq((select concat_ws(',', t_opt('optshot') ->> 'revenue', t_opt('optshot') ->> 'cost')), '6000,1350', 'extra shot: 60.00 revenue, 13.50 cost');
select t_eq((select concat_ws(',', t_opt('optcream') ->> 'revenue', t_opt('optcream') ->> 'cost', t_opt('optcream') ->> 'free_with_cost', t_opt('optcream') ->> 'group_name')),
  '0,600,true,{"th": "เพิ่ม"}', 'whipped cream is given free but costs 6.00 (flagged), with its group name');
select t_eq((select jsonb_array_length((select v::jsonb from t_out where k = 'addons') -> 'options')::text), '3', 'only options that were chosen are listed');
select t_eq((select string_agg(x ->> 'name', ',') from jsonb_array_elements(((select v::jsonb from t_out where k = 'addons') -> 'dishes') -> 0 -> 'top') x),
  '{"th": "ช็อตเพิ่ม"},{"th": "นมโอ๊ต"},{"th": "วิปครีม"}', 'the latte''s most chosen options, most first');
select t_eq((select ((select v::jsonb from t_out where k = 'addons') -> 'dishes') -> 0 ->> 'lines'), '3', 'the latte had 3 lines');

-- ══ 2 · dish ratings ══
with x as (insert into public.dining_tables (org_id, store_id, name, seats) values (o('org'), o('store'), 'T1', 4) returning id) insert into t_out select 't1', id::text from x;
with x as (insert into public.dining_tables (org_id, store_id, name, seats) values (o('org'), o('store'), 'T2', 4) returning id) insert into t_out select 't2', id::text from x;
update public.dining_tables set qr_token = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1' where id = o('t1');
update public.dining_tables set qr_token = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2' where id = o('t2');
-- an open bill on T1: one dish served, one only sent, one cancelled
insert into public.orders (id, org_id, store_id, number, business_date, channel, status, table_id)
values ('c0000000-0000-0000-0000-000000000001', o('org'), o('store'), 'Q001', (now() at time zone 'Asia/Bangkok')::date, 'dine-in', 'open', o('t1'));
insert into public.order_lines (id, org_id, store_id, order_id, item_id, name, unit_price, quantity, status, sent_at) values
  ('d0000000-0000-0000-0000-000000000001', o('org'), o('store'), 'c0000000-0000-0000-0000-000000000001', o('latte'), '{"th":"ลาเต้"}', 6000, 1, 'sent', now()),
  ('d0000000-0000-0000-0000-000000000002', o('org'), o('store'), 'c0000000-0000-0000-0000-000000000001', o('mocha'), '{"th":"มอคค่า"}', 7000, 1, 'sent', now()),
  ('d0000000-0000-0000-0000-000000000003', o('org'), o('store'), 'c0000000-0000-0000-0000-000000000001', o('mocha'), '{"th":"มอคค่า"}', 7000, 1, 'sent', now()),
  ('d0000000-0000-0000-0000-000000000004', o('org'), o('store'), 'c0000000-0000-0000-0000-000000000001', o('mocha'), '{"th":"มอคค่า"}', 7000, 1, 'new', null);
update public.order_lines set status = 'served' where id = 'd0000000-0000-0000-0000-000000000001';
update public.order_lines set status = 'void', void_reason = 'test' where id = 'd0000000-0000-0000-0000-000000000003';
-- T2: a bill paid an hour ago (its sent dish may be rated), and one paid five hours ago (too late)
select t_paid('c0000000-0000-0000-0000-000000000002', 'Q002', o('t2'), now() - interval '90 minutes',
  jsonb_build_array(jsonb_build_object('id', 'd0000000-0000-0000-0000-000000000005', 'item', o('mocha'), 'price', 7000, 'qty', 1)));
select t_paid('c0000000-0000-0000-0000-000000000003', 'Q003', o('t2'), now() - interval '330 minutes',
  jsonb_build_array(jsonb_build_object('id', 'd0000000-0000-0000-0000-000000000006', 'item', o('mocha'), 'price', 7000, 'qty', 1)));

select t_err(null, 'authenticated', $$select public.guest_dish_lines('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1')$$, '42501', 'the browser cannot call the guest functions');
select t_eq((select public.guest_dish_lines('nope')::text), null, 'an unknown token gives nothing');
select t_eq((select string_agg(e ->> 'id', ',') from jsonb_array_elements(public.guest_dish_lines('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1') -> 'lines') e),
  'd0000000-0000-0000-0000-000000000001', 'on an open bill only a served dish can be rated');
select t_eq((select string_agg(e ->> 'id', ',') from jsonb_array_elements(public.guest_dish_lines('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2') -> 'lines') e),
  'd0000000-0000-0000-0000-000000000005', 'a bill paid in the last 3 hours can be rated, an older one not');
select t_err(null, 'service_role', $$select public.guest_rate_dishes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1', '{"ratings": []}')$$, '22023', 'at least one rating');
select t_err(null, 'service_role', $$select public.guest_rate_dishes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1', '{"ratings": [{"line_id": "d0000000-0000-0000-0000-000000000001", "rating": 6}]}')$$, '22023', 'stars are 1 to 5');
select t_err(null, 'service_role', $$select public.guest_rate_dishes('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', '{"ratings": [{"line_id": "d0000000-0000-0000-0000-000000000001", "rating": 4}]}')$$, 'P0002', 'an unknown table is refused');
select t_eq((select public.guest_rate_dishes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1', jsonb_build_object('ratings', jsonb_build_array(
    jsonb_build_object('line_id', 'd0000000-0000-0000-0000-000000000001', 'rating', 2, 'comment', E'too\nsweet ' || repeat('x', 300)),
    jsonb_build_object('line_id', 'd0000000-0000-0000-0000-000000000002', 'rating', 5),
    jsonb_build_object('line_id', 'd0000000-0000-0000-0000-000000000005', 'rating', 5))))::text),
  '{"saved": 1, "skipped": 2}', 'the served dish is saved; a dish not served yet and another table''s dish are skipped');
select t_eq((select length(comment)::text || ':' || (comment like 'too sweet%')::text from public.dish_ratings where order_line_id = 'd0000000-0000-0000-0000-000000000001'),
  '200:true', 'the comment is cleaned and cut to 200 characters');
select t_eq((select public.guest_rate_dishes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1', '{"ratings": [{"line_id": "d0000000-0000-0000-0000-000000000001", "rating": 5}]}')::text),
  '{"saved": 0, "skipped": 1}', 'a dish is rated once (a resend changes nothing)');
select t_eq((select (e ->> 'rated') from jsonb_array_elements(public.guest_dish_lines('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1') -> 'lines') e), 'true', 'the page sees it as rated');
select t_rows(:'O', 'authenticated', $$select 1 from public.app_notifications where kind = 'dish.rating' and href = '/menu-lenses'$$, 1, 'a 1–2 star rating tells the managers (in the app)');
-- a second low rating on the same bill does not tell them again
update public.order_lines set status = 'served' where id = 'd0000000-0000-0000-0000-000000000002';
select t_eq((select public.guest_rate_dishes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1', '{"ratings": [{"line_id": "d0000000-0000-0000-0000-000000000002", "rating": 1}]}')::text),
  '{"saved": 1, "skipped": 0}', 'the second dish, now served, is rated 1');
select t_rows(:'O', 'authenticated', $$select 1 from public.app_notifications where kind = 'dish.rating'$$, 1, 'managers hear once per bill');
select t_rows(null, 'service_role', $$select 1 from public.notification_queue$$, 0, 'nothing goes to LINE');
-- the limit: 40 guest ratings per table per 10 minutes
do $$
declare i int;
begin
  for i in 1..39 loop
    insert into public.order_lines (id, org_id, store_id, order_id, item_id, name, unit_price, quantity, status, sent_at)
    values (('e0000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, o('org'), o('store'), 'c0000000-0000-0000-0000-000000000001', o('mocha'), '{"th":"x"}', 7000, 1, 'sent', now());
  end loop;
  update public.order_lines set status = 'served' where id::text like 'e0000000-%';
end $$;
select t_eq((select public.guest_rate_dishes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1', jsonb_build_object('ratings',
    (select jsonb_agg(jsonb_build_object('line_id', 'e0000000-0000-0000-0000-' || lpad(i::text, 12, '0'), 'rating', 4)) from generate_series(1, 30) i)))::text),
  '{"saved": 30, "skipped": 0}', 'thirty dishes at once');
select t_err(null, 'service_role', $$select public.guest_rate_dishes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1', jsonb_build_object('ratings',
    (select jsonb_agg(jsonb_build_object('line_id', 'e0000000-0000-0000-0000-' || lpad(i::text, 12, '0'), 'rating', 4)) from generate_series(31, 39) i)))$$,
  '53400', 'more than 40 ratings from one table in 10 minutes are refused');
-- staff at the table
select t_err(:'X', 'authenticated', $$select public.record_dish_rating('{"line_id": "e0000000-0000-0000-0000-000000000031", "rating": 4}')$$, '42501', 'another business cannot rate');
select t_err(:'C', 'authenticated', $$select public.record_dish_rating('{"line_id": "d0000000-0000-0000-0000-000000000004", "rating": 4}')$$, '22023', 'a dish not sent yet cannot be rated');
select t_err(:'C', 'authenticated', $$select public.record_dish_rating('{"line_id": "e0000000-0000-0000-0000-000000000031", "rating": 0}')$$, '22023', 'staff: stars are 1 to 5');
select t_eq((select t_exec(:'C', 'authenticated', $$select public.record_dish_rating('{"line_id": "e0000000-0000-0000-0000-000000000031", "rating": 3, "comment": "guest said a bit salty"}')$$)::text), '1', 'a cashier records a guest''s rating at the table');
select t_eq((select source || ':' || (staff_id is not null)::text from public.dish_ratings where order_line_id = 'e0000000-0000-0000-0000-000000000031'), 'staff:true', 'kept as a staff rating with who wrote it');
select t_val(:'C', 'authenticated', 'again', $$select public.record_dish_rating('{"line_id": "e0000000-0000-0000-0000-000000000031", "rating": 5}')::text$$);
select t_eq((select v from t_out where k = 'again'), '{"saved": false}', 'staff cannot rate a line twice');
select t_err(null, 'service_role', $$update public.dish_ratings set rating = 5$$, '23514', 'a rating is history');
select t_err(:'O', 'authenticated', $$insert into public.dish_ratings (org_id, store_id, order_id, order_line_id, rating, source) values (o('org'), o('store'), 'c0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000032', 5, 'staff')$$, '42501', 'nobody writes ratings by hand');
select t_rows(:'C', 'authenticated', $$select 1 from public.dish_ratings$$, 0, 'a cashier (no report.view) reads no ratings');
select t_rows(:'X', 'authenticated', $$select 1 from public.dish_ratings$$, 0, 'another business reads none');
select t_rows(:'O', 'authenticated', $$select 1 from public.dish_ratings$$, 33, 'the owner reads them all');
-- the rule is data per shop
select t_err(:'C', 'authenticated', $$select public.save_dish_rating_settings(jsonb_build_object('store_id', o('store'), 'low_avg_x100', 400, 'min_count', 2, 'guest_on', true))$$, '42501', 'a cashier cannot change the rule');
select t_err(:'O', 'authenticated', $$select public.save_dish_rating_settings(jsonb_build_object('store_id', o('store'), 'low_avg_x100', 600, 'min_count', 2, 'guest_on', true))$$, '22023', 'the threshold is at most 5.00');
select t_rows(:'O', 'authenticated', $$select public.save_dish_rating_settings(jsonb_build_object('store_id', o('store'), 'low_avg_x100', 400, 'min_count', 2, 'guest_on', true))$$, 1, 'the owner sets: below 4.00 with 2 ratings is low');
select t_rows(null, 'service_role', $$select 1 from public.audit_log where entity = 'dish_rating_settings'$$, 1, 'the rule change is audited');
-- a rating in the previous period (8 days ago) for the trend
insert into public.dish_ratings (org_id, store_id, order_id, order_line_id, item_id, rating, source, created_at)
values (o('org'), o('store'), 'c0000000-0000-0000-0000-000000000003', 'd0000000-0000-0000-0000-000000000006', o('mocha'), 5, 'guest', now() - interval '8 days');
select t_err(:'C', 'authenticated', $$select public.dish_ratings_report(jsonb_build_object('store_id', o('store'), 'from', current_date - 6, 'to', current_date))$$, '42501', 'the report needs report.view');
select t_val(:'O', 'authenticated', 'rep', $$select public.dish_ratings_report(jsonb_build_object('store_id', o('store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 6, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
create or replace function t_dish(k text) returns jsonb language sql as $$
  select e from jsonb_array_elements((select v::jsonb from t_out where t_out.k = 'rep') -> 'items') e where (e ->> 'item_id')::uuid = o(k) $$;
select t_eq((select concat_ws(',', t_dish('latte') ->> 'count', t_dish('latte') ->> 'avg', t_dish('latte') ->> 'low', t_dish('latte') ->> 'flagged')), '1,2.00,1,false',
  'latte: one rating of 2 — under the minimum count, not flagged');
select t_eq((select concat_ws(',', t_dish('mocha') ->> 'count', t_dish('mocha') ->> 'avg', t_dish('mocha') ->> 'low', t_dish('mocha') ->> 'prev_count', t_dish('mocha') ->> 'prev_avg', t_dish('mocha') ->> 'flagged')),
  '32,3.88,1,1,5.00,true', 'mocha: 32 ratings averaging 3.88 (below 4.00), one of them 1 star, 5.00 the week before: flagged');
select t_eq((select (t_dish('mocha') -> 'comments' -> 0 ->> 'comment')), 'guest said a bit salty', 'the latest comments come with the dish');
select t_eq(((select v::jsonb from t_out where k = 'rep') -> 'items' -> 0 ->> 'item_id'), (select v from t_out where k = 'mocha'), 'flagged dishes come first');
-- switching the guest stars off
select t_rows(:'O', 'authenticated', $$select public.save_dish_rating_settings(jsonb_build_object('store_id', o('store'), 'low_avg_x100', 350, 'min_count', 5, 'guest_on', false))$$, 1, 'the owner switches guest stars off');
select t_eq((select public.guest_dish_lines('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1') ->> 'enabled'), 'false', 'the table page offers no stars');
select t_err(null, 'service_role', $$select public.guest_rate_dishes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1', '{"ratings": [{"line_id": "e0000000-0000-0000-0000-000000000033", "rating": 4}]}')$$, '0A000', 'and refuses ratings');

-- ══ 3 · fridge KPIs ══
update public.stores set module_overrides = module_overrides || '{"fridge.log": true}'::jsonb where id = o('store');
select t_val(:'O', 'authenticated', 'fr', $$select public.save_fridge(jsonb_build_object('store_id', o('store'), 'name', 'Walk-in', 'kind', 'fridge', 'min_t', 0, 'max_t', 50, 'per_day', 2))::text$$);
update public.fridges set created_at = '2026-11-01T00:00:00+07' where id = o('fr');
create or replace function t_rd(at text, temp int, src text default 'manual') returns void language sql as $$
  insert into public.fridge_readings (org_id, store_id, fridge_id, temp_t, source, out_of_range, created_at)
  values (o('org'), o('store'), o('fr'), temp, src, temp < 0 or temp > 50, at::timestamptz) $$;
select t_rd('2026-11-09T23:00:00+07', 30);
select t_rd('2026-11-10T08:00:00+07', 50);              -- exactly on the highest: in range
select t_rd('2026-11-10T10:00:00+07', 80);              -- out: an excursion starts
select t_rd('2026-11-10T10:30:00+07', 70, 'sensor');
select t_rd('2026-11-10T11:00:00+07', 0, 'sensor');     -- exactly on the lowest: back in range
select t_rd('2026-11-10T23:30:00+07', -5);              -- out again, recovers after midnight
select t_rd('2026-11-11T01:00:00+07', 40);
update public.fridge_readings set alerted_at = created_at, ack_at = created_at + interval '15 minutes' where fridge_id = o('fr') and temp_t = 80;
create or replace function t_day(d jsonb, keys text[]) returns text language sql as $$ select string_agg(coalesce(d ->> k, 'null'), ',' order by i) from unnest(keys) with ordinality u(k, i) $$;
select t_eq((select t_day(public.fridge_kpi_days(o('fr'), '2026-11-10', '2026-11-11', '2026-11-12T00:00:00+07') -> 0,
    array['day', 'len_s', 'in_s', 'out_s', 'nodata_s'])), '2026-11-10,86400,19200,4800,62400',
  'day 1: 5 h 20 min in range (the reading before midnight carries 3 h), 1 h 20 min out, the rest without data');
select t_eq((select t_day(public.fridge_kpi_days(o('fr'), '2026-11-10', '2026-11-11', '2026-11-12T00:00:00+07') -> 0,
    array['excursions', 'exc_s', 'exc_long_s', 'recoveries', 'recovery_s', 'recovery_max_s'])), '2,8400,5400,2,9000,5400',
  'day 1: two excursions (50 and 90 min out), recovered in 60 and 90 min');
select t_eq((select t_day(public.fridge_kpi_days(o('fr'), '2026-11-10', '2026-11-11', '2026-11-12T00:00:00+07') -> 0,
    array['readings', 'avg_t', 'min_t', 'max_t', 'expected', 'missed', 'alerts', 'acked', 'ack_s'])), '5,39,-5,80,2,0,1,1,900',
  'day 1: 5 readings, average 3.9 °C, min -0.5, max 8.0, none missed, one alert acknowledged in 15 min');
select t_eq((select t_day(public.fridge_kpi_days(o('fr'), '2026-11-10', '2026-11-11', '2026-11-12T00:00:00+07') -> 1,
    array['day', 'in_s', 'out_s', 'nodata_s', 'excursions', 'readings', 'missed'])), '2026-11-11,14400,3600,68400,0,1,1',
  'day 2: the excursion that crossed midnight counts on the day it started; one reading of two missed');
select t_eq((select t_day(public.fridge_kpi_days(o('fr'), '2026-11-10', '2026-11-11', '2026-11-11T02:00:00+07') -> 1,
    array['len_s', 'in_s', 'out_s', 'nodata_s', 'expected', 'missed'])), '7200,3600,3600,0,0,0',
  'today so far: counted up to now, nothing missed yet');
select t_eq((select jsonb_array_length(public.fridge_kpi_days(o('fr'), '2026-10-30', '2026-11-02', '2026-11-12T00:00:00+07'))::text), '2',
  'days before the fridge existed are left out');
select t_err(:'C', 'authenticated', $$select public.set_fridge_gap(o('fr'), 60)$$, '42501', 'a cashier cannot change the gap');
select t_err(:'O', 'authenticated', $$select public.set_fridge_gap(o('fr'), 3)$$, '22023', 'the gap is 5 minutes or more');
select t_rows(:'O', 'authenticated', $$select public.set_fridge_gap(o('fr'), 60)$$, 1, 'the owner sets a one-hour gap');
select t_eq((select t_day(public.fridge_kpi_days(o('fr'), '2026-11-10', '2026-11-10', '2026-11-12T00:00:00+07') -> 0,
    array['in_s', 'out_s', 'exc_s', 'recovery_s'])), '7200,5400,7200,9000',
  'with a one-hour gap less time is covered; recovery time is still first-out to back-in');
select t_err(:'X', 'authenticated', $$select public.fridge_kpis(jsonb_build_object('store_id', o('store'), 'from', '2026-11-10', 'to', '2026-11-11'))$$, '42501', 'another business cannot read the KPIs');
select t_err(:'C', 'authenticated', $$select public.fridge_kpis(jsonb_build_object('store_id', o('store'), 'from', '2026-09-01', 'to', '2026-11-11'))$$, '22023', 'KPIs cover at most 62 days');
select t_val(:'C', 'authenticated', 'kpi', $$select public.fridge_kpis(jsonb_build_object('store_id', o('store'), 'from', '2026-11-10', 'to', '2026-11-11'))::text$$);
select t_eq((select concat_ws(',', (v::jsonb -> 'fridges' -> 0 ->> 'max_gap_min'), jsonb_array_length(v::jsonb -> 'fridges' -> 0 -> 'days')::text) from t_out where k = 'kpi'), '60,2',
  'the kitchen / front of house read the KPIs of each fridge');
select t_err(null, 'authenticated', $$select public.fridge_kpi_days(o('fr'), '2026-11-10', '2026-11-11')$$, '42501', 'the inner day function is not for the browser');
select t_rows(:'O', 'authenticated', $$select max_gap_min from public.fridges where max_gap_min = 60$$, 1, 'the gap setting is readable');

-- a removed table lets go of its ratings; a deleted bill takes them along
select t_rows(null, 'service_role', $$update public.dish_ratings set table_id = null where order_line_id = 'd0000000-0000-0000-0000-000000000001'$$, 1, 'a removed table may let go of a rating');
select t_err(null, 'service_role', $$update public.dish_ratings set table_id = o('t2') where order_line_id = 'd0000000-0000-0000-0000-000000000001'$$, '23514', 'but a rating cannot be moved to another table');
delete from public.orders where id = 'c0000000-0000-0000-0000-000000000001';
select t_rows(null, 'service_role', $$select 1 from public.dish_ratings where order_id = 'c0000000-0000-0000-0000-000000000001'$$, 0, 'a deleted bill takes its ratings along');

do $$ begin raise notice 'PASS ALL addons_ratings_fridge_kpi'; end $$;
