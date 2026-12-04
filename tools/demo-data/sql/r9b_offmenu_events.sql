-- OFF-MENU DISHES AND EVENTS, PART 2 (restaurant ops round 4, part 2 demo; needs migration 108 and the `events` step).
-- Island Kitchen gets:
--  * an off-menu dish keyed by the CASHIER (who has no price.override) and approved with the owner's PIN (1234): the line carries
--    the approver and the audit log names them;
--  * that dish is BASED ON "ข้าวกะเพราหมูสับ": its first recipe ingredient is swapped for chicken thigh (with a new amount) and an
--    egg is added, so when the bill is paid the swapped recipe leaves stock and the review queue shows the line as costed from
--    its base dish;
--  * the slot-booking module, a "Chef's Table night" tour slot on the date of next month's Chef's Table (the copy made by the
--    `events` step) with a booking of 4 seats and a PromptPay deposit, and the event linked to that slot.
-- Written AS the cashier / owner through the app's own functions; safe to run again (it skips what exists).

do $$
declare
  ik text := 'Island Kitchen';
  oa text := 'owner.demo@bestiedemo.example'; kc text := 'cashier.kitchen.demo@bestiedemo.example';
  v_org uuid; v_store uuid; v_dev uuid; v_order uuid := gen_random_uuid(); v_letter text; v_n int;
  v_at timestamptz := now() - interval '40 minutes'; v_date date := (now() at time zone 'Asia/Bangkok')::date;
  v_base uuid; v_from uuid; v_chicken uuid; v_egg uuid; v_ans jsonb; v_change jsonb;
  v_ev uuid; v_slot uuid; v_book jsonb;
begin
  perform set_config('demo.org_name', '', true);
  v_store := demo.store(ik); v_org := demo.org();
  if v_store is null then raise notice 'offmenu / events part 2 step skipped: run setup first'; return; end if;

  -- 1. an off-menu dish based on a menu item, approved with the owner's PIN (only once)
  if not exists (select 1 from public.order_lines where store_id = v_store and off_menu and offmenu_approved_by is not null) then
    v_dev := demo.device(ik, 'Counter 1');
    v_base := demo.item(ik, 'ข้าวกะเพราหมูสับ');
    select rl.item_id into v_from from public.recipe_lines rl where rl.menu_item_id = v_base order by rl.quantity desc limit 1;
    select id into v_chicken from public.stock_items where store_id = v_store and name ->> 'th' = 'สะโพกไก่' and deleted_at is null;
    select id into v_egg from public.stock_items where store_id = v_store and name ->> 'th' = 'ไข่ไก่' and deleted_at is null;
    v_change := jsonb_strip_nulls(jsonb_build_object('item_id', v_base,
      'swaps', case when v_from is not null and v_chicken is not null and v_from <> v_chicken
                    then jsonb_build_array(jsonb_build_object('from', v_from, 'to', v_chicken, 'qty', 120)) end,
      'add', case when v_egg is not null then jsonb_build_array(jsonb_build_object('item_id', v_egg, 'qty', 1)) end));
    select code into v_letter from public.devices where id = v_dev;
    select count(*) + 1 into v_n from public.orders where store_id = v_store and business_date = v_date and number ~ ('^' || v_letter || '[0-9]+$');
    perform demo.run(kc, format($q$insert into public.orders (id, org_id, store_id, number, business_date, channel, opened_by, device_id, created_at)
       values (%L, %L, %L, %L, %L, 'takeaway', %L, %L, %L)$q$,
       v_order, v_org, v_store, v_letter || lpad(v_n::text, 3, '0'), v_date, demo.staff(kc), v_dev, v_at));
    v_ans := demo.val(kc, format($q$select public.add_offmenu_with_manager(jsonb_build_object('order_id', %L, 'line_id', gen_random_uuid(),
        'name', 'กะเพราไก่ไข่ดาวพิเศษ', 'unit_price', 16000, 'quantity', 1, 'station', 'kitchen', 'staff_id', %L,
        'manager_id', %L, 'manager_pin', '1234', 'base', %L::jsonb))::text$q$,
      v_order, demo.staff(kc), demo.staff(oa), v_change))::jsonb;
    if v_ans ->> 'ok' = 'true' then
      perform demo.run(kc, format($q$update public.order_lines set status = 'sent', sent_at = %L where order_id = %L and status = 'new'$q$, v_at + interval '2 minutes', v_order));
      perform demo.pay_order(v_order, kc, 'Counter 1', '[{"t":"cash"}]', v_at + interval '30 minutes');
    else
      raise notice 'offmenu part 2: the owner''s PIN was not accepted (%), the demo bill stays open and empty', v_ans;
    end if;
  end if;

  -- 2. next month's Chef's Table sells its seats through a tour slot
  select id into v_ev from public.events where store_id = v_store and name = 'Chef''s Table · เชฟรับเชิญ' and event_date > v_date order by event_date limit 1;
  if v_ev is not null and (select slot_id from public.events where id = v_ev) is null then
    update public.stores set module_overrides = coalesce(module_overrides, '{}'::jsonb) || '{"slots.booking": true}'::jsonb where id = v_store;
    select id into v_slot from public.tour_slots where store_id = v_store and title ->> 'en' = 'Chef''s Table night' and status = 'open';
    if v_slot is null then
      v_slot := demo.val(oa, format($q$select public.save_tour_slot(jsonb_build_object('store_id', %L,
          'title', '{"th":"คืนเชฟเทเบิล","en":"Chef''s Table night"}'::jsonb,
          'starts_at', ((select event_date from public.events where id = %L)::text || ' 19:00:00+07')::timestamptz,
          'duration_min', 180, 'capacity', 10, 'price', 250000))::text$q$, v_store, v_ev))::uuid;
      v_book := demo.val(oa, format($q$select public.book_tour(jsonb_build_object('slot_id', %L, 'guest_name', 'Lena Fischer', 'phone', '0999000210',
          'seats', 4, 'client_id', gen_random_uuid()))::text$q$, v_slot))::jsonb;
      perform demo.run(oa, format($q$select public.take_tour_deposit(jsonb_build_object('booking_id', %L, 'amount', 300000, 'method', 'promptpay'))$q$,
        (v_book ->> 'id')::uuid));
    end if;
    perform demo.val(oa, format($q$select public.link_event_slot(jsonb_build_object('event_id', %L, 'slot_id', %L))::text$q$, v_ev, v_slot));
  end if;
end $$;

select 'offmenu / events part 2: ' || (select count(*) from public.order_lines l join public.stores s on s.id = l.store_id
  where s.name = 'Island Kitchen' and l.off_menu and l.offmenu_approved_by is not null) || ' PIN-approved off-menu lines, '
  || (select count(*) from public.events e join public.stores s on s.id = e.store_id where s.name = 'Island Kitchen' and e.slot_id is not null)
  || ' events linked to a tour slot';
