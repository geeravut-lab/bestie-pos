-- Bestie POS · migration 114 · three leftovers of the restaurant-ops plan (docs/RESTAURANT-OPS-PLAN.md):
--  1. LABOUR FROM HOURS in the daily P&L. Each person's clocked time of the Bangkok day (time clock, an entry crossing midnight is
--     split at it, an open entry counts until now) × an hourly cost: the person's own rate when the shop set one
--     (`staff_hourly_costs`, owner / staff.manage, audited, readable only by them), else the role's cost per hour of the staffing
--     rules (migration 111), else none (those minutes are reported as "without a rate"). Whether hours are counted is a shop setting
--     (`store_pnl_settings.labour_from_hours`), OFF by default, because many shops already put salaries in the expense lines and
--     counting both would double the cost. When on, the line `labour` lowers net (and therefore the winning day / incentive).
--  2. A SEPARATE COMP PERMISSION `order.comp`. Until now approving a comp needed `order.discount`. Every role that has
--     `order.discount` today gets `order.comp` (so nobody loses the right), new built-in owner / manager roles get it by the
--     roles trigger, `comp_order_with_manager` checks `order.comp` (the owner always passes) and `comp_approvers` lists the
--     people who may approve one. The till reads `comp_approvers` and falls back to `discount_approvers` before this migration.
--  3. HIDDEN COST ON OPTIONS. `option_use_cost` now puts the dish's hidden cost % (the dish's own, else the shop's, as the plate
--     cost does) on the option's ingredient cost (its own stock use minus the recipe line it replaces); a dish the option stands for
--     already carries its own hidden % through `menu_item_cost`. `addon_report` returns `hidden_cost` per option (the hidden part
--     of what its uses cost) so the Add-ons lens can show it.
-- Every patched function is changed from its CURRENT body (pg_get_functiondef + replace) and the migration fails if a replacement
-- did not apply.

-- ══ 1 · LABOUR FROM HOURS ═══════════════════════════════════════════════════════════════════════════
alter table public.store_pnl_settings add column if not exists labour_from_hours boolean not null default false;

-- the defaults of a shop without a settings row (re-created from migration 102 with the new column)
create or replace function public.pnl_settings(p_store uuid) returns public.store_pnl_settings
language sql stable security definer set search_path = '' as $$
  select coalesce((select x from public.store_pnl_settings x where x.store_id = p_store),
                  (select row(s.id, s.org_id, 3500, 1000, 30, 50, 0, 'both', 50000, true, now(), false)::public.store_pnl_settings
                     from public.stores s where s.id = p_store))
$$;

-- a person's own cost per hour in one shop (satang); pay data, so only the owner / staff.manage read it
create table public.staff_hourly_costs (
  store_id     uuid not null references public.stores (id) on delete cascade,
  staff_id     uuid not null references public.staff (id) on delete cascade,
  org_id       uuid not null references public.orgs (id) on delete cascade,
  hourly_cost  bigint not null check (hourly_cost between 0 and 10000000),
  updated_by   uuid references public.staff (id) on delete set null,
  updated_at   timestamptz not null default now(),
  primary key (store_id, staff_id)
);
alter table public.staff_hourly_costs enable row level security;
create policy staff_hourly_costs_read on public.staff_hourly_costs for select to authenticated using (public.can_manage_finance(store_id));
revoke all on public.staff_hourly_costs from anon, authenticated;
grant select on public.staff_hourly_costs to authenticated;

-- p = { store_id, staff_id, hourly_cost (satang) | null = remove }   (owner / staff.manage, audited — the amount is not written to the audit)
create or replace function public.save_staff_hourly_cost(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; f public.staff%rowtype; v_cost bigint; v_me uuid;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_finance(s.id) then raise exception 'hourly costs need staff.manage in this shop' using errcode = '42501'; end if;
  select * into f from public.staff where id = (p ->> 'staff_id')::uuid and org_id = s.org_id and (store_id is null or store_id = s.id);
  if not found then raise exception 'that person does not work in this shop' using errcode = '22023'; end if;
  begin
    v_cost := nullif(p ->> 'hourly_cost', '')::bigint;
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception 'the hourly cost is not valid' using errcode = '22023';
  end;
  if v_cost is not null and v_cost not between 0 and 10000000 then raise exception 'the hourly cost is not valid' using errcode = '22023'; end if;
  v_me := public.staff_of_user(s.org_id, auth.uid());
  if v_cost is null then
    delete from public.staff_hourly_costs where store_id = s.id and staff_id = f.id;
  else
    insert into public.staff_hourly_costs (store_id, staff_id, org_id, hourly_cost, updated_by)
    values (s.id, f.id, s.org_id, v_cost, v_me)
    on conflict (store_id, staff_id) do update set hourly_cost = v_cost, updated_by = v_me, updated_at = now();
  end if;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'staff_hourly_costs', f.id::text,
    jsonb_build_object('staff_id', f.id, 'cleared', v_cost is null), 'db');
  return jsonb_build_object('staff_id', f.id, 'hourly_cost', v_cost);
