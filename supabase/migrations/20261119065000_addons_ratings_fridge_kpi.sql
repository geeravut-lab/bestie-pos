-- Migration 110 — popular add-ons with their cost, guest ratings per dish, fridge KPIs (owner order 4 Dec 2026, restaurant ops).
-- (1) ADD-ONS: `addon_report` (report.view in that shop, ≤ 62 days): per option chosen on the paid bills of the period — times chosen
--     (portions), lines, attach rate (lines with the option ÷ lines of the dishes that offer it), the extra revenue (the price deltas
--     snapshotted on the lines, before VAT), what one use costs at the lots on hand (`modifier_option_stock` usable quantity ÷ yield,
--     MINUS the dish's recipe line it replaces when `instead_of`, PLUS the plate cost of a dish the option stands for) and the margin;
--     an option given free that still costs something is flagged; per dish, its three most chosen options.
-- (2) DISH RATINGS: `dish_ratings` — one rating 1–5 (+ a comment ≤ 200) per ORDER LINE, from the guest's table page (service role +
--     the table's token, only dishes that reached the table) or recorded by staff at the table (order.create). Append-only. A rating of
--     1–2 tells the managers once per bill (in the app only). `dish_ratings_report` per dish with the previous equal period; the
--     "low-rated" rule is data per shop (`dish_rating_settings`: average below 3.50 with at least 5 ratings by default).
-- (3) FRIDGE KPIs: `fridge_kpis` (the fridge log's read right, ≤ 62 days): per fridge per Bangkok day the seconds in range, out of
--     range and WITHOUT DATA (each reading holds until the next one, at most `max_gap_min` — default 2 × the expected interval: 240
--     minutes after a manual reading, 20 after a sensor reading), excursions (a run of out-of-range readings, counted on the day it
--     starts) with their out-of-range time, the recovery time (first out → first back in range), average / min / max, readings and
--     readings missed, alerts and the time to acknowledge them. The same arithmetic is mirrored in packages/core/src/fridgeKpi.ts.

-- ══ 1 · ADD-ONS ═════════════════════════════════════════════════════════════════════════════════════
-- satang that ONE use of an option on ONE portion of a dish costs (null = the option uses no stock and stands for no dish)
create or replace function public.option_use_cost(p_option uuid, p_dish uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  with parts as (
    select mos.quantity * 10000.0 / least(10000, si.yield_bps + si.reuse_bps) * public.stock_unit_cost(si.id) / 1000.0 as c
      from public.modifier_option_stock mos join public.stock_items si on si.id = mos.item_id
     where mos.option_id = p_option
    union all
    -- the ingredient it stands in for (oat milk instead of milk) is not used: once per replaced ingredient
    select -(rl.quantity * 10000.0 / least(10000, coalesce(rl.yield_bps, si.yield_bps) + si.reuse_bps) * public.stock_unit_cost(si.id) / 1000.0)
      from (select distinct mos.instead_of from public.modifier_option_stock mos
             where mos.option_id = p_option and mos.instead_of is not null) x
      join public.recipe_lines rl on rl.menu_item_id = p_dish and rl.item_id = x.instead_of
      join public.stock_items si on si.id = rl.item_id
    union all
    -- an option that stands for a dish ("one curry of three") costs that dish's plate cost
    select public.menu_item_cost(od.menu_item_id)
      from public.modifier_option_dishes od
     where od.option_id = p_option and public.menu_item_cost(od.menu_item_id) is not null)
  select case when count(*) = 0 then null else sum(c) end from parts
$$;
revoke all on function public.option_use_cost(uuid, uuid) from public, anon;
grant execute on function public.option_use_cost(uuid, uuid) to authenticated, service_role;

-- p = { store_id, from, to } → { bills, lines, options: [...], dishes: [...] }
create or replace function public.addon_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c record; v_from timestamptz; v_to timestamptz; res jsonb;
begin
  c := public.report_store_check(p);
  v_from := (c.v_from::timestamp) at time zone 'Asia/Bangkok'; v_to := ((c.v_to + 1)::timestamp) at time zone 'Asia/Bangkok';
  with paid as (
    select o.id, case when r.vat_registered and r.price_mode = 'inclusive' then 10000.0 / (10000 + r.vat_bps) else 1.0 end as f
      from public.orders o join public.receipts r on r.order_id = o.id
     where o.store_id = (c.s).id and o.status = 'paid' and r.issued_at >= v_from and r.issued_at < v_to),
  lines as (
    select l.id, l.item_id, l.quantity, l.modifiers, p2.f
      from public.order_lines l join paid p2 on p2.id = l.order_id
     where l.status <> 'void' and l.item_id is not null),
  chosen as (
    select distinct on (ln.id, (m ->> 'id')) ln.id as line_id, ln.item_id as dish, ln.quantity, (m ->> 'id')::uuid as opt,
           case when jsonb_typeof(m -> 'priceDelta') = 'number' then (m ->> 'priceDelta')::numeric else 0 end * ln.quantity * ln.f as rev
      from lines ln
      cross join lateral jsonb_array_elements(case when jsonb_typeof(ln.modifiers) = 'array' then ln.modifiers else '[]'::jsonb end) m
     where (m ->> 'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  od as (select opt, dish, sum(quantity) as qty, count(*) as nlines, sum(rev) as rev from chosen group by opt, dish),
  opts as (
    select mo.id, mo.name, mo.price_delta, mo.group_id, g.name as gname
      from public.modifier_options mo join public.modifier_groups g on g.id = mo.group_id
     where mo.store_id = (c.s).id and mo.id in (select opt from od)),
  oc as (select od.*, public.option_use_cost(od.opt, od.dish) as cu from od where od.opt in (select id from opts)),
  dl as (select item_id as dish, count(*) as nlines, sum(quantity) as qty from lines group by item_id),
  -- a dish "offers" an option when the option's group is on the dish now, or a line of the dish carries it
  offer as (
    select o2.id as opt, sum(dl.nlines) as nlines, sum(dl.qty) as qty
      from opts o2 join dl on true join public.menu_items mi on mi.id = dl.dish
     where o2.group_id = any (mi.modifier_group_ids) or exists (select 1 from od where od.opt = o2.id and od.dish = dl.dish)
     group by o2.id),
  agg as (
    select o2.id, o2.name, o2.gname, o2.price_delta,
           sum(oc.qty) as times, sum(oc.nlines) as nlines, round(sum(oc.rev)) as revenue,
           bool_or(oc.cu is not null) as cost_known, round(sum(oc.qty * coalesce(oc.cu, 0))) as cost
      from opts o2 join oc on oc.opt = o2.id
     group by o2.id, o2.name, o2.gname, o2.price_delta)
  select jsonb_build_object(
    'bills', (select count(*) from paid),
    'lines', (select count(*) from lines),
    'options', coalesce((select jsonb_agg(jsonb_build_object(
        'option_id', a.id, 'name', a.name, 'group_name', a.gname, 'price_delta', a.price_delta,
        'times', a.times, 'lines', a.nlines, 'offer_lines', coalesce(ofr.nlines, a.nlines), 'offer_qty', coalesce(ofr.qty, a.times),
        'revenue', a.revenue, 'cost_known', a.cost_known, 'cost', a.cost,
        'free_with_cost', a.revenue <= 0 and a.cost > 0) order by a.times desc, a.id)
      from agg a left join offer ofr on ofr.opt = a.id), '[]'::jsonb),
    'dishes', coalesce((select jsonb_agg(jsonb_build_object(
        'item_id', d.dish, 'name', mi.name, 'lines', d.nlines, 'qty', d.qty,
        'top', (select coalesce(jsonb_agg(jsonb_build_object('option_id', x.opt, 'name', x.name, 'times', x.qty, 'lines', x.nlines)
                                          order by x.qty desc, x.opt), '[]'::jsonb)
                  from (select od.opt, o2.name, od.qty, od.nlines from od join opts o2 on o2.id = od.opt
                         where od.dish = d.dish order by od.qty desc, od.opt limit 3) x))
        order by d.qty desc, d.dish)
      from dl d join public.menu_items mi on mi.id = d.dish
     where exists (select 1 from od where od.dish = d.dish)), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.addon_report(jsonb) from public, anon;
grant execute on function public.addon_report(jsonb) to authenticated, service_role;

-- ══ 2 · DISH RATINGS ════════════════════════════════════════════════════════════════════════════════
create table public.dish_rating_settings (
  store_id     uuid primary key references public.stores (id) on delete cascade,
  org_id       uuid not null references public.orgs (id) on delete cascade,
  low_avg_x100 integer not null default 350 check (low_avg_x100 between 100 and 500),  -- "low" = average below this (×100)
  min_count    integer not null default 5 check (min_count between 1 and 100),         -- … with at least this many ratings
  guest_on     boolean not null default true,                                           -- the table page offers star ratings
  updated_at   timestamptz not null default now()
);
alter table public.dish_rating_settings enable row level security;
create policy dish_rating_settings_read on public.dish_rating_settings for select to authenticated
  using (public.can_access_store(org_id, store_id));
revoke all on public.dish_rating_settings from anon, authenticated;
grant select on public.dish_rating_settings to authenticated;
grant all on public.dish_rating_settings to service_role;

create table public.dish_ratings (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  order_id      uuid not null references public.orders (id) on delete cascade,
  order_line_id uuid not null unique references public.order_lines (id) on delete cascade,
  item_id       uuid references public.menu_items (id) on delete set null,
  table_id      uuid references public.dining_tables (id) on delete set null,
  rating        smallint not null check (rating between 1 and 5),
  comment       text check (comment is null or length(comment) <= 200),
  source        text not null check (source in ('guest', 'staff')),
  staff_id      uuid references public.staff (id) on delete set null,
  created_at    timestamptz not null default now()
);
create index dish_ratings_store_idx on public.dish_ratings (store_id, created_at);
create index dish_ratings_table_idx on public.dish_ratings (table_id, created_at) where source = 'guest';
alter table public.dish_ratings enable row level security;
create policy dish_ratings_read on public.dish_ratings for select to authenticated
  using (public.can_access_store(org_id, store_id) and (public.is_org_owner(org_id) or public.has_permission(org_id, 'report.view')));
revoke all on public.dish_ratings from anon, authenticated;
grant select on public.dish_ratings to authenticated;
grant all on public.dish_ratings to service_role;

-- a rating is history (a deleted bill takes its ratings with it through the foreign key); the only change allowed is a removed
-- dish / table / staff member letting go of it (their foreign keys set null)
create or replace function public.dish_ratings_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - 'item_id' - 'table_id' - 'staff_id') <> (to_jsonb(old) - 'item_id' - 'table_id' - 'staff_id')
     or (new.item_id is distinct from old.item_id and new.item_id is not null)
     or (new.table_id is distinct from old.table_id and new.table_id is not null)
     or (new.staff_id is distinct from old.staff_id and new.staff_id is not null) then
    raise exception 'dish ratings are history' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger dish_ratings_guard_trg before update on public.dish_ratings for each row execute function public.dish_ratings_guard();

-- the shop's rule (defaults when the shop never saved one)
create or replace function public.dish_rating_rule(p_store uuid) returns public.dish_rating_settings
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select d from public.dish_rating_settings d where d.store_id = p_store),
    (select row(s.id, s.org_id, 350, 5, true, now())::public.dish_rating_settings from public.stores s where s.id = p_store))
$$;
revoke all on function public.dish_rating_rule(uuid) from public, anon, authenticated;
grant execute on function public.dish_rating_rule(uuid) to service_role;

-- p = { store_id, low_avg_x100, min_count, guest_on } (owner or menu.edit; audited)
create or replace function public.save_dish_rating_settings(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_access_store(s.org_id, s.id) and (public.is_org_owner(s.org_id) or public.has_permission(s.org_id, 'menu.edit'))) then
    raise exception 'the rating rule needs menu.edit in this shop' using errcode = '42501';
  end if;
  if coalesce(p ->> 'low_avg_x100', '') !~ '^[0-9]{3}$' or coalesce(p ->> 'min_count', '') !~ '^[0-9]{1,3}$'
     or jsonb_typeof(p -> 'guest_on') is distinct from 'boolean' then
    raise exception 'the rating rule is not valid' using errcode = '22023';
  end if;
  insert into public.dish_rating_settings (store_id, org_id, low_avg_x100, min_count, guest_on)
  values (s.id, s.org_id, (p ->> 'low_avg_x100')::int, (p ->> 'min_count')::int, (p ->> 'guest_on')::boolean)
  on conflict (store_id) do update set low_avg_x100 = excluded.low_avg_x100, min_count = excluded.min_count,
    guest_on = excluded.guest_on, updated_at = now();
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'dish_rating_settings', s.id::text,
    jsonb_build_object('low_avg_x100', (p ->> 'low_avg_x100')::int, 'min_count', (p ->> 'min_count')::int, 'guest_on', (p ->> 'guest_on')::boolean), 'db');
exception when check_violation then
  raise exception 'the rating rule is not valid' using errcode = '22023';
end $$;
revoke all on function public.save_dish_rating_settings(jsonb) from public, anon;
grant execute on function public.save_dish_rating_settings(jsonb) to authenticated, service_role;

-- the lines a guest at this table may rate: dishes that reached the table on its open bill, or any dish of a bill paid there
-- in the last 3 hours (a shop without a kitchen screen never marks lines "served")
create or replace function public.guest_rateable_lines(p_table uuid)
returns table (line_id uuid, order_id uuid, item_id uuid, name jsonb, quantity integer, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select l.id, l.order_id, l.item_id, l.name, l.quantity, l.created_at
    from public.order_lines l join public.orders o on o.id = l.order_id
   where o.table_id = p_table and l.item_id is not null
     and ((o.status not in ('paid', 'void') and l.status = 'served')
          or (o.status = 'paid' and coalesce(o.closed_at, o.updated_at) > now() - interval '3 hours' and l.status in ('sent', 'ready', 'served')))
$$;
revoke all on function public.guest_rateable_lines(uuid) from public, anon, authenticated;
grant execute on function public.guest_rateable_lines(uuid) to service_role;

-- the guest page (service role behind /api/guest/dish-rating; the table token is the only key)
-- → null (no such table) | { enabled: false } | { enabled: true, lines: [{ id, name, quantity, rated }] }
create or replace function public.guest_dish_lines(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare t public.dining_tables%rowtype;
begin
  select * into t from public.dining_tables where qr_token = p_token and deleted_at is null and active;
  if not found then return null; end if;
  if t.kind <> 'table' or not public.qr_ordering_enabled(t.store_id) or not (public.dish_rating_rule(t.store_id)).guest_on then
    return jsonb_build_object('enabled', false, 'lines', '[]'::jsonb);
  end if;
  return jsonb_build_object('enabled', true, 'lines', coalesce((
    select jsonb_agg(jsonb_build_object('id', g.line_id, 'name', g.name, 'quantity', g.quantity,
                                        'rated', exists (select 1 from public.dish_ratings d where d.order_line_id = g.line_id))
                     order by g.created_at, g.line_id)
      from (select * from public.guest_rateable_lines(t.id) order by created_at limit 60) g), '[]'::jsonb));
end $$;
revoke all on function public.guest_dish_lines(text) from public, anon, authenticated;
grant execute on function public.guest_dish_lines(text) to service_role;

-- p = { ratings: [{ line_id, rating 1–5, comment? ≤ 200 }] (1–30) } → { saved, skipped }. A line already rated, or one this table may not
-- rate, is skipped (never an error, so a refreshed page that sends again does no harm). ≤ 40 guest ratings per table per 10 minutes.
create or replace function public.guest_rate_dishes(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  t public.dining_tables%rowtype; r jsonb; g record; v_saved integer := 0; v_skipped integer := 0; v_comment text; n integer;
begin
  if jsonb_typeof(p -> 'ratings') is distinct from 'array' or jsonb_array_length(p -> 'ratings') not between 1 and 30 then
    raise exception 'invalid ratings' using errcode = '22023';
  end if;
  for r in select * from jsonb_array_elements(p -> 'ratings') loop
    if jsonb_typeof(r) <> 'object' or coalesce(r ->> 'line_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or coalesce(r ->> 'rating', '') !~ '^[1-5]$' or (r ? 'comment' and jsonb_typeof(r -> 'comment') not in ('string', 'null')) then
      raise exception 'invalid ratings' using errcode = '22023';
    end if;
  end loop;
  select * into t from public.dining_tables where qr_token = p_token and deleted_at is null and active;
  if not found then raise exception 'table not found' using errcode = 'P0002'; end if;
  if t.kind <> 'table' or not public.qr_ordering_enabled(t.store_id) or not (public.dish_rating_rule(t.store_id)).guest_on then
    raise exception 'dish ratings are switched off in this shop' using errcode = '0A000';
  end if;
  -- one table at a time, so two phones of one table cannot both pass the limit
  perform 1 from public.dining_tables where id = t.id for update;
  select count(*) into n from public.dish_ratings where table_id = t.id and source = 'guest' and created_at > now() - interval '10 minutes';
  if n + jsonb_array_length(p -> 'ratings') > 40 then raise exception 'too many ratings' using errcode = '53400'; end if;
  for r in select * from jsonb_array_elements(p -> 'ratings') loop
    select * into g from public.guest_rateable_lines(t.id) x where x.line_id = (r ->> 'line_id')::uuid;
    if not found then v_skipped := v_skipped + 1; continue; end if;
    v_comment := nullif(left(regexp_replace(btrim(coalesce(r ->> 'comment', '')), '[[:cntrl:]]', ' ', 'g'), 200), '');
    insert into public.dish_ratings (org_id, store_id, order_id, order_line_id, item_id, table_id, rating, comment, source)
    values (t.org_id, t.store_id, g.order_id, g.line_id, g.item_id, t.id, (r ->> 'rating')::smallint, v_comment, 'guest')
    on conflict (order_line_id) do nothing;
    if found then v_saved := v_saved + 1; else v_skipped := v_skipped + 1; end if;
  end loop;
  return jsonb_build_object('saved', v_saved, 'skipped', v_skipped);
end $$;
revoke all on function public.guest_rate_dishes(text, jsonb) from public, anon, authenticated;
grant execute on function public.guest_rate_dishes(text, jsonb) to service_role;

-- staff at the table: p = { line_id, rating, comment? } (order.create in the shop of the bill) → { saved } (false: already rated)
create or replace function public.record_dish_rating(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare l public.order_lines%rowtype; o public.orders%rowtype; v_staff uuid; v_comment text;
begin
  if coalesce(p ->> 'line_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or coalesce(p ->> 'rating', '') !~ '^[1-5]$'
     or (p ? 'comment' and jsonb_typeof(p -> 'comment') not in ('string', 'null')) then
    raise exception 'invalid rating' using errcode = '22023';
  end if;
  select * into l from public.order_lines where id = (p ->> 'line_id')::uuid;
  if not found then raise exception 'unknown line' using errcode = 'P0002'; end if;
  select * into o from public.orders where id = l.order_id;
  if not (public.can_access_store(o.org_id, o.store_id) and (public.is_org_owner(o.org_id) or public.has_permission(o.org_id, 'order.create'))) then
    raise exception 'rating a dish needs order.create in this shop' using errcode = '42501';
  end if;
  if l.item_id is null or l.status not in ('sent', 'ready', 'served') or o.status = 'void' then
    raise exception 'only a dish that went to the kitchen can be rated' using errcode = '22023';
  end if;
  select f.id into v_staff from public.staff f where f.org_id = o.org_id and f.user_id = auth.uid() and f.active limit 1;
  v_comment := nullif(left(regexp_replace(btrim(coalesce(p ->> 'comment', '')), '[[:cntrl:]]', ' ', 'g'), 200), '');
  insert into public.dish_ratings (org_id, store_id, order_id, order_line_id, item_id, table_id, rating, comment, source, staff_id)
  values (o.org_id, o.store_id, o.id, l.id, l.item_id, o.table_id, (p ->> 'rating')::smallint, v_comment, 'staff', v_staff)
  on conflict (order_line_id) do nothing;
  return jsonb_build_object('saved', found);
end $$;
revoke all on function public.record_dish_rating(jsonb) from public, anon;
grant execute on function public.record_dish_rating(jsonb) to authenticated, service_role;

-- a rating of 1–2: the managers hear about it once per bill, in the app only (LINE stays for money and orders)
create or replace function public.notify_low_dish_rating() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_name jsonb;
begin
  if new.rating > 2 then return null; end if;
  select name into v_name from public.order_lines where id = new.order_line_id;
  perform public.notify_managers(new.org_id, new.store_id, jsonb_build_object(
    'kind', 'dish.rating', 'href', '/menu-lenses', 'line', false, 'dedupe', 'dish-rating:' || new.order_id,
    'title', jsonb_build_object('th', left('ลูกค้าให้คะแนนเมนูต่ำ ' || new.rating || '/5: ' || coalesce(v_name ->> 'th', ''), 100),
                                'en', left('A guest rated a dish ' || new.rating || '/5: ' || coalesce(nullif(v_name ->> 'en', ''), v_name ->> 'th', ''), 100)),
    'body', jsonb_build_object('th', coalesce(new.comment, 'เปิดดูคะแนนรีวิวต่อเมนู'), 'en', coalesce(new.comment, 'Open the dish ratings'))));
  return null;
exception when others then
  raise warning 'notify_low_dish_rating failed: %', sqlerrm;
  return null;
end $$;
revoke all on function public.notify_low_dish_rating() from public, anon, authenticated;
create trigger dish_ratings_notify after insert on public.dish_ratings for each row execute function public.notify_low_dish_rating();

-- p = { store_id, from, to } → { rule: {...}, totals: { count, avg, prev_count, prev_avg }, items: [...] }   (report.view)
-- averages are numbers with two decimals; `flagged` follows the shop's rule over THIS period
create or replace function public.dish_ratings_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c record; v_from timestamptz; v_to timestamptz; v_pfrom timestamptz; v_rule public.dish_rating_settings; res jsonb;
begin
  c := public.report_store_check(p);
  v_rule := public.dish_rating_rule((c.s).id);
  v_from := (c.v_from::timestamp) at time zone 'Asia/Bangkok'; v_to := ((c.v_to + 1)::timestamp) at time zone 'Asia/Bangkok';
  v_pfrom := ((c.v_from - (c.v_to - c.v_from + 1))::timestamp) at time zone 'Asia/Bangkok';
  with cur as (select * from public.dish_ratings where store_id = (c.s).id and item_id is not null and created_at >= v_from and created_at < v_to),
  prev as (select * from public.dish_ratings where store_id = (c.s).id and item_id is not null and created_at >= v_pfrom and created_at < v_from),
  per as (
    select coalesce(cu.item_id, pv.item_id) as item_id, cu.n, cu.avg, cu.low, pv.n as pn, pv.avg as pavg
      from (select item_id, count(*) n, avg(rating) avg, count(*) filter (where rating <= 2) low from cur group by item_id) cu
      full join (select item_id, count(*) n, avg(rating) avg from prev group by item_id) pv on pv.item_id = cu.item_id)
  select jsonb_build_object(
    'rule', jsonb_build_object('low_avg_x100', v_rule.low_avg_x100, 'min_count', v_rule.min_count, 'guest_on', v_rule.guest_on),
    'totals', jsonb_build_object('count', (select count(*) from cur), 'avg', (select round(avg(rating), 2) from cur),
                                 'prev_count', (select count(*) from prev), 'prev_avg', (select round(avg(rating), 2) from prev),
                                 'guest', (select count(*) from cur where source = 'guest')),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'item_id', x.item_id, 'name', mi.name, 'count', coalesce(x.n, 0), 'avg', round(x.avg, 2), 'low', coalesce(x.low, 0),
        'prev_count', coalesce(x.pn, 0), 'prev_avg', round(x.pavg, 2),
        'flagged', coalesce(coalesce(x.n, 0) >= v_rule.min_count and x.avg * 100 < v_rule.low_avg_x100, false),
        'comments', (select coalesce(jsonb_agg(jsonb_build_object('rating', k.rating, 'comment', k.comment, 'at', k.created_at, 'source', k.source)
                                               order by k.created_at desc), '[]'::jsonb)
                       from (select * from cur where cur.item_id = x.item_id and cur.comment is not null order by created_at desc limit 3) k))
        order by coalesce(coalesce(x.n, 0) >= v_rule.min_count and x.avg * 100 < v_rule.low_avg_x100, false) desc, x.avg nulls last, x.n desc nulls last)
      from per x join public.menu_items mi on mi.id = x.item_id), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.dish_ratings_report(jsonb) from public, anon;
grant execute on function public.dish_ratings_report(jsonb) to authenticated, service_role;

-- ══ 3 · FRIDGE KPIs ═════════════════════════════════════════════════════════════════════════════════
alter table public.fridges add column max_gap_min integer check (max_gap_min is null or max_gap_min between 5 and 1440);
grant select (max_gap_min) on public.fridges to authenticated;

-- how long one reading may stand for the fridge before the time counts as "no data" (null = 2 × the expected interval)
create or replace function public.set_fridge_gap(p_fridge uuid, p_minutes integer) returns integer
language plpgsql security definer set search_path = '' as $$
declare fr public.fridges%rowtype;
begin
  select * into fr from public.fridges where id = p_fridge for update;
  if not found or not public.fridge_can_manage(fr.store_id) then raise exception 'fridges are set up by the owner or a manager' using errcode = '42501'; end if;
  if p_minutes is not null and p_minutes not between 5 and 1440 then raise exception 'between 5 and 1440 minutes' using errcode = '22023'; end if;
  update public.fridges set max_gap_min = p_minutes where id = fr.id;
  perform public.audit_record(fr.org_id, fr.store_id, 'settings.change', 'fridges', fr.id::text, jsonb_build_object('max_gap_min', p_minutes), 'db');
  return p_minutes;
end $$;
revoke all on function public.set_fridge_gap(uuid, integer) from public, anon;
grant execute on function public.set_fridge_gap(uuid, integer) to authenticated, service_role;

-- adds the seconds of [a, b) to the Bangkok days of an array that starts at `base` (midnight, +07, no daylight saving)
create or replace function public.fridge_kpi_add(arr numeric[], base timestamptz, a timestamptz, b timestamptz) returns numeric[]
language plpgsql immutable set search_path = '' as $$
declare i integer; e timestamptz; n integer := coalesce(array_length(arr, 1), 0);
begin
  a := greatest(a, base);
  while a < b loop
    i := floor(extract(epoch from (a - base)) / 86400)::integer + 1;
    exit when i > n;
    e := least(b, base + make_interval(hours => 24 * i));
    arr[i] := arr[i] + extract(epoch from (e - a));
    a := e;
  end loop;
  return arr;
end $$;
revoke all on function public.fridge_kpi_add(numeric[], timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.fridge_kpi_add(numeric[], timestamptz, timestamptz, timestamptz) to service_role;

-- one fridge, Bangkok days p_from … p_to, as of p_now → [{ day, len_s, in_s, out_s, nodata_s, excursions, exc_s, exc_long_s,
-- recoveries, recovery_s, recovery_max_s, readings, avg_t, min_t, max_t, expected, missed, alerts, acked, ack_s, ack_max_s }]
-- Days before the fridge existed and days still to come are left out.
create or replace function public.fridge_kpi_days(p_fridge uuid, p_from date, p_to date, p_now timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  fr public.fridges%rowtype;
  n integer := p_to - p_from + 1;
  base timestamptz := p_from::timestamp at time zone 'Asia/Bangkok';
  w_end timestamptz;
  z numeric[];
  v_in numeric[]; v_out numeric[]; v_exc numeric[]; v_exc_s numeric[]; v_exc_long numeric[]; v_rec numeric[]; v_rec_s numeric[]; v_rec_max numeric[];
  r record; prev record; has_prev boolean := false; v_end timestamptz; v_gap interval;
  in_exc boolean := false; exc_start timestamptz; exc_idx integer; exc_dur numeric := 0; i integer; v_is_out boolean;
  v_carry timestamptz; res jsonb;
begin
  select * into fr from public.fridges where id = p_fridge;
  if not found or n < 1 then return '[]'::jsonb; end if;
  w_end := least(base + make_interval(hours => 24 * n), p_now);
  z := array_fill(0::numeric, array[n]);
  v_in := z; v_out := z; v_exc := z; v_exc_s := z; v_exc_long := z; v_rec := z; v_rec_s := z; v_rec_max := z;
  -- the last reading before the period carries into its first hours
  select max(created_at) into v_carry from public.fridge_readings where fridge_id = fr.id and created_at < base;
  for r in select rd.created_at as t, rd.temp_t, rd.source from public.fridge_readings rd
            where rd.fridge_id = fr.id and rd.created_at >= coalesce(v_carry, base) and rd.created_at < p_now
            order by rd.created_at, rd.id loop
    if has_prev then
      v_end := least(r.t, prev.t + v_gap);
      if prev.temp_t < fr.min_t or prev.temp_t > fr.max_t then
        v_out := public.fridge_kpi_add(v_out, base, prev.t, least(v_end, w_end));
        if in_exc then exc_dur := exc_dur + extract(epoch from (v_end - prev.t)); end if;
      else
        v_in := public.fridge_kpi_add(v_in, base, prev.t, least(v_end, w_end));
      end if;
    end if;
    v_is_out := r.temp_t < fr.min_t or r.temp_t > fr.max_t;
    if v_is_out and not in_exc then
      in_exc := true; exc_start := r.t; exc_dur := 0;
      exc_idx := case when r.t >= base and r.t < w_end then floor(extract(epoch from (r.t - base)) / 86400)::integer + 1 end;
    elsif not v_is_out and in_exc then
      in_exc := false;
      if exc_idx is not null then
        v_exc[exc_idx] := v_exc[exc_idx] + 1; v_exc_s[exc_idx] := v_exc_s[exc_idx] + exc_dur;
        v_exc_long[exc_idx] := greatest(v_exc_long[exc_idx], exc_dur);
        v_rec[exc_idx] := v_rec[exc_idx] + 1; v_rec_s[exc_idx] := v_rec_s[exc_idx] + extract(epoch from (r.t - exc_start));
        v_rec_max[exc_idx] := greatest(v_rec_max[exc_idx], extract(epoch from (r.t - exc_start)));
      end if;
    end if;
    prev := r; has_prev := true;
    v_gap := make_interval(mins => coalesce(fr.max_gap_min, case when r.source = 'sensor' then 20 else 240 end));
  end loop;
  if has_prev then
    v_end := least(prev.t + v_gap, p_now);
    if prev.temp_t < fr.min_t or prev.temp_t > fr.max_t then
      v_out := public.fridge_kpi_add(v_out, base, prev.t, least(v_end, w_end));
      if in_exc then exc_dur := exc_dur + extract(epoch from (greatest(v_end, prev.t) - prev.t)); end if;
    else
      v_in := public.fridge_kpi_add(v_in, base, prev.t, least(v_end, w_end));
    end if;
  end if;
  -- an excursion still open: counted with its out-of-range time so far, no recovery yet
  if in_exc and exc_idx is not null then
    v_exc[exc_idx] := v_exc[exc_idx] + 1; v_exc_s[exc_idx] := v_exc_s[exc_idx] + exc_dur;
    v_exc_long[exc_idx] := greatest(v_exc_long[exc_idx], exc_dur);
  end if;
  select coalesce(jsonb_agg(d order by d ->> 'day'), '[]'::jsonb) into res from (
    select jsonb_build_object(
      'day', g.day, 'len_s', round(g.len), 'in_s', round(v_in[g.i]), 'out_s', round(v_out[g.i]),
      'nodata_s', greatest(round(g.len) - round(v_in[g.i]) - round(v_out[g.i]), 0),
      'excursions', v_exc[g.i], 'exc_s', round(v_exc_s[g.i]), 'exc_long_s', round(v_exc_long[g.i]),
      'recoveries', v_rec[g.i], 'recovery_s', round(v_rec_s[g.i]), 'recovery_max_s', round(v_rec_max[g.i]),
      'readings', coalesce(st.n, 0), 'sum_t', coalesce(st.s, 0), 'min_t', st.mn, 'max_t', st.mx,
      'avg_t', case when st.n > 0 then round(st.s::numeric / st.n) end,
      'expected', case when g.complete then fr.per_day else 0 end,
      'missed', case when g.complete and fr.active then greatest(fr.per_day - coalesce(st.n, 0), 0) else 0 end,
      'alerts', coalesce(al.n, 0), 'acked', coalesce(al.acked, 0), 'ack_s', coalesce(round(al.ack_s), 0), 'ack_max_s', coalesce(round(al.ack_max), 0)) as d
      from (select k as i, p_from + k - 1 as day,
                   extract(epoch from (least(base + make_interval(hours => 24 * k), w_end) - (base + make_interval(hours => 24 * (k - 1))))) as len,
                   base + make_interval(hours => 24 * k) <= p_now and fr.created_at <= base + make_interval(hours => 24 * (k - 1)) as complete
              from generate_series(1, n) k
             where base + make_interval(hours => 24 * (k - 1)) < p_now and fr.created_at < base + make_interval(hours => 24 * k)) g
      left join (select (rd.created_at at time zone 'Asia/Bangkok')::date as day, count(*) n, sum(rd.temp_t) s, min(rd.temp_t) mn, max(rd.temp_t) mx
                   from public.fridge_readings rd where rd.fridge_id = fr.id and rd.created_at >= base and rd.created_at < w_end group by 1) st on st.day = g.day
      left join (select (rd.created_at at time zone 'Asia/Bangkok')::date as day, count(*) n, count(rd.ack_at) acked,
                        sum(extract(epoch from (rd.ack_at - rd.alerted_at))) filter (where rd.ack_at is not null) ack_s,
                        max(extract(epoch from (rd.ack_at - rd.alerted_at))) filter (where rd.ack_at is not null) ack_max
                   from public.fridge_readings rd where rd.fridge_id = fr.id and rd.alerted_at is not null
                    and rd.created_at >= base and rd.created_at < w_end group by 1) al on al.day = g.day) x;
  return res;
end $$;
revoke all on function public.fridge_kpi_days(uuid, date, date, timestamptz) from public, anon, authenticated;
grant execute on function public.fridge_kpi_days(uuid, date, date, timestamptz) to service_role;

-- p = { store_id, from, to (Bangkok dates, ≤ 62 days) } → { fridges: [{ id, name, kind, min_t, max_t, per_day, active, max_gap_min, days }] }
create or replace function public.fridge_kpis(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_from date := (p ->> 'from')::date; v_to date := (p ->> 'to')::date;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.fridge_can_log(s.id) or public.fridge_can_manage(s.id)) then raise exception 'the fridge log needs a shop role' using errcode = '42501'; end if;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 61 then raise exception 'a period of up to 62 days' using errcode = '22023'; end if;
  return jsonb_build_object('fridges', coalesce((select jsonb_agg(jsonb_build_object(
      'id', f.id, 'name', f.name, 'kind', f.kind, 'min_t', f.min_t, 'max_t', f.max_t, 'per_day', f.per_day, 'active', f.active,
      'max_gap_min', f.max_gap_min, 'days', public.fridge_kpi_days(f.id, v_from, v_to)) order by f.name)
    from public.fridges f where f.store_id = s.id), '[]'::jsonb));
end $$;
revoke all on function public.fridge_kpis(jsonb) from public, anon;
grant execute on function public.fridge_kpis(jsonb) to authenticated, service_role;
