-- Party chips, the gender switch, the menu item log, party / zone / menu-lens reports (migration 105).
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
\set O '00000000-0000-0000-0000-0000000000a1'
\set C '00000000-0000-0000-0000-0000000000d4'
\set X '00000000-0000-0000-0000-0000000000e5'
-- two zones: Garden (2 tables of 4) and Indoor (1 table of 2)
select t_val(null, 'service_role', 'tg1', $$insert into public.dining_tables (org_id, store_id, name, zone, seats) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'G1', 'Garden', 4) returning id::text$$);
select t_val(null, 'service_role', 'tg2', $$insert into public.dining_tables (org_id, store_id, name, zone, seats) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'G2', 'Garden', 4) returning id::text$$);
select t_val(null, 'service_role', 'ti1', $$insert into public.dining_tables (org_id, store_id, name, zone, seats) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'I1', 'Indoor', 2) returning id::text$$);
select t_val(null, 'service_role', 'dishA', $$insert into public.menu_items (org_id, store_id, category_id, name, prices) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='cat'), '{"th":"ผัดไทย"}', '{"base": 10000}') returning id::text$$);
select t_val(null, 'service_role', 'dishB', $$insert into public.menu_items (org_id, store_id, category_id, name, prices) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='cat'), '{"th":"ชาไทย"}', '{"base": 5000}') returning id::text$$);

