-- COMPS, EXCEPTIONS AND THE INCENTIVE GATES (restaurant ops round 3 leftovers demo; needs migration 107 and the `pnl` step).
-- Island Kitchen gets:
--  * two comped bills today, approved with the demo manager's PIN (1234): a food blogger's lunch (marketing) and a table whose
--    soup came out cold (service recovery); each is closed by the till at 0 through its normal closing, so its stock is deducted
--    and its cost shows as the "Comps" line of the daily P&L;
--  * a few exceptions on the counter till for the exceptions screen: a 10 % manager discount, a sent line cancelled with the
--    manager's PIN, and six drawer openings without a sale (above the default threshold of five);
--  * the shop's exception thresholds (the defaults, a cash difference of up to 100.00) and the incentive gates: a food-cost floor
--    of 15 %, a 1–2 star review cap of 20 % and the 2-day cut-off; the days whose cut-off has passed are frozen.
-- Written AS the cashier / manager / owner through the app's own functions; safe to run again (it skips what exists).

create or replace function demo.r9a_bill(p_store text, p_by text, p_device text, p_items text[], p_qty int default 1) returns uuid
language plpgsql as $$
declare
  v_org uuid := demo.org(); v_store uuid := demo.store(p_store); v_order uuid := gen_random_uuid();
  v_dev uuid := demo.device(p_store, p_device); v_letter text; v_n int; v_date date := (now() at time zone 'Asia/Bangkok')::date;
  mi public.menu_items%rowtype; n text;
begin
  select code into v_letter from public.devices where id = v_dev;
  select count(*) + 1 into v_n from public.orders where store_id = v_store and business_date = v_date and number ~ ('^' || v_letter || '[0-9]+$');
  perform demo.run(p_by, format($q$insert into public.orders (id, org_id, store_id, number, business_date, channel, opened_by, device_id)
     values (%L, %L, %L, %L, %L, 'takeaway', %L, %L)$q$,
     v_order, v_org, v_store, v_letter || lpad(v_n::text, 3, '0'), v_date, demo.staff(p_by), v_dev));
  foreach n in array p_items loop
    select * into mi from public.menu_items where id = demo.item(p_store, n);
    perform demo.run(p_by, format($q$insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, station, created_by)
       values (%L, %L, %L, %L, %L::jsonb, %s, %s, '[]', %L, %L)$q$,
       v_org, v_store, v_order, mi.id, mi.name::text, coalesce((mi.prices ->> 'takeaway')::int, (mi.prices ->> 'base')::int), p_qty, mi.station, demo.staff(p_by)));
  end loop;
  perform demo.run(p_by, format($q$update public.order_lines set status = 'sent', sent_at = now() where order_id = %L and status = 'new'$q$, v_order));
  return v_order;
end $$;

-- the till closes a comped bill (now worth 0) with its own receipt series and no payment
create or replace function demo.r9a_close_zero(p_order uuid, p_by text, p_store text, p_device text) returns void language plpgsql as $$
declare dev uuid := demo.device(p_store, p_device); dcode text; v_no text;
begin
  select code into dcode from public.devices where id = dev;
  v_no := dcode || '-' || lpad(((select count(*) from public.receipts where device_id = dev and number like dcode || '-%') + 1)::text, 6, '0');
  perform demo.run(p_by, format('select public.close_order(%L::jsonb)', (demo.bill(p_order) || jsonb_build_object('order_id', p_order, 'device_id', dev,
    'staff_id', demo.staff(p_by), 'issued_at', now(), 'lang', 'th', 'payments', '[]'::jsonb, 'receipt_number', v_no))::text));
end $$;

do $$
declare
  ik text := 'Island Kitchen';
  oa text := 'owner.demo@bestiedemo.example';
  ma text := 'manager.demo@bestiedemo.example';
  kc text := 'cashier.kitchen.demo@bestiedemo.example';
  v_store uuid; v_order uuid; c record; v_line uuid;
