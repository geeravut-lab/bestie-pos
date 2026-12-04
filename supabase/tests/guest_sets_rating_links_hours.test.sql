-- Set parts for guests, rating links per bill, opening hours past midnight (migration 115).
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
update public.stores set plan = 'pro', module_overrides = module_overrides || '{"kiosk": true}'::jsonb where id = o('store');
with x as (insert into public.menu_categories (org_id, store_id, name) values (o('org'), o('store'), '{"th":"อาหาร"}') returning id) insert into t_out select 'cat', id::text from x;
with x as (insert into public.menu_items (org_id, store_id, category_id, name, prices, station)
  values (o('org'), o('store'), o('cat'), '{"th":"ข้าวผัด","en":"Fried rice"}', '{"base": 10000}', 'kitchen') returning id) insert into t_out select 'rice', id::text from x;
with x as (insert into public.menu_items (org_id, store_id, category_id, name, prices, station)
  values (o('org'), o('store'), o('cat'), '{"th":"ชาเย็น","en":"Iced tea"}', '{"base": 4000}', 'bar') returning id) insert into t_out select 'tea', id::text from x;
with x as (insert into public.menu_items (org_id, store_id, category_id, name, prices, station)
  values (o('org'), o('store'), o('cat'), '{"th":"ชุดกลางวัน","en":"Lunch set"}', '{"base": 15000}', 'kitchen') returning id) insert into t_out select 'lunch', id::text from x;
insert into public.menu_set_parts (org_id, store_id, set_item_id, part_item_id, quantity) values
  (o('org'), o('store'), o('lunch'), o('rice'), 1), (o('org'), o('store'), o('lunch'), o('tea'), 2);

-- ══ 1 · set parts on the guest bill ══
with x as (insert into public.dining_tables (org_id, store_id, name) values (o('org'), o('store'), 'T1') returning id) insert into t_out select 'table', id::text from x;
insert into t_out select 'ttok', qr_token from public.dining_tables where id = o('table');
insert into public.orders (id, org_id, store_id, number, business_date, channel, table_id)
values ('a0000000-0000-0000-0000-000000000001', o('org'), o('store'), 'QR001', (now() at time zone 'Asia/Bangkok')::date, 'dine-in', o('table'));
insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, station, status, created_at) values
  (o('org'), o('store'), 'a0000000-0000-0000-0000-000000000001', o('lunch'), '{"th":"ชุดกลางวัน"}', 15000, 2, '[]', 'kitchen', 'new', now() - interval '2 minutes'),
  (o('org'), o('store'), 'a0000000-0000-0000-0000-000000000001', o('rice'), '{"th":"ข้าวผัด"}', 10000, 1, '[]', 'kitchen', 'new', now() - interval '1 minute');
select t_val(null, 'service_role', 'gb', $$select public.guest_bill((select v from t_out where k='ttok'))::text$$);
select t_eq((select jsonb_array_length(v::jsonb -> 'lines')::text from t_out where k = 'gb'), '2', 'the table bill has both lines');
select t_eq((select (v::jsonb -> 'lines' -> 0 -> 'parts')::text from t_out where k = 'gb'),
  '[{"name": {"en": "Fried rice", "th": "ข้าวผัด"}, "quantity": 1}, {"name": {"en": "Iced tea", "th": "ชาเย็น"}, "quantity": 2}]',
  'a set line carries its dishes (name and quantity per set, no station, no price)');
select t_eq((select (v::jsonb -> 'lines' -> 1 -> 'parts')::text from t_out where k = 'gb'), '[]', 'an ordinary dish has no parts');
select t_err(:'C', 'authenticated', $$select public.guest_bill('x')$$, '42501', 'the guest bill stays for the service role only');
select t_eq(public.guest_line_parts('null'::jsonb)::text, '[]', 'no snapshot = no parts');

-- ══ 2 · rating links ══
select t_val(:'O', 'authenticated', 'k', $$select public.save_kiosk(jsonb_build_object('store_id', o('store'), 'name', 'Kiosk 1'))::text$$);
insert into t_out select 'ktok', (select v::jsonb ->> 'token' from t_out where k = 'k');
select t_val(:'O', 'authenticated', 'k2', $$select public.save_kiosk(jsonb_build_object('store_id', o('store'), 'name', 'Kiosk 2'))::text$$);
insert into t_out select 'ktok2', (select v::jsonb ->> 'token' from t_out where k = 'k2');
select t_val(null, 'service_role', 'ko', $$select public.guest_place_order(jsonb_build_object('token', (select v from t_out where k='ktok'), 'client_id', '11111111-1111-4111-8111-111111111111',
  'lines', jsonb_build_array(jsonb_build_object('item_id', o('lunch'), 'quantity', 1), jsonb_build_object('item_id', o('rice'), 'quantity', 1))))::text$$);
