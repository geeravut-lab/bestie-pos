-- Bestie POS · migration 99 · PREP ITEMS, HIDDEN COSTS, SET MENUS (restaurant operations plan round 1b; docs/RESTAURANT-OPS-PLAN.md).
--
--  * PREP ITEMS (items 4 and 5): a stock item of kind `prep` (nam pla prik, seafood sauce, stock) has its own recipe (`prep_lines`: what
--    ONE batch uses, in usable units) and `batch_qty` (what one batch makes). Two ways to keep it:
--      - `simple`: no stock of its own. Whatever would take it from the shelf (a sale, a return, a batch of another prep) takes its
--        ingredients instead, scaled (`stock_explode`, up to 4 levels). Nothing to record in the kitchen.
--      - `batch`: the kitchen presses "make a batch" (`produce_prep`): the ingredients leave the shelf (`production_use`) and the prep
--        item comes in as a lot (`production`) whose cost is exactly what the ingredients' lots cost; the output actually made may be
--        typed (4 qt planned, 3.5 qt made). Sales then take the prep item like any ingredient.
--  * HIDDEN COSTS (item 4): seasoning and frying oil that are not worth weighing. A shop-wide percentage added to every plate cost, a
--    dish may have its own (`menu_item_costs.hidden_bps`); stock items marked `hidden` (seasoning) feed a suggested percentage =
--    what was bought of them ÷ what the sales cost in ingredients (`hidden_cost_suggestion`). Energy (gas, power) per portion is shown
--    APART from food cost (shop default, a dish may differ), never mixed into it.
--  * SET MENUS (item 17): a menu item may be made of other menu items (`menu_set_parts`, fixed parts with a quantity); a choice ("one
--    curry of three") is an option of a required option group linked to a dish (`modifier_option_dishes`). A paid set uses the
--    recipes of its parts and of the chosen dishes (plus its own recipe, e.g. a box).

-- ── prep items ─────────────────────────────────────────────────────────────────
alter table public.stock_items
  add column kind text not null default 'raw' check (kind in ('raw', 'prep')),
  add column prep_mode text check (prep_mode in ('simple', 'batch')),
  add column batch_qty bigint check (batch_qty between 1 and 100000000),
  add column hidden boolean not null default false;
alter table public.stock_items add constraint stock_items_prep_shape check (
  (kind = 'raw' and prep_mode is null and batch_qty is null) or (kind = 'prep' and prep_mode is not null and batch_qty is not null));

create table public.prep_lines (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  prep_item_id  uuid not null references public.stock_items (id) on delete cascade,
  item_id       uuid not null references public.stock_items (id),
  quantity      bigint not null check (quantity between 1 and 100000000),       -- usable units per ONE batch
  yield_bps     integer check (yield_bps is null or yield_bps between 100 and 10000),
  unique (prep_item_id, item_id)
);
create index prep_lines_prep_idx on public.prep_lines (prep_item_id);
create index prep_lines_item_idx on public.prep_lines (item_id);

create or replace function public.prep_lines_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.stock_items p where p.id = new.prep_item_id and p.store_id = new.store_id and p.kind = 'prep' and p.deleted_at is null)
     or not exists (select 1 from public.stock_items i where i.id = new.item_id and i.store_id = new.store_id and i.deleted_at is null) then
    raise exception 'a prep line joins a prep item and an ingredient of this shop' using errcode = '23514';
  end if;
  -- no loops: the ingredient may not (through its own prep lines) use the prep item
  if new.item_id = new.prep_item_id or exists (
       with recursive d(id, depth) as (
         select new.item_id, 0
         union all
         select pl.item_id, d.depth + 1 from d join public.prep_lines pl on pl.prep_item_id = d.id where d.depth < 8)
       select 1 from d where d.id = new.prep_item_id) then
    raise exception 'a prep item cannot use itself' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger prep_lines_check_trg before insert or update on public.prep_lines for each row execute function public.prep_lines_check();

