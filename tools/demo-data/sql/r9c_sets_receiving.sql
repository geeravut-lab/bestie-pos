-- SET MENUS ON THE KITCHEN SIDE AND IN REPORTS, scale labels with a check digit (demo of migration 109; needs the setup and
-- recipes steps). Island Kitchen gets:
--  * a lunch set (250.00, no station of its own) = spring rolls (kitchen) + Thai iced tea (bar) + a main of choice (pad Thai or
--    green curry, an option that stands for the dish) — so the kitchen screen / ticket shows the food, the bar the tea;
--  * two set bills paid today (one ×2 with green curry, one with pad Thai) for "spread set sales over their dishes" in Reports,
--    and one set bill sent and still open, so the kitchen display shows a set right now;
--  * the fresh-market supplier with a scale-label layout that has a price check digit (prefix 22, item 4, check, price 5).
-- Written AS the owner / cashier through the app's own tables and functions; safe to run again (it skips what exists).

create or replace function demo.sell_set(p_store text, p_set text, p_choice text, p_qty int, p_at timestamptz, p_pay boolean) returns uuid
language plpgsql as $$
declare
  oa text := 'owner.demo@bestiedemo.example'; kc text := 'cashier.kitchen.demo@bestiedemo.example';
  v_org uuid := demo.org(); v_store uuid := demo.store(p_store); v_order uuid := gen_random_uuid();
  v_dev uuid := demo.device(p_store, 'Counter 1'); v_letter text; v_n int; v_date date := (p_at at time zone 'Asia/Bangkok')::date;
  mi public.menu_items%rowtype; v_opt public.modifier_options%rowtype;
begin
  select code into v_letter from public.devices where id = v_dev;
  select count(*) + 1 into v_n from public.orders where store_id = v_store and business_date = v_date and number ~ ('^' || v_letter || '[0-9]+$');
  perform demo.run(kc, format($q$insert into public.orders (id, org_id, store_id, number, business_date, channel, opened_by, device_id, created_at)
     values (%L, %L, %L, %L, %L, 'takeaway', %L, %L, %L)$q$,
     v_order, v_org, v_store, v_letter || lpad(v_n::text, 3, '0'), v_date, demo.staff(kc), v_dev, p_at));
  select * into mi from public.menu_items where id = demo.item(p_store, p_set);
  select o.* into v_opt from public.modifier_options o join public.modifier_option_dishes od on od.option_id = o.id
   where od.menu_item_id = demo.item(p_store, p_choice) and o.store_id = v_store limit 1;
  -- the database writes the set's dishes onto the line by itself (order_lines.parts)
  perform demo.run(kc, format($q$insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, station, created_by, created_at)
     values (%L, %L, %L, %L, %L::jsonb, %s, %s, %L::jsonb, null, %L, %L)$q$,
     v_org, v_store, v_order, mi.id, mi.name::text, (mi.prices ->> 'base')::int, p_qty,
     jsonb_build_array(jsonb_build_object('id', v_opt.id, 'name', v_opt.name, 'priceDelta', 0))::text, demo.staff(kc), p_at));
  perform demo.run(kc, format($q$update public.order_lines set status = 'sent', sent_at = %L where order_id = %L and status = 'new'$q$, p_at + interval '1 minute', v_order));
  if p_pay then perform demo.pay_order(v_order, kc, 'Counter 1', '[{"t":"cash"}]', p_at + interval '40 minutes'); end if;
  return v_order;
end $$;

do $$
declare
  ik text := 'Island Kitchen';
  oa text := 'owner.demo@bestiedemo.example';
  v_store uuid; v_org uuid; v_set uuid; v_cat uuid; v_grp uuid; v_opt uuid; d record; v_now timestamptz := now();
begin
  perform set_config('demo.org_name', '', true);
  v_store := demo.store(ik); v_org := demo.org();
  if v_store is null then raise notice 'sets step skipped: run setup first'; return; end if;

  -- 1. the lunch set and its dishes
  v_set := demo.item(ik, 'ชุดกลางวันเลือกจานหลัก');
  if v_set is null then
    select category_id into v_cat from public.menu_items where id = demo.item(ik, 'ผัดไทยกุ้งสด');
    v_grp := demo.val(oa, format($q$insert into public.modifier_groups (org_id, store_id, name, min_select, max_select)
      values (%L, %L, '{"th":"เลือกจานหลัก","en":"Choose a main"}', 1, 1) returning id::text$q$, v_org, v_store))::uuid;
    v_set := demo.val(oa, format($q$insert into public.menu_items (org_id, store_id, category_id, name, prices, station, modifier_group_ids, sort)
      values (%L, %L, %L, '{"th":"ชุดกลางวันเลือกจานหลัก","en":"Lunch set (choose a main)"}', '{"base":25000}', null, array[%L]::uuid[], 9) returning id::text$q$,
      v_org, v_store, v_cat, v_grp))::uuid;
    perform demo.run(oa, format($q$insert into public.menu_set_parts (org_id, store_id, set_item_id, part_item_id, quantity) values
      (%1$L, %2$L, %3$L, %4$L, 1), (%1$L, %2$L, %3$L, %5$L, 1)$q$,
      v_org, v_store, v_set, demo.item(ik, 'ปอเปี๊ยะทอด'), demo.item(ik, 'ชาเย็น')));
    for d in select * from (values (1, 'ผัดไทยกุ้งสด', 'Pad Thai'), (2, 'แกงเขียวหวานไก่', 'Green curry')) x(s, th, en) loop
      v_opt := demo.val(oa, format($q$insert into public.modifier_options (org_id, store_id, group_id, name, price_delta, sort)
        values (%L, %L, %L, %L::jsonb, 0, %s) returning id::text$q$, v_org, v_store, v_grp, jsonb_build_object('th', d.th, 'en', d.en)::text, d.s))::uuid;
      perform demo.run(oa, format($q$insert into public.modifier_option_dishes (option_id, org_id, store_id, menu_item_id) values (%L, %L, %L, %L)$q$,
        v_opt, v_org, v_store, demo.item(ik, d.th)));
    end loop;
  end if;

  -- 2. set bills: two paid today, one sent and still open (the kitchen / bar screens show it)
  if not exists (select 1 from public.order_lines where item_id = v_set and parts is not null) then
    perform demo.sell_set(ik, 'ชุดกลางวันเลือกจานหลัก', 'แกงเขียวหวานไก่', 2, v_now - interval '3 hours', true);
    perform demo.sell_set(ik, 'ชุดกลางวันเลือกจานหลัก', 'ผัดไทยกุ้งสด', 1, v_now - interval '2 hours', true);
    perform demo.sell_set(ik, 'ชุดกลางวันเลือกจานหลัก', 'ผัดไทยกุ้งสด', 1, v_now - interval '4 minutes', false);
  end if;

  -- 3. a fresh-market supplier whose scale prints the price with a check digit (try 2201237012509 in "Try a label")
  if not exists (select 1 from public.suppliers where store_id = v_store and name = 'ตลาดสดโต้รุ่ง') then
    perform demo.run(oa, format($q$insert into public.suppliers (org_id, store_id, name, phone, scale_layout)
      values (%L, %L, 'ตลาดสดโต้รุ่ง', '077-000-333', '{"prefix":"22","item_digits":4,"value":"price","value_digits":5,"decimals":2,"value_check":true}')$q$,
      v_org, v_store));
  end if;
  raise notice 'sets step done';
end $$;
