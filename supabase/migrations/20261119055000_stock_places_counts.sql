-- Restaurant ops round 2 (owner order 3 Dec 2026; plan docs/RESTAURANT-OPS-PLAN.md, items 1, 12, 14):
--  * PLACES (cost centres that hold stock): staff food, Chef's Table, events, a bar store… The shop's main store stays what it was
--    (`place_id` null, `stock_items.quantity`); a place keeps its own quantity per item (`stock_place_items`) and its own FIFO lots.
--  * REQUISITIONS: goods issued from the main store to a place (and returned) move WITH their cost — the lots the main store gives up
--    are what the place receives, at the same cost and earliest expiry. Numbered RQ-000001 per shop. A place's own moves are `use`
--    (the staff meal, the Chef's Table dinner), `waste` and `count`.
--  * COUNTS: count plans (daily / weekly / monthly, which items, blind), counts submitted as one session that books the differences,
--    the item's acceptable difference (outside it a reason is required), multi-unit entry kept as a breakdown, par / max levels.
--  * EXPIRY: shelf-life classes as data (days, warn before, how far a date may be pushed when frozen); a goods in with no date gets
--    received + the class's days; lot actions (use first, promote, transform, freeze / extend within the ceiling, waste THIS lot);
--    a daily notice of lots about to expire.
--  * REPORTS: actual-vs-theoretical variance (the count differences against what the sales used) and the monthly inventory report of
--    the team's whiteboard (opening, purchases, issues, closing, usage — quantity and FIFO value), with a notice on the 5th; a daily
--    prep plan for batch preps from the forecast.

-- ── places ─────────────────────────────────────────────────────────────────────
create table public.stock_places (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  name        jsonb not null check (jsonb_typeof(name) = 'object' and length(btrim(coalesce(name ->> 'th', ''))) between 1 and 60
                                    and length(coalesce(name ->> 'en', '')) <= 60),
  purpose     text not null default 'other' check (purpose in ('staff_food', 'chef_table', 'event', 'bar', 'other')),
  active      boolean not null default true,
  sort        integer not null default 0 check (sort between -100000 and 100000),
  created_at  timestamptz not null default now()
);
create index stock_places_store_idx on public.stock_places (store_id);
alter table public.stock_places enable row level security;
create policy stock_places_read on public.stock_places for select to authenticated using (public.can_view_stock(store_id));
create policy stock_places_write on public.stock_places for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
revoke all on public.stock_places from anon, authenticated;
grant select, insert, update on public.stock_places to authenticated;

-- what a place holds of an item; written only by the move trigger
create table public.stock_place_items (
  place_id  uuid not null references public.stock_places (id) on delete cascade,
  item_id   uuid not null references public.stock_items (id) on delete cascade,
  org_id    uuid not null references public.orgs (id) on delete cascade,
  store_id  uuid not null references public.stores (id) on delete cascade,
  quantity  bigint not null default 0,
  par_level bigint check (par_level is null or par_level between 0 and 1000000000),
  primary key (place_id, item_id)
);
create index stock_place_items_store_idx on public.stock_place_items (store_id);
alter table public.stock_place_items enable row level security;
create policy stock_place_items_read on public.stock_place_items for select to authenticated using (public.can_view_stock(store_id));
revoke all on public.stock_place_items from anon, authenticated;
grant select on public.stock_place_items to authenticated;

create or replace function public.stock_place_items_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.quantity is distinct from old.quantity and coalesce(current_setting('bestie.stock', true), '') <> 'on' then
    raise exception 'the quantity changes only through stock moves' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger stock_place_items_guard_trg before update on public.stock_place_items for each row execute function public.stock_place_items_guard();

-- par level of a place item (the only thing a person writes there)
create or replace function public.set_place_par(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare pl public.stock_places%rowtype; it public.stock_items%rowtype; v_par bigint;
begin
  select * into pl from public.stock_places where id = (p ->> 'place_id')::uuid;
  select * into it from public.stock_items where id = (p ->> 'item_id')::uuid and deleted_at is null;
  if pl.id is null or it.id is null or it.store_id <> pl.store_id or not public.can_manage_stock(pl.store_id) then
    raise exception 'par levels need stock.manage in this shop' using errcode = '42501';
  end if;
  v_par := case when coalesce(p ->> 'par_level', '') ~ '^[0-9]{1,10}$' then (p ->> 'par_level')::bigint end;
  insert into public.stock_place_items (place_id, item_id, org_id, store_id, par_level) values (pl.id, it.id, pl.org_id, pl.store_id, v_par)
  on conflict (place_id, item_id) do update set par_level = excluded.par_level;
end $$;
revoke all on function public.set_place_par(jsonb) from public, anon;
grant execute on function public.set_place_par(jsonb) to authenticated, service_role;

-- ── item settings: acceptable count difference, par / max, shelf-life class ────
create table public.stock_shelf_classes (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.orgs (id) on delete cascade,
  store_id         uuid not null references public.stores (id) on delete cascade,
  name             jsonb not null check (jsonb_typeof(name) = 'object' and length(btrim(coalesce(name ->> 'th', ''))) between 1 and 60
                                         and length(coalesce(name ->> 'en', '')) <= 60),
  days             integer check (days is null or days between 1 and 3650),     -- null: use the date printed on the pack
  warn_days        integer not null default 2 check (warn_days between 0 and 365),
  max_extend_days  integer not null default 0 check (max_extend_days between 0 and 365), -- freezing / re-labelling ceiling; 0 = never
  sort             integer not null default 0 check (sort between -100000 and 100000),
  created_at       timestamptz not null default now()
);
create index stock_shelf_classes_store_idx on public.stock_shelf_classes (store_id);
alter table public.stock_shelf_classes enable row level security;
create policy stock_shelf_classes_read on public.stock_shelf_classes for select to authenticated using (public.can_view_stock(store_id));
create policy stock_shelf_classes_write on public.stock_shelf_classes for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
revoke all on public.stock_shelf_classes from anon, authenticated;
grant select, insert, update, delete on public.stock_shelf_classes to authenticated;

alter table public.stock_items
  add column count_tolerance_bps integer check (count_tolerance_bps is null or count_tolerance_bps between 0 and 10000),
  add column par_level bigint check (par_level is null or par_level between 0 and 1000000000),
  add column max_level bigint check (max_level is null or max_level between 0 and 1000000000),
  add column tare_g integer check (tare_g is null or tare_g between 1 and 100000),
  add column shelf_class_id uuid references public.stock_shelf_classes (id) on delete set null;

-- the usual classes (owner's whiteboard): fresh 7 days, chilled 30 days (editable), packaged (printed date), half a year, a year; nothing when the shop has some
create or replace function public.seed_shelf_classes(p_store uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype;
begin
  select * into s from public.stores where id = p_store and deleted_at is null;
  if not found or not public.can_manage_stock(s.id) then raise exception 'shelf-life classes need stock.manage in this shop' using errcode = '42501'; end if;
  if exists (select 1 from public.stock_shelf_classes where store_id = s.id) then return 0; end if;
  insert into public.stock_shelf_classes (org_id, store_id, name, days, warn_days, max_extend_days, sort) values
    (s.org_id, s.id, '{"th":"ของสด 7 วัน","en":"Fresh, 7 days"}', 7, 2, 0, 1),
    -- the second line of the team's whiteboard was unreadable: a chilled class the shop renames / re-times on the Expiry tab
    (s.org_id, s.id, '{"th":"ของแช่เย็น 30 วัน","en":"Chilled, 30 days"}', 30, 5, 0, 2),
    (s.org_id, s.id, '{"th":"ของบรรจุหีบห่อ (ตามวันที่บนห่อ)","en":"Packaged (date on the pack)"}', null, 7, 0, 3),
    (s.org_id, s.id, '{"th":"ครึ่งปี (6 เดือน)","en":"Half a year (6 months)"}', 180, 30, 0, 4),
    (s.org_id, s.id, '{"th":"หนึ่งปี (12 เดือน)","en":"A year (12 months)"}', 365, 30, 0, 5);
  return 5;
end $$;
revoke all on function public.seed_shelf_classes(uuid) from public, anon;
grant execute on function public.seed_shelf_classes(uuid) to authenticated, service_role;

-- ── moves and lots learn the place and a chosen lot ───────────────────────────
alter table public.stock_moves
  add column place_id uuid references public.stock_places (id),
  add column lot_id uuid references public.stock_lots (id),
  add column requisition_id uuid,
  add column count_id uuid;
alter table public.stock_moves drop constraint stock_moves_kind_check;
alter table public.stock_moves add constraint stock_moves_kind_check
  check (kind in ('receive', 'waste', 'adjust', 'count', 'sale', 'transfer_out', 'transfer_in', 'transfer_back', 'return', 'production', 'production_use',
                  'issue', 'issue_in', 'issue_return', 'issue_return_in', 'use'));
create index stock_moves_place_idx on public.stock_moves (place_id, item_id) where place_id is not null;

alter table public.stock_lots add column place_id uuid references public.stock_places (id);
alter table public.stock_lots drop constraint stock_lots_source_check;
alter table public.stock_lots add constraint stock_lots_source_check
  check (source in ('opening', 'receive', 'transfer_in', 'transfer_back', 'return', 'adjust', 'count', 'production', 'issue_in', 'issue_return_in'));
create index stock_lots_place_idx on public.stock_lots (item_id, place_id) where qty_left > 0;

-- a goods in with no date: received + the item's class days (Bangkok day)
create or replace function public.stock_moves_default_expiry() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_days integer;
begin
  if new.qty_delta > 0 and new.expires_on is null and new.kind in ('receive', 'transfer_in', 'production') then
    select c.days into v_days from public.stock_items i join public.stock_shelf_classes c on c.id = i.shelf_class_id where i.id = new.item_id;
    if v_days is not null then new.expires_on := (now() at time zone 'Asia/Bangkok')::date + v_days; end if;
  end if;
  return new;
end $$;
create trigger stock_moves_default_expiry_trg before insert on public.stock_moves for each row execute function public.stock_moves_default_expiry();

-- a simple prep at a place explodes AT THAT PLACE (re-created from 99 with place_id carried)
create or replace function public.stock_moves_simple_prep() returns trigger
language plpgsql security definer set search_path = '' as $$
declare e record;
begin
  if not exists (select 1 from public.stock_items where id = new.item_id and kind = 'prep' and prep_mode = 'simple') then return new; end if;
  if new.kind not in ('sale', 'return', 'production_use', 'use') then
    raise exception 'a prep item made to order has no stock of its own: record its ingredients' using errcode = '22023';
  end if;
  for e in select x.item_id, round(x.qty)::bigint as q from public.stock_explode(new.item_id, abs(new.qty_delta)) x loop
    if e.q > 0 then
      insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, order_id, note, created_by, production_id, place_id)
      values (new.org_id, new.store_id, e.item_id, new.kind, sign(new.qty_delta)::bigint * e.q, new.order_id, new.note, new.created_by, new.production_id, new.place_id);
    end if;
  end loop;
  return null;
end $$;

-- ── every move keeps the quantity, the lots and the cost of what it used (re-created from 98: places and a chosen lot) ──
create or replace function public.stock_moves_apply() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  it public.stock_items%rowtype;
  v_before bigint;
  v_prev_cost bigint;
  v_need bigint;
  v_take bigint;
  lot record;
  u uuid;
  v_unit_th text;
  v_unit_en text;
  v_div numeric;
begin
  select * into it from public.stock_items where id = new.item_id for update;
  v_prev_cost := it.cost_per_1000;
  if new.place_id is null then
    v_before := it.quantity;
  else
    insert into public.stock_place_items (place_id, item_id, org_id, store_id) values (new.place_id, new.item_id, new.org_id, new.store_id)
    on conflict (place_id, item_id) do nothing;
    select quantity into v_before from public.stock_place_items where place_id = new.place_id and item_id = new.item_id for update;
  end if;
  perform set_config('bestie.stock', 'on', true);
  if new.qty_delta > 0 then
    -- an inflow is a lot of its place; it first fills a shortfall (that part was already costed at the latest price)
    insert into public.stock_lots (org_id, store_id, item_id, move_id, source, received_at, qty_in, qty_left, cost_per_1000, expires_on, code, pack_id, supplier_id, place_id)
    values (new.org_id, new.store_id, new.item_id, new.id,
            case when new.kind in ('receive', 'transfer_in', 'transfer_back', 'return', 'adjust', 'count', 'production', 'issue_in', 'issue_return_in') then new.kind else 'adjust' end,
            new.created_at, new.qty_delta, greatest(0, new.qty_delta - greatest(0, -v_before)),
            coalesce(new.cost_per_1000, it.cost_per_1000), new.expires_on, new.lot_code, new.pack_id, new.supplier_id, new.place_id);
  else
    -- an outflow takes the chosen lot first (a near-expiry waste), then the oldest lots of its place
    v_need := -new.qty_delta;
    for lot in select l.id, l.qty_left, l.cost_per_1000 from public.stock_lots l
                where l.item_id = new.item_id and l.place_id is not distinct from new.place_id and l.qty_left > 0
                order by (l.id = new.lot_id) desc nulls last, l.received_at, l.id for update loop
      exit when v_need <= 0;
      v_take := least(v_need, lot.qty_left);
      update public.stock_lots set qty_left = qty_left - v_take where id = lot.id;
      insert into public.stock_lot_uses (org_id, store_id, item_id, move_id, lot_id, qty, cost_per_1000)
      values (new.org_id, new.store_id, new.item_id, new.id, lot.id, v_take, lot.cost_per_1000);
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then
      insert into public.stock_lot_uses (org_id, store_id, item_id, move_id, lot_id, qty, cost_per_1000)
      values (new.org_id, new.store_id, new.item_id, new.id, null, v_need, it.cost_per_1000);
    end if;
  end if;
  if new.place_id is not null then
    update public.stock_place_items set quantity = quantity + new.qty_delta where place_id = new.place_id and item_id = new.item_id;
    perform set_config('bestie.stock', '', true);
    return null;                                                    -- a place's moves never change the main store or its alerts
  end if;
  update public.stock_items set quantity = quantity + new.qty_delta,
         cost_per_1000 = case when new.kind in ('receive', 'transfer_in') and new.cost_per_1000 is not null then new.cost_per_1000 else cost_per_1000 end
   where id = new.item_id returning * into it;
  perform set_config('bestie.stock', '', true);

  -- the price went up by more than the item's alert level: tell the managers once per item per day
  if new.kind = 'receive' and new.cost_per_1000 is not null and v_prev_cost > 0 and it.price_alert_bps > 0
     and new.cost_per_1000 * 10000 > v_prev_cost * (10000 + it.price_alert_bps) then
    v_unit_th := case it.unit when 'g' then 'กก.' when 'ml' then 'ลิตร' else 'ชิ้น' end;
    v_unit_en := case it.unit when 'g' then 'kg' when 'ml' then 'litre' else 'piece' end;
    v_div := case it.unit when 'pcs' then 100000 else 100 end;
    for u in select distinct s.user_id from public.staff s join public.roles r on r.id = s.role_id
              where s.org_id = it.org_id and s.active and s.user_id is not null and (s.store_id is null or s.store_id = it.store_id)
                and (r.built_in in ('owner', 'manager') or 'stock.manage' = any (r.permissions)) loop
      perform public.notify_user(jsonb_build_object('user_id', u, 'org_id', it.org_id, 'kind', 'stock.price_rise', 'href', '/stock',
        'dedupe', 'pricerise:' || it.id || ':' || ((now() at time zone 'Asia/Bangkok')::date),
        'title', jsonb_build_object('th', 'ราคาขึ้น: ' || (it.name ->> 'th'), 'en', 'Price up: ' || coalesce(it.name ->> 'en', it.name ->> 'th')),
        'body', jsonb_build_object(
          'th', 'จาก ' || to_char(v_prev_cost / v_div, 'FM999,999,990.00') || ' เป็น ' || to_char(new.cost_per_1000 / v_div, 'FM999,999,990.00')
                || ' บาทต่อ' || v_unit_th || ' (+' || round((new.cost_per_1000 - v_prev_cost) * 100.0 / v_prev_cost, 1) || '%)',
          'en', 'From ' || to_char(v_prev_cost / v_div, 'FM999,999,990.00') || ' to ' || to_char(new.cost_per_1000 / v_div, 'FM999,999,990.00')
                || ' baht per ' || v_unit_en || ' (+' || round((new.cost_per_1000 - v_prev_cost) * 100.0 / v_prev_cost, 1) || '%)')));
    end loop;
  end if;

  -- low stock: told once per item per day, when it falls to the level
  if new.qty_delta < 0 and it.low_at > 0 and it.quantity <= it.low_at and it.quantity - new.qty_delta > it.low_at then
    for u in select distinct s.user_id from public.staff s join public.roles r on r.id = s.role_id
              where s.org_id = it.org_id and s.active and s.user_id is not null and (s.store_id is null or s.store_id = it.store_id)
                and (r.built_in in ('owner', 'manager') or 'stock.manage' = any (r.permissions)) loop
      perform public.notify_user(jsonb_build_object('user_id', u, 'org_id', it.org_id, 'kind', 'stock.low', 'href', '/stock',
        'dedupe', 'stocklow:' || it.id || ':' || ((now() at time zone 'Asia/Bangkok')::date),
        'title', jsonb_build_object('th', 'สต็อกใกล้หมด: ' || (it.name ->> 'th'), 'en', 'Low stock: ' || coalesce(it.name ->> 'en', it.name ->> 'th')),
        'body', jsonb_build_object('th', 'เหลือต่ำกว่าระดับที่ตั้งไว้ ควรสั่งเพิ่ม', 'en', 'Below the level you set. Time to reorder.')));
    end loop;
  end if;
  return null;
end $$;

-- the plate cost reads the MAIN store's lots (what the kitchen cooks from): stock_unit_cost_d of 99, patched in place
do $mig$
declare src text; dst text;
begin
  select pg_get_functiondef('public.stock_unit_cost_d(uuid, integer)'::regprocedure) into src;
  dst := replace(src, 'from public.stock_lots l where l.item_id = p_item and l.qty_left > 0',
                      'from public.stock_lots l where l.item_id = p_item and l.place_id is null and l.qty_left > 0');
  if dst = src then raise exception 'migration 100: stock_unit_cost_d not changed'; end if;
  execute dst;
end $mig$;

-- what a move cost (an outflow: the lots it used; an inflow: its own cost)
create or replace function public.stock_move_value(p_move uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce((select round(sum(u.qty * u.cost_per_1000)::numeric / 1000) from public.stock_lot_uses u where u.move_id = p_move),
                  (select (l.qty_in * l.cost_per_1000 + 500) / 1000 from public.stock_lots l where l.move_id = p_move), 0)::bigint
$$;
revoke all on function public.stock_move_value(uuid) from public, anon;
grant execute on function public.stock_move_value(uuid) to authenticated, service_role;

-- ── requisitions ───────────────────────────────────────────────────────────────
alter table public.service_doc_counters drop constraint service_doc_counters_kind_check;
alter table public.service_doc_counters add constraint service_doc_counters_kind_check check (kind in ('DP', 'NF', 'TI', 'RQ'));

create table public.stock_requisitions (
  id          uuid primary key,
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  place_id    uuid not null references public.stock_places (id),
  direction   text not null check (direction in ('issue', 'return')),
  number      text not null,
  value       bigint not null default 0,
  note        text check (note is null or length(note) <= 200),
  created_by  uuid references public.staff (id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (store_id, number)
);
create table public.stock_requisition_lines (
  requisition_id uuid not null references public.stock_requisitions (id) on delete cascade,
  item_id        uuid not null references public.stock_items (id),
  store_id       uuid not null references public.stores (id) on delete cascade,
  quantity       bigint not null check (quantity between 1 and 1000000000),
  value          bigint not null,
  primary key (requisition_id, item_id)
);
alter table public.stock_requisitions enable row level security;
alter table public.stock_requisition_lines enable row level security;
create policy stock_requisitions_read on public.stock_requisitions for select to authenticated using (public.can_view_stock(store_id));
create policy stock_requisition_lines_read on public.stock_requisition_lines for select to authenticated using (public.can_view_stock(store_id));
revoke all on public.stock_requisitions, public.stock_requisition_lines from anon, authenticated;
grant select on public.stock_requisitions, public.stock_requisition_lines to authenticated;

create or replace function public.history_frozen() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if;
  raise exception 'stock history cannot be changed' using errcode = '23514';
end $$;
-- a header's totals are written once by its own function (under the flag); nothing else changes
create or replace function public.stock_header_frozen() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if;
  if tg_op = 'UPDATE' and coalesce(current_setting('bestie.history', true), '') = 'on' and new.id = old.id and new.store_id = old.store_id
     and new.created_at = old.created_at then
    return new;
  end if;
  raise exception 'stock history cannot be changed' using errcode = '23514';
end $$;
create trigger stock_requisitions_frozen before update or delete on public.stock_requisitions for each row execute function public.stock_header_frozen();
create trigger stock_requisition_lines_frozen before update or delete on public.stock_requisition_lines for each row execute function public.history_frozen();

-- p = { client_id, place_id, direction: issue | return, note?, lines: [{ item_id, quantity }] } → { id, number, value }   (stock.manage)
-- issue: out of the main store into the place; return: out of the place back into the main store. Never more than the giver holds.
-- The receiver gets what the giver's lots cost (FIFO), with the earliest expiry among them.
create or replace function public.stock_requisition(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  pl public.stock_places%rowtype;
  it public.stock_items%rowtype;
  v_id uuid := coalesce(nullif(p ->> 'client_id', '')::uuid, gen_random_uuid());
  v_dir text := p ->> 'direction';
  v_staff uuid;
  v_no text;
  ln jsonb;
  v_qty bigint;
  v_have bigint;
  v_out uuid;
  v_val bigint;
  v_cost bigint;
  v_exp date;
  v_total bigint := 0;
  v_n integer := 0;
begin
  if exists (select 1 from public.stock_requisitions where id = v_id) then
    return (select jsonb_build_object('id', r.id, 'number', r.number, 'value', r.value) from public.stock_requisitions r where r.id = v_id);
  end if;
  select * into pl from public.stock_places where id = (p ->> 'place_id')::uuid;
  if not found or not public.can_manage_stock(pl.store_id) then raise exception 'requisitions need stock.manage in this shop' using errcode = '42501'; end if;
  if not pl.active then raise exception 'this place is switched off' using errcode = '55000'; end if;
  if v_dir is null or v_dir not in ('issue', 'return') then raise exception 'direction is issue or return' using errcode = '22023'; end if;
  if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') = 0 or jsonb_array_length(p -> 'lines') > 200 then
    raise exception 'a requisition has 1 to 200 lines' using errcode = '22023';
  end if;
  select s.id into v_staff from public.staff s where s.org_id = pl.org_id and s.user_id = auth.uid() and s.active limit 1;
  v_no := public.next_service_doc(pl.store_id, 'RQ');
  insert into public.stock_requisitions (id, org_id, store_id, place_id, direction, number, note, created_by)
  values (v_id, pl.org_id, pl.store_id, pl.id, v_dir, v_no, left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), v_staff);
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    select * into it from public.stock_items where id = (ln ->> 'item_id')::uuid and deleted_at is null;
    if not found or it.store_id <> pl.store_id then raise exception 'an item of another shop' using errcode = '22023'; end if;
    if it.kind = 'prep' and it.prep_mode = 'simple' then raise exception 'a prep made to order has no stock to issue' using errcode = '22023'; end if;
    if coalesce(ln ->> 'quantity', '') !~ '^[0-9]{1,10}$' or (ln ->> 'quantity')::bigint < 1 then raise exception 'quantities are whole numbers above 0' using errcode = '22023'; end if;
    v_qty := (ln ->> 'quantity')::bigint;
    v_have := case when v_dir = 'issue' then it.quantity
                   else coalesce((select quantity from public.stock_place_items where place_id = pl.id and item_id = it.id), 0) end;
    if v_qty > v_have then raise exception 'more than is there: % holds %', it.name ->> 'th', v_have using errcode = '22023'; end if;
    v_out := gen_random_uuid();
    insert into public.stock_moves (id, org_id, store_id, item_id, kind, qty_delta, created_by, place_id, requisition_id, note)
    values (v_out, pl.org_id, pl.store_id, it.id, case v_dir when 'issue' then 'issue' else 'issue_return' end, -v_qty, v_staff,
            case v_dir when 'issue' then null else pl.id end, v_id, v_no);
    v_val := public.stock_move_value(v_out);
    select round(sum(u.qty * u.cost_per_1000)::numeric / sum(u.qty)) into v_cost from public.stock_lot_uses u where u.move_id = v_out;
    select min(l.expires_on) into v_exp from public.stock_lot_uses u join public.stock_lots l on l.id = u.lot_id where u.move_id = v_out;
    insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000, created_by, place_id, requisition_id, note, expires_on)
    values (pl.org_id, pl.store_id, it.id, case v_dir when 'issue' then 'issue_in' else 'issue_return_in' end, v_qty,
            v_cost, v_staff, case v_dir when 'issue' then pl.id else null end, v_id, v_no, v_exp);
    insert into public.stock_requisition_lines (requisition_id, item_id, store_id, quantity, value) values (v_id, it.id, pl.store_id, v_qty, v_val);
    v_total := v_total + v_val;
    v_n := v_n + 1;
  end loop;
  perform set_config('bestie.history', 'on', true);
  update public.stock_requisitions set value = v_total where id = v_id;
  perform set_config('bestie.history', '', true);
  return jsonb_build_object('id', v_id, 'number', v_no, 'value', v_total, 'lines', v_n);
end $$;
revoke all on function public.stock_requisition(jsonb) from public, anon;
grant execute on function public.stock_requisition(jsonb) to authenticated, service_role;
-- a place's own moves: use (staff meal, Chef's Table), waste, count (the figure counted)
-- p = { place_id, item_id, kind: use | waste | count, quantity, reason?, note?, lot_id? } → { move_id, delta, on_hand }   (stock.manage)
create or replace function public.stock_place_move(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare pl public.stock_places%rowtype; it public.stock_items%rowtype; v_kind text := p ->> 'kind'; v_qty bigint; v_have bigint; v_delta bigint; v_staff uuid; v_id uuid := gen_random_uuid();
begin
  select * into pl from public.stock_places where id = (p ->> 'place_id')::uuid;
  select * into it from public.stock_items where id = (p ->> 'item_id')::uuid and deleted_at is null;
  if pl.id is null or it.id is null or it.store_id <> pl.store_id or not public.can_manage_stock(pl.store_id) then
    raise exception 'stock moves need stock.manage in this shop' using errcode = '42501';
  end if;
  if v_kind is null or v_kind not in ('use', 'waste', 'count') then raise exception 'unknown kind' using errcode = '22023'; end if;
  if coalesce(p ->> 'quantity', '') !~ '^[0-9]{1,10}$' then raise exception 'the quantity must be a whole number' using errcode = '22023'; end if;
  v_qty := (p ->> 'quantity')::bigint;
  v_have := coalesce((select quantity from public.stock_place_items where place_id = pl.id and item_id = it.id), 0);
  v_delta := case v_kind when 'count' then v_qty - v_have else -v_qty end;
  if v_delta = 0 then return jsonb_build_object('move_id', null, 'delta', 0, 'on_hand', v_have); end if;
  if v_kind <> 'count' and v_qty = 0 then raise exception 'more than nothing' using errcode = '22023'; end if;
  select s.id into v_staff from public.staff s where s.org_id = pl.org_id and s.user_id = auth.uid() and s.active limit 1;
  insert into public.stock_moves (id, org_id, store_id, item_id, kind, qty_delta, note, created_by, place_id, lot_id, reason)
  values (v_id, pl.org_id, pl.store_id, it.id, v_kind, v_delta, left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), v_staff, pl.id,
          nullif(p ->> 'lot_id', '')::uuid,
          case when v_kind = 'waste' and (p ->> 'reason') in ('expired', 'damaged', 'overproduced', 'spilled', 'returned', 'other') then p ->> 'reason' end);
  return jsonb_build_object('move_id', v_id, 'delta', v_delta, 'on_hand', v_have + v_delta);
end $$;
revoke all on function public.stock_place_move(jsonb) from public, anon;
grant execute on function public.stock_place_move(jsonb) to authenticated, service_role;

-- ── count plans and count sessions ─────────────────────────────────────────────
create table public.stock_count_plans (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  place_id    uuid references public.stock_places (id) on delete cascade,     -- null: the main store
  name        text not null check (length(btrim(name)) between 1 and 60),
  frequency   text not null check (frequency in ('daily', 'weekly', 'monthly')),
  weekday     integer check (weekday is null or weekday between 1 and 7),       -- ISO, for weekly
  month_day   integer check (month_day is null or month_day between 1 and 28), -- for monthly
  item_ids    uuid[] not null default '{}',                                     -- empty: every active item of the place
  blind       boolean not null default false,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  check ((frequency = 'weekly') = (weekday is not null) and (frequency = 'monthly') = (month_day is not null))
);
create index stock_count_plans_store_idx on public.stock_count_plans (store_id);
alter table public.stock_count_plans enable row level security;
create policy stock_count_plans_read on public.stock_count_plans for select to authenticated using (public.can_view_stock(store_id));
create policy stock_count_plans_write on public.stock_count_plans for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
revoke all on public.stock_count_plans from anon, authenticated;
grant select, insert, update, delete on public.stock_count_plans to authenticated;

create table public.stock_counts (
  id          uuid primary key,
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  place_id    uuid references public.stock_places (id),
  plan_id     uuid references public.stock_count_plans (id) on delete set null,
  lines       integer not null,
  diff_value  bigint not null,                    -- what the differences were worth (+ found, − missing)
  over_count  integer not null,                   -- lines outside the acceptable difference
  note        text check (note is null or length(note) <= 200),
  counted_by  uuid references public.staff (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index stock_counts_store_idx on public.stock_counts (store_id, created_at desc);
create table public.stock_count_lines (
  count_id    uuid not null references public.stock_counts (id) on delete cascade,
  item_id     uuid not null references public.stock_items (id),
  store_id    uuid not null references public.stores (id) on delete cascade,
  expected    bigint not null,
  counted     bigint not null check (counted between 0 and 1000000000),
  diff        bigint not null,
  diff_value  bigint not null,
  over        boolean not null,
  breakdown   jsonb check (breakdown is null or (jsonb_typeof(breakdown) = 'object' and length(breakdown::text) <= 500)),
  reason      text check (reason is null or length(reason) <= 120),
  primary key (count_id, item_id)
);
alter table public.stock_counts enable row level security;
alter table public.stock_count_lines enable row level security;
create policy stock_counts_read on public.stock_counts for select to authenticated using (public.can_view_stock(store_id));
create policy stock_count_lines_read on public.stock_count_lines for select to authenticated using (public.can_view_stock(store_id));
revoke all on public.stock_counts, public.stock_count_lines from anon, authenticated;
grant select on public.stock_counts, public.stock_count_lines to authenticated;
create trigger stock_counts_frozen before update or delete on public.stock_counts for each row execute function public.stock_header_frozen();
create trigger stock_count_lines_frozen before update or delete on public.stock_count_lines for each row execute function public.history_frozen();

-- is a difference outside the item's acceptable difference? (null tolerance = never; nothing expected = any difference counts)
create or replace function public.count_over(p_expected bigint, p_counted bigint, p_bps integer) returns boolean
language sql immutable set search_path = '' as $$
  select case when p_bps is null or p_counted = p_expected then false
              when p_expected <= 0 then true
              else abs(p_counted - p_expected) * 10000 > p_expected * p_bps end
$$;

-- p = { client_id, store_id, place_id?, plan_id?, note?, lines: [{ item_id, counted, breakdown?, reason? }] }
--   → { id, lines, diff_value, over_count }   (stock.manage)
-- One transaction: each line's difference to what the system holds is booked as a `count` move; a line outside its acceptable
-- difference must carry a reason (the person looked again and explains). Lines that match are kept as proof of the count.
create or replace function public.stock_count_submit(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.stores%rowtype;
  pl public.stock_places%rowtype;
  it public.stock_items%rowtype;
  v_id uuid := coalesce(nullif(p ->> 'client_id', '')::uuid, gen_random_uuid());
  v_staff uuid;
  ln jsonb;
  v_counted bigint;
  v_expected bigint;
  v_diff bigint;
  v_val bigint;
  v_over boolean;
  v_move uuid;
  v_reason text;
  v_total bigint := 0;
  v_n integer := 0;
  v_overs integer := 0;
begin
  if exists (select 1 from public.stock_counts where id = v_id) then
    return (select jsonb_build_object('id', c.id, 'lines', c.lines, 'diff_value', c.diff_value, 'over_count', c.over_count) from public.stock_counts c where c.id = v_id);
  end if;
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_stock(s.id) then raise exception 'counting needs stock.manage in this shop' using errcode = '42501'; end if;
  if nullif(p ->> 'place_id', '') is not null then
    select * into pl from public.stock_places where id = (p ->> 'place_id')::uuid and store_id = s.id;
    if not found then raise exception 'a place of another shop' using errcode = '22023'; end if;
  end if;
  if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') = 0 or jsonb_array_length(p -> 'lines') > 1000 then
    raise exception 'a count has 1 to 1,000 lines' using errcode = '22023';
  end if;
  select st.id into v_staff from public.staff st where st.org_id = s.org_id and st.user_id = auth.uid() and st.active limit 1;
  insert into public.stock_counts (id, org_id, store_id, place_id, plan_id, lines, diff_value, over_count, note, counted_by)
  values (v_id, s.org_id, s.id, pl.id,
          (select id from public.stock_count_plans where id = nullif(p ->> 'plan_id', '')::uuid and store_id = s.id),
          0, 0, 0, left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), v_staff);
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    select * into it from public.stock_items where id = (ln ->> 'item_id')::uuid and deleted_at is null for update;
    if not found or it.store_id <> s.id then raise exception 'an item of another shop' using errcode = '22023'; end if;
    if it.kind = 'prep' and it.prep_mode = 'simple' then raise exception 'a prep made to order has no stock to count' using errcode = '22023'; end if;
    if coalesce(ln ->> 'counted', '') !~ '^[0-9]{1,10}$' then raise exception 'counts are whole numbers' using errcode = '22023'; end if;
    v_counted := (ln ->> 'counted')::bigint;
    v_expected := case when pl.id is null then it.quantity
                       else coalesce((select quantity from public.stock_place_items where place_id = pl.id and item_id = it.id), 0) end;
    v_diff := v_counted - v_expected;
    v_over := public.count_over(v_expected, v_counted, it.count_tolerance_bps);
    v_reason := left(nullif(btrim(coalesce(ln ->> 'reason', '')), ''), 120);
    if v_over and v_reason is null then
      raise exception 'count outside the acceptable difference: %', it.name ->> 'th' using errcode = '22023', hint = 'needs_reason';
    end if;
    v_val := 0;
    if v_diff <> 0 then
      v_move := gen_random_uuid();
      insert into public.stock_moves (id, org_id, store_id, item_id, kind, qty_delta, note, created_by, place_id, count_id)
      values (v_move, s.org_id, s.id, it.id, 'count', v_diff, coalesce(v_reason, 'count'), v_staff, pl.id, v_id);
      v_val := case when v_diff > 0 then public.stock_move_value(v_move) else -public.stock_move_value(v_move) end;
    end if;
    insert into public.stock_count_lines (count_id, item_id, store_id, expected, counted, diff, diff_value, over, breakdown, reason)
    values (v_id, it.id, s.id, v_expected, v_counted, v_diff, v_val, v_over,
            case when jsonb_typeof(ln -> 'breakdown') = 'object' then ln -> 'breakdown' end, v_reason);
    v_total := v_total + v_val;
    v_n := v_n + 1;
    if v_over then v_overs := v_overs + 1; end if;
  end loop;
  perform set_config('bestie.history', 'on', true);
  update public.stock_counts set lines = v_n, diff_value = v_total, over_count = v_overs where id = v_id;
  perform set_config('bestie.history', '', true);
  return jsonb_build_object('id', v_id, 'lines', v_n, 'diff_value', v_total, 'over_count', v_overs);
end $$;
revoke all on function public.stock_count_submit(jsonb) from public, anon;
grant execute on function public.stock_count_submit(jsonb) to authenticated, service_role;

-- ── lot actions near the expiry ────────────────────────────────────────────────
create table public.stock_lot_actions (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.orgs (id) on delete cascade,
  store_id        uuid not null references public.stores (id) on delete cascade,
  lot_id          uuid not null references public.stock_lots (id) on delete cascade,
  action          text not null check (action in ('use_first', 'promote', 'transform', 'freeze', 'extend', 'waste')),
  old_expires_on  date,
  new_expires_on  date,
  quantity        bigint,
  note            text check (note is null or length(note) <= 200),
  created_by      uuid references public.staff (id) on delete set null,
  created_at      timestamptz not null default now()
);
create index stock_lot_actions_lot_idx on public.stock_lot_actions (lot_id, created_at desc);
alter table public.stock_lot_actions enable row level security;
create policy stock_lot_actions_read on public.stock_lot_actions for select to authenticated using (public.can_view_stock(store_id));
revoke all on public.stock_lot_actions from anon, authenticated;
grant select on public.stock_lot_actions to authenticated;
create trigger stock_lot_actions_frozen before update or delete on public.stock_lot_actions for each row execute function public.history_frozen();

-- p = { lot_id, action, note?, new_expires_on? (freeze / extend), quantity? (waste, default all that is left) } → { action_id, move_id? }   (stock.manage)
-- A date may be pushed only as far as the item's shelf-life class allows (`max_extend_days` after the current date; 0 = never).
create or replace function public.stock_lot_action(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  l public.stock_lots%rowtype;
  v_action text := p ->> 'action';
  v_staff uuid;
  v_new date;
  v_max integer;
  v_qty bigint;
  v_move uuid;
  v_id uuid;
begin
  select * into l from public.stock_lots where id = (p ->> 'lot_id')::uuid for update;
  if not found or not public.can_manage_stock(l.store_id) then raise exception 'lot actions need stock.manage in this shop' using errcode = '42501'; end if;
  if v_action is null or v_action not in ('use_first', 'promote', 'transform', 'freeze', 'extend', 'waste') then raise exception 'unknown action' using errcode = '22023'; end if;
  if l.qty_left = 0 then raise exception 'nothing of this lot is left' using errcode = '55000'; end if;
  select s.id into v_staff from public.staff s where s.org_id = l.org_id and s.user_id = auth.uid() and s.active limit 1;
  if v_action in ('freeze', 'extend') then
    v_new := nullif(p ->> 'new_expires_on', '')::date;
    select c.max_extend_days into v_max from public.stock_items i join public.stock_shelf_classes c on c.id = i.shelf_class_id where i.id = l.item_id;
    if v_new is null or l.expires_on is null then raise exception 'a new date for a lot that has one' using errcode = '22023'; end if;
    if coalesce(v_max, 0) = 0 or v_new > l.expires_on + v_max then
      raise exception 'beyond what the shelf-life class allows' using errcode = '22023', hint = 'extend_ceiling';
    end if;
    perform set_config('bestie.stock', 'on', true);
    update public.stock_lots set expires_on = v_new where id = l.id;
    perform set_config('bestie.stock', '', true);
  elsif v_action = 'waste' then
    v_qty := coalesce(nullif(p ->> 'quantity', '')::bigint, l.qty_left);
    if v_qty < 1 or v_qty > l.qty_left then raise exception 'from 1 to what is left of the lot' using errcode = '22023'; end if;
    v_move := gen_random_uuid();
    insert into public.stock_moves (id, org_id, store_id, item_id, kind, qty_delta, note, created_by, place_id, lot_id, reason)
    values (v_move, l.org_id, l.store_id, l.item_id, 'waste', -v_qty, left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), v_staff, l.place_id, l.id, 'expired');
  end if;
  insert into public.stock_lot_actions (org_id, store_id, lot_id, action, old_expires_on, new_expires_on, quantity, note, created_by)
  values (l.org_id, l.store_id, l.id, v_action, l.expires_on, v_new, v_qty, left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), v_staff)
  returning id into v_id;
  return jsonb_build_object('action_id', v_id, 'move_id', v_move);
end $$;
revoke all on function public.stock_lot_action(jsonb) from public, anon;
grant execute on function public.stock_lot_action(jsonb) to authenticated, service_role;

-- the lots guard now also accepts a new expiry date (only through stock_lot_action, under the flag)
create or replace function public.stock_lots_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then return old; end if;
    raise exception 'lots cannot be removed' using errcode = '23514';
  end if;
  if coalesce(current_setting('bestie.stock', true), '') <> 'on'
     or new.qty_left > old.qty_left
     or (new.qty_in, new.cost_per_1000, new.item_id, new.received_at, new.source, new.place_id) is distinct from
        (old.qty_in, old.cost_per_1000, old.item_id, old.received_at, old.source, old.place_id) then
    raise exception 'a lot changes only when stock moves' using errcode = '23514';
  end if;
  return new;
end $$;

-- p = { store_id, days? (default 7) } → [{ lot_id, item_id, name, unit, place_id, place_name, qty_left, value, expires_on, days_left, class_name, warn_days, last_action }]   (stock.view)
-- Lots with something left whose date is within max(days, the class's warning) or already passed, soonest first.
create or replace function public.stock_expiring(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_days integer := least(greatest(coalesce((p ->> 'days')::integer, 7), 0), 365); v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_view_stock(s.id) then raise exception 'stock.view needed in this shop' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'lot_id', l.id, 'item_id', i.id, 'name', i.name, 'unit', i.unit, 'place_id', l.place_id, 'place_name', pl.name,
      'qty_left', l.qty_left, 'value', (l.qty_left * l.cost_per_1000 + 500) / 1000, 'expires_on', l.expires_on,
      'days_left', l.expires_on - v_today, 'class_name', c.name, 'warn_days', coalesce(c.warn_days, 2),
      'can_extend', coalesce(c.max_extend_days, 0) > 0, 'max_expires_on', case when coalesce(c.max_extend_days, 0) > 0 then l.expires_on + c.max_extend_days end,
      'last_action', (select a.action from public.stock_lot_actions a where a.lot_id = l.id order by a.created_at desc limit 1)
    ) order by l.expires_on, i.name ->> 'th')
      from public.stock_lots l join public.stock_items i on i.id = l.item_id
      left join public.stock_shelf_classes c on c.id = i.shelf_class_id
      left join public.stock_places pl on pl.id = l.place_id
     where l.store_id = s.id and l.qty_left > 0 and l.expires_on is not null and i.deleted_at is null
       and l.expires_on <= v_today + greatest(v_days, coalesce(c.warn_days, 2))), '[]'::jsonb);
end $$;
revoke all on function public.stock_expiring(jsonb) from public, anon;
grant execute on function public.stock_expiring(jsonb) to authenticated, service_role;

-- ── reports ────────────────────────────────────────────────────────────────────
-- the value of what a place held at an instant (FIFO lots received before it minus what was used before it)
create or replace function public.stock_value_at(p_store uuid, p_place uuid, p_item uuid, p_at timestamptz) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(round(sum(greatest(0, l.qty_in - coalesce((select sum(u.qty) from public.stock_lot_uses u where u.lot_id = l.id and u.created_at < p_at), 0))
                      * l.cost_per_1000)::numeric / 1000), 0)::bigint
    from public.stock_lots l
   where l.store_id = p_store and l.item_id = p_item and l.place_id is not distinct from p_place and l.received_at < p_at
$$;

-- p = { store_id, month: 'YYYY-MM', place_id? } → { month, from, to, items: [{ item_id, name, unit, opening_qty, opening_value, in_qty, in_value,
--   sales_qty, sales_value, production_qty, production_value, issued_qty, issued_value, waste_qty, waste_value, other_out_qty, other_out_value,
--   count_qty, count_value, closing_qty, closing_value, usage_qty, usage_value }], totals }   (stock.view)
-- The team's whiteboard: brought forward, purchases of the month, issues of the month, closing balance, usage of the month.
create or replace function public.stock_month_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s public.stores%rowtype;
  v_place uuid := nullif(p ->> 'place_id', '')::uuid;
  v_month date;
  v_from timestamptz;
  v_to timestamptz;
  v jsonb;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_view_stock(s.id) then raise exception 'stock.view needed in this shop' using errcode = '42501'; end if;
  if coalesce(p ->> 'month', '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then raise exception 'month is YYYY-MM' using errcode = '22023'; end if;
  if v_place is not null and not exists (select 1 from public.stock_places where id = v_place and store_id = s.id) then raise exception 'a place of another shop' using errcode = '22023'; end if;
  v_month := (p ->> 'month' || '-01')::date;
  v_from := (v_month::timestamp) at time zone 'Asia/Bangkok';
  v_to := ((v_month + interval '1 month')::timestamp) at time zone 'Asia/Bangkok';
  with mv as (
    select m.item_id, m.kind, m.qty_delta, public.stock_move_value(m.id) as val
      from public.stock_moves m
     where m.store_id = s.id and m.place_id is not distinct from v_place and m.created_at >= v_from and m.created_at < v_to),
  agg as (
    select item_id,
      sum(qty_delta) filter (where kind in ('receive', 'transfer_in', 'production', 'issue_in', 'issue_return_in', 'return', 'transfer_back')) as in_q,
      sum(val) filter (where kind in ('receive', 'transfer_in', 'production', 'issue_in', 'issue_return_in', 'return', 'transfer_back')) as in_v,
      -sum(qty_delta) filter (where kind = 'sale') as sale_q, sum(val) filter (where kind = 'sale') as sale_v,
      -sum(qty_delta) filter (where kind in ('production_use', 'use')) as prod_q, sum(val) filter (where kind in ('production_use', 'use')) as prod_v,
      -sum(qty_delta) filter (where kind in ('issue', 'issue_return')) as iss_q, sum(val) filter (where kind in ('issue', 'issue_return')) as iss_v,
      -sum(qty_delta) filter (where kind = 'waste') as w_q, sum(val) filter (where kind = 'waste') as w_v,
      -sum(qty_delta) filter (where kind in ('transfer_out', 'adjust') and qty_delta < 0) as o_q,
      sum(val) filter (where kind in ('transfer_out', 'adjust') and qty_delta < 0) as o_v,
      sum(qty_delta) filter (where kind = 'count' or (kind = 'adjust' and qty_delta > 0)) as c_q,
      sum(case when qty_delta > 0 then val else -val end) filter (where kind = 'count' or (kind = 'adjust' and qty_delta > 0)) as c_v
    from mv group by item_id),
  items as (
    select i.id, i.name, i.unit,
      coalesce((select sum(m.qty_delta) from public.stock_moves m where m.item_id = i.id and m.place_id is not distinct from v_place and m.created_at < v_from), 0) as open_q,
      public.stock_value_at(s.id, v_place, i.id, v_from) as open_v,
      coalesce((select sum(m.qty_delta) from public.stock_moves m where m.item_id = i.id and m.place_id is not distinct from v_place and m.created_at < v_to), 0) as close_q,
      public.stock_value_at(s.id, v_place, i.id, v_to) as close_v
    from public.stock_items i
   where i.store_id = s.id and i.deleted_at is null and not (i.kind = 'prep' and i.prep_mode = 'simple'))
  select jsonb_build_object(
    'month', p ->> 'month', 'from', v_from, 'to', v_to, 'place_id', v_place,
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'item_id', it.id, 'name', it.name, 'unit', it.unit,
      'opening_qty', it.open_q, 'opening_value', it.open_v,
      'in_qty', coalesce(a.in_q, 0), 'in_value', coalesce(a.in_v, 0),
      'sales_qty', coalesce(a.sale_q, 0), 'sales_value', coalesce(a.sale_v, 0),
      'production_qty', coalesce(a.prod_q, 0), 'production_value', coalesce(a.prod_v, 0),
      'issued_qty', coalesce(a.iss_q, 0), 'issued_value', coalesce(a.iss_v, 0),
      'waste_qty', coalesce(a.w_q, 0), 'waste_value', coalesce(a.w_v, 0),
      'other_out_qty', coalesce(a.o_q, 0), 'other_out_value', coalesce(a.o_v, 0),
      'count_qty', coalesce(a.c_q, 0), 'count_value', coalesce(a.c_v, 0),
      'closing_qty', it.close_q, 'closing_value', it.close_v,
      'usage_qty', coalesce(a.sale_q, 0) + coalesce(a.prod_q, 0), 'usage_value', coalesce(a.sale_v, 0) + coalesce(a.prod_v, 0)
    ) order by it.name ->> 'th') filter (where it.open_q <> 0 or it.close_q <> 0 or a.item_id is not null), '[]'::jsonb),
    'totals', jsonb_build_object(
      'opening_value', coalesce(sum(it.open_v), 0), 'in_value', coalesce(sum(a.in_v), 0),
      'usage_value', coalesce(sum(coalesce(a.sale_v, 0) + coalesce(a.prod_v, 0)), 0), 'issued_value', coalesce(sum(a.iss_v), 0),
      'waste_value', coalesce(sum(a.w_v), 0), 'count_value', coalesce(sum(a.c_v), 0), 'closing_value', coalesce(sum(it.close_v), 0)))
  into v
  from items it left join agg a on a.item_id = it.id;
  return v;
