-- Migration 105 — restaurant ops round 5 (owner order 4 Dec 2026; plan docs/RESTAURANT-OPS-PLAN.md items 20, 18, 21).
-- (1) PARTY CHIPS on a bill: adults / children, the kind of party and where the guests come from — counts for a group, never
--     a person's identity. Gender counts (male / female / LGBTQ) are kept ONLY while the shop's switch is on; the switch is off
--     by default and only the owner or a platform administrator changes it (owner answer E). With the switch off the database
--     drops gender counts silently, so an offline till that sends them anyway never fails and nothing is stored.
-- (2) A LOG of menu items going sold out / back and of base-price changes, from now on (append-only, written by a trigger).
-- (3) Three read-only reports (report.view in that shop, a period of up to 62 days):
--     party_report  — bills, heads and spend by party type and by origin, the children share, gender totals when switched on;
--     zone_report   — per zone / floor: seats, seated bills, covers, revenue, seat hours used, available seat hours and RevPASH,
--                     where each bill's revenue is SPREAD over the clock hours it was seated (by minutes), plus an hour matrix;
--     menu_lenses   — per dish: units, revenue before VAT, plate cost, kitchen minutes (sent → ready), voids, sold-out hours and
--                     the units lost while sold out; pairs bought together; price changes with units per day before / after.
-- "Open hours" (the denominator of RevPASH and of lost sales) = the clock hours in which the shop had a guest seated or issued
-- a receipt: the shop's real trading hours, without an opening-hours setting to keep up to date.