alter table public.prep_lines enable row level security;
create policy prep_lines_read on public.prep_lines for select to authenticated using (public.can_view_stock(store_id));
create policy prep_lines_write on public.prep_lines for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
revoke all on public.prep_lines from anon, authenticated;
grant select, insert, update, delete on public.prep_lines to authenticated;

-- moves of production
alter table public.stock_moves drop constraint stock_moves_kind_check;
alter table public.stock_moves add constraint stock_moves_kind_check
  check (kind in ('receive', 'waste', 'adjust', 'count', 'sale', 'transfer_out', 'transfer_in', 'transfer_back', 'return', 'production', 'production_use'));

create table public.production_runs (
  id           uuid primary key,                                              -- client-made: the same request twice makes one batch
  org_id       uuid not null references public.orgs (id) on delete cascade,
  store_id     uuid not null references public.stores (id) on delete cascade,
  item_id      uuid not null references public.stock_items (id),
  batches      integer not null check (batches between 1 and 1000),
  planned_qty  bigint not null check (planned_qty between 1 and 1000000000),
  made_qty     bigint not null check (made_qty between 1 and 1000000000),
  cost_total   bigint not null check (cost_total >= 0),                         -- satang: what the ingredients' lots cost
  expires_on   date,
  note         text check (note is null or length(note) <= 200),
  created_by   uuid references public.staff (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index production_runs_item_idx on public.production_runs (item_id, created_at desc);
alter table public.production_runs enable row level security;
create policy production_runs_read on public.production_runs for select to authenticated using (public.can_view_stock(store_id));
revoke all on public.production_runs from anon, authenticated;
grant select on public.production_runs to authenticated;
alter table public.stock_moves add column production_id uuid references public.production_runs (id);

-- what `p_qty` shelf units of an item really take: a simple prep item becomes its ingredients (usable ÷ yield), up to 4 levels deep
create or replace function public.stock_explode(p_item uuid, p_qty numeric) returns table (item_id uuid, qty numeric)
language sql stable security definer set search_path = '' as $$
  with recursive x(item_id, qty, depth) as (
    select p_item, p_qty, 0
    union all
    select pl.item_id, x.qty * pl.quantity / p.batch_qty * 10000.0 / coalesce(pl.yield_bps, c.yield_bps), x.depth + 1
      from x
      join public.stock_items p on p.id = x.item_id and p.kind = 'prep' and p.prep_mode = 'simple'
      join public.prep_lines pl on pl.prep_item_id = p.id
      join public.stock_items c on c.id = pl.item_id
     where x.depth < 4)
  select x.item_id, sum(x.qty) from x join public.stock_items s on s.id = x.item_id
   where not (s.kind = 'prep' and s.prep_mode = 'simple')
   group by x.item_id
$$;
revoke all on function public.stock_explode(uuid, numeric) from public, anon;
grant execute on function public.stock_explode(uuid, numeric) to authenticated, service_role;

-- a move on a simple prep item never stays on it: it becomes moves of its ingredients (people cannot receive / count / waste it)
create or replace function public.stock_moves_simple_prep() returns trigger
language plpgsql security definer set search_path = '' as $$
declare e record;
begin
  if not exists (select 1 from public.stock_items where id = new.item_id and kind = 'prep' and prep_mode = 'simple') then return new; end if;
  if new.kind not in ('sale', 'return', 'production_use') then
    raise exception 'a prep item made to order has no stock of its own: record its ingredients' using errcode = '22023';
  end if;
  for e in select x.item_id, round(x.qty)::bigint as q from public.stock_explode(new.item_id, abs(new.qty_delta)) x loop
    if e.q > 0 then
      insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, order_id, note, created_by, production_id)
      values (new.org_id, new.store_id, e.item_id, new.kind, sign(new.qty_delta)::bigint * e.q, new.order_id, new.note, new.created_by, new.production_id);
    end if;
  end loop;
  return null;
end $$;
create trigger stock_moves_simple_prep_trg before insert on public.stock_moves for each row execute function public.stock_moves_simple_prep();

-- ── set menus ──────────────────────────────────────────────────────────────────
create table public.menu_set_parts (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  set_item_id   uuid not null references public.menu_items (id) on delete cascade,
  part_item_id  uuid not null references public.menu_items (id) on delete cascade,
  quantity      integer not null default 1 check (quantity between 1 and 20),
  unique (set_item_id, part_item_id)
);
create index menu_set_parts_set_idx on public.menu_set_parts (set_item_id);
create table public.modifier_option_dishes (
  option_id     uuid primary key references public.modifier_options (id) on delete cascade,
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  menu_item_id  uuid not null references public.menu_items (id) on delete cascade
);

create or replace function public.menu_set_parts_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.set_item_id = new.part_item_id
     or not exists (select 1 from public.menu_items m where m.id = new.set_item_id and m.store_id = new.store_id and m.deleted_at is null)
     or not exists (select 1 from public.menu_items m where m.id = new.part_item_id and m.store_id = new.store_id and m.deleted_at is null) then
    raise exception 'a set and its parts are different dishes of this shop' using errcode = '23514';
  end if;
  -- one level: a set is not a part of another set, and a part is not itself a set
  if exists (select 1 from public.menu_set_parts where part_item_id = new.set_item_id)
     or exists (select 1 from public.menu_set_parts where set_item_id = new.part_item_id) then
    raise exception 'a set cannot contain another set' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger menu_set_parts_check_trg before insert or update on public.menu_set_parts for each row execute function public.menu_set_parts_check();

create or replace function public.modifier_option_dishes_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.modifier_options o where o.id = new.option_id and o.store_id = new.store_id)
     or not exists (select 1 from public.menu_items m where m.id = new.menu_item_id and m.store_id = new.store_id and m.deleted_at is null) then
    raise exception 'the option and the dish must belong to this shop' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger modifier_option_dishes_check_trg before insert or update on public.modifier_option_dishes for each row execute function public.modifier_option_dishes_check();

