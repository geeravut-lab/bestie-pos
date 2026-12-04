-- Bestie POS · migration 109 · SET MENUS ON THE KITCHEN SIDE AND IN REPORTS, offline receiving, scale labels with a price check digit.
--
--  1. A SET LINE CARRIES ITS DISHES: `order_lines.parts` is a snapshot of the dishes inside a set — its fixed parts (`menu_set_parts`,
--     migration 99) and the dishes chosen through options that stand for a dish (`modifier_option_dishes`) — each with its own name,
--     quantity per ONE set and STATION. The database fills it by itself on every line it stores (till, guest QR, kiosk, delivery
--     intake, appointments, splits), so a menu edit never rewrites an old bill. The till fills the same snapshot from its cached menu
--     (packages/core setLines.ts), which is why the set structure is now readable by everyone of the shop (it is menu, not a secret).
--  2. ROUTING BY PART: the kitchen display and the kitchen / bar tickets route each part by its own station; a set line shows on a
--     station only when one of its parts belongs there (when no part has a station, the set's own station decides). Bumping stays
--     per order line. The print-station jobs (`enqueue_print_jobs`) use the SQL mirror `line_on_station` / `line_parts_for`, kept
--     equal to core `stationView` by the SQL test.
--  3. REPORT: `sales_by_item_split(p)` (report.view, up to 366 days, one shop or all) spreads each sold set line's amount over its
--     dishes in proportion to the dishes' own base prices × their quantity (largest remainder, exact to the satang); the set itself is
--     kept as a reference row "sold as a set". The sum of the items equals the sum of the sold lines.
--  4. RETURNS of a set restock the recipes of its parts and of the dishes chosen in it (create_return patched in place from its
--     CURRENT body; the round-1b gap).
--  5. SCALE LABELS with a PRICE CHECK DIGIT: a supplier's layout may say `value_check: true` (one digit between the item number and the
--     value, the GS1 price / weight verifier); scale_layout_ok accepts it.

-- ══ 1 · the set structure is menu: everyone of the shop may read it ════════════════════════════════════
create policy menu_set_parts_read_shop on public.menu_set_parts for select to authenticated using (public.can_access_store(org_id, store_id));
create policy modifier_option_dishes_read_shop on public.modifier_option_dishes for select to authenticated using (public.can_access_store(org_id, store_id));

-- ══ 2 · the snapshot of a set line ═══════════════════════════════════════════════════════════════════
alter table public.order_lines add column parts jsonb check (parts is null or (jsonb_typeof(parts) = 'array' and jsonb_array_length(parts) between 1 and 40));

-- [{ item_id, name {th, en?}, quantity (per one set), station, chosen? }] of a dish with its chosen options, or null for an ordinary dish
create or replace function public.order_line_parts(p_item uuid, p_modifiers jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when count(*) = 0 then null else jsonb_agg(x.v order by x.grp, x.k1 collate "C", x.k2) end
    from (
      select 0 as grp, mi.name ->> 'th' as k1, mi.id::text as k2,
             jsonb_build_object('item_id', mi.id, 'name', mi.name, 'quantity', sp.quantity, 'station', mi.station) as v
        from public.menu_set_parts sp
        join public.menu_items mi on mi.id = sp.part_item_id and mi.deleted_at is null
       where sp.set_item_id = p_item
      union all
      select 1, lpad(m.ord::text, 4, '0'), mi.id::text,
             jsonb_build_object('item_id', mi.id, 'name', mi.name, 'quantity', 1, 'station', mi.station, 'chosen', true)
        from jsonb_array_elements(case when jsonb_typeof(p_modifiers) = 'array' then p_modifiers else '[]'::jsonb end) with ordinality m(e, ord)
        join public.modifier_option_dishes od on od.option_id::text = m.e ->> 'id'
        join public.menu_items mi on mi.id = od.menu_item_id and mi.deleted_at is null
       where p_item is not null
      limit 40
    ) x
$$;
revoke all on function public.order_line_parts(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.order_line_parts(uuid, jsonb) to service_role;

create or replace function public.order_lines_fill_parts() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.item_id is distinct from old.item_id or new.modifiers is distinct from old.modifiers then
    new.parts := case when new.item_id is null then null else public.order_line_parts(new.item_id, new.modifiers) end;
  else
    new.parts := old.parts;                               -- the snapshot never changes by itself
  end if;
  return new;
end $$;
create trigger order_lines_parts_trg before insert or update on public.order_lines for each row execute function public.order_lines_fill_parts();

-- ══ 3 · routing by part (SQL mirror of core setLines.stationView) ═════════════════════════════════════
create or replace function public.line_on_station(p_parts jsonb, p_own text, p_station text) returns boolean
language sql immutable set search_path = '' as $$
  select case
    when not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_parts) = 'array' then p_parts else '[]'::jsonb end) x
                      where x ->> 'station' in ('kitchen', 'bar'))
      then coalesce(p_own in ('kitchen', 'bar') and (p_station is null or p_own = p_station), false)
    else exists (select 1 from jsonb_array_elements(p_parts) x
                  where x ->> 'station' in ('kitchen', 'bar') and (p_station is null or x ->> 'station' = p_station))
  end
