-- Comps, exceptions per person, the staff's incentive view and the quality gates (migration 107).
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
create or replace function o(k text) returns text language sql as $$ select v from t_out where k = $1 $$;
grant execute on function o(text) to authenticated, service_role;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000b2', 'manager@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Acme Co','Acme','restaurant')$$, 1, 'owner creates a restaurant');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other','Other','cafe')$$, 1, 'a second business exists');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, x.u::uuid, x.n, r.id from public.orgs o join public.roles r on r.org_id = o.id,
  (values ('00000000-0000-0000-0000-0000000000d4', 'Cashier', 'cashier'), ('00000000-0000-0000-0000-0000000000b2', 'Manager', 'manager')) x(u, n, b)
 where o.name = 'Acme Co' and r.built_in = x.b;
select t_val(null, 'service_role', 'org', $$select id::text from public.orgs where name = 'Acme Co'$$);
select t_val(null, 'service_role', 'store', $$select id::text from public.stores where name = 'Acme'$$);
select t_val(null, 'service_role', 'other_store', $$select id::text from public.stores where name = 'Other'$$);
select t_val(null, 'service_role', 'dev', $$insert into public.devices (org_id, store_id, name, role, code) values (o('org')::uuid, o('store')::uuid, 'Counter', 'cashier', 'A') returning id::text$$);
select t_val(null, 'service_role', 'dev2', $$insert into public.devices (org_id, store_id, name, role, code) values (o('org')::uuid, o('store')::uuid, 'Bar', 'cashier', 'B') returning id::text$$);
select t_val(null, 'service_role', 'cashier', $$select id::text from public.staff where display_name = 'Cashier'$$);
select t_val(null, 'service_role', 'mgr', $$select id::text from public.staff where display_name = 'Manager'$$);
select t_val(null, 'service_role', 'owner', $$select s.id::text from public.staff s join public.roles r on r.id = s.role_id where r.built_in = 'owner' and s.org_id = o('org')::uuid$$);
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_staff_pin(o('mgr')::uuid, '4321')$$, 1, 'the manager has a PIN');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_staff_pin(o('cashier')::uuid, '1111')$$, 1, 'the cashier has one too');
select t_val(null, 'service_role', 'cat', $$insert into public.menu_categories (org_id, store_id, name) values (o('org')::uuid, o('store')::uuid, '{"th":"จาน"}') returning id::text$$);
-- beef at 1,000.00 a kg; a steak uses 300 g (300.00 of cost) and sells for 100.00
select t_val(null, 'service_role', 'beef', $$insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000) values (o('org')::uuid, o('store')::uuid, '{"th":"เนื้อ"}', 'g', 100000) returning id::text$$);
insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000) values (o('org')::uuid, o('store')::uuid, o('beef')::uuid, 'receive', 5000, 100000);
select t_val(null, 'service_role', 'dish', $$insert into public.menu_items (org_id, store_id, category_id, name, prices) values (o('org')::uuid, o('store')::uuid, o('cat')::uuid, '{"th":"สเต็ก"}', '{"base": 10000}') returning id::text$$);
insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity) values (o('org')::uuid, o('store')::uuid, o('dish')::uuid, o('beef')::uuid, 300);