end $$;
revoke all on function public.save_staff_hourly_cost(jsonb) from public, anon;
grant execute on function public.save_staff_hourly_cost(jsonb) to authenticated, service_role;

-- p = { store_id, on }   (owner / staff.manage, audited)
create or replace function public.set_pnl_labour_hours(p jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_on boolean := coalesce((p ->> 'on')::boolean, false);
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_finance(s.id) then raise exception 'the owner or a manager sets the profit and loss' using errcode = '42501'; end if;
  insert into public.store_pnl_settings (store_id, org_id, labour_from_hours) values (s.id, s.org_id, v_on)
  on conflict (store_id) do update set labour_from_hours = v_on, updated_at = now();
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'store_pnl_settings', s.id::text,
    jsonb_build_object('labour_from_hours', v_on), 'db');
  return v_on;
end $$;
revoke all on function public.set_pnl_labour_hours(jsonb) from public, anon;
grant execute on function public.set_pnl_labour_hours(jsonb) to authenticated, service_role;

-- what the screens need: { labour_from_hours, can_edit, staff: [{ staff_id, name, role_id, hourly_cost|null, role_hourly_cost|null }] }
-- report.view sees the switch only; the rates per person are for the owner / staff.manage
create or replace function public.labour_cost_setup(p_store uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_edit boolean;
begin
  select * into s from public.stores where id = p_store and deleted_at is null;
  if not found or not (public.can_view_finance(s.id) or public.can_manage_finance(s.id)) then
    raise exception 'report.view needed in this shop' using errcode = '42501';
  end if;
  v_edit := public.can_manage_finance(s.id);
  return jsonb_build_object(
    'labour_from_hours', coalesce((public.pnl_settings(s.id)).labour_from_hours, false),
    'can_edit', v_edit,
    'staff', case when not v_edit then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('staff_id', f.id, 'name', f.display_name, 'role_id', f.role_id,
                                          'hourly_cost', hc.hourly_cost, 'role_hourly_cost', sr.hourly_cost) order by f.display_name, f.id)
        from public.staff f
        left join public.staff_hourly_costs hc on hc.store_id = s.id and hc.staff_id = f.id
        left join public.staffing_rules sr on sr.store_id = s.id and sr.role_id = f.role_id
       where f.org_id = s.org_id and f.active and (f.store_id is null or f.store_id = s.id)), '[]'::jsonb) end);
end $$;
revoke all on function public.labour_cost_setup(uuid) from public, anon;
grant execute on function public.labour_cost_setup(uuid) to authenticated, service_role;

