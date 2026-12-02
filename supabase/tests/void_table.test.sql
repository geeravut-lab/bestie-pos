-- Manager override: a cashier voids a sent line only with a manager's PIN; wrong PIN locks; audit names the approver.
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
update public.legal_entities set tax_id = '0105560123456' where name = 'Acme Co';
update public.stores set vat_registered = true, vat_bps = 700, branch_code = '00001' where name = 'Acme';

select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'org', $$select id::text from public.orgs where name = 'Acme Co'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'store', $$select id::text from public.stores where name = 'Acme'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'dev', $$insert into public.devices (org_id, store_id, name, role, revenue_pos_id) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Counter', 'cashier', 'POS-77') returning id::text$$);
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'cashier_staff', $$select id::text from public.staff where display_name = 'Cashier'$$);


-- an open dine-in bill with one sent and one unsent line, and a second bill that holds a deposit share
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.orders (id, org_id, store_id, number, business_date, channel) values ('20000000-0000-4000-8000-000000000001', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'A001', (now() at time zone 'Asia/Bangkok')::date, 'dine-in'), ('20000000-0000-4000-8000-000000000002', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'A002', (now() at time zone 'Asia/Bangkok')::date, 'dine-in')$$, 2, 'two bills');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.order_lines (org_id, store_id, order_id, name, unit_price, quantity) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '20000000-0000-4000-8000-000000000001', '{"th":"ผัดไทย"}', 9000, 2), ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '20000000-0000-4000-8000-000000000001', '{"th":"ชา"}', 3000, 1)$$, 2, 'lines');
update public.order_lines set status = 'sent', sent_at = now() where order_id = '20000000-0000-4000-8000-000000000001' and unit_price = 9000;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000b2', 'manager@example.test');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, '00000000-0000-0000-0000-0000000000b2', 'Manager', r.id from public.orgs o
  join public.roles r on r.org_id = o.id and r.built_in = 'manager' where o.name = 'Acme Co';
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'mgr', $$select id::text from public.staff where display_name = 'Manager'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'cashier_id', $$select id::text from public.staff where display_name = 'Cashier'$$);
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_staff_pin((select v::uuid from t_out where k='mgr'), '4321')$$, 1, 'the manager has a PIN');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_staff_pin((select v::uuid from t_out where k='cashier_id'), '1111')$$, 1, 'the cashier has a PIN too');

create or replace function t_cancel(pin text, ord text default '20000000-0000-4000-8000-000000000001', mgr text default null, reason text default 'guests left') returns jsonb language sql as $$
  select jsonb_build_object('order_id', ord, 'reason', reason,
    'manager_id', coalesce(mgr, (select v from t_out where k='mgr')), 'manager_pin', pin)
$$;
grant execute on function t_cancel(text, text, text, text) to authenticated, service_role;

-- the cashier alone cannot cancel the bill
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$update public.orders set status = 'void' where id = '20000000-0000-4000-8000-000000000001'$$, '42501', 'the cashier alone cannot cancel a bill');
-- refusals
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.void_order_with_manager(t_cancel('4321'))$$, '42501', 'another org cannot use it');
select t_err(null, 'anon', $$select public.void_order_with_manager(t_cancel('4321'))$$, '42501', 'anon cannot');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.void_order_with_manager(t_cancel('1111', '20000000-0000-4000-8000-000000000001', (select v from t_out where k='cashier_id')))$$, '28000', 'a cashier cannot approve (even with the right PIN)');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.void_order_with_manager(t_cancel('4321', '20000000-0000-4000-8000-000000000001', null, ' '))$$, '22023', 'a reason is required');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 where (public.void_order_with_manager(t_cancel('0000')) ->> 'ok') = 'false'$$, 1, 'a wrong PIN is an answer (the lock-out counter is kept)');
do $$ begin
  if (select failed_attempts from public.staff_pins where staff_id = (select v::uuid from t_out where k='mgr')) is distinct from 1 then raise exception 'FAIL the wrong PIN was not counted'; end if;
  if (select status from public.orders where id = '20000000-0000-4000-8000-000000000001') <> 'open' then raise exception 'FAIL a wrong PIN changed the bill'; end if;
  raise notice 'PASS the wrong PIN was counted and the bill is untouched';
end $$;

-- a bill that holds money cannot be cancelled this way
insert into public.order_partial_payments (id, org_id, store_id, order_id, amount, tender, kind, status, provider_ref)
  select gen_random_uuid(), org_id, store_id, id, 5000, 'cash', 'deposit', 'held', 'deposit:test' from public.orders where id = '20000000-0000-4000-8000-000000000002';
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.void_order_with_manager(t_cancel('4321', '20000000-0000-4000-8000-000000000002'))$$, '55006', 'a bill holding a paid share is refused');

-- the right PIN cancels the whole bill, every line, and records who approved it
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 where (public.void_order_with_manager(t_cancel('4321')) ->> 'ok') = 'true'$$, 1, 'the manager PIN cancels the bill');
do $$ begin
  if (select status from public.orders where id = '20000000-0000-4000-8000-000000000001') <> 'void' then raise exception 'FAIL the bill is not void'; end if;
  if exists (select 1 from public.order_lines where order_id = '20000000-0000-4000-8000-000000000001' and status <> 'void') then raise exception 'FAIL a line is still live'; end if;
  if not exists (select 1 from public.audit_log where action = 'order.void' and entity = 'orders' and entity_id = '20000000-0000-4000-8000-000000000001'
                   and detail ->> 'approved_by' = (select v from t_out where k='mgr') and (detail ->> 'amount')::bigint = 21000) then
    raise exception 'FAIL no audit line naming the approver';
  end if;
  raise notice 'PASS the bill and every line are void, the audit names the approver and the amount';
end $$;
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 where (public.void_order_with_manager(t_cancel('4321')) ->> 'replay') = 'true'$$, 1, 'asking again is a harmless replay');
\echo ALL VOID TABLE TESTS PASSED