-- (1) party shape: the database refuses a party that is not group counts from the closed lists
select t_err(:'C', 'authenticated', $$insert into public.orders (org_id, store_id, number, business_date, channel, status, party) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Z001', (now() at time zone 'Asia/Bangkok')::date, 'dine-in', 'open', '{"adults": 2, "name": "Somchai"}')$$, '23514', 'a party may only hold group counts (no names)');
select t_err(:'C', 'authenticated', $$insert into public.orders (org_id, store_id, number, business_date, channel, status, party) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Z001', (now() at time zone 'Asia/Bangkok')::date, 'dine-in', 'open', '{"adults": 2, "type": "vip"}')$$, '23514', 'the party type comes from the closed list');
select t_err(:'C', 'authenticated', $$insert into public.orders (org_id, store_id, number, business_date, channel, status, party) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Z001', (now() at time zone 'Asia/Bangkok')::date, 'dine-in', 'open', '{"adults": 2.5}')$$, '23514', 'counts are whole numbers');

-- (2) gender counts are dropped while the switch is off (default), the till's write still succeeds
select t_rows(:'C', 'authenticated', $$insert into public.orders (id, org_id, store_id, number, business_date, channel, status, table_id, covers, party) values ('a0000000-0000-0000-0000-000000000001', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Z001', (now() at time zone 'Asia/Bangkok')::date, 'dine-in', 'open', (select v::uuid from t_out where k='tg1'), 4, '{"adults": 3, "children": 1, "type": "family", "origin": "foreign", "male": 2, "female": 2}')$$, 1, 'a till writes a bill with party chips');
do $$ begin
  if (select party from public.orders where id = 'a0000000-0000-0000-0000-000000000001') <> '{"adults": 3, "children": 1, "type": "family", "origin": "foreign"}'::jsonb then
    raise exception 'FAIL gender kept while off: %', (select party from public.orders where id = 'a0000000-0000-0000-0000-000000000001');
  end if;
  raise notice 'PASS gender counts are not stored while the shop switch is off';
end $$;

-- (3) the switch: not a cashier, not by a plain update, the owner through the function (audited)
select t_err(:'C', 'authenticated', $$select public.set_guest_gender_chips((select v::uuid from t_out where k='store'), true)$$, '42501', 'a cashier cannot switch the gender chips on');
select t_err(:'X', 'authenticated', $$select public.set_guest_gender_chips((select v::uuid from t_out where k='store'), true)$$, '42501', 'another business''s owner cannot switch them');
select t_err(:'O', 'authenticated', $$update public.stores set guest_gender_chips = true where id = (select v::uuid from t_out where k='store')$$, '42501', 'a plain update cannot switch them (only the audited function)');
select t_rows(:'O', 'authenticated', $$select public.set_guest_gender_chips((select v::uuid from t_out where k='store'), true)$$, 1, 'the owner switches the gender chips on');
do $$ begin
  if not (select guest_gender_chips from public.stores where id = (select v::uuid from t_out where k='store')) then raise exception 'FAIL switch'; end if;
  if not exists (select 1 from public.audit_log where entity = 'store' and (detail ->> 'guest_gender_chips') = 'true') then raise exception 'FAIL switch not audited'; end if;
  raise notice 'PASS the switch is on and written to the activity history';
end $$;
select t_rows(:'C', 'authenticated', $$update public.orders set party = '{"adults": 3, "children": 1, "type": "family", "origin": "foreign", "male": 2, "female": 1, "lgbtq": 1}' where id = 'a0000000-0000-0000-0000-000000000001'$$, 1, 'the till updates the chips (switch on)');
do $$ begin
  if ((select party from public.orders where id = 'a0000000-0000-0000-0000-000000000001') ->> 'lgbtq')::int <> 1 then raise exception 'FAIL gender dropped while on'; end if;
  raise notice 'PASS gender counts are kept while the switch is on';
end $$;

-- (4) the menu log: sold out and a price change are written by the trigger; nobody writes it by hand
update public.menu_items set available = false where id = (select v::uuid from t_out where k='dishB');
update public.menu_items set prices = '{"base": 12000}' where id = (select v::uuid from t_out where k='dishA');
do $$ begin
  if (select count(*) from public.menu_item_events where kind = 'sold_out') <> 1 or (select count(*) from public.menu_item_events where kind = 'price' and old_price = 10000 and new_price = 12000) <> 1 then
    raise exception 'FAIL menu log';
  end if;
  raise notice 'PASS sold out and price changes are logged';
end $$;
select t_err(:'O', 'authenticated', $$insert into public.menu_item_events (org_id, store_id, item_id, kind) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='dishA'), 'back')$$, '42501', 'the log is written only by the trigger');
select t_rows(:'O', 'authenticated', $$select 1 from public.menu_item_events$$, 2, 'the owner reads the log');
select t_rows(:'X', 'authenticated', $$select 1 from public.menu_item_events$$, 0, 'another business reads nothing');

-- (5) paid bills yesterday: Garden 12:00–13:30 (4 people, 900.00), Indoor 12:30–13:00 (2 people, 300.00)
create or replace function t_bill(oid text, no text, tbl text, covers int, party jsonb, t0 timestamptz, t1 timestamptz, net bigint, item text, qty int, price bigint, item2 text default null) returns void language plpgsql as $f$
begin
  insert into public.orders (id, org_id, store_id, number, business_date, channel, status, table_id, covers, party, created_at)
  values (oid::uuid, (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), no, (t0 at time zone 'Asia/Bangkok')::date, 'dine-in', 'open', tbl::uuid, covers, party, t0)
  on conflict (id) do update set party = excluded.party, covers = excluded.covers, table_id = excluded.table_id, created_at = excluded.created_at;
  insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, status, sent_at, ready_at)
  values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), oid::uuid, item::uuid, '{"th":"x"}', price, qty, 'sent', t0 + interval '2 minutes', null);
  if item2 is not null then
    insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, status, sent_at, ready_at)
    values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), oid::uuid, item2::uuid, '{"th":"y"}', 5000, 1, 'sent', t0 + interval '2 minutes', null);
  end if;
  -- the kitchen marks them ready: the main dish 12 minutes after sending, the drink 4 minutes after
  update public.order_lines set status = 'ready' where order_id = oid::uuid;
  update public.order_lines set ready_at = sent_at + case when unit_price = 5000 then interval '4 minutes' else interval '12 minutes' end where order_id = oid::uuid;
  update public.orders set status = 'paid', closed_at = t1 where id = oid::uuid;
  insert into public.receipts (org_id, store_id, order_id, number, seller_name, branch_code, vat_registered, vat_bps, service_bps, price_mode, subtotal, service_charge, vat, net_before_vat, total, payable, issued_at)
  values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), oid::uuid, 'Z-00000' || right(no, 1), 'Acme', '00000', false, 0, 0, 'inclusive', net, 0, 0, net, net, net, t1);
