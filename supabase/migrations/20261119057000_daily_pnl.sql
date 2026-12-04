-- Restaurant ops round 3 (owner order 4 Dec 2026; plan docs/RESTAURANT-OPS-PLAN.md items 8, 19, 11):
--  * SHOP EXPENSES as data, with four drivers: a monthly amount spread over the days of its month (rent, salaries), an amount per
--    head per day (staff meals by the people who clocked in), a share of sales or of purchases (card fees, the waste allowance),
--    and a one-off on a date (a repair). Each has a category, a start and an optional end.
--  * DAILY P&L per Bangkok day: sales before VAT (receipts), food cost of what was sold (the FIFO lots the sales used, minus
--    returns), waste, staff food (what the staff-food places used / wasted / lost), cost of the other places (Chef's Table,
--    events: marketing), count shrinkage, purchases, heads, the day's share of every expense, gross and net profit, the ratios,
--    flags against the shop's targets and whether the day "won" for the incentive pool.
--  * ALERTS at 06:00 for yesterday (food cost over target, a loss, waste above the 0.3–0.5 % band of purchases over 30 days).
--  * INCENTIVE POOL: a fixed amount per winning day (500 THB, data), split by DAYS WORKED from the time clock (owner answer D),
--    exact to the satang (largest remainder); a month's split is recorded once (append-only) and exported for payroll.
-- Everything is computed from the frozen history; only expenses, targets and payouts are stored.

create or replace function public.can_manage_finance(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.stores s where s.id = p_store and s.deleted_at is null
                  and public.can_access_store(s.org_id, s.id)
                  and (public.is_org_owner(s.org_id) or public.has_permission(s.org_id, 'staff.manage')))
$$;
create or replace function public.can_view_finance(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.stores s where s.id = p_store and s.deleted_at is null
                  and public.can_access_store(s.org_id, s.id) and public.has_permission(s.org_id, 'report.view'))
$$;
revoke all on function public.can_manage_finance(uuid), public.can_view_finance(uuid) from public, anon;
grant execute on function public.can_manage_finance(uuid), public.can_view_finance(uuid) to authenticated, service_role;

-- ── expenses ───────────────────────────────────────────────────────────────────
create table public.shop_expenses (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  name        text not null check (length(btrim(name)) between 1 and 80),
  category    text not null default 'other' check (category in ('rent', 'salary', 'utilities', 'staff_meal', 'card_fees', 'marketing', 'repairs', 'waste', 'other')),
  driver      text not null check (driver in ('monthly', 'per_head', 'pct_sales', 'pct_purchases', 'one_off')),
  amount      bigint check (amount is null or amount between 1 and 100000000000),   -- satang: monthly / per head / one-off
  bps         integer check (bps is null or bps between 1 and 10000),               -- share of sales / purchases
  on_date     date,                                                                  -- one-off
  from_date   date not null default ((now() at time zone 'Asia/Bangkok')::date),
  to_date     date,
  active      boolean not null default true,
  note        text check (note is null or length(note) <= 200),
  created_at  timestamptz not null default now(),
  check ((driver in ('monthly', 'per_head', 'one_off')) = (amount is not null)),
  check ((driver in ('pct_sales', 'pct_purchases')) = (bps is not null)),
  check ((driver = 'one_off') = (on_date is not null)),
  check (to_date is null or to_date >= from_date)
);
create index shop_expenses_store_idx on public.shop_expenses (store_id);
alter table public.shop_expenses enable row level security;
create policy shop_expenses_read on public.shop_expenses for select to authenticated using (public.can_view_finance(store_id) or public.can_manage_finance(store_id));
create policy shop_expenses_write on public.shop_expenses for all to authenticated
  using (public.can_manage_finance(store_id)) with check (public.can_manage_finance(store_id));
revoke all on public.shop_expenses from anon, authenticated;
grant select, insert, update, delete on public.shop_expenses to authenticated;

