-- DAILY P&L: 30 DAYS OF TRADING AT ISLAND KITCHEN (restaurant ops round 3 demo, owner order 4 Dec; needs migration 102,
-- the `recipes` / `cost` steps and r4_pnl.sql). The P&L page and the incentive pool need a month of real days:
--  * every past day of the last 31 with fewer than three Island Kitchen receipts gets lunch and dinner bills, made the same way as the
--    history step (as the waiter / cashier, dated in the past; the order table's business-date guard is off in this one
--    transaction, as in 20b_sim_history.sql);
--  * goods in twice a week (Monday and Thursday market runs) and a little waste now and then, dated on their day;
--  * every receipt and sale move of a past bill carries the bill's time. A history bill's receipt is stored when this step runs,
--    while a real till stores it within seconds of the sale (or when an offline till syncs). The append-only guards of receipts,
--    stock moves and lots are switched off for these updates only and switched on again before the transaction ends;
--  * bills paid before their dishes had recipes book their ingredients (as the paid-bill trigger does);
--  * the incentive pool of LAST month is recorded once, as the owner would press "Record this month".
-- Safe to run again: a day that has three receipts, goods in or waste is left alone, and a month is recorded once.

create or replace function demo.rand_items(p_store text, p_n int) returns jsonb language plpgsql as $$
declare r record; g record; res jsonb := '[]'::jsonb; opts jsonb;
begin
  for r in select i.id, i.name ->> 'th' as th, i.modifier_group_ids from public.menu_items i
            where i.store_id = demo.store(p_store) and i.deleted_at is null and i.available order by random() limit p_n loop
    opts := '[]'::jsonb;
    for g in select id from public.modifier_groups where id = any (r.modifier_group_ids) and min_select >= 1 loop
      opts := opts || coalesce((select jsonb_build_array(o.name ->> 'th') from public.modifier_options o where o.group_id = g.id and o.deleted_at is null order by random() limit 1), '[]'::jsonb);
    end loop;
    res := res || jsonb_build_object('n', r.th, 'q', 1 + floor(random() * 2)::int, 'o', opts);
  end loop;
  return res;
end $$;

create or replace function demo.at(p_day date, p_hour int, p_min int) returns timestamptz language sql immutable as $$
  select ((p_day::text || ' ' || lpad(p_hour::text, 2, '0') || ':' || lpad(p_min::text, 2, '0') || ':00+07')::timestamptz) $$;

do $$
declare
  ik text := 'Island Kitchen';
  today date := (now() at time zone 'Asia/Bangkok')::date;
  w text := 'waiter.kitchen.demo@bestiedemo.example'; kc text := 'cashier.kitchen.demo@bestiedemo.example';
  oa text := 'owner.demo@bestiedemo.example';
  tbl text[] := array['T1','T2','T3','T4','T5','T6','B1','B2'];
  d date; off int; i int; n int; dow int; hr int; legs jsonb; r record; v_move uuid; v_store uuid; v_org uuid;
