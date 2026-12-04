-- Migration 107 — restaurant ops round 3 leftovers (plan docs/RESTAURANT-OPS-PLAN.md items 8, 11, 19):
--  * COMPS with a reason: a whole bill given away (marketing / guest or influencer, service recovery, staff meal, owner / house,
--    tasting / training), approved with the PIN of a person who may give a discount (`order.discount`, like the manager discount).
--    The lines go to price 0 through the one privileged door (the list price is kept), the comp is an append-only row, the till
--    then closes the bill with a 0 total through its normal closing (receipt series, stock deduction and reports unchanged).
--    In the daily P&L the food cost of comped bills leaves "food cost" and becomes its own line `comps` (marketing), by reason.
--  * EXCEPTIONS per person (and per closed shift): voids after sending, whole bills cancelled, manager discounts, comps, off-menu
--    lines, drawer openings without a sale, returns, cash differences; thresholds are data per shop; rows above one are flagged.
--  * STAFF SEE THE INCENTIVE: one function returns only the pool so far, the winning days, why the last finished day won or not
--    (codes, no amounts), the person's own days and estimated share — never sales, costs or other people's shares.
--  * QUALITY GATES (data, owner / staff.manage, audited): (a) a food-cost FLOOR below which a day does not win (cutting portions
--    must not pay); (b) a CAP on the month's share of 1–2 star feedback above which the pool is not released; (c) a CUT-OFF:
--    a day's result is frozen N days after it ends (append-only snapshot); a frozen day whose live figures later differ must be
--    confirmed before the month can be recorded. Every gate is off / neutral by default except the cut-off (2 days), which only
--    freezes figures that are already final.

insert into public.audit_event_types (id, grp, critical) values ('order.comp', 'order', true) on conflict (id) do nothing;

-- ══ 1 · COMPS ═══════════════════════════════════════════════════════════════════════════════════════
create table public.order_comps (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  order_id      uuid not null unique references public.orders (id),
  reason        text not null check (reason in ('marketing', 'service_recovery', 'staff_meal', 'house', 'tasting')),
  guest_name    text check (guest_name is null or length(guest_name) between 1 and 80),
  purpose       text check (purpose is null or length(purpose) between 1 and 200),
  requested_by  uuid references public.staff (id) on delete set null,
  approved_by   uuid not null references public.staff (id),
  menu_value    bigint not null check (menu_value >= 0),        -- satang at list price (what the guest would have paid)
  price_before  bigint not null check (price_before >= 0),      -- satang the bill stood at when it was comped
  lines         integer not null check (lines > 0),
  created_at    timestamptz not null default now()
);
create index order_comps_store_idx on public.order_comps (store_id, created_at);
alter table public.order_comps enable row level security;
create policy order_comps_read on public.order_comps for select to authenticated using (public.can_view_finance(store_id) or public.can_manage_finance(store_id));
revoke all on public.order_comps from anon, authenticated;
grant select on public.order_comps to authenticated;
create trigger order_comps_frozen before update or delete on public.order_comps for each row execute function public.history_frozen();

-- the staff row of a signed-in account in a business (audit rows know the account, not the person)
create or replace function public.staff_of_user(p_org uuid, p_user uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select s.id from public.staff s where s.org_id = p_org and s.user_id = p_user and p_user is not null
   order by s.active desc, s.created_at limit 1
$$;
revoke all on function public.staff_of_user(uuid, uuid) from public, anon, authenticated;
grant execute on function public.staff_of_user(uuid, uuid) to service_role;

-- p = { order_id, reason, guest_name?, purpose?, staff_id? (who asks), manager_id, manager_pin }
create or replace function public.comp_order_with_manager(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype; m public.staff%rowtype; v_ok boolean; v_check text; v_id uuid;
  v_reason text := p ->> 'reason';
  v_guest text := nullif(left(btrim(coalesce(p ->> 'guest_name', '')), 80), '');
  v_purpose text := nullif(left(btrim(coalesce(p ->> 'purpose', '')), 200), '');
  v_asker uuid := nullif(p ->> 'staff_id', '')::uuid;
  v_value bigint; v_before bigint; v_lines integer;
begin
  select * into o from public.orders where id = (p ->> 'order_id')::uuid for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if not (public.can_access_store(o.org_id, o.store_id) and public.has_permission(o.org_id, 'order.create')) then
    raise exception 'changing a bill needs order.create' using errcode = '42501';
  end if;
  select id into v_id from public.order_comps where order_id = o.id;
  if found then return jsonb_build_object('ok', true, 'replay', true, 'comp_id', v_id); end if;
  if o.status in ('paid', 'void') then raise exception 'order is already closed' using errcode = '23514'; end if;
  if public.order_held_total(o.id) > 0 or exists (select 1 from public.payment_attempts a where a.order_id = o.id and a.status in ('created', 'pending')) then
    raise exception 'the bill holds money or is waiting for a payment' using errcode = '55006';
  end if;
  if o.points_used > 0 then raise exception 'take the points off the bill first' using errcode = '55000'; end if;
  if v_reason is null or v_reason not in ('marketing', 'service_recovery', 'staff_meal', 'house', 'tasting') then
    raise exception 'a reason from the list is required' using errcode = '22023';
  end if;
  select count(*), coalesce(sum(coalesce(l.list_price, l.unit_price)::bigint * l.quantity), 0), coalesce(sum(l.unit_price::bigint * l.quantity), 0)
    into v_lines, v_value, v_before
    from public.order_lines l where l.order_id = o.id and l.status <> 'void';
  if v_lines = 0 or v_before = 0 then raise exception 'nothing on the bill to give away' using errcode = '55000'; end if;

  select * into m from public.staff s where s.id = (p ->> 'manager_id')::uuid and s.org_id = o.org_id and s.active;
  if not found then raise exception 'approver not found' using errcode = '28000'; end if;
  select exists (select 1 from public.roles r where r.id = m.role_id and (r.built_in = 'owner' or 'order.discount' = any (r.permissions))) into v_ok;
  if not v_ok then raise exception 'that person cannot approve a comp' using errcode = '28000'; end if;
  v_check := public.verify_staff_pin(m.id, coalesce(p ->> 'manager_pin', ''));
  if v_check <> 'ok' then return jsonb_build_object('ok', false); end if;   -- an answer, not an exception: the wrong-PIN counter must survive

  if v_asker is not null and not exists (select 1 from public.staff s where s.id = v_asker and s.org_id = o.org_id) then v_asker := null; end if;
  if v_asker is null then v_asker := public.staff_of_user(o.org_id, auth.uid()); end if;

  perform set_config('bestie.paying', 'on', true::boolean);   -- the one door through which sent lines may change price
  -- the comp replaces any promotion on the line (the list price stays as the menu value)
  update public.order_lines set list_price = coalesce(list_price, unit_price), unit_price = 0, promo_id = null
   where order_id = o.id and status <> 'void';
  perform set_config('bestie.paying', '', true);
  insert into public.order_comps (org_id, store_id, order_id, reason, guest_name, purpose, requested_by, approved_by, menu_value, price_before, lines)
  values (o.org_id, o.store_id, o.id, v_reason, v_guest, v_purpose, v_asker, m.id, v_value, v_before, v_lines)
  returning id into v_id;
  perform public.audit_record(o.org_id, o.store_id, 'order.comp', 'orders', o.id::text,
    jsonb_build_object('number', o.number, 'reason', v_reason, 'menu_value', v_value, 'price_before', v_before, 'lines', v_lines,
                       'approved_by', m.id, 'requested_by', v_asker), 'db');
  return jsonb_build_object('ok', true, 'replay', false, 'comp_id', v_id, 'menu_value', v_value);
end $$;
revoke all on function public.comp_order_with_manager(jsonb) from public, anon;
grant execute on function public.comp_order_with_manager(jsonb) to authenticated, service_role;

-- what a bill's dishes cost the shop (FIFO value of its sale moves + ingredients booked on its lines); 0 until it is paid
create or replace function public.order_food_cost(p_order uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(round(sum(
           case when m.place_id is null and m.kind = 'sale' then public.stock_move_value(m.id)
                when m.place_id is null and m.kind = 'return' then -public.stock_move_value(m.id) else 0 end
         + case when m.order_line_id is not null then (case when m.qty_delta < 0 then public.stock_move_value(m.id) else -public.stock_move_value(m.id) end) else 0 end)), 0)::bigint
    from public.stock_moves m where m.order_id = p_order
$$;
revoke all on function public.order_food_cost(uuid) from public, anon, authenticated;
grant execute on function public.order_food_cost(uuid) to service_role;

-- p = { store_id, from, to (Bangkok dates, at most 92 days) } → { totals, by_reason, by_approver, comps }   (report.view)
create or replace function public.comps_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_from date := (p ->> 'from')::date; v_to date := (p ->> 'to')::date;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_view_finance(s.id) or public.can_manage_finance(s.id)) then raise exception 'report.view needed in this shop' using errcode = '42501'; end if;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 91 then raise exception 'a period of up to 92 days' using errcode = '22023'; end if;
  return (
    with c as (
      select c.*, o.number, o.status as order_status, public.order_food_cost(c.order_id) as cost,
             rq.display_name as requested_name, ap.display_name as approved_name
        from public.order_comps c join public.orders o on o.id = c.order_id
        left join public.staff rq on rq.id = c.requested_by left join public.staff ap on ap.id = c.approved_by
       where c.store_id = s.id and (c.created_at at time zone 'Asia/Bangkok')::date between v_from and v_to)
    select jsonb_build_object(
      'from', v_from, 'to', v_to,
      'totals', (select jsonb_build_object('comps', count(*), 'menu_value', coalesce(sum(menu_value), 0), 'cost', coalesce(sum(cost), 0)) from c),
      'by_reason', coalesce((select jsonb_agg(jsonb_build_object('reason', reason, 'comps', n, 'menu_value', v, 'cost', k) order by v desc)
                               from (select reason, count(*) n, sum(menu_value) v, sum(cost) k from c group by reason) z), '[]'::jsonb),
      'by_approver', coalesce((select jsonb_agg(jsonb_build_object('staff_id', approved_by, 'name', approved_name, 'comps', n, 'menu_value', v) order by v desc)
                                 from (select approved_by, max(approved_name) approved_name, count(*) n, sum(menu_value) v from c group by approved_by) z), '[]'::jsonb),
      'comps', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'at', created_at, 'number', number, 'paid', order_status = 'paid',
                                   'reason', reason, 'guest_name', guest_name, 'purpose', purpose, 'requested_by', requested_name,
                                   'approved_by', approved_name, 'menu_value', menu_value, 'cost', cost) order by created_at desc)
                           from c), '[]'::jsonb)));
