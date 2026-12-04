-- SCHEDULE BY SALES AND SUPPLIER PRICE COMPARISON (restaurant ops demo; needs migration 111 and the `cost` step r2_cost.sql).
-- Island Kitchen gets:
--  * staffing settings (look back 4 weeks, open 10:00–22:00, shifts of 4–8 hours) and a rule per role: a waiter per 8 bills an
--    hour (at least one, 65.00 an hour), a cook per 3,000.00 of sales an hour (1–4 people, 75.00 an hour), one cashier (60.00 an
--    hour), so /labour suggests people and shifts from the simulated sales and shows labour as a share of sales;
--  * one shift already planned next Monday 10:00–18:00 for a waiter, so "planned / suggested" shows both;
--  * a second supplier (Thong Sala Fresh Market) delivering prawns cheaper than Makro's last price and rice dearer, so
--    /supplier-prices names a cheapest supplier per item and an estimated saving;
--  * quotes: Makro's prawn quote (Makro then delivered above it → flagged), the market's rice quote (the market delivered above
--    it → flagged), Makro's egg quote (only a quote, no delivery).
-- Written AS the owner through the app's own functions; safe to run again (fixed client ids, rows added only when missing).

create or replace function demo.lv_cid(p_key text) returns uuid language sql immutable as $$ select md5('demo-r9e:' || p_key)::uuid $$;
create or replace function demo.lv_sitem(p_store text, p_th text) returns uuid language sql stable as $$
  select id from public.stock_items where store_id = demo.store(p_store) and name ->> 'th' = p_th and deleted_at is null limit 1 $$;

do $$
declare
  ik text := 'Island Kitchen';
  oa text := 'owner.demo@bestiedemo.example';
  today date := (now() at time zone 'Asia/Bangkok')::date;
  next_mon date := (now() at time zone 'Asia/Bangkok')::date - (extract(isodow from (now() at time zone 'Asia/Bangkok')::date)::int - 1) + 7;
  v_store uuid; v_org uuid; v_makro uuid; v_market uuid; v_waiter uuid; v_role uuid; r record;
  v_prawn uuid; v_rice uuid; v_egg uuid; pk_prawn uuid; pk_rice uuid; pk_egg uuid;