begin
  perform set_config('demo.org_name', '', true);
  v_store := demo.store(ik); v_org := demo.org();
  if v_store is null then raise notice 'pnl history skipped: run setup first'; return; end if;
  perform setseed(0.41);                                       -- the same month every time

  -- 1. bills on the days that have none
  alter table public.orders disable trigger orders_check;
  for off in reverse 31..1 loop
    d := today - off;
    continue when (select count(*) from public.receipts rc where rc.store_id = v_store
                    and (rc.issued_at at time zone 'Asia/Bangkok')::date = d) >= 3;
    dow := extract(isodow from d)::int;
    n := 5 + floor(random() * 4)::int + case when dow >= 5 then 3 else 0 end;
    for i in 1..n loop
      hr := case when random() < 0.45 then 11 + floor(random() * 3)::int else 18 + floor(random() * 3)::int end;
      legs := case when random() < 0.8 then '[{"t":"cash"}]'::jsonb else '[{"t":"cash","equal":2}]'::jsonb end;
      if random() < 0.85 then
        perform demo.sell(w, ik, 'Waiter handheld', 'dine-in', tbl[1 + floor(random() * 8)::int], demo.rand_items(ik, 2 + floor(random() * 3)::int), null, 0, kc, 'Counter 1', legs, null, demo.at(d, hr, floor(random() * 50)::int));
      else
        perform demo.sell(kc, ik, 'Counter 1', 'takeaway', null, demo.rand_items(ik, 1 + floor(random() * 2)::int), null, 0, kc, 'Counter 1', '[{"t":"cash"}]', null, demo.at(d, hr, floor(random() * 50)::int));
      end if;
    end loop;
  end loop;
  alter table public.orders enable trigger orders_check;

  -- 2. goods in on Monday and Thursday mornings, a little waste every fifth day (only on days that have none yet)
  alter table public.stock_moves disable trigger stock_moves_frozen_trg;
  alter table public.stock_lots disable trigger stock_lots_guard_trg;
  for off in reverse 31..1 loop
    d := today - off;
    dow := extract(isodow from d)::int;
    if dow in (1, 4) and not exists (select 1 from public.stock_moves m where m.store_id = v_store and m.kind = 'receive'
                                       and (m.created_at at time zone 'Asia/Bangkok')::date = d) then
      for r in select i.id, i.cost_per_1000, q.qty from (values
          ('สะโพกไก่', 6000), ('กุ้งสด', 3000), ('หมูสับ', 4000), ('ผักสด', 5000), ('ข้าวสาร', 10000),
          ('ปลากะพงทั้งตัว', 3000), ('สมุนไพรต้มยำ', 1000), ('ใบกะเพรา', 600), ('มะนาว', 1500), ('กะทิ', 4000)) as q(th, qty)
        join public.stock_items i on i.store_id = v_store and i.deleted_at is null and i.name ->> 'th' = q.th and i.cost_per_1000 > 0 loop
        insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000, note)
        values (v_org, v_store, r.id, 'receive', r.qty, r.cost_per_1000, 'demo: market run') returning id into v_move;
        update public.stock_moves set created_at = demo.at(d, 7, 30) where id = v_move;
        update public.stock_lots set received_at = demo.at(d, 7, 30) where move_id = v_move;
      end loop;
    end if;
    if off % 5 = 0 and not exists (select 1 from public.stock_moves m where m.store_id = v_store and m.kind = 'waste'
                                     and (m.created_at at time zone 'Asia/Bangkok')::date = d) then
      for r in select i.id, q.qty, q.why from (values ('ผักสด', 150, 'expired'), ('ใบกะเพรา', 40, 'expired')) as q(th, qty, why)
        join public.stock_items i on i.store_id = v_store and i.deleted_at is null and i.name ->> 'th' = q.th loop
        insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, note, reason)
        values (v_org, v_store, r.id, 'waste', -r.qty, 'demo: end of day', r.why) returning id into v_move;
        update public.stock_moves set created_at = demo.at(d, 22, 0) where id = v_move;
      end loop;
    end if;
  end loop;

  -- 3. bills paid before their dishes had recipes (the history step ran before the `recipes` step) book their ingredients now,
  --    exactly as the paid-bill trigger does; every other trigger of the order table stays off for this one update
  alter table public.orders disable trigger user;
  alter table public.orders enable trigger orders_deduct_stock_trg;
  update public.orders o set status = 'open'
   where o.store_id = v_store and o.status = 'paid'
     and exists (select 1 from public.receipts rc where rc.order_id = o.id and rc.issued_at >= now() - interval '40 days')
     and exists (select 1 from public.order_lines l join public.recipe_lines rl on rl.menu_item_id = l.item_id where l.order_id = o.id)
     and not exists (select 1 from public.stock_moves m where m.order_id = o.id and m.kind = 'sale');
  update public.orders o set status = 'paid' where o.store_id = v_store and o.status = 'open'
     and exists (select 1 from public.receipts rc where rc.order_id = o.id);
  alter table public.orders enable trigger user;

  -- 4. a past bill's receipt and its sale moves carry the bill's time (see the header)
  alter table public.receipts disable trigger receipts_frozen;
  update public.receipts rc set created_at = rc.issued_at
   where rc.store_id = v_store and rc.created_at - rc.issued_at > interval '1 hour';
  update public.stock_moves m set created_at = rc.issued_at
    from public.receipts rc
   where m.store_id = v_store and m.kind = 'sale' and m.order_id = rc.order_id and m.created_at - rc.issued_at > interval '1 hour';
  alter table public.receipts enable trigger receipts_frozen;
  alter table public.stock_lots enable trigger stock_lots_guard_trg;
  alter table public.stock_moves enable trigger stock_moves_frozen_trg;
end $$;

-- 5. last month's incentive pool, recorded once as the owner (the function itself refuses a second record)
do $$
declare v_month text := to_char((now() at time zone 'Asia/Bangkok') - interval '1 month', 'YYYY-MM');
begin
  perform set_config('demo.org_name', '', true);
  if demo.store('Island Kitchen') is null then return; end if;
  perform demo.val('owner.demo@bestiedemo.example', format($q$select public.record_incentive(jsonb_build_object('store_id', %L, 'month', %L))::text$q$,
    demo.store('Island Kitchen'), v_month));
end $$;

select 'pnl history: ' || (select count(*) from public.receipts r join public.stores s on s.id = r.store_id
                            where s.name = 'Island Kitchen' and r.issued_at >= now() - interval '31 days') || ' bills in 31 days, '
  || (select count(*) from public.incentive_payouts p join public.stores s on s.id = p.store_id where s.name = 'Island Kitchen') || ' incentive lines';
