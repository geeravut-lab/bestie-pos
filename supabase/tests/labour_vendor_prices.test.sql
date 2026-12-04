-- Staff scheduling from the sales forecast, supplier price comparison and quotes (migration 111).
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
create or replace function t_is(key_ text, path text[], expected text, label text) returns void language plpgsql as $$
declare got text;
begin
  select (v::jsonb) #>> path into got from t_out where k = key_;
  if got is distinct from expected then raise exception 'FAIL % — expected %, got %', label, expected, got; end if;
  raise notice 'PASS %', label;
end $$;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000b2', 'viewer@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Acme Co','Acme','restaurant')$$, 1, 'owner creates a restaurant');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other','Other','cafe')$$, 1, 'a second org exists');
select t_val(null, 'service_role', 'org', $$select id::text from public.orgs where name = 'Acme Co'$$);
select t_val(null, 'service_role', 'store', $$select id::text from public.stores where name = 'Acme'$$);
select t_val(null, 'service_role', 'other_store', $$select id::text from public.stores where name = 'Other'$$);
select t_val(null, 'service_role', 'viewer_role', $$insert into public.roles (org_id, name, permissions) values ((select v::uuid from t_out where k='org'), 'Viewer', array['report.view','stock.view']) returning id::text$$);
insert into public.staff (org_id, user_id, display_name, role_id) values
  ((select v::uuid from t_out where k='org'), '00000000-0000-0000-0000-0000000000b2', 'Viewer', (select v::uuid from t_out where k='viewer_role'));
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, '00000000-0000-0000-0000-0000000000d4', 'Cashier', r.id from public.orgs o join public.roles r on r.org_id = o.id and r.built_in = 'cashier' where o.name = 'Acme Co';
select t_val(null, 'service_role', 'waiter_role', $$select id::text from public.roles where org_id = (select v::uuid from t_out where k='org') and built_in = 'waiter'$$);
select t_val(null, 'service_role', 'other_role', $$select id::text from public.roles where org_id <> (select v::uuid from t_out where k='org') and built_in = 'waiter'$$);
\set O '00000000-0000-0000-0000-0000000000a1'
\set V '00000000-0000-0000-0000-0000000000b2'
\set C '00000000-0000-0000-0000-0000000000d4'