-- the daily P&L gets the labour line; daily_pnl's totals add it (both patched from their current bodies, migration 107)
do $$
declare src text; dst text;
begin
  src := pg_get_functiondef('public.pnl_day_core(uuid, date)'::regprocedure);
  dst := src;
  dst := replace(dst,
    'v_comps bigint; v_comps_by jsonb; v_floor integer; v_misses text[] := ''{}'';',
    'v_comps bigint; v_comps_by jsonb; v_floor integer; v_misses text[] := ''{}'';
  v_labour bigint := 0; v_lab_cost bigint := 0; v_lab_min bigint := 0; v_lab_unpriced bigint := 0;');
  dst := replace(dst,
    '  v_gross := v_sales - v_food;',
    '  -- labour from the time clock (migration 114): every clocked second of the Bangkok day × the person''s own cost per hour,
  -- else the role''s (staffing rules), else none ("without a rate"); counted in net only when the shop switched it on
  with lab_clock as (
    select t.staff_id as who,
           sum(greatest(0, extract(epoch from (least(coalesce(t.clock_out, now()), v_to) - greatest(t.clock_in, v_from))))) as secs
      from public.time_entries t
     where t.store_id = p_store and t.clock_in < v_to and coalesce(t.clock_out, now()) > v_from
     group by t.staff_id),
  lab_rated as (
    select lc.secs, coalesce(hc.hourly_cost, sr.hourly_cost) as rate
      from lab_clock lc join public.staff f on f.id = lc.who
      left join public.staff_hourly_costs hc on hc.store_id = p_store and hc.staff_id = lc.who
      left join public.staffing_rules sr on sr.store_id = p_store and sr.role_id = f.role_id)
  select coalesce(round(sum(lr.secs) / 60.0), 0), coalesce(round(sum(lr.secs) filter (where lr.rate is null) / 60.0), 0),
         coalesce(round(sum(lr.secs * lr.rate / 3600.0) filter (where lr.rate is not null)), 0)
    into v_lab_min, v_lab_unpriced, v_lab_cost
    from lab_rated lr;
  if coalesce(st.labour_from_hours, false) then v_labour := v_lab_cost; end if;
  v_gross := v_sales - v_food;');
  dst := replace(dst,
    'v_net := v_gross - v_waste - v_staff - v_places - v_shrink - v_comps - v_exp;',
    'v_net := v_gross - v_waste - v_staff - v_places - v_shrink - v_comps - v_exp - v_labour;');
  dst := replace(dst,
    '''expenses'', v_exp, ''by_category'', v_cats, ''net'', v_net,',
    '''expenses'', v_exp, ''by_category'', v_cats,
    ''labour'', v_labour, ''labour_on'', coalesce(st.labour_from_hours, false), ''labour_hours_cost'', v_lab_cost,
    ''labour_minutes'', v_lab_min, ''labour_unpriced_minutes'', v_lab_unpriced,
    ''net'', v_net,');
  if dst = src or position('v_lab_unpriced bigint := 0' in dst) = 0 or position('public.staff_hourly_costs hc' in dst) = 0
     or position('- v_exp - v_labour;' in dst) = 0 or position('''labour_unpriced_minutes''' in dst) = 0 then
    raise exception 'migration 114: pnl_day_core was not patched';
  end if;
  execute dst;

  src := pg_get_functiondef('public.daily_pnl(jsonb)'::regprocedure);
  dst := replace(src,
    '''expenses'', coalesce(sum((x ->> ''expenses'')::bigint), 0),',
    '''expenses'', coalesce(sum((x ->> ''expenses'')::bigint), 0),
        ''labour'', coalesce(sum((x ->> ''labour'')::bigint), 0), ''labour_minutes'', coalesce(sum((x ->> ''labour_minutes'')::bigint), 0),');
  if dst = src then raise exception 'migration 114: daily_pnl was not patched'; end if;
  execute dst;
end $$;

-- ══ 2 · THE COMP PERMISSION ══════════════════════════════════════════════════════════════════════════
-- registry:permissions  (mirror of PERMISSIONS in packages/core/src/types.ts, checked by a test)
create or replace function public.known_permissions() returns text[]
language sql immutable set search_path = '' as $$
  select array['order.create','order.void','order.discount','order.comp','price.override','refund.create','payment.take','drawer.open',
               'shift.open_close','menu.edit','staff.manage','module.toggle','report.view','customer.view','credit.adjust',
               'audit.view','settings.manage','kds.use','stock.manage','stock.view']::text[]
$$;

-- nobody loses the right: whoever may give a discount today may approve a comp
update public.roles set permissions = array_append(permissions, 'order.comp')
 where 'order.discount' = any (permissions) and not ('order.comp' = any (permissions));

-- new built-in roles (re-created from migration 113; everything there is kept)
create or replace function public.roles_defaults() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.built_in in ('manager', 'cashier') and not ('drawer.open' = any (new.permissions)) then
    new.permissions := array_append(new.permissions, 'drawer.open');
  end if;
  if new.built_in = 'manager' then
    if not ('stock.manage' = any (new.permissions)) then new.permissions := array_append(new.permissions, 'stock.manage'); end if;
    if not ('stock.view' = any (new.permissions)) then new.permissions := array_append(new.permissions, 'stock.view'); end if;
    if not ('price.override' = any (new.permissions)) then new.permissions := array_append(new.permissions, 'price.override'); end if;
  end if;
  if new.built_in in ('owner', 'manager') and not ('order.comp' = any (new.permissions)) then
    new.permissions := array_append(new.permissions, 'order.comp');
  end if;
  return new;
end $$;

-- the approver of a comp needs order.comp (the owner always passes); patched from the current body (migration 107)
do $$
declare src text; dst text;
begin
  src := pg_get_functiondef('public.comp_order_with_manager(jsonb)'::regprocedure);
  dst := replace(src,
    '(r.built_in = ''owner'' or ''order.discount'' = any (r.permissions))',
    '(r.built_in = ''owner'' or ''order.comp'' = any (r.permissions))');
  if dst = src or position('order.discount' in dst) > 0 then raise exception 'migration 114: comp_order_with_manager was not patched'; end if;
  execute dst;
end $$;

-- the people who may approve a comp on this shop's till: owner or order.comp, with a PIN
create or replace function public.comp_approvers(p_store uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype;
begin
  select * into s from public.stores where id = p_store and deleted_at is null;
  if not found or not (public.can_access_store(s.org_id, s.id) and public.has_permission(s.org_id, 'order.create')) then
    raise exception 'needs order.create' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.display_name) order by f.display_name)
                     from public.staff f join public.roles r on r.id = f.role_id
                    where f.org_id = s.org_id and f.active and (f.store_id is null or f.store_id = s.id)
                      and (r.built_in = 'owner' or 'order.comp' = any (r.permissions))
                      and exists (select 1 from public.staff_pins sp where sp.staff_id = f.id)), '[]'::jsonb);
end $$;
revoke all on function public.comp_approvers(uuid) from public, anon;
grant execute on function public.comp_approvers(uuid) to authenticated, service_role;

-- ══ 3 · HIDDEN COST ON OPTIONS ═══════════════════════════════════════════════════════════════════════
-- the hidden cost % an option carries on a dish: the dish's own, else the dish's shop's, else (no dish) the option's shop's, else 0
create or replace function public.option_hidden_bps(p_option uuid, p_dish uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select hidden_bps from public.menu_item_costs where menu_item_id = p_dish),
    (select cs.hidden_bps from public.store_cost_settings cs join public.menu_items m on m.store_id = cs.store_id where m.id = p_dish),
    (select cs.hidden_bps from public.store_cost_settings cs join public.modifier_options mo on mo.store_id = cs.store_id
      where mo.id = p_option and p_dish is null),
    0)
