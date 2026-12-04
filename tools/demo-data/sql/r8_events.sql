-- EVENTS, BUFFETS AND OFF-MENU DISHES (restaurant ops round 4 demo; needs migration 104 and the `pnl` step).
-- Island Kitchen gets:
--  * last month's Chef's Table (8 of 10 seats, a guest chef, a menu costed three ways: two dishes from their recipes, a dessert
--    typed per course, a wine pairing with NO cost yet so the report says "cost incomplete"), seats paid by transfer (revenue =
--    price per head × guests), stock issued to it and a little brought back;
--  * a wedding buffet five days ago with two production sheets (eaten per head, waste per dish, how much to make next time);
--  * a copy of the Chef's Table for next month;
--  * five off-menu dishes keyed by the owner on today's bills (two names, one keyed three times so the queue suggests a menu item),
--    one of them costed with its real ingredients.
-- Written AS the owner / cashier through the app's own functions; safe to run again (it skips what exists).

create or replace function demo.sell_offmenu(p_store text, p_at timestamptz, p_dish text, p_off text, p_price int, p_qty int) returns uuid
language plpgsql as $$
declare
  oa text := 'owner.demo@bestiedemo.example'; kc text := 'cashier.kitchen.demo@bestiedemo.example';
  v_org uuid := demo.org(); v_store uuid := demo.store(p_store); v_order uuid := gen_random_uuid();
  v_dev uuid := demo.device(p_store, 'Counter 1'); v_letter text; v_n int; v_date date := (p_at at time zone 'Asia/Bangkok')::date;
  mi public.menu_items%rowtype;
begin
  select code into v_letter from public.devices where id = v_dev;
  select count(*) + 1 into v_n from public.orders where store_id = v_store and business_date = v_date and number ~ ('^' || v_letter || '[0-9]+$');
  perform demo.run(oa, format($q$insert into public.orders (id, org_id, store_id, number, business_date, channel, opened_by, device_id, created_at)
     values (%L, %L, %L, %L, %L, 'takeaway', %L, %L, %L)$q$,
     v_order, v_org, v_store, v_letter || lpad(v_n::text, 3, '0'), v_date, demo.staff(oa), v_dev, p_at));
  select * into mi from public.menu_items where id = demo.item(p_store, p_dish);
  perform demo.run(oa, format($q$insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, station, created_by, created_at)
     values (%L, %L, %L, %L, %L::jsonb, %s, 1, '[]', %L, %L, %L)$q$,
     v_org, v_store, v_order, mi.id, mi.name::text, coalesce((mi.prices ->> 'takeaway')::int, (mi.prices ->> 'base')::int), mi.station, demo.staff(oa), p_at));
  perform demo.run(oa, format($q$insert into public.order_lines (org_id, store_id, order_id, name, unit_price, quantity, modifiers, station, created_by, created_at, off_menu)
     values (%L, %L, %L, %L::jsonb, %s, %s, '[]', 'kitchen', %L, %L, true)$q$,
     v_org, v_store, v_order, jsonb_build_object('th', p_off)::text, p_price, p_qty, demo.staff(oa), p_at));
  perform demo.run(oa, format($q$update public.order_lines set status = 'sent', sent_at = %L where order_id = %L and status = 'new'$q$, p_at + interval '2 minutes', v_order));
  perform demo.pay_order(v_order, kc, 'Counter 1', '[{"t":"cash"}]', p_at + interval '30 minutes');
  return v_order;
end $$;

do $$
declare
  ik text := 'Island Kitchen';
  oa text := 'owner.demo@bestiedemo.example'; kc text := 'cashier.kitchen.demo@bestiedemo.example';
  today date := (now() at time zone 'Asia/Bangkok')::date;
  v_store uuid; v_org uuid; v_ct uuid; v_buf uuid; v_day date;
