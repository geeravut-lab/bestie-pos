-- Fast receiving: short codes, scale layouts, receiving batches with a photo (migration 101).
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
select t_val(null, 'service_role', 'prawn', $$select t_item('กุ้ง', 'g', 280000)$$);
select t_val(null, 'service_role', 'rice', $$select t_item('ข้าว', 'g', 32000)$$);
select t_val(:'O', 'authenticated', 'sup', $$insert into public.suppliers (org_id, store_id, name, scale_layout) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Market', '{"prefix":"20","item_digits":5,"value":"weight","value_digits":5,"decimals":3}') returning id::text$$);
select t_err(:'O', 'authenticated', $$insert into public.suppliers (org_id, store_id, name, scale_layout) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Bad', '{"prefix":"20","item_digits":5,"value":"weight","value_digits":6,"decimals":3}')$$, '23514', 'a scale layout must add up to 12 digits');
select t_rows(:'O', 'authenticated', format($$update public.stock_items set short_code = 'PRW', scale_plu = '123' where id = %L$$, (select v from t_out where k='prawn')), 1, 'a short code and a scale item number');
select t_err(:'O', 'authenticated', format($$update public.stock_items set short_code = 'prw' where id = %L$$, (select v from t_out where k='rice')), '23505', 'a short code is used once per shop (any case)');
select t_val(:'O', 'authenticated', 'pack', format($$insert into public.stock_packs (org_id, store_id, item_id, name, qty) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), %L, 'Sack 5 kg', 5000) returning id::text$$, (select v from t_out where k='rice')));

-- a market run: 2 lines, a tiny PNG photo of the receipt
select t_val(:'O', 'authenticated', 'gr', format($$select public.receive_batch(jsonb_build_object('client_id', '33333333-3333-3333-3333-333333333333', 'store_id', %L, 'supplier_id', %L, 'ai_drafted', true,
  'photo', jsonb_build_object('mime', 'image/png', 'data', encode('\x89504e470d0a1a0a'::bytea || decode(repeat('00', 120), 'hex'), 'base64')),
  'lines', jsonb_build_array(
    jsonb_build_object('item_id', %L, 'quantity', 1500, 'paid', 45000, 'expires_on', (now() + interval '2 days')::date),
    jsonb_build_object('item_id', %L, 'pack_id', %L, 'packs', 2, 'paid', 34000))))::text$$,
  (select v from t_out where k='store'), (select v from t_out where k='sup'), (select v from t_out where k='prawn'), (select v from t_out where k='rice'), (select v from t_out where k='pack')));
do $$ declare r jsonb := (select v::jsonb from t_out where k='gr'); begin
  if r ->> 'number' <> 'GR-000001' or (r ->> 'lines')::int <> 2 or (r ->> 'paid')::bigint <> 79000 then raise exception 'FAIL batch %', r; end if;
  if t_qty((select v from t_out where k='prawn')) <> 1500 or t_qty((select v from t_out where k='rice')) <> 10000 then raise exception 'FAIL goods in'; end if;
  if (select count(*) from public.stock_moves where receipt_id = (r ->> 'id')::uuid) <> 2 then raise exception 'FAIL the moves belong to the batch'; end if;
  if (select supplier_id from public.stock_lots where item_id = (select v::uuid from t_out where k='prawn')) <> (select v::uuid from t_out where k='sup') then raise exception 'FAIL the supplier is on the lot'; end if;
  if (select cost_per_1000 from public.stock_lots where item_id = (select v::uuid from t_out where k='prawn')) <> 30000 then raise exception 'FAIL cost from the total paid'; end if;
  if not (select has_photo and ai_drafted from public.stock_receipts) then raise exception 'FAIL photo and AI flags'; end if;
  raise notice 'PASS a receiving batch books every line with the supplier, the photo and the cost';
end $$;
select t_val(:'O', 'authenticated', 'gr2', format($$select public.receive_batch(jsonb_build_object('client_id', '33333333-3333-3333-3333-333333333333', 'store_id', %L,
  'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 1, 'paid', 1))))::text$$, (select v from t_out where k='store'), (select v from t_out where k='prawn')));
do $$ begin
  if t_qty((select v from t_out where k='prawn')) <> 1500 then raise exception 'FAIL a repeated batch received twice'; end if;
  raise notice 'PASS a repeated batch returns the first answer';
end $$;
select t_val(null, 'service_role', 'gr_id', $$select id::text from public.stock_receipts limit 1$$);
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', format($$select public.stock_receipt_photo(%L)$$, (select v from t_out where k='gr_id')), '42501', 'another business cannot see the receipt photo');
select t_val(:'O', 'authenticated', 'photo', format($$select (public.stock_receipt_photo(%L) ->> 'mime')$$, (select v from t_out where k='gr_id')));
do $$ begin
  if (select v from t_out where k='photo') <> 'image/png' then raise exception 'FAIL the owner sees the photo'; end if;
  raise notice 'PASS the owner sees the photo';
end $$;
select t_err(:'O', 'authenticated', $$select * from public.stock_receipt_photos$$, '42501', 'nobody reads the photo table directly');
select t_err(:'O', 'authenticated', format($$select public.receive_batch(jsonb_build_object('store_id', %L, 'photo', jsonb_build_object('mime', 'image/png', 'data', encode(decode(repeat('00', 200), 'hex'), 'base64')),
  'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 1, 'paid', 1))))$$, (select v from t_out where k='store'), (select v from t_out where k='prawn')), '22023', 'a photo must really be a picture');
select t_err(:'C', 'authenticated', format($$select public.receive_batch(jsonb_build_object('store_id', %L, 'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 1, 'paid', 1))))$$,
  (select v from t_out where k='store'), (select v from t_out where k='prawn')), '42501', 'a cashier cannot receive goods');
update public.stock_receipt_photos set expires_at = now() - interval '1 minute';
select t_rows(null, 'service_role', $$select public.stock_receipt_photos_cleanup()$$, 1, 'the clean-up runs');
do $$ begin
  if exists (select 1 from public.stock_receipt_photos) or not exists (select 1 from public.stock_receipts) then raise exception 'FAIL old photos go, batches stay'; end if;
  raise notice 'PASS old photos are erased, the batch stays';
end $$;
-- templates
select t_rows(:'O', 'authenticated', format($$insert into public.stock_receive_templates (org_id, store_id, name, supplier_id, item_ids) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Morning market', %L, array[%L::uuid])$$,
  (select v from t_out where k='sup'), (select v from t_out where k='prawn')), 1, 'a market-run template');
select t_err(:'C', 'authenticated', $$insert into public.stock_receive_templates (org_id, store_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'x')$$, '42501', 'a cashier cannot make templates');
select 'ALL FAST RECEIVING TESTS PASSED';