end $$;
revoke all on function public.comps_report(jsonb) from public, anon;
grant execute on function public.comps_report(jsonb) to authenticated, service_role;

-- ══ 4 · QUALITY GATES (read by the P&L and the incentive) ═════════════════════════════════════════════
create table public.store_incentive_gates (
  store_id             uuid primary key references public.stores (id) on delete cascade,
  org_id               uuid not null references public.orgs (id) on delete cascade,
  food_cost_floor_bps  integer check (food_cost_floor_bps is null or food_cost_floor_bps between 1 and 10000),   -- null = off
  feedback_cap_bps     integer check (feedback_cap_bps is null or feedback_cap_bps between 0 and 10000),        -- null = off
  freeze_days          integer default 2 check (freeze_days is null or freeze_days between 0 and 14),          -- null = no cut-off
  updated_by           uuid references public.staff (id) on delete set null,
  updated_at           timestamptz not null default now()
);
alter table public.store_incentive_gates enable row level security;
create policy store_incentive_gates_read on public.store_incentive_gates for select to authenticated using (public.can_view_finance(store_id) or public.can_manage_finance(store_id));
revoke all on public.store_incentive_gates from anon, authenticated;
grant select on public.store_incentive_gates to authenticated;

-- the gates of a shop (defaults when it has none): { food_cost_floor_bps, feedback_cap_bps, freeze_days }
create or replace function public.incentive_gates(p_store uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_build_object('food_cost_floor_bps', g.food_cost_floor_bps, 'feedback_cap_bps', g.feedback_cap_bps, 'freeze_days', g.freeze_days)
                     from public.store_incentive_gates g where g.store_id = p_store),
                  jsonb_build_object('food_cost_floor_bps', null, 'feedback_cap_bps', null, 'freeze_days', 2))
$$;
revoke all on function public.incentive_gates(uuid) from public, anon;
grant execute on function public.incentive_gates(uuid) to authenticated, service_role;

-- p = { store_id, food_cost_floor_bps|null, feedback_cap_bps|null, freeze_days|null }   (owner / staff.manage, audited)
create or replace function public.save_incentive_gates(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_floor integer; v_cap integer; v_freeze integer; v_staff uuid;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_finance(s.id) then raise exception 'the owner or a manager sets the incentive rules' using errcode = '42501'; end if;
  v_floor := nullif(p ->> 'food_cost_floor_bps', '')::integer;
  v_cap := nullif(p ->> 'feedback_cap_bps', '')::integer;
  v_freeze := nullif(p ->> 'freeze_days', '')::integer;
  if (v_floor is not null and v_floor not between 1 and 10000) or (v_cap is not null and v_cap not between 0 and 10000)
     or (v_freeze is not null and v_freeze not between 0 and 14) then
    raise exception 'out of range' using errcode = '22023';
  end if;
  v_staff := public.staff_of_user(s.org_id, auth.uid());
  insert into public.store_incentive_gates (store_id, org_id, food_cost_floor_bps, feedback_cap_bps, freeze_days, updated_by)
  values (s.id, s.org_id, v_floor, v_cap, v_freeze, v_staff)
  on conflict (store_id) do update set food_cost_floor_bps = v_floor, feedback_cap_bps = v_cap, freeze_days = v_freeze,
                                       updated_by = v_staff, updated_at = now();
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'incentive_gates', s.id::text,
    jsonb_build_object('food_cost_floor_bps', v_floor, 'feedback_cap_bps', v_cap, 'freeze_days', v_freeze), 'db');
  return public.incentive_gates(s.id);