-- an open bill of two steaks, sent to the kitchen, on the counter till
create or replace function t_bill(oid text, no text, dev text, q integer, price integer default 10000) returns void language plpgsql as $f$
begin
  insert into public.orders (id, org_id, store_id, number, business_date, channel, status, device_id, opened_by)
  values (oid::uuid, o('org')::uuid, o('store')::uuid, no, (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open', dev::uuid, o('cashier')::uuid);
  insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, status, sent_at, created_by)
  values (o('org')::uuid, o('store')::uuid, oid::uuid, o('dish')::uuid, '{"th":"สเต็ก"}', price, q, 'sent', now(), o('cashier')::uuid);
end $f$;
select t_bill('11111111-1111-1111-1111-111111111111', 'A001', o('dev'), 2);
create or replace function t_comp(oid text, reason text, who text, pin text) returns jsonb language sql as $$
  select jsonb_build_object('order_id', oid, 'reason', reason, 'guest_name', 'Food blogger', 'purpose', 'review for the opening',
                            'staff_id', o('cashier'), 'manager_id', o(who), 'manager_pin', pin)
$$;
grant execute on function t_comp(text, text, text, text) to authenticated;

-- ── 1 · comps ──
\set C '00000000-0000-0000-0000-0000000000d4'
\set O '00000000-0000-0000-0000-0000000000a1'
\set M '00000000-0000-0000-0000-0000000000b2'
\set X '00000000-0000-0000-0000-0000000000e5'
select t_err(:'C', 'authenticated', $$select public.comp_order_with_manager(t_comp('11111111-1111-1111-1111-111111111111', 'friends', 'mgr', '4321'))$$, '22023', 'a comp needs a reason from the list');
select t_err(:'C', 'authenticated', $$select public.comp_order_with_manager(t_comp('11111111-1111-1111-1111-111111111111', 'marketing', 'cashier', '1111'))$$, '28000', 'a cashier cannot approve a comp');
select t_rows(:'C', 'authenticated', $$select 1 where (public.comp_order_with_manager(t_comp('11111111-1111-1111-1111-111111111111', 'marketing', 'mgr', '9999')) ->> 'ok') = 'false'$$, 1, 'a wrong PIN is an answer, not an error');
do $$ begin
  if (select failed_attempts from public.staff_pins where staff_id = o('mgr')::uuid) < 1 then raise exception 'FAIL wrong PIN not counted'; end if;
  if exists (select 1 from public.order_comps) then raise exception 'FAIL comp without the PIN'; end if;
  raise notice 'PASS the wrong PIN is counted and nothing is given away';
end $$;
select t_err(:'X', 'authenticated', $$select public.comp_order_with_manager(t_comp('11111111-1111-1111-1111-111111111111', 'marketing', 'mgr', '4321'))$$, '42501', 'another business cannot comp the bill');
select t_val(:'C', 'authenticated', 'comp1', $$select public.comp_order_with_manager(t_comp('11111111-1111-1111-1111-111111111111', 'marketing', 'mgr', '4321'))::text$$);
do $$ declare v jsonb := o('comp1')::jsonb; c public.order_comps;
begin
  if (v ->> 'ok') <> 'true' or (v ->> 'menu_value')::bigint <> 20000 then raise exception 'FAIL comp answer %', v; end if;
  if exists (select 1 from public.order_lines where order_id = '11111111-1111-1111-1111-111111111111' and (unit_price <> 0 or list_price <> 10000)) then raise exception 'FAIL lines not at 0 with the list price kept'; end if;
  select * into c from public.order_comps where order_id = '11111111-1111-1111-1111-111111111111';
  if c.reason <> 'marketing' or c.approved_by <> o('mgr')::uuid or c.requested_by <> o('cashier')::uuid or c.price_before <> 20000 or c.guest_name <> 'Food blogger' then raise exception 'FAIL comp row %', row_to_json(c); end if;
  if not exists (select 1 from public.audit_log where action = 'order.comp' and detail ->> 'approved_by' = o('mgr') and (detail ->> 'menu_value')::bigint = 20000) then raise exception 'FAIL comp audit'; end if;
  raise notice 'PASS the comp sets every line to 0, keeps the list price, records who asked and who approved, and is audited';
end $$;
select t_rows(:'C', 'authenticated', $$select 1 where (public.comp_order_with_manager(t_comp('11111111-1111-1111-1111-111111111111', 'marketing', 'mgr', '4321')) ->> 'replay') = 'true'$$, 1, 'asking again answers with the first comp');
select t_err(null, 'service_role', $$update public.order_comps set reason = 'house'$$, '23514', 'a comp is history');
select t_rows(:'C', 'authenticated', $$select * from public.order_comps$$, 0, 'a cashier cannot read the comps');
-- the till closes the comped bill through its normal closing, with nothing to pay
select t_rows(:'C', 'authenticated', $$select public.close_order(jsonb_build_object('order_id', '11111111-1111-1111-1111-111111111111', 'receipt_number', 'A-000001', 'device_id', o('dev'),
  'staff_id', o('cashier'), 'issued_at', now(), 'lang', 'th', 'subtotal', 0, 'points_discount', 0, 'service_charge', 0, 'vat', 0, 'net_before_vat', 0, 'total', 0, 'rounding', 0,
  'payable', 0, 'vat_bps', 0, 'service_bps', 0, 'price_mode', 'inclusive', 'payments', '[]'::jsonb))$$, 1, 'the comped bill closes with a 0 receipt');
do $$ begin
  if (select status from public.orders where id = '11111111-1111-1111-1111-111111111111') <> 'paid' then raise exception 'FAIL not paid'; end if;
  if (select -sum(qty_delta) from public.stock_moves where order_id = '11111111-1111-1111-1111-111111111111' and kind = 'sale') <> 600 then raise exception 'FAIL stock not deducted'; end if;
  raise notice 'PASS the comped bill is paid at 0 and its stock is deducted like any sale';
end $$;
-- a normal paid bill of one steak the same day
select t_bill('22222222-2222-2222-2222-222222222222', 'A002', o('dev'), 1);
select t_rows(:'C', 'authenticated', $$select public.close_order(jsonb_build_object('order_id', '22222222-2222-2222-2222-222222222222', 'receipt_number', 'A-000002', 'device_id', o('dev'),
  'staff_id', o('cashier'), 'issued_at', now(), 'lang', 'th', 'subtotal', 10000, 'points_discount', 0, 'service_charge', 0, 'vat', 0, 'net_before_vat', 10000, 'total', 10000, 'rounding', 0,
  'payable', 10000, 'vat_bps', 0, 'service_bps', 0, 'price_mode', 'inclusive',
  'payments', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'tender', 'cash', 'amount', 10000, 'tendered', 10000, 'change', 0))))$$, 1, 'a normal cash bill');