-- ══ schedule by sales ══
select t_err(:'V', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', (select v from t_out where k='store'), 'weeks', 2))$$, '42501', 'report.view alone cannot change the staffing settings');
select t_err(:'C', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', (select v from t_out where k='store'), 'weeks', 2))$$, '42501', 'a cashier cannot either');
select t_rows(:'O', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', (select v from t_out where k='store'), 'weeks', 2, 'open_hour', 9, 'close_hour', 21, 'closed_days', jsonb_build_array(1), 'min_shift_hours', 3, 'max_shift_hours', 6))$$, 1, 'the owner sets 2 weeks, 09:00–21:00, closed on Mondays, shifts of 3–6 hours');
select t_rows(:'V', 'authenticated', $$select 1 from public.store_labour_settings where weeks = 2 and open_hour = 9 and close_hour = 21 and closed_days = '{1}' and min_shift_hours = 3 and max_shift_hours = 6$$, 1, 'report.view reads them');
select t_rows(:'C', 'authenticated', $$select 1 from public.store_labour_settings$$, 0, 'a cashier does not');
select t_err(:'O', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', (select v from t_out where k='store'), 'open_hour', 22, 'close_hour', 10))$$, '22023', 'closing before opening is refused');
select t_err(:'O', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', (select v from t_out where k='store'), 'min_shift_hours', 9, 'max_shift_hours', 4))$$, '22023', 'a shortest shift longer than the longest is refused');
select t_err(:'O', 'authenticated', $$select public.save_labour_settings(jsonb_build_object('store_id', (select v from t_out where k='store'), 'closed_days', jsonb_build_array(9)))$$, '22023', 'a weekday outside 1–7 is refused');

select t_err(:'V', 'authenticated', $$select public.save_staffing_rule(jsonb_build_object('store_id', (select v from t_out where k='store'), 'role_id', (select v from t_out where k='waiter_role'), 'bills_per_person', 8))$$, '42501', 'report.view cannot write a staffing rule');
select t_val(:'O', 'authenticated', 'rule', $$select public.save_staffing_rule(jsonb_build_object('store_id', (select v from t_out where k='store'), 'role_id', (select v from t_out where k='waiter_role'), 'bills_per_person', 8, 'min_people', 1, 'max_people', 4, 'hourly_cost', 6000))::text$$);
select t_rows(:'O', 'authenticated', $$select public.save_staffing_rule(jsonb_build_object('store_id', (select v from t_out where k='store'), 'role_id', (select v from t_out where k='waiter_role'), 'bills_per_person', 10, 'min_people', 1, 'hourly_cost', 6500))$$, 1, 'saving the same role again updates its rule');
select t_rows(:'V', 'authenticated', $$select 1 from public.staffing_rules where id = (select v::uuid from t_out where k='rule') and bills_per_person = 10 and max_people is null and hourly_cost = 6500$$, 1, 'one rule per role, the newest values');
select t_err(:'O', 'authenticated', $$select public.save_staffing_rule(jsonb_build_object('store_id', (select v from t_out where k='store'), 'role_id', (select v from t_out where k='other_role'), 'bills_per_person', 8))$$, '22023', 'a role of another business is refused');
select t_err(:'O', 'authenticated', $$select public.save_staffing_rule(jsonb_build_object('store_id', (select v from t_out where k='store'), 'role_id', (select v from t_out where k='waiter_role'), 'min_people', 3, 'max_people', 2))$$, '22023', 'a maximum below the minimum is refused');
select t_rows(:'C', 'authenticated', $$select 1 from public.staffing_rules$$, 0, 'a cashier cannot read the rules');
select t_rows(null, 'service_role', $$select 1 from public.audit_log where entity = 'staffing_rules'$$, 2, 'each rule change is audited');

-- receipts: two at 12:xx three days ago, one at 19:xx ten days ago, one 20 days ago (outside 2 weeks) and one today (an unfinished day)
create or replace function t_rcpt(n integer, at timestamptz, net bigint) returns void language plpgsql as $f$
declare oid uuid := gen_random_uuid();
begin
  insert into public.orders (id, org_id, store_id, number, business_date, channel, status) values (oid, (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Z' || lpad(n::text, 3, '0'), (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open');
  insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
  values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), oid, 'Z-' || lpad(n::text, 6, '0'), 'Acme', '00000', false, 0, 0, 'inclusive', net, 0, 0, net, net, net, at);
end $f$;
create or replace function t_bkk(days_ago integer, hh integer, mm integer) returns timestamptz language sql as $f$
  select ((((now() at time zone 'Asia/Bangkok')::date - days_ago) + make_time(hh, mm, 0))::timestamp at time zone 'Asia/Bangkok') $f$;
select t_rcpt(1, t_bkk(3, 12, 10), 40000);
select t_rcpt(2, t_bkk(3, 12, 50), 60000);
select t_rcpt(3, t_bkk(10, 19, 15), 30000);
select t_rcpt(4, t_bkk(20, 12, 0), 99900);
-- (a minute ago, but never before today's Bangkok midnight: just after midnight "a minute ago" would be yesterday)
select t_rcpt(5, greatest(now() - interval '1 minute', t_bkk(0, 0, 0)), 77700);
select t_err(:'C', 'authenticated', $$select public.labour_history(jsonb_build_object('store_id', (select v from t_out where k='store'), 'week_start', ((now() at time zone 'Asia/Bangkok')::date + 1)))$$, '42501', 'a cashier cannot read the sales history');
select t_err(:'V', 'authenticated', $$select public.labour_history(jsonb_build_object('store_id', (select v from t_out where k='other_store'), 'week_start', ((now() at time zone 'Asia/Bangkok')::date + 1)))$$, '42501', 'nor anybody another business''s');
select t_val(:'V', 'authenticated', 'hist', $$select public.labour_history(jsonb_build_object('store_id', (select v from t_out where k='store'), 'week_start', ((now() at time zone 'Asia/Bangkok')::date + 1)))::text$$);
select t_is('hist', '{weeks}', '2', 'the window is the shop''s 2 weeks');
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'hist' and jsonb_array_length(v::jsonb -> 'days') = 2 and jsonb_array_length(v::jsonb -> 'hours') = 2$$, 1, 'two days with sales: 20 days ago and today are left out');
select t_rows(null, 'service_role', $$select 1 from t_out o, jsonb_array_elements(o.v::jsonb -> 'hours') e where o.k = 'hist' and (e ->> 'd')::date = (now() at time zone 'Asia/Bangkok')::date - 3 and (e ->> 'h') = '12' and (e ->> 'sales') = '100000' and (e ->> 'bills') = '2'$$, 1, 'three days ago 12:00–13:00: 1,000.00 before VAT, 2 bills (Bangkok clock)');
select t_rows(null, 'service_role', $$select 1 from t_out o, jsonb_array_elements(o.v::jsonb -> 'days') e where o.k = 'hist' and (e ->> 'd')::date = (now() at time zone 'Asia/Bangkok')::date - 10 and (e ->> 'sales') = '30000' and (e ->> 'dow')::integer = extract(isodow from (now() at time zone 'Asia/Bangkok')::date - 10)::integer$$, 1, 'ten days ago with its weekday');
select t_val(:'O', 'authenticated', 'hist4', $$select public.labour_history(jsonb_build_object('store_id', (select v from t_out where k='store'), 'week_start', ((now() at time zone 'Asia/Bangkok')::date + 1), 'weeks', 4))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'hist4' and jsonb_array_length(v::jsonb -> 'days') = 3$$, 1, 'asking for 4 weeks reaches 20 days back');

-- the suggested plan is saved through the existing planned shifts (staff.manage)
select t_err(:'V', 'authenticated', $$select public.save_planned_shift(jsonb_build_object('store_id', (select v from t_out where k='store'), 'staff_id', (select id from public.staff where display_name = 'Cashier'), 'starts_at', now() + interval '1 day', 'ends_at', now() + interval '1 day 4 hours'))$$, '42501', 'report.view cannot save a shift of the plan');
select t_rows(:'O', 'authenticated', $$select public.save_planned_shift(jsonb_build_object('store_id', (select v from t_out where k='store'), 'staff_id', (select id from public.staff where display_name = 'Cashier'), 'starts_at', now() + interval '1 day', 'ends_at', now() + interval '1 day 4 hours'))$$, 1, 'the owner saves a block of the suggested plan');
select t_rows(:'O', 'authenticated', $$select public.delete_staffing_rule((select v::uuid from t_out where k='rule'))$$, 1, 'and removes a rule');
select t_rows(:'O', 'authenticated', $$select 1 from public.staffing_rules$$, 0, 'it is gone');

-- ══ supplier prices ══
select t_val(null, 'service_role', 'flour', $$insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"แป้ง","en":"Flour"}', 'g', 4000) returning id::text$$);
select t_val(null, 'service_role', 'eggs', $$insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"ไข่"}', 'pcs', 400000) returning id::text$$);
select t_val(null, 'service_role', 'sugar', $$insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"น้ำตาล"}', 'g', 3000) returning id::text$$);
select t_val(null, 'service_role', 'bag', $$insert into public.stock_packs (org_id, store_id, item_id, name, qty) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='flour'), 'bag 1 kg', 1000) returning id::text$$);
select t_val(null, 'service_role', 'supA', $$insert into public.suppliers (org_id, store_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'A Mill') returning id::text$$);
select t_val(null, 'service_role', 'supB', $$insert into public.suppliers (org_id, store_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'B Market') returning id::text$$);
select t_val(null, 'service_role', 'supC', $$insert into public.suppliers (org_id, store_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'C Wholesale') returning id::text$$);
select t_val(null, 'service_role', 'supX', $$insert into public.suppliers (org_id, store_id, name) values ((select org_id from public.stores where id = (select v::uuid from t_out where k='other_store')), (select v::uuid from t_out where k='other_store'), 'Elsewhere') returning id::text$$);

-- deliveries: A sends 2 bags for 80.00 (40.00 / kg) then 1 kg for 44.00; B sends 500 g for 15.00 (30.00 / kg); C delivers sugar against an order
select t_rows(:'O', 'authenticated', $$select public.receive_stock(jsonb_build_object('item_id', (select v from t_out where k='flour'), 'pack_id', (select v from t_out where k='bag'), 'packs', 2, 'paid', 8000, 'supplier_id', (select v from t_out where k='supA')))$$, 1, 'two bags from A');
select t_rows(null, 'service_role', $$select 1 from public.stock_moves where item_id = (select v::uuid from t_out where k='flour') and qty_delta = 2000 and cost_per_1000 = 4000$$, 1, 'the bags became 2,000 g at 40.00 per kg');
select t_rows(:'O', 'authenticated', $$select public.receive_stock(jsonb_build_object('item_id', (select v from t_out where k='flour'), 'quantity', 500, 'paid', 1500, 'supplier_id', (select v from t_out where k='supB')))$$, 1, '500 g from B');
select t_rows(:'O', 'authenticated', $$select public.receive_stock(jsonb_build_object('item_id', (select v from t_out where k='flour'), 'quantity', 1000, 'paid', 4400, 'supplier_id', (select v from t_out where k='supA')))$$, 1, '1 kg more from A, dearer');
select t_val(null, 'service_role', 'po', $$insert into public.purchase_orders (org_id, store_id, supplier_id, number, status) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='supC'), 'PO-0001', 'sent') returning id::text$$);
select t_val(null, 'service_role', 'pol', $$insert into public.purchase_order_lines (org_id, store_id, po_id, item_id, qty_ordered, cost_per_1000) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='po'), (select v::uuid from t_out where k='sugar'), 1000, 3800) returning id::text$$);
select t_rows(:'O', 'authenticated', $$select public.receive_purchase_order(jsonb_build_object('po_id', (select v from t_out where k='po'), 'lines', jsonb_build_array(jsonb_build_object('line_id', (select v from t_out where k='pol'), 'quantity', 1000))))$$, 1, 'the sugar order arrives');

