-- Bestie POS · migration 98 · COST LOTS (owner order 3 Dec 2026, restaurant operations plan round 1a; docs/RESTAURANT-OPS-PLAN.md).
--
--  * PACKS (`stock_packs`): how the shop buys an item ("bag 2 kg", "case 12 × 700 ml") with an optional barcode and supplier. Goods in
--    by pack: the person types how many packs and what was paid, the database converts to base units and a cost per 1,000.
--  * LOTS (`stock_lots`): every inflow (goods in, transfer in, return, a count or correction that adds) is a lot with a FIXED cost.
--    Every outflow (sale, waste, transfer out, a count or correction that removes) consumes the OLDEST lots first (FIFO, owner answer A)
--    and leaves one `stock_lot_uses` row per lot taken, so the real cost of every move is known. When the shelf is short (stock below
--    zero) the missing part is costed at the latest price and never re-costed (a closed day never changes); the next lot first fills
--    the shortfall. Invariant: the lots left of an item add up to max(quantity, 0).
--  * YIELD: `stock_items.yield_bps` (usable share, 100 % = 10000) and `reuse_bps` (trim that is used elsewhere, so it is not charged to
--    the dish); a recipe line may override the yield. Recipe quantities are the USABLE quantity; the shelf loses usable ÷ yield.
--    `stock_yield_tests` keeps every weighing (before / usable / reused) and may set the item's yield.
--  * PRICE RISE: goods in at a price more than `price_alert_bps` above the latest price tells the managers (once per item per day).
--  The latest price (`stock_items.cost_per_1000`) still moves with every goods in; plate cost uses the lots on hand (weighted) and falls
--  back to the latest price when the shelf is empty.

-- ── yield and price alert on items, yield per recipe line ───────────────────────
alter table public.stock_items
  add column yield_bps integer not null default 10000 check (yield_bps between 100 and 10000),
  add column reuse_bps integer not null default 0 check (reuse_bps between 0 and 9900),
  add column price_alert_bps integer not null default 1000 check (price_alert_bps between 0 and 100000);
alter table public.stock_items add constraint stock_items_yield_sum check (yield_bps + reuse_bps <= 10000);
alter table public.recipe_lines add column yield_bps integer check (yield_bps is null or yield_bps between 100 and 10000);

-- usable quantity → what leaves the shelf (half up, whole base units)
create or replace function public.stock_ap_qty(p_qty bigint, p_yield integer) returns bigint
language sql immutable set search_path = '' as $$
  select case when coalesce(p_yield, 10000) >= 10000 then p_qty
              else (p_qty * 10000 + coalesce(p_yield, 10000) / 2) / coalesce(p_yield, 10000) end
$$;
grant execute on function public.stock_ap_qty(bigint, integer) to authenticated, service_role;

-- ── packs ──────────────────────────────────────────────────────────────────────
create table public.stock_packs (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  item_id     uuid not null references public.stock_items (id) on delete cascade,
  name        text not null check (length(btrim(name)) between 1 and 40),
  qty         bigint not null check (qty between 1 and 100000000),             -- base units in ONE pack
  barcode     text check (barcode is null or barcode ~ '^[0-9A-Za-z-]{4,40}$'),
  supplier_id uuid references public.suppliers (id) on delete set null,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create index stock_packs_item_idx on public.stock_packs (item_id);
create unique index stock_packs_barcode_uidx on public.stock_packs (store_id, lower(barcode)) where barcode is not null and active;

create or replace function public.stock_packs_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.stock_items i where i.id = new.item_id and i.store_id = new.store_id and i.org_id = new.org_id and i.deleted_at is null) then
    raise exception 'the pack and the item must belong to this shop' using errcode = '23514';
  end if;
  if new.supplier_id is not null and not exists (select 1 from public.suppliers s where s.id = new.supplier_id and s.store_id = new.store_id) then
    raise exception 'the supplier must belong to this shop' using errcode = '23514';
  end if;
  if new.barcode is not null and new.active and exists (
       select 1 from public.stock_items i where i.store_id = new.store_id and i.deleted_at is null and lower(i.barcode) = lower(new.barcode)) then
    raise exception 'this barcode is already used in this shop' using errcode = '23505';
  end if;
  new.name := btrim(new.name);
  return new;