-- targets, alerts and the incentive rule of a shop (one row; defaults when there is none)
create table public.store_pnl_settings (
  store_id               uuid primary key references public.stores (id) on delete cascade,
  org_id                 uuid not null references public.orgs (id) on delete cascade,
  food_cost_target_bps   integer not null default 3500 check (food_cost_target_bps between 0 and 10000),
  net_margin_target_bps  integer not null default 1000 check (net_margin_target_bps between -10000 and 10000),
  waste_low_bps          integer not null default 30 check (waste_low_bps between 0 and 10000),
  waste_high_bps         integer not null default 50 check (waste_high_bps between 0 and 10000),
  sales_target           bigint not null default 0 check (sales_target >= 0),            -- satang a day; 0 = not used
  win_rule               text not null default 'both' check (win_rule in ('net_margin', 'food_cost', 'both', 'sales')),
  incentive_per_day      bigint not null default 50000 check (incentive_per_day between 0 and 100000000),
  alerts                 boolean not null default true,
  updated_at             timestamptz not null default now(),
  check (waste_low_bps <= waste_high_bps)
);
alter table public.store_pnl_settings enable row level security;
create policy store_pnl_settings_read on public.store_pnl_settings for select to authenticated using (public.can_view_finance(store_id) or public.can_manage_finance(store_id));
create policy store_pnl_settings_write on public.store_pnl_settings for all to authenticated
  using (public.can_manage_finance(store_id)) with check (public.can_manage_finance(store_id));
revoke all on public.store_pnl_settings from anon, authenticated;
grant select, insert, update on public.store_pnl_settings to authenticated;

create or replace function public.pnl_settings(p_store uuid) returns public.store_pnl_settings
language sql stable security definer set search_path = '' as $$
  select coalesce((select x from public.store_pnl_settings x where x.store_id = p_store),
                  (select row(s.id, s.org_id, 3500, 1000, 30, 50, 0, 'both', 50000, true, now())::public.store_pnl_settings from public.stores s where s.id = p_store))
$$;

-- the share of one expense on one day; `p_sales` / `p_purchases` are that day's figures, `p_heads` the people who clocked in
create or replace function public.expense_on_day(e public.shop_expenses, p_day date, p_sales bigint, p_purchases bigint, p_heads integer)
returns bigint language sql immutable set search_path = '' as $$
  select case
    when not e.active or p_day < e.from_date or (e.to_date is not null and p_day > e.to_date) then 0::bigint
    when e.driver = 'monthly' then
      -- spread so the days of a month add up to exactly the amount: the first (amount mod days) days carry one satang more
      (e.amount / extract(day from (date_trunc('month', p_day) + interval '1 month - 1 day'))::bigint
        + case when extract(day from p_day) <= e.amount % extract(day from (date_trunc('month', p_day) + interval '1 month - 1 day'))::bigint then 1 else 0 end)::bigint
    when e.driver = 'per_head' then e.amount * greatest(p_heads, 0)
    when e.driver = 'pct_sales' then round(greatest(p_sales, 0) * e.bps / 10000.0)::bigint
    when e.driver = 'pct_purchases' then round(greatest(p_purchases, 0) * e.bps / 10000.0)::bigint
    when e.driver = 'one_off' then case when e.on_date = p_day then e.amount else 0 end
    else 0 end::bigint
$$;