end $f$;
select t_bill('a0000000-0000-0000-0000-000000000001', 'Z001', (select v from t_out where k='tg1'), 4, '{"adults": 3, "children": 1, "type": "family", "origin": "foreign", "male": 2, "female": 1, "lgbtq": 1}',
  ((now() at time zone 'Asia/Bangkok')::date - 1 + time '12:00') at time zone 'Asia/Bangkok', ((now() at time zone 'Asia/Bangkok')::date - 1 + time '13:30') at time zone 'Asia/Bangkok',
  90000, (select v from t_out where k='dishA'), 7, 12000, (select v from t_out where k='dishB'));
select t_bill('a0000000-0000-0000-0000-000000000002', 'Z002', (select v from t_out where k='ti1'), 2, '{"adults": 2, "type": "couple", "origin": "local"}',
  ((now() at time zone 'Asia/Bangkok')::date - 1 + time '12:30') at time zone 'Asia/Bangkok', ((now() at time zone 'Asia/Bangkok')::date - 1 + time '13:00') at time zone 'Asia/Bangkok',
  30000, (select v from t_out where k='dishA'), 2, 12000, (select v from t_out where k='dishB'));
-- a line cancelled after it was sent, with a reason (on a bill still open today)
insert into public.orders (id, org_id, store_id, number, business_date, channel, status)
values ('a0000000-0000-0000-0000-000000000003', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Z003', (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open');
insert into public.order_lines (id, org_id, store_id, order_id, item_id, name, unit_price, quantity, status, sent_at)
values ('b0000000-0000-0000-0000-000000000001', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'a0000000-0000-0000-0000-000000000003', (select v::uuid from t_out where k='dishA'), '{"th":"x"}', 12000, 1, 'sent', now());
update public.order_lines set status = 'void', void_reason = 'guest changed mind' where id = 'b0000000-0000-0000-0000-000000000001';

