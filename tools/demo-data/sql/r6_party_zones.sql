-- PARTY CHIPS, ZONES AND MENU LENSES (restaurant ops round 5 demo, owner order 4 Dec; needs migration 105 and the `pnl` step
-- or any step that left Island Kitchen with paid table bills).
--  * every paid table bill of Island Kitchen in the last 31 days that has no party chips gets them, the way a waiter would tap
--    them: adults / children from the guest count, a kind of party and where the guests come from (deterministic from the
--    bill id, so the same bill always gets the same chips). Gender chips are NOT filled: the shop's switch stays off;
--  * two dishes went sold out for an evening (logged as the trigger would have logged them, dated in the past) and one dish's
--    base price went up 10 baht ten days ago (the menu price really changes; the log entry is dated ten days back);
--  * bills that have no kitchen "ready" time get one, 6–18 minutes after they were sent, so "profit per kitchen minute" has
--    data. The order table's guards are off for these updates only and on again before the transaction ends.
-- Safe to run again: bills with chips, kitchen times or an existing log entry are left alone.

do $$
declare
  ik text := 'Island Kitchen';
  v_store uuid; v_org uuid; today date := (now() at time zone 'Asia/Bangkok')::date;
  r record; h integer; v_type text; v_origin text; v_children integer; v_heads integer; v_item uuid;
begin
  perform set_config('demo.org_name', '', true);
  v_store := demo.store(ik); v_org := demo.org();
  if v_store is null then raise notice 'party step skipped: run setup first'; return; end if;
  if to_regclass('public.menu_item_events') is null then raise notice 'party step skipped: migration 105 is not in'; return; end if;

  alter table public.orders disable trigger user;
  alter table public.orders enable trigger orders_party_trg;
  for r in select o.id, coalesce(o.covers, 2) as covers from public.orders o
             where o.store_id = v_store and o.status = 'paid' and o.channel = 'dine-in' and o.table_id is not null
               and o.party is null and o.business_date >= today - 31 loop
    h := abs(hashtext(r.id::text));
    v_type := case when h % 100 < 30 then 'family' when h % 100 < 55 then 'couple' when h % 100 < 80 then 'friends'
                   when h % 100 < 88 then 'business' when h % 100 < 95 then 'solo' else 'tour_group' end;
    v_origin := case when (h / 100) % 100 < 55 then 'foreign' when (h / 100) % 100 < 80 then 'thai_visitor' else 'local' end;
    v_heads := case v_type when 'solo' then 1 when 'couple' then 2 when 'family' then greatest(r.covers, 3) else greatest(r.covers, 2) end;
    v_children := case when v_type = 'family' then 1 + (h / 10000) % 2 else 0 end;
    update public.orders set
      covers = v_heads,
      party = jsonb_build_object('adults', greatest(v_heads - v_children, 1), 'children', v_children, 'type', v_type, 'origin', v_origin)
     where id = r.id;
  end loop;
  alter table public.orders enable trigger user;

  -- the kitchen's "ready" taps for bills that went through no kitchen screen
  alter table public.order_lines disable trigger user;
  update public.order_lines l set ready_at = l.sent_at + make_interval(mins => 6 + abs(hashtext(l.id::text)) % 13)
   where l.store_id = v_store and l.sent_at is not null and l.ready_at is null and l.status <> 'void'
     and exists (select 1 from public.orders o where o.id = l.order_id and o.status = 'paid' and o.business_date >= today - 31);
  alter table public.order_lines enable trigger user;

  -- two dishes sold out for an evening (yesterday 19:00 → 21:30 and four days ago 20:00 → close)
  if not exists (select 1 from public.menu_item_events where store_id = v_store and kind in ('sold_out', 'back')) then
    for r in select i.id, row_number() over (order by i.name ->> 'th') as n from public.menu_items i
              where i.store_id = v_store and i.deleted_at is null and i.available limit 2 loop
      insert into public.menu_item_events (org_id, store_id, item_id, kind, at) values
        (v_org, v_store, r.id, 'sold_out', ((today - case when r.n = 1 then 1 else 4 end) + time '19:00') at time zone 'Asia/Bangkok'),
        (v_org, v_store, r.id, 'back', ((today - case when r.n = 1 then 1 else 3 end) + case when r.n = 1 then time '21:30' else time '10:00' end) at time zone 'Asia/Bangkok');
    end loop;
  end if;

  -- one dish's base price goes up 10 baht, dated ten days ago in the log
  if not exists (select 1 from public.menu_item_events where store_id = v_store and kind = 'price') then
    select i.id into v_item from public.menu_items i
     where i.store_id = v_store and i.deleted_at is null and (i.prices ->> 'base') is not null
     order by i.name ->> 'th' limit 1;
    if v_item is not null then
      update public.menu_items set prices = jsonb_set(prices, '{base}', to_jsonb((prices ->> 'base')::bigint + 1000)) where id = v_item;
      update public.menu_item_events set at = ((today - 10) + time '09:00') at time zone 'Asia/Bangkok'
       where item_id = v_item and kind = 'price';
    end if;
  end if;
end $$;

select 'party: ' || (select count(*) from public.orders o join public.stores s on s.id = o.store_id where s.name = 'Island Kitchen' and o.party is not null) || ' bills with chips, '
  || (select count(*) from public.menu_item_events e join public.stores s on s.id = e.store_id where s.name = 'Island Kitchen') || ' menu log entries';