-- ── the daily P&L ──────────────────────────────────────────────────────────────
-- one store, one day (no rights check: the callers check)
create or replace function public.pnl_day_core(p_store uuid, p_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  st public.store_pnl_settings;
  v_from timestamptz := (p_day::timestamp) at time zone 'Asia/Bangkok';
  v_to timestamptz := ((p_day + 1)::timestamp) at time zone 'Asia/Bangkok';
  v_sales bigint; v_bills integer; v_food bigint; v_waste bigint; v_staff bigint; v_places bigint; v_shrink bigint;
  v_purch bigint; v_heads integer; v_exp bigint := 0; v_cats jsonb := '{}'::jsonb; e public.shop_expenses; x bigint;
  v_gross bigint; v_net bigint; v_p30 bigint; v_w30 bigint; v_food_bps integer; v_net_bps integer; v_waste_bps integer; v_win boolean;
begin
  st := public.pnl_settings(p_store);
  select coalesce(sum(r.net_before_vat), 0), count(*) into v_sales, v_bills
    from public.receipts r where r.store_id = p_store and r.created_at >= v_from and r.created_at < v_to;
  -- the moves of the day by what they were, valued at their FIFO lots
  with mv as (
    select m.kind, m.qty_delta, m.place_id, pl.purpose, public.stock_move_value(m.id) as val
      from public.stock_moves m left join public.stock_places pl on pl.id = m.place_id
     where m.store_id = p_store and m.created_at >= v_from and m.created_at < v_to)
  select coalesce(sum(val) filter (where place_id is null and kind = 'sale'), 0) - coalesce(sum(val) filter (where place_id is null and kind = 'return'), 0),
         coalesce(sum(val) filter (where kind = 'waste' and (purpose is null or purpose <> 'staff_food')), 0),
         coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where purpose = 'staff_food' and kind in ('use', 'waste', 'count')), 0),
         coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where place_id is not null and purpose <> 'staff_food' and kind in ('use', 'count')), 0),
         coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where place_id is null and kind = 'count'), 0),
         coalesce(sum(val) filter (where place_id is null and kind = 'receive'), 0)
    into v_food, v_waste, v_staff, v_places, v_shrink, v_purch
    from mv;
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
  v_net := v_gross - v_waste - v_staff - v_places - v_shrink - v_exp;
  -- the waste band is read over 30 days (one day's waste against one day's purchases says little)
  select coalesce(sum(public.stock_move_value(m.id)) filter (where m.kind = 'receive' and m.place_id is null), 0),
         coalesce(sum(public.stock_move_value(m.id)) filter (where m.kind = 'waste'), 0)
    into v_p30, v_w30
    from public.stock_moves m where m.store_id = p_store and m.kind in ('receive', 'waste')
     and m.created_at >= v_to - interval '30 days' and m.created_at < v_to;
  v_food_bps := case when v_sales > 0 then round(v_food * 10000.0 / v_sales) end;
  v_net_bps := case when v_sales > 0 then round(v_net * 10000.0 / v_sales) end;
  v_waste_bps := case when v_p30 > 0 then round(v_w30 * 10000.0 / v_p30) end;
  v_win := v_sales > 0 and case st.win_rule
    when 'net_margin' then v_net_bps >= st.net_margin_target_bps
    when 'food_cost' then v_food_bps <= st.food_cost_target_bps
    when 'sales' then st.sales_target > 0 and v_sales >= st.sales_target
    else v_net_bps >= st.net_margin_target_bps and v_food_bps <= st.food_cost_target_bps end;
  return jsonb_build_object(
    'day', p_day, 'sales', v_sales, 'bills', v_bills, 'food_cost', v_food, 'gross', v_gross,
    'waste', v_waste, 'staff_food', v_staff, 'places', v_places, 'shrinkage', v_shrink, 'purchases', v_purch, 'heads', v_heads,
    'expenses', v_exp, 'by_category', v_cats, 'net', v_net,
    'food_cost_bps', v_food_bps, 'net_bps', v_net_bps, 'waste_30_bps', v_waste_bps,
    'flags', to_jsonb(array_remove(array[
      case when v_food_bps > st.food_cost_target_bps then 'food_cost' end,
      case when v_sales > 0 and v_net < 0 then 'loss' end,
      case when v_waste_bps > st.waste_high_bps then 'waste_high' end,
      case when st.sales_target > 0 and v_sales > 0 and v_sales < st.sales_target then 'sales_low' end], null)),
    'win', v_win);
end $$;
revoke all on function public.pnl_day_core(uuid, date) from public, anon, authenticated;
grant execute on function public.pnl_day_core(uuid, date) to service_role;

-- p = { store_id, from, to (Bangkok dates, at most 62 days) } → { settings, days: [...], totals }   (report.view in that shop)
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
    'days', arr,
    'totals', (select jsonb_build_object(
        'sales', coalesce(sum((x ->> 'sales')::bigint), 0), 'food_cost', coalesce(sum((x ->> 'food_cost')::bigint), 0),
        'gross', coalesce(sum((x ->> 'gross')::bigint), 0), 'waste', coalesce(sum((x ->> 'waste')::bigint), 0),
        'staff_food', coalesce(sum((x ->> 'staff_food')::bigint), 0), 'places', coalesce(sum((x ->> 'places')::bigint), 0),
        'shrinkage', coalesce(sum((x ->> 'shrinkage')::bigint), 0), 'expenses', coalesce(sum((x ->> 'expenses')::bigint), 0),
        'net', coalesce(sum((x ->> 'net')::bigint), 0), 'wins', count(*) filter (where (x ->> 'win')::boolean))
      from jsonb_array_elements(arr) x));