insert into t_out select 'kord', (select v::jsonb ->> 'order_id' from t_out where k = 'ko');

-- what the kiosk page may learn about the order it placed
select t_val(null, 'service_role', 'st1', $$select public.guest_order_status((select v from t_out where k='ktok'), o('kord'))::text$$);
select t_eq((select concat_ws(',', v::jsonb ->> 'number', v::jsonb ->> 'status', v::jsonb ->> 'rate', jsonb_array_length(v::jsonb -> 'lines')) from t_out where k = 'st1'),
  'KS001,open,false,2', 'the kiosk sees its own order: KS001, waiting for payment, nothing to rate yet');
select t_eq((select max(jsonb_array_length(l -> 'parts'))::text from t_out, jsonb_array_elements(v::jsonb -> 'lines') l where k = 'st1'), '2', 'the kiosk order shows the set''s dishes too');
select t_eq(public.guest_order_status((select v from t_out where k='ktok2'), o('kord'))::text, null, 'another kiosk cannot see that order');
select t_eq(public.guest_order_status((select v from t_out where k='ttok'), 'a0000000-0000-0000-0000-000000000001')::text, null, 'a table page has no order status (it has its own bill)');
select t_eq(public.guest_order_status((select v from t_out where k='ktok'), gen_random_uuid())::text, null, 'an unknown order says nothing');
select t_err(null, 'service_role', $$select public.guest_order_rate_link((select v from t_out where k='ktok'), o('kord'))$$, '55000', 'no rating link before the bill is paid');
select t_err(null, 'service_role', $$select public.guest_order_rate_link((select v from t_out where k='ktok2'), o('kord'))$$, 'P0002', 'another kiosk cannot make a link for it');
select t_err(:'C', 'authenticated', $$select public.guest_order_status('x', gen_random_uuid())$$, '42501', 'the order status is for the service role only');

-- the cashier takes payment
update public.order_lines set status = 'sent', sent_at = now() where order_id = o('kord');
update public.orders set status = 'paid', closed_at = now() - interval '1 hour' where id = o('kord');
select t_val(null, 'service_role', 'st2', $$select public.guest_order_status((select v from t_out where k='ktok'), o('kord'))::text$$);
select t_eq((select concat_ws(',', v::jsonb ->> 'status', v::jsonb ->> 'rate') from t_out where k = 'st2'), 'paid,true', 'paid: the page may offer a rating link');
select t_val(null, 'service_role', 'lk', $$select public.guest_order_rate_link((select v from t_out where k='ktok'), o('kord'))::text$$);
insert into t_out select 'rtok', (select v::jsonb ->> 'token' from t_out where k = 'lk');
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'rtok' and v ~ '^[0-9a-f]{32}$'$$, 1, 'the link is a random 32-character token');
select t_rows(null, 'service_role', $$select 1 from public.bill_rating_links where order_id = o('kord') and made_by = 'guest'
  and token_hash = encode(sha256(convert_to((select v from t_out where k='rtok'), 'utf8')), 'hex')
  and expires_at = (select closed_at from public.orders where id = o('kord')) + interval '24 hours'$$, 1, 'only its hash is stored, valid until 24 hours after payment');
select t_rows(null, 'service_role', $$select 1 from public.bill_rating_links where token_hash = (select v from t_out where k='rtok')$$, 0, 'the token itself is not stored');
select t_err(:'O', 'authenticated', $$select 1 from public.bill_rating_links$$, '42501', 'staff cannot read the link table');

-- the rating page
select t_val(null, 'service_role', 'rl', $$select public.guest_rate_link_lines((select v from t_out where k='rtok'))::text$$);
select t_eq((select concat_ws(',', v::jsonb ->> 'enabled', v::jsonb ->> 'expired', v::jsonb ->> 'store_name', v::jsonb ->> 'number', jsonb_array_length(v::jsonb -> 'lines')) from t_out where k = 'rl'),
  'true,false,Acme,KS001,2', 'the page lists the bill''s two dishes');