end $$;
revoke all on function public.save_incentive_gates(jsonb) from public, anon;
grant execute on function public.save_incentive_gates(jsonb) to authenticated, service_role;

-- ══ daily P&L: comps as their own line, the food-cost floor, why a day won or not (re-created from migration 104) ══
create or replace function public.pnl_day_core(p_store uuid, p_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  st public.store_pnl_settings;
  v_from timestamptz := (p_day::timestamp) at time zone 'Asia/Bangkok';
  v_to timestamptz := ((p_day + 1)::timestamp) at time zone 'Asia/Bangkok';
  v_sales bigint; v_bills integer; v_food bigint; v_waste bigint; v_staff bigint; v_places bigint; v_shrink bigint;
  v_purch bigint; v_heads integer; v_exp bigint := 0; v_cats jsonb := '{}'::jsonb; e public.shop_expenses; x bigint;
  v_events bigint; v_offest numeric; v_gross bigint; v_net bigint; v_p30 bigint; v_w30 bigint; v_food_bps integer; v_net_bps integer; v_waste_bps integer; v_win boolean;
  v_comps bigint; v_comps_by jsonb; v_floor integer; v_misses text[] := '{}';
begin
  st := public.pnl_settings(p_store);
  v_floor := (public.incentive_gates(p_store) ->> 'food_cost_floor_bps')::integer;
  select coalesce(sum(r.net_before_vat), 0), count(*) into v_sales, v_bills
    from public.receipts r where r.store_id = p_store and r.issued_at >= v_from and r.issued_at < v_to;
  -- the moves of the day by what they were, valued at their FIFO lots
  -- a sale's ingredients belong to the day its receipt was ISSUED (an offline bill synced the next morning, or paid at 00:10
  -- for a dinner, stays with its sale); every other move belongs to the moment it was booked
  -- what a COMPED bill used is not food cost of sales: it is the comps line (marketing), by the comp's reason
  with sold as (
    select r.order_id from public.receipts r
     where r.store_id = p_store and r.issued_at >= v_from and r.issued_at < v_to),
  mv as (
    select m.kind, m.qty_delta, m.place_id, pl.purpose, m.event_id, m.order_line_id, public.stock_move_value(m.id) as val, c.reason as comp
      from public.stock_moves m left join public.stock_places pl on pl.id = m.place_id
      left join public.order_comps c on c.order_id = m.order_id
     where m.store_id = p_store and (m.kind = 'sale' or m.order_line_id is not null) and m.order_id in (select order_id from sold)
    union all
    select m.kind, m.qty_delta, m.place_id, pl.purpose, m.event_id, m.order_line_id, public.stock_move_value(m.id) as val, null::text as comp
      from public.stock_moves m left join public.stock_places pl on pl.id = m.place_id
     where m.store_id = p_store and m.created_at >= v_from and m.created_at < v_to
       and not ((m.kind = 'sale' or m.order_line_id is not null) and m.order_id is not null
                and exists (select 1 from public.receipts r where r.order_id = m.order_id))),
  fv as (
    select mv.*, (case when place_id is null and kind = 'sale' then val when place_id is null and kind = 'return' then -val else 0 end)
                 + (case when order_line_id is not null then (case when qty_delta < 0 then val else -val end) else 0 end) as food
      from mv),
  agg as (
    select coalesce(sum(food) filter (where comp is null), 0) as food_cost,
           coalesce(sum(food) filter (where comp is not null), 0) as comps,
           coalesce(sum(val) filter (where kind = 'waste' and (purpose is null or purpose <> 'staff_food')), 0) as waste,
           coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where purpose = 'staff_food' and kind in ('use', 'waste', 'count')), 0) as staff_food,
           coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where place_id is not null and purpose <> 'staff_food' and kind in ('use', 'count')), 0) as places,
           coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where place_id is null and event_id is not null and kind in ('use', 'adjust')), 0) as events,
           coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where place_id is null and kind = 'count'), 0) as shrink,
           coalesce(sum(val) filter (where place_id is null and kind = 'receive'), 0) as purch
      from fv),
  byr as (
    select coalesce(jsonb_object_agg(comp, v), '{}'::jsonb) as by_reason
      from (select comp, round(sum(food))::bigint as v from fv where comp is not null group by comp) z)
  select agg.food_cost, agg.comps, agg.waste, agg.staff_food, agg.places, agg.events, agg.shrink, agg.purch, byr.by_reason
    into v_food, v_comps, v_waste, v_staff, v_places, v_events, v_shrink, v_purch, v_comps_by
    from agg, byr;
  -- off-menu lines of the day's bills that nobody has costed with ingredients yet: the reviewed estimate or the shop's default %
  select coalesce(sum(public.offmenu_line_cost(l.id)), 0) into v_offest
    from public.order_lines l join public.receipts r on r.order_id = l.order_id
   where r.store_id = p_store and r.issued_at >= v_from and r.issued_at < v_to and l.off_menu and l.status <> 'void'
     and not exists (select 1 from public.stock_moves m where m.order_line_id = l.id);
  v_food := v_food + round(v_offest);
  v_places := v_places + v_events;
  select count(distinct t.staff_id) into v_heads from public.time_entries t
   where t.store_id = p_store and t.clock_in >= v_from and t.clock_in < v_to;
  for e in select * from public.shop_expenses where store_id = p_store loop
    x := public.expense_on_day(e, p_day, v_sales, v_purch, v_heads);
    if x <> 0 then
      v_exp := v_exp + x;
      v_cats := jsonb_set(v_cats, array[e.category], to_jsonb(coalesce((v_cats ->> e.category)::bigint, 0) + x));
    end if;
  end loop;
  v_gross := v_sales - v_food;
  v_net := v_gross - v_waste - v_staff - v_places - v_shrink - v_comps - v_exp;
  -- the waste band is read over 30 days (one day's waste against one day's purchases says little)
  select coalesce(sum(public.stock_move_value(m.id)) filter (where m.kind = 'receive' and m.place_id is null), 0),
         coalesce(sum(public.stock_move_value(m.id)) filter (where m.kind = 'waste'), 0)
    into v_p30, v_w30
    from public.stock_moves m where m.store_id = p_store and m.kind in ('receive', 'waste')
     and m.created_at >= v_to - interval '30 days' and m.created_at < v_to;
  v_food_bps := case when v_sales > 0 then round(v_food * 10000.0 / v_sales) end;
  v_net_bps := case when v_sales > 0 then round(v_net * 10000.0 / v_sales) end;
  v_waste_bps := case when v_p30 > 0 then round(v_w30 * 10000.0 / v_p30) end;
  -- why the day does not win (empty = it wins); the same rule as migration 102 plus the food-cost floor
  if v_sales <= 0 then
    v_misses := array['no_sales'];
  else
    if st.win_rule in ('net_margin', 'both') and v_net_bps < st.net_margin_target_bps then v_misses := v_misses || 'net_margin_low'::text; end if;
    if st.win_rule in ('food_cost', 'both') and v_food_bps > st.food_cost_target_bps then v_misses := v_misses || 'food_cost_high'::text; end if;
    if st.win_rule = 'sales' and st.sales_target = 0 then v_misses := v_misses || 'no_target'::text; end if;
    if st.win_rule = 'sales' and st.sales_target > 0 and v_sales < st.sales_target then v_misses := v_misses || 'sales_low'::text; end if;
    if v_floor is not null and v_food_bps < v_floor then v_misses := v_misses || 'food_cost_below_floor'::text; end if;
  end if;
  v_win := cardinality(v_misses) = 0;
  return jsonb_build_object(
    'day', p_day, 'sales', v_sales, 'bills', v_bills, 'food_cost', v_food, 'gross', v_gross,
    'waste', v_waste, 'staff_food', v_staff, 'places', v_places, 'events', v_events, 'offmenu_estimate', round(v_offest), 'shrinkage', v_shrink, 'purchases', v_purch, 'heads', v_heads,
    'comps', v_comps, 'comps_by_reason', v_comps_by,
    'expenses', v_exp, 'by_category', v_cats, 'net', v_net,
    'food_cost_bps', v_food_bps, 'net_bps', v_net_bps, 'waste_30_bps', v_waste_bps,
    'flags', to_jsonb(array_remove(array[
      case when v_food_bps > st.food_cost_target_bps then 'food_cost' end,
      case when v_sales > 0 and v_net < 0 then 'loss' end,
      case when v_waste_bps > st.waste_high_bps then 'waste_high' end,
      case when st.sales_target > 0 and v_sales > 0 and v_sales < st.sales_target then 'sales_low' end,
      case when v_floor is not null and v_sales > 0 and v_food_bps < v_floor then 'food_cost_low' end], null)),
    'win', v_win, 'win_misses', to_jsonb(v_misses));