end $$;
create trigger stock_packs_check_trg before insert or update on public.stock_packs for each row execute function public.stock_packs_check();

alter table public.stock_packs enable row level security;
create policy stock_packs_read on public.stock_packs for select to authenticated using (public.can_view_stock(store_id));
create policy stock_packs_write on public.stock_packs for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
revoke all on public.stock_packs from anon, authenticated;
grant select, insert, update, delete on public.stock_packs to authenticated;

-- ── what a goods-in move carries for its lot ───────────────────────────────────
alter table public.stock_moves
  add column pack_id     uuid references public.stock_packs (id) on delete set null,
  add column pack_count  integer check (pack_count is null or pack_count between 1 and 100000),
  add column expires_on  date,
  add column lot_code    text check (lot_code is null or length(lot_code) <= 40),
  add column supplier_id uuid references public.suppliers (id) on delete set null;

-- ── lots and what used them ────────────────────────────────────────────────────
create table public.stock_lots (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  item_id       uuid not null references public.stock_items (id) on delete cascade,
  move_id       uuid references public.stock_moves (id),                       -- null only for the opening lots of this migration
  source        text not null check (source in ('opening', 'receive', 'transfer_in', 'transfer_back', 'return', 'adjust', 'count', 'production')),
  received_at   timestamptz not null default now(),
  qty_in        bigint not null check (qty_in between 1 and 1000000000),
  qty_left      bigint not null check (qty_left >= 0),
  cost_per_1000 bigint not null check (cost_per_1000 between 0 and 100000000),
  expires_on    date,
  code          text check (code is null or length(code) <= 40),
  pack_id       uuid references public.stock_packs (id) on delete set null,
  supplier_id   uuid references public.suppliers (id) on delete set null,
  check (qty_left <= qty_in)
);
create index stock_lots_open_idx on public.stock_lots (item_id, received_at, id) where qty_left > 0;
create index stock_lots_item_idx on public.stock_lots (item_id, received_at desc);

create table public.stock_lot_uses (
  id            bigint generated always as identity primary key,
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  item_id       uuid not null references public.stock_items (id) on delete cascade,
  move_id       uuid not null references public.stock_moves (id),
  lot_id        uuid references public.stock_lots (id),                        -- null: the shelf was short, costed at the latest price
  qty           bigint not null check (qty between 1 and 1000000000),
  cost_per_1000 bigint not null check (cost_per_1000 between 0 and 100000000),
  created_at    timestamptz not null default now()
);
create index stock_lot_uses_move_idx on public.stock_lot_uses (move_id);
create index stock_lot_uses_item_idx on public.stock_lot_uses (item_id, created_at);

-- history: a lot's cost and quantity in never change; what is left only goes down, and only through a move
create or replace function public.stock_lots_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then return old; end if;                      -- the shop / item itself is being removed
    raise exception 'lots cannot be removed' using errcode = '23514';
  end if;
  if coalesce(current_setting('bestie.stock', true), '') <> 'on'
     or new.qty_left > old.qty_left
     or (new.qty_in, new.cost_per_1000, new.item_id, new.received_at, new.source) is distinct from
        (old.qty_in, old.cost_per_1000, old.item_id, old.received_at, old.source) then
    raise exception 'a lot changes only when stock moves' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger stock_lots_guard_trg before update or delete on public.stock_lots for each row execute function public.stock_lots_guard();

create or replace function public.stock_lot_uses_frozen() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if;
  raise exception 'stock history cannot be changed' using errcode = '23514';
end $$;
create trigger stock_lot_uses_frozen_trg before update or delete on public.stock_lot_uses for each row execute function public.stock_lot_uses_frozen();

alter table public.stock_lots enable row level security;
alter table public.stock_lot_uses enable row level security;
create policy stock_lots_read on public.stock_lots for select to authenticated using (public.can_view_stock(store_id));
create policy stock_lot_uses_read on public.stock_lot_uses for select to authenticated using (public.can_view_stock(store_id));
revoke all on public.stock_lots, public.stock_lot_uses from anon, authenticated;
grant select on public.stock_lots, public.stock_lot_uses to authenticated;

-- what the shelf holds today becomes the opening lot of each item, at the latest price
insert into public.stock_lots (org_id, store_id, item_id, source, qty_in, qty_left, cost_per_1000)
select i.org_id, i.store_id, i.id, 'opening', i.quantity, i.quantity, i.cost_per_1000
  from public.stock_items i where i.quantity > 0;