select t_eq((select max(jsonb_array_length(l -> 'parts'))::text from t_out, jsonb_array_elements(v::jsonb -> 'lines') l where k = 'rl'), '2', 'and the set''s dishes under it');
select t_eq(public.guest_rate_link_lines('00000000000000000000000000000000')::text, null, 'an unknown link says nothing');
insert into t_out select 'lset', (select id::text from public.order_lines where order_id = o('kord') and item_id = o('lunch'));
insert into t_out select 'lrice', (select id::text from public.order_lines where order_id = o('kord') and item_id = o('rice'));
insert into t_out select 'ltable', (select id::text from public.order_lines where order_id = 'a0000000-0000-0000-0000-000000000001' and item_id = o('rice'));
select t_err(null, 'service_role', $$select public.guest_rate_link_dishes((select v from t_out where k='rtok'), jsonb_build_object('ratings', jsonb_build_array(jsonb_build_object('line_id', o('lset'), 'rating', 6))))$$, '22023', 'six stars is refused');
select t_err(null, 'service_role', $$select public.guest_rate_link_dishes('00000000000000000000000000000000', jsonb_build_object('ratings', jsonb_build_array(jsonb_build_object('line_id', o('lset'), 'rating', 5))))$$, 'P0002', 'an unknown link cannot rate');
select t_val(null, 'service_role', 'r1', $$select public.guest_rate_link_dishes((select v from t_out where k='rtok'), jsonb_build_object('ratings', jsonb_build_array(
  jsonb_build_object('line_id', o('lset'), 'rating', 5, 'comment', 'great set'), jsonb_build_object('line_id', o('ltable'), 'rating', 1))))::text$$);
select t_eq((select concat_ws(',', v::jsonb ->> 'saved', v::jsonb ->> 'skipped') from t_out where k = 'r1'), '1,1', 'the set is rated; a dish of another bill is skipped');
select t_rows(null, 'service_role', $$select 1 from public.dish_ratings where order_line_id = o('lset') and rating = 5 and comment = 'great set' and source = 'guest' and table_id is null and item_id = o('lunch')$$, 1,
  'the rating is an ordinary guest rating of that dish (a kiosk bill has no table)');
select t_val(null, 'service_role', 'r2', $$select public.guest_rate_link_dishes((select v from t_out where k='rtok'), jsonb_build_object('ratings', jsonb_build_array(jsonb_build_object('line_id', o('lset'), 'rating', 1))))::text$$);
select t_eq((select concat_ws(',', v::jsonb ->> 'saved', v::jsonb ->> 'skipped') from t_out where k = 'r2'), '0,1', 'a dish is rated once (a second try is skipped, not an error)');
select t_eq((select l ->> 'rated' from jsonb_array_elements(public.guest_rate_link_lines((select v from t_out where k='rtok')) -> 'lines') l where (l ->> 'id')::uuid = o('lset')), 'true', 'the page marks the set as rated');
select t_err(null, 'service_role', $$select public.guest_rate_dishes((select v from t_out where k='ktok'), jsonb_build_object('ratings', jsonb_build_array(jsonb_build_object('line_id', o('lrice'), 'rating', 4))))$$, '0A000',
  'the kiosk page itself still cannot rate (a shared screen): only the link can');

-- staff on the receipt screen
select t_val(:'C', 'authenticated', 'slk', $$select public.create_rating_link(jsonb_build_object('order_id', o('kord')))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.bill_rating_links where order_id = o('kord') and made_by = 'staff'$$, 1, 'a cashier makes a link for the guest');
select t_val(:'O', 'authenticated', 'plk', $$select public.create_rating_link(jsonb_build_object('order_id', o('kord'), 'printed', true))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.bill_rating_links where order_id = o('kord') and made_by = 'receipt'$$, 1, 'a printed receipt''s link is marked as such');
select t_err(:'X', 'authenticated', $$select public.create_rating_link(jsonb_build_object('order_id', o('kord')))$$, '42501', 'another business cannot');
select t_err(:'C', 'authenticated', $$select public.create_rating_link(jsonb_build_object('order_id', 'a0000000-0000-0000-0000-000000000001'))$$, '55000', 'an open bill has no link');
select t_err(:'C', 'authenticated', $$select public.create_rating_link('{}'::jsonb)$$, '22023', 'a bill is needed');
select t_err(:'C', 'authenticated', $$select public.rating_link_mint(o('kord'), 'staff')$$, '42501', 'nobody mints a link directly');