do $$ declare d jsonb := public.pnl_day_core(o('store')::uuid, (now() at time zone 'Asia/Bangkok')::date);
begin
  if (d ->> 'sales')::bigint <> 10000 or (d ->> 'food_cost')::bigint <> 30000 then raise exception 'FAIL sales / food cost %', d; end if;
  if (d ->> 'comps')::bigint <> 60000 or (d -> 'comps_by_reason' ->> 'marketing')::bigint <> 60000 then raise exception 'FAIL comps line %', d; end if;
  if (d ->> 'net')::bigint <> 10000 - 30000 - 60000 then raise exception 'FAIL net %', d; end if;
  if (d ->> 'food_cost_bps')::int <> 30000 then raise exception 'FAIL food cost %% leaves the comp out %', d; end if;
  raise notice 'PASS the comp''s food cost leaves food cost and becomes the comps line, by reason';
end $$;
select t_val(:'O', 'authenticated', 'pnl', $$select public.daily_pnl(jsonb_build_object('store_id', o('store'), 'from', (now() at time zone 'Asia/Bangkok')::date, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'pnl' and (v::jsonb -> 'totals' ->> 'comps')::bigint = 60000 and v::jsonb ? 'gates'$$, 1, 'the P&L totals carry the comps line');
select t_val(:'O', 'authenticated', 'cr', $$select public.comps_report(jsonb_build_object('store_id', o('store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 1, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare v jsonb := o('cr')::jsonb;
begin
  if (v -> 'totals' ->> 'comps')::int <> 1 or (v -> 'totals' ->> 'menu_value')::bigint <> 20000 or (v -> 'totals' ->> 'cost')::bigint <> 60000 then raise exception 'FAIL comps totals %', v; end if;
  if (v -> 'by_reason' -> 0 ->> 'reason') <> 'marketing' or (v -> 'by_approver' -> 0 ->> 'name') <> 'Manager' then raise exception 'FAIL comps groups %', v; end if;
  if (v -> 'comps' -> 0 ->> 'requested_by') <> 'Cashier' or (v -> 'comps' -> 0 ->> 'paid') <> 'true' then raise exception 'FAIL comps list %', v; end if;
  raise notice 'PASS the comps report by reason, approver and bill';
end $$;
select t_err(:'C', 'authenticated', $$select public.comps_report(jsonb_build_object('store_id', o('store'), 'from', '2026-01-01', 'to', '2026-01-02'))$$, '42501', 'a cashier cannot read the comps report');
select t_err(:'C', 'authenticated', $$select public.comp_order_with_manager(t_comp('22222222-2222-2222-2222-222222222222', 'house', 'mgr', '4321'))$$, '23514', 'a paid bill cannot be comped');
-- refusals: points on the bill, nothing to give away, money held
select t_bill('33333333-3333-3333-3333-333333333333', 'A003', o('dev'), 1);
update public.orders set points_used = 5 where id = '33333333-3333-3333-3333-333333333333';
select t_err(:'C', 'authenticated', $$select public.comp_order_with_manager(t_comp('33333333-3333-3333-3333-333333333333', 'house', 'mgr', '4321'))$$, '55000', 'points on the bill come off first');
select t_bill('44444444-4444-4444-4444-444444444444', 'A004', o('dev'), 1, 0);
select t_err(:'C', 'authenticated', $$select public.comp_order_with_manager(t_comp('44444444-4444-4444-4444-444444444444', 'house', 'mgr', '4321'))$$, '55000', 'a bill worth nothing has nothing to give away');
select t_bill('55555555-5555-5555-5555-555555555555', 'A005', o('dev'), 1);
insert into public.payment_attempts (org_id, store_id, order_id, device_id, tender, amount, status, snapshot)
select o('org')::uuid, o('store')::uuid, '55555555-5555-5555-5555-555555555555', o('dev')::uuid, 'promptpay', 10000, 'pending', '{}'::jsonb;
select t_err(:'C', 'authenticated', $$select public.comp_order_with_manager(t_comp('55555555-5555-5555-5555-555555555555', 'house', 'mgr', '4321'))$$, '55006', 'a bill waiting for a payment cannot be comped');

-- ── 2 · exceptions per person ──
-- the cashier (counter till): a 10 % discount approved by the manager, a sent line cancelled with the manager's PIN, an off-menu
-- dish, six drawer openings and a closed shift 300.00 short; on the bar till another cashier session the shift filter leaves out
select t_bill('66666666-6666-6666-6666-666666666666', 'A006', o('dev'), 3);
select t_rows(:'C', 'authenticated', $$select 1 where (public.discount_with_manager(jsonb_build_object('order_id', '66666666-6666-6666-6666-666666666666', 'kind', 'percent', 'value', 1000, 'reason', 'regular', 'manager_id', o('mgr'), 'manager_pin', '4321')) ->> 'ok') = 'true'$$, 1, 'a discount with the manager''s PIN');
select t_rows(:'C', 'authenticated', $$select 1 where (public.void_line_with_manager(jsonb_build_object('line_id', (select id from public.order_lines where order_id = '33333333-3333-3333-3333-333333333333'), 'reason', 'wrong dish', 'manager_id', o('mgr'), 'manager_pin', '4321')) ->> 'ok') = 'true'$$, 1, 'a sent line cancelled with the manager''s PIN');
insert into public.order_lines (org_id, store_id, order_id, name, unit_price, quantity, status, sent_at, created_by, off_menu)
values (o('org')::uuid, o('store')::uuid, '66666666-6666-6666-6666-666666666666', '{"th":"ข้าวผัดพิเศษ"}', 8000, 1, 'sent', now(), o('cashier')::uuid, true);
select t_rows(:'C', 'authenticated', $$select public.record_drawer_open(o('dev')::uuid, array[now(), now() - interval '1 minute', now() - interval '2 minutes', now() - interval '3 minutes', now() - interval '4 minutes', now() - interval '5 minutes'])$$, 1, 'the drawer opened six times');
-- closed now (still after the drawer openings above): "now + 1 minute" fell on tomorrow in the last minute before
-- Bangkok midnight, and the shift then dropped out of today's report
insert into public.shifts (org_id, store_id, device_id, opened_by, opened_at, opening_cash, status, closed_by, closed_at, counted_cash, expected_cash, variance)
values (o('org')::uuid, o('store')::uuid, o('dev')::uuid, o('cashier')::uuid, now() - interval '3 hours', 100000, 'closed', o('cashier')::uuid, now(), 70000, 100000, -30000);
select t_val(null, 'service_role', 'shift', $$select id::text from public.shifts where device_id = o('dev')::uuid$$);
-- on the bar till the manager keys an off-menu dish (not in the counter shift)
select t_bill('77777777-7777-7777-7777-777777777777', 'B001', o('dev2'), 1);
insert into public.order_lines (org_id, store_id, order_id, name, unit_price, quantity, status, sent_at, created_by, off_menu)
values (o('org')::uuid, o('store')::uuid, '77777777-7777-7777-7777-777777777777', '{"th":"ค็อกเทลพิเศษ"}', 15000, 1, 'sent', now(), o('mgr')::uuid, true);

select t_val(:'O', 'authenticated', 'ex', $$select public.exceptions_report(jsonb_build_object('store_id', o('store'), 'from', (now() at time zone 'Asia/Bangkok')::date, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare v jsonb := o('ex')::jsonb; c jsonb; m jsonb;
begin
  select x into c from jsonb_array_elements(v -> 'rows') x where x ->> 'name' = 'Cashier';
  select x into m from jsonb_array_elements(v -> 'rows') x where x ->> 'name' = 'Manager';
  if c is null or m is null then raise exception 'FAIL rows %', v; end if;
  if (c ->> 'bills')::int <> 2 or (c ->> 'sales')::bigint <> 10000 then raise exception 'FAIL cashier sales %', c; end if;
  if (c ->> 'discounts')::int <> 1 or (c ->> 'discounts_value')::bigint <> 3000 or (c ->> 'void_lines')::int <> 1 or (c ->> 'void_lines_value')::bigint <> 10000 then raise exception 'FAIL cashier discounts / voids %', c; end if;
  if (c ->> 'comps')::int <> 1 or (c ->> 'comps_value')::bigint <> 20000 or (c ->> 'offmenu')::int <> 1 or (c ->> 'drawer')::int <> 6 then raise exception 'FAIL cashier comps / off-menu / drawer %', c; end if;
  if (c ->> 'variance_abs')::bigint <> 30000 or (c ->> 'variance_net')::bigint <> -30000 then raise exception 'FAIL cashier variance %', c; end if;
  if not (c -> 'flags' ?& array['voids', 'discounts', 'comps', 'drawer', 'variance']) or c -> 'flags' ? 'offmenu' then raise exception 'FAIL cashier flags %', c -> 'flags'; end if;
  if (m ->> 'approvals')::int <> 3 or (m ->> 'offmenu')::int <> 1 then raise exception 'FAIL manager row %', m; end if;
  if (v -> 'rows' -> 0 ->> 'name') <> 'Cashier' then raise exception 'FAIL flagged first %', v -> 'rows'; end if;
  raise notice 'PASS exceptions per person: counts, values, approvals, flags above the thresholds, flagged first';
end $$;
select t_val(:'O', 'authenticated', 'exs', $$select public.exceptions_report(jsonb_build_object('store_id', o('store'), 'shift_id', o('shift')))::text$$);
do $$ declare v jsonb := o('exs')::jsonb;
begin
  if exists (select 1 from jsonb_array_elements(v -> 'rows') x where (x ->> 'name') = 'Manager' and (x ->> 'offmenu')::int > 0) then raise exception 'FAIL the bar till is in the shift %', v; end if;
  if not exists (select 1 from jsonb_array_elements(v -> 'rows') x where (x ->> 'name') = 'Cashier' and (x ->> 'drawer')::int = 6 and (x ->> 'shifts')::int = 1) then raise exception 'FAIL shift rows %', v; end if;
  raise notice 'PASS one closed shift: only its till and its time';
end $$;
select t_err(:'C', 'authenticated', $$select public.exceptions_report(jsonb_build_object('store_id', o('store'), 'from', '2026-01-01', 'to', '2026-01-01'))$$, '42501', 'a cashier cannot read the exceptions');
select t_err(:'O', 'authenticated', $$select public.exceptions_report(jsonb_build_object('store_id', o('store'), 'from', '2026-01-01', 'to', '2026-06-01'))$$, '22023', 'a period of up to 92 days');
select t_err(:'C', 'authenticated', $$select public.save_exception_settings(jsonb_build_object('store_id', o('store'), 'drawer_max', 1))$$, '42501', 'a cashier cannot set the thresholds');
select t_err(:'O', 'authenticated', $$select public.save_exception_settings(jsonb_build_object('store_id', o('store'), 'discount_bps', 20000))$$, '22023', 'a threshold out of range is refused');
select t_rows(:'O', 'authenticated', $$select public.save_exception_settings(jsonb_build_object('store_id', o('store'), 'void_rate_bps', 200, 'discount_bps', 500, 'comp_bps', 300, 'return_bps', 300, 'offmenu_max', 10, 'drawer_max', null, 'variance_max', 50000))$$, 1, 'the owner sets the thresholds (drawer check off)');
select t_val(:'O', 'authenticated', 'ex2', $$select public.exceptions_report(jsonb_build_object('store_id', o('store'), 'from', (now() at time zone 'Asia/Bangkok')::date, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare c jsonb;
begin
  select x into c from jsonb_array_elements(o('ex2')::jsonb -> 'rows') x where x ->> 'name' = 'Cashier';
  if c -> 'flags' ? 'drawer' or c -> 'flags' ? 'variance' or not (c -> 'flags' ? 'voids') then raise exception 'FAIL thresholds as data %', c -> 'flags'; end if;
  if not exists (select 1 from public.audit_log where action = 'settings.change' and entity = 'exception_settings') then raise exception 'FAIL not audited'; end if;
  raise notice 'PASS thresholds are data per shop (a check can be off) and their change is audited';
end $$;

-- ── 4 · quality gates and the cut-off ──
-- a finished month: one day with 500.00 of sales and no food cost wins by food cost; two people worked it.
-- The day (d1) is the last day of the month before the month of "3 days ago", so at ANY date it is (a) at least 4 days
-- back (frozen by the tick with a 2-day cut-off) and at most 34 days back (inside the tick's 40-day window), and (b) in a
-- month that is over and is NOT the month of yesterday (section 3 reads yesterday's month, which must stay unrecorded).
-- "The first day of last month" broke after the 10th (outside the tick's window) and on the 1st (yesterday's month).
insert into public.store_pnl_settings (store_id, org_id, net_margin_target_bps, food_cost_target_bps, win_rule, incentive_per_day)
values (o('store')::uuid, o('org')::uuid, -10000, 5000, 'food_cost', 50000);
select t_val(null, 'service_role', 'd1', $$select (date_trunc('month', (now() at time zone 'Asia/Bangkok')::date - 3) - interval '1 day')::date::text$$);
select t_val(null, 'service_role', 'm1', $$select date_trunc('month', o('d1')::date)::date::text$$);
select t_val(null, 'service_role', 'month', $$select to_char(o('d1')::date, 'YYYY-MM')$$);
insert into public.time_entries (org_id, store_id, staff_id, clock_in, clock_out)
select o('org')::uuid, o('store')::uuid, st.id, (o('d1')::date::timestamp + interval '10 hours') at time zone 'Asia/Bangkok', (o('d1')::date::timestamp + interval '18 hours') at time zone 'Asia/Bangkok'
  from public.staff st where st.display_name in ('Cashier', 'Manager');
insert into public.orders (id, org_id, store_id, number, business_date, channel, status) values ('88888888-8888-8888-8888-888888888888', o('org')::uuid, o('store')::uuid, 'C001', (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open');
insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
values (o('org')::uuid, o('store')::uuid, '88888888-8888-8888-8888-888888888888', 'C-000001', 'Acme', '00000', false, 0, 0, 'inclusive', 50000, 0, 0, 50000, 50000, 50000, (o('d1')::date::timestamp + interval '12 hours') at time zone 'Asia/Bangkok');
create or replace function t_inc() returns jsonb language sql as $$ select public.incentive_core(o('store')::uuid, o('m1')::date) $$;
do $$ begin
  if (t_inc() ->> 'pool')::bigint <> 50000 or (t_inc() ->> 'released') <> 'true' then raise exception 'FAIL no gates %', t_inc(); end if;
  if (public.incentive_gates(o('store')::uuid) ->> 'freeze_days')::int <> 2 then raise exception 'FAIL default cut-off'; end if;
  raise notice 'PASS with the gates off the pool is as before (one winning day = 500.00)';
end $$;
select t_err(:'C', 'authenticated', $$select public.save_incentive_gates(jsonb_build_object('store_id', o('store'), 'food_cost_floor_bps', 1000))$$, '42501', 'a cashier cannot set the gates');
select t_err(:'O', 'authenticated', $$select public.save_incentive_gates(jsonb_build_object('store_id', o('store'), 'freeze_days', 30))$$, '22023', 'a cut-off over 14 days is refused');
-- (a) food cost below a floor of 10 %: the day does not win
select t_rows(:'O', 'authenticated', $$select public.save_incentive_gates(jsonb_build_object('store_id', o('store'), 'food_cost_floor_bps', 1000, 'feedback_cap_bps', null, 'freeze_days', 2))$$, 1, 'the owner sets a food-cost floor');
do $$ declare d jsonb := public.pnl_day_core(o('store')::uuid, o('d1')::date);
begin
  if (d ->> 'win')::boolean or not (d -> 'win_misses' ? 'food_cost_below_floor') or not (d -> 'flags' ? 'food_cost_low') then raise exception 'FAIL floor %', d; end if;
  if (t_inc() ->> 'pool')::bigint <> 0 then raise exception 'FAIL floor pool %', t_inc(); end if;
  if not exists (select 1 from public.audit_log where action = 'settings.change' and entity = 'incentive_gates') then raise exception 'FAIL gates not audited'; end if;
  raise notice 'PASS (a) a day with food cost below the floor does not win (and the change is audited)';
end $$;
-- (b) the month's 1–2 star share above the cap holds the pool back
select t_rows(:'O', 'authenticated', $$select public.save_incentive_gates(jsonb_build_object('store_id', o('store'), 'food_cost_floor_bps', null, 'feedback_cap_bps', 2000, 'freeze_days', 2))$$, 1, 'the owner sets a feedback cap of 20 %');
insert into public.guest_feedback (org_id, store_id, rating, created_at) values
  (o('org')::uuid, o('store')::uuid, 1, (o('d1')::date::timestamp + interval '13 hours') at time zone 'Asia/Bangkok'),
  (o('org')::uuid, o('store')::uuid, 5, (o('d1')::date::timestamp + interval '14 hours') at time zone 'Asia/Bangkok');
do $$ begin
  if (t_inc() ->> 'released') <> 'false' or (t_inc() ->> 'pool')::bigint <> 0 or (t_inc() ->> 'pool_earned')::bigint <> 50000 or (t_inc() -> 'feedback' ->> 'share_bps')::int <> 5000 then raise exception 'FAIL cap %', t_inc(); end if;
  raise notice 'PASS (b) half the feedback at 1–2 stars holds the pool back';
end $$;
select t_rows(:'O', 'authenticated', $$select public.save_incentive_gates(jsonb_build_object('store_id', o('store'), 'feedback_cap_bps', 5000, 'freeze_days', 2))$$, 1, 'the cap goes up to 50 %');
do $$ begin
  if (t_inc() ->> 'released') <> 'true' or (t_inc() ->> 'pool')::bigint <> 50000 then raise exception 'FAIL cap at the line %', t_inc(); end if;
  raise notice 'PASS (b) a share at the cap releases the pool';
end $$;
-- (c) the cut-off freezes last month; a late change to a frozen day must be confirmed before the month is recorded
select t_rows(null, 'service_role', $$select 1 where public.pnl_freeze_due() > 0$$, 1, 'the tick freezes the days whose cut-off has passed');
do $$ begin
  if not exists (select 1 from public.pnl_day_snapshots where store_id = o('store')::uuid and day = o('d1')::date and version = 1 and (data ->> 'win')::boolean) then raise exception 'FAIL no snapshot'; end if;
  if exists (select 1 from public.pnl_day_snapshots where store_id = o('store')::uuid and day >= (now() at time zone 'Asia/Bangkok')::date - 2) then raise exception 'FAIL a recent day frozen'; end if;
  raise notice 'PASS days are frozen N days after they end, not before';
end $$;
select t_err(null, 'service_role', $$update public.pnl_day_snapshots set data = '{}'$$, '23514', 'a frozen day is history');
-- a bill booked late against the frozen day: an expense of 400.00 that day turns it into a loss (food cost still wins)
insert into public.shop_expenses (org_id, store_id, name, category, driver, amount, on_date, from_date) values (o('org')::uuid, o('store')::uuid, 'late bill', 'repairs', 'one_off', 40000, o('d1')::date, o('d1')::date);
do $$ declare c jsonb := t_inc() -> 'changed_days';
begin
  if jsonb_array_length(c) <> 1 or (c -> 0 ->> 'day') <> o('d1') then raise exception 'FAIL changed days %', c; end if;
  raise notice 'PASS a frozen day whose live figures changed is listed';
end $$;
select t_val(:'C', 'authenticated', 'mine0', $$select public.my_incentive(jsonb_build_object('store_id', o('store')))::text$$);
select t_err(:'O', 'authenticated', format($$select public.record_incentive(jsonb_build_object('store_id', o('store'), 'month', %L))$$, o('month')), '22023', 'recording needs the changed day confirmed');
select t_val(:'O', 'authenticated', 'rec', format($$select public.record_incentive(jsonb_build_object('store_id', o('store'), 'month', %L, 'confirm_days', jsonb_build_array(%L)))::text$$, o('month'), o('d1')));
do $$ declare r jsonb := o('rec')::jsonb;
begin
  if (r ->> 'rechecked')::int <> 1 or (r ->> 'pool')::bigint <> 50000 or (r ->> 'rows')::int <> 2 then raise exception 'FAIL record %', r; end if;
  if not exists (select 1 from public.pnl_day_snapshots where day = o('d1')::date and version = 2 and confirmed_by = (select id from public.staff where user_id = '00000000-0000-0000-0000-0000000000a1')) then raise exception 'FAIL new version'; end if;
  if (select count(*) from public.pnl_day_snapshots where store_id = o('store')::uuid and day between o('m1')::date and (o('m1')::date + interval '1 month - 1 day')::date and version = 1)
     <> extract(day from (o('m1')::date + interval '1 month - 1 day'))::int then raise exception 'FAIL the whole month frozen at recording'; end if;
  if (select sum(amount) from public.incentive_payouts where store_id = o('store')::uuid) <> 50000 then raise exception 'FAIL payouts'; end if;
  raise notice 'PASS a confirmed day is re-frozen as a new version, the whole month is frozen, and the pool is recorded';
end $$;

-- ── 3 · what a staff member sees ──
-- yesterday: 400.00 of sales and no food cost wins; the cashier clocked in
insert into public.orders (id, org_id, store_id, number, business_date, channel, status) values ('99999999-9999-9999-9999-999999999999', o('org')::uuid, o('store')::uuid, 'C002', (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open');
insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
values (o('org')::uuid, o('store')::uuid, '99999999-9999-9999-9999-999999999999', 'C-000002', 'Acme', '00000', false, 0, 0, 'inclusive', 40000, 0, 0, 40000, 40000, 40000, now() - interval '1 day');
insert into public.time_entries (org_id, store_id, staff_id, clock_in, clock_out) values (o('org')::uuid, o('store')::uuid, o('cashier')::uuid, now() - interval '1 day', now() - interval '20 hours');
select t_val(:'C', 'authenticated', 'mine', $$select public.my_incentive(jsonb_build_object('store_id', o('store')))::text$$);
do $$ declare v jsonb := o('mine')::jsonb;
begin
  if (v ->> 'set_up') <> 'true' or (v -> 'last_day' ->> 'win') <> 'true' or (v -> 'last_day' ->> 'day') <> ((now() at time zone 'Asia/Bangkok')::date - 1)::text then raise exception 'FAIL last day %', v; end if;
  if (v ->> 'my_days')::int < 1 or (v ->> 'my_share')::bigint <= 0 or (v ->> 'provisional') <> 'true' then raise exception 'FAIL my figures %', v; end if;
  if v ? 'shares' or v ? 'sales' or v::text ilike '%food_cost"%' or v::text ilike '%"net"%' or v::text like '%Manager%' then raise exception 'FAIL leaks %', v; end if;
  raise notice 'PASS a staff member sees the pool, the winning days, why yesterday won and their own share — nothing else';
end $$;
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'mine0' and (v::jsonb ->> 'set_up') = 'true'$$, 1, 'the pool is visible to every member once it is set up');
select t_rows(:'C', 'authenticated', $$select 1 where (public.my_incentive(jsonb_build_object('store_id', o('store'), 'staff_id', o('mgr'))) ->> 'my_days') is not null$$, 1, 'the person who unlocked the till sees their own days');
select t_val(null, 'service_role', 'other_staff', $$select id::text from public.staff where org_id <> o('org')::uuid limit 1$$);
select t_err(:'C', 'authenticated', $$select public.my_incentive(jsonb_build_object('store_id', o('store'), 'staff_id', o('other_staff')))$$, '22023', 'a person of another business is refused');
select t_err(:'X', 'authenticated', $$select public.my_incentive(jsonb_build_object('store_id', o('store')))$$, '42501', 'another business cannot read the pool');
select t_rows(:'X', 'authenticated', $$select 1 where (public.my_incentive(jsonb_build_object('store_id', o('other_store'))) ->> 'set_up') = 'false'$$, 1, 'a shop with no pool shows nothing');

select 'ALL COMPS, EXCEPTIONS AND GATES TESTS PASSED';