begin
  perform set_config('demo.org_name', '', true);
  v_store := demo.store(ik); v_org := demo.org();
  if v_store is null then raise notice 'events step skipped: run setup first'; return; end if;

  -- 1. last month's Chef's Table
  v_day := today - 10;
  select id into v_ct from public.events where store_id = v_store and name = 'Chef''s Table · เชฟรับเชิญ' and event_date = v_day;
  if v_ct is null then
    v_ct := demo.val(oa, format($q$insert into public.events (org_id, store_id, name, kind, event_date, price_per_head, seats_planned, guests_actual, budget, status, note)
      values (%L, %L, 'Chef''s Table · เชฟรับเชิญ', 'chef_table', %L, 250000, 10, 8, 1200000, 'done', 'เมนู 5 คอร์สกับเชฟรับเชิญ')
      returning id::text$q$, v_org, v_store, v_day))::uuid;
    perform demo.run(oa, format($q$insert into public.event_items (event_id, org_id, store_id, course, name, menu_item_id, portions, cost_total, sort) values
      (%1$L, %2$L, %3$L, 'starter', 'ต้มยำกุ้ง', %4$L, null, null, 1),
      (%1$L, %2$L, %3$L, 'main', 'แกงเขียวหวานไก่', %5$L, null, null, 2),
      (%1$L, %2$L, %3$L, 'dessert', 'ข้าวเหนียวมะม่วง (คอร์สพิเศษ)', null, null, 96000, 3),
      (%1$L, %2$L, %3$L, 'drink', 'ไวน์จับคู่', null, null, null, 4)$q$,
      v_ct, v_org, v_store, demo.item(ik, 'ต้มยำกุ้ง'), demo.item(ik, 'แกงเขียวหวานไก่')));
    perform demo.run(oa, format($q$insert into public.event_costs (event_id, org_id, store_id, kind, name, amount) values
      (%1$L, %2$L, %3$L, 'chef_fee', 'ค่าตัวเชฟรับเชิญ', 500000), (%1$L, %2$L, %3$L, 'equipment', 'เช่าจานชุดพิเศษ', 80000)$q$, v_ct, v_org, v_store));
    -- prawns and chicken issued from the main store, 300 g of prawns brought back unopened
    perform demo.val(oa, format($q$select public.event_stock(jsonb_build_object('event_id', %L, 'kind', 'issue', 'client_id', 'demo-ct-issue',
      'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1600), jsonb_build_object('item_id', %L, 'qty', 1400),
                                 jsonb_build_object('item_id', %L, 'qty', 1200))))::text$q$,
      v_ct, (select id from public.stock_items where store_id = v_store and name ->> 'th' = 'กุ้งสด'),
      (select id from public.stock_items where store_id = v_store and name ->> 'th' = 'สะโพกไก่'),
      (select id from public.stock_items where store_id = v_store and name ->> 'th' = 'กะทิ')));
    perform demo.val(oa, format($q$select public.event_stock(jsonb_build_object('event_id', %L, 'kind', 'return', 'client_id', 'demo-ct-return',
      'lines', jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 300))))::text$q$,
      v_ct, (select id from public.stock_items where store_id = v_store and name ->> 'th' = 'กุ้งสด')));
    -- the seats were paid by bank transfer before the night, so no bill is counted: the report shows price per head × guests
    -- next month: copy it
    perform demo.val(oa, format($q$select public.copy_event(jsonb_build_object('event_id', %L, 'date', %L))::text$q$, v_ct, today + 20));
  end if;

  -- 2. a wedding buffet with two production sheets
  v_day := today - 5;
  if not exists (select 1 from public.events where store_id = v_store and name = 'งานแต่ง บุฟเฟต์ 40 ท่าน') then
    v_buf := demo.val(oa, format($q$insert into public.events (org_id, store_id, name, kind, event_date, price_per_head, seats_planned, guests_actual, status)
      values (%L, %L, 'งานแต่ง บุฟเฟต์ 40 ท่าน', 'buffet', %L, 59000, 40, 38, 'done') returning id::text$q$, v_org, v_store, v_day))::uuid;
    perform demo.run(oa, format($q$insert into public.event_costs (event_id, org_id, store_id, kind, name, amount) values
      (%L, %L, %L, 'labour', 'พนักงานเสริม 3 คน', 150000)$q$, v_buf, v_org, v_store));
    perform demo.val(oa, format($q$select public.record_event_round(jsonb_build_object('event_id', %L, 'round_no', 1, 'heads', 38,
      'lines', jsonb_build_array(
        jsonb_build_object('menu_item_id', %L, 'unit', 'portion', 'produced', 30, 'left_over', 4, 'reusable', false),
        jsonb_build_object('menu_item_id', %L, 'unit', 'portion', 'produced', 35, 'left_over', 6, 'reusable', false),
        jsonb_build_object('name', 'ข้าวสวย', 'unit', 'kg', 'produced', 8, 'left_over', 2, 'reusable', true))))::text$q$,
      v_buf, demo.item(ik, 'แกงเขียวหวานไก่'), demo.item(ik, 'ผัดไทยกุ้งสด')));
    perform demo.val(oa, format($q$select public.record_event_round(jsonb_build_object('event_id', %L, 'round_no', 2, 'heads', 38,
      'lines', jsonb_build_array(
        jsonb_build_object('menu_item_id', %L, 'unit', 'portion', 'produced', 15, 'left_over', 7, 'reusable', false),
        jsonb_build_object('menu_item_id', %L, 'unit', 'portion', 'produced', 20, 'left_over', 2, 'reusable', false))))::text$q$,
      v_buf, demo.item(ik, 'แกงเขียวหวานไก่'), demo.item(ik, 'ข้าวเหนียวมะม่วง')));
  end if;

  -- 3. off-menu dishes on today's bills (only once)
  if not exists (select 1 from public.order_lines where store_id = v_store and off_menu) then
    perform demo.sell_offmenu(ik, now() - interval '5 hours', 'ข้าวกะเพราหมูสับ', 'กะเพราเนื้อไม่ใส่ถั่วฝักยาว', 18000, 1);
    perform demo.sell_offmenu(ik, now() - interval '4 hours', 'ต้มยำกุ้ง', 'กะเพราเนื้อไม่ใส่ถั่วฝักยาว', 18000, 2);
    perform demo.sell_offmenu(ik, now() - interval '3 hours', 'ส้มตำไทย', 'กะเพราเนื้อไม่ใส่ถั่วฝักยาว', 18000, 1);
    perform demo.sell_offmenu(ik, now() - interval '2 hours', 'ข้าวกะเพราหมูสับ', 'ไข่เจียวปูก้อน', 25000, 1);
    perform demo.sell_offmenu(ik, now() - interval '1 hours', 'ต้มยำกุ้ง', 'ไข่เจียวปูก้อน', 25000, 1);
    -- the crab omelette: the chef enters its real ingredients (eggs 3, oil 30 ml a plate)
    perform demo.val(oa, format($q$select public.review_offmenu(jsonb_build_object('line_ids', (select jsonb_agg(id) from public.order_lines
        where store_id = %L and off_menu and name ->> 'th' = 'ไข่เจียวปูก้อน'), 'decision', 'costed',
      'ingredients', jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 3), jsonb_build_object('item_id', %L, 'qty', 30))))::text$q$,
      v_store, (select id from public.stock_items where store_id = v_store and name ->> 'th' = 'ไข่ไก่'),
      (select id from public.stock_items where store_id = v_store and name ->> 'th' = 'น้ำมันพืช')));
  end if;
end $$;

select 'events: ' || (select count(*) from public.events e join public.stores s on s.id = e.store_id where s.name = 'Island Kitchen') || ' events, '
  || (select count(*) from public.order_lines l join public.stores s on s.id = l.store_id where s.name = 'Island Kitchen' and l.off_menu) || ' off-menu lines';