$$;
-- the parts shown under the line at that station: [{ quantity (× the line's), name_th }] ([] when none, null when the line is not there)
create or replace function public.line_parts_for(p_parts jsonb, p_own text, p_station text, p_qty integer) returns jsonb
language sql immutable set search_path = '' as $$
  with ps as (
    select x, ord from jsonb_array_elements(case when jsonb_typeof(p_parts) = 'array' then p_parts else '[]'::jsonb end) with ordinality t(x, ord)
  ), routed as (select count(*) as n from ps where x ->> 'station' in ('kitchen', 'bar'))
  select case when not public.line_on_station(p_parts, p_own, p_station) then null else coalesce((
    select jsonb_agg(jsonb_build_object('quantity', coalesce((x ->> 'quantity')::int, 1) * p_qty, 'name_th', coalesce(x -> 'name' ->> 'th', '')) order by ord)
      from ps, routed
     where (routed.n = 0) or (x ->> 'station' in ('kitchen', 'bar') and (p_station is null or x ->> 'station' = p_station))), '[]'::jsonb) end
$$;
grant execute on function public.line_on_station(jsonb, text, text), public.line_parts_for(jsonb, text, text, integer) to authenticated, service_role;

-- the print-station jobs of a send: a set reaches every station one of its parts belongs to, with those parts under it
create or replace function public.enqueue_print_jobs(p_order uuid, p_sent_at timestamptz) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype;
  s public.stores%rowtype;
  v_table text;
  pr jsonb;
  st text;
  v_lines jsonb;
  n integer := 0;
begin
  select * into o from public.orders where id = p_order;
  select * into s from public.stores where id = o.store_id;
  select t.name into v_table from public.dining_tables t where t.id = o.table_id;
  for st in select unnest(array['kitchen', 'bar']) loop
    select coalesce(jsonb_agg(jsonb_build_object(
             'quantity', l.quantity, 'name_th', coalesce(l.name ->> 'th', ''), 'seat', l.seat, 'note', l.note,
             'modifiers', coalesce((select jsonb_agg(coalesce(m -> 'name' ->> 'th', '')) from jsonb_array_elements(l.modifiers) m), '[]'::jsonb),
             'parts', public.line_parts_for(l.parts, l.station, st, l.quantity))
             order by l.created_at, l.id), '[]'::jsonb)
      into v_lines
      from public.order_lines l
     where l.order_id = p_order and l.status <> 'void' and l.sent_at = p_sent_at and public.line_on_station(l.parts, l.station, st);
    if jsonb_array_length(v_lines) = 0 then continue; end if;
    for pr in select * from jsonb_array_elements(s.printers) loop
      if pr ->> 'kind' = 'network' and pr -> 'stations' ? st then
        insert into public.print_jobs (org_id, store_id, order_id, station, printer_id, order_number, table_name, lines, sent_at)
        values (o.org_id, o.store_id, o.id, st, pr ->> 'id', o.number, v_table, v_lines, p_sent_at)
        on conflict (order_id, station, printer_id, sent_at) do nothing;
        n := n + 1;
      end if;
    end loop;
  end loop;
  return n;
end $$;
revoke all on function public.enqueue_print_jobs(uuid, timestamptz) from public, anon, authenticated;

-- ══ 4 · sales by dish with set sales spread over the set's dishes ══════════════════════════════════════
-- p = { org_id, store_id?, from, to } → { range, totals { revenue, set_lines }, items [...], sets [...] }   (report.view)
-- items: { name_th, name_en, quantity, revenue, direct_quantity, direct_revenue, set_quantity, set_revenue } grouped by Thai name;
-- sets: the set lines themselves (reference only: their revenue is already inside the items).
-- A set line's amount (unit price × quantity, as the by-item report counts it) is spread over its dishes by weight = the dish's
-- base price × its quantity in the set (all weights 0 → by quantity); floors first, the satang left over go to the largest
-- remainders (ties: the dish order of the snapshot), so the dishes of one line add up to the line exactly.
create or replace function public.sales_by_item_split(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_org   uuid := (p ->> 'org_id')::uuid;
  v_store uuid := nullif(p ->> 'store_id', '')::uuid;
  v_from  date := (p ->> 'from')::date;
  v_to    date := (p ->> 'to')::date;
  v_out   jsonb;
begin
  if not public.has_permission(v_org, 'report.view') then
    raise exception 'reports need report.view' using errcode = '42501';
  end if;
  if v_store is not null and not public.can_access_store(v_org, v_store) then
    raise exception 'no access to this shop' using errcode = '42501';
  end if;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 366 then
    raise exception 'the date range is not valid' using errcode = '22023';
  end if;

  with st as (
    select s.id from public.stores s
     where s.org_id = v_org and s.deleted_at is null and (v_store is null or s.id = v_store)
       and public.can_access_store(s.org_id, s.id)
  ),
  bills as (
    select o.id as order_id from public.orders o
      join public.receipts r on r.order_id = o.id
      join st on st.id = o.store_id
     where o.status = 'paid' and o.business_date between v_from and v_to
  ),
  lines as (
    select l.id, l.name, l.quantity, l.unit_price::bigint * l.quantity as amount,
           coalesce(l.parts, public.order_line_parts(l.item_id, l.modifiers)) as parts
      from public.order_lines l join bills b on b.order_id = l.order_id
     where l.status <> 'void'
  ),
  part_rows as (
    select s.id as line_id, s.amount, x.ord,
           coalesce(x.p -> 'name' ->> 'th', '') as name_th, coalesce(x.p -> 'name' ->> 'en', '') as name_en,
           greatest(coalesce((x.p ->> 'quantity')::int, 1), 1) as per_set,
           greatest(coalesce((x.p ->> 'quantity')::int, 1), 1) * s.quantity as qty,
           greatest(coalesce((mi.prices ->> 'base')::bigint, 0), 0) * greatest(coalesce((x.p ->> 'quantity')::int, 1), 1) as w
      from lines s
      cross join lateral jsonb_array_elements(s.parts) with ordinality x(p, ord)
      left join public.menu_items mi on mi.id = (x.p ->> 'item_id')::uuid
     where s.parts is not null
  ),
  weighted as (
    select pr.*, case when sum(w) over (partition by line_id) > 0 then w else per_set end as ew
      from part_rows pr
  ),
  summed as (
    select wt.*, (sum(ew) over (partition by line_id))::bigint as esum from weighted wt
  ),
  floored as (
    select sm.*, (amount * ew) / esum as base_share, (amount * ew) % esum as frac from summed sm
  ),
  ranked as (
    select f.*, amount - (sum(base_share) over (partition by line_id))::bigint as left_over,
           row_number() over (partition by line_id order by frac desc, ord) as rk
      from floored f
  ),
  shares as (
    select name_th, name_en, qty, base_share + case when rk <= left_over then 1 else 0 end as share from ranked
  ),
  units as (
    select coalesce(l.name ->> 'th', '') as name_th, coalesce(l.name ->> 'en', '') as name_en,
           l.quantity as dq, l.amount as dr, 0::bigint as sq, 0::bigint as sr
      from lines l where l.parts is null
    union all
    select name_th, name_en, 0, 0, qty, share from shares
  ),
  items as (
    select name_th, max(nullif(name_en, '')) as name_en, sum(dq) as dq, sum(dr) as dr, sum(sq) as sq, sum(sr) as sr
      from units group by name_th
  ),
  sets as (
    select coalesce(l.name ->> 'th', '') as name_th, max(nullif(l.name ->> 'en', '')) as name_en, sum(l.quantity) as q, sum(l.amount) as r
      from lines l where l.parts is not null group by coalesce(l.name ->> 'th', '')
  )
  select jsonb_build_object(
    'range', jsonb_build_object('from', v_from, 'to', v_to),
    'totals', jsonb_build_object('revenue', (select coalesce(sum(amount), 0) from lines),
                                 'set_lines', (select count(*) from lines where parts is not null)),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
                 'name_th', name_th, 'name_en', coalesce(name_en, ''), 'quantity', dq + sq, 'revenue', dr + sr,
                 'direct_quantity', dq, 'direct_revenue', dr, 'set_quantity', sq, 'set_revenue', sr)
               order by dr + sr desc, name_th) from items), '[]'::jsonb),
    'sets', coalesce((select jsonb_agg(jsonb_build_object('name_th', name_th, 'name_en', coalesce(name_en, ''), 'quantity', q, 'revenue', r)
               order by r desc, name_th) from sets), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $$;
revoke all on function public.sales_by_item_split(jsonb) from public, anon;
grant execute on function public.sales_by_item_split(jsonb) to authenticated, service_role;

-- ══ 5 · a returned set puts its dishes back on the shelf ══════════════════════════════════════════════
do $$
declare r record; src text; dst text; anchor text;
begin
  anchor := E'        union all\n        select mos.item_id, public.stock_ap_qty(mos.quantity * q.qty';
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'create_return' loop
    src := pg_get_functiondef(r.oid);
    dst := replace(src, anchor, E'        union all\n'
      '        -- the fixed parts of a set (migration 109)\n'
      '        select rl.item_id, public.stock_ap_qty(rl.quantity * sp.quantity * q.qty, coalesce(rl.yield_bps, (select si.yield_bps from public.stock_items si where si.id = rl.item_id))) as q\n'
      '          from pg_temp.ret_req q\n'
      '          join public.order_lines l on l.id = q.line_id and l.item_id is not null\n'
      '          join public.menu_set_parts sp on sp.set_item_id = l.item_id\n'
      '          join public.recipe_lines rl on rl.menu_item_id = sp.part_item_id\n'
      '         where q.restock\n'
      '        union all\n'
      '        -- a dish chosen through an option of the set (migration 109)\n'
      '        select rl.item_id, public.stock_ap_qty(rl.quantity * q.qty, coalesce(rl.yield_bps, (select si.yield_bps from public.stock_items si where si.id = rl.item_id))) as q\n'
      '          from pg_temp.ret_req q\n'
      '          join public.order_lines l on l.id = q.line_id and l.item_id is not null\n'
      '          cross join lateral jsonb_array_elements(case when jsonb_typeof(l.modifiers) = ''array'' then l.modifiers else ''[]''::jsonb end) m\n'
      '          join public.modifier_option_dishes od on od.option_id::text = m ->> ''id''\n'
      '          join public.recipe_lines rl on rl.menu_item_id = od.menu_item_id\n'
      '         where q.restock\n' || anchor);
    if dst = src or position('join public.menu_set_parts sp on sp.set_item_id = l.item_id' in dst) = 0 then
      raise exception 'migration 109: create_return not changed';
    end if;
    execute dst;
  end loop;
end $$;

-- ══ 6 · scale labels with a price / weight check digit ══════════════════════════════════════════════════
-- { prefix, item_digits, value, value_digits, decimals [, value_check] } — prefix + item + (check ? 1 : 0) + value digits = 12
create or replace function public.scale_layout_ok(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select p is null or (
    jsonb_typeof(p) = 'object'
    and coalesce(p ->> 'prefix', '') ~ '^2[0-9]?$'
    and coalesce(p ->> 'item_digits', '') ~ '^[4-6]$'
    and coalesce(p ->> 'value', '') in ('weight', 'price')
    and coalesce(p ->> 'value_digits', '') ~ '^[4-6]$'
    and coalesce(p ->> 'decimals', '') ~ '^[0-3]$'
    and (not (p ? 'value_check') or jsonb_typeof(p -> 'value_check') = 'boolean')
    and (coalesce(p -> 'value_check', 'false'::jsonb) <> 'true'::jsonb or (p ->> 'value_digits') in ('4', '5'))
    and length(p ->> 'prefix') + (p ->> 'item_digits')::int + (p ->> 'value_digits')::int
        + case when coalesce(p -> 'value_check', 'false'::jsonb) = 'true'::jsonb then 1 else 0 end = 12
    and (select count(*) from jsonb_object_keys(p)) = case when p ? 'value_check' then 6 else 5 end)
$$;