-- ── every move keeps the quantity, the lots and the cost of what it used ──────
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
  v_before := it.quantity;
  v_prev_cost := it.cost_per_1000;
  perform set_config('bestie.stock', 'on', true);
  if new.qty_delta > 0 then
    -- an inflow is a lot; it first fills a shortfall (that part was already costed at the latest price)
    insert into public.stock_lots (org_id, store_id, item_id, move_id, source, received_at, qty_in, qty_left, cost_per_1000, expires_on, code, pack_id, supplier_id)
    values (new.org_id, new.store_id, new.item_id, new.id,
            case when new.kind in ('receive', 'transfer_in', 'transfer_back', 'return', 'adjust', 'count', 'production') then new.kind else 'adjust' end,
            new.created_at, new.qty_delta, greatest(0, new.qty_delta - greatest(0, -v_before)),
            coalesce(new.cost_per_1000, it.cost_per_1000), new.expires_on, new.lot_code, new.pack_id, new.supplier_id);
  else
    -- an outflow takes the oldest lots first
    v_need := -new.qty_delta;
    for lot in select l.id, l.qty_left, l.cost_per_1000 from public.stock_lots l
                where l.item_id = new.item_id and l.qty_left > 0 order by l.received_at, l.id for update loop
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

-- ── goods in by pack (or by base units), with what was paid ────────────────────
-- p = { item_id, pack_id? + packs? | quantity?, paid (satang, the total paid for this goods in), expires_on?, lot_code?, supplier_id?,
--       note?, client_id? } → { move_id, quantity, cost_per_1000, on_hand }   (stock.manage)
create or replace function public.receive_stock(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  it public.stock_items%rowtype;
  pk public.stock_packs%rowtype;
  v_id uuid := coalesce(nullif(p ->> 'client_id', '')::uuid, gen_random_uuid());
  v_packs integer;
  v_qty bigint;
  v_paid bigint;
  v_cost bigint;
  v_sup uuid;
  v_staff uuid;
  v_exp date;
begin
  if exists (select 1 from public.stock_moves where id = v_id) then
    return (select jsonb_build_object('move_id', m.id, 'quantity', m.qty_delta, 'cost_per_1000', m.cost_per_1000,
                                      'on_hand', (select quantity from public.stock_items where id = m.item_id))
              from public.stock_moves m where m.id = v_id);
  end if;
  select * into it from public.stock_items where id = (p ->> 'item_id')::uuid and deleted_at is null for update;
  if not found or not public.can_manage_stock(it.store_id) then
    raise exception 'goods in needs stock.manage in this shop' using errcode = '42501';
  end if;
  if nullif(p ->> 'pack_id', '') is not null then
    select * into pk from public.stock_packs where id = (p ->> 'pack_id')::uuid and item_id = it.id;
    if not found then raise exception 'unknown pack' using errcode = '22023'; end if;
    if coalesce(p ->> 'packs', '') !~ '^[0-9]{1,6}$' or (p ->> 'packs')::integer < 1 or (p ->> 'packs')::integer > 100000 then
      raise exception 'the number of packs must be a whole number' using errcode = '22023';
    end if;
    v_packs := (p ->> 'packs')::integer;
    v_qty := pk.qty * v_packs;
  else
    if coalesce(p ->> 'quantity', '') !~ '^[0-9]{1,10}$' then raise exception 'the quantity must be a whole number' using errcode = '22023'; end if;
    v_qty := (p ->> 'quantity')::bigint;
  end if;
  if v_qty < 1 or v_qty > 1000000000 then raise exception 'receive more than nothing' using errcode = '22023'; end if;
  if coalesce(p ->> 'paid', '') !~ '^[0-9]{1,11}$' then raise exception 'what was paid must be whole satang' using errcode = '22023'; end if;
  v_paid := (p ->> 'paid')::bigint;
  v_cost := (v_paid * 1000 + v_qty / 2) / v_qty;                                -- satang per 1,000 base units, half up
  if v_cost > 100000000 then raise exception 'the price is too high for this quantity' using errcode = '22023'; end if;
  v_sup := coalesce(nullif(p ->> 'supplier_id', '')::uuid, pk.supplier_id);
  if v_sup is not null and not exists (select 1 from public.suppliers where id = v_sup and store_id = it.store_id) then
    raise exception 'the supplier must belong to this shop' using errcode = '22023';
  end if;
  v_exp := nullif(p ->> 'expires_on', '')::date;
  select s.id into v_staff from public.staff s where s.org_id = it.org_id and s.user_id = auth.uid() and s.active limit 1;
  insert into public.stock_moves (id, org_id, store_id, item_id, kind, qty_delta, cost_per_1000, note, created_by,
                                  pack_id, pack_count, expires_on, lot_code, supplier_id)
  values (v_id, it.org_id, it.store_id, it.id, 'receive', v_qty, v_cost, left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), v_staff,
          pk.id, v_packs, v_exp, left(nullif(btrim(coalesce(p ->> 'lot_code', '')), ''), 40), v_sup);
  return jsonb_build_object('move_id', v_id, 'quantity', v_qty, 'cost_per_1000', v_cost,
                            'on_hand', (select quantity from public.stock_items where id = it.id));
