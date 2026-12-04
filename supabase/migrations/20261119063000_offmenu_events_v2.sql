-- Restaurant ops round 4, part 2 (migration 108; plan docs/RESTAURANT-OPS-PLAN.md items 6, 7, 10):
--  * MANAGER PIN FOR AN OFF-MENU DISH: a cashier without `price.override` asks, a person who has it (or the owner) types their PIN;
--    the server checks the PIN with the usual lock-out (5 wrong tries lock it 15 minutes; a wrong PIN is an ANSWER, not an
--    exception, so the counter survives), inserts the off-menu line on the open bill on the cashier's behalf (created_by = the
--    cashier, `offmenu_approved_by` = the approver) and writes the audit event `order.price_override` with the approver. A bill
--    that holds money (a held share or a deposit) or waits for a payment is refused. Online only.
--  * SWAP INGREDIENTS FROM A BASE DISH: an off-menu line may name a menu item it is BASED ON and change that dish's recipe —
--    swap an ingredient for another stock item (optionally with a new quantity), remove one, add one (`order_lines.offmenu_base`,
--    a closed shape checked by `offmenu_base_ok`). Such a line costs the base recipe with the changes applied (lots on hand) instead
--    of the % estimate; when the bill is PAID its ingredients leave stock as `use` moves of that line (once, never blocking the sale)
--    and the line counts as reviewed (`offmenu_reviews.decision = 'base'`). The daily P&L already puts moves of a line on the day the
--    bill's receipt was issued (migration 104), so it uses that real cost.
--  * LINK AN EVENT TO A TOUR SLOT through a function (stock.manage, audited, the slot-booking module on); the event screen lists the
--    shop's slots near the event date with seats sold and deposits held.
--  * The AI menu draft (task `event_menu_draft`) is a server function; nothing here.

-- ── columns ──────────────────────────────────────────────────────────────────
alter table public.order_lines add column offmenu_base jsonb,
                               add column offmenu_approved_by uuid references public.staff (id) on delete set null;