alter table public.menu_set_parts enable row level security;
alter table public.modifier_option_dishes enable row level security;
create policy menu_set_parts_read on public.menu_set_parts for select to authenticated using (public.can_view_stock(store_id) or public.can_edit_menu(store_id));
create policy menu_set_parts_write on public.menu_set_parts for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
create policy modifier_option_dishes_read on public.modifier_option_dishes for select to authenticated using (public.can_view_stock(store_id) or public.can_edit_menu(store_id));
create policy modifier_option_dishes_write on public.modifier_option_dishes for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
revoke all on public.menu_set_parts, public.modifier_option_dishes from anon, authenticated;
grant select, insert, update, delete on public.menu_set_parts, public.modifier_option_dishes to authenticated;

-- ── hidden costs and energy ────────────────────────────────────────────────────
create table public.store_cost_settings (
  store_id            uuid primary key references public.stores (id) on delete cascade,
  org_id              uuid not null references public.orgs (id) on delete cascade,
  hidden_bps          integer not null default 0 check (hidden_bps between 0 and 5000),     -- seasoning / oil not in recipes, % of plate cost
  energy_per_portion  bigint not null default 0 check (energy_per_portion between 0 and 100000), -- satang, shown apart
  updated_at          timestamptz not null default now()
);
create table public.menu_item_costs (
  menu_item_id  uuid primary key references public.menu_items (id) on delete cascade,
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  hidden_bps    integer check (hidden_bps is null or hidden_bps between 0 and 5000),
  energy_cost   bigint check (energy_cost is null or energy_cost between 0 and 100000)
);
create or replace function public.cost_settings_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'store_cost_settings' then
    if not exists (select 1 from public.stores s where s.id = new.store_id and s.org_id = new.org_id) then
      raise exception 'unknown shop' using errcode = '23514';
    end if;
    new.updated_at := now();
  elsif not exists (select 1 from public.menu_items m where m.id = new.menu_item_id and m.store_id = new.store_id and m.org_id = new.org_id) then
    raise exception 'the dish must belong to this shop' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger store_cost_settings_check_trg before insert or update on public.store_cost_settings for each row execute function public.cost_settings_check();