end $$;
revoke all on function public.stock_month_report(jsonb) from public, anon;
grant execute on function public.stock_month_report(jsonb) to authenticated, service_role;

-- p = { store_id, from, to (Bangkok dates) } → [{ item_id, name, unit, used_qty, used_value, count_qty, count_value, waste_qty, waste_value, variance_bps }]   (stock.view)
-- Actual vs theoretical: what the sales and preps used is the theory; the count differences are what the shelf said instead.
-- variance_bps = count difference ÷ what was used (negative: missing).
create or replace function public.stock_variance_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_from date; v_to date;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_view_stock(s.id) then raise exception 'stock.view needed in this shop' using errcode = '42501'; end if;
  v_from := (p ->> 'from')::date; v_to := (p ->> 'to')::date;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 366 then raise exception 'a period of up to a year' using errcode = '22023'; end if;
  return coalesce((
    with mv as (
      select m.item_id, m.kind, m.qty_delta, public.stock_move_value(m.id) as val from public.stock_moves m
       where m.store_id = s.id and m.place_id is null and (m.created_at at time zone 'Asia/Bangkok')::date between v_from and v_to
         and m.kind in ('sale', 'production_use', 'count', 'waste')),
    agg as (
      select item_id,
        -sum(qty_delta) filter (where kind in ('sale', 'production_use')) as u_q, sum(val) filter (where kind in ('sale', 'production_use')) as u_v,
        sum(qty_delta) filter (where kind = 'count') as c_q, sum(case when qty_delta > 0 then val else -val end) filter (where kind = 'count') as c_v,
        -sum(qty_delta) filter (where kind = 'waste') as w_q, sum(val) filter (where kind = 'waste') as w_v
      from mv group by item_id)
    select jsonb_agg(jsonb_build_object(
      'item_id', i.id, 'name', i.name, 'unit', i.unit,
      'used_qty', coalesce(a.u_q, 0), 'used_value', coalesce(a.u_v, 0),
      'count_qty', coalesce(a.c_q, 0), 'count_value', coalesce(a.c_v, 0),
      'waste_qty', coalesce(a.w_q, 0), 'waste_value', coalesce(a.w_v, 0),
      'variance_bps', case when coalesce(a.u_q, 0) > 0 then round(coalesce(a.c_q, 0) * 10000.0 / a.u_q) end
    ) order by coalesce(a.c_v, 0), i.name ->> 'th')
      from agg a join public.stock_items i on i.id = a.item_id), '[]'::jsonb);
