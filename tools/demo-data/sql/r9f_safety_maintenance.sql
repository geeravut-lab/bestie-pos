-- FOOD-SAFETY CHECKLISTS AND THE EQUIPMENT MAINTENANCE LOG (demo; needs migration 112 and the setup / full steps, best after ops6).
-- Island Kitchen gets:
--  * both modules switched on; five ready-made Thai checklists added by the owner (opening, closing, receiving fresh goods,
--    hot food temperatures, staff hygiene), dated a week back so the record has history;
--  * a week of filled checks: opening every day (one day late), hot food at lunch (one day a critical failure — a curry at 68 °C,
--    reheated to 80 °C, written down), receiving every morning; two due times left empty so the record shows "missed";
--    today one extra hot-food check filled by the cook through the app's own function;
--  * the equipment register: a fryer, the walk-in chiller (linked to the fridge log), a dishwasher and an ice machine, with plans
--    (oil every 7 days, condenser every 3 months, descale every month), two service records this month (an oil change done by the
--    cook, a dishwasher repair by a technician for 2,800.00 that fixed a reported breakdown) and one open breakdown of the ice
--    machine reported by the cashier. The month's cost is NOT posted to the P&L: the owner presses the button.
-- Written AS the owner / manager / cashier / cook through the same functions the screens call; the past checks are dated in the past
-- directly. Safe to run again: each part is skipped when it is already there.

do $$
declare
  d text := '@bestiedemo.example';
  o text := 'owner.demo@bestiedemo.example';
  mg text := 'manager.demo@bestiedemo.example';
  ck text := 'cashier.kitchen.demo@bestiedemo.example';
  cook text := 'kds.kitchen.demo@bestiedemo.example';
  v_ik uuid; v_org uuid; v_cook uuid; v_today date := (now() at time zone 'Asia/Bangkok')::date;
  p text; t public.food_safety_templates; it record; i int; v_day date; v_slot timestamptz; v_run uuid; v_at timestamptz; v_fail boolean;
  v_fryer uuid; v_chiller uuid; v_dish uuid; v_ice uuid; v_pl uuid; v_bd uuid; v_fridge uuid; v_failed int; v_crit int;