-- (6) reports: report.view only, a period of up to 62 days
select t_err(:'C', 'authenticated', $$select public.zone_report(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', current_date - 3, 'to', current_date))$$, '42501', 'a cashier cannot read the zone report');
select t_err(:'O', 'authenticated', $$select public.menu_lenses(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', current_date - 90, 'to', current_date))$$, '22023', 'a period of up to 62 days');
select t_val(:'O', 'authenticated', 'party', $$select public.party_report(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 2, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare r jsonb := (select v::jsonb from t_out where k='party');
begin
  if (r -> 'totals' ->> 'bills')::int <> 2 or (r -> 'totals' ->> 'adults')::int <> 5 or (r -> 'totals' ->> 'children')::int <> 1 or (r -> 'totals' ->> 'revenue')::bigint <> 120000 then
    raise exception 'FAIL party totals %', r -> 'totals';
  end if;
  if not exists (select 1 from jsonb_array_elements(r -> 'by_type') x where x ->> 'key' = 'family' and (x ->> 'heads')::int = 4 and (x ->> 'revenue')::bigint = 90000) then raise exception 'FAIL by type %', r -> 'by_type'; end if;
  if (r -> 'gender' ->> 'lgbtq')::int <> 1 or (r -> 'gender' ->> 'male')::int <> 2 then raise exception 'FAIL gender totals %', r -> 'gender'; end if;
  raise notice 'PASS the party report: bills, heads, children, revenue by type, gender totals while on';
end $$;
select t_rows(:'O', 'authenticated', $$select public.set_guest_gender_chips((select v::uuid from t_out where k='store'), false)$$, 1, 'the owner switches the gender chips off again');
select t_val(:'O', 'authenticated', 'party2', $$select public.party_report(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 2, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ begin
  if coalesce((select v::jsonb from t_out where k='party2') -> 'gender', 'null'::jsonb) <> 'null'::jsonb then raise exception 'FAIL gender shown while off'; end if;
  raise notice 'PASS the report hides gender totals while the switch is off';
end $$;

select t_val(:'O', 'authenticated', 'zone', $$select public.zone_report(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 2, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare r jsonb := (select v::jsonb from t_out where k='zone'); g jsonb; h12 bigint; h13 bigint;
begin
  select x into g from jsonb_array_elements(r -> 'zones') x where x ->> 'zone' = 'Garden';
  if (g ->> 'seats')::int <> 8 or (g ->> 'bills')::int <> 1 or (g ->> 'covers')::int <> 4 or (g ->> 'revenue')::bigint <> 90000 or (g ->> 'seat_minutes')::int <> 360 then
    raise exception 'FAIL Garden %', g;
  end if;
  -- 900.00 over 90 minutes: 600.00 in the 12:00 hour, 300.00 in the 13:00 hour
  select (x ->> 'revenue')::bigint into h12 from jsonb_array_elements(r -> 'hours') x where x ->> 'zone' = 'Garden' and (x ->> 'hour')::int = 12;
  select (x ->> 'revenue')::bigint into h13 from jsonb_array_elements(r -> 'hours') x where x ->> 'zone' = 'Garden' and (x ->> 'hour')::int = 13;
  if h12 <> 60000 or h13 <> 30000 then raise exception 'FAIL spread % %', h12, h13; end if;
  -- open hours: 12:00 and 13:00 yesterday (seated; the receipts were issued at 13:00 and 13:30)
  if (r ->> 'open_hours')::int <> 2 then raise exception 'FAIL open hours %', r ->> 'open_hours'; end if;
  raise notice 'PASS the zone report: seats, covers, revenue spread over the seated hours, open hours';
end $$;

select t_val(:'O', 'authenticated', 'lens', $$select public.menu_lenses(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 2, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare r jsonb := (select v::jsonb from t_out where k='lens'); a jsonb; b jsonb;
begin
  select x into a from jsonb_array_elements(r -> 'items') x where x ->> 'item_id' = (select v from t_out where k='dishA');
  select x into b from jsonb_array_elements(r -> 'items') x where x ->> 'item_id' = (select v from t_out where k='dishB');
  if (a ->> 'qty')::int <> 9 or (a ->> 'revenue')::bigint <> 108000 or (a ->> 'kitchen_minutes')::numeric <> 12 then raise exception 'FAIL dish A %', a; end if;
  if (a ->> 'void_lines')::int <> 1 or (a ->> 'void_value')::bigint <> 12000 then raise exception 'FAIL voids %', a; end if;
  if (b ->> 'kitchen_minutes')::numeric <> 4 then raise exception 'FAIL dish B %', b; end if;
  if (r -> 'pairs' -> 0 ->> 'together')::int <> 2 then raise exception 'FAIL pairs %', r -> 'pairs'; end if;
  if jsonb_array_length(r -> 'prices') <> 1 or (r -> 'prices' -> 0 ->> 'new_price')::bigint <> 12000 then raise exception 'FAIL prices %', r -> 'prices'; end if;
  if not exists (select 1 from jsonb_array_elements(r -> 'void_reasons') x where x ->> 'reason' = 'guest changed mind') then raise exception 'FAIL void reasons'; end if;
  raise notice 'PASS menu lenses: units, revenue, kitchen minutes, voids with reasons, pairs, price changes';
end $$;

-- lost sales: dish B went sold out at 13:10 yesterday (still sold out): of the shop's two open hours, one had it sold out
update public.menu_item_events set at = ((now() at time zone 'Asia/Bangkok')::date - 1 + time '13:10') at time zone 'Asia/Bangkok' where kind = 'sold_out';
select t_val(:'O', 'authenticated', 'lens2', $$select public.menu_lenses(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (now() at time zone 'Asia/Bangkok')::date - 2, 'to', (now() at time zone 'Asia/Bangkok')::date))::text$$);
do $$ declare b jsonb;
begin
  select x into b from jsonb_array_elements((select v::jsonb from t_out where k='lens2') -> 'items') x where x ->> 'item_id' = (select v from t_out where k='dishB');
  -- 2 units in (2 open hours − 1 sold-out hour) → 2 an hour × 1 hour = 2 lost
  if (b ->> 'out_hours')::int <> 1 or (b ->> 'lost_units')::numeric <> 2 then raise exception 'FAIL lost sales %', b; end if;
  raise notice 'PASS units lost while sold out are counted in the shop''s open hours';
end $$;

select 'ALL PARTY ZONES LENSES TESTS PASSED';
