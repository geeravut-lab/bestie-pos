-- POPULAR ADD-ONS, DISH RATINGS, FRIDGE KPIs (needs migration 110 and the setup / history / full / ops6 steps):
--  * Breeze Café: what its options really use — an extra espresso shot 9 g of beans, a vanilla syrup 15 ml, and the free "Regular"
--    sweetness 20 ml of sugar syrup (so the add-on report flags it as "free but costs money"); oat milk already uses stock (full step);
--    and two weeks of counter sales with options, so /menu-lenses → Add-ons has numbers and a top list per drink;
--  * Island Kitchen: three weeks of guest stars on dine-in dishes (the tom yum gets low marks and comes out flagged, with comments),
--    and today a table that ate, paid, then rated through the guest page (a 2-star tom yum tells the managers once) plus one rating
--    the waiter recorded at the table;
--  * the walk-in chiller told to trust one manual reading for 6 hours (`set_fridge_gap`), and the freezer with a sensor that posted
--    every 10 minutes yesterday, including a 40-minute defrost excursion that was alerted and acknowledged.
-- Written AS the owner / cashier / waiter / kitchen screen through the app's own functions; history (past sales, past ratings, past
-- sensor readings) is dated in the past directly like the other history steps. Safe to run again: each part is skipped when done.

create or replace function demo.at(p_day date, p_hour int, p_min int) returns timestamptz language sql immutable as $$
  select ((p_day::text || ' ' || lpad(p_hour::text, 2, '0') || ':' || lpad(p_min::text, 2, '0') || ':00+07')::timestamptz) $$;

do $$
declare
  d text := '@bestiedemo.example';
  o text := 'owner.demo@bestiedemo.example';
  cc text := 'cashier.cafe.demo@bestiedemo.example';
  w text := 'waiter.kitchen.demo@bestiedemo.example';
  kc text := 'cashier.kitchen.demo@bestiedemo.example';
  today date := (now() at time zone 'Asia/Bangkok')::date;
  v_org uuid; v_bc uuid; v_ik uuid; v_opt uuid; v_item uuid; v_day date; i int; k int; r record;
  v_fr uuid; v_fz uuid; v_t timestamptz; v_temp int; v_num text; v_order uuid; v_tok text; v_line uuid; v_res text;
  drinks text[] := array['ลาเต้', 'คาปูชิโน่', 'อเมริกาโน่', 'ลาเต้'];
  opts jsonb[] := array['["Oat","Regular","Extra espresso shot"]', '["Dairy","Less sweet"]', '["Extra espresso shot","Vanilla syrup"]',
                        '["Dairy","Regular","Vanilla syrup"]', '["Almond","No sugar"]', '["Dairy","Regular"]']::jsonb[];
