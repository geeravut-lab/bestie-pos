-- Restaurant ops round 4 (owner order 4 Dec 2026; plan docs/RESTAURANT-OPS-PLAN.md items 6, 7, 10):
--  * EVENTS (a monthly Chef's Table, a private buffet, any one-off) are costing units, not separate stores. An event has a date,
--    a price per head, seats planned and guests who came, a menu with a cost at one of four levels (from the easiest to the most
--    exact): one figure per head → a typed cost per course → the dish's own recipe (plate cost of the lots on hand) → the real
--    stock the event used (moves tagged with the event: issued from the main store, minus what came back unopened). Non-food
--    costs (guest chef, travel, equipment hire, extra labour) are lines of their own. The report says which level the food cost
--    comes from and flags a menu line with no cost ("cost incomplete") instead of showing a profit that is too good.
--    Revenue = the bills tagged with the event (+ the bills of the tour slot it sells seats through, when one is linked);
--    with no bill counted yet it is the price per head × guests (seats paid by transfer), and the report says so.
--  * BUFFET PRODUCTION SHEETS: one per service round — what was put out and what was left (and whether it can be used again).
--    A dish with a recipe counted in portions books its ingredients as the event's stock use (put out minus what can be used
--    again: food on the line is a cost whether eaten or not). From the sheets: eaten per head, waste % per dish, and how much
--    to make next time.
--  * OFF-MENU LINES: the till may type a dish that is not on the menu (name, price, station) — it needs `price.override` (the
--    owner always), is marked `off_menu` and costs, until a person reviews it, the shop's default off-menu cost % of its price
--    before VAT (an ESTIMATE, shown as such in the daily P&L). The review queue groups them by name: accept the estimate, cost
--    it with its real ingredients (booked as stock use of that line, on the bill's day), or turn it into a real menu item
--    (optionally with those ingredients as its recipe).
--  * DAILY P&L: the off-menu estimate is part of food cost (and reported apart), the events' stock from the main store joins the
--    places line (cost centres such as Chef's Table already count there).

-- ── tags on existing rows ─────────────────────────────────────────────────────
alter table public.order_lines add column off_menu boolean not null default false;
alter table public.store_cost_settings add column offmenu_cost_bps integer not null default 3500 check (offmenu_cost_bps between 0 and 10000);

-- an off-menu line names itself and needs the right to set a price; nothing else about lines changes
create or replace function public.order_lines_offmenu_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.off_menu then
    if new.item_id is not null then
      raise exception 'an off-menu line has no menu item' using errcode = '23514';
    end if;
    if tg_op = 'INSERT' and auth.uid() is not null and not public.is_org_owner(new.org_id)
       and not public.has_permission(new.org_id, 'price.override') then
      raise exception 'an off-menu dish needs price.override' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.off_menu is distinct from old.off_menu then
    raise exception 'off_menu cannot change' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger order_lines_offmenu_trg before insert or update on public.order_lines
  for each row execute function public.order_lines_offmenu_guard();

-- ── events ────────────────────────────────────────────────────────────────────
create table public.events (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references public.orgs (id) on delete cascade,
  store_id          uuid not null references public.stores (id) on delete cascade,
  name              text not null check (length(btrim(name)) between 1 and 80),
  kind              text not null default 'chef_table' check (kind in ('chef_table', 'buffet', 'private', 'other')),
  event_date        date not null,
  price_per_head    bigint not null default 0 check (price_per_head between 0 and 10000000),
  seats_planned     integer not null default 0 check (seats_planned between 0 and 5000),
  guests_actual     integer check (guests_actual is null or guests_actual between 0 and 5000),
  est_cost_per_head bigint check (est_cost_per_head is null or est_cost_per_head between 0 and 10000000),
  budget            bigint check (budget is null or budget between 0 and 100000000000),
  slot_id           uuid references public.tour_slots (id) on delete set null,
  status            text not null default 'planned' check (status in ('planned', 'done', 'cancelled')),
  note              text check (note is null or length(note) <= 500),
  copied_from       uuid references public.events (id) on delete set null,
  created_by        uuid references auth.users (id) on delete set null default auth.uid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index events_store_idx on public.events (store_id, event_date desc);

create table public.event_items (
  id           uuid primary key default gen_random_uuid(),
  event_id     uuid not null references public.events (id) on delete cascade,
  org_id       uuid not null references public.orgs (id) on delete cascade,
  store_id     uuid not null references public.stores (id) on delete cascade,
  course       text check (course is null or length(course) <= 40),
  name         text not null check (length(btrim(name)) between 1 and 80),
  menu_item_id uuid references public.menu_items (id) on delete set null,
  portions     integer check (portions is null or portions between 0 and 5000),   -- null = one per guest
  cost_total   bigint check (cost_total is null or cost_total between 0 and 100000000000), -- typed cost for the whole line
  sort         integer not null default 0
);
create index event_items_event_idx on public.event_items (event_id, sort);

create table public.event_costs (
  id        uuid primary key default gen_random_uuid(),
  event_id  uuid not null references public.events (id) on delete cascade,
  org_id    uuid not null references public.orgs (id) on delete cascade,
  store_id  uuid not null references public.stores (id) on delete cascade,
  kind      text not null default 'other' check (kind in ('chef_fee', 'travel', 'equipment', 'labour', 'venue', 'other')),
  name      text not null check (length(btrim(name)) between 1 and 80),
  amount    bigint not null check (amount between 0 and 100000000000)
);
create index event_costs_event_idx on public.event_costs (event_id);

-- buffet production sheet lines (append-only: a mistake is corrected by a new round)
create table public.event_rounds (
  id           uuid primary key default gen_random_uuid(),
  event_id     uuid not null references public.events (id) on delete cascade,
  org_id       uuid not null references public.orgs (id) on delete cascade,
  store_id     uuid not null references public.stores (id) on delete cascade,
  round_no     integer not null check (round_no between 1 and 50),
  menu_item_id uuid references public.menu_items (id) on delete set null,
  name         text not null check (length(btrim(name)) between 1 and 80),
  unit         text not null default 'portion' check (unit in ('portion', 'tray', 'kg')),
  produced     integer not null check (produced between 0 and 100000),
  left_over    integer not null default 0 check (left_over between 0 and 100000),
  reusable     boolean not null default false,
  heads        integer not null check (heads between 0 and 5000),
  created_by   uuid references auth.users (id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now(),
  check (left_over <= produced)
);
create index event_rounds_event_idx on public.event_rounds (event_id, round_no);
create or replace function public.event_rounds_frozen() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.events where id = old.event_id) then return old; end if;  -- the event went
  raise exception 'a production sheet is history' using errcode = '23514';
end $$;
create trigger event_rounds_frozen_trg before update or delete on public.event_rounds for each row execute function public.event_rounds_frozen();

alter table public.orders add column event_id uuid references public.events (id) on delete set null;
create index orders_event_idx on public.orders (event_id) where event_id is not null;
alter table public.stock_moves add column event_id uuid references public.events (id) on delete set null,
                               add column order_line_id uuid;
create index stock_moves_event_idx on public.stock_moves (event_id) where event_id is not null;
create index stock_moves_line_idx on public.stock_moves (order_line_id) where order_line_id is not null;

-- the child rows carry the event's shop
create or replace function public.event_child_check() returns trigger
language plpgsql security definer set search_path = '' as $$
declare e public.events%rowtype;
begin
  select * into e from public.events where id = new.event_id;
  if not found or e.store_id <> new.store_id or e.org_id <> new.org_id then
    raise exception 'the line belongs to another event' using errcode = '23514';
  end if;
  if tg_table_name in ('event_items', 'event_rounds') and (to_jsonb(new) ->> 'menu_item_id') is not null
     and not exists (select 1 from public.menu_items m where m.id = (to_jsonb(new) ->> 'menu_item_id')::uuid and m.store_id = new.store_id) then
    raise exception 'a menu item of this shop' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger event_items_check before insert or update on public.event_items for each row execute function public.event_child_check();
create trigger event_costs_check before insert or update on public.event_costs for each row execute function public.event_child_check();
create trigger event_rounds_check before insert on public.event_rounds for each row execute function public.event_child_check();

create or replace function public.events_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.stores s where s.id = new.store_id and s.org_id = new.org_id) then
    raise exception 'the shop belongs to another business' using errcode = '23514';
  end if;
  if new.slot_id is not null and not exists (select 1 from public.tour_slots t where t.id = new.slot_id and t.store_id = new.store_id) then
    raise exception 'a tour slot of this shop' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger events_check_trg before insert or update on public.events for each row execute function public.events_check();

alter table public.events enable row level security;
alter table public.event_items enable row level security;
alter table public.event_costs enable row level security;
alter table public.event_rounds enable row level security;
-- read: stock or report rights in the shop; write: stock.manage (the kitchen side plans and costs events)
create policy events_read on public.events for select to authenticated
  using (public.can_view_stock(store_id) or public.can_view_finance(store_id));
create policy events_write on public.events for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
create policy event_items_read on public.event_items for select to authenticated
  using (public.can_view_stock(store_id) or public.can_view_finance(store_id));
create policy event_items_write on public.event_items for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
create policy event_costs_read on public.event_costs for select to authenticated
  using (public.can_view_stock(store_id) or public.can_view_finance(store_id));
create policy event_costs_write on public.event_costs for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
create policy event_rounds_read on public.event_rounds for select to authenticated
  using (public.can_view_stock(store_id) or public.can_view_finance(store_id));
grant select, insert, update, delete on public.events, public.event_items, public.event_costs to authenticated;
grant select on public.event_rounds to authenticated;
grant all on public.events, public.event_items, public.event_costs, public.event_rounds to service_role;

-- the signed-in person's staff row in a business (stock moves name a staff member, not an account)
create or replace function public.my_staff_in(p_org uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select s.id from public.staff s where s.org_id = p_org and s.user_id = auth.uid() and s.active limit 1
$$;
revoke all on function public.my_staff_in(uuid) from public, anon;
grant execute on function public.my_staff_in(uuid) to authenticated, service_role;

-- ── stock for an event: issue from the main store, return what came back unopened ──
-- p = { event_id, kind: 'issue' | 'return', lines: [{ item_id, qty }] (≤ 60), client_id? } → { moves }   (stock.manage)
-- An issue is a 'use' move of the main store tagged with the event (FIFO lots). A return brings back at most what the event
-- took of that item, as a lot that costs what the event's uses of it cost on average (so the event's cost goes down by exactly
-- what came back).
create or replace function public.event_stock(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.events%rowtype; v_kind text := p ->> 'kind'; l jsonb; it public.stock_items%rowtype; q bigint; n integer := 0;
  v_used bigint; v_val numeric; v_cost bigint; v_note text;
begin
  select * into e from public.events where id = (p ->> 'event_id')::uuid;
  if not found or not public.can_manage_stock(e.store_id) then raise exception 'stock.manage needed in this shop' using errcode = '42501'; end if;
  if v_kind not in ('issue', 'return') then raise exception 'issue or return' using errcode = '22023'; end if;
  if e.status = 'cancelled' then raise exception 'the event is cancelled' using errcode = '55000'; end if;
  if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') not between 1 and 60 then
    raise exception '1 to 60 lines' using errcode = '22023';
  end if;
  v_note := left('event:' || coalesce(p ->> 'client_id', gen_random_uuid()::text), 80);
  if exists (select 1 from public.stock_moves where event_id = e.id and note = v_note) then
    return jsonb_build_object('moves', 0, 'already', true);
  end if;
  for l in select * from jsonb_array_elements(p -> 'lines') loop
    select * into it from public.stock_items where id = (l ->> 'item_id')::uuid and store_id = e.store_id and deleted_at is null;
    if not found then raise exception 'a stock item of this shop' using errcode = '23514'; end if;
    if it.kind = 'prep' and it.prep_mode = 'simple' then raise exception 'a prep made to order holds no stock' using errcode = '23514'; end if;
    q := (l ->> 'qty')::bigint;
    if q is null or q < 1 or q > 100000000 then raise exception 'a quantity' using errcode = '22023'; end if;
    if v_kind = 'issue' then
      insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, note, event_id, created_by)
      values (e.org_id, e.store_id, it.id, 'use', -q, v_note, e.id, public.my_staff_in(e.org_id));
    else
      select coalesce(sum(-m.qty_delta), 0),
             coalesce(sum(case when m.qty_delta < 0 then public.stock_move_value(m.id) else -public.stock_move_value(m.id) end), 0)
        into v_used, v_val
        from public.stock_moves m where m.event_id = e.id and m.item_id = it.id and m.place_id is null and m.kind in ('use', 'adjust');
      if q > v_used then raise exception 'more than the event took' using errcode = '23514'; end if;
      v_cost := round(v_val * 1000 / nullif(v_used, 0));
      insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000, note, event_id, created_by)
      values (e.org_id, e.store_id, it.id, 'adjust', q, coalesce(v_cost, it.cost_per_1000), v_note, e.id, public.my_staff_in(e.org_id));
    end if;
    n := n + 1;
  end loop;
  return jsonb_build_object('moves', n, 'already', false);
end $$;
revoke all on function public.event_stock(jsonb) from public, anon;
grant execute on function public.event_stock(jsonb) to authenticated, service_role;

-- p = { event_id, round_no, heads, lines: [{ menu_item_id?, name, unit, produced, left_over, reusable }] (≤ 40) } → { lines, moves }
-- (stock.manage). A dish with a recipe counted in portions uses (put out − what can be used again) portions of its recipe.
create or replace function public.record_event_round(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.events%rowtype; l jsonb; v_round integer := (p ->> 'round_no')::integer; v_heads integer := (p ->> 'heads')::integer;
  v_item uuid; v_unit text; v_prod integer; v_left integer; v_reuse boolean; v_portions integer; n integer := 0; nm integer := 0; r record;
begin
  select * into e from public.events where id = (p ->> 'event_id')::uuid;
  if not found or not public.can_manage_stock(e.store_id) then raise exception 'stock.manage needed in this shop' using errcode = '42501'; end if;
  if e.status = 'cancelled' then raise exception 'the event is cancelled' using errcode = '55000'; end if;
  if v_round is null or v_round not between 1 and 50 or v_heads is null or v_heads not between 0 and 5000 then
    raise exception 'a round number and the heads served' using errcode = '22023';
  end if;
  if exists (select 1 from public.event_rounds where event_id = e.id and round_no = v_round) then
    raise exception 'this round is already recorded' using errcode = '23505';
  end if;
  if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') not between 1 and 40 then
    raise exception '1 to 40 lines' using errcode = '22023';
  end if;
  for l in select * from jsonb_array_elements(p -> 'lines') loop
    v_item := nullif(l ->> 'menu_item_id', '')::uuid;
    v_unit := coalesce(l ->> 'unit', 'portion');
    v_prod := (l ->> 'produced')::integer; v_left := coalesce((l ->> 'left_over')::integer, 0); v_reuse := coalesce((l ->> 'reusable')::boolean, false);
    insert into public.event_rounds (event_id, org_id, store_id, round_no, menu_item_id, name, unit, produced, left_over, reusable, heads)
    values (e.id, e.org_id, e.store_id, v_round, v_item,
            coalesce(nullif(btrim(l ->> 'name'), ''), (select m.name ->> 'th' from public.menu_items m where m.id = v_item), '?'),
            v_unit, v_prod, v_left, v_reuse, v_heads);
    n := n + 1;
    v_portions := v_prod - case when v_reuse then v_left else 0 end;
    if v_item is not null and v_unit = 'portion' and v_portions > 0 then
      for r in select rl.item_id, round(sum(rl.quantity * v_portions * 10000.0 / coalesce(rl.yield_bps, si.yield_bps)))::bigint as q
                 from public.recipe_lines rl join public.stock_items si on si.id = rl.item_id
                where rl.menu_item_id = v_item group by rl.item_id loop
        if r.q > 0 then
          insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, note, event_id, created_by)
          values (e.org_id, e.store_id, r.item_id, 'use', -r.q, left('buffet round ' || v_round, 80), e.id, public.my_staff_in(e.org_id));
          nm := nm + 1;
        end if;
      end loop;
    end if;
  end loop;
  return jsonb_build_object('lines', n, 'moves', nm);
end $$;
revoke all on function public.record_event_round(jsonb) from public, anon;
grant execute on function public.record_event_round(jsonb) to authenticated, service_role;

-- p = { order_id, event_id | null } → ok   (order.create in the shop; online)
create or replace function public.set_order_event(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders%rowtype; e public.events%rowtype;
begin
  select * into o from public.orders where id = (p ->> 'order_id')::uuid;
  if not found or not public.can_access_store(o.org_id, o.store_id) or not public.has_permission(o.org_id, 'order.create') then
    raise exception 'order.create needed in this shop' using errcode = '42501';
  end if;
  if nullif(p ->> 'event_id', '') is not null then
    select * into e from public.events where id = (p ->> 'event_id')::uuid and store_id = o.store_id;
    if not found or e.status = 'cancelled' then raise exception 'an event of this shop' using errcode = '23514'; end if;
  end if;
  perform set_config('bestie.paying', 'on', true);
  update public.orders set event_id = e.id where id = o.id;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.set_order_event(jsonb) from public, anon;
grant execute on function public.set_order_event(jsonb) to authenticated, service_role;

-- p = { event_id, date, name? } → { id }  (stock.manage): the menu and the other costs come along; guests, stock and sheets do not
create or replace function public.copy_event(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.events%rowtype; v_id uuid;
begin
  select * into e from public.events where id = (p ->> 'event_id')::uuid;
  if not found or not public.can_manage_stock(e.store_id) then raise exception 'stock.manage needed in this shop' using errcode = '42501'; end if;
  insert into public.events (org_id, store_id, name, kind, event_date, price_per_head, seats_planned, est_cost_per_head, budget, note, copied_from)
  values (e.org_id, e.store_id, coalesce(nullif(btrim(p ->> 'name'), ''), e.name), e.kind, (p ->> 'date')::date, e.price_per_head,
          e.seats_planned, e.est_cost_per_head, e.budget, e.note, e.id)
  returning id into v_id;
  insert into public.event_items (event_id, org_id, store_id, course, name, menu_item_id, portions, cost_total, sort)
  select v_id, org_id, store_id, course, name, menu_item_id, portions, cost_total, sort from public.event_items where event_id = e.id;
  insert into public.event_costs (event_id, org_id, store_id, kind, name, amount)
  select v_id, org_id, store_id, kind, name, amount from public.event_costs where event_id = e.id;
  return jsonb_build_object('id', v_id);
end $$;
revoke all on function public.copy_event(jsonb) from public, anon;
grant execute on function public.copy_event(jsonb) to authenticated, service_role;

-- p = { event_id } → the event's profit and loss   (stock.view or report.view in the shop)
create or replace function public.event_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare e public.events%rowtype; v_rev bigint; v_bills integer; v_covers integer; v_guests integer; v_actual numeric; v_moves integer;
  v_planned numeric := 0; v_level text; v_missing jsonb := '[]'::jsonb; v_items jsonb := '[]'::jsonb; v_other bigint; v_food bigint;
  r record; c numeric; v_src text; v_rounds jsonb;
begin
  select * into e from public.events where id = (p ->> 'event_id')::uuid;
  if not found or not (public.can_view_stock(e.store_id) or public.can_view_finance(e.store_id)) then
    raise exception 'stock.view or report.view needed in this shop' using errcode = '42501';
  end if;
  with b as (
    select o.id, o.covers from public.orders o where o.event_id = e.id and o.status = 'paid'
    union
    select o.id, o.covers from public.tour_bookings tb join public.orders o on o.id = tb.order_id
     where e.slot_id is not null and tb.slot_id = e.slot_id and o.status = 'paid')
  select coalesce(sum(rc.net_before_vat), 0), count(rc.id), coalesce(sum(b.covers), 0) into v_rev, v_bills, v_covers
    from b join public.receipts rc on rc.order_id = b.id;
  v_guests := coalesce(e.guests_actual, nullif(v_covers, 0), e.seats_planned);
  -- seats paid outside the till (a bank transfer before the night): no bill counted yet → price per head × guests, said so
  if v_bills = 0 then v_rev := e.price_per_head * v_guests; end if;
  -- level 4: the real stock the event used (main store and any place) — issues and buffet sheets minus returns
  select coalesce(sum(case when m.qty_delta < 0 then public.stock_move_value(m.id) else -public.stock_move_value(m.id) end), 0), count(*)
    into v_actual, v_moves
    from public.stock_moves m where m.event_id = e.id and m.kind in ('use', 'adjust');
  -- levels 1–3 from the planned menu
  for r in select i.*, coalesce(i.portions, v_guests) as n from public.event_items i where i.event_id = e.id order by i.sort, i.name loop
    c := null; v_src := null;
    if r.cost_total is not null then c := r.cost_total; v_src := 'typed';
    elsif r.menu_item_id is not null then
      c := public.menu_item_cost(r.menu_item_id);
      if c is not null then c := c * r.n; v_src := 'recipe'; end if;
    end if;
    if c is null then v_missing := v_missing || to_jsonb(r.name); else v_planned := v_planned + c; end if;
    v_items := v_items || jsonb_build_object('id', r.id, 'name', r.name, 'course', r.course, 'portions', r.n,
                                             'cost', case when c is null then null else round(c) end, 'source', v_src);
  end loop;
  if jsonb_array_length(v_items) = 0 and e.est_cost_per_head is not null then
    v_planned := e.est_cost_per_head * v_guests;
  end if;
  v_level := case when v_moves > 0 then 'actual'
                  when jsonb_array_length(v_items) > 0 then 'menu'
                  when e.est_cost_per_head is not null then 'per_head'
                  else 'none' end;
  v_food := round(case when v_moves > 0 then v_actual else v_planned end);
  select coalesce(sum(amount), 0) into v_other from public.event_costs where event_id = e.id;
  -- buffet sheets: per dish, eaten per head and waste
  select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'unit', x.unit, 'produced', x.produced, 'left_over', x.left_over,
           'wasted', x.wasted, 'heads', x.heads,
           'per_head_milli', case when x.heads > 0 then round((x.produced - x.left_over) * 1000.0 / x.heads) end,
           'waste_bps', case when x.produced > 0 then round(x.wasted * 10000.0 / x.produced) end) order by x.name), '[]'::jsonb)
    into v_rounds
    from (select er.name, er.unit, sum(er.produced) as produced, sum(er.left_over) as left_over,
                 sum(case when er.reusable then 0 else er.left_over end) as wasted, max(er.heads) as heads
            from public.event_rounds er where er.event_id = e.id group by er.name, er.unit) x;
  return jsonb_build_object(
    'event', to_jsonb(e) - 'org_id', 'revenue', v_rev, 'revenue_source', case when v_bills > 0 then 'bills' else 'planned' end,
    'bills', v_bills, 'guests', v_guests,
    'food_planned', round(v_planned), 'food_actual', case when v_moves > 0 then round(v_actual) end, 'food_cost', v_food,
    'level', v_level, 'incomplete', jsonb_array_length(v_missing) > 0 or v_level = 'none', 'missing', v_missing,
    'items', v_items, 'other_costs', v_other, 'profit', v_rev - v_food - v_other,
    'cost_bps', case when v_rev > 0 then round((v_food + v_other) * 10000.0 / v_rev) end,
    'per_guest', case when v_guests > 0 then round((v_food + v_other) * 1.0 / v_guests) end,
    'budget_left', case when e.budget is not null then e.budget - v_food - v_other end,
    'rounds', v_rounds,
    'next_round', (select coalesce(max(round_no), 0) + 1 from public.event_rounds where event_id = e.id));
