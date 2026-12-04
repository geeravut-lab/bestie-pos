-- DAILY P&L, EXPENSES AND THE INCENTIVE POOL (restaurant ops round 3, owner order 4 Dec; needs migration 102 and the earlier steps).
-- Island Kitchen gets its running costs as the owner would type them — rent and salaries per month, gas per month, staff meals
-- per head per day, card / QR fees as a share of sales, a fridge repair yesterday — the shop's targets (food cost 35 %, net 10 %,
-- waste band 0.3–0.5 % of purchases, 500 baht per winning day), and time-clock days for the team over the last two weeks so the
-- incentive pool has days worked to split. Written AS the owner; rows are added only when missing, so the step is safe to run again.

do $$
declare
  oa text := 'owner.demo@bestiedemo.example';
  ik text := 'Island Kitchen';
  r record;
  v_staff uuid;
  d integer;
begin
  perform set_config('demo.org_name', '', true);
  if demo.store(ik) is null then raise notice 'pnl step skipped: run setup first'; return; end if;

  for r in select * from (values
    ('ค่าเช่าร้าน', 'rent', 'monthly', 1200000, null::int, null::int),
    ('เงินเดือนพนักงาน', 'salary', 'monthly', 4500000, null, null),
    ('ค่าแก๊สและไฟฟ้า', 'utilities', 'monthly', 600000, null, null),
    ('อาหารพนักงาน (ต่อคนต่อวัน)', 'staff_meal', 'per_head', 6000, null, null),
    ('ค่าธรรมเนียมบัตร / QR', 'card_fees', 'pct_sales', null, 220, null),
    ('ซ่อมตู้เย็น', 'repairs', 'one_off', 350000, null, -1),
    ('เผื่อของเสีย (% ของยอดซื้อ)', 'waste', 'pct_purchases', null, 40, null)
  ) as t(name, category, driver, amount, bps, day_offset) loop
    if not exists (select 1 from public.shop_expenses where store_id = demo.store(ik) and name = r.name) then
      perform demo.run(oa, format($q$insert into public.shop_expenses (org_id, store_id, name, category, driver, amount, bps, on_date, from_date)
        values (%L, %L, %L, %L, %L, %s, %s, %s, %L)$q$,
        demo.org(), demo.store(ik), r.name, r.category, r.driver,
        coalesce(r.amount::text, 'null'), coalesce(r.bps::text, 'null'),
        case when r.day_offset is null then 'null' else quote_literal((now() at time zone 'Asia/Bangkok')::date + r.day_offset) end,
        ((now() at time zone 'Asia/Bangkok')::date - 60)::text));
    end if;
  end loop;

  if not exists (select 1 from public.store_pnl_settings where store_id = demo.store(ik)) then
    perform demo.run(oa, format($q$insert into public.store_pnl_settings (store_id, org_id, food_cost_target_bps, net_margin_target_bps, waste_low_bps, waste_high_bps, win_rule, incentive_per_day, alerts)
      values (%L, %L, 3500, 1000, 30, 50, 'both', 50000, true)$q$, demo.store(ik), demo.org()));
  end if;

  -- the team's time clock over the last 31 days (a day off each now and then), only where the person has none that day
  for v_staff in select s.id from public.staff s where s.org_id = demo.org() and s.active and s.store_id = demo.store(ik) loop
    for d in 1..31 loop
      continue when (abs(hashtext(v_staff::text || d::text)) % 7) = 0;
      if not exists (select 1 from public.time_entries t where t.staff_id = v_staff
                       and (t.clock_in at time zone 'Asia/Bangkok')::date = (now() at time zone 'Asia/Bangkok')::date - d) then
        insert into public.time_entries (org_id, store_id, staff_id, clock_in, clock_out, source, note)
        values (demo.org(), demo.store(ik), v_staff,
                (((now() at time zone 'Asia/Bangkok')::date - d)::timestamp + interval '10 hours') at time zone 'Asia/Bangkok',
                (((now() at time zone 'Asia/Bangkok')::date - d)::timestamp + interval '19 hours') at time zone 'Asia/Bangkok', 'manager', 'demo');
      end if;
    end loop;
  end loop;
end $$;

select 'pnl: ' || (select count(*) from public.shop_expenses e join public.stores s on s.id = e.store_id where s.name = 'Island Kitchen') || ' expenses, '
  || (select count(*) from public.time_entries t join public.stores s on s.id = t.store_id where s.name = 'Island Kitchen') || ' time-clock days';