end $$;
revoke all on function public.receive_stock(jsonb) from public, anon;
grant execute on function public.receive_stock(jsonb) to authenticated, service_role;

-- ── yield test: weigh before and after, keep it, optionally set the item's yield ─
create table public.stock_yield_tests (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  item_id     uuid not null references public.stock_items (id) on delete cascade,
  before_qty  bigint not null check (before_qty between 1 and 100000000),
  usable_qty  bigint not null check (usable_qty between 1 and 100000000),
  reuse_qty   bigint not null default 0 check (reuse_qty between 0 and 100000000),
  yield_bps   integer not null check (yield_bps between 100 and 10000),
  reuse_bps   integer not null check (reuse_bps between 0 and 9900),
  applied     boolean not null default false,
  note        text check (note is null or length(note) <= 200),
  created_by  uuid references public.staff (id) on delete set null,
  created_at  timestamptz not null default now(),
  check (usable_qty + reuse_qty <= before_qty)
);
create index stock_yield_tests_item_idx on public.stock_yield_tests (item_id, created_at desc);
alter table public.stock_yield_tests enable row level security;
create policy stock_yield_tests_read on public.stock_yield_tests for select to authenticated using (public.can_view_stock(store_id));
revoke all on public.stock_yield_tests from anon, authenticated;
grant select on public.stock_yield_tests to authenticated;

-- p = { item_id, before, usable, reuse?, note?, apply? } → { yield_bps, reuse_bps }   (stock.manage)
create or replace function public.record_yield_test(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  it public.stock_items%rowtype;
  v_before bigint; v_use bigint; v_reuse bigint; v_y integer; v_r integer; v_staff uuid; v_apply boolean := coalesce((p ->> 'apply')::boolean, true);
begin
  select * into it from public.stock_items where id = (p ->> 'item_id')::uuid and deleted_at is null for update;
  if not found or not public.can_manage_stock(it.store_id) then raise exception 'a yield test needs stock.manage in this shop' using errcode = '42501'; end if;
  if coalesce(p ->> 'before', '') !~ '^[0-9]{1,9}$' or coalesce(p ->> 'usable', '') !~ '^[0-9]{1,9}$' or coalesce(p ->> 'reuse', '0') !~ '^[0-9]{1,9}$' then
    raise exception 'weights must be whole numbers' using errcode = '22023';
  end if;
  v_before := (p ->> 'before')::bigint; v_use := (p ->> 'usable')::bigint; v_reuse := coalesce((p ->> 'reuse')::bigint, 0);
  if v_before < 1 or v_use < 1 or v_use + v_reuse > v_before then raise exception 'usable and reused cannot weigh more than before' using errcode = '22023'; end if;
  v_y := greatest(100, ((v_use * 10000 + v_before / 2) / v_before)::integer);
  v_r := least(10000 - v_y, ((v_reuse * 10000 + v_before / 2) / v_before)::integer);
  select s.id into v_staff from public.staff s where s.org_id = it.org_id and s.user_id = auth.uid() and s.active limit 1;
  insert into public.stock_yield_tests (org_id, store_id, item_id, before_qty, usable_qty, reuse_qty, yield_bps, reuse_bps, applied, note, created_by)
  values (it.org_id, it.store_id, it.id, v_before, v_use, v_reuse, v_y, v_r, v_apply, left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), v_staff);
  if v_apply then update public.stock_items set yield_bps = v_y, reuse_bps = v_r where id = it.id; end if;
  return jsonb_build_object('yield_bps', v_y, 'reuse_bps', v_r);