begin
  perform set_config('demo.org_name', '', true);
  v_org := demo.org(); v_bc := demo.store('Breeze Café'); v_ik := demo.store('Island Kitchen');
  if v_bc is null or v_ik is null then raise notice 'addons / ratings / fridge step skipped: run setup first'; return; end if;

  -- ── 1 · what the café's options use ──
  for r in select * from (values ('Extra espresso shot', 'Coffee beans', 9), ('Vanilla syrup', 'Sugar syrup', 15), ('Regular', 'Sugar syrup', 20)) x(opt, stock, qty) loop
    select o2.id into v_opt from public.modifier_options o2 where o2.store_id = v_bc and o2.name ->> 'en' = r.opt and o2.deleted_at is null limit 1;
    select s.id into v_item from public.stock_items s where s.store_id = v_bc and s.name ->> 'en' = r.stock and s.deleted_at is null limit 1;
    continue when v_opt is null or v_item is null or exists (select 1 from public.modifier_option_stock where option_id = v_opt and item_id = v_item);
    perform demo.run(o, format($q$insert into public.modifier_option_stock (org_id, store_id, option_id, item_id, quantity) values (%L, %L, %L, %L, %s)$q$,
      v_org, v_bc, v_opt, v_item, r.qty));
  end loop;

  -- ── 2 · two weeks of café sales with options ──
  if (select count(*) from public.order_lines l join public.orders x on x.id = l.order_id
       where x.store_id = v_bc and l.modifiers::text like '%Vanilla syrup%' and l.created_at > now() - interval '15 days') < 5 then
    perform setseed(0.61);
    alter table public.orders disable trigger orders_check;
    for k in reverse 14..1 loop
      v_day := today - k;
      for i in 1..3 loop
        perform demo.sell(cc, 'Breeze Café', 'Café counter', 'takeaway', null,
          jsonb_build_array(
            jsonb_build_object('n', drinks[1 + floor(random() * 4)::int], 'o', opts[1 + floor(random() * 6)::int], 'q', 1 + floor(random() * 2)::int),
            jsonb_build_object('n', drinks[1 + floor(random() * 4)::int], 'o', opts[1 + floor(random() * 6)::int])),
          null, 0, cc, 'Café counter', '[{"t":"cash"}]', null, demo.at(v_day, 8 + i * 3, floor(random() * 50)::int));
      end loop;
    end loop;
    alter table public.orders enable trigger orders_check;
  end if;

  -- ── 3 · three weeks of guest stars at Island Kitchen (history) ──
  if not exists (select 1 from public.dish_ratings where store_id = v_ik) then
    perform setseed(0.29);
    -- history: the managers were told back then; no pile of old notices today
    alter table public.dish_ratings disable trigger dish_ratings_notify;
    for r in
      select l.id as line_id, l.order_id, l.item_id, x.table_id, m.name ->> 'th' as dish, rc.issued_at
        from public.order_lines l join public.orders x on x.id = l.order_id join public.receipts rc on rc.order_id = x.id
        join public.menu_items m on m.id = l.item_id
       where x.store_id = v_ik and x.status = 'paid' and x.channel = 'dine-in' and l.status <> 'void'
         and rc.issued_at > now() - interval '21 days' and rc.issued_at < now() - interval '1 day'
       order by rc.issued_at, l.id loop
      continue when random() > 0.4;
      v_temp := case when r.dish = 'ต้มยำกุ้ง' then (array[2, 3, 3, 4, 2, 3, 4, 1])[1 + floor(random() * 8)::int]
                     else (array[4, 5, 5, 4, 3, 5, 5, 4])[1 + floor(random() * 8)::int] end;
      insert into public.dish_ratings (org_id, store_id, order_id, order_line_id, item_id, table_id, rating, comment, source, staff_id, created_at)
      values (v_org, v_ik, r.order_id, r.line_id, r.item_id, r.table_id, v_temp,
              case when v_temp <= 2 then (array['เผ็ดเกินไปสำหรับเรา', 'Too salty for us', 'น้ำซุปจืดกว่าครั้งก่อน'])[1 + floor(random() * 3)::int]
                   when v_temp = 5 and random() < 0.3 then 'อร่อยมาก / Delicious' end,
              case when random() < 0.2 then 'staff' else 'guest' end,
              null, r.issued_at + interval '15 minutes')
      on conflict (order_line_id) do nothing;
    end loop;
    alter table public.dish_ratings enable trigger dish_ratings_notify;
  end if;

  -- ── 4 · today: a table eats, pays and rates on the guest page; the waiter records one rating at another table ──
  if not exists (select 1 from public.dish_ratings where store_id = v_ik and created_at > now() - interval '3 hours' and source = 'guest') then
    v_num := demo.sell(w, 'Island Kitchen', 'Waiter handheld', 'dine-in', 'T3', '[{"n":"ต้มยำกุ้ง"},{"n":"ข้าวกะเพราหมูสับ"},{"n":"ชาเย็น","q":2}]',
      null, 0, kc, 'Counter 1', '[{"t":"cash"}]', 'kds.kitchen.demo' || d);
    select x.id into v_order from public.orders x join public.dining_tables t on t.id = x.table_id
     where x.store_id = v_ik and t.name = 'T3' and x.status = 'paid' order by x.created_at desc limit 1;
    select t.qr_token into v_tok from public.dining_tables t where t.store_id = v_ik and t.name = 'T3';
    if v_order is not null and v_tok is not null then
      v_res := demo.svc(format($q$select public.guest_rate_dishes(%L, jsonb_build_object('ratings', (
          select jsonb_agg(jsonb_build_object('line_id', l.id, 'rating', case when m.name ->> 'th' = 'ต้มยำกุ้ง' then 2 else 5 end,
                                              'comment', case when m.name ->> 'th' = 'ต้มยำกุ้ง' then 'Too sour today' end))
            from public.order_lines l join public.menu_items m on m.id = l.item_id where l.order_id = %L and l.status <> 'void')))::text$q$, v_tok, v_order));
      raise notice 'guest rated today''s table: %', v_res;
    end if;
    -- another table: the waiter writes down what the guest said about the curry
    v_num := demo.sell(w, 'Island Kitchen', 'Waiter handheld', 'dine-in', 'T5', '[{"n":"แกงเขียวหวานไก่"}]',
      null, 0, kc, 'Counter 1', '[{"t":"cash"}]', 'kds.kitchen.demo' || d);
    select l.id into v_line from public.order_lines l join public.orders x on x.id = l.order_id join public.dining_tables t on t.id = x.table_id
     where x.store_id = v_ik and t.name = 'T5' and l.status <> 'void' and l.item_id = demo.item('Island Kitchen', 'แกงเขียวหวานไก่')
     order by x.created_at desc limit 1;
    if v_line is not null then
      perform demo.val(w, format($q$select public.record_dish_rating(jsonb_build_object('line_id', %L, 'rating', 5, 'comment', 'Guest asked for the recipe'))::text$q$, v_line));
    end if;
  end if;

  -- ── 5 · fridge KPIs: the walk-in's gap, and a day of freezer sensor readings with a defrost excursion ──
  select id into v_fr from public.fridges where store_id = v_ik and name = 'Walk-in chiller';
  select id into v_fz from public.fridges where store_id = v_ik and name = 'Freezer';
  if v_fr is not null and (select max_gap_min from public.fridges where id = v_fr) is null then
    perform demo.val(o, format($q$select public.set_fridge_gap(%L, 360)::text$q$, v_fr));
  end if;
  if v_fz is not null and not exists (select 1 from public.fridge_readings where fridge_id = v_fz and source = 'sensor') then
    v_day := today - 1;
    for i in 0..143 loop
      v_t := (v_day::timestamp + make_interval(mins => i * 10)) at time zone 'Asia/Bangkok';
      v_temp := case when i between 84 and 87 then (array[-150, -145, -160, -175])[i - 83] else -195 + (i % 5) * 2 end;   -- 14:00–14:30 defrost
      insert into public.fridge_readings (org_id, store_id, fridge_id, temp_t, source, out_of_range, created_at, alerted_at, ack_at, ack_by, ack_note)
      values (v_org, v_ik, v_fz, v_temp, 'sensor', v_temp > -180, v_t,
              case when i = 85 then v_t end, case when i = 85 then v_t + interval '12 minutes' end,
              case when i = 85 then demo.staff('manager.demo' || d) end, case when i = 85 then 'Defrost cycle, door shut, back below -18 by 14:40' end);
    end loop;
  end if;
  raise notice 'addons / ratings / fridge KPIs demo ready';
end $$;