$$;
revoke all on function public.option_hidden_bps(uuid, uuid) from public, anon;
grant execute on function public.option_hidden_bps(uuid, uuid) to authenticated, service_role;

-- satang of ingredients ONE use of an option on ONE portion of a dish takes (its own stock minus the recipe line it replaces),
-- before the hidden %; null = the option uses no stock
create or replace function public.option_ingredient_cost(p_option uuid, p_dish uuid) returns numeric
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
      join public.stock_items si on si.id = rl.item_id)
  select case when count(*) = 0 then null else sum(c) end from parts
$$;
revoke all on function public.option_ingredient_cost(uuid, uuid) from public, anon;
grant execute on function public.option_ingredient_cost(uuid, uuid) to authenticated, service_role;

-- satang that ONE use of an option on ONE portion of a dish costs (null = the option uses no stock and stands for no dish):
-- its ingredients with the dish's hidden % on top (as the plate cost), plus the plate cost of a dish it stands for (which already
-- carries that dish's own hidden %)
create or replace function public.option_use_cost(p_option uuid, p_dish uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  with ing as (select public.option_ingredient_cost(p_option, p_dish) as c),
  dish as (
    select public.menu_item_cost(od.menu_item_id) as c
      from public.modifier_option_dishes od
     where od.option_id = p_option and public.menu_item_cost(od.menu_item_id) is not null)
  select case when (select c from ing) is null and not exists (select 1 from dish) then null
              else coalesce((select c from ing), 0) * (10000 + public.option_hidden_bps(p_option, p_dish)) / 10000.0
                   + coalesce((select sum(c) from dish), 0) end
$$;
revoke all on function public.option_use_cost(uuid, uuid) from public, anon;
grant execute on function public.option_use_cost(uuid, uuid) to authenticated, service_role;

-- the add-on report says how much of each option's cost is the hidden % (patched from its current body, migration 110)
do $$
declare src text; dst text;
begin
  src := pg_get_functiondef('public.addon_report(jsonb)'::regprocedure);
  dst := replace(src,
    'oc as (select od.*, public.option_use_cost(od.opt, od.dish) as cu from od where od.opt in (select id from opts)),',
    'oc as (select od.*, public.option_use_cost(od.opt, od.dish) as cu,
                 coalesce(public.option_ingredient_cost(od.opt, od.dish), 0) * public.option_hidden_bps(od.opt, od.dish) / 10000.0 as hc
            from od where od.opt in (select id from opts)),');
  dst := replace(dst,
    'bool_or(oc.cu is not null) as cost_known, round(sum(oc.qty * coalesce(oc.cu, 0))) as cost',
    'bool_or(oc.cu is not null) as cost_known, round(sum(oc.qty * coalesce(oc.cu, 0))) as cost,
           round(sum(oc.qty * oc.hc)) as hidden_cost');
  dst := replace(dst,
    '''revenue'', a.revenue, ''cost_known'', a.cost_known, ''cost'', a.cost,',
    '''revenue'', a.revenue, ''cost_known'', a.cost_known, ''cost'', a.cost, ''hidden_cost'', a.hidden_cost,');
  if dst = src or position('as hc' in dst) = 0 or position('as hidden_cost' in dst) = 0 or position('''hidden_cost'', a.hidden_cost' in dst) = 0 then
    raise exception 'migration 114: addon_report was not patched';
  end if;
  execute dst;
end $$;