create trigger menu_item_costs_check_trg before insert or update on public.menu_item_costs for each row execute function public.cost_settings_check();
alter table public.store_cost_settings enable row level security;
alter table public.menu_item_costs enable row level security;
create policy store_cost_settings_read on public.store_cost_settings for select to authenticated using (public.can_view_stock(store_id));
create policy store_cost_settings_write on public.store_cost_settings for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
create policy menu_item_costs_read on public.menu_item_costs for select to authenticated using (public.can_view_stock(store_id));
create policy menu_item_costs_write on public.menu_item_costs for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
revoke all on public.store_cost_settings, public.menu_item_costs from anon, authenticated;
grant select, insert, update, delete on public.store_cost_settings, public.menu_item_costs to authenticated;

-- p = { store_id, days? (default 30) } → { suggested_bps, hidden_bought, ingredients_used }   (stock.view)
-- what the shop bought of items marked "seasoning (not in recipes)" ÷ what its sales used up in recipe ingredients, same period
create or replace function public.hidden_cost_suggestion(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_days integer := least(greatest(coalesce((p ->> 'days')::integer, 30), 7), 365); v_bought bigint; v_used bigint;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_view_stock(s.id) then raise exception 'needs stock.view in this shop' using errcode = '42501'; end if;
  select coalesce(sum(l.qty_in * l.cost_per_1000 / 1000), 0) into v_bought
    from public.stock_lots l join public.stock_items i on i.id = l.item_id
   where l.store_id = s.id and i.hidden and l.source = 'receive' and l.received_at >= now() - make_interval(days => v_days);
  select coalesce(sum(u.qty * u.cost_per_1000 / 1000), 0) into v_used
    from public.stock_lot_uses u join public.stock_moves m on m.id = u.move_id join public.stock_items i on i.id = u.item_id
   where u.store_id = s.id and m.kind = 'sale' and not i.hidden and u.created_at >= now() - make_interval(days => v_days);
  return jsonb_build_object('days', v_days, 'hidden_bought', v_bought, 'ingredients_used', v_used,
    'suggested_bps', case when v_used > 0 then least(5000, round(v_bought * 10000.0 / v_used))::integer end);
end $$;
revoke all on function public.hidden_cost_suggestion(jsonb) from public, anon;
grant execute on function public.hidden_cost_suggestion(jsonb) to authenticated, service_role;

-- ── make a batch of a prep item ────────────────────────────────────────────────
-- p = { item_id, batches, made? (base units actually made; default batches × batch_qty), expires_on?, note?, client_id? }
--   → { run_id, made, cost_total, cost_per_1000 }   (stock.manage)
create or replace function public.produce_prep(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  it public.stock_items%rowtype;
  v_id uuid := coalesce(nullif(p ->> 'client_id', '')::uuid, gen_random_uuid());
  v_batches integer;
  v_planned bigint;
  v_made bigint;
  v_cost bigint;
  v_staff uuid;
  r public.production_runs%rowtype;
begin
  select * into r from public.production_runs where id = v_id;
  if found then
    return jsonb_build_object('run_id', r.id, 'made', r.made_qty, 'cost_total', r.cost_total, 'cost_per_1000', (r.cost_total * 1000 + r.made_qty / 2) / r.made_qty);
  end if;
  select * into it from public.stock_items where id = (p ->> 'item_id')::uuid and deleted_at is null for update;
  if not found or not public.can_manage_stock(it.store_id) then raise exception 'making a batch needs stock.manage in this shop' using errcode = '42501'; end if;
  if it.kind <> 'prep' or it.prep_mode <> 'batch' then raise exception 'only a prep item kept in batches is made here' using errcode = '22023'; end if;
  if not exists (select 1 from public.prep_lines where prep_item_id = it.id) then raise exception 'the prep item has no recipe yet' using errcode = '22023'; end if;
  if coalesce(p ->> 'batches', '') !~ '^[0-9]{1,4}$' or (p ->> 'batches')::integer not between 1 and 1000 then
    raise exception 'the number of batches must be a whole number' using errcode = '22023';
  end if;
  v_batches := (p ->> 'batches')::integer;
  v_planned := it.batch_qty * v_batches;
  if nullif(p ->> 'made', '') is not null then
    if (p ->> 'made') !~ '^[0-9]{1,10}$' then raise exception 'what was made must be a whole number' using errcode = '22023'; end if;
    v_made := (p ->> 'made')::bigint;
  else
    v_made := v_planned;
  end if;
  if v_made < 1 or v_made > 1000000000 then raise exception 'what was made must be more than nothing' using errcode = '22023'; end if;
  select s.id into v_staff from public.staff s where s.org_id = it.org_id and s.user_id = auth.uid() and s.active limit 1;
  insert into public.production_runs (id, org_id, store_id, item_id, batches, planned_qty, made_qty, cost_total, expires_on, note, created_by)
  values (v_id, it.org_id, it.store_id, it.id, v_batches, v_planned, v_made, 0, nullif(p ->> 'expires_on', '')::date,
          left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), v_staff);
  -- the ingredients leave the shelf (a simple prep ingredient becomes its own ingredients through the move trigger)
  insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, created_by, production_id)
  select it.org_id, it.store_id, pl.item_id, 'production_use', -public.stock_ap_qty(pl.quantity * v_batches, coalesce(pl.yield_bps, c.yield_bps)), v_staff, v_id
    from public.prep_lines pl join public.stock_items c on c.id = pl.item_id and c.deleted_at is null
   where pl.prep_item_id = it.id;
  select coalesce(sum(u.qty * u.cost_per_1000 / 1000), 0) into v_cost
    from public.stock_lot_uses u join public.stock_moves m on m.id = u.move_id where m.production_id = v_id;
  update public.production_runs set cost_total = v_cost where id = v_id;
  -- the prep item comes in as one lot at exactly what its ingredients cost
  insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000, created_by, production_id, expires_on)
  values (it.org_id, it.store_id, it.id, 'production', v_made, (v_cost * 1000 + v_made / 2) / v_made, v_staff, v_id, nullif(p ->> 'expires_on', '')::date);
  return jsonb_build_object('run_id', v_id, 'made', v_made, 'cost_total', v_cost, 'cost_per_1000', (v_cost * 1000 + v_made / 2) / v_made);