-- at most 20 links per bill
insert into public.bill_rating_links (token_hash, org_id, store_id, order_id, made_by, expires_at)
select encode(sha256(convert_to('filler' || g, 'utf8')), 'hex'), o('org'), o('store'), o('kord'), 'staff', now() + interval '1 hour' from generate_series(1, 17) g;
select t_err(:'C', 'authenticated', $$select public.create_rating_link(jsonb_build_object('order_id', o('kord')))$$, '54000', 'the 21st link of a bill is refused');
delete from public.bill_rating_links where token_hash in (select encode(sha256(convert_to('filler' || g, 'utf8')), 'hex') from generate_series(1, 17) g);

-- the shop switches guest stars off
insert into public.dish_rating_settings (store_id, org_id, guest_on) values (o('store'), o('org'), false);
select t_err(:'C', 'authenticated', $$select public.create_rating_link(jsonb_build_object('order_id', o('kord')))$$, '0A000', 'no links while guest stars are off');
select t_eq((select (public.guest_rate_link_lines((select v from t_out where k='rtok')) ->> 'enabled')), 'false', 'an existing link shows nothing to rate');
select t_err(null, 'service_role', $$select public.guest_rate_link_dishes((select v from t_out where k='rtok'), jsonb_build_object('ratings', jsonb_build_array(jsonb_build_object('line_id', o('lrice'), 'rating', 4))))$$, '0A000', 'and cannot rate');
select t_eq((select (public.guest_order_status((select v from t_out where k='ktok'), o('kord')) ->> 'rate')), 'false', 'the kiosk page offers no link');
update public.dish_rating_settings set guest_on = true where store_id = o('store');

-- 24 hours after payment the link is over
update public.bill_rating_links set expires_at = now() - interval '1 minute' where token_hash = encode(sha256(convert_to((select v from t_out where k='rtok'), 'utf8')), 'hex');
select t_eq((select concat_ws(',', x ->> 'enabled', x ->> 'expired') from (select public.guest_rate_link_lines((select v from t_out where k='rtok')) as x) y), 'false,true', 'an expired link says so');
select t_err(null, 'service_role', $$select public.guest_rate_link_dishes((select v from t_out where k='rtok'), jsonb_build_object('ratings', jsonb_build_array(jsonb_build_object('line_id', o('lrice'), 'rating', 4))))$$, '55000', 'an expired link cannot rate');
update public.orders set closed_at = now() - interval '25 hours' where id = o('kord');
select t_err(:'C', 'authenticated', $$select public.create_rating_link(jsonb_build_object('order_id', o('kord')))$$, '55000', 'no new link for a bill paid more than 24 hours ago');
select t_eq((select (public.guest_order_status((select v from t_out where k='ktok'), o('kord')) ->> 'rate')), 'false', 'nor on the kiosk page');

-- the receipt QR switch
select t_eq(((public.dish_rating_rule(o('ostore'))).receipt_qr)::text, 'false', 'a shop that never saved a rule prints no rating QR');
select t_err(:'C', 'authenticated', $$select public.set_rating_receipt_qr(jsonb_build_object('store_id', o('store'), 'on', true))$$, '42501', 'a cashier cannot switch the receipt QR');
select t_err(:'O', 'authenticated', $$select public.set_rating_receipt_qr(jsonb_build_object('store_id', o('store'), 'on', 'yes'))$$, '22023', 'on must be a boolean');
select t_rows(:'O', 'authenticated', $$select public.set_rating_receipt_qr(jsonb_build_object('store_id', o('store'), 'on', true))$$, 1, 'the owner switches it on');
select t_rows(null, 'service_role', $$select 1 from public.dish_rating_settings where store_id = o('store') and receipt_qr and guest_on$$, 1, 'saved, the other rules untouched');
select t_rows(null, 'service_role', $$select 1 from public.audit_log where entity = 'dish_rating_settings' and (detail ->> 'receipt_qr') = 'true'$$, 1, 'and audited');
select t_rows(:'C', 'authenticated', $$select 1 from public.dish_rating_settings where receipt_qr$$, 1, 'the till may read the switch');