-- quotes: normalised to 1,000 base units like a delivery
select t_err(:'V', 'authenticated', $$select public.save_supplier_quote(jsonb_build_object('item_id', (select v from t_out where k='flour'), 'supplier_id', (select v from t_out where k='supA'), 'pack_id', (select v from t_out where k='bag'), 'price', 3500))$$, '42501', 'stock.view cannot enter a quote');
select t_err(:'C', 'authenticated', $$select public.save_supplier_quote(jsonb_build_object('item_id', (select v from t_out where k='flour'), 'supplier_id', (select v from t_out where k='supA'), 'pack_id', (select v from t_out where k='bag'), 'price', 3500))$$, '42501', 'nor a cashier');
select t_err(:'O', 'authenticated', $$select public.save_supplier_quote(jsonb_build_object('item_id', (select v from t_out where k='flour'), 'supplier_id', (select v from t_out where k='supX'), 'quantity', 1000, 'price', 3500))$$, '22023', 'a supplier of another shop is refused');
select t_err(:'O', 'authenticated', $$select public.save_supplier_quote(jsonb_build_object('item_id', (select v from t_out where k='flour'), 'supplier_id', (select v from t_out where k='supA'), 'quantity', 1000, 'price', 3500, 'valid_from', '2026-12-10', 'valid_to', '2026-12-01'))$$, '22023', 'a quote that ends before it starts is refused');
select t_val(:'O', 'authenticated', 'qA', $$select public.save_supplier_quote(jsonb_build_object('item_id', (select v from t_out where k='flour'), 'supplier_id', (select v from t_out where k='supA'), 'pack_id', (select v from t_out where k='bag'), 'price', 3500))::text$$);
select t_rows(:'V', 'authenticated', $$select 1 from public.supplier_quotes where id = (select v::uuid from t_out where k='qA') and per_qty = 1000 and cost_per_1000 = 3500$$, 1, 'a bag of 1 kg for 35.00 is 35.00 per kg');
select t_val(:'O', 'authenticated', 'qEggs', $$select public.save_supplier_quote(jsonb_build_object('item_id', (select v from t_out where k='eggs'), 'supplier_id', (select v from t_out where k='supC'), 'quantity', 30, 'price', 12500))::text$$);
select t_rows(:'V', 'authenticated', $$select 1 from public.supplier_quotes where id = (select v::uuid from t_out where k='qEggs') and cost_per_1000 = 416667$$, 1, 'a tray of 30 eggs for 125.00 is 4.16667 a piece (half up per 1,000)');
select t_val(:'O', 'authenticated', 'qOld', $$select public.save_supplier_quote(jsonb_build_object('item_id', (select v from t_out where k='flour'), 'supplier_id', (select v from t_out where k='supB'), 'quantity', 1000, 'price', 2000, 'valid_from', '2026-01-01', 'valid_to', '2026-01-31'))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.audit_log where entity = 'supplier_quotes'$$, 3, 'every quote is audited');