end $$;
revoke all on function public.pnl_day_core(uuid, date) from public, anon, authenticated;
grant execute on function public.pnl_day_core(uuid, date) to service_role;

-- the totals add the comps line (re-created from migration 102; otherwise unchanged)
create or replace function public.daily_pnl(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_from date := (p ->> 'from')::date; v_to date := (p ->> 'to')::date; d date; arr jsonb := '[]'::jsonb; st public.store_pnl_settings;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_view_finance(s.id) or public.can_manage_finance(s.id)) then
    raise exception 'report.view needed in this shop' using errcode = '42501';
  end if;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 61 then raise exception 'a period of up to 62 days' using errcode = '22023'; end if;
  d := v_from;
  while d <= v_to loop
    arr := arr || jsonb_build_array(public.pnl_day_core(s.id, d));
    d := d + 1;
  end loop;
  st := public.pnl_settings(s.id);
  return jsonb_build_object(
    'settings', to_jsonb(st) - 'org_id' - 'updated_at',
    'gates', public.incentive_gates(s.id),
    'days', arr,
    'totals', (select jsonb_build_object(
        'sales', coalesce(sum((x ->> 'sales')::bigint), 0), 'food_cost', coalesce(sum((x ->> 'food_cost')::bigint), 0),
        'gross', coalesce(sum((x ->> 'gross')::bigint), 0), 'waste', coalesce(sum((x ->> 'waste')::bigint), 0),
        'staff_food', coalesce(sum((x ->> 'staff_food')::bigint), 0), 'places', coalesce(sum((x ->> 'places')::bigint), 0),
        'shrinkage', coalesce(sum((x ->> 'shrinkage')::bigint), 0), 'comps', coalesce(sum((x ->> 'comps')::bigint), 0),
        'expenses', coalesce(sum((x ->> 'expenses')::bigint), 0),
        'net', coalesce(sum((x ->> 'net')::bigint), 0), 'wins', count(*) filter (where (x ->> 'win')::boolean))
      from jsonb_array_elements(arr) x));
end $$;
revoke all on function public.daily_pnl(jsonb) from public, anon;
grant execute on function public.daily_pnl(jsonb) to authenticated, service_role;

-- ── the cut-off: a day's result frozen N days after it ends (append-only; a confirmed re-check adds a new version) ──
create table public.pnl_day_snapshots (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  day           date not null,
  version       integer not null default 1 check (version >= 1),
  data          jsonb not null check (jsonb_typeof(data) = 'object'),
  confirmed_by  uuid references public.staff (id) on delete set null,   -- set on a re-check (version > 1)
  created_at    timestamptz not null default now(),
  unique (store_id, day, version)
);
alter table public.pnl_day_snapshots enable row level security;
create policy pnl_day_snapshots_read on public.pnl_day_snapshots for select to authenticated using (public.can_view_finance(store_id) or public.can_manage_finance(store_id));
revoke all on public.pnl_day_snapshots from anon, authenticated;
grant select on public.pnl_day_snapshots to authenticated;
create trigger pnl_day_snapshots_frozen before update or delete on public.pnl_day_snapshots for each row execute function public.history_frozen();