end $$;
revoke all on function public.stock_variance_report(jsonb) from public, anon;
grant execute on function public.stock_variance_report(jsonb) to authenticated, service_role;

-- p = { store_id } → [{ item_id, name, unit, on_hand, batch_qty, forecast, par, need, batches }]   (stock.view)
-- Tomorrow's batches for preps kept in batches: the forecast of what sales will use (the stock forecast, one day) + the par level
-- (or the low level) − what is on hand, in whole batches.
create or replace function public.prep_plan(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; fc jsonb;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_view_stock(s.id) then raise exception 'stock.view needed in this shop' using errcode = '42501'; end if;
  fc := public.stock_forecast_core(s.id, 1, 0);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'item_id', i.id, 'name', i.name, 'unit', i.unit, 'on_hand', i.quantity, 'batch_qty', i.batch_qty,
      'forecast', coalesce((f ->> 'forecast')::bigint, 0), 'par', coalesce(i.par_level, i.low_at),
      'need', greatest(0, coalesce((f ->> 'forecast')::bigint, 0) + coalesce(i.par_level, i.low_at) - i.quantity),
      'batches', ceil(greatest(0, coalesce((f ->> 'forecast')::bigint, 0) + coalesce(i.par_level, i.low_at) - i.quantity)::numeric / i.batch_qty)
    ) order by i.name ->> 'th')
      from public.stock_items i
      left join lateral (select x as f from jsonb_array_elements(fc) x where (x ->> 'item_id')::uuid = i.id limit 1) ff on true
     where i.store_id = s.id and i.deleted_at is null and i.active and i.kind = 'prep' and i.prep_mode = 'batch'), '[]'::jsonb);