end $$;
revoke all on function public.daily_pnl(jsonb) from public, anon;
grant execute on function public.daily_pnl(jsonb) to authenticated, service_role;

-- ── the incentive pool ─────────────────────────────────────────────────────────
create table public.incentive_payouts (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  month       date not null check (extract(day from month) = 1),
  staff_id    uuid not null references public.staff (id),
  days        integer not null check (days > 0),
  amount      bigint not null check (amount >= 0),
  win_days    integer not null,
  pool        bigint not null,
  created_by  uuid references public.staff (id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (store_id, month, staff_id)
);
alter table public.incentive_payouts enable row level security;
create policy incentive_payouts_read on public.incentive_payouts for select to authenticated using (public.can_view_finance(store_id) or public.can_manage_finance(store_id));
revoke all on public.incentive_payouts from anon, authenticated;
grant select on public.incentive_payouts to authenticated;
create trigger incentive_payouts_frozen before update or delete on public.incentive_payouts for each row execute function public.history_frozen();

-- the month's split: winning days × the amount per day, shared by days worked (largest remainder, exact to the satang)
create or replace function public.incentive_core(p_store uuid, p_month date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  st public.store_pnl_settings; d date; v_wins integer := 0; v_win_days jsonb := '[]'::jsonb; v_pool bigint; v_total integer;
  v_last date := least((date_trunc('month', p_month) + interval '1 month - 1 day')::date, (now() at time zone 'Asia/Bangkok')::date - 1);
  v_from timestamptz := (p_month::timestamp) at time zone 'Asia/Bangkok';
  v_to timestamptz := ((date_trunc('month', p_month) + interval '1 month')::timestamp) at time zone 'Asia/Bangkok';
  v_rows jsonb;
begin
  st := public.pnl_settings(p_store);
  d := p_month;
  while d <= v_last loop
    if (public.pnl_day_core(p_store, d) ->> 'win')::boolean then
      v_wins := v_wins + 1;
      v_win_days := v_win_days || to_jsonb(d);
    end if;
    d := d + 1;
  end loop;
  v_pool := v_wins * st.incentive_per_day;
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
    'win_days', v_win_days, 'wins', v_wins, 'pool', v_pool, 'days_total', coalesce(v_total, 0), 'shares', v_rows,
    'recorded', exists (select 1 from public.incentive_payouts where store_id = p_store and month = p_month),
    'complete', v_last >= (date_trunc('month', p_month) + interval '1 month - 1 day')::date);
end $$;
revoke all on function public.incentive_core(uuid, date) from public, anon, authenticated;
grant execute on function public.incentive_core(uuid, date) to service_role;

-- p = { store_id, month: 'YYYY-MM' } → the split (computed now, or the recorded one)   (report.view)
create or replace function public.incentive_month(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_month date; v jsonb;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_view_finance(s.id) or public.can_manage_finance(s.id)) then raise exception 'report.view needed in this shop' using errcode = '42501'; end if;
  if coalesce(p ->> 'month', '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then raise exception 'month is YYYY-MM' using errcode = '22023'; end if;
  v_month := (p ->> 'month' || '-01')::date;
  v := public.incentive_core(s.id, v_month);
  if (v ->> 'recorded')::boolean then
    v := v || jsonb_build_object('shares', (select jsonb_agg(jsonb_build_object('staff_id', i.staff_id, 'name', st.display_name, 'days', i.days, 'amount', i.amount) order by st.display_name)
                                             from public.incentive_payouts i join public.staff st on st.id = i.staff_id where i.store_id = s.id and i.month = v_month),
                                  'pool', (select max(pool) from public.incentive_payouts where store_id = s.id and month = v_month),
                                  'wins', (select max(win_days) from public.incentive_payouts where store_id = s.id and month = v_month));
  end if;
  return v;
end $$;
revoke all on function public.incentive_month(jsonb) from public, anon;
grant execute on function public.incentive_month(jsonb) to authenticated, service_role;

-- p = { store_id, month } → { rows, pool }   (owner / staff.manage) — the month must be over; once per month
create or replace function public.record_incentive(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_month date; v jsonb; r jsonb; v_staff uuid; n integer := 0;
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
  select st.id into v_staff from public.staff st where st.org_id = s.org_id and st.user_id = auth.uid() and st.active limit 1;
  for r in select * from jsonb_array_elements(v -> 'shares') loop
    insert into public.incentive_payouts (org_id, store_id, month, staff_id, days, amount, win_days, pool, created_by)
    values (s.org_id, s.id, v_month, (r ->> 'staff_id')::uuid, (r ->> 'days')::integer, (r ->> 'amount')::bigint, (v ->> 'wins')::integer, (v ->> 'pool')::bigint, v_staff);
    n := n + 1;
  end loop;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'incentive', s.id::text,
    jsonb_build_object('month', p ->> 'month', 'pool', (v ->> 'pool')::bigint, 'people', n), 'db');
  return jsonb_build_object('rows', n, 'pool', (v ->> 'pool')::bigint, 'already', false);
end $$;
revoke all on function public.record_incentive(jsonb) from public, anon;
grant execute on function public.record_incentive(jsonb) to authenticated, service_role;

-- ── 06:00: yesterday's P&L alerts (once per shop per day) ─────────────────────────
create or replace function public.pnl_daily_notices() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; u uuid; n integer := 0; v jsonb; v_day date := (now() at time zone 'Asia/Bangkok')::date - 1; st public.store_pnl_settings; fl text[];
begin
  for r in select distinct rc.store_id, rc.org_id from public.receipts rc
            where rc.created_at >= (v_day::timestamp) at time zone 'Asia/Bangkok' and rc.created_at < ((v_day + 1)::timestamp) at time zone 'Asia/Bangkok' loop
    st := public.pnl_settings(r.store_id);
    continue when not st.alerts;
    v := public.pnl_day_core(r.store_id, v_day);
    select array_agg(x) into fl from jsonb_array_elements_text(v -> 'flags') x;
    continue when fl is null;
    for u in select distinct s.user_id from public.staff s join public.roles ro on ro.id = s.role_id
              where s.org_id = r.org_id and s.active and s.user_id is not null and (s.store_id is null or s.store_id = r.store_id)
                and (ro.built_in in ('owner', 'manager') or 'report.view' = any (ro.permissions)) loop
      perform public.notify_user(jsonb_build_object('user_id', u, 'org_id', r.org_id, 'kind', 'pnl.alert', 'href', '/pnl',
        'dedupe', 'pnl:' || r.store_id || ':' || v_day,
        'title', jsonb_build_object('th', 'กำไรขาดทุนเมื่อวาน: มีเรื่องต้องดู', 'en', 'Yesterday''s P&L needs a look'),
        'body', jsonb_build_object(
          'th', concat_ws(' · ',
                  case when 'food_cost' = any (fl) then 'ต้นทุนอาหาร ' || round((v ->> 'food_cost_bps')::numeric / 100, 1) || '% เกินเป้า' end,
                  case when 'loss' = any (fl) then 'ขาดทุน ' || to_char(-(v ->> 'net')::numeric / 100, 'FM999,999,990.00') || ' บาท' end,
                  case when 'waste_high' = any (fl) then 'ของเสีย 30 วัน ' || round((v ->> 'waste_30_bps')::numeric / 100, 2) || '% ของยอดซื้อ' end,
                  case when 'sales_low' = any (fl) then 'ยอดขายต่ำกว่าเป้า' end),
          'en', concat_ws(' · ',
                  case when 'food_cost' = any (fl) then 'food cost ' || round((v ->> 'food_cost_bps')::numeric / 100, 1) || '% over target' end,
                  case when 'loss' = any (fl) then 'a loss of ' || to_char(-(v ->> 'net')::numeric / 100, 'FM999,999,990.00') || ' baht' end,
                  case when 'waste_high' = any (fl) then '30-day waste ' || round((v ->> 'waste_30_bps')::numeric / 100, 2) || '% of purchases' end,
                  case when 'sales_low' = any (fl) then 'sales below target' end))));
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;
revoke all on function public.pnl_daily_notices() from public, anon, authenticated;
grant execute on function public.pnl_daily_notices() to service_role;