-- what is frozen of a day's result (and compared later)
create or replace function public.pnl_snapshot_data(v jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('sales', v -> 'sales', 'food_cost', v -> 'food_cost', 'comps', coalesce(v -> 'comps', '0'::jsonb), 'net', v -> 'net',
                            'food_cost_bps', v -> 'food_cost_bps', 'net_bps', v -> 'net_bps', 'win', v -> 'win', 'win_misses', coalesce(v -> 'win_misses', '[]'::jsonb))
$$;
-- a frozen day differs from its live figures
create or replace function public.pnl_snapshot_differs(snap jsonb, live jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select (snap ->> 'sales') is distinct from (live ->> 'sales') or (snap ->> 'food_cost') is distinct from (live ->> 'food_cost')
      or coalesce(snap ->> 'comps', '0') is distinct from coalesce(live ->> 'comps', '0') or (snap ->> 'net') is distinct from (live ->> 'net')
      or (snap ->> 'win') is distinct from (live ->> 'win')
$$;
create or replace function public.pnl_snapshot_latest(p_store uuid, p_day date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select x.data from public.pnl_day_snapshots x where x.store_id = p_store and x.day = p_day order by x.version desc limit 1
$$;
revoke all on function public.pnl_snapshot_data(jsonb), public.pnl_snapshot_differs(jsonb, jsonb), public.pnl_snapshot_latest(uuid, date) from public, anon, authenticated;
grant execute on function public.pnl_snapshot_data(jsonb), public.pnl_snapshot_differs(jsonb, jsonb), public.pnl_snapshot_latest(uuid, date) to service_role;

-- freeze every day of [p_from, p_to] that has no snapshot yet (internal; callers decide which days are due)
create or replace function public.pnl_freeze_days(p_store uuid, p_from date, p_to date) returns integer
language plpgsql security definer set search_path = '' as $$
declare d date := p_from; n integer := 0; v_org uuid;
begin
  select org_id into v_org from public.stores where id = p_store;
  while d <= p_to loop
    if not exists (select 1 from public.pnl_day_snapshots where store_id = p_store and day = d) then
      insert into public.pnl_day_snapshots (org_id, store_id, day, data) values (v_org, p_store, d, public.pnl_snapshot_data(public.pnl_day_core(p_store, d)))
      on conflict (store_id, day, version) do nothing;
      n := n + 1;
    end if;
    d := d + 1;
  end loop;
  return n;
end $$;
revoke all on function public.pnl_freeze_days(uuid, date, date) from public, anon, authenticated;
grant execute on function public.pnl_freeze_days(uuid, date, date) to service_role;

-- the tick: shops with a pool freeze the days whose cut-off has passed (the last 40 days; safe to repeat)
create or replace function public.pnl_freeze_due() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0; v_freeze integer; v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  for r in select x.store_id from public.store_pnl_settings x join public.stores s on s.id = x.store_id
            where x.incentive_per_day > 0 and s.deleted_at is null loop
    v_freeze := (public.incentive_gates(r.store_id) ->> 'freeze_days')::integer;
    continue when v_freeze is null;
    n := n + public.pnl_freeze_days(r.store_id, v_today - 40, v_today - 1 - v_freeze);
  end loop;
  return n;
end $$;
revoke all on function public.pnl_freeze_due() from public, anon, authenticated;
grant execute on function public.pnl_freeze_due() to service_role;

-- ── the incentive with the gates (re-created from migration 102) ──
-- a frozen day counts with its frozen result; a frozen day whose live figures changed is listed in `changed_days`;
-- the pool is released only when the month's share of 1–2 star feedback is at or below the cap
create or replace function public.incentive_core(p_store uuid, p_month date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  st public.store_pnl_settings; g jsonb; d date; v_wins integer := 0; v_win_days jsonb := '[]'::jsonb; v_pool bigint; v_earned bigint; v_total integer;
  v_last date := least((date_trunc('month', p_month) + interval '1 month - 1 day')::date, (now() at time zone 'Asia/Bangkok')::date - 1);
  v_from timestamptz := (p_month::timestamp) at time zone 'Asia/Bangkok';
  v_to timestamptz := ((date_trunc('month', p_month) + interval '1 month')::timestamp) at time zone 'Asia/Bangkok';
  v_rows jsonb; live jsonb; snap jsonb; v_win boolean; v_changed jsonb := '[]'::jsonb; v_frozen integer := 0; v_days integer := 0;
  v_last_day jsonb; v_fb_total integer; v_fb_low integer; v_fb_bps integer; v_cap integer; v_released boolean;
begin
  st := public.pnl_settings(p_store);
  g := public.incentive_gates(p_store);
  v_cap := (g ->> 'feedback_cap_bps')::integer;
  d := p_month;
  while d <= v_last loop
    live := public.pnl_day_core(p_store, d);
    snap := public.pnl_snapshot_latest(p_store, d);
    if snap is not null then
      v_frozen := v_frozen + 1;
      v_win := (snap ->> 'win')::boolean;
      if public.pnl_snapshot_differs(snap, live) then
        v_changed := v_changed || jsonb_build_array(jsonb_build_object('day', d, 'frozen_win', v_win, 'live_win', (live ->> 'win')::boolean));
      end if;
      v_last_day := jsonb_build_object('day', d, 'win', v_win, 'misses', coalesce(snap -> 'win_misses', '[]'::jsonb), 'frozen', true);
    else
      v_win := (live ->> 'win')::boolean;
      v_last_day := jsonb_build_object('day', d, 'win', v_win, 'misses', coalesce(live -> 'win_misses', '[]'::jsonb), 'frozen', false);
    end if;
    if v_win then
      v_wins := v_wins + 1;
      v_win_days := v_win_days || to_jsonb(d);
    end if;
    v_days := v_days + 1;
    d := d + 1;
  end loop;
  select count(*), count(*) filter (where f.rating <= 2) into v_fb_total, v_fb_low
    from public.guest_feedback f where f.store_id = p_store and f.created_at >= v_from and f.created_at < v_to;
  v_fb_bps := case when v_fb_total > 0 then round(v_fb_low * 10000.0 / v_fb_total) end;
  v_released := v_cap is null or v_fb_total = 0 or v_fb_bps <= v_cap;
  v_earned := v_wins * st.incentive_per_day;
  v_pool := case when v_released then v_earned else 0 end;
  with worked as (
    select t.staff_id, count(distinct (t.clock_in at time zone 'Asia/Bangkok')::date)::integer as days
      from public.time_entries t
     where t.store_id = p_store and t.clock_in >= v_from and t.clock_in < v_to
     group by t.staff_id),
  tot as (select coalesce(sum(days), 0) as n from worked),
  base as (
    select w.staff_id, w.days, case when t.n > 0 then v_pool * w.days / t.n else 0 end as floor_amt,
           case when t.n > 0 then (v_pool * w.days) % t.n else 0 end as rem
      from worked w, tot t),
  ranked as (
    select b.*, row_number() over (order by b.rem desc, b.days desc, b.staff_id) as rk from base b),
  extra as (select v_pool - coalesce(sum(floor_amt), 0) as left_over from base)
  select coalesce(jsonb_agg(jsonb_build_object(
           'staff_id', r.staff_id, 'name', s.display_name, 'days', r.days,
           'amount', r.floor_amt + case when r.rk <= e.left_over then 1 else 0 end) order by s.display_name), '[]'::jsonb),
         (select n from tot)
    into v_rows, v_total
    from ranked r cross join extra e join public.staff s on s.id = r.staff_id;
  return jsonb_build_object('month', to_char(p_month, 'YYYY-MM'), 'per_day', st.incentive_per_day, 'win_rule', st.win_rule,
    'win_days', v_win_days, 'wins', v_wins, 'days', v_days, 'pool', v_pool, 'pool_earned', v_earned, 'released', v_released,
    'feedback', jsonb_build_object('total', v_fb_total, 'low', v_fb_low, 'share_bps', v_fb_bps, 'cap_bps', v_cap),
    'gates', g, 'frozen_days', v_frozen, 'changed_days', v_changed, 'last_day', v_last_day,
    'days_total', coalesce(v_total, 0), 'shares', v_rows,
    'recorded', exists (select 1 from public.incentive_payouts where store_id = p_store and month = p_month),
    'complete', v_last >= (date_trunc('month', p_month) + interval '1 month - 1 day')::date);
end $$;
revoke all on function public.incentive_core(uuid, date) from public, anon, authenticated;
grant execute on function public.incentive_core(uuid, date) to service_role;

-- p = { store_id, month, confirm_days?: ['YYYY-MM-DD', …] }   (owner / staff.manage) — the month must be over; once per month.
-- Recording closes the month: every day not frozen yet is frozen now. A frozen day whose live figures changed must be named in
-- `confirm_days`: its live result becomes a new frozen version (audited) and counts.
create or replace function public.record_incentive(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_month date; v jsonb; r jsonb; v_staff uuid; n integer := 0; c jsonb; v_confirm text[]; v_ver integer; v_redone integer := 0;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_finance(s.id) then raise exception 'the owner or a manager records the incentive' using errcode = '42501'; end if;
  if coalesce(p ->> 'month', '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then raise exception 'month is YYYY-MM' using errcode = '22023'; end if;
  v_month := (p ->> 'month' || '-01')::date;
  if exists (select 1 from public.incentive_payouts where store_id = s.id and month = v_month) then
    return jsonb_build_object('rows', (select count(*) from public.incentive_payouts where store_id = s.id and month = v_month), 'already', true);
  end if;
  v := public.incentive_core(s.id, v_month);
  if not (v ->> 'complete')::boolean then raise exception 'the month is not over yet' using errcode = '55000'; end if;
  v_staff := public.staff_of_user(s.org_id, auth.uid());
  -- frozen days changed after the cut-off: each must be confirmed by name
  select coalesce(array_agg(x), '{}') into v_confirm from jsonb_array_elements_text(coalesce(p -> 'confirm_days', '[]'::jsonb)) x;
  for c in select * from jsonb_array_elements(v -> 'changed_days') loop
    if not ((c ->> 'day') = any (v_confirm)) then
      raise exception 'days changed after the cut-off must be confirmed: %', c ->> 'day' using errcode = '22023';
    end if;
  end loop;
  for c in select * from jsonb_array_elements(v -> 'changed_days') loop
    select coalesce(max(version), 0) + 1 into v_ver from public.pnl_day_snapshots where store_id = s.id and day = (c ->> 'day')::date;
    insert into public.pnl_day_snapshots (org_id, store_id, day, version, data, confirmed_by)
    values (s.org_id, s.id, (c ->> 'day')::date, v_ver, public.pnl_snapshot_data(public.pnl_day_core(s.id, (c ->> 'day')::date)), v_staff);
    v_redone := v_redone + 1;
  end loop;
  if v_redone > 0 then
    perform public.audit_record(s.org_id, s.id, 'settings.change', 'pnl_day_snapshots', s.id::text,
      jsonb_build_object('month', p ->> 'month', 'rechecked_days', v -> 'changed_days'), 'db');
  end if;
  -- recording is the month's final cut-off
  if (v -> 'gates' ->> 'freeze_days') is not null then
    perform public.pnl_freeze_days(s.id, v_month, (date_trunc('month', v_month) + interval '1 month - 1 day')::date);
  end if;
  v := public.incentive_core(s.id, v_month);
  for r in select * from jsonb_array_elements(v -> 'shares') loop
    insert into public.incentive_payouts (org_id, store_id, month, staff_id, days, amount, win_days, pool, created_by)
    values (s.org_id, s.id, v_month, (r ->> 'staff_id')::uuid, (r ->> 'days')::integer, (r ->> 'amount')::bigint, (v ->> 'wins')::integer, (v ->> 'pool')::bigint, v_staff);
    n := n + 1;
  end loop;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'incentive', s.id::text,
    jsonb_build_object('month', p ->> 'month', 'pool', (v ->> 'pool')::bigint, 'people', n, 'released', (v ->> 'released')::boolean), 'db');
  return jsonb_build_object('rows', n, 'pool', (v ->> 'pool')::bigint, 'released', (v ->> 'released')::boolean, 'rechecked', v_redone, 'already', false);
end $$;
revoke all on function public.record_incentive(jsonb) from public, anon;
grant execute on function public.record_incentive(jsonb) to authenticated, service_role;

-- ══ 3 · WHAT A STAFF MEMBER SEES OF THE POOL ══════════════════════════════════════════════════════════
-- p = { store_id, staff_id? } → { set_up, month, pool, released, wins, days, last_day: { day, win, misses }, my_days, days_total,
--   my_share, provisional, open_shift, feedback_at_risk }. Any active member of the shop. Never sales, costs or another person's
-- share: `staff_id` (the person who unlocked the till with their PIN, the same trust as the time clock) picks whose days and
-- share are shown; without it, the signed-in account's own staff row.
create or replace function public.my_incentive(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s public.stores%rowtype; v_staff uuid := nullif(p ->> 'staff_id', '')::uuid; v_month date; v jsonb; me jsonb; g jsonb;
  v_open boolean; v_unfrozen boolean; v_freeze integer;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_access_store(s.org_id, s.id) then raise exception 'not a member of this shop' using errcode = '42501'; end if;
  if v_staff is not null and not exists (select 1 from public.staff f where f.id = v_staff and f.org_id = s.org_id and f.active
                                          and (f.store_id is null or f.store_id = s.id)) then
    raise exception 'unknown staff member' using errcode = '22023';
  end if;
  if v_staff is null then v_staff := public.staff_of_user(s.org_id, auth.uid()); end if;
  if not exists (select 1 from public.store_pnl_settings x where x.store_id = s.id and x.incentive_per_day > 0) then
    return jsonb_build_object('set_up', false);
  end if;
  v_month := date_trunc('month', (now() at time zone 'Asia/Bangkok')::date - 1)::date;
  v := public.incentive_core(s.id, v_month);
  g := v -> 'gates';
  v_freeze := (g ->> 'freeze_days')::integer;
  select x.value into me from jsonb_array_elements(v -> 'shares') x where x.value ->> 'staff_id' = v_staff::text;
  v_open := exists (select 1 from public.shifts sh where sh.store_id = s.id and sh.status = 'open');
  v_unfrozen := v_freeze is not null and (v ->> 'frozen_days')::integer < (v ->> 'days')::integer;
  return jsonb_build_object(
    'set_up', true, 'month', v ->> 'month', 'per_day', v -> 'per_day', 'pool', v -> 'pool', 'pool_earned', v -> 'pool_earned',
    'released', v -> 'released',
    'feedback_at_risk', not (v ->> 'released')::boolean,
    'wins', v -> 'wins', 'days', v -> 'days', 'last_day', v -> 'last_day',
    'my_days', coalesce((me ->> 'days')::integer, 0), 'days_total', v -> 'days_total',
    'my_share', coalesce((me ->> 'amount')::bigint, 0),
    'open_shift', v_open,
    'provisional', not (v ->> 'complete')::boolean or v_unfrozen or v_open or jsonb_array_length(v -> 'changed_days') > 0);
end $$;
revoke all on function public.my_incentive(jsonb) from public, anon;
grant execute on function public.my_incentive(jsonb) to authenticated, service_role;

-- ══ 2 · EXCEPTIONS PER PERSON ═══════════════════════════════════════════════════════════════════════
-- thresholds per shop (null = that check is off)
create table public.store_exception_settings (
  store_id        uuid primary key references public.stores (id) on delete cascade,
  org_id          uuid not null references public.orgs (id) on delete cascade,
  void_rate_bps   integer check (void_rate_bps is null or void_rate_bps between 0 and 1000000),   -- voids per bill (200 = 2 per 100 bills)
  discount_bps    integer check (discount_bps is null or discount_bps between 0 and 10000),       -- discounts given, share of sales
  comp_bps        integer check (comp_bps is null or comp_bps between 0 and 10000),               -- comps (menu value), share of sales
  return_bps      integer check (return_bps is null or return_bps between 0 and 10000),           -- refunds, share of sales
  offmenu_max     integer check (offmenu_max is null or offmenu_max between 0 and 100000),        -- off-menu lines in the period
  drawer_max      integer check (drawer_max is null or drawer_max between 0 and 100000),          -- drawer openings without a sale
  variance_max    bigint check (variance_max is null or variance_max between 0 and 100000000),    -- satang, cash difference (absolute)
  updated_by      uuid references public.staff (id) on delete set null,
  updated_at      timestamptz not null default now()
);
alter table public.store_exception_settings enable row level security;
create policy store_exception_settings_read on public.store_exception_settings for select to authenticated using (public.can_view_finance(store_id) or public.can_manage_finance(store_id));
revoke all on public.store_exception_settings from anon, authenticated;
grant select on public.store_exception_settings to authenticated;

create or replace function public.exception_settings(p_store uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_build_object('void_rate_bps', x.void_rate_bps, 'discount_bps', x.discount_bps, 'comp_bps', x.comp_bps,
                            'return_bps', x.return_bps, 'offmenu_max', x.offmenu_max, 'drawer_max', x.drawer_max, 'variance_max', x.variance_max)
                     from public.store_exception_settings x where x.store_id = p_store),
                  jsonb_build_object('void_rate_bps', 200, 'discount_bps', 500, 'comp_bps', 300, 'return_bps', 300,
                                     'offmenu_max', 10, 'drawer_max', 5, 'variance_max', 20000))
$$;
revoke all on function public.exception_settings(uuid) from public, anon;
grant execute on function public.exception_settings(uuid) to authenticated, service_role;

-- p = { store_id, void_rate_bps, discount_bps, comp_bps, return_bps, offmenu_max, drawer_max, variance_max } (null = off; audited)
create or replace function public.save_exception_settings(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_staff uuid;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_finance(s.id) then raise exception 'the owner or a manager sets the thresholds' using errcode = '42501'; end if;
  v_staff := public.staff_of_user(s.org_id, auth.uid());
  insert into public.store_exception_settings (store_id, org_id, void_rate_bps, discount_bps, comp_bps, return_bps, offmenu_max, drawer_max, variance_max, updated_by)
  values (s.id, s.org_id, nullif(p ->> 'void_rate_bps', '')::integer, nullif(p ->> 'discount_bps', '')::integer, nullif(p ->> 'comp_bps', '')::integer,
          nullif(p ->> 'return_bps', '')::integer, nullif(p ->> 'offmenu_max', '')::integer, nullif(p ->> 'drawer_max', '')::integer,
          nullif(p ->> 'variance_max', '')::bigint, v_staff)
  on conflict (store_id) do update set void_rate_bps = excluded.void_rate_bps, discount_bps = excluded.discount_bps, comp_bps = excluded.comp_bps,
    return_bps = excluded.return_bps, offmenu_max = excluded.offmenu_max, drawer_max = excluded.drawer_max, variance_max = excluded.variance_max,
    updated_by = excluded.updated_by, updated_at = now();
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'exception_settings', s.id::text, public.exception_settings(s.id), 'db');
  return public.exception_settings(s.id);
exception when check_violation or invalid_text_representation or numeric_value_out_of_range then
  raise exception 'out of range' using errcode = '22023';
end $$;
revoke all on function public.save_exception_settings(jsonb) from public, anon;
grant execute on function public.save_exception_settings(jsonb) to authenticated, service_role;

-- p = { store_id, from, to (Bangkok dates, at most 92 days) | shift_id (one closed shift: its time window and its till) }
-- → { from, to, shift, thresholds, shop: { bills, sales }, rows: [...] }   (report.view, with the person's own rights)
-- Who: an action recorded by the till account is the person of that account; a manager's PIN names the approver (counted
-- under `approvals`); comps name who asked; off-menu lines the person who keyed them; returns the person on the return.
create or replace function public.exceptions_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s public.stores%rowtype; sh public.shifts%rowtype; v_from date; v_to date; v_t0 timestamptz; v_t1 timestamptz; v_dev uuid;
  th jsonb; v_bills bigint; v_sales bigint; v_rows jsonb;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_view_finance(s.id) or public.can_manage_finance(s.id)) then raise exception 'report.view needed in this shop' using errcode = '42501'; end if;
  if nullif(p ->> 'shift_id', '') is not null then
    select * into sh from public.shifts where id = (p ->> 'shift_id')::uuid and store_id = s.id and status = 'closed';
    if not found then raise exception 'a closed shift of this shop' using errcode = '22023'; end if;
    v_t0 := sh.opened_at; v_t1 := sh.closed_at; v_dev := sh.device_id;
    v_from := (v_t0 at time zone 'Asia/Bangkok')::date; v_to := (v_t1 at time zone 'Asia/Bangkok')::date;
  else
    v_from := (p ->> 'from')::date; v_to := (p ->> 'to')::date;
    if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 91 then raise exception 'a period of up to 92 days' using errcode = '22023'; end if;
    v_t0 := (v_from::timestamp) at time zone 'Asia/Bangkok'; v_t1 := ((v_to + 1)::timestamp) at time zone 'Asia/Bangkok';
  end if;
  th := public.exception_settings(s.id);
  select count(*), coalesce(sum(r.payable), 0) into v_bills, v_sales from public.receipts r
   where r.store_id = s.id and r.issued_at >= v_t0 and r.issued_at < v_t1 and (v_dev is null or r.device_id = v_dev);

  with au as (
    select a.*, case when coalesce(a.detail ->> 'approved_by', '') ~ '^[0-9a-f-]{36}$' then (a.detail ->> 'approved_by')::uuid end as approver
      from public.audit_log a
     where a.org_id = s.org_id and a.store_id = s.id and a.created_at >= v_t0 and a.created_at < v_t1
       and a.action in ('order.void', 'order.discount', 'drawer.open')),
  ev as (
    -- a sent line cancelled
    select public.staff_of_user(a.org_id, a.actor_id) as staff_id, 'void_line'::text as kind, coalesce((a.detail ->> 'amount')::bigint, 0) as val, a.approver,
           case when coalesce(a.detail ->> 'order_id', '') ~ '^[0-9a-f-]{36}$' then (a.detail ->> 'order_id')::uuid end as order_id, null::uuid as device_id
      from au a where a.action = 'order.void' and a.entity = 'order_lines'
    union all  -- a whole bill cancelled
    select public.staff_of_user(a.org_id, a.actor_id), 'void_bill', coalesce((a.detail ->> 'amount')::bigint, 0), a.approver,
           case when a.entity_id ~ '^[0-9a-f-]{36}$' then a.entity_id::uuid end, null
      from au a where a.action = 'order.void' and a.entity = 'orders'
    union all  -- a manager's discount
    select public.staff_of_user(a.org_id, a.actor_id), 'discount', coalesce((a.detail ->> 'applied')::bigint, 0), a.approver,
           case when a.entity_id ~ '^[0-9a-f-]{36}$' then a.entity_id::uuid end, null
      from au a where a.action = 'order.discount'
    union all  -- the drawer opened without a sale
    select public.staff_of_user(a.org_id, a.actor_id), 'drawer', 0, null, null, case when a.entity_id ~ '^[0-9a-f-]{36}$' then a.entity_id::uuid end
      from au a where a.action = 'drawer.open'
    union all  -- comps (who asked)
    select c.requested_by, 'comp', c.menu_value, c.approved_by, c.order_id, null
      from public.order_comps c where c.store_id = s.id and c.created_at >= v_t0 and c.created_at < v_t1
    union all  -- off-menu dishes keyed
    select l.created_by, 'offmenu', coalesce(l.list_price, l.unit_price)::bigint * l.quantity, null, l.order_id, null
      from public.order_lines l where l.store_id = s.id and l.off_menu and l.status <> 'void' and l.created_at >= v_t0 and l.created_at < v_t1
    union all  -- returns / refunds
    select r.staff_id, 'return', r.amount, null, r.order_id, r.device_id
      from public.order_returns r where r.store_id = s.id and r.created_at >= v_t0 and r.created_at < v_t1),
  evf as (
    select ev.*, coalesce(ev.device_id, o.device_id) as dev from ev left join public.orders o on o.id = ev.order_id),
  sel as (select * from evf where v_dev is null or dev = v_dev),
  sales as (
    select r.staff_id, count(*) as bills, sum(r.payable) as sales from public.receipts r
     where r.store_id = s.id and r.issued_at >= v_t0 and r.issued_at < v_t1 and (v_dev is null or r.device_id = v_dev) and r.staff_id is not null
     group by r.staff_id),
  vr as (
    select coalesce(x.closed_by, x.opened_by) as staff_id, count(*) as shifts, sum(abs(x.variance)) as abs_v, sum(x.variance) as net_v
      from public.shifts x
     where x.store_id = s.id and x.status = 'closed' and (case when v_dev is null then x.closed_at >= v_t0 and x.closed_at < v_t1 else x.id = sh.id end)
     group by 1),
  appr as (select approver as staff_id, count(*) as n from sel where approver is not null group by approver),
  people as (
    select staff_id from sel union select staff_id from sales union select staff_id from vr union select staff_id from appr),
  agg as (
    select pp.staff_id, f.display_name as name,
      coalesce(sa.bills, 0) as bills, coalesce(sa.sales, 0) as sales,
      (select count(*) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'void_line') as void_lines,
      (select coalesce(sum(val), 0) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'void_line') as void_lines_value,
      (select count(*) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'void_bill') as void_bills,
      (select coalesce(sum(val), 0) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'void_bill') as void_bills_value,
      (select count(*) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'discount') as discounts,
      (select coalesce(sum(val), 0) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'discount') as discounts_value,
      (select count(*) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'comp') as comps,
      (select coalesce(sum(val), 0) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'comp') as comps_value,
      (select count(*) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'offmenu') as offmenu,
      (select coalesce(sum(val), 0) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'offmenu') as offmenu_value,
      (select count(*) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'drawer') as drawer,
      (select count(*) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'return') as returns,
      (select coalesce(sum(val), 0) from sel e where e.staff_id is not distinct from pp.staff_id and e.kind = 'return') as returns_value,
      coalesce(va.shifts, 0) as shifts, coalesce(va.abs_v, 0) as variance_abs, coalesce(va.net_v, 0) as variance_net,
      coalesce(ap.n, 0) as approvals
      from people pp
      left join public.staff f on f.id = pp.staff_id
      left join sales sa on sa.staff_id = pp.staff_id
      left join vr va on va.staff_id = pp.staff_id
      left join appr ap on ap.staff_id = pp.staff_id),
  rated as (
    -- rates use the person's own bills and sales; somebody who sold nothing (a manager who approves) is measured against the shop's
    select a.*, case when a.bills > 0 then a.bills else v_bills end as base_bills, case when a.sales > 0 then a.sales else v_sales end as base_sales from agg a),
  flagged as (
    select r.*, array_remove(array[
      case when (th ->> 'void_rate_bps') is not null and r.void_lines + r.void_bills > 0
                and (r.void_lines + r.void_bills) * 10000 > (th ->> 'void_rate_bps')::bigint * greatest(r.base_bills, 1) then 'voids' end,
      case when (th ->> 'discount_bps') is not null and r.discounts_value > 0
                and r.discounts_value * 10000 > (th ->> 'discount_bps')::bigint * r.base_sales then 'discounts' end,
      case when (th ->> 'comp_bps') is not null and r.comps_value > 0
                and r.comps_value * 10000 > (th ->> 'comp_bps')::bigint * r.base_sales then 'comps' end,
      case when (th ->> 'return_bps') is not null and r.returns_value > 0
                and r.returns_value * 10000 > (th ->> 'return_bps')::bigint * r.base_sales then 'returns' end,
      case when (th ->> 'offmenu_max') is not null and r.offmenu > (th ->> 'offmenu_max')::bigint then 'offmenu' end,
      case when (th ->> 'drawer_max') is not null and r.drawer > (th ->> 'drawer_max')::bigint then 'drawer' end,
      case when (th ->> 'variance_max') is not null and r.variance_abs > (th ->> 'variance_max')::bigint then 'variance' end], null) as flags
      from rated r)
  select coalesce(jsonb_agg(jsonb_build_object(
           'staff_id', staff_id, 'name', name, 'bills', bills, 'sales', sales,
           'void_lines', void_lines, 'void_lines_value', void_lines_value, 'void_bills', void_bills, 'void_bills_value', void_bills_value,
           'discounts', discounts, 'discounts_value', discounts_value, 'comps', comps, 'comps_value', comps_value,
           'offmenu', offmenu, 'offmenu_value', offmenu_value, 'drawer', drawer, 'returns', returns, 'returns_value', returns_value,
           'shifts', shifts, 'variance_abs', variance_abs, 'variance_net', variance_net, 'approvals', approvals, 'flags', to_jsonb(flags))
         order by cardinality(flags) desc, name nulls last), '[]'::jsonb)
    into v_rows from flagged;
  return jsonb_build_object('from', v_from, 'to', v_to,
    'shift', case when v_dev is null then null else jsonb_build_object('id', sh.id, 'opened_at', sh.opened_at, 'closed_at', sh.closed_at, 'device_id', sh.device_id) end,
    'thresholds', th, 'shop', jsonb_build_object('bills', v_bills, 'sales', v_sales), 'rows', v_rows);
end $$;
revoke all on function public.exceptions_report(jsonb) from public, anon;
grant execute on function public.exceptions_report(jsonb) to authenticated, service_role;