end $$;
revoke all on function public.prep_plan(jsonb) from public, anon;
grant execute on function public.prep_plan(jsonb) to authenticated, service_role;

-- ── daily notices (06:00 tick): lots about to expire; on the 5th, last month's stock report is ready ──
create or replace function public.stock_daily_notices() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; u uuid; n integer := 0; v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  for r in
    select l.store_id, l.org_id, count(*) as lots, sum((l.qty_left * l.cost_per_1000 + 500) / 1000) as value
      from public.stock_lots l join public.stock_items i on i.id = l.item_id
      left join public.stock_shelf_classes c on c.id = i.shelf_class_id
     where l.qty_left > 0 and l.expires_on is not null and i.deleted_at is null and l.expires_on <= v_today + coalesce(c.warn_days, 2)
     group by l.store_id, l.org_id
  loop
    for u in select distinct st.user_id from public.staff st join public.roles ro on ro.id = st.role_id
              where st.org_id = r.org_id and st.active and st.user_id is not null and (st.store_id is null or st.store_id = r.store_id)
                and (ro.built_in in ('owner', 'manager') or 'stock.manage' = any (ro.permissions)) loop
      perform public.notify_user(jsonb_build_object('user_id', u, 'org_id', r.org_id, 'kind', 'stock.expiry', 'href', '/stock',
        'dedupe', 'stockexpiry:' || r.store_id || ':' || v_today,
        'title', jsonb_build_object('th', 'ของใกล้หมดอายุ ' || r.lots || ' ล็อต', 'en', r.lots || ' lots expire soon'),
        'body', jsonb_build_object('th', 'มูลค่าประมาณ ' || to_char(r.value / 100.0, 'FM999,999,990.00') || ' บาท ดูที่ คลัง → ใกล้หมดอายุ',
                                   'en', 'About ' || to_char(r.value / 100.0, 'FM999,999,990.00') || ' baht. See Stock → Expiry.')));
      n := n + 1;
    end loop;
  end loop;
  if extract(day from v_today) = 5 then
    for r in select distinct i.store_id, i.org_id from public.stock_items i where i.deleted_at is null loop
      for u in select distinct st.user_id from public.staff st join public.roles ro on ro.id = st.role_id
                where st.org_id = r.org_id and st.active and st.user_id is not null and (st.store_id is null or st.store_id = r.store_id)
                  and (ro.built_in in ('owner', 'manager') or 'stock.manage' = any (ro.permissions)) loop
        perform public.notify_user(jsonb_build_object('user_id', u, 'org_id', r.org_id, 'kind', 'stock.month', 'href', '/stock',
          'dedupe', 'stockmonth:' || r.store_id || ':' || to_char(v_today, 'YYYY-MM'),
          'title', jsonb_build_object('th', 'รายงานคลังประจำเดือน ' || to_char(v_today - 5, 'MM/YYYY') || ' พร้อมแล้ว',
                                      'en', 'Stock report for ' || to_char(v_today - 5, 'MM/YYYY') || ' is ready'),
          'body', jsonb_build_object('th', 'ยกมา ซื้อ เบิก คงเหลือ และใช้ไป ดูที่ คลัง → รายงาน', 'en', 'Opening, purchases, issues, closing and usage: Stock → Reports.')));
        n := n + 1;
      end loop;
    end loop;
  end if;
  return n;
end $$;
revoke all on function public.stock_daily_notices() from public, anon, authenticated;
grant execute on function public.stock_daily_notices() to service_role;