-- ══ 3 · opening hours past midnight ══
-- D = three days ago: a receipt at 18:00, one at 01:30 the next morning, one at 03:00 the next morning
create or replace function t_receipt(at timestamptz, net int) returns void language plpgsql as $f$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.orders (id, org_id, store_id, number, business_date, channel, status, created_at)
  values (v_id, o('org'), o('store'), 'H' || lpad((select count(*) + 1 from public.receipts)::text, 3, '0'), (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open', at);
  insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
  values (o('org'), o('store'), v_id, 'Z-' || lpad((select count(*) + 1 from public.receipts)::text, 6, '0'), 'Acme', '00000', false, 0, 0, 'inclusive', net, 0, 0, net, net, net, at);
end $f$;
insert into t_out values ('D', ((now() at time zone 'Asia/Bangkok')::date - 3)::text);
select t_receipt(((select v::date from t_out where k='D') + time '18:00') at time zone 'Asia/Bangkok', 10000);
select t_receipt(((select v::date from t_out where k='D') + 1 + time '01:30') at time zone 'Asia/Bangkok', 20000);
select t_receipt(((select v::date from t_out where k='D') + 1 + time '03:00') at time zone 'Asia/Bangkok', 40000);
create or replace function t_hist() returns jsonb language sql as $$
  select public.labour_history(jsonb_build_object('store_id', o('store'), 'week_start', ((now() at time zone 'Asia/Bangkok')::date + 7), 'weeks', 4)) $$;
grant execute on function t_hist() to authenticated;
create or replace function t_hours(k text) returns text language sql as $$
  select string_agg((x ->> 'd') || '@' || (x ->> 'h') || '=' || (x ->> 'sales'), ' ' order by x ->> 'd', (x ->> 'h')::int)
    from t_out, jsonb_array_elements(v::jsonb -> 'hours') x where t_out.k = t_hours.k $$;
select t_val(:'O', 'authenticated', 'h0', $$select t_hist()::text$$);
select t_eq((select v::jsonb ->> 'shift' from t_out where k = 'h0'), '0', 'closing by 22:00: no shift');
select t_eq(t_hours('h0'),
  (select v from t_out where k='D') || '@18=10000 ' || ((select v::date from t_out where k='D') + 1)::text || '@1=20000 ' || ((select v::date from t_out where k='D') + 1)::text || '@3=40000',
  'closing by 22:00: clock hours, as before');

select t_err(:'O', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', o('store'), 'open_hour', 17, 'close_hour', 31))$$, '22023', 'closing later than 06:00 the next morning is refused');
select t_err(:'O', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', o('store'), 'open_hour', 1, 'close_hour', 26))$$, '22023', 'a business day is at most 24 hours');
select t_err(:'O', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', o('store'), 'open_hour', 17, 'close_hour', 17))$$, '22023', 'closing must come after opening');
select t_rows(:'O', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', o('store'), 'open_hour', 17, 'close_hour', 26))$$, 1, 'open 17:00, close 02:00 the next morning');
select t_val(:'O', 'authenticated', 'h1', $$select t_hist()::text$$);
select t_eq((select v::jsonb ->> 'shift' from t_out where k = 'h1'), '2', 'closing at 02:00 shifts the business day by two hours');
select t_eq(t_hours('h1'),
  (select v from t_out where k='D') || '@18=10000 ' || (select v from t_out where k='D') || '@25=20000 ' || ((select v::date from t_out where k='D') + 1)::text || '@3=40000',
  '01:30 belongs to the business day that opened the night before (hour 25); 03:00 is the next day');
select t_eq((select string_agg((x ->> 'd') || '=' || (x ->> 'sales') || '/' || (x ->> 'bills'), ' ' order by x ->> 'd') from t_out, jsonb_array_elements(v::jsonb -> 'days') x where k = 'h1'),
  (select v from t_out where k='D') || '=30000/2 ' || ((select v::date from t_out where k='D') + 1)::text || '=40000/1', 'the day totals follow the business day too');
select t_rows(:'O', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', o('store'), 'open_hour', 6, 'close_hour', 30))$$, 1, 'a 24-hour business day 06:00–06:00 is allowed');

do $$ begin raise notice 'PASS ALL guest_sets_rating_links_hours'; end $$;