end $$;
revoke all on function public.produce_prep(jsonb) from public, anon;
grant execute on function public.produce_prep(jsonb) to authenticated, service_role;

-- ── a paid bill: its dishes, the parts of its sets, the dishes chosen in options and what options use; simple preps exploded ─
create or replace function public.deduct_stock_for_order() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, order_id)
    select new.org_id, new.store_id, e.item_id, 'sale', -round(sum(e.qty))::bigint, new.id
      from (
        -- the dish's own recipe, except an ingredient an option stands in for
        select rl.item_id, rl.quantity * l.quantity * 10000.0 / coalesce(rl.yield_bps, si.yield_bps) as q
          from public.order_lines l
          join public.recipe_lines rl on rl.menu_item_id = l.item_id
          join public.stock_items si on si.id = rl.item_id
         where l.order_id = new.id and l.status <> 'void' and l.item_id is not null
           and not exists (
             select 1 from jsonb_array_elements(case when jsonb_typeof(l.modifiers) = 'array' then l.modifiers else '[]'::jsonb end) m
               join public.modifier_option_stock mos on mos.option_id::text = m ->> 'id'
              where mos.instead_of = rl.item_id)
        union all
        -- the fixed parts of a set
        select rl.item_id, rl.quantity * sp.quantity * l.quantity * 10000.0 / coalesce(rl.yield_bps, si.yield_bps)
          from public.order_lines l
          join public.menu_set_parts sp on sp.set_item_id = l.item_id
          join public.recipe_lines rl on rl.menu_item_id = sp.part_item_id
          join public.stock_items si on si.id = rl.item_id
         where l.order_id = new.id and l.status <> 'void' and l.item_id is not null
        union all
        -- a dish chosen through an option ("one curry of three")
        select rl.item_id, rl.quantity * l.quantity * 10000.0 / coalesce(rl.yield_bps, si.yield_bps)
          from public.order_lines l
          cross join lateral jsonb_array_elements(case when jsonb_typeof(l.modifiers) = 'array' then l.modifiers else '[]'::jsonb end) m
          join public.modifier_option_dishes od on od.option_id::text = m ->> 'id'
          join public.recipe_lines rl on rl.menu_item_id = od.menu_item_id
          join public.stock_items si on si.id = rl.item_id
         where l.order_id = new.id and l.status <> 'void' and l.item_id is not null
        union all
        -- what each chosen option uses
        select mos.item_id, mos.quantity * l.quantity * 10000.0 / si.yield_bps
          from public.order_lines l
          cross join lateral jsonb_array_elements(case when jsonb_typeof(l.modifiers) = 'array' then l.modifiers else '[]'::jsonb end) m
          join public.modifier_option_stock mos on mos.option_id::text = m ->> 'id'
          join public.stock_items si on si.id = mos.item_id
         where l.order_id = new.id and l.status <> 'void' and l.item_id is not null
      ) u
      cross join lateral public.stock_explode(u.item_id, u.q) e
      join public.stock_items si on si.id = e.item_id and si.deleted_at is null
     group by e.item_id
    having round(sum(e.qty)) > 0
    on conflict (order_id, item_id) where kind = 'sale' do nothing;
  end if;
  return null;