begin
  perform set_config('demo.org_name', '', true);
  v_store := demo.store(ik); v_org := demo.org();
  if v_store is null then raise notice 'labour / vendor step skipped: run setup first'; return; end if;

  -- ── 1. schedule by sales ──
  perform demo.run(oa, format($q$select public.save_labour_settings(jsonb_build_object('store_id', %L, 'weeks', 4, 'open_hour', 10, 'close_hour', 22,
    'closed_days', '[]'::jsonb, 'min_shift_hours', 4, 'max_shift_hours', 8))$q$, v_store));
  for r in select * from (values ('waiter', 8, null::bigint, 1, null::int, 6500::bigint), ('kitchen', null, 300000::bigint, 1, 4, 7500::bigint),
                                 ('cashier', null, null::bigint, 1, 1, 6000::bigint)) x(built_in, bills, sales, min_p, max_p, cost) loop
    select id into v_role from public.roles where org_id = v_org and built_in = r.built_in;
    if v_role is null then continue; end if;
    perform demo.run(oa, format($q$select public.save_staffing_rule(jsonb_build_object('store_id', %L, 'role_id', %L, 'bills_per_person', %s,
      'sales_per_person', %s, 'min_people', %s, 'max_people', %s, 'hourly_cost', %s))$q$,
      v_store, v_role, coalesce(r.bills::text, 'null'), coalesce(r.sales::text, 'null'), r.min_p, coalesce(r.max_p::text, 'null'), r.cost));
  end loop;
  select f.id into v_waiter from public.staff f join public.roles ro on ro.id = f.role_id
   where f.org_id = v_org and f.active and ro.built_in = 'waiter' and (f.store_id is null or f.store_id = v_store) order by f.display_name limit 1;
  if v_waiter is not null and not exists (select 1 from public.staff_schedule where store_id = v_store and staff_id = v_waiter
                                             and starts_at = ((next_mon + time '10:00')::timestamp at time zone 'Asia/Bangkok')) then
    perform demo.run(oa, format($q$select public.save_planned_shift(jsonb_build_object('store_id', %L, 'staff_id', %L,
      'starts_at', %L, 'ends_at', %L, 'note', 'demo: planned before the suggestion'))$q$,
      v_store, v_waiter, (next_mon + time '10:00')::timestamp at time zone 'Asia/Bangkok', (next_mon + time '18:00')::timestamp at time zone 'Asia/Bangkok'));
  end if;

  -- ── 2. supplier prices ──
  select id into v_makro from public.suppliers where store_id = v_store and name = 'Makro Koh Phangan' and deleted_at is null;
  v_prawn := demo.lv_sitem(ik, 'กุ้งสด'); v_rice := demo.lv_sitem(ik, 'ข้าวสาร'); v_egg := demo.lv_sitem(ik, 'ไข่ไก่');
  if v_makro is null or v_prawn is null or v_rice is null then raise notice 'supplier prices skipped: run the cost step first'; return; end if;
  select id into v_market from public.suppliers where store_id = v_store and name = 'Thong Sala Fresh Market' and deleted_at is null;
  if v_market is null then
    perform demo.run(oa, format($q$insert into public.suppliers (org_id, store_id, name, phone, note) values (%L, %L, 'Thong Sala Fresh Market', '077-000-333', 'ตลาดเช้า')$q$, v_org, v_store));
    select id into v_market from public.suppliers where store_id = v_store and name = 'Thong Sala Fresh Market' and deleted_at is null;
  end if;
  select id into pk_prawn from public.stock_packs where item_id = v_prawn and name = 'ถุง 1 กก.';
  select id into pk_rice from public.stock_packs where item_id = v_rice and name = 'กระสอบ 5 กก.';
  select id into pk_egg from public.stock_packs where item_id = v_egg and name = 'แผง 30 ฟอง';
  -- the market: 2 kg of prawns for 600.00 (300.00 / kg, below Makro's last 322.00), a 5 kg sack of rice for 180.00 (36.00 / kg, above Makro's 34.00)
  perform demo.val(oa, format($q$select public.receive_stock(jsonb_build_object('client_id', %L, 'item_id', %L, 'quantity', 2000, 'paid', 60000,
    'supplier_id', %L, 'expires_on', %L, 'note', 'demo: market'))::text$q$, demo.lv_cid('market-prawn'), v_prawn, v_market, today + 2));
  perform demo.val(oa, format($q$select public.receive_stock(jsonb_build_object('client_id', %L, 'item_id', %L, %s, 'paid', 18000,
    'supplier_id', %L, 'note', 'demo: market'))::text$q$, demo.lv_cid('market-rice'), v_rice,
    case when pk_rice is null then '''quantity'', 5000' else format('''pack_id'', %L, ''packs'', 1', pk_rice) end, v_market));
  -- quotes (added once each)
  if not exists (select 1 from public.supplier_quotes where item_id = v_prawn and supplier_id = v_makro) then
    perform demo.val(oa, format($q$select public.save_supplier_quote(jsonb_build_object('item_id', %L, 'supplier_id', %L, %s, 'price', 29000,
      'valid_from', %L, 'note', 'demo: Makro price list'))::text$q$, v_prawn, v_makro,
      case when pk_prawn is null then '''quantity'', 1000' else format('''pack_id'', %L', pk_prawn) end, today - 30));
  end if;
  if not exists (select 1 from public.supplier_quotes where item_id = v_rice and supplier_id = v_market) then
    perform demo.val(oa, format($q$select public.save_supplier_quote(jsonb_build_object('item_id', %L, 'supplier_id', %L, 'quantity', 5000, 'price', 16500,
      'valid_from', %L, 'valid_to', %L, 'note', 'demo: market said 165 a sack'))::text$q$, v_rice, v_market, today - 7, today + 60));
  end if;
  if v_egg is not null and not exists (select 1 from public.supplier_quotes where item_id = v_egg and supplier_id = v_makro) then
    perform demo.val(oa, format($q$select public.save_supplier_quote(jsonb_build_object('item_id', %L, 'supplier_id', %L, %s, 'price', 13000,
      'valid_from', %L))::text$q$, v_egg, v_makro,
      case when pk_egg is null then '''quantity'', 30' else format('''pack_id'', %L', pk_egg) end, today));
  end if;
end $$;

select 'labour / vendor: ' || (select count(*) from public.staffing_rules sr join public.stores s on s.id = sr.store_id where s.name = 'Island Kitchen') || ' staffing rules, '
  || (select count(*) from public.supplier_quotes q join public.stores s on s.id = q.store_id where s.name = 'Island Kitchen') || ' quotes, '
  || (select count(*) from public.suppliers p join public.stores s on s.id = p.store_id where s.name = 'Island Kitchen' and p.deleted_at is null) || ' suppliers';