-- ── (1) party chips ────────────────────────────────────────────────────────────
create or replace function public.party_ok(p jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare k text;
begin
  if p is null then return true; end if;
  if jsonb_typeof(p) <> 'object' then return false; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('adults', 'children', 'type', 'origin', 'male', 'female', 'lgbtq') then return false; end if;
    if k in ('adults', 'children', 'male', 'female', 'lgbtq') then
      if jsonb_typeof(p -> k) <> 'number' or (p ->> k)::numeric <> floor((p ->> k)::numeric) or (p ->> k)::numeric not between 0 and 99 then
        return false;
      end if;
    end if;
  end loop;
  if p ? 'type' and (jsonb_typeof(p -> 'type') <> 'string'
      or p ->> 'type' not in ('solo', 'couple', 'family', 'friends', 'business', 'tour_group', 'event')) then return false; end if;
  if p ? 'origin' and (jsonb_typeof(p -> 'origin') <> 'string'
      or p ->> 'origin' not in ('local', 'thai_visitor', 'foreign', 'mixed')) then return false; end if;
  return true;
end $$;
-- the CHECK below runs it as the person who writes the bill (a till account), so it needs EXECUTE
grant execute on function public.party_ok(jsonb) to authenticated, service_role;

alter table public.orders add column party jsonb;
alter table public.orders add constraint orders_party_ok check (public.party_ok(party));
alter table public.stores add column guest_gender_chips boolean not null default false;

-- gender counts are dropped unless the shop's switch is on; an empty object becomes null
create or replace function public.orders_party_trg() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.party is not null and jsonb_typeof(new.party) = 'object' then
    if (new.party ? 'male' or new.party ? 'female' or new.party ? 'lgbtq')
       and not coalesce((select s.guest_gender_chips from public.stores s where s.id = new.store_id), false) then
      new.party := new.party - 'male' - 'female' - 'lgbtq';
    end if;
    if new.party = '{}'::jsonb then new.party := null; end if;
  end if;
  return new;
end $$;
revoke all on function public.orders_party_trg() from public, anon, authenticated;
create trigger orders_party_trg before insert or update of party on public.orders
  for each row execute function public.orders_party_trg();

-- the switch: owner or platform administrator only, always through the function (audited). The guard runs as the CALLER
-- (not security definer), so current_user is the person's role and the service role / migrations keep their way in.
create or replace function public.stores_gender_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.guest_gender_chips is distinct from old.guest_gender_chips
     and coalesce(current_setting('bestie.gender_switch', true), '') <> 'on'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'only the owner or a platform administrator switches the gender chips' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.stores_gender_guard() from public, anon, authenticated;
create trigger stores_gender_guard before update of guest_gender_chips on public.stores
  for each row execute function public.stores_gender_guard();

create or replace function public.set_guest_gender_chips(p_store uuid, p_on boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype;
begin
  select * into s from public.stores where id = p_store and deleted_at is null;
  if not found or not (public.is_platform_admin() or (public.can_access_store(s.org_id, s.id) and public.is_org_owner(s.org_id))) then
    raise exception 'only the owner or a platform administrator switches the gender chips' using errcode = '42501';
  end if;
  perform set_config('bestie.gender_switch', 'on', true);
  update public.stores set guest_gender_chips = coalesce(p_on, false) where id = s.id;
  perform set_config('bestie.gender_switch', '', true);
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'store', s.id::text,
    jsonb_build_object('guest_gender_chips', coalesce(p_on, false)), 'db');
  return coalesce(p_on, false);
end $$;
revoke all on function public.set_guest_gender_chips(uuid, boolean) from public, anon;
grant execute on function public.set_guest_gender_chips(uuid, boolean) to authenticated, service_role;

-- ── (2) menu item events: sold out / back, base price ─────────────────────────────
create table public.menu_item_events (
  id         bigint generated always as identity primary key,
  org_id     uuid not null references public.orgs (id) on delete cascade,
  store_id   uuid not null references public.stores (id) on delete cascade,
  item_id    uuid not null references public.menu_items (id) on delete cascade,
  kind       text not null check (kind in ('sold_out', 'back', 'price')),
  old_price  bigint,
  new_price  bigint,
  at         timestamptz not null default now()
);
create index menu_item_events_store_idx on public.menu_item_events (store_id, item_id, at);
alter table public.menu_item_events enable row level security;
create policy menu_item_events_read on public.menu_item_events for select to authenticated
  using (public.can_access_store(org_id, store_id) and (public.is_org_owner(org_id) or public.has_permission(org_id, 'report.view')));
grant select on public.menu_item_events to authenticated;
grant all on public.menu_item_events to service_role;

create or replace function public.menu_item_events_trg() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.available is distinct from old.available and new.deleted_at is null then
    insert into public.menu_item_events (org_id, store_id, item_id, kind)
    values (new.org_id, new.store_id, new.id, case when new.available then 'back' else 'sold_out' end);
  end if;
  if (old.prices ->> 'base') is distinct from (new.prices ->> 'base') and new.deleted_at is null then
    insert into public.menu_item_events (org_id, store_id, item_id, kind, old_price, new_price)
    values (new.org_id, new.store_id, new.id, 'price', (old.prices ->> 'base')::bigint, (new.prices ->> 'base')::bigint);
  end if;
  return new;
end $$;
revoke all on function public.menu_item_events_trg() from public, anon, authenticated;
create trigger menu_item_events_trg after update of available, prices on public.menu_items
  for each row execute function public.menu_item_events_trg();

-- ── (3) shared pieces of the reports ─────────────────────────────────────────────
create or replace function public.report_store_check(p jsonb, out s public.stores, out v_from date, out v_to date)
language plpgsql stable security definer set search_path = '' as $$
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_access_store(s.org_id, s.id) and (public.is_org_owner(s.org_id) or public.has_permission(s.org_id, 'report.view'))) then
    raise exception 'report.view needed in this shop' using errcode = '42501';
  end if;
  v_from := (p ->> 'from')::date; v_to := (p ->> 'to')::date;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 61 then raise exception 'a period of up to 62 days' using errcode = '22023'; end if;
end $$;
revoke all on function public.report_store_check(jsonb) from public, anon, authenticated;
grant execute on function public.report_store_check(jsonb) to service_role;