exception when others then
  raise warning 'deduct_stock_for_order failed: %', sqlerrm;
  return null;
end $$;

-- ── plate cost: a simple prep item costs what its ingredients cost per unit it makes; hidden % on top ─────
create or replace function public.stock_unit_cost_d(p_item uuid, p_depth integer) returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare it public.stock_items%rowtype; v numeric;
begin
  select * into it from public.stock_items where id = p_item;
  if not found then return 0; end if;
  if it.kind = 'prep' and it.prep_mode = 'simple' then
    if p_depth >= 4 then return 0; end if;
    select coalesce(sum(pl.quantity * 10000.0 / least(10000, coalesce(pl.yield_bps, c.yield_bps) + c.reuse_bps) * public.stock_unit_cost_d(c.id, p_depth + 1)), 0) / it.batch_qty
      into v from public.prep_lines pl join public.stock_items c on c.id = pl.item_id where pl.prep_item_id = it.id;
    return v;
  end if;
  return coalesce(
    (select sum(l.qty_left * l.cost_per_1000)::numeric / nullif(sum(l.qty_left), 0) from public.stock_lots l where l.item_id = p_item and l.qty_left > 0),
    it.cost_per_1000::numeric, 0);
end $$;
revoke all on function public.stock_unit_cost_d(uuid, integer) from public, anon;
grant execute on function public.stock_unit_cost_d(uuid, integer) to authenticated, service_role;
create or replace function public.stock_unit_cost(p_item uuid) returns numeric
language sql stable security definer set search_path = '' as $$ select public.stock_unit_cost_d(p_item, 0) $$;

-- an item that holds stock cannot become a prep made to order; a prep item with a recipe cannot become a raw ingredient
create or replace function public.stock_items_kind_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.kind = 'prep' and new.prep_mode = 'simple' and (old.kind, old.prep_mode) is distinct from (new.kind, new.prep_mode) and old.quantity <> 0 then
    raise exception 'empty the stock first: a prep made to order holds no stock' using errcode = '23514';
  end if;
  if new.kind = 'raw' and old.kind = 'prep' and exists (select 1 from public.prep_lines where prep_item_id = new.id) then
    raise exception 'remove the prep recipe first' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger stock_items_kind_guard_trg before update of kind, prep_mode on public.stock_items for each row execute function public.stock_items_kind_guard();