begin
  perform set_config('demo.org_name', '', true);
  v_ik := demo.store('Island Kitchen');
  v_org := demo.org();
  if v_ik is null then raise notice 'safety / maintenance skipped: run setup first'; return; end if;
  v_cook := demo.staff(cook);
  update public.stores set module_overrides = coalesce(module_overrides, '{}'::jsonb) || '{"food.safety": true, "equipment.maint": true}'::jsonb
   where id = v_ik;

  -- ── 1 · checklists ──
  foreach p in array array['opening', 'closing', 'receiving', 'hot_food', 'hygiene'] loop
    if not exists (select 1 from public.food_safety_templates where store_id = v_ik and preset = p) then
      perform demo.val(o, format($q$select public.add_food_safety_preset(jsonb_build_object('store_id', %L, 'preset', %L))::text$q$, v_ik, p));
    end if;
  end loop;
  update public.food_safety_templates set created_at = least(created_at, now() - interval '8 days') where store_id = v_ik;

  -- a week of filled checks (dated in the past directly; the function only accepts today's and yesterday's due times)
  if not exists (select 1 from public.food_safety_runs where store_id = v_ik) then
    for i in 1..7 loop
      v_day := v_today - i;
      for t in select * from public.food_safety_templates where store_id = v_ik and preset in ('opening', 'receiving', 'hot_food') loop
        for v_slot in select x from public.fs_slots(t, v_day) x where t.preset <> 'hot_food' or extract(hour from x at time zone 'Asia/Bangkok') = 13 loop
          continue when (t.preset = 'receiving' and i = 4) or (t.preset = 'opening' and i = 6);   -- two due times nobody filled
          v_run := gen_random_uuid();
          v_at := v_slot + case when t.preset = 'opening' and i = 2 then interval '55 minutes' else interval '5 minutes' end;  -- one late
          v_failed := 0; v_crit := 0;
          for it in select * from public.food_safety_items where template_id = t.id and active order by pos loop
            v_fail := t.preset = 'hot_food' and i = 3 and it.kind = 'number' and it.min_v = 750;
            insert into public.food_safety_answers (org_id, store_id, run_id, item_id, pos, kind, label, label_en, unit, min_v, max_v, critical,
                                                    yes, value_v, text_v, passed, action, action_note, has_photo)
            values (v_org, v_ik, v_run, it.id, it.pos, it.kind, it.label, it.label_en, it.unit, it.min_v, it.max_v, it.critical,
                    case when it.kind = 'yesno' then true end,
                    case when it.kind <> 'number' then null
                         when v_fail then 680
                         when it.min_v is not null then it.min_v + 40 + (i * 7) % 30
                         else coalesce(it.max_v, 0) - 15 - (i * 3) % 20 end,
                    case when it.kind = 'text' then (array['แกงเขียวหวาน', 'ต้มยำกุ้ง', 'ผัดกะเพรา'])[1 + i % 3]
                         when it.kind = 'photo' then null end,
                    not v_fail,
                    case when v_fail then 'redo' end,
                    case when v_fail then 'อุ่นใหม่จนได้ 80 °C แล้ววัดซ้ำ / reheated to 80 °C and measured again' end,
                    false);
            if v_fail then v_failed := v_failed + 1; v_crit := v_crit + 1; end if;
          end loop;
          insert into public.food_safety_runs (id, org_id, store_id, template_id, template_name, slot_at, on_time, failed, critical_failed, staff_id, created_at)
          values (v_run, v_org, v_ik, t.id, t.name, v_slot, v_at <= v_slot + make_interval(mins => t.grace_min), v_failed, v_crit, v_cook, v_at);
        end loop;
      end loop;
    end loop;
    -- today: one extra hot-food check by the cook, through the app's own function (a photo item would need a picture; hot food has none)
    select * into t from public.food_safety_templates where store_id = v_ik and preset = 'hot_food';
    perform demo.val(cook, format($q$select public.submit_food_safety_run(jsonb_build_object('client_id', gen_random_uuid(), 'template_id', %L,
      'note', 'Lunch line check', 'answers', (select jsonb_agg(case i.kind
          when 'text' then jsonb_build_object('item_id', i.id, 'text', 'Massaman curry')
          when 'number' then jsonb_build_object('item_id', i.id, 'value_v', coalesce(i.min_v, 0) + 50)
          else jsonb_build_object('item_id', i.id, 'yes', true) end order by i.pos)
        from public.food_safety_items i where i.template_id = %L and i.active)))::text$q$, t.id, t.id));
  end if;

  -- ── 2 · equipment ──
  if not exists (select 1 from public.equipment where store_id = v_ik) then
    select id into v_fridge from public.fridges where store_id = v_ik and name = 'Walk-in chiller';
    v_fryer := demo.val(mg, format($q$select public.save_equipment(jsonb_build_object('store_id', %L, 'name', 'หม้อทอด 2 ตะกร้า', 'kind', 'fryer', 'zone', 'Kitchen',
      'brand', 'Electrolux', 'model', 'EF-12', 'serial', 'EF12-55871', 'bought_on', '2025-03-15', 'warranty_until', '2027-03-15',
      'vendor', 'Samui Kitchen Service 081 234 5678'))::text$q$, v_ik))::uuid;
    v_chiller := demo.val(mg, format($q$select public.save_equipment(jsonb_build_object('store_id', %L, 'name', 'Walk-in chiller', 'kind', 'fridge', 'zone', 'Back store',
      'brand', 'Sanden', 'model', 'SWC-2000', 'bought_on', '2023-06-01', 'warranty_until', '2025-06-01', 'vendor', 'Phangan Cool 089 111 2222',
      'fridge_id', %L))::text$q$, v_ik, v_fridge))::uuid;
    v_dish := demo.val(mg, format($q$select public.save_equipment(jsonb_build_object('store_id', %L, 'name', 'เครื่องล้างจาน', 'kind', 'dishwasher', 'zone', 'Kitchen',
      'brand', 'Hobart', 'model', 'AM15', 'vendor', 'Samui Kitchen Service 081 234 5678'))::text$q$, v_ik))::uuid;
    v_ice := demo.val(mg, format($q$select public.save_equipment(jsonb_build_object('store_id', %L, 'name', 'เครื่องทำน้ำแข็ง', 'kind', 'ice', 'zone', 'Bar',
      'brand', 'Hoshizaki', 'model', 'IM-65'))::text$q$, v_ik))::uuid;
    v_pl := demo.val(mg, format($q$select public.save_equipment_plan(jsonb_build_object('equipment_id', %L, 'task', 'เปลี่ยนน้ำมันทอด / change the frying oil',
      'every_days', 7, 'first_due', %L))::text$q$, v_fryer, v_today - 12))::uuid;
    perform demo.val(mg, format($q$select public.save_equipment_plan(jsonb_build_object('equipment_id', %L, 'task', 'ล้างคอยล์ร้อน / clean the condenser',
      'every_months', 3, 'first_due', %L))::text$q$, v_chiller, v_today - 3));
    perform demo.val(mg, format($q$select public.save_equipment_plan(jsonb_build_object('equipment_id', %L, 'task', 'ล้างตะกรัน / descale',
      'every_months', 1, 'first_due', %L))::text$q$, v_dish, v_today + 9));
    -- the oil change five days ago, by the cook (moves the plan a week on)
    perform demo.val(mg, format($q$select public.record_equipment_service(jsonb_build_object('client_id', gen_random_uuid(), 'equipment_id', %L, 'plan_id', %L,
      'kind', 'planned', 'done_on', %L, 'done_by', %L, 'cost', 45000, 'parts', 'น้ำมันปาล์ม 18 ลิตร'))::text$q$, v_fryer, v_pl, v_today - 5, v_cook));
    -- the dishwasher stopped rinsing hot: reported by the cashier, fixed by a technician
    v_bd := gen_random_uuid();
    perform demo.val(ck, format($q$select public.report_breakdown(jsonb_build_object('client_id', %L, 'equipment_id', %L,
      'problem', 'น้ำล้างไม่ร้อน วัดได้ 60 °C / final rinse only 60 °C', 'urgent', true))::text$q$, v_bd, v_dish));
    perform demo.run(mg, format($q$select public.set_breakdown_status(jsonb_build_object('id', %L, 'status', 'in_repair', 'note', 'ช่างจะเข้ามาพรุ่งนี้'))$q$, v_bd));
    perform demo.val(mg, format($q$select public.record_equipment_service(jsonb_build_object('client_id', gen_random_uuid(), 'equipment_id', %L, 'breakdown_id', %L,
      'kind', 'repair', 'done_on', %L, 'technician', 'Samui Kitchen Service', 'cost', 280000, 'parts', 'heating element 9 kW',
      'note', 'rinse back to 84 °C'))::text$q$, v_dish, v_bd, greatest(v_today - 2, date_trunc('month', v_today)::date)));
    -- the ice machine, still open
    perform demo.val(ck, format($q$select public.report_breakdown(jsonb_build_object('client_id', gen_random_uuid(), 'equipment_id', %L,
      'problem', 'ทำน้ำแข็งช้า มีน้ำหยด / slow, dripping water', 'urgent', false))::text$q$, v_ice));
  end if;
  raise notice 'safety / maintenance: % checklists, % runs, % equipment, % open breakdowns',
    (select count(*) from public.food_safety_templates where store_id = v_ik), (select count(*) from public.food_safety_runs where store_id = v_ik),
    (select count(*) from public.equipment where store_id = v_ik), (select count(*) from public.equipment_breakdowns where store_id = v_ik and status <> 'fixed');
end $$;