end $$;
revoke all on function public.event_report(jsonb) from public, anon;
grant execute on function public.event_report(jsonb) to authenticated, service_role;

-- ── off-menu review ───────────────────────────────────────────────────────────
create table public.offmenu_reviews (
  line_id      uuid primary key references public.order_lines (id) on delete cascade,
  org_id       uuid not null references public.orgs (id) on delete cascade,
  store_id     uuid not null references public.stores (id) on delete cascade,
  decision     text not null check (decision in ('estimate', 'costed', 'menu')),
  cost         bigint not null check (cost between 0 and 100000000000),          -- what the line cost (satang)
  ingredients  jsonb not null default '[]'::jsonb,
  menu_item_id uuid references public.menu_items (id) on delete set null,
  decided_by   uuid references auth.users (id) on delete set null default auth.uid(),
  decided_at   timestamptz not null default now()
);
create index offmenu_reviews_store_idx on public.offmenu_reviews (store_id, decided_at desc);
create or replace function public.offmenu_reviews_frozen() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.order_lines where id = old.line_id) then return old; end if;
  raise exception 'a review is history' using errcode = '23514';
end $$;
create trigger offmenu_reviews_frozen_trg before update or delete on public.offmenu_reviews for each row execute function public.offmenu_reviews_frozen();
alter table public.offmenu_reviews enable row level security;
create policy offmenu_reviews_read on public.offmenu_reviews for select to authenticated
  using (public.can_view_stock(store_id) or public.can_view_finance(store_id));
