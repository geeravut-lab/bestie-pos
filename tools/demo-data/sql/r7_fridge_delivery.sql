-- RESTAURANT OPS ROUND 6 (owner order 4 Dec; needs migration 106 and the setup / extras / full steps): Island Kitchen gets
--  * the fridge log switched on, two fridges (a walk-in chiller logged twice a day, a freezer once a day) and a week of readings —
--    one of them 8.2 °C three days ago, written with its corrective action and acknowledged by the manager 15 minutes later;
--  * two more LINE MAN orders through the intake, paid by the platform and handed to riders, one of them with a shop-paid XMAS
--    promotion; the platform's weekly statement imported: two orders match, the promoted one differs (the platform took 35.00, the
--    bill says 30.00);
--  * the holding-company feed set up with a placeholder address and SWITCHED OFF (nothing is pushed until the owner types the
--    holding company's real address), with the two days before yesterday already kept as version 1 and shown as sent.
-- Written AS the owner / manager / cashier through the same functions the screens call; readings and the feed's past runs are dated
-- in the past directly. Safe to run again: each part is skipped when it is already there.

create or replace function demo.send_lines(p_by text, p_order uuid) returns void language plpgsql as $$
begin
  perform demo.run(p_by, format($q$update public.order_lines set status = 'sent', sent_at = now() where order_id = %L and status = 'new'$q$, p_order));
end $$;
grant execute on function demo.send_lines(text, uuid) to authenticated;

do $$
declare
  d text := '@bestiedemo.example';
  o text := 'owner.demo@bestiedemo.example';
  mg text := 'manager.demo@bestiedemo.example';
  ck text := 'cashier.kitchen.demo@bestiedemo.example';
  v_ik uuid; v_org uuid; v_fr uuid; v_fz uuid; v_cook uuid; v_mgr uuid; v_day date; i int;
  v_pf uuid; v_tok text; v_res jsonb; v_ord uuid; v_b jsonb; v_lines jsonb := '[]'::jsonb; r record; v_st uuid;
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  perform set_config('demo.org_name', '', true);
  v_ik := demo.store('Island Kitchen');
  v_org := demo.org();
  if v_ik is null then raise notice 'ops6 skipped: run setup first'; return; end if;
  v_cook := demo.staff('kds.kitchen.demo' || d);
  v_mgr := demo.staff(mg);

  -- ── 1 · the fridge log ──
  update public.stores set module_overrides = coalesce(module_overrides, '{}'::jsonb) || '{"fridge.log": true}'::jsonb where id = v_ik;
  if not exists (select 1 from public.fridges where store_id = v_ik) then
    v_fr := demo.val(o, format($q$select public.save_fridge(jsonb_build_object('store_id', %L, 'name', 'Walk-in chiller', 'kind', 'fridge', 'min_t', 0, 'max_t', 50, 'per_day', 2))::text$q$, v_ik))::uuid;
    v_fz := demo.val(o, format($q$select public.save_fridge(jsonb_build_object('store_id', %L, 'name', 'Freezer', 'kind', 'freezer', 'min_t', -250, 'max_t', -180, 'per_day', 1))::text$q$, v_ik))::uuid;
    update public.fridges set created_at = now() - interval '8 days' where id in (v_fr, v_fz);
    for i in 1..7 loop
      v_day := v_today - i;
      insert into public.fridge_readings (org_id, store_id, fridge_id, temp_t, source, out_of_range, staff_id, created_at)
      values (v_org, v_ik, v_fr, 30 + (i * 3) % 12, 'manual', false, v_cook, (v_day::timestamp + interval '9 hours 50 minutes') at time zone 'Asia/Bangkok'),
             (v_org, v_ik, v_fz, -200 + (i * 7) % 15, 'manual', false, v_cook, (v_day::timestamp + interval '9 hours 55 minutes') at time zone 'Asia/Bangkok');
      if i = 3 then
        -- the afternoon the door was left open: 8.2 °C, written down with what was done, acknowledged by the manager 15 minutes later
        insert into public.fridge_readings (org_id, store_id, fridge_id, temp_t, source, out_of_range, action, staff_id, created_at, alerted_at, ack_at, ack_by, ack_note)
        values (v_org, v_ik, v_fr, 82, 'manual', true, 'Door was left open after the delivery; closed it, moved the seafood to the freezer, re-checked at 16:30 (4.1 °C)',
                v_cook, (v_day::timestamp + interval '16 hours') at time zone 'Asia/Bangkok', (v_day::timestamp + interval '16 hours') at time zone 'Asia/Bangkok',
                (v_day::timestamp + interval '16 hours 15 minutes') at time zone 'Asia/Bangkok', v_mgr, 'Checked the seafood, all fine');
        insert into public.fridge_readings (org_id, store_id, fridge_id, temp_t, source, out_of_range, note, staff_id, created_at)
        values (v_org, v_ik, v_fr, 41, 'manual', false, 'Re-check after the door', v_cook, (v_day::timestamp + interval '16 hours 30 minutes') at time zone 'Asia/Bangkok');
      else
        insert into public.fridge_readings (org_id, store_id, fridge_id, temp_t, source, out_of_range, staff_id, created_at)
        values (v_org, v_ik, v_fr, 28 + (i * 5) % 14, 'manual', false, v_cook, (v_day::timestamp + interval '16 hours') at time zone 'Asia/Bangkok');
      end if;
    end loop;
  end if;

  -- ── 2 · delivery money and a platform statement ──
  select id into v_pf from public.delivery_platforms where store_id = v_ik and code = 'lineman' limit 1;
  if v_pf is not null and not exists (select 1 from public.delivery_statements where store_id = v_ik) then
    v_tok := demo.val(o, format($q$select public.rotate_delivery_token(%L)$q$, v_pf));
    for r in select * from (values ('LM-DEMO-2', 'Mia', 'ข้าวกะเพราหมูสับ', 3), ('LM-DEMO-3', 'Tom', 'ชาเย็น', 2)) as x(ref, who, dish, qty) loop
      continue when exists (select 1 from public.orders where delivery_platform_id = v_pf and external_ref = r.ref);
      v_res := demo.svc(format($q$select public.delivery_intake(%L, jsonb_build_object('ref', %L, 'name', %L, 'address', 'Haad Rin, Koh Phangan',
          'items', jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', %s))))::text$q$, v_tok, r.ref, r.who, demo.item('Island Kitchen', r.dish), r.qty))::jsonb;
      v_ord := (v_res ->> 'order_id')::uuid;
      if v_ord is null then raise notice 'delivery intake refused: %', v_res; continue; end if;
      perform demo.send_lines(ck, v_ord);
      v_b := demo.bill(v_ord);
      perform demo.run(ck, format($q$select public.close_delivery_order(%L::jsonb)$q$,
        (v_b || jsonb_build_object('order_id', v_ord, 'payment_id', gen_random_uuid(), 'device_id', demo.device('Island Kitchen', 'Counter 1'),
                                   'staff_id', demo.staff(ck), 'issued_at', now(), 'lang', 'th'))::text));
      perform demo.run(ck, format($q$select public.stamp_delivery_handover(jsonb_build_object('order_id', %L, 'rider', %L))$q$, v_ord, 'LINE MAN rider ' || right(r.ref, 1)));
    end loop;
    -- the XMAS promotion the shop pays on LM-DEMO-2 (30.00), and the campaign tag on LM-DEMO-1 too
    select id into v_ord from public.orders where delivery_platform_id = v_pf and external_ref = 'LM-DEMO-2';
    if v_ord is not null then
      perform demo.run(o, format($q$select public.set_delivery_money(jsonb_build_object('order_id', %L, 'promo', 3000, 'campaign', 'XMAS'))$q$, v_ord));
    end if;
    select id into v_ord from public.orders where delivery_platform_id = v_pf and external_ref = 'LM-DEMO-1';
    if v_ord is not null then
      perform demo.run(o, format($q$select public.set_delivery_money(jsonb_build_object('order_id', %L, 'promo', 0, 'campaign', 'XMAS'))$q$, v_ord));
    end if;
    -- the platform's statement: what each bill says, except LM-DEMO-2 where LINE MAN charged 35.00 of promotion
    for r in select o2.external_ref as ref, rc.payable as gross, coalesce(o2.commission_amount, 0) as comm,
                    coalesce(m.promo, 0) + case when o2.external_ref = 'LM-DEMO-2' then 500 else 0 end as promo, coalesce(m.fees, 0) as fees
               from public.orders o2 join public.receipts rc on rc.order_id = o2.id left join public.delivery_bill_money m on m.order_id = o2.id
              where o2.delivery_platform_id = v_pf and o2.status = 'paid' and o2.external_ref is not null order by o2.external_ref loop
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('ref', r.ref, 'gross', r.gross, 'commission', r.comm, 'promo', r.promo, 'fees', r.fees,
                                                                 'net', r.gross - r.comm - r.promo - r.fees));
    end loop;
    if jsonb_array_length(v_lines) > 0 then
      v_st := demo.val(o, format($q$select public.import_delivery_statement(jsonb_build_object('platform_id', %L, 'reference', 'LINE MAN 2026-W49',
          'period_from', %L, 'period_to', %L, 'lines', %L::jsonb))::text$q$, v_pf, v_today - 7, v_today, v_lines))::uuid;
      raise notice 'statement % with % lines', v_st, jsonb_array_length(v_lines);
    end if;
  end if;

  -- ── 3 · the holding-company feed (switched off: a placeholder address) ──
  if not exists (select 1 from public.portal_feeds where org_id = v_org) then
    perform demo.val(o, format($q$select public.save_portal_feed(jsonb_build_object('org_id', %L, 'url', 'https://hq.example.com/bestie-feed', 'days_back', 3, 'active', false))::text$q$, v_org));
    for i in 2..3 loop
      v_res := demo.svc(format($q$select public.portal_snapshot(%L, %L)::text$q$, v_ik, v_today - i))::jsonb;
      insert into public.portal_runs (org_id, store_id, day, version, status, tries, last_status, created_at, sent_at, next_try_at)
      values (v_org, v_ik, v_today - i, (v_res ->> 'version')::integer, 'sent', 1, 200,
              ((v_today - i + 1)::timestamp + interval '1 hour') at time zone 'Asia/Bangkok', ((v_today - i + 1)::timestamp + interval '1 hour 1 minute') at time zone 'Asia/Bangkok', now())
      on conflict do nothing;
    end loop;
  end if;
end $$;

select 'ops6: ' || (select count(*) from public.fridges f join public.stores s on s.id = f.store_id where s.name = 'Island Kitchen') || ' fridges, '
  || (select count(*) from public.fridge_readings r join public.stores s on s.id = r.store_id where s.name = 'Island Kitchen') || ' readings, '
  || (select count(*) from public.delivery_statement_lines l join public.stores s on s.id = l.store_id where s.name = 'Island Kitchen') || ' statement lines, '
  || (select count(*) from public.portal_runs x join public.stores s on s.id = x.store_id where s.name = 'Island Kitchen') || ' feed runs';