create or replace function public.menu_item_cost(p_item uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  with own as (
    select r.quantity * 10000.0 / least(10000, coalesce(r.yield_bps, s.yield_bps) + s.reuse_bps) * public.stock_unit_cost(s.id) / 1000.0 as c
      from public.recipe_lines r join public.stock_items s on s.id = r.item_id where r.menu_item_id = p_item
    union all
    select sp.quantity * r.quantity * 10000.0 / least(10000, coalesce(r.yield_bps, s.yield_bps) + s.reuse_bps) * public.stock_unit_cost(s.id) / 1000.0
      from public.menu_set_parts sp join public.recipe_lines r on r.menu_item_id = sp.part_item_id join public.stock_items s on s.id = r.item_id
     where sp.set_item_id = p_item)
  select case when count(*) = 0 then null else
           sum(own.c) * (10000 + coalesce(
             (select hidden_bps from public.menu_item_costs where menu_item_id = p_item),
             (select cs.hidden_bps from public.store_cost_settings cs join public.menu_items m on m.store_id = cs.store_id where m.id = p_item), 0)) / 10000.0 end
    from own
$$;

-- ── import stock items from a spreadsheet (round 1c) ──────────────────────────
-- p = { store_id, rows: [{ th, en?, unit, cost_per_1000, quantity, low_at, barcode? }] (≤ 1000) } → { created, skipped }   (stock.manage)
-- One transaction: an item whose Thai name + unit already exists in the shop is skipped (never overwritten); a row with stock on
-- the shelf gets one goods-in move at its cost, i.e. an opening lot. A barcode already used in the shop is dropped, not refused.
create or replace function public.import_stock_items(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.stores%rowtype;
  r jsonb;
  v_id uuid;
  v_created integer := 0;
  v_skipped integer := 0;
  v_staff uuid;
  v_code text;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_stock(s.id) then raise exception 'importing stock needs stock.manage in this shop' using errcode = '42501'; end if;
  if jsonb_typeof(p -> 'rows') <> 'array' or jsonb_array_length(p -> 'rows') > 1000 then
    raise exception 'at most 1,000 rows' using errcode = '22023';
  end if;
  select st.id into v_staff from public.staff st where st.org_id = s.org_id and st.user_id = auth.uid() and st.active limit 1;
  for r in select * from jsonb_array_elements(p -> 'rows') loop
    if coalesce(btrim(r ->> 'th'), '') = '' or (r ->> 'unit') not in ('g', 'ml', 'pcs')
       or coalesce(r ->> 'cost_per_1000', '') !~ '^[0-9]{1,9}$' or coalesce(r ->> 'quantity', '0') !~ '^[0-9]{1,10}$'
       or coalesce(r ->> 'low_at', '0') !~ '^[0-9]{1,10}$' then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    if exists (select 1 from public.stock_items i where i.store_id = s.id and i.deleted_at is null
                and lower(btrim(i.name ->> 'th')) = lower(btrim(r ->> 'th')) and i.unit = r ->> 'unit') then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_code := case when (r ->> 'barcode') ~ '^[0-9A-Za-z-]{4,40}$'
                    and not exists (select 1 from public.stock_items i where i.store_id = s.id and i.deleted_at is null and lower(i.barcode) = lower(r ->> 'barcode'))
                    and not exists (select 1 from public.stock_packs k where k.store_id = s.id and k.active and lower(k.barcode) = lower(r ->> 'barcode'))
                   then r ->> 'barcode' end;
    insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000, low_at, barcode)
    values (s.org_id, s.id,
            jsonb_strip_nulls(jsonb_build_object('th', left(btrim(r ->> 'th'), 80), 'en', nullif(left(btrim(coalesce(r ->> 'en', '')), 80), ''))),
            r ->> 'unit', least((r ->> 'cost_per_1000')::bigint, 100000000), least(coalesce((r ->> 'low_at')::bigint, 0), 1000000000), v_code)
    returning id into v_id;
    if coalesce((r ->> 'quantity')::bigint, 0) > 0 then
      insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000, note, created_by)
      values (s.org_id, s.id, v_id, 'receive', least((r ->> 'quantity')::bigint, 1000000000), least((r ->> 'cost_per_1000')::bigint, 100000000), 'import', v_staff);
    end if;
    v_created := v_created + 1;
  end loop;
  return jsonb_build_object('created', v_created, 'skipped', v_skipped);
end $$;
revoke all on function public.import_stock_items(jsonb) from public, anon;
grant execute on function public.import_stock_items(jsonb) to authenticated, service_role;