grant select on public.offmenu_reviews to authenticated;
grant all on public.offmenu_reviews to service_role;

-- an off-menu line's value before VAT: its share of the receipt's net
create or replace function public.offmenu_line_net(p_line uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select l.unit_price * l.quantity * rc.net_before_vat::numeric / nullif(rc.subtotal, 0)
    from public.order_lines l join public.receipts rc on rc.order_id = l.order_id where l.id = p_line
$$;
revoke all on function public.offmenu_line_net(uuid) from public, anon;
grant execute on function public.offmenu_line_net(uuid) to service_role;

-- what an off-menu line costs in the books: its ingredients when costed, the reviewed estimate, or the shop's default %
create or replace function public.offmenu_line_cost(p_line uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.stock_moves m where m.order_line_id = p_line) then
      (select sum(case when m.qty_delta < 0 then public.stock_move_value(m.id) else -public.stock_move_value(m.id) end)
         from public.stock_moves m where m.order_line_id = p_line)
    when exists (select 1 from public.offmenu_reviews r where r.line_id = p_line) then
      (select r.cost from public.offmenu_reviews r where r.line_id = p_line)
    else coalesce(public.offmenu_line_net(p_line), 0)
         * coalesce((select cs.offmenu_cost_bps from public.store_cost_settings cs join public.order_lines l on l.store_id = cs.store_id where l.id = p_line), 3500)
         / 10000.0 end
$$;
revoke all on function public.offmenu_line_cost(uuid) from public, anon;
grant execute on function public.offmenu_line_cost(uuid) to service_role;

-- p = { store_id, from, to } → { groups: [{ key, name, lines, units, sales, cost, reviewed, open: [line ids] }], bps }
-- (stock.view or report.view): off-menu lines of PAID bills in the period, grouped by their Thai name
create or replace function public.offmenu_queue(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_from date := (p ->> 'from')::date; v_to date := (p ->> 'to')::date; v jsonb;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_view_stock(s.id) or public.can_view_finance(s.id)) then
    raise exception 'stock.view or report.view needed in this shop' using errcode = '42501';
  end if;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 92 then raise exception 'a period of up to 93 days' using errcode = '22023'; end if;
  with l as (
    select l.id, lower(btrim(l.name ->> 'th')) as k, l.name ->> 'th' as th, l.name ->> 'en' as en, l.quantity,
           l.unit_price * l.quantity as amount, l.station, rc.issued_at,
           exists (select 1 from public.offmenu_reviews r where r.line_id = l.id) as reviewed,
           public.offmenu_line_cost(l.id) as cost
      from public.order_lines l join public.orders o on o.id = l.order_id and o.status = 'paid'
      join public.receipts rc on rc.order_id = o.id
     where l.store_id = s.id and l.off_menu and l.status <> 'void'
       and rc.issued_at >= (v_from::timestamp at time zone 'Asia/Bangkok') and rc.issued_at < ((v_to + 1)::timestamp at time zone 'Asia/Bangkok'))
  select coalesce(jsonb_agg(g order by g ->> 'reviewed_all', (g ->> 'lines')::int desc), '[]'::jsonb) into v
    from (select jsonb_build_object('key', k, 'name', min(th), 'name_en', min(en), 'lines', count(*), 'units', sum(quantity),
                 'sales', sum(amount), 'cost', round(sum(cost)), 'reviewed', count(*) filter (where reviewed),
                 'reviewed_all', bool_and(reviewed), 'station', min(station),
                 'unit_price', round(sum(amount)::numeric / nullif(sum(quantity), 0)),
                 'open', coalesce(jsonb_agg(id) filter (where not reviewed), '[]'::jsonb), 'last', max(issued_at)) as g
            from l group by k) x;
  return jsonb_build_object('groups', v,
    'bps', coalesce((select offmenu_cost_bps from public.store_cost_settings where store_id = s.id), 3500));
end $$;
revoke all on function public.offmenu_queue(jsonb) from public, anon;
grant execute on function public.offmenu_queue(jsonb) to authenticated, service_role;

-- p = { line_ids: [..] (≤ 200, one shop), decision: 'estimate' | 'costed' | 'menu',
--       ingredients: [{ item_id, qty }] — usable quantity per ONE unit sold ('costed', optional for 'menu'),
--       menu: { category_id, th, en?, price } ('menu') } → { lines, moves, menu_item_id }   (stock.manage)
create or replace function public.review_offmenu(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_store uuid; v_org uuid; v_ids uuid[]; v_dec text := p ->> 'decision'; l public.order_lines%rowtype; ing jsonb;
  it public.stock_items%rowtype; q bigint; v_cost numeric; n integer := 0; nm integer := 0; v_item uuid; v_bps integer;
begin
  select array_agg(x::uuid) into v_ids from jsonb_array_elements_text(coalesce(p -> 'line_ids', '[]'::jsonb)) x;
  if v_ids is null or array_length(v_ids, 1) not between 1 and 200 then raise exception '1 to 200 lines' using errcode = '22023'; end if;
  select min(store_id::text)::uuid, min(org_id::text)::uuid into v_store, v_org from public.order_lines where id = any (v_ids);
  if v_store is null or (select count(distinct store_id) from public.order_lines where id = any (v_ids)) <> 1 then
    raise exception 'lines of one shop' using errcode = '22023';
  end if;
  if not public.can_manage_stock(v_store) then raise exception 'stock.manage needed in this shop' using errcode = '42501'; end if;
  if v_dec not in ('estimate', 'costed', 'menu') then raise exception 'estimate, costed or menu' using errcode = '22023'; end if;
  ing := coalesce(p -> 'ingredients', '[]'::jsonb);
  if jsonb_typeof(ing) <> 'array' or jsonb_array_length(ing) > 30 then raise exception 'up to 30 ingredients' using errcode = '22023'; end if;
  if v_dec = 'costed' and jsonb_array_length(ing) = 0 then raise exception 'name the ingredients' using errcode = '22023'; end if;
  -- check the ingredients once
  perform 1 from jsonb_array_elements(ing) x
    where not exists (select 1 from public.stock_items si where si.id = (x ->> 'item_id')::uuid and si.store_id = v_store and si.deleted_at is null)
       or coalesce((x ->> 'qty')::bigint, 0) not between 1 and 100000000;
  if found then raise exception 'ingredients: a stock item of this shop and a quantity' using errcode = '23514'; end if;

  if v_dec = 'menu' then
    if not public.has_permission(v_org, 'menu.edit') and not public.is_org_owner(v_org) then
      raise exception 'menu.edit needed to add a dish' using errcode = '42501';
    end if;
    if not exists (select 1 from public.menu_categories c where c.id = (p -> 'menu' ->> 'category_id')::uuid and c.store_id = v_store and c.deleted_at is null) then
      raise exception 'a menu category of this shop' using errcode = '23514';
    end if;
    insert into public.menu_items (org_id, store_id, category_id, name, prices, station)
    values (v_org, v_store, (p -> 'menu' ->> 'category_id')::uuid,
            jsonb_strip_nulls(jsonb_build_object('th', btrim(p -> 'menu' ->> 'th'), 'en', nullif(btrim(p -> 'menu' ->> 'en'), ''))),
            jsonb_build_object('base', (p -> 'menu' ->> 'price')::bigint),
            (select l2.station from public.order_lines l2 where l2.id = v_ids[1]))
    returning id into v_item;
    insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity)
    select v_org, v_store, v_item, (x ->> 'item_id')::uuid, (x ->> 'qty')::bigint from jsonb_array_elements(ing) x;
  end if;

  v_bps := coalesce((select offmenu_cost_bps from public.store_cost_settings where store_id = v_store), 3500);
  for l in select * from public.order_lines where id = any (v_ids) for update loop
    if not l.off_menu or l.status = 'void' then raise exception 'an off-menu line' using errcode = '23514'; end if;
    if not exists (select 1 from public.orders o where o.id = l.order_id and o.status = 'paid') then
      raise exception 'only lines of paid bills' using errcode = '55000';
    end if;
    continue when exists (select 1 from public.offmenu_reviews r where r.line_id = l.id);   -- reviewed already: leave it
    v_cost := null;
    if jsonb_array_length(ing) > 0 then
      for it in select si.* from public.stock_items si join jsonb_array_elements(ing) x on (x ->> 'item_id')::uuid = si.id loop
        q := (select (x ->> 'qty')::bigint from jsonb_array_elements(ing) x where (x ->> 'item_id')::uuid = it.id limit 1) * l.quantity;
        insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, note, order_id, order_line_id, created_by)
        values (l.org_id, l.store_id, it.id, 'use', -q, 'off-menu', l.order_id, l.id, public.my_staff_in(l.org_id));
        nm := nm + 1;
      end loop;
      select sum(public.stock_move_value(m.id)) into v_cost from public.stock_moves m where m.order_line_id = l.id;
    else
      v_cost := coalesce(public.offmenu_line_net(l.id), 0) * v_bps / 10000.0;
    end if;
    insert into public.offmenu_reviews (line_id, org_id, store_id, decision, cost, ingredients, menu_item_id)
    values (l.id, l.org_id, l.store_id, v_dec, round(coalesce(v_cost, 0)), ing, v_item);
    n := n + 1;
  end loop;
  perform public.audit_record(v_org, v_store, 'settings.change', 'offmenu', v_store::text,
    jsonb_build_object('decision', v_dec, 'lines', n, 'menu_item', v_item), 'db');
  return jsonb_build_object('lines', n, 'moves', nm, 'menu_item_id', v_item);