end $$;
revoke all on function public.record_yield_test(jsonb) from public, anon;
grant execute on function public.record_yield_test(jsonb) to authenticated, service_role;

-- ── a recipe line uses the usable quantity; the shelf loses usable ÷ yield ─────
create or replace function public.deduct_stock_for_order() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, order_id)
    select new.org_id, new.store_id, u.item_id, 'sale', -sum(u.q)::bigint, new.id
      from (
        select rl.item_id, public.stock_ap_qty(rl.quantity * l.quantity, coalesce(rl.yield_bps, si.yield_bps)) as q
          from public.order_lines l
          join public.recipe_lines rl on rl.menu_item_id = l.item_id
          join public.stock_items si on si.id = rl.item_id
         where l.order_id = new.id and l.status <> 'void' and l.item_id is not null
           and not exists (
             select 1 from jsonb_array_elements(case when jsonb_typeof(l.modifiers) = 'array' then l.modifiers else '[]'::jsonb end) m
               join public.modifier_option_stock mos on mos.option_id::text = m ->> 'id'
              where mos.instead_of = rl.item_id)
        union all
        select mos.item_id, public.stock_ap_qty(mos.quantity * l.quantity, si.yield_bps) as q
          from public.order_lines l
          cross join lateral jsonb_array_elements(case when jsonb_typeof(l.modifiers) = 'array' then l.modifiers else '[]'::jsonb end) m
          join public.modifier_option_stock mos on mos.option_id::text = m ->> 'id'
          join public.stock_items si on si.id = mos.item_id
         where l.order_id = new.id and l.status <> 'void' and l.item_id is not null
      ) u
      join public.stock_items si on si.id = u.item_id and si.deleted_at is null
     group by u.item_id
    having sum(u.q) > 0
    on conflict (order_id, item_id) where kind = 'sale' do nothing;
  end if;
  return null;
exception when others then
  raise warning 'deduct_stock_for_order failed: %', sqlerrm;
  return null;
end $$;

-- a return puts back what the sale took (same yield rule)
do $$
declare r record; src text; dst text;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'create_return' loop
    src := pg_get_functiondef(r.oid);
    dst := replace(src, 'select rl.item_id, rl.quantity * q.qty as q',
      'select rl.item_id, public.stock_ap_qty(rl.quantity * q.qty, coalesce(rl.yield_bps, (select si.yield_bps from public.stock_items si where si.id = rl.item_id))) as q');
    dst := replace(dst, 'select mos.item_id, mos.quantity * q.qty as q',
      'select mos.item_id, public.stock_ap_qty(mos.quantity * q.qty, (select si.yield_bps from public.stock_items si where si.id = mos.item_id)) as q');
    if dst = src or position('stock_ap_qty(rl.quantity' in dst) = 0 or position('stock_ap_qty(mos.quantity' in dst) = 0 then
      raise exception 'migration 98: create_return not changed';
    end if;
    execute dst;
  end loop;
end $$;

-- ── plate cost: lots on hand (weighted), else the latest price; yield and reused trim applied ─
create or replace function public.stock_unit_cost(p_item uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select sum(l.qty_left * l.cost_per_1000)::numeric / nullif(sum(l.qty_left), 0) from public.stock_lots l where l.item_id = p_item and l.qty_left > 0),
    (select cost_per_1000::numeric from public.stock_items where id = p_item), 0)
$$;
revoke all on function public.stock_unit_cost(uuid) from public, anon;
grant execute on function public.stock_unit_cost(uuid) to authenticated, service_role;

create or replace function public.menu_item_cost(p_item uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select case when count(*) = 0 then null else
           sum(r.quantity * 10000.0 / least(10000, coalesce(r.yield_bps, s.yield_bps) + s.reuse_bps) * public.stock_unit_cost(s.id) / 1000.0) end
    from public.recipe_lines r join public.stock_items s on s.id = r.item_id where r.menu_item_id = p_item
$$;
revoke all on function public.menu_item_cost(uuid) from public, anon;
grant execute on function public.menu_item_cost(uuid) to service_role;