-- the comparison
select t_err(:'C', 'authenticated', $$select public.vendor_price_compare(jsonb_build_object('store_id', (select v from t_out where k='store')))$$, '42501', 'a cashier cannot compare prices');
select t_val(:'V', 'authenticated', 'cmp', $$select public.vendor_price_compare(jsonb_build_object('store_id', (select v from t_out where k='store')))::text$$);
select t_is('cmp', '{days}', '90', 'the period is 90 days by default');
select t_is('cmp', '{tolerance_bps}', '500', 'and the tolerance 5 %');
do $$
declare f jsonb; a jsonb; b jsonb; e jsonb; s jsonb;
begin
  select x into f from t_out o, jsonb_array_elements(o.v::jsonb -> 'items') x where o.k = 'cmp' and x ->> 'item_id' = (select v from t_out where k = 'flour');
  if f is null then raise exception 'FAIL flour missing'; end if;
  select x into a from jsonb_array_elements(f -> 'suppliers') x where x ->> 'supplier_id' = (select v from t_out where k = 'supA');
  select x into b from jsonb_array_elements(f -> 'suppliers') x where x ->> 'supplier_id' = (select v from t_out where k = 'supB');
  if (a ->> 'deliveries')::int <> 2 or (a ->> 'qty')::bigint <> 3000 or (a ->> 'last_cost')::bigint <> 4400 or (a ->> 'first_cost')::bigint <> 4000
     or (a ->> 'min_cost')::bigint <> 4000 or (a ->> 'avg_cost')::bigint <> 4133 or (a ->> 'trend_bps')::int <> 1000 then
    raise exception 'FAIL supplier A figures %', a;
  end if;
  raise notice 'PASS A: 2 deliveries, last 44.00, lowest 40.00, average 41.33 per kg by quantity, +10 %% over the period';
  if (b ->> 'last_cost')::bigint <> 3000 or (b ->> 'deliveries')::int <> 1 or b ->> 'trend_bps' is not null or b -> 'quote' <> 'null'::jsonb then raise exception 'FAIL supplier B %', b; end if;
  raise notice 'PASS B: one delivery at 30.00 per kg, no trend, its January quote has expired';
  if f ->> 'cheapest_supplier_id' <> (select v from t_out where k = 'supB') or (f ->> 'cheapest_cost')::bigint <> 3000 then raise exception 'FAIL cheapest %', f; end if;
  raise notice 'PASS the cheapest current supplier is B';
  if (f ->> 'saving')::bigint <> 3400 or (f ->> 'bought_qty')::bigint <> 3500 or (f ->> 'spent')::bigint <> 13900 then raise exception 'FAIL saving %', f; end if;
  raise notice 'PASS buying the 3.5 kg at B''s price would have saved 34.00 of the 139.00 spent';
  if (a #>> '{quote,cost_per_1000}')::bigint <> 3500 or (a ->> 'above_quote_bps')::int <> 2571 or (a ->> 'quote_beaten_by')::bigint <> 3000 then raise exception 'FAIL quote flags %', a; end if;
  raise notice 'PASS A delivered 25.71 %% above its quote, and B delivered below it';
  select x into s from t_out o, jsonb_array_elements(o.v::jsonb -> 'items') x where o.k = 'cmp' and x ->> 'item_id' = (select v from t_out where k = 'sugar');
  if s #>> '{suppliers,0,supplier_id}' <> (select v from t_out where k = 'supC') or (s #>> '{suppliers,0,last_cost}')::bigint <> 3800 or (s ->> 'saving')::bigint <> 0 then raise exception 'FAIL sugar %', s; end if;
  raise notice 'PASS a purchase order delivery counts for its supplier';
  select x into e from t_out o, jsonb_array_elements(o.v::jsonb -> 'items') x where o.k = 'cmp' and x ->> 'item_id' = (select v from t_out where k = 'eggs');
  if e ->> 'cheapest_supplier_id' is not null or (e #>> '{suppliers,0,quote,cost_per_1000}')::bigint <> 416667 or (e #>> '{suppliers,0,deliveries}')::int <> 0 then raise exception 'FAIL eggs %', e; end if;
  raise notice 'PASS an item with only a quote is listed with no cheapest supplier';
  if (select (o.v::jsonb -> 'items' -> 0 ->> 'item_id') from t_out o where o.k = 'cmp') <> (select v from t_out where k = 'flour') then raise exception 'FAIL order'; end if;
  raise notice 'PASS the biggest saving comes first';
end $$;
select t_val(:'V', 'authenticated', 'cmp7', $$select public.vendor_price_compare(jsonb_build_object('store_id', (select v from t_out where k='store'), 'days', 1))::text$$);
select t_is('cmp7', '{days}', '7', 'the shortest period is 7 days');

-- the tolerance is data
select t_err(:'V', 'authenticated', $$select public.save_vendor_settings(jsonb_build_object('store_id', (select v from t_out where k='store'), 'quote_tolerance_bps', 3000))$$, '42501', 'stock.view cannot change the tolerance');
select t_err(:'O', 'authenticated', $$select public.save_vendor_settings(jsonb_build_object('store_id', (select v from t_out where k='store'), 'quote_tolerance_bps', 9000))$$, '22023', 'more than 50 % is refused');
select t_rows(:'O', 'authenticated', $$select public.save_vendor_settings(jsonb_build_object('store_id', (select v from t_out where k='store'), 'quote_tolerance_bps', 3000))$$, 1, 'the owner allows 30 %');
select t_val(:'V', 'authenticated', 'cmp2', $$select public.vendor_price_compare(jsonb_build_object('store_id', (select v from t_out where k='store')))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out o, jsonb_array_elements(o.v::jsonb -> 'items') i, jsonb_array_elements(i -> 'suppliers') x
  where o.k = 'cmp2' and x ->> 'supplier_id' = (select v from t_out where k='supA') and x -> 'above_quote_bps' = 'null'::jsonb and (o.v::jsonb ->> 'tolerance_bps') = '3000'$$, 1, 'within 30 % nothing is flagged');

-- set B's price list (purchase-order form): deliveries of both kinds and the current quote
select t_val(:'V', 'authenticated', 'sp', $$select public.supplier_prices(jsonb_build_object('store_id', (select v from t_out where k='store')))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out o, jsonb_array_elements(o.v::jsonb) e where o.k = 'sp' and e ->> 'supplier_id' = (select v from t_out where k='supA') and (e ->> 'cost_per_1000') = '4400' and (e ->> 'quote_cost') = '3500'$$, 1, 'A: the latest price paid and its quote');
select t_rows(null, 'service_role', $$select 1 from t_out o, jsonb_array_elements(o.v::jsonb) e where o.k = 'sp' and e ->> 'supplier_id' = (select v from t_out where k='supB') and (e ->> 'cost_per_1000') = '3000' and e -> 'quote_cost' = 'null'::jsonb$$, 1, 'B: goods in without an order count too');
select t_rows(null, 'service_role', $$select 1 from t_out o, jsonb_array_elements(o.v::jsonb) e where o.k = 'sp' and e ->> 'item_id' = (select v from t_out where k='eggs') and e -> 'cost_per_1000' = 'null'::jsonb and (e ->> 'quote_cost') = '416667'$$, 1, 'a quote alone is listed without a price paid');
select t_err(:'C', 'authenticated', $$select public.supplier_prices(jsonb_build_object('store_id', (select v from t_out where k='store')))$$, '42501', 'a cashier cannot read the price list');

select t_err(:'V', 'authenticated', $$select public.delete_supplier_quote((select v::uuid from t_out where k='qOld'))$$, '42501', 'stock.view cannot delete a quote');
select t_rows(:'O', 'authenticated', $$select public.delete_supplier_quote((select v::uuid from t_out where k='qOld'))$$, 1, 'the owner deletes an old quote');
select t_rows(:'O', 'authenticated', $$select 1 from public.supplier_quotes$$, 2, 'two quotes are left');
select t_rows(:'C', 'authenticated', $$select 1 from public.supplier_quotes$$, 0, 'a cashier cannot read quotes');

select 'ALL LABOUR AND VENDOR PRICE TESTS PASSED';