end $$;
revoke all on function public.review_offmenu(jsonb) from public, anon;
grant execute on function public.review_offmenu(jsonb) to authenticated, service_role;

-- the shop's default off-menu cost % (stock.manage; the row may not exist yet)
create or replace function public.set_offmenu_bps(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v integer := (p ->> 'bps')::integer;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_stock(s.id) then raise exception 'stock.manage needed in this shop' using errcode = '42501'; end if;
  if v is null or v not between 0 and 10000 then raise exception '0 to 100 percent' using errcode = '22023'; end if;
  insert into public.store_cost_settings (store_id, org_id, offmenu_cost_bps) values (s.id, s.org_id, v)
  on conflict (store_id) do update set offmenu_cost_bps = v, updated_at = now();
  return jsonb_build_object('bps', v);
end $$;
revoke all on function public.set_offmenu_bps(jsonb) from public, anon;
grant execute on function public.set_offmenu_bps(jsonb) to authenticated, service_role;

-- ── daily P&L: off-menu estimate in food cost, events' main-store stock in the places line (re-created from migration 103) ──
create or replace function public.pnl_day_core(p_store uuid, p_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  st public.store_pnl_settings;
  v_from timestamptz := (p_day::timestamp) at time zone 'Asia/Bangkok';
  v_to timestamptz := ((p_day + 1)::timestamp) at time zone 'Asia/Bangkok';
  v_sales bigint; v_bills integer; v_food bigint; v_waste bigint; v_staff bigint; v_places bigint; v_shrink bigint;
  v_purch bigint; v_heads integer; v_exp bigint := 0; v_cats jsonb := '{}'::jsonb; e public.shop_expenses; x bigint;
  v_events bigint; v_offest numeric; v_gross bigint; v_net bigint; v_p30 bigint; v_w30 bigint; v_food_bps integer; v_net_bps integer; v_waste_bps integer; v_win boolean;
begin
  st := public.pnl_settings(p_store);
  select coalesce(sum(r.net_before_vat), 0), count(*) into v_sales, v_bills
    from public.receipts r where r.store_id = p_store and r.issued_at >= v_from and r.issued_at < v_to;
  -- the moves of the day by what they were, valued at their FIFO lots
  -- a sale's ingredients belong to the day its receipt was ISSUED (an offline bill synced the next morning, or paid at 00:10
  -- for a dinner, stays with its sale); every other move belongs to the moment it was booked
  with sold as (
    select r.order_id from public.receipts r
     where r.store_id = p_store and r.issued_at >= v_from and r.issued_at < v_to),
  mv as (
    select m.kind, m.qty_delta, m.place_id, pl.purpose, m.event_id, m.order_line_id, public.stock_move_value(m.id) as val
      from public.stock_moves m left join public.stock_places pl on pl.id = m.place_id
     where m.store_id = p_store and (m.kind = 'sale' or m.order_line_id is not null) and m.order_id in (select order_id from sold)
    union all
    select m.kind, m.qty_delta, m.place_id, pl.purpose, m.event_id, m.order_line_id, public.stock_move_value(m.id) as val
      from public.stock_moves m left join public.stock_places pl on pl.id = m.place_id
     where m.store_id = p_store and m.created_at >= v_from and m.created_at < v_to
       and not ((m.kind = 'sale' or m.order_line_id is not null) and m.order_id is not null
                and exists (select 1 from public.receipts r where r.order_id = m.order_id)))
  select coalesce(sum(val) filter (where place_id is null and kind = 'sale'), 0) - coalesce(sum(val) filter (where place_id is null and kind = 'return'), 0)
           + coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where order_line_id is not null), 0),
         coalesce(sum(val) filter (where kind = 'waste' and (purpose is null or purpose <> 'staff_food')), 0),
         coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where purpose = 'staff_food' and kind in ('use', 'waste', 'count')), 0),
         coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where place_id is not null and purpose <> 'staff_food' and kind in ('use', 'count')), 0),
         coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where place_id is null and event_id is not null and kind in ('use', 'adjust')), 0),
         coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where place_id is null and kind = 'count'), 0),
         coalesce(sum(val) filter (where place_id is null and kind = 'receive'), 0)
    into v_food, v_waste, v_staff, v_places, v_events, v_shrink, v_purch
    from mv;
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
    'waste', v_waste, 'staff_food', v_staff, 'places', v_places, 'events', v_events, 'offmenu_estimate', round(v_offest), 'shrinkage', v_shrink, 'purchases', v_purch, 'heads', v_heads,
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