begin
  perform set_config('demo.org_name', '', true);
  v_store := demo.store(ik);
  if v_store is null or demo.staff(ma) is null then raise notice 'comps step skipped: run setup first'; return; end if;

  -- 1. two comps, approved with the manager's PIN, closed at 0 by the counter till
  for c in select * from (values
    ('marketing', 'คุณมิ้นท์ (food blogger)', 'รีวิวเมนูใหม่ลงเพจ', array['ต้มยำกุ้ง', 'แกงเขียวหวานไก่']),
    ('service_recovery', 'โต๊ะ 4', 'ซุปมาเย็น เลี้ยงแทนคำขอโทษ', array['ต้มยำกุ้ง'])
  ) as t(reason, guest, purpose, items) loop
    continue when exists (select 1 from public.order_comps where store_id = v_store and guest_name = c.guest);
    v_order := demo.r9a_bill(ik, kc, 'Counter 1', c.items);
    perform demo.val(kc, format($q$select public.comp_order_with_manager(jsonb_build_object('order_id', %L, 'reason', %L, 'guest_name', %L,
      'purpose', %L, 'staff_id', %L, 'manager_id', %L, 'manager_pin', '1234'))::text$q$,
      v_order, c.reason, c.guest, c.purpose, demo.staff(kc), demo.staff(ma)));
    perform demo.r9a_close_zero(v_order, kc, ik, 'Counter 1');
  end loop;

  -- 2. exceptions on the counter till: a manager discount, a sent line cancelled with the manager's PIN, the drawer opened six times
  if not exists (select 1 from public.audit_log where store_id = v_store and action = 'order.discount' and detail ->> 'reason' = 'ลูกค้าประจำ (demo)') then
    v_order := demo.r9a_bill(ik, kc, 'Counter 1', array['แกงเขียวหวานไก่', 'ต้มยำกุ้ง']);
    perform demo.val(kc, format($q$select public.discount_with_manager(jsonb_build_object('order_id', %L, 'kind', 'percent', 'value', 1000,
      'reason', 'ลูกค้าประจำ (demo)', 'manager_id', %L, 'manager_pin', '1234'))::text$q$, v_order, demo.staff(ma)));
    select id into v_line from public.order_lines where order_id = v_order and status <> 'void' order by unit_price desc limit 1;
    perform demo.val(kc, format($q$select public.void_line_with_manager(jsonb_build_object('line_id', %L, 'reason', 'สั่งผิดจาน', 'manager_id', %L,
      'manager_pin', '1234'))::text$q$, v_line, demo.staff(ma)));
    perform demo.pay_order(v_order, kc, 'Counter 1', '[{"t":"cash"}]');
    perform demo.val(kc, format($q$select public.record_drawer_open(%L, array[now(), now() - interval '20 minutes', now() - interval '40 minutes',
      now() - interval '60 minutes', now() - interval '80 minutes', now() - interval '100 minutes'])::text$q$, demo.device(ik, 'Counter 1')));
  end if;

  -- 3. the thresholds and the incentive gates (as the owner would set them), then freeze the days whose cut-off has passed
  if not exists (select 1 from public.store_exception_settings where store_id = v_store) then
    perform demo.val(oa, format($q$select public.save_exception_settings(jsonb_build_object('store_id', %L, 'void_rate_bps', 200, 'discount_bps', 500,
      'comp_bps', 300, 'return_bps', 300, 'offmenu_max', 10, 'drawer_max', 5, 'variance_max', 10000))::text$q$, v_store));
  end if;
  if not exists (select 1 from public.store_incentive_gates where store_id = v_store) then
    perform demo.val(oa, format($q$select public.save_incentive_gates(jsonb_build_object('store_id', %L, 'food_cost_floor_bps', 1500,
      'feedback_cap_bps', 2000, 'freeze_days', 2))::text$q$, v_store));
  end if;
  perform demo.svc('select public.pnl_freeze_due()::text');
end $$;

drop function demo.r9a_bill(text, text, text, text[], int);
drop function demo.r9a_close_zero(uuid, text, text, text);