-- a paid bill's seated interval: opened → closed (the receipt's time when the bill has no close time), at most 6 hours
create or replace function public.bill_seated(p_store uuid, p_from timestamptz, p_to timestamptz)
returns table (order_id uuid, table_id uuid, covers integer, revenue bigint, t0 timestamptz, t1 timestamptz)
language sql stable security definer set search_path = '' as $$
  select o.id, o.table_id,
         greatest(coalesce((o.party ->> 'adults')::int + coalesce((o.party ->> 'children')::int, 0), o.covers, 1), 1),
         r.net_before_vat, o.created_at,
         greatest(least(coalesce(o.closed_at, r.issued_at), o.created_at + interval '6 hours'), o.created_at + interval '1 minute')
    from public.orders o join public.receipts r on r.order_id = o.id
   where o.store_id = p_store and o.status = 'paid' and o.channel = 'dine-in' and o.table_id is not null
     and r.issued_at >= p_from and r.issued_at < p_to
$$;
revoke all on function public.bill_seated(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.bill_seated(uuid, timestamptz, timestamptz) to service_role;

-- the clock hours in which the shop traded: a guest was seated, or a receipt was issued
create or replace function public.shop_open_slots(p_store uuid, p_from timestamptz, p_to timestamptz)
returns table (slot timestamptz)
language sql stable security definer set search_path = '' as $$
  select distinct h from (
    select generate_series(date_trunc('hour', b.t0), b.t1 - interval '1 second', interval '1 hour') as h
      from public.bill_seated(p_store, p_from, p_to) b
    union all
    select date_trunc('hour', r.issued_at) from public.receipts r
     where r.store_id = p_store and r.issued_at >= p_from and r.issued_at < p_to
  ) x where h >= p_from and h < p_to
$$;
revoke all on function public.shop_open_slots(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.shop_open_slots(uuid, timestamptz, timestamptz) to service_role;

-- ── party report ───────────────────────────────────────────────────────────────
-- p = { store_id, from, to } → { gender_on, totals, by_type: [...], by_origin: [...], gender? }
create or replace function public.party_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c record; v_from timestamptz; v_to timestamptz; res jsonb;
begin
  c := public.report_store_check(p);
  v_from := (c.v_from::timestamp) at time zone 'Asia/Bangkok'; v_to := ((c.v_to + 1)::timestamp) at time zone 'Asia/Bangkok';
  with b as (
    select o.party, r.net_before_vat as revenue,
           coalesce((o.party ->> 'adults')::int, greatest(coalesce(o.covers, 0) - coalesce((o.party ->> 'children')::int, 0), 0)) as adults,
           coalesce((o.party ->> 'children')::int, 0) as children,
           coalesce(o.party ->> 'type', 'unknown') as ptype, coalesce(o.party ->> 'origin', 'unknown') as porigin,
           coalesce((o.party ->> 'male')::int, 0) as male, coalesce((o.party ->> 'female')::int, 0) as female,
           coalesce((o.party ->> 'lgbtq')::int, 0) as lgbtq
      from public.orders o join public.receipts r on r.order_id = o.id
     where o.store_id = (c.s).id and o.status = 'paid' and r.issued_at >= v_from and r.issued_at < v_to)
  select jsonb_build_object(
    'gender_on', (c.s).guest_gender_chips,
    'totals', (select jsonb_build_object('bills', count(*), 'with_party', count(*) filter (where party is not null),
                 'adults', coalesce(sum(adults), 0), 'children', coalesce(sum(children), 0), 'revenue', coalesce(sum(revenue), 0),
                 'revenue_counted', coalesce(sum(revenue) filter (where coalesce(adults, 0) + children > 0), 0)) from b),
    'by_type', coalesce((select jsonb_agg(jsonb_build_object('key', ptype, 'bills', n, 'heads', h, 'children', ch, 'revenue', rv) order by n desc)
                 from (select ptype, count(*) n, coalesce(sum(coalesce(adults, 0) + children), 0) h, sum(children) ch, sum(revenue) rv from b group by ptype) x), '[]'::jsonb),
    'by_origin', coalesce((select jsonb_agg(jsonb_build_object('key', porigin, 'bills', n, 'heads', h, 'children', ch, 'revenue', rv) order by n desc)
                 from (select porigin, count(*) n, coalesce(sum(coalesce(adults, 0) + children), 0) h, sum(children) ch, sum(revenue) rv from b group by porigin) x), '[]'::jsonb),
    'gender', case when (c.s).guest_gender_chips then
                 (select jsonb_build_object('male', coalesce(sum(male), 0), 'female', coalesce(sum(female), 0), 'lgbtq', coalesce(sum(lgbtq), 0)) from b)
               end)
    into res;
  return res;
end $$;
revoke all on function public.party_report(jsonb) from public, anon;
grant execute on function public.party_report(jsonb) to authenticated, service_role;

-- ── zone report (RevPASH) ──────────────────────────────────────────────────────
-- p = { store_id, from, to } → { open_hours, zones: [...], hours: [{ zone, hour, revenue, seat_minutes, open_hours }] }
create or replace function public.zone_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c record; v_from timestamptz; v_to timestamptz; res jsonb;
begin
  c := public.report_store_check(p);
  v_from := (c.v_from::timestamp) at time zone 'Asia/Bangkok'; v_to := ((c.v_to + 1)::timestamp) at time zone 'Asia/Bangkok';
  with tz as (
    select coalesce(nullif(btrim(t.zone), ''), '') as zone, t.id, t.seats
      from public.dining_tables t
     where t.store_id = (c.s).id and t.kind = 'table' and t.deleted_at is null),
  zs as (select zone, count(*) as tables, coalesce(sum(seats), 0) as seats from tz group by zone),
  bills as (
    select b.*, coalesce(tz.zone, '') as zone, extract(epoch from (b.t1 - b.t0)) / 60.0 as mins
      from public.bill_seated((c.s).id, v_from, v_to) b left join tz on tz.id = b.table_id),
  -- each bill's minutes in each clock hour it was seated
  parts as (
    select bl.order_id, bl.zone, bl.covers, bl.revenue, bl.mins, h,
           extract(epoch from (least(bl.t1, h + interval '1 hour') - greatest(bl.t0, h))) / 60.0 as m
      from bills bl, generate_series(date_trunc('hour', bl.t0), bl.t1 - interval '1 second', interval '1 hour') h),
  slots as (select slot from public.shop_open_slots((c.s).id, v_from, v_to)),
  per_hour as (
    select zone, extract(hour from (h at time zone 'Asia/Bangkok'))::int as hr,
           sum(revenue * m / greatest(mins, 1)) as rev, sum(covers * m) as seat_min
      from parts group by 1, 2),
  slot_hours as (select extract(hour from (slot at time zone 'Asia/Bangkok'))::int as hr, count(*) as n from slots group by 1)
  select jsonb_build_object(
    'open_hours', (select count(*) from slots),
    'zones', coalesce((select jsonb_agg(jsonb_build_object(
        'zone', z.zone, 'tables', coalesce(zs.tables, 0), 'seats', coalesce(zs.seats, 0),
        'bills', coalesce(bz.bills, 0), 'covers', coalesce(bz.covers, 0), 'revenue', coalesce(bz.revenue, 0),
        'seat_minutes', coalesce(round(bz.seat_min), 0), 'bill_minutes', coalesce(round(bz.bill_min), 0)) order by z.zone)
      from (select zone from zs union select zone from bills) z
      left join zs on zs.zone = z.zone
      left join (select zone, count(*) bills, sum(covers) covers, sum(revenue) revenue, sum(covers * mins) seat_min, sum(mins) bill_min
                   from bills group by zone) bz on bz.zone = z.zone), '[]'::jsonb),
    'hours', coalesce((select jsonb_agg(jsonb_build_object('zone', ph.zone, 'hour', ph.hr, 'revenue', round(ph.rev),
                                                           'seat_minutes', round(ph.seat_min), 'open_hours', coalesce(sh.n, 0))
                                        order by ph.zone, ph.hr)
      from per_hour ph left join slot_hours sh on sh.hr = ph.hr), '[]'::jsonb),
    'slot_hours', coalesce((select jsonb_object_agg(hr::text, n) from slot_hours), '{}'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.zone_report(jsonb) from public, anon;
grant execute on function public.zone_report(jsonb) to authenticated, service_role;

-- ── menu lenses ────────────────────────────────────────────────────────────────
-- p = { store_id, from, to } → { bills, open_hours, items: [...], pairs: [...], prices: [...], void_reasons: [...] }
create or replace function public.menu_lenses(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c record; v_from timestamptz; v_to timestamptz; res jsonb; v_open integer;
begin
  c := public.report_store_check(p);
  v_from := (c.v_from::timestamp) at time zone 'Asia/Bangkok'; v_to := ((c.v_to + 1)::timestamp) at time zone 'Asia/Bangkok';
  select count(*) into v_open from public.shop_open_slots((c.s).id, v_from, v_to);
  with paid as (
    select o.id, r.vat_registered, r.price_mode, r.vat_bps
      from public.orders o join public.receipts r on r.order_id = o.id
     where o.store_id = (c.s).id and o.status = 'paid' and r.issued_at >= v_from and r.issued_at < v_to),
  sold as (
    select l.item_id, l.order_id, l.quantity, l.sent_at, l.ready_at,
           case when p2.vat_registered and p2.price_mode = 'inclusive'
                then (l.unit_price::numeric * l.quantity) * 10000 / (10000 + p2.vat_bps)
                else l.unit_price::numeric * l.quantity end as rev
      from public.order_lines l join paid p2 on p2.id = l.order_id
     where l.status <> 'void' and l.item_id is not null),
  voids as (
    select l.item_id, l.quantity, l.unit_price, l.void_reason
      from public.order_lines l join public.orders o on o.id = l.order_id
     where o.store_id = (c.s).id and l.status = 'void' and l.sent_at is not null and l.item_id is not null
       and l.updated_at >= v_from and l.updated_at < v_to),
  -- sold-out intervals (from the log) clipped to the period and counted in the shop's open hours
  ev as (
    select e.item_id, e.kind, e.at, lead(e.at) over (partition by e.item_id order by e.at, e.id) as next_at
      from public.menu_item_events e where e.store_id = (c.s).id and e.kind in ('sold_out', 'back') and e.at < v_to),
  outs as (
    select item_id, greatest(at, v_from) as a, least(coalesce(next_at, now()), v_to) as b
      from ev where kind = 'sold_out' and coalesce(next_at, now()) > v_from),
  out_hours as (
    select o2.item_id, count(distinct s.slot) as n
      from outs o2 join public.shop_open_slots((c.s).id, v_from, v_to) s
        on s.slot < o2.b and s.slot + interval '1 hour' > o2.a
     where o2.b > o2.a group by o2.item_id),
  items as (
    select m.id as item_id, m.name, coalesce(sd.qty, 0) as qty, coalesce(sd.rev, 0) as rev, sd.bills,
           sd.k_lines, sd.k_min, coalesce(vd.n, 0) as void_lines, coalesce(vd.q, 0) as void_qty, coalesce(vd.v, 0) as void_value,
           coalesce(oh.n, 0) as out_hours
      from public.menu_items m
      left join (select item_id, sum(quantity) qty, round(sum(rev)) rev, count(distinct order_id) bills,
                        count(*) filter (where ready_at > sent_at and ready_at - sent_at < interval '3 hours') k_lines,
                        avg(extract(epoch from (ready_at - sent_at)) / 60.0) filter (where ready_at > sent_at and ready_at - sent_at < interval '3 hours') k_min
                   from sold group by item_id) sd on sd.item_id = m.id
      left join (select item_id, count(*) n, sum(quantity) q, sum(unit_price * quantity) v from voids group by item_id) vd on vd.item_id = m.id
      left join out_hours oh on oh.item_id = m.id
     where m.store_id = (c.s).id and (m.deleted_at is null or sd.qty is not null)
       and (sd.qty is not null or vd.n is not null or oh.n is not null)),
  bill_items as (select distinct order_id, item_id from sold),
  pairs as (
    select a.item_id as a, b.item_id as b, count(*) as together
      from bill_items a join bill_items b on a.order_id = b.order_id and a.item_id < b.item_id
     group by 1, 2 having count(*) >= 2 order by count(*) desc limit 20)
  select jsonb_build_object(
    'bills', (select count(*) from paid),
    'open_hours', v_open,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'item_id', i.item_id, 'name', i.name, 'qty', i.qty, 'revenue', i.rev, 'bills', coalesce(i.bills, 0),
        'cost_unit', round(public.menu_item_cost(i.item_id)),
        'kitchen_lines', coalesce(i.k_lines, 0), 'kitchen_minutes', case when i.k_min is null then null else round(i.k_min::numeric, 1) end,
        'void_lines', i.void_lines, 'void_qty', i.void_qty, 'void_value', i.void_value,
        'out_hours', i.out_hours,
        -- units lost while sold out = units per open hour when it could be ordered × the open hours it could not
        'lost_units', case when i.out_hours > 0 and v_open - i.out_hours > 0 and i.qty > 0
                           then round(i.qty::numeric / (v_open - i.out_hours) * i.out_hours, 1) else 0 end) order by i.rev desc)
      from items i), '[]'::jsonb),
    'pairs', coalesce((select jsonb_agg(jsonb_build_object(
        'a', pr.a, 'b', pr.b, 'a_name', (select name from public.menu_items where id = pr.a), 'b_name', (select name from public.menu_items where id = pr.b),
        'together', pr.together,
        'a_bills', (select count(*) from bill_items where item_id = pr.a), 'b_bills', (select count(*) from bill_items where item_id = pr.b))
        order by pr.together desc) from pairs pr), '[]'::jsonb),
    'prices', coalesce((select jsonb_agg(jsonb_build_object(
        'item_id', e.item_id, 'name', (select name from public.menu_items where id = e.item_id), 'at', e.at,
        'old_price', e.old_price, 'new_price', e.new_price,
        'units_before', (select coalesce(sum(l.quantity), 0) from public.order_lines l join public.orders o on o.id = l.order_id join public.receipts r on r.order_id = o.id
                          where l.item_id = e.item_id and l.status <> 'void' and o.status = 'paid' and r.issued_at >= e.at - interval '14 days' and r.issued_at < e.at),
        'units_after', (select coalesce(sum(l.quantity), 0) from public.order_lines l join public.orders o on o.id = l.order_id join public.receipts r on r.order_id = o.id
                          where l.item_id = e.item_id and l.status <> 'void' and o.status = 'paid' and r.issued_at >= e.at and r.issued_at < least(e.at + interval '14 days', now())),
        'days_after', greatest(least(14, extract(epoch from (now() - e.at)) / 86400.0), 0)::numeric(6, 2))
        order by e.at desc)
      from public.menu_item_events e where e.store_id = (c.s).id and e.kind = 'price' and e.at >= v_from and e.at < v_to), '[]'::jsonb),
    'void_reasons', coalesce((select jsonb_agg(jsonb_build_object('item_id', item_id, 'reason', reason, 'lines', n) order by n desc)
      from (select item_id, coalesce(nullif(btrim(void_reason), ''), '') as reason, count(*) n from voids group by 1, 2) vr), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.menu_lenses(jsonb) from public, anon;
grant execute on function public.menu_lenses(jsonb) to authenticated, service_role;