-- the closed shape of a base-dish change: { item_id, swaps?: [{ from, to, qty? }] (≤ 20, one per ingredient),
-- add?: [{ item_id, qty }] (≤ 20), remove?: [stock item ids] (≤ 30) }. Quantities are whole usable base units per ONE unit sold.
create or replace function public.offmenu_base_ok(p jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare x jsonb; k text;
  re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if p is null then return true; end if;
  if jsonb_typeof(p) is distinct from 'object' then return false; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('item_id', 'swaps', 'add', 'remove') then return false; end if;
  end loop;
  if jsonb_typeof(p -> 'item_id') is distinct from 'string' or (p ->> 'item_id') !~* re then return false; end if;
  if p ? 'swaps' then
    if jsonb_typeof(p -> 'swaps') is distinct from 'array' or jsonb_array_length(p -> 'swaps') > 20 then return false; end if;
    for x in select * from jsonb_array_elements(p -> 'swaps') loop
      if jsonb_typeof(x) is distinct from 'object' then return false; end if;
      for k in select jsonb_object_keys(x) loop
        if k not in ('from', 'to', 'qty') then return false; end if;
      end loop;
      if jsonb_typeof(x -> 'from') is distinct from 'string' or (x ->> 'from') !~* re
         or jsonb_typeof(x -> 'to') is distinct from 'string' or (x ->> 'to') !~* re
         or lower(x ->> 'from') = lower(x ->> 'to') then return false; end if;
      if x ? 'qty' and (jsonb_typeof(x -> 'qty') is distinct from 'number' or (x ->> 'qty') !~ '^[0-9]{1,9}$'
                        or (x ->> 'qty')::bigint not between 1 and 100000000) then return false; end if;
    end loop;
    if (select count(distinct lower(e ->> 'from')) from jsonb_array_elements(p -> 'swaps') e) <> jsonb_array_length(p -> 'swaps') then
      return false;   -- one swap per ingredient
    end if;
  end if;
  if p ? 'add' then
    if jsonb_typeof(p -> 'add') is distinct from 'array' or jsonb_array_length(p -> 'add') > 20 then return false; end if;
    for x in select * from jsonb_array_elements(p -> 'add') loop
      if jsonb_typeof(x) is distinct from 'object' then return false; end if;
      for k in select jsonb_object_keys(x) loop
        if k not in ('item_id', 'qty') then return false; end if;
      end loop;
      if jsonb_typeof(x -> 'item_id') is distinct from 'string' or (x ->> 'item_id') !~* re
         or jsonb_typeof(x -> 'qty') is distinct from 'number' or (x ->> 'qty') !~ '^[0-9]{1,9}$'
         or (x ->> 'qty')::bigint not between 1 and 100000000 then return false; end if;
    end loop;
  end if;
  if p ? 'remove' then
    if jsonb_typeof(p -> 'remove') is distinct from 'array' or jsonb_array_length(p -> 'remove') > 30 then return false; end if;
    for x in select * from jsonb_array_elements(p -> 'remove') loop
      if jsonb_typeof(x) is distinct from 'string' or (x #>> '{}') !~* re then return false; end if;
    end loop;
  end if;
  return true;
end $$;
-- a CHECK constraint runs as the person writing the row
revoke all on function public.offmenu_base_ok(jsonb) from public, anon;
grant execute on function public.offmenu_base_ok(jsonb) to authenticated, service_role;
alter table public.order_lines add constraint order_lines_offmenu_base_check
  check (offmenu_base is null or (off_menu and public.offmenu_base_ok(offmenu_base)));

-- the base dish and every stock item belong to the line's shop; neither the base nor the approver changes after insert
create or replace function public.order_lines_offmenu_base_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.offmenu_base is distinct from old.offmenu_base or new.offmenu_approved_by is distinct from old.offmenu_approved_by then
      raise exception 'an off-menu line''s base and approver cannot change' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.offmenu_base is not null then
    if not public.offmenu_base_ok(new.offmenu_base) then raise exception 'the base dish changes' using errcode = '23514'; end if;
    if not exists (select 1 from public.menu_items m where m.id = (new.offmenu_base ->> 'item_id')::uuid and m.store_id = new.store_id) then
      raise exception 'the base dish is a menu item of this shop' using errcode = '23514';
    end if;
    if exists (
      select 1 from (
        select (x ->> 'from')::uuid as id from jsonb_array_elements(coalesce(new.offmenu_base -> 'swaps', '[]'::jsonb)) x
        union all select (x ->> 'to')::uuid from jsonb_array_elements(coalesce(new.offmenu_base -> 'swaps', '[]'::jsonb)) x
        union all select (x ->> 'item_id')::uuid from jsonb_array_elements(coalesce(new.offmenu_base -> 'add', '[]'::jsonb)) x
        union all select (x #>> '{}')::uuid from jsonb_array_elements(coalesce(new.offmenu_base -> 'remove', '[]'::jsonb)) x) ids
      where not exists (select 1 from public.stock_items s where s.id = ids.id and s.store_id = new.store_id)) then
      raise exception 'the ingredients are stock items of this shop' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger order_lines_offmenu_base_trg before insert or update on public.order_lines
  for each row execute function public.order_lines_offmenu_base_guard();

-- the off-menu guard of migration 104, with one door more: a privileged function (the manager-PIN function, a split of the bill)
-- may insert the line for a person without price.override — the function itself has checked the approver — and the approver
-- column is set only by such a function
create or replace function public.order_lines_offmenu_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.off_menu then
    if new.item_id is not null then
      raise exception 'an off-menu line has no menu item' using errcode = '23514';
    end if;
    if tg_op = 'INSERT' and auth.uid() is not null and not public.order_privileged() and not public.is_org_owner(new.org_id)
       and not public.has_permission(new.org_id, 'price.override') then
      raise exception 'an off-menu dish needs price.override' using errcode = '42501';
    end if;
  end if;
  -- only a privileged function (the manager-PIN door, a split of the bill) names an approver; this guard runs as the writer,
  -- so order_privileged() sees who really writes the row
  if tg_op = 'INSERT' and new.offmenu_approved_by is not null and not public.order_privileged() then
    raise exception 'only the manager PIN names an approver' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.off_menu is distinct from old.off_menu then
    raise exception 'off_menu cannot change' using errcode = '23514';
  end if;
  return new;
end $$;

-- a split that moves PART of an off-menu line keeps it off-menu, with its base and approver (re-created from its own definition)
do $$
declare r record; src text; dst text;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'move_order_lines' loop
    src := pg_get_functiondef(r.oid);
    dst := replace(src, 'status, sent_at, seat, created_by)', 'status, sent_at, seat, created_by, off_menu, offmenu_base, offmenu_approved_by)');
    dst := replace(dst, 'l.status, l.sent_at, l.seat, l.created_by);', 'l.status, l.sent_at, l.seat, l.created_by, l.off_menu, l.offmenu_base, l.offmenu_approved_by);');
    if dst = src or position('l.offmenu_base' in dst) = 0 then raise exception 'migration 108: move_order_lines not changed'; end if;
    execute dst;
  end loop;
end $$;

-- ── the base dish with its changes ───────────────────────────────────────────
-- usable quantity per ONE unit sold, per recipe line (a set's parts included); yield_bps null = the stock item's own yield.
-- A removed ingredient is left out; a swapped one becomes the other item (its own yield) with the swap's quantity or the old one.
create or replace function public.offmenu_base_lines(p_base jsonb) returns table (item_id uuid, qty numeric, yield_bps integer)
language sql stable security definer set search_path = '' as $$
  with b as (
    select rl.item_id, rl.quantity::numeric as qty, rl.yield_bps from public.recipe_lines rl
     where rl.menu_item_id = (p_base ->> 'item_id')::uuid
    union all
    select rl.item_id, (rl.quantity * sp.quantity)::numeric, rl.yield_bps
      from public.menu_set_parts sp join public.recipe_lines rl on rl.menu_item_id = sp.part_item_id
     where sp.set_item_id = (p_base ->> 'item_id')::uuid),
  rm as (select (x #>> '{}')::uuid as id from jsonb_array_elements(coalesce(p_base -> 'remove', '[]'::jsonb)) x),
  sw as (select (x ->> 'from')::uuid as f, (x ->> 'to')::uuid as t, (x ->> 'qty')::numeric as q
           from jsonb_array_elements(coalesce(p_base -> 'swaps', '[]'::jsonb)) x)
  select coalesce(sw.t, b.item_id), coalesce(sw.q, b.qty), case when sw.t is null then b.yield_bps end
    from b left join sw on sw.f = b.item_id
   where not exists (select 1 from rm where rm.id = b.item_id)
  union all
  select (x ->> 'item_id')::uuid, (x ->> 'qty')::numeric, null::integer
    from jsonb_array_elements(coalesce(p_base -> 'add', '[]'::jsonb)) x
$$;
revoke all on function public.offmenu_base_lines(jsonb) from public, anon, authenticated;
grant execute on function public.offmenu_base_lines(jsonb) to service_role;

-- plate cost of ONE unit from the lots on hand (like menu_item_cost: usable ÷ (yield + reused trim)); null = nothing to cost
create or replace function public.offmenu_base_cost(p_base jsonb) returns numeric
language sql stable security definer set search_path = '' as $$
  select case when count(*) = 0 then null else
           sum(b.qty * 10000.0 / least(10000, coalesce(b.yield_bps, s.yield_bps) + s.reuse_bps) * public.stock_unit_cost(s.id) / 1000.0) end
    from public.offmenu_base_lines(p_base) b join public.stock_items s on s.id = b.item_id
$$;
revoke all on function public.offmenu_base_cost(jsonb) from public, anon, authenticated;
grant execute on function public.offmenu_base_cost(jsonb) to service_role;

-- a review may now say the line was costed from its base dish
alter table public.offmenu_reviews drop constraint offmenu_reviews_decision_check;
alter table public.offmenu_reviews add constraint offmenu_reviews_decision_check check (decision in ('estimate', 'costed', 'menu', 'base'));

-- what an off-menu line costs in the books (re-created from migration 104): its ingredient moves, the review, the base dish with its
-- changes (lots on hand, before the bill is paid), or the shop's default %
create or replace function public.offmenu_line_cost(p_line uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.stock_moves m where m.order_line_id = p_line) then
      (select sum(case when m.qty_delta < 0 then public.stock_move_value(m.id) else -public.stock_move_value(m.id) end)
         from public.stock_moves m where m.order_line_id = p_line)
    when exists (select 1 from public.offmenu_reviews r where r.line_id = p_line) then
      (select r.cost from public.offmenu_reviews r where r.line_id = p_line)
    when (select public.offmenu_base_cost(l.offmenu_base) from public.order_lines l where l.id = p_line) is not null then
      (select public.offmenu_base_cost(l.offmenu_base) * l.quantity from public.order_lines l where l.id = p_line)
    else coalesce(public.offmenu_line_net(p_line), 0)
         * coalesce((select cs.offmenu_cost_bps from public.store_cost_settings cs join public.order_lines l on l.store_id = cs.store_id where l.id = p_line), 3500)
         / 10000.0 end
$$;
revoke all on function public.offmenu_line_cost(uuid) from public, anon;
grant execute on function public.offmenu_line_cost(uuid) to service_role;

-- ── a paid bill: off-menu lines with a base dish take their ingredients out of stock (once; never blocks the sale) ──
create or replace function public.deduct_offmenu_base() returns trigger
language plpgsql security definer set search_path = '' as $$
declare l public.order_lines%rowtype; v_cost numeric;
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    for l in select * from public.order_lines x
              where x.order_id = new.id and x.off_menu and x.status <> 'void' and x.offmenu_base is not null
                and not exists (select 1 from public.stock_moves m where m.order_line_id = x.id)
                and not exists (select 1 from public.offmenu_reviews r where r.line_id = x.id) loop
      begin
        insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, note, order_id, order_line_id)
        select l.org_id, l.store_id, e.item_id, 'use', -round(sum(e.qty))::bigint, 'off-menu base', l.order_id, l.id
          from public.offmenu_base_lines(l.offmenu_base) b
          join public.stock_items si on si.id = b.item_id and si.store_id = l.store_id
          cross join lateral public.stock_explode(b.item_id, b.qty * l.quantity * 10000.0 / coalesce(b.yield_bps, si.yield_bps)) e
          join public.stock_items s2 on s2.id = e.item_id and s2.deleted_at is null
         group by e.item_id
        having round(sum(e.qty)) > 0;
        -- nothing to take (a base with no recipe and nothing added): the line stays in the queue at the estimate
        if exists (select 1 from public.stock_moves m where m.order_line_id = l.id) then
          select coalesce(sum(public.stock_move_value(m.id)), 0) into v_cost from public.stock_moves m where m.order_line_id = l.id;
          insert into public.offmenu_reviews (line_id, org_id, store_id, decision, cost, ingredients, menu_item_id)
          values (l.id, l.org_id, l.store_id, 'base', round(v_cost), '[]'::jsonb,
                  (select m.id from public.menu_items m where m.id = (l.offmenu_base ->> 'item_id')::uuid))
          on conflict (line_id) do nothing;
        end if;
      exception when others then
        raise warning 'deduct_offmenu_base failed for line %: %', l.id, sqlerrm;
      end;
    end loop;
  end if;
  return null;
exception when others then
  raise warning 'deduct_offmenu_base failed: %', sqlerrm;
  return null;
end $$;
create trigger orders_deduct_offmenu_base_trg after update of status on public.orders
  for each row execute function public.deduct_offmenu_base();

-- the till's swap picker: the base dish's recipe and the shop's stock items (names and units only, never costs)
-- p = { store_id, item_id? } → { items: [{ id, name, unit }], recipe: [{ item_id, qty, yield_bps }] }   (order.create in the shop)
create or replace function public.offmenu_base_choices(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_item uuid := nullif(p ->> 'item_id', '')::uuid;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_access_store(s.org_id, s.id) and public.has_permission(s.org_id, 'order.create')) then
    raise exception 'order.create needed in this shop' using errcode = '42501';
  end if;
  if v_item is not null and not exists (select 1 from public.menu_items m where m.id = v_item and m.store_id = s.id and m.deleted_at is null) then
    raise exception 'a menu item of this shop' using errcode = '23514';
  end if;
  return jsonb_build_object(
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', si.id, 'name', si.name, 'unit', si.unit) order by si.name ->> 'th')
                         from (select * from public.stock_items x where x.store_id = s.id and x.deleted_at is null order by x.name ->> 'th' limit 1000) si),
                      '[]'::jsonb),
    'recipe', case when v_item is null then '[]'::jsonb else
      coalesce((select jsonb_agg(jsonb_build_object('item_id', b.item_id, 'qty', b.qty, 'yield_bps', b.yield_bps))
                  from public.offmenu_base_lines(jsonb_build_object('item_id', v_item)) b), '[]'::jsonb) end);
end $$;
revoke all on function public.offmenu_base_choices(jsonb) from public, anon;
grant execute on function public.offmenu_base_choices(jsonb) to authenticated, service_role;

-- ── the manager PIN for an off-menu dish ─────────────────────────────────────
-- who may approve (price.override or the owner, with a PIN), for the screen's list
create or replace function public.offmenu_approvers(p_store uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype;
begin
  select * into s from public.stores where id = p_store and deleted_at is null;
  if not found or not (public.can_access_store(s.org_id, s.id) and public.has_permission(s.org_id, 'order.create')) then
    raise exception 'needs order.create' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.display_name) order by f.display_name)
                     from public.staff f join public.roles r on r.id = f.role_id
                    where f.org_id = s.org_id and f.active and (r.built_in = 'owner' or 'price.override' = any (r.permissions))
                      and (f.store_id is null or f.store_id = s.id)
                      and exists (select 1 from public.staff_pins sp where sp.staff_id = f.id)), '[]'::jsonb);
end $$;
revoke all on function public.offmenu_approvers(uuid) from public, anon;
grant execute on function public.offmenu_approvers(uuid) to authenticated, service_role;

-- p = { order_id, line_id, name, unit_price, quantity, station?, note?, seat?, base?, staff_id?, manager_id, manager_pin }
--   → { ok: true, line_id } | { ok: false, reason: 'wrong' | 'locked' | 'no_pin' }      (order.create in the shop; online)
create or replace function public.add_offmenu_with_manager(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype; m public.staff%rowtype; v_ok boolean; v_check text; v_line uuid := (p ->> 'line_id')::uuid;
  v_name text := regexp_replace(btrim(coalesce(p ->> 'name', '')), '\s+', ' ', 'g');
  v_price bigint := (p ->> 'unit_price')::bigint; v_qty integer := (p ->> 'quantity')::integer;
  v_station text := nullif(p ->> 'station', ''); v_note text := nullif(btrim(coalesce(p ->> 'note', '')), '');
  v_seat integer := nullif(p ->> 'seat', '')::integer; v_base jsonb := case when jsonb_typeof(p -> 'base') = 'object' then p -> 'base' end;
  v_staff uuid; v_existing public.order_lines%rowtype;
begin
  select * into o from public.orders where id = (p ->> 'order_id')::uuid for update;
  if not found or not (public.can_access_store(o.org_id, o.store_id) and public.has_permission(o.org_id, 'order.create')) then
    raise exception 'changing a bill needs order.create' using errcode = '42501';
  end if;
  if v_line is null then raise exception 'a line id' using errcode = '22023'; end if;
  select * into v_existing from public.order_lines where id = v_line;
  if found then
    if v_existing.order_id = o.id and v_existing.off_menu then
      return jsonb_build_object('ok', true, 'line_id', v_line, 'replay', true);   -- the same approval arriving again
    end if;
    raise exception 'that line id is taken' using errcode = '23505';
  end if;
  if o.status in ('paid', 'void') then raise exception 'order is already closed' using errcode = '23514'; end if;
  if public.order_held_total(o.id) > 0 or exists (select 1 from public.payment_attempts a where a.order_id = o.id and a.status in ('created', 'pending')) then
    raise exception 'the bill holds money or is waiting for a payment' using errcode = '55006';
  end if;
  if length(v_name) not between 1 and 80 or v_price is null or v_price not between 0 and 10000000 or v_qty is null or v_qty not between 1 and 99
     or (v_station is not null and v_station not in ('kitchen', 'bar')) or (v_seat is not null and v_seat not between 1 and 30) then
    raise exception 'name, price, quantity, station' using errcode = '22023';
  end if;
  if v_base is not null and not public.offmenu_base_ok(v_base) then raise exception 'the base dish changes' using errcode = '23514'; end if;
  select * into m from public.staff s where s.id = (p ->> 'manager_id')::uuid and s.org_id = o.org_id and s.active;
  if not found then raise exception 'approver not found' using errcode = '28000'; end if;
  select exists (select 1 from public.roles r where r.id = m.role_id and (r.built_in = 'owner' or 'price.override' = any (r.permissions))) into v_ok;
  if not v_ok then raise exception 'that person cannot approve an off-menu dish' using errcode = '28000'; end if;
  v_check := public.verify_staff_pin(m.id, coalesce(p ->> 'manager_pin', ''));
  if v_check <> 'ok' then return jsonb_build_object('ok', false, 'reason', v_check); end if;   -- an answer: the wrong-PIN counter must survive
  -- the person acting on the till (a PIN-identified member of this business), else the signed-in account's staff row
  select s.id into v_staff from public.staff s where s.id = nullif(p ->> 'staff_id', '')::uuid and s.org_id = o.org_id and s.active;
  v_staff := coalesce(v_staff, public.my_staff_in(o.org_id));
  insert into public.order_lines (id, org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, note, station, status, seat,
                                  created_by, off_menu, offmenu_base, offmenu_approved_by)
  values (v_line, o.org_id, o.store_id, o.id, null, jsonb_build_object('th', v_name), v_price, v_qty, '[]'::jsonb, left(v_note, 200), v_station, 'new', v_seat,
          v_staff, true, v_base, m.id);
  perform public.audit_record(o.org_id, o.store_id, 'order.price_override', 'order_lines', v_line::text,
    jsonb_build_object('order_id', o.id, 'off_menu', true, 'name', v_name, 'unit_price', v_price, 'quantity', v_qty,
                       'approved_by', m.id, 'base_item', v_base ->> 'item_id'), 'db');
  return jsonb_build_object('ok', true, 'line_id', v_line);
end $$;
revoke all on function public.add_offmenu_with_manager(jsonb) from public, anon;
grant execute on function public.add_offmenu_with_manager(jsonb) to authenticated, service_role;

-- ── the review queue says which lines were costed from their base dish (re-created from migration 104) ──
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
           exists (select 1 from public.offmenu_reviews r where r.line_id = l.id and r.decision = 'base') as based,
           l.offmenu_approved_by is not null as approved,
           public.offmenu_line_cost(l.id) as cost
      from public.order_lines l join public.orders o on o.id = l.order_id and o.status = 'paid'
      join public.receipts rc on rc.order_id = o.id
     where l.store_id = s.id and l.off_menu and l.status <> 'void'
       and rc.issued_at >= (v_from::timestamp at time zone 'Asia/Bangkok') and rc.issued_at < ((v_to + 1)::timestamp at time zone 'Asia/Bangkok'))
  select coalesce(jsonb_agg(g order by g ->> 'reviewed_all', (g ->> 'lines')::int desc), '[]'::jsonb) into v
    from (select jsonb_build_object('key', k, 'name', min(th), 'name_en', min(en), 'lines', count(*), 'units', sum(quantity),
                 'sales', sum(amount), 'cost', round(sum(cost)), 'reviewed', count(*) filter (where reviewed),
                 'based', count(*) filter (where based), 'approved', count(*) filter (where approved),
                 'reviewed_all', bool_and(reviewed), 'station', min(station),
                 'unit_price', round(sum(amount)::numeric / nullif(sum(quantity), 0)),
                 'open', coalesce(jsonb_agg(id) filter (where not reviewed), '[]'::jsonb), 'last', max(issued_at)) as g
            from l group by k) x;
  return jsonb_build_object('groups', v,
    'bps', coalesce((select offmenu_cost_bps from public.store_cost_settings where store_id = s.id), 3500));
end $$;
revoke all on function public.offmenu_queue(jsonb) from public, anon;
grant execute on function public.offmenu_queue(jsonb) to authenticated, service_role;

-- ── events ↔ tour slots ─────────────────────────────────────────────────────
-- the slot is set only through link_event_slot (audited); every other column stays as before
revoke insert, update on public.events from authenticated;
grant insert (id, org_id, store_id, name, kind, event_date, price_per_head, seats_planned, guests_actual, est_cost_per_head, budget, status, note)
  on public.events to authenticated;
grant update (name, kind, event_date, price_per_head, seats_planned, guests_actual, est_cost_per_head, budget, status, note)
  on public.events to authenticated;

-- p = { event_id, slot_id | null } → { ok, slot_id }   (stock.manage in the shop; a slot needs the slot-booking module on)
create or replace function public.link_event_slot(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.events%rowtype; v_slot uuid := nullif(p ->> 'slot_id', '')::uuid; t public.tour_slots%rowtype;
begin
  select * into e from public.events where id = (p ->> 'event_id')::uuid for update;
  if not found or not public.can_manage_stock(e.store_id) then raise exception 'stock.manage needed in this shop' using errcode = '42501'; end if;
  if v_slot is not null then
    if not public.slots_enabled(e.store_id) then raise exception 'the slot booking module is off in this shop' using errcode = '0A000'; end if;
    select * into t from public.tour_slots where id = v_slot and store_id = e.store_id;
    if not found then raise exception 'a tour slot of this shop' using errcode = '23514'; end if;
    if t.status = 'cancelled' then raise exception 'the slot is cancelled' using errcode = '55000'; end if;
  end if;
  if v_slot is not distinct from e.slot_id then return jsonb_build_object('ok', true, 'slot_id', v_slot); end if;
  update public.events set slot_id = v_slot where id = e.id;
  perform public.audit_record(e.org_id, e.store_id, 'settings.change', 'events', e.id::text,
    jsonb_build_object('slot_id', v_slot, 'was', e.slot_id), 'db');
  return jsonb_build_object('ok', true, 'slot_id', v_slot);
end $$;
revoke all on function public.link_event_slot(jsonb) from public, anon;
grant execute on function public.link_event_slot(jsonb) to authenticated, service_role;

-- one slot as the event screen shows it: seats sold, live bookings, deposits held, paid bills of its bookings
create or replace function public.event_slot_json(t public.tour_slots) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', t.id, 'title', t.title, 'starts_at', t.starts_at, 'capacity', t.capacity, 'price', t.price, 'status', t.status,
    'seats', public.tour_seats_taken(t.id),
    'bookings', (select count(*) from public.tour_bookings b where b.slot_id = t.id and b.status in ('booked', 'checked_in')),
    'deposits', (select coalesce(sum(public.tour_deposit_held(b.id)), 0) from public.tour_bookings b where b.slot_id = t.id and b.status in ('booked', 'checked_in')),
    'paid_bills', (select count(distinct o.id) from public.tour_bookings b join public.orders o on o.id = b.order_id where b.slot_id = t.id and o.status = 'paid'))
$$;
revoke all on function public.event_slot_json(public.tour_slots) from public, anon, authenticated;
grant execute on function public.event_slot_json(public.tour_slots) to service_role;

-- p = { event_id, days? (1–31, default 14) } → { enabled, linked: slot | null, choices: [slot] (open slots within ± days of the date) }
-- (stock.view or report.view in the shop)
create or replace function public.event_slots(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare e public.events%rowtype; v_days integer := least(greatest(coalesce((p ->> 'days')::integer, 14), 1), 31);
begin
  select * into e from public.events where id = (p ->> 'event_id')::uuid;
  if not found or not (public.can_view_stock(e.store_id) or public.can_view_finance(e.store_id)) then
    raise exception 'stock.view or report.view needed in this shop' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'enabled', public.slots_enabled(e.store_id),
    'linked', (select public.event_slot_json(t) from public.tour_slots t where t.id = e.slot_id),
    'choices', coalesce((select jsonb_agg(public.event_slot_json(t) order by abs((t.starts_at at time zone 'Asia/Bangkok')::date - e.event_date), t.starts_at)
                           from (select * from public.tour_slots x
                                  where x.store_id = e.store_id and x.status = 'open'
                                    and (x.starts_at at time zone 'Asia/Bangkok')::date between e.event_date - v_days and e.event_date + v_days
                                  order by x.starts_at limit 50) t), '[]'::jsonb));
end $$;
revoke all on function public.event_slots(jsonb) from public, anon;
grant execute on function public.event_slots(jsonb) to authenticated, service_role;
